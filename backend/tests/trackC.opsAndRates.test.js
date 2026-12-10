import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { Duplex } from 'node:stream';
import crypto from 'node:crypto';
import { mock } from 'node:test';
import express from 'express';

import prisma from '../src/config/prisma.js';
import transporter from '../src/config/emailTransporter.js';
import redisClient from '../src/config/redisClient.js';
import logisticsRoutes from '../src/routes/logistics/logistics.routes.js';
import orderRoutes from '../src/routes/order.routes.js';
import paymentRoutes from '../src/routes/payment.routes.js';
import dropshipperRoutes from '../src/routes/dropshipper/dropshipper.routes.js';
import { paymentGateway } from '../src/controllers/payment.controller.js';
import { notFoundHandler, errorHandler } from '../src/middlewares/errorHandler.js';
import { signServerToken } from '../src/utils/tokenVerifier.util.js';
import { clearConfigCache } from '../src/utils/configStore.util.js';
import { calculateServerShippingQuote } from '../src/services/logistics/rateEngine.service.js';
import { sanitizeCsvCell } from '../src/controllers/logistics/fleetExpense.controller.js';

const TEST_JWT_SECRET = 'track-c3-ops-and-rates-test-secret-32c';

test.after(async () => {
  try {
    if (redisClient?.isOpen) {
      await redisClient.quit();
    } else if (redisClient?.destroy) {
      redisClient.destroy();
    }
  } catch {
    // ignore offline redis cleanup
  }
});

function matchesField(val, filter) {
  if (filter === undefined) return true;
  if (filter && typeof filter === 'object' && !Array.isArray(filter) && !(filter instanceof Date)) {
    if (Array.isArray(filter.in)) return filter.in.includes(val);
    if (Array.isArray(filter.notIn)) return !filter.notIn.includes(val);
    if (filter.not !== undefined) return val !== filter.not;
    if ('gt' in filter) return Number(val) > Number(filter.gt);
    if ('gte' in filter) return Number(val) >= Number(filter.gte);
    if ('lt' in filter) return Number(val) < Number(filter.lt);
    if (filter.equals !== undefined) {
      return filter.mode === 'insensitive'
        ? String(val || '').toLowerCase() === String(filter.equals || '').toLowerCase()
        : val === filter.equals;
    }
    if (filter.contains !== undefined) {
      return filter.mode === 'insensitive'
        ? String(val || '').toLowerCase().includes(String(filter.contains || '').toLowerCase())
        : String(val || '').includes(String(filter.contains || ''));
    }
    if (filter.startsWith !== undefined) {
      return filter.mode === 'insensitive'
        ? String(val || '').toLowerCase().startsWith(String(filter.startsWith || '').toLowerCase())
        : String(val || '').startsWith(String(filter.startsWith || ''));
    }
  }
  return val === filter;
}

function matchesWhere(row, where = {}) {
  if (!where || typeof where !== 'object') return true;
  for (const [k, v] of Object.entries(where)) {
    if (k === 'OR' && Array.isArray(v)) {
      if (!v.some((sub) => matchesWhere(row, sub))) return false;
      continue;
    }
    if (k === 'AND' && Array.isArray(v)) {
      if (!v.every((sub) => matchesWhere(row, sub))) return false;
      continue;
    }
    if (k === 'product' && v && typeof v === 'object') {
      if (!row.product || !matchesWhere(row.product, v)) return false;
      continue;
    }
    if (k === 'partner' && v && typeof v === 'object') {
      if (!row.partner || !matchesWhere(row.partner, v)) return false;
      continue;
    }
    if (!matchesField(row?.[k], v)) return false;
  }
  return true;
}

function applyOps(row, data, fields) {
  for (const f of fields) {
    if (data[f] === undefined) continue;
    const op = data[f];
    if (typeof op === 'number') {
      row[f] = op;
    } else if (op && typeof op === 'object') {
      if (op.increment !== undefined) row[f] = Number(row[f] || 0) + Number(op.increment);
      if (op.decrement !== undefined) row[f] = Number(row[f] || 0) - Number(op.decrement);
    }
  }
}

function createInProcessRequest(app) {
  return function request(method, url, { token, headers = {}, body } = {}) {
    return new Promise((resolve, reject) => {
      const socket = new Duplex({
        read() {},
        write(_chunk, _enc, cb) {
          cb();
        },
      });
      socket.remoteAddress = '127.0.0.1';

      const req = new http.IncomingMessage(socket);
      req.method = method.toUpperCase();
      req.url = url;
      req.headers = { host: 'localhost' };
      for (const [k, v] of Object.entries(headers)) {
        req.headers[k.toLowerCase()] = v;
      }
      if (token) req.headers.authorization = `Bearer ${token}`;

      const payload = body !== undefined ? Buffer.from(JSON.stringify(body), 'utf8') : null;
      if (payload) {
        req.headers['content-type'] = 'application/json';
        req.headers['content-length'] = String(payload.length);
      }

      const res = new http.ServerResponse(req);
      const chunks = [];
      res.write = (chunk) => {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
        return true;
      };
      res.end = (chunk) => {
        if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
        res.finished = true;
        const text = Buffer.concat(chunks).toString('utf8');
        let parsed = text;
        try {
          parsed = text ? JSON.parse(text) : null;
        } catch {
          // keep raw CSV/text
        }
        resolve({
          status: res.statusCode,
          headers: res.getHeaders(),
          body: parsed,
          text,
        });
        return res;
      };

      const emitter = new EventEmitter();
      res.on = emitter.on.bind(emitter);
      res.once = emitter.once.bind(emitter);
      res.emit = emitter.emit.bind(emitter);

      app.handle(req, res, (err) => {
        if (err) reject(err);
      });

      process.nextTick(() => {
        if (payload) req.push(payload);
        req.push(null);
      });
    });
  };
}

async function withMockOpsEnv(fn) {
  const prevJwtSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = TEST_JWT_SECRET;
  clearConfigCache();

  const keys = [
    'profile',
    'product',
    'order',
    'orderItem',
    'cartItem',
    'coupon',
    'codOtpVerification',
    'kYCApplication',
    'kycApplication',
    'logisticsWarehouse',
    'logisticsWarehouseStock',
    'logisticsPartner',
    'logisticsRateCard',
    'logisticsServiceablePincode',
    'logisticsFleetVehicle',
    'logisticsRider',
    'logisticsShipment',
    'shipmentPackage',
    'shipmentItem',
    'shipmentTrackingEvent',
    'dispatchManifest',
    'logisticsExpense',
    'platformSettingsConfig',
    '$transaction',
  ];
  const saved = {};
  for (const k of keys) saved[k] = prisma[k];
  const savedSendMail = transporter.sendMail;

  let seq = 100;
  const nextId = (prefix) => `${prefix}_${seq++}`;

  const state = {
    profiles: new Map([
      ['admin_1', { id: 'admin_1', email: 'admin@mshoppy.in', fullName: 'Master Admin', role: 'ADMIN', isActive: true, isDeleted: false }],
      ['mgr_1', { id: 'mgr_1', email: 'mgr@mshoppy.in', fullName: 'Logistics Mgr', role: 'LOGISTICS_MANAGER', isActive: true, isDeleted: false }],
      ['wh_mgr_1', { id: 'wh_mgr_1', email: 'wh@mshoppy.in', fullName: 'WH Mgr', role: 'WAREHOUSE_MANAGER', isActive: true, isDeleted: false }],
      ['cust_1', { id: 'cust_1', email: 'cust1@example.com', fullName: 'Buyer One', phone: '9111111111', role: 'CUSTOMER', isActive: true, isDeleted: false }],
      ['driver_1', { id: 'driver_1', email: 'drv1@example.com', fullName: 'Rider One', phone: '9222222222', role: 'DRIVER', isActive: true, isDeleted: false }],
      ['drop_1', { id: 'drop_1', email: 'drop1@store.com', fullName: 'Dropship Partner', storeName: 'Aura Boutique', role: 'DROPSHIPPER', isActive: true, isDeleted: false }],
    ]),
    products: new Map([
      ['prod_cheap', { id: 'prod_cheap', title: 'Cotton Socks Pack', sku: 'SKU-SOCK-01', price: 199, stock: 50, supplierId: 'sup_1', isActive: true, isDeleted: false, images: [] }],
      ['prod_kurti', { id: 'prod_kurti', title: 'Jaipur Kurti', sku: 'SKU-KURTI-01', price: 599, stock: 30, supplierId: 'sup_1', isActive: true, isDeleted: false, images: [] }],
    ]),
    warehouses: new Map([
      ['wh_del', { id: 'wh_del', warehouseCode: 'WH-DEL-01', name: 'Delhi Okhla Hub', city: 'New Delhi', state: 'Delhi', pincode: '110020', isActive: true, isDeleted: false, createdAt: new Date() }],
      ['wh_bom', { id: 'wh_bom', warehouseCode: 'WH-BOM-01', name: 'Mumbai Bhiwandi Hub', city: 'Mumbai', state: 'Maharashtra', pincode: '400001', isActive: true, isDeleted: false, createdAt: new Date() }],
    ]),
    stocks: new Map([
      ['stk_1', { id: 'stk_1', warehouseId: 'wh_del', productId: 'prod_cheap', zone: 'Zone-A', aisle: 'Aisle-01', rack: 'Rack-01', bin: 'Bin-01', availableStock: 20, reservedStock: 5, damagedStock: 1, createdAt: new Date(), updatedAt: new Date() }],
    ]),
    partners: new Map([
      ['part_del', { id: 'part_del', partnerCode: 'DELHIVERY', name: 'Delhivery Express', serviceType: 'SURFACE', supportsCod: true, supportsReverse: true, status: 'ACTIVE', createdAt: new Date() }],
    ]),
    rateCards: new Map([
      ['rc_zone_a', { id: 'rc_zone_a', partnerId: 'part_del', zone: 'ZONE_A', baseWeightGrams: 500, baseRate: 40, incrementalSlabGrams: 500, incrementalSlabRate: 20, codChargeFixed: 25, codChargePercentage: 1.5, fuelSurchargePercentage: 5, expectedSlaDays: 2, isActive: true }],
      ['rc_zone_c', { id: 'rc_zone_c', partnerId: 'part_del', zone: 'ZONE_C', baseWeightGrams: 500, baseRate: 60, incrementalSlabGrams: 500, incrementalSlabRate: 30, codChargeFixed: 30, codChargePercentage: 1.5, fuelSurchargePercentage: 5, expectedSlaDays: 3, isActive: true }],
      ['rc_zone_d', { id: 'rc_zone_d', partnerId: 'part_del', zone: 'ZONE_D', baseWeightGrams: 500, baseRate: 75, incrementalSlabGrams: 500, incrementalSlabRate: 35, codChargeFixed: 30, codChargePercentage: 1.5, fuelSurchargePercentage: 5, expectedSlaDays: 4, isActive: true }],
    ]),
    pincodes: new Map([
      ['pin_400001', { id: 'pin_400001', pincode: '400001', city: 'Mumbai', state: 'Maharashtra', zone: 'ZONE_C', partnerId: 'part_del', isPrepaidAvailable: true, isCodAvailable: true, isReversePickupAvailable: true, deliverySlaDays: 3 }],
    ]),
    riders: new Map([
      ['rdr_1', { id: 'rdr_1', profileId: 'driver_1', riderCode: 'RDR-1001', assignedWarehouseId: 'wh_del', kycStatus: 'APPROVED' }],
    ]),
    vehicles: new Map([
      ['veh_1', { id: 'veh_1', vehicleNumber: 'DL-01-AB-1234', vehicleType: 'TWO_WHEELER', capacityWeightKg: 50, capacityVolumeCbm: 0.5, fuelType: 'ELECTRIC', assignedWarehouseId: 'wh_del', assignedRiderId: 'rdr_1', status: 'AVAILABLE', createdAt: new Date(), updatedAt: new Date() }],
    ]),
    orders: new Map([
      ['ord_1', { id: 'ord_1', userId: 'cust_1', totalAmount: 599, shippingAddress: { name: 'Buyer One', pincode: '400001' }, paymentMethod: 'PREPAID', paymentStatus: 'PAID', orderStatus: 'ORDERED', createdAt: new Date() }],
    ]),
    shipments: new Map([
      ['shp_1', { id: 'shp_1', shipmentNumber: 'SHP-20261210-100001', orderId: 'ord_1', warehouseId: 'wh_del', partnerId: 'part_del', awbNumber: 'DEL100000001', shipmentType: 'FORWARD', isReverse: false, status: 'READY_FOR_DISPATCH', totalPackages: 1, deadWeightKg: 0.8, volumetricWeightKg: 0.9, billableWeightKg: 0.9, estimatedShippingCost: 85.0, actualShippingCost: null, isDeleted: false, createdAt: new Date(), updatedAt: new Date() }],
    ]),
    packages: new Map([
      ['pkg_1', { id: 'pkg_1', shipmentId: 'shp_1', packageNumber: 'PKG-SHP-20261210-100001-1', boxType: 'MEDIUM_BOX', lengthCm: 25, widthCm: 18, heightCm: 10, weightKg: 0.8, barcode: 'DEL100000001-1', createdAt: new Date() }],
    ]),
    shipmentItems: new Map(),
    trackingEvents: [],
    manifests: new Map([
      ['mnf_1', { id: 'mnf_1', manifestNumber: 'MNF-20261210-1001', warehouseId: 'wh_del', partnerId: 'part_del', totalShipments: 1, totalWeightKg: 0.9, status: 'GENERATED', createdAt: new Date() }],
    ]),
    expenses: new Map(),
    codOtps: new Map([
      ['cust_1:cust1@example.com', { id: 'otp_1', lookupKey: 'cust_1:cust1@example.com', email: 'cust1@example.com', otp: '445566', expiresAt: new Date(Date.now() + 300000), verified: true, verificationToken: 'tok_cod_valid_1' }],
    ]),
    coupons: new Map(),
    cartItems: [],
    kycApps: [
      { id: 'kyc_drop_1', userId: 'drop_1', type: 'DROPSHIPPER', status: 'APPROVED' },
    ],
    platformSettings: {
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
    },
  };

  function hydrateStock(row) {
    if (!row) return null;
    return {
      ...row,
      warehouse: state.warehouses.get(row.warehouseId) || null,
      product: state.products.get(row.productId) || null,
    };
  }

  function hydrateVehicle(row) {
    if (!row) return null;
    const rider = row.assignedRiderId ? state.riders.get(row.assignedRiderId) : null;
    return {
      ...row,
      assignedWarehouse: row.assignedWarehouseId ? state.warehouses.get(row.assignedWarehouseId) || null : null,
      assignedRider: rider
        ? { ...rider, profile: state.profiles.get(rider.profileId) || null }
        : null,
    };
  }

  function hydrateExpense(row) {
    if (!row) return null;
    return {
      ...row,
      shipment: state.shipments.get(row.shipmentId) || null,
      partner: state.partners.get(row.partnerId) || null,
      manifest: row.manifestId ? state.manifests.get(row.manifestId) || null : null,
    };
  }

  prisma.profile = {
    findUnique: async ({ where }) => state.profiles.get(where.id) || null,
    findFirst: async ({ where } = {}) => Array.from(state.profiles.values()).find((r) => matchesWhere(r, where)) || null,
    create: async ({ data }) => {
      const row = { id: data.id || nextId('prof'), ...data };
      state.profiles.set(row.id, row);
      return row;
    },
    update: async ({ where, data }) => {
      const row = state.profiles.get(where.id);
      if (!row) throw new Error('Profile not found');
      Object.assign(row, data);
      return row;
    },
    upsert: async ({ where, update, create }) => {
      const existing = state.profiles.get(where.id);
      if (existing) {
        Object.assign(existing, update);
        return existing;
      }
      const row = { id: where.id, ...create };
      state.profiles.set(row.id, row);
      return row;
    },
  };

  prisma.product = {
    findMany: async ({ where } = {}) => Array.from(state.products.values()).filter((p) => matchesWhere(p, where)),
    findFirst: async ({ where } = {}) => Array.from(state.products.values()).find((p) => matchesWhere(p, where)) || null,
    findUnique: async ({ where }) => state.products.get(where.id) || null,
    updateMany: async ({ where, data }) => {
      let count = 0;
      for (const p of state.products.values()) {
        if (matchesWhere(p, where)) {
          applyOps(p, data, ['stock']);
          count++;
        }
      }
      return { count };
    },
  };

  prisma.logisticsWarehouse = {
    findUnique: async ({ where }) => state.warehouses.get(where.id) || null,
    findFirst: async ({ where } = {}) => Array.from(state.warehouses.values()).find((w) => matchesWhere(w, where)) || null,
    findMany: async ({ where } = {}) => Array.from(state.warehouses.values()).filter((w) => matchesWhere(w, where)),
  };

  prisma.logisticsWarehouseStock = {
    findMany: async ({ where } = {}) =>
      Array.from(state.stocks.values())
        .map(hydrateStock)
        .filter((s) => matchesWhere(s, where)),
    findFirst: async ({ where, orderBy } = {}) => {
      let list = Array.from(state.stocks.values())
        .map(hydrateStock)
        .filter((s) => matchesWhere(s, where));
      if (Array.isArray(orderBy)) {
        list.sort((a, b) => String(a.bin || '').localeCompare(String(b.bin || '')) || String(a.id).localeCompare(String(b.id)));
      }
      return list[0] || null;
    },
    findUnique: async ({ where }) => {
      if (where.id) return hydrateStock(state.stocks.get(where.id) || null);
      if (where.warehouseId_productId_bin) {
        const k = where.warehouseId_productId_bin;
        const found = Array.from(state.stocks.values()).find(
          (s) => s.warehouseId === k.warehouseId && s.productId === k.productId && s.bin === k.bin
        );
        return hydrateStock(found || null);
      }
      return null;
    },
    upsert: async ({ where, create, update }) => {
      const k = where.warehouseId_productId_bin;
      const existing = Array.from(state.stocks.values()).find(
        (s) => s.warehouseId === k.warehouseId && s.productId === k.productId && s.bin === k.bin
      );
      if (existing) {
        Object.assign(existing, update, { updatedAt: new Date() });
        return hydrateStock(existing);
      }
      const row = {
        id: nextId('stk'),
        zone: 'Zone-A',
        aisle: 'Aisle-01',
        rack: 'Rack-01',
        bin: 'Bin-01',
        availableStock: 0,
        reservedStock: 0,
        damagedStock: 0,
        createdAt: new Date(),
        updatedAt: new Date(),
        ...create,
      };
      state.stocks.set(row.id, row);
      return hydrateStock(row);
    },
    update: async ({ where, data }) => {
      const row = state.stocks.get(where.id);
      if (!row) throw new Error('Stock record not found');
      const { availableStock, reservedStock, damagedStock, ...rest } = data;
      Object.assign(row, rest, { updatedAt: new Date() });
      applyOps(row, data, ['availableStock', 'reservedStock', 'damagedStock']);
      return hydrateStock(row);
    },
    updateMany: async ({ where, data }) => {
      let count = 0;
      for (const row of state.stocks.values()) {
        if (matchesWhere(row, where)) {
          const { availableStock, reservedStock, damagedStock, ...rest } = data;
          Object.assign(row, rest, { updatedAt: new Date() });
          applyOps(row, data, ['availableStock', 'reservedStock', 'damagedStock']);
          count++;
        }
      }
      return { count };
    },
  };

  prisma.logisticsPartner = {
    findUnique: async ({ where }) => state.partners.get(where.id) || null,
    findMany: async ({ where } = {}) => Array.from(state.partners.values()).filter((p) => matchesWhere(p, where)),
  };

  prisma.logisticsRateCard = {
    findMany: async ({ where } = {}) =>
      Array.from(state.rateCards.values())
        .map((rc) => ({ ...rc, partner: state.partners.get(rc.partnerId) || null }))
        .filter((rc) => matchesWhere(rc, where)),
  };

  prisma.logisticsServiceablePincode = {
    findFirst: async ({ where } = {}) => Array.from(state.pincodes.values()).find((p) => matchesWhere(p, where)) || null,
    findMany: async ({ where } = {}) => Array.from(state.pincodes.values()).filter((p) => matchesWhere(p, where)),
  };

  prisma.logisticsRider = {
    findUnique: async ({ where }) => {
      if (where.id) return state.riders.get(where.id) || null;
      if (where.profileId) return Array.from(state.riders.values()).find((r) => r.profileId === where.profileId) || null;
      return null;
    },
  };

  prisma.logisticsFleetVehicle = {
    findMany: async ({ where } = {}) =>
      Array.from(state.vehicles.values())
        .map(hydrateVehicle)
        .filter((v) => matchesWhere(v, where)),
    findUnique: async ({ where }) => {
      if (where.id) return hydrateVehicle(state.vehicles.get(where.id) || null);
      if (where.vehicleNumber) {
        const found = Array.from(state.vehicles.values()).find((v) => v.vehicleNumber === where.vehicleNumber);
        return hydrateVehicle(found || null);
      }
      return null;
    },
    findFirst: async ({ where } = {}) =>
      Array.from(state.vehicles.values())
        .map(hydrateVehicle)
        .find((v) => matchesWhere(v, where)) || null,
    create: async ({ data }) => {
      const dup = Array.from(state.vehicles.values()).find((v) => v.vehicleNumber === data.vehicleNumber);
      if (dup) {
        const err = new Error('Unique constraint failed');
        err.code = 'P2002';
        throw err;
      }
      const row = {
        id: nextId('veh'),
        vehicleType: 'TWO_WHEELER',
        capacityWeightKg: 50,
        capacityVolumeCbm: 0.5,
        fuelType: 'ELECTRIC',
        status: 'AVAILABLE',
        createdAt: new Date(),
        updatedAt: new Date(),
        ...data,
      };
      state.vehicles.set(row.id, row);
      return hydrateVehicle(row);
    },
    update: async ({ where, data }) => {
      const row = state.vehicles.get(where.id);
      if (!row) throw new Error('Vehicle not found');
      Object.assign(row, data, { updatedAt: new Date() });
      return hydrateVehicle(row);
    },
    delete: async ({ where }) => {
      const row = state.vehicles.get(where.id);
      if (!row) throw new Error('Vehicle not found');
      state.vehicles.delete(where.id);
      return row;
    },
  };

  prisma.logisticsShipment = {
    findUnique: async ({ where }) => {
      const s = state.shipments.get(where.id);
      if (!s) return null;
      return {
        ...s,
        warehouse: state.warehouses.get(s.warehouseId) || null,
        partner: state.partners.get(s.partnerId) || null,
        packages: Array.from(state.packages.values()).filter((p) => p.shipmentId === s.id),
        items: Array.from(state.shipmentItems.values()).filter((i) => i.shipmentId === s.id),
      };
    },
    update: async ({ where, data }) => {
      const row = state.shipments.get(where.id);
      if (!row) throw new Error('Shipment not found');
      Object.assign(row, data, { updatedAt: new Date() });
      return {
        ...row,
        packages: Array.from(state.packages.values()).filter((p) => p.shipmentId === row.id),
      };
    },
  };

  prisma.shipmentPackage = {
    findMany: async ({ where } = {}) =>
      Array.from(state.packages.values()).filter((p) => matchesWhere(p, where)),
    deleteMany: async ({ where } = {}) => {
      let count = 0;
      for (const [id, p] of state.packages.entries()) {
        if (matchesWhere(p, where)) {
          state.packages.delete(id);
          count++;
        }
      }
      return { count };
    },
    create: async ({ data }) => {
      const row = { id: nextId('pkg'), createdAt: new Date(), ...data };
      state.packages.set(row.id, row);
      return row;
    },
    createMany: async ({ data = [] }) => {
      for (const item of data) {
        const row = { id: nextId('pkg'), createdAt: new Date(), ...item };
        state.packages.set(row.id, row);
      }
      return { count: data.length };
    },
  };

  prisma.shipmentItem = {
    updateMany: async ({ where, data }) => {
      let count = 0;
      for (const item of state.shipmentItems.values()) {
        if (matchesWhere(item, where)) {
          Object.assign(item, data);
          count++;
        }
      }
      return { count };
    },
  };

  prisma.shipmentTrackingEvent = {
    create: async ({ data }) => {
      const ev = { id: nextId('evt'), eventTime: new Date(), ...data };
      state.trackingEvents.push(ev);
      return ev;
    },
  };

  prisma.dispatchManifest = {
    findUnique: async ({ where }) => state.manifests.get(where.id) || null,
  };

  prisma.logisticsExpense = {
    findMany: async ({ where } = {}) =>
      Array.from(state.expenses.values())
        .map(hydrateExpense)
        .filter((e) => matchesWhere(e, where)),
    findFirst: async ({ where } = {}) =>
      Array.from(state.expenses.values())
        .map(hydrateExpense)
        .find((e) => matchesWhere(e, where)) || null,
    findUnique: async ({ where }) => hydrateExpense(state.expenses.get(where.id) || null),
    create: async ({ data }) => {
      const row = {
        id: nextId('exp'),
        expenseType: 'FORWARD_FREIGHT',
        estimatedAmount: 0,
        actualBilledAmount: null,
        varianceAmount: null,
        reconciliationStatus: 'MATCHED',
        createdAt: new Date(),
        updatedAt: new Date(),
        ...data,
      };
      state.expenses.set(row.id, row);
      return hydrateExpense(row);
    },
    update: async ({ where, data }) => {
      const row = state.expenses.get(where.id);
      if (!row) throw new Error('Expense not found');
      Object.assign(row, data, { updatedAt: new Date() });
      return hydrateExpense(row);
    },
  };

  prisma.platformSettingsConfig = {
    findUnique: async ({ where } = {}) => (where?.id === 'default' ? { ...state.platformSettings } : null),
    upsert: async ({ update, create } = {}) => {
      state.platformSettings = { ...state.platformSettings, ...create, ...update };
      return { ...state.platformSettings };
    },
  };

  prisma.codOtpVerification = {
    deleteMany: async ({ where } = {}) => {
      let count = 0;
      for (const [k, v] of state.codOtps.entries()) {
        if (matchesWhere(v, where)) {
          state.codOtps.delete(k);
          count++;
        }
      }
      return { count };
    },
  };

  prisma.cartItem = {
    deleteMany: async () => ({ count: 0 }),
  };

  prisma.coupon = {
    findUnique: async ({ where } = {}) => (where?.code ? state.coupons.get(where.code) || null : null),
    updateMany: async ({ where, data } = {}) => {
      let count = 0;
      for (const c of state.coupons.values()) {
        if (matchesWhere(c, where)) {
          if (data?.usedCount?.increment) c.usedCount = Number(c.usedCount || 0) + data.usedCount.increment;
          count++;
        }
      }
      return { count };
    },
  };

  prisma.order = {
    create: async ({ data }) => {
      const row = {
        id: data.id || nextId('ord'),
        createdAt: new Date(),
        ...data,
        items: data.items?.create || [],
      };
      state.orders.set(row.id, row);
      return row;
    },
    findFirst: async () => null,
    findUnique: async ({ where }) => state.orders.get(where.id) || null,
  };

  const kycDelegate = {
    findFirst: async ({ where } = {}) => state.kycApps.find((k) => matchesWhere(k, where)) || null,
  };
  prisma.kYCApplication = kycDelegate;
  prisma.kycApplication = kycDelegate;

  prisma.$transaction = async (cb) => cb(prisma);
  transporter.sendMail = async () => ({ messageId: 'mock_mail_c3' });

  const app = express();
  app.use(express.json());
  app.use('/api/v1/logistics', logisticsRoutes);
  app.use('/api/v1/orders', orderRoutes);
  app.use('/api/v1/payment', paymentRoutes);
  app.use('/api/v1/dropshipper', dropshipperRoutes);
  app.use(notFoundHandler);
  app.use(errorHandler);

  const request = createInProcessRequest(app);
  const tokenFor = (uid, role) => signServerToken({ uid, sub: uid, role }, { jwtSecret: TEST_JWT_SECRET });

  try {
    await fn({ state, request, tokenFor, prismaClient: prisma });
  } finally {
    if (prevJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevJwtSecret;
    clearConfigCache();
    for (const k of keys) prisma[k] = saved[k];
    transporter.sendMail = savedSendMail;
  }
}

test('Track C3 RBAC: rejects unauthenticated (401) & CUSTOMER/DRIVER (403) on warehouse stock, fleet, expenses & split-packages', async () => {
  await withMockOpsEnv(async ({ request, tokenFor }) => {
    const custToken = tokenFor('cust_1', 'CUSTOMER');
    const drvToken = tokenFor('driver_1', 'DRIVER');
    const whMgrToken = tokenFor('wh_mgr_1', 'WAREHOUSE_MANAGER');

    const protectedRoutes = [
      ['GET', '/api/v1/logistics/warehouses/stock'],
      ['POST', '/api/v1/logistics/warehouses/stock', { warehouseId: 'wh_del', productId: 'prod_cheap', bin: 'Bin-02' }],
      ['GET', '/api/v1/logistics/fleet'],
      ['POST', '/api/v1/logistics/fleet', { vehicleNumber: 'DL-02-XY-9999', capacityWeightKg: 100 }],
      ['GET', '/api/v1/logistics/expenses'],
      ['GET', '/api/v1/logistics/expenses/export'],
      ['POST', '/api/v1/logistics/shipments/shp_1/split-packages', { packages: [{ weightKg: 1 }] }],
    ];

    for (const [method, url, body] of protectedRoutes) {
      assert.equal((await request(method, url, { body })).status, 401, `${method} ${url} must require auth`);
      assert.equal((await request(method, url, { token: custToken, body })).status, 403, `${method} ${url} must reject CUSTOMER`);
      assert.equal((await request(method, url, { token: drvToken, body })).status, 403, `${method} ${url} must reject DRIVER`);
    }

    assert.equal((await request('GET', '/api/v1/logistics/warehouses/stock', { token: whMgrToken })).status, 200);
    assert.equal((await request('GET', '/api/v1/logistics/fleet', { token: whMgrToken })).status, 200);
    assert.equal((await request('GET', '/api/v1/logistics/expenses', { token: whMgrToken })).status, 200);

    // Public shipping quote endpoint works without auth
    const quoteRes = await request('POST', '/api/v1/logistics/public/shipping-quote', {
      body: { destinationPincode: '400001', subtotal: 199, weightKg: 0.5, paymentMethod: 'PREPAID' },
    });
    assert.equal(quoteRes.status, 200);
    assert.equal(quoteRes.body.success, true);
    assert.ok(quoteRes.body.data.shippingFee > 0);
  });
});

test('Track C3 Warehouse Stock/Bins: allocate bin, atomic reserve/release/adjust & prevent underflow', async () => {
  await withMockOpsEnv(async ({ request, tokenFor, state }) => {
    const whMgrToken = tokenFor('wh_mgr_1', 'WAREHOUSE_MANAGER');

    // 1. List stock filtered by SKU / warehouseId
    const listRes = await request('GET', '/api/v1/logistics/warehouses/stock?warehouseId=wh_del&sku=SKU-SOCK-01', {
      token: whMgrToken,
    });
    assert.equal(listRes.status, 200);
    assert.equal(listRes.body.data.length, 1);
    assert.equal(listRes.body.data[0].availableStock, 20);

    // 2. Allocate/upsert a new bin by SKU
    const upsertRes = await request('POST', '/api/v1/logistics/warehouses/stock', {
      token: whMgrToken,
      body: {
        warehouseId: 'wh_del',
        sku: 'SKU-KURTI-01',
        zone: 'Zone-B',
        aisle: 'Aisle-04',
        rack: 'Rack-02',
        bin: 'Bin-12',
        availableStock: 12,
      },
    });
    assert.equal(upsertRes.status, 201);
    assert.equal(upsertRes.body.data.bin, 'Bin-12');
    assert.equal(upsertRes.body.data.availableStock, 12);

    // 3. Atomic reserve succeeds when availableStock >= qty
    const resvOk = await request('POST', '/api/v1/logistics/warehouses/stock/reserve', {
      token: whMgrToken,
      body: { stockId: 'stk_1', quantity: 6 },
    });
    assert.equal(resvOk.status, 200);
    assert.equal(state.stocks.get('stk_1').availableStock, 14);
    assert.equal(state.stocks.get('stk_1').reservedStock, 11);

    // 4. Atomic reserve rejects underflow (14 < 50)
    const resvFail = await request('POST', '/api/v1/logistics/warehouses/stock/reserve', {
      token: whMgrToken,
      body: { stockId: 'stk_1', quantity: 50 },
    });
    assert.equal(resvFail.status, 400);
    assert.equal(state.stocks.get('stk_1').availableStock, 14);

    // 5. Atomic release rejects > reservedStock (11 < 20) and succeeds for 3
    const relFail = await request('POST', '/api/v1/logistics/warehouses/stock/release', {
      token: whMgrToken,
      body: { stockId: 'stk_1', quantity: 20 },
    });
    assert.equal(relFail.status, 400);

    const relOk = await request('POST', '/api/v1/logistics/warehouses/stock/release', {
      token: whMgrToken,
      body: { stockId: 'stk_1', quantity: 3 },
    });
    assert.equal(relOk.status, 200);
    assert.equal(state.stocks.get('stk_1').availableStock, 17);
    assert.equal(state.stocks.get('stk_1').reservedStock, 8);

    // 6. Adjust: MARK_DAMAGED moves available -> damaged
    const dmgRes = await request('PATCH', '/api/v1/logistics/warehouses/stock/stk_1/adjust', {
      token: whMgrToken,
      body: { action: 'MARK_DAMAGED', quantity: 2 },
    });
    assert.equal(dmgRes.status, 200);
    assert.equal(state.stocks.get('stk_1').availableStock, 15);
    assert.equal(state.stocks.get('stk_1').damagedStock, 3);
  });
});

test('Track C3 Fleet Vehicles: CRUD, validation, duplicate guard & ON_TRIP delete protection', async () => {
  await withMockOpsEnv(async ({ request, tokenFor }) => {
    const mgrToken = tokenFor('mgr_1', 'LOGISTICS_MANAGER');

    // Validation guards
    assert.equal(
      (await request('POST', '/api/v1/logistics/fleet', { token: mgrToken, body: { vehicleNumber: '  ', capacityWeightKg: 100 } })).status,
      400
    );
    assert.equal(
      (await request('POST', '/api/v1/logistics/fleet', { token: mgrToken, body: { vehicleNumber: 'MH-01-ZZ-1111', capacityWeightKg: 0 } })).status,
      400
    );
    // Duplicate registration rejected cleanly (409)
    assert.equal(
      (await request('POST', '/api/v1/logistics/fleet', { token: mgrToken, body: { vehicleNumber: 'dl-01-ab-1234', capacityWeightKg: 80 } })).status,
      409
    );

    // Create vehicle
    const createRes = await request('POST', '/api/v1/logistics/fleet', {
      token: mgrToken,
      body: {
        vehicleNumber: 'MH-12-CD-5678',
        vehicleType: 'MINI_TRUCK',
        capacityKg: 750,
        fuelType: 'DIESEL',
        assignedWarehouseId: 'wh_bom',
      },
    });
    assert.equal(createRes.status, 201);
    const vehId = createRes.body.data.id;
    assert.equal(createRes.body.data.capacityWeightKg, 750);

    // Update vehicle & block delete when ON_TRIP
    const tripRes = await request('PATCH', `/api/v1/logistics/fleet/${vehId}/status`, {
      token: mgrToken,
      body: { status: 'ON_TRIP' },
    });
    assert.equal(tripRes.status, 200);
    assert.equal((await request('DELETE', `/api/v1/logistics/fleet/${vehId}`, { token: mgrToken })).status, 400);

    // Set AVAILABLE and delete
    await request('PATCH', `/api/v1/logistics/fleet/${vehId}/status`, {
      token: mgrToken,
      body: { status: 'AVAILABLE' },
    });
    assert.equal((await request('DELETE', `/api/v1/logistics/fleet/${vehId}`, { token: mgrToken })).status, 200);
  });
});

test('Track C3 Multi-Package Split: creates ShipmentPackage rows, unique barcodes & updates shipment totals', async () => {
  await withMockOpsEnv(async ({ request, tokenFor, state }) => {
    const adminToken = tokenFor('admin_1', 'ADMIN');

    // Invalid weight <= 0 rejected
    const badSplit = await request('POST', '/api/v1/logistics/shipments/shp_1/split-packages', {
      token: adminToken,
      body: { packages: [{ weightKg: 0, boxType: 'SMALL_BOX' }] },
    });
    assert.equal(badSplit.status, 400);

    // Valid split into 2 packages
    const splitRes = await request('POST', '/api/v1/logistics/shipments/shp_1/split-packages', {
      token: adminToken,
      body: {
        packages: [
          { boxType: 'SMALL_BOX', weightKg: 0.6, lengthCm: 20, widthCm: 15, heightCm: 10, contents: 'Kurti x1' },
          { boxType: 'LARGE_CARTON', weightKg: 1.4, lengthCm: 40, widthCm: 30, heightCm: 20, contents: 'Footwear x1' },
        ],
      },
    });
    assert.equal(splitRes.status, 200);
    assert.equal(splitRes.body.data.packages.length, 2);
    const [p1, p2] = splitRes.body.data.packages;
    assert.ok(p1.barcode && p2.barcode && p1.barcode !== p2.barcode, 'Unique package barcodes must be generated');
    assert.equal(state.shipments.get('shp_1').totalPackages, 2);
    assert.equal(state.shipments.get('shp_1').deadWeightKg, 2.0);
    assert.ok(state.shipments.get('shp_1').billableWeightKg >= 2.0);

    // Fetch packages list
    const listPkg = await request('GET', '/api/v1/logistics/shipments/shp_1/packages', { token: adminToken });
    assert.equal(listPkg.status, 200);
    assert.equal(listPkg.body.data.length, 2);
  });
});

test('Track C3 Freight Reconciliation: actual vs estimated variance, reconcile toggle & CSV formula-injection guard', async () => {
  await withMockOpsEnv(async ({ request, tokenFor }) => {
    const mgrToken = tokenFor('mgr_1', 'LOGISTICS_MANAGER');

    // Missing shipmentId rejected
    const badExp = await request('POST', '/api/v1/logistics/expenses', {
      token: mgrToken,
      body: { actualCost: 120 },
    });
    assert.equal(badExp.status, 400);

    // Create expense with formula-injection attempt in notes & invoiceNumber
    const createExp = await request('POST', '/api/v1/logistics/expenses', {
      token: mgrToken,
      body: {
        shipmentId: 'shp_1',
        manifestId: 'mnf_1',
        actualCost: 112.5,
        invoiceNumber: '+INV-100',
        notes: '=CMD|" /C calc"!A0',
      },
    });
    assert.equal(createExp.status, 201);
    const exp = createExp.body.data;
    assert.equal(exp.estimatedAmount, 85);
    assert.equal(exp.actualBilledAmount, 112.5);
    assert.equal(exp.varianceAmount, 27.5);
    assert.equal(exp.reconciliationStatus, 'DISCREPANCY');

    // Reconcile -> SETTLED
    const recRes = await request('PATCH', `/api/v1/logistics/expenses/${exp.id}/reconcile`, {
      token: mgrToken,
      body: { reconciled: true, notes: '@SUM(1+1)' },
    });
    assert.equal(recRes.status, 200);
    assert.equal(recRes.body.data.reconciliationStatus, 'SETTLED');
    assert.equal(recRes.body.data.reconciled, true);

    // Export CSV -> text/csv and formula payloads neutralized with leading quote
    const csvRes = await request('GET', '/api/v1/logistics/expenses/export', { token: mgrToken });
    assert.equal(csvRes.status, 200);
    assert.ok(String(csvRes.headers['content-type'] || '').includes('text/csv'));
    assert.ok(csvRes.text.includes("'+INV-100"), 'Leading + must be neutralized in CSV');
    assert.ok(csvRes.text.includes("'@SUM(1+1)"), 'Leading @ must be neutralized in CSV');
    assert.ok(!csvRes.text.includes('"@SUM(1+1)"'), 'Raw un-escaped @ formula must not appear');
  });
});

test('Track C3 Rate Engine Checkout & Dropshipper Push: server-side quote enforced over client shippingFee', async () => {
  await withMockOpsEnv(async ({ request, tokenFor, state, prismaClient }) => {
    // 1. Direct rateEngine helper check: below 499 uses rate card; >= 499 uses free shipping
    const belowQuote = await calculateServerShippingQuote(prismaClient, {
      destinationPincode: '400001',
      originPincode: '110020',
      subtotal: 199,
      weightKg: 0.5,
      paymentMethod: 'PREPAID',
    });
    // ZONE_C: baseRate 60 + 5% fuel (3) = 63 + 18% GST (11.34) = 74.34
    assert.equal(belowQuote.source, 'RATE_CARD');
    assert.equal(belowQuote.shippingFee, 74.34);

    const freeQuote = await calculateServerShippingQuote(prismaClient, {
      destinationPincode: '400001',
      originPincode: '110020',
      subtotal: 599,
      weightKg: 0.5,
      paymentMethod: 'PREPAID',
    });
    assert.equal(freeQuote.shippingFee, 0);
    assert.equal(freeQuote.isFreeShipping, true);

    // 2. Customer COD createOrder below freeShippingThreshold adds server shippingFee
    const custToken = tokenFor('cust_1', 'CUSTOMER');
    const orderRes = await request('POST', '/api/v1/orders', {
      token: custToken,
      body: {
        items: [{ productId: 'prod_cheap', quantity: 1 }],
        shippingAddress: { name: 'Buyer One', phone: '9111111111', addressLine: 'Street 1', city: 'Mumbai', state: 'MH', pincode: '400001' },
        paymentMethod: 'COD',
        codVerificationToken: 'tok_cod_valid_1',
        totalAmount: 199, // client attempts to omit shipping
      },
    });
    assert.equal(orderRes.status, 201);
    assert.ok(orderRes.body.data.totalAmount > 199, 'Server must add rateEngine shipping fee below threshold');
    assert.ok(orderRes.body.data.shippingAddress.shippingFee > 0);

    // 3. Dropshipper pushDropshipperOrder & pushBulkDropshipperOrders ignore client shippingFee: 60 / 0
    const dropToken = tokenFor('drop_1', 'DROPSHIPPER');
    const pushRes = await request('POST', '/api/v1/dropshipper/orders/push', {
      token: dropToken,
      body: {
        customerName: 'Asha',
        customerPhone: '9876543210',
        address: 'Marine Drive',
        city: 'Mumbai',
        state: 'MH',
        pincode: '400001',
        productId: 'prod_kurti',
        quantity: 1,
        wholesaleCost: 400,
        customerPrice: 999,
        shippingFee: 0, // tampered client shippingFee must be ignored!
        paymentMode: 'PREPAID',
      },
    });
    assert.equal(pushRes.status, 201);
    // Expected server rateEngine quote for ZONE_C prepaid 0.5kg = 74.34 (NOT client 0 or flat 60)
    assert.equal(pushRes.body.order.shippingFee, 74.34);
    assert.equal(pushRes.body.order.margin, Math.round((999 - 400 - 74.34) * 100) / 100);

    const bulkRes = await request('POST', '/api/v1/dropshipper/orders/bulk-push', {
      token: dropToken,
      body: {
        orders: [
          {
            customerName: 'Rohan',
            customerPhone: '9876543211',
            address: 'Bandra',
            city: 'Mumbai',
            state: 'MH',
            pincode: '400001',
            quantity: 1,
            wholesaleCost: 400,
            customerPrice: 999,
            shippingFee: 60, // client 60 must be overridden by rateEngine
            paymentMode: 'PREPAID',
          },
        ],
      },
    });
    assert.equal(bulkRes.status, 201);
    assert.equal(bulkRes.body.orders[0].shippingFee, 74.34);
    assert.equal(bulkRes.body.orders[0].margin, Math.round((999 - 400 - 74.34) * 100) / 100);
    assert.ok(state.orders.size >= 3);
  });
});

test('Fix Round 1 - Payment Rate Parity, Catalog Subtotal Coupon Base & Razorpay shippingFee Persistence', async () => {
  await withMockOpsEnv(async ({ request, tokenFor, state }) => {
    const prevKeyId = process.env.RAZORPAY_KEY_ID;
    const prevKeySecret = process.env.RAZORPAY_KEY_SECRET;
    process.env.RAZORPAY_KEY_ID = 'rzp_test_c3_key';
    process.env.RAZORPAY_KEY_SECRET = 'rzp_test_c3_secret';

    // Coupon: 50% OFF (minOrder 100, maxDiscount 300) + 100% coupon
    state.coupons.set('HALF50', {
      id: 'coup_half50',
      code: 'HALF50',
      type: 'PERCENT',
      value: 50,
      minOrder: 100,
      maxDiscount: 300,
      isActive: true,
      usageLimit: 10,
      usedCount: 0,
      expiresAt: new Date(Date.now() + 86400_000),
    });
    state.coupons.set('FREE100', {
      id: 'coup_free100',
      code: 'FREE100',
      type: 'FLAT',
      value: 199,
      minOrder: 100,
      maxDiscount: 500,
      isActive: true,
      usageLimit: 10,
      usedCount: 0,
      expiresAt: new Date(Date.now() + 86400_000),
    });

    const custToken = tokenFor('cust_1', 'CUSTOMER');
    // prod_cheap price = 199 (< 499 freeShippingThreshold), resellerMargin = 350 -> total with margin = 549 (> 499!)
    // Rate engine & coupon MUST evaluate on catalogSubtotal = 199, NOT 549!
    // ZONE_C prepaid shipping for 0.5kg = 74.34; HALF50 on 199 = Math.round(199 * 0.5) = 100
    // Expected Prepaid total: 199 - 100 + 74.34 + 350 = 523.34
    const expectedShipping = 74.34;
    const expectedTotal = Math.round((199 - 100 + expectedShipping + 350) * 100) / 100;

    let createdRzpOrderArgs = null;
    const gwMock = mock.method(paymentGateway, 'getRazorpayClient', () => ({
      orders: {
        create: async (opts) => {
          createdRzpOrderArgs = opts;
          return { id: 'order_rzp_parity_1', amount: opts.amount, currency: 'INR' };
        },
        fetch: async () => ({
          id: 'order_rzp_parity_1',
          status: 'paid',
          currency: 'INR',
          amount_paid: Math.round(expectedTotal * 100),
          notes: { userId: 'cust_1' },
        }),
      },
      payments: {
        fetch: async () => ({
          id: 'pay_rzp_parity_1',
          order_id: 'order_rzp_parity_1',
          status: 'captured',
          currency: 'INR',
          amount: Math.round(expectedTotal * 100),
          method: 'upi',
        }),
      },
    }));

    try {
      const shippingAddress = {
        name: 'Buyer One',
        phone: '9111111111',
        addressLine: 'Street 1',
        city: 'Mumbai',
        state: 'MH',
        pincode: '400001',
      };

      // 1. Razorpay create-order enforces catalogSubtotal-based shipping & coupon
      const createRzp = await request('POST', '/api/v1/payment/razorpay/create-order', {
        token: custToken,
        body: {
          items: [{ productId: 'prod_cheap', quantity: 1 }],
          couponCode: 'HALF50',
          resellerMargin: 350,
          shippingAddress,
          amount: expectedTotal,
        },
      });
      assert.equal(createRzp.status, 200, `Expected 200, got ${JSON.stringify(createRzp.body)}`);
      assert.equal(createdRzpOrderArgs.amount, Math.round(expectedTotal * 100));

      // 2. Razorpay verify persists shippingFee & shippingQuoteSource on Order.shippingAddress
      const sig = crypto
        .createHmac('sha256', 'rzp_test_c3_secret')
        .update('order_rzp_parity_1|pay_rzp_parity_1')
        .digest('hex');

      const verifyRes = await request('POST', '/api/v1/payment/razorpay/verify', {
        token: custToken,
        body: {
          razorpay_order_id: 'order_rzp_parity_1',
          razorpay_payment_id: 'pay_rzp_parity_1',
          razorpay_signature: sig,
          orderPayload: {
            items: [{ productId: 'prod_cheap', quantity: 1 }],
            couponCode: 'HALF50',
            resellerMargin: 350,
            shippingAddress,
          },
        },
      });
      assert.equal(verifyRes.status, 200, `Expected 200, got ${JSON.stringify(verifyRes.body)}`);
      assert.equal(verifyRes.body.data.totalAmount, expectedTotal);
      assert.equal(verifyRes.body.data.shippingAddress.shippingFee, expectedShipping);
      assert.equal(verifyRes.body.data.shippingAddress.shippingQuoteSource, 'RATE_CARD');

      // 3. COD createOrder uses catalogSubtotal (199) for BOTH shipping threshold & coupon, NOT 549
      // Disable rateCards temporarily to compare identical non-COD-surcharge fee or compute ZONE_C COD fee:
      // With ZONE_C COD: base 60 + 5% fuel (3) + codFixed 30 = 93 + 18% GST (16.74) = 109.74
      const codRes = await request('POST', '/api/v1/orders', {
        token: custToken,
        body: {
          items: [{ productId: 'prod_cheap', quantity: 1, price: 199 + 350 }],
          couponCode: 'HALF50',
          shippingAddress,
          paymentMethod: 'COD',
          codVerificationToken: 'tok_cod_valid_1',
        },
      });
      assert.equal(codRes.status, 201);
      // MUST NOT get free shipping just because 199 + 350 = 549 >= 499!
      assert.equal(codRes.body.data.shippingAddress.shippingFee, 109.74);
      // HALF50 on catalogSubtotal 199 = 100 (NOT 50% of 549 = 275!)
      assert.equal(codRes.body.data.totalAmount, Math.round((549 - 100 + 109.74) * 100) / 100);
    } finally {
      gwMock.mock.restore();
      if (prevKeyId === undefined) delete process.env.RAZORPAY_KEY_ID;
      else process.env.RAZORPAY_KEY_ID = prevKeyId;
      if (prevKeySecret === undefined) delete process.env.RAZORPAY_KEY_SECRET;
      else process.env.RAZORPAY_KEY_SECRET = prevKeySecret;
    }
  });
});

test('Fix Round 1 - Dropshipper Offline Fallback Never Trusts Client shippingFee', async () => {
  await withMockOpsEnv(async ({ request, tokenFor, prismaClient }) => {
    const dropToken = tokenFor('drop_1', 'DROPSHIPPER');
    // Force rateCard & platformSettings DB failure so rateEngine uses fallback path
    prismaClient.logisticsRateCard.findMany = async () => {
      throw new Error('DB offline');
    };
    prismaClient.platformSettingsConfig.findUnique = async () => {
      throw new Error('Settings DB offline');
    };

    const pushRes = await request('POST', '/api/v1/dropshipper/orders/push', {
      token: dropToken,
      body: {
        customerName: 'Offline Test',
        customerPhone: '9876543210',
        address: 'Marine Drive',
        city: 'Mumbai',
        state: 'MH',
        pincode: '400001',
        productId: 'prod_kurti',
        quantity: 2,
        wholesaleCost: 300,
        customerPrice: 999,
        shippingFee: 0, // Untrusted client 0 MUST NOT be used as fallback!
        paymentMode: 'PREPAID',
      },
    });
    assert.equal(pushRes.status, 201);
    assert.equal(pushRes.body.order.shippingFee, 49, 'Offline fallback must use DEFAULT_PLATFORM_SETTINGS.shippingFee (49), not client 0');
    assert.equal(pushRes.body.order.qty, 2);

    const bulkRes = await request('POST', '/api/v1/dropshipper/orders/bulk-push', {
      token: dropToken,
      body: {
        orders: [
          {
            customerName: 'Bulk Offline',
            customerPhone: '9876543211',
            address: 'Road 1',
            city: 'Mumbai',
            state: 'MH',
            pincode: '400001',
            quantity: 1,
            wholesaleCost: 300,
            customerPrice: 999,
            shippingFee: 999, // Untrusted client 999 MUST NOT be used!
            paymentMode: 'COD',
          },
        ],
      },
    });
    assert.equal(bulkRes.status, 201);
    assert.equal(bulkRes.body.orders[0].shippingFee, 49);
  });
});

test('Fix Round 1 - Warehouse Stock Multi-Bin, Boolean/Action Guards & Non-Zero Upsert Preservation', async () => {
  await withMockOpsEnv(async ({ request, tokenFor, state }) => {
    const whMgrToken = tokenFor('wh_mgr_1', 'WAREHOUSE_MANAGER');

    // 1. Boolean delta or invalid action alongside delta MUST fail with 400
    assert.equal(
      (await request('PATCH', '/api/v1/logistics/warehouses/stock/stk_1/adjust', {
        token: whMgrToken,
        body: { deltaAvailable: true },
      })).status,
      400
    );
    assert.equal(
      (await request('PATCH', '/api/v1/logistics/warehouses/stock/stk_1/adjust', {
        token: whMgrToken,
        body: { action: 'BOGUS_ACTION', deltaAvailable: 2 },
      })).status,
      400
    );

    // 2. upsertWarehouseBin on existing stk_1 (Bin-01: reserved=5, damaged=1) MUST NOT wipe reservedStock/damagedStock to 0!
    const upsertExisting = await request('POST', '/api/v1/logistics/warehouses/stock', {
      token: whMgrToken,
      body: {
        warehouseId: 'wh_del',
        productId: 'prod_cheap',
        zone: 'Zone-A',
        aisle: 'Aisle-02',
        rack: 'Rack-03',
        bin: 'Bin-01',
        availableStock: 25,
        reservedStock: 0,
        damagedStock: 0,
      },
    });
    assert.equal(upsertExisting.status, 201);
    assert.equal(state.stocks.get('stk_1').reservedStock, 5, 'Existing reservedStock must be preserved');
    assert.equal(state.stocks.get('stk_1').damagedStock, 1, 'Existing damagedStock must be preserved');

    // 3. Multi-bin reserve without `bin`: drain Bin-01 availableStock to 0, add Bin-02 with 10 -> reserve 6 picks Bin-02!
    state.stocks.get('stk_1').availableStock = 0;
    state.stocks.set('stk_2', {
      id: 'stk_2',
      warehouseId: 'wh_del',
      productId: 'prod_cheap',
      zone: 'Zone-A',
      aisle: 'Aisle-01',
      rack: 'Rack-01',
      bin: 'Bin-02',
      availableStock: 10,
      reservedStock: 0,
      damagedStock: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const multiReserve = await request('POST', '/api/v1/logistics/warehouses/stock/reserve', {
      token: whMgrToken,
      body: { warehouseId: 'wh_del', productId: 'prod_cheap', quantity: 6 },
    });
    assert.equal(multiReserve.status, 200, `Multi-bin reserve must pick Bin-02, got ${JSON.stringify(multiReserve.body)}`);
    assert.equal(state.stocks.get('stk_2').availableStock, 4);
    assert.equal(state.stocks.get('stk_2').reservedStock, 6);
  });
});

test('Fix Round 1 - Split Packages Transit Guard & Item Preservation + Fleet ON_TRIP Toggle + Expense Reset', async () => {
  await withMockOpsEnv(async ({ request, tokenFor, state }) => {
    const mgrToken = tokenFor('mgr_1', 'LOGISTICS_MANAGER');

    // 1. Add ShipmentItem linked to pkg_1 -> split into 2 boxes WITHOUT shipmentItemIds preserves mapping!
    state.shipmentItems.set('si_1', {
      id: 'si_1',
      shipmentId: 'shp_1',
      packageId: 'pkg_1',
      productId: 'prod_cheap',
      quantity: 1,
      product: state.products.get('prod_cheap'),
    });
    const splitRes = await request('POST', '/api/v1/logistics/shipments/shp_1/split-packages', {
      token: mgrToken,
      body: { packages: [{ weightKg: 0.5 }, { weightKg: 0.5 }] },
    });
    assert.equal(splitRes.status, 200);
    assert.ok(state.shipmentItems.get('si_1').packageId, 'Existing ShipmentItem.packageId must remain mapped');

    // 2. Block splitting shipments already IN_TRANSIT or OUT_FOR_DELIVERY
    state.shipments.get('shp_1').status = 'IN_TRANSIT';
    assert.equal(
      (await request('POST', '/api/v1/logistics/shipments/shp_1/split-packages', {
        token: mgrToken,
        body: { packages: [{ weightKg: 1 }] },
      })).status,
      400
    );

    // 3. Block toggleFleetVehicleStatus -> INACTIVE when vehicle is ON_TRIP
    state.vehicles.get('veh_1').status = 'ON_TRIP';
    assert.equal(
      (await request('PATCH', '/api/v1/logistics/fleet/veh_1/status', {
        token: mgrToken,
        body: { status: 'INACTIVE' },
      })).status,
      400
    );
    assert.equal(
      (await request('PATCH', '/api/v1/logistics/fleet/veh_1/status', {
        token: mgrToken,
        body: {},
      })).status,
      400
    );

    // 4. Freight Expense: upsert deduplicates { shipmentId, expenseType }, COD_FEE doesn't overwrite actualShippingCost,
    //    summary.totalActual ignores unbilled expenses, and clearing actualBilledAmount resets variance & shipment.actualShippingCost!
    const expFwd = await request('POST', '/api/v1/logistics/expenses', {
      token: mgrToken,
      body: { shipmentId: 'shp_1', expenseType: 'FORWARD_FREIGHT', actualBilledAmount: 100, notes: '\n=CMD' },
    });
    assert.equal(expFwd.status, 201);
    assert.equal(state.shipments.get('shp_1').actualShippingCost, 100);

    // Log COD_FEE -> must NOT overwrite shipment.actualShippingCost
    const expCod = await request('POST', '/api/v1/logistics/expenses', {
      token: mgrToken,
      body: { shipmentId: 'shp_1', expenseType: 'COD_FEE', actualBilledAmount: 25 },
    });
    assert.equal(expCod.status, 201);
    assert.equal(state.shipments.get('shp_1').actualShippingCost, 100, 'COD_FEE must not overwrite actualShippingCost');

    // Upsert same { shipmentId, FORWARD_FREIGHT } updates existing row instead of duplicating
    const expFwdUpdate = await request('POST', '/api/v1/logistics/expenses', {
      token: mgrToken,
      body: { shipmentId: 'shp_1', expenseType: 'FORWARD_FREIGHT', actualBilledAmount: 110 },
    });
    assert.equal(expFwdUpdate.status, 200);
    assert.equal(expFwdUpdate.body.data.id, expFwd.body.data.id);

    // Clear actualBilledAmount -> resets varianceAmount: null, status: PENDING, shipment.actualShippingCost: null
    const cleared = await request('PATCH', `/api/v1/logistics/expenses/${expFwd.body.data.id}/reconcile`, {
      token: mgrToken,
      body: { actualBilledAmount: null },
    });
    assert.equal(cleared.status, 200);
    assert.equal(cleared.body.data.actualBilledAmount, null);
    assert.equal(cleared.body.data.varianceAmount, null);
    assert.equal(cleared.body.data.reconciliationStatus, 'PENDING');
    assert.equal(state.shipments.get('shp_1').actualShippingCost, null);

    // Summary totalActual must ONLY sum billed expenses (25 from COD_FEE, NOT 85 estimated from cleared FORWARD_FREIGHT!)
    const listExp = await request('GET', '/api/v1/logistics/expenses', { token: mgrToken });
    assert.equal(listExp.status, 200);
    assert.equal(listExp.body.summary.totalActual, 25);

    // CSV formula guard neutralizes newline + =
    assert.equal(sanitizeCsvCell('\n=CMD'), '"\'\n=CMD"');
    const csvRes = await request('GET', '/api/v1/logistics/expenses/export', { token: mgrToken });
    assert.equal(csvRes.status, 200);
  });
});
