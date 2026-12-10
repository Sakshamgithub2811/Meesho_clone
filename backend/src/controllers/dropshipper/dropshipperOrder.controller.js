import crypto from 'node:crypto';
import prisma from '../../config/prisma.js';
import { findDropshipperProduct, reserveDropshipperProductInTx } from '../../utils/dropshipperCatalog.util.js';
import { cancelOrderShipmentsAndReleaseStockInTx } from '../order.controller.js';
import { paymentGateway } from '../payment.controller.js';
import { clawbackAffiliateMarginInTx } from '../../utils/affiliateSettlement.util.js';
import { 
  sendDropshipperOrderPushEmail, 
  sendCustomerWhiteLabelConfirmationEmail,
  sendOrderDispatchedEmail,
  sendOrderDeliveredMarginReleasedEmail 
} from '../../services/dropshipperEmail.service.js';
import {
  sendMarginCreditedPush,
  sendOrderDeliveredPush,
  sendOrderDispatchedPush
} from '../../services/fcm.service.js';
import {
  requireAuthenticatedUser,
  resolveTargetUserId,
  assertResourceOwnership,
  assertHasRole,
  isAdminUser,
  parsePrefixedHexId,
} from '../../middlewares/ownership.middleware.js';
import { calculateServerShippingQuote } from '../../services/logistics/rateEngine.service.js';

const SECURITY_RESERVE_TARGET = 5000;

class HttpDropshipperOrderError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.name = 'HttpDropshipperOrderError';
    this.statusCode = statusCode;
  }
}

async function verifyDropshipperRazorpayProof(
  tx,
  {
    userId,
    razorpayOrderId,
    razorpayPaymentId,
    razorpaySignature,
    expectedAmount,
    seenOrderIds = null,
    seenPaymentIds = null,
  }
) {
  const keySecret = typeof process.env.RAZORPAY_KEY_SECRET === 'string' ? process.env.RAZORPAY_KEY_SECRET.trim() : '';
  if (!keySecret) {
    throw new HttpDropshipperOrderError(400, 'Razorpay credentials not configured on server to verify prepaid payment.');
  }
  const expected = crypto
    .createHmac('sha256', keySecret)
    .update(`${razorpayOrderId}|${razorpayPaymentId}`)
    .digest('hex');
  const incoming = String(razorpaySignature || '').trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(incoming)) {
    throw new HttpDropshipperOrderError(400, 'Invalid Razorpay payment signature.');
  }
  const expectedBuf = Buffer.from(expected, 'hex');
  const actualBuf = Buffer.from(incoming, 'hex');
  if (expectedBuf.length !== actualBuf.length || !crypto.timingSafeEqual(expectedBuf, actualBuf)) {
    throw new HttpDropshipperOrderError(400, 'Invalid Razorpay payment signature.');
  }

  if (seenPaymentIds?.has(razorpayPaymentId) || seenOrderIds?.has(razorpayOrderId)) {
    throw new HttpDropshipperOrderError(409, 'This Razorpay payment has already been applied to another order.');
  }

  if (typeof tx?.order?.findFirst === 'function') {
    const existingReplay = await tx.order.findFirst({
      where: {
        OR: [
          { shippingAddress: { path: ['razorpayPaymentId'], equals: razorpayPaymentId } },
          { shippingAddress: { path: ['razorpayOrderId'], equals: razorpayOrderId } },
        ],
      },
      select: { id: true },
    });
    if (existingReplay) {
      throw new HttpDropshipperOrderError(409, 'This Razorpay payment has already been used for an order.');
    }
  }

  const rzp = paymentGateway?.getRazorpayClient?.();
  if (!rzp || typeof rzp.orders?.fetch !== 'function') {
    throw new HttpDropshipperOrderError(400, 'Razorpay gateway client not configured on server to verify payment state.');
  }

  let rzpOrder = null;
  try {
    rzpOrder = await rzp.orders.fetch(razorpayOrderId);
  } catch (err) {
    throw new HttpDropshipperOrderError(400, `Failed to verify Razorpay order: ${err?.error?.description || err?.message || 'Gateway error'}`);
  }
  if (!rzpOrder) {
    throw new HttpDropshipperOrderError(400, 'Razorpay order record not found.');
  }
  if (rzpOrder.notes?.userId && userId && rzpOrder.notes.userId !== userId) {
    throw new HttpDropshipperOrderError(403, 'Forbidden: Razorpay order belongs to a different user.');
  }
  if (rzpOrder.currency && String(rzpOrder.currency).toUpperCase() !== 'INR') {
    throw new HttpDropshipperOrderError(400, `Unsupported Razorpay currency: ${rzpOrder.currency}`);
  }

  const expectedPaise = Math.max(100, Math.round(Number(expectedAmount || 0) * 100));
  const paidPaise = Number(rzpOrder.amount_paid);
  if (!Number.isFinite(paidPaise) || paidPaise < expectedPaise || String(rzpOrder.status || '').toLowerCase() !== 'paid') {
    throw new HttpDropshipperOrderError(
      400,
      `Razorpay order payment incomplete or amount mismatch: paid ₹${(paidPaise || 0) / 100}, expected at least ₹${expectedPaise / 100}.`
    );
  }

  if (typeof rzp.payments?.fetch === 'function') {
    let rzpPayment = null;
    try {
      rzpPayment = await rzp.payments.fetch(razorpayPaymentId);
    } catch (err) {
      throw new HttpDropshipperOrderError(400, `Failed to verify Razorpay payment: ${err?.error?.description || err?.message || 'Gateway error'}`);
    }
    if (!rzpPayment) {
      throw new HttpDropshipperOrderError(400, 'Razorpay payment record not found.');
    }
    if (rzpPayment.order_id && rzpPayment.order_id !== razorpayOrderId) {
      throw new HttpDropshipperOrderError(400, 'Razorpay payment does not belong to the specified order.');
    }
    const paymentState = String(rzpPayment.status || '').toLowerCase();
    if (paymentState !== 'captured' && paymentState !== 'authorized') {
      throw new HttpDropshipperOrderError(400, `Razorpay payment is not captured or authorized (status: ${rzpPayment.status || 'unknown'}).`);
    }
    if (rzpPayment.currency && String(rzpPayment.currency).toUpperCase() !== 'INR') {
      throw new HttpDropshipperOrderError(400, `Unsupported Razorpay payment currency: ${rzpPayment.currency}`);
    }
    if (rzpPayment.amount !== undefined && Number(rzpPayment.amount) < expectedPaise) {
      throw new HttpDropshipperOrderError(400, 'Razorpay payment amount is below required wholesale settlement.');
    }
  }

  seenOrderIds?.add(razorpayOrderId);
  seenPaymentIds?.add(razorpayPaymentId);
  return { paidPaise };
}

async function resolveDropshipperPaymentInTx(
  tx,
  { userId, paymentMode, debitAmount, body, seenOrderIds = null, seenPaymentIds = null }
) {
  const normalizedMode = String(paymentMode || 'COD').trim().toUpperCase();
  if (normalizedMode === 'COD') {
    return { paymentMethod: 'COD', paymentStatus: 'PENDING', debitedWalletId: null, debitAmount: 0, paymentMeta: null };
  }

  const rzpOrderId = typeof body?.razorpayOrderId === 'string' ? body.razorpayOrderId.trim() : '';
  const rzpPaymentId = typeof body?.razorpayPaymentId === 'string' ? body.razorpayPaymentId.trim() : '';
  const rzpSig = typeof body?.razorpaySignature === 'string' ? body.razorpaySignature.trim() : '';

  if (rzpOrderId || rzpPaymentId || rzpSig) {
    if (!rzpOrderId || !rzpPaymentId || !rzpSig) {
      throw new HttpDropshipperOrderError(400, 'Incomplete Razorpay payment verification parameters.');
    }
    const { paidPaise } = await verifyDropshipperRazorpayProof(tx, {
      userId,
      razorpayOrderId: rzpOrderId,
      razorpayPaymentId: rzpPaymentId,
      razorpaySignature: rzpSig,
      expectedAmount: debitAmount,
      seenOrderIds,
      seenPaymentIds,
    });
    return {
      paymentMethod: 'UPI',
      paymentStatus: 'PAID',
      debitedWalletId: null,
      debitAmount: 0,
      paymentMeta: {
        razorpayOrderId: rzpOrderId,
        razorpayPaymentId: rzpPaymentId,
        razorpayAmountPaise: paidPaise,
        paymentGateway: 'RAZORPAY',
      },
    };
  }

  const wantsWallet =
    body?.payWithWallet === true ||
    String(body?.prepaidSettlementMethod || '').trim().toUpperCase() === 'WALLET';

  if (wantsWallet) {
    const cleanDebit = Math.max(0, Math.round(Number(debitAmount || 0) * 100) / 100);
    if (cleanDebit <= 0 || typeof tx?.wallet?.updateMany !== 'function') {
      throw new HttpDropshipperOrderError(402, 'Insufficient withdrawable wallet balance for prepaid settlement.');
    }
    const upd = await tx.wallet.updateMany({
      where: { userId, balance: { gte: cleanDebit + SECURITY_RESERVE_TARGET } },
      data: { balance: { decrement: cleanDebit } },
    });
    if (!upd || upd.count === 0) {
      throw new HttpDropshipperOrderError(
        402,
        'Insufficient withdrawable wallet balance (after ₹5,000 security reserve) for prepaid settlement.'
      );
    }
    const wallet = tx.wallet.findUnique ? await tx.wallet.findUnique({ where: { userId } }) : null;
    return {
      paymentMethod: 'WALLET',
      paymentStatus: 'PAID',
      debitedWalletId: wallet?.id || null,
      debitAmount: cleanDebit,
      paymentMeta: { paymentGateway: 'WALLET', walletDebitedAmount: cleanDebit },
    };
  }

  // Uncollected prepaid order: NEVER blindly mark PAID without verified gateway capture or atomic wallet debit
  return { paymentMethod: 'UPI', paymentStatus: 'PENDING', debitedWalletId: null, debitAmount: 0, paymentMeta: null };
}

async function resolveDefaultOriginPincode() {
  if (typeof prisma?.logisticsWarehouse?.findFirst !== 'function') return '110020';
  try {
    const wh = await prisma.logisticsWarehouse.findFirst({
      where: { isDeleted: false, isActive: true },
      select: { pincode: true },
    });
    return wh?.pincode || '110020';
  } catch {
    return '110020';
  }
}

/**
 * Shared ownership-enforcing order resolver for dropshipper order endpoints.
 * Supports full UUIDs and `DSP-` short IDs without scanning unrelated tenants or matching empty/short prefixes.
 */
async function resolveOwnedDropshipperOrder(req, res, orderId, include = undefined) {
  const callerId = requireAuthenticatedUser(req, res);
  if (!callerId) return null;

  const parsed = parsePrefixedHexId(orderId, 'DSP');
  if (!parsed.valid) {
    res.status(400).json({
      success: false,
      message: parsed.isPrefixed ? 'Invalid dropshipper order ID format' : 'orderId param is required',
    });
    return null;
  }

  let order = null;
  if (parsed.isPrefixed) {
    order = await prisma.order.findFirst({
      where: {
        id: { startsWith: parsed.hex, mode: 'insensitive' },
        ...(isAdminUser(req) ? {} : { userId: callerId }),
      },
      ...(include ? { include } : {}),
    });

    if (!order && !isAdminUser(req)) {
      const otherOrder = await prisma.order.findFirst({
        where: { id: { startsWith: parsed.hex, mode: 'insensitive' } },
        select: { id: true, userId: true },
      });
      if (otherOrder) {
        res.status(403).json({ success: false, error: 'Forbidden: You do not have permission to access this order' });
        return null;
      }
    }
  } else {
    order = await prisma.order.findUnique({
      where: { id: parsed.id },
      ...(include ? { include } : {}),
    });
  }

  if (!assertResourceOwnership(req, res, order, { ownerField: 'userId', resourceName: 'Order' })) {
    return null;
  }

  return order;
}

/**
 * 1. Push a Single Dropshipper Customer Order to Suppliers
 * POST /api/v1/dropshipper/orders/push
 */
export const pushDropshipperOrder = async (req, res) => {
  try {
    const firebaseUid = resolveTargetUserId(req, res, { bodyKey: 'firebaseUid' });
    if (!firebaseUid) return;

    const {
      customerName,
      customerPhone,
      altPhone,
      address,
      city,
      state,
      pincode,
      landmark,
      productId,
      productSku,
      productName,
      quantity = 1,
      customerPrice = 999,
      courier = 'Delhivery Express',
      paymentMode = 'COD',
      whiteLabelStoreName = 'Aura Boutique'
    } = req.body;

    if (!customerName || !customerPhone || !address || !pincode) {
      return res.status(400).json({ success: false, message: 'Customer name, phone, address, and pincode are required' });
    }

    // 1. Verify KYC Approval Status in Database
    const kycApp = await (prisma.kYCApplication || prisma.kycApplication).findFirst({
      where: {
        userId: firebaseUid,
        type: { equals: 'DROPSHIPPER', mode: 'insensitive' }
      }
    });

    if (!kycApp || kycApp.status?.toUpperCase() !== 'APPROVED') {
      return res.status(403).json({
        success: false,
        message: 'Action Forbidden: You must complete 4-Step KYC and have it approved by admin before pushing orders to suppliers.',
        kycStatus: kycApp ? kycApp.status : 'NOT_SUBMITTED'
      });
    }

    // 2. Verify Profile exists
    let profile = await prisma.profile.findUnique({
      where: { id: firebaseUid }
    });

    if (!profile) {
      profile = await prisma.profile.create({
        data: {
          id: firebaseUid,
          fullName: 'Dropshipper Partner',
          role: 'DROPSHIPPER',
          storeName: whiteLabelStoreName
        }
      });
    }

    const resolvedProduct = await findDropshipperProduct(prisma, { productId, productSku });
    if (!resolvedProduct) throw new HttpDropshipperOrderError(400, 'Provide an approved catalog product ID or unique SKU.');
    const baseWholesale = resolvedProduct.price;
    const qty = Number(quantity);
    const selling = Number(customerPrice);
    if (!Number.isInteger(qty) || qty < 1 || qty > 1000 || !Number.isFinite(selling) || selling <= 0) {
      throw new HttpDropshipperOrderError(400, 'Provide a valid quantity and selling price.');
    }
    const totalWholesaleCost = Math.round(baseWholesale * qty * 100) / 100;
    const originPincode = await resolveDefaultOriginPincode();
    const shippingQuote = await calculateServerShippingQuote(prisma, {
      destinationPincode: pincode,
      originPincode,
      subtotal: Number(customerPrice),
      weightKg: Math.max(0.5, qty * 0.5),
      paymentMethod: paymentMode,
      applyFreeShipping: false,
    });
    const resolvedShippingFee = shippingQuote.shippingFee;
    if (String(paymentMode).toUpperCase() === 'COD' && selling < totalWholesaleCost + resolvedShippingFee) {
      throw new HttpDropshipperOrderError(400, 'COD selling price must cover wholesale cost and shipping.');
    }
    const calculatedMargin = Math.max(
      0,
      Math.round((Number(customerPrice) - totalWholesaleCost - resolvedShippingFee) * 100) / 100
    );
    const randomAwb = `DEL-${Math.floor(1000000000 + Math.random() * 9000000000)}`;

    const shippingAddressPayload = {
      fullName: customerName,
      phone: customerPhone,
      altPhone: altPhone || null,
      addressLine: address,
      city: city || 'City',
      state: state || 'State',
      pincode: pincode,
      landmark: landmark || null,
      whiteLabelStoreName: whiteLabelStoreName || profile.storeName || 'Fashion Hub',
      productName: productName || resolvedProduct?.title || 'Wholesale Sourced Item',
      productSku: productSku || 'SKU-DS-01',
      quantity: qty,
      wholesaleCost: totalWholesaleCost,
      baseWholesaleCost: baseWholesale,
      customerPrice: Number(customerPrice),
      shippingFee: resolvedShippingFee,
      shippingQuoteSource: shippingQuote.source,
      dropshipperMargin: calculatedMargin,
      courier: courier || 'Delhivery Express',
      awb: randomAwb,
      paymentMode: paymentMode.toUpperCase()
    };

    // Reserve inventory in the same transaction as payment and order creation.
    const newOrder = await prisma.$transaction(async (tx) => {
      if (!(await reserveDropshipperProductInTx(tx, resolvedProduct, qty))) {
        throw new HttpDropshipperOrderError(409, 'Catalog price or available stock changed.');
      }
      const paymentResolution = await resolveDropshipperPaymentInTx(tx, {
        userId: profile.id,
        paymentMode,
        debitAmount: totalWholesaleCost + resolvedShippingFee,
        body: req.body,
      });

      const created = await tx.order.create({
        data: {
          userId: profile.id,
          totalAmount: Number(customerPrice),
          shippingAddress: {
            ...shippingAddressPayload,
            ...(paymentResolution.paymentMeta || {}),
          },
          paymentMethod: paymentResolution.paymentMethod,
          paymentStatus: paymentResolution.paymentStatus,
          orderStatus: 'ORDERED',
          ...(resolvedProduct && {
            items: {
              create: {
                productId: resolvedProduct.id,
                quantity: qty,
                price: selling / qty,
                supplierCostSnapshot: baseWholesale,
                marginAmountSnapshot: calculatedMargin / qty,
                catalogStockDeducted: true,
              }
            }
          })
        },
        include: {
          items: true
        }
      });

      if (paymentResolution.debitedWalletId && paymentResolution.debitAmount > 0 && tx.walletTransaction?.create) {
        await tx.walletTransaction.create({
          data: {
            walletId: paymentResolution.debitedWalletId,
            orderId: created.id,
            amount: paymentResolution.debitAmount,
            type: 'debit',
            description: `Dropshipper Prepaid Settlement for Order #DSP-${created.id.slice(0, 8).toUpperCase()}`,
          },
        });
      }

      return created;
    });

    // Asynchronously trigger automated Order Push email notifications (Non-blocking)
    (async () => {
      try {
        const partnerProfile = await prisma.profile.findUnique({
          where: { id: firebaseUid },
          select: { email: true, fullName: true, storeName: true }
        });

        const storeBrand = whiteLabelStoreName || partnerProfile?.storeName || 'Kunal Retail';
        const formattedOrderId = `DSP-${newOrder.id.slice(0, 8).toUpperCase()}`;

        if (partnerProfile?.email) {
          sendDropshipperOrderPushEmail({
            partnerEmail: partnerProfile.email,
            partnerName: partnerProfile.fullName || 'Dropship Partner',
            storeName: storeBrand,
            orderId: formattedOrderId,
            productTitle: shippingAddressPayload.productName,
            quantity: qty,
            customerPrice: Number(customerPrice),
            resellMargin: calculatedMargin,
            escrowAmount: calculatedMargin,
            destinationCity: `${city}, ${state}`
          }).catch(e => console.error('Error dispatching partner email:', e.message));
        }

        if (req.body.customerEmail) {
          sendCustomerWhiteLabelConfirmationEmail({
            customerEmail: req.body.customerEmail,
            customerName,
            storeBrandName: storeBrand,
            orderId: formattedOrderId,
            productTitle: shippingAddressPayload.productName,
            quantity: qty,
            totalAmount: Number(customerPrice),
            shippingAddress: `${address}, ${city}, ${state} - ${pincode}`,
            supportPhone: customerPhone
          }).catch(e => console.error('Error dispatching customer email:', e.message));
        }
      } catch (e) {
        console.warn('Async email trigger notice:', e.message);
      }
    })();

    return res.status(201).json({
      success: true,
      message: 'Dropshipper order pushed to supplier successfully!',
      order: {
        id: `DSP-${newOrder.id.slice(0, 8).toUpperCase()}`,
        dbId: newOrder.id,
        date: new Date(newOrder.createdAt).toLocaleString('en-IN', {
          day: '2-digit',
          month: 'short',
          year: 'numeric',
          hour: '2-digit',
          minute: '2-digit'
        }),
        customerName,
        customerPhone,
        address,
        city,
        state,
        pincode,
        productName: shippingAddressPayload.productName,
        productImg: resolvedProduct?.images?.[0] || 'https://images.unsplash.com/photo-1523275335684-37898b6baf30?w=150&auto=format&fit=crop&q=80',
        sku: shippingAddressPayload.productSku,
        qty,
        wholesaleCost: shippingAddressPayload.wholesaleCost,
        customerPrice: Number(customerPrice),
        shippingFee: resolvedShippingFee,
        margin: calculatedMargin,
        paymentMode: paymentMode.toUpperCase(),
        status: 'DISPATCHED',
        courier: shippingAddressPayload.courier,
        awb: shippingAddressPayload.awb
      }
    });

  } catch (error) {
    if (error instanceof HttpDropshipperOrderError) {
      return res.status(error.statusCode).json({
        success: false,
        message: error.message
      });
    }
    console.error('Error in pushDropshipperOrder:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to push order to supplier',
      error: error.message
    });
  }
};

/**
 * 2. Push Bulk Orders Batch
 * POST /api/v1/dropshipper/orders/bulk-push
 */
export const pushBulkDropshipperOrders = async (req, res) => {
  try {
    const firebaseUid = resolveTargetUserId(req, res, { bodyKey: 'firebaseUid' });
    if (!firebaseUid) return;

    const { orders = [], whiteLabelStoreName } = req.body;

    if (!Array.isArray(orders) || orders.length < 1 || orders.length > 100) {
      return res.status(400).json({ success: false, message: 'No orders provided in batch' });
    }

    // Verify KYC Approval Status in Database
    const kycApp = await (prisma.kYCApplication || prisma.kycApplication).findFirst({
      where: {
        userId: firebaseUid,
        type: { equals: 'DROPSHIPPER', mode: 'insensitive' }
      }
    });

    if (!kycApp || kycApp.status?.toUpperCase() !== 'APPROVED') {
      return res.status(403).json({
        success: false,
        message: 'Action Forbidden: You must complete 4-Step KYC and have it approved by admin before bulk pushing orders.',
        kycStatus: kycApp ? kycApp.status : 'NOT_SUBMITTED'
      });
    }

    const createdOrders = [];
    let totalBatchMargin = 0;
    const originPincode = await resolveDefaultOriginPincode();
    const preparedItems = [];
    let totalWalletDebit = 0;
    const wantsBatchWallet =
      req.body?.payWithWallet === true ||
      String(req.body?.prepaidSettlementMethod || '').trim().toUpperCase() === 'WALLET';

    for (const item of orders) {
      const product = await findDropshipperProduct(prisma, {
        productId: item.productId,
        productSku: item.productSku || item.sku,
      });
      if (!product) {
        throw new HttpDropshipperOrderError(400, `Row ${preparedItems.length + 1} requires an approved catalog product ID or unique SKU.`);
      }
      const baseWholesale = product.price;
      const qty = Number(item.quantity ?? item.qty ?? 1);
      const selling = Number(item.customerPrice ?? item.selling);
      if (!Number.isInteger(qty) || qty < 1 || qty > 1000 || !Number.isFinite(selling) || selling <= 0) {
        throw new HttpDropshipperOrderError(400, `Row ${preparedItems.length + 1} has an invalid quantity or selling price.`);
      }
      const totalWholesale = Math.round(baseWholesale * qty * 100) / 100;
      const itemPaymentMode = (item.paymentMode || item.mode || 'COD').toUpperCase();
      const itemPincode = item.pincode || item.pin || '400001';
      const shippingQuote = await calculateServerShippingQuote(prisma, {
        destinationPincode: itemPincode,
        originPincode,
        subtotal: selling,
        weightKg: Math.max(0.5, qty * 0.5),
        paymentMethod: itemPaymentMode,
        applyFreeShipping: false,
      });
      const shipping = shippingQuote.shippingFee;
      if (itemPaymentMode === 'COD' && selling < totalWholesale + shipping) {
        throw new HttpDropshipperOrderError(400, 'Each COD selling price must cover wholesale cost and shipping.');
      }
      const margin = Math.max(0, Math.round((selling - totalWholesale - shipping) * 100) / 100);
      totalBatchMargin = Math.round((totalBatchMargin + margin) * 100) / 100;

      const randomAwb = `DEL-${Math.floor(1000000000 + Math.random() * 9000000000)}`;

      const shippingAddress = {
        fullName: item.customerName || item.name || 'Valued Customer',
        phone: item.customerPhone || item.phone || '9800000000',
        addressLine: item.address || 'Address provided via CSV',
        city: item.city || 'City',
        state: item.state || 'India',
        pincode: itemPincode,
        whiteLabelStoreName: whiteLabelStoreName || 'Dropship Store',
        productName: item.productName || item.product || 'Catalog Product',
        productSku: item.productSku || item.sku || 'SKU-BULK',
        quantity: qty,
        wholesaleCost: totalWholesale,
        baseWholesaleCost: baseWholesale,
        customerPrice: selling,
        shippingFee: shipping,
        shippingQuoteSource: shippingQuote.source,
        dropshipperMargin: margin,
        courier: 'Delhivery Surface',
        awb: randomAwb,
        paymentMode: itemPaymentMode
      };

      const itemDebit = itemPaymentMode === 'COD' ? 0 : totalWholesale + shipping;
      if (wantsBatchWallet && itemDebit > 0) {
        totalWalletDebit = Math.round((totalWalletDebit + itemDebit) * 100) / 100;
      }

      preparedItems.push({
        item,
        product,
        baseWholesale,
        totalWholesale,
        qty,
        selling,
        shipping,
        margin,
        shippingAddress,
        itemPaymentMode,
      });
    }

    await prisma.$transaction(async (tx) => {
      const seenOrderIds = new Set();
      const seenPaymentIds = new Set();
      let debitedWalletId = null;
      if (wantsBatchWallet && totalWalletDebit > 0) {
        if (typeof tx?.wallet?.updateMany !== 'function') {
          throw new HttpDropshipperOrderError(402, 'Insufficient withdrawable wallet balance for bulk prepaid settlement.');
        }
        const upd = await tx.wallet.updateMany({
          where: { userId: firebaseUid, balance: { gte: totalWalletDebit + SECURITY_RESERVE_TARGET } },
          data: { balance: { decrement: totalWalletDebit } },
        });
        if (!upd || upd.count === 0) {
          throw new HttpDropshipperOrderError(
            402,
            'Insufficient withdrawable wallet balance (after ₹5,000 security reserve) for bulk prepaid settlement.'
          );
        }
        const wallet = tx.wallet.findUnique ? await tx.wallet.findUnique({ where: { userId: firebaseUid } }) : null;
        debitedWalletId = wallet?.id || null;
        if (debitedWalletId && tx.walletTransaction?.create) {
          await tx.walletTransaction.create({
            data: {
              walletId: debitedWalletId,
              amount: totalWalletDebit,
              type: 'debit',
              description: `Dropshipper Bulk Prepaid Settlement (${preparedItems.length} orders)`,
            },
          });
        }
      }

      for (const prep of preparedItems) {
        if (!(await reserveDropshipperProductInTx(tx, prep.product, prep.qty))) {
          throw new HttpDropshipperOrderError(409, 'A bulk order product price or available stock changed.');
        }
        let resolvedMethod = prep.itemPaymentMode === 'COD' ? 'COD' : 'UPI';
        let resolvedStatus = 'PENDING';
        let paymentMeta = null;

        if (prep.itemPaymentMode !== 'COD') {
          if (wantsBatchWallet && debitedWalletId) {
            resolvedMethod = 'WALLET';
            resolvedStatus = 'PAID';
            paymentMeta = {
              paymentGateway: 'WALLET',
              walletDebitedAmount: Math.round((prep.totalWholesale + prep.shipping) * 100) / 100,
            };
          } else {
            const pRes = await resolveDropshipperPaymentInTx(tx, {
              userId: firebaseUid,
              paymentMode: prep.itemPaymentMode,
              debitAmount: prep.totalWholesale + prep.shipping,
              body: prep.item,
              seenOrderIds,
              seenPaymentIds,
            });
            resolvedMethod = pRes.paymentMethod;
            resolvedStatus = pRes.paymentStatus;
            paymentMeta = pRes.paymentMeta;
          }
        }

        const order = await tx.order.create({
          data: {
            userId: firebaseUid,
            totalAmount: prep.selling,
            shippingAddress: {
              ...prep.shippingAddress,
              ...(paymentMeta || {}),
            },
            paymentMethod: resolvedMethod,
            paymentStatus: resolvedStatus,
            orderStatus: 'ORDERED',
            items: {
              create: {
                productId: prep.product.id,
                quantity: prep.qty,
                price: prep.selling / prep.qty,
                supplierCostSnapshot: prep.baseWholesale,
                marginAmountSnapshot: prep.margin / prep.qty,
                catalogStockDeducted: true,
              },
            }
          }
        });

        createdOrders.push({
          id: `DSP-${order.id.slice(0, 8).toUpperCase()}`,
          dbId: order.id,
          date: new Date(order.createdAt).toLocaleString('en-IN', {
            day: '2-digit',
            month: 'short',
            year: 'numeric',
            hour: '2-digit',
            minute: '2-digit'
          }),
          customerName: prep.shippingAddress.fullName,
          customerPhone: prep.shippingAddress.phone,
          address: prep.shippingAddress.addressLine,
          city: prep.shippingAddress.city,
          state: prep.shippingAddress.state,
          pincode: prep.shippingAddress.pincode,
          productName: prep.shippingAddress.productName,
          productImg: prep.product.images?.[0] || 'https://images.unsplash.com/photo-1523275335684-37898b6baf30?w=150&auto=format&fit=crop&q=80',
          sku: prep.shippingAddress.productSku,
          qty: prep.qty,
          wholesaleCost: prep.baseWholesale * prep.qty,
          customerPrice: prep.selling,
          shippingFee: prep.shipping,
          margin: prep.margin,
          paymentMode: prep.shippingAddress.paymentMode,
          status: 'DISPATCHED',
          courier: prep.shippingAddress.courier,
          awb: prep.shippingAddress.awb
        });
      }
    });

    return res.status(201).json({
      success: true,
      message: `Batch of ${createdOrders.length} orders successfully pushed to suppliers!`,
      totalOrders: createdOrders.length,
      totalBatchMargin,
      orders: createdOrders
    });

  } catch (error) {
    if (error instanceof HttpDropshipperOrderError) {
      return res.status(error.statusCode).json({
        success: false,
        message: error.message
      });
    }
    console.error('Error in pushBulkDropshipperOrders:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to process bulk orders batch',
      error: error.message
    });
  }
};

/**
 * 3. Fetch All Pushed Orders for Dropshipper
 * GET /api/v1/dropshipper/orders/:firebaseUid
 */
export const getDropshipperOrders = async (req, res) => {
  try {
    const firebaseUid = resolveTargetUserId(req, res, { paramKey: 'firebaseUid' });
    if (!firebaseUid) return;

    const orders = await prisma.order.findMany({
      where: { userId: firebaseUid },
      orderBy: { createdAt: 'desc' },
      include: {
        items: {
          include: {
            product: true
          }
        }
      }
    });

    const formattedOrders = orders.map(o => {
      const addr = (typeof o.shippingAddress === 'object' && o.shippingAddress !== null)
        ? o.shippingAddress
        : {};

      return {
        id: `DSP-${o.id.slice(0, 8).toUpperCase()}`,
        dbId: o.id,
        date: new Date(o.createdAt).toLocaleString('en-IN', {
          day: '2-digit',
          month: 'short',
          year: 'numeric',
          hour: '2-digit',
          minute: '2-digit'
        }),
        customerName: addr.fullName || 'Customer',
        customerPhone: addr.phone || '-',
        address: addr.addressLine || 'Delivery Address',
        city: addr.city || 'City',
        state: addr.state || 'State',
        pincode: addr.pincode || '-',
        productName: addr.productName || o.items?.[0]?.product?.title || 'Sourced Item',
        productImg: o.items?.[0]?.product?.images?.[0] || 'https://images.unsplash.com/photo-1523275335684-37898b6baf30?w=150&auto=format&fit=crop&q=80',
        sku: addr.productSku || 'SKU-DS',
        qty: addr.quantity || o.items?.[0]?.quantity || 1,
        wholesaleCost: addr.wholesaleCost || (o.totalAmount * 0.6),
        customerPrice: o.totalAmount,
        shippingFee: addr.shippingFee ?? 60,
        margin: addr.dropshipperMargin ?? Math.max(0, o.totalAmount * 0.3),
        paymentMode: addr.paymentMode || o.paymentMethod || 'COD',
        status: o.orderStatus === 'ORDERED' ? 'DISPATCHED' : o.orderStatus,
        courier: addr.courier || 'Delhivery Express',
        awb: addr.awb || `DEL-${o.id.slice(0, 10)}`,
        isArchived: !!addr.isArchived,
        cancellationReason: addr.cancellationReason || null,
        cancelledAt: addr.cancelledAt || null,
        altPhone: addr.altPhone || null,
        landmark: addr.landmark || null
      };
    });

    return res.status(200).json({
      success: true,
      totalCount: formattedOrders.length,
      orders: formattedOrders
    });

  } catch (error) {
    console.error('Error in getDropshipperOrders:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to retrieve orders',
      error: error.message
    });
  }
};

/**
 * 4. Update Dropshipper Order Details (Customer Address, Phone, Selling Price)
 * PUT /api/v1/dropshipper/orders/:orderId
 */
export const updateDropshipperOrder = async (req, res) => {
  try {
    const { orderId } = req.params;
    const {
      customerName,
      customerPhone,
      altPhone,
      address,
      city,
      state,
      pincode,
      landmark,
      customerPrice,
      paymentMode,
      orderStatus,
      status,
      paymentStatus,
    } = req.body;

    const adminCaller = isAdminUser(req);
    if (!adminCaller && (orderStatus !== undefined || status !== undefined || paymentStatus !== undefined)) {
      return res.status(403).json({
        success: false,
        error: 'Forbidden: Only administrators can modify orderStatus or paymentStatus',
      });
    }

    const requestedStatus = adminCaller ? String(orderStatus || status || '').toUpperCase() : '';

    const existingOrder = await resolveOwnedDropshipperOrder(req, res, orderId, {
      items: { include: { product: true } }
    });
    if (!existingOrder) return;
    const dbOrderId = existingOrder.id;

    if (existingOrder.orderStatus === 'CANCELLED') {
      return res.status(400).json({ success: false, message: 'Cannot edit an order that has already been cancelled.' });
    }

    if (existingOrder.orderStatus === 'DELIVERED') {
      return res.status(400).json({ success: false, message: 'Cannot edit an order that has already been delivered.' });
    }

    const currentAddr = (typeof existingOrder.shippingAddress === 'object' && existingOrder.shippingAddress !== null)
      ? existingOrder.shippingAddress
      : {};

    const updatedPrice = customerPrice !== undefined ? Number(customerPrice) : existingOrder.totalAmount;
    const wholesaleCost = currentAddr.wholesaleCost ?? (existingOrder.totalAmount * 0.6);
    const shippingFee = currentAddr.shippingFee ?? 60;
    const newMargin = Math.max(0, updatedPrice - wholesaleCost - shippingFee);

    const updatedAddressPayload = {
      ...currentAddr,
      fullName: customerName || currentAddr.fullName,
      phone: customerPhone || currentAddr.phone,
      altPhone: altPhone !== undefined ? altPhone : currentAddr.altPhone,
      addressLine: address || currentAddr.addressLine,
      city: city || currentAddr.city,
      state: state || currentAddr.state,
      pincode: pincode || currentAddr.pincode,
      landmark: landmark !== undefined ? landmark : currentAddr.landmark,
      customerPrice: updatedPrice,
      dropshipperMargin: newMargin,
      ...(paymentMode && { paymentMode: paymentMode.toUpperCase() })
    };

    const validStatuses = ['ORDERED', 'CONFIRMED', 'SHIPPED', 'IN_TRANSIT', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED'];
    const finalStatus = adminCaller && validStatuses.includes(requestedStatus) ? requestedStatus : undefined;
    const validPaymentStatuses = ['PENDING', 'PAID', 'FAILED', 'REFUNDED'];
    const requestedPaymentStatus = adminCaller && typeof paymentStatus === 'string' ? paymentStatus.toUpperCase() : '';
    const finalPaymentStatus = adminCaller && validPaymentStatuses.includes(requestedPaymentStatus) ? requestedPaymentStatus : undefined;

    const updatedOrder = await prisma.order.update({
      where: { id: dbOrderId },
      data: {
        totalAmount: updatedPrice,
        shippingAddress: updatedAddressPayload,
        ...(finalStatus && { orderStatus: finalStatus === 'IN_TRANSIT' ? 'SHIPPED' : finalStatus }),
        ...(paymentMode && {
          paymentMethod: paymentMode.toUpperCase() === 'COD' ? 'COD' : 'UPI',
        }),
        ...(finalPaymentStatus && { paymentStatus: finalPaymentStatus }),
      },
      include: { items: { include: { product: true } } }
    });

    // Asynchronously dispatch status transition emails (Non-blocking)
    (async () => {
      try {
        const partner = await prisma.profile.findUnique({
          where: { id: updatedOrder.userId },
          select: { email: true, fullName: true, storeName: true, wallet: true }
        });

        if (partner?.email) {
          const formattedId = `DSP-${updatedOrder.id.slice(0, 8).toUpperCase()}`;
          const storeName = partner.storeName || 'Kunal Retail';

          if (finalStatus === 'DELIVERED') {
            sendOrderDeliveredMarginReleasedEmail({
              partnerEmail: partner.email,
              partnerName: partner.fullName || 'Partner',
              storeName,
              orderId: formattedId,
              productTitle: updatedAddressPayload.productName || 'Wholesale Sourced Item',
              resellMargin: updatedAddressPayload.dropshipperMargin || 0,
              newWalletBalance: partner.wallet?.balance || 0
            }).catch(e => console.error('Error dispatching delivery email:', e.message));

            // Instant Push: Margin Credited + Order Delivered
            sendMarginCreditedPush({
              userId: updatedOrder.userId,
              orderId: formattedId,
              marginAmount: updatedAddressPayload.dropshipperMargin || 0,
              storeName
            }).catch(e => console.error('Error dispatching delivery FCM margin push:', e.message));

            sendOrderDeliveredPush({
              userId: updatedOrder.userId,
              orderId: formattedId,
              customerName: updatedAddressPayload.fullName
            }).catch(e => console.error('Error dispatching delivery FCM push:', e.message));

          } else if (finalStatus === 'SHIPPED' || finalStatus === 'IN_TRANSIT') {
            sendOrderDispatchedEmail({
              to: partner.email,
              recipientName: partner.fullName || 'Partner',
              storeName,
              orderId: formattedId,
              courierName: updatedAddressPayload.courier || 'Delhivery Express',
              awbNumber: updatedAddressPayload.awb || `DEL-${updatedOrder.id.slice(0, 10)}`,
              productTitle: updatedAddressPayload.productName || 'Wholesale Sourced Item',
              destinationCity: `${updatedAddressPayload.city || ''}, ${updatedAddressPayload.state || ''}`
            }).catch(e => console.error('Error dispatching dispatch email:', e.message));

            // Instant Push: Order Dispatched
            sendOrderDispatchedPush({
              userId: updatedOrder.userId,
              orderId: formattedId,
              courierName: updatedAddressPayload.courier || 'Delhivery Express',
              trackingNumber: updatedAddressPayload.awb || `DEL-${updatedOrder.id.slice(0, 10)}`
            }).catch(e => console.error('Error dispatching dispatch FCM push:', e.message));
          }
        }
      } catch (e) {
        console.warn('Async order update email notice:', e.message);
      }
    })();

    return res.status(200).json({
      success: true,
      message: 'Order delivery details & pricing updated successfully!',
      order: {
        id: `DSP-${updatedOrder.id.slice(0, 8).toUpperCase()}`,
        dbId: updatedOrder.id,
        date: new Date(updatedOrder.createdAt).toLocaleString('en-IN', {
          day: '2-digit',
          month: 'short',
          year: 'numeric',
          hour: '2-digit',
          minute: '2-digit'
        }),
        customerName: updatedAddressPayload.fullName,
        customerPhone: updatedAddressPayload.phone,
        altPhone: updatedAddressPayload.altPhone,
        address: updatedAddressPayload.addressLine,
        city: updatedAddressPayload.city,
        state: updatedAddressPayload.state,
        pincode: updatedAddressPayload.pincode,
        landmark: updatedAddressPayload.landmark,
        productName: updatedAddressPayload.productName || updatedOrder.items?.[0]?.product?.title || 'Sourced Item',
        productImg: updatedOrder.items?.[0]?.product?.images?.[0] || 'https://images.unsplash.com/photo-1523275335684-37898b6baf30?w=150&auto=format&fit=crop&q=80',
        sku: updatedAddressPayload.productSku || 'SKU-DS',
        qty: updatedAddressPayload.quantity || updatedOrder.items?.[0]?.quantity || 1,
        wholesaleCost: updatedAddressPayload.wholesaleCost || (updatedOrder.totalAmount * 0.6),
        customerPrice: updatedOrder.totalAmount,
        shippingFee: updatedAddressPayload.shippingFee ?? 60,
        margin: updatedAddressPayload.dropshipperMargin ?? Math.max(0, updatedOrder.totalAmount * 0.3),
        paymentMode: updatedAddressPayload.paymentMode || updatedOrder.paymentMethod || 'COD',
        status: updatedOrder.orderStatus === 'ORDERED' ? 'DISPATCHED' : updatedOrder.orderStatus,
        courier: updatedAddressPayload.courier || 'Delhivery Express',
        awb: updatedAddressPayload.awb || `DEL-${updatedOrder.id.slice(0, 10)}`
      }
    });

  } catch (error) {
    console.error('Error in updateDropshipperOrder:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to update order',
      error: error.message
    });
  }
};

/**
 * 5. Cancel Dropshipper Order (Supplier Cancellation & Escrow Release)
 * PUT /api/v1/dropshipper/orders/:orderId/cancel
 */
export const cancelDropshipperOrder = async (req, res) => {
  try {
    const { orderId } = req.params;
    const { cancellationReason = 'Customer requested cancellation via WhatsApp/Store' } = req.body;

    const order = await resolveOwnedDropshipperOrder(req, res, orderId, {
      items: { include: { product: true } }
    });
    if (!order) return;
    const dbOrderId = order.id;

    if (order.orderStatus === 'CANCELLED') {
      return res.status(400).json({ success: false, message: 'Order is already cancelled' });
    }

    if (order.orderStatus === 'DELIVERED') {
      return res.status(400).json({ success: false, message: 'Delivered orders cannot be cancelled. Initiate an RTO return instead.' });
    }

    const currentAddr = (typeof order.shippingAddress === 'object' && order.shippingAddress !== null)
      ? order.shippingAddress
      : {};

    const updatedAddressPayload = {
      ...currentAddr,
      cancellationReason,
      cancelledAt: new Date().toISOString()
    };

    const runCancelTx = (fn) =>
      typeof prisma.$transaction === 'function'
        ? prisma.$transaction(fn, { isolationLevel: 'Serializable' })
        : fn(prisma);

    const cancelledOrder = await runCancelTx(async (tx) => {
      const freshOrder = tx.order?.findUnique
        ? await tx.order.findUnique({ where: { id: dbOrderId } })
        : order;
      if (!freshOrder || freshOrder.orderStatus === 'CANCELLED') {
        throw new HttpDropshipperOrderError(400, 'Order is already cancelled');
      }

      await cancelOrderShipmentsAndReleaseStockInTx(tx, dbOrderId, {
        reason: cancellationReason,
        items: order.items || [],
      });

      const shouldRefundPaid = freshOrder.paymentStatus === 'PAID' && freshOrder.paymentMethod !== 'COD';
      const upd = await tx.order.update({
        where: { id: dbOrderId },
        data: {
          orderStatus: 'CANCELLED',
          ...(shouldRefundPaid ? { paymentStatus: 'REFUNDED' } : {}),
          shippingAddress: updatedAddressPayload
        }
      });

      if (shouldRefundPaid && freshOrder.paymentMethod === 'WALLET' && tx.wallet?.findUnique) {
        const debitMeta = Number(currentAddr.walletDebitedAmount);
        const fallbackCost = Number(currentAddr.wholesaleCost || 0) + Number(currentAddr.shippingFee || 0);
        const refundAmount = Math.max(0, Math.round((Number.isFinite(debitMeta) && debitMeta > 0 ? debitMeta : fallbackCost) * 100) / 100);
        if (refundAmount > 0) {
          let wallet = await tx.wallet.findUnique({ where: { userId: freshOrder.userId } });
          if (!wallet && tx.wallet.create) {
            wallet = await tx.wallet.create({ data: { userId: freshOrder.userId, balance: refundAmount, pending: 0 } });
          } else if (wallet && tx.wallet.update) {
            wallet = await tx.wallet.update({
              where: { id: wallet.id },
              data: { balance: { increment: refundAmount } },
            });
          }
          if (wallet && tx.walletTransaction?.create) {
            await tx.walletTransaction.create({
              data: {
                walletId: wallet.id,
                orderId: dbOrderId,
                amount: refundAmount,
                type: 'credit',
                description: `Prepaid Wallet Refund on Dropshipper Order Cancel #DSP-${dbOrderId.slice(0, 8).toUpperCase()}`,
              },
            });
          }
        }
      }

      if (tx.orderItem?.updateMany) {
        await tx.orderItem.updateMany({
          where: { orderId: dbOrderId },
          data: { itemStatus: 'CANCELLED' },
        });
      }

      await clawbackAffiliateMarginInTx(tx, dbOrderId);
      return upd;
    });

    return res.status(200).json({
      success: true,
      message: `Order #${orderId} has been successfully cancelled. Supplier dispatch halted and Escrow margin released.`,
      orderId: `DSP-${cancelledOrder.id.slice(0, 8).toUpperCase()}`,
      status: 'CANCELLED'
    });

  } catch (error) {
    if (error?.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        message: error.message
      });
    }
    console.error('Error in cancelDropshipperOrder:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to cancel order',
      error: error.message
    });
  }
};

/**
 * 6. Archive a closed order
 * DELETE /api/v1/dropshipper/orders/:orderId
 */
export const deleteDropshipperOrder = async (req, res) => {
  try {
    const { orderId } = req.params;

    const order = await resolveOwnedDropshipperOrder(req, res, orderId);
    if (!order) return;
    const archived = await prisma.order.updateMany({
      where: { id: order.id, isDeleted: false, orderStatus: 'CANCELLED', paymentStatus: { not: 'PAID' } },
      data: { isDeleted: true, isActive: false, deletedAt: new Date() },
    });
    if (archived.count !== 1) {
      return res.status(409).json({ success: false, message: 'Only cancelled orders with no outstanding payment can be archived' });
    }
    return res.status(200).json({ success: true, message: 'Order archived' });
  } catch (error) {
    console.error('Error in deleteDropshipperOrder:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to delete order',
      error: error.message
    });
  }
};

/**
 * 7. Archive / Unarchive Dropshipper Order (Industry Standard Soft Archiving)
 * PUT /api/v1/dropshipper/orders/:orderId/archive
 */
export const archiveDropshipperOrder = async (req, res) => {
  try {
    const { orderId } = req.params;
    const { archive = true } = req.body;

    const order = await resolveOwnedDropshipperOrder(req, res, orderId);
    if (!order) return;
    const dbOrderId = order.id;

    const currentAddr = (typeof order.shippingAddress === 'object' && order.shippingAddress !== null)
      ? order.shippingAddress
      : {};

    const updatedAddressPayload = {
      ...currentAddr,
      isArchived: !!archive,
      archivedAt: archive ? new Date().toISOString() : null
    };

    const updatedOrder = await prisma.order.update({
      where: { id: dbOrderId },
      data: {
        shippingAddress: updatedAddressPayload
      }
    });

    return res.status(200).json({
      success: true,
      message: archive 
        ? `Order #${orderId} archived safely. Preserved in database for financial audit.` 
        : `Order #${orderId} restored to active orders list.`,
      isArchived: !!archive,
      orderId: `DSP-${updatedOrder.id.slice(0, 8).toUpperCase()}`
    });

  } catch (error) {
    console.error('Error in archiveDropshipperOrder:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to archive/unarchive order',
      error: error.message
    });
  }
};

/**
 * 8. Send Automated WhatsApp / SMS Courier Tracking Alert to Customer
 * POST /api/v1/dropshipper/orders/:orderId/send-tracking-alert
 */
export const sendOrderTrackingAlert = async (req, res) => {
  try {
    const { orderId } = req.params;
    const { channel = 'WHATSAPP', customMessage, storeBrandName } = req.body;

    const order = await resolveOwnedDropshipperOrder(req, res, orderId);
    if (!order) return;
    const dbOrderId = order.id;

    const addr = typeof order.shippingAddress === 'string'
      ? JSON.parse(order.shippingAddress || '{}')
      : (order.shippingAddress || {});

    const customerPhone = addr.phone || addr.customerPhone || '9876543210';
    const customerName = addr.fullName || addr.customerName || 'Customer';
    const storeName = storeBrandName || addr.whiteLabelStoreName || 'Official Store';
    const awb = addr.awb || `DEL-${order.id.slice(0, 8).toUpperCase()}`;
    const courier = addr.courier || 'Delhivery Express';
    const productName = addr.productName || 'Your Item';
    const trackingLink = `https://track.mshoppy.in/awb/${awb}`;

    const defaultMsg = `Hello ${customerName}! 📦 Great news: Your order for ${productName} from ${storeName} has been processed & dispatched via ${courier} (AWB: ${awb}). Track live parcel: ${trackingLink} . For assistance, contact support.`;

    const messageText = customMessage || defaultMsg;
    const cleanPhone = String(customerPhone).replace(/\D/g, '');
    const intlPhone = cleanPhone.length === 10 ? `91${cleanPhone}` : cleanPhone;
    const whatsappWebUrl = `https://api.whatsapp.com/send?phone=${intlPhone}&text=${encodeURIComponent(messageText)}`;

    // Save notification dispatch event into order metadata
    const updatedAddr = {
      ...addr,
      lastTrackingAlertSentAt: new Date().toISOString(),
      trackingNotificationChannel: channel,
      trackingAlertCount: (Number(addr.trackingAlertCount) || 0) + 1
    };

    await prisma.order.update({
      where: { id: dbOrderId },
      data: {
        shippingAddress: updatedAddr
      }
    });

    return res.status(200).json({
      success: true,
      message: `Tracking alert generated successfully via ${channel}`,
      channel,
      customerPhone: intlPhone,
      customerName,
      messageText,
      whatsappWebUrl,
      awb,
      courier,
      trackingLink,
      sentAt: new Date().toISOString()
    });
  } catch (error) {
    console.error('Error in sendOrderTrackingAlert:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to send tracking alert',
      error: error.message
    });
  }
};

/**
 * 8. SIMULATE COURIER LIFECYCLE & AUTO-RELEASE ESCROW MARGIN
 * Route: POST /api/v1/dropshipper/orders/:orderId/simulate-status
 */
export const simulateCourierStatus = async (req, res) => {
  try {
    if (!assertHasRole(req, res, ['ADMIN'])) return;

    const { orderId } = req.params;
    const { status, instantSettlement = true, reason } = req.body;

    if (!orderId || !status) {
      return res.status(400).json({ success: false, message: 'orderId and target status are required' });
    }

    let order = await resolveOwnedDropshipperOrder(req, res, orderId, {
      user: {
        include: { wallet: true }
      }
    });
    if (!order) return;

    const validStatuses = ['ORDERED', 'CONFIRMED', 'SHIPPED', 'IN_TRANSIT', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED', 'RETURNED'];
    const targetStatus = status.toUpperCase();

    if (!validStatuses.includes(targetStatus)) {
      return res.status(400).json({
        success: false,
        message: `Invalid status: ${targetStatus}. Allowed: ${validStatuses.join(', ')}`
      });
    }

    const currentAddr = (order.shippingAddress && typeof order.shippingAddress === 'object') ? { ...order.shippingAddress } : {};
    const sellingPrice = Number(order.totalAmount || currentAddr.customerPrice || 0);
    const supplierBase = Number(currentAddr.wholesaleCost || 0);
    const shippingFee = Number(currentAddr.shippingFee ?? 60);
    const tdsDeduction = Math.round(sellingPrice * 0.01);
    const netMargin = Math.max(0, sellingPrice - supplierBase - shippingFee - tdsDeduction);

    let releasedMargin = 0;
    let walletUpdated = false;
    let newBalance = order.user?.wallet?.balance || 0;

    // Handle DELIVERED & Escrow Release
    if (targetStatus === 'DELIVERED') {
      currentAddr.deliveredAt = new Date().toISOString();
      currentAddr.deliveryVerified = true;

      const isCodOrder = String(order.paymentMethod || '').toUpperCase() === 'COD';
      const isPaymentCollected = isCodOrder || order.paymentStatus === 'PAID';
      const nextPaymentStatus = isPaymentCollected ? 'PAID' : order.paymentStatus;

      if (instantSettlement && netMargin > 0 && isPaymentCollected) {
        // Double-credit prevention: Check if already credited for this orderId
        const existingTx = await prisma.walletTransaction.findFirst({
          where: {
            OR: [
              { orderId: order.id },
              { description: { contains: order.id.slice(0, 8), mode: 'insensitive' } }
            ],
            type: 'credit'
          }
        });

        if (!existingTx && !currentAddr.isMarginSettled) {
          // Atomic transaction: Increment balance and record wallet transaction
          const result = await prisma.$transaction(async (tx) => {
            let wallet = await tx.wallet.findUnique({
              where: { userId: order.userId }
            });

            if (!wallet) {
              wallet = await tx.wallet.create({
                data: {
                  userId: order.userId,
                  balance: 0,
                  pending: 0
                }
              });
            }

            const updatedWallet = await tx.wallet.update({
              where: { id: wallet.id },
              data: {
                balance: { increment: netMargin },
                pending: { decrement: Math.min(wallet.pending || 0, netMargin) }
              }
            });

            const transactionRecord = await tx.walletTransaction.create({
              data: {
                walletId: wallet.id,
                orderId: order.id,
                amount: netMargin,
                type: 'credit',
                description: `Auto-Released Escrow Margin for Order #DSP-${order.id.slice(0, 8).toUpperCase()} (${currentAddr.courier || 'Delhivery'} AWB: ${currentAddr.awb || 'DEL-AWB'})`
              }
            });

            currentAddr.isMarginSettled = true;
            currentAddr.settledAt = new Date().toISOString();
            currentAddr.settledMargin = netMargin;

            const updatedOrder = await tx.order.update({
              where: { id: order.id },
              data: {
                orderStatus: 'DELIVERED',
                paymentStatus: nextPaymentStatus,
                shippingAddress: currentAddr
              }
            });

            return { updatedWallet, transactionRecord, updatedOrder };
          });

          releasedMargin = netMargin;
          walletUpdated = true;
          newBalance = result.updatedWallet.balance;
          order = result.updatedOrder;
        } else {
          // Margin was already credited previously, only update order status
          order = await prisma.order.update({
            where: { id: order.id },
            data: {
              orderStatus: 'DELIVERED',
              paymentStatus: nextPaymentStatus,
              shippingAddress: currentAddr
            }
          });
        }
      } else {
        order = await prisma.order.update({
          where: { id: order.id },
          data: {
            orderStatus: 'DELIVERED',
            paymentStatus: nextPaymentStatus,
            shippingAddress: currentAddr
          }
        });
      }
    } else if (targetStatus === 'CANCELLED' || targetStatus === 'RETURNED') {
      currentAddr.rtoAt = new Date().toISOString();
      currentAddr.rtoReason = reason || 'Customer rejected doorstep delivery (Simulated RTO)';

      order = await prisma.order.update({
        where: { id: order.id },
        data: {
          orderStatus: targetStatus,
          shippingAddress: currentAddr
        }
      });
    } else {
      // SHIPPED, IN_TRANSIT, OUT_FOR_DELIVERY
      currentAddr.logisticsStatus = targetStatus;
      const prismaStatus = (targetStatus === 'IN_TRANSIT' || targetStatus === 'OUT_FOR_DELIVERY') ? 'SHIPPED' : targetStatus;

      order = await prisma.order.update({
        where: { id: order.id },
        data: {
          orderStatus: prismaStatus,
          shippingAddress: currentAddr
        }
      });
    }

    const formattedOrder = {
      id: `DSP-${order.id.slice(0, 8).toUpperCase()}`,
      dbId: order.id,
      status: order.orderStatus,
      paymentStatus: order.paymentStatus,
      customerName: currentAddr.fullName || 'Customer',
      netMargin,
      isMarginSettled: currentAddr.isMarginSettled || false,
      deliveredAt: currentAddr.deliveredAt || null
    };

    return res.status(200).json({
      success: true,
      message: targetStatus === 'DELIVERED'
        ? (walletUpdated
            ? `🎉 Order #${formattedOrder.id} delivered! ₹${releasedMargin} margin auto-released to your wallet balance.`
            : `Order #${formattedOrder.id} marked as DELIVERED (Margin was already settled).`)
        : `Order #${formattedOrder.id} status updated to ${targetStatus}`,
      order: formattedOrder,
      releasedMargin,
      newWalletBalance: newBalance,
      walletUpdated
    });

  } catch (error) {
    console.error('Error in simulateCourierStatus:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to update courier status and release margin',
      error: error.message
    });
  }
};


