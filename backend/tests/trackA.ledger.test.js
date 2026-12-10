import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { Duplex } from 'node:stream';
import express from 'express';

import prisma from '../src/config/prisma.js';
import transporter from '../src/config/emailTransporter.js';
import redisClient from '../src/config/redisClient.js';
import * as orderController from '../src/controllers/order.controller.js';
import * as walletController from '../src/controllers/wallet.controller.js';
import * as dropshipperSettlementController from '../src/controllers/dropshipper/dropshipperSettlement.controller.js';
import * as dropshipperWebhookController from '../src/controllers/dropshipper/dropshipperWebhook.controller.js';
import * as supplierController from '../src/controllers/supplier/supplier.controller.js';
import dropshipperRoutes from '../src/routes/dropshipper/dropshipper.routes.js';
import { notFoundHandler, errorHandler } from '../src/middlewares/errorHandler.js';
import { signServerToken } from '../src/utils/tokenVerifier.util.js';

const TEST_JWT_SECRET = 'track-a4-financial-ledger-secret-32c!';

test.after(async () => {
  try {
    if (redisClient?.isOpen) {
      await redisClient.quit();
    } else if (redisClient?.destroy) {
      redisClient.destroy();
    }
  } catch {
    // ignore offline redis cleanup errors
  }
});

function createMockRes() {
  const res = {
    statusCode: 200,
    body: null,
    headers: {},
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

function matchesFieldFilter(value, filter) {
  if (filter === undefined) return true;
  if (filter && typeof filter === 'object' && !Array.isArray(filter) && !(filter instanceof Date)) {
    if (Array.isArray(filter.in)) return filter.in.includes(value);
    if (Array.isArray(filter.notIn)) return !filter.notIn.includes(value);
    if (filter.not !== undefined) return value !== filter.not;
    if ('gt' in filter) {
      const a = value instanceof Date ? value.getTime() : Number(new Date(value));
      const b = filter.gt instanceof Date ? filter.gt.getTime() : Number(new Date(filter.gt));
      return a > b;
    }
    if ('gte' in filter) {
      if (filter.gte instanceof Date || value instanceof Date) {
        return new Date(value).getTime() >= new Date(filter.gte).getTime();
      }
      return Number(value) >= Number(filter.gte);
    }
    if ('lt' in filter) return Number(value) < Number(filter.lt);
    if (filter.equals !== undefined) {
      if (filter.mode === 'insensitive') {
        return String(value || '').toLowerCase() === String(filter.equals || '').toLowerCase();
      }
      return value === filter.equals;
    }
    if (filter.startsWith !== undefined) {
      const a = String(value || '');
      const b = String(filter.startsWith || '');
      return filter.mode === 'insensitive'
        ? a.toLowerCase().startsWith(b.toLowerCase())
        : a.startsWith(b);
    }
    if (filter.contains !== undefined) {
      const a = String(value || '');
      const b = String(filter.contains || '');
      return filter.mode === 'insensitive'
        ? a.toLowerCase().includes(b.toLowerCase())
        : a.includes(b);
    }
  }
  return value === filter;
}

function matchesWhere(row, where = {}) {
  if (!where || typeof where !== 'object') return true;
  for (const [key, val] of Object.entries(where)) {
    if (key === 'OR' && Array.isArray(val)) {
      if (!val.some((sub) => matchesWhere(row, sub))) return false;
      continue;
    }
    if (key === 'AND' && Array.isArray(val)) {
      if (!val.every((sub) => matchesWhere(row, sub))) return false;
      continue;
    }
    if (key === 'product' && val && typeof val === 'object') {
      if (!row.product || !matchesWhere(row.product, val)) return false;
      continue;
    }
    if (!matchesFieldFilter(row?.[key], val)) return false;
  }
  return true;
}

function applyNumericOps(target, data, fields) {
  for (const field of fields) {
    if (data[field] === undefined) continue;
    const op = data[field];
    if (typeof op === 'number') {
      target[field] = op;
    } else if (op && typeof op === 'object') {
      if (op.increment !== undefined) target[field] = Number(target[field] || 0) + Number(op.increment);
      else if (op.decrement !== undefined) target[field] = Number(target[field] || 0) - Number(op.decrement);
    }
  }
}

async function withMockLedgerEnv(fn) {
  const prevJwtSecret = process.env.JWT_SECRET;
  const prevWebhookSecret = process.env.DROPSHIPPER_WEBHOOK_SECRET;
  process.env.JWT_SECRET = TEST_JWT_SECRET;
  delete process.env.DROPSHIPPER_WEBHOOK_SECRET;

  const savedPrisma = {
    profile: prisma.profile,
    product: prisma.product,
    order: prisma.order,
    orderItem: prisma.orderItem,
    cartItem: prisma.cartItem,
    coupon: prisma.coupon,
    wallet: prisma.wallet,
    walletTransaction: prisma.walletTransaction,
    referral: prisma.referral,
    notification: prisma.notification,
    deliveryTask: prisma.deliveryTask,
    logisticsShipment: prisma.logisticsShipment,
    codOtpVerification: prisma.codOtpVerification,
    storeIntegration: prisma.storeIntegration,
    supportTicket: prisma.supportTicket,
    platformSettingsConfig: prisma.platformSettingsConfig,
    storeAuditLog: prisma.storeAuditLog,
    $transaction: prisma.$transaction,
    $executeRawUnsafe: prisma.$executeRawUnsafe,
    $queryRawUnsafe: prisma.$queryRawUnsafe,
  };
  const savedSendMail = transporter.sendMail;

  const state = {
    profiles: new Map([
      [
        'buyer_1',
        {
          id: 'buyer_1',
          email: 'buyer1@example.com',
          phone: '9111111111',
          fullName: 'Buyer One',
          storeName: 'MSHOPPY1111',
          role: 'CUSTOMER',
          isActive: true,
          isDeleted: false,
        },
      ],
      [
        'buyer_2',
        {
          id: 'buyer_2',
          email: 'buyer2@example.com',
          phone: '9222222222',
          fullName: 'Buyer Two',
          storeName: 'MSHOPPY2222',
          role: 'CUSTOMER',
          isActive: true,
          isDeleted: false,
        },
      ],
      [
        'buyer_3',
        {
          id: 'buyer_3',
          email: 'buyer3@example.com',
          phone: '9333333333',
          fullName: 'Buyer Three',
          storeName: 'MSHOPPY3333',
          role: 'CUSTOMER',
          isActive: true,
          isDeleted: false,
        },
      ],
      [
        'aff_1',
        {
          id: 'aff_1',
          email: 'aff1@example.com',
          phone: '9444444444',
          fullName: 'Affiliate Partner',
          storeName: 'MSHOPPY4444',
          role: 'RESELLER',
          isActive: true,
          isDeleted: false,
          bankDetails: { bankName: 'HDFC', accountNumber: '123456789012', ifscCode: 'HDFC0000123' },
        },
      ],
      [
        'drop_a',
        {
          id: 'drop_a',
          email: 'dropa@store.com',
          phone: '9555555555',
          fullName: 'Dropshipper Alpha',
          storeName: 'Alpha Store',
          role: 'DROPSHIPPER',
          isActive: true,
          isDeleted: false,
          bankDetails: {
            bankName: 'ICICI Bank',
            accountNumber: '112233445566',
            ifscCode: 'ICIC0000123',
            accountHolderName: 'Dropshipper Alpha',
          },
        },
      ],
      [
        'drop_b',
        {
          id: 'drop_b',
          email: 'dropb@store.com',
          phone: '9666666666',
          fullName: 'Dropshipper Beta',
          storeName: 'Beta Store',
          role: 'DROPSHIPPER',
          isActive: true,
          isDeleted: false,
          bankDetails: {
            bankName: 'SBI',
            accountNumber: '998877665544',
            ifscCode: 'SBIN0000456',
          },
        },
      ],
      [
        'sup_a',
        {
          id: 'sup_a',
          email: 'supa@factory.com',
          phone: '9777777777',
          fullName: 'Supplier Alpha',
          storeName: 'Alpha Textiles',
          role: 'SUPPLIER',
          isActive: true,
          isDeleted: false,
          bankDetails: {
            bankName: 'Axis Bank',
            accountNumber: '554433221100',
            ifsc: 'UTIB0000123',
            beneficiaryName: 'Alpha Textiles Pvt Ltd',
          },
        },
      ],
      [
        'admin_1',
        {
          id: 'admin_1',
          email: 'admin@mshoppy.in',
          phone: '9999999999',
          fullName: 'Admin',
          role: 'ADMIN',
          isActive: true,
          isDeleted: false,
        },
      ],
    ]),
    products: new Map([
      [
        'prod_1',
        {
          id: 'prod_1',
          title: 'Silk Kurti',
          price: 500,
          stock: 100,
          supplierId: 'sup_a',
          images: ['https://cdn.example.com/kurti.jpg'],
          isActive: true,
          isDeleted: false,
        },
      ],
      [
        'prod_2',
        {
          id: 'prod_2',
          title: 'Cotton Saree',
          price: 1000,
          stock: 100,
          supplierId: 'sup_a',
          images: ['https://cdn.example.com/saree.jpg'],
          isActive: true,
          isDeleted: false,
        },
      ],
    ]),
    orders: new Map(),
    orderItems: [],
    wallets: new Map(),
    walletTransactions: [],
    referrals: [],
    notifications: [],
    codOtps: new Map(),
    storeIntegrations: new Map(),
    supportTickets: [],
  };

  function hydrateProfile(p) {
    if (!p) return null;
    const w = state.wallets.get(p.id) || null;
    const txns = w ? state.walletTransactions.filter((t) => t.walletId === w.id) : [];
    const tickets = state.supportTickets.filter((t) => t.userId === p.id);
    return {
      ...p,
      wallet: w ? { ...w, transactions: txns } : null,
      supportTickets: tickets,
    };
  }

  function hydrateOrder(o) {
    if (!o) return null;
    const items = state.orderItems
      .filter((it) => it.orderId === o.id)
      .map((it) => ({
        ...it,
        product: state.products.get(it.productId) || null,
        order: o,
      }));
    return {
      ...o,
      items,
      user: hydrateProfile(state.profiles.get(o.userId)),
      deliveryTask: null,
      logisticsShipments: [],
      returnRequest: null,
    };
  }

  function hydrateWallet(w) {
    if (!w) return null;
    return {
      ...w,
      transactions: state.walletTransactions.filter((t) => t.walletId === w.id),
      user: state.profiles.get(w.userId) || null,
    };
  }

  transporter.sendMail = async () => ({ messageId: 'mock_ledger_mail' });
  prisma.$executeRawUnsafe = async () => 1;
  prisma.$queryRawUnsafe = async () => [];

  prisma.profile = {
    findUnique: async ({ where }) => hydrateProfile(state.profiles.get(where.id) || null),
    findFirst: async ({ where }) => {
      for (const p of state.profiles.values()) {
        if (matchesWhere(p, where)) return hydrateProfile(p);
      }
      return null;
    },
    findMany: async ({ where, take } = {}) => {
      const list = Array.from(state.profiles.values())
        .filter((p) => matchesWhere(p, where))
        .map(hydrateProfile);
      return take ? list.slice(0, take) : list;
    },
    create: async ({ data }) => {
      const p = { isActive: true, isDeleted: false, ...data };
      state.profiles.set(p.id, p);
      return hydrateProfile(p);
    },
    update: async ({ where, data }) => {
      const p = state.profiles.get(where.id);
      if (!p) throw new Error('Profile not found');
      Object.assign(p, data);
      return hydrateProfile(p);
    },
    upsert: async ({ where, update, create }) => {
      const existing = state.profiles.get(where.id);
      if (existing) {
        Object.assign(existing, update);
        return hydrateProfile(existing);
      }
      return prisma.profile.create({ data: create });
    },
  };

  for (const product of state.products.values()) product.approvalStatus = 'APPROVED';
  state.products.get('prod_1').sku = 'TEST-SKU-1';
  prisma.logisticsShipment = {
    findMany: async ({ select } = {}) => select?.proofOfDelivery
      ? [{ status: 'DELIVERED', proofOfDelivery: { otpVerified: true } }]
      : [],
  };
  prisma.product = {
    findMany: async ({ where } = {}) =>
      Array.from(state.products.values()).filter((p) => matchesWhere(p, where)),
    findFirst: async ({ where } = {}) =>
      Array.from(state.products.values()).find((p) => matchesWhere(p, where)) || null,
    update: async ({ where, data }) => {
      const p = state.products.get(where.id);
      if (!p) throw new Error('Product not found');
      applyNumericOps(p, data, ['stock']);
      return p;
    },
    updateMany: async ({ where, data }) => {
      let count = 0;
      for (const p of state.products.values()) {
        if (matchesWhere(p, where)) {
          applyNumericOps(p, data, ['stock']);
          count += 1;
        }
      }
      return { count };
    },
  };

  prisma.order = {
    findMany: async ({ where } = {}) =>
      Array.from(state.orders.values())
        .filter((o) => matchesWhere({ ...o, returnRequest: null }, where))
        .map(hydrateOrder),
    findFirst: async ({ where } = {}) => {
      for (const o of state.orders.values()) {
        if (matchesWhere(o, where)) return hydrateOrder(o);
      }
      return null;
    },
    findUnique: async ({ where }) => hydrateOrder(where.externalOrderKey
      ? Array.from(state.orders.values()).find((order) => order.externalOrderKey === where.externalOrderKey)
      : state.orders.get(where.id)),

    create: async ({ data }) => {
      const id = data.id || crypto.randomUUID();
      const created = {
        id,
        userId: data.userId,
        externalOrderKey: data.externalOrderKey,
        totalAmount: data.totalAmount,
        shippingAddress: data.shippingAddress || {},
        paymentMethod: data.paymentMethod || 'COD',
        paymentStatus: data.paymentStatus || 'PENDING',
        orderStatus: data.orderStatus || 'ORDERED',
        isDeleted: false,
        isActive: true,
        createdAt: data.createdAt || new Date(),
        updatedAt: new Date(),
      };
      state.orders.set(id, created);
      const rawItems = data.items?.create
        ? Array.isArray(data.items.create)
          ? data.items.create
          : [data.items.create]
        : [];
      rawItems.forEach((it, idx) => {
        state.orderItems.push({
          id: it.id || `oi_${id}_${idx}`,
          orderId: id,
          itemStatus: it.itemStatus || created.orderStatus,
          catalogRestockedQuantity: 0,
          ...it,
        });
      });
      return hydrateOrder(created);
    },
    update: async ({ where, data }) => {
      const o = state.orders.get(where.id);
      if (!o) throw new Error('Order not found');
      Object.assign(o, data, { updatedAt: new Date() });
      return hydrateOrder(o);
    },
    updateMany: async ({ where, data }) => {
      let count = 0;
      for (const o of state.orders.values()) {
        if (matchesWhere(o, where)) {
          Object.assign(o, data, { updatedAt: new Date() });
          count += 1;
        }
      }
      return { count };
    },
  };

  prisma.orderItem = {
    findMany: async ({ where } = {}) => {
      return state.orderItems
        .map((it) => ({
          ...it,
          product: state.products.get(it.productId) || null,
          order: state.orders.get(it.orderId) || null,
        }))
        .filter((it) => matchesWhere(it, where));
    },
    updateMany: async ({ where, data }) => {
      let count = 0;
      for (const it of state.orderItems) {
        if (matchesWhere(it, where)) {
          applyNumericOps(it, data, ['catalogRestockedQuantity']);
          count += 1;
        }
      }
      return { count };
    },
  };

  prisma.cartItem = { deleteMany: async () => ({ count: 0 }) };
  prisma.coupon = {
    findUnique: async () => null,
    updateMany: async () => ({ count: 0 }),
  };
  prisma.deliveryTask = { updateMany: async () => ({ count: 0 }) };
  prisma.supportTicket = {
    findMany: async ({ where } = {}) => state.supportTickets.filter((t) => matchesWhere(t, where)),
  };

  prisma.wallet = {
    findUnique: async ({ where }) => {
      const w = where.userId
        ? state.wallets.get(where.userId)
        : Array.from(state.wallets.values()).find((x) => x.id === where.id);
      return hydrateWallet(w);
    },
    findFirst: async ({ where } = {}) => {
      const w = Array.from(state.wallets.values()).find((x) => matchesWhere(x, where));
      return hydrateWallet(w);
    },
    create: async ({ data }) => {
      const existing = state.wallets.get(data.userId);
      if (existing) return hydrateWallet(existing);
      const w = {
        id: data.id || `wal_${data.userId}`,
        userId: data.userId,
        balance: Number(data.balance || 0),
        pending: Number(data.pending || 0),
      };
      state.wallets.set(data.userId, w);
      return hydrateWallet(w);
    },
    upsert: async ({ where, update, create }) => {
      let w = where.userId
        ? state.wallets.get(where.userId)
        : Array.from(state.wallets.values()).find((x) => x.id === where.id);
      if (w) {
        applyNumericOps(w, update, ['balance', 'pending']);
        return hydrateWallet(w);
      }
      return prisma.wallet.create({ data: create });
    },
    update: async ({ where, data }) => {
      const w = where.id
        ? Array.from(state.wallets.values()).find((x) => x.id === where.id)
        : state.wallets.get(where.userId);
      if (!w) throw new Error('Wallet not found');
      applyNumericOps(w, data, ['balance', 'pending']);
      return hydrateWallet(w);
    },
    updateMany: async ({ where, data }) => {
      let count = 0;
      for (const w of state.wallets.values()) {
        if (matchesWhere(w, where)) {
          applyNumericOps(w, data, ['balance', 'pending']);
          count += 1;
        }
      }
      return { count };
    },
  };

  prisma.walletTransaction = {
    findMany: async ({ where } = {}) => state.walletTransactions.filter((t) => matchesWhere(t, where)),
    findFirst: async ({ where } = {}) => state.walletTransactions.find((t) => matchesWhere(t, where)) || null,
    create: async ({ data }) => {
      const txn = {
        id: data.id || `txn_${state.walletTransactions.length + 1}_${crypto.randomUUID().slice(0, 6)}`,
        ...data,
        createdAt: data.createdAt || new Date(),
      };
      state.walletTransactions.push(txn);
      return txn;
    },
  };

  prisma.referral = {
    findFirst: async ({ where } = {}) => {
      const found = state.referrals.find((r) => matchesWhere(r, where));
      if (!found) return null;
      return { ...found, referrer: hydrateProfile(state.profiles.get(found.referrerId)) };
    },
    findMany: async ({ where } = {}) =>
      state.referrals
        .filter((r) => matchesWhere(r, where))
        .map((r) => ({ ...r, referrer: hydrateProfile(state.profiles.get(r.referrerId)) })),
    create: async ({ data }) => {
      const r = {
        id: data.id || `ref_${state.referrals.length + 1}_${crypto.randomUUID().slice(0, 6)}`,
        rewardAmount: 0,
        isRedeemed: false,
        ...data,
        createdAt: new Date(),
      };
      state.referrals.push(r);
      return r;
    },
    update: async ({ where, data }) => {
      const r = state.referrals.find((x) => x.id === where.id);
      if (!r) throw new Error('Referral not found');
      applyNumericOps(r, data, ['rewardAmount']);
      const { rewardAmount: _r, ...rest } = data;
      Object.assign(r, rest);
      return r;
    },
    updateMany: async ({ where, data }) => {
      let count = 0;
      for (const r of state.referrals) {
        if (matchesWhere(r, where)) {
          applyNumericOps(r, data, ['rewardAmount']);
          const { rewardAmount: _r, ...rest } = data;
          Object.assign(r, rest);
          count += 1;
        }
      }
      return { count };
    },
  };

  prisma.notification = {
    create: async ({ data }) => {
      const n = { id: crypto.randomUUID(), ...data, createdAt: new Date() };
      state.notifications.push(n);
      return n;
    },
  };

  prisma.codOtpVerification = {
    findUnique: async ({ where }) => state.codOtps.get(where.lookupKey) || null,
    upsert: async ({ where, update, create }) => {
      const existing = state.codOtps.get(where.lookupKey);
      if (existing) {
        Object.assign(existing, update, { updatedAt: new Date() });
        return existing;
      }
      const rec = {
        id: crypto.randomUUID(),
        attempts: 0,
        verified: false,
        verificationToken: null,
        ...create,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      state.codOtps.set(where.lookupKey, rec);
      return rec;
    },
    update: async ({ where, data }) => {
      const existing = where.lookupKey
        ? state.codOtps.get(where.lookupKey)
        : Array.from(state.codOtps.values()).find((x) => x.id === where.id);
      if (!existing) throw new Error('CodOtpVerification not found');
      applyNumericOps(existing, data, ['attempts']);
      const { attempts: _a, ...rest } = data;
      Object.assign(existing, rest, { updatedAt: new Date() });
      return existing;
    },
    updateMany: async ({ where, data }) => {
      let count = 0;
      for (const rec of state.codOtps.values()) {
        if (matchesWhere(rec, where)) {
          applyNumericOps(rec, data, ['attempts']);
          const { attempts: _a, ...rest } = data;
          Object.assign(rec, rest, { updatedAt: new Date() });
          count += 1;
        }
      }
      return { count };
    },
    delete: async ({ where }) => {
      const existing = state.codOtps.get(where.lookupKey);
      state.codOtps.delete(where.lookupKey);
      return existing || null;
    },
    deleteMany: async ({ where } = {}) => {
      let count = 0;
      for (const [k, rec] of Array.from(state.codOtps.entries())) {
        if (matchesWhere(rec, where)) {
          state.codOtps.delete(k);
          count += 1;
        }
      }
      return { count };
    },
  };

  prisma.storeIntegration = {
    findMany: async ({ where } = {}) =>
      Array.from(state.storeIntegrations.values()).filter((si) => matchesWhere(si, where)),
    findFirst: async ({ where } = {}) =>
      Array.from(state.storeIntegrations.values()).find((si) => matchesWhere(si, where)) || null,
  };

  let mockPlatformSettings = {
    id: 'default',
    commissionRate: 0,
    minPayoutThreshold: 500,
    freeShippingThreshold: 499,
    shippingFee: 49,
    codEnabled: true,
    maintenanceMode: false,
    supportEmail: 'support@mshoppy.in',
    supportPhone: '1800-890-1234',
    updatedBy: 'Super Admin',
    updatedAt: new Date(),
  };

  prisma.platformSettingsConfig = {
    findUnique: async ({ where } = {}) =>
      where?.id === 'default' ? { ...mockPlatformSettings } : null,
    upsert: async ({ update, create } = {}) => {
      mockPlatformSettings = { ...mockPlatformSettings, ...create, ...update, updatedAt: new Date() };
      return { ...mockPlatformSettings };
    },
  };

  prisma.storeAuditLog = {
    create: async ({ data }) => ({ id: `sa_${Date.now()}`, createdAt: new Date(), ...data }),
    findMany: async () => [],
  };

  const txClient = {
    profile: prisma.profile,
    product: prisma.product,
    order: prisma.order,
    orderItem: prisma.orderItem,
    cartItem: prisma.cartItem,
    coupon: prisma.coupon,
    wallet: prisma.wallet,
    walletTransaction: prisma.walletTransaction,
    referral: prisma.referral,
    notification: prisma.notification,
    deliveryTask: prisma.deliveryTask,
    logisticsShipment: prisma.logisticsShipment,
    codOtpVerification: prisma.codOtpVerification,
    storeIntegration: prisma.storeIntegration,
  };

  // Serialize concurrent transactions just like PostgreSQL Serializable isolation
  let txChain = Promise.resolve();
  prisma.$transaction = (cb, _opts) => {
    const run = txChain.then(async () => cb(txClient));
    txChain = run.catch(() => {});
    return run;
  };

  const app = express();
  app.use(
    express.json({
      verify: (req, _res, buf) => {
        if (buf && buf.length) req.rawBody = buf;
      },
    })
  );
  app.use('/api/v1/dropshipper', dropshipperRoutes);
  app.use(notFoundHandler);
  app.use(errorHandler);

  function httpRequest(method, path, { token, headers = {}, rawBodyStr, body } = {}) {
    return new Promise((resolve, reject) => {
      const normalizedHeaders = {};
      for (const [k, v] of Object.entries(headers)) {
        normalizedHeaders[k.toLowerCase()] = v;
      }
      if (token) normalizedHeaders.authorization = `Bearer ${token}`;

      const payloadStr =
        rawBodyStr !== undefined ? rawBodyStr : body !== undefined ? JSON.stringify(body) : null;
      const payload = payloadStr !== null ? Buffer.from(payloadStr, 'utf8') : null;
      if (payload) {
        if (!normalizedHeaders['content-type']) normalizedHeaders['content-type'] = 'application/json';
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
      req.url = `/api/v1${path}`;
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
      };
      res.write = (chunk) => {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
        return true;
      };
      res.end = (chunk) => {
        if (chunk) res.write(chunk);
        res.headersSent = true;
        const text = Buffer.concat(chunks).toString('utf8');
        let parsed = text;
        try {
          parsed = text ? JSON.parse(text) : null;
        } catch {
          // non-JSON
        }
        resolve({ status: res.statusCode, body: parsed });
      };

      app.handle(req, res, (err) => {
        if (err) reject(err);
      });
    });
  }

  const tokenFor = (uid, role = 'CUSTOMER') =>
    signServerToken({ uid, sub: uid, role }, { jwtSecret: TEST_JWT_SECRET });

  try {
    await fn({ state, httpRequest, tokenFor });
  } finally {
    Object.assign(prisma, savedPrisma);
    transporter.sendMail = savedSendMail;
    if (prevJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevJwtSecret;
    if (prevWebhookSecret === undefined) delete process.env.DROPSHIPPER_WEBHOOK_SECRET;
    else process.env.DROPSHIPPER_WEBHOOK_SECRET = prevWebhookSecret;
  }
}

// ---------------------------------------------------------------------------
// 1. COD OTP Hardening (No '123456' backdoor, Prisma persistence, atomic consume)
// ---------------------------------------------------------------------------

test('COD OTP: rejects 123456 backdoor, persists in CodOtpVerification, enforces expiry/attempts, and consumes atomically on createOrder', async () => {
  await withMockLedgerEnv(async ({ state }) => {
    const reqSend = {
      user: { id: 'buyer_1', email: 'buyer1@example.com', role: 'CUSTOMER' },
      body: { email: 'buyer1@example.com', name: 'Buyer One' },
    };
    const resSend = createMockRes();
    await orderController.sendCodOtp(reqSend, resSend);
    assert.equal(resSend.statusCode, 200);

    const lookupKey = 'buyer_1:buyer1@example.com';
    const storedOtp = state.codOtps.get(lookupKey);
    assert.ok(storedOtp, 'COD OTP must be persisted in prisma.codOtpVerification (not in-memory Map)');
    assert.equal(storedOtp.verified, false);
    assert.equal(storedOtp.attempts, 0);

    // Ensure generated OTP isn't trivially 123456 for this test assertion
    if (storedOtp.otp === '123456') {
      storedOtp.otp = '849201';
    }

    // 1. '123456' backdoor MUST be rejected!
    const backdoorRes = createMockRes();
    await orderController.verifyCodOtp(
      {
        user: { id: 'buyer_1', role: 'CUSTOMER' },
        body: { email: 'buyer1@example.com', otp: '123456' },
      },
      backdoorRes
    );
    assert.equal(backdoorRes.statusCode, 400, 'Hardcoded 123456 OTP backdoor must be rejected');
    assert.notEqual(backdoorRes.body?.verified, true);
    assert.equal(state.codOtps.get(lookupKey).attempts, 1);

    // 2. Remaining 4 wrong attempts hit >= 5 cap -> 429 and delete record
    for (let i = 0; i < 3; i++) {
      const r = createMockRes();
      await orderController.verifyCodOtp(
        { user: { id: 'buyer_1', role: 'CUSTOMER' }, body: { email: 'buyer1@example.com', otp: '000000' } },
        r
      );
      assert.equal(r.statusCode, 400);
    }
    const fifthRes = createMockRes();
    await orderController.verifyCodOtp(
      { user: { id: 'buyer_1', role: 'CUSTOMER' }, body: { email: 'buyer1@example.com', otp: '000000' } },
      fifthRes
    );
    assert.equal(fifthRes.statusCode, 429, '5th failed COD OTP attempt must lock out with 429');
    assert.equal(state.codOtps.has(lookupKey), false, 'Brute-forced COD OTP record must be deleted');

    // 2b. Concurrent wrong COD OTP attempts cannot slip past the 5-attempt cap
    state.codOtps.set(lookupKey, {
      id: 'otp_conc_1',
      lookupKey,
      email: 'buyer1@example.com',
      phone: null,
      otp: '314159',
      expiresAt: new Date(Date.now() + 300000),
      lastSentAt: new Date(Date.now() - 60000),
      attempts: 0,
      verified: false,
      verificationToken: null,
    });
    const concResList = Array.from({ length: 6 }, () => createMockRes());
    await Promise.all(
      concResList.map((r) =>
        orderController.verifyCodOtp(
          { user: { id: 'buyer_1', role: 'CUSTOMER' }, body: { email: 'buyer1@example.com', otp: '000000' } },
          r
        )
      )
    );
    assert.equal(state.codOtps.has(lookupKey), false, 'Concurrent brute force must lock out and delete OTP');
    assert.equal(concResList.filter((r) => r.statusCode === 429).length, 1);

    // 3. Expired OTP must be rejected and deleted
    state.codOtps.set(lookupKey, {
      id: 'otp_exp_1',
      lookupKey,
      email: 'buyer1@example.com',
      phone: null,
      otp: '774411',
      expiresAt: new Date(Date.now() - 5000),
      lastSentAt: new Date(Date.now() - 60000),
      attempts: 0,
      verified: false,
      verificationToken: null,
    });
    const expRes = createMockRes();
    await orderController.verifyCodOtp(
      { user: { id: 'buyer_1', role: 'CUSTOMER' }, body: { email: 'buyer1@example.com', otp: '774411' } },
      expRes
    );
    assert.equal(expRes.statusCode, 400);
    assert.equal(state.codOtps.has(lookupKey), false, 'Expired COD OTP record must be deleted');

    // 4. COD createOrder WITHOUT codVerificationToken MUST fail with 400
    const missingTokenOrderRes = createMockRes();
    await orderController.createOrder(
      {
        user: { id: 'buyer_1', email: 'buyer1@example.com', role: 'CUSTOMER' },
        headers: {},
        body: {
          items: [{ productId: 'prod_1', quantity: 1 }],
          shippingAddress: { name: 'B1', phone: '9111111111', addressLine: 'X', city: 'Y', state: 'Z', pincode: '400001' },
          paymentMethod: 'COD',
        },
      },
      missingTokenOrderRes
    );
    assert.equal(missingTokenOrderRes.statusCode, 400, 'COD createOrder without codVerificationToken must be rejected');

    // 4b. Unverified or expired codVerificationToken MUST fail with 400
    state.codOtps.set(lookupKey, {
      id: 'otp_unverified_1',
      lookupKey,
      email: 'buyer1@example.com',
      phone: null,
      otp: '112233',
      expiresAt: new Date(Date.now() + 300000),
      lastSentAt: new Date(Date.now() - 60000),
      attempts: 0,
      verified: false,
      verificationToken: 'unverified_tok_should_fail',
    });
    const unverifiedTokenOrderRes = createMockRes();
    await orderController.createOrder(
      {
        user: { id: 'buyer_1', email: 'buyer1@example.com', role: 'CUSTOMER' },
        headers: {},
        body: {
          items: [{ productId: 'prod_1', quantity: 1 }],
          shippingAddress: { name: 'B1', phone: '9111111111', addressLine: 'X', city: 'Y', state: 'Z', pincode: '400001' },
          paymentMethod: 'COD',
          codVerificationToken: 'unverified_tok_should_fail',
        },
      },
      unverifiedTokenOrderRes
    );
    assert.equal(unverifiedTokenOrderRes.statusCode, 400, 'Unverified COD token must be rejected');

    // 5. Valid OTP verifies -> createOrder consumes verificationToken atomically once
    state.codOtps.set(lookupKey, {
      id: 'otp_ok_1',
      lookupKey,
      email: 'buyer1@example.com',
      phone: null,
      otp: '654321',
      expiresAt: new Date(Date.now() + 300000),
      lastSentAt: new Date(Date.now() - 60000),
      attempts: 0,
      verified: false,
      verificationToken: null,
    });
    const okRes = createMockRes();
    await orderController.verifyCodOtp(
      { user: { id: 'buyer_1', role: 'CUSTOMER' }, body: { email: 'buyer1@example.com', otp: '654321' } },
      okRes
    );
    assert.equal(okRes.statusCode, 200);
    assert.equal(okRes.body.verified, true);
    assert.ok(okRes.body.token);

    // Expired verified token MUST fail
    state.codOtps.get(lookupKey).expiresAt = new Date(Date.now() - 1000);
    const expiredTokenOrderRes = createMockRes();
    await orderController.createOrder(
      {
        user: { id: 'buyer_1', email: 'buyer1@example.com', role: 'CUSTOMER' },
        headers: {},
        body: {
          items: [{ productId: 'prod_1', quantity: 1 }],
          shippingAddress: { name: 'B1', phone: '9111111111', addressLine: 'X', city: 'Y', state: 'Z', pincode: '400001' },
          paymentMethod: 'COD',
          codVerificationToken: okRes.body.token,
        },
      },
      expiredTokenOrderRes
    );
    assert.equal(expiredTokenOrderRes.statusCode, 400, 'Expired COD verificationToken must be rejected');
    state.codOtps.get(lookupKey).expiresAt = new Date(Date.now() + 300000);

    // Cross-user token replay rejected with 400
    const crossOrderRes = createMockRes();
    await orderController.createOrder(
      {
        user: { id: 'buyer_2', email: 'buyer2@example.com', role: 'CUSTOMER' },
        headers: {},
        body: {
          items: [{ productId: 'prod_1', quantity: 1 }],
          shippingAddress: { name: 'B2', phone: '9222222222', addressLine: 'X', city: 'Y', state: 'Z', pincode: '400001' },
          paymentMethod: 'COD',
          codVerificationToken: okRes.body.token,
        },
      },
      crossOrderRes
    );
    assert.equal(crossOrderRes.statusCode, 400, 'Another user cannot consume buyer_1 COD verificationToken');

    // Legitimate buyer_1 consumes verificationToken atomically
    const orderRes1 = createMockRes();
    await orderController.createOrder(
      {
        user: { id: 'buyer_1', email: 'buyer1@example.com', role: 'CUSTOMER' },
        headers: {},
        body: {
          items: [{ productId: 'prod_1', quantity: 1 }],
          shippingAddress: { name: 'B1', phone: '9111111111', addressLine: 'X', city: 'Y', state: 'Z', pincode: '400001' },
          paymentMethod: 'COD',
          codVerificationToken: okRes.body.token,
        },
      },
      orderRes1
    );
    assert.equal(orderRes1.statusCode, 201);
    assert.equal(state.codOtps.has(lookupKey), false, 'Verified COD OTP record must be atomically consumed on createOrder');

    // Replaying the same verificationToken MUST fail
    const orderRes2 = createMockRes();
    await orderController.createOrder(
      {
        user: { id: 'buyer_1', email: 'buyer1@example.com', role: 'CUSTOMER' },
        headers: {},
        body: {
          items: [{ productId: 'prod_1', quantity: 1 }],
          shippingAddress: { name: 'B1', phone: '9111111111', addressLine: 'X', city: 'Y', state: 'Z', pincode: '400001' },
          paymentMethod: 'COD',
          codVerificationToken: okRes.body.token,
        },
      },
      orderRes2
    );
    assert.equal(orderRes2.statusCode, 400, 'Replayed COD verificationToken must be rejected');
  });
});

// ---------------------------------------------------------------------------
// 2. Affiliate Deferment, Idempotent Delivery Settlement & Cancellation Clawback
// ---------------------------------------------------------------------------

test('Affiliate margin: NEVER credited on unpaid COD createOrder, credited idempotently on DELIVERED/PAID settlement, and clawed back atomically on cancelOrder', async () => {
  await withMockLedgerEnv(async ({ state }) => {
    // Part A: COD order with affiliate margin (item price 650 vs base 500 -> margin 150)
    // Verify COD OTP first to obtain valid single-use codVerificationToken
    state.codOtps.set('buyer_1:buyer1@example.com', {
      id: 'otp_aff_cod_1',
      lookupKey: 'buyer_1:buyer1@example.com',
      email: 'buyer1@example.com',
      phone: null,
      otp: '738291',
      expiresAt: new Date(Date.now() + 300000),
      lastSentAt: new Date(Date.now() - 60000),
      attempts: 0,
      verified: false,
      verificationToken: null,
    });
    const codVerifyRes = createMockRes();
    await orderController.verifyCodOtp(
      { user: { id: 'buyer_1', role: 'CUSTOMER' }, body: { email: 'buyer1@example.com', otp: '738291' } },
      codVerifyRes
    );
    assert.equal(codVerifyRes.statusCode, 200);

    const codRes = createMockRes();
    await orderController.createOrder(
      {
        user: { id: 'buyer_1', email: 'buyer1@example.com', role: 'CUSTOMER' },
        headers: {},
        body: {
          items: [{ productId: 'prod_1', quantity: 1, price: 650 }],
          shippingAddress: { name: 'Buyer One', phone: '9111111111', addressLine: 'A', city: 'Mumbai', state: 'MH', pincode: '400001' },
          paymentMethod: 'COD',
          codVerificationToken: codVerifyRes.body.token,
          referralCode: 'MSHOPPY4444',
          marginAmount: 150,
        },
      },
      codRes
    );
    assert.equal(codRes.statusCode, 201);
    const codOrderId = codRes.body.data.id;
    assert.equal(codRes.body.data.paymentStatus, 'PENDING');
    assert.equal(state.wallets.get('aff_1')?.balance || 0, 0, 'COD createOrder must NOT credit affiliate wallet before settlement');
    assert.equal(state.walletTransactions.length, 0);

    // Deliver the COD order -> credits 150 margin + 123 Refer & Earn = 273
    const delivRes1 = createMockRes();
    await orderController.updateOrderStatus(
      {
        user: { id: 'admin_1', role: 'ADMIN' },
        params: { id: codOrderId },
        headers: {},
        body: { status: 'DELIVERED' },
      },
      delivRes1
    );
    assert.equal(delivRes1.statusCode, 200);
    assert.equal(state.wallets.get('aff_1').balance, 273, 'Delivery settlement must credit 150 affiliate margin + 123 Refer & Earn');

    // Repeated DELIVERED transition on the same order MUST NOT double-credit
    const delivRes2 = createMockRes();
    await orderController.updateOrderStatus(
      {
        user: { id: 'admin_1', role: 'ADMIN' },
        params: { id: codOrderId },
        headers: {},
        body: { status: 'DELIVERED' },
      },
      delivRes2
    );
    assert.equal(delivRes2.statusCode, 200);
    assert.equal(state.wallets.get('aff_1').balance, 273, 'Repeated DELIVERED call must never double-credit affiliate margin or referral bonus');

    // Part B: Direct online gateway paymentMethod ('UPI') is rejected with 400; verified WALLET prepaid order debits atomically, credits affiliate margin, and cancelOrder refunds & claws back atomically
    const forgedUpiRes = createMockRes();
    await orderController.createOrder(
      {
        user: { id: 'buyer_2', email: 'buyer2@example.com', role: 'CUSTOMER' },
        headers: {},
        body: {
          items: [{ productId: 'prod_2', quantity: 1, price: 1200 }],
          shippingAddress: { name: 'Buyer Two', phone: '9222222222', addressLine: 'B', city: 'Pune', state: 'MH', pincode: '411001' },
          paymentMethod: 'UPI',
          referralCode: 'MSHOPPY4444',
          marginAmount: 200,
        },
      },
      forgedUpiRes
    );
    assert.equal(forgedUpiRes.statusCode, 400);

    state.wallets.set('buyer_2', { id: 'wal_buyer_2', userId: 'buyer_2', balance: 1200, pending: 0 });
    const paidRes = createMockRes();
    await orderController.createOrder(
      {
        user: { id: 'buyer_2', email: 'buyer2@example.com', role: 'CUSTOMER' },
        headers: {},
        body: {
          items: [{ productId: 'prod_2', quantity: 1, price: 1200 }],
          shippingAddress: { name: 'Buyer Two', phone: '9222222222', addressLine: 'B', city: 'Pune', state: 'MH', pincode: '411001' },
          paymentMethod: 'WALLET',
          referralCode: 'MSHOPPY4444',
          marginAmount: 200,
        },
      },
      paidRes
    );
    assert.equal(paidRes.statusCode, 201);
    const paidOrderId = paidRes.body.data.id;
    assert.equal(paidRes.body.data.paymentStatus, 'PAID');
    assert.equal(state.wallets.get('aff_1').balance, 473, 'Verified prepaid order credits 200 margin');

    // Cancel the prepaid order -> refunds buyer_2 AND atomically claws back 200 from aff_1
    const cancelRes = createMockRes();
    await orderController.cancelOrder(
      {
        user: { id: 'buyer_2', role: 'CUSTOMER' },
        params: { id: paidOrderId },
        body: { reason: 'Ordered by mistake' },
      },
      cancelRes
    );
    assert.equal(cancelRes.statusCode, 200);
    assert.equal(state.wallets.get('buyer_2').balance, 1200, 'Buyer must receive refund on PAID cancellation');
    assert.equal(state.wallets.get('aff_1').balance, 273, 'Affiliate margin must be clawed back atomically in cancelOrder');
    const clawbackTxns = state.walletTransactions.filter(
      (t) => t.walletId === state.wallets.get('aff_1').id && t.orderId === paidOrderId && t.type === 'debit'
    );
    assert.equal(clawbackTxns.length, 1);
    assert.equal(clawbackTxns[0].amount, 200);

    // Second cancel attempt returns 400 and does NOT double-clawback
    const cancelAgainRes = createMockRes();
    await orderController.cancelOrder(
      {
        user: { id: 'buyer_2', role: 'CUSTOMER' },
        params: { id: paidOrderId },
        body: { reason: 'Duplicate cancel' },
      },
      cancelAgainRes
    );
    assert.equal(cancelAgainRes.statusCode, 400);
    assert.equal(state.wallets.get('aff_1').balance, 273);

    // Part C: Razorpay-style PAID order with shippingAddress.resellerMargin settles idempotently on DELIVERED
    const rzpStyleOrder = await prisma.order.create({
      data: {
        id: 'ord_rzp_reseller_1',
        userId: 'buyer_3',
        totalAmount: 600,
        shippingAddress: {
          name: 'Buyer Three',
          resellerMargin: 100,
          referralCode: 'MSHOPPY4444',
          paymentGateway: 'RAZORPAY',
        },
        paymentMethod: 'UPI',
        paymentStatus: 'PAID',
        orderStatus: 'ORDERED',
        items: { create: [{ productId: 'prod_1', quantity: 1, price: 500 }] },
      },
    });
    const rzpDeliv1 = createMockRes();
    await orderController.updateOrderStatus(
      { user: { id: 'admin_1', role: 'ADMIN' }, params: { id: rzpStyleOrder.id }, headers: {}, body: { status: 'DELIVERED' } },
      rzpDeliv1
    );
    assert.equal(rzpDeliv1.statusCode, 200);
    assert.equal(state.wallets.get('aff_1').balance, 373, 'Razorpay resellerMargin settles upon delivery');
    const rzpDeliv2 = createMockRes();
    await orderController.updateOrderStatus(
      { user: { id: 'admin_1', role: 'ADMIN' }, params: { id: rzpStyleOrder.id }, headers: {}, body: { status: 'DELIVERED' } },
      rzpDeliv2
    );
    assert.equal(rzpDeliv2.statusCode, 200);
    assert.equal(state.wallets.get('aff_1').balance, 373, 'Repeated delivery must not double-credit Razorpay resellerMargin');

    // Part D: Partial-balance clawback clamps wallet balance cleanly at 0 (never negative)
    state.wallets.set('buyer_3', { id: 'wal_buyer_3', userId: 'buyer_3', balance: 1300, pending: 0 });
    const partialPaidRes = createMockRes();
    await orderController.createOrder(
      {
        user: { id: 'buyer_3', email: 'buyer3@example.com', role: 'CUSTOMER' },
        headers: {},
        body: {
          items: [{ productId: 'prod_2', quantity: 1, price: 1300 }],
          shippingAddress: { name: 'Buyer Three', phone: '9333333333', addressLine: 'C', city: 'Nashik', state: 'MH', pincode: '422001' },
          paymentMethod: 'WALLET',
          referralCode: 'MSHOPPY4444',
          marginAmount: 300,
        },
      },
      partialPaidRes
    );
    assert.equal(partialPaidRes.statusCode, 201);
    const partialOrderId = partialPaidRes.body.data.id;
    // Simulate affiliate withdrew down to 50 before cancellation
    state.wallets.get('aff_1').balance = 50;
    const partialCancelRes = createMockRes();
    await orderController.cancelOrder(
      { user: { id: 'buyer_3', role: 'CUSTOMER' }, params: { id: partialOrderId }, body: { reason: 'Clawback clamp test' } },
      partialCancelRes
    );
    assert.equal(partialCancelRes.statusCode, 200);
    assert.equal(state.wallets.get('aff_1').balance, 0, 'Clawback must clamp cleanly at 0 instead of going negative');

    // Part E: Secondary status endpoints (order.controller:updateOrderStatus CANCELLED/RETURNED & supplier.controller:updateOrderStatus DELIVERED/CANCELLED)
    state.wallets.get('aff_1').balance = 0;
    const paidStatusCancelRes = createMockRes();
    await orderController.createOrder(
      {
        user: { id: 'buyer_2', email: 'buyer2@example.com', role: 'CUSTOMER' },
        headers: {},
        body: {
          items: [{ productId: 'prod_1', quantity: 1, price: 620 }],
          shippingAddress: { name: 'Buyer Two', phone: '9222222222', addressLine: 'B', city: 'Pune', state: 'MH', pincode: '411001' },
          paymentMethod: 'WALLET',
          referralCode: 'MSHOPPY4444',
          marginAmount: 120,
        },
      },
      paidStatusCancelRes
    );
    assert.equal(paidStatusCancelRes.statusCode, 201);
    assert.equal(state.wallets.get('aff_1').balance, 120);

    // A direct status update cannot bypass the return workflow.
    const statusReturnRes = createMockRes();
    await orderController.updateOrderStatus(
      { user: { id: 'admin_1', role: 'ADMIN' }, params: { id: paidStatusCancelRes.body.data.id }, headers: {}, body: { status: 'RETURNED' } },
      statusReturnRes
    );
    assert.equal(statusReturnRes.statusCode, 409);
    assert.equal(state.wallets.get('aff_1').balance, 120);
    const directCancelRes = createMockRes();
    await orderController.updateOrderStatus(
      { user: { id: 'admin_1', role: 'ADMIN' }, params: { id: paidStatusCancelRes.body.data.id }, headers: {}, body: { status: 'CANCELLED' } },
      directCancelRes
    );
    assert.equal(directCancelRes.statusCode, 409);
    assert.equal(state.wallets.get('aff_1').balance, 120);
    const statusRefund = createMockRes();
    await orderController.cancelOrder({
      user: { id: 'buyer_2', role: 'CUSTOMER' },
      params: { id: paidStatusCancelRes.body.data.id }, body: { reason: 'Test cancellation' },
    }, statusRefund);
    assert.equal(statusRefund.statusCode, 200);
    assert.equal(state.wallets.get('aff_1').balance, 0);

    // Verified delivery, mediated by logistics, settles COD margin and referral credit.
    state.profiles.set('buyer_4', {
      id: 'buyer_4',
      email: 'buyer4@example.com',
      phone: '9444444441',
      fullName: 'Buyer Four',
      role: 'CUSTOMER',
      isActive: true,
      isDeleted: false,
    });
    state.codOtps.set('buyer_4:buyer4@example.com', {
      id: 'otp_sup_deliv_1',
      lookupKey: 'buyer_4:buyer4@example.com',
      email: 'buyer4@example.com',
      phone: null,
      otp: '998877',
      expiresAt: new Date(Date.now() + 300000),
      lastSentAt: new Date(Date.now() - 60000),
      attempts: 0,
      verified: false,
      verificationToken: null,
    });
    const b4Verify = createMockRes();
    await orderController.verifyCodOtp(
      { user: { id: 'buyer_4', role: 'CUSTOMER' }, body: { email: 'buyer4@example.com', otp: '998877' } },
      b4Verify
    );
    const b4Order = createMockRes();
    await orderController.createOrder(
      {
        user: { id: 'buyer_4', email: 'buyer4@example.com', role: 'CUSTOMER' },
        headers: {},
        body: {
          items: [{ productId: 'prod_1', quantity: 1, price: 650 }],
          shippingAddress: { name: 'B4', phone: '9444444441', addressLine: 'D', city: 'Surat', state: 'GJ', pincode: '395001' },
          paymentMethod: 'COD',
          codVerificationToken: b4Verify.body.token,
          referralCode: 'MSHOPPY4444',
          marginAmount: 150,
        },
      },
      b4Order
    );
    assert.equal(b4Order.statusCode, 201);
    assert.equal(state.wallets.get('aff_1').balance, 0);

    const supDelivRes = createMockRes();
    await supplierController.updateOrderStatus(
      { supplierId: 'sup_a', user: { id: 'sup_a', role: 'SUPPLIER' }, params: { id: b4Order.body.data.id }, body: { status: 'DELIVERED' } },
      supDelivRes,
      (err) => {
        throw err;
      }
    );
    assert.equal(supDelivRes.statusCode, 400);
    assert.equal(state.wallets.get('aff_1').balance, 0);
    const verifiedDelivery = createMockRes();
    await orderController.updateOrderStatus({
      user: { id: 'admin_1', role: 'ADMIN' },
      params: { id: b4Order.body.data.id }, body: { status: 'DELIVERED' }, headers: {},
    }, verifiedDelivery);
    assert.equal(verifiedDelivery.statusCode, 200);
    assert.equal(
      state.wallets.get('aff_1').balance,
      273,
      'Verified COD delivery must settle 150 margin plus 123 referral credit'
    );

    // Supplier marks a prepaid affiliate order CANCELLED -> must claw back credited margin
    state.wallets.get('buyer_2').balance = 1200;
    const supPaidRes = createMockRes();
    await orderController.createOrder(
      {
        user: { id: 'buyer_2', email: 'buyer2@example.com', role: 'CUSTOMER' },
        headers: {},
        body: {
          items: [{ productId: 'prod_1', quantity: 1, price: 600 }],
          shippingAddress: { name: 'B2', phone: '9222222222', addressLine: 'E', city: 'Jaipur', state: 'RJ', pincode: '302001' },
          paymentMethod: 'WALLET',
          referralCode: 'MSHOPPY4444',
          marginAmount: 100,
        },
      },
      supPaidRes
    );
    assert.equal(state.wallets.get('aff_1').balance, 373);
    const supCancelRes = createMockRes();
    await supplierController.updateOrderStatus(
      { supplierId: 'sup_a', user: { id: 'sup_a', role: 'SUPPLIER' }, params: { id: supPaidRes.body.data.id }, body: { status: 'CANCELLED' } },
      supCancelRes,
      (err) => {
        throw err;
      }
    );
    assert.equal(supCancelRes.statusCode, 409);
    assert.equal(state.wallets.get('aff_1').balance, 373);
    const paidCancellation = createMockRes();
    await orderController.cancelOrder({
      user: { id: 'buyer_2', role: 'CUSTOMER' },
      params: { id: supPaidRes.body.data.id }, body: { reason: 'Test paid cancellation' },
    }, paidCancellation);
    assert.equal(paidCancellation.statusCode, 200);
    assert.equal(state.wallets.get('aff_1').balance, 273);
  });
});

// ---------------------------------------------------------------------------
// 3. Refer & Earn Multi-Friend Bonus Fix
// ---------------------------------------------------------------------------

test('Refer & Earn: awards ₹123 independently for 1st, 2nd, and 3rd distinct referred friends while blocking duplicates for same friend', async () => {
  await withMockLedgerEnv(async ({ state }) => {
    // Seed 3 distinct referral pairs under aff_1
    state.referrals.push(
      { id: 'ref_f1', referrerId: 'aff_1', referredId: 'buyer_1', code: 'MSHOPPY4444', rewardAmount: 0, isRedeemed: false },
      { id: 'ref_f2', referrerId: 'aff_1', referredId: 'buyer_2', code: 'MSHOPPY4444', rewardAmount: 0, isRedeemed: false },
      { id: 'ref_f3', referrerId: 'aff_1', referredId: 'buyer_3', code: 'MSHOPPY4444', rewardAmount: 0, isRedeemed: false }
    );
    state.wallets.set('aff_1', { id: 'wal_aff_1', userId: 'aff_1', balance: 0, pending: 0 });

    const mkOrder = async (userId) =>
      prisma.order.create({
        data: {
          userId,
          totalAmount: 500,
          shippingAddress: { name: userId },
          paymentMethod: 'COD',
          paymentStatus: 'PENDING',
          orderStatus: 'ORDERED',
          items: { create: [{ productId: 'prod_1', quantity: 1, price: 500 }] },
        },
      });

    const o1a = await mkOrder('buyer_1');
    const o1b = await mkOrder('buyer_1');
    const o2 = await mkOrder('buyer_2');
    const o3 = await mkOrder('buyer_3');

    const deliver = async (orderId) => {
      const r = createMockRes();
      await orderController.updateOrderStatus(
        { user: { id: 'admin_1', role: 'ADMIN' }, params: { id: orderId }, headers: {}, body: { status: 'DELIVERED' } },
        r
      );
      assert.equal(r.statusCode, 200);
    };

    // 1st friend 1st order -> +123 (total 123)
    await deliver(o1a.id);
    assert.equal(state.wallets.get('aff_1').balance, 123);

    // 1st friend 2nd order -> NO duplicate bonus (stays 123)
    await deliver(o1b.id);
    assert.equal(state.wallets.get('aff_1').balance, 123);

    // 2nd friend 1st order -> +123 (total 246)
    await deliver(o2.id);
    assert.equal(state.wallets.get('aff_1').balance, 246);

    // 3rd friend 1st order -> +123 (total 369)
    await deliver(o3.id);
    assert.equal(state.wallets.get('aff_1').balance, 369);
  });
});

// ---------------------------------------------------------------------------
// 4. Dropshipper Settlement, Free-Credit Removal & Atomic Withdrawals
// ---------------------------------------------------------------------------

test('Dropshipper settlements: removes /recharge-wallet (404), settles matured margins idempotently, and blocks double/concurrent withdrawals', async () => {
  await withMockLedgerEnv(async ({ state, httpRequest, tokenFor }) => {
    const dropAToken = tokenFor('drop_a', 'DROPSHIPPER');

    // 1. Free-credit handler removed from controller & route returns 404
    assert.equal(dropshipperSettlementController.rechargeDropshipperWallet, undefined);
    const rechargeRes = await httpRequest('POST', '/dropshipper/settlements/recharge-wallet', {
      token: dropAToken,
      body: { firebaseUid: 'drop_a', amount: 10000 },
    });
    assert.equal(rechargeRes.status, 404, 'POST /dropshipper/settlements/recharge-wallet must be removed (404)');

    // 2. Seed a matured DELIVERED order (10 days old) with net margin 8000 (10000 - 1840 - 60 - 100 = 8000) and empty wallet
    state.wallets.set('drop_a', { id: 'wal_drop_a', userId: 'drop_a', balance: 0, pending: 0 });
    await prisma.order.create({
      data: {
        id: 'ord_drop_matured_1',
        userId: 'drop_a',
        totalAmount: 10000,
        shippingAddress: {
          fullName: 'Buyer',
          wholesaleCost: 1840,
          shippingFee: 60,
        },
        paymentMethod: 'COD',
        paymentStatus: 'PAID',
        orderStatus: 'DELIVERED',
        createdAt: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000),
      },
    });

    // 1st withdrawal of 3000 succeeds (8000 settled - 5000 security reserve = 3000 withdrawable) -> balance becomes 5000
    const w1 = await httpRequest('POST', '/dropshipper/settlements/withdraw', {
      token: dropAToken,
      body: { firebaseUid: 'drop_a', amount: 3000 },
    });
    assert.equal(w1.status, 200);
    assert.equal(state.wallets.get('drop_a').balance, 5000);

    // 2nd withdrawal of 3000 MUST fail (NOT inflated back to 8000 by Math.max(wallet.balance, settledOrderMargin)!)
    const w2 = await httpRequest('POST', '/dropshipper/settlements/withdraw', {
      token: dropAToken,
      body: { firebaseUid: 'drop_a', amount: 3000 },
    });
    assert.equal(w2.status, 400, 'Second withdrawal must be rejected instead of reusing settledOrderMargin');
    assert.equal(state.wallets.get('drop_a').balance, 5000);

    // 3. Concurrent double withdrawal race check (give drop_a balance 8000 -> withdrawable 3000)
    state.wallets.get('drop_a').balance = 8000;
    const [cw1, cw2] = await Promise.all([
      httpRequest('POST', '/dropshipper/settlements/withdraw', {
        token: dropAToken,
        body: { firebaseUid: 'drop_a', amount: 3000 },
      }),
      httpRequest('POST', '/dropshipper/settlements/withdraw', {
        token: dropAToken,
        body: { firebaseUid: 'drop_a', amount: 3000 },
      }),
    ]);
    const statuses = [cw1.status, cw2.status].sort();
    assert.deepEqual(statuses, [200, 400], 'Concurrent dropshipper withdrawal must allow only one');
    assert.equal(state.wallets.get('drop_a').balance, 5000);

    // 4. Fractional paise withdrawAmount is rounded cleanly to 2 decimal places
    state.wallets.get('drop_a').balance = 6000;
    const roundRes = await httpRequest('POST', '/dropshipper/settlements/withdraw', {
      token: dropAToken,
      body: { firebaseUid: 'drop_a', amount: 500.126 },
    });
    assert.equal(roundRes.status, 200);
    assert.equal(roundRes.body.amount, 500.13);
    assert.equal(Math.round(state.wallets.get('drop_a').balance * 100) / 100, 5499.87);

    // 5. wallet.controller.js:requestWithdrawal concurrent double withdrawal race guard
    state.wallets.set('aff_1', { id: 'wal_aff_1', userId: 'aff_1', balance: 1000, pending: 0 });
    const wr1 = createMockRes();
    const wr2 = createMockRes();
    await Promise.all([
      walletController.requestWithdrawal(
        { user: { id: 'aff_1', role: 'RESELLER' }, body: { amount: 800, method: 'bank', destination: 'HDFC' } },
        wr1
      ),
      walletController.requestWithdrawal(
        { user: { id: 'aff_1', role: 'RESELLER' }, body: { amount: 800, method: 'bank', destination: 'HDFC' } },
        wr2
      ),
    ]);
    assert.deepEqual([wr1.statusCode, wr2.statusCode].sort(), [200, 400], 'Concurrent wallet withdrawal must allow only one');
    assert.equal(state.wallets.get('aff_1').balance, 200);
  });
});

// ---------------------------------------------------------------------------
// 5. Dropshipper Webhook HMAC Verification & Strict Tenant Scoping
// ---------------------------------------------------------------------------

test('Dropshipper webhook: enforces timing-safe HMAC verification and prevents cross-tenant OR scoping leaks', async () => {
  await withMockLedgerEnv(async ({ state, httpRequest }) => {
    state.storeIntegrations.set('drop_a:SHOPIFY', {
      id: 'int_a',
      userId: 'drop_a',
      platform: 'SHOPIFY',
      storeDomain: 'alpha.myshopify.com',
      webhookSecret: 'secret_drop_a_123',
      isConnected: true,
    });
    state.storeIntegrations.set('drop_b:CUSTOM', {
      id: 'int_b',
      userId: 'drop_b',
      platform: 'CUSTOM',
      storeDomain: 'beta.store',
      webhookSecret: 'secret_drop_b_456',
      isConnected: true,
    });

    const samplePayload = {
      id: 'external-test-1',
      sku: 'TEST-SKU-1',
      customer: { name: 'Rohan', phone: '9812345678', city: 'Mumbai', state: 'MH', zip: '400001' },
      total_price: 1499,
      payment_mode: 'COD',
    };
    const rawStr = JSON.stringify(samplePayload);
    const validHexSig = crypto.createHmac('sha256', 'secret_drop_a_123').update(rawStr).digest('hex');
    const validShopifyBase64Sig = crypto.createHmac('sha256', 'secret_drop_a_123').update(rawStr).digest('base64');
    const dropBSig = crypto.createHmac('sha256', 'secret_drop_b_456').update(rawStr).digest('hex');

    // 1. Unknown/short token MUST NOT fall back to OR { role: 'DROPSHIPPER' }
    const badTokenRes = await httpRequest('POST', '/dropshipper/webhook/orders/wh_live_unknown_tenant', {
      headers: { 'x-mshoppy-signature': validHexSig },
      rawBodyStr: rawStr,
    });
    assert.equal(badTokenRes.status, 404);

    const shortPrefixRes = await httpRequest('POST', '/dropshipper/webhook/orders/wh_live_d', {
      headers: { 'x-mshoppy-signature': validHexSig },
      rawBodyStr: rawStr,
    });
    assert.equal(shortPrefixRes.status, 404, 'Short prefix must not cross-match dropshippers');

    // 2. Missing signature on non-empty payload -> 401
    const missingSigRes = await httpRequest('POST', '/dropshipper/webhook/orders/wh_live_drop_a', {
      rawBodyStr: rawStr,
    });
    assert.equal(missingSigRes.status, 401);

    // 3. Signature computed with drop_b's secret against drop_a's webhook -> 401 (no cross-tenant secret matching!)
    const crossTenantSigRes = await httpRequest('POST', '/dropshipper/webhook/orders/wh_live_drop_a', {
      headers: { 'x-mshoppy-signature': dropBSig },
      rawBodyStr: rawStr,
    });
    assert.equal(crossTenantSigRes.status, 401);

    // 4. Tampered payload (signature doesn't match rawBody) -> 401
    const tamperedStr = JSON.stringify({ ...samplePayload, total_price: 1 });
    const tamperedRes = await httpRequest('POST', '/dropshipper/webhook/orders/wh_live_drop_a', {
      headers: { 'x-mshoppy-signature': validHexSig },
      rawBodyStr: tamperedStr,
    });
    assert.equal(tamperedRes.status, 401);

    // 5. Store without configured secret rejects unsigned/forged non-empty orders -> 401
    state.profiles.set('drop_nosecret', {
      id: 'drop_nosecret',
      email: 'nosec@store.com',
      role: 'DROPSHIPPER',
      isActive: true,
      isDeleted: false,
    });
    const noSecretRes = await httpRequest('POST', '/dropshipper/webhook/orders/wh_live_drop_nosecret', {
      headers: { 'x-mshoppy-signature': validHexSig },
      rawBodyStr: rawStr,
    });
    assert.equal(noSecretRes.status, 401);

    // 6. Valid hex HMAC signature creates order strictly under drop_a
    const validHexRes = await httpRequest('POST', '/dropshipper/webhook/orders/wh_live_drop_a', {
      headers: { 'x-mshoppy-signature': `sha256=${validHexSig}` },
      rawBodyStr: rawStr,
    });
    assert.equal(validHexRes.status, 200);
    const created1 = state.orders.get(validHexRes.body.orderId);
    assert.equal(created1.userId, 'drop_a');

    // 7. Valid Shopify base64 HMAC signature succeeds
    const validBase64Res = await httpRequest('POST', '/dropshipper/webhook/orders/wh_live_drop_a', {
      headers: { 'x-shopify-hmac-sha256': validShopifyBase64Sig },
      rawBodyStr: rawStr,
    });
    assert.equal(validBase64Res.status, 200);

    // 8. Empty test ping on valid tenant token remains 200 (compatibility)
    const pingRes = await httpRequest('POST', '/dropshipper/webhook/orders/wh_live_drop_a', {
      body: {},
    });
    assert.equal(pingRes.status, 200);

    // 9. Global DROPSHIPPER_WEBHOOK_SECRET MUST NOT override store-specific secret or domain mismatch
    process.env.DROPSHIPPER_WEBHOOK_SECRET = 'global_env_secret_999';
    const globalSig = crypto.createHmac('sha256', 'global_env_secret_999').update(rawStr).digest('hex');

    const globalBypassRes = await httpRequest('POST', '/dropshipper/webhook/orders/wh_live_drop_a', {
      headers: { 'x-mshoppy-signature': globalSig },
      rawBodyStr: rawStr,
    });
    assert.equal(globalBypassRes.status, 401, 'Global env secret must NOT bypass store-specific webhookSecret');

    const mismatchedDomainRes = await httpRequest('POST', '/dropshipper/webhook/orders/wh_live_drop_a', {
      headers: {
        'x-shopify-shop-domain': 'evil-attacker.myshopify.com',
        'x-mshoppy-signature': validHexSig,
      },
      rawBodyStr: rawStr,
    });
    assert.equal(mismatchedDomainRes.status, 403, 'Mismatched shop domain header must fail immediately with 403');

    // Tenant with NO store-specific secret can use global DROPSHIPPER_WEBHOOK_SECRET fallback cleanly
    const envOnlyRes = await httpRequest('POST', '/dropshipper/webhook/orders/wh_live_drop_nosecret', {
      headers: { 'x-mshoppy-signature': globalSig },
      rawBodyStr: rawStr,
    });
    assert.equal(envOnlyRes.status, 200);
  });
});

// ---------------------------------------------------------------------------
// 6. Supplier Escrow Withdrawal Guard
// ---------------------------------------------------------------------------

test('Supplier settlements & payout: excludes escrowBalance from withdrawable funds and enforces cap atomically', async () => {
  await withMockLedgerEnv(async ({ state }) => {
    // 1 DELIVERED order item: price 1000 * 1 -> 1% TDS = 10 -> settledAmount = 990
    // 1 SHIPPED (escrow) order item: price 2000 * 1 -> 1% TDS = 20 -> escrowBalance = 1980
    // SPF credit: 100 -> totalSpfCredited = 100
    // Total withdrawable MUST be 990 + 100 = 1090 (NOT 1090 + 1980 = 3070!)
    state.wallets.set('sup_a', { id: 'wal_sup_a', userId: 'sup_a', balance: 100, pending: 0 });
    state.walletTransactions.push({
      id: 'txn_spf_1',
      walletId: 'wal_sup_a',
      amount: 100,
      type: 'credit',
      description: 'SPF Protection Compensation Credited',
      createdAt: new Date(),
    });

    await prisma.order.create({
      data: {
        id: 'ord_sup_deliv',
        userId: 'buyer_1',
        totalAmount: 1000,
        shippingAddress: { name: 'B1' },
        orderStatus: 'DELIVERED',
        items: { create: [{ productId: 'prod_2', quantity: 1, price: 1000, itemStatus: 'DELIVERED' }] },
      },
    });
    await prisma.order.create({
      data: {
        id: 'ord_sup_escrow',
        userId: 'buyer_2',
        totalAmount: 2000,
        shippingAddress: { name: 'B2' },
        orderStatus: 'SHIPPED',
        items: { create: [{ productId: 'prod_2', quantity: 1, price: 2000, itemStatus: 'SHIPPED' }] },
      },
    });

    // 1. getSupplierSettlements excludes escrowBalance from availableWithdrawable
    const summaryRes = createMockRes();
    await supplierController.getSupplierSettlements(
      { supplierId: 'sup_a', user: { id: 'sup_a', role: 'SUPPLIER' } },
      summaryRes,
      (err) => {
        throw err;
      }
    );
    assert.equal(summaryRes.statusCode, 200);
    assert.equal(summaryRes.body.data.lifetimeSettled, 990);
    assert.equal(summaryRes.body.data.escrowBalance, 1980);
    assert.equal(
      summaryRes.body.data.availableWithdrawable,
      1090,
      'availableWithdrawable must equal settledAmount + totalSpfCredited - totalWithdrawn (excluding escrowBalance)'
    );

    // 2. Attempting to withdraw escrow funds (1500 > 1090) MUST fail with 400
    const overdrawRes = createMockRes();
    await supplierController.requestSupplierPayout(
      { supplierId: 'sup_a', user: { id: 'sup_a', role: 'SUPPLIER' }, body: { amount: 1500 } },
      overdrawRes,
      (err) => {
        throw err;
      }
    );
    assert.equal(overdrawRes.statusCode, 400);
    assert.equal(overdrawRes.body.availableBalance, 1090);

    // 3. Concurrent withdrawals of 700 each (total 1400 > 1090): only ONE succeeds!
    const p1 = createMockRes();
    const p2 = createMockRes();
    await Promise.all([
      supplierController.requestSupplierPayout(
        { supplierId: 'sup_a', user: { id: 'sup_a', role: 'SUPPLIER' }, body: { amount: 700 } },
        p1,
        (err) => {
          throw err;
        }
      ),
      supplierController.requestSupplierPayout(
        { supplierId: 'sup_a', user: { id: 'sup_a', role: 'SUPPLIER' }, body: { amount: 700 } },
        p2,
        (err) => {
          throw err;
        }
      ),
    ]);
    assert.deepEqual([p1.statusCode, p2.statusCode].sort(), [200, 400], 'Concurrent supplier payout must not exceed withdrawable cap');

    // Remaining withdrawable is now 1090 - 700 = 390
    const summaryAfter = createMockRes();
    await supplierController.getSupplierSettlements(
      { supplierId: 'sup_a', user: { id: 'sup_a', role: 'SUPPLIER' } },
      summaryAfter,
      (err) => {
        throw err;
      }
    );
    assert.equal(summaryAfter.body.data.availableWithdrawable, 390);
  });
});
