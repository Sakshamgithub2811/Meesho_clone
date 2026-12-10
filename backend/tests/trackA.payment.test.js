import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { Duplex } from 'node:stream';
import { mock } from 'node:test';
import express from 'express';

import prisma from '../src/config/prisma.js';
import transporter from '../src/config/emailTransporter.js';
import redisClient from '../src/config/redisClient.js';
import paymentRoutes from '../src/routes/payment.routes.js';
import cartRoutes from '../src/routes/cart.routes.js';
import addressRoutes from '../src/routes/address.routes.js';
import * as paymentController from '../src/controllers/payment.controller.js';
import { signServerToken } from '../src/utils/tokenVerifier.util.js';

const TEST_JWT_SECRET = 'track-a3-payment-test-secret-32chars!';
const TEST_RZP_KEY_ID = 'rzp_test_unit_key';
const TEST_RZP_SECRET = 'rzp_test_unit_secret';

test.after(async () => {
  try {
    if (redisClient?.isOpen) {
      await redisClient.quit();
    } else if (redisClient?.destroy) {
      redisClient.destroy();
    }
  } catch {
    // ignore offline redis cleanup error
  }
});

function signRazorpay(orderId, paymentId, secret = TEST_RZP_SECRET) {
  return crypto
    .createHmac('sha256', secret)
    .update(`${orderId}|${paymentId}`)
    .digest('hex');
}

function getJsonPathValue(obj, pathSegments) {
  let curr = obj;
  for (const seg of pathSegments || []) {
    if (curr == null || typeof curr !== 'object') return undefined;
    curr = curr[seg];
  }
  return curr;
}

function matchesWhere(row, where = {}) {
  if (!where || typeof where !== 'object') return true;
  for (const [key, filter] of Object.entries(where)) {
    if (key === 'OR' && Array.isArray(filter)) {
      if (!filter.some((sub) => matchesWhere(row, sub))) return false;
      continue;
    }
    const value = row?.[key];
    if (filter && typeof filter === 'object' && !Array.isArray(filter)) {
      if (Array.isArray(filter.path) && 'equals' in filter) {
        if (getJsonPathValue(value, filter.path) !== filter.equals) return false;
        continue;
      }
      if (Array.isArray(filter.in)) {
        if (!filter.in.includes(value)) return false;
        continue;
      }
      if ('gt' in filter) {
        const a = value instanceof Date ? value.getTime() : Number(new Date(value));
        const b = filter.gt instanceof Date ? filter.gt.getTime() : Number(new Date(filter.gt));
        if (!(a > b)) return false;
        continue;
      }
      if ('gte' in filter) {
        if (!(Number(value) >= Number(filter.gte))) return false;
        continue;
      }
      if ('lt' in filter) {
        if (!(Number(value) < Number(filter.lt))) return false;
        continue;
      }
      if ('equals' in filter) {
        if (filter.mode === 'insensitive') {
          if (String(value || '').toLowerCase() !== String(filter.equals || '').toLowerCase()) return false;
        } else if (value !== filter.equals) {
          return false;
        }
        continue;
      }
    }
    if (value !== filter) return false;
  }
  return true;
}

function createMockPaymentEnv({
  couponDiscount = 0,
  shippingFee = 0,
  rzpOrdersFetchImpl,
  rzpPaymentsFetchImpl,
  rzpOrdersCreateImpl,
  beforeTxStockUpdate,
  initialStockKurti = 10,
  couponRecord,
} = {}) {
  const state = {
    profiles: new Map([
      [
        'cust_1',
        {
          id: 'cust_1',
          email: 'cust1@example.com',
          phone: '9111111111',
          fullName: 'Buyer One',
          storeName: 'MSHOPPY1111',
          role: 'CUSTOMER',
          isActive: true,
          isDeleted: false,
        },
      ],
      [
        'cust_2',
        {
          id: 'cust_2',
          email: 'cust2@example.com',
          phone: '9222222222',
          fullName: 'Buyer Two',
          storeName: 'MSHOPPY2222',
          role: 'CUSTOMER',
          isActive: true,
          isDeleted: false,
        },
      ],
    ]),
    products: new Map([
      [
        'prod_kurti',
        {
          id: 'prod_kurti',
          title: 'Jaipur Cotton Kurti',
          price: 499,
          stock: initialStockKurti,
          supplierId: 'sup_1',
          isActive: true,
          isDeleted: false,
        },
      ],
      [
        'prod_saree',
        {
          id: 'prod_saree',
          title: 'Silk Saree',
          price: 800,
          stock: 5,
          supplierId: 'sup_1',
          isActive: true,
          isDeleted: false,
        },
      ],
      [
        'prod_deleted',
        {
          id: 'prod_deleted',
          title: 'Discontinued Item',
          price: 250,
          stock: 5,
          supplierId: 'sup_1',
          isActive: false,
          isDeleted: true,
        },
      ],
    ]),
    orders: new Map(),
    cartItems: [
      { id: 'cart_1', userId: 'cust_1', productId: 'prod_kurti', quantity: 1, size: 'M', createdAt: new Date() },
      { id: 'cart_2', userId: 'cust_2', productId: 'prod_saree', quantity: 1, size: 'Free', createdAt: new Date() },
      { id: 'cart_guest', userId: 'guest_abcd', productId: 'prod_kurti', quantity: 2, size: 'L', createdAt: new Date() },
    ],
    addresses: new Map([
      [
        'addr_1',
        {
          id: 'addr_1',
          userId: 'cust_1',
          fullName: 'Buyer One',
          phone: '9111111111',
          pincode: '110001',
          addressLine: '10 MG Road',
          city: 'Delhi',
          state: 'Delhi',
          isDefault: true,
          createdAt: new Date(),
        },
      ],
      [
        'addr_2',
        {
          id: 'addr_2',
          userId: 'cust_2',
          fullName: 'Buyer Two',
          phone: '9222222222',
          pincode: '400001',
          addressLine: '20 Marine Drive',
          city: 'Mumbai',
          state: 'Maharashtra',
          isDefault: true,
          createdAt: new Date(),
        },
      ],
    ]),
    coupons: new Map([
      [
        'SAVE100',
        couponRecord || {
          id: 'coup_1',
          code: 'SAVE100',
          isActive: true,
          usageLimit: 10,
          usedCount: 0,
          expiresAt: new Date(Date.now() + 86400_000),
        },
      ],
    ]),
    referrals: [],
    wallets: new Map([
      ['cust_1', { id: 'wal_1', userId: 'cust_1', balance: 0, pending: 0 }],
      ['cust_2', { id: 'wal_2', userId: 'cust_2', balance: 0, pending: 0 }],
    ]),
    walletTransactions: [],
    txCalls: [],
    emailsSent: [],
    rzpCalls: {
      ordersCreate: [],
      ordersFetch: [],
      paymentsFetch: [],
    },
  };

  const mockPrisma = {
    profile: {
      findUnique: async ({ where }) => state.profiles.get(where.id) || null,
      findFirst: async ({ where } = {}) => {
        for (const prof of state.profiles.values()) {
          if (matchesWhere(prof, where)) return prof;
        }
        return null;
      },
      upsert: async ({ where, update, create }) => {
        const existing = state.profiles.get(where.id);
        if (existing) {
          Object.assign(existing, update || {});
          return existing;
        }
        const created = { id: where.id, isActive: true, isDeleted: false, ...create };
        state.profiles.set(created.id, created);
        return created;
      },
    },
    product: {
      findMany: async ({ where } = {}) =>
        Array.from(state.products.values()).filter((p) => matchesWhere(p, where)),
      update: async ({ where, data }) => {
        const prod = state.products.get(where.id);
        if (!prod) throw new Error(`Product ${where.id} not found`);
        if (data?.stock?.decrement !== undefined) {
          prod.stock -= data.stock.decrement;
        }
        return prod;
      },
      updateMany: async ({ where, data }) => {
        if (typeof beforeTxStockUpdate === 'function') {
          await beforeTxStockUpdate(state, where, data);
        }
        let count = 0;
        for (const prod of state.products.values()) {
          if (matchesWhere(prod, where)) {
            if (data?.stock?.decrement !== undefined) {
              prod.stock -= data.stock.decrement;
            }
            count += 1;
          }
        }
        return { count };
      },
    },
    order: {
      findFirst: async ({ where } = {}) => {
        for (const ord of state.orders.values()) {
          if (matchesWhere(ord, where)) return ord;
        }
        return null;
      },
      findMany: async ({ where } = {}) =>
        Array.from(state.orders.values()).filter((ord) => matchesWhere(ord, where)),
      create: async ({ data }) => {
        const id = data.id || crypto.randomUUID();
        const created = {
          id,
          userId: data.userId,
          totalAmount: data.totalAmount,
          shippingAddress: data.shippingAddress,
          paymentMethod: data.paymentMethod,
          paymentStatus: data.paymentStatus,
          orderStatus: data.orderStatus,
          items: (data.items?.create || []).map((it, idx) => ({
            id: `oi_${id}_${idx}`,
            orderId: id,
            ...it,
            product: state.products.get(it.productId) || null,
          })),
          user: state.profiles.get(data.userId) || null,
          createdAt: new Date(),
        };
        state.orders.set(id, created);
        return created;
      },
    },
    cartItem: {
      findMany: async ({ where } = {}) =>
        state.cartItems
          .filter((c) => matchesWhere(c, where))
          .map((c) => ({
            ...c,
            product: state.products.get(c.productId) || { id: c.productId, price: 0, originalPrice: 0 },
          })),
      deleteMany: async ({ where }) => {
        const before = state.cartItems.length;
        state.cartItems = state.cartItems.filter((c) => c.userId !== where.userId);
        return { count: before - state.cartItems.length };
      },
    },
    address: {
      findMany: async ({ where } = {}) =>
        Array.from(state.addresses.values()).filter((a) => matchesWhere(a, where)),
      findUnique: async ({ where }) => state.addresses.get(where.id) || null,
      findFirst: async ({ where } = {}) => {
        for (const addr of state.addresses.values()) {
          if (matchesWhere(addr, where)) return addr;
        }
        return null;
      },
      create: async ({ data }) => {
        const id = data.id || crypto.randomUUID();
        const created = { id, ...data, createdAt: new Date() };
        state.addresses.set(id, created);
        return created;
      },
      delete: async ({ where }) => {
        const existing = state.addresses.get(where.id);
        state.addresses.delete(where.id);
        return existing;
      },
    },
    coupon: {
      findUnique: async ({ where }) => state.coupons.get(where.code) || null,
      updateMany: async ({ where, data }) => {
        let count = 0;
        for (const coupon of state.coupons.values()) {
          if (matchesWhere(coupon, where)) {
            if (data?.usedCount?.increment) {
              coupon.usedCount += data.usedCount.increment;
            }
            count += 1;
          }
        }
        return { count };
      },
    },
    referral: {
      findFirst: async ({ where } = {}) => state.referrals.find((r) => matchesWhere(r, where)) || null,
      create: async ({ data }) => {
        const rec = { id: `ref_${state.referrals.length + 1}`, ...data, createdAt: new Date() };
        state.referrals.push(rec);
        return rec;
      },
    },
    wallet: {
      findUnique: async ({ where }) => state.wallets.get(where.userId) || null,
      update: async ({ where, data }) => {
        const w = Array.from(state.wallets.values()).find((x) => x.id === where.id || x.userId === where.userId);
        if (w && data?.balance?.increment) w.balance += data.balance.increment;
        return w;
      },
    },
    walletTransaction: {
      create: async ({ data }) => {
        state.walletTransactions.push(data);
        return data;
      },
    },
  };

  // Clone state cleanly on rollback so transaction failures roll back earlier writes!
  mockPrisma.$transaction = async (cb, options = {}) => {
    state.txCalls.push(options);
    const snapshot = {
      products: new Map(Array.from(state.products.entries()).map(([k, v]) => [k, { ...v }])),
      orders: new Map(Array.from(state.orders.entries()).map(([k, v]) => [k, { ...v }])),
      cartItems: state.cartItems.map((c) => ({ ...c })),
      coupons: new Map(Array.from(state.coupons.entries()).map(([k, v]) => [k, { ...v }])),
      referrals: state.referrals.map((r) => ({ ...r })),
    };
    try {
      return await cb(mockPrisma);
    } catch (err) {
      state.products = snapshot.products;
      state.orders = snapshot.orders;
      state.cartItems = snapshot.cartItems;
      state.coupons = snapshot.coupons;
      state.referrals = snapshot.referrals;
      throw err;
    }
  };

  const mockRzpClient = {
    orders: {
      create: async (options) => {
        state.rzpCalls.ordersCreate.push(options);
        if (rzpOrdersCreateImpl) return rzpOrdersCreateImpl(options);
        return {
          id: `order_rzp_${state.rzpCalls.ordersCreate.length}`,
          amount: options.amount,
          currency: options.currency || 'INR',
          receipt: options.receipt,
          status: 'created',
        };
      },
      fetch: async (orderId) => {
        state.rzpCalls.ordersFetch.push(orderId);
        if (rzpOrdersFetchImpl) return rzpOrdersFetchImpl(orderId);
        return {
          id: orderId,
          status: 'paid',
          amount: 49900,
          amount_paid: 49900,
          currency: 'INR',
        };
      },
    },
    payments: {
      fetch: async (paymentId) => {
        state.rzpCalls.paymentsFetch.push(paymentId);
        if (rzpPaymentsFetchImpl) return rzpPaymentsFetchImpl(paymentId);
        return {
          id: paymentId,
          order_id: state.rzpCalls.ordersFetch.at(-1) || 'order_rzp_1',
          status: 'captured',
          amount: 49900,
          currency: 'INR',
          method: 'upi',
        };
      },
    },
  };

  return {
    state,
    mockPrisma,
    mockRzpClient,
    couponDiscount,
    shippingFee,
  };
}

function createMockRes() {
  const res = {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
  return res;
}

async function withEnv(vars, fn) {
  const prev = {};
  for (const [k, v] of Object.entries(vars)) {
    prev[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

function getHandlers(env) {
  assert.equal(
    typeof paymentController.createPaymentHandlers,
    'function',
    'payment.controller.js must export createPaymentHandlers for dependency-injected testing'
  );
  return paymentController.createPaymentHandlers({
    prismaClient: env.mockPrisma,
    getRazorpayClient: () => env.mockRzpClient,
    calculateCouponDiscountFn: async (code) => (code ? env.couponDiscount : 0),
    calculateShippingFeeFn: async () => env.shippingFee,
    sendOrderConfirmationEmailFn: async (payload) => {
      env.state.emailsSent.push(payload);
      return { success: true, messageId: 'mock_mail_payment' };
    },
    broadcastNewOrderToSuppliersFn: () => {},
  });
}

test('verifyRazorpayPayment: rejects missing signature or Razorpay IDs with 400 and creates no order', async () => {
  await withEnv({ RAZORPAY_KEY_ID: TEST_RZP_KEY_ID, RAZORPAY_KEY_SECRET: TEST_RZP_SECRET }, async () => {
    const env = createMockPaymentEnv();
    const { verifyRazorpayPayment } = getHandlers(env);

    for (const body of [
      {},
      { razorpay_order_id: 'order_1', razorpay_payment_id: 'pay_1' },
      { razorpay_order_id: 'order_1', razorpay_signature: 'sig_1' },
      { razorpay_payment_id: 'pay_1', razorpay_signature: 'sig_1' },
      { razorpay_order_id: '   ', razorpay_payment_id: 'pay_1', razorpay_signature: 'sig_1' },
    ]) {
      const req = {
        user: { id: 'cust_1', email: 'cust1@example.com', role: 'CUSTOMER' },
        headers: {},
        body,
      };
      const res = createMockRes();
      await verifyRazorpayPayment(req, res);
      assert.equal(res.statusCode, 400);
      assert.equal(res.body.success, false);
      assert.equal(env.state.orders.size, 0);
      assert.equal(env.state.rzpCalls.ordersFetch.length, 0);
    }
  });
});

test('verifyRazorpayPayment: rejects invalid or tampered HMAC signature with 400 without calling Razorpay API', async () => {
  await withEnv({ RAZORPAY_KEY_ID: TEST_RZP_KEY_ID, RAZORPAY_KEY_SECRET: TEST_RZP_SECRET }, async () => {
    const env = createMockPaymentEnv();
    const { verifyRazorpayPayment } = getHandlers(env);
    const validSig = signRazorpay('order_rzp_1', 'pay_rzp_1');

    for (const badSig of [
      'not_hex_at_all',
      validSig.slice(0, -2) + (validSig.endsWith('aa') ? 'bb' : 'aa'),
      validSig.slice(0, 10),
    ]) {
      const req = {
        user: { id: 'cust_1', email: 'cust1@example.com', role: 'CUSTOMER' },
        headers: {},
        body: {
          razorpay_order_id: 'order_rzp_1',
          razorpay_payment_id: 'pay_rzp_1',
          razorpay_signature: badSig,
          orderPayload: {
            items: [{ productId: 'prod_kurti', quantity: 1 }],
            shippingAddress: { name: 'Buyer One', phone: '9111111111' },
          },
        },
      };
      const res = createMockRes();
      await verifyRazorpayPayment(req, res);
      assert.equal(res.statusCode, 400);
      assert.equal(res.body.success, false);
      assert.equal(env.state.orders.size, 0);
      assert.equal(env.state.rzpCalls.ordersFetch.length, 0);
    }
  });
});

test('verifyRazorpayPayment: rejects valid HMAC when rzp.orders.fetch returns unpaid status (created/attempted) with 400', async () => {
  await withEnv({ RAZORPAY_KEY_ID: TEST_RZP_KEY_ID, RAZORPAY_KEY_SECRET: TEST_RZP_SECRET }, async () => {
    for (const status of ['created', 'attempted']) {
      const env = createMockPaymentEnv({
        rzpOrdersFetchImpl: async (orderId) => ({
          id: orderId,
          status,
          amount: 49900,
          amount_paid: 0,
          currency: 'INR',
        }),
      });
      const { verifyRazorpayPayment } = getHandlers(env);
      const rzpOrderId = `order_unpaid_${status}`;
      const rzpPaymentId = `pay_unpaid_${status}`;

      const req = {
        user: { id: 'cust_1', email: 'cust1@example.com', role: 'CUSTOMER' },
        headers: {},
        body: {
          razorpay_order_id: rzpOrderId,
          razorpay_payment_id: rzpPaymentId,
          razorpay_signature: signRazorpay(rzpOrderId, rzpPaymentId),
          orderPayload: {
            items: [{ productId: 'prod_kurti', quantity: 1 }],
            shippingAddress: { name: 'Buyer One', phone: '9111111111' },
            totalAmount: 499,
          },
        },
      };
      const res = createMockRes();
      await verifyRazorpayPayment(req, res);

      assert.equal(res.statusCode, 400);
      assert.equal(res.body.success, false);
      assert.equal(env.state.rzpCalls.ordersFetch.length, 1);
      assert.equal(env.state.orders.size, 0);
      assert.equal(env.state.products.get('prod_kurti').stock, 10);
    }
  });
});

test('verifyRazorpayPayment: rejects valid HMAC + paid status when amount_paid is less than DB verifiedTotal * 100', async () => {
  await withEnv({ RAZORPAY_KEY_ID: TEST_RZP_KEY_ID, RAZORPAY_KEY_SECRET: TEST_RZP_SECRET }, async () => {
    // Attacker creates a ₹1 Razorpay order (100 paise) for a ₹499*2 = ₹998 DB order,
    // and also tries to spoof item.price = 0.5 and totalAmount = 1 in orderPayload.
    const env = createMockPaymentEnv({
      rzpOrdersFetchImpl: async (orderId) => ({
        id: orderId,
        status: 'paid',
        amount: 100,
        amount_paid: 100,
        currency: 'INR',
      }),
      rzpPaymentsFetchImpl: async (paymentId) => ({
        id: paymentId,
        order_id: 'order_tampered_1',
        status: 'captured',
        amount: 100,
        currency: 'INR',
        method: 'upi',
      }),
    });
    const { verifyRazorpayPayment } = getHandlers(env);

    const req = {
      user: { id: 'cust_1', email: 'cust1@example.com', role: 'CUSTOMER' },
      headers: {},
      body: {
        razorpay_order_id: 'order_tampered_1',
        razorpay_payment_id: 'pay_tampered_1',
        razorpay_signature: signRazorpay('order_tampered_1', 'pay_tampered_1'),
        orderPayload: {
          items: [{ productId: 'prod_kurti', quantity: 2, price: 0.5 }],
          shippingAddress: { name: 'Buyer One', phone: '9111111111' },
          totalAmount: 1,
        },
      },
    };
    const res = createMockRes();
    await verifyRazorpayPayment(req, res);

    assert.equal(res.statusCode, 400);
    assert.equal(res.body.success, false);
    assert.equal(env.state.orders.size, 0, 'Must NOT create any Order when amount_paid mismatches DB total');
    assert.equal(env.state.products.get('prod_kurti').stock, 10, 'Must NOT decrement stock');
  });
});

test('verifyRazorpayPayment: rejects when rzp.payments.fetch returns uncaptured/mismatched-order payment', async () => {
  await withEnv({ RAZORPAY_KEY_ID: TEST_RZP_KEY_ID, RAZORPAY_KEY_SECRET: TEST_RZP_SECRET }, async () => {
    const env = createMockPaymentEnv({
      rzpOrdersFetchImpl: async (orderId) => ({
        id: orderId,
        status: 'paid',
        amount: 49900,
        amount_paid: 49900,
        currency: 'INR',
      }),
      rzpPaymentsFetchImpl: async (paymentId) => ({
        id: paymentId,
        order_id: 'different_order_999',
        status: 'captured',
        amount: 49900,
        currency: 'INR',
        method: 'upi',
      }),
    });
    const { verifyRazorpayPayment } = getHandlers(env);

    const req = {
      user: { id: 'cust_1', email: 'cust1@example.com', role: 'CUSTOMER' },
      headers: {},
      body: {
        razorpay_order_id: 'order_rzp_ok',
        razorpay_payment_id: 'pay_wrong_order',
        razorpay_signature: signRazorpay('order_rzp_ok', 'pay_wrong_order'),
        orderPayload: {
          items: [{ productId: 'prod_kurti', quantity: 1 }],
          shippingAddress: { name: 'Buyer One', phone: '9111111111' },
        },
      },
    };
    const res = createMockRes();
    await verifyRazorpayPayment(req, res);

    assert.equal(res.statusCode, 400);
    assert.equal(res.body.success, false);
    assert.equal(env.state.orders.size, 0);
  });
});

test('verifyRazorpayPayment: prevents replay attacks on duplicate razorpay_payment_id or razorpay_order_id', async () => {
  await withEnv({ RAZORPAY_KEY_ID: TEST_RZP_KEY_ID, RAZORPAY_KEY_SECRET: TEST_RZP_SECRET }, async () => {
    const env = createMockPaymentEnv({
      rzpOrdersFetchImpl: async (orderId) => ({
        id: orderId,
        status: 'paid',
        amount: 49900,
        amount_paid: 49900,
        currency: 'INR',
      }),
      rzpPaymentsFetchImpl: async (paymentId) => ({
        id: paymentId,
        order_id: 'order_replay_1',
        status: 'captured',
        amount: 49900,
        currency: 'INR',
        method: 'upi',
      }),
    });
    const { verifyRazorpayPayment } = getHandlers(env);

    // 1. First legitimate payment succeeds
    const firstReq = {
      user: { id: 'cust_1', email: 'cust1@example.com', role: 'CUSTOMER' },
      headers: {},
      body: {
        razorpay_order_id: 'order_replay_1',
        razorpay_payment_id: 'pay_replay_1',
        razorpay_signature: signRazorpay('order_replay_1', 'pay_replay_1'),
        orderPayload: {
          items: [{ productId: 'prod_kurti', quantity: 1 }],
          shippingAddress: { name: 'Buyer One', phone: '9111111111' },
        },
      },
    };
    const firstRes = createMockRes();
    await verifyRazorpayPayment(firstReq, firstRes);
    assert.equal(firstRes.statusCode, 200);
    assert.equal(env.state.orders.size, 1);
    assert.equal(env.state.products.get('prod_kurti').stock, 9);

    // 2. Exact replay of same payment + order ID -> rejected (409 or 400)
    const replaySameBoth = createMockRes();
    await verifyRazorpayPayment(
      {
        user: { id: 'cust_2', email: 'cust2@example.com', role: 'CUSTOMER' },
        headers: {},
        body: firstReq.body,
      },
      replaySameBoth
    );
    assert.ok([400, 409].includes(replaySameBoth.statusCode), `Expected 400 or 409 on replay, got ${replaySameBoth.statusCode}`);
    assert.equal(replaySameBoth.body.success, false);
    assert.equal(env.state.orders.size, 1);
    assert.equal(env.state.products.get('prod_kurti').stock, 9);

    // 3. Replay of same razorpay_payment_id with a new order ID -> rejected
    const replaySamePaymentId = createMockRes();
    await verifyRazorpayPayment(
      {
        user: { id: 'cust_1', email: 'cust1@example.com', role: 'CUSTOMER' },
        headers: {},
        body: {
          razorpay_order_id: 'order_replay_2',
          razorpay_payment_id: 'pay_replay_1',
          razorpay_signature: signRazorpay('order_replay_2', 'pay_replay_1'),
          orderPayload: firstReq.body.orderPayload,
        },
      },
      replaySamePaymentId
    );
    assert.ok([400, 409].includes(replaySamePaymentId.statusCode));
    assert.equal(env.state.orders.size, 1);

    // 4. Replay of same razorpay_order_id with a different payment ID -> rejected
    const replaySameOrderId = createMockRes();
    await verifyRazorpayPayment(
      {
        user: { id: 'cust_1', email: 'cust1@example.com', role: 'CUSTOMER' },
        headers: {},
        body: {
          razorpay_order_id: 'order_replay_1',
          razorpay_payment_id: 'pay_replay_2',
          razorpay_signature: signRazorpay('order_replay_1', 'pay_replay_2'),
          orderPayload: firstReq.body.orderPayload,
        },
      },
      replaySameOrderId
    );
    assert.ok([400, 409].includes(replaySameOrderId.statusCode));
    assert.equal(env.state.orders.size, 1);
  });
});

test('verifyRazorpayPayment: succeeds on valid signature + paid status + exact DB total (with coupon & shipping) and binds strictly to req.user.id', async () => {
  await withEnv({ RAZORPAY_KEY_ID: TEST_RZP_KEY_ID, RAZORPAY_KEY_SECRET: TEST_RZP_SECRET }, async () => {
    // 2 * 499 (998) + 800 (1798) - 100 coupon + 49 shipping = 1747 INR = 174700 paise
    const expectedTotal = 1747;
    const expectedPaise = expectedTotal * 100;

    const env = createMockPaymentEnv({
      couponDiscount: 100,
      shippingFee: 49,
      rzpOrdersFetchImpl: async (orderId) => ({
        id: orderId,
        status: 'paid',
        amount: expectedPaise,
        amount_paid: expectedPaise,
        currency: 'INR',
      }),
      rzpPaymentsFetchImpl: async (paymentId) => ({
        id: paymentId,
        order_id: 'order_happy_1',
        status: 'captured',
        amount: expectedPaise,
        currency: 'INR',
        method: 'card',
      }),
    });
    const { verifyRazorpayPayment } = getHandlers(env);

    const req = {
      user: { id: 'cust_1', email: 'cust1@example.com', fullName: 'Buyer One', role: 'CUSTOMER' },
      headers: { 'x-user-id': 'cust_2', 'x-user-email': 'attacker@example.com' },
      body: {
        userId: 'cust_2',
        razorpay_order_id: 'order_happy_1',
        razorpay_payment_id: 'pay_happy_1',
        razorpay_signature: signRazorpay('order_happy_1', 'pay_happy_1'),
        orderPayload: {
          userId: 'cust_2',
          items: [
            { productId: 'prod_kurti', quantity: 2, price: 1, size: 'M' },
            { productId: 'prod_saree', quantity: 1, price: 1, size: 'Free' },
          ],
          couponCode: 'SAVE100',
          shippingAddress: { name: 'Buyer One', phone: '9111111111', pincode: '110001' },
          totalAmount: 3, // tampered client total must be ignored
          customerEmail: 'attacker@example.com',
        },
      },
    };

    const res = createMockRes();
    await verifyRazorpayPayment(req, res);

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.success, true);
    assert.equal(res.body.data.userId, 'cust_1');
    assert.equal(res.body.data.paymentStatus, 'PAID');
    assert.equal(res.body.data.paymentMethod, 'CARD');
    assert.equal(res.body.data.totalAmount, expectedTotal);
    assert.equal(res.body.data.razorpayPaymentId, 'pay_happy_1');
    assert.equal(res.body.data.razorpayOrderId, 'order_happy_1');

    // Verify DB order, stock, cart, and coupon count
    assert.equal(env.state.orders.size, 1);
    const savedOrder = Array.from(env.state.orders.values())[0];
    assert.equal(savedOrder.userId, 'cust_1');
    assert.equal(savedOrder.totalAmount, expectedTotal);
    assert.equal(savedOrder.paymentStatus, 'PAID');
    assert.equal(savedOrder.shippingAddress.razorpayOrderId, 'order_happy_1');
    assert.equal(savedOrder.shippingAddress.razorpayPaymentId, 'pay_happy_1');
    assert.equal(env.state.products.get('prod_kurti').stock, 8);
    assert.equal(env.state.products.get('prod_saree').stock, 4);
    assert.equal(env.state.cartItems.some((c) => c.userId === 'cust_1'), false);
    assert.equal(env.state.cartItems.some((c) => c.userId === 'cust_2'), true);
    assert.equal(env.state.coupons.get('SAVE100').usedCount, 1);
  });
});

test('createRazorpayOrder: validates positive finite amount, computes/validates DB items server-side, and binds userId', async () => {
  await withEnv({ RAZORPAY_KEY_ID: TEST_RZP_KEY_ID, RAZORPAY_KEY_SECRET: TEST_RZP_SECRET }, async () => {
    const env = createMockPaymentEnv({ couponDiscount: 100, shippingFee: 0 });
    const { createRazorpayOrder } = getHandlers(env);

    // 1. Rejects non-finite, negative, zero, or malformed amounts
    for (const badAmount of [0, -100, NaN, Infinity, 'abc', true, null]) {
      const res = createMockRes();
      await createRazorpayOrder(
        {
          user: { id: 'cust_1', role: 'CUSTOMER' },
          body: { amount: badAmount },
        },
        res
      );
      assert.equal(res.statusCode, 400);
      assert.equal(res.body.success, false);
    }

    // 2. Rejects tampered client amount when items are provided (DB price 499*2 - 100 = 898)
    const mismatchRes = createMockRes();
    await createRazorpayOrder(
      {
        user: { id: 'cust_1', role: 'CUSTOMER' },
        body: {
          amount: 10,
          items: [{ productId: 'prod_kurti', quantity: 2 }],
          couponCode: 'SAVE100',
        },
      },
      mismatchRes
    );
    assert.equal(mismatchRes.statusCode, 400);
    assert.equal(mismatchRes.body.success, false);
    assert.equal(env.state.rzpCalls.ordersCreate.length, 0);

    // 3. Computes authoritative amount from items when amount matches or is omitted, and forces notes.userId = req.user.id
    const okRes = createMockRes();
    await createRazorpayOrder(
      {
        user: { id: 'cust_1', role: 'CUSTOMER' },
        body: {
          items: [{ productId: 'prod_kurti', quantity: 2 }],
          couponCode: 'SAVE100',
          notes: { userId: 'cust_2', note: 'checkout' },
        },
      },
      okRes
    );
    assert.equal(okRes.statusCode, 200);
    assert.equal(okRes.body.success, true);
    assert.equal(okRes.body.data.amount, 89800);
    assert.equal(env.state.rzpCalls.ordersCreate[0].notes.userId, 'cust_1');
  });
});

test('verifyRazorpayPayment: rejects overpayment amount_paid, missing items, inactive/deleted products, insufficient stock, and cross-user notes.userId', async () => {
  await withEnv({ RAZORPAY_KEY_ID: TEST_RZP_KEY_ID, RAZORPAY_KEY_SECRET: TEST_RZP_SECRET }, async () => {
    // 1. Overpayment mismatch (paid 60000 paise vs 49900 DB total) -> 400
    {
      const env = createMockPaymentEnv({
        rzpOrdersFetchImpl: async (orderId) => ({
          id: orderId,
          status: 'paid',
          amount: 60000,
          amount_paid: 60000,
          currency: 'INR',
        }),
      });
      const { verifyRazorpayPayment } = getHandlers(env);
      const res = createMockRes();
      await verifyRazorpayPayment(
        {
          user: { id: 'cust_1', email: 'cust1@example.com', role: 'CUSTOMER' },
          headers: {},
          body: {
            razorpay_order_id: 'order_overpay_1',
            razorpay_payment_id: 'pay_overpay_1',
            razorpay_signature: signRazorpay('order_overpay_1', 'pay_overpay_1'),
            orderPayload: {
              items: [{ productId: 'prod_kurti', quantity: 1 }],
              shippingAddress: { name: 'Buyer One', phone: '9111111111' },
            },
          },
        },
        res
      );
      assert.equal(res.statusCode, 400);
      assert.equal(res.body.success, false);
      assert.equal(env.state.orders.size, 0);
    }

    // 2. Missing items -> 400
    {
      const env = createMockPaymentEnv();
      const { verifyRazorpayPayment } = getHandlers(env);
      const res = createMockRes();
      await verifyRazorpayPayment(
        {
          user: { id: 'cust_1', email: 'cust1@example.com', role: 'CUSTOMER' },
          headers: {},
          body: {
            razorpay_order_id: 'order_empty_items',
            razorpay_payment_id: 'pay_empty_items',
            razorpay_signature: signRazorpay('order_empty_items', 'pay_empty_items'),
            orderPayload: { items: [], totalAmount: 499 },
          },
        },
        res
      );
      assert.equal(res.statusCode, 400);
      assert.equal(env.state.orders.size, 0);
    }

    // 3. Discontinued/deleted product & insufficient stock -> 400
    {
      const env = createMockPaymentEnv();
      const { verifyRazorpayPayment } = getHandlers(env);

      const deletedRes = createMockRes();
      await verifyRazorpayPayment(
        {
          user: { id: 'cust_1', role: 'CUSTOMER' },
          headers: {},
          body: {
            razorpay_order_id: 'order_del_1',
            razorpay_payment_id: 'pay_del_1',
            razorpay_signature: signRazorpay('order_del_1', 'pay_del_1'),
            orderPayload: { items: [{ productId: 'prod_deleted', quantity: 1 }] },
          },
        },
        deletedRes
      );
      assert.equal(deletedRes.statusCode, 400);
      assert.equal(env.state.orders.size, 0);

      const stockRes = createMockRes();
      await verifyRazorpayPayment(
        {
          user: { id: 'cust_1', role: 'CUSTOMER' },
          headers: {},
          body: {
            razorpay_order_id: 'order_stk_1',
            razorpay_payment_id: 'pay_stk_1',
            razorpay_signature: signRazorpay('order_stk_1', 'pay_stk_1'),
            orderPayload: { items: [{ productId: 'prod_saree', quantity: 99 }] },
          },
        },
        stockRes
      );
      assert.equal(stockRes.statusCode, 400);
      assert.equal(env.state.orders.size, 0);
    }

    // 4. Cross-user Razorpay order notes.userId -> 403
    {
      const env = createMockPaymentEnv({
        rzpOrdersFetchImpl: async (orderId) => ({
          id: orderId,
          status: 'paid',
          amount: 49900,
          amount_paid: 49900,
          currency: 'INR',
          notes: { userId: 'cust_2' },
        }),
      });
      const { verifyRazorpayPayment } = getHandlers(env);
      const res = createMockRes();
      await verifyRazorpayPayment(
        {
          user: { id: 'cust_1', role: 'CUSTOMER' },
          headers: {},
          body: {
            razorpay_order_id: 'order_other_user',
            razorpay_payment_id: 'pay_other_user',
            razorpay_signature: signRazorpay('order_other_user', 'pay_other_user'),
            orderPayload: { items: [{ productId: 'prod_kurti', quantity: 1 }] },
          },
        },
        res
      );
      assert.equal(res.statusCode, 403);
      assert.equal(env.state.orders.size, 0);
    }
  });
});

function invokeApp(app, method, url, { token, headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const normalizedHeaders = {};
    for (const [k, v] of Object.entries(headers)) {
      normalizedHeaders[k.toLowerCase()] = v;
    }
    if (token) normalizedHeaders.authorization = `Bearer ${token}`;

    const payload = body !== undefined ? Buffer.from(JSON.stringify(body), 'utf8') : null;
    if (payload) {
      normalizedHeaders['content-type'] = 'application/json';
      normalizedHeaders['content-length'] = String(payload.length);
    }

    const sock = new Duplex({
      read() {},
      write(_chunk, _enc, cb) {
        cb();
      },
    });
    sock.remoteAddress = '127.0.0.1';
    const req = new http.IncomingMessage(sock);
    req.method = method.toUpperCase();
    req.url = url;
    req.originalUrl = url;
    req.headers = normalizedHeaders;
    if (payload) req.push(payload);
    req.push(null);

    const res = new EventEmitter();
    res.statusCode = 200;
    res.locals = {};
    const resHeaders = new Map();
    const chunks = [];
    res.headersSent = false;
    res.setHeader = (name, val) => resHeaders.set(String(name).toLowerCase(), val);
    res.getHeader = (name) => resHeaders.get(String(name).toLowerCase());
    res.removeHeader = (name) => resHeaders.delete(String(name).toLowerCase());
    res.hasHeader = (name) => resHeaders.has(String(name).toLowerCase());
    res.getHeaders = () => Object.fromEntries(resHeaders.entries());
    res.writeHead = (code, hdrs = {}) => {
      res.statusCode = code;
      for (const [k, v] of Object.entries(hdrs)) res.setHeader(k, v);
      res.headersSent = true;
      return res;
    };
    res.write = (chunk) => {
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      return true;
    };
    res.end = (chunk) => {
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      res.headersSent = true;
      res.finished = true;
      const text = Buffer.concat(chunks).toString('utf8');
      let json = null;
      try {
        json = text ? JSON.parse(text) : null;
      } catch {
        json = text;
      }
      res.emit('finish');
      resolve({ status: res.statusCode, body: json });
    };

    app(req, res, (err) => {
      if (err) return reject(err);
      if (!res.finished) {
        res.statusCode = 404;
        res.end(JSON.stringify({ success: false, message: 'Not Found' }));
      }
    });
  });
}

test('HTTP route integration: /api/v1/payment/razorpay/verify enforces auth + Razorpay server verification via paymentGateway', async () => {
  await withEnv(
    {
      JWT_SECRET: TEST_JWT_SECRET,
      RAZORPAY_KEY_ID: TEST_RZP_KEY_ID,
      RAZORPAY_KEY_SECRET: TEST_RZP_SECRET,
    },
    async () => {
      assert.ok(
        paymentController.paymentGateway && typeof paymentController.paymentGateway.getRazorpayClient === 'function',
        'payment.controller.js must expose paymentGateway.getRazorpayClient'
      );

      const env = createMockPaymentEnv({
        rzpOrdersFetchImpl: async (orderId) => ({
          id: orderId,
          status: 'paid',
          amount: 49900,
          amount_paid: 49900,
          currency: 'INR',
        }),
        rzpPaymentsFetchImpl: async (paymentId) => ({
          id: paymentId,
          order_id: 'order_route_1',
          status: 'captured',
          amount: 49900,
          currency: 'INR',
          method: 'upi',
        }),
      });

      const saved = {
        profile: prisma.profile,
        product: prisma.product,
        order: prisma.order,
        cartItem: prisma.cartItem,
        coupon: prisma.coupon,
        razorpayCheckout: prisma.razorpayCheckout,
        $transaction: prisma.$transaction,
      };
      prisma.profile = env.mockPrisma.profile;
      prisma.product = env.mockPrisma.product;
      prisma.order = env.mockPrisma.order;
      prisma.cartItem = env.mockPrisma.cartItem;
      prisma.coupon = env.mockPrisma.coupon;
      prisma.razorpayCheckout = { findUnique: async () => null };
      prisma.$transaction = env.mockPrisma.$transaction;

      const gwMock = mock.method(paymentController.paymentGateway, 'getRazorpayClient', () => env.mockRzpClient);
      const mailMock = mock.method(transporter, 'sendMail', async () => ({ messageId: 'mock_route_mail' }));

      const app = express();
      app.use(express.json());
      app.use('/api/v1/payment', paymentRoutes);

      try {
        const token = signServerToken({ uid: 'cust_1', sub: 'cust_1', role: 'CUSTOMER' }, { jwtSecret: TEST_JWT_SECRET });

        const resp = await invokeApp(app, 'POST', '/api/v1/payment/razorpay/verify', {
          token,
          headers: { 'x-user-id': 'cust_2' },
          body: {
            razorpay_order_id: 'order_route_1',
            razorpay_payment_id: 'pay_route_1',
            razorpay_signature: signRazorpay('order_route_1', 'pay_route_1'),
            orderPayload: {
              items: [{ productId: 'prod_kurti', quantity: 1 }],
              shippingAddress: { name: 'Buyer One', phone: '9111111111' },
            },
          },
        });
        assert.equal(resp.status, 200);
        assert.equal(resp.body.success, true);
        assert.equal(resp.body.data.userId, 'cust_1');
        assert.equal(resp.body.data.paymentStatus, 'PAID');
      } finally {
        gwMock.mock.restore();
        mailMock.mock.restore();
        Object.assign(prisma, saved);
      }
    }
  );
});

test('attachOptionalAuth on /cart & /addresses: honors verified Bearer req.user.id over x-user-id, rejects forged Bearer with 401, and preserves guest flow', async () => {
  await withEnv({ JWT_SECRET: TEST_JWT_SECRET }, async () => {
    const env = createMockPaymentEnv();
    const saved = {
      profile: prisma.profile,
      cartItem: prisma.cartItem,
      address: prisma.address,
    };
    prisma.profile = env.mockPrisma.profile;
    prisma.cartItem = env.mockPrisma.cartItem;
    prisma.address = env.mockPrisma.address;

    const app = express();
    app.use(express.json());
    app.use('/api/v1/cart', cartRoutes);
    app.use('/api/v1/addresses', addressRoutes);

    try {
      const cust1Token = signServerToken({ uid: 'cust_1', sub: 'cust_1', role: 'CUSTOMER' }, { jwtSecret: TEST_JWT_SECRET });

      // 1. Authenticated Bearer token -> uses req.user.id ('cust_1'), ignoring spoofed x-user-id ('cust_2')
      const authedCart = await invokeApp(app, 'GET', '/api/v1/cart', {
        token: cust1Token,
        headers: { 'x-user-id': 'cust_2' },
      });
      assert.equal(authedCart.status, 200);
      assert.equal(authedCart.body.items.length, 1);
      assert.equal(authedCart.body.items[0].userId, 'cust_1');

      const authedAddrs = await invokeApp(app, 'GET', '/api/v1/addresses', {
        token: cust1Token,
        headers: { 'x-user-id': 'cust_2' },
      });
      assert.equal(authedAddrs.status, 200);
      assert.equal(authedAddrs.body.data.length, 1);
      assert.equal(authedAddrs.body.data[0].userId, 'cust_1');

      // 2. Cross-user address deletion blocked with 403
      const delOtherAddr = await invokeApp(app, 'DELETE', '/api/v1/addresses/addr_2', {
        token: cust1Token,
      });
      assert.equal(delOtherAddr.status, 403);
      assert.equal(env.state.addresses.has('addr_2'), true);

      // 3. Forged / invalid Bearer token -> 401 Unauthorized
      const forgedCart = await invokeApp(app, 'GET', '/api/v1/cart', {
        token: 'forged.invalid.jwt',
        headers: { 'x-user-id': 'cust_1' },
      });
      assert.equal(forgedCart.status, 401);

      const forgedAddr = await invokeApp(app, 'GET', '/api/v1/addresses', {
        token: 'raw_unverified_token_12345',
      });
      assert.equal(forgedAddr.status, 401);

      // 4. Unauthenticated guest request (no Authorization header) -> falls back to guest x-user-id cleanly
      const guestCart = await invokeApp(app, 'GET', '/api/v1/cart', {
        headers: { 'x-user-id': 'guest_abcd' },
      });
      assert.equal(guestCart.status, 200);
      assert.equal(guestCart.body.items.length, 1);
      assert.equal(guestCart.body.items[0].userId, 'guest_abcd');
    } finally {
      Object.assign(prisma, saved);
    }
  });
});

test('verifyRazorpayPayment: uses Serializable transaction, aborts on concurrent stock depletion, rolls back on coupon exhaustion, and returns 409 on replay even when stock reaches 0', async () => {
  await withEnv({ RAZORPAY_KEY_ID: TEST_RZP_KEY_ID, RAZORPAY_KEY_SECRET: TEST_RZP_SECRET }, async () => {
    // 1. Concurrent stock depletion inside $transaction -> atomic updateMany count === 0 aborts with 400
    {
      let depleted = false;
      const env = createMockPaymentEnv({
        initialStockKurti: 2,
        beforeTxStockUpdate: async (state) => {
          if (!depleted) {
            depleted = true;
            state.products.get('prod_kurti').stock = 0;
          }
        },
        rzpOrdersFetchImpl: async (orderId) => ({
          id: orderId,
          status: 'paid',
          amount: 99800,
          amount_paid: 99800,
          currency: 'INR',
        }),
        rzpPaymentsFetchImpl: async (paymentId) => ({
          id: paymentId,
          order_id: 'order_race_stock',
          status: 'captured',
          amount: 99800,
          currency: 'INR',
          method: 'upi',
        }),
      });
      const { verifyRazorpayPayment } = getHandlers(env);
      const res = createMockRes();
      await verifyRazorpayPayment(
        {
          user: { id: 'cust_1', email: 'cust1@example.com', role: 'CUSTOMER' },
          headers: {},
          body: {
            razorpay_order_id: 'order_race_stock',
            razorpay_payment_id: 'pay_race_stock',
            razorpay_signature: signRazorpay('order_race_stock', 'pay_race_stock'),
            orderPayload: {
              items: [{ productId: 'prod_kurti', quantity: 2 }],
              shippingAddress: { name: 'Buyer One', phone: '9111111111' },
            },
          },
        },
        res
      );
      assert.equal(res.statusCode, 400);
      assert.equal(env.state.orders.size, 0);
      assert.equal(env.state.txCalls[0]?.isolationLevel, 'Serializable');
    }

    // 2. Exhausted coupon usageLimit inside $transaction -> rolls back order & stock decrement!
    {
      const env = createMockPaymentEnv({
        couponDiscount: 100,
        couponRecord: {
          id: 'coup_exhausted',
          code: 'SAVE100',
          isActive: true,
          usageLimit: 5,
          usedCount: 5,
          expiresAt: new Date(Date.now() + 86400_000),
        },
        rzpOrdersFetchImpl: async (orderId) => ({
          id: orderId,
          status: 'paid',
          amount: 39900,
          amount_paid: 39900,
          currency: 'INR',
        }),
        rzpPaymentsFetchImpl: async (paymentId) => ({
          id: paymentId,
          order_id: 'order_coup_limit',
          status: 'captured',
          amount: 39900,
          currency: 'INR',
          method: 'upi',
        }),
      });
      const { verifyRazorpayPayment } = getHandlers(env);
      const res = createMockRes();
      await verifyRazorpayPayment(
        {
          user: { id: 'cust_1', email: 'cust1@example.com', role: 'CUSTOMER' },
          headers: {},
          body: {
            razorpay_order_id: 'order_coup_limit',
            razorpay_payment_id: 'pay_coup_limit',
            razorpay_signature: signRazorpay('order_coup_limit', 'pay_coup_limit'),
            orderPayload: {
              items: [{ productId: 'prod_kurti', quantity: 1 }],
              couponCode: 'SAVE100',
              shippingAddress: { name: 'Buyer One', phone: '9111111111' },
            },
          },
        },
        res
      );
      assert.equal(res.statusCode, 400);
      assert.equal(env.state.orders.size, 0, 'Order must roll back on coupon limit exhaustion');
      assert.equal(env.state.products.get('prod_kurti').stock, 10, 'Stock decrement must roll back on coupon failure');
    }

    // 3. Replay check runs BEFORE stock check -> returns 409 even when product stock is now 0!
    {
      const env = createMockPaymentEnv({
        initialStockKurti: 1,
        rzpOrdersFetchImpl: async (orderId) => ({
          id: orderId,
          status: 'paid',
          amount: 49900,
          amount_paid: 49900,
          currency: 'INR',
        }),
        rzpPaymentsFetchImpl: async (paymentId) => ({
          id: paymentId,
          order_id: 'order_last_unit',
          status: 'captured',
          amount: 49900,
          currency: 'INR',
          method: 'upi',
        }),
      });
      const { verifyRazorpayPayment } = getHandlers(env);
      const payload = {
        razorpay_order_id: 'order_last_unit',
        razorpay_payment_id: 'pay_last_unit',
        razorpay_signature: signRazorpay('order_last_unit', 'pay_last_unit'),
        orderPayload: {
          items: [{ productId: 'prod_kurti', quantity: 1 }],
          shippingAddress: { name: 'Buyer One', phone: '9111111111' },
        },
      };

      const firstRes = createMockRes();
      await verifyRazorpayPayment({ user: { id: 'cust_1', role: 'CUSTOMER' }, headers: {}, body: payload }, firstRes);
      assert.equal(firstRes.statusCode, 200);
      assert.equal(env.state.products.get('prod_kurti').stock, 0);

      const replayRes = createMockRes();
      await verifyRazorpayPayment({ user: { id: 'cust_1', role: 'CUSTOMER' }, headers: {}, body: payload }, replayRes);
      assert.equal(replayRes.statusCode, 409);
    }
  });
});

test('verifyRazorpayPayment: rejects uncaptured payment status, non-INR payment currency, boolean quantity, and placeholder Razorpay config', async () => {
  await withEnv({ RAZORPAY_KEY_ID: TEST_RZP_KEY_ID, RAZORPAY_KEY_SECRET: TEST_RZP_SECRET }, async () => {
    // 1. rzpPayment.status === 'created' -> 400
    {
      const env = createMockPaymentEnv({
        rzpPaymentsFetchImpl: async (paymentId) => ({
          id: paymentId,
          order_id: 'order_pay_created',
          status: 'created',
          amount: 49900,
          currency: 'INR',
          method: 'upi',
        }),
      });
      const { verifyRazorpayPayment } = getHandlers(env);
      const res = createMockRes();
      await verifyRazorpayPayment(
        {
          user: { id: 'cust_1', role: 'CUSTOMER' },
          headers: {},
          body: {
            razorpay_order_id: 'order_pay_created',
            razorpay_payment_id: 'pay_pay_created',
            razorpay_signature: signRazorpay('order_pay_created', 'pay_pay_created'),
            orderPayload: { items: [{ productId: 'prod_kurti', quantity: 1 }] },
          },
        },
        res
      );
      assert.equal(res.statusCode, 400);
    }

    // 2. rzpPayment.currency === 'USD' -> 400
    {
      const env = createMockPaymentEnv({
        rzpPaymentsFetchImpl: async (paymentId) => ({
          id: paymentId,
          order_id: 'order_pay_usd',
          status: 'captured',
          amount: 49900,
          currency: 'USD',
          method: 'card',
        }),
      });
      const { verifyRazorpayPayment } = getHandlers(env);
      const res = createMockRes();
      await verifyRazorpayPayment(
        {
          user: { id: 'cust_1', role: 'CUSTOMER' },
          headers: {},
          body: {
            razorpay_order_id: 'order_pay_usd',
            razorpay_payment_id: 'pay_pay_usd',
            razorpay_signature: signRazorpay('order_pay_usd', 'pay_pay_usd'),
            orderPayload: { items: [{ productId: 'prod_kurti', quantity: 1 }] },
          },
        },
        res
      );
      assert.equal(res.statusCode, 400);
    }

    // 3. Boolean quantity -> 400
    {
      const env = createMockPaymentEnv();
      const { verifyRazorpayPayment } = getHandlers(env);
      const res = createMockRes();
      await verifyRazorpayPayment(
        {
          user: { id: 'cust_1', role: 'CUSTOMER' },
          headers: {},
          body: {
            razorpay_order_id: 'order_bool_qty',
            razorpay_payment_id: 'pay_bool_qty',
            razorpay_signature: signRazorpay('order_bool_qty', 'pay_bool_qty'),
            orderPayload: { items: [{ productId: 'prod_kurti', quantity: true }] },
          },
        },
        res
      );
      assert.equal(res.statusCode, 400);
    }
  });

  // 4. Placeholder keys rejected even if RAZORPAY_KEY_SECRET is set to 'your_razorpay_key_secret'
  await withEnv(
    { RAZORPAY_KEY_ID: 'your_razorpay_key_id', RAZORPAY_KEY_SECRET: 'your_razorpay_key_secret' },
    async () => {
      const env = createMockPaymentEnv();
      const { verifyRazorpayPayment } = getHandlers(env);
      const res = createMockRes();
      await verifyRazorpayPayment(
        {
          user: { id: 'cust_1', role: 'CUSTOMER' },
          headers: {},
          body: {
            razorpay_order_id: 'order_ph_1',
            razorpay_payment_id: 'pay_ph_1',
            razorpay_signature: signRazorpay('order_ph_1', 'pay_ph_1', 'your_razorpay_key_secret'),
            orderPayload: { items: [{ productId: 'prod_kurti', quantity: 1 }] },
          },
        },
        res
      );
      assert.equal(res.statusCode, 400);
    }
  );
});

test('createRazorpayOrder & verifyRazorpayPayment: validate resellerMargin bounds and record referral attribution and credit the captured margin exactly once', async () => {
  await withEnv({ RAZORPAY_KEY_ID: TEST_RZP_KEY_ID, RAZORPAY_KEY_SECRET: TEST_RZP_SECRET }, async () => {
    // 1. Negative or excessive resellerMargin rejected with 400
    {
      const env = createMockPaymentEnv();
      const { createRazorpayOrder } = getHandlers(env);
      for (const badMargin of [-50, true, Infinity, 5000]) {
        const res = createMockRes();
        await createRazorpayOrder(
          {
            user: { id: 'cust_1', role: 'CUSTOMER' },
            body: {
              items: [{ productId: 'prod_kurti', quantity: 1 }],
              resellerMargin: badMargin,
            },
          },
          res
        );
        assert.equal(res.statusCode, 400, `Expected 400 for bad resellerMargin ${String(badMargin)}`);
      }
    }

    // 2. Valid resellerMargin (100) + valid referralCode ('MSHOPPY2222' -> cust_2) -> total = 499 + 100 = 599
    {
      const env = createMockPaymentEnv({
        rzpOrdersFetchImpl: async (orderId) => ({
          id: orderId,
          status: 'paid',
          amount: 59900,
          amount_paid: 59900,
          currency: 'INR',
        }),
        rzpPaymentsFetchImpl: async (paymentId) => ({
          id: paymentId,
          order_id: 'order_resell_1',
          status: 'captured',
          amount: 59900,
          currency: 'INR',
          method: 'upi',
        }),
      });
      env.mockPrisma.walletTransaction.findMany = async ({ where }) => env.state.walletTransactions
        .filter((transaction) => transaction.walletId === where.walletId && transaction.orderId === where.orderId);
      const { createRazorpayOrder, verifyRazorpayPayment } = getHandlers(env);

      const createRes = createMockRes();
      await createRazorpayOrder(
        {
          user: { id: 'cust_1', role: 'CUSTOMER' },
          body: {
            items: [{ productId: 'prod_kurti', quantity: 1 }],
            resellerMargin: 100,
            amount: 599,
          },
        },
        createRes
      );
      assert.equal(createRes.statusCode, 200);
      assert.equal(createRes.body.data.amount, 59900);

      const verifyRes = createMockRes();
      await verifyRazorpayPayment(
        {
          user: { id: 'cust_1', email: 'cust1@example.com', role: 'CUSTOMER' },
          headers: {},
          body: {
            razorpay_order_id: 'order_resell_1',
            razorpay_payment_id: 'pay_resell_1',
            razorpay_signature: signRazorpay('order_resell_1', 'pay_resell_1'),
            orderPayload: {
              items: [{ productId: 'prod_kurti', quantity: 1 }],
              resellerMargin: 100,
              referralCode: 'MSHOPPY2222',
              shippingAddress: { name: 'Buyer One', phone: '9111111111' },
            },
          },
        },
        verifyRes
      );
      assert.equal(verifyRes.statusCode, 200, JSON.stringify(verifyRes.body));
      assert.equal(verifyRes.body.data.totalAmount, 599);
      assert.equal(verifyRes.body.data.resellerMargin, 100);
      assert.equal(verifyRes.body.data.shippingAddress.resellerMargin, 100);
      assert.equal(verifyRes.body.data.shippingAddress.referralCode, 'MSHOPPY2222');
      assert.equal(env.state.referrals.length, 1);
      assert.equal(env.state.referrals[0].referrerId, 'cust_2');
      assert.equal(env.state.referrals[0].referredId, 'cust_1');
      assert.equal(env.state.referrals[0].rewardAmount, 0);
      assert.equal(env.state.wallets.get('cust_2').balance, 100);
      assert.equal(env.state.walletTransactions.filter((transaction) => transaction.type === 'credit').length, 1);
    }
  });
});
