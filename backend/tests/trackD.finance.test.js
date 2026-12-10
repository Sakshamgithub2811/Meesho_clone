import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { Duplex } from 'node:stream';
import { fileURLToPath } from 'node:url';
import express from 'express';

import prisma from '../src/config/prisma.js';
import redisClient from '../src/config/redisClient.js';
import { signServerToken } from '../src/utils/tokenVerifier.util.js';
import { clearConfigCache } from '../src/utils/configStore.util.js';
import adminFinanceRoutes from '../src/routes/admin/adminFinance.routes.js';
import adminSettingsRoutes from '../src/routes/admin/adminSettings.routes.js';
import { getFinanceOverview } from '../src/controllers/admin/adminFinance.controller.js';
import { getDirectSettings } from '../src/controllers/admin/adminSettings.controller.js';
import * as supplierController from '../src/controllers/supplier/supplier.controller.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLATFORM_SETTINGS_JSON_PATH = path.resolve(__dirname, '../src/config/platformSettingsConfig.json');

const TEST_JWT_SECRET = 'track-d1-finance-accounting-secret-32c!';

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

function createFinanceMockEnv() {
  const state = {
    profiles: new Map([
      [
        'admin_1',
        {
          id: 'admin_1',
          email: 'admin@mshoppy.in',
          fullName: 'Super Admin',
          role: 'ADMIN',
          isActive: true,
          isDeleted: false,
        },
      ],
      [
        'cust_1',
        {
          id: 'cust_1',
          email: 'cust1@example.com',
          fullName: 'Customer One',
          role: 'CUSTOMER',
          isActive: true,
          isDeleted: false,
        },
      ],
      [
        'drop_1',
        {
          id: 'drop_1',
          email: 'drop1@store.com',
          fullName: 'Dropshipper One',
          storeName: 'Aura Boutique',
          role: 'DROPSHIPPER',
          isActive: true,
          isDeleted: false,
        },
      ],
      [
        'sup_1',
        {
          id: 'sup_1',
          email: 'sup1@factory.com',
          fullName: 'Supplier One',
          storeName: 'Alpha Looms',
          role: 'SUPPLIER',
          supplierRole: 'OWNER',
          approvalStatus: 'APPROVED',
          bankDetails: { bankName: 'SBI', accountNumber: '111122223333', ifsc: 'SBIN0000123' },
          isActive: true,
          isDeleted: false,
        },
      ],
      [
        'sup_2',
        {
          id: 'sup_2',
          email: 'sup2@factory.com',
          fullName: 'Supplier Two',
          storeName: 'Beta Crafts',
          role: 'SUPPLIER',
          supplierRole: 'OWNER',
          approvalStatus: 'APPROVED',
          bankDetails: { bankName: 'HDFC', accountNumber: '444455556666', ifsc: 'HDFC0000123' },
          isActive: true,
          isDeleted: false,
        },
      ],
    ]),
    products: new Map(),
    orders: [],
    orderItems: [],
    wallets: new Map(),
    walletTransactions: [],
    logisticsExpenses: [],
    storeSpfClaims: [],
    adminAuditLogs: [],
    platformSettings: new Map(),
  };

  function matchCondition(val, cond) {
    if (cond === undefined) return true;
    if (cond && typeof cond === 'object' && !Array.isArray(cond) && !(cond instanceof Date)) {
      if (Array.isArray(cond.in)) return cond.in.includes(val);
      if (Array.isArray(cond.notIn)) return !cond.notIn.includes(val);
      if (cond.not !== undefined) return val !== cond.not;
      if (cond.equals !== undefined) {
        return cond.mode === 'insensitive'
          ? String(val || '').toLowerCase() === String(cond.equals || '').toLowerCase()
          : val === cond.equals;
      }
      if (cond.contains !== undefined) {
        const hay = String(val || '');
        const needle = String(cond.contains || '');
        return cond.mode === 'insensitive'
          ? hay.toLowerCase().includes(needle.toLowerCase())
          : hay.includes(needle);
      }
    }
    return val === cond;
  }

  function matchesWhere(row, where) {
    if (!where) return true;
    for (const [k, cond] of Object.entries(where)) {
      if (k === 'OR') {
        if (!Array.isArray(cond) || !cond.some((sub) => matchesWhere(row, sub))) return false;
      } else if (k === 'AND') {
        if (!Array.isArray(cond) || !cond.every((sub) => matchesWhere(row, sub))) return false;
      } else if (k === 'user' && row.userId) {
        const u = state.profiles.get(row.userId);
        if (!u || !matchesWhere(u, cond)) return false;
      } else if (k === 'product' && row.productId) {
        const p = state.products.get(row.productId);
        if (!p || !matchesWhere(p, cond)) return false;
      } else if (!matchCondition(row[k], cond)) {
        return false;
      }
    }
    return true;
  }

  const mockPrisma = {
    profile: {
      findUnique: async ({ where }) => {
        if (where?.id) return state.profiles.get(where.id) || null;
        return null;
      },
      findFirst: async ({ where } = {}) => {
        for (const p of state.profiles.values()) {
          if (matchesWhere(p, where)) return { ...p };
        }
        return null;
      },
      findMany: async ({ where } = {}) =>
        Array.from(state.profiles.values()).filter((p) => matchesWhere(p, where)),
    },
    product: {
      findUnique: async ({ where }) => state.products.get(where?.id) || null,
      findMany: async ({ where } = {}) =>
        Array.from(state.products.values()).filter((p) => matchesWhere(p, where)),
    },
    order: {
      findMany: async ({ where, include } = {}) =>
        state.orders
          .filter((o) => matchesWhere(o, where))
          .map((o) => {
            const out = { ...o };
            if (include?.user) {
              out.user = state.profiles.get(o.userId) || null;
            }
            if (include?.items) {
              out.items = state.orderItems
                .filter((it) => it.orderId === o.id)
                .map((it) => ({
                  ...it,
                  ...(include.items?.include?.product
                    ? { product: state.products.get(it.productId) || null }
                    : {}),
                }));
            }
            return out;
          }),
    },
    orderItem: {
      findMany: async ({ where, include } = {}) =>
        state.orderItems
          .filter((it) => matchesWhere(it, where))
          .map((it) => ({
            ...it,
            ...(include?.order ? { order: state.orders.find((o) => o.id === it.orderId) || null } : {}),
            ...(include?.product ? { product: state.products.get(it.productId) || null } : {}),
          })),
    },
    wallet: {
      findUnique: async ({ where, include } = {}) => {
        let w = null;
        if (where?.userId) w = state.wallets.get(where.userId) || null;
        else if (where?.id) {
          w = Array.from(state.wallets.values()).find((x) => x.id === where.id) || null;
        }
        if (!w) return null;
        const result = { ...w };
        if (include?.user) result.user = state.profiles.get(w.userId) || null;
        if (include?.transactions) {
          result.transactions = state.walletTransactions
            .filter((t) => t.walletId === w.id)
            .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
        }
        return result;
      },
      findMany: async ({ where, include } = {}) =>
        Array.from(state.wallets.values())
          .filter((w) => matchesWhere(w, where))
          .map((w) => {
            const result = { ...w };
            if (include?.user) result.user = state.profiles.get(w.userId) || null;
            if (include?.transactions) {
              result.transactions = state.walletTransactions
                .filter((t) => t.walletId === w.id)
                .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
            }
            if (include?._count) {
              result._count = {
                transactions: state.walletTransactions.filter((t) => t.walletId === w.id).length,
              };
            }
            return result;
          }),
      create: async ({ data }) => {
        const w = { id: data.id || `wal_${data.userId}`, balance: 0, pending: 0, ...data };
        state.wallets.set(w.userId, w);
        return { ...w, transactions: [] };
      },
    },
    walletTransaction: {
      findMany: async ({ where, include, take } = {}) => {
        let rows = state.walletTransactions
          .filter((t) => matchesWhere(t, where))
          .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
        if (take) rows = rows.slice(0, take);
        return rows.map((t) => {
          const out = { ...t };
          if (include?.wallet) {
            const w = Array.from(state.wallets.values()).find((x) => x.id === t.walletId) || null;
            out.wallet = w
              ? {
                  ...w,
                  ...(include.wallet.include?.user
                    ? { user: state.profiles.get(w.userId) || null }
                    : {}),
                }
              : null;
          }
          return out;
        });
      },
    },
    logisticsExpense: {
      findMany: async ({ where } = {}) =>
        state.logisticsExpenses.filter((e) => matchesWhere(e, where)).map((e) => ({ ...e })),
    },
    storeSpfClaim: {
      findMany: async ({ where } = {}) =>
        state.storeSpfClaims.filter((c) => matchesWhere(c, where)).map((c) => ({ ...c })),
    },
    adminAuditLog: {
      create: async ({ data }) => {
        const row = { id: `alog_${state.adminAuditLogs.length + 1}`, createdAt: new Date(), ...data };
        state.adminAuditLogs.push(row);
        return row;
      },
    },
    platformSettingsConfig: {
      findUnique: async ({ where }) => {
        const row = state.platformSettings.get(where.id);
        return row ? { ...row } : null;
      },
      upsert: async ({ where, update, create }) => {
        const existing = state.platformSettings.get(where.id);
        if (existing) {
          Object.assign(existing, update, { updatedAt: new Date() });
          return { ...existing };
        }
        const row = {
          id: where.id || 'default',
          commissionRate: 0,
          minPayoutThreshold: 500,
          freeShippingThreshold: 499,
          shippingFee: 49,
          codEnabled: true,
          maintenanceMode: false,
          supportEmail: 'support@mshoppy.in',
          supportPhone: '1800-890-1234',
          updatedBy: 'Super Admin',
          createdAt: new Date(),
          updatedAt: new Date(),
          ...create,
        };
        state.platformSettings.set(row.id, row);
        return { ...row };
      },
    },
  };

  return { state, mockPrisma };
}

async function withMockFinanceApp(fn) {
  const prevJwt = process.env.JWT_SECRET;
  process.env.JWT_SECRET = TEST_JWT_SECRET;
  clearConfigCache();

  const { state, mockPrisma } = createFinanceMockEnv();
  const keys = Object.keys(mockPrisma);
  const saved = {};
  for (const key of keys) {
    saved[key] = prisma[key];
    prisma[key] = mockPrisma[key];
  }

  const app = express();
  app.use(express.json());
  app.use('/api/v1/admin-finance', adminFinanceRoutes);
  app.use('/api/v1/admin-settings', adminSettingsRoutes);

  const tokenFor = (uid, role) =>
    signServerToken({ uid, role }, { jwtSecret: TEST_JWT_SECRET, expiresInSeconds: 3600 });

  function request(method, reqPath, { token, headers = {}, body } = {}) {
    return new Promise((resolve, reject) => {
      const normalizedHeaders = { host: 'localhost' };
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

      const res = new http.ServerResponse(req);
      const chunks = [];
      res.write = (chunk) => {
        if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
        return true;
      };
      res.end = (chunk) => {
        if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
        res.finished = true;
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try {
          json = text ? JSON.parse(text) : null;
        } catch {
          json = text;
        }
        resolve({ status: res.statusCode, body: json });
        return res;
      };

      const emitter = new EventEmitter();
      res.on = emitter.on.bind(emitter);
      res.once = emitter.once.bind(emitter);
      res.emit = emitter.emit.bind(emitter);

      app.handle(req, res, (err) => {
        if (err) return reject(err);
        if (!res.finished) {
          res.statusCode = 404;
          res.end(JSON.stringify({ success: false, error: 'Not Found' }));
        }
      });

      process.nextTick(() => {
        if (payload) req.push(payload);
        req.push(null);
      });
    });
  }

  try {
    await fn({ state, mockPrisma, request, tokenFor });
  } finally {
    clearConfigCache();
    for (const key of keys) {
      prisma[key] = saved[key];
    }
    if (prevJwt === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevJwt;
  }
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

test('Track D1: platformSettingsConfig.json defaults commissionRate to 0 and adminSettings enforces strict validation', async () => {
  const jsonConfig = JSON.parse(fs.readFileSync(PLATFORM_SETTINGS_JSON_PATH, 'utf8'));
  assert.equal(jsonConfig.commissionRate, 0, 'platformSettingsConfig.json must default commissionRate to 0');

  await withMockFinanceApp(async ({ request, tokenFor }) => {
    const adminToken = tokenFor('admin_1', 'ADMIN');
    const custToken = tokenFor('cust_1', 'CUSTOMER');

    // Auth guard checks
    assert.equal((await request('GET', '/admin-settings')).status, 401);
    assert.equal((await request('GET', '/admin-settings', { token: custToken })).status, 403);

    // Default commissionRate is 0
    const initialSettings = await getDirectSettings();
    assert.equal(initialSettings.commissionRate, 0);

    const getRes = await request('GET', '/admin-settings', { token: adminToken });
    assert.equal(getRes.status, 200);
    assert.equal(getRes.body.data.commissionRate, 0);

    // Reject invalid commission rates cleanly with 400
    const invalidInputs = [-1, -0.01, 100.5, 101, true, false, '', '   ', null, 'abc', NaN, []];
    for (const badVal of invalidInputs) {
      const badRes = await request('PUT', '/admin-settings', {
        token: adminToken,
        body: { commissionRate: badVal },
      });
      assert.equal(badRes.status, 400, `Expected 400 for commissionRate=${JSON.stringify(badVal)}`);
    }

    // Updating unrelated settings preserves 0% commission
    const shipRes = await request('PUT', '/admin-settings', {
      token: adminToken,
      body: { shippingFee: 59 },
    });
    assert.equal(shipRes.status, 200);
    assert.equal(shipRes.body.data.commissionRate, 0);
    assert.equal(shipRes.body.data.shippingFee, 59);
  });
});

test('Track D1: empty DB getFinanceOverview returns 0 across all metrics with NO synthetic +1250 offset', async () => {
  await withMockFinanceApp(async ({ request, tokenFor }) => {
    const adminToken = tokenFor('admin_1', 'ADMIN');
    const custToken = tokenFor('cust_1', 'CUSTOMER');

    assert.equal((await request('GET', '/admin-finance')).status, 401);
    assert.equal((await request('GET', '/admin-finance', { token: custToken })).status, 403);

    const res = await request('GET', '/admin-finance', { token: adminToken });
    assert.equal(res.status, 200);
    assert.equal(res.body.success, true);

    const { stats } = res.body;
    assert.equal(stats.grossMarketplaceVolume, 0);
    assert.equal(stats.grossVolume, 0);
    assert.equal(stats.gmv, 0);
    assert.equal(stats.activeCommissionRate, 0);
    assert.equal(stats.platformCommissions, 0);
    assert.equal(stats.tdsWithheld, 0);
    assert.equal(stats.shippingRevenue, 0);
    assert.equal(stats.dropshipperFees, 0);
    assert.equal(stats.platformFees, 0);
    assert.equal(stats.logisticsFreightExpense, 0);
    assert.equal(stats.supplierEscrowHeld, 0);
    assert.equal(stats.supplierSettledNetPayable, 0);
    assert.equal(stats.netPlatformCashflow, 0);
    assert.equal(stats.netRevenue, 0);
  });
});

test('Track D1: populated DB reconciles Admin Finance 0% commission, 1% TDS u/s 194O, shipping, dropshipper fees, freight & Supplier settlements to exact paise', async () => {
  await withMockFinanceApp(async ({ state, request, tokenFor }) => {
    const adminToken = tokenFor('admin_1', 'ADMIN');

    // Products across 2 suppliers
    state.products.set('prod_s1_a', { id: 'prod_s1_a', title: 'Banarasi Saree', price: 1000, supplierId: 'sup_1' });
    state.products.set('prod_s1_b', { id: 'prod_s1_b', title: 'Kurti Set', price: 499.5, supplierId: 'sup_1' });
    state.products.set('prod_s2_a', { id: 'prod_s2_a', title: 'Leather Wallet', price: 850, supplierId: 'sup_2' });
    state.products.set('prod_s2_b', { id: 'prod_s2_b', title: 'Jute Tote', price: 700, supplierId: 'sup_2' });

    // Wallets
    state.wallets.set('sup_1', { id: 'wal_sup_1', userId: 'sup_1', balance: 2224.5, pending: 0 });
    state.wallets.set('sup_2', { id: 'wal_sup_2', userId: 'sup_2', balance: 693, pending: 0 });
    state.wallets.set('drop_1', { id: 'wal_drop_1', userId: 'drop_1', balance: 400, pending: 0 });

    // Order 1: COD DELIVERED, shippingFee 49, sup_1 item 1000 * 2 = 2000 (TDS 20, net 1980)
    state.orders.push({
      id: 'ord_cod_deliv',
      userId: 'cust_1',
      totalAmount: 2049,
      shippingAddress: { fullName: 'Cust 1', shippingFee: 49 },
      paymentMethod: 'COD',
      paymentStatus: 'PENDING',
      orderStatus: 'DELIVERED',
      isDeleted: false,
      createdAt: new Date('2026-11-01T10:00:00Z'),
    });
    state.orderItems.push({
      id: 'oi_1',
      orderId: 'ord_cod_deliv',
      productId: 'prod_s1_a',
      quantity: 2,
      price: 1000,
      itemStatus: 'DELIVERED',
    });

    // Order 2: Razorpay PAID, shippingFee 0:
    // - sup_1 item 499.50 * 1 DELIVERED (TDS 5.00, net 494.50)
    // - sup_2 item 850 * 1 SHIPPED escrow (TDS 8.50, escrow net 841.50)
    state.orders.push({
      id: 'ord_rzp_mixed',
      userId: 'cust_1',
      totalAmount: 1349.5,
      shippingAddress: { fullName: 'Cust 1', shippingFee: 0 },
      paymentMethod: 'UPI',
      paymentStatus: 'PAID',
      orderStatus: 'SHIPPED',
      isDeleted: false,
      createdAt: new Date('2026-11-02T10:00:00Z'),
    });
    state.orderItems.push(
      {
        id: 'oi_2',
        orderId: 'ord_rzp_mixed',
        productId: 'prod_s1_b',
        quantity: 1,
        price: 499.5,
        itemStatus: 'DELIVERED',
      },
      {
        id: 'oi_3',
        orderId: 'ord_rzp_mixed',
        productId: 'prod_s2_a',
        quantity: 1,
        price: 850,
        itemStatus: 'SHIPPED',
      }
    );

    // Order 3: COD SHIPPED un-delivered escrow, shippingFee 49, sup_1 item 1500 * 1 (TDS 15, escrow net 1485)
    state.orders.push({
      id: 'ord_cod_escrow',
      userId: 'cust_1',
      totalAmount: 1549,
      shippingAddress: { fullName: 'Cust 1', shippingFee: 49 },
      paymentMethod: 'COD',
      paymentStatus: 'PENDING',
      orderStatus: 'SHIPPED',
      isDeleted: false,
      createdAt: new Date('2026-11-03T10:00:00Z'),
    });
    state.orderItems.push({
      id: 'oi_4',
      orderId: 'ord_cod_escrow',
      productId: 'prod_s1_a',
      quantity: 1,
      price: 1500,
      itemStatus: 'SHIPPED',
    });

    // Order 4: Dropshipper DELIVERED order, totalAmount 1200, shippingFee 60, handlingFee 25, serviceFee 15
    // sup_2 item 700 * 1 DELIVERED (TDS 7, net 693)
    state.orders.push({
      id: 'ord_drop_deliv',
      userId: 'drop_1',
      totalAmount: 1200,
      shippingAddress: {
        fullName: 'End Customer',
        whiteLabelStoreName: 'Aura Boutique',
        shippingFee: 60,
        handlingFee: 25,
        serviceFee: 15,
      },
      paymentMethod: 'UPI',
      paymentStatus: 'PAID',
      orderStatus: 'DELIVERED',
      isDeleted: false,
      createdAt: new Date('2026-11-04T10:00:00Z'),
    });
    state.orderItems.push({
      id: 'oi_5',
      orderId: 'ord_drop_deliv',
      productId: 'prod_s2_b',
      quantity: 1,
      price: 700,
      itemStatus: 'DELIVERED',
    });

    // Order 5: CANCELLED order -> MUST be completely excluded from GMV, shipping, TDS, escrow, settled
    state.orders.push({
      id: 'ord_cancelled',
      userId: 'cust_1',
      totalAmount: 5000,
      shippingAddress: { fullName: 'Cancelled Buyer', shippingFee: 99 },
      paymentMethod: 'COD',
      paymentStatus: 'PENDING',
      orderStatus: 'CANCELLED',
      isDeleted: false,
      createdAt: new Date('2026-11-05T10:00:00Z'),
    });
    state.orderItems.push({
      id: 'oi_6',
      orderId: 'ord_cancelled',
      productId: 'prod_s1_a',
      quantity: 1,
      price: 5000,
      itemStatus: 'CANCELLED',
    });

    // Approved SPF claim + matching WalletTransaction for sup_1 (150), plus REJECTED claim (500, ignored)
    state.storeSpfClaims.push(
      {
        id: 'spf_approved_1',
        storeId: 'sup_1',
        orderId: 'ord_cod_deliv',
        claimAmount: 150,
        status: 'APPROVED',
      },
      {
        id: 'spf_rejected_1',
        storeId: 'sup_1',
        orderId: 'ord_cancelled',
        claimAmount: 500,
        status: 'REJECTED',
      }
    );
    state.walletTransactions.push(
      {
        id: 'wtx_spf_1',
        walletId: 'wal_sup_1',
        orderId: 'ord_cod_deliv',
        amount: 150,
        type: 'credit',
        description: 'SPF Protection Compensation Credited (UTR: UTR-SPF-1)',
        createdAt: new Date('2026-11-05T12:00:00Z'),
      },
      // Supplier 1 payout withdrawal of 400
      {
        id: 'wtx_payout_1',
        walletId: 'wal_sup_1',
        amount: 400,
        type: 'debit',
        description: 'Withdrawal PAID (UTR: UTR123456) | Dest: SBI',
        createdAt: new Date('2026-11-06T12:00:00Z'),
      }
    );

    // LogisticsExpense: one actual (52), one estimated-only (45) -> total 97
    state.logisticsExpenses.push(
      {
        id: 'exp_1',
        shipmentId: 'shp_1',
        partnerId: 'part_1',
        expenseType: 'FORWARD_FREIGHT',
        estimatedAmount: 55,
        actualBilledAmount: 52,
      },
      {
        id: 'exp_2',
        shipmentId: 'shp_2',
        partnerId: 'part_1',
        expenseType: 'FORWARD_FREIGHT',
        estimatedAmount: 45,
        actualBilledAmount: null,
      }
    );

    // 1. Fetch Admin Finance Overview
    const adminRes = await request('GET', '/admin-finance', { token: adminToken });
    assert.equal(adminRes.status, 200);
    const { stats } = adminRes.body;

    // 2. Compute supplier financials directly using exported computeSupplierFinancials & getSupplierSettlements
    assert.equal(
      typeof supplierController.computeSupplierFinancials,
      'function',
      'supplier.controller.js must export computeSupplierFinancials for shared parity'
    );
    const sup1Fin = await supplierController.computeSupplierFinancials(prisma, 'sup_1');
    const sup2Fin = await supplierController.computeSupplierFinancials(prisma, 'sup_2');

    const sup1Res = createMockRes();
    await supplierController.getSupplierSettlements(
      { supplierId: 'sup_1', user: { id: 'sup_1', role: 'SUPPLIER' } },
      sup1Res,
      (err) => {
        throw err;
      }
    );
    assert.equal(sup1Res.statusCode, 200);

    // Verify Supplier 1 settlement numbers
    assert.equal(sup1Fin.settledAmount, 2474.5); // 1980 + 494.50
    assert.equal(sup1Fin.escrowBalance, 1485); // 1500 - 15
    assert.equal(sup1Fin.tdsWithheld, 25); // 20 + 5
    assert.equal(sup1Fin.commissionDeducted, 0);
    assert.equal(sup1Fin.totalSpfCredited, 150);
    assert.equal(sup1Fin.totalWithdrawn, 400);
    assert.equal(sup1Fin.availableWithdrawable, 2224.5); // 2474.50 + 150 - 400

    assert.equal(sup1Res.body.data.commissionRate, '0%');
    assert.equal(sup1Res.body.data.commissionDeducted, 0);
    assert.equal(sup1Res.body.data.tdsRate, '1%');
    assert.equal(sup1Res.body.data.tdsWithheld, 25);
    assert.equal(sup1Res.body.data.lifetimeSettled, 2474.5);
    assert.equal(sup1Res.body.data.escrowBalance, 1485);
    assert.equal(sup1Res.body.data.availableWithdrawable, 2224.5);

    // Verify Supplier 2 numbers
    assert.equal(sup2Fin.settledAmount, 693); // 700 - 7
    assert.equal(sup2Fin.escrowBalance, 841.5); // 850 - 8.50
    assert.equal(sup2Fin.tdsWithheld, 7);
    assert.equal(sup2Fin.availableWithdrawable, 693);

    // Verify Admin Finance exact calculations & 1:1 paise parity with computeSupplierFinancials
    const expectedGmv = 2049 + 1349.5 + 1549 + 1200; // 6147.5
    assert.equal(stats.grossMarketplaceVolume, expectedGmv);
    assert.equal(stats.grossVolume, expectedGmv);
    assert.equal(stats.gmv, expectedGmv);
    assert.equal(stats.activeCommissionRate, 0);
    assert.equal(stats.platformCommissions, 0);
    assert.equal(stats.shippingRevenue, 158); // 49 + 0 + 49 + 60
    assert.equal(stats.dropshipperFees, 40); // 25 + 15
    assert.equal(stats.platformFees, 40);
    assert.equal(stats.logisticsFreightExpense, 97); // 52 + 45
    assert.equal(stats.netPlatformCashflow, 101); // 0 + 158 + 40 - 97
    assert.equal(stats.netRevenue, 101);

    // Exact paise reconciliation between Admin Finance & Supplier Settlements
    assert.equal(stats.tdsWithheld, Number((sup1Fin.tdsWithheld + sup2Fin.tdsWithheld).toFixed(2)));
    assert.equal(stats.tdsWithheld, 32);
    assert.equal(
      stats.supplierEscrowHeld,
      Number((sup1Fin.escrowBalance + sup2Fin.escrowBalance).toFixed(2))
    );
    assert.equal(stats.supplierEscrowHeld, 2326.5);
    assert.equal(
      stats.supplierSettledNetPayable,
      Number((sup1Fin.availableWithdrawable + sup2Fin.availableWithdrawable).toFixed(2))
    );
    assert.equal(stats.supplierSettledNetPayable, 2917.5);

    // Verify explicit non-zero commission configuration uses percentage / 100 (NOT * rate) and stays in sync
    const updCommRes = await request('PUT', '/admin-settings', {
      token: adminToken,
      body: { commissionRate: 5 },
    });
    assert.equal(updCommRes.status, 200);

    const overview5Pct = createMockRes();
    await getFinanceOverview({ query: {} }, overview5Pct);
    assert.equal(overview5Pct.statusCode, 200);
    const sup1Fin5Pct = await supplierController.computeSupplierFinancials(prisma, 'sup_1');
    const sup2Fin5Pct = await supplierController.computeSupplierFinancials(prisma, 'sup_2');
    assert.equal(overview5Pct.body.stats.activeCommissionRate, 5);
    assert.equal(
      overview5Pct.body.stats.platformCommissions,
      Number((sup1Fin5Pct.commissionDeducted + sup2Fin5Pct.commissionDeducted).toFixed(2))
    );
    assert.equal(
      overview5Pct.body.stats.netPlatformCashflow,
      Number((overview5Pct.body.stats.platformCommissions + 158 + 40 - 97).toFixed(2))
    );
    assert.equal(
      overview5Pct.body.stats.supplierSettledNetPayable,
      Number((sup1Fin5Pct.availableWithdrawable + sup2Fin5Pct.availableWithdrawable).toFixed(2))
    );
    assert.equal(
      overview5Pct.body.stats.supplierEscrowHeld,
      Number((sup1Fin5Pct.escrowBalance + sup2Fin5Pct.escrowBalance).toFixed(2))
    );
  });
});

test('Fix Round 1: parent Order.orderStatus overrides default itemStatus, stringified shippingAddress, rejected withdrawal reversals & 1:1 commission reconciliation', async () => {
  await withMockFinanceApp(async ({ state, request, tokenFor }) => {
    const adminToken = tokenFor('admin_1', 'ADMIN');

    state.products.set('prod_s1', { id: 'prod_s1', title: 'Silk Saree', price: 1000, supplierId: 'sup_1' });
    state.products.set('prod_s2', { id: 'prod_s2', title: 'Cotton Kurta', price: 500, supplierId: 'sup_2' });

    state.wallets.set('sup_1', { id: 'wal_sup_1', userId: 'sup_1', balance: 790, pending: 0 });
    state.wallets.set('sup_2', { id: 'wal_sup_2', userId: 'sup_2', balance: 495, pending: 0 });

    // Order A: parent REFUNDED while itemStatus still DELIVERED -> MUST be excluded
    state.orders.push({
      id: 'ord_parent_refunded',
      userId: 'cust_1',
      totalAmount: 1049,
      shippingAddress: { shippingFee: 49 },
      orderStatus: 'REFUNDED',
      isDeleted: false,
      createdAt: new Date('2026-11-10T10:00:00Z'),
    });
    state.orderItems.push({
      id: 'oi_refunded',
      orderId: 'ord_parent_refunded',
      productId: 'prod_s1',
      quantity: 1,
      price: 1000,
      itemStatus: 'DELIVERED',
    });

    // Order B: parent RETURNED while itemStatus still ORDERED -> MUST be excluded
    state.orders.push({
      id: 'ord_parent_returned',
      userId: 'cust_1',
      totalAmount: 800,
      shippingAddress: { shippingFee: 0 },
      orderStatus: 'RETURNED',
      isDeleted: false,
      createdAt: new Date('2026-11-11T10:00:00Z'),
    });
    state.orderItems.push({
      id: 'oi_returned',
      orderId: 'ord_parent_returned',
      productId: 'prod_s1',
      quantity: 1,
      price: 800,
      itemStatus: 'ORDERED',
    });

    // Order C: parent CANCELLED while itemStatus still ORDERED -> MUST be excluded
    state.orders.push({
      id: 'ord_parent_cancelled',
      userId: 'cust_1',
      totalAmount: 600,
      shippingAddress: { shippingFee: 0 },
      orderStatus: 'CANCELLED',
      isDeleted: false,
      createdAt: new Date('2026-11-12T10:00:00Z'),
    });
    state.orderItems.push({
      id: 'oi_cancelled_ord',
      orderId: 'ord_parent_cancelled',
      productId: 'prod_s2',
      quantity: 1,
      price: 600,
      itemStatus: 'ORDERED',
    });

    // Order D: parent DELIVERED while itemStatus still ORDERED + stringified shippingAddress -> settles cleanly
    state.orders.push({
      id: 'ord_parent_delivered',
      userId: 'cust_1',
      totalAmount: 1049,
      shippingAddress: JSON.stringify({ fullName: 'Cust 1', shippingFee: 49 }),
      orderStatus: 'DELIVERED',
      isDeleted: false,
      createdAt: new Date('2026-11-13T10:00:00Z'),
    });
    state.orderItems.push({
      id: 'oi_parent_deliv',
      orderId: 'ord_parent_delivered',
      productId: 'prod_s1',
      quantity: 1,
      price: 1000,
      itemStatus: 'ORDERED',
    });

    // Order E: sup_2 DELIVERED 500 -> TDS 5, net 495
    state.orders.push({
      id: 'ord_s2_deliv',
      userId: 'cust_1',
      totalAmount: 500,
      shippingAddress: { shippingFee: 0 },
      orderStatus: 'DELIVERED',
      isDeleted: false,
      createdAt: new Date('2026-11-14T10:00:00Z'),
    });
    state.orderItems.push({
      id: 'oi_s2_deliv',
      orderId: 'ord_s2_deliv',
      productId: 'prod_s2',
      quantity: 1,
      price: 500,
      itemStatus: 'DELIVERED',
    });

    // Wallet transactions:
    // sup_1: 200 PAID debit + 300 REJECTED debit + 300 reversed refund -> net withdrawn = 200
    // sup_2: 100 debit + 100 reversed -> net withdrawn = 0
    state.walletTransactions.push(
      {
        id: 'wtx_s1_paid',
        walletId: 'wal_sup_1',
        amount: 200,
        type: 'debit',
        description: 'Withdrawal PAID (UTR: UTR999)',
        createdAt: new Date('2026-11-15T10:00:00Z'),
      },
      {
        id: 'wtx_s1_rej',
        walletId: 'wal_sup_1',
        amount: 300,
        type: 'debit',
        description: 'Withdrawal REJECTED: Invalid IFSC | Original: Payout Request',
        createdAt: new Date('2026-11-15T11:00:00Z'),
      },
      {
        id: 'wtx_s1_rev',
        walletId: 'wal_sup_1',
        amount: 300,
        type: 'reversed',
        description: 'Refund for Rejected Withdrawal: Invalid IFSC (Ref: wtx_s1_r)',
        createdAt: new Date('2026-11-15T12:00:00Z'),
      },
      {
        id: 'wtx_s2_deb',
        walletId: 'wal_sup_2',
        amount: 100,
        type: 'debit',
        description: 'Payout Request to HDFC | Status: PENDING',
        createdAt: new Date('2026-11-15T10:00:00Z'),
      },
      {
        id: 'wtx_s2_rev',
        walletId: 'wal_sup_2',
        amount: 100,
        type: 'reversed',
        description: 'Refund for Rejected Withdrawal',
        createdAt: new Date('2026-11-15T11:00:00Z'),
      }
    );

    const sup1Fin = await supplierController.computeSupplierFinancials(prisma, 'sup_1');
    const sup2Fin = await supplierController.computeSupplierFinancials(prisma, 'sup_2');

    assert.equal(sup1Fin.settledAmount, 990);
    assert.equal(sup1Fin.escrowBalance, 0);
    assert.equal(sup1Fin.tdsWithheld, 10);
    assert.equal(sup1Fin.totalWithdrawn, 200);
    assert.equal(sup1Fin.availableWithdrawable, 790);

    assert.equal(sup2Fin.settledAmount, 495);
    assert.equal(sup2Fin.escrowBalance, 0);
    assert.equal(sup2Fin.tdsWithheld, 5);
    assert.equal(sup2Fin.totalWithdrawn, 0);
    assert.equal(sup2Fin.availableWithdrawable, 495);

    const sup1SettlementRes = createMockRes();
    await supplierController.getSupplierSettlements(
      { supplierId: 'sup_1', user: { id: 'sup_1', role: 'SUPPLIER' } },
      sup1SettlementRes,
      (err) => {
        throw err;
      }
    );
    assert.equal(sup1SettlementRes.statusCode, 200);
    assert.equal(sup1SettlementRes.body.data.totalOrders, 1);
    assert.equal(sup1SettlementRes.body.data.lifetimeSettled, 990);
    assert.equal(sup1SettlementRes.body.data.escrowBalance, 0);
    assert.equal(sup1SettlementRes.body.data.availableWithdrawable, 790);
    const batchRow = sup1SettlementRes.body.data.settlements.find((s) => s.type === 'AUTOMATED_BATCH');
    assert.ok(batchRow);
    assert.equal(batchRow.grossAmount, 1000);
    assert.equal(batchRow.tdsAmount, 10);

    const adminRes = await request('GET', '/admin-finance', { token: adminToken });
    assert.equal(adminRes.status, 200);
    assert.equal(adminRes.body.stats.grossMarketplaceVolume, 1549); // 1049 + 500
    assert.equal(adminRes.body.stats.shippingRevenue, 49);
    assert.equal(adminRes.body.stats.platformCommissions, 0);
    assert.equal(adminRes.body.stats.tdsWithheld, 15);
    assert.equal(adminRes.body.stats.supplierEscrowHeld, 0);
    assert.equal(adminRes.body.stats.supplierSettledNetPayable, 1285); // 790 + 495

    // Verify commissionRate: 5 reconciles platformCommissions 1:1 with settled supplierCommissionDeducted (50 + 25 = 75)
    const updRes = await request('PUT', '/admin-settings', {
      token: adminToken,
      body: { commissionRate: 5 },
    });
    assert.equal(updRes.status, 200);

    const admin5Res = await request('GET', '/admin-finance', { token: adminToken });
    assert.equal(admin5Res.status, 200);
    assert.equal(admin5Res.body.stats.activeCommissionRate, 5);
    assert.equal(admin5Res.body.stats.platformCommissions, 75);
    assert.equal(admin5Res.body.stats.netPlatformCashflow, 124); // 75 + 49 + 0 - 0
  });
});
