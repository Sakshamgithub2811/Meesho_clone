import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { Duplex } from 'node:stream';
import crypto from 'node:crypto';
import express from 'express';
import bcrypt from 'bcryptjs';
import { mock } from 'node:test';

import prisma from '../src/config/prisma.js';
import admin from '../src/config/firebaseAdmin.js';
import transporter from '../src/config/emailTransporter.js';
import redisClient from '../src/config/redisClient.js';
import orderRoutes from '../src/routes/order.routes.js';
import walletRoutes from '../src/routes/wallet.routes.js';
import paymentRoutes from '../src/routes/payment.routes.js';
import { paymentGateway } from '../src/controllers/payment.controller.js';
import dropshipperRoutes from '../src/routes/dropshipper/dropshipper.routes.js';
import returnRoutes from '../src/routes/return.routes.js';
import supplierAuthRoutes from '../src/routes/supplier/supplierAuth.routes.js';
import authRoutes from '../src/routes/auth.routes.js';
import userAuthRoutes from '../src/routes/user/userAuth.routes.js';
import adminAuthRoutes from '../src/routes/admin/adminAuth.routes.js';
import affiliateAuthRoutes from '../src/routes/affiliate/affiliateAuth.routes.js';
import { signServerToken, verifyBearerToken } from '../src/utils/tokenVerifier.util.js';

test.after(async () => {
  try {
    if (redisClient?.isOpen) {
      await redisClient.quit();
    } else if (redisClient?.destroy) {
      redisClient.destroy();
    }
  } catch {
    // ignore cleanup error in offline test env
  }
});

const TEST_JWT_SECRET = 'track-a2-route-ownership-test-secret-32c';

function createInitialDbState() {
  const profiles = new Map([
    [
      'cust_a',
      {
        id: 'cust_a',
        email: 'cust_a@example.com',
        phone: '9111111111',
        fullName: 'Customer Alpha',
        role: 'CUSTOMER',
        isActive: true,
        isDeleted: false,
        bankDetails: null,
        createdAt: new Date('2026-01-01T00:00:00Z'),
      },
    ],
    [
      'cust_b',
      {
        id: 'cust_b',
        email: 'cust_b@example.com',
        phone: '9222222222',
        fullName: 'Customer Beta',
        role: 'CUSTOMER',
        isActive: true,
        isDeleted: false,
        bankDetails: null,
        createdAt: new Date('2026-01-02T00:00:00Z'),
      },
    ],
    [
      'reseller_a',
      {
        id: 'reseller_a',
        email: 'reseller_a@example.com',
        phone: '9333333333',
        fullName: 'Reseller Alpha',
        role: 'RESELLER',
        isActive: true,
        isDeleted: false,
        bankDetails: { bankName: 'HDFC', accountNumber: '1234567890' },
        createdAt: new Date('2026-01-03T00:00:00Z'),
      },
    ],
    [
      'drop_a',
      {
        id: 'drop_a',
        email: 'drop_a@store.com',
        phone: '9444444444',
        fullName: 'Dropshipper Alpha',
        storeName: 'Alpha Boutique',
        role: 'DROPSHIPPER',
        isActive: true,
        isDeleted: false,
        bankDetails: { bankName: 'ICICI', accountNumber: '9988776655', ifscCode: 'ICIC0000123' },
        createdAt: new Date('2026-01-04T00:00:00Z'),
      },
    ],
    [
      'drop_b',
      {
        id: 'drop_b',
        email: 'drop_b@store.com',
        phone: '9555555555',
        fullName: 'Dropshipper Beta',
        storeName: 'Beta Trends',
        role: 'DROPSHIPPER',
        isActive: true,
        isDeleted: false,
        bankDetails: { bankName: 'SBI', accountNumber: '1122334455', ifscCode: 'SBIN0000456' },
        createdAt: new Date('2026-01-05T00:00:00Z'),
      },
    ],
    [
      'sup_a',
      {
        id: 'sup_a',
        email: 'sup_a@factory.com',
        phone: '9666666666',
        fullName: 'Supplier Alpha',
        storeName: 'Alpha Textiles',
        role: 'SUPPLIER',
        supplierRole: 'OWNER',
        approvalStatus: 'APPROVED',
        permissions: ['orders', 'inventory'],
        passwordHash: bcrypt.hashSync('SecretPass@123', 4),
        isActive: true,
        isDeleted: false,
        createdAt: new Date('2026-01-06T00:00:00Z'),
      },
    ],
    [
      'sup_b',
      {
        id: 'sup_b',
        email: 'sup_b@factory.com',
        phone: '9777777777',
        fullName: 'Supplier Beta',
        storeName: 'Beta Textiles',
        role: 'SUPPLIER',
        supplierRole: 'OWNER',
        approvalStatus: 'APPROVED',
        permissions: ['orders', 'inventory'],
        isActive: true,
        isDeleted: false,
        createdAt: new Date('2026-01-07T00:00:00Z'),
      },
    ],
    [
      'driver_a',
      {
        id: 'driver_a',
        email: 'driver_a@logistics.com',
        phone: '9888888888',
        fullName: 'Driver Alpha',
        role: 'DRIVER',
        isActive: true,
        isDeleted: false,
        createdAt: new Date('2026-01-08T00:00:00Z'),
      },
    ],
    [
      'admin_1',
      {
        id: 'admin_1',
        email: 'configured-owner@example.test',
        phone: '9999999999',
        fullName: 'Platform Admin',
        role: 'ADMIN',
        isActive: true,
        isDeleted: false,
        createdAt: new Date('2026-01-09T00:00:00Z'),
      },
    ],
    [
      'super_admin_1',
      {
        id: 'super_admin_1',
        email: 'superadmin@example.com',
        phone: '9999999998',
        fullName: 'Super Admin',
        role: 'SUPER_ADMIN',
        isActive: true,
        isDeleted: false,
        createdAt: new Date('2026-01-09T01:00:00Z'),
      },
    ],
    [
      'pending_admin_1',
      {
        id: 'pending_admin_1',
        email: 'pending_admin@example.com',
        phone: '9999999997',
        fullName: 'Pending Admin',
        role: 'ADMIN',
        isActive: true,
        isDeleted: false,
        createdAt: new Date('2026-01-09T01:30:00Z'),
      },
    ],
    [
      'staff_sup_a',
      {
        id: 'staff_sup_a',
        email: 'staff_a@factory.com',
        phone: '9666666661',
        fullName: 'Staff Alpha',
        role: 'SUPPLIER',
        supplierRole: 'MANAGER',
        parentSupplierId: 'sup_a',
        approvalStatus: 'APPROVED',
        permissions: ['orders'],
        isActive: true,
        isDeleted: false,
        createdAt: new Date('2026-01-09T02:00:00Z'),
      },
    ],
    [
      'sup_suspended',
      {
        id: 'sup_suspended',
        email: 'sup_suspended@factory.com',
        phone: '9666666662',
        fullName: 'Suspended Supplier',
        role: 'SUPPLIER',
        supplierRole: 'OWNER',
        approvalStatus: 'APPROVED',
        isActive: false,
        isDeleted: false,
        createdAt: new Date('2026-01-09T03:00:00Z'),
      },
    ],
    [
      'staff_suspended',
      {
        id: 'staff_suspended',
        email: 'staff_susp@factory.com',
        phone: '9666666663',
        fullName: 'Staff Under Suspended Parent',
        role: 'SUPPLIER',
        supplierRole: 'MANAGER',
        parentSupplierId: 'sup_suspended',
        approvalStatus: 'APPROVED',
        isActive: true,
        isDeleted: false,
        createdAt: new Date('2026-01-09T04:00:00Z'),
      },
    ],
    [
      'sup_rejected',
      {
        id: 'sup_rejected',
        email: 'sup_rejected@factory.com',
        phone: '9666666664',
        fullName: 'Rejected Supplier',
        role: 'SUPPLIER',
        supplierRole: 'OWNER',
        approvalStatus: 'REJECTED',
        isActive: true,
        isDeleted: false,
        createdAt: new Date('2026-01-09T05:00:00Z'),
      },
    ],
    [
      'staff_rejected',
      {
        id: 'staff_rejected',
        email: 'staff_rej@factory.com',
        phone: '9666666665',
        fullName: 'Staff Under Rejected Parent',
        role: 'SUPPLIER',
        supplierRole: 'MANAGER',
        parentSupplierId: 'sup_rejected',
        approvalStatus: 'APPROVED',
        isActive: true,
        isDeleted: false,
        createdAt: new Date('2026-01-09T06:00:00Z'),
      },
    ],
    [
      'staff_unclaimed_1',
      {
        id: 'staff_unclaimed_1',
        email: 'staff_unclaimed@factory.com',
        phone: '9666666667',
        fullName: 'Unclaimed Staff',
        role: 'SUPPLIER',
        supplierRole: 'MANAGER',
        parentSupplierId: 'sup_a',
        approvalStatus: 'APPROVED',
        passwordHash: bcrypt.hashSync('StaffPass@123', 4),
        isActive: true,
        isDeleted: false,
        createdAt: new Date('2026-01-09T07:00:00Z'),
      },
    ],
    [
      'sup_nopass',
      {
        id: 'sup_nopass',
        email: 'sup_nopass@factory.com',
        phone: '9666666668',
        fullName: 'No Password Supplier',
        role: 'SUPPLIER',
        supplierRole: 'OWNER',
        approvalStatus: 'APPROVED',
        passwordHash: null,
        isActive: true,
        isDeleted: false,
        createdAt: new Date('2026-01-09T08:00:00Z'),
      },
    ],
    [
      'cust_no_email',
      {
        id: 'cust_no_email',
        email: null,
        phone: '9000090000',
        fullName: 'Phone Only Customer',
        role: 'CUSTOMER',
        isActive: true,
        isDeleted: false,
        createdAt: new Date('2026-01-09T09:00:00Z'),
      },
    ],
  ]);

  const products = new Map([
    [
      'prod_1',
      {
        id: 'prod_1',
        title: 'Cotton Kurti',
        price: 499,
        stock: 25,
        supplierId: 'sup_a',
        images: ['https://example.com/kurti.jpg'],
        isActive: true,
        isDeleted: false,
      },
    ],
  ]);

  const orders = new Map([
    [
      'ord_cust_a_1',
      {
        id: 'ord_cust_a_1',
        userId: 'cust_a',
        totalAmount: 499,
        shippingAddress: { name: 'Customer Alpha', phone: '9111111111', email: 'cust_a@example.com' },
        paymentMethod: 'COD',
        paymentStatus: 'PENDING',
        orderStatus: 'ORDERED',
        isDeleted: false,
        createdAt: new Date('2026-02-01T00:00:00Z'),
        updatedAt: new Date('2026-02-01T00:00:00Z'),
        items: [
          {
            id: 'oi_1',
            orderId: 'ord_cust_a_1',
            productId: 'prod_1',
            quantity: 1,
            price: 499,
            size: 'M',
            itemStatus: 'ORDERED',
          },
        ],
        deliveryTask: { id: 'dt_1', orderId: 'ord_cust_a_1', driverId: 'driver_a', status: 'assigned' },
        logisticsShipments: [],
        returnRequest: null,
      },
    ],
    [
      'ord_cust_b_1',
      {
        id: 'ord_cust_b_1',
        userId: 'cust_b',
        totalAmount: 999,
        shippingAddress: { name: 'Customer Beta', phone: '9222222222', email: 'cust_b@example.com' },
        paymentMethod: 'UPI',
        paymentStatus: 'PAID',
        orderStatus: 'ORDERED',
        isDeleted: false,
        createdAt: new Date('2026-02-02T00:00:00Z'),
        updatedAt: new Date('2026-02-02T00:00:00Z'),
        items: [
          {
            id: 'oi_2',
            orderId: 'ord_cust_b_1',
            productId: 'prod_1',
            quantity: 2,
            price: 499,
            size: 'L',
            itemStatus: 'ORDERED',
          },
        ],
        deliveryTask: null,
        logisticsShipments: [],
        returnRequest: null,
      },
    ],
    [
      'aabbccdd-1111-2222-3333-444455556666',
      {
        id: 'aabbccdd-1111-2222-3333-444455556666',
        userId: 'drop_b',
        totalAmount: 1200,
        shippingAddress: {
          fullName: 'Victim Buyer',
          phone: '9000000001',
          wholesaleCost: 600,
          shippingFee: 60,
          dropshipperMargin: 540,
          productName: 'Silk Saree',
        },
        paymentMethod: 'COD',
        paymentStatus: 'PENDING',
        orderStatus: 'ORDERED',
        isDeleted: false,
        createdAt: new Date('2026-02-03T00:00:00Z'),
        updatedAt: new Date('2026-02-03T00:00:00Z'),
        items: [],
        deliveryTask: null,
        logisticsShipments: [],
        returnRequest: null,
      },
    ],
    [
      '11223344-aaaa-bbbb-cccc-ddddeeeeffff',
      {
        id: '11223344-aaaa-bbbb-cccc-ddddeeeeffff',
        userId: 'drop_a',
        totalAmount: 1000,
        shippingAddress: {
          fullName: 'Alpha Buyer',
          phone: '9000000002',
          wholesaleCost: 500,
          shippingFee: 60,
          dropshipperMargin: 440,
          productName: 'Kurti Set',
        },
        paymentMethod: 'COD',
        paymentStatus: 'PENDING',
        orderStatus: 'ORDERED',
        isDeleted: false,
        createdAt: new Date('2026-02-04T00:00:00Z'),
        updatedAt: new Date('2026-02-04T00:00:00Z'),
        items: [],
        deliveryTask: null,
        logisticsShipments: [],
        returnRequest: null,
      },
    ],
    [
      'ord_no_email',
      {
        id: 'ord_no_email',
        userId: 'cust_no_email',
        totalAmount: 399,
        shippingAddress: {
          name: 'Phone Only Customer',
          phone: '9000090000',
        },
        paymentMethod: 'COD',
        paymentStatus: 'PENDING',
        orderStatus: 'ORDERED',
        isDeleted: false,
        createdAt: new Date('2026-02-05T00:00:00Z'),
        updatedAt: new Date('2026-02-05T00:00:00Z'),
        items: [],
        deliveryTask: null,
        logisticsShipments: [],
        returnRequest: null,
      },
    ],
  ]);

  const wallets = new Map([
    ['cust_a', { id: 'wal_cust_a', userId: 'cust_a', balance: 250, pending: 0 }],
    ['cust_b', { id: 'wal_cust_b', userId: 'cust_b', balance: 5000, pending: 0 }],
    ['reseller_a', { id: 'wal_res_a', userId: 'reseller_a', balance: 1500, pending: 0 }],
    ['drop_a', { id: 'wal_drop_a', userId: 'drop_a', balance: 8000, pending: 0 }],
    ['drop_b', { id: 'wal_drop_b', userId: 'drop_b', balance: 12000, pending: 0 }],
  ]);

  const walletTransactions = [];
  const kycApplications = new Map([
    ['kyc_drop_a', { id: 'kyc_drop_a', userId: 'drop_a', type: 'dropshipper', status: 'APPROVED', documents: {} }],
    ['kyc_drop_b', { id: 'kyc_drop_b', userId: 'drop_b', type: 'dropshipper', status: 'APPROVED', documents: {} }],
  ]);
  const supportTickets = new Map([
    [
      'tck_drop_b_1',
      {
        id: 'tck_drop_b_1',
        userId: 'drop_b',
        subject: 'Beta Dispute',
        description: JSON.stringify({ messages: [] }),
        category: 'COURIER_DELAY',
        priority: 'high',
        status: 'OPEN',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ],
    [
      'abcdef12-0000-0000-0000-000000000001',
      {
        id: 'abcdef12-0000-0000-0000-000000000001',
        userId: 'drop_b',
        subject: 'Beta Colliding Prefix',
        description: JSON.stringify({ messages: [] }),
        category: 'COURIER_DELAY',
        priority: 'high',
        status: 'OPEN',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ],
    [
      'abcdef12-0000-0000-0000-000000000002',
      {
        id: 'abcdef12-0000-0000-0000-000000000002',
        userId: 'drop_a',
        subject: 'Alpha Colliding Prefix',
        description: JSON.stringify({ messages: [] }),
        category: 'COURIER_DELAY',
        priority: 'high',
        status: 'OPEN',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ],
  ]);
  const notifications = new Map([
    [
      'notif_drop_b_1',
      {
        id: 'notif_drop_b_1',
        userId: 'drop_b',
        title: 'Beta Alert',
        body: 'Beta private notice',
        type: 'system',
        isRead: false,
        createdAt: new Date(),
      },
    ],
  ]);
  const storeIntegrations = new Map();
  const webhookLogs = [];
  const marginConfigs = new Map();
  const loginOtps = new Map();
  const codOtps = new Map();
  const firebaseTokens = new Map();
  const staffRoles = new Map();
  const platformSettings = new Map();
  const adminAuditLogs = [];
  const storeAuditLogs = [];

  return {
    profiles,
    products,
    orders,
    wallets,
    walletTransactions,
    kycApplications,
    supportTickets,
    notifications,
    storeIntegrations,
    webhookLogs,
    marginConfigs,
    loginOtps,
    codOtps,
    firebaseTokens,
    staffRoles,
    platformSettings,
    adminAuditLogs,
    storeAuditLogs,
  };
}

function matchesStringFilter(value, filter) {
  if (filter === undefined) return true;
  if (filter && typeof filter === 'object') {
    if (Array.isArray(filter.path) && 'equals' in filter) {
      let curr = value;
      for (const seg of filter.path) {
        curr = curr && typeof curr === 'object' ? curr[seg] : undefined;
      }
      return curr === filter.equals;
    }
    if (Array.isArray(filter.in)) return filter.in.includes(value);
    if (filter.not !== undefined) return value !== filter.not;
    if ('gt' in filter) {
      const a = value instanceof Date ? value.getTime() : Number(new Date(value));
      const b = filter.gt instanceof Date ? filter.gt.getTime() : Number(new Date(filter.gt));
      return a > b;
    }
    if ('gte' in filter) return Number(value) >= Number(filter.gte);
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
    if (key === 'returnRequest' && val && typeof val === 'object' && 'isNot' in val) {
      if (val.isNot === null && !row.returnRequest) return false;
      continue;
    }
    if (!matchesStringFilter(row[key], val)) return false;
  }
  return true;
}

function hydrateOrder(state, order) {
  if (!order) return null;
  const items = (order.items || []).map((it) => ({
    ...it,
    product: state.products.get(it.productId) || it.product || null,
  }));
  return {
    ...order,
    items,
    user: state.profiles.get(order.userId) || order.user || null,
  };
}

function hydrateProfile(state, profile) {
  if (!profile) return null;
  const wallet = state.wallets.get(profile.id) || null;
  const txns = wallet ? state.walletTransactions.filter((t) => t.walletId === wallet.id) : [];
  const tickets = Array.from(state.supportTickets.values()).filter((t) => t.userId === profile.id);
  const kycs = Array.from(state.kycApplications.values()).filter((k) => k.userId === profile.id);
  return {
    ...profile,
    wallet: wallet ? { ...wallet, transactions: txns } : null,
    supportTickets: tickets,
    kycApplications: kycs,
    _count: {
      orders: Array.from(state.orders.values()).filter((o) => o.userId === profile.id).length,
      wishlist: 0,
      cart: 0,
    },
  };
}

async function withMockServer(fn) {
  const state = createInitialDbState();
  const prevNodeEnv = process.env.NODE_ENV;
  const prevJwtSecret = process.env.JWT_SECRET;
  const prevOwnerEmail = process.env.PLATFORM_OWNER_EMAIL;
  const prevRzpKey = process.env.RAZORPAY_KEY_ID;
  const prevRzpSecret = process.env.RAZORPAY_KEY_SECRET;
  process.env.NODE_ENV = 'test';
  process.env.JWT_SECRET = TEST_JWT_SECRET;
  process.env.PLATFORM_OWNER_EMAIL = 'configured-owner@example.test';
  process.env.RAZORPAY_KEY_ID = 'rzp_test_mock_key';
  process.env.RAZORPAY_KEY_SECRET = 'rzp_test_mock_secret';

  const savedPrisma = {
    profile: prisma.profile,
    product: prisma.product,
    category: prisma.category,
    order: prisma.order,
    orderItem: prisma.orderItem,
    cartItem: prisma.cartItem,
    wallet: prisma.wallet,
    walletTransaction: prisma.walletTransaction,
    returnRequest: prisma.returnRequest,
    supportTicket: prisma.supportTicket,
    kYCApplication: prisma.kYCApplication,
    storeIntegration: prisma.storeIntegration,
    webhookLog: prisma.webhookLog,
    dropshipperMarginConfig: prisma.dropshipperMarginConfig,
    notification: prisma.notification,
    deliveryTask: prisma.deliveryTask,
    referral: prisma.referral,
    coupon: prisma.coupon,
    codOtpVerification: prisma.codOtpVerification,
    loginOtp: prisma.loginOtp,
    razorpayCheckout: prisma.razorpayCheckout,
    platformSettingsConfig: prisma.platformSettingsConfig,
    staffRoleConfig: prisma.staffRoleConfig,
    adminAuditLog: prisma.adminAuditLog,
    storeAuditLog: prisma.storeAuditLog,
    $transaction: prisma.$transaction,
    $executeRaw: prisma.$executeRaw,
    $queryRaw: prisma.$queryRaw,
    $executeRawUnsafe: prisma.$executeRawUnsafe,
    $queryRawUnsafe: prisma.$queryRawUnsafe,
  };

  const authMock = mock.method(admin, 'auth', () => ({
    verifyIdToken: async (tok) => {
      const claims = state.firebaseTokens.get(tok);
      if (!claims) throw new Error('Invalid Firebase ID token');
      return claims;
    },
  }));
  const mailMock = mock.method(transporter, 'sendMail', async () => ({ messageId: 'mock_mail_1' }));
  const rzpMock = mock.method(paymentGateway, 'getRazorpayClient', () => ({
    orders: {
      create: async (opts) => ({
        id: 'order_rzp_mock_1',
        amount: opts.amount,
        currency: opts.currency || 'INR',
        receipt: opts.receipt,
        status: 'created',
      }),
      fetch: async (orderId) => ({
        id: orderId,
        status: 'paid',
        amount: 49900,
        amount_paid: 49900,
        currency: 'INR',
      }),
    },
    payments: {
      fetch: async (paymentId) => ({
        id: paymentId,
        order_id: 'order_rzp_123',
        status: 'captured',
        amount: 49900,
        currency: 'INR',
        method: 'upi',
      }),
    },
  }));

  const txClient = {
    profile: null,
    product: null,
    order: null,
    orderItem: null,
    cartItem: null,
    wallet: null,
    walletTransaction: null,
    notification: null,
    coupon: null,
  };

  prisma.profile = {
    findUnique: async ({ where }) => {
      const p = state.profiles.get(where.id) || null;
      return hydrateProfile(state, p);
    },
    findFirst: async ({ where }) => {
      for (const p of state.profiles.values()) {
        if (matchesWhere(p, where)) return hydrateProfile(state, p);
      }
      return null;
    },
    findMany: async ({ where } = {}) => {
      return Array.from(state.profiles.values())
        .filter((p) => matchesWhere(p, where))
        .map((p) => hydrateProfile(state, p));
    },
    create: async ({ data }) => {
      const created = {
        id: data.id || crypto.randomUUID(),
        email: data.email || null,
        phone: data.phone || null,
        fullName: data.fullName || null,
        storeName: data.storeName || null,
        role: data.role || 'CUSTOMER',
        isActive: data.isActive ?? true,
        isDeleted: data.isDeleted ?? false,
        bankDetails: data.bankDetails || null,
        createdAt: new Date(),
        ...data,
      };
      if (data.wallet?.create) {
        const w = {
          id: `wal_${created.id}`,
          userId: created.id,
          balance: data.wallet.create.balance || 0,
          pending: data.wallet.create.pending || 0,
        };
        state.wallets.set(created.id, w);
      }
      state.profiles.set(created.id, created);
      return hydrateProfile(state, created);
    },
    upsert: async ({ where, update, create }) => {
      const existing = state.profiles.get(where.id);
      if (existing) {
        Object.assign(existing, update || {});
        return hydrateProfile(state, existing);
      }
      return prisma.profile.create({ data: create });
    },
    count: async ({ where } = {}) =>
      Array.from(state.profiles.values()).filter((p) => matchesWhere(p, where)).length,
    update: async ({ where, data }) => {
      const existing = state.profiles.get(where.id);
      if (!existing) throw new Error('Profile not found');
      Object.assign(existing, data);
      return hydrateProfile(state, existing);
    },
  };

  prisma.product = {
    findMany: async ({ where } = {}) =>
      Array.from(state.products.values()).filter((p) => matchesWhere(p, where)),
    findFirst: async ({ where } = {}) =>
      Array.from(state.products.values()).find((p) => matchesWhere(p, where)) || null,
    count: async ({ where } = {}) =>
      Array.from(state.products.values()).filter((p) => matchesWhere(p, where)).length,
    update: async ({ where, data }) => {
      const p = state.products.get(where.id);
      if (p && data.stock?.decrement !== undefined) {
        p.stock -= data.stock.decrement;
      }
      return p;
    },
    updateMany: async ({ where, data }) => {
      let count = 0;
      for (const p of state.products.values()) {
        if (matchesWhere(p, where)) {
          if (data?.stock?.decrement !== undefined) {
            p.stock -= data.stock.decrement;
          }
          count += 1;
        }
      }
      return { count };
    },
  };

  prisma.category = {
    findMany: async () => [],
  };

  prisma.order = {
    count: async ({ where } = {}) =>
      Array.from(state.orders.values()).filter((o) => matchesWhere(o, where)).length,
    findMany: async ({ where } = {}) =>
      Array.from(state.orders.values())
        .filter((o) => matchesWhere(o, where))
        .map((o) => hydrateOrder(state, o)),
    findFirst: async ({ where } = {}) => {
      for (const o of state.orders.values()) {
        if (matchesWhere(o, where)) return hydrateOrder(state, o);
      }
      return null;
    },
    findUnique: async ({ where }) => hydrateOrder(state, state.orders.get(where.id) || null),
    create: async ({ data }) => {
      const id = data.id || crypto.randomUUID();
      const created = {
        id,
        userId: data.userId,
        totalAmount: data.totalAmount,
        shippingAddress: data.shippingAddress,
        paymentMethod: data.paymentMethod || 'COD',
        paymentStatus: data.paymentStatus || 'PENDING',
        orderStatus: data.orderStatus || 'ORDERED',
        isDeleted: false,
        createdAt: new Date(),
        updatedAt: new Date(),
        items: (data.items?.create ? (Array.isArray(data.items.create) ? data.items.create : [data.items.create]) : []).map(
          (it, idx) => ({
            id: `oi_${id}_${idx}`,
            orderId: id,
            ...it,
          })
        ),
        deliveryTask: null,
        logisticsShipments: [],
        returnRequest: null,
      };
      state.orders.set(id, created);
      return hydrateOrder(state, created);
    },
    update: async ({ where, data }) => {
      const existing = state.orders.get(where.id);
      if (!existing) throw new Error('Order not found');
      Object.assign(existing, data, { updatedAt: new Date() });
      return hydrateOrder(state, existing);
    },
    delete: async ({ where }) => {
      const existing = state.orders.get(where.id);
      state.orders.delete(where.id);
      return existing;
    },
  };

  prisma.orderItem = {
    updateMany: async () => ({ count: 1 }),
    deleteMany: async ({ where }) => {
      const o = state.orders.get(where.orderId);
      if (o) o.items = [];
      return { count: 1 };
    },
  };

  prisma.cartItem = {
    deleteMany: async () => ({ count: 0 }),
  };

  prisma.wallet = {
    findUnique: async ({ where }) => {
      const w = where.userId
        ? state.wallets.get(where.userId)
        : Array.from(state.wallets.values()).find((x) => x.id === where.id);
      if (!w) return null;
      return {
        ...w,
        transactions: state.walletTransactions.filter((t) => t.walletId === w.id),
        user: state.profiles.get(w.userId) || null,
      };
    },
    findFirst: async ({ where }) => {
      const w = Array.from(state.wallets.values()).find((x) => matchesWhere(x, where));
      return w ? { ...w, transactions: state.walletTransactions.filter((t) => t.walletId === w.id) } : null;
    },
    create: async ({ data }) => {
      const w = { id: `wal_${data.userId}`, userId: data.userId, balance: data.balance || 0, pending: data.pending || 0 };
      state.wallets.set(data.userId, w);
      return { ...w, transactions: [], user: state.profiles.get(data.userId) || null };
    },
    update: async ({ where, data }) => {
      const w = where.id
        ? Array.from(state.wallets.values()).find((x) => x.id === where.id)
        : state.wallets.get(where.userId);
      if (!w) throw new Error('Wallet not found');
      if (data.balance !== undefined) {
        if (typeof data.balance === 'number') w.balance = data.balance;
        else if (data.balance.increment !== undefined) w.balance += data.balance.increment;
        else if (data.balance.decrement !== undefined) w.balance -= data.balance.decrement;
      }
      if (data.pending !== undefined) {
        if (typeof data.pending === 'number') w.pending = data.pending;
        else if (data.pending.increment !== undefined) w.pending += data.pending.increment;
        else if (data.pending.decrement !== undefined) w.pending -= data.pending.decrement;
      }
      return w;
    },
  };

  prisma.walletTransaction = {
    findMany: async ({ where } = {}) =>
      state.walletTransactions.filter((t) => matchesWhere(t, where)),
    findFirst: async ({ where } = {}) =>
      state.walletTransactions.find((t) => matchesWhere(t, where)) || null,
    create: async ({ data }) => {
      const t = { id: `txn_${state.walletTransactions.length + 1}`, ...data, createdAt: new Date() };
      state.walletTransactions.push(t);
      return t;
    },
  };

  prisma.returnRequest = {
    upsert: async ({ where, update, create }) => {
      const ord = state.orders.get(where.orderId);
      const rec = { id: `ret_${where.orderId}`, ...(ord?.returnRequest || create), ...update, createdAt: new Date() };
      if (ord) ord.returnRequest = rec;
      return rec;
    },
  };

  prisma.supportTicket = {
    findMany: async ({ where } = {}) =>
      Array.from(state.supportTickets.values()).filter((t) => matchesWhere(t, where)),
    findFirst: async ({ where } = {}) =>
      Array.from(state.supportTickets.values()).find((t) => matchesWhere(t, where)) || null,
    findUnique: async ({ where }) => state.supportTickets.get(where.id) || null,
    create: async ({ data }) => {
      const id = crypto.randomUUID();
      const t = { id, ...data, createdAt: new Date(), updatedAt: new Date() };
      state.supportTickets.set(id, t);
      return t;
    },
    update: async ({ where, data }) => {
      const t = state.supportTickets.get(where.id);
      if (!t) throw new Error('Ticket not found');
      Object.assign(t, data, { updatedAt: new Date() });
      return t;
    },
  };

  prisma.kYCApplication = {
    findFirst: async ({ where } = {}) =>
      Array.from(state.kycApplications.values()).find((k) => matchesWhere(k, where)) || null,
    create: async ({ data }) => {
      const id = crypto.randomUUID();
      const k = { id, ...data, createdAt: new Date(), updatedAt: new Date() };
      state.kycApplications.set(id, k);
      return k;
    },
    update: async ({ where, data }) => {
      const k = state.kycApplications.get(where.id);
      if (!k) throw new Error('KYC not found');
      Object.assign(k, data, { updatedAt: new Date() });
      return k;
    },
  };

  prisma.storeIntegration = {
    findMany: async ({ where } = {}) =>
      Array.from(state.storeIntegrations.values()).filter((i) => matchesWhere(i, where)),
    findUnique: async ({ where }) => {
      const k = `${where.userId_platform.userId}:${where.userId_platform.platform}`;
      return state.storeIntegrations.get(k) || null;
    },
    upsert: async ({ where, update, create }) => {
      const k = `${where.userId_platform.userId}:${where.userId_platform.platform}`;
      const existing = state.storeIntegrations.get(k);
      if (existing) {
        Object.assign(existing, update);
        return existing;
      }
      const created = { id: crypto.randomUUID(), ...create };
      state.storeIntegrations.set(k, created);
      return created;
    },
    create: async ({ data }) => {
      const k = `${data.userId}:${data.platform}`;
      const created = { id: crypto.randomUUID(), ...data };
      state.storeIntegrations.set(k, created);
      return created;
    },
  };

  prisma.webhookLog = {
    findMany: async ({ where } = {}) => state.webhookLogs.filter((l) => matchesWhere(l, where)),
    create: async ({ data }) => {
      const l = { id: crypto.randomUUID(), ...data, createdAt: new Date() };
      state.webhookLogs.push(l);
      return l;
    },
    deleteMany: async ({ where } = {}) => {
      for (let i = state.webhookLogs.length - 1; i >= 0; i--) {
        if (matchesWhere(state.webhookLogs[i], where)) state.webhookLogs.splice(i, 1);
      }
      return { count: 1 };
    },
  };

  prisma.dropshipperMarginConfig = {
    findUnique: async ({ where }) => state.marginConfigs.get(where.userId) || null,
    upsert: async ({ where, update, create }) => {
      const existing = state.marginConfigs.get(where.userId);
      if (existing) {
        Object.assign(existing, update, { updatedAt: new Date() });
        return existing;
      }
      const created = { id: crypto.randomUUID(), ...create, updatedAt: new Date() };
      state.marginConfigs.set(where.userId, created);
      return created;
    },
    deleteMany: async ({ where }) => {
      state.marginConfigs.delete(where.userId);
      return { count: 1 };
    },
  };

  prisma.notification = {
    findMany: async ({ where } = {}) =>
      Array.from(state.notifications.values()).filter((n) => matchesWhere(n, where)),
    count: async ({ where } = {}) =>
      Array.from(state.notifications.values()).filter((n) => matchesWhere(n, where)).length,
    findUnique: async ({ where }) => state.notifications.get(where.id) || null,
    create: async ({ data }) => {
      const id = crypto.randomUUID();
      const n = { id, isRead: false, ...data, createdAt: new Date() };
      state.notifications.set(id, n);
      return n;
    },
    update: async ({ where, data }) => {
      const n = state.notifications.get(where.id);
      if (!n) throw new Error('Notification not found');
      Object.assign(n, data);
      return n;
    },
    updateMany: async ({ where, data }) => {
      let count = 0;
      for (const n of state.notifications.values()) {
        if (matchesWhere(n, where)) {
          Object.assign(n, data);
          count++;
        }
      }
      return { count };
    },
  };

  prisma.deliveryTask = { updateMany: async () => ({ count: 1 }) };
  prisma.referral = {
    findFirst: async () => null,
    findMany: async () => [],
    create: async ({ data }) => ({ id: crypto.randomUUID(), ...data }),
  };
  prisma.coupon = {
    findUnique: async () => null,
    updateMany: async () => ({ count: 0 }),
  };
  prisma.codOtpVerification = {
    findUnique: async ({ where }) => state.codOtps.get(where.lookupKey) || null,
    upsert: async ({ where, update, create }) => {
      const existing = state.codOtps.get(where.lookupKey);
      if (existing) {
        Object.assign(existing, update, { updatedAt: new Date() });
        return existing;
      }
      const rec = { id: crypto.randomUUID(), attempts: 0, verified: false, ...create, createdAt: new Date(), updatedAt: new Date() };
      state.codOtps.set(where.lookupKey, rec);
      return rec;
    },
    update: async ({ where, data }) => {
      const existing = where.lookupKey
        ? state.codOtps.get(where.lookupKey)
        : Array.from(state.codOtps.values()).find((x) => x.id === where.id);
      if (!existing) throw new Error('CodOtpVerification not found');
      if (data.attempts?.increment !== undefined) {
        existing.attempts = (existing.attempts || 0) + data.attempts.increment;
        const { attempts: _a, ...rest } = data;
        Object.assign(existing, rest, { updatedAt: new Date() });
      } else {
        Object.assign(existing, data, { updatedAt: new Date() });
      }
      return existing;
    },
    updateMany: async ({ where, data }) => {
      let count = 0;
      for (const rec of state.codOtps.values()) {
        if (matchesWhere(rec, where)) {
          if (data.attempts?.increment !== undefined) {
            rec.attempts = (rec.attempts || 0) + data.attempts.increment;
            const { attempts: _a, ...rest } = data;
            Object.assign(rec, rest, { updatedAt: new Date() });
          } else {
            Object.assign(rec, data, { updatedAt: new Date() });
          }
          count += 1;
        }
      }
      return { count };
    },
    delete: async ({ where }) => {
      if (where.lookupKey) {
        const existing = state.codOtps.get(where.lookupKey);
        state.codOtps.delete(where.lookupKey);
        return existing;
      }
      return null;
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

  txClient.profile = prisma.profile;
  txClient.product = prisma.product;
  txClient.order = prisma.order;
  txClient.orderItem = prisma.orderItem;
  txClient.cartItem = prisma.cartItem;
  txClient.wallet = prisma.wallet;
  txClient.walletTransaction = prisma.walletTransaction;
  txClient.notification = prisma.notification;
  txClient.coupon = prisma.coupon;
  txClient.referral = prisma.referral;
  txClient.codOtpVerification = prisma.codOtpVerification;

  prisma.razorpayCheckout = { findUnique: async () => null };
  prisma.loginOtp = {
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
      state.loginOtps.delete(where.email);
      return row || null;
    },
  };

  txClient.loginOtp = prisma.loginOtp;

  prisma.platformSettingsConfig = {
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
  };

  prisma.staffRoleConfig = {
    findMany: async () => Array.from(state.staffRoles.values()),
    findFirst: async ({ where } = {}) => {
      for (const row of state.staffRoles.values()) {
        if (matchesWhere(row, where)) return { ...row };
      }
      return null;
    },
    findUnique: async ({ where } = {}) => {
      for (const row of state.staffRoles.values()) {
        if (where.id && row.id === where.id) return { ...row };
        if (where.email && row.email?.toLowerCase() === String(where.email).toLowerCase()) return { ...row };
      }
      return null;
    },
    upsert: async ({ where, update, create }) => {
      let existing = null;
      for (const row of state.staffRoles.values()) {
        if (where.id && row.id === where.id) existing = row;
        if (where.email && row.email?.toLowerCase() === String(where.email).toLowerCase()) existing = row;
      }
      if (existing) {
        Object.assign(existing, update, { updatedAt: new Date() });
        return { ...existing };
      }
      const row = { createdAt: new Date(), updatedAt: new Date(), ...create };
      state.staffRoles.set(row.id, row);
      return { ...row };
    },
  };

  prisma.adminAuditLog = {
    create: async ({ data }) => {
      const row = { id: `alog_${state.adminAuditLogs.length + 1}`, timestamp: new Date(), ...data };
      state.adminAuditLogs.push(row);
      return { ...row };
    },
    findMany: async ({ where } = {}) => state.adminAuditLogs.filter((r) => matchesWhere(r, where)),
    count: async ({ where } = {}) => state.adminAuditLogs.filter((r) => matchesWhere(r, where)).length,
  };

  prisma.storeAuditLog = {
    create: async ({ data }) => {
      const row = { id: `sa_${state.storeAuditLogs.length + 1}`, createdAt: new Date(), ...data };
      state.storeAuditLogs.push(row);
      return { ...row };
    },
    findMany: async ({ where } = {}) => state.storeAuditLogs.filter((r) => matchesWhere(r, where)),
  };

  prisma.$transaction = async (cb) => cb(txClient);
  prisma.$executeRaw = async () => 1;
  prisma.$queryRaw = async () => [];
  prisma.$executeRawUnsafe = async (sql, ...args) => {
    if (String(sql).includes('INSERT INTO login_otps')) {
      state.loginOtps.set(args[0], { email: args[0], otp: args[1], full_name: args[2], expires_at: args[3] });
    } else if (String(sql).includes('DELETE FROM login_otps')) {
      state.loginOtps.delete(args[0]);
    }
    return 1;
  };
  prisma.$queryRawUnsafe = async (sql, ...args) => {
    if (String(sql).includes('FROM login_otps')) {
      const row = state.loginOtps.get(args[0]);
      return row ? [row] : [];
    }
    if (String(sql).includes('approval_status')) {
      const p = state.profiles.get(args[0]);
      return [{ approvalStatus: p?.approvalStatus || 'APPROVED', rejectionReason: p?.rejectionReason || null }];
    }
    return [];
  };

  const app = express();
  app.use(express.json());
  const mounted = express.Router();
  mounted.use('/orders', orderRoutes);
  mounted.use('/wallet', walletRoutes);
  mounted.use('/wallets', walletRoutes);
  mounted.use('/payment', paymentRoutes);
  mounted.use('/dropshipper', dropshipperRoutes);
  mounted.use('/returns', returnRoutes);
  mounted.use('/supplier/auth', supplierAuthRoutes);
  mounted.use('/auth', authRoutes);
  mounted.use('/user/auth', userAuthRoutes);
  mounted.use('/admin-auth', adminAuthRoutes);
  mounted.use('/affiliate/auth', affiliateAuthRoutes);
  app.use('/api', mounted);
  app.use('/api/v1', mounted);

  const tokenFor = (uid, role = 'CUSTOMER') =>
    signServerToken({ uid, sub: uid, role }, { jwtSecret: TEST_JWT_SECRET });
  const firebaseTokenFor = (claims) => {
    const tok = `fb_tok_${crypto.randomUUID()}`;
    state.firebaseTokens.set(tok, {
      email_verified: true,
      ...claims,
    });
    return tok;
  };

  function request(method, path, { token, headers = {}, body } = {}) {
    return new Promise((resolve, reject) => {
      const normalizedHeaders = {};
      for (const [k, v] of Object.entries(headers)) {
        normalizedHeaders[k.toLowerCase()] = v;
      }
      if (token) normalizedHeaders.authorization = `Bearer ${token}`;

      const payload = body !== undefined ? Buffer.from(JSON.stringify(body), 'utf8') : null;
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
    await fn({ state, request, tokenFor, firebaseTokenFor });
  } finally {
    authMock.mock.restore();
    mailMock.mock.restore();
    rzpMock.mock.restore();
    Object.assign(prisma, savedPrisma);
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;
    if (prevJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevJwtSecret;
    if (prevOwnerEmail === undefined) delete process.env.PLATFORM_OWNER_EMAIL;
    else process.env.PLATFORM_OWNER_EMAIL = prevOwnerEmail;
    if (prevRzpKey === undefined) delete process.env.RAZORPAY_KEY_ID;
    else process.env.RAZORPAY_KEY_ID = prevRzpKey;
    if (prevRzpSecret === undefined) delete process.env.RAZORPAY_KEY_SECRET;
    else process.env.RAZORPAY_KEY_SECRET = prevRzpSecret;
  }
}

test('ownership.middleware: exports reusable helpers and strictly ignores client-spoofed identity headers/query', async () => {
  const ownership = await import('../src/middlewares/ownership.middleware.js');
  assert.equal(typeof ownership.getAuthenticatedUserId, 'function');
  assert.equal(typeof ownership.requireAuthenticatedUser, 'function');
  assert.equal(typeof ownership.resolveTargetUserId, 'function');
  assert.equal(typeof ownership.requireSelfOrAdmin, 'function');
  assert.equal(typeof ownership.assertOrderAccess, 'function');
  assert.equal(typeof ownership.assertResourceOwnership, 'function');

  assert.equal(
    ownership.getAuthenticatedUserId({
      headers: { 'x-user-id': 'victim', 'x-customer-id': 'victim' },
      query: { userId: 'victim' },
      body: { userId: 'victim', firebaseUid: 'victim' },
    }),
    null
  );

  assert.equal(
    ownership.getAuthenticatedUserId({
      user: { id: 'real_user', role: 'CUSTOMER' },
      headers: { 'x-user-id': 'victim' },
      query: { userId: 'victim' },
    }),
    'real_user'
  );
});

test('orders & returns routes: enforce 401 unauthenticated, ignore spoofed x-user-id/?userId=, and enforce 403/404 ownership & role rules', async () => {
  await withMockServer(async ({ state, request, tokenFor }) => {
    const custAToken = tokenFor('cust_a', 'CUSTOMER');
    const custBToken = tokenFor('cust_b', 'CUSTOMER');
    const supAToken = tokenFor('sup_a', 'SUPPLIER');
    const supBToken = tokenFor('sup_b', 'SUPPLIER');
    const driverAToken = tokenFor('driver_a', 'DRIVER');
    const adminToken = tokenFor('admin_1', 'ADMIN');

    // 1. All protected order/return endpoints reject unauthenticated requests with 401
    for (const [method, path, body] of [
      ['GET', '/orders'],
      ['POST', '/orders', { items: [{ productId: 'prod_1', quantity: 1 }], shippingAddress: { name: 'A' } }],
      ['GET', '/orders/ord_cust_a_1'],
      ['PATCH', '/orders/ord_cust_a_1/cancel', { reason: 'test' }],
      ['PATCH', '/orders/ord_cust_a_1/status', { status: 'CONFIRMED' }],
      ['POST', '/orders/send-otp-email', { orderId: 'ord_cust_a_1' }],
      ['POST', '/orders/send-cod-otp', { email: 'a@b.com' }],
      ['POST', '/orders/verify-cod-otp', { email: 'a@b.com', otp: '111111' }],
      ['POST', '/orders/return-request', { orderId: 'ord_cust_a_1', reason: 'defect' }],
      ['POST', '/orders/ord_cust_a_1/resend-dispatch-email', {}],
      ['POST', '/orders/ord_cust_a_1/resend-delivery-otp', {}],
      ['POST', '/returns', { orderId: 'ord_cust_a_1', reason: 'defect' }],
    ]) {
      const r = await request(method, path, {
        headers: { 'x-user-id': 'cust_a' },
        body,
      });
      assert.equal(r.status, 401, `${method} ${path} must reject unauthenticated even with x-user-id`);
    }

    // 2. Spoofed x-user-id and ?userId= are ignored for non-admin; only cust_a's orders returned
    const listRes = await request('GET', '/orders?userId=cust_b', {
      token: custAToken,
      headers: { 'x-user-id': 'cust_b' },
    });
    assert.equal(listRes.status, 200);
    assert.ok(listRes.body.data.every((o) => o.userId === 'cust_a'));
    assert.equal(listRes.body.data.some((o) => o.id === 'ord_cust_b_1'), false);

    // Admin can target ?userId=cust_b
    const adminListRes = await request('GET', '/orders?userId=cust_b', { token: adminToken });
    assert.equal(adminListRes.status, 200);
    assert.ok(adminListRes.body.data.some((o) => o.id === 'ord_cust_b_1'));

    // 3. createOrder requires verified COD OTP token for COD, binds userId strictly to req.user.id, ignores x-user-id/userId/customerEmail profile hijacking
    const unverifiedCodRes = await request('POST', '/orders', {
      token: custAToken,
      body: {
        items: [{ productId: 'prod_1', quantity: 1 }],
        shippingAddress: { name: 'Alpha', phone: '9111111111', addressLine: 'Street 1', city: 'Delhi', state: 'DL', pincode: '110001' },
      },
    });
    assert.equal(unverifiedCodRes.status, 400, 'COD createOrder without codVerificationToken must fail with 400');

    const sendCodRes = await request('POST', '/orders/send-cod-otp', {
      token: custAToken,
      body: { email: 'cust_a@example.com', name: 'Alpha' },
    });
    assert.equal(sendCodRes.status, 200);
    const verifyCodRes = await request('POST', '/orders/verify-cod-otp', {
      token: custAToken,
      body: { email: 'cust_a@example.com', otp: sendCodRes.body.devOtp },
    });
    assert.equal(verifyCodRes.status, 200);
    assert.ok(verifyCodRes.body.token);

    const createRes = await request('POST', '/orders', {
      token: custAToken,
      headers: { 'x-user-id': 'cust_b', 'x-user-email': 'cust_b@example.com' },
      body: {
        userId: 'cust_b',
        customerEmail: 'cust_b@example.com',
        codVerificationToken: verifyCodRes.body.token,
        items: [{ productId: 'prod_1', quantity: 1 }],
        shippingAddress: { name: 'Alpha', phone: '9111111111', addressLine: 'Street 1', city: 'Delhi', state: 'DL', pincode: '110001' },
      },
    });
    assert.equal(createRes.status, 201);
    assert.equal(createRes.body.data.userId, 'cust_a');
    assert.equal(state.profiles.get('cust_a').email, 'cust_a@example.com', 'Profile email must not be overwritten by customerEmail');

    // 4. Cross-user GET/cancel/return/send-otp-email return 403; non-existent returns 404
    assert.equal((await request('GET', '/orders/non_existent_id', { token: custAToken })).status, 404);
    assert.equal((await request('GET', '/orders/ord_cust_b_1', { token: custAToken })).status, 403);
    assert.equal((await request('GET', '/orders/ord_cust_a_1', { token: custAToken })).status, 200);

    assert.equal((await request('PATCH', '/orders/ord_cust_b_1/cancel', { token: custAToken, body: {} })).status, 403);
    assert.equal((await request('POST', '/orders/return-request', { token: custAToken, body: { orderId: 'ord_cust_b_1', reason: 'defect' } })).status, 403);
    assert.equal((await request('POST', '/returns', { token: custAToken, body: { orderId: 'ord_cust_b_1', reason: 'defect' } })).status, 403);
    assert.equal((await request('POST', '/orders/send-otp-email', { token: custAToken, body: { orderId: 'ord_cust_b_1' } })).status, 403);

    // 5. Operational order status & resend endpoints reject customers and unrelated suppliers with 403
    assert.equal((await request('PATCH', '/orders/ord_cust_a_1/status', { token: custAToken, body: { status: 'DELIVERED' } })).status, 403);
    assert.equal((await request('PATCH', '/orders/ord_cust_a_1/status', { token: supBToken, body: { status: 'CONFIRMED' } })).status, 403);
    assert.equal((await request('POST', '/orders/ord_cust_a_1/resend-dispatch-email', { token: custAToken, body: {} })).status, 403);
    assert.equal((await request('POST', '/orders/ord_cust_a_1/resend-dispatch-email', { token: supBToken, body: {} })).status, 403);
    assert.equal((await request('POST', '/orders/ord_cust_a_1/resend-dispatch-email', { token: supAToken, body: {} })).status, 200);
    assert.equal((await request('POST', '/orders/ord_cust_a_1/resend-delivery-otp', { token: custAToken, body: {} })).status, 403);

    // Item-owning supplier, assigned driver, and admin succeed on operational status update
    assert.equal((await request('PATCH', '/orders/ord_cust_a_1/status', { token: supAToken, body: { status: 'CONFIRMED' } })).status, 200);
    assert.equal((await request('PATCH', '/orders/ord_cust_a_1/status', { token: driverAToken, body: { status: 'OUT_FOR_DELIVERY' } })).status, 200);
    assert.equal((await request('PATCH', '/orders/ord_cust_b_1/status', { token: driverAToken, body: { status: 'DELIVERED' } })).status, 403);
    assert.equal((await request('POST', '/orders/ord_cust_a_1/resend-delivery-otp', { token: adminToken, body: {} })).status, 200);

    // Owner can cancel their own order
    assert.equal((await request('PATCH', '/orders/ord_cust_a_1/cancel', { token: custAToken, body: { reason: 'changed mind' } })).status, 200);
  });
});

test('wallet routes: enforce 401 unauthenticated, ignore spoofed identity headers/?userId=/body.userId, and bind strictly to req.user.id', async () => {
  await withMockServer(async ({ state, request, tokenFor }) => {
    const custAToken = tokenFor('cust_a', 'CUSTOMER');
    const resellerAToken = tokenFor('reseller_a', 'RESELLER');
    const supAToken = tokenFor('sup_a', 'SUPPLIER');
    const adminToken = tokenFor('admin_1', 'ADMIN');

    // 1. Unauthenticated -> 401
    assert.equal((await request('GET', '/wallet', { headers: { 'x-user-id': 'cust_b' } })).status, 401);
    assert.equal((await request('GET', '/wallet/me', { headers: { 'x-affiliate-id': 'reseller_a' } })).status, 401);
    assert.equal((await request('POST', '/wallet/withdraw', { body: { amount: 500, userId: 'cust_b' } })).status, 401);

    // 2. Non-wallet portal role (SUPPLIER) -> 403
    assert.equal((await request('GET', '/wallet', { token: supAToken })).status, 403);

    // 3. Spoofed headers & ?userId= ignored for non-admin; binds strictly to req.user.id
    const resWallet = await request('GET', '/wallet?userId=cust_b', {
      token: resellerAToken,
      headers: {
        'x-user-id': 'cust_b',
        'x-affiliate-id': 'cust_b',
        'x-reseller-id': 'cust_b',
        'x-user-phone': '9222222222',
        'x-user-email': 'cust_b@example.com',
      },
    });
    assert.equal(resWallet.status, 200);
    assert.equal(resWallet.body.data.userId, 'reseller_a');
    assert.equal(resWallet.body.data.balance, 1500);

    // 4. Withdraw ignores body.userId and x-user-id; cust_a (balance 250) cannot debit cust_b's 5000 wallet
    const withdrawSpoof = await request('POST', '/wallet/withdraw', {
      token: custAToken,
      headers: { 'x-user-id': 'cust_b' },
      body: { userId: 'cust_b', amount: 600 },
    });
    assert.equal(withdrawSpoof.status, 400);
    assert.equal(state.wallets.get('cust_b').balance, 5000);

    // Legitimate owner withdrawal succeeds and debits only reseller_a
    const validWithdraw = await request('POST', '/wallet/withdraw', {
      token: resellerAToken,
      body: { userId: 'cust_b', amount: 600, method: 'bank', destination: 'HDFC' },
    });
    assert.equal(validWithdraw.status, 200);
    assert.equal(state.wallets.get('reseller_a').balance, 900);
    assert.equal(state.wallets.get('cust_b').balance, 5000);

    // 5. Admin target lookup works for existing user and returns 404 for nonexistent target
    const adminLookup = await request('GET', '/wallet?userId=cust_b', { token: adminToken });
    assert.equal(adminLookup.status, 200);
    assert.equal(adminLookup.body.data.userId, 'cust_b');
    assert.equal((await request('GET', '/wallet?userId=does_not_exist', { token: adminToken })).status, 404);
  });
});

test('payment routes: keep /razorpay/config safe public, require auth on create-order/verify, and bind verified order strictly to req.user.id', async () => {
  await withMockServer(async ({ state, request, tokenFor }) => {
    const custAToken = tokenFor('cust_a', 'CUSTOMER');

    // Public config returns publishable key only, never keySecret
    const cfg = await request('GET', '/payment/razorpay/config');
    assert.equal(cfg.status, 200);
    assert.equal(cfg.body.keyId, 'rzp_test_mock_key');
    assert.equal(cfg.body.keySecret, undefined);

    // Unauthenticated mutations -> 401
    assert.equal((await request('POST', '/payment/razorpay/create-order', { body: { amount: 499 } })).status, 401);
    assert.equal(
      (await request('POST', '/payment/razorpay/verify', {
        body: { razorpay_order_id: 'ord_1', razorpay_payment_id: 'pay_1', razorpay_signature: 'sig' },
      })).status,
      401
    );

    // Authenticated verify binds order strictly to req.user.id (ignores x-user-id & x-user-email profile overwrite)
    const rzpOrderId = 'order_rzp_123';
    const rzpPaymentId = 'pay_rzp_456';
    const validSig = crypto
      .createHmac('sha256', 'rzp_test_mock_secret')
      .update(`${rzpOrderId}|${rzpPaymentId}`)
      .digest('hex');

    const verifyRes = await request('POST', '/payment/razorpay/verify', {
      token: custAToken,
      headers: { 'x-user-id': 'cust_b', 'x-user-email': 'cust_b@example.com' },
      body: {
        razorpay_order_id: rzpOrderId,
        razorpay_payment_id: rzpPaymentId,
        razorpay_signature: validSig,
        orderPayload: {
          items: [{ productId: 'prod_1', quantity: 1 }],
          shippingAddress: { name: 'Alpha', phone: '9111111111' },
          totalAmount: 499,
          customerEmail: 'cust_b@example.com',
        },
      },
    });
    assert.equal(verifyRes.status, 200);
    assert.equal(verifyRes.body.data.userId, 'cust_a');
    assert.equal(state.profiles.get('cust_a').email, 'cust_a@example.com');
  });
});

test('dropshipper routes: preserve public landing/webhook boundaries, reject unauthenticated (401), wrong role (403), and cross-store access (403)', async () => {
  await withMockServer(async ({ request, tokenFor }) => {
    const dropAToken = tokenFor('drop_a', 'DROPSHIPPER');
    const custAToken = tokenFor('cust_a', 'CUSTOMER');
    const adminToken = tokenFor('admin_1', 'ADMIN');

    // 1. Public endpoints remain accessible
    assert.equal((await request('GET', '/dropshipper/landing-metrics')).status, 200);
    assert.equal((await request('POST', '/dropshipper/webhook/orders/wh_live_drop_a', { body: {} })).status, 200);

    // 2. All protected dropshipper endpoints reject unauthenticated calls with 401
    const unauthChecks = [
      ['GET', '/dropshipper/dashboard/overview/drop_a'],
      ['GET', '/dropshipper/profile/drop_a'],
      ['PUT', '/dropshipper/profile', { firebaseUid: 'drop_a', fullName: 'Hack' }],
      ['POST', '/dropshipper/profile/deactivate', { firebaseUid: 'drop_a' }],
      ['POST', '/dropshipper/profile/restore', { firebaseUid: 'drop_a' }],
      ['POST', '/dropshipper/kyc', { firebaseUid: 'drop_a' }],
      ['GET', '/dropshipper/kyc/drop_a'],
      ['POST', '/dropshipper/orders/push', { firebaseUid: 'drop_a', customerName: 'X', customerPhone: '9000000000', address: 'A', pincode: '400001' }],
      ['POST', '/dropshipper/orders/bulk-push', { firebaseUid: 'drop_a', orders: [] }],
      ['GET', '/dropshipper/orders/drop_a'],
      ['PUT', '/dropshipper/orders/aabbccdd-1111-2222-3333-444455556666', { customerName: 'X' }],
      ['PUT', '/dropshipper/orders/aabbccdd-1111-2222-3333-444455556666/cancel', {}],
      ['PUT', '/dropshipper/orders/aabbccdd-1111-2222-3333-444455556666/archive', {}],
      ['DELETE', '/dropshipper/orders/aabbccdd-1111-2222-3333-444455556666'],
      ['POST', '/dropshipper/orders/aabbccdd-1111-2222-3333-444455556666/send-tracking-alert', {}],
      ['POST', '/dropshipper/orders/aabbccdd-1111-2222-3333-444455556666/simulate-status', { status: 'DELIVERED' }],
      ['POST', '/dropshipper/tickets', { firebaseUid: 'drop_a', subject: 'S', description: 'D' }],
      ['GET', '/dropshipper/tickets/drop_a'],
      ['POST', '/dropshipper/tickets/tck_drop_b_1/reply', { text: 'hi' }],
      ['PUT', '/dropshipper/tickets/tck_drop_b_1/status', { status: 'CLOSED' }],
      ['POST', '/dropshipper/webhook/test-ping', {}],
      ['GET', '/dropshipper/integrations/drop_a'],
      ['POST', '/dropshipper/integrations/save', { firebaseUid: 'drop_a', platform: 'SHOPIFY' }],
      ['POST', '/dropshipper/integrations/sync-product', { firebaseUid: 'drop_a' }],
      ['GET', '/dropshipper/integrations/logs/drop_a'],
      ['POST', '/dropshipper/integrations/test-ping', { firebaseUid: 'drop_a' }],
      ['DELETE', '/dropshipper/integrations/logs/drop_a'],
      ['GET', '/dropshipper/margin-config/drop_a'],
      ['POST', '/dropshipper/margin-config/save', { firebaseUid: 'drop_a' }],
      ['DELETE', '/dropshipper/margin-config/drop_a'],
      ['GET', '/dropshipper/settlements/drop_a'],
      ['POST', '/dropshipper/settlements/claim', { firebaseUid: 'drop_a', orderId: 'DSP-1' }],
      ['POST', '/dropshipper/settlements/withdraw', { firebaseUid: 'drop_a', amount: 100 }],
      ['POST', '/dropshipper/settlements/recharge-wallet', { firebaseUid: 'drop_a', amount: 100 }],
      ['POST', '/dropshipper/upload/asset', { firebaseUid: 'drop_a', base64Data: 'data:image/png;base64,AA==' }],
      ['GET', '/dropshipper/rot/drop_a'],
      ['POST', '/dropshipper/rot/plan', { firebaseUid: 'drop_a', planName: 'Zero-Risk Lite' }],
      ['POST', '/dropshipper/rot/dispute', { firebaseUid: 'drop_a', orderId: 'DSP-1' }],
      ['POST', '/dropshipper/email/test', { to: 'x@y.com' }],
      ['POST', '/dropshipper/fcm/register', { firebaseUid: 'drop_a', token: 'fcm_1' }],
      ['POST', '/dropshipper/fcm/unregister', { firebaseUid: 'drop_a', token: 'fcm_1' }],
      ['GET', '/dropshipper/fcm/status/drop_a'],
      ['POST', '/dropshipper/fcm/test-push', { firebaseUid: 'drop_a' }],
      ['GET', '/dropshipper/notifications/drop_a'],
      ['PATCH', '/dropshipper/notifications/notif_drop_b_1/read', {}],
      ['POST', '/dropshipper/notifications/drop_a/read-all', {}],
    ];
    for (const [method, path, body] of unauthChecks) {
      const r = await request(method, path, { body });
      assert.equal(r.status, 401, `${method} ${path} must return 401 when unauthenticated`);
    }

    // 3. Non-dropshipper role (CUSTOMER) -> 403
    assert.equal((await request('GET', '/dropshipper/dashboard/overview/cust_a', { token: custAToken })).status, 403);
    assert.equal((await request('GET', '/dropshipper/settlements/drop_a', { token: custAToken })).status, 403);

    // 4. Cross-dropshipper access (drop_a targeting drop_b) -> 403
    const crossChecks = [
      ['GET', '/dropshipper/dashboard/overview/drop_b'],
      ['GET', '/dropshipper/profile/drop_b'],
      ['PUT', '/dropshipper/profile', { firebaseUid: 'drop_b', fullName: 'Hacked' }],
      ['POST', '/dropshipper/profile/deactivate', { firebaseUid: 'drop_b' }],
      ['POST', '/dropshipper/profile/restore', { firebaseUid: 'drop_b' }],
      ['POST', '/dropshipper/kyc', { firebaseUid: 'drop_b', brandName: 'Evil' }],
      ['GET', '/dropshipper/kyc/drop_b'],
      ['POST', '/dropshipper/orders/push', { firebaseUid: 'drop_b', customerName: 'X', customerPhone: '9000000000', address: 'A', pincode: '400001' }],
      ['GET', '/dropshipper/orders/drop_b'],
      ['PUT', '/dropshipper/orders/aabbccdd-1111-2222-3333-444455556666', { customerName: 'X' }],
      ['PUT', '/dropshipper/orders/DSP-AABBCCDD', { customerName: 'X' }],
      ['PUT', '/dropshipper/orders/aabbccdd-1111-2222-3333-444455556666/cancel', {}],
      ['PUT', '/dropshipper/orders/aabbccdd-1111-2222-3333-444455556666/archive', {}],
      ['DELETE', '/dropshipper/orders/aabbccdd-1111-2222-3333-444455556666'],
      ['POST', '/dropshipper/orders/aabbccdd-1111-2222-3333-444455556666/send-tracking-alert', {}],
      ['POST', '/dropshipper/orders/aabbccdd-1111-2222-3333-444455556666/simulate-status', { status: 'DELIVERED' }],
      ['GET', '/dropshipper/tickets/drop_b'],
      ['POST', '/dropshipper/tickets/tck_drop_b_1/reply', { text: 'hi' }],
      ['PUT', '/dropshipper/tickets/tck_drop_b_1/status', { status: 'CLOSED' }],
      ['GET', '/dropshipper/integrations/drop_b'],
      ['POST', '/dropshipper/integrations/save', { firebaseUid: 'drop_b', platform: 'SHOPIFY' }],
      ['DELETE', '/dropshipper/integrations/logs/drop_b'],
      ['GET', '/dropshipper/margin-config/drop_b'],
      ['POST', '/dropshipper/margin-config/save', { firebaseUid: 'drop_b' }],
      ['DELETE', '/dropshipper/margin-config/drop_b'],
      ['GET', '/dropshipper/settlements/drop_b'],
      ['POST', '/dropshipper/settlements/withdraw', { firebaseUid: 'drop_b', amount: 500 }],
      ['POST', '/dropshipper/upload/asset', { firebaseUid: 'drop_b', base64Data: 'data:image/png;base64,AA==' }],
      ['GET', '/dropshipper/rot/drop_b'],
      ['POST', '/dropshipper/rot/plan', { firebaseUid: 'drop_b', planName: 'Zero-Risk Lite' }],
      ['POST', '/dropshipper/rot/dispute', { firebaseUid: 'drop_b', orderId: 'DSP-1' }],
      ['GET', '/dropshipper/fcm/status/drop_b'],
      ['GET', '/dropshipper/notifications/drop_b'],
      ['PATCH', '/dropshipper/notifications/notif_drop_b_1/read', {}],
      ['POST', '/dropshipper/notifications/drop_b/read-all', {}],
    ];
    for (const [method, path, body] of crossChecks) {
      const r = await request(method, path, { token: dropAToken, body });
      assert.equal(r.status, 403, `${method} ${path} must return 403 when drop_a accesses drop_b resource`);
    }

    // Nonexistent order & removed free-credit route return 404
    assert.equal((await request('DELETE', '/dropshipper/orders/missing_order_uuid', { token: dropAToken })).status, 404);
    assert.equal(
      (await request('POST', '/dropshipper/settlements/recharge-wallet', {
        token: dropAToken,
        body: { firebaseUid: 'drop_a', amount: 500 },
      })).status,
      404
    );

    // 5. Own dropshipper access succeeds (200/201)
    assert.equal((await request('GET', '/dropshipper/dashboard/overview/drop_a', { token: dropAToken })).status, 200);
    assert.equal((await request('GET', '/dropshipper/settlements/drop_a', { token: dropAToken })).status, 200);
    assert.equal((await request('PUT', '/dropshipper/orders/11223344-aaaa-bbbb-cccc-ddddeeeeffff', { token: dropAToken, body: { customerName: 'Updated Alpha' } })).status, 200);

    // 6. Admin can access drop_b
    assert.equal((await request('GET', '/dropshipper/dashboard/overview/drop_b', { token: adminToken })).status, 200);
  });
});

test('server login endpoints require cryptographic proof (Firebase Bearer token, password, or stored OTP) and block escalation', async () => {
  await withMockServer(async ({ state, request, tokenFor, firebaseTokenFor }) => {
    // 1. Unauthenticated / credential-free login & register attempts MUST be rejected with 401
    for (const [path, body] of [
      ['/admin-auth/login', { firebaseUid: 'admin_1', email: 'configured-owner@example.test' }],
      ['/admin-auth/register', { firebaseUid: 'evil_adm', email: 'evil_adm@example.com', fullName: 'Evil' }],
      ['/dropshipper/auth/login', { firebaseUid: 'drop_a', email: 'drop_a@store.com' }],
      ['/dropshipper/auth/register', { firebaseUid: 'drop_a', email: 'drop_a@store.com' }],
      ['/affiliate/auth/login', { firebaseUid: 'cust_a', email: 'cust_a@example.com' }],
      ['/affiliate/auth/register', { firebaseUid: 'cust_a', email: 'cust_a@example.com' }],
      ['/user/auth/login', { firebaseUid: 'cust_a', email: 'cust_a@example.com' }],
      ['/user/auth/register', { firebaseUid: 'cust_a', email: 'cust_a@example.com' }],
      ['/auth/google', { firebaseUid: 'cust_a', email: 'cust_a@example.com', role: 'ADMIN' }],
      ['/auth/customer-login', { email: 'cust_a@example.com' }],
      ['/auth/customer-login', { email: 'cust_a@example.com', otp: '123456' }],
      ['/auth/reseller-login', { phone: '9333333333' }],
      ['/auth/reseller-login', { phone: '9333333333', otp: '123456' }],
      ['/auth/affiliate-login', { phone: '9111111111', email: 'cust_a@example.com' }],
      ['/supplier/auth/login', { email: 'sup_a@factory.com' }],
      ['/supplier/auth/login', { firebaseUid: 'sup_a', email: 'sup_a@factory.com' }],
      ['/supplier/auth/login', { email: 'sup_nopass@factory.com', password: 'anything' }],
      ['/supplier/auth/login', { firebaseUid: 'attacker_uid', email: 'staff_unclaimed@factory.com' }],
      ['/supplier/auth/register', { firebaseUid: 'attacker_uid', email: 'staff_unclaimed@factory.com' }],
    ]) {
      const r = await request('POST', path, { body });
      assert.equal(r.status, 401, `Unauthenticated ${path} (${JSON.stringify(body)}) must return 401`);
      assert.equal(r.body?.token, undefined, `${path} must never mint a token on failure`);
    }
    assert.ok(state.profiles.has('staff_unclaimed_1'), 'staff_unclaimed_1 PK must remain untouched without verified Firebase token');

    // 2. Spoofed firebaseUid mismatch with another user's valid Firebase token -> 403
    const custAFb = firebaseTokenFor({ uid: 'cust_a', email: 'cust_a@example.com', email_verified: true });
    assert.equal(
      (await request('POST', '/admin-auth/login', { token: custAFb, body: { firebaseUid: 'admin_1', email: 'configured-owner@example.test' } })).status,
      403
    );
    assert.equal(
      (await request('POST', '/dropshipper/auth/login', { token: custAFb, body: { firebaseUid: 'drop_a', email: 'drop_a@store.com' } })).status,
      403
    );
    assert.equal(
      (await request('POST', '/user/auth/login', { token: custAFb, body: { firebaseUid: 'admin_1', email: 'configured-owner@example.test' } })).status,
      403
    );

    // 3. Unverified email_verified: false Firebase token MUST NOT match admin_1 / drop_a / sup_a by email
    const unverifiedAdminFb = firebaseTokenFor({
      uid: 'attacker_uid_1',
      email: 'configured-owner@example.test',
      email_verified: false,
    });
    const unverifiedAdminAttempt = await request('POST', '/admin-auth/login', {
      token: unverifiedAdminFb,
      body: { firebaseUid: 'attacker_uid_1', email: 'configured-owner@example.test' },
    });
    assert.notEqual(unverifiedAdminAttempt.status, 200);
    assert.equal(unverifiedAdminAttempt.body?.token, undefined);

    // 4. Verified Firebase tokens succeed on Firebase-backed login portals & issue HS256 JWTs
    const adminFb = firebaseTokenFor({ uid: 'admin_1', email: 'configured-owner@example.test', email_verified: true });
    const adminLogin = await request('POST', '/admin-auth/login', {
      token: adminFb,
      body: { firebaseUid: 'admin_1', email: 'configured-owner@example.test' },
    });
    assert.equal(adminLogin.status, 200);
    assert.ok(adminLogin.body.token);
    assert.equal((await verifyBearerToken(adminLogin.body.token, { firebaseAuth: null, jwtSecret: TEST_JWT_SECRET })).uid, 'admin_1');

    const dropAFb = firebaseTokenFor({ uid: 'drop_a', email: 'drop_a@store.com', email_verified: true });
    const dropLogin = await request('POST', '/dropshipper/auth/login', {
      token: dropAFb,
      body: { firebaseUid: 'drop_a', email: 'drop_a@store.com' },
    });
    assert.equal(dropLogin.status, 200);
    assert.ok(dropLogin.body.token);
    assert.equal((await verifyBearerToken(dropLogin.body.token, { firebaseAuth: null, jwtSecret: TEST_JWT_SECRET })).uid, 'drop_a');

    const affLogin = await request('POST', '/affiliate/auth/login', {
      token: custAFb,
      body: { firebaseUid: 'cust_a', email: 'cust_a@example.com' },
    });
    assert.equal(affLogin.status, 200);
    assert.ok(affLogin.body.token);
    assert.equal((await verifyBearerToken(affLogin.body.token, { firebaseAuth: null, jwtSecret: TEST_JWT_SECRET })).role, 'AFFILIATE');

    const userLogin = await request('POST', '/user/auth/login', {
      token: custAFb,
      body: { firebaseUid: 'cust_a', email: 'cust_a@example.com' },
    });
    assert.equal(userLogin.status, 200);
    assert.ok(userLogin.body.token);

    // 4b. loginUser & verifyLoginOtp MUST block ADMIN, PENDING ADMIN, SUPER_ADMIN, SUPPLIER, DROPSHIPPER, DRIVER with 403
    const pendingAdminFb = firebaseTokenFor({
      uid: 'pending_admin_1',
      email: 'pending_admin@example.com',
      email_verified: true,
    });
    const superAdminFb = firebaseTokenFor({
      uid: 'super_admin_1',
      email: 'superadmin@example.com',
      email_verified: true,
    });
    const driverFb = firebaseTokenFor({
      uid: 'driver_a',
      email: 'driver_a@logistics.com',
      email_verified: true,
    });
    const supAFb = firebaseTokenFor({ uid: 'sup_a', email: 'sup_a@factory.com', email_verified: true });
    for (const [label, tok] of [
      ['ADMIN', adminFb],
      ['PENDING_ADMIN', pendingAdminFb],
      ['SUPER_ADMIN', superAdminFb],
      ['SUPPLIER', supAFb],
      ['DROPSHIPPER', dropAFb],
      ['DRIVER', driverFb],
    ]) {
      const blockedUserLogin = await request('POST', '/user/auth/login', {
        token: tok,
        body: {},
      });
      assert.equal(blockedUserLogin.status, 403, `loginUser must reject ${label} with 403`);
      assert.equal(blockedUserLogin.body?.token, undefined, `loginUser must not mint token for ${label}`);
    }

    // verifyLoginOtp must reject SUPPLIER, DROPSHIPPER, DRIVER, SUPER_ADMIN as well as ADMIN
    for (const [label, targetEmail] of [
      ['PENDING_ADMIN', 'pending_admin@example.com'],
      ['SUPER_ADMIN', 'superadmin@example.com'],
      ['SUPPLIER', 'sup_a@factory.com'],
      ['DROPSHIPPER', 'drop_a@store.com'],
      ['DRIVER', 'driver_a@logistics.com'],
    ]) {
      const oReq = await request('POST', '/user/auth/send-login-otp', { body: { email: targetEmail } });
      assert.equal(oReq.status, 200);
      const oVerify = await request('POST', '/user/auth/verify-login-otp', {
        body: { email: targetEmail, otp: oReq.body.devOtp },
      });
      assert.equal(oVerify.status, 403, `verifyLoginOtp must reject ${label} with 403`);
      assert.equal(oVerify.body?.token, undefined, `verifyLoginOtp must not mint token for ${label}`);
    }

    // verifyLoginOtp brute-force protection: 5 wrong attempts lock out with 429 and invalidate OTP
    const bfReq = await request('POST', '/user/auth/send-login-otp', { body: { email: 'cust_b@example.com' } });
    assert.equal(bfReq.status, 200);
    for (let i = 0; i < 4; i++) {
      const badTry = await request('POST', '/user/auth/verify-login-otp', {
        body: { email: 'cust_b@example.com', otp: '000000' },
      });
      assert.equal(badTry.status, 400);
    }
    const fifthTry = await request('POST', '/user/auth/verify-login-otp', {
      body: { email: 'cust_b@example.com', otp: '000000' },
    });
    assert.equal(fifthTry.status, 429, '5th failed OTP attempt must return 429 and invalidate OTP');
    const replayAfterLock = await request('POST', '/user/auth/verify-login-otp', {
      body: { email: 'cust_b@example.com', otp: bfReq.body.devOtp },
    });
    assert.equal(replayAfterLock.status, 400, 'OTP must be invalidated after max attempts');

    // registerAdmin with unverified email claiming ROOT_MASTER_EMAIL must NOT auto-verify as SUPER_ADMIN
    const savedAdmin1 = state.profiles.get('admin_1');
    state.profiles.delete('admin_1');
    const unverifiedMasterRegFb = firebaseTokenFor({
      uid: 'unverified_master_1',
      email: 'configured-owner@example.test',
      email_verified: false,
    });
    const unverifiedMasterReg = await request('POST', '/admin-auth/register', {
      token: unverifiedMasterRegFb,
      body: { fullName: 'Fake Master' },
    });
    assert.equal(unverifiedMasterReg.status, 201);
    assert.equal(unverifiedMasterReg.body.isPendingVerification, true, 'Unverified ROOT_MASTER_EMAIL must stay pending verification');
    state.profiles.delete('unverified_master_1');
    state.profiles.set('admin_1', savedAdmin1);

    // 5. Role-escalation guards on /affiliate/auth/login, /auth/google, /auth/customer-login, /auth/reseller-login, /auth/affiliate-login
    assert.equal((await request('POST', '/affiliate/auth/login', { token: adminFb, body: {} })).status, 403);
    assert.equal((await request('POST', '/auth/google', { token: adminFb, body: { role: 'ADMIN' } })).status, 403);
    assert.equal((await request('POST', '/auth/google', { token: dropAFb, body: {} })).status, 403);
    assert.equal((await request('POST', '/auth/google', { token: supAFb, body: {} })).status, 403);
    assert.equal((await request('POST', '/auth/customer-login', { token: adminFb, body: {} })).status, 403);
    assert.equal((await request('POST', '/auth/customer-login', { token: supAFb, body: {} })).status, 403);
    assert.equal((await request('POST', '/auth/affiliate-login', { token: adminFb, body: {} })).status, 403);
    // Customer without reseller/affiliate KYC approval cannot escalate to RESELLER via /auth/reseller-login
    assert.equal((await request('POST', '/auth/reseller-login', { token: custAFb, body: { phone: '9111111111' } })).status, 403);

    // /auth/google with body role: 'ADMIN' for customer never elevates role
    const googleCust = await request('POST', '/auth/google', {
      token: custAFb,
      body: { firebaseUid: 'cust_a', email: 'cust_a@example.com', name: 'Customer Alpha', role: 'ADMIN' },
    });
    assert.equal(googleCust.status, 200);
    assert.equal(googleCust.body.user.role, 'CUSTOMER');
    assert.ok(googleCust.body.token);

    // Post-Firebase sync calls with verified Bearer token succeed
    const custSync = await request('POST', '/auth/customer-login', {
      token: custAFb,
      body: { email: 'cust_a@example.com', fullName: 'Customer Alpha' },
    });
    assert.equal(custSync.status, 200);
    assert.ok(custSync.body.token);
    assert.equal((await request('GET', '/orders', { token: custSync.body.token })).status, 200);

    const affSync = await request('POST', '/auth/affiliate-login', {
      token: custAFb,
      body: { email: 'cust_a@example.com', fullName: 'Customer Alpha' },
    });
    assert.equal(affSync.status, 200);
    assert.ok(affSync.body.token);

    // Phone OTP requires the managed identity provider and new resellers require approved KYC.
    const sendResOtp = await request('POST', '/auth/send-otp', { body: { phone: '9333333333' } });
    assert.equal(sendResOtp.status, 400);
    assert.equal(state.codOtps.has('auth:phone:9333333333'), false);
    const prospectiveReseller = firebaseTokenFor({ uid: 'new_reseller', phone_number: '+919333333333' });
    const resellerSignup = await request('POST', '/auth/reseller-login', {
      token: prospectiveReseller, body: { phone: '9333333333' },
    });
    assert.equal(resellerSignup.status, 403);
    assert.equal(state.profiles.has('new_reseller'), false);

    // 7. supplierAuth1.controller.js: password branch & Firebase fallback branch
    const supLogin = await request('POST', '/supplier/auth/login', {
      body: { email: 'sup_a@factory.com', password: 'SecretPass@123' },
    });
    assert.equal(supLogin.status, 200);
    assert.ok(supLogin.body.token);
    const supMe = await request('GET', '/supplier/auth/me', { token: supLogin.body.token });
    assert.equal(supMe.status, 200);
    assert.equal(supMe.body.supplier.id, 'sup_a');

    // Wrong password -> 401
    assert.equal(
      (await request('POST', '/supplier/auth/login', { body: { email: 'sup_a@factory.com', password: 'WrongPassword' } })).status,
      401
    );

    // Firebase fallback branch for supplier without passwordHash
    const supNoPassFb = firebaseTokenFor({ uid: 'sup_nopass', email: 'sup_nopass@factory.com', email_verified: true });
    const supFbLogin = await request('POST', '/supplier/auth/login', {
      token: supNoPassFb,
      body: { firebaseUid: 'sup_nopass', email: 'sup_nopass@factory.com' },
    });
    assert.equal(supFbLogin.status, 200);
    assert.ok(supFbLogin.body.token);

    // 8. userAuth.controller.js: verifyLoginOtp ignores req.body.firebaseUid, blocks ADMIN, fails closed without JWT_SECRET
    const otpReq = await request('POST', '/user/auth/send-login-otp', {
      body: { email: 'cust_a@example.com' },
    });
    assert.equal(otpReq.status, 200);
    const otpVerify = await request('POST', '/user/auth/verify-login-otp', {
      body: { email: 'cust_a@example.com', otp: otpReq.body.devOtp, firebaseUid: 'cust_b' },
    });
    assert.equal(otpVerify.status, 200);
    assert.equal(otpVerify.body.user.id, 'cust_a', 'verifyLoginOtp must ignore req.body.firebaseUid');
    assert.ok(otpVerify.body.token);
    assert.equal(
      (await verifyBearerToken(otpVerify.body.token, { firebaseAuth: null, jwtSecret: TEST_JWT_SECRET })).uid,
      'cust_a'
    );

    const adminOtpReq = await request('POST', '/user/auth/send-login-otp', {
      body: { email: 'configured-owner@example.test' },
    });
    assert.equal(adminOtpReq.status, 200);
    const adminOtpVerify = await request('POST', '/user/auth/verify-login-otp', {
      body: { email: 'configured-owner@example.test', otp: adminOtpReq.body.devOtp },
    });
    assert.equal(adminOtpVerify.status, 403, 'ADMIN accounts must be rejected from passwordless email OTP login');

    // 9. Fail-closed checks when JWT_SECRET is missing
    const custOtp2 = await request('POST', '/user/auth/send-login-otp', {
      body: { email: 'cust_a@example.com' },
    });
    delete process.env.JWT_SECRET;
    assert.equal(
      (await request('POST', '/supplier/auth/login', { body: { email: 'sup_a@factory.com', password: 'SecretPass@123' } })).status,
      500
    );
    assert.equal(
      (await request('POST', '/user/auth/verify-login-otp', { body: { email: 'cust_a@example.com', otp: custOtp2.body.devOtp } })).status,
      500
    );
    assert.equal(
      (await request('POST', '/auth/google', { token: custAFb, body: { email: 'cust_a@example.com' } })).status,
      500
    );
  });
});

test('fix-round-1 security regressions: DSP-/TCK- prefixes, dropshipper self-delivery, supplier staff/parent suspension, OTP bombing/leak, email relay, admin deactivate, minor cleanups', async () => {
  await withMockServer(async ({ state, request, tokenFor }) => {
    const dropAToken = tokenFor('drop_a', 'DROPSHIPPER');
    const adminToken = tokenFor('admin_1', 'ADMIN');
    const superAdminToken = tokenFor('super_admin_1', 'SUPER_ADMIN');
    const staffSupAToken = tokenFor('staff_sup_a', 'SUPPLIER');
    const staffSuspendedToken = tokenFor('staff_suspended', 'SUPPLIER');
    const staffRejectedToken = tokenFor('staff_rejected', 'SUPPLIER');
    const custAToken = tokenFor('cust_a', 'CUSTOMER');
    const custNoEmailToken = tokenFor('cust_no_email', 'CUSTOMER');

    // Critical #2: Empty/short DSP- and TCK- prefixes return 400 (never match arbitrary rows) + TCK scoped by userId
    for (const [method, path, body] of [
      ['PUT', '/dropshipper/orders/DSP-', { customerName: 'Hack' }],
      ['PUT', '/dropshipper/orders/DSP-a', { customerName: 'Hack' }],
      ['PUT', '/dropshipper/orders/DSP-zzzzzz', { customerName: 'Hack' }],
      ['POST', '/dropshipper/tickets/TCK-/reply', { text: 'hi' }],
      ['POST', '/dropshipper/tickets/TCK-a/reply', { text: 'hi' }],
      ['PUT', '/dropshipper/tickets/TCK-a/status', { status: 'CLOSED' }],
    ]) {
      const r = await request(method, path, { token: dropAToken, body });
      assert.equal(r.status, 400, `${method} ${path} must return 400`);
    }
    // Colliding 8-char hex prefix ABCDEF12 resolves drop_a's own ticket, not drop_b's
    const ownTicketReply = await request('POST', '/dropshipper/tickets/TCK-ABCDEF12/reply', {
      token: dropAToken,
      body: { text: 'Looking into this' },
    });
    assert.equal(ownTicketReply.status, 200);
    assert.equal(state.supportTickets.get('abcdef12-0000-0000-0000-000000000002').description.includes('Looking into this'), true);
    assert.equal(state.supportTickets.get('abcdef12-0000-0000-0000-000000000001').description.includes('Looking into this'), false);

    // Important #2: Dropshipper self-delivery privilege escalation blocked
    assert.equal(
      (await request('POST', '/dropshipper/orders/11223344-aaaa-bbbb-cccc-ddddeeeeffff/simulate-status', {
        token: dropAToken,
        body: { status: 'DELIVERED', instantSettlement: true },
      })).status,
      403
    );
    assert.equal(state.wallets.get('drop_a').balance, 8000, 'Dropshipper must not self-release wallet margin');

    assert.equal(
      (await request('PUT', '/dropshipper/orders/11223344-aaaa-bbbb-cccc-ddddeeeeffff', {
        token: dropAToken,
        body: { orderStatus: 'DELIVERED' },
      })).status,
      403
    );
    assert.equal(
      (await request('PUT', '/dropshipper/orders/11223344-aaaa-bbbb-cccc-ddddeeeeffff', {
        token: dropAToken,
        body: { paymentStatus: 'PAID' },
      })).status,
      403
    );
    const modeEdit = await request('PUT', '/dropshipper/orders/11223344-aaaa-bbbb-cccc-ddddeeeeffff', {
      token: dropAToken,
      body: { paymentMode: 'UPI' },
    });
    assert.equal(modeEdit.status, 200);
    assert.equal(state.orders.get('11223344-aaaa-bbbb-cccc-ddddeeeeffff').paymentStatus, 'PENDING', 'Non-admin paymentMode change must not flip paymentStatus to PAID');

    assert.equal(
      (await request('POST', '/dropshipper/orders/11223344-aaaa-bbbb-cccc-ddddeeeeffff/simulate-status', {
        token: adminToken,
        body: { status: 'DELIVERED', instantSettlement: true },
      })).status,
      200
    );

    // Important #3: Supplier staff works on /orders/* when parent is active/approved, blocked when parent is suspended or rejected
    assert.equal((await request('GET', '/orders/ord_cust_a_1', { token: staffSupAToken })).status, 200);
    assert.equal((await request('PATCH', '/orders/ord_cust_a_1/status', { token: staffSupAToken, body: { status: 'CONFIRMED' } })).status, 200);
    assert.equal((await request('GET', '/orders/ord_cust_a_1', { token: staffSuspendedToken })).status, 403);
    assert.equal((await request('PATCH', '/orders/ord_cust_a_1/status', { token: staffSuspendedToken, body: { status: 'SHIPPED' } })).status, 403);
    assert.equal((await request('GET', '/orders/ord_cust_a_1', { token: staffRejectedToken })).status, 403);

    // Important #4: sendOtpEmail rejects empty/missing email & strips plaintext otp from CUSTOMER/SUPPLIER responses
    assert.equal(
      (await request('POST', '/orders/send-otp-email', {
        token: custNoEmailToken,
        body: { email: 'victim@evil.com', otp: '123456' },
      })).status,
      403
    );
    assert.equal(
      (await request('POST', '/orders/send-otp-email', {
        token: custNoEmailToken,
        body: { orderId: 'ord_no_email', email: 'victim@evil.com', otp: '123456' },
      })).status,
      403
    );
    const custOtpRes = await request('POST', '/orders/send-otp-email', {
      token: custAToken,
      body: { orderId: 'ord_cust_a_1' },
    });
    assert.equal(custOtpRes.status, 200);
    assert.equal(custOtpRes.body.otp, undefined, 'CUSTOMER must never receive plaintext otp in HTTP response');

    // Important #5: POST /dropshipper/email/test restricted to ADMIN
    assert.equal((await request('POST', '/dropshipper/email/test', { token: dropAToken, body: { to: 'victim@evil.com' } })).status, 403);
    assert.equal((await request('POST', '/dropshipper/email/test', { token: adminToken, body: { to: 'admin@example.com' } })).status, 200);

    // Important #6: Admin deactivateDropshipperAccount by email without firebaseUid
    const adminDeactivate = await request('POST', '/dropshipper/profile/deactivate', {
      token: adminToken,
      body: { email: 'drop_b@store.com', reason: 'Compliance check' },
    });
    assert.equal(adminDeactivate.status, 200);
    assert.equal(state.profiles.get('drop_b').isDeleted, true);
    assert.equal(state.profiles.get('admin_1').isDeleted, false);

    // Minor cleanups: SUPER_ADMIN passes authorizeRole('ADMIN'), auth.routes stats/payout protected with verifyAuth, ensureAuthenticatedProfile coerces role
    assert.equal((await request('GET', '/dropshipper/dashboard/overview/drop_a', { token: superAdminToken })).status, 200);
    assert.equal((await request('GET', '/auth/affiliate-stats', { headers: { 'x-user-id': 'cust_b' } })).status, 401);
    assert.equal((await request('GET', '/affiliate/auth/stats', { headers: { 'x-user-id': 'cust_b' } })).status, 401);
    assert.equal((await request('GET', '/auth/payout-settings', { headers: { 'x-user-id': 'cust_b' } })).status, 401);
    assert.equal((await request('PUT', '/auth/payout-settings', { headers: { 'x-user-id': 'cust_b' }, body: { upiId: 'evil@upi' } })).status, 401);
    assert.equal((await request('PUT', '/auth/payout-settings', { token: custAToken, body: { userId: 'cust_b', upiId: 'evil@upi' } })).status, 403);

    const ownership = await import('../src/middlewares/ownership.middleware.js');
    const affProfile = await ownership.ensureAuthenticatedProfile(prisma, 'new_aff_1', {
      email: 'new_aff_1@example.com',
      role: 'AFFILIATE',
    });
    assert.equal(affProfile.role, 'CUSTOMER', 'AFFILIATE must coerce to valid UserRole enum');
    const superProfile = await ownership.ensureAuthenticatedProfile(prisma, 'new_sa_1', {
      email: 'new_sa_1@example.com',
      role: 'SUPER_ADMIN',
    });
    assert.equal(superProfile.role, 'ADMIN', 'SUPER_ADMIN must coerce to valid UserRole enum');
  });
});
