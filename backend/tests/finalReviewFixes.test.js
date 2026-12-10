import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { Duplex } from 'node:stream';
import express from 'express';

import prisma from '../src/config/prisma.js';
import redisClient from '../src/config/redisClient.js';
import { signServerToken } from '../src/utils/tokenVerifier.util.js';

import { createAuthMiddleware } from '../src/middlewares/auth.middleware.js';
import { createFirebaseAuthMiddleware } from '../src/middlewares/firebaseAuth.middleware.js';
import { resolveOptionalActorId } from '../src/middlewares/ownership.middleware.js';

import { registerAdmin } from '../src/controllers/admin/adminAuth.controller.js';
import { getLiveOrderUpdates } from '../src/controllers/admin/adminOrders.controller.js';
import { verifyStaffMember, updateStaffMember } from '../src/controllers/admin/adminStaff.controller.js';
import { createOrder, updateOrderStatus } from '../src/controllers/order.controller.js';
import { paymentGateway, createRazorpayOrder } from '../src/controllers/payment.controller.js';
import {
  pushDropshipperOrder,
  pushBulkDropshipperOrders,
  cancelDropshipperOrder,
  simulateCourierStatus,
} from '../src/controllers/dropshipper/dropshipperOrder.controller.js';
import { handleTwilioVoiceWebhook } from '../src/controllers/telephony.controller.js';
import { getDropshipperSettlements } from '../src/controllers/dropshipper/dropshipperSettlement.controller.js';
import {
  bulkUpdateOrderStatus,
  updateReturnStatus,
  submitSpfClaim,
} from '../src/controllers/supplier/supplier.controller.js';
import { syncShipmentToParentOrder } from '../src/services/logistics/trackingStateMachine.js';
import { registerAffiliate, loginAffiliate } from '../src/controllers/affiliate/affiliateAuth.controller.js';
import { selfRegisterRider, reviewRiderKyc } from '../src/controllers/logistics/riderAuth.controller.js';
import { buildFlashSaleUpdatePayload } from '../src/controllers/flashSale.controller.js';
import { subscribeNewsletter, getNewsletterSubscribers } from '../src/controllers/newsletter.controller.js';
import { reconcileFreightExpense } from '../src/controllers/logistics/fleetExpense.controller.js';

import adminKycRoutes from '../src/routes/admin/adminKyc.routes.js';
import couponRoutes from '../src/routes/coupon.routes.js';
import productRoutes from '../src/routes/product.routes.js';
import uploadRoutes from '../src/routes/upload.routes.js';
import wishlistRoutes from '../src/routes/wishlist.routes.js';
import referralRoutes from '../src/routes/referral.routes.js';
import reviewRoutes from '../src/routes/review.routes.js';
import adminSupportRoutes from '../src/routes/admin/adminSupport.routes.js';
import telephonyRoutes from '../src/routes/telephony.routes.js';
import addressRoutes from '../src/routes/address.routes.js';
import cartRoutes from '../src/routes/cart.routes.js';
import adminProfileRoutes from '../src/routes/admin/adminProfile.routes.js';

const TEST_OWNER_EMAIL = 'configured-owner@example.test';
const TEST_JWT_SECRET = 'final-review-fixes-test-secret-32chars!';

test.after(async () => {
  try {
    if (redisClient?.isOpen) {
      await redisClient.quit();
    } else if (redisClient?.destroy) {
      redisClient.destroy();
    }
  } catch {
    // ignore cleanup error
  }
});

function createMockRes() {
  const res = {
    statusCode: 200,
    body: null,
    headers: {},
    setHeader(k, v) {
      this.headers[k] = v;
    },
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

function patchPrisma(overrides) {
  const saved = {};
  for (const [key, val] of Object.entries(overrides)) {
    saved[key] = prisma[key];
    prisma[key] = val;
  }
  return () => {
    for (const [key, val] of Object.entries(saved)) {
      prisma[key] = val;
    }
  };
}

test('admin live polling reads the order items relation and returns the first product title', async () => {
  const since = '2026-12-10T10:00:00.000Z';
  const createdAt = new Date('2026-12-10T10:01:00.000Z');
  const restore = patchPrisma({
    order: {
      async findMany(query) {
        assert.deepEqual(query.where.createdAt, { gt: new Date(since) });
        assert.deepEqual(query.select.items.select, { product: { select: { title: true } } });
        return [{
          id: 'order-123456',
          totalAmount: 500,
          orderStatus: 'ORDERED',
          createdAt,
          user: { fullName: 'Test Customer' },
          items: [{ product: { title: 'Cotton T-shirt' } }],
        }];
      },
    },
  });

  try {
    const res = createMockRes();
    await getLiveOrderUpdates({ query: { since } }, res);

    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, {
      success: true,
      hasNewOrders: true,
      count: 1,
      latestTimestamp: createdAt,
      orders: [{
        id: 'order-123456',
        orderNumber: '#ORD-123456',
        customerName: 'Test Customer',
        totalAmount: 500,
        status: 'ORDERED',
        createdAt,
        firstItemTitle: 'Cotton T-shirt',
      }],
    });
  } finally {
    restore();
  }
});

test('admin live polling rejects an invalid cursor with HTTP 400', async () => {
  const res = createMockRes();
  await getLiveOrderUpdates({ query: { since: 'invalid-date' } }, res);

  assert.equal(res.statusCode, 400);
  assert.deepEqual(res.body, { success: false, message: 'Invalid since timestamp' });
});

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

function callApp(app, method, url, { token, headers = {}, body } = {}) {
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

// ============================================================================
// CRITICAL #1: Admin Self-Registration Privilege Escalation
// ============================================================================
test('Critical #1: registerAdmin creates least-privilege inactive CUSTOMER for non-master; verifyAuth/verifyFirebaseAuth gate ADMIN via StaffRoleConfig; verifyStaffMember promotes', async () => {
  await withEnv({ JWT_SECRET: TEST_JWT_SECRET, PLATFORM_OWNER_EMAIL: TEST_OWNER_EMAIL }, async () => {
    const profiles = new Map();
    const staffConfigs = new Map();
    const auditLogs = [];

    const mockPrisma = {
      profile: {
        findFirst: async ({ where } = {}) => {
          for (const p of profiles.values()) {
            if (where?.id?.in && where.id.in.includes(p.id)) return p;
            if (where?.id === p.id) return p;
            if (where?.OR) {
              const matched = where.OR.some((cond) => {
                if (cond.id?.in) return cond.id.in.includes(p.id);
                if (cond.email?.equals) return String(p.email).toLowerCase() === String(cond.email.equals).toLowerCase();
                return false;
              });
              if (matched) return p;
            }
          }
          return null;
        },
        findUnique: async ({ where }) => profiles.get(where.id) || null,
        create: async ({ data }) => {
          const row = { isActive: true, isDeleted: false, ...data };
          profiles.set(row.id, row);
          return row;
        },
        updateMany: async ({ where, data }) => {
          let count = 0;
          for (const p of profiles.values()) {
            const matchId = where?.id && p.id === where.id;
            const matchEmail = where?.email?.equals && String(p.email).toLowerCase() === String(where.email.equals).toLowerCase();
            const matchPlainEmail = typeof where?.email === 'string' && String(p.email).toLowerCase() === where.email.toLowerCase();
            const matchOr = Array.isArray(where?.OR) && where.OR.some((c) => {
              if (c.id && p.id === c.id) return true;
              if (c.email?.equals && String(p.email).toLowerCase() === String(c.email.equals).toLowerCase()) return true;
              if (typeof c.email === 'string' && String(p.email).toLowerCase() === c.email.toLowerCase()) return true;
              return false;
            });
            if (matchId || matchEmail || matchPlainEmail || matchOr) {
              Object.assign(p, data);
              count++;
            }
          }
          return { count };
        },
      },
      staffRoleConfig: {
        findFirst: async ({ where } = {}) => {
          for (const s of staffConfigs.values()) {
            if (where?.OR) {
              const hit = where.OR.some((c) => {
                if (c.firebaseUid && s.firebaseUid === c.firebaseUid) return true;
                if (c.id && s.id === c.id) return true;
                if (c.email?.equals && String(s.email).toLowerCase() === String(c.email.equals).toLowerCase()) return true;
                return false;
              });
              if (hit) return s;
            } else if (where?.id && s.id === where.id) {
              return s;
            }
          }
          return null;
        },
        upsert: async ({ where, create }) => {
          let existing = null;
          for (const s of staffConfigs.values()) {
            if (where?.email && s.email.toLowerCase() === where.email.toLowerCase()) existing = s;
          }
          if (existing) return existing;
          const row = { ...create };
          staffConfigs.set(row.id, row);
          return row;
        },
        update: async ({ where, data }) => {
          const row = staffConfigs.get(where.id);
          if (!row) throw new Error('Staff not found');
          Object.assign(row, data);
          return row;
        },
      },
      adminAuditLog: {
        create: async ({ data }) => {
          auditLogs.push(data);
          return data;
        },
      },
    };

    const restore = patchPrisma(mockPrisma);
    try {
      // 1. Non-master self-registration MUST create Profile with role: 'CUSTOMER', isActive: false
      const attackerToken = signServerToken({ uid: 'adm_attacker', email: 'attacker@evil.com' }, { jwtSecret: TEST_JWT_SECRET });
      const regRes = createMockRes();
      await registerAdmin(
        { headers: { authorization: `Bearer ${attackerToken}` }, body: { fullName: 'Evil Self Reg' } },
        regRes
      );
      assert.equal(regRes.statusCode, 201);
      assert.equal(regRes.body.isPendingVerification, true);
      const createdProfile = profiles.get('adm_attacker');
      assert.equal(createdProfile.role, 'CUSTOMER');
      assert.equal(createdProfile.isActive, false);
      assert.equal(staffConfigs.get('staff_adm_attacker').isVerified, false);
      assert.equal(staffConfigs.get('staff_adm_attacker').status, 'PENDING_VERIFICATION');

      // 2. Even if profile somehow has role: 'ADMIN', isActive: true, unverified StaffRoleConfig MUST block verifyAuth & verifyFirebaseAuth with 403
      profiles.set('legacy_unverified', {
        id: 'legacy_unverified',
        email: 'legacy@evil.com',
        role: 'ADMIN',
        isActive: true,
        isDeleted: false,
      });
      staffConfigs.set('staff_legacy_unverified', {
        id: 'staff_legacy_unverified',
        firebaseUid: 'legacy_unverified',
        email: 'legacy@evil.com',
        role: 'PENDING',
        status: 'PENDING_VERIFICATION',
        isVerified: false,
      });

      const legacyToken = signServerToken({ uid: 'legacy_unverified', email: 'legacy@evil.com' }, { jwtSecret: TEST_JWT_SECRET });
      const verifyAuthMw = createAuthMiddleware({ prismaClient: mockPrisma, verifierOptions: { jwtSecret: TEST_JWT_SECRET } });
      const verifyFbMw = createFirebaseAuthMiddleware({ prismaClient: mockPrisma, verifierOptions: { jwtSecret: TEST_JWT_SECRET } });

      const r1 = createMockRes();
      let next1 = false;
      await verifyAuthMw({ headers: { authorization: `Bearer ${legacyToken}` } }, r1, () => { next1 = true; });
      assert.equal(next1, false);
      assert.equal(r1.statusCode, 403);

      const r2 = createMockRes();
      let next2 = false;
      await verifyFbMw({ headers: { authorization: `Bearer ${legacyToken}` } }, r2, () => { next2 = true; });
      assert.equal(next2, false);
      assert.equal(r2.statusCode, 403);

      // 3. verifyStaffMember promotes linked Profile to ADMIN + isActive: true
      const verRes = createMockRes();
      await verifyStaffMember(
        { params: { id: 'staff_adm_attacker' }, body: { role: 'SUPPORT_AGENT' }, user: { email: TEST_OWNER_EMAIL } },
        verRes
      );
      assert.equal(verRes.statusCode, 200);
      assert.equal(profiles.get('adm_attacker').role, 'ADMIN');
      assert.equal(profiles.get('adm_attacker').isActive, true);

      // Now verifyAuth allows verified staff
      const r3 = createMockRes();
      let next3 = false;
      await verifyAuthMw({ headers: { authorization: `Bearer ${attackerToken}` } }, r3, () => { next3 = true; });
      assert.equal(next3, true);

      // 4. Suspending / deactivating staff demotes/deactivates profile and blocks verifyAuth
      const suspRes = createMockRes();
      await updateStaffMember(
        { params: { id: 'staff_adm_attacker' }, body: { status: 'SUSPENDED' }, user: { email: TEST_OWNER_EMAIL } },
        suspRes
      );
      assert.equal(suspRes.statusCode, 200);
      assert.equal(profiles.get('adm_attacker').isActive, false);
      assert.equal(profiles.get('adm_attacker').role, 'CUSTOMER');

      const r4 = createMockRes();
      let next4 = false;
      await verifyAuthMw({ headers: { authorization: `Bearer ${attackerToken}` } }, r4, () => { next4 = true; });
      assert.equal(next4, false);
      assert.equal(r4.statusCode, 403);

      // 5. TEST_OWNER_EMAIL with trusted token registers as ADMIN + isActive: true
      const masterToken = signServerToken({ uid: 'master_1', email: TEST_OWNER_EMAIL }, { jwtSecret: TEST_JWT_SECRET });
      const mRegRes = createMockRes();
      await registerAdmin(
        { headers: { authorization: `Bearer ${masterToken}` }, body: { fullName: 'Master Admin' } },
        mRegRes
      );
      assert.equal(mRegRes.statusCode, 201);
      assert.equal(mRegRes.body.isPendingVerification, false);
      assert.equal(profiles.get('master_1').role, 'ADMIN');
      assert.equal(profiles.get('master_1').isActive, true);
    } finally {
      restore();
    }
  });
});

// ============================================================================
// CRITICAL #2 & IMPORTANT #1, #4: Direct Prepaid Forgery, DirectMargin, Coupon Guard & Dropshipper Payment
// ============================================================================
test('Critical #2 & Important #1/#4: createOrder blocks online gateway forgery, enforces atomic WALLET debit, charges directMargin, and guards coupon usage atomically', async () => {
  const products = new Map([
    ['prod_1', { id: 'prod_1', title: 'Kurti', price: 500, stock: 10, isActive: true, isDeleted: false, supplierId: 'sup_1' }],
  ]);
  const wallets = new Map([
    ['cust_1', { id: 'wal_cust_1', userId: 'cust_1', balance: 600, pending: 0 }],
    ['aff_1', { id: 'wal_aff_1', userId: 'aff_1', balance: 0, pending: 0 }],
  ]);
  const walletTransactions = [];
  const orders = new Map();
  const coupons = new Map([
    ['ONEUSE', { id: 'c1', code: 'ONEUSE', type: 'FLAT', value: 100, minOrder: 100, isActive: true, usageLimit: 1, usedCount: 0, expiresAt: new Date(Date.now() + 86400_000) }],
  ]);
  const codOtps = new Map([
    ['cust_1:tok1', { verificationToken: 'tok1', lookupKey: 'cust_1:9999', verified: true, expiresAt: new Date(Date.now() + 600_000) }],
    ['cust_1:tok2', { verificationToken: 'tok2', lookupKey: 'cust_1:9999', verified: true, expiresAt: new Date(Date.now() + 600_000) }],
    ['cust_1:tok3', { verificationToken: 'tok3', lookupKey: 'cust_1:9999', verified: true, expiresAt: new Date(Date.now() + 600_000) }],
  ]);

  const mockPrisma = {
    profile: {
      findFirst: async ({ where } = {}) => {
        if (where?.OR?.some((c) => c.storeName === 'AFF100')) {
          return { id: 'aff_1', storeName: 'AFF100', wallet: wallets.get('aff_1') };
        }
        return { id: 'cust_1', fullName: 'Cust', role: 'CUSTOMER' };
      },
      findUnique: async ({ where }) => ({ id: where.id, fullName: 'Cust', role: 'CUSTOMER' }),
      upsert: async ({ create }) => create,
      update: async ({ where, data }) => ({ id: where.id, ...data }),
    },
    product: {
      findMany: async ({ where }) => Array.from(products.values()).filter((p) => where.id.in.includes(p.id)),
      updateMany: async ({ where, data }) => {
        const p = products.get(where.id);
        if (!p || p.stock < where.stock.gte) return { count: 0 };
        p.stock -= data.stock.decrement;
        return { count: 1 };
      },
    },
    coupon: {
      findUnique: async ({ where }) => coupons.get(where.code) || null,
      updateMany: async ({ where, data }) => {
        const c = coupons.get(where.code);
        if (!c || !c.isActive) return { count: 0 };
        if (where.expiresAt?.gt && new Date(c.expiresAt) <= where.expiresAt.gt) return { count: 0 };
        if (where.usedCount?.lt !== undefined && c.usedCount >= where.usedCount.lt) return { count: 0 };
        c.usedCount += data.usedCount.increment;
        return { count: 1 };
      },
    },
    platformSettingsConfig: { findUnique: async () => ({ id: 'default', freeShippingThreshold: 499, shippingFee: 0 }) },
    logisticsRateCard: { findMany: async () => [] },
    codOtpVerification: {
      deleteMany: async ({ where }) => {
        for (const [k, row] of codOtps.entries()) {
          if (row.verificationToken === where.verificationToken && row.verified && row.expiresAt > new Date()) {
            codOtps.delete(k);
            return { count: 1 };
          }
        }
        return { count: 0 };
      },
    },
    wallet: {
      findUnique: async ({ where }) => wallets.get(where.userId) || Array.from(wallets.values()).find((w) => w.id === where.id) || null,
      create: async ({ data }) => {
        const w = { id: `wal_${data.userId}`, balance: 0, pending: 0, ...data };
        wallets.set(data.userId, w);
        return w;
      },
      update: async ({ where, data }) => {
        const w = Array.from(wallets.values()).find((x) => x.id === where.id);
        if (data.balance?.increment) w.balance += data.balance.increment;
        if (data.balance?.decrement) w.balance -= data.balance.decrement;
        return w;
      },
      updateMany: async ({ where, data }) => {
        const w = Array.from(wallets.values()).find(
          (x) => (!where.userId || x.userId === where.userId) && (!where.id || x.id === where.id) && (where.balance?.gte === undefined || x.balance >= where.balance.gte)
        );
        if (!w) return { count: 0 };
        if (data.balance?.decrement) w.balance -= data.balance.decrement;
        return { count: 1 };
      },
    },
    walletTransaction: {
      findMany: async ({ where }) => walletTransactions.filter((t) => (!where.walletId || t.walletId === where.walletId) && (!where.orderId || t.orderId === where.orderId)),
      create: async ({ data }) => {
        const row = { id: `wtx_${walletTransactions.length + 1}`, ...data };
        walletTransactions.push(row);
        return row;
      },
    },
    referral: {
      findFirst: async () => null,
      create: async ({ data }) => data,
    },
    cartItem: { deleteMany: async () => ({ count: 0 }) },
    order: {
      create: async ({ data }) => {
        const row = { id: `ord_${orders.size + 1}`, createdAt: new Date(), ...data, items: data.items.create };
        orders.set(row.id, row);
        return row;
      },
    },
  };
  mockPrisma.$transaction = async (cb) => cb(mockPrisma);

  const restore = patchPrisma(mockPrisma);
  try {
    const addr = { name: 'Buyer', phone: '9111111111', addressLine: '1 St', city: 'Mumbai', state: 'MH', pincode: '400001' };

    // 1. Reject all online gateway methods on /orders
    for (const badMethod of ['UPI', 'CARD', 'NETBANKING', 'ONLINE', 'RAZORPAY']) {
      const res = createMockRes();
      await createOrder(
        {
          user: { id: 'cust_1', email: 'c@example.com', role: 'CUSTOMER' },
          headers: {},
          body: { items: [{ productId: 'prod_1', quantity: 1 }], shippingAddress: addr, paymentMethod: badMethod },
        },
        res
      );
      assert.equal(res.statusCode, 400, `paymentMethod ${badMethod} must be rejected with 400`);
    }

    // 2. WALLET order with insufficient balance -> 400 (balance is 600, order + directMargin = 500 + 200 = 700)
    const lowWalletRes = createMockRes();
    await createOrder(
      {
        user: { id: 'cust_1', email: 'c@example.com', role: 'CUSTOMER' },
        headers: {},
        body: {
          items: [{ productId: 'prod_1', quantity: 1 }],
          shippingAddress: addr,
          paymentMethod: 'WALLET',
          referralCode: 'AFF100',
          marginAmount: 200,
        },
      },
      lowWalletRes
    );
    assert.equal(lowWalletRes.statusCode, 400);
    assert.equal(wallets.get('cust_1').balance, 600);
    assert.equal(wallets.get('aff_1').balance, 0);

    // 3. WALLET order with sufficient balance + directMargin (500 + 50 = 550 <= 600) charges 550, debits wallet, and credits affiliate 50
    const okWalletRes = createMockRes();
    await createOrder(
      {
        user: { id: 'cust_1', email: 'c@example.com', role: 'CUSTOMER' },
        headers: {},
        body: {
          items: [{ productId: 'prod_1', quantity: 1 }],
          shippingAddress: addr,
          paymentMethod: 'WALLET',
          referralCode: 'AFF100',
          marginAmount: 50,
        },
      },
      okWalletRes
    );
    assert.equal(okWalletRes.statusCode, 201);
    assert.equal(okWalletRes.body.data.paymentStatus, 'PAID');
    assert.equal(okWalletRes.body.data.totalAmount, 550);
    assert.equal(wallets.get('cust_1').balance, 50);
    assert.equal(wallets.get('aff_1').balance, 50);

    // 4. COD order with ONEUSE coupon succeeds once, second attempt fails with 400
    const cod1 = createMockRes();
    await createOrder(
      {
        user: { id: 'cust_1', email: 'c@example.com', role: 'CUSTOMER' },
        headers: {},
        body: {
          items: [{ productId: 'prod_1', quantity: 1 }],
          shippingAddress: addr,
          paymentMethod: 'COD',
          codVerificationToken: 'tok1',
          couponCode: 'ONEUSE',
        },
      },
      cod1
    );
    assert.equal(cod1.statusCode, 201);
    assert.equal(cod1.body.data.paymentStatus, 'PENDING');
    assert.equal(coupons.get('ONEUSE').usedCount, 1);

    const cod2 = createMockRes();
    await createOrder(
      {
        user: { id: 'cust_1', email: 'c@example.com', role: 'CUSTOMER' },
        headers: {},
        body: {
          items: [{ productId: 'prod_1', quantity: 1 }],
          shippingAddress: addr,
          paymentMethod: 'COD',
          codVerificationToken: 'tok2',
          couponCode: 'ONEUSE',
        },
      },
      cod2
    );
    assert.equal(cod2.statusCode, 400);

    // 5. calculatedMargin (item price 501 vs base 500 -> 1) + directMargin=500 must ONLY credit commission=1 (no inflation!)
    const mixedMarginRes = createMockRes();
    await createOrder(
      {
        user: { id: 'cust_1', email: 'c@example.com', role: 'CUSTOMER' },
        headers: {},
        body: {
          items: [{ productId: 'prod_1', quantity: 1, price: 501 }],
          shippingAddress: addr,
          paymentMethod: 'COD',
          codVerificationToken: 'tok3',
          referralCode: 'AFF100',
          marginAmount: 500,
        },
      },
      mixedMarginRes
    );
    assert.equal(mixedMarginRes.statusCode, 201);
    assert.equal(mixedMarginRes.body.data.totalAmount, 501);
    assert.equal(mixedMarginRes.body.data.shippingAddress.resellerMargin, 1);

    // 6. updateOrderStatus DELIVERED must NOT flip uncollected non-COD UPI PENDING order to PAID
    const uncollectedUpi = {
      id: 'ord_upi_unpaid',
      userId: 'cust_1',
      orderStatus: 'SHIPPED',
      paymentMethod: 'UPI',
      paymentStatus: 'PENDING',
      shippingAddress: {},
      items: [{ id: 'oi_u1', productId: 'prod_1', product: products.get('prod_1') }],
    };
    orders.set(uncollectedUpi.id, uncollectedUpi);
    mockPrisma.order.findUnique = async ({ where }) => orders.get(where.id) || null;
    mockPrisma.order.update = async ({ where, data }) => {
      const existing = orders.get(where.id);
      Object.assign(existing, data);
      return existing;
    };
    mockPrisma.orderItem = { updateMany: async () => ({ count: 1 }), findMany: async () => uncollectedUpi.items };
    mockPrisma.logisticsShipment = {
      findMany: async () => [{ status: 'DELIVERED', proofOfDelivery: { otpVerified: true } }],
    };
    const restoreShipment = patchPrisma({ logisticsShipment: mockPrisma.logisticsShipment });
    const upiDeliverRes = createMockRes();
    await updateOrderStatus(
      { params: { id: 'ord_upi_unpaid' }, body: { status: 'DELIVERED' }, user: { id: 'admin_1', role: 'ADMIN' } },
      upiDeliverRes
    );
    restoreShipment();
    assert.equal(upiDeliverRes.statusCode, 200);
    assert.equal(orders.get('ord_upi_unpaid').paymentStatus, 'PENDING');
  } finally {
    restore();
  }
});

test('Critical #2 & Important #4: dropshipperOrder PREPAID without proof stays PENDING, payWithWallet enforces reserve, uncollected PREPAID never settles, cancelDropshipperOrder cancels shipments & releases stock', async () => {
  await withEnv({ RAZORPAY_KEY_SECRET: 'rzp_test_drop_secret' }, async () => {
    const orders = new Map();
    const wallets = new Map([['drop_1', { id: 'wal_drop_1', userId: 'drop_1', balance: 5300, pending: 0 }]]);
    const walletTransactions = [];
    const shipments = new Map();
    const trackingEvents = [];
    const stocks = new Map([['stk_1', { id: 'stk_1', warehouseId: 'wh_1', productId: 'prod_1', availableStock: 5, reservedStock: 3 }]]);

    const mockPrisma = {
      kYCApplication: { findFirst: async () => ({ id: 'kyc_1', userId: 'drop_1', type: 'DROPSHIPPER', status: 'APPROVED' }) },
      kycApplication: { findFirst: async () => ({ id: 'kyc_1', userId: 'drop_1', type: 'DROPSHIPPER', status: 'APPROVED' }) },
      profile: {
        findUnique: async ({ where }) => ({
          id: where.id,
          email: 'drop@store.com',
          fullName: 'Drop Partner',
          role: 'DROPSHIPPER',
          storeName: 'Aura Store',
          wallet: { ...wallets.get('drop_1'), transactions: walletTransactions },
          supportTickets: [],
        }),
      },
      product: {
        findFirst: async () => ({ id: 'prod_1', title: 'Saree', price: 400, images: ['https://example.com/1.jpg'] }),
        updateMany: async () => ({ count: 1 }),
      },
      logisticsWarehouse: { findFirst: async () => ({ pincode: '110020' }) },
      platformSettingsConfig: { findUnique: async () => ({ id: 'default', freeShippingThreshold: 499, shippingFee: 49 }) },
      logisticsRateCard: { findMany: async () => [] },
      wallet: {
        findUnique: async ({ where }) => wallets.get(where.userId) || Array.from(wallets.values()).find((w) => w.id === where.id) || null,
        create: async ({ data }) => {
          const w = { id: `wal_${data.userId}`, balance: 0, pending: 0, ...data };
          wallets.set(data.userId, w);
          return w;
        },
        update: async ({ where, data }) => {
          const w = Array.from(wallets.values()).find((x) => x.id === where.id);
          if (data.balance?.increment) w.balance += data.balance.increment;
          if (data.balance?.decrement) w.balance -= data.balance.decrement;
          return w;
        },
        updateMany: async ({ where, data }) => {
          const w = Array.from(wallets.values()).find(
            (x) => (!where.userId || x.userId === where.userId) && (where.balance?.gte === undefined || x.balance >= where.balance.gte)
          );
          if (!w) return { count: 0 };
          if (data.balance?.decrement) w.balance -= data.balance.decrement;
          return { count: 1 };
        },
      },
      walletTransaction: {
        findMany: async ({ where }) => walletTransactions.filter((t) => (!where.walletId || t.walletId === where.walletId) && (!where.type || t.type === where.type)),
        findFirst: async () => null,
        create: async ({ data }) => {
          const row = { id: `wtx_${walletTransactions.length + 1}`, createdAt: new Date(), ...data };
          walletTransactions.push(row);
          return row;
        },
      },
      order: {
        create: async ({ data }) => {
          const row = {
            id: `11223344-0000-0000-0000-00000000000${orders.size + 1}`,
            createdAt: new Date(Date.now() - 10 * 86400_000),
            isDeleted: false,
            ...data,
            items: data.items?.create || [],
          };
          orders.set(row.id, row);
          return row;
        },
        findMany: async ({ where } = {}) =>
          Array.from(orders.values()).filter((o) => (!where?.userId || o.userId === where.userId) && (!where?.orderStatus || o.orderStatus === where.orderStatus)),
        findFirst: async ({ where } = {}) => {
          const conds = where?.OR || [where];
          for (const o of orders.values()) {
            const addr = o.shippingAddress || {};
            const hit = conds.some((c) => {
              const path = c?.shippingAddress?.path?.[0];
              return path && addr[path] === c.shippingAddress.equals;
            });
            if (hit) return { id: o.id };
          }
          return null;
        },
        findUnique: async ({ where }) => orders.get(where.id) || null,
        update: async ({ where, data }) => {
          const o = orders.get(where.id);
          Object.assign(o, data);
          return o;
        },
      },
      orderItem: { updateMany: async () => ({ count: 1 }) },
      logisticsShipment: {
        findMany: async ({ where } = {}) => Array.from(shipments.values()).filter((s) => s.orderId === where.orderId && !s.isDeleted),
        updateMany: async ({ where, data }) => {
          const s = shipments.get(where.id);
          if (!s || s.status !== where.status) return { count: 0 };
          Object.assign(s, data);
          return { count: 1 };
        },
      },
      shipmentTrackingEvent: {
        create: async ({ data }) => {
          trackingEvents.push(data);
          return data;
        },
      },
      logisticsWarehouseStock: {
        findMany: async ({ where } = {}) => Array.from(stocks.values()).filter((s) => s.warehouseId === where.warehouseId && s.productId === where.productId),
        updateMany: async ({ where, data }) => {
          const s = stocks.get(where.id);
          if (!s || s.reservedStock < where.reservedStock.gte) return { count: 0 };
          s.reservedStock -= data.reservedStock.decrement;
          s.availableStock += data.availableStock.increment;
          return { count: 1 };
        },
      },
      deliveryTask: { updateMany: async () => ({ count: 0 }) },
    };
    mockPrisma.$transaction = async (cb) => cb(mockPrisma);

    const restore = patchPrisma(mockPrisma);
    try {
      // 1. PREPAID without proof -> order created with paymentStatus: 'PENDING' (NEVER 'PAID')
      const r1 = createMockRes();
      await pushDropshipperOrder(
        {
          user: { id: 'drop_1', role: 'DROPSHIPPER' },
          body: {
            customerName: 'Asha',
            customerPhone: '9876543210',
            address: '1 St',
            pincode: '400001',
            productId: 'prod_1',
            quantity: 1,
            wholesaleCost: 400,
            customerPrice: 999,
            paymentMode: 'PREPAID',
          },
        },
        r1
      );
      assert.equal(r1.statusCode, 201);
      const uncollectedOrder = orders.get(r1.body.order.dbId);
      assert.equal(uncollectedOrder.paymentStatus, 'PENDING');

      // Even if marked DELIVERED, simulateCourierStatus must NOT blindly flip uncollected PREPAID to PAID,
      // and settlements must NOT credit margin for uncollected PREPAID order!
      const simRes = createMockRes();
      await simulateCourierStatus(
        { params: { orderId: uncollectedOrder.id }, body: { status: 'DELIVERED' }, user: { id: 'admin_1', role: 'ADMIN' } },
        simRes
      );
      assert.equal(simRes.statusCode, 200);
      assert.equal(uncollectedOrder.paymentStatus, 'PENDING');

      const setRes = createMockRes();
      await getDropshipperSettlements({ params: { firebaseUid: 'drop_1' }, user: { id: 'drop_1', role: 'DROPSHIPPER' } }, setRes);
      assert.equal(setRes.statusCode, 200);
      assert.equal(wallets.get('drop_1').balance, 5300, 'Uncollected PREPAID order must NOT credit margin to wallet');

      // 2. PREPAID with payWithWallet: true exceeding withdrawable (5300 - 5000 = 300 < 449) -> 402
      const r2 = createMockRes();
      await pushDropshipperOrder(
        {
          user: { id: 'drop_1', role: 'DROPSHIPPER' },
          body: {
            customerName: 'Bina',
            customerPhone: '9876543211',
            address: '2 St',
            pincode: '400001',
            productId: 'prod_1',
            quantity: 1,
            wholesaleCost: 400,
            customerPrice: 999,
            paymentMode: 'PREPAID',
            payWithWallet: true,
          },
        },
        r2
      );
      assert.equal(r2.statusCode, 402);

      // 3. PREPAID with valid Razorpay HMAC + mocked server order/payment state -> PAID + replay/underpay checks
      const savedGetRzp = paymentGateway.getRazorpayClient;
      let rzpMode = 'valid';
      paymentGateway.getRazorpayClient = () => {
        if (rzpMode === 'unconfigured') return null;
        return {
          orders: {
            fetch: async (id) => ({
              id,
              status: 'paid',
              amount_paid: rzpMode === 'underpaid' ? 100 : 44900,
              currency: 'INR',
              notes: { userId: 'drop_1' },
            }),
          },
          payments: {
            fetch: async (pid) => ({
              id: pid,
              order_id: pid === 'pay_d1' ? 'order_d1' : 'order_d2',
              status: 'captured',
              amount: rzpMode === 'underpaid' ? 100 : 44900,
              currency: 'INR',
            }),
          },
        };
      };

      try {
        const rzpSig1 = crypto.createHmac('sha256', 'rzp_test_drop_secret').update('order_d1|pay_d1').digest('hex');

        // 3a. Fail closed when Razorpay client unconfigured
        rzpMode = 'unconfigured';
        const unconfRes = createMockRes();
        await pushDropshipperOrder(
          {
            user: { id: 'drop_1', role: 'DROPSHIPPER' },
            body: {
              customerName: 'Chitra',
              customerPhone: '9876543212',
              address: '3 St',
              pincode: '400001',
              productId: 'prod_1',
              quantity: 1,
              wholesaleCost: 400,
              customerPrice: 999,
              paymentMode: 'PREPAID',
              razorpayOrderId: 'order_d1',
              razorpayPaymentId: 'pay_d1',
              razorpaySignature: rzpSig1,
            },
          },
          unconfRes
        );
        assert.equal(unconfRes.statusCode, 400);

        // 3b. Reject ₹1 underpaid Razorpay proof against ₹449 wholesale+shipping order
        rzpMode = 'underpaid';
        const underpaidRes = createMockRes();
        await pushDropshipperOrder(
          {
            user: { id: 'drop_1', role: 'DROPSHIPPER' },
            body: {
              customerName: 'Chitra',
              customerPhone: '9876543212',
              address: '3 St',
              pincode: '400001',
              productId: 'prod_1',
              quantity: 1,
              wholesaleCost: 400,
              customerPrice: 999,
              paymentMode: 'PREPAID',
              razorpayOrderId: 'order_d1',
              razorpayPaymentId: 'pay_d1',
              razorpaySignature: rzpSig1,
            },
          },
          underpaidRes
        );
        assert.equal(underpaidRes.statusCode, 400);

        // 3c. Valid server-verified Razorpay proof -> 201 PAID
        rzpMode = 'valid';
        const r3 = createMockRes();
        await pushDropshipperOrder(
          {
            user: { id: 'drop_1', role: 'DROPSHIPPER' },
            body: {
              customerName: 'Chitra',
              customerPhone: '9876543212',
              address: '3 St',
              pincode: '400001',
              productId: 'prod_1',
              quantity: 1,
              wholesaleCost: 400,
              customerPrice: 999,
              paymentMode: 'PREPAID',
              razorpayOrderId: 'order_d1',
              razorpayPaymentId: 'pay_d1',
              razorpaySignature: rzpSig1,
            },
          },
          r3
        );
        assert.equal(r3.statusCode, 201);
        const paidOrder = orders.get(r3.body.order.dbId);
        assert.equal(paidOrder.paymentStatus, 'PAID');

        // 3d. Replaying pay_d1 / order_d1 on a second order must fail with 409
        const replayRes = createMockRes();
        await pushDropshipperOrder(
          {
            user: { id: 'drop_1', role: 'DROPSHIPPER' },
            body: {
              customerName: 'Chitra Clone',
              customerPhone: '9876543299',
              address: '3 St',
              pincode: '400001',
              productId: 'prod_1',
              quantity: 1,
              wholesaleCost: 400,
              customerPrice: 999,
              paymentMode: 'PREPAID',
              razorpayOrderId: 'order_d1',
              razorpayPaymentId: 'pay_d1',
              razorpaySignature: rzpSig1,
            },
          },
          replayRes
        );
        assert.equal(replayRes.statusCode, 409);

        // 4. Bulk PREPAID without proof -> PENDING
        const r4 = createMockRes();
        await pushBulkDropshipperOrders(
          {
            user: { id: 'drop_1', role: 'DROPSHIPPER' },
            body: {
              orders: [{ customerName: 'D', customerPhone: '9876543213', address: '4 St', pincode: '400001', productId: 'prod_1', wholesaleCost: 400, customerPrice: 999, paymentMode: 'PREPAID' }],
            },
          },
          r4
        );
        assert.equal(r4.statusCode, 201);
        assert.equal(orders.get(r4.body.orders[0].dbId).paymentStatus, 'PENDING');

        // 4b. WALLET push debits balance above reserve, and cancelling refunds PAID wallet + sets paymentStatus REFUNDED
        wallets.get('drop_1').balance = 5600;
        const walPushRes = createMockRes();
        await pushDropshipperOrder(
          {
            user: { id: 'drop_1', role: 'DROPSHIPPER' },
            body: {
              customerName: 'Esha',
              customerPhone: '9876543214',
              address: '5 St',
              pincode: '400001',
              productId: 'prod_1',
              quantity: 1,
              wholesaleCost: 400,
              customerPrice: 999,
              paymentMode: 'PREPAID',
              payWithWallet: true,
            },
          },
          walPushRes
        );
        assert.equal(walPushRes.statusCode, 201);
        const walletOrderId = walPushRes.body.order.dbId;
        assert.equal(wallets.get('drop_1').balance, 5151);

        const walCancelRes = createMockRes();
        await cancelDropshipperOrder(
          { params: { orderId: walletOrderId }, body: { cancellationReason: 'Refund test' }, user: { id: 'drop_1', role: 'DROPSHIPPER' } },
          walCancelRes
        );
        assert.equal(walCancelRes.statusCode, 200);
        assert.equal(orders.get(walletOrderId).paymentStatus, 'REFUNDED');
        assert.equal(wallets.get('drop_1').balance, 5600);

        // 5. cancelDropshipperOrder cancels un-dispatched shipment, creates tracking event, releases reserved stock
        const shipId = 'shp_drop_1';
        shipments.set(shipId, {
          id: shipId,
          orderId: paidOrder.id,
          warehouseId: 'wh_1',
          status: 'READY_FOR_DISPATCH',
          shipmentType: 'FORWARD',
          isReverse: false,
          isDeleted: false,
          items: [{ productId: 'prod_1', quantity: 2 }],
        });
        const cancelRes = createMockRes();
        await cancelDropshipperOrder(
          { params: { orderId: paidOrder.id }, body: { cancellationReason: 'Test cancel' }, user: { id: 'drop_1', role: 'DROPSHIPPER' } },
          cancelRes
        );
        assert.equal(cancelRes.statusCode, 200);
        assert.equal(orders.get(paidOrder.id).paymentStatus, 'REFUNDED');
        assert.equal(shipments.get(shipId).status, 'CANCELLED');
        assert.equal(trackingEvents.length, 1);
        assert.equal(stocks.get('stk_1').reservedStock, 1);
        assert.equal(stocks.get('stk_1').availableStock, 7);
      } finally {
        paymentGateway.getRazorpayClient = savedGetRzp;
      }
    } finally {
      restore();
    }
  });
});

// ============================================================================
// CRITICAL #3 & #4 & MINOR: Route Auth Guards, Product Ownership, Optional Actor & AdminProfile
// ============================================================================
test('Critical #3/#4 & Minor: unguarded routes enforce verifyAuth/authorizeRole/ownership and resolveOptionalActorId rejects non-guest UIDs', async () => {
  await withEnv({ JWT_SECRET: TEST_JWT_SECRET }, async () => {
    const profiles = new Map([
      ['cust_1', { id: 'cust_1', email: 'c1@example.com', fullName: 'Cust 1', role: 'CUSTOMER', isActive: true, isDeleted: false }],
      ['sup_1', { id: 'sup_1', email: 's1@example.com', fullName: 'Sup 1', role: 'SUPPLIER', isActive: true, isDeleted: false }],
      ['sup_2', { id: 'sup_2', email: 's2@example.com', fullName: 'Sup 2', role: 'SUPPLIER', isActive: true, isDeleted: false }],
      ['admin_1', { id: 'admin_1', email: 'a1@example.com', fullName: 'Admin 1', role: 'ADMIN', isActive: true, isDeleted: false }],
      ['driver_1', { id: 'driver_1', email: 'd1@example.com', fullName: 'Driver 1', phone: '0000000000', role: 'DRIVER', isActive: true, isDeleted: false }],
    ]);
    const products = new Map([
      ['p_sup1', { id: 'p_sup1', title: 'S1 Item', price: 100, supplierId: 'sup_1', isDeleted: false, isActive: true }],
    ]);
    const addresses = new Map([
      ['addr_1', { id: 'addr_1', userId: 'cust_1', fullName: 'Cust 1', phone: '9111111111', pincode: '400001', addressLine: 'A', city: 'M', state: 'MH' }],
    ]);
    const kycApps = new Map();

    const restore = patchPrisma({
      profile: {
        findFirst: async ({ where } = {}) => {
          for (const p of profiles.values()) {
            if (where?.id?.in && where.id.in.includes(p.id)) return p;
            if (where?.id === p.id) return p;
          }
          return null;
        },
        findUnique: async ({ where }) => profiles.get(where.id) || null,
        findMany: async () => Array.from(profiles.values()),
        upsert: async ({ where, create }) => profiles.get(where.id) || create,
        update: async ({ where, data }) => ({ ...(profiles.get(where.id) || {}), ...data }),
      },
      staffRoleConfig: undefined,
      product: {
        findUnique: async ({ where }) => products.get(where.id) || null,
        findMany: async () => Array.from(products.values()),
        count: async () => products.size,
        update: async ({ where, data }) => ({ ...products.get(where.id), ...data }),
      },
      address: {
        findUnique: async ({ where }) => addresses.get(where.id) || null,
        findMany: async ({ where }) => Array.from(addresses.values()).filter((a) => a.userId === where.userId),
      },
      kYCApplication: {
        findFirst: async ({ where }) => Array.from(kycApps.values()).find((k) => k.userId === where.userId) || null,
        findMany: async () => Array.from(kycApps.values()),
        count: async () => kycApps.size,
      },
      cartItem: {
        findMany: async () => [],
        findUnique: async () => null,
      },
      wishlistItem: { findMany: async () => [] },
      referral: { findMany: async () => [] },
      supportTicket: { findMany: async () => [] },
      order: { findFirst: async () => null, findUnique: async ({ where }) => where.id === 'ord_tel_1' ? {
        id: where.id, orderStatus: 'OUT_FOR_DELIVERY', deliveryTask: { driverId: 'driver_1' },
        logisticsShipments: [], shippingAddress: { phone: '0000000000' },
      } : null },
      review: { findUnique: async () => null },
      coupon: { findMany: async () => [] },
      $transaction: async (cb) => cb(prisma),
    });

    try {
      const app = express();
      app.use(express.json());
      app.use('/admin-kyc', adminKycRoutes);
      app.use('/coupons', couponRoutes);
      app.use('/products', productRoutes);
      app.use('/upload', uploadRoutes);
      app.use('/wishlist', wishlistRoutes);
      app.use('/referrals', referralRoutes);
      app.use('/reviews', reviewRoutes);
      app.use('/admin-support', adminSupportRoutes);
      app.use('/telephony', telephonyRoutes);
      app.use('/addresses', addressRoutes);
      app.use('/cart', cartRoutes);
      app.use('/admin-profile', adminProfileRoutes);

      const custToken = signServerToken({ uid: 'cust_1', role: 'CUSTOMER' }, { jwtSecret: TEST_JWT_SECRET });
      const sup2Token = signServerToken({ uid: 'sup_2', role: 'SUPPLIER' }, { jwtSecret: TEST_JWT_SECRET });
      const driverToken = signServerToken({ uid: 'driver_1', role: 'DRIVER' }, { jwtSecret: TEST_JWT_SECRET });

      // Unauthenticated 401 checks
      const unauth401 = [
        ['GET', '/admin-kyc'],
        ['GET', '/admin-kyc/affiliates'],
        ['GET', '/admin-kyc/affiliate-status?userId=cust_1'],
        ['POST', '/admin-kyc/submit-affiliate', { userId: 'cust_1' }],
        ['GET', '/coupons/admin/all'],
        ['POST', '/coupons/admin/create', {}],
        ['POST', '/products', { title: 'X', price: 100 }],
        ['PUT', '/products/p_sup1', { price: 1 }],
        ['DELETE', '/products/p_sup1'],
        ['POST', '/upload'],
        ['DELETE', '/upload', { url: 'x' }],
        ['GET', '/wishlist'],
        ['GET', '/referrals/stats'],
        ['POST', '/referrals/apply', { code: 'MSHOPPY1' }],
        ['GET', '/reviews/can-review/p_sup1'],
        ['POST', '/reviews', { productId: 'p_sup1', rating: 5 }],
        ['POST', '/admin-support/create', { subject: 'x', description: 'y' }],
        ['GET', '/admin-support/my-tickets'],
        ['POST', '/telephony/initiate-call', { orderId: 'o1' }],
        ['GET', '/telephony/session/o1'],
        ['POST', '/telephony/terminate', { orderId: 'o1' }],
        ['GET', '/addresses'],
        ['POST', '/addresses', {}],
        ['DELETE', '/addresses/addr_1'],
      ];
      for (const [m, p, b] of unauth401) {
        const r = await callApp(app, m, p, { body: b });
        assert.equal(r.status, 401, `Expected 401 for unauthenticated ${m} ${p}, got ${r.status}`);
      }

      // Role checks (customer -> 403 on admin/product/telephony/admin-profile)
      for (const [m, p, b] of [
        ['GET', '/admin-kyc'],
        ['GET', '/admin-kyc/affiliates'],
        ['GET', '/coupons/admin/all'],
        ['POST', '/products', { title: 'X', price: 100 }],
        ['POST', '/telephony/initiate-call', { orderId: 'o1' }],
        ['GET', '/admin-profile/me'],
      ]) {
        const r = await callApp(app, m, p, { token: custToken, body: b });
        assert.equal(r.status, 403, `Expected 403 for customer on ${m} ${p}, got ${r.status}`);
      }

      // Cross-supplier product ownership check (sup_2 cannot modify/delete sup_1's product)
      assert.equal((await callApp(app, 'PUT', '/products/p_sup1', { token: sup2Token, body: { price: 1 } })).status, 403);
      assert.equal((await callApp(app, 'DELETE', '/products/p_sup1', { token: sup2Token })).status, 403);

      // Telephony ownership check (driver_1 initiates call, another driver cannot inspect or terminate)
      assert.equal((await callApp(app, 'POST', '/telephony/initiate-call', {
        token: sup2Token, body: { orderId: 'ord_tel_1' },
      })).status, 403);
      const initCall = await callApp(app, 'POST', '/telephony/initiate-call', {
        token: driverToken,
        body: { orderId: 'ord_tel_1' },
      });
      assert.equal(initCall.status, 200);
      assert.equal((await callApp(app, 'GET', '/telephony/session/ord_tel_1', { token: sup2Token })).status, 403);
      assert.equal((await callApp(app, 'POST', '/telephony/terminate', { token: sup2Token, body: { orderId: 'ord_tel_1' } })).status, 403);

      // Public endpoints remain reachable
      assert.equal((await callApp(app, 'GET', '/coupons')).status, 200);
      assert.equal((await callApp(app, 'GET', '/products')).status, 200);
      assert.equal((await callApp(app, 'GET', '/telephony/info')).status, 200);

      // resolveOptionalActorId rejects non-guest UIDs
      assert.equal(resolveOptionalActorId({ headers: { 'x-user-id': 'cust_1' } }), 'guest_customer');
      assert.equal(resolveOptionalActorId({ headers: { 'x-user-id': 'guest_12' } }), 'guest_customer');
      assert.equal(resolveOptionalActorId({ headers: { 'x-user-id': 'guest_valid_1234' } }), 'guest_valid_1234');
      assert.equal(resolveOptionalActorId({ user: { id: 'cust_1' }, headers: { 'x-user-id': 'guest_valid_1234' } }), 'cust_1');
    } finally {
      restore();
    }
  });
});

// ============================================================================
// CRITICAL #5: Cross-Supplier Tenant IDOR in updateReturnStatus & submitSpfClaim
// ============================================================================
test('Critical #5: supplier updateReturnStatus and submitSpfClaim block cross-supplier IDOR and scope updates', async () => {
  const orders = new Map([
    [
      'ord_multi',
      {
        id: 'ord_multi',
        orderStatus: 'SHIPPED',
        items: [
          { id: 'oi_1', orderId: 'ord_multi', productId: 'p1', itemStatus: 'SHIPPED', product: { id: 'p1', supplierId: 'sup_1' } },
          { id: 'oi_2', orderId: 'ord_multi', productId: 'p2', itemStatus: 'SHIPPED', product: { id: 'p2', supplierId: 'sup_2' } },
        ],
      },
    ],
  ]);
  const returnRequests = new Map([
    ['ret_s1', { id: 'ret_s1', orderId: 'ord_multi', reason: 'Damaged', status: 'received_at_hub', supplierAcknowledgements: [] }],
  ]);

  const restore = patchPrisma({
    order: {
      findUnique: async ({ where }) => orders.get(where.id) || null,
      update: async ({ where, data }) => {
        const o = orders.get(where.id);
        Object.assign(o, data);
        return o;
      },
    },
    orderItem: {
      findUnique: async ({ where }) => {
        for (const o of orders.values()) {
          const hit = o.items.find((i) => i.id === where.id);
          if (hit) return { ...hit, order: { ...o, returnRequest: returnRequests.get('ret_s1') } };
        }
        return null;
      },
      findMany: async ({ where }) => orders.get(where.orderId)?.items || [],
      updateMany: async ({ where, data }) => {
        let count = 0;
        for (const it of orders.get(where.orderId)?.items || []) {
          if (!where.product?.supplierId || it.product?.supplierId === where.product.supplierId) {
            it.itemStatus = data.itemStatus;
            count++;
          }
        }
        return { count };
      },
    },
    returnRequest: {
      findUnique: async ({ where }) => {
        if (where.id) return returnRequests.get(where.id) || null;
        if (where.orderId) return Array.from(returnRequests.values()).find((r) => r.orderId === where.orderId) || null;
        return null;
      },
      updateMany: async ({ where, data }) => {
        const row = returnRequests.get(where.id);
        row.supplierAcknowledgements.push(data.supplierAcknowledgements.push);
        return { count: 1 };
      },
    },
    storeSpfClaim: {
      create: async ({ data }) => data,
    },
  });

  try {
    // 1. Third-party supplier (sup_3) cannot update ret_s1 or file SPF claim for ord_multi
    const rUpdateForbidden = createMockRes();
    await updateReturnStatus(
      { params: { id: 'ret_s1' }, body: { status: 'acknowledged' }, supplierId: 'sup_3', user: { id: 'sup_3' } },
      rUpdateForbidden,
      (err) => { throw err; }
    );
    assert.equal(rUpdateForbidden.statusCode, 403);
    assert.equal(returnRequests.get('ret_s1').status, 'received_at_hub');

    const rSpfForbidden = createMockRes();
    await submitSpfClaim(
      { body: { orderId: 'ord_multi', returnRequestId: 'ret_s1', claimAmount: 500 }, supplierId: 'sup_3', user: { id: 'sup_3' } },
      rSpfForbidden,
      (err) => { throw err; }
    );
    assert.equal(rSpfForbidden.statusCode, 403);

    // An acknowledgment changes only the acting supplier's receipt flag.
    const rUpdateOk = createMockRes();
    await updateReturnStatus(
      { params: { id: 'ret_s1' }, body: { status: 'acknowledged' }, supplierId: 'sup_1', user: { id: 'sup_1' } },
      rUpdateOk,
      (err) => { throw err; }
    );
    assert.equal(rUpdateOk.statusCode, 200);
    assert.deepEqual(returnRequests.get('ret_s1').supplierAcknowledgements, ['sup_1']);
    assert.equal(returnRequests.get('ret_s1').status, 'received_at_hub');
    assert.equal(orders.get('ord_multi').items[0].itemStatus, 'SHIPPED');
    assert.equal(orders.get('ord_multi').items[1].itemStatus, 'SHIPPED');
  } finally {
    restore();
  }
});

// ============================================================================
// IMPORTANT #2 & #3: bulkUpdateOrderStatus & syncShipmentToParentOrder affiliate/referral hooks + REFUNDED preservation
// ============================================================================
test('Important #2 & #3: bulkUpdateOrderStatus & syncShipmentToParentOrder trigger affiliate/referral settlement & clawback and preserve REFUNDED', async () => {
  const wallets = new Map([
    ['aff_1', { id: 'wal_aff_1', userId: 'aff_1', balance: 0, pending: 0 }],
  ]);
  const walletTransactions = [];
  const referrals = [
    { id: 'ref_1', referrerId: 'aff_1', referredId: 'cust_1', isRedeemed: false, rewardAmount: 0, referrer: { id: 'aff_1', wallet: wallets.get('aff_1') } },
  ];
  const orders = new Map([
    [
      'ord_bulk_1',
      {
        id: 'ord_bulk_1',
        userId: 'cust_1',
        orderStatus: 'SHIPPED',
        paymentMethod: 'COD',
        paymentStatus: 'PENDING',
        shippingAddress: { affiliateId: 'aff_1', resellerMargin: 80 },
        items: [{ id: 'oi_b1', orderId: 'ord_bulk_1', productId: 'p1', itemStatus: 'SHIPPED', product: { id: 'p1', price: 200, supplierId: 'sup_1' } }],
      },
    ],
    [
      'ord_refunded_1',
      {
        id: 'ord_refunded_1',
        userId: 'cust_1',
        orderStatus: 'REFUNDED',
        paymentMethod: 'PREPAID',
        paymentStatus: 'REFUNDED',
        shippingAddress: { affiliateId: 'aff_1', resellerMargin: 50 },
        items: [],
      },
    ],
  ]);

  const mockPrisma = {
    order: {
      findMany: async ({ where } = {}) => {
        if (where?.id?.in) return where.id.in.map((id) => orders.get(id)).filter(Boolean);
        return Array.from(orders.values()).filter((o) => (!where?.userId || o.userId === where.userId) && (!where?.orderStatus || o.orderStatus === where.orderStatus));
      },
      findUnique: async ({ where }) => orders.get(where.id) || null,
      update: async ({ where, data }) => {
        const o = orders.get(where.id);
        Object.assign(o, data);
        return o;
      },
    },
    orderItem: {
      updateMany: async ({ where, data }) => {
        for (const o of orders.values()) {
          for (const it of o.items) {
            if (where.id?.in?.includes(it.id)) it.itemStatus = data.itemStatus;
          }
        }
        return { count: 1 };
      },
      findMany: async ({ where }) => orders.get(where.orderId)?.items || [],
    },
    profile: { findUnique: async ({ where }) => ({ id: where.id, wallet: wallets.get(where.id) }) },
    wallet: {
      findUnique: async ({ where }) => wallets.get(where.userId) || Array.from(wallets.values()).find((w) => w.id === where.id) || null,
      update: async ({ where, data }) => {
        const w = Array.from(wallets.values()).find((x) => x.id === where.id);
        if (data.balance?.increment) w.balance += data.balance.increment;
        if (data.balance?.decrement) w.balance -= data.balance.decrement;
        return w;
      },
      updateMany: async ({ where, data }) => {
        const w = Array.from(wallets.values()).find((x) => x.id === where.id && x.balance >= (where.balance?.gte || 0));
        if (!w) return { count: 0 };
        if (data.balance?.decrement) w.balance -= data.balance.decrement;
        return { count: 1 };
      },
    },
    walletTransaction: {
      findMany: async ({ where } = {}) => walletTransactions.filter((t) => (!where?.walletId || t.walletId === where.walletId) && (!where?.orderId || t.orderId === where.orderId)),
      create: async ({ data }) => {
        const row = { id: `wtx_${walletTransactions.length + 1}`, ...data };
        walletTransactions.push(row);
        return row;
      },
    },
    referral: {
      findFirst: async ({ where }) => referrals.find((r) => r.referredId === where.referredId) || null,
      updateMany: async ({ where, data }) => {
        const r = referrals.find((x) => x.id === where.id && x.isRedeemed === where.isRedeemed);
        if (!r) return { count: 0 };
        Object.assign(r, data);
        return { count: 1 };
      },
    },
    storeAuditLog: { create: async ({ data }) => data },
  };
  mockPrisma.$transaction = async (cb) => cb(mockPrisma);

  const restore = patchPrisma(mockPrisma);
  try {
    // Supplier actions cannot record delivery. Verified logistics settles margin and referral credit.
    const bulkRes = createMockRes();
    await bulkUpdateOrderStatus(
      { supplierId: 'sup_1', user: { id: 'sup_1', fullName: 'Sup 1' }, body: { orderIds: ['ord_bulk_1'], status: 'DELIVERED' } },
      bulkRes,
      (err) => { throw err; }
    );
    assert.equal(bulkRes.statusCode, 400);
    assert.equal(wallets.get('aff_1').balance, 0);
    await syncShipmentToParentOrder(mockPrisma, {
      orderId: 'ord_bulk_1', isReverse: false, shipmentType: 'FORWARD', awbNumber: 'FWD1',
    }, 'DELIVERED');
    assert.equal(wallets.get('aff_1').balance, 203);

    // 2. syncShipmentToParentOrder preserves REFUNDED when RETURNED_TO_WAREHOUSE
    await syncShipmentToParentOrder(
      mockPrisma,
      { orderId: 'ord_refunded_1', isReverse: true, shipmentType: 'REVERSE_PICKUP', awbNumber: 'REV1' },
      'RETURNED_TO_WAREHOUSE'
    );
    assert.equal(orders.get('ord_refunded_1').orderStatus, 'REFUNDED');

    // 3. syncShipmentToParentOrder CANCELLED triggers clawback of ord_bulk_1's 80 affiliate margin
    await syncShipmentToParentOrder(
      mockPrisma,
      { orderId: 'ord_bulk_1', isReverse: false, shipmentType: 'FORWARD', awbNumber: 'FWD1' },
      'CANCELLED'
    );
    assert.equal(wallets.get('aff_1').balance, 123);
  } finally {
    restore();
  }
});

// ============================================================================
// IMPORTANT #5 & MINOR BACKEND FIXES: No synthetic clicks*3, Rider KYC promotion, FlashSale, Newsletter, FleetExpense
// ============================================================================
test('Important #5 & Minor backend fixes: zero synthetic clicks*3, rider KYC promotion on approval, flashSale endTime type check, newsletter sanitized 500 + pagination, fleetExpense null guard', async () => {
  await withEnv({ JWT_SECRET: TEST_JWT_SECRET }, async () => {
    const profiles = new Map([
      ['rider_u1', { id: 'rider_u1', email: 'r1@example.com', fullName: 'Rider 1', role: 'CUSTOMER', isActive: true }],
    ]);
    const riders = new Map();

    const restore = patchPrisma({
      profile: {
        findFirst: async ({ where } = {}) => {
          for (const p of profiles.values()) {
            if (where?.id?.in?.includes(p.id)) return p;
          }
          return null;
        },
        findUnique: async ({ where }) => profiles.get(where.id) || null,
        upsert: async ({ where, update, create }) => {
          const existing = profiles.get(where.id);
          if (existing) {
            Object.assign(existing, update);
            return existing;
          }
          const row = { ...create };
          profiles.set(row.id, row);
          return row;
        },
        update: async ({ where, data }) => {
          const p = profiles.get(where.id);
          if (p) Object.assign(p, data);
          return p;
        },
      },
      logisticsRider: {
        findUnique: async ({ where }) => riders.get(where.id) || Array.from(riders.values()).find((r) => r.profileId === where.profileId) || null,
        create: async ({ data }) => {
          const row = { id: 'rdr_1', ...data };
          riders.set(row.id, row);
          return row;
        },
        update: async ({ where, data }) => {
          const r = riders.get(where.id);
          Object.assign(r, data);
          return r;
        },
      },
      newsletterSubscriber: {
        upsert: async () => { throw new Error('SENSITIVE_DB_SECRET_LEAK'); },
        findMany: async ({ skip = 0, take = 50 } = {}) =>
          Array.from({ length: 3 }, (_, i) => ({ id: `n_${i + 1}`, isActive: true })).slice(skip, skip + take),
        count: async () => 3,
      },
      logisticsExpense: {
        findUnique: async () => ({ id: 'exp_1', estimatedAmount: 100, actualBilledAmount: null, reconciliationStatus: 'PENDING' }),
      },
      $transaction: async (cb) => cb(prisma),
    });

    try {
      // 1. Affiliate auth returns clicks: 0 (no synthetic * 3)
      const affProf = {
        id: 'aff_u1',
        email: 'aff@example.com',
        fullName: 'Aff',
        role: 'CUSTOMER',
        isActive: true,
        isDeleted: false,
        storeName: 'AFF123',
        wallet: { balance: 0, pending: 0 },
        kycApplications: [],
        _count: { orders: 5 },
      };
      profiles.set('aff_u1', affProf);
      const affToken = signServerToken({ uid: 'aff_u1', email: 'aff@example.com' }, { jwtSecret: TEST_JWT_SECRET });
      const affRes = createMockRes();
      await loginAffiliate({ headers: { authorization: `Bearer ${affToken}` }, body: {} }, affRes);
      assert.equal(affRes.statusCode, 200);
      assert.equal(affRes.body.user.stats.clicks, 0);

      // 2. selfRegisterRider does NOT promote Profile.role to DRIVER before approval
      const rSelf = createMockRes();
      await selfRegisterRider(
        {
          user: { id: 'rider_u1', email: 'r1@example.com' },
          body: { fullName: 'Rider One', phone: '9876543210', vehicleNumber: 'MH01AB1234', drivingLicenseNo: 'DL12345' },
        },
        rSelf
      );
      assert.equal(rSelf.statusCode, 201);
      assert.equal(profiles.get('rider_u1').role, 'CUSTOMER');

      // reviewRiderKyc APPROVED promotes Profile.role = 'DRIVER' and isActive = true
      const rApprove = createMockRes();
      await reviewRiderKyc(
        { params: { id: 'rdr_1' }, body: { kycStatus: 'APPROVED', assignedWarehouseId: 'wh_1' }, user: { email: 'hub@mshoppy.in' } },
        rApprove
      );
      assert.equal(rApprove.statusCode, 200);
      assert.equal(profiles.get('rider_u1').role, 'DRIVER');
      assert.equal(profiles.get('rider_u1').isActive, true);

      // 3. flashSale endTime non-string rejected
      const fsErr = buildFlashSaleUpdatePayload({}, { endTime: 1234567890 });
      assert.ok(fsErr.error);

      // 4. newsletter 500 error sanitized + pagination
      const nlErr = createMockRes();
      await subscribeNewsletter({ body: { email: 'user@example.com' } }, nlErr);
      assert.equal(nlErr.statusCode, 500);
      assert.equal(nlErr.body.error, undefined);
      assert.equal(JSON.stringify(nlErr.body).includes('SENSITIVE_DB_SECRET_LEAK'), false);

      const nlList = createMockRes();
      await getNewsletterSubscribers({ query: { page: '1', limit: '2' } }, nlList);
      assert.equal(nlList.statusCode, 200);
      assert.equal(nlList.body.subscribers.length, 2);
      assert.equal(nlList.body.page, 1);
      assert.equal(nlList.body.limit, 2);

      // 5. fleetExpense rejects estimatedAmount: null with 400
      const feRes = createMockRes();
      await reconcileFreightExpense({ params: { id: 'exp_1' }, body: { estimatedAmount: null } }, feRes);
      assert.equal(feRes.statusCode, 400);

      // 6. createRazorpayOrder rejects itemless arbitrary amount requests
      const noItemsRes = createMockRes();
      await createRazorpayOrder({ user: { id: 'cust_1', role: 'CUSTOMER' }, body: { amount: 1 } }, noItemsRes);
      assert.equal(noItemsRes.statusCode, 400);

      // 7. Twilio webhook fails closed when TWILIO_AUTH_TOKEN is unset
      const prevTwilio = process.env.TWILIO_AUTH_TOKEN;
      delete process.env.TWILIO_AUTH_TOKEN;
      try {
        const twRes = createMockRes();
        handleTwilioVoiceWebhook({ headers: {}, body: {}, query: {} }, twRes);
        assert.equal(twRes.statusCode, 403);
      } finally {
        if (prevTwilio !== undefined) process.env.TWILIO_AUTH_TOKEN = prevTwilio;
      }
    } finally {
      restore();
    }
  });
});
