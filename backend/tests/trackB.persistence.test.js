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
import transporter from '../src/config/emailTransporter.js';
import redisClient from '../src/config/redisClient.js';
import { signServerToken } from '../src/utils/tokenVerifier.util.js';

import adminStaffRoutes from '../src/routes/admin/adminStaff.routes.js';
import adminSettingsRoutes from '../src/routes/admin/adminSettings.routes.js';
import adminAuditRoutes from '../src/routes/admin/adminAudit.routes.js';
import adminFlashSaleRoutes from '../src/routes/admin/adminFlashSale.routes.js';
import adminReturnsRoutes from '../src/routes/admin/adminReturns.routes.js';
import adminAuthRoutes from '../src/routes/admin/adminAuth.routes.js';
import flashSaleRoutes from '../src/routes/flashSale.routes.js';
import userAuthRoutes from '../src/routes/user/userAuth.routes.js';
import supplierRoutes from '../src/routes/supplier.routes.js';
import { getPublicSettings } from '../src/controllers/admin/adminSettings.controller.js';
import { getFinanceOverview } from '../src/controllers/admin/adminFinance.controller.js';
import { resolveSpfClaim } from '../src/controllers/admin/adminReturns.controller.js';
import { buildFlashSaleUpdatePayload } from '../src/controllers/flashSale.controller.js';
import { sendLoginOtp } from '../src/controllers/user/userAuth.controller.js';
import { requestWithdrawal } from '../src/controllers/wallet.controller.js';
import { getSupplierSettlements } from '../src/controllers/supplier/supplier.controller.js';
import { logAdminAction } from '../src/utils/auditLogger.js';
import { logStoreStaffAction, getStoreAuditLogs } from '../src/utils/storeAudit.util.js';
import { verifyStoredAuthOtp } from '../src/utils/authOtp.util.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SRC_DIR = path.resolve(__dirname, '../src');

const TEST_JWT_SECRET = 'track-b1-persistence-test-secret-32chars!';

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

function createInMemoryPersistenceEnv() {
  const state = {
    profiles: new Map([
      [
        'admin_1',
        {
          id: 'admin_1',
          email: 'admin@example.test',
          fullName: 'Saksham Shrivastava',
          role: 'ADMIN',
          isActive: true,
          isDeleted: false,
          createdAt: new Date('2026-01-01T00:00:00Z'),
        },
      ],
      [
        'cust_1',
        {
          id: 'cust_1',
          email: 'cust1@example.com',
          phone: '9111111111',
          fullName: 'Customer One',
          role: 'CUSTOMER',
          isActive: true,
          isDeleted: false,
          bankDetails: { accountNumber: '1234567890', ifsc: 'HDFC0000123' },
          createdAt: new Date('2026-01-02T00:00:00Z'),
        },
      ],
      [
        'sup_1',
        {
          id: 'sup_1',
          email: 'sup1@factory.com',
          phone: '9666666666',
          fullName: 'Supplier One',
          storeName: 'Alpha Looms',
          role: 'SUPPLIER',
          supplierRole: 'OWNER',
          approvalStatus: 'APPROVED',
          permissions: ['overview', 'orders', 'returns', 'finance', 'staff'],
          bankDetails: { bankName: 'SBI', accountNumber: '9876543210', ifsc: 'SBIN0000123' },
          isActive: true,
          isDeleted: false,
          createdAt: new Date('2026-01-03T00:00:00Z'),
        },
      ],
      [
        'sup_2',
        {
          id: 'sup_2',
          email: 'sup2@factory.com',
          phone: '9777777777',
          fullName: 'Supplier Two',
          storeName: 'Beta Crafts',
          role: 'SUPPLIER',
          supplierRole: 'OWNER',
          approvalStatus: 'APPROVED',
          permissions: ['overview', 'orders', 'returns', 'finance', 'staff'],
          bankDetails: { bankName: 'ICICI', accountNumber: '1122334455', ifsc: 'ICIC0000123' },
          isActive: true,
          isDeleted: false,
          createdAt: new Date('2026-01-04T00:00:00Z'),
        },
      ],
    ]),
    products: new Map([
      [
        'prod_1',
        {
          id: 'prod_1',
          title: 'Silk Saree',
          price: 999,
          images: ['https://example.com/saree.jpg'],
          rating: 4.7,
          reviewsCount: 42,
          categorySlug: 'sarees',
          stock: 25,
          supplierId: 'sup_1',
          supplierName: 'Alpha Looms',
        },
      ],
      [
        'prod_2',
        {
          id: 'prod_2',
          title: 'Cotton Kurti',
          price: 499,
          images: ['https://example.com/kurti.jpg'],
          rating: 4.5,
          reviewsCount: 19,
          categorySlug: 'kurtis',
          stock: 30,
          supplierId: 'sup_1',
          supplierName: 'Alpha Looms',
        },
      ],
    ]),
    orderItems: [],
    returnRequests: new Map([
      [
        'ret_1',
        {
          id: 'ret_1',
          orderId: 'ord_1',
          reason: 'Customer returned item',
          status: 'picked_up',
          images: [],
          createdAt: new Date('2026-02-01T00:00:00Z'),
          updatedAt: new Date('2026-02-01T00:00:00Z'),
        },
      ],
    ]),
    wallets: new Map([
      ['cust_1', { id: 'wal_cust_1', userId: 'cust_1', balance: 1500, pending: 0 }],
      ['sup_1', { id: 'wal_sup_1', userId: 'sup_1', balance: 0, pending: 0 }],
    ]),
    walletTransactions: [],
    orders: [],
    notifications: [],
    staffRoles: new Map(),
    platformSettings: new Map(),
    flashSaleConfigs: new Map(),
    adminAuditLogs: [],
    storeAuditLogs: [],
    storeSpfClaims: new Map(),
    loginOtps: new Map(),
    codOtps: new Map(),
    counters: {
      staffFindUniqueCalls: 0,
      settingsFindUniqueCalls: 0,
      settingsUpsertCalls: 0,
      flashFindUniqueCalls: 0,
      flashUpsertCalls: 0,
      rawUnsafeCalls: 0,
    },
  };

  function matchCondition(val, cond) {
    if (cond === undefined) return true;
    if (cond && typeof cond === 'object' && !Array.isArray(cond) && !(cond instanceof Date)) {
      if (Array.isArray(cond.in)) return cond.in.includes(val);
      if (Array.isArray(cond.notIn)) return !cond.notIn.includes(val);
      if (cond.not !== undefined) return val !== cond.not;
      if (cond.gt !== undefined) return Number(val) > Number(cond.gt);
      if (cond.gte !== undefined) return Number(val) >= Number(cond.gte);
      if (cond.equals !== undefined) {
        if (cond.mode === 'insensitive') {
          return String(val || '').toLowerCase() === String(cond.equals || '').toLowerCase();
        }
        return val === cond.equals;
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
        if (where?.email) {
          for (const p of state.profiles.values()) {
            if (p.email?.toLowerCase() === String(where.email).toLowerCase()) return p;
          }
        }
        return null;
      },
      findFirst: async ({ where } = {}) => {
        for (const p of state.profiles.values()) {
          if (matchesWhere(p, where)) return p;
        }
        return null;
      },
      findMany: async ({ where } = {}) =>
        Array.from(state.profiles.values()).filter((p) => matchesWhere(p, where)),
      create: async ({ data }) => {
        const row = {
          isActive: true,
          isDeleted: false,
          createdAt: new Date(),
          ...data,
        };
        if (row.wallet?.create) {
          const wal = {
            id: `wal_${row.id}`,
            userId: row.id,
            balance: row.wallet.create.balance || 0,
            pending: row.wallet.create.pending || 0,
          };
          state.wallets.set(row.id, wal);
          delete row.wallet;
        }
        state.profiles.set(row.id, row);
        return row;
      },
      update: async ({ where, data }) => {
        const existing = state.profiles.get(where.id);
        if (!existing) throw new Error('Profile not found');
        Object.assign(existing, data);
        return existing;
      },
      updateMany: async ({ where, data }) => {
        let count = 0;
        for (const p of state.profiles.values()) {
          if (matchesWhere(p, where)) {
            Object.assign(p, data);
            count += 1;
          }
        }
        return { count };
      },
      upsert: async ({ where, update, create }) => {
        const existing = state.profiles.get(where.id);
        if (existing) {
          Object.assign(existing, update);
          return existing;
        }
        return mockPrisma.profile.create({ data: create });
      },
    },
    product: {
      findMany: async ({ where, take } = {}) => {
        const list = Array.from(state.products.values()).filter((p) => matchesWhere(p, where));
        return take ? list.slice(0, take) : list;
      },
    },
    orderItem: {
      findMany: async ({ where } = {}) =>
        state.orderItems.filter((item) => {
          if (where?.product?.supplierId) {
            const prod = state.products.get(item.productId);
            return prod?.supplierId === where.product.supplierId;
          }
          return true;
        }),
    },
    returnRequest: {
      findUnique: async ({ where }) => state.returnRequests.get(where.id) || null,
      update: async ({ where, data }) => {
        const rec = state.returnRequests.get(where.id);
        if (!rec) throw new Error('ReturnRequest not found');
        Object.assign(rec, data, { updatedAt: new Date() });
        return rec;
      },
    },
    wallet: {
      findMany: async () =>
        Array.from(state.wallets.values()).map((w) => ({
          ...w,
          user: state.profiles.get(w.userId) || null,
          _count: { transactions: state.walletTransactions.filter((t) => t.walletId === w.id).length },
        })),
      findUnique: async ({ where, include } = {}) => {
        let w = null;
        if (where?.userId) w = state.wallets.get(where.userId) || null;
        else if (where?.id) {
          w = Array.from(state.wallets.values()).find((x) => x.id === where.id) || null;
        }
        if (!w) return null;
        if (include?.transactions) {
          return {
            ...w,
            transactions: state.walletTransactions
              .filter((t) => t.walletId === w.id)
              .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)),
            user: state.profiles.get(w.userId) || null,
          };
        }
        return { ...w };
      },
      create: async ({ data }) => {
        const w = { id: `wal_${data.userId}`, balance: 0, pending: 0, ...data };
        state.wallets.set(w.userId, w);
        return { ...w, transactions: [] };
      },
      updateMany: async ({ where, data }) => {
        const w = Array.from(state.wallets.values()).find((x) => {
          if (where.id && x.id !== where.id) return false;
          if (where.balance?.gte !== undefined && x.balance < where.balance.gte) return false;
          return true;
        });
        if (!w) return { count: 0 };
        if (data.balance?.decrement !== undefined) w.balance -= data.balance.decrement;
        if (data.balance?.increment !== undefined) w.balance += data.balance.increment;
        if (data.pending?.increment !== undefined) w.pending += data.pending.increment;
        return { count: 1 };
      },
      upsert: async ({ where, update, create }) => {
        let w = state.wallets.get(where.userId);
        if (w) {
          if (update.balance?.increment !== undefined) w.balance += update.balance.increment;
          if (update.balance?.decrement !== undefined) w.balance -= update.balance.decrement;
          return { ...w };
        }
        w = { id: `wal_${create.userId}`, ...create };
        state.wallets.set(w.userId, w);
        return { ...w };
      },
    },
    walletTransaction: {
      findMany: async ({ where } = {}) =>
        state.walletTransactions
          .filter((t) => (!where?.walletId || t.walletId === where.walletId))
          .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)),
      create: async ({ data }) => {
        const tx = { id: `wtx_${state.walletTransactions.length + 1}`, createdAt: new Date(), ...data };
        state.walletTransactions.push(tx);
        return tx;
      },
    },
    order: {
      findMany: async () => state.orders,
      findUnique: async ({ where }) => state.orders.find((o) => o.id === where?.id) || null,
    },
    notification: {
      create: async ({ data }) => {
        const n = { id: `notif_${state.notifications.length + 1}`, createdAt: new Date(), ...data };
        state.notifications.push(n);
        return n;
      },
    },
    staffRoleConfig: {
      count: async () => state.staffRoles.size,
      findMany: async () =>
        Array.from(state.staffRoles.values()).sort(
          (a, b) => new Date(a.createdAt) - new Date(b.createdAt)
        ),
      findUnique: async ({ where }) => {
        for (const row of state.staffRoles.values()) {
          if (where.id && row.id === where.id) return { ...row };
          if (where.email && row.email.toLowerCase() === String(where.email).toLowerCase()) return { ...row };
          if (where.firebaseUid && row.firebaseUid === where.firebaseUid) return { ...row };
        }
        return null;
      },
      findFirst: async ({ where } = {}) => {
        for (const row of state.staffRoles.values()) {
          if (matchesWhere(row, where)) return { ...row };
        }
        return null;
      },
      create: async ({ data }) => {
        const now = new Date();
        const row = {
          id: data.id || `staff_${state.staffRoles.size + 1}`,
          firebaseUid: null,
          permissions: [],
          status: 'PENDING_VERIFICATION',
          isVerified: false,
          createdBy: null,
          verifiedBy: null,
          verifiedAt: null,
          updatedBy: null,
          createdAt: now,
          updatedAt: now,
          ...data,
        };
        if (state.staffRoles.has(row.id)) {
          const err = new Error('Unique constraint failed on the fields: (`id`)');
          err.code = 'P2002';
          throw err;
        }
        for (const existing of state.staffRoles.values()) {
          if (existing.email?.toLowerCase() === row.email?.toLowerCase()) {
            const err = new Error('Unique constraint failed on the fields: (`email`)');
            err.code = 'P2002';
            throw err;
          }
          if (row.firebaseUid && existing.firebaseUid === row.firebaseUid) {
            const err = new Error('Unique constraint failed on the fields: (`firebase_uid`)');
            err.code = 'P2002';
            throw err;
          }
        }
        state.staffRoles.set(row.id, row);
        return { ...row };
      },
      update: async ({ where, data }) => {
        const row = state.staffRoles.get(where.id);
        if (!row) throw new Error('StaffRoleConfig not found');
        const nextEmail = data.email !== undefined ? data.email : row.email;
        const nextUid = data.firebaseUid !== undefined ? data.firebaseUid : row.firebaseUid;
        for (const other of state.staffRoles.values()) {
          if (other.id === row.id) continue;
          if (nextEmail && other.email?.toLowerCase() === String(nextEmail).toLowerCase()) {
            const err = new Error('Unique constraint failed on the fields: (`email`)');
            err.code = 'P2002';
            throw err;
          }
          if (nextUid && other.firebaseUid === nextUid) {
            const err = new Error('Unique constraint failed on the fields: (`firebase_uid`)');
            err.code = 'P2002';
            throw err;
          }
        }
        Object.assign(row, data, { updatedAt: new Date() });
        return { ...row };
      },
      upsert: async ({ where, update, create }) => {
        let existing = null;
        for (const row of state.staffRoles.values()) {
          if (where.id && row.id === where.id) existing = row;
          if (where.email && row.email.toLowerCase() === String(where.email).toLowerCase()) existing = row;
        }
        if (existing) {
          return mockPrisma.staffRoleConfig.update({ where: { id: existing.id }, data: update });
        }
        return mockPrisma.staffRoleConfig.create({ data: create });
      },
      delete: async ({ where }) => {
        const existing = state.staffRoles.get(where.id);
        if (!existing) throw new Error('StaffRoleConfig not found');
        state.staffRoles.delete(where.id);
        return { ...existing };
      },
    },
    platformSettingsConfig: {
      findUnique: async ({ where }) => {
        state.counters.settingsFindUniqueCalls += 1;
        const row = state.platformSettings.get(where.id);
        return row ? { ...row } : null;
      },
      upsert: async ({ where, update, create }) => {
        state.counters.settingsUpsertCalls += 1;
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
    flashSaleConfig: {
      findUnique: async ({ where }) => {
        state.counters.flashFindUniqueCalls += 1;
        const row = state.flashSaleConfigs.get(where.id);
        return row ? { ...row } : null;
      },
      upsert: async ({ where, update, create }) => {
        state.counters.flashUpsertCalls += 1;
        const existing = state.flashSaleConfigs.get(where.id);
        if (existing) {
          Object.assign(existing, update, { updatedAt: new Date() });
          return { ...existing };
        }
        const row = {
          id: where.id || 'flash_sale_active',
          featuredProductIds: [],
          minDiscount: 40,
          status: 'ACTIVE',
          createdAt: new Date(),
          updatedAt: new Date(),
          ...create,
        };
        state.flashSaleConfigs.set(row.id, row);
        return { ...row };
      },
    },
    adminAuditLog: {
      create: async ({ data }) => {
        const row = {
          id: `alog_${state.adminAuditLogs.length + 1}`,
          adminEmail: 'admin@meesho.com',
          adminName: 'Admin',
          action: 'GENERAL_ACTION',
          targetType: 'GENERAL',
          targetId: null,
          details: '',
          ipAddress: '127.0.0.1',
          timestamp: new Date(),
          createdAt: new Date(),
          ...data,
        };
        state.adminAuditLogs.push(row);
        return { ...row };
      },
      findMany: async ({ where, take } = {}) => {
        const list = state.adminAuditLogs
          .filter((r) => matchesWhere(r, where))
          .sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
        return take ? list.slice(0, take) : list;
      },
      count: async ({ where } = {}) =>
        state.adminAuditLogs.filter((r) => matchesWhere(r, where)).length,
    },
    storeAuditLog: {
      create: async ({ data }) => {
        const row = {
          id: `saudit_${state.storeAuditLogs.length + 1}`,
          staffId: null,
          staffName: 'Staff Member',
          staffRole: 'STAFF',
          action: 'ACTION',
          resourceType: 'GENERAL',
          resourceId: null,
          description: '',
          metadata: {},
          createdAt: new Date(),
          ...data,
        };
        state.storeAuditLogs.push(row);
        return { ...row };
      },
      findMany: async ({ where, take } = {}) => {
        const list = state.storeAuditLogs
          .filter((r) => matchesWhere(r, where))
          .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
        return take ? list.slice(0, take) : list;
      },
    },
    logisticsExpense: {
      findMany: async () => [],
    },
    storeSpfClaim: {
      create: async ({ data }) => {
        const now = new Date();
        const row = {
          id: data.id || `spf_${state.storeSpfClaims.size + 1}`,
          returnRequestId: null,
          productTitle: 'Returned Item',
          productImage: null,
          claimType: 'WRONG_ITEM',
          claimAmount: 0,
          description: '',
          unboxingProofUrls: [],
          status: 'UNDER_REVIEW',
          compensationUtr: null,
          reviewerNotes: null,
          createdAt: now,
          updatedAt: now,
          ...data,
        };
        state.storeSpfClaims.set(row.id, row);
        return { ...row };
      },
      findUnique: async ({ where }) => {
        const row = state.storeSpfClaims.get(where.id);
        return row ? { ...row } : null;
      },
      findMany: async ({ where } = {}) =>
        Array.from(state.storeSpfClaims.values())
          .filter((r) => matchesWhere(r, where))
          .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
          .map((r) => ({ ...r })),
      update: async ({ where, data }) => {
        const row = state.storeSpfClaims.get(where.id);
        if (!row) throw new Error('StoreSpfClaim not found');
        Object.assign(row, data, { updatedAt: new Date() });
        return { ...row };
      },
      updateMany: async ({ where, data }) => {
        let count = 0;
        for (const row of state.storeSpfClaims.values()) {
          if (matchesWhere(row, where)) {
            Object.assign(row, data, { updatedAt: new Date() });
            count += 1;
          }
        }
        return { count };
      },
    },
    loginOtp: {
      upsert: async ({ where, update, create }) => {
        const existing = state.loginOtps.get(where.email);
        if (existing) {
          Object.assign(existing, update);
          return { ...existing };
        }
        const row = { createdAt: new Date(), attempts: 0, ...create };
        state.loginOtps.set(row.email, row);
        return { ...row };
      },
      findUnique: async ({ where }) => {
        const row = state.loginOtps.get(where.email);
        return row ? { ...row } : null;
      },
      updateMany: async ({ where, data }) => {
        const row = state.loginOtps.get(where.email);
        if (!row || row.otp !== where.otp || row.expiresAt !== where.expiresAt ||
            row.attempts >= where.attempts.lt) return { count: 0 };
        row.attempts += data.attempts.increment;
        return { count: 1 };
      },
      deleteMany: async ({ where }) => {
        const row = state.loginOtps.get(where.email);
        if (!row || row.otp !== where.otp || row.expiresAt !== where.expiresAt ||
            row.attempts >= where.attempts?.lt || row.attempts < where.attempts?.gte) return { count: 0 };
        return { count: Number(state.loginOtps.delete(where.email)) };
      },
      delete: async ({ where }) => {
        const row = state.loginOtps.get(where.email);
        if (!row) throw new Error('LoginOtp not found');
        state.loginOtps.delete(where.email);
        return { ...row };
      },
    },
    codOtpVerification: {
      upsert: async ({ where, update, create }) => {
        const existing = state.codOtps.get(where.lookupKey);
        if (existing) {
          Object.assign(existing, update, { updatedAt: new Date() });
          return { ...existing };
        }
        const row = { id: `cod_${state.codOtps.size + 1}`, attempts: 0, verified: false, ...create };
        state.codOtps.set(where.lookupKey, row);
        return { ...row };
      },
      findUnique: async ({ where }) => state.codOtps.get(where.lookupKey) || null,
      update: async ({ where, data }) => {
        const rec = state.codOtps.get(where.lookupKey);
        if (!rec) throw new Error('CodOtpVerification not found');
        if (data.attempts?.increment !== undefined) rec.attempts += data.attempts.increment;
        return { ...rec };
      },
      delete: async ({ where }) => {
        const rec = state.codOtps.get(where.lookupKey);
        state.codOtps.delete(where.lookupKey);
        return rec || null;
      },
    },
    $executeRawUnsafe: async () => {
      state.counters.rawUnsafeCalls += 1;
      throw new Error('Unexpected $executeRawUnsafe call on migrated persistence model');
    },
    $queryRawUnsafe: async () => {
      state.counters.rawUnsafeCalls += 1;
      throw new Error('Unexpected $queryRawUnsafe call on migrated persistence model');
    },
  };
  mockPrisma.$transaction = async (cb) => cb(mockPrisma);

  return { state, mockPrisma };
}

async function withMockApp(fn) {
  const prevNodeEnv = process.env.NODE_ENV;
  const prevJwtSecret = process.env.JWT_SECRET;
  const prevOwner = process.env.PLATFORM_OWNER_EMAIL;
  process.env.NODE_ENV = 'test';
  process.env.JWT_SECRET = TEST_JWT_SECRET;
  process.env.PLATFORM_OWNER_EMAIL = 'admin@example.test';

  const { state, mockPrisma } = createInMemoryPersistenceEnv();

  const modelKeys = [
    'profile',
    'product',
    'orderItem',
    'returnRequest',
    'wallet',
    'walletTransaction',
    'order',
    'notification',
    'staffRoleConfig',
    'platformSettingsConfig',
    'flashSaleConfig',
    'adminAuditLog',
    'storeAuditLog',
    'storeSpfClaim',
    'logisticsExpense',
    'loginOtp',
    'codOtpVerification',
    '$transaction',
    '$executeRawUnsafe',
    '$queryRawUnsafe',
  ];

  const savedPrisma = {};
  for (const key of modelKeys) {
    savedPrisma[key] = prisma[key];
    prisma[key] = mockPrisma[key];
  }

  const mailMock = mock.method(transporter, 'sendMail', async () => ({ messageId: 'mock_mail_trackb' }));
  const authMock = mock.method(admin, 'auth', () => ({
    verifyIdToken: async (tok) => {
      throw new Error(`Invalid Firebase token: ${tok}`);
    },
  }));

  const app = express();
  app.use(express.json());
  const mounted = express.Router();
  mounted.use('/admin-staff', adminStaffRoutes);
  mounted.use('/admin-settings', adminSettingsRoutes);
  mounted.get('/settings/public', getPublicSettings);
  mounted.use('/admin-audit', adminAuditRoutes);
  mounted.use('/admin-flash-sale', adminFlashSaleRoutes);
  mounted.use('/flash-sale', flashSaleRoutes);
  mounted.use('/admin-returns', adminReturnsRoutes);
  mounted.use('/admin-auth', adminAuthRoutes);
  mounted.use('/user/auth', userAuthRoutes);
  mounted.use('/supplier', supplierRoutes);
  app.use('/api/v1', mounted);

  const tokenFor = (uid, role = 'CUSTOMER') =>
    signServerToken({ uid, sub: uid, role }, { jwtSecret: TEST_JWT_SECRET });

  function request(method, reqPath, { token, headers = {}, body } = {}) {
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
          res.end(JSON.stringify({ success: false, error: 'Not Found' }));
        }
      });
    });
  }

  try {
    await fn({ state, mockPrisma, request, tokenFor });
  } finally {
    mailMock.mock.restore();
    authMock.mock.restore();
    for (const key of modelKeys) {
      prisma[key] = savedPrisma[key];
    }
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;
    if (prevJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevJwtSecret;
    if (prevOwner === undefined) delete process.env.PLATFORM_OWNER_EMAIL;
    else process.env.PLATFORM_OWNER_EMAIL = prevOwner;
  }
}

test('Track B1 static guard: zero runtime JSON file writes or rawUnsafe queries in migrated modules', () => {
  const migratedFiles = [
    'utils/configStore.util.js',
    'controllers/admin/adminStaff.controller.js',
    'controllers/admin/adminSettings.controller.js',
    'controllers/admin/adminFlashSale.controller.js',
    'controllers/flashSale.controller.js',
    'utils/auditLogger.js',
    'controllers/admin/adminAudit.controller.js',
    'controllers/user/userAuth.controller.js',
    'utils/authOtp.util.js',
    'utils/storeAudit.util.js',
    'controllers/admin/adminReturns.controller.js',
    'controllers/admin/adminAuth.controller.js',
  ];

  const forbiddenPatterns = [
    /fs\.writeFileSync/,
    /fs\.writeFile\b/,
    /fs\.promises\.writeFile/,
    /fs\.readFileSync/,
    /staffRolesConfig\.json/,
    /platformSettingsConfig\.json/,
    /flashSaleConfig\.json/,
    /auditLogs\.json/,
    /\$queryRawUnsafe/,
    /\$executeRawUnsafe/,
  ];

  for (const relPath of migratedFiles) {
    const absPath = path.join(SRC_DIR, relPath);
    assert.ok(fs.existsSync(absPath), `Expected migrated file to exist: ${relPath}`);
    const content = fs.readFileSync(absPath, 'utf-8');
    for (const pattern of forbiddenPatterns) {
      assert.equal(
        pattern.test(content),
        false,
        `${relPath} must not match forbidden persistence pattern ${pattern}`
      );
    }
  }

  const supplierContent = fs.readFileSync(
    path.join(SRC_DIR, 'controllers/supplier/supplier.controller.js'),
    'utf-8'
  );
  assert.equal(
    /store_spf_claims/.test(supplierContent),
    false,
    'supplier.controller.js must use prisma.storeSpfClaim instead of raw SQL store_spf_claims'
  );
});

test('configStore.util: idempotent DB upsert seeding, TTL caching, write invalidation & expired flash-sale reset', async () => {
  const configStore = await import('../src/utils/configStore.util.js');
  const { state, mockPrisma } = createInMemoryPersistenceEnv();

  // 1. PlatformSettingsConfig seeds idempotently with commissionRate: 0
  const s1 = await configStore.getPlatformSettingsConfig(mockPrisma);
  assert.equal(s1.commissionRate, 0);
  assert.equal(s1.minPayoutThreshold, 500);
  assert.equal(state.counters.settingsUpsertCalls, 1);

  // 2. Second read hits TTL cache (no duplicate DB findUnique)
  const callsAfterFirst = state.counters.settingsFindUniqueCalls;
  const s2 = await configStore.getPlatformSettingsConfig(mockPrisma);
  assert.equal(s2.commissionRate, 0);
  assert.equal(state.counters.settingsFindUniqueCalls, callsAfterFirst);

  // 3. Write invalidates cache and subsequent read sees updated DB values
  const updated = await configStore.updatePlatformSettingsConfig(
    { minPayoutThreshold: 750, shippingFee: 59, updatedBy: 'Admin QA' },
    mockPrisma
  );
  assert.equal(updated.minPayoutThreshold, 750);
  assert.equal(updated.commissionRate, 0);
  const callsBeforePostWriteRead = state.counters.settingsFindUniqueCalls;
  const s3 = await configStore.getPlatformSettingsConfig(mockPrisma);
  assert.equal(s3.minPayoutThreshold, 750);
  assert.equal(s3.shippingFee, 59);
  assert.equal(state.counters.settingsFindUniqueCalls, callsBeforePostWriteRead + 1);

  // 4. FlashSaleConfig seeds idempotently, caches, and auto-resets expired endTime
  state.flashSaleConfigs.set('flash_sale_active', {
    id: 'flash_sale_active',
    title: 'Midnight Flash Sale',
    subtitle: 'Up to 75% Off',
    bannerBadge: 'Live',
    dealBadge: 'Limited',
    resellerBonusNote: 'Bonus',
    endTime: new Date(Date.now() - 3600_000),
    status: 'ACTIVE',
    minDiscount: 45,
    featuredProductIds: ['prod_1'],
    updatedAt: new Date(),
  });
  const fsReset = await configStore.readFlashSaleConfig(mockPrisma);
  assert.ok(new Date(fsReset.endTime).getTime() > Date.now(), 'Expired flash sale endTime must reset into future');
  assert.equal(fsReset.featuredProductIds[0], 'prod_1');
  assert.ok(state.counters.flashUpsertCalls >= 1, 'Expired reset must persist to DB via upsert');

});

test('adminSettings & wallet: enforces 0% commission default, validation, ADMIN auth, public read & async payout threshold', async () => {
  await withMockApp(async ({ state, request, tokenFor }) => {
    const adminToken = tokenFor('admin_1', 'ADMIN');
    const custToken = tokenFor('cust_1', 'CUSTOMER');

    // Auth boundaries
    assert.equal((await request('GET', '/admin-settings')).status, 401);
    assert.equal((await request('GET', '/admin-settings', { token: custToken })).status, 403);
    assert.equal((await request('PUT', '/admin-settings', { token: custToken, body: { shippingFee: 10 } })).status, 403);

    // Default settings enforce commissionRate === 0
    const getRes = await request('GET', '/admin-settings', { token: adminToken });
    assert.equal(getRes.status, 200);
    assert.equal(getRes.body.data.commissionRate, 0);

    // Numeric & email validation
    assert.equal(
      (await request('PUT', '/admin-settings', { token: adminToken, body: { commissionRate: -1 } })).status,
      400
    );
    assert.equal(
      (await request('PUT', '/admin-settings', { token: adminToken, body: { commissionRate: 150 } })).status,
      400
    );
    assert.equal(
      (await request('PUT', '/admin-settings', { token: adminToken, body: { minPayoutThreshold: -50 } })).status,
      400
    );
    assert.equal(
      (await request('PUT', '/admin-settings', { token: adminToken, body: { supportEmail: 'invalid-email' } })).status,
      400
    );

    // Valid update persists to DB and logs audit trail
    const updRes = await request('PUT', '/admin-settings', {
      token: adminToken,
      body: {
        commissionRate: 0,
        minPayoutThreshold: 1000,
        freeShippingThreshold: 699,
        shippingFee: 69,
        codEnabled: false,
      },
    });
    assert.equal(updRes.status, 200);
    assert.equal(updRes.body.data.minPayoutThreshold, 1000);
    assert.equal(state.platformSettings.get('default').freeShippingThreshold, 699);
    assert.ok(state.adminAuditLogs.some((l) => l.action === 'PLATFORM_SETTINGS_UPDATED'));

    // Public settings endpoint works without auth and does not expose commissionRate
    const pubRes = await request('GET', '/settings/public');
    assert.equal(pubRes.status, 200);
    assert.equal(pubRes.body.data.freeShippingThreshold, 699);
    assert.equal(pubRes.body.data.shippingFee, 69);
    assert.equal(pubRes.body.data.codEnabled, false);
    assert.equal(pubRes.body.data.commissionRate, undefined);

    // Wallet withdrawal honors updated async minPayoutThreshold (1000 > 800 -> 400; 1200 >= 1000 -> 200)
    const callWithdrawal = async (amount) => {
      const req = { user: { id: 'cust_1', role: 'CUSTOMER' }, body: { amount } };
      let code = 200;
      let payload = null;
      const res = {
        status(s) {
          code = s;
          return this;
        },
        json(p) {
          payload = p;
          return this;
        },
      };
      await requestWithdrawal(req, res);
      return { status: code, body: payload };
    };
    const lowWithdraw = await callWithdrawal(800);
    assert.equal(lowWithdraw.status, 400);
    const okWithdraw = await callWithdrawal(1200);
    assert.equal(okWithdraw.status, 200);
  });
});

test('adminStaff & adminAuth: Prisma StaffRoleConfig CRUD, profile sync, verification gate & ADMIN auth', async () => {
  await withMockApp(async ({ state, request, tokenFor }) => {
    const adminToken = tokenFor('admin_1', 'ADMIN');
    const custToken = tokenFor('cust_1', 'CUSTOMER');

    // Auth protection
    assert.equal((await request('GET', '/admin-staff')).status, 401);
    assert.equal((await request('POST', '/admin-staff', { token: custToken, body: { email: 'a@b.com', fullName: 'A' } })).status, 403);

    // Create staff
    const createRes = await request('POST', '/admin-staff', {
      token: adminToken,
      body: { email: 'ops@meesho.com', fullName: 'Ops Lead', role: 'FINANCE_OFFICER' },
    });
    assert.equal(createRes.status, 201);
    const createdId = createRes.body.data.id;
    assert.equal(state.staffRoles.get(createdId).role, 'FINANCE_OFFICER');
    assert.deepEqual(state.staffRoles.get(createdId).permissions, ['finance', 'sellers', 'orders']);

    // Duplicate rejected
    const dupRes = await request('POST', '/admin-staff', {
      token: adminToken,
      body: { email: 'OPS@meesho.com', fullName: 'Ops Dup' },
    });
    assert.equal(dupRes.status, 400);

    // DB ADMIN profile sync on GET
    state.profiles.set('pending_adm_1', {
      id: 'pending_adm_1',
      email: 'pending.adm@meesho.com',
      fullName: 'Pending Admin',
      role: 'ADMIN',
      isActive: true,
      createdAt: new Date(),
    });
    const listRes = await request('GET', '/admin-staff', { token: adminToken });
    assert.equal(listRes.status, 200);
    const syncedPending = listRes.body.data.find((s) => s.email === 'pending.adm@meesho.com');
    assert.ok(syncedPending);
    assert.equal(syncedPending.isVerified, false);
    assert.equal(syncedPending.status, 'PENDING_VERIFICATION');

    // Verify staff member
    const verifyRes = await request('PATCH', `/admin-staff/${syncedPending.id}/verify`, {
      token: adminToken,
      body: { role: 'CATALOG_MODERATOR' },
    });
    assert.equal(verifyRes.status, 200);
    assert.equal(verifyRes.body.data.isVerified, true);
    assert.equal(verifyRes.body.data.role, 'CATALOG_MODERATOR');

    // Update custom permissions & status
    const updateRes = await request('PATCH', `/admin-staff/${createdId}`, {
      token: adminToken,
      body: { role: 'CUSTOM', customPermissions: ['orders', 'audit'], status: 'INACTIVE' },
    });
    assert.equal(updateRes.status, 200);
    assert.deepEqual(updateRes.body.data.permissions, ['orders', 'audit']);
    assert.equal(updateRes.body.data.status, 'INACTIVE');

    // Delete staff
    const delRes = await request('DELETE', `/admin-staff/${createdId}`, { token: adminToken });
    assert.equal(delRes.status, 200);
    assert.equal(state.staffRoles.has(createdId), false);
    assert.ok(state.adminAuditLogs.some((l) => l.action === 'STAFF_MEMBER_DELETED'));

    // adminAuth login gate reads Prisma StaffRoleConfig (blocks pending, allows verified)
    const pendingToken = tokenFor('pending_adm_1', 'ADMIN');
    state.staffRoles.get(syncedPending.id).isVerified = false;
    state.staffRoles.get(syncedPending.id).status = 'PENDING_VERIFICATION';
    const blockedLogin = await request('POST', '/admin-auth/login', { token: pendingToken, body: {} });
    assert.equal(blockedLogin.status, 403);
    assert.equal(blockedLogin.body.code, 'ACCOUNT_PENDING_VERIFICATION');

    state.staffRoles.get(syncedPending.id).isVerified = true;
    state.staffRoles.get(syncedPending.id).status = 'ACTIVE';
    state.staffRoles.get(syncedPending.id).role = 'CATALOG_MODERATOR';
    const okLogin = await request('POST', '/admin-auth/login', { token: pendingToken, body: {} });
    assert.equal(okLogin.status, 200);
    assert.ok(okLogin.body.token);

    state.staffRoles.get(syncedPending.id).status = 'INACTIVE';
    const inactiveLogin = await request('POST', '/admin-auth/login', { token: pendingToken, body: {} });
    assert.equal(inactiveLogin.status, 403);
    assert.equal(inactiveLogin.body.code, 'ACCOUNT_DEACTIVATED');
  });
});

test('flashSale & adminFlashSale: shared DB config sync, expiry reset, and ADMIN route guards', async () => {
  await withMockApp(async ({ state, request, tokenFor }) => {
    const adminToken = tokenFor('admin_1', 'ADMIN');
    const custToken = tokenFor('cust_1', 'CUSTOMER');

    // Public read succeeds; admin & config writes require ADMIN
    const pubInit = await request('GET', '/flash-sale/active');
    assert.equal(pubInit.status, 200);
    assert.equal(pubInit.body.data.status, 'ACTIVE');

    assert.equal((await request('POST', '/flash-sale/config', { body: { title: 'Hacked' } })).status, 401);
    assert.equal((await request('PUT', '/flash-sale/config', { token: custToken, body: { title: 'Hacked' } })).status, 403);
    assert.equal((await request('GET', '/admin-flash-sale')).status, 401);
    assert.equal((await request('PUT', '/admin-flash-sale', { token: custToken, body: { title: 'Hacked' } })).status, 403);

    // Admin updates flash sale with featured product
    const futureIso = new Date(Date.now() + 5 * 3600_000).toISOString();
    const updRes = await request('PUT', '/admin-flash-sale', {
      token: adminToken,
      body: {
        title: 'Diwali Mega Drop',
        minDiscount: 60,
        endTime: futureIso,
        featuredProductIds: ['prod_1'],
      },
    });
    assert.equal(updRes.status, 200);
    assert.equal(updRes.body.data.featuredProducts.length, 1);

    // Public storefront immediately reflects shared DB state
    const pubAfter = await request('GET', '/flash-sale/active');
    assert.equal(pubAfter.status, 200);
    assert.equal(pubAfter.body.data.title, 'Diwali Mega Drop');
    assert.equal(pubAfter.body.data.minDiscount, 60);
    assert.equal(pubAfter.body.data.featuredProducts[0].id, 'prod_1');

    // Admin update via /flash-sale/config succeeds and syncs to /admin-flash-sale
    const directUpd = await request('POST', '/flash-sale/config', {
      token: adminToken,
      body: { title: 'Flash Sync Check', minDiscount: 55 },
    });
    assert.equal(directUpd.status, 200);
    const adminCheck = await request('GET', '/admin-flash-sale', { token: adminToken });
    assert.equal(adminCheck.status, 200);
    assert.equal(adminCheck.body.data.config.title, 'Flash Sync Check');
    assert.equal(adminCheck.body.data.config.minDiscount, 55);

    // Quick extend pushes endTime forward
    const prevEnd = new Date(pubAfter.body.data.endTime).getTime();
    const extRes = await request('POST', '/admin-flash-sale/extend', {
      token: adminToken,
      body: { hours: 4 },
    });
    assert.equal(extRes.status, 200);
    assert.ok(new Date(extRes.body.data.endTime).getTime() >= prevEnd + 3.9 * 3600_000);

    // Expired DB record resets cleanly on read without touching fs
    state.flashSaleConfigs.set('flash_sale_active', {
      ...state.flashSaleConfigs.get('flash_sale_active'),
      endTime: new Date(Date.now() - 60_000),
      status: 'ACTIVE',
    });
    const expiredRead = await request('GET', '/flash-sale/active');
    assert.equal(expiredRead.status, 200);
    assert.ok(new Date(expiredRead.body.data.endTime).getTime() > Date.now());
  });
});

test('auditLogger & adminAudit: Prisma AdminAuditLog persistence, filtering & graceful non-throwing write error', async () => {
  await withMockApp(async ({ state, request, tokenFor }) => {
    const adminToken = tokenFor('admin_1', 'ADMIN');
    const custToken = tokenFor('cust_1', 'CUSTOMER');

    assert.equal((await request('GET', '/admin-audit')).status, 401);
    assert.equal((await request('GET', '/admin-audit', { token: custToken })).status, 403);

    await logAdminAction({
      adminEmail: 'saksham@meesho.com',
      adminName: 'Saksham',
      action: 'PRODUCT_APPROVED',
      targetType: 'CATALOG',
      targetId: 'prod_1',
      details: 'Approved Silk Saree',
    });
    await logAdminAction({
      adminEmail: 'finance@meesho.com',
      adminName: 'Anushka',
      action: 'PAYOUT_SETTLED',
      targetType: 'FINANCE',
      targetId: 'wal_1',
      details: 'Settled payout batch',
    });

    const allRes = await request('GET', '/admin-audit', { token: adminToken });
    assert.equal(allRes.status, 200);
    assert.equal(allRes.body.totalCount, 2);

    const catRes = await request('GET', '/admin-audit?category=FINANCE', { token: adminToken });
    assert.equal(catRes.status, 200);
    assert.equal(catRes.body.totalCount, 1);
    assert.equal(catRes.body.data[0].action, 'PAYOUT_SETTLED');

    const searchRes = await request('GET', '/admin-audit?search=Saree', { token: adminToken });
    assert.equal(searchRes.status, 200);
    assert.equal(searchRes.body.totalCount, 1);
    assert.equal(searchRes.body.data[0].targetId, 'prod_1');

    // Non-throwing when DB create fails
    const savedCreate = prisma.adminAuditLog.create;
    prisma.adminAuditLog.create = async () => {
      throw new Error('DB connection lost');
    };
    const softFail = await logAdminAction({ action: 'FAIL_SAFE' });
    assert.equal(softFail, null);
    prisma.adminAuditLog.create = savedCreate;
  });
});

test('userAuth & authOtp.util: LoginOtp Prisma persistence, BigInt expiry handling & brute-force throttle', async () => {
  await withMockApp(async ({ state, mockPrisma, request }) => {
    // 1. Send OTP stores BigInt expiresAt in prisma.loginOtp without rawUnsafe
    const sendRes = await request('POST', '/user/auth/send-login-otp', {
      body: { email: 'cust1@example.com' },
    });
    assert.equal(sendRes.status, 200);
    assert.equal(state.counters.rawUnsafeCalls, 0);
    const stored = state.loginOtps.get('cust1@example.com');
    assert.ok(stored, 'OTP must persist in prisma.loginOtp');
    assert.equal(typeof stored.expiresAt, 'bigint', 'LoginOtp.expiresAt must be persisted as BigInt');

    // 2. Expired OTP fails with 400 and cleans up LoginOtp
    stored.expiresAt = BigInt(Date.now() - 5000);
    const expRes = await request('POST', '/user/auth/verify-login-otp', {
      body: { email: 'cust1@example.com', otp: sendRes.body.devOtp },
    });
    assert.equal(expRes.status, 400);
    assert.equal(state.loginOtps.has('cust1@example.com'), false);

    // 3. Brute-force throttle locks at 5th invalid attempt (429)
    const sendRes2 = await request('POST', '/user/auth/send-login-otp', {
      body: { email: 'cust1@example.com' },
    });
    for (let i = 0; i < 4; i++) {
      const bad = await request('POST', '/user/auth/verify-login-otp', {
        body: { email: 'cust1@example.com', otp: '000000' },
      });
      assert.equal(bad.status, 400);
    }
    const fifth = await request('POST', '/user/auth/verify-login-otp', {
      body: { email: 'cust1@example.com', otp: '000000' },
    });
    assert.equal(fifth.status, 429);
    assert.equal(state.loginOtps.has('cust1@example.com'), false);

    // 4. Valid OTP succeeds, cleans up LoginOtp & returns JWT
    const sendRes3 = await request('POST', '/user/auth/send-login-otp', {
      body: { email: 'cust1@example.com' },
    });
    const okRes = await request('POST', '/user/auth/verify-login-otp', {
      body: { email: 'cust1@example.com', otp: sendRes3.body.devOtp },
    });
    assert.equal(okRes.status, 200);
    assert.ok(okRes.body.token);
    assert.equal(state.loginOtps.has('cust1@example.com'), false);

    // 5. authOtp.util fallback reads prisma.loginOtp cleanly without $queryRawUnsafe
    await mockPrisma.loginOtp.upsert({
      where: { email: 'cust1@example.com' },
      update: {},
      create: {
        email: 'cust1@example.com',
        otp: '654321',
        fullName: 'Customer One',
        expiresAt: BigInt(Date.now() + 60_000),
      },
    });
    const credentials = { email: 'cust1@example.com', otp: '654321' };
    const verifications = await Promise.all([
      verifyStoredAuthOtp(mockPrisma, credentials),
      verifyStoredAuthOtp(mockPrisma, credentials),
    ]);
    assert.equal(verifications.filter(({ ok }) => ok).length, 1);
    assert.equal(state.counters.rawUnsafeCalls, 0);
  });
});

test('storeAudit.util: Prisma StoreAuditLog persistence, tenant isolation & limit query', async () => {
  await withMockApp(async ({ state }) => {
    await logStoreStaffAction({
      storeId: 'sup_1',
      staffId: 'stf_1',
      staffName: 'Dispatch Lead',
      staffRole: 'DISPATCH_STAFF',
      action: 'LABEL_PRINTED',
      resourceType: 'ORDER',
      resourceId: 'ord_1',
      description: 'Printed shipping label',
      metadata: { copies: 1 },
    });
    await logStoreStaffAction({
      storeId: 'sup_1',
      staffName: 'Inventory Exec',
      action: 'STOCK_UPDATED',
      resourceType: 'PRODUCT',
      resourceId: 'prod_1',
    });
    await logStoreStaffAction({
      storeId: 'sup_2',
      staffName: 'Other Store Staff',
      action: 'OTHER_ACTION',
    });

    const sup1Logs = await getStoreAuditLogs('sup_1', 1);
    assert.equal(sup1Logs.length, 1);
    assert.equal(sup1Logs[0].storeId, 'sup_1');

    const sup1All = await getStoreAuditLogs('sup_1', 50);
    assert.equal(sup1All.length, 2);
    assert.ok(sup1All.every((l) => l.storeId === 'sup_1'));
    assert.equal(state.counters.rawUnsafeCalls, 0);
  });
});

test('supplier & adminReturns SPF Claims: Prisma StoreSpfClaim lifecycle, wallet payout & supplier financial parity', async () => {
  await withMockApp(async ({ state, request, tokenFor }) => {
    const supToken = tokenFor('sup_1', 'SUPPLIER');
    const sup2Token = tokenFor('sup_2', 'SUPPLIER');
    const adminToken = tokenFor('admin_1', 'ADMIN');

    state.orders.push(
      { id: 'ord_1', items: [{ id: 'oi_1', product: { supplierId: 'sup_1' } }] },
      { id: 'ord_2', items: [{ id: 'oi_2', product: { supplierId: 'sup_2' } }] }
    );

    // 1. Supplier submits SPF claim
    const submitRes = await request('POST', '/supplier/returns/spf-claims', {
      token: supToken,
      body: {
        orderId: 'ord_1',
        returnRequestId: 'ret_1',
        productTitle: 'Silk Saree',
        claimType: 'WRONG_ITEM',
        claimAmount: 999,
        description: 'Received brick instead of saree',
        proofUrls: ['https://example.com/proof1.jpg'],
      },
    });
    assert.equal(submitRes.status, 201);
    assert.equal(submitRes.body.claim.status, 'UNDER_REVIEW');
    assert.deepEqual(submitRes.body.claim.proofUrls, ['https://example.com/proof1.jpg']);
    assert.equal(state.returnRequests.get('ret_1').status, 'disputed');
    assert.ok(state.storeAuditLogs.some((l) => l.action === 'SPF_CLAIM_FILED' && l.storeId === 'sup_1'));

    const claimId = submitRes.body.claim.id;

    // 2. Supplier 2 files a separate claim for isolation verification
    await request('POST', '/supplier/returns/spf-claims', {
      token: sup2Token,
      body: {
        orderId: 'ord_2',
        productTitle: 'Beta Shawl',
        claimType: 'DAMAGED',
        claimAmount: 400,
      },
    });

    // Supplier 1 sees only own claims
    const supList = await request('GET', '/supplier/returns/spf-claims', { token: supToken });
    assert.equal(supList.status, 200);
    assert.equal(supList.body.claims.length, 1);
    assert.equal(supList.body.claims[0].id, claimId);
    assert.equal(supList.body.stats.underReview, 1);

    // 3. Admin lists & searches SPF claims with enriched store metadata
    const adminList = await request('GET', '/admin-returns/spf-claims?search=Alpha%20Looms', {
      token: adminToken,
    });
    assert.equal(adminList.status, 200);
    assert.equal(adminList.body.claims.length, 1);
    assert.equal(adminList.body.claims[0].storeName, 'Alpha Looms');
    assert.equal(adminList.body.stats.totalClaims, 2);
    assert.equal(adminList.body.stats.underReview, 2);

    // 4. Admin approves SPF claim -> credits supplier wallet & logs admin audit
    const resolveRes = await request('PATCH', `/admin-returns/spf-claims/${claimId}`, {
      token: adminToken,
      body: {
        action: 'APPROVE',
        approvedAmount: 999,
        utrNumber: 'UTR-SPF-999',
        reviewerNotes: 'Verified unboxing video',
      },
    });
    assert.equal(resolveRes.status, 200);
    assert.equal(resolveRes.body.claim.status, 'APPROVED');
    assert.equal(resolveRes.body.claim.compensationUtr, 'UTR-SPF-999');
    assert.equal(state.wallets.get('sup_1').balance, 999);
    assert.ok(state.adminAuditLogs.some((l) => l.action === 'SPF_CLAIM_APPROVED'));

    // Double-approval prevented
    const doubleApprove = await request('PATCH', `/admin-returns/spf-claims/${claimId}`, {
      token: adminToken,
      body: { action: 'APPROVE', approvedAmount: 999 },
    });
    assert.equal(doubleApprove.status, 400);

    // 5. Supplier settlements reflect approved SPF compensation in withdrawable & settlements
    let settlementPayload = null;
    await getSupplierSettlements(
      { supplierId: 'sup_1', user: { id: 'sup_1' } },
      {
        status() {
          return this;
        },
        json(p) {
          settlementPayload = p;
          return this;
        },
      },
      (err) => {
        throw err;
      }
    );
    assert.equal(settlementPayload.success, true);
    assert.equal(settlementPayload.data.availableWithdrawable, 999);
    assert.equal(settlementPayload.data.nextPayoutAmount, 999);
    assert.ok(
      settlementPayload.data.settlements.some(
        (s) => s.commissionRate === '0% (SPF)' && s.netAmount === 999
      )
    );
    assert.equal(state.counters.rawUnsafeCalls, 0);
  });
});

test('Fix Round 1 - SPF Claim state guards: blocks APPROVED -> REJECT, concurrent REJECT after APPROVED, and allows UNDER_REVIEW -> REJECT', async () => {
  await withMockApp(async ({ state, request, tokenFor }) => {
    const supToken = tokenFor('sup_1', 'SUPPLIER');
    const adminToken = tokenFor('admin_1', 'ADMIN');

    state.orders.push(
      { id: 'ord_rej_1', items: [{ id: 'oi_rej_1', product: { supplierId: 'sup_1' } }] },
      { id: 'ord_app_1', items: [{ id: 'oi_app_1', product: { supplierId: 'sup_1' } }] },
      { id: 'ord_race_1', items: [{ id: 'oi_race_1', product: { supplierId: 'sup_1' } }] }
    );

    // 1. UNDER_REVIEW -> REJECT succeeds cleanly without crediting wallet
    const submitRejectRes = await request('POST', '/supplier/returns/spf-claims', {
      token: supToken,
      body: {
        orderId: 'ord_rej_1',
        productTitle: 'Rejected Saree',
        claimType: 'DAMAGED',
        claimAmount: 450,
      },
    });
    assert.equal(submitRejectRes.status, 201);
    const rejClaimId = submitRejectRes.body.claim.id;

    const rejectOkRes = await request('PATCH', `/admin-returns/spf-claims/${rejClaimId}`, {
      token: adminToken,
      body: { action: 'REJECT', reviewerNotes: 'Unboxing video missing' },
    });
    assert.equal(rejectOkRes.status, 200);
    assert.equal(rejectOkRes.body.claim.status, 'REJECTED');
    assert.equal(state.storeSpfClaims.get(rejClaimId).status, 'REJECTED');
    assert.equal(state.wallets.get('sup_1').balance, 0);

    // 2. APPROVED -> REJECT is blocked with 400 (cannot transition APPROVED -> REJECTED -> APPROVED to double-credit)
    const submitAppRes = await request('POST', '/supplier/returns/spf-claims', {
      token: supToken,
      body: {
        orderId: 'ord_app_1',
        productTitle: 'Approved Kurti',
        claimType: 'WRONG_ITEM',
        claimAmount: 700,
      },
    });
    assert.equal(submitAppRes.status, 201);
    const appClaimId = submitAppRes.body.claim.id;

    const approveRes = await request('PATCH', `/admin-returns/spf-claims/${appClaimId}`, {
      token: adminToken,
      body: { action: 'APPROVE', approvedAmount: 700, utrNumber: 'UTR-700' },
    });
    assert.equal(approveRes.status, 200);
    assert.equal(state.wallets.get('sup_1').balance, 700);

    const approveToRejectRes = await request('PATCH', `/admin-returns/spf-claims/${appClaimId}`, {
      token: adminToken,
      body: { action: 'REJECT', reviewerNotes: 'Attempt post-approval reject' },
    });
    assert.equal(approveToRejectRes.status, 400);
    assert.equal(state.storeSpfClaims.get(appClaimId).status, 'APPROVED');
    assert.equal(state.wallets.get('sup_1').balance, 700);

    // 3. Concurrent REJECT racing against APPROVE after pre-tx findUnique reads UNDER_REVIEW
    const raceClaimRes = await request('POST', '/supplier/returns/spf-claims', {
      token: supToken,
      body: {
        orderId: 'ord_race_1',
        productTitle: 'Race Item',
        claimType: 'MISSING_ITEM',
        claimAmount: 300,
      },
    });
    assert.equal(raceClaimRes.status, 201);
    const raceClaimId = raceClaimRes.body.claim.id;

    const origFindUnique = prisma.storeSpfClaim.findUnique;
    let simulatedApproveRan = false;
    prisma.storeSpfClaim.findUnique = async (args) => {
      const row = await origFindUnique(args);
      if (!simulatedApproveRan && row && row.id === raceClaimId) {
        simulatedApproveRan = true;
        // Simulate concurrent APPROVE committing before this REJECT enters $transaction
        state.storeSpfClaims.get(raceClaimId).status = 'APPROVED';
        state.wallets.get('sup_1').balance += 300;
      }
      return row;
    };

    try {
      let raceStatus = 200;
      let raceBody = null;
      await resolveSpfClaim(
        {
          params: { id: raceClaimId },
          body: { action: 'REJECT', reviewerNotes: 'Concurrent reject' },
          user: { email: 'admin@meesho.com', fullName: 'Admin' },
        },
        {
          status(code) {
            raceStatus = code;
            return this;
          },
          json(payload) {
            raceBody = payload;
            return this;
          },
        }
      );
      assert.equal(raceStatus, 400, 'Concurrent REJECT after APPROVED must fail with 400');
      assert.equal(raceBody.success, false);
      assert.equal(state.storeSpfClaims.get(raceClaimId).status, 'APPROVED');
      assert.equal(state.wallets.get('sup_1').balance, 1000);
    } finally {
      prisma.storeSpfClaim.findUnique = origFindUnique;
    }
  });
});

test('Fix Round 1 - StaffRoleConfig firebaseUid unique collision handled cleanly in getStaffList and createStaffMember', async () => {
  await withMockApp(async ({ state, request, tokenFor }) => {
    const adminToken = tokenFor('admin_1', 'ADMIN');

    // Seed an existing staff entry with firebaseUid 'uid_shared_99' and old email
    state.staffRoles.set('staff_uid_shared_99', {
      id: 'staff_uid_shared_99',
      firebaseUid: 'uid_shared_99',
      email: 'old.staff@meesho.com',
      fullName: 'Existing UID Staff',
      role: 'SUPPORT_AGENT',
      permissions: ['orders', 'returns', 'support'],
      status: 'ACTIVE',
      isVerified: true,
      createdAt: new Date('2026-01-10T00:00:00Z'),
      updatedAt: new Date('2026-01-10T00:00:00Z'),
    });

    // Corresponding ADMIN profile has the same id ('uid_shared_99') but a mismatched email
    state.profiles.set('uid_shared_99', {
      id: 'uid_shared_99',
      email: 'new.email@meesho.com',
      fullName: 'New Email Admin',
      role: 'ADMIN',
      isActive: true,
      createdAt: new Date('2026-01-11T00:00:00Z'),
    });

    // 1. getStaffList must match by email OR firebaseUid and NOT throw P2002 500
    const listRes = await request('GET', '/admin-staff', { token: adminToken });
    assert.equal(listRes.status, 200);
    assert.ok(listRes.body.data.some((s) => s.firebaseUid === 'uid_shared_99'));

    // 2. createStaffMember with mismatched email resolving to existing firebaseUid returns 400 (not 500 P2002)
    const createConflictRes = await request('POST', '/admin-staff', {
      token: adminToken,
      body: {
        email: 'new.email@meesho.com',
        fullName: 'Conflict Staff',
        role: 'FINANCE_OFFICER',
      },
    });
    assert.equal(createConflictRes.status, 400);
    assert.equal(createConflictRes.body.success, false);
  });
});

test('Fix Round 1 - adminFinance.getFinanceOverview async commissionRate === 0, flashSale validation, configStore epoch/P2002 & sendLoginOtp guard', async () => {
  const configStore = await import('../src/utils/configStore.util.js');
  configStore.clearConfigCache();

  // 1. configStore.util upsertIdempotent P2002 fallback & writeGeneration monotonic cache epoch
  let slowReadFinish = null;
  const slowReadStarted = new Promise((resolve) => {
    slowReadFinish = resolve;
  });
  let findUniqueCount = 0;
  let dbCommission = 0;
  const raceDelegate = {
    findUnique: async () => {
      findUniqueCount += 1;
      if (findUniqueCount === 1) {
        // First slow read returns stale value AFTER concurrent write completes
        await slowReadStarted;
        return { id: 'default', commissionRate: 0, minPayoutThreshold: 500 };
      }
      return { id: 'default', commissionRate: dbCommission, minPayoutThreshold: 900 };
    },
    upsert: async ({ update, create }) => {
      if (update && update.commissionRate !== undefined) {
        dbCommission = update.commissionRate;
      }
      return {
        id: 'default',
        commissionRate: dbCommission,
        minPayoutThreshold: update?.minPayoutThreshold ?? create?.minPayoutThreshold ?? 900,
      };
    },
  };
  const racePrisma = { platformSettingsConfig: raceDelegate };

  const slowReadPromise = configStore.getPlatformSettingsConfig(racePrisma);
  // Wait a microtask so slowReadPromise is blocked inside findUnique #1
  await Promise.resolve();
  await configStore.updatePlatformSettingsConfig(
    { commissionRate: 4, minPayoutThreshold: 900 },
    racePrisma
  );
  slowReadFinish();
  await slowReadPromise;

  // Next read MUST NOT return stale cached commissionRate: 0 from slowReadPromise
  const freshAfterRace = await configStore.getPlatformSettingsConfig(racePrisma);
  assert.equal(freshAfterRace.commissionRate, 4);

  // P2002 fallback inside upsertIdempotent via findUnique
  const p2002Delegate = {
    findUnique: async () => null,
    upsert: async () => {
      const err = new Error('Unique constraint');
      err.code = 'P2002';
      p2002Delegate.findUnique = async () => ({ id: 'default', commissionRate: 0, minPayoutThreshold: 500 });
      throw err;
    },
  };
  const seededAfterP2002 = await configStore.getPlatformSettingsConfig({
    platformSettingsConfig: p2002Delegate,
  });
  assert.equal(seededAfterP2002.commissionRate, 0);

  // 2. buildFlashSaleUpdatePayload validation
  const baseSale = configStore.getDefaultFlashSaleConfig();
  assert.ok(buildFlashSaleUpdatePayload(baseSale, { minDiscount: 12.5 }).error);
  assert.ok(buildFlashSaleUpdatePayload(baseSale, { minDiscount: -1 }).error);
  assert.ok(buildFlashSaleUpdatePayload(baseSale, { minDiscount: 101 }).error);
  assert.ok(buildFlashSaleUpdatePayload(baseSale, { minDiscount: '   ' }).error);
  assert.ok(buildFlashSaleUpdatePayload(baseSale, { title: 12345 }).error);
  assert.ok(buildFlashSaleUpdatePayload(baseSale, { status: { invalid: true } }).error);

  const validFlash = buildFlashSaleUpdatePayload(baseSale, {
    title: '  Weekend Sale  ',
    minDiscount: 0,
    featuredProductIds: [' prod_1 ', '', '   ', null, 99, 'prod_2'],
  }, { trimStrings: true });
  assert.equal(validFlash.error, undefined);
  assert.equal(validFlash.payload.title, 'Weekend Sale');
  assert.equal(validFlash.payload.minDiscount, 0);
  assert.deepEqual(validFlash.payload.featuredProductIds, ['prod_1', 'prod_2']);

  // 3. adminFinance.getFinanceOverview reads commissionRate === 0 asynchronously & sendLoginOtp guards undefined body
  await withMockApp(async ({ state, request, tokenFor }) => {
    const adminToken = tokenFor('admin_1', 'ADMIN');
    state.orders.push({ id: 'ord_fin_1', totalAmount: 10000, paymentStatus: 'PAID' });

    let finStatus = 200;
    let finBody = null;
    await getFinanceOverview(
      { query: {} },
      {
        status(code) {
          finStatus = code;
          return this;
        },
        json(payload) {
          finBody = payload;
          return this;
        },
      }
    );
    assert.equal(finStatus, 200);
    assert.equal(finBody.success, true);
    assert.equal(finBody.stats.grossMarketplaceVolume, 10000);
    assert.equal(finBody.stats.platformCommissions, 0);

    // Flash sale HTTP route rejects float/negative minDiscount with 400
    const floatFlashRes = await request('PUT', '/admin-flash-sale', {
      token: adminToken,
      body: { minDiscount: 15.5 },
    });
    assert.equal(floatFlashRes.status, 400);

    const negFlashRes = await request('PUT', '/admin-flash-sale', {
      token: adminToken,
      body: { minDiscount: -5 },
    });
    assert.equal(negFlashRes.status, 400);

    // sendLoginOtp guards undefined req.body cleanly with 400
    let otpStatus = 200;
    let otpBody = null;
    await sendLoginOtp(
      { body: undefined },
      {
        status(code) {
          otpStatus = code;
          return this;
        },
        json(payload) {
          otpBody = payload;
          return this;
        },
      }
    );
    assert.equal(otpStatus, 400);
    assert.ok(otpBody.error);
  });
});
