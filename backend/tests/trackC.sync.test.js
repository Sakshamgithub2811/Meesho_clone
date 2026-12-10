import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mock } from 'node:test';

import prisma from '../src/config/prisma.js';
import transporter from '../src/config/emailTransporter.js';
import redisClient from '../src/config/redisClient.js';
import * as orderController from '../src/controllers/order.controller.js';
import * as shipmentController from '../src/controllers/logistics/shipment.controller.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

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

async function withMockTrackCEnv(fn) {
  const savedPrisma = {
    profile: prisma.profile,
    product: prisma.product,
    order: prisma.order,
    orderItem: prisma.orderItem,
    wallet: prisma.wallet,
    walletTransaction: prisma.walletTransaction,
    deliveryTask: prisma.deliveryTask,
    logisticsShipment: prisma.logisticsShipment,
    shipmentTrackingEvent: prisma.shipmentTrackingEvent,
    logisticsWarehouseStock: prisma.logisticsWarehouseStock,
    logisticsWarehouse: prisma.logisticsWarehouse,
    logisticsPartner: prisma.logisticsPartner,
    $transaction: prisma.$transaction,
  };

  const state = {
    profiles: new Map([
      ['cust_1', { id: 'cust_1', email: 'cust1@example.com', fullName: 'Customer One', role: 'CUSTOMER', isActive: true, isDeleted: false }],
      ['cust_2', { id: 'cust_2', email: 'cust2@example.com', fullName: 'Customer Two', role: 'CUSTOMER', isActive: true, isDeleted: false }],
      ['sup_1', { id: 'sup_1', email: 'sup1@example.com', fullName: 'Supplier One', role: 'SUPPLIER', isActive: true, isDeleted: false }],
      ['driver_1', { id: 'driver_1', email: 'driver1@example.com', fullName: 'Driver One', role: 'DRIVER', isActive: true, isDeleted: false }],
      ['aff_1', { id: 'aff_1', email: 'aff1@example.com', fullName: 'Affiliate One', role: 'RESELLER', isActive: true, isDeleted: false }],
      ['admin_1', { id: 'admin_1', email: 'admin@example.com', fullName: 'Admin One', role: 'ADMIN', isActive: true, isDeleted: false }],
    ]),
    products: new Map([
      ['prod_1', { id: 'prod_1', title: 'Silk Saree', price: 999, stock: 25, supplierId: 'sup_1', images: ['https://cdn.example.com/1.jpg'] }],
      ['prod_2', { id: 'prod_2', title: 'Cotton Kurti', price: 499, stock: 15, supplierId: 'sup_1', images: ['https://cdn.example.com/2.jpg'] }],
    ]),
    orders: new Map(),
    orderItems: [],
    wallets: new Map([
      ['cust_1', { id: 'wal_cust_1', userId: 'cust_1', balance: 0, pending: 0 }],
      ['aff_1', { id: 'wal_aff_1', userId: 'aff_1', balance: 200, pending: 0 }],
    ]),
    walletTransactions: [],
    warehouses: new Map([
      ['wh_1', { id: 'wh_1', warehouseCode: 'WH-DEL-01', name: 'Delhi Hub', city: 'New Delhi', state: 'Delhi', pincode: '110001' }],
    ]),
    partners: new Map([
      ['part_1', { id: 'part_1', partnerCode: 'DEL', name: 'Delhivery Express', trackingUrlTemplate: 'https://www.delhivery.com/track/package/{AWB}' }],
    ]),
    shipments: new Map(),
    shipmentItems: [],
    trackingEvents: [],
    warehouseStocks: new Map(),
    sentEmails: [],
    txOptionsHistory: [],
  };

  const mailMock = mock.method(transporter, 'sendMail', async (opts) => {
    state.sentEmails.push(opts);
    return { messageId: `msg_${state.sentEmails.length}` };
  });

  function hydrateOrder(o) {
    if (!o) return null;
    const items = state.orderItems
      .filter((it) => it.orderId === o.id)
      .map((it) => ({ ...it, product: state.products.get(it.productId) || null }));
    const logisticsShipments = Array.from(state.shipments.values())
      .filter((s) => s.orderId === o.id && !s.isDeleted)
      .map((s) => ({
        ...s,
        partner: s.partnerId ? state.partners.get(s.partnerId) || null : null,
        warehouse: s.warehouseId ? state.warehouses.get(s.warehouseId) || null : null,
        items: state.shipmentItems.filter((si) => si.shipmentId === s.id),
        trackingEvents: state.trackingEvents.filter((ev) => ev.shipmentId === s.id),
      }));
    return {
      ...o,
      user: state.profiles.get(o.userId) || null,
      items,
      logisticsShipments,
      returnRequest: null,
      deliveryTask: null,
    };
  }

  function hydrateShipment(s) {
    if (!s) return null;
    return {
      ...s,
      partner: s.partnerId ? state.partners.get(s.partnerId) || null : null,
      warehouse: s.warehouseId ? state.warehouses.get(s.warehouseId) || null : null,
      items: state.shipmentItems.filter((si) => si.shipmentId === s.id),
      trackingEvents: state.trackingEvents.filter((ev) => ev.shipmentId === s.id),
    };
  }

  prisma.profile = {
    findUnique: async ({ where }) => state.profiles.get(where.id) || null,
  };
  prisma.product = {
    findUnique: async ({ where }) => state.products.get(where.id) || null,
  };
  prisma.order = {
    findMany: async ({ where } = {}) =>
      Array.from(state.orders.values())
        .filter((o) => matchesWhere(o, where))
        .map(hydrateOrder),
    findUnique: async ({ where }) => hydrateOrder(state.orders.get(where.id) || null),
    update: async ({ where, data }) => {
      const o = state.orders.get(where.id);
      if (!o) throw new Error('Order not found');
      Object.assign(o, data, { updatedAt: new Date() });
      return hydrateOrder(o);
    },
  };
  prisma.orderItem = {
    updateMany: async ({ where, data }) => {
      let count = 0;
      for (const it of state.orderItems) {
        if (matchesWhere(it, where)) {
          Object.assign(it, data);
          count += 1;
        }
      }
      return { count };
    },
  };
  prisma.deliveryTask = {
    updateMany: async () => ({ count: 0 }),
  };
  prisma.wallet = {
    findUnique: async ({ where }) => {
      const w = where.userId
        ? state.wallets.get(where.userId)
        : Array.from(state.wallets.values()).find((x) => x.id === where.id);
      return w ? { ...w } : null;
    },
    create: async ({ data }) => {
      const w = { id: `wal_${data.userId}`, userId: data.userId, balance: Number(data.balance || 0), pending: 0 };
      state.wallets.set(data.userId, w);
      return { ...w };
    },
    update: async ({ where, data }) => {
      const w = Array.from(state.wallets.values()).find((x) => x.id === where.id || x.userId === where.userId);
      if (!w) throw new Error('Wallet not found');
      applyNumericOps(w, data, ['balance', 'pending']);
      return { ...w };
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
      const txRow = { id: `wtx_${state.walletTransactions.length + 1}`, createdAt: new Date(), ...data };
      state.walletTransactions.push(txRow);
      return txRow;
    },
  };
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
    update: async ({ where, data }) => {
      const s = state.shipments.get(where.id);
      if (!s) throw new Error('Shipment not found');
      Object.assign(s, data, { updatedAt: new Date() });
      return hydrateShipment(s);
    },
    updateMany: async ({ where, data }) => {
      let count = 0;
      for (const s of state.shipments.values()) {
        if (matchesWhere(s, where)) {
          Object.assign(s, data, { updatedAt: new Date() });
          count += 1;
        }
      }
      return { count };
    },
  };
  prisma.shipmentTrackingEvent = {
    create: async ({ data }) => {
      const ev = { id: `ev_${state.trackingEvents.length + 1}`, eventTime: new Date(), ...data };
      state.trackingEvents.push(ev);
      return ev;
    },
  };
  prisma.logisticsWarehouseStock = {
    findMany: async ({ where } = {}) =>
      Array.from(state.warehouseStocks.values())
        .filter((st) => matchesWhere(st, where))
        .map((st) => ({ ...st })),
    updateMany: async ({ where, data }) => {
      let count = 0;
      for (const st of state.warehouseStocks.values()) {
        if (matchesWhere(st, where)) {
          applyNumericOps(st, data, ['availableStock', 'reservedStock', 'damagedStock']);
          count += 1;
        }
      }
      return { count };
    },
  };

  const txClient = {
    profile: prisma.profile,
    product: prisma.product,
    order: prisma.order,
    orderItem: prisma.orderItem,
    wallet: prisma.wallet,
    walletTransaction: prisma.walletTransaction,
    deliveryTask: prisma.deliveryTask,
    logisticsShipment: prisma.logisticsShipment,
    shipmentTrackingEvent: prisma.shipmentTrackingEvent,
    logisticsWarehouseStock: prisma.logisticsWarehouseStock,
  };

  prisma.$transaction = async (cb, opts) => {
    state.txOptionsHistory.push(opts || {});
    return cb(txClient);
  };

  try {
    await fn({ state });
  } finally {
    mailMock.mock.restore();
    Object.assign(prisma, savedPrisma);
  }
}

test('Track C1 OTP Sync: getOrders & getOrderById expose LogisticsShipment.deliveryOtp cleanly and return null when absent', async () => {
  await withMockTrackCEnv(async ({ state }) => {
    state.orders.set('ord_no_ship', {
      id: 'ord_no_ship',
      userId: 'cust_1',
      totalAmount: 999,
      shippingAddress: { name: 'Customer One', email: 'cust1@example.com' },
      paymentMethod: 'UPI',
      paymentStatus: 'PAID',
      orderStatus: 'ORDERED',
      createdAt: new Date('2026-12-09T10:00:00Z'),
    });
    state.orderItems.push({ id: 'oi_1', orderId: 'ord_no_ship', productId: 'prod_1', quantity: 1, price: 999 });

    state.orders.set('ord_with_ship', {
      id: 'ord_with_ship',
      userId: 'cust_1',
      totalAmount: 499,
      shippingAddress: { name: 'Customer One', email: 'cust1@example.com' },
      paymentMethod: 'UPI',
      paymentStatus: 'PAID',
      orderStatus: 'OUT_FOR_DELIVERY',
      createdAt: new Date('2026-12-10T10:00:00Z'),
    });
    state.orderItems.push({ id: 'oi_2', orderId: 'ord_with_ship', productId: 'prod_2', quantity: 1, price: 499 });
    state.shipments.set('shp_1', {
      id: 'shp_1',
      shipmentNumber: 'SHP-20261210-100001',
      orderId: 'ord_with_ship',
      warehouseId: 'wh_1',
      partnerId: 'part_1',
      awbNumber: 'DEL777888999',
      shipmentType: 'FORWARD',
      isReverse: false,
      status: 'OUT_FOR_DELIVERY',
      deliveryOtp: '7391',
      isDeleted: false,
      createdAt: new Date('2026-12-10T11:00:00Z'),
    });

    // Customer 2 order (must never leak to Customer 1)
    state.orders.set('ord_other_cust', {
      id: 'ord_other_cust',
      userId: 'cust_2',
      totalAmount: 999,
      shippingAddress: { name: 'Customer Two', email: 'cust2@example.com' },
      paymentMethod: 'UPI',
      paymentStatus: 'PAID',
      orderStatus: 'OUT_FOR_DELIVERY',
      createdAt: new Date(),
    });
    state.shipments.set('shp_other', {
      id: 'shp_other',
      shipmentNumber: 'SHP-20261210-200002',
      orderId: 'ord_other_cust',
      warehouseId: 'wh_1',
      partnerId: 'part_1',
      awbNumber: 'DEL111222333',
      shipmentType: 'FORWARD',
      isReverse: false,
      status: 'OUT_FOR_DELIVERY',
      deliveryOtp: '9911',
      isDeleted: false,
      createdAt: new Date(),
    });

    // 1. getOrders returns null before shipment OTP exists, and exact LogisticsShipment.deliveryOtp when present
    const listRes = createMockRes();
    await orderController.getOrders(
      { user: { id: 'cust_1', role: 'CUSTOMER' }, query: { userId: 'cust_2' } },
      listRes
    );
    assert.equal(listRes.statusCode, 200);
    const noShipOrder = listRes.body.data.find((o) => o.id === 'ord_no_ship');
    const withShipOrder = listRes.body.data.find((o) => o.id === 'ord_with_ship');
    assert.ok(noShipOrder, 'ord_no_ship must be returned');
    assert.equal(noShipOrder.deliveryOtp, null, 'Order without shipment must return deliveryOtp: null (no hash fabrication)');
    assert.ok(withShipOrder, 'ord_with_ship must be returned');
    assert.equal(withShipOrder.deliveryOtp, '7391', 'Order must return exact LogisticsShipment.deliveryOtp');
    assert.equal(withShipOrder.shipment?.deliveryOtp, '7391');
    assert.equal(withShipOrder.awb, 'DEL777888999');
    assert.equal(listRes.body.data.some((o) => o.id === 'ord_other_cust'), false, 'Must never expose other user orders');

    // 2. getOrderById for owner returns exact OTP; for cross-user returns 403; for supplier omits OTP
    const getOwnRes = createMockRes();
    await orderController.getOrderById(
      { params: { id: 'ord_with_ship' }, user: { id: 'cust_1', role: 'CUSTOMER' } },
      getOwnRes
    );
    assert.equal(getOwnRes.statusCode, 200);
    assert.equal(getOwnRes.body.data.deliveryOtp, '7391');

    const getOtherRes = createMockRes();
    await orderController.getOrderById(
      { params: { id: 'ord_other_cust' }, user: { id: 'cust_1', role: 'CUSTOMER' } },
      getOtherRes
    );
    assert.equal(getOtherRes.statusCode, 403);

    const getSupRes = createMockRes();
    await orderController.getOrderById(
      { params: { id: 'ord_with_ship' }, user: { id: 'sup_1', role: 'SUPPLIER' } },
      getSupRes
    );
    assert.equal(getSupRes.statusCode, 200);
    assert.equal(getSupRes.body.data.deliveryOtp, null, 'Supplier must not receive customer deliveryOtp');
    assert.equal(getSupRes.body.data.shipment?.deliveryOtp ?? null, null);
  });
});

test('Track C1 OTP Sync: OUT_FOR_DELIVERY generates/persists 4-digit PIN on LogisticsShipment & emails exact PIN', async () => {
  await withMockTrackCEnv(async ({ state }) => {
    state.orders.set('ord_ofd_new', {
      id: 'ord_ofd_new',
      userId: 'cust_1',
      totalAmount: 999,
      shippingAddress: { name: 'Customer One', email: 'cust1@example.com' },
      paymentMethod: 'UPI',
      paymentStatus: 'PAID',
      orderStatus: 'SHIPPED',
      createdAt: new Date(),
    });
    state.orderItems.push({ id: 'oi_3', orderId: 'ord_ofd_new', productId: 'prod_1', quantity: 1, price: 999 });
    state.shipments.set('shp_new', {
      id: 'shp_new',
      shipmentNumber: 'SHP-20261210-300003',
      orderId: 'ord_ofd_new',
      warehouseId: 'wh_1',
      partnerId: 'part_1',
      awbNumber: 'DEL444555666',
      shipmentType: 'FORWARD',
      isReverse: false,
      status: 'IN_TRANSIT',
      driverId: 'driver_1',
      assignedDriverId: 'driver_1',
      deliveryOtp: null,
      isDeleted: false,
      createdAt: new Date(),
    });

    const ofdRes = createMockRes();
    await orderController.updateOrderStatus(
      {
        params: { id: 'ord_ofd_new' },
        body: { status: 'OUT_FOR_DELIVERY' },
        user: { id: 'admin_1', role: 'ADMIN' },
        headers: {},
      },
      ofdRes
    );
    assert.equal(ofdRes.statusCode, 200);
    const persistedOtp = state.shipments.get('shp_new').deliveryOtp;
    assert.match(String(persistedOtp), /^\d{4}$/, 'Must generate and persist cryptographic 4-digit PIN on LogisticsShipment');
    assert.equal(ofdRes.body.data.deliveryOtp, persistedOtp, 'Response deliveryOtp must match LogisticsShipment.deliveryOtp');

    // Wait one tick for async email dispatch
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(state.sentEmails.length, 1);
    assert.ok(
      state.sentEmails[0].subject.includes(persistedOtp) && state.sentEmails[0].html.includes(persistedOtp),
      'Out-for-delivery email must contain exact LogisticsShipment.deliveryOtp'
    );

    // sendOtpEmail must also use exact LogisticsShipment.deliveryOtp (ignoring client spoofed otp) and strip otp from customer response
    const sendOtpRes = createMockRes();
    await orderController.sendOtpEmail(
      {
        body: { orderId: 'ord_ofd_new', otp: '0000', type: 'DELIVERY', email: 'cust1@example.com' },
        user: { id: 'cust_1', role: 'CUSTOMER', email: 'cust1@example.com' },
      },
      sendOtpRes
    );
    assert.equal(sendOtpRes.statusCode, 200);
    assert.equal(sendOtpRes.body.otp, undefined);
    assert.equal(state.sentEmails.length, 2);
    assert.ok(
      state.sentEmails[1].html.includes(persistedOtp) && !state.sentEmails[1].html.includes('>0000<'),
      'sendOtpEmail must use LogisticsShipment.deliveryOtp, never client-supplied OTP'
    );

    // resendDeliveryOtpEmail must reuse the exact persisted LogisticsShipment.deliveryOtp
    const resendRes = createMockRes();
    await orderController.resendDeliveryOtpEmail(
      {
        params: { id: 'ord_ofd_new' },
        body: {},
        user: { id: 'admin_1', role: 'ADMIN' },
      },
      resendRes
    );
    assert.equal(resendRes.statusCode, 200);
    assert.equal(resendRes.body.data.otp, persistedOtp);

    // Security: DRIVER calling resendDeliveryOtpEmail must NOT receive buyer OTP in message or data
    const driverResendRes = createMockRes();
    await orderController.resendDeliveryOtpEmail(
      {
        params: { id: 'ord_ofd_new' },
        body: {},
        user: { id: 'driver_1', role: 'DRIVER', email: 'driver1@example.com' },
      },
      driverResendRes
    );
    assert.equal(driverResendRes.statusCode, 200);
    assert.equal(driverResendRes.body.data?.otp, undefined, 'DRIVER must never receive buyer OTP in resendDeliveryOtpEmail data');
    assert.equal(
      driverResendRes.body.message.includes('(OTP:') || driverResendRes.body.message.includes(persistedOtp),
      false,
      'DRIVER must never receive buyer OTP in resendDeliveryOtpEmail message'
    );

    // Security: DRIVER or SUPPLIER calling sendOtpEmail to their own req.user.email must reject with 403
    const driverSendSelfRes = createMockRes();
    await orderController.sendOtpEmail(
      {
        body: { orderId: 'ord_ofd_new', type: 'DELIVERY', email: 'driver1@example.com' },
        user: { id: 'driver_1', role: 'DRIVER', email: 'driver1@example.com' },
      },
      driverSendSelfRes
    );
    assert.equal(driverSendSelfRes.statusCode, 403, 'DRIVER must not be allowed to dispatch buyer OTP to own email');

    const supSendSelfRes = createMockRes();
    await orderController.sendOtpEmail(
      {
        body: { orderId: 'ord_ofd_new', type: 'DELIVERY', email: 'sup1@example.com' },
        user: { id: 'sup_1', role: 'SUPPLIER', email: 'sup1@example.com' },
      },
      supSendSelfRes
    );
    assert.equal(supSendSelfRes.statusCode, 403, 'SUPPLIER must not be allowed to dispatch buyer OTP to own email');

    // shipment.controller.js updateShipmentStatus -> OUT_FOR_DELIVERY also preserves/generates deliveryOtp
    state.orders.set('ord_shp_ctrl', {
      id: 'ord_shp_ctrl',
      userId: 'cust_1',
      totalAmount: 499,
      shippingAddress: { name: 'Customer One', email: 'cust1@example.com' },
      paymentMethod: 'COD',
      paymentStatus: 'PENDING',
      orderStatus: 'SHIPPED',
      createdAt: new Date(),
    });
    state.shipments.set('shp_ctrl', {
      id: 'shp_ctrl',
      shipmentNumber: 'SHP-20261210-400004',
      orderId: 'ord_shp_ctrl',
      warehouseId: 'wh_1',
      partnerId: 'part_1',
      awbNumber: 'DEL888999000',
      shipmentType: 'FORWARD',
      isReverse: false,
      status: 'IN_TRANSIT',
      deliveryOtp: null,
      isDeleted: false,
      createdAt: new Date(),
    });

    const shpUpdRes = createMockRes();
    await shipmentController.updateShipmentStatus(
      { params: { id: 'shp_ctrl' }, body: { status: 'OUT_FOR_DELIVERY' }, user: { id: 'admin_1', role: 'ADMIN' } },
      shpUpdRes
    );
    assert.equal(shpUpdRes.statusCode, 200);
    const shpCtrlOtp = state.shipments.get('shp_ctrl').deliveryOtp;
    assert.match(String(shpCtrlOtp), /^\d{4}$/);
    assert.equal(shpUpdRes.body.data.deliveryOtp, shpCtrlOtp);
  });
});

test('Track C1 Cancel Hook: cancelOrder cancels un-dispatched shipment, logs TrackingEvent, releases LogisticsWarehouseStock, and preserves affiliate clawback', async () => {
  await withMockTrackCEnv(async ({ state }) => {
    state.orders.set('ord_cancel_ok', {
      id: 'ord_cancel_ok',
      userId: 'cust_1',
      totalAmount: 1500,
      shippingAddress: {
        name: 'Customer One',
        email: 'cust1@example.com',
        affiliateId: 'aff_1',
        resellerMargin: 120,
      },
      paymentMethod: 'UPI',
      paymentStatus: 'PAID',
      orderStatus: 'CONFIRMED',
      createdAt: new Date(),
    });
    state.orderItems.push({ id: 'oi_c1', orderId: 'ord_cancel_ok', productId: 'prod_1', quantity: 2, price: 750 });

    // Previously credited affiliate margin transaction so clawbackAffiliateMarginInTx must reverse it
    state.walletTransactions.push({
      id: 'wtx_aff_credit',
      walletId: 'wal_aff_1',
      amount: 120,
      type: 'credit',
      description: 'Affiliate Margin Earned for Order #ord_canc',
      orderId: 'ord_cancel_ok',
      createdAt: new Date(),
    });

    state.shipments.set('shp_cancel_ok', {
      id: 'shp_cancel_ok',
      shipmentNumber: 'SHP-20261210-500005',
      orderId: 'ord_cancel_ok',
      warehouseId: 'wh_1',
      partnerId: 'part_1',
      awbNumber: 'DEL123123123',
      shipmentType: 'FORWARD',
      isReverse: false,
      status: 'READY_FOR_DISPATCH',
      deliveryOtp: null,
      isDeleted: false,
      createdAt: new Date(),
    });
    state.shipmentItems.push({
      id: 'si_1',
      shipmentId: 'shp_cancel_ok',
      orderItemId: 'oi_c1',
      productId: 'prod_1',
      quantity: 2,
    });
    state.warehouseStocks.set('stk_1', {
      id: 'stk_1',
      warehouseId: 'wh_1',
      productId: 'prod_1',
      bin: 'Bin-01',
      availableStock: 8,
      reservedStock: 5,
      damagedStock: 0,
    });

    const res = createMockRes();
    await orderController.cancelOrder(
      { params: { id: 'ord_cancel_ok' }, body: { reason: 'Ordered wrong size' }, user: { id: 'cust_1', role: 'CUSTOMER' } },
      res
    );

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.data.shipmentStatus, 'CANCELLED', 'cancelOrder response must reflect shipmentStatus: CANCELLED');
    assert.equal(res.body.data.deliveryOtp, null, 'cancelOrder response must clear deliveryOtp');
    assert.equal(state.orders.get('ord_cancel_ok').orderStatus, 'CANCELLED');
    assert.equal(state.orders.get('ord_cancel_ok').paymentStatus, 'REFUNDED');
    assert.equal(state.shipments.get('shp_cancel_ok').status, 'CANCELLED', 'Forward shipment must transition to CANCELLED');

    const cancelEvent = state.trackingEvents.find(
      (ev) => ev.shipmentId === 'shp_cancel_ok' && ev.status === 'CANCELLED'
    );
    assert.ok(cancelEvent, 'ShipmentTrackingEvent with status CANCELLED must be recorded');

    const stock = state.warehouseStocks.get('stk_1');
    assert.equal(stock.reservedStock, 3, 'reservedStock must decrement from 5 by 2 -> 3');
    assert.equal(stock.availableStock, 10, 'availableStock must increment from 8 by 2 -> 10');

    // Buyer refunded + Affiliate margin clawed back atomically
    assert.equal(state.wallets.get('cust_1').balance, 1500, 'Customer wallet must receive ₹1500 refund');
    assert.equal(state.wallets.get('aff_1').balance, 80, 'Affiliate margin (120) must be clawed back from 200 -> 80');
    assert.equal(state.txOptionsHistory.at(-1)?.isolationLevel, 'Serializable');
  });
});

test('Track C1 Cancel Hook: rejects cancelling order with OUT_FOR_DELIVERY or DELIVERED shipment and clamps partial reservedStock safely', async () => {
  await withMockTrackCEnv(async ({ state }) => {
    // 1. OUT_FOR_DELIVERY shipment -> 400
    state.orders.set('ord_ofd_block', {
      id: 'ord_ofd_block',
      userId: 'cust_1',
      totalAmount: 499,
      shippingAddress: { name: 'Customer One' },
      paymentMethod: 'COD',
      paymentStatus: 'PENDING',
      orderStatus: 'OUT_FOR_DELIVERY',
      createdAt: new Date(),
    });
    state.shipments.set('shp_ofd_block', {
      id: 'shp_ofd_block',
      shipmentNumber: 'SHP-20261210-600006',
      orderId: 'ord_ofd_block',
      warehouseId: 'wh_1',
      shipmentType: 'FORWARD',
      isReverse: false,
      status: 'OUT_FOR_DELIVERY',
      deliveryOtp: '4321',
      isDeleted: false,
      createdAt: new Date(),
    });

    const ofdBlockRes = createMockRes();
    await orderController.cancelOrder(
      { params: { id: 'ord_ofd_block' }, body: { reason: 'Too late' }, user: { id: 'cust_1', role: 'CUSTOMER' } },
      ofdBlockRes
    );
    assert.equal(ofdBlockRes.statusCode, 400);
    assert.equal(state.orders.get('ord_ofd_block').orderStatus, 'OUT_FOR_DELIVERY');
    assert.equal(state.shipments.get('shp_ofd_block').status, 'OUT_FOR_DELIVERY');

    // 2. DELIVERED shipment -> 400
    state.orders.set('ord_deliv_block', {
      id: 'ord_deliv_block',
      userId: 'cust_1',
      totalAmount: 499,
      shippingAddress: { name: 'Customer One' },
      paymentMethod: 'COD',
      paymentStatus: 'PENDING',
      orderStatus: 'SHIPPED',
      createdAt: new Date(),
    });
    state.shipments.set('shp_deliv_block', {
      id: 'shp_deliv_block',
      shipmentNumber: 'SHP-20261210-700007',
      orderId: 'ord_deliv_block',
      warehouseId: 'wh_1',
      shipmentType: 'FORWARD',
      isReverse: false,
      status: 'DELIVERED',
      isDeleted: false,
      createdAt: new Date(),
    });

    const delivBlockRes = createMockRes();
    await orderController.cancelOrder(
      { params: { id: 'ord_deliv_block' }, body: { reason: 'Late' }, user: { id: 'cust_1', role: 'CUSTOMER' } },
      delivBlockRes
    );
    assert.equal(delivBlockRes.statusCode, 400);
    assert.equal(state.shipments.get('shp_deliv_block').status, 'DELIVERED');

    // 3. Partial reservedStock (1 reserved vs 3 ordered) -> clamps cleanly without going negative
    state.orders.set('ord_partial_stk', {
      id: 'ord_partial_stk',
      userId: 'cust_1',
      totalAmount: 1497,
      shippingAddress: { name: 'Customer One' },
      paymentMethod: 'COD',
      paymentStatus: 'PENDING',
      orderStatus: 'ORDERED',
      createdAt: new Date(),
    });
    state.orderItems.push({ id: 'oi_p1', orderId: 'ord_partial_stk', productId: 'prod_2', quantity: 3, price: 499 });
    state.shipments.set('shp_partial_stk', {
      id: 'shp_partial_stk',
      shipmentNumber: 'SHP-20261210-800008',
      orderId: 'ord_partial_stk',
      warehouseId: 'wh_1',
      shipmentType: 'FORWARD',
      isReverse: false,
      status: 'PICKUP_SCHEDULED',
      isDeleted: false,
      createdAt: new Date(),
    });
    state.shipmentItems.push({
      id: 'si_p1',
      shipmentId: 'shp_partial_stk',
      orderItemId: 'oi_p1',
      productId: 'prod_2',
      quantity: 3,
    });
    state.warehouseStocks.set('stk_partial', {
      id: 'stk_partial',
      warehouseId: 'wh_1',
      productId: 'prod_2',
      bin: 'Bin-01',
      availableStock: 4,
      reservedStock: 1,
      damagedStock: 0,
    });

    const partialRes = createMockRes();
    await orderController.cancelOrder(
      { params: { id: 'ord_partial_stk' }, body: { reason: 'Clamp test' }, user: { id: 'cust_1', role: 'CUSTOMER' } },
      partialRes
    );
    assert.equal(partialRes.statusCode, 200);
    assert.equal(state.warehouseStocks.get('stk_partial').reservedStock, 0, 'reservedStock must clamp to 0');
    assert.equal(state.warehouseStocks.get('stk_partial').availableStock, 5, 'availableStock must increment by released amount (1)');
  });
});

test('Track C1 Frontend Hygiene: CustomerOrders.jsx & OrderTrackingModal.jsx remove getDynamicDeliveryOtp hash fallback', () => {
  const customerOrdersPath = path.resolve(__dirname, '../../frontend/src/pages/customer & Reseller/CustomerOrders.jsx');
  const trackingModalPath = path.resolve(__dirname, '../../frontend/src/components/customer/OrderTrackingModal.jsx');
  const customerOrdersSrc = fs.readFileSync(customerOrdersPath, 'utf8');
  const trackingModalSrc = fs.readFileSync(trackingModalPath, 'utf8');

  assert.equal(
    customerOrdersSrc.includes('getDynamicDeliveryOtp'),
    false,
    'CustomerOrders.jsx must completely delete getDynamicDeliveryOtp'
  );
  assert.equal(
    trackingModalSrc.includes('charCodeAt(0)) % 9000'),
    false,
    'OrderTrackingModal.jsx must completely delete deterministic OTP hash calculation'
  );
  assert.ok(
    customerOrdersSrc.includes('Pending dispatch') && trackingModalSrc.includes('Pending dispatch'),
    'CustomerOrders.jsx and OrderTrackingModal.jsx must render Pending dispatch indicator when OTP is not issued'
  );
});
