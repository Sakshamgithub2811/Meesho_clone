import crypto from 'node:crypto';
import prisma from '../config/prisma.js';
import { restoreCatalogStockInTx } from '../utils/catalogStock.util.js';
import transporter from '../config/emailTransporter.js';
import { escapeHtml, normalizeEmail, normalizeShippingAddress } from '../utils/customerInput.util.js';
import { calculateCouponDiscount } from './coupon.controller.js';
import { getReferralCouponDiscount, recordReferralCouponRedemption } from '../utils/referralCoupon.util.js';
import {
  sendOrderConfirmationEmail,
  sendOrderDispatchedEmail,
  sendOrderOutForDeliveryEmail,
  sendOrderDeliveredEmail
} from '../utils/emailTemplates.js';
import { broadcastNewOrderToSuppliers } from '../utils/orderBroadcaster.util.js';
import {
  ensureWalletInTx,
  findAffiliateByReferralCode,
  creditAffiliateMarginIdempotent,
  clawbackAffiliateMarginInTx,
  resolveOrderAffiliateSettlement,
  awardReferralBonusOnDeliveryInTx,
} from '../utils/affiliateSettlement.util.js';
import {
  requireAuthenticatedUser,
  getAuthenticatedUserId,
  resolveTargetUserId,
  assertHasRole,
  assertOrderAccess,
  assertOperationalOrderAccess,
  isAdminUser,
  getAuthenticatedUserRole,
  ensureAuthenticatedProfile,
} from '../middlewares/ownership.middleware.js';
import { isValidTransition } from '../services/logistics/trackingStateMachine.js';
import { calculateServerShippingQuote } from '../services/logistics/rateEngine.service.js';
import {
  hasVerifiedOrderDelivery,
  pickPrimaryForwardShipment,
  resolveOrPersistForwardShipmentOtp,
} from '../utils/shipmentOtp.util.js';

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

function formatOrderWithShipment(order, { includeOtp = true } = {}) {
  if (!order) return order;
  const shipments = Array.isArray(order.logisticsShipments) ? order.logisticsShipments : [];
  const primaryShipment = pickPrimaryForwardShipment(shipments);
  const rawOtp =
    primaryShipment && primaryShipment.status !== 'CANCELLED'
      ? (String(primaryShipment.deliveryOtp || '').trim() || null)
      : null;
  const exposedOtp = includeOtp ? rawOtp : null;

  let parsedAddr = order.shippingAddress;
  if (typeof parsedAddr === 'string') {
    try {
      parsedAddr = JSON.parse(parsedAddr);
    } catch {
      parsedAddr = {};
    }
  }
  const addrObj = parsedAddr && typeof parsedAddr === 'object' ? parsedAddr : {};

  const sanitizedShipments = shipments.map((s) => {
    if (!s || includeOtp) return s;
    const { deliveryOtp: _omitted, ...rest } = s;
    return rest;
  });

  return {
    ...order,
    logisticsShipments: sanitizedShipments,
    deliveryOtp: exposedOtp,
    awb: primaryShipment?.awbNumber || addrObj.awb || addrObj.trackingNumber || null,
    shipmentStatus: primaryShipment?.status || null,
    shipment: primaryShipment
      ? {
          id: primaryShipment.id,
          shipmentNumber: primaryShipment.shipmentNumber || null,
          awbNumber: primaryShipment.awbNumber || null,
          status: primaryShipment.status || null,
          shipmentType: primaryShipment.shipmentType || 'FORWARD',
          deliveryOtp: exposedOtp,
          estimatedDeliveryDate: primaryShipment.estimatedDeliveryDate || null,
          actualDeliveryDate: primaryShipment.actualDeliveryDate || null,
          partner: primaryShipment.partner || null,
          trackingEvents: Array.isArray(primaryShipment.trackingEvents)
            ? primaryShipment.trackingEvents
            : [],
        }
      : null,
  };
}

async function releaseWarehouseStockInTx(tx, warehouseId, items = []) {
  if (!tx?.logisticsWarehouseStock?.findMany || !warehouseId || !Array.isArray(items) || items.length === 0) {
    return;
  }

  const qtyByProduct = new Map();
  for (const item of items) {
    const pid = item?.productId;
    const qty = Math.max(0, parseInt(item?.quantity, 10) || 0);
    if (!pid || qty <= 0) continue;
    qtyByProduct.set(pid, (qtyByProduct.get(pid) || 0) + qty);
  }

  for (const [productId, totalQty] of qtyByProduct.entries()) {
    const stockRows = await tx.logisticsWarehouseStock.findMany({
      where: { warehouseId, productId, reservedStock: { gt: 0 } },
    });
    let remaining = totalQty;
    for (const row of stockRows || []) {
      if (remaining <= 0) break;
      const reserved = Math.max(0, Number(row.reservedStock || 0));
      const releaseQty = Math.min(remaining, reserved);
      if (releaseQty <= 0) continue;

      if (typeof tx.logisticsWarehouseStock.updateMany === 'function') {
        const upd = await tx.logisticsWarehouseStock.updateMany({
          where: { id: row.id, reservedStock: { gte: releaseQty } },
          data: {
            reservedStock: { decrement: releaseQty },
            availableStock: { increment: releaseQty },
          },
        });
        if (upd?.count > 0) {
          remaining -= releaseQty;
        }
      } else if (typeof tx.logisticsWarehouseStock.update === 'function') {
        await tx.logisticsWarehouseStock.update({
          where: { id: row.id },
          data: {
            reservedStock: { decrement: releaseQty },
            availableStock: { increment: releaseQty },
          },
        });
        remaining -= releaseQty;
      }
    }
  }
}

export async function cancelOrderShipmentsAndReleaseStockInTx(
  tx,
  orderId,
  { reason = '', items = null } = {}
) {
  const orderShipments = tx?.logisticsShipment?.findMany
    ? await tx.logisticsShipment.findMany({
        where: { orderId, isDeleted: false },
        include: { items: true, warehouse: true },
      })
    : [];
  const forwardShipments = (orderShipments || []).filter(
    (s) => s && !s.isDeleted && !s.isReverse && (!s.shipmentType || s.shipmentType === 'FORWARD')
  );

  for (const shipment of forwardShipments) {
    if (shipment.status === 'CANCELLED') continue;
    if (shipment.status === 'DELIVERED') {
      throw new HttpOrderError(
        400,
        'Delivered orders cannot be cancelled. You can request a return or exchange instead.'
      );
    }
    if (shipment.status === 'OUT_FOR_DELIVERY' || !isValidTransition(shipment.status, 'CANCELLED')) {
      throw new HttpOrderError(
        400,
        `Order cannot be cancelled because shipment ${shipment.shipmentNumber || shipment.id} is already ${shipment.status}.`
      );
    }
  }

  let fallbackReleased = false;
  for (const shipment of forwardShipments) {
    if (shipment.status === 'CANCELLED') continue;

    if (typeof tx.logisticsShipment?.updateMany === 'function') {
      const upd = await tx.logisticsShipment.updateMany({
        where: { id: shipment.id, status: shipment.status },
        data: { status: 'CANCELLED' },
      });
      if (!upd || upd.count === 0) {
        throw new HttpOrderError(
          409,
          `Shipment ${shipment.shipmentNumber || shipment.id} changed status concurrently and could not be cancelled.`
        );
      }
    } else if (typeof tx.logisticsShipment?.update === 'function') {
      await tx.logisticsShipment.update({
        where: { id: shipment.id },
        data: { status: 'CANCELLED' },
      });
    }

    if (tx.shipmentTrackingEvent?.create) {
      await tx.shipmentTrackingEvent.create({
        data: {
          shipmentId: shipment.id,
          status: 'CANCELLED',
          eventName: 'SHIPMENT_CANCELLED',
          location: shipment.warehouse?.city
            ? `${shipment.warehouse.city}${shipment.warehouse.state ? `, ${shipment.warehouse.state}` : ''}`
            : 'Fulfillment Hub',
          description: `Shipment cancelled upon order cancellation${reason ? ` (${reason})` : ''}.`,
          source: 'SYSTEM',
        },
      });
    }

    const hasShipmentItems = Array.isArray(shipment.items) && shipment.items.length > 0;
    if (hasShipmentItems) {
      await releaseWarehouseStockInTx(tx, shipment.warehouseId, shipment.items);
    } else if (!fallbackReleased && Array.isArray(items) && items.length > 0) {
      fallbackReleased = true;
      await releaseWarehouseStockInTx(tx, shipment.warehouseId, items);
    }
  }

  if (tx?.deliveryTask?.updateMany) {
    await tx.deliveryTask.updateMany({
      where: { orderId },
      data: { status: 'CANCELLED' },
    });
  }

  if (typeof tx.orderItem?.findMany === 'function') {
    await restoreCatalogStockInTx(tx, orderId);
  }
  return forwardShipments;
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

    // Enforce strict payment method boundary: online gateway methods must verify via Razorpay /payments/verify
    const rawMethod = (paymentMethod || 'COD').toString().toUpperCase().trim();
    if (['UPI', 'CARD', 'NETBANKING', 'ONLINE', 'RAZORPAY', 'PREPAID'].includes(rawMethod)) {
      return res.status(400).json({
        success: false,
        message: 'Online prepaid orders must be verified via /api/v1/payments/verify',
      });
    }
    if (!['COD', 'WALLET'].includes(rawMethod)) {
      return res.status(400).json({
        success: false,
        message: `Unsupported paymentMethod '${rawMethod}'. Allowed: COD, WALLET`,
      });
    }
    const validPaymentMethod = rawMethod;

    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ success: false, message: 'Order items are required' });
    }

    if (!shippingAddress) {
      return res.status(400).json({ success: false, message: 'Shipping address is required' });
    }

    let parsedShippingAddress = normalizeShippingAddress(shippingAddress);
    if (!parsedShippingAddress || !Object.keys(parsedShippingAddress).length) {
      return res.status(400).json({ success: false, message: 'Invalid shipping address' });
    }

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
      : normalizeEmail(req.body.customerEmail || parsedShippingAddress.email);

    await ensureAuthenticatedProfile(prisma, userId, {
      email: req.user?.email,
      fullName: req.user?.fullName,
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

    }

    // Server-side authoritative price verification & stock check
    const productIds = items.map(it => it.productId).filter(Boolean);
    const dbProducts = await prisma.product.findMany({
      where: { id: { in: productIds } }
    });
    const productMap = new Map(dbProducts.map(p => [p.id, p]));

    let authoritativeTotal = 0;
    let catalogSubtotal = 0;
    const validatedItems = [];

    for (const item of items) {
      const product = productMap.get(item.productId);
      if (!product) {
        return res.status(404).json({
          success: false,
          message: `Product with ID ${item.productId} was not found.`
        });
      }

      if (product.isDeleted || product.isActive === false || (product.approvalStatus && product.approvalStatus !== 'APPROVED')) {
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
      catalogSubtotal += baseProductPrice * qty;
      authoritativeTotal += unitPrice * qty;

      validatedItems.push({
        productId: product.id,
        quantity: qty,
        price: unitPrice,
        supplierCostSnapshot: baseProductPrice,
        marginAmountSnapshot: Math.max(0, unitPrice - baseProductPrice),
        size: item.size || 'Free Size'
      });
    }

    let finalOrderTotal = authoritativeTotal;
    const cleanCouponCode = typeof couponCode === 'string' && couponCode.trim() ? couponCode.trim().toUpperCase() : '';
    let dbCoupon = null;
    let referralCouponDiscount = 0;
    if (cleanCouponCode) {
      if (prisma.coupon?.findUnique) {
        dbCoupon = await prisma.coupon.findUnique({ where: { code: cleanCouponCode } });
      }
      const rawDiscount = Number(await calculateCouponDiscount(cleanCouponCode, catalogSubtotal, { userId, client: prisma })) || 0;
      const discount = Math.min(catalogSubtotal, Math.max(0, rawDiscount));
      if (!dbCoupon) referralCouponDiscount = discount;
      finalOrderTotal = Math.max(0, authoritativeTotal - discount);
    }
    const isDbCoupon = Boolean(dbCoupon) || Boolean(cleanCouponCode && !prisma.coupon?.findUnique);

    const totalItemQty = validatedItems.reduce((sum, it) => sum + (it.quantity || 1), 0);
    const shippingQuote = await calculateServerShippingQuote(prisma, {
      destinationPincode: parsedShippingAddress?.pincode || parsedShippingAddress?.pin,
      subtotal: catalogSubtotal,
      weightKg: Math.max(0.5, totalItemQty * 0.5),
      paymentMethod: validPaymentMethod,
    });

    // Resolve affiliate referral attribution & charge directMargin before finalizing order total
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

    let affiliateProfile = null;
    if (cleanRef) {
      affiliateProfile = await findAffiliateByReferralCode(prisma, cleanRef, userId);
    }

    const extraDirectMargin = calculatedMargin === 0 && directMargin > 0 && cleanRef && affiliateProfile ? directMargin : 0;
    const commissionAmount = affiliateProfile ? Math.round(Math.max(0, calculatedMargin + extraDirectMargin)) : 0;

    finalOrderTotal = Math.max(
      0,
      Math.round((finalOrderTotal + shippingQuote.shippingFee + extraDirectMargin) * 100) / 100
    );
    parsedShippingAddress = {
      ...parsedShippingAddress,
      shippingFee: shippingQuote.shippingFee,
      shippingQuoteSource: shippingQuote.source,
      ...(affiliateProfile
        ? {
            referralCode: cleanRef,
            affiliateId: affiliateProfile.id,
            ...(commissionAmount > 0 ? { resellerMargin: commissionAmount } : {}),
          }
        : {}),
    };

    // Atomic transaction: require & consume COD OTP token / debit WALLET, decrement stock, guard coupon, create order, clear cart
    const order = await prisma.$transaction(async (tx) => {
      // 0. Mandatory atomic single-use COD verification consumption or atomic WALLET debit
      const otpModel = tx.codOtpVerification || prisma.codOtpVerification;
      const rawProvidedToken = req.body.codVerificationToken ?? req.body.verificationToken ?? req.body.codOtpToken;
      const providedCodToken = typeof rawProvidedToken === 'string' ? rawProvidedToken.trim() : '';

      if (validPaymentMethod === 'COD') {
        if (!providedCodToken) {
          throw new HttpOrderError(400, 'COD OTP verification token is required to place a Cash on Delivery order.');
        }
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
      }

      let walletPaid = false;
      let debitedWalletId = null;
      if (validPaymentMethod === 'WALLET') {
        if (!Number.isFinite(finalOrderTotal) || finalOrderTotal <= 0) {
          throw new HttpOrderError(400, 'Wallet order total must be greater than zero.');
        }
        const userWallet = tx.wallet?.findUnique
          ? await tx.wallet.findUnique({ where: { userId } })
          : null;
        if (!userWallet || typeof tx.wallet?.updateMany !== 'function') {
          throw new HttpOrderError(400, 'Insufficient wallet balance to complete this order.');
        }
        const debitRes = await tx.wallet.updateMany({
          where: { id: userWallet.id, balance: { gte: finalOrderTotal } },
          data: { balance: { decrement: finalOrderTotal } },
        });
        if (!debitRes || debitRes.count === 0) {
          throw new HttpOrderError(400, 'Insufficient wallet balance to complete this order.');
        }
        walletPaid = true;
        debitedWalletId = userWallet.id;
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

      if (referralCouponDiscount > 0) {
        const discount = await getReferralCouponDiscount(tx, cleanCouponCode, catalogSubtotal, userId);
        if (discount !== referralCouponDiscount) {
          throw new HttpOrderError(409, 'This first-order referral discount is no longer available.');
        }
      }

      // 2. Atomic conditional coupon usage guard & increment
      if (cleanCouponCode && isDbCoupon && tx.coupon?.updateMany) {
        const now = new Date();
        const currentCoupon = tx.coupon.findUnique
          ? await tx.coupon.findUnique({ where: { code: cleanCouponCode } })
          : dbCoupon;
        if (!currentCoupon) {
          throw new HttpOrderError(400, `Coupon "${cleanCouponCode}" is no longer available.`);
        }
        const couponWhere = {
          code: cleanCouponCode,
          isActive: true,
          ...(currentCoupon.expiresAt ? { expiresAt: { gt: now } } : {}),
          ...(currentCoupon.usageLimit !== null && currentCoupon.usageLimit !== undefined
            ? { usedCount: { lt: currentCoupon.usageLimit } }
            : {}),
        };
        const couponUpdate = await tx.coupon.updateMany({
          where: couponWhere,
          data: { usedCount: { increment: 1 } },
        });
        if (!couponUpdate || couponUpdate.count === 0) {
          throw new HttpOrderError(
            400,
            `Coupon "${cleanCouponCode}" has expired, is inactive, or has reached its usage limit.`
          );
        }
      }

      // 3. Create the order with verified pricing & payment status
      const newOrder = await tx.order.create({
        data: {
          userId,
          totalAmount: finalOrderTotal,
          shippingAddress: parsedShippingAddress,
          paymentMethod: validPaymentMethod,
          paymentStatus: validPaymentMethod === 'WALLET' && walletPaid ? 'PAID' : 'PENDING',
          orderStatus: 'ORDERED',
          items: {
            create: validatedItems.map(item => ({
              productId: item.productId,
              quantity: item.quantity,
              price: item.price,
              supplierCostSnapshot: item.supplierCostSnapshot,
              marginAmountSnapshot: item.marginAmountSnapshot,
              catalogStockDeducted: true,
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
          user: { select: { id: true, fullName: true, email: true } }
        }
      });

      if (referralCouponDiscount > 0) {
        await recordReferralCouponRedemption(tx, userId, newOrder.id, cleanCouponCode);
      }

      if (walletPaid && debitedWalletId && tx.walletTransaction?.create) {
        await tx.walletTransaction.create({
          data: {
            walletId: debitedWalletId,
            orderId: newOrder.id,
            amount: finalOrderTotal,
            type: 'debit',
            description: `Wallet Payment for Order #${newOrder.id.slice(-6).toUpperCase()}`,
          },
        });
      }

      // 4. Clear cart for this user atomically
      await tx.cartItem.deleteMany({
        where: { userId }
      });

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
          });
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
        returnRequest: true,
        logisticsShipments: {
          where: { isDeleted: false },
          orderBy: { createdAt: 'desc' },
          include: {
            partner: { select: { id: true, name: true, partnerCode: true, trackingUrlTemplate: true } },
            trackingEvents: { orderBy: { eventTime: 'desc' } },
          },
        },
      },
      orderBy: { createdAt: 'desc' }
    });

    const callerId = getAuthenticatedUserId(req);
    const includeOtp = isAdminUser(req) || targetUserId === callerId;
    const formattedOrders = orders.map((order) => formatOrderWithShipment(order, { includeOtp }));

    return res.status(200).json({
      success: true,
      count: formattedOrders.length,
      data: formattedOrders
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
        returnRequest: true,
        logisticsShipments: {
          where: { isDeleted: false },
          orderBy: { createdAt: 'desc' },
          include: {
            partner: { select: { id: true, name: true, partnerCode: true, trackingUrlTemplate: true } },
            trackingEvents: { orderBy: { eventTime: 'desc' } },
          },
        },
      }
    });

    if (!assertOrderAccess(req, res, order, { allowSupplierOwner: true })) return;

    const callerId = getAuthenticatedUserId(req);
    const includeOtp = isAdminUser(req) || order.userId === callerId;

    return res.status(200).json({
      success: true,
      data: formatOrderWithShipment(order, { includeOtp })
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
      const fresh = await tx.order.findUnique({
        where: { id },
        include: { items: { include: { product: true } } },
      });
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

      const shipping = typeof fresh.shippingAddress === 'string' ? JSON.parse(fresh.shippingAddress) : fresh.shippingAddress;
      if (shipping?.wholesaleCost != null) {
        throw new HttpOrderError(409, 'Use the dropshipper cancellation workflow');
      }

      // Guard and cancel un-dispatched forward shipments, log tracking events, release reserved warehouse stock BEFORE mutating order
      const forwardShipments = await cancelOrderShipmentsAndReleaseStockInTx(tx, id, {
        reason,
        items: fresh.items || [],
      });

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
      if (tx.orderItem?.updateMany) {
        await tx.orderItem.updateMany({
          where: { orderId: id },
          data: { itemStatus: 'CANCELLED' }
        });
      }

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

      const updatedShipments = tx.logisticsShipment?.findMany
        ? await tx.logisticsShipment.findMany({
            where: { orderId: id, isDeleted: false },
            orderBy: { createdAt: 'desc' },
          })
        : forwardShipments.map((s) => ({ ...s, status: 'CANCELLED' }));

      return {
        ...cancelledOrder,
        logisticsShipments: updatedShipments,
      };
    }, { isolationLevel: 'Serializable' });

    return res.status(200).json({
      success: true,
      message: 'Order cancelled successfully',
      data: formatOrderWithShipment(updated, { includeOtp: true })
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

    const txOutcome = await prisma.$transaction(async (tx) => {
      const currentOrder = await tx.order.findUnique({ where: { id } });
      if (!currentOrder) {
        throw new HttpOrderError(404, 'Order not found');
      }
      if (upperStatus === 'DELIVERED' && currentOrder.orderStatus !== 'DELIVERED' &&
          !(await hasVerifiedOrderDelivery(tx, id))) {
        throw new HttpOrderError(409, 'Verified courier proof of delivery is required');
      }
      if (upperStatus === 'CANCELLED') {
        throw new HttpOrderError(409, 'Use the order cancellation workflow to cancel this order');
      }
      if (['REFUNDED', 'RETURNED'].includes(upperStatus) ||
          ['CANCELLED', 'RETURNED', 'REFUNDED'].includes(currentOrder.orderStatus)) {
        throw new HttpOrderError(409, 'Use the returns and refunds workflow for this order');
      }

      const updatedOrder = await tx.order.update({
        where: { id },
        data: {
          orderStatus: upperStatus,
          ...(upperStatus === 'DELIVERED' && currentOrder.paymentMethod === 'COD' && currentOrder.paymentStatus !== 'PAID'
            ? { paymentStatus: 'PAID' }
            : {})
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

      let resolvedOtp = null;
      if (upperStatus === 'OUT_FOR_DELIVERY') {
        const otpInfo = await resolveOrPersistForwardShipmentOtp(tx, id);
        resolvedOtp = otpInfo.deliveryOtp;
      }

      const shipments = tx.logisticsShipment?.findMany
        ? await tx.logisticsShipment.findMany({
            where: { orderId: id, isDeleted: false },
            orderBy: { createdAt: 'desc' },
          })
        : updatedOrder.logisticsShipments || [];

      return {
        updatedOrder: {
          ...updatedOrder,
          logisticsShipments: shipments,
        },
        resolvedOtp,
      };
    }, { isolationLevel: 'Serializable' });

    const { updatedOrder: updated, resolvedOtp } = txOutcome;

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

    // Auto-dispatch universal delivery verification OTP email using LogisticsShipment.deliveryOtp ONLY
    if (upperStatus === 'OUT_FOR_DELIVERY' && resolvedOtp) {
      sendOrderOutForDeliveryEmail({ order: updated, otp: resolvedOtp })
        .then((res) => console.log(`🚚 [Order ${id}] Automated OUT_FOR_DELIVERY OTP email sent to: ${res.sentTo} (OTP: ${res.otp})`))
        .catch((err) => console.warn(`⚠️ [Order ${id}] Automated OUT_FOR_DELIVERY OTP email error:`, err.message));
    }

    // Auto-dispatch delivery confirmation email if status is updated to DELIVERED
    if (upperStatus === 'DELIVERED') {
      sendOrderDeliveredEmail({ order: updated })
        .then((res) => console.log(`🎉 [Order ${id}] Automated DELIVERED email sent to: ${res.sentTo}`))
        .catch((err) => console.warn(`⚠️ [Order ${id}] Automated DELIVERED email error:`, err.message));
    }

    const callerRole = getAuthenticatedUserRole(req);
    const callerId = getAuthenticatedUserId(req);
    const includeOtp =
      isAdminUser(req) ||
      ['LOGISTICS_MANAGER', 'LOGISTICS_ADMIN', 'WAREHOUSE_MANAGER'].includes(callerRole) ||
      updated.userId === callerId;

    return res.status(200).json({
      success: true,
      message: `Order status successfully updated to ${upperStatus}`,
      data: formatOrderWithShipment(updated, { includeOtp })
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
  const isPickup = (type || '').toUpperCase().includes('PICKUP') || (type || '').toUpperCase().includes('RETURN');
  let finalOtp = null;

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
        user: true,
        returnRequest: true,
        logisticsShipments: {
          where: { isDeleted: false },
          orderBy: { createdAt: 'desc' },
        },
      }
    });

    if (!isPickup) {
      const persisted = await resolveOrPersistForwardShipmentOtp(prisma, orderId, {
        preloadedShipments: Array.isArray(orderDetails?.logisticsShipments)
          ? orderDetails.logisticsShipments
          : null,
      });
      finalOtp = persisted.deliveryOtp;
    } else {
      const revShipment = (orderDetails?.logisticsShipments || []).find(
        (s) => s && !s.isDeleted && (s.isReverse || s.shipmentType === 'REVERSE_PICKUP')
      );
      finalOtp = orderDetails?.returnRequest?.pickupOtp || revShipment?.deliveryOtp || otp || null;
    }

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
  } else {
    finalOtp = otp || null;
  }

  if (!finalOtp) {
    return {
      success: false,
      message: isPickup
        ? 'Pickup OTP has not been issued yet.'
        : 'Delivery OTP is pending dispatch — no active shipment OTP exists yet.',
      sentTo: null,
      otp: null,
    };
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
        const isOrderOwner = callerId === order.userId;
        const allowedEmails = [
          ...(isOrderOwner ? [req.user?.email] : []),
          order.user?.email,
          parsedShipping?.email,
        ]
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
    const targetEmail = normalizeEmail(email);
    const targetPhone = typeof phone === 'string' ? phone.trim() : '';
    const destination = targetEmail || targetPhone;

    if (!destination || (email && !targetEmail) || (name != null && (typeof name !== 'string' || name.length > 120))) {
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
        const sender = process.env.EMAIL_FROM || `"MShoppy Orders" <${process.env.SMTP_USER}>`;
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
      <p style="margin: 0; font-size: 13px; color: #64748b;">Hello ${escapeHtml(name || 'Shopper')}, use the OTP below to confirm your order.</p>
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
    const targetEmail = normalizeEmail(email);
    const targetPhone = typeof phone === 'string' ? phone.trim() : '';
    const inputOtp = typeof otp === 'string' || typeof otp === 'number' ? String(otp).trim() : '';

    const contactKey = targetEmail || targetPhone;
    if (!contactKey || (email && !targetEmail) || !/^\d{6}$/.test(inputOtp)) {
      return res.status(400).json({ success: false, message: 'Contact info and 6-digit OTP are required.' });
    }

    const key = `${callerId}:${contactKey}`;
    const outcome = await prisma.$transaction(async (tx) => {
      const otpModel = tx.codOtpVerification || prisma.codOtpVerification;
      const record = await otpModel.findUnique({
        where: { lookupKey: key }
      });
      if (!record) {
        return {
          status: 400,
          body: { success: false, message: 'No OTP requested for this contact or it has expired. Please request a new code.' }
        };
      }

      if (Date.now() > new Date(record.expiresAt).getTime()) {
        await (otpModel.deleteMany ? otpModel.deleteMany({ where: { lookupKey: key } }) : otpModel.delete({ where: { lookupKey: key } }));
        return {
          status: 400,
          body: { success: false, message: 'This OTP has expired. Please request a new one.' }
        };
      }

      const currentAttempts = Number(record.attempts || 0);
      if (currentAttempts >= MAX_COD_OTP_ATTEMPTS) {
        await (otpModel.deleteMany ? otpModel.deleteMany({ where: { lookupKey: key } }) : otpModel.delete({ where: { lookupKey: key } }));
        return {
          status: 429,
          body: { success: false, message: 'Too many invalid attempts. Please request a new code.' }
        };
      }

      const expectedOtp = String(record.otp || '').trim();
      const otpMatches =
        inputOtp.length === expectedOtp.length &&
        inputOtp.length > 0 &&
        crypto.timingSafeEqual(Buffer.from(inputOtp, 'utf8'), Buffer.from(expectedOtp, 'utf8'));

      if (!otpMatches) {
        if (typeof otpModel.updateMany === 'function') {
          const incremented = await otpModel.updateMany({
            where: {
              lookupKey: key,
              attempts: { lt: MAX_COD_OTP_ATTEMPTS - 1 },
            },
            data: { attempts: { increment: 1 } },
          });
          if (!incremented || incremented.count === 0) {
            await (otpModel.deleteMany ? otpModel.deleteMany({ where: { lookupKey: key } }) : otpModel.delete({ where: { lookupKey: key } }));
            return {
              status: 429,
              body: { success: false, message: 'Too many invalid attempts. Please request a new code.' }
            };
          }
        } else {
          const nextAttempts = currentAttempts + 1;
          if (nextAttempts >= MAX_COD_OTP_ATTEMPTS) {
            await otpModel.delete({ where: { lookupKey: key } });
            return {
              status: 429,
              body: { success: false, message: 'Too many invalid attempts. Please request a new code.' }
            };
          }
          await otpModel.update({
            where: { lookupKey: key },
            data: { attempts: { increment: 1 } },
          });
        }
        return {
          status: 400,
          body: { success: false, message: 'Invalid verification code. Please check and try again.' }
        };
      }

      const verificationToken = `cod_verified_${crypto.randomBytes(16).toString('hex')}`;
      await otpModel.update({
        where: { lookupKey: key },
        data: {
          verified: true,
          verificationToken,
        },
      });

      return {
        status: 200,
        body: {
          success: true,
          verified: true,
          message: 'Cash on Delivery order successfully verified!',
          token: verificationToken,
          data: {
            verified: true,
            token: verificationToken,
          }
        }
      };
    }, { isolationLevel: 'Serializable' });

    return res.status(outcome.status).json(outcome.body);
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

    const callerRole = getAuthenticatedUserRole(req);
    const canViewPlaintextOtp =
      isAdminUser(req) || ['LOGISTICS_MANAGER', 'LOGISTICS_ADMIN', 'WAREHOUSE_MANAGER'].includes(callerRole);
    const allowCustomEmail = canViewPlaintextOtp;

    const persisted = await resolveOrPersistForwardShipmentOtp(prisma, id, {
      preloadedShipments: Array.isArray(order?.logisticsShipments)
        ? order.logisticsShipments
        : null,
    });
    const resolvedOtp = persisted.deliveryOtp;

    if (!resolvedOtp) {
      return res.status(200).json({
        success: false,
        message: 'No active forward shipment or delivery OTP issued yet (pending dispatch).',
        data: { deliveryOtp: null }
      });
    }

    const result = await sendOrderOutForDeliveryEmail({
      orderId: id,
      otp: resolvedOtp,
      customEmail: allowCustomEmail ? customEmail : undefined,
      recipientName,
      slotLabel
    });

    if (!result.success) {
      return res.status(400).json(result);
    }

    if (!canViewPlaintextOtp) {
      const { otp: _omittedOtp, ...safeResult } = result;
      return res.status(200).json({
        success: true,
        message: `Delivery OTP email successfully sent to ${result.sentTo}`,
        data: safeResult
      });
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

