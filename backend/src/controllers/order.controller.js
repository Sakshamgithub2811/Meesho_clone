import crypto from 'node:crypto';
import prisma from '../config/prisma.js';
import transporter from '../config/emailTransporter.js';
import { calculateCouponDiscount } from './coupon.controller.js';
import {
  sendOrderConfirmationEmail,
  sendOrderDispatchedEmail,
  sendOrderOutForDeliveryEmail,
  sendOrderDeliveredEmail
} from '../utils/emailTemplates.js';
import { broadcastNewOrderToSuppliers } from '../utils/orderBroadcaster.util.js';
import {
  requireAuthenticatedUser,
  resolveTargetUserId,
  assertHasRole,
  assertOrderAccess,
  assertOperationalOrderAccess,
  isAdminUser,
  getAuthenticatedUserRole,
  ensureAuthenticatedProfile,
} from '../middlewares/ownership.middleware.js';

const MAX_COD_OTP_ATTEMPTS = 5;
const COD_OTP_TTL_MS = 10 * 60 * 1000;
const COD_OTP_RESEND_COOLDOWN_MS = 30 * 1000;

class HttpOrderError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.name = 'HttpOrderError';
    this.statusCode = statusCode;
  }
}

function getAffiliateMarginDescriptionRegex() {
  return /affiliate.*margin|custom margin|reseller.*margin/i;
}

async function ensureWalletInTx(tx, userId) {
  let wallet = await tx.wallet.findUnique({ where: { userId } });
  if (!wallet) {
    wallet = await tx.wallet.create({
      data: { userId, balance: 0, pending: 0 },
    });
  }
  return wallet;
}

async function findAffiliateByReferralCode(client, referralCode, excludeUserId) {
  const cleanRef = typeof referralCode === 'string' ? referralCode.trim().toUpperCase() : '';
  if (!cleanRef) return null;
  const cleanSuffix = cleanRef.replace(/^(MSHOPPY|AFF-)/, '');
  const profile = await client.profile.findFirst({
    where: {
      OR: [
        { storeName: cleanRef },
        { id: cleanRef },
        ...(cleanSuffix.length >= 3 ? [{ email: { startsWith: cleanSuffix.toLowerCase() } }] : []),
        ...(cleanSuffix.length >= 4 ? [{ phone: { endsWith: cleanSuffix } }] : []),
      ],
    },
    include: { wallet: true },
  });
  if (!profile || (excludeUserId && profile.id === excludeUserId)) return null;
  return profile;
}

/**
 * Idempotently credit custom reseller/affiliate margin for a settled or prepaid order.
 */
async function creditAffiliateMarginIdempotent(tx, { orderId, affiliateId, amount }) {
  const creditAmount = Math.round(Number(amount || 0) * 100) / 100;
  if (!orderId || !affiliateId || !(creditAmount > 0)) {
    return { credited: false };
  }

  const wallet = await ensureWalletInTx(tx, affiliateId);
  const existingTxns = await tx.walletTransaction.findMany({
    where: { walletId: wallet.id, orderId },
  });

  const marginRegex = getAffiliateMarginDescriptionRegex();
  const alreadyCredited = existingTxns.some(
    (t) => t.type === 'credit' && marginRegex.test(t.description || '')
  );
  const alreadyClawedBack = existingTxns.some(
    (t) => t.type === 'debit' && /clawback|reversal/i.test(t.description || '')
  );
  if (alreadyCredited || alreadyClawedBack) {
    return { credited: false };
  }

  await tx.wallet.update({
    where: { id: wallet.id },
    data: { balance: { increment: creditAmount } },
  });

  const txn = await tx.walletTransaction.create({
    data: {
      walletId: wallet.id,
      amount: creditAmount,
      type: 'credit',
      description: `Affiliate Custom Margin for Order #${orderId.slice(-6).toUpperCase()}`,
      orderId,
    },
  });

  return { credited: true, walletId: wallet.id, amount: creditAmount, transaction: txn };
}

/**
 * Atomically claw back any previously credited affiliate margin for a cancelled order.
 */
async function clawbackAffiliateMarginInTx(tx, orderId) {
  if (!orderId) return;
  const txnsForOrder = await tx.walletTransaction.findMany({
    where: { orderId },
  });

  const marginRegex = getAffiliateMarginDescriptionRegex();
  const creditedByWallet = new Map();
  const clawedByWallet = new Map();

  for (const t of txnsForOrder) {
    if (t.type === 'credit' && marginRegex.test(t.description || '')) {
      creditedByWallet.set(t.walletId, (creditedByWallet.get(t.walletId) || 0) + Number(t.amount || 0));
    } else if (t.type === 'debit' && /clawback|reversal/i.test(t.description || '')) {
      clawedByWallet.set(t.walletId, (clawedByWallet.get(t.walletId) || 0) + Number(t.amount || 0));
    }
  }

  for (const [walletId, creditedTotal] of creditedByWallet.entries()) {
    const alreadyClawed = clawedByWallet.get(walletId) || 0;
    const clawbackNeeded = Math.max(0, Math.round((creditedTotal - alreadyClawed) * 100) / 100);
    if (clawbackNeeded <= 0) continue;

    const affWallet = await tx.wallet.findUnique({ where: { id: walletId } });
    if (!affWallet) continue;

    let deductAmount = Math.min(Math.max(0, Number(affWallet.balance || 0)), clawbackNeeded);
    if (deductAmount > 0) {
      if (typeof tx.wallet?.updateMany === 'function') {
        const res = await tx.wallet.updateMany({
          where: { id: walletId, balance: { gte: deductAmount } },
          data: { balance: { decrement: deductAmount } },
        });
        if (!res || res.count === 0) {
          const latest = await tx.wallet.findUnique({ where: { id: walletId } });
          deductAmount = Math.min(Math.max(0, Number(latest?.balance || 0)), clawbackNeeded);
          if (deductAmount > 0) {
            await tx.wallet.update({
              where: { id: walletId },
              data: { balance: { decrement: deductAmount } },
            });
          }
        }
      } else {
        await tx.wallet.update({
          where: { id: walletId },
          data: { balance: { decrement: deductAmount } },
        });
      }
    }

    await tx.walletTransaction.create({
      data: {
        walletId,
        amount: clawbackNeeded,
        type: 'debit',
        description: `Affiliate Margin Clawback for Cancelled Order #${orderId.slice(-6).toUpperCase()}`,
        orderId,
      },
    });
  }
}

async function resolveOrderAffiliateSettlement(tx, order) {
  if (!order || order.orderStatus === 'CANCELLED') return;
  const addr = order.shippingAddress && typeof order.shippingAddress === 'object' ? order.shippingAddress : {};
  const itemMargin = (order.items || []).reduce((acc, it) => {
    const baseP = Number(it.product?.price || 0);
    const diff = baseP > 0 ? Math.max(0, Number(it.price || 0) - baseP) : 0;
    return acc + diff * Number(it.quantity || 1);
  }, 0);
  const savedMargin = Number(addr.resellerMargin ?? addr.marginAmount ?? 0);
  const commissionAmount = Math.round(Math.max(0, Number.isFinite(savedMargin) ? savedMargin : 0, itemMargin));
  if (commissionAmount <= 0) return;

  let affiliateId = null;
  if (addr.affiliateId && addr.affiliateId !== order.userId) {
    const p = await tx.profile.findUnique({ where: { id: addr.affiliateId } });
    if (p) affiliateId = p.id;
  }
  if (!affiliateId && addr.referralCode) {
    const p = await findAffiliateByReferralCode(tx, addr.referralCode, order.userId);
    if (p) affiliateId = p.id;
  }
  if (!affiliateId && itemMargin > 0) {
    const ref = await tx.referral.findFirst({ where: { referredId: order.userId } });
    if (ref && ref.referrerId !== order.userId) affiliateId = ref.referrerId;
  }

  if (affiliateId) {
    await creditAffiliateMarginIdempotent(tx, {
      orderId: order.id,
      affiliateId,
      amount: commissionAmount,
    });
  }
}

/**
 * Award the ₹123 Refer & Earn bonus once per (referrer, referredUser) pair upon first delivered order.
 */
async function awardReferralBonusOnDeliveryInTx(tx, order) {
  const referral = await tx.referral.findFirst({
    where: { referredId: order.userId },
    include: { referrer: { include: { wallet: true } } },
  });
  if (!referral || referral.isRedeemed) return;

  const referrerWallet = referral.referrer?.wallet || (await ensureWalletInTx(tx, referral.referrerId));
  const friendDeliveredOrders = await tx.order.findMany({
    where: { userId: referral.referredId, orderStatus: 'DELIVERED' },
    select: { id: true },
  });
  const friendDeliveredIds = new Set(friendDeliveredOrders.map((o) => o.id));

  const walletCredits = await tx.walletTransaction.findMany({
    where: { walletId: referrerWallet.id, type: 'credit' },
  });
  const alreadyCreditedForFriend = walletCredits.some((t) => {
    const desc = t.description || '';
    if (!desc.includes('Refer & Earn')) return false;
    return (
      desc.includes(`Referral #${referral.id}`) ||
      desc.includes(`Friend #${referral.referredId}`) ||
      (t.orderId && friendDeliveredIds.has(t.orderId))
    );
  });
  if (alreadyCreditedForFriend) return;

  if (typeof tx.referral?.updateMany === 'function') {
    const claim = await tx.referral.updateMany({
      where: { id: referral.id, isRedeemed: false },
      data: { isRedeemed: true, rewardAmount: (referral.rewardAmount || 0) + 123 },
    });
    if (!claim || claim.count === 0) return;
  } else {
    await tx.referral.update({
      where: { id: referral.id },
      data: { isRedeemed: true, rewardAmount: (referral.rewardAmount || 0) + 123 },
    });
  }

  await tx.wallet.update({
    where: { id: referrerWallet.id },
    data: { balance: { increment: 123 } },
  });

  await tx.walletTransaction.create({
    data: {
      walletId: referrerWallet.id,
      amount: 123,
      type: 'credit',
      description: `Refer & Earn: ₹123 credited! Friend's 1st order was delivered! (Referral #${referral.id}, Friend #${referral.referredId})`,
      orderId: order.id,
    },
  });

  console.log(`🎁 [Referral Reward] Credited ₹123 cash into referrer ${referral.referrerId}'s wallet!`);
}

export const createOrder = async (req, res) => {
  try {
    const userId = requireAuthenticatedUser(req, res);
    if (!userId) return;

    const {
      items, // array of { productId, quantity, size }
      shippingAddress,
      paymentMethod = 'COD',
      couponCode,
      referralCode
    } = req.body;

    // Validate and sanitize payment method to match Prisma PaymentMethod enum: COD, UPI, CARD, NETBANKING, WALLET
    const rawMethod = (paymentMethod || 'COD').toString().toUpperCase().trim();
    let validPaymentMethod = 'COD';
    if (['COD', 'UPI', 'CARD', 'NETBANKING', 'WALLET'].includes(rawMethod)) {
      validPaymentMethod = rawMethod;
    } else if (rawMethod === 'ONLINE' || rawMethod === 'RAZORPAY') {
      validPaymentMethod = 'UPI';
    } else {
      validPaymentMethod = 'COD';
    }

    if (!items || !items.length) {
      return res.status(400).json({ success: false, message: 'Order items are required' });
    }

    if (!shippingAddress) {
      return res.status(400).json({ success: false, message: 'Shipping address is required' });
    }

    let parsedShippingAddress = typeof shippingAddress === 'string' ? JSON.parse(shippingAddress) : shippingAddress;

    const authEmail = (req.user?.email || '').trim().toLowerCase();
    const hasRealAuthEmail = Boolean(
      authEmail &&
        authEmail.includes('@') &&
        !authEmail.endsWith('@customer.meesho') &&
        !authEmail.endsWith('@meesho.clone') &&
        !authEmail.endsWith('@customer.mshoppy')
    );
    const incomingEmail = hasRealAuthEmail
      ? authEmail
      : (req.body.customerEmail || parsedShippingAddress?.email || '').trim().toLowerCase();

    await ensureAuthenticatedProfile(prisma, userId, {
      email: req.user?.email,
      fullName: parsedShippingAddress?.name || req.user?.fullName,
      phone: req.user?.phone,
      role: req.user?.role || 'CUSTOMER'
    });

    if (parsedShippingAddress) {
      const name = (parsedShippingAddress.name || parsedShippingAddress.fullName || '').trim();
      const phone = (parsedShippingAddress.phone || parsedShippingAddress.mobileNumber || '').trim();
      const details = (parsedShippingAddress.details || `${parsedShippingAddress.addressLine || ''}, ${parsedShippingAddress.city || ''}, ${parsedShippingAddress.state || ''}`).replace(/^[\s,]+|[\s,]+$/g, '');
      const pincode = (parsedShippingAddress.pincode || parsedShippingAddress.pin || '').trim();
      parsedShippingAddress = {
        ...parsedShippingAddress,
        name: name || 'Valued Customer',
        phone,
        details,
        pincode,
        ...(incomingEmail && incomingEmail.includes('@') ? { email: incomingEmail } : {})
      };

      if (name) {
        await prisma.profile.update({
          where: { id: userId },
          data: { fullName: name }
        }).catch(() => {});
      }
    }

    // Server-side authoritative price verification & stock check
    const productIds = items.map(it => it.productId).filter(Boolean);
    const dbProducts = await prisma.product.findMany({
      where: { id: { in: productIds } }
    });
    const productMap = new Map(dbProducts.map(p => [p.id, p]));

    let authoritativeTotal = 0;
    const validatedItems = [];

    for (const item of items) {
      const product = productMap.get(item.productId);
      if (!product) {
        return res.status(404).json({
          success: false,
          message: `Product with ID ${item.productId} was not found.`
        });
      }

      if (product.isDeleted || product.isActive === false) {
        return res.status(400).json({
          success: false,
          message: `Product "${product.title}" has been deleted or discontinued by the supplier and cannot be ordered.`
        });
      }

      const qty = Math.max(1, parseInt(item.quantity, 10) || 1);
      if (product.stock < qty) {
        return res.status(400).json({
          success: false,
          message: `Insufficient stock for "${product.title}". Only ${product.stock} left in stock.`
        });
      }

      // Support Affiliate/Reseller Custom Margin Pricing
      const sentPrice = parseFloat(item.price);
      const baseProductPrice = parseFloat(product.price);
      // Unit price is base product price plus any valid positive affiliate margin passed from client
      const unitPrice = (sentPrice && sentPrice >= baseProductPrice) ? sentPrice : baseProductPrice;
      authoritativeTotal += unitPrice * qty;

      validatedItems.push({
        productId: product.id,
        quantity: qty,
        price: unitPrice,
        size: item.size || 'Free Size'
      });
    }

    let finalOrderTotal = authoritativeTotal;
    if (couponCode) {
      const discount = await calculateCouponDiscount(couponCode, authoritativeTotal);
      finalOrderTotal = Math.max(0, authoritativeTotal - discount);
    }

    // Resolve affiliate referral attribution before transaction so metadata persists with order
    const cleanRef = typeof referralCode === 'string' && referralCode.trim() ? referralCode.trim().toUpperCase() : '';
    const calculatedMargin = validatedItems.reduce((acc, it) => {
      const baseP = parseFloat(productMap.get(it.productId)?.price || 0);
      const diff = Math.max(0, it.price - baseP);
      return acc + (diff * it.quantity);
    }, 0);
    const rawDirectMargin = parseFloat(req.body.marginAmount ?? req.body.resellerMargin);
    const directMargin = Number.isFinite(rawDirectMargin) && rawDirectMargin > 0
      ? Math.min(rawDirectMargin, authoritativeTotal)
      : 0;
    const commissionAmount = Math.round(Math.max(0, calculatedMargin, directMargin));

    let affiliateProfile = null;
    if (cleanRef) {
      affiliateProfile = await findAffiliateByReferralCode(prisma, cleanRef, userId);
      if (affiliateProfile) {
        parsedShippingAddress = {
          ...parsedShippingAddress,
          referralCode: cleanRef,
          affiliateId: affiliateProfile.id,
          ...(commissionAmount > 0 ? { resellerMargin: commissionAmount } : {}),
        };
      }
    }

    // Atomic transaction: consume COD OTP (if present), decrement stock, create order, clear cart, settle prepaid margin
    const order = await prisma.$transaction(async (tx) => {
      // 0. Atomic single-use COD verification consumption
      const otpModel = tx.codOtpVerification || prisma.codOtpVerification;
      const rawProvidedToken = req.body.codVerificationToken ?? req.body.verificationToken ?? req.body.codOtpToken;
      const providedCodToken = typeof rawProvidedToken === 'string' ? rawProvidedToken.trim() : '';

      if (validPaymentMethod === 'COD' && providedCodToken) {
        const consumed = otpModel?.deleteMany
          ? await otpModel.deleteMany({
              where: {
                verificationToken: providedCodToken,
                verified: true,
                expiresAt: { gt: new Date() },
                lookupKey: { startsWith: `${userId}:` },
              },
            })
          : { count: 0 };
        if (!consumed || consumed.count === 0) {
          throw new HttpOrderError(400, 'Invalid, expired, or already used COD verification token.');
        }
      } else if (validPaymentMethod === 'COD' && otpModel?.deleteMany) {
        const contactCandidates = [
          incomingEmail,
          parsedShippingAddress?.email ? String(parsedShippingAddress.email).trim().toLowerCase() : '',
          parsedShippingAddress?.phone ? String(parsedShippingAddress.phone).trim() : '',
          req.user?.phone ? String(req.user.phone).trim() : '',
        ].filter(Boolean);
        const candidateKeys = [...new Set(contactCandidates)].map((dest) => `${userId}:${dest}`);
        if (candidateKeys.length > 0) {
          await otpModel.deleteMany({
            where: {
              lookupKey: { in: candidateKeys },
              verified: true,
            },
          });
        }
      }

      // 1. Atomic conditional inventory decrement
      for (const item of validatedItems) {
        if (typeof tx.product?.updateMany === 'function') {
          const dec = await tx.product.updateMany({
            where: {
              id: item.productId,
              isDeleted: false,
              isActive: true,
              stock: { gte: item.quantity },
            },
            data: { stock: { decrement: item.quantity } },
          });
          if (!dec || dec.count === 0) {
            throw new HttpOrderError(400, `Insufficient stock for product ${item.productId}.`);
          }
        } else {
          await tx.product.update({
            where: { id: item.productId },
            data: { stock: { decrement: item.quantity } },
          });
        }
      }

      // 2. Create the order with verified pricing
      const newOrder = await tx.order.create({
        data: {
          userId,
          totalAmount: finalOrderTotal,
          shippingAddress: parsedShippingAddress,
          paymentMethod: validPaymentMethod,
          paymentStatus: validPaymentMethod === 'COD' ? 'PENDING' : 'PAID',
          orderStatus: 'ORDERED',
          items: {
            create: validatedItems.map(item => ({
              productId: item.productId,
              quantity: item.quantity,
              price: item.price,
              size: item.size,
              itemStatus: 'ORDERED'
            }))
          }
        },
        include: {
          items: {
            include: {
              product: true
            }
          },
          user: true
        }
      });

      // 3. Clear cart for this user atomically
      await tx.cartItem.deleteMany({
        where: { userId }
      });

      // 4. Increment coupon usage count if applied
      if (couponCode) {
        await tx.coupon.updateMany({
          where: { code: couponCode.trim().toUpperCase() },
          data: { usedCount: { increment: 1 } }
        }).catch(() => {});
      }

      // 5. Record Referral attribution; NEVER credit affiliate margin for unpaid COD orders
      if (affiliateProfile && affiliateProfile.id !== userId) {
        const existingRef = await tx.referral.findFirst({
          where: {
            referrerId: affiliateProfile.id,
            referredId: userId
          }
        });

        if (!existingRef) {
          await tx.referral.create({
            data: {
              referrerId: affiliateProfile.id,
              referredId: userId,
              code: cleanRef,
              rewardAmount: 0,
              isRedeemed: false
            }
          }).catch(e => console.warn('Referral creation note:', e.message));
        }

        if (newOrder.paymentStatus === 'PAID' && commissionAmount > 0) {
          await creditAffiliateMarginIdempotent(tx, {
            orderId: newOrder.id,
            affiliateId: affiliateProfile.id,
            amount: commissionAmount,
          });
        }
      }

      return newOrder;
    }, {
      maxWait: 15000,
      timeout: 30000
    });

    // 6. Asynchronously dispatch branded Order Confirmation Email to the customer
    let recipientEmail = incomingEmail;
    if (!recipientEmail || recipientEmail.endsWith('@customer.meesho')) {
      recipientEmail = order?.user?.email || (typeof parsedShippingAddress === 'object' ? parsedShippingAddress?.email : null);
    }
    const recipientName = (typeof parsedShippingAddress === 'object' ? parsedShippingAddress?.name : null) || order?.user?.fullName || 'Valued Customer';

    const origin = req.headers['origin'] || req.headers['referer'] || '';
    const clientBase = (origin.includes('vercel.app') || !origin.includes('localhost'))
      ? 'https://meesho-clone-nu.vercel.app'
      : (origin ? origin.replace(/\/+$/, '') : 'https://meesho-clone-nu.vercel.app');
    const trackingUrl = `${clientBase}/user-dashboard1?tab=orders${order?.id ? `&orderId=${order.id}` : ''}`;

    // 6. Await dispatch of branded Order Confirmation Email so Vercel Serverless doesn't terminate before SMTP completes
    try {
      const emailResult = await sendOrderConfirmationEmail({
        order,
        email: recipientEmail || undefined,
        name: recipientName || undefined,
        trackingUrl
      });
      console.log('📧 Order confirmation dispatch outcome:', emailResult);
    } catch (emailErr) {
      console.warn('⚠️ Order confirmation email non-fatal notice:', emailErr.message);
    }

    // 7. Live Real-Time SSE Order Broadcast to Supplier Dashboards (Triggers Audio Chime)
    try {
      broadcastNewOrderToSuppliers(order);
    } catch (broadcastErr) {
      console.warn('⚠️ Real-time supplier SSE broadcast notice:', broadcastErr.message);
    }

    return res.status(201).json({
      success: true,
      message: 'Order placed successfully',
      data: order
    });
  } catch (error) {
    if (error instanceof HttpOrderError) {
      return res.status(error.statusCode).json({
        success: false,
        message: error.message
      });
    }
    console.error('Error creating order:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to create order',
      error: error.message
    });
  }
};

export const getOrders = async (req, res) => {
  try {
    const targetUserId = resolveTargetUserId(req, res, { queryKey: 'userId' });
    if (!targetUserId) return;

    const orders = await prisma.order.findMany({
      where: { userId: targetUserId },
      include: {
        items: {
          include: {
            product: {
              include: {
                category: true
              }
            }
          }
        },
        returnRequest: true
      },
      orderBy: { createdAt: 'desc' }
    });

    return res.status(200).json({
      success: true,
      count: orders.length,
      data: orders
    });
  } catch (error) {
    console.error('Error fetching orders:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch orders',
      error: error.message
    });
  }
};

export const getOrderById = async (req, res) => {
  try {
    const { id } = req.params;

    const order = await prisma.order.findUnique({
      where: { id },
      include: {
        items: {
          include: {
            product: true
          }
        },
        returnRequest: true
      }
    });

    if (!assertOrderAccess(req, res, order, { allowSupplierOwner: true })) return;

    return res.status(200).json({
      success: true,
      data: order
    });
  } catch (error) {
    console.error('Error fetching order by ID:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch order details',
      error: error.message
    });
  }
};

export const cancelOrder = async (req, res) => {
  try {
    const { id } = req.params;
    const { reason } = req.body || {};

    const existing = await prisma.order.findUnique({
      where: { id },
      include: { user: true }
    });
    if (!assertOrderAccess(req, res, existing)) return;

    if (existing.orderStatus === 'DELIVERED') {
      return res.status(400).json({
        success: false,
        message: 'Delivered orders cannot be cancelled. You can request a return or exchange instead.'
      });
    }

    if (existing.orderStatus === 'CANCELLED') {
      return res.status(400).json({
        success: false,
        message: 'Order is already cancelled'
      });
    }

    const updated = await prisma.$transaction(async (tx) => {
      const fresh = await tx.order.findUnique({ where: { id } });
      if (!fresh) {
        throw new HttpOrderError(404, 'Order not found');
      }
      if (fresh.orderStatus === 'DELIVERED') {
        throw new HttpOrderError(
          400,
          'Delivered orders cannot be cancelled. You can request a return or exchange instead.'
        );
      }
      if (fresh.orderStatus === 'CANCELLED') {
        throw new HttpOrderError(400, 'Order is already cancelled');
      }

      const cancelledOrder = await tx.order.update({
        where: { id },
        data: {
          orderStatus: 'CANCELLED',
          ...(fresh.paymentStatus === 'PAID' ? { paymentStatus: 'REFUNDED' } : {})
        },
        include: {
          items: {
            include: {
              product: true
            }
          }
        }
      });

      // Mark all items as CANCELLED
      await tx.orderItem.updateMany({
        where: { orderId: id },
        data: { itemStatus: 'CANCELLED' }
      }).catch(() => {});

      // If order was PAID (online/wallet), automatically refund to User's Wallet atomically
      if (fresh.paymentStatus === 'PAID') {
        const userWallet = await ensureWalletInTx(tx, fresh.userId);
        await tx.wallet.update({
          where: { id: userWallet.id },
          data: { balance: { increment: fresh.totalAmount } }
        });
        await tx.walletTransaction.create({
          data: {
            walletId: userWallet.id,
            amount: fresh.totalAmount,
            type: 'credit',
            description: `Refund for Cancelled Order #${fresh.id.slice(0, 8)} (${reason || 'Customer Cancelled'})`,
            orderId: fresh.id
          }
        });
      }

      // Idempotent atomic clawback of any previously credited affiliate margin for this order
      await clawbackAffiliateMarginInTx(tx, fresh.id);

      // Cancel delivery task if one was assigned
      await (tx.deliveryTask || prisma.deliveryTask)?.updateMany?.({
        where: { orderId: id },
        data: { status: 'CANCELLED' }
      }).catch(() => {});

      return cancelledOrder;
    }, { isolationLevel: 'Serializable' });

    return res.status(200).json({
      success: true,
      message: 'Order cancelled successfully',
      data: updated
    });
  } catch (error) {
    if (error instanceof HttpOrderError) {
      return res.status(error.statusCode).json({
        success: false,
        message: error.message
      });
    }
    console.error('Error cancelling order:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to cancel order',
      error: error.message
    });
  }
};


/**
 * Update order status (ORDERED -> CONFIRMED -> SHIPPED -> OUT_FOR_DELIVERY -> DELIVERED)
 */
export const updateOrderStatus = async (req, res) => {
  try {
    if (!assertHasRole(req, res, ['ADMIN', 'SUPPLIER', 'DRIVER', 'LOGISTICS_MANAGER', 'LOGISTICS_ADMIN', 'WAREHOUSE_MANAGER'])) {
      return;
    }

    const { id } = req.params;
    const { status } = req.body;

    const validStatuses = [
      'ORDERED',
      'CONFIRMED',
      'SHIPPED',
      'OUT_FOR_DELIVERY',
      'DELIVERED',
      'CANCELLED',
      'RETURN_REQUESTED',
      'RETURNED',
      'REFUNDED'
    ];

    const upperStatus = (status || '').toUpperCase();
    if (!validStatuses.includes(upperStatus)) {
      return res.status(400).json({
        success: false,
        message: `Invalid order status '${status}'. Must be one of: ${validStatuses.join(', ')}`
      });
    }

    const existing = await prisma.order.findUnique({
      where: { id },
      include: {
        items: { include: { product: true } },
        deliveryTask: true,
        logisticsShipments: true
      }
    });

    if (
      !assertOperationalOrderAccess(req, res, existing, {
        allowSupplierOwner: true,
        allowAssignedDriver: true,
        allowLogisticsManager: true
      })
    ) {
      return;
    }

    const updated = await prisma.$transaction(async (tx) => {
      const currentOrder = await tx.order.findUnique({ where: { id } });
      if (!currentOrder) {
        throw new HttpOrderError(404, 'Order not found');
      }
      if (currentOrder.orderStatus === 'CANCELLED' && upperStatus === 'DELIVERED') {
        throw new HttpOrderError(400, 'Cancelled order cannot be transitioned to DELIVERED');
      }

      const updatedOrder = await tx.order.update({
        where: { id },
        data: {
          orderStatus: upperStatus,
          ...(upperStatus === 'DELIVERED' ? { paymentStatus: 'PAID' } : {})
        },
        include: {
          items: {
            include: {
              product: true
            }
          }
        }
      });

      if (upperStatus === 'DELIVERED') {
        await resolveOrderAffiliateSettlement(tx, updatedOrder);
        await awardReferralBonusOnDeliveryInTx(tx, updatedOrder);
      }

      return updatedOrder;
    }, { isolationLevel: 'Serializable' });

    // Auto-dispatch confirmation email if status is updated to CONFIRMED
    if (upperStatus === 'CONFIRMED') {
      const origin = req.headers['origin'] || req.headers['referer'] || '';
      const clientBase = (origin.includes('vercel.app') || !origin.includes('localhost'))
        ? 'https://meesho-clone-nu.vercel.app'
        : (origin ? origin.replace(/\/+$/, '') : 'https://meesho-clone-nu.vercel.app');
      const trackingUrl = `${clientBase}/user-dashboard1?tab=orders${updated?.id ? `&orderId=${updated.id}` : ''}`;
      try {
        await Promise.race([
          sendOrderConfirmationEmail({ order: updated, trackingUrl }),
          new Promise((_, reject) => setTimeout(() => reject(new Error('Email dispatch timeout (6s)')), 6000))
        ]);
      } catch (err) {
        console.warn(`⚠️ [Order ${id}] CONFIRMED status email dispatch notice:`, err.message);
      }
    }

    // Auto-dispatch dispatch alert email if status is updated to SHIPPED
    if (upperStatus === 'SHIPPED') {
      sendOrderDispatchedEmail({ order: updated })
        .then((res) => console.log(`📦 [Order ${id}] Automated SHIPPED email sent to: ${res.sentTo} (AWB: ${res.awb})`))
        .catch((err) => console.warn(`⚠️ [Order ${id}] Automated SHIPPED email error:`, err.message));
    }

    // Auto-dispatch universal delivery verification OTP email if status is updated to OUT_FOR_DELIVERY
    if (upperStatus === 'OUT_FOR_DELIVERY') {
      sendOrderOutForDeliveryEmail({ order: updated })
        .then((res) => console.log(`🚚 [Order ${id}] Automated OUT_FOR_DELIVERY OTP email sent to: ${res.sentTo} (OTP: ${res.otp})`))
        .catch((err) => console.warn(`⚠️ [Order ${id}] Automated OUT_FOR_DELIVERY OTP email error:`, err.message));
    }

    // Auto-dispatch delivery confirmation email if status is updated to DELIVERED
    if (upperStatus === 'DELIVERED') {
      sendOrderDeliveredEmail({ order: updated })
        .then((res) => console.log(`🎉 [Order ${id}] Automated DELIVERED email sent to: ${res.sentTo}`))
        .catch((err) => console.warn(`⚠️ [Order ${id}] Automated DELIVERED email error:`, err.message));
    }

    return res.status(200).json({
      success: true,
      message: `Order status successfully updated to ${upperStatus}`,
      data: updated
    });
  } catch (error) {
    if (error instanceof HttpOrderError) {
      return res.status(error.statusCode).json({
        success: false,
        message: error.message
      });
    }
    console.error('Error updating order status:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to update order status',
      error: error.message
    });
  }
};

/**
 * Core helper: Dispatch delivery or pickup OTP email via SMTP directly to login email
 */
export const dispatchDeliveryOtpEmail = async ({
  orderId,
  otp,
  type = 'DELIVERY',
  email,
  recipientName,
  slotLabel
}) => {
  let finalOtp = otp;
  if (!finalOtp && orderId) {
    const isPickup = (type || '').toUpperCase().includes('PICKUP') || (type || '').toUpperCase().includes('RETURN');
    const multiplier = isPickup ? 41 : 33;
    const seed = orderId.split('').reduce((acc, char) => (acc * multiplier + char.charCodeAt(0)) % 9000, 1000);
    finalOtp = Math.abs(seed) + 1000;
  }

  if (!finalOtp) {
    throw new Error('OTP is required to dispatch verification email');
  }

  let targetEmail = email;
  let targetName = recipientName || 'Valued Customer';
  let orderDetails = null;

  if (orderId) {
    orderDetails = await prisma.order.findUnique({
      where: { id: orderId },
      include: {
        items: {
          include: { product: true }
        },
        user: true
      }
    });

    if (!targetEmail) {
      targetEmail = orderDetails?.user?.email;
      if ((!targetEmail || targetEmail.endsWith('@customer.meesho')) && orderDetails?.shippingAddress) {
        try {
          const addr = typeof orderDetails.shippingAddress === 'string'
            ? JSON.parse(orderDetails.shippingAddress)
            : orderDetails.shippingAddress;
          if (addr?.email && !addr.email.endsWith('@customer.meesho')) targetEmail = addr.email;
          if (addr?.name) targetName = addr.name;
        } catch (e) {}
      }
    }
  }

  // If targetEmail has customer_..._gmail_com, extract actual gmail address
  if (targetEmail && targetEmail.includes('@customer.meesho')) {
    const match = targetEmail.match(/customer_(.+)@customer\.meesho/);
    if (match && match[1]?.endsWith('_gmail_com')) {
      targetEmail = match[1].replace(/_gmail_com$/, '@gmail.com');
    }
  }

  // Only send to valid real customer email address
  if (!targetEmail || targetEmail.endsWith('@customer.meesho')) {
    if (email && !email.endsWith('@customer.meesho')) {
      targetEmail = email;
    } else {
      return {
        success: false,
        message: 'No valid customer email address available for OTP delivery.',
        sentTo: null,
        otp: null
      };
    }
  }

  const isPickup = (type || '').toUpperCase().includes('PICKUP') || (type || '').toUpperCase().includes('RETURN');

  // Strict enforcement: RETURN PICKUP OTP is only sent if slot is TODAY or driver has arrived
  if (isPickup && slotLabel && !slotLabel.toLowerCase().includes('today')) {
    console.log(`ℹ️ [OTP Email] Skipping RETURN OTP for Order ${orderId}: scheduled for "${slotLabel}" (OTP is only sent on pickup day).`);
    return {
      success: false,
      message: `Return pickup OTP email is only dispatched on scheduled pickup day (current: ${slotLabel}).`,
      sentTo: null,
      otp: null
    };
  }

  // Universal Delivery Verification OTP: Applicable for BOTH Prepaid and COD orders!
  if (!isPickup) {
    return await sendOrderOutForDeliveryEmail({
      order: orderDetails,
      orderId,
      otp: finalOtp,
      customEmail: targetEmail,
      recipientName: targetName,
      slotLabel
    });
  }

  console.log(`📨 [OTP Email] Sending ${type} OTP (${finalOtp}) to login email: ${targetEmail}`);
  const subject = `🚚 Mshoppy Return Pickup Alert: Rider arriving for pickup (OTP: ${finalOtp})`;

  const itemTitle = orderDetails?.items?.[0]?.product?.title || 'Catalog Purchase';

  const htmlContent = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 580px; margin: 0 auto; background-color: #ffffff; border: 1px solid #e2e8f0; border-radius: 16px; overflow: hidden; box-shadow: 0 4px 14px rgba(0,0,0,0.06);">
      <div style="background: linear-gradient(135deg, #9f0038 0%, #be123c 100%); padding: 24px; text-align: center; color: #ffffff;">
        <h1 style="margin: 0; font-size: 26px; font-weight: 900; letter-spacing: -0.5px;">Mshoppy</h1>
        <p style="margin: 6px 0 0 0; font-size: 13px; opacity: 0.95; font-weight: 600;">
          ${isPickup ? 'Doorstep Return Pickup & Handover Alert' : 'Doorstep Parcel Delivery Alert'}
        </p>
      </div>

      <div style="padding: 28px 24px;">
        <h2 style="font-size: 17px; font-weight: 800; color: #0f172a; margin-top: 0;">
          Hello ${targetName},
        </h2>
        <p style="font-size: 13.5px; color: #475569; line-height: 1.6; margin-bottom: 20px;">
          ${isPickup
            ? `Our courier partner (Shadowfax Logistics) is scheduled to arrive at your doorstep for return parcel collection during your slot: <strong>${slotLabel || 'Today'}</strong>.<br/><br/>Please hand over the parcel and share this secure verification OTP with the courier executive:`
            : 'Your order delivery executive is out for delivery. Please share this verification OTP only when you receive your package at your doorstep:'}
        </p>

        <div style="background: #fff1f2; border: 2px dashed #fb7185; border-radius: 16px; padding: 22px; text-align: center; margin: 20px 0;">
          <div style="font-size: 11px; font-weight: 800; text-transform: uppercase; color: #9f0038; letter-spacing: 1.5px; margin-bottom: 6px;">
            ${isPickup ? 'Doorstep Return Handover OTP' : 'Order Delivery OTP'}
          </div>
          <div style="font-size: 38px; font-weight: 900; letter-spacing: 10px; color: #9f0038; font-family: monospace;">
            ${finalOtp}
          </div>
          <div style="font-size: 11.5px; color: #64748b; margin-top: 8px; font-weight: 600;">
            ${slotLabel ? `Scheduled Slot: ${slotLabel}` : 'Valid for today\'s doorstep delivery visit'}
          </div>
        </div>

        <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px; padding: 16px; font-size: 12.5px; color: #334155; line-height: 1.6;">
          <div style="font-weight: 800; color: #0f172a; margin-bottom: 6px;">Package Details:</div>
          ${orderId ? `<div><strong>Order ID:</strong> #${orderId.slice(0, 14)}</div>` : ''}
          <div><strong>Product:</strong> ${itemTitle}</div>
          <div><strong>Security Rule:</strong> Share this OTP ONLY after handing over or receiving the parcel.</div>
        </div>

        <p style="font-size: 11.5px; color: #94a3b8; margin-top: 22px; line-height: 1.5; text-align: center;">
          This is an automated security verification email from Mshoppy. Do not share this OTP over calls or messages.
        </p>
      </div>

      <div style="background: #f8fafc; padding: 14px; text-align: center; border-top: 1px solid #f1f5f9; font-size: 11px; color: #94a3b8;">
        © 2026 Mshoppy Internet Commerce. All rights reserved.
      </div>
    </div>
  `;

  const info = await transporter.sendMail({
    from: process.env.EMAIL_FROM || `Mshoppy <${process.env.SMTP_USER}>`,
    to: targetEmail,
    subject,
    html: htmlContent
  });

  return {
    success: true,
    message: `OTP email successfully sent to ${targetEmail}`,
    messageId: info.messageId,
    sentTo: targetEmail,
    otp: finalOtp
  };
};

export const sendOtpEmail = async (req, res) => {
  try {
    const callerId = requireAuthenticatedUser(req, res);
    if (!callerId) return;

    const { orderId, email } = req.body || {};
    const role = getAuthenticatedUserRole(req);
    const isOpsUser = isAdminUser(req) || ['LOGISTICS_MANAGER', 'LOGISTICS_ADMIN', 'WAREHOUSE_MANAGER'].includes(role);
    let resolvedDestinationEmail = email;

    if (orderId) {
      const order = await prisma.order.findUnique({
        where: { id: orderId },
        include: {
          items: { include: { product: true } },
          deliveryTask: true,
          logisticsShipments: true,
          user: true
        }
      });

      if (
        !assertOrderAccess(req, res, order, {
          allowSupplierOwner: true,
          allowAssignedDriver: true,
          allowLogisticsManager: true
        })
      ) {
        return;
      }

      if (!isOpsUser) {
        let parsedShipping = order.shippingAddress;
        if (typeof parsedShipping === 'string') {
          try {
            parsedShipping = JSON.parse(parsedShipping);
          } catch {
            parsedShipping = {};
          }
        }
        const allowedEmails = [req.user?.email, order.user?.email, parsedShipping?.email]
          .filter((e) => typeof e === 'string' && e.trim().includes('@'))
          .map((e) => e.trim().toLowerCase());

        if (allowedEmails.length === 0) {
          return res.status(403).json({
            success: false,
            error: 'Forbidden: No verified destination email is associated with this order or account'
          });
        }

        if (email && typeof email === 'string') {
          const requested = email.trim().toLowerCase();
          if (!allowedEmails.includes(requested)) {
            return res.status(403).json({
              success: false,
              error: 'Forbidden: Cannot dispatch order OTP to an unrelated email address'
            });
          }
          resolvedDestinationEmail = requested;
        } else {
          resolvedDestinationEmail = allowedEmails[0];
        }
      }
    } else if (!isOpsUser) {
      const verifiedUserEmail =
        typeof req.user?.email === 'string' && req.user.email.trim().includes('@')
          ? req.user.email.trim().toLowerCase()
          : '';

      if (!verifiedUserEmail) {
        return res.status(403).json({
          success: false,
          error: 'Forbidden: A verified account email or owned orderId is required to send OTP email'
        });
      }

      if (email && String(email).trim().toLowerCase() !== verifiedUserEmail) {
        return res.status(403).json({
          success: false,
          error: 'Forbidden: Cannot dispatch OTP email to another user without order ownership'
        });
      }

      resolvedDestinationEmail = verifiedUserEmail;
    }

    const payload = isOpsUser
      ? req.body
      : { ...req.body, email: resolvedDestinationEmail };

    const result = await dispatchDeliveryOtpEmail(payload);
    if (!isOpsUser && result && typeof result === 'object') {
      const { otp: _omittedOtp, ...safeResult } = result;
      return res.status(200).json(safeResult);
    }
    return res.status(200).json(result);
  } catch (error) {
    console.error('Error sending OTP email:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to send OTP email',
      error: error.message
    });
  }
};

/**
 * Send Cash on Delivery (COD) Verification OTP
 * POST /api/v1/orders/send-cod-otp
 */
export const sendCodOtp = async (req, res) => {
  try {
    const callerId = requireAuthenticatedUser(req, res);
    if (!callerId) return;

    const { email, phone, name } = req.body;
    const targetEmail = (email || '').trim().toLowerCase();
    const targetPhone = (phone || '').trim();
    const destination = targetEmail || targetPhone;

    if (!destination) {
      return res.status(400).json({
        success: false,
        message: 'Email or Mobile Number is required for COD verification.'
      });
    }

    const key = `${callerId}:${destination}`;
    const existing = await prisma.codOtpVerification.findUnique({
      where: { lookupKey: key }
    });

    // 30-second cooldown check
    const lastSentMs = existing?.lastSentAt ? new Date(existing.lastSentAt).getTime() : 0;
    if (lastSentMs && Date.now() - lastSentMs < COD_OTP_RESEND_COOLDOWN_MS) {
      const waitSeconds = Math.ceil((COD_OTP_RESEND_COOLDOWN_MS - (Date.now() - lastSentMs)) / 1000);
      return res.status(429).json({
        success: false,
        message: `Please wait ${waitSeconds} seconds before requesting a new OTP.`
      });
    }

    // 6-digit cryptographically random OTP
    const otp = crypto.randomInt(100000, 1000000).toString();
    const expiresAt = new Date(Date.now() + COD_OTP_TTL_MS);
    const now = new Date();

    await prisma.codOtpVerification.upsert({
      where: { lookupKey: key },
      update: {
        email: targetEmail || null,
        phone: targetPhone || null,
        otp,
        expiresAt,
        lastSentAt: now,
        attempts: 0,
        verified: false,
        verificationToken: null,
      },
      create: {
        lookupKey: key,
        email: targetEmail || null,
        phone: targetPhone || null,
        otp,
        expiresAt,
        lastSentAt: now,
        attempts: 0,
        verified: false,
        verificationToken: null,
      },
    });

    // Send via SMTP Email if email provided
    let emailSent = false;
    if (targetEmail && !targetEmail.endsWith('@customer.meesho')) {
      try {
        const sender = process.env.EMAIL_FROM || `"MShoppy Orders" <${process.env.SMTP_USER || 'pramodlodhi2003born@gmail.com'}>`;
        await transporter.sendMail({
          from: sender,
          to: targetEmail,
          subject: `🔐 ${otp} is your Cash on Delivery (COD) Verification Code - MShoppy`,
          html: `<!DOCTYPE html>
<html>
<body style="font-family: -apple-system, BlinkMacSystemFont, sans-serif; background: #fdf2f4; padding: 24px; margin: 0;">
  <div style="max-width: 480px; margin: 0 auto; background: #ffffff; border-radius: 16px; padding: 32px 24px; border: 1px solid #ffe2e8; box-shadow: 0 4px 16px rgba(183,0,77,0.08);">
    <div style="text-align: center; margin-bottom: 20px;">
      <span style="background: #b7004d; color: #ffffff; padding: 4px 14px; border-radius: 20px; font-size: 11px; font-weight: 800; text-transform: uppercase;">COD Verification</span>
      <h2 style="margin: 12px 0 4px 0; font-size: 22px; color: #0f172a;">Verify Your Cash on Delivery Order</h2>
      <p style="margin: 0; font-size: 13px; color: #64748b;">Hello ${name || 'Shopper'}, use the OTP below to confirm your order.</p>
    </div>
    <div style="background: #fff5f7; border: 2px dashed #f472b6; border-radius: 12px; padding: 18px; text-align: center; margin: 20px 0;">
      <span style="font-size: 32px; font-weight: 900; letter-spacing: 6px; color: #b7004d; font-family: monospace;">${otp}</span>
    </div>
    <p style="font-size: 12px; color: #64748b; text-align: center; line-height: 1.5; margin: 0;">
      This OTP is valid for <strong>10 minutes</strong>. Never share this code with anyone. If you did not initiate this order, please ignore this email.
    </p>
  </div>
</body>
</html>`
        });
        emailSent = true;
      } catch (mailErr) {
        console.warn('⚠️ COD OTP Email dispatch error:', mailErr.message);
      }
    }

    console.log(`🔐 [COD OTP] Generated for ${key} (Email dispatched: ${emailSent})`);

    return res.status(200).json({
      success: true,
      message: `Verification code sent to ${destination}`,
      emailSent,
      resendCooldown: 30,
      devOtp: process.env.NODE_ENV !== 'production' ? otp : undefined
    });
  } catch (err) {
    console.error('Error sending COD OTP:', err);
    return res.status(500).json({ success: false, message: 'Failed to dispatch COD OTP', error: err.message });
  }
};

/**
 * Verify Cash on Delivery (COD) OTP
 * POST /api/v1/orders/verify-cod-otp
 */
export const verifyCodOtp = async (req, res) => {
  try {
    const callerId = requireAuthenticatedUser(req, res);
    if (!callerId) return;

    const { email, phone, otp } = req.body;
    const targetEmail = (email || '').trim().toLowerCase();
    const targetPhone = (phone || '').trim();
    const inputOtp = String(otp ?? '').trim();

    const contactKey = targetEmail || targetPhone;
    if (!contactKey || !inputOtp) {
      return res.status(400).json({ success: false, message: 'Contact info and 6-digit OTP are required.' });
    }

    const key = `${callerId}:${contactKey}`;
    const record = await prisma.codOtpVerification.findUnique({
      where: { lookupKey: key }
    });
    if (!record) {
      return res.status(400).json({ success: false, message: 'No OTP requested for this contact or it has expired. Please request a new code.' });
    }

    if (Date.now() > new Date(record.expiresAt).getTime()) {
      await prisma.codOtpVerification.delete({ where: { lookupKey: key } }).catch(() => {});
      return res.status(400).json({ success: false, message: 'This OTP has expired. Please request a new one.' });
    }

    const currentAttempts = Number(record.attempts || 0);
    if (currentAttempts >= MAX_COD_OTP_ATTEMPTS) {
      await prisma.codOtpVerification.delete({ where: { lookupKey: key } }).catch(() => {});
      return res.status(429).json({ success: false, message: 'Too many invalid attempts. Please request a new code.' });
    }

    const expectedOtp = String(record.otp || '').trim();
    const otpMatches =
      inputOtp.length === expectedOtp.length &&
      inputOtp.length > 0 &&
      crypto.timingSafeEqual(Buffer.from(inputOtp, 'utf8'), Buffer.from(expectedOtp, 'utf8'));

    if (!otpMatches) {
      const nextAttempts = currentAttempts + 1;
      if (nextAttempts >= MAX_COD_OTP_ATTEMPTS) {
        await prisma.codOtpVerification.delete({ where: { lookupKey: key } }).catch(() => {});
        return res.status(429).json({ success: false, message: 'Too many invalid attempts. Please request a new code.' });
      }
      await prisma.codOtpVerification.update({
        where: { lookupKey: key },
        data: { attempts: { increment: 1 } },
      });
      return res.status(400).json({ success: false, message: 'Invalid verification code. Please check and try again.' });
    }

    const verificationToken = `cod_verified_${crypto.randomBytes(16).toString('hex')}`;
    await prisma.codOtpVerification.update({
      where: { lookupKey: key },
      data: {
        verified: true,
        verificationToken,
      },
    });

    return res.status(200).json({
      success: true,
      verified: true,
      message: 'Cash on Delivery order successfully verified!',
      token: verificationToken
    });
  } catch (err) {
    console.error('Error verifying COD OTP:', err);
    return res.status(500).json({ success: false, message: 'Failed to verify OTP', error: err.message });
  }
};

/**
 * Manual Admin / Operational trigger: Resend Order Dispatched (SHIPPED) Email
 * POST /api/orders/:id/resend-dispatch-email
 */
export const resendDispatchEmail = async (req, res) => {
  try {
    if (!assertHasRole(req, res, ['ADMIN', 'SUPPLIER', 'LOGISTICS_MANAGER', 'LOGISTICS_ADMIN', 'WAREHOUSE_MANAGER'])) {
      return;
    }

    const { id } = req.params;
    const { customEmail, courierPartner, trackingNumber, trackingUrl, recipientName } = req.body || {};

    const order = await prisma.order.findUnique({
      where: { id },
      include: { items: { include: { product: true } } }
    });
    if (!assertOperationalOrderAccess(req, res, order, { allowSupplierOwner: true, allowLogisticsManager: true })) {
      return;
    }

    const allowCustomEmail = isAdminUser(req) || ['LOGISTICS_MANAGER', 'LOGISTICS_ADMIN', 'WAREHOUSE_MANAGER'].includes(getAuthenticatedUserRole(req));

    const result = await sendOrderDispatchedEmail({
      orderId: id,
      courierPartner,
      trackingNumber,
      trackingUrl,
      customEmail: allowCustomEmail ? customEmail : undefined,
      recipientName
    });

    if (!result.success) {
      return res.status(400).json(result);
    }

    return res.status(200).json({
      success: true,
      message: `Dispatch alert email successfully sent to ${result.sentTo}`,
      data: result
    });
  } catch (error) {
    console.error('Error resending dispatch email:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to resend dispatch email',
      error: error.message
    });
  }
};

/**
 * Manual Admin / Operational trigger: Resend Out for Delivery OTP Email
 * POST /api/orders/:id/resend-delivery-otp
 */
export const resendDeliveryOtpEmail = async (req, res) => {
  try {
    if (!assertHasRole(req, res, ['ADMIN', 'DRIVER', 'LOGISTICS_MANAGER', 'LOGISTICS_ADMIN', 'WAREHOUSE_MANAGER'])) {
      return;
    }

    const { id } = req.params;
    const { customEmail, otp, recipientName, slotLabel } = req.body || {};

    const order = await prisma.order.findUnique({
      where: { id },
      include: { deliveryTask: true, logisticsShipments: true }
    });
    if (!assertOperationalOrderAccess(req, res, order, { allowAssignedDriver: true, allowLogisticsManager: true })) {
      return;
    }

    const allowCustomEmail = isAdminUser(req) || ['LOGISTICS_MANAGER', 'LOGISTICS_ADMIN', 'WAREHOUSE_MANAGER'].includes(getAuthenticatedUserRole(req));

    const result = await sendOrderOutForDeliveryEmail({
      orderId: id,
      otp,
      customEmail: allowCustomEmail ? customEmail : undefined,
      recipientName,
      slotLabel
    });

    if (!result.success) {
      return res.status(400).json(result);
    }

    return res.status(200).json({
      success: true,
      message: `Delivery OTP email successfully sent to ${result.sentTo} (OTP: ${result.otp})`,
      data: result
    });
  } catch (error) {
    console.error('Error resending delivery OTP email:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to resend delivery OTP email',
      error: error.message
    });
  }
};

export const submitReturnRequest = async (req, res) => {
  try {
    const callerId = requireAuthenticatedUser(req, res);
    if (!callerId) return;

    const {
      orderId,
      reason,
      subReason,
      images,
      actionType = 'return',
      exchangeSize,
      refundMethod,
      upiId,
      bankDetails,
      slot
    } = req.body;

    if (!orderId) {
      return res.status(400).json({ success: false, message: 'Order ID is required' });
    }

    const order = await prisma.order.findUnique({
      where: { id: orderId }
    });

    if (!assertOrderAccess(req, res, order)) return;

    const reasonParts = [];
    if (reason) reasonParts.push(reason);
    if (subReason) reasonParts.push(subReason);
    if (actionType === 'exchange' && exchangeSize) reasonParts.push(`Exchange Size: ${exchangeSize}`);
    if (refundMethod === 'upi' && upiId) reasonParts.push(`UPI: ${upiId}`);
    if (slot) reasonParts.push(`Pickup Slot: ${slot}`);

    const finalReason = reasonParts.join(' | ') || 'Customer Return Request';

    // Sanitize image URLs/filenames to pure string array (Prisma requires String[])
    // Disallow local browser blob: URLs as they cannot be viewed across sessions/devices
    const cleanImages = Array.isArray(images)
      ? images
          .map((img) => {
            if (typeof img === 'string') return img.trim();
            if (img && typeof img === 'object') return (img.url || img.remoteUrl || img.name || '').trim();
            return '';
          })
          .filter((img) => img && !img.startsWith('blob:'))
      : [];

    // Upsert return request in PostgreSQL database
    const returnReq = await prisma.returnRequest.upsert({
      where: { orderId: orderId },
      update: {
        reason: finalReason,
        status: 'requested',
        images: cleanImages,
      },
      create: {
        orderId: orderId,
        reason: finalReason,
        status: 'requested',
        images: cleanImages,
      }
    });

    // Update order status to RETURN_REQUESTED
    await prisma.order.update({
      where: { id: orderId },
      data: { orderStatus: 'RETURN_REQUESTED' }
    });

    return res.status(200).json({
      success: true,
      message: 'Return request registered successfully in database',
      data: returnReq
    });
  } catch (error) {
    console.error('Error creating return request:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to submit return request',
      error: error.message
    });
  }
};

