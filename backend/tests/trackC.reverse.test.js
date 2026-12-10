import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { Duplex } from 'node:stream';
import crypto from 'node:crypto';

import prisma from '../src/config/prisma.js';
import redisClient from '../src/config/redisClient.js';
import { signServerToken } from '../src/utils/tokenVerifier.util.js';
import * as adminReturnsController from '../src/controllers/admin/adminReturns.controller.js';
import * as riderOpsController from '../src/controllers/logistics/riderOps.controller.js';
import logisticsRoutes from '../src/routes/logistics/logistics.routes.js';
import {
  createReversePickupForReturn,
  assignReverseShipmentToRider,
  submitRiderReversePickupQc,
  completeInboundReturnQc,
} from '../src/services/logistics/reverseLogistics.service.js';
import {
  LOGISTICS_TO_ORDER_STATUS_MAP,
  syncShipmentToParentOrder,
} from '../src/services/logistics/trackingStateMachine.js';

const TEST_JWT_SECRET = 'track-c2-reverse-test-secret-32chars!!';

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
  return {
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
}

function matchesField(value, filter) {
  if (filter === undefined) return true;
  if (filter && typeof filter === 'object' && !Array.isArray(filter) && !(filter instanceof Date)) {
    if (Array.isArray(filter.in)) return filter.in.includes(value);
    if (Array.isArray(filter.notIn)) return !filter.notIn.includes(value);
    if (filter.not !== undefined) return value !== filter.not;
    if ('gt' in filter) return Number(value) > Number(filter.gt);
    if ('gte' in filter) return Number(value) >= Number(filter.gte);
    if ('lt' in filter) return Number(value) < Number(filter.lt);
  }
  return value === filter;
}

function matchesWhere(row, where = {}) {
  if (!where || typeof where !== 'object') return true;
  for (const [k, v] of Object.entries(where)) {
    if (k === 'OR' && Array.isArray(v)) {
      if (!v.some((sub) => matchesWhere(row, sub))) return false;
      continue;
    }
    if (!matchesField(row?.[k], v)) return false;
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
      if (op.decrement !== undefined) target[field] = Number(target[field] || 0) - Number(op.decrement);
    }
  }
}

async function withMockReverseEnv(fn) {
  const models = [
    'profile',
    'product',
    'order',
    'orderItem',
    'returnRequest',
    'logisticsWarehouse',
    'logisticsWarehouseStock',
    'logisticsPartner',
    'logisticsShipment',
    'shipmentPackage',
    'shipmentItem',
    'shipmentTrackingEvent',
    'pickupRequest',
    'deliveryAttempt',
    'proofOfDelivery',
    'logisticsRider',
    'deliveryRunsheet',
    'riderEarning',
    'riderCashTransaction',
    'wallet',
    'walletTransaction',
    'notification',
    'adminAuditLog',
    '$transaction',
  ];

  const saved = {};
  for (const m of models) saved[m] = prisma[m];

  const state = {
    profiles: new Map([
      ['cust_1', { id: 'cust_1', email: 'cust1@example.com', fullName: 'Priya Sharma', phone: '9876543210', role: 'CUSTOMER', isActive: true, isDeleted: false }],
      ['driver_1', { id: 'driver_1', email: 'rider1@example.com', fullName: 'Ramesh Rider', phone: '9800001111', role: 'DRIVER', isActive: true, isDeleted: false }],
      ['driver_2', { id: 'driver_2', email: 'rider2@example.com', fullName: 'Suresh Other', phone: '9800002222', role: 'DRIVER', isActive: true, isDeleted: false }],
      ['admin_1', { id: 'admin_1', email: 'admin@example.com', fullName: 'Admin One', role: 'ADMIN', isActive: true, isDeleted: false }],
    ]),
    products: new Map([
      ['prod_1', { id: 'prod_1', title: 'Kanjivaram Silk Saree', price: 849, stock: 12, supplierId: 'sup_1', images: ['https://cdn.example.com/saree.jpg'] }],
    ]),
    orders: new Map([
      [
        'ord_ret_1',
        {
          id: 'ord_ret_1',
          userId: 'cust_1',
          totalAmount: 849,
          paymentMethod: 'PREPAID',
          paymentStatus: 'PAID',
          orderStatus: 'RETURN_REQUESTED',
          shippingAddress: {
            fullName: 'Priya Sharma',
            phone: '9876543210',
            addressLine1: 'Flat 402, MG Road',
            city: 'Bengaluru',
            state: 'Karnataka',
            pincode: '560001',
          },
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ],
    ]),
    orderItems: [
      { id: 'oi_1', orderId: 'ord_ret_1', productId: 'prod_1', quantity: 2, price: 424.5 },
    ],
    returnRequests: new Map([
      [
        'ret_1',
        {
          id: 'ret_1',
          orderId: 'ord_ret_1',
          reason: 'Defective border stitching',
          status: 'requested',
          images: ['https://cdn.example.com/defect1.jpg'],
          adminNotes: null,
          pickupOtp: null,
          qcStatus: null,
          qcChecklist: null,
          qcNotes: null,
          qcPhotos: [],
          refundEligible: false,
          hubReceivedAt: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ],
    ]),
    warehouses: new Map([
      [
        'wh_1',
        {
          id: 'wh_1',
          warehouseCode: 'WH-BLR-01',
          name: 'Bengaluru Return Hub',
          type: 'CENTRAL_HUB',
          phone: '08012345678',
          addressLine1: 'Plot 12, Peenya Industrial Area',
          city: 'Bengaluru',
          state: 'Karnataka',
          pincode: '560058',
          isActive: true,
          isDeleted: false,
          createdAt: new Date(),
        },
      ],
    ]),
    warehouseStocks: new Map([
      [
        'wh_1:prod_1:Bin-01',
        {
          id: 'stk_1',
          warehouseId: 'wh_1',
          productId: 'prod_1',
          zone: 'Zone-A',
          aisle: 'Aisle-01',
          rack: 'Rack-01',
          bin: 'Bin-01',
          availableStock: 10,
          reservedStock: 0,
          damagedStock: 1,
        },
      ],
    ]),
    partners: new Map([
      [
        'part_1',
        {
          id: 'part_1',
          partnerCode: 'DEL',
          name: 'Delhivery Reverse',
          trackingUrlTemplate: 'https://www.delhivery.com/track/package/{AWB}',
          supportsReverse: true,
          status: 'ACTIVE',
          createdAt: new Date(),
        },
      ],
    ]),
    shipments: new Map(),
    shipmentPackages: [],
    shipmentItems: [],
    trackingEvents: [],
    pickupRequests: new Map(),
    deliveryAttempts: [],
    proofsOfDelivery: new Map(),
    riders: new Map([
      [
        'rider_1',
        {
          id: 'rider_1',
          profileId: 'driver_1',
          riderCode: 'RDR-1001',
          assignedWarehouseId: 'wh_1',
          kycStatus: 'APPROVED',
          isOnline: true,
          cashInHand: 0,
          cashLimit: 15000,
          totalDeliveries: 5,
          totalEarnings: 250,
        },
      ],
      [
        'rider_2',
        {
          id: 'rider_2',
          profileId: 'driver_2',
          riderCode: 'RDR-1002',
          assignedWarehouseId: 'wh_1',
          kycStatus: 'APPROVED',
          isOnline: true,
          cashInHand: 0,
          cashLimit: 15000,
          totalDeliveries: 2,
          totalEarnings: 100,
        },
      ],
    ]),
    runsheets: new Map(),
    riderEarnings: [],
    riderCashTransactions: [],
    wallets: new Map(),
    walletTransactions: [],
    notifications: [],
    adminAuditLogs: [],
    txOptionsHistory: [],
  };

  function hydrateOrder(o) {
    if (!o) return null;
    return {
      ...o,
      user: state.profiles.get(o.userId) || null,
      items: state.orderItems
        .filter((it) => it.orderId === o.id)
        .map((it) => ({ ...it, product: state.products.get(it.productId) || null })),
    };
  }

  function hydrateReturn(r) {
    if (!r) return null;
    const order = state.orders.get(r.orderId);
    return {
      ...r,
      order: order ? hydrateOrder(order) : null,
      reverseShipments: Array.from(state.shipments.values()).filter((s) => s.returnRequestId === r.id),
    };
  }

  function hydrateShipment(s) {
    if (!s) return null;
    const rs = s.runsheetId ? state.runsheets.get(s.runsheetId) || null : null;
    const ret = s.returnRequestId ? state.returnRequests.get(s.returnRequestId) || null : null;
    const pkp = s.pickupRequestId ? state.pickupRequests.get(s.pickupRequestId) || null : null;
    const pod = state.proofsOfDelivery.get(s.id) || null;
    return {
      ...s,
      warehouse: s.warehouseId ? state.warehouses.get(s.warehouseId) || null : null,
      partner: s.partnerId ? state.partners.get(s.partnerId) || null : null,
      runsheet: rs ? { ...rs } : null,
      returnRequest: ret ? { ...ret } : null,
      pickupRequest: pkp ? { ...pkp } : null,
      proofOfDelivery: pod ? { ...pod } : null,
      packages: state.shipmentPackages.filter((p) => p.shipmentId === s.id),
      items: state.shipmentItems
        .filter((i) => i.shipmentId === s.id)
        .map((i) => ({ ...i, product: state.products.get(i.productId) || null })),
      trackingEvents: state.trackingEvents.filter((e) => e.shipmentId === s.id),
      deliveryAttempts: state.deliveryAttempts.filter((a) => a.shipmentId === s.id),
    };
  }

  prisma.profile = {
    findUnique: async ({ where }) => state.profiles.get(where.id) || null,
  };
  prisma.product = {
    findUnique: async ({ where }) => state.products.get(where.id) || null,
  };
  prisma.order = {
    findUnique: async ({ where }) => hydrateOrder(state.orders.get(where.id) || null),
    update: async ({ where, data }) => {
      const o = state.orders.get(where.id);
      if (!o) throw new Error('Order not found');
      Object.assign(o, data, { updatedAt: new Date() });
      return hydrateOrder(o);
    },
  };
  prisma.returnRequest = {
    findUnique: async ({ where }) => hydrateReturn(state.returnRequests.get(where.id) || null),
    update: async ({ where, data }) => {
      const r = state.returnRequests.get(where.id);
      if (!r) throw new Error('ReturnRequest not found');
      Object.assign(r, data, { updatedAt: new Date() });
      return hydrateReturn(r);
    },
  };
  prisma.logisticsWarehouse = {
    findUnique: async ({ where }) => state.warehouses.get(where.id) || null,
    findFirst: async ({ where } = {}) => {
      for (const w of state.warehouses.values()) {
        if (matchesWhere(w, where)) return { ...w };
      }
      return null;
    },
  };
  prisma.logisticsWarehouseStock = {
    findFirst: async ({ where } = {}) => {
      for (const st of state.warehouseStocks.values()) {
        if (matchesWhere(st, where)) return { ...st };
      }
      return null;
    },
    findMany: async ({ where } = {}) =>
      Array.from(state.warehouseStocks.values()).filter((st) => matchesWhere(st, where)),
    update: async ({ where, data }) => {
      const st = Array.from(state.warehouseStocks.values()).find((x) => x.id === where.id);
      if (!st) throw new Error('Stock row not found');
      applyNumericOps(st, data, ['availableStock', 'reservedStock', 'damagedStock']);
      return { ...st };
    },
    upsert: async ({ where, update, create }) => {
      const key = `${where.warehouseId_productId_bin.warehouseId}:${where.warehouseId_productId_bin.productId}:${where.warehouseId_productId_bin.bin}`;
      let st = state.warehouseStocks.get(key);
      if (st) {
        applyNumericOps(st, update, ['availableStock', 'reservedStock', 'damagedStock']);
        return { ...st };
      }
      st = {
        id: `stk_${state.warehouseStocks.size + 1}`,
        zone: 'Zone-A',
        aisle: 'Aisle-01',
        rack: 'Rack-01',
        availableStock: 0,
        reservedStock: 0,
        damagedStock: 0,
        ...create,
      };
      state.warehouseStocks.set(key, st);
      return { ...st };
    },
  };
  prisma.logisticsPartner = {
    findUnique: async ({ where }) => state.partners.get(where.id) || null,
    findFirst: async ({ where } = {}) => {
      for (const p of state.partners.values()) {
        if (matchesWhere(p, where)) return { ...p };
      }
      return null;
    },
  };
  prisma.pickupRequest = {
    findUnique: async ({ where }) => state.pickupRequests.get(where.id) || null,
    create: async ({ data }) => {
      const pkp = { id: `pkp_${state.pickupRequests.size + 1}`, actualPickedCount: 0, ...data };
      state.pickupRequests.set(pkp.id, pkp);
      return { ...pkp };
    },
    update: async ({ where, data }) => {
      const pkp = state.pickupRequests.get(where.id);
      if (!pkp) throw new Error('PickupRequest not found');
      applyNumericOps(pkp, data, ['actualPickedCount', 'expectedPackageCount']);
      for (const [k, v] of Object.entries(data)) {
        if (!['actualPickedCount', 'expectedPackageCount'].includes(k)) pkp[k] = v;
      }
      return { ...pkp };
    },
  };
  prisma.orderItem = { findMany: async () => [] };
  prisma.logisticsShipment = {
    findMany: async ({ where } = {}) =>
      Array.from(state.shipments.values())
        .filter((s) => matchesWhere(s, where))
        .map(hydrateShipment),
    findFirst: async ({ where } = {}) => {
      for (const s of state.shipments.values()) {
        if (matchesWhere(s, where)) return hydrateShipment(s);
      }
      return null;
    },
    findUnique: async ({ where }) => hydrateShipment(state.shipments.get(where.id) || null),
    create: async ({ data }) => {
      const id = `shp_${state.shipments.size + 1}`;
      const { packages, items, trackingEvents, ...rest } = data;
      const s = {
        id,
        isDeleted: false,
        reverseQcPhotos: [],
        createdAt: new Date(),
        updatedAt: new Date(),
        ...rest,
      };
      state.shipments.set(id, s);
      if (packages?.create) {
        const list = Array.isArray(packages.create) ? packages.create : [packages.create];
        for (const p of list) {
          state.shipmentPackages.push({ id: `pkg_${state.shipmentPackages.length + 1}`, shipmentId: id, ...p });
        }
      }
      if (items?.create) {
        const list = Array.isArray(items.create) ? items.create : [items.create];
        for (const it of list) {
          state.shipmentItems.push({ id: `si_${state.shipmentItems.length + 1}`, shipmentId: id, ...it });
        }
      }
      if (trackingEvents?.create) {
        const list = Array.isArray(trackingEvents.create) ? trackingEvents.create : [trackingEvents.create];
        for (const ev of list) {
          state.trackingEvents.push({ id: `ev_${state.trackingEvents.length + 1}`, shipmentId: id, eventTime: new Date(), ...ev });
        }
      }
      return hydrateShipment(s);
    },
    update: async ({ where, data }) => {
      const s = state.shipments.get(where.id);
      if (!s) throw new Error('Shipment not found');
      Object.assign(s, data, { updatedAt: new Date() });
      return hydrateShipment(s);
    },
  };
  prisma.shipmentTrackingEvent = {
    create: async ({ data }) => {
      const ev = { id: `ev_${state.trackingEvents.length + 1}`, eventTime: new Date(), ...data };
      state.trackingEvents.push(ev);
      return ev;
    },
  };
  prisma.deliveryAttempt = {
    count: async ({ where }) => state.deliveryAttempts.filter((a) => matchesWhere(a, where)).length,
    create: async ({ data }) => {
      const row = { id: `att_${state.deliveryAttempts.length + 1}`, attemptTime: new Date(), ...data };
      state.deliveryAttempts.push(row);
      return row;
    },
  };
  prisma.proofOfDelivery = {
    upsert: async ({ where, update, create }) => {
      const existing = state.proofsOfDelivery.get(where.shipmentId);
      if (existing) {
        Object.assign(existing, update);
        return { ...existing };
      }
      const pod = { id: `pod_${state.proofsOfDelivery.size + 1}`, deliveredAt: new Date(), ...create };
      state.proofsOfDelivery.set(where.shipmentId, pod);
      return { ...pod };
    },
    create: async ({ data }) => {
      const pod = { id: `pod_${state.proofsOfDelivery.size + 1}`, deliveredAt: new Date(), ...data };
      state.proofsOfDelivery.set(data.shipmentId, pod);
      return { ...pod };
    },
  };
  prisma.logisticsRider = {
    findUnique: async ({ where }) => {
      let r = null;
      if (where.id) r = state.riders.get(where.id) || null;
      else if (where.profileId) {
        r = Array.from(state.riders.values()).find((x) => x.profileId === where.profileId) || null;
      }
      if (!r) return null;
      return {
        ...r,
        profile: state.profiles.get(r.profileId) || null,
        assignedWarehouse: state.warehouses.get(r.assignedWarehouseId) || null,
        earnings: state.riderEarnings.filter((e) => e.riderId === r.id),
        cashTransactions: state.riderCashTransactions.filter((c) => c.riderId === r.id),
      };
    },
    update: async ({ where, data }) => {
      const r = state.riders.get(where.id);
      if (!r) throw new Error('Rider not found');
      applyNumericOps(r, data, ['cashInHand', 'totalDeliveries', 'totalEarnings']);
      return { ...r };
    },
  };
  prisma.deliveryRunsheet = {
    findMany: async ({ where } = {}) =>
      Array.from(state.runsheets.values())
        .filter((rs) => matchesWhere(rs, where))
        .map((rs) => ({
          ...rs,
          warehouse: state.warehouses.get(rs.warehouseId) || null,
          shipments: Array.from(state.shipments.values())
            .filter((s) => s.runsheetId === rs.id)
            .map(hydrateShipment),
        })),
    findFirst: async ({ where } = {}) => {
      for (const rs of state.runsheets.values()) {
        if (matchesWhere(rs, where)) return { ...rs };
      }
      return null;
    },
    findUnique: async ({ where }) => {
      const rs = state.runsheets.get(where.id);
      return rs ? { ...rs } : null;
    },
    create: async ({ data }) => {
      const rs = {
        id: `drs_${state.runsheets.size + 1}`,
        totalShipments: 0,
        deliveredCount: 0,
        failedCount: 0,
        pendingCount: 0,
        expectedCodAmount: 0,
        collectedCodAmount: 0,
        settledCodAmount: 0,
        createdAt: new Date(),
        ...data,
      };
      state.runsheets.set(rs.id, rs);
      return { ...rs };
    },
    update: async ({ where, data }) => {
      const rs = state.runsheets.get(where.id);
      if (!rs) throw new Error('Runsheet not found');
      applyNumericOps(rs, data, ['totalShipments', 'deliveredCount', 'failedCount', 'pendingCount', 'collectedCodAmount']);
      for (const [k, v] of Object.entries(data)) {
        if (!['totalShipments', 'deliveredCount', 'failedCount', 'pendingCount', 'collectedCodAmount'].includes(k)) {
          rs[k] = v;
        }
      }
      return { ...rs };
    },
  };
  prisma.riderEarning = {
    create: async ({ data }) => {
      const row = { id: `earn_${state.riderEarnings.length + 1}`, createdAt: new Date(), ...data };
      state.riderEarnings.push(row);
      return row;
    },
  };
  prisma.riderCashTransaction = {
    create: async ({ data }) => {
      const row = { id: `cash_${state.riderCashTransactions.length + 1}`, createdAt: new Date(), ...data };
      state.riderCashTransactions.push(row);
      return row;
    },
  };
  prisma.wallet = {
    upsert: async ({ where, update, create }) => {
      let w = state.wallets.get(where.userId);
      if (w) {
        applyNumericOps(w, update, ['balance', 'pending']);
        return { ...w };
      }
      w = { id: `wal_${where.userId}`, ...create };
      state.wallets.set(where.userId, w);
      return { ...w };
    },
  };
  prisma.walletTransaction = {
    create: async ({ data }) => {
      const row = { id: `wtx_${state.walletTransactions.length + 1}`, createdAt: new Date(), ...data };
      state.walletTransactions.push(row);
      return row;
    },
  };
  prisma.notification = {
    create: async ({ data }) => {
      const row = { id: `notif_${state.notifications.length + 1}`, createdAt: new Date(), ...data };
      state.notifications.push(row);
      return row;
    },
  };
  prisma.adminAuditLog = {
    create: async ({ data }) => {
      const row = { id: `audit_${state.adminAuditLogs.length + 1}`, createdAt: new Date(), ...data };
      state.adminAuditLogs.push(row);
      return row;
    },
  };

  const txClient = {};
  for (const m of models) {
    if (m !== '$transaction') txClient[m] = prisma[m];
  }
  prisma.$transaction = async (callback, opts) => {
    state.txOptionsHistory.push(opts || null);
    return callback(txClient);
  };

  try {
    await fn(state);
  } finally {
    for (const m of models) prisma[m] = saved[m];
  }
}

test('adminReturns approval creates idempotent reverse LogisticsShipment, PickupRequest, OTP & tracking event inside Serializable tx', async () => {
  await withMockReverseEnv(async (state) => {
    const req = {
      params: { id: 'ret_1' },
      body: { status: 'approved', adminNotes: 'Approved for doorstep pickup' },
      user: { id: 'admin_1', email: 'admin@example.com', fullName: 'Admin One', role: 'ADMIN' },
    };
    const res = createMockRes();

    await adminReturnsController.updateReturnStatus(req, res);

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.success, true);
    assert.equal(state.shipments.size, 1);
    assert.equal(state.pickupRequests.size, 1);

    const revShipment = Array.from(state.shipments.values())[0];
    assert.equal(revShipment.shipmentType, 'REVERSE_PICKUP');
    assert.equal(revShipment.isReverse, true);
    assert.equal(revShipment.returnRequestId, 'ret_1');
    assert.equal(revShipment.orderId, 'ord_ret_1');
    assert.equal(revShipment.status, 'PICKUP_SCHEDULED');
    assert.equal(revShipment.reverseQcStatus, 'PENDING');
    assert.match(String(revShipment.deliveryOtp), /^\d{4}$/);

    const pkp = Array.from(state.pickupRequests.values())[0];
    assert.equal(pkp.pickupType, 'REVERSE_PICKUP');

    const ret = state.returnRequests.get('ret_1');
    assert.equal(ret.status, 'approved');
    assert.equal(ret.pickupOtp, revShipment.deliveryOtp);
    assert.equal(ret.qcStatus, 'PENDING');

    assert.ok(state.trackingEvents.some((e) => e.shipmentId === revShipment.id && e.eventName === 'REVERSE_PICKUP_SCHEDULED'));
    assert.ok(state.txOptionsHistory.some((opt) => opt?.isolationLevel === 'Serializable'));

    // Idempotency check: invoking createReversePickupForReturn again must NOT create duplicate shipment or pickupRequest
    const secondCall = await createReversePickupForReturn({ returnRequestId: 'ret_1' });
    assert.equal(secondCall.alreadyExists, true);
    assert.equal(secondCall.shipment.id, revShipment.id);
    assert.equal(state.shipments.size, 1);
    assert.equal(state.pickupRequests.size, 1);
  });
});

test('submitRiderReversePickupQc enforces assignment (403), timing-safe OTP (400), PASS flow & REJECT flow', async () => {
  await withMockReverseEnv(async (state) => {
    const created = await createReversePickupForReturn({ returnRequestId: 'ret_1' });
    const shipmentId = created.shipment.id;
    const validOtp = created.pickupOtp;

    // Assign to rider_1 (driver_1)
    const assigned = await assignReverseShipmentToRider({ shipmentId, riderId: 'rider_1' });
    assert.equal(assigned.runsheet.runsheetType, 'REVERSE_PICKUP');
    assert.equal(assigned.shipment.assignedDriverId, 'driver_1');
    assert.equal(assigned.shipment.status, 'PICKUP_SCHEDULED');

    // Unassigned rider (driver_2) -> 403
    await assert.rejects(
      () =>
        submitRiderReversePickupQc({
          riderProfile: { id: 'driver_2', fullName: 'Suresh Other' },
          shipmentId,
          otp: validOtp,
          decision: 'PASS',
          qcChecklist: { tagIntact: true, packagingIntact: true, itemMatches: true, unusedCondition: true },
          qcPhotos: ['https://cdn.example.com/proof.jpg'],
        }),
      (err) => err.statusCode === 403
    );

    // Wrong OTP -> 400
    const wrongOtp = validOtp === '0000' ? '9999' : '0000';
    await assert.rejects(
      () =>
        submitRiderReversePickupQc({
          riderProfile: { id: 'driver_1', fullName: 'Ramesh Rider' },
          shipmentId,
          otp: wrongOtp,
          decision: 'PASS',
          qcChecklist: { tagIntact: true, packagingIntact: true, itemMatches: true, unusedCondition: true },
          qcPhotos: ['https://cdn.example.com/proof.jpg'],
        }),
      (err) => err.statusCode === 400
    );

    // REJECT without rejectionReason -> 400
    await assert.rejects(
      () =>
        submitRiderReversePickupQc({
          riderProfile: { id: 'driver_1', fullName: 'Ramesh Rider' },
          shipmentId,
          otp: validOtp,
          decision: 'REJECT',
          qcChecklist: { tagIntact: false, packagingIntact: true, itemMatches: true, unusedCondition: false },
          qcPhotos: ['https://cdn.example.com/reject.jpg'],
          rejectionReason: '   ',
        }),
      (err) => err.statusCode === 400
    );

    // PASS flow
    const passResult = await submitRiderReversePickupQc({
      riderProfile: { id: 'driver_1', fullName: 'Ramesh Rider' },
      shipmentId,
      otp: validOtp,
      decision: 'PASS',
      qcChecklist: { tagIntact: true, packagingIntact: true, itemMatches: true, unusedCondition: true },
      qcPhotos: ['https://cdn.example.com/qc-pass-1.jpg'],
      qcNotes: 'Tags and saree intact',
      geoLocation: { latitude: 12.9716, longitude: 77.5946 },
    });

    assert.equal(passResult.decision, 'PASS');
    assert.equal(passResult.shipment.reverseQcStatus, 'QC_PASSED');
    assert.equal(passResult.shipment.status, 'IN_TRANSIT_RETURN');
    assert.equal(passResult.proofOfDelivery.proofType, 'REVERSE_PICKUP_QC');
    assert.equal(passResult.proofOfDelivery.qcPassed, true);
    assert.deepEqual(passResult.proofOfDelivery.photoUrls, ['https://cdn.example.com/qc-pass-1.jpg']);

    const retAfterPass = state.returnRequests.get('ret_1');
    assert.equal(retAfterPass.qcStatus, 'PASSED');
    assert.equal(retAfterPass.status, 'picked_up');
    assert.deepEqual(retAfterPass.qcPhotos, ['https://cdn.example.com/qc-pass-1.jpg']);

    // Verify REJECT flow on a second reverse shipment
    state.orders.set('ord_ret_2', {
      ...state.orders.get('ord_ret_1'),
      id: 'ord_ret_2',
    });
    state.orderItems.push({ id: 'oi_2', orderId: 'ord_ret_2', productId: 'prod_1', quantity: 1, price: 849 });
    state.returnRequests.set('ret_2', {
      id: 'ret_2',
      orderId: 'ord_ret_2',
      reason: 'Wrong color',
      status: 'approved',
      images: [],
      qcPhotos: [],
      refundEligible: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const created2 = await createReversePickupForReturn({ returnRequestId: 'ret_2', riderId: 'rider_1' });
    const rejResult = await submitRiderReversePickupQc({
      riderProfile: { id: 'driver_1', fullName: 'Ramesh Rider' },
      shipmentId: created2.shipment.id,
      otp: created2.pickupOtp,
      decision: 'REJECT',
      qcChecklist: { tagIntact: false, packagingIntact: false, itemMatches: false, unusedCondition: false },
      qcPhotos: ['https://cdn.example.com/qc-rej.jpg'],
      rejectionReason: 'Brand tags cut and item heavily worn',
    });

    assert.equal(rejResult.decision, 'REJECT');
    assert.equal(rejResult.shipment.reverseQcStatus, 'QC_REJECTED');
    assert.equal(rejResult.shipment.status, 'QC_REJECTED');
    assert.equal(state.returnRequests.get('ret_2').qcStatus, 'REJECTED');
    assert.equal(state.returnRequests.get('ret_2').status, 'qc_rejected');
    assert.equal(state.deliveryAttempts.length, 1);
  });
});

test('completeInboundReturnQc restocks LogisticsWarehouseStock for RESTOCKABLE & increments damagedStock for DAMAGED', async () => {
  await withMockReverseEnv(async (state) => {
    const created = await createReversePickupForReturn({ returnRequestId: 'ret_1', riderId: 'rider_1' });
    const shipmentId = created.shipment.id;

    // Cannot run inbound QC while still PICKUP_SCHEDULED
    await assert.rejects(
      () => completeInboundReturnQc({ shipmentId, condition: 'RESTOCKABLE' }),
      (err) => err.statusCode === 400
    );

    await submitRiderReversePickupQc({
      riderProfile: { id: 'driver_1', fullName: 'Ramesh Rider' },
      shipmentId,
      otp: created.pickupOtp,
      decision: 'PASS',
      qcChecklist: { tagIntact: true, packagingIntact: true, itemMatches: true, unusedCondition: true },
      qcPhotos: ['https://cdn.example.com/pass.jpg'],
    });

    // Inbound RESTOCKABLE -> +2 availableStock (from 10 -> 12)
    const inboundPass = await completeInboundReturnQc({
      shipmentId,
      condition: 'RESTOCKABLE',
      warehouseId: 'wh_1',
      notes: 'Clean and sealable for resale',
    });

    assert.equal(inboundPass.shipment.status, 'RETURNED_TO_WAREHOUSE');
    assert.equal(inboundPass.shipment.reverseQcStatus, 'HUB_VERIFIED_RESTOCKABLE');
    assert.equal(state.warehouseStocks.get('wh_1:prod_1:Bin-01').availableStock, 12);
    assert.equal(state.warehouseStocks.get('wh_1:prod_1:Bin-01').damagedStock, 1);
    assert.equal(state.returnRequests.get('ret_1').refundEligible, true);
    assert.equal(state.returnRequests.get('ret_1').status, 'received_at_hub');
    assert.equal(state.returnRequests.get('ret_1').qcStatus, 'HUB_RESTOCKABLE');
    assert.equal(state.orders.get('ord_ret_1').orderStatus, 'RETURNED');

    // Second order DAMAGED -> +1 damagedStock (from 1 -> 2)
    state.orders.set('ord_ret_2', { ...state.orders.get('ord_ret_1'), id: 'ord_ret_2' });
    state.orderItems.push({ id: 'oi_2', orderId: 'ord_ret_2', productId: 'prod_1', quantity: 1, price: 849 });
    state.returnRequests.set('ret_2', {
      id: 'ret_2',
      orderId: 'ord_ret_2',
      reason: 'Torn fabric',
      status: 'approved',
      images: [],
      qcPhotos: [],
      refundEligible: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const created2 = await createReversePickupForReturn({ returnRequestId: 'ret_2', riderId: 'rider_1' });
    await submitRiderReversePickupQc({
      riderProfile: { id: 'driver_1', fullName: 'Ramesh Rider' },
      shipmentId: created2.shipment.id,
      otp: created2.pickupOtp,
      decision: 'PASS',
      qcChecklist: { tagIntact: true, packagingIntact: true, itemMatches: true, unusedCondition: true },
      qcPhotos: ['https://cdn.example.com/pass2.jpg'],
    });

    const inboundDamaged = await completeInboundReturnQc({
      shipmentId: created2.shipment.id,
      condition: 'DAMAGED',
      warehouseId: 'wh_1',
      notes: 'Fabric torn, quarantine bin',
    });

    assert.equal(inboundDamaged.shipment.status, 'RETURNED_TO_WAREHOUSE');
    assert.equal(inboundDamaged.shipment.reverseQcStatus, 'HUB_VERIFIED_DAMAGED');
    assert.equal(state.warehouseStocks.get('wh_1:prod_1:Bin-01').availableStock, 12);
    assert.equal(state.warehouseStocks.get('wh_1:prod_1:Bin-01').damagedStock, 2);
    assert.equal(state.returnRequests.get('ret_2').refundEligible, true);
    assert.equal(state.returnRequests.get('ret_2').qcStatus, 'HUB_DAMAGED');
  });
});

test('riderOps dashboard strips OTP & exposes reverse pickup fields; reverse logistics routes enforce auth & roles end-to-end', async () => {
  await withMockReverseEnv(async (state) => {
    const prevSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = TEST_JWT_SECRET;

    const created = await createReversePickupForReturn({ returnRequestId: 'ret_1' });
    const shipmentId = created.shipment.id;

    // Mount logisticsRoutes on express app & dispatch in-process
    const app = express();
    app.use(express.json());
    app.use('/api/v1/logistics', logisticsRoutes);

    function dispatchRequest(method, reqPath, { token, body } = {}) {
      return new Promise((resolve, reject) => {
        const headers = {};
        if (token) headers.authorization = `Bearer ${token}`;
        const payload = body !== undefined ? Buffer.from(JSON.stringify(body), 'utf8') : null;
        if (payload) {
          headers['content-type'] = 'application/json';
          headers['content-length'] = String(payload.length);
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
        req.url = `/api/v1/logistics${reqPath}`;
        req.originalUrl = req.url;
        req.headers = headers;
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

    try {
      const driverToken = signServerToken({ uid: 'driver_1', role: 'DRIVER' }, { jwtSecret: TEST_JWT_SECRET });
      const adminToken = signServerToken({ uid: 'admin_1', role: 'ADMIN' }, { jwtSecret: TEST_JWT_SECRET });

      // Unauthenticated -> 401
      const unauthQc = await dispatchRequest('POST', `/rider/reverse-pickup/${shipmentId}/qc`, {
        body: { decision: 'PASS', otp: created.pickupOtp },
      });
      assert.equal(unauthQc.status, 401);

      const unauthInbound = await dispatchRequest('POST', `/returns/${shipmentId}/inbound-qc`, {
        body: { condition: 'RESTOCKABLE' },
      });
      assert.equal(unauthInbound.status, 401);

      const unauthAssign = await dispatchRequest('POST', '/returns/assign-runsheet', {
        body: { shipmentId, riderId: 'rider_1' },
      });
      assert.equal(unauthAssign.status, 401);

      // DRIVER cannot invoke hub-only endpoints -> 403
      const driverAssign = await dispatchRequest('POST', '/returns/assign-runsheet', {
        token: driverToken,
        body: { shipmentId, riderId: 'rider_1' },
      });
      assert.equal(driverAssign.status, 403);

      const driverInbound = await dispatchRequest('POST', `/returns/${shipmentId}/inbound-qc`, {
        token: driverToken,
        body: { condition: 'RESTOCKABLE' },
      });
      assert.equal(driverInbound.status, 403);

      // ADMIN assigns reverse runsheet -> 200
      const adminAssign = await dispatchRequest('POST', '/returns/assign-runsheet', {
        token: adminToken,
        body: { shipmentId, riderId: 'rider_1' },
      });
      assert.equal(adminAssign.status, 200);
      assert.equal(adminAssign.body.success, true);

      // Rider dashboard exposes reverse metadata & strips OTP
      const dashReq = { user: { id: 'driver_1', role: 'DRIVER' } };
      const dashRes = createMockRes();
      await riderOpsController.getMyRiderDashboard(dashReq, dashRes);
      assert.equal(dashRes.statusCode, 200);
      assert.equal(dashRes.body.data.activeParcels.length, 1);
      const parcel = dashRes.body.data.activeParcels[0];
      assert.equal(parcel.isReverse, true);
      assert.equal(parcel.shipmentType, 'REVERSE_PICKUP');
      assert.equal(parcel.returnReason, 'Defective border stitching');
      assert.equal(parcel.deliveryOtp, undefined);

      // DRIVER submits reverse pickup QC via route -> 200
      const qcRes = await dispatchRequest('POST', `/rider/reverse-pickup/${shipmentId}/qc`, {
        token: driverToken,
        body: {
          otp: created.pickupOtp,
          decision: 'PASS',
          qcChecklist: { tagIntact: true, packagingIntact: true, itemMatches: true, unusedCondition: true },
          qcPhotos: ['https://cdn.example.com/e2e-qc.jpg'],
          qcNotes: 'Verified at doorstep',
        },
      });
      assert.equal(qcRes.status, 200);
      assert.equal(qcRes.body.data.shipment.status, 'IN_TRANSIT_RETURN');

      // ADMIN completes inbound QC -> 200 & restocks warehouse
      const inboundRes = await dispatchRequest('POST', `/returns/${shipmentId}/inbound-qc`, {
        token: adminToken,
        body: { condition: 'RESTOCKABLE', warehouseId: 'wh_1', notes: 'Hub verified clean' },
      });
      assert.equal(inboundRes.status, 200);
      assert.equal(inboundRes.body.data.shipment.status, 'RETURNED_TO_WAREHOUSE');
      assert.equal(state.warehouseStocks.get('wh_1:prod_1:Bin-01').availableStock, 12);
    } finally {
      if (prevSecret === undefined) delete process.env.JWT_SECRET;
      else process.env.JWT_SECRET = prevSecret;
    }
  });
});

test('Fix Round 1 - adminReturns blocks any status mutation on already refunded return', async () => {
  await withMockReverseEnv(async (state) => {
    state.returnRequests.get('ret_1').status = 'refunded';

    for (const targetStatus of ['approved', 'picked_up', 'rejected', 'requested', 'refunded']) {
      const req = {
        params: { id: 'ret_1' },
        body: { status: targetStatus },
        user: { id: 'admin_1', email: 'admin@example.com', fullName: 'Admin One', role: 'ADMIN' },
      };
      const res = createMockRes();
      await adminReturnsController.updateReturnStatus(req, res);

      assert.equal(res.statusCode, 400);
      assert.equal(res.body.success, false);
      assert.equal(state.returnRequests.get('ret_1').status, 'refunded');
    }
  });
});

test('Fix Round 1 - completeInboundReturnQc preserves refunded status and blocks double inbound QC on RETURNED_TO_WAREHOUSE', async () => {
  await withMockReverseEnv(async (state) => {
    const created = await createReversePickupForReturn({ returnRequestId: 'ret_1', riderId: 'rider_1' });
    const shipmentId = created.shipment.id;

    await submitRiderReversePickupQc({
      riderProfile: { id: 'driver_1', fullName: 'Ramesh Rider' },
      shipmentId,
      otp: created.pickupOtp,
      decision: 'PASS',
      qcChecklist: { tagIntact: true, packagingIntact: true, itemMatches: true, unusedCondition: true },
      qcPhotos: ['https://cdn.example.com/pass.jpg'],
    });

    // Simulate admin having already issued refund before hub inbound scan
    state.returnRequests.get('ret_1').status = 'refunded';

    const inboundRes = await completeInboundReturnQc({
      shipmentId,
      condition: 'RESTOCKABLE',
      warehouseId: 'wh_1',
    });

    assert.equal(inboundRes.shipment.status, 'RETURNED_TO_WAREHOUSE');
    assert.equal(state.returnRequests.get('ret_1').status, 'refunded');
    assert.equal(state.warehouseStocks.get('wh_1:prod_1:Bin-01').availableStock, 12);

    // Second inbound QC call on already RETURNED_TO_WAREHOUSE shipment must fail with 400 and NOT double-restock
    await assert.rejects(
      () => completeInboundReturnQc({ shipmentId, condition: 'RESTOCKABLE', warehouseId: 'wh_1' }),
      (err) => err.statusCode === 400
    );
    assert.equal(state.warehouseStocks.get('wh_1:prod_1:Bin-01').availableStock, 12);
  });
});

test('Fix Round 1 - submitRiderReversePickupQc blocks duplicate REJECT on QC_REJECTED and blocks CANCELLED', async () => {
  await withMockReverseEnv(async (state) => {
    const created = await createReversePickupForReturn({ returnRequestId: 'ret_1', riderId: 'rider_1' });
    const shipmentId = created.shipment.id;

    await submitRiderReversePickupQc({
      riderProfile: { id: 'driver_1', fullName: 'Ramesh Rider' },
      shipmentId,
      otp: created.pickupOtp,
      decision: 'REJECT',
      qcChecklist: { tagIntact: false, packagingIntact: true, itemMatches: true, unusedCondition: false },
      qcPhotos: ['https://cdn.example.com/rej1.jpg'],
      rejectionReason: 'Tag missing at doorstep',
    });

    const attemptsAfterFirst = state.deliveryAttempts.length;
    const eventsAfterFirst = state.trackingEvents.length;
    const runsheetId = state.shipments.get(shipmentId).runsheetId;
    const failedCountAfterFirst = state.runsheets.get(runsheetId).failedCount;

    // Duplicate REJECT on QC_REJECTED -> 400, no extra attempts/events/failedCount
    await assert.rejects(
      () =>
        submitRiderReversePickupQc({
          riderProfile: { id: 'driver_1', fullName: 'Ramesh Rider' },
          shipmentId,
          otp: created.pickupOtp,
          decision: 'REJECT',
          qcChecklist: { tagIntact: false, packagingIntact: true, itemMatches: true, unusedCondition: false },
          qcPhotos: ['https://cdn.example.com/rej2.jpg'],
          rejectionReason: 'Duplicate attempt',
        }),
      (err) => err.statusCode === 400
    );

    assert.equal(state.deliveryAttempts.length, attemptsAfterFirst);
    assert.equal(state.trackingEvents.length, eventsAfterFirst);
    assert.equal(state.runsheets.get(runsheetId).failedCount, failedCountAfterFirst);

    // CANCELLED shipment -> 400
    state.orders.set('ord_ret_2', { ...state.orders.get('ord_ret_1'), id: 'ord_ret_2' });
    state.returnRequests.set('ret_2', {
      id: 'ret_2',
      orderId: 'ord_ret_2',
      reason: 'Wrong size',
      status: 'approved',
      images: [],
      qcPhotos: [],
      refundEligible: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const created2 = await createReversePickupForReturn({ returnRequestId: 'ret_2', riderId: 'rider_1' });
    state.shipments.get(created2.shipment.id).status = 'CANCELLED';

    await assert.rejects(
      () =>
        submitRiderReversePickupQc({
          riderProfile: { id: 'driver_1', fullName: 'Ramesh Rider' },
          shipmentId: created2.shipment.id,
          otp: created2.pickupOtp,
          decision: 'PASS',
          qcChecklist: { tagIntact: true, packagingIntact: true, itemMatches: true, unusedCondition: true },
          qcPhotos: ['https://cdn.example.com/ok.jpg'],
        }),
      (err) => err.statusCode === 400
    );
  });
});

test('Fix Round 1 - forward PICKUP_SCHEDULED isolation, strict photo schemes, explicit warehouse/partner 404 & runsheet reassignment decrement', async () => {
  assert.notEqual(LOGISTICS_TO_ORDER_STATUS_MAP.PICKUP_SCHEDULED, 'RETURN_REQUESTED');

  await withMockReverseEnv(async (state) => {
    // Forward order stays CONFIRMED/ORDERED on PICKUP_SCHEDULED
    state.orders.set('ord_fwd_1', {
      id: 'ord_fwd_1',
      userId: 'cust_1',
      orderStatus: 'CONFIRMED',
      paymentMethod: 'PREPAID',
      paymentStatus: 'PAID',
      shippingAddress: { city: 'Delhi' },
    });
    await syncShipmentToParentOrder(
      prisma,
      { orderId: 'ord_fwd_1', isReverse: false, shipmentType: 'FORWARD', awbNumber: 'DEL123', partner: null },
      'PICKUP_SCHEDULED'
    );
    assert.equal(state.orders.get('ord_fwd_1').orderStatus, 'CONFIRMED');

    // Explicit non-existent warehouseId -> 404
    await assert.rejects(
      () => createReversePickupForReturn({ returnRequestId: 'ret_1', warehouseId: 'wh_nonexistent' }),
      (err) => err.statusCode === 404
    );

    // Explicit non-existent partnerId -> 404
    await assert.rejects(
      () => createReversePickupForReturn({ returnRequestId: 'ret_1', partnerId: 'part_nonexistent' }),
      (err) => err.statusCode === 404
    );

    const created = await createReversePickupForReturn({ returnRequestId: 'ret_1', riderId: 'rider_1' });
    const shipmentId = created.shipment.id;
    const oldRunsheetId = created.runsheet.id;
    assert.equal(state.runsheets.get(oldRunsheetId).totalShipments, 1);
    assert.equal(state.runsheets.get(oldRunsheetId).pendingCount, 1);

    // Reassign to rider_2 -> old runsheet counts decrement cleanly
    const reassigned = await assignReverseShipmentToRider({ shipmentId, riderId: 'rider_2' });
    assert.equal(state.runsheets.get(oldRunsheetId).totalShipments, 0);
    assert.equal(state.runsheets.get(oldRunsheetId).pendingCount, 0);
    assert.equal(state.runsheets.get(reassigned.runsheet.id).totalShipments, 1);
    assert.equal(state.runsheets.get(reassigned.runsheet.id).pendingCount, 1);

    // Disallowed photo URI scheme rejected with 400
    await assert.rejects(
      () =>
        submitRiderReversePickupQc({
          riderProfile: { id: 'driver_2', fullName: 'Suresh Other' },
          shipmentId,
          otp: created.pickupOtp,
          decision: 'PASS',
          qcChecklist: { tagIntact: true, packagingIntact: true, itemMatches: true, unusedCondition: true },
          qcPhotos: ['javascript:alert(1)'],
        }),
      (err) => err.statusCode === 400
    );

    // Explicit non-existent warehouseId in completeInboundReturnQc -> 404
    await submitRiderReversePickupQc({
      riderProfile: { id: 'driver_2', fullName: 'Suresh Other' },
      shipmentId,
      otp: created.pickupOtp,
      decision: 'PASS',
      qcChecklist: { tagIntact: true, packagingIntact: true, itemMatches: true, unusedCondition: true },
      qcPhotos: ['https://cdn.example.com/valid-proof.jpg'],
    });
    await assert.rejects(
      () => completeInboundReturnQc({ shipmentId, condition: 'RESTOCKABLE', warehouseId: 'wh_nonexistent' }),
      (err) => err.statusCode === 404
    );
  });
});
