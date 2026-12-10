import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { Duplex } from 'node:stream';
import { fileURLToPath } from 'node:url';
import express from 'express';

import prisma from '../src/config/prisma.js';
import admin from '../src/config/firebaseAdmin.js';
import redisClient from '../src/config/redisClient.js';
import { signServerToken } from '../src/utils/tokenVerifier.util.js';

import { pushBulkDropshipperOrders } from '../src/controllers/dropshipper/dropshipperOrder.controller.js';
import { getAnalyticsDashboard } from '../src/controllers/admin/adminAnalytics.controller.js';
import { getAffiliateStats } from '../src/controllers/auth.controller.js';
import { getMyWallet } from '../src/controllers/wallet.controller.js';
import apiRouter from '../src/routes/api.routes.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SRC_DIR = path.resolve(__dirname, '../src');
const TEST_JWT_SECRET = 'track-b2-fixes-test-secret-32-chars!!';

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
    headers: {},
    body: null,
    setHeader(k, v) {
      this.headers[String(k).toLowerCase()] = v;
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

function invokeExpressApp(app, method, reqPath, { token, headers = {}, body } = {}) {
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
    req.url = `/api/v1${reqPath}`;
    req.originalUrl = req.url;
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
      const raw = Buffer.concat(chunks).toString('utf8');
      let parsed = null;
      try {
        parsed = raw ? JSON.parse(raw) : null;
      } catch {
        parsed = raw;
      }
      res.emit('finish');
      resolve({ status: res.statusCode, headers: Object.fromEntries(resHeaders.entries()), body: parsed });
    };

    app.handle(req, res, (err) => {
      if (err) reject(err);
    });
  });
}

function patchPrisma(overrides) {
  const saved = {};
  for (const [key, value] of Object.entries(overrides)) {
    saved[key] = prisma[key];
    prisma[key] = value;
  }
  return () => {
    for (const [key, value] of Object.entries(saved)) {
      prisma[key] = value;
    }
  };
}

test('pushBulkDropshipperOrders computes baseWholesale * qty without ReferenceError', async () => {
  const createdOrders = [];
  const restore = patchPrisma({
    kYCApplication: {
      findFirst: async () => ({ id: 'kyc_1', userId: 'drop_1', type: 'DROPSHIPPER', status: 'APPROVED' }),
    },
    kycApplication: {
      findFirst: async () => ({ id: 'kyc_1', userId: 'drop_1', type: 'DROPSHIPPER', status: 'APPROVED' }),
    },
    $transaction: async (run) => run(prisma),
    product: {
      updateMany: async () => ({ count: 1 }),
      findFirst: async () => ({ id: 'prod_1', title: 'Wholesale Shirt', price: 150, images: ['https://example.com/1.jpg'] }),
    },
    order: {
      create: async ({ data }) => {
        const row = {
          id: `ord_${createdOrders.length + 1}abcdef12345`,
          ...data,
          createdAt: new Date('2026-12-01T10:00:00Z'),
        };
        createdOrders.push(row);
        return row;
      },
    },
  });

  try {
    const req = {
      user: { id: 'drop_1', uid: 'drop_1', role: 'DROPSHIPPER' },
      body: {
        whiteLabelStoreName: 'Aura Store',
        orders: [
          {
            customerName: 'Asha',
            customerPhone: '9876543210',
            address: '12 MG Road',
            city: 'Pune',
            state: 'MH',
            pincode: '411001',
            productId: 'prod_1',
            productName: 'Wholesale Shirt',
            quantity: 3,
            wholesaleCost: 1,
            customerPrice: 999,
            shippingFee: 60,
            paymentMode: 'COD',
          },
        ],
      },
    };
    const res = createMockRes();
    await pushBulkDropshipperOrders(req, res);

    assert.equal(res.statusCode, 201, `Expected 201, got ${res.statusCode}: ${JSON.stringify(res.body)}`);
    assert.equal(res.body.success, true);
    assert.equal(res.body.totalOrders, 1);
    assert.equal(res.body.orders[0].qty, 3);
    assert.equal(res.body.orders[0].wholesaleCost, 450);
    assert.equal(res.body.orders[0].shippingFee, 49);
    assert.equal(res.body.orders[0].margin, 500);
    assert.equal(createdOrders[0].shippingAddress.wholesaleCost, 450);
  } finally {
    restore();
  }
});

test('adminAnalytics.getAnalyticsDashboard returns 0 metrics and empty trailing 6-month trends on empty DB', async () => {
  const restore = patchPrisma({
    order: { findMany: async () => [] },
    category: { findMany: async () => [] },
    profile: { findMany: async () => [] },
    product: {
      findMany: async () => [],
      count: async () => 0,
    },
  });

  try {
    const req = { user: { id: 'admin_1', role: 'ADMIN' } };
    const res = createMockRes();
    await getAnalyticsDashboard(req, res);

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.success, true);
    const { kpis, revenueTrends } = res.body.analytics;
    assert.equal(kpis.grossMerchandiseValue, 0);
    assert.equal(kpis.totalOrders, 0);
    assert.equal(kpis.averageOrderValue, 0);
    assert.equal(kpis.totalUsers, 0);
    assert.equal(kpis.fulfillmentRate, 0);

    assert.ok(Array.isArray(revenueTrends));
    assert.equal(revenueTrends.length, 6);
    for (const bucket of revenueTrends) {
      assert.equal(bucket.orders, 0);
      assert.equal(bucket.revenue, 0);
      assert.equal(bucket.growth, '0.0%');
    }

    const now = new Date();
    const expectedLastMonth = now.toLocaleString('en-US', { month: 'short' });
    assert.equal(revenueTrends[5].month, expectedLastMonth);
  } finally {
    restore();
  }
});

test('adminAnalytics.getAnalyticsDashboard buckets real DB orders across trailing 6 months', async () => {
  const now = new Date();
  const prevMonthDate = new Date(now.getFullYear(), now.getMonth() - 1, 10);
  const currMonthDate = new Date(now.getFullYear(), now.getMonth(), 5);

  const restore = patchPrisma({
    order: {
      findMany: async () => [
        {
          id: 'o1',
          totalAmount: 1000,
          orderStatus: 'DELIVERED',
          paymentStatus: 'PAID',
          paymentMethod: 'UPI',
          createdAt: prevMonthDate,
        },
        {
          id: 'o2',
          totalAmount: 1500,
          orderStatus: 'ORDERED',
          paymentStatus: 'PAID',
          paymentMethod: 'UPI',
          createdAt: currMonthDate,
        },
      ],
    },
    category: { findMany: async () => [] },
    profile: { findMany: async () => [{ id: 'u1', role: 'CUSTOMER', createdAt: now }] },
    product: { findMany: async () => [], count: async () => 0 },
  });

  try {
    const req = { user: { id: 'admin_1', role: 'ADMIN' } };
    const res = createMockRes();
    await getAnalyticsDashboard(req, res);

    assert.equal(res.statusCode, 200);
    const { kpis, revenueTrends } = res.body.analytics;
    assert.equal(kpis.grossMerchandiseValue, 2500);
    assert.equal(kpis.totalOrders, 2);
    assert.equal(kpis.fulfillmentRate, 50);
    assert.equal(revenueTrends[4].revenue, 1000);
    assert.equal(revenueTrends[4].orders, 1);
    assert.equal(revenueTrends[5].revenue, 1500);
    assert.equal(revenueTrends[5].orders, 1);
    assert.equal(revenueTrends[5].growth, '+50.0%');
  } finally {
    restore();
  }
});

test('getAffiliateStats and getMyWallet return honest 0 metrics when no referred orders exist', async () => {
  const restore = patchPrisma({
    profile: {
      findFirst: async () => ({
        id: 'aff_1',
        role: 'RESELLER',
        wallet: {
          id: 'wal_1',
          userId: 'aff_1',
          balance: 100,
          pending: 0,
          transactions: [
            {
              id: 'txn_1',
              walletId: 'wal_1',
              orderId: null,
              amount: 100,
              type: 'credit',
              description: 'Affiliate Commission',
              createdAt: new Date('2026-12-01T00:00:00Z'),
            },
          ],
        },
        kycApplications: [],
        orders: [],
        _count: { orders: 0 },
      }),
      findUnique: async () => ({ id: 'aff_1', role: 'RESELLER' }),
    },
    referral: {
      findMany: async () => [],
    },
    order: {
      findMany: async () => [],
    },
    wallet: {
      findUnique: async () => ({
        id: 'wal_1',
        userId: 'aff_1',
        balance: 100,
        pending: 0,
        transactions: [],
        user: { bankDetails: null, fullName: 'Aff User', phone: '9000000000' },
      }),
    },
    walletTransaction: {
      findMany: async () => [
        {
          id: 'txn_1',
          walletId: 'wal_1',
          orderId: null,
          amount: 100,
          type: 'credit',
          description: 'Affiliate Commission',
          createdAt: new Date('2026-12-01T00:00:00Z'),
        },
      ],
    },
  });

  try {
    const affReq = { user: { id: 'aff_1', uid: 'aff_1', role: 'RESELLER' }, query: {} };
    const affRes = createMockRes();
    await getAffiliateStats(affReq, affRes);

    assert.equal(affRes.statusCode, 200);
    assert.equal(affRes.body.stats.totalReferredRevenue, 0);
    assert.equal(affRes.body.stats.clicks, 0);
    assert.equal(affRes.body.stats.conversionRate, '0.0%');
    assert.equal(affRes.body.stats.recentOrders[0].orderTotal, 0);

    const walReq = { user: { id: 'aff_1', uid: 'aff_1', role: 'RESELLER' }, query: {} };
    const walRes = createMockRes();
    await getMyWallet(walReq, walRes);

    assert.equal(walRes.statusCode, 200);
    assert.equal(walRes.body.data.totalReferredRevenue, 0);
  } finally {
    restore();
  }
});

test('newsletter API validates email, upserts WELCOME10, and restricts GET subscribers to ADMIN', async () => {
  const prevJwtSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = TEST_JWT_SECRET;

  const subscribers = new Map();
  const restore = patchPrisma({
    newsletterSubscriber: {
      upsert: async ({ where, update, create }) => {
        const existing = subscribers.get(where.email);
        if (existing) {
          Object.assign(existing, update, { updatedAt: new Date() });
          return { ...existing };
        }
        const row = {
          id: `sub_${subscribers.size + 1}`,
          unsubscribedAt: null,
          createdAt: new Date(),
          updatedAt: new Date(),
          ...create,
        };
        subscribers.set(row.email, row);
        return { ...row };
      },
      findMany: async () => Array.from(subscribers.values()),
    },
    profile: {
      findUnique: async ({ where }) => {
        if (where?.id === 'admin_1') return { id: 'admin_1', role: 'ADMIN', isActive: true, isDeleted: false };
        if (where?.id === 'cust_1') return { id: 'cust_1', role: 'CUSTOMER', isActive: true, isDeleted: false };
        return null;
      },
      findFirst: async ({ where }) => {
        const ids = Array.isArray(where?.id?.in) ? where.id.in : [where?.id];
        if (ids.includes('admin_1')) return { id: 'admin_1', role: 'ADMIN', isActive: true, isDeleted: false };
        if (ids.includes('cust_1')) return { id: 'cust_1', role: 'CUSTOMER', isActive: true, isDeleted: false };
        return null;
      },
    },
  });

  const authMock = mock.method(admin, 'auth', () => ({
    verifyIdToken: async () => {
      throw new Error('Invalid Firebase token');
    },
  }));

  try {
    const { default: newsletterRoutes } = await import('../src/routes/newsletter.routes.js');
    const app = express();
    app.use(express.json());
    app.use('/api/v1/newsletter', newsletterRoutes);

    // Invalid email -> 400
    const badRes = await invokeExpressApp(app, 'POST', '/newsletter/subscribe', {
      body: { email: 'not-an-email' },
    });
    assert.equal(badRes.status, 400);

    // Pre-seed inactive subscriber to confirm reactivation
    subscribers.set('alice@example.com', {
      id: 'sub_0',
      email: 'alice@example.com',
      source: 'OLD',
      promoCode: 'WELCOME10',
      isActive: false,
      subscribedAt: new Date('2026-01-01T00:00:00Z'),
      unsubscribedAt: new Date('2026-02-01T00:00:00Z'),
    });

    const okRes = await invokeExpressApp(app, 'POST', '/newsletter/subscribe', {
      body: { email: '  ALICE@Example.COM ', source: 'WEB_FOOTER' },
    });
    assert.equal(okRes.status, 200);
    assert.equal(okRes.body.success, true);
    assert.equal(okRes.body.promoCode, 'WELCOME10');
    assert.equal(okRes.body.subscriber.email, 'alice@example.com');
    assert.equal(okRes.body.subscriber.isActive, true);
    assert.equal(okRes.body.subscriber.unsubscribedAt, null);

    // GET /subscribers auth boundaries
    const unauth = await invokeExpressApp(app, 'GET', '/newsletter/subscribers');
    assert.equal(unauth.status, 401);

    const custToken = signServerToken({ uid: 'cust_1', sub: 'cust_1', role: 'CUSTOMER' }, { jwtSecret: TEST_JWT_SECRET });
    const forbidden = await invokeExpressApp(app, 'GET', '/newsletter/subscribers', { token: custToken });
    assert.equal(forbidden.status, 403);

    const adminToken = signServerToken({ uid: 'admin_1', sub: 'admin_1', role: 'ADMIN' }, { jwtSecret: TEST_JWT_SECRET });
    const allowed = await invokeExpressApp(app, 'GET', '/newsletter/subscribers', { token: adminToken });
    assert.equal(allowed.status, 200);
    assert.equal(allowed.body.success, true);
    assert.equal(allowed.body.count, 1);
    assert.equal(allowed.body.subscribers[0].email, 'alice@example.com');
  } finally {
    authMock.mock.restore();
    restore();
    if (prevJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevJwtSecret;
  }
});

test('api.routes.js mounts /banners once via adminBannersRoutes and mounts /newsletter', async () => {
  const prevJwtSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = TEST_JWT_SECRET;

  const apiRoutesSrc = fs.readFileSync(path.join(SRC_DIR, 'routes/api.routes.js'), 'utf8');
  assert.equal(/banner\.routes\.js/.test(apiRoutesSrc), false, 'Duplicate banner.routes.js import must be removed');
  const bannerMounts = apiRoutesSrc.match(/apiRouter\.use\(['"]\/banners['"]/g) || [];
  assert.equal(bannerMounts.length, 1, 'Expected single /banners mount in api.routes.js');
  assert.match(apiRoutesSrc, /apiRouter\.use\(['"]\/banners['"],\s*adminBannersRoutes\)/);
  assert.match(apiRoutesSrc, /apiRouter\.use\(['"]\/newsletter['"],\s*newsletterRoutes\)/);

  const restore = patchPrisma({
    banner: {
      findMany: async () => [{ id: 'ban_1', title: 'Festive Sale', isActive: true, displayOrder: 1 }],
    },
    profile: {
      findUnique: async ({ where }) =>
        where?.id === 'cust_1' ? { id: 'cust_1', role: 'CUSTOMER', isActive: true, isDeleted: false } : null,
      findFirst: async ({ where }) =>
        where?.id === 'cust_1' ? { id: 'cust_1', role: 'CUSTOMER', isActive: true, isDeleted: false } : null,
    },
  });

  const authMock = mock.method(admin, 'auth', () => ({
    verifyIdToken: async () => {
      throw new Error('Invalid Firebase token');
    },
  }));

  try {
    const app = express();
    app.use(express.json());
    app.use('/api/v1', apiRouter);

    // Public GET /api/v1/banners works from DB
    const getBanners = await invokeExpressApp(app, 'GET', '/banners');
    assert.equal(getBanners.status, 200);
    assert.equal(getBanners.body.data[0].id, 'ban_1');

    // Unauthenticated POST /api/v1/banners -> 401
    const unauthPost = await invokeExpressApp(app, 'POST', '/banners', { body: { title: 'X', imageUrl: 'https://x.com/a.png' } });
    assert.equal(unauthPost.status, 401);

    // Non-admin POST /api/v1/banners -> 403
    const custToken = signServerToken({ uid: 'cust_1', sub: 'cust_1', role: 'CUSTOMER' }, { jwtSecret: TEST_JWT_SECRET });
    const custPost = await invokeExpressApp(app, 'POST', '/banners', {
      token: custToken,
      body: { title: 'X', imageUrl: 'https://x.com/a.png' },
    });
    assert.equal(custPost.status, 403);
  } finally {
    authMock.mock.restore();
    restore();
    if (prevJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevJwtSecret;
  }
});
