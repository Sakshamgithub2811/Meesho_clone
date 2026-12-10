import Razorpay from 'razorpay';
import crypto from 'crypto';
import prisma from '../config/prisma.js';
import { calculateCouponDiscount } from './coupon.controller.js';
import { calculateServerShippingQuote } from '../services/logistics/rateEngine.service.js';
import { sendOrderConfirmationEmail } from '../utils/emailTemplates.js';
import { broadcastNewOrderToSuppliers } from '../utils/orderBroadcaster.util.js';
import {
  requireAuthenticatedUser,
  ensureAuthenticatedProfile,
} from '../middlewares/ownership.middleware.js';

class HttpPaymentError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.name = 'HttpPaymentError';
    this.statusCode = statusCode;
  }
}

function getRazorpayCredentials() {
  const keyId = typeof process.env.RAZORPAY_KEY_ID === 'string' ? process.env.RAZORPAY_KEY_ID.trim() : '';
  const keySecret = typeof process.env.RAZORPAY_KEY_SECRET === 'string' ? process.env.RAZORPAY_KEY_SECRET.trim() : '';

  const isConfigured = Boolean(
    keyId &&
      keySecret &&
      keyId !== 'your_razorpay_key_id' &&
      keySecret !== 'your_razorpay_key_secret'
  );

  return { keyId, keySecret, isConfigured };
}

export const paymentGateway = {
  getRazorpayClient() {
    const { keyId, keySecret, isConfigured } = getRazorpayCredentials();
    if (!isConfigured) {
      return null;
    }
    return new Razorpay({
      key_id: keyId,
      key_secret: keySecret,
    });
  },
};

function verifyTimingSafeSignature({ razorpayOrderId, razorpayPaymentId, razorpaySignature, keySecret }) {
  const expectedSignature = crypto
    .createHmac('sha256', keySecret)
    .update(`${razorpayOrderId}|${razorpayPaymentId}`)
    .digest('hex');

  const normalizedIncoming = razorpaySignature.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(normalizedIncoming)) {
    return false;
  }

  const expectedBuf = Buffer.from(expectedSignature, 'hex');
  const actualBuf = Buffer.from(normalizedIncoming, 'hex');
  if (expectedBuf.length !== actualBuf.length) {
    return false;
  }

  return crypto.timingSafeEqual(expectedBuf, actualBuf);
}

function parseShippingAddressSafe(shippingAddress) {
  if (shippingAddress === undefined || shippingAddress === null || shippingAddress === '') {
    return {};
  }
  let parsed = shippingAddress;
  if (typeof shippingAddress === 'string') {
    try {
      parsed = JSON.parse(shippingAddress);
    } catch {
      throw new HttpPaymentError(400, 'Invalid shippingAddress format');
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HttpPaymentError(400, 'Invalid shippingAddress payload');
  }
  return { ...parsed };
}

function resolveRazorpayPaymentMethod(rzpPayment) {
  const method = String(rzpPayment?.method || '').trim().toLowerCase();
  if (method === 'card') return 'CARD';
  if (method === 'netbanking') return 'NETBANKING';
  if (method === 'wallet') return 'WALLET';
  return 'UPI';
}

async function computeVerifiedOrder(
  prismaClient,
  { items, couponCode, shippingAddress, resellerMargin } = {},
  { calculateCouponDiscountFn, calculateShippingFeeFn }
) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new HttpPaymentError(400, 'Order items are required for payment verification');
  }

  const normalizedItems = [];
  const qtyByProductId = new Map();

  for (const item of items) {
    const productId = typeof item?.productId === 'string' ? item.productId.trim() : '';
    if (!productId) {
      throw new HttpPaymentError(400, 'Each order item must specify a valid productId');
    }

    let qty = 1;
    if (item?.quantity !== undefined && item?.quantity !== null) {
      if (typeof item.quantity === 'boolean') {
        throw new HttpPaymentError(400, `Invalid quantity for product ${productId}`);
      }
      const parsedQty = Number(item.quantity);
      if (!Number.isInteger(parsedQty) || parsedQty < 1 || parsedQty > 1000) {
        throw new HttpPaymentError(400, `Invalid quantity for product ${productId}`);
      }
      qty = parsedQty;
    }

    const size = typeof item?.size === 'string' && item.size.trim() ? item.size.trim() : 'Free Size';
    normalizedItems.push({ productId, quantity: qty, size });
    qtyByProductId.set(productId, (qtyByProductId.get(productId) || 0) + qty);
  }

  const productIds = Array.from(qtyByProductId.keys());
  const dbProducts = await prismaClient.product.findMany({
    where: { id: { in: productIds } },
  });
  const productMap = new Map(dbProducts.map((p) => [p.id, p]));

  let subtotal = 0;
  const validatedItems = [];

  for (const item of normalizedItems) {
    const product = productMap.get(item.productId);
    if (!product) {
      throw new HttpPaymentError(404, `Product with ID ${item.productId} was not found.`);
    }
    if (product.isDeleted || product.isActive === false) {
      throw new HttpPaymentError(
        400,
        `Product "${product.title || item.productId}" is discontinued or unavailable.`
      );
    }

    const unitPrice = Number(product.price);
    if (!Number.isFinite(unitPrice) || unitPrice < 0) {
      throw new HttpPaymentError(400, `Invalid catalog price for product ${item.productId}`);
    }

    const totalRequestedQty = qtyByProductId.get(item.productId) || item.quantity;
    if (typeof product.stock === 'number' && product.stock < totalRequestedQty) {
      throw new HttpPaymentError(
        400,
        `Insufficient stock for "${product.title || item.productId}". Only ${product.stock} left in stock.`
      );
    }

    subtotal += unitPrice * item.quantity;
    validatedItems.push({
      productId: product.id,
      quantity: item.quantity,
      price: unitPrice,
      size: item.size,
    });
  }

  let validatedResellerMargin = 0;
  if (resellerMargin !== undefined && resellerMargin !== null && resellerMargin !== '') {
    if (typeof resellerMargin === 'boolean') {
      throw new HttpPaymentError(400, 'Reseller margin must be a non-negative finite number');
    }
    const parsedMargin = Number(resellerMargin);
    if (!Number.isFinite(parsedMargin) || parsedMargin < 0) {
      throw new HttpPaymentError(400, 'Reseller margin must be a non-negative finite number');
    }
    const maxAllowedMargin = Math.min(10000, subtotal * 2);
    if (parsedMargin > maxAllowedMargin) {
      throw new HttpPaymentError(
        400,
        `Reseller margin cannot exceed ₹${maxAllowedMargin}`
      );
    }
    validatedResellerMargin = Math.round(parsedMargin * 100) / 100;
  }

  const cleanCouponCode = typeof couponCode === 'string' ? couponCode.trim().toUpperCase() : '';
  let discount = 0;
  let dbCoupon = null;
  if (cleanCouponCode) {
    if (prismaClient.coupon?.findUnique) {
      dbCoupon = await prismaClient.coupon.findUnique({ where: { code: cleanCouponCode } });
    }
    if (typeof calculateCouponDiscountFn === 'function') {
      const rawDiscount = Number(await calculateCouponDiscountFn(cleanCouponCode, subtotal));
      if (Number.isFinite(rawDiscount) && rawDiscount > 0) {
        discount = Math.min(subtotal, rawDiscount);
      }
    }
  }
  const isDbCoupon = Boolean(dbCoupon) || Boolean(cleanCouponCode && !prismaClient.coupon?.findUnique);

  let shippingFee = 0;
  let shippingQuoteSource = 'NONE';
  if (typeof calculateShippingFeeFn === 'function') {
    const rawShippingResult = await calculateShippingFeeFn({
      subtotal,
      discount,
      items: validatedItems,
      shippingAddress,
      prismaClient,
    });
    const rawShipping =
      rawShippingResult && typeof rawShippingResult === 'object'
        ? Number(rawShippingResult.shippingFee)
        : Number(rawShippingResult);
    if (Number.isFinite(rawShipping) && rawShipping >= 0) {
      shippingFee = rawShipping;
    }
    shippingQuoteSource =
      rawShippingResult && typeof rawShippingResult === 'object' && rawShippingResult.source
        ? String(rawShippingResult.source)
        : 'SERVER_COMPUTED';
  }

  const verifiedTotal = Math.max(
    0,
    Math.round((subtotal - discount + shippingFee + validatedResellerMargin) * 100) / 100
  );
  const verifiedAmountPaise = Math.round(verifiedTotal * 100);

  if (!Number.isFinite(verifiedTotal) || verifiedAmountPaise <= 0) {
    throw new HttpPaymentError(400, 'Verified order total must be greater than zero');
  }

  return {
    subtotal,
    discount,
    shippingFee,
    shippingQuoteSource,
    validatedResellerMargin,
    verifiedTotal,
    verifiedAmountPaise,
    validatedItems,
    qtyByProductId,
    productMap,
    couponCode: cleanCouponCode,
    dbCoupon,
    isDbCoupon,
  };
}

async function findExistingOrderByRazorpayIds(client, razorpayOrderId, razorpayPaymentId) {
  if (!client?.order?.findFirst) return null;
  return client.order.findFirst({
    where: {
      OR: [
        { shippingAddress: { path: ['razorpayPaymentId'], equals: razorpayPaymentId } },
        { shippingAddress: { path: ['razorpayOrderId'], equals: razorpayOrderId } },
      ],
    },
  });
}

function buildVerifiedEmailAddress(req, parsedAddress, customerEmail) {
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
    : String(customerEmail || parsedAddress?.email || '').trim();

  if (
    parsedAddress &&
    typeof parsedAddress === 'object' &&
    incomingEmail &&
    incomingEmail.includes('@') &&
    !incomingEmail.endsWith('@customer.meesho')
  ) {
    parsedAddress.email = incomingEmail;
  }

  return incomingEmail;
}

/**
 * Factory creating Razorpay payment handlers with injectable dependencies for offline testing.
 */
export function createPaymentHandlers({
  prismaClient = prisma,
  getRazorpayClient = () => paymentGateway.getRazorpayClient(),
  calculateCouponDiscountFn = calculateCouponDiscount,
  calculateShippingFeeFn = async ({ subtotal, items, shippingAddress, prismaClient: client }) => {
    const totalQty = Array.isArray(items)
      ? items.reduce((sum, it) => sum + Math.max(1, Number(it?.quantity || 1)), 0)
      : 1;
    const quote = await calculateServerShippingQuote(client || prisma, {
      destinationPincode: shippingAddress?.pincode || shippingAddress?.pin,
      subtotal,
      weightKg: Math.max(0.5, totalQty * 0.5),
      paymentMethod: 'PREPAID',
    });
    return { shippingFee: quote.shippingFee, source: quote.source };
  },
  sendOrderConfirmationEmailFn = sendOrderConfirmationEmail,
  broadcastNewOrderToSuppliersFn = broadcastNewOrderToSuppliers,
} = {}) {
  /**
   * Get Razorpay Client Configuration
   * GET /api/v1/payment/razorpay/config
   */
  const getRazorpayConfig = async (req, res) => {
    const { keyId, isConfigured } = getRazorpayCredentials();

    return res.status(200).json({
      success: true,
      isConfigured,
      keyId: isConfigured ? keyId : null,
      isSandbox: keyId ? keyId.startsWith('rzp_test_') : false,
    });
  };

  /**
   * Create a new Razorpay Order
   * POST /api/v1/payment/razorpay/create-order
   */
  const createRazorpayOrder = async (req, res) => {
    try {
      const userId = requireAuthenticatedUser(req, res);
      if (!userId) return;

      const {
        amount,
        currency = 'INR',
        receipt,
        notes = {},
        items: bodyItems,
        couponCode: bodyCouponCode,
        shippingAddress: bodyShippingAddress,
        resellerMargin: bodyResellerMargin,
        orderPayload,
      } = req.body || {};

      const cleanCurrency = typeof currency === 'string' ? currency.trim().toUpperCase() : 'INR';
      if (!/^[A-Z]{3}$/.test(cleanCurrency)) {
        return res.status(400).json({
          success: false,
          message: 'Valid 3-letter currency code is required',
        });
      }

      const items = bodyItems !== undefined ? bodyItems : orderPayload?.items;
      const couponCode = bodyCouponCode !== undefined ? bodyCouponCode : orderPayload?.couponCode;
      const rawShippingAddress =
        bodyShippingAddress !== undefined ? bodyShippingAddress : orderPayload?.shippingAddress;
      const resellerMargin =
        bodyResellerMargin !== undefined ? bodyResellerMargin : orderPayload?.resellerMargin;

      let amountInPaise = 0;

      if (items !== undefined) {
        const parsedAddr = parseShippingAddressSafe(rawShippingAddress);
        const verified = await computeVerifiedOrder(
          prismaClient,
          { items, couponCode, shippingAddress: parsedAddr, resellerMargin },
          { calculateCouponDiscountFn, calculateShippingFeeFn }
        );
        amountInPaise = verified.verifiedAmountPaise;

        if (amount !== undefined && amount !== null && amount !== '') {
          const parsedClientAmount = typeof amount === 'boolean' ? NaN : Number(amount);
          if (!Number.isFinite(parsedClientAmount) || parsedClientAmount <= 0) {
            return res.status(400).json({
              success: false,
              message: 'Valid order amount is required',
            });
          }
          if (Math.round(parsedClientAmount * 100) !== amountInPaise) {
            return res.status(400).json({
              success: false,
              message: 'Order amount mismatch with server-verified product pricing',
            });
          }
        }
      } else {
        const parsedAmount = typeof amount === 'boolean' || amount === null || amount === '' ? NaN : Number(amount);
        if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
          return res.status(400).json({
            success: false,
            message: 'Valid order amount is required',
          });
        }
        amountInPaise = Math.round(parsedAmount * 100);
        if (amountInPaise <= 0) {
          return res.status(400).json({
            success: false,
            message: 'Valid order amount is required',
          });
        }
      }

      const rzp = getRazorpayClient();
      if (!rzp || typeof rzp.orders?.create !== 'function') {
        return res.status(400).json({
          success: false,
          message: 'Razorpay keys not configured in backend .env. Please add RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET.',
        });
      }

      const sanitizedNotes =
        notes && typeof notes === 'object' && !Array.isArray(notes) ? { ...notes } : {};
      const options = {
        amount: amountInPaise,
        currency: cleanCurrency,
        receipt:
          typeof receipt === 'string' && receipt.trim()
            ? receipt.trim().slice(0, 40)
            : `rcpt_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
        notes: {
          ...sanitizedNotes,
          userId,
        },
      };

      const order = await rzp.orders.create(options);
      const { keyId } = getRazorpayCredentials();

      return res.status(200).json({
        success: true,
        data: {
          orderId: order.id,
          amount: order.amount,
          currency: order.currency,
          receipt: order.receipt,
          keyId: keyId || null,
        },
      });
    } catch (err) {
      if (err instanceof HttpPaymentError) {
        return res.status(err.statusCode).json({
          success: false,
          message: err.message,
        });
      }
      console.error('Error creating Razorpay order:', err);
      return res.status(500).json({
        success: false,
        message: err.message || 'Failed to initialize Razorpay order',
      });
    }
  };

  /**
   * Verify Razorpay Payment Signature, authoritative Razorpay API state, and finalize order
   * POST /api/v1/payment/razorpay/verify
   */
  const verifyRazorpayPayment = async (req, res) => {
    try {
      const userId = requireAuthenticatedUser(req, res);
      if (!userId) return;

      const {
        razorpay_order_id,
        razorpay_payment_id,
        razorpay_signature,
        orderPayload,
      } = req.body || {};

      const razorpayOrderId = typeof razorpay_order_id === 'string' ? razorpay_order_id.trim() : '';
      const razorpayPaymentId = typeof razorpay_payment_id === 'string' ? razorpay_payment_id.trim() : '';
      const razorpaySignature = typeof razorpay_signature === 'string' ? razorpay_signature.trim() : '';

      if (!razorpayOrderId || !razorpayPaymentId || !razorpaySignature) {
        return res.status(400).json({
          success: false,
          message: 'Payment verification parameters missing',
        });
      }

      const { isConfigured, keySecret } = getRazorpayCredentials();
      if (!isConfigured || !keySecret) {
        return res.status(400).json({
          success: false,
          message: 'Razorpay credentials are not configured on server',
        });
      }

      if (
        !verifyTimingSafeSignature({
          razorpayOrderId,
          razorpayPaymentId,
          razorpaySignature,
          keySecret,
        })
      ) {
        return res.status(400).json({
          success: false,
          message: 'Invalid payment signature. Payment verification failed.',
        });
      }

      // Replay protection MUST execute BEFORE item/stock checks so replays always yield 409
      const existingOrder = await findExistingOrderByRazorpayIds(
        prismaClient,
        razorpayOrderId,
        razorpayPaymentId
      );
      if (existingOrder) {
        return res.status(409).json({
          success: false,
          message: 'This payment has already been verified and applied to an order.',
        });
      }

      const {
        items,
        shippingAddress,
        couponCode,
        referralCode: payloadReferralCode,
        resellerMargin: payloadResellerMargin,
        customerEmail,
      } = orderPayload || {};

      const resellerMargin =
        payloadResellerMargin !== undefined ? payloadResellerMargin : req.body?.resellerMargin;
      const referralCode =
        payloadReferralCode !== undefined ? payloadReferralCode : req.body?.referralCode;

      const parsedAddress = parseShippingAddressSafe(shippingAddress);
      const verified = await computeVerifiedOrder(
        prismaClient,
        { items, couponCode, shippingAddress: parsedAddress, resellerMargin },
        { calculateCouponDiscountFn, calculateShippingFeeFn }
      );

      const rzp = getRazorpayClient();
      if (!rzp || typeof rzp.orders?.fetch !== 'function') {
        return res.status(400).json({
          success: false,
          message: 'Razorpay client is unavailable on server',
        });
      }

      let rzpOrder;
      try {
        rzpOrder = await rzp.orders.fetch(razorpayOrderId);
      } catch (rzpErr) {
        const status = rzpErr?.statusCode >= 400 && rzpErr?.statusCode < 500 ? 400 : 502;
        return res.status(status).json({
          success: false,
          message: `Failed to verify Razorpay order status: ${rzpErr?.error?.description || rzpErr?.message || 'Gateway error'}`,
        });
      }

      if (!rzpOrder || (rzpOrder.id && rzpOrder.id !== razorpayOrderId)) {
        return res.status(400).json({
          success: false,
          message: 'Razorpay order record not found or mismatched.',
        });
      }

      if (String(rzpOrder.status || '').toLowerCase() !== 'paid') {
        return res.status(400).json({
          success: false,
          message: `Razorpay order is not paid (current status: ${rzpOrder.status || 'unknown'}).`,
        });
      }

      if (rzpOrder.currency && String(rzpOrder.currency).toUpperCase() !== 'INR') {
        return res.status(400).json({
          success: false,
          message: `Unsupported Razorpay order currency: ${rzpOrder.currency}`,
        });
      }

      if (rzpOrder.notes?.userId && rzpOrder.notes.userId !== userId) {
        return res.status(403).json({
          success: false,
          message: 'Forbidden: Razorpay order belongs to a different user.',
        });
      }

      const paidPaise = Number(rzpOrder.amount_paid);
      if (!Number.isFinite(paidPaise) || paidPaise !== verified.verifiedAmountPaise) {
        return res.status(400).json({
          success: false,
          message: `Payment amount mismatch: paid ₹${(paidPaise || 0) / 100}, expected ₹${verified.verifiedTotal}.`,
        });
      }

      let rzpPayment = null;
      if (typeof rzp.payments?.fetch === 'function') {
        try {
          rzpPayment = await rzp.payments.fetch(razorpayPaymentId);
        } catch (payErr) {
          const status = payErr?.statusCode >= 400 && payErr?.statusCode < 500 ? 400 : 502;
          return res.status(status).json({
            success: false,
            message: `Failed to verify Razorpay payment record: ${payErr?.error?.description || payErr?.message || 'Gateway error'}`,
          });
        }

        if (!rzpPayment) {
          return res.status(400).json({
            success: false,
            message: 'Razorpay payment record not found.',
          });
        }

        if (rzpPayment.order_id && rzpPayment.order_id !== razorpayOrderId) {
          return res.status(400).json({
            success: false,
            message: 'Razorpay payment does not belong to the specified order.',
          });
        }

        const paymentState = String(rzpPayment.status || '').toLowerCase();
        if (paymentState !== 'captured' && paymentState !== 'authorized') {
          return res.status(400).json({
            success: false,
            message: `Razorpay payment is not captured or authorized (status: ${rzpPayment.status || 'unknown'}).`,
          });
        }

        if (rzpPayment.currency && String(rzpPayment.currency).toUpperCase() !== 'INR') {
          return res.status(400).json({
            success: false,
            message: `Unsupported Razorpay payment currency: ${rzpPayment.currency}`,
          });
        }

        if (rzpPayment.amount !== undefined && Number(rzpPayment.amount) !== verified.verifiedAmountPaise) {
          return res.status(400).json({
            success: false,
            message: 'Razorpay payment amount does not match verified order total.',
          });
        }
      }

      // Bind order strictly under authenticated req.user.id
      await ensureAuthenticatedProfile(prismaClient, userId, {
        email: req.user?.email,
        fullName: req.user?.fullName || 'Customer',
        phone: req.user?.phone,
        role: req.user?.role || 'CUSTOMER',
      });

      const incomingEmail = buildVerifiedEmailAddress(req, parsedAddress, customerEmail);
      const cleanReferralCode =
        typeof referralCode === 'string' && referralCode.trim()
          ? referralCode.trim().toUpperCase()
          : '';

      const finalShippingAddress = {
        ...parsedAddress,
        shippingFee: verified.shippingFee,
        shippingQuoteSource: verified.shippingQuoteSource,
        razorpayOrderId,
        razorpayPaymentId,
        paymentGateway: 'RAZORPAY',
        paymentVerifiedAt: new Date().toISOString(),
        ...(verified.validatedResellerMargin > 0
          ? { resellerMargin: verified.validatedResellerMargin }
          : {}),
        ...(cleanReferralCode ? { referralCode: cleanReferralCode } : {}),
      };

      const paymentMethod = resolveRazorpayPaymentMethod(rzpPayment);

      // Atomic Serializable transaction: replay re-check, conditional stock decrement, coupon guard, PAID order, cart clear, referral attribution
      const createdOrder = await prismaClient.$transaction(
        async (tx) => {
          const duplicateInTx = await findExistingOrderByRazorpayIds(
            tx,
            razorpayOrderId,
            razorpayPaymentId
          );
          if (duplicateInTx) {
            throw new HttpPaymentError(
              409,
              'This payment has already been verified and applied to an order.'
            );
          }

          for (const [productId, totalQty] of verified.qtyByProductId.entries()) {
            const stockUpdate = await tx.product.updateMany({
              where: {
                id: productId,
                isActive: true,
                isDeleted: false,
                stock: { gte: totalQty },
              },
              data: { stock: { decrement: totalQty } },
            });
            if (!stockUpdate || stockUpdate.count === 0) {
              throw new HttpPaymentError(
                400,
                `Insufficient stock or unavailable product for ID ${productId}.`
              );
            }
          }

          if (verified.couponCode && verified.isDbCoupon && tx.coupon?.updateMany) {
            const now = new Date();
            const currentCoupon = tx.coupon.findUnique
              ? await tx.coupon.findUnique({ where: { code: verified.couponCode } })
              : verified.dbCoupon;
            if (!currentCoupon) {
              throw new HttpPaymentError(400, `Coupon "${verified.couponCode}" is no longer available.`);
            }
            const couponWhere = {
              code: verified.couponCode,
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
              throw new HttpPaymentError(
                400,
                `Coupon "${verified.couponCode}" has expired, is inactive, or has reached its usage limit.`
              );
            }
          }

          const newOrder = await tx.order.create({
            data: {
              userId,
              totalAmount: verified.verifiedTotal,
              shippingAddress: finalShippingAddress,
              paymentMethod,
              paymentStatus: 'PAID',
              orderStatus: 'ORDERED',
              items: {
                create: verified.validatedItems.map((item) => ({
                  productId: item.productId,
                  quantity: item.quantity,
                  price: item.price,
                  size: item.size,
                  itemStatus: 'ORDERED',
                })),
              },
            },
            include: {
              items: {
                include: {
                  product: true,
                },
              },
              user: true,
            },
          });

          await tx.cartItem.deleteMany({
            where: { userId },
          });

          if (cleanReferralCode && tx.profile?.findFirst && tx.referral?.findFirst && tx.referral?.create) {
            const cleanSuffix = cleanReferralCode.replace(/^(MSHOPPY|AFF-)/, '');
            const referrerProfile = await tx.profile.findFirst({
              where: {
                OR: [
                  { storeName: cleanReferralCode },
                  { id: cleanReferralCode },
                  ...(cleanSuffix.length >= 3 ? [{ email: { startsWith: cleanSuffix.toLowerCase() } }] : []),
                  ...(cleanSuffix.length >= 4 ? [{ phone: { endsWith: cleanSuffix } }] : []),
                ],
              },
            });
            if (referrerProfile && referrerProfile.id !== userId) {
              const existingRef = await tx.referral.findFirst({
                where: {
                  referrerId: referrerProfile.id,
                  referredId: userId,
                },
              });
              if (!existingRef) {
                await tx.referral.create({
                  data: {
                    referrerId: referrerProfile.id,
                    referredId: userId,
                    code: cleanReferralCode,
                    rewardAmount: 0,
                    isRedeemed: false,
                  },
                });
              }
            }
          }

          return newOrder;
        },
        { isolationLevel: 'Serializable' }
      );

      // Non-fatal confirmation email & supplier SSE broadcast
      let recipientEmail = incomingEmail;
      if (!recipientEmail || recipientEmail.endsWith('@customer.meesho')) {
        recipientEmail =
          createdOrder?.user?.email ||
          (typeof finalShippingAddress === 'object' ? finalShippingAddress?.email : null);
      }
      const recipientName =
        (typeof finalShippingAddress === 'object' ? finalShippingAddress?.name : null) ||
        createdOrder?.user?.fullName ||
        'Valued Customer';

      const origin = req.headers?.origin || req.headers?.referer || '';
      const clientBase =
        origin.includes('vercel.app') || !origin.includes('localhost')
          ? 'https://meesho-clone-nu.vercel.app'
          : origin
          ? origin.replace(/\/+$/, '')
          : 'https://meesho-clone-nu.vercel.app';
      const trackingUrl = `${clientBase}/user-dashboard1?tab=orders${createdOrder?.id ? `&orderId=${createdOrder.id}` : ''}`;

      try {
        const emailResult = await sendOrderConfirmationEmailFn({
          order: createdOrder,
          email: recipientEmail || undefined,
          name: recipientName || undefined,
          trackingUrl,
        });
        console.log('📧 Razorpay order confirmation email outcome:', emailResult);
      } catch (emailErr) {
        console.warn('⚠️ Razorpay order confirmation email non-fatal notice:', emailErr.message);
      }

      try {
        if (typeof broadcastNewOrderToSuppliersFn === 'function') {
          broadcastNewOrderToSuppliersFn(createdOrder);
        }
      } catch (broadcastErr) {
        console.warn('⚠️ Razorpay supplier SSE broadcast notice:', broadcastErr.message);
      }

      return res.status(200).json({
        success: true,
        message: 'Payment verified and order placed successfully! 🎉',
        data: {
          ...createdOrder,
          razorpayOrderId,
          razorpayPaymentId,
          ...(verified.validatedResellerMargin > 0
            ? { resellerMargin: verified.validatedResellerMargin }
            : {}),
        },
      });
    } catch (err) {
      if (err instanceof HttpPaymentError) {
        return res.status(err.statusCode).json({
          success: false,
          message: err.message,
        });
      }
      console.error('Error verifying payment:', err);
      return res.status(500).json({
        success: false,
        message: err.message || 'Payment verification failed',
      });
    }
  };

  return {
    getRazorpayConfig,
    createRazorpayOrder,
    verifyRazorpayPayment,
  };
}

const defaultHandlers = createPaymentHandlers();

export const getRazorpayConfig = defaultHandlers.getRazorpayConfig;
export const createRazorpayOrder = defaultHandlers.createRazorpayOrder;
export const verifyRazorpayPayment = defaultHandlers.verifyRazorpayPayment;
