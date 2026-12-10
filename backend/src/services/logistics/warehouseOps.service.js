import crypto from 'node:crypto';
import prisma from '../../config/prisma.js';
import { generateBarcodeBuffer } from './barcode.service.js';

const VALID_BOX_TYPES = new Set(['SMALL_BOX', 'MEDIUM_BOX', 'LARGE_CARTON', 'POLY_MAILER']);
const SPLIT_BLOCKED_STATUSES = new Set([
  'IN_TRANSIT',
  'REACHED_DESTINATION_HUB',
  'OUT_FOR_DELIVERY',
  'DELIVERY_ATTEMPTED',
  'DELIVERY_FAILED',
  'DELIVERED',
  'CANCELLED',
  'RTO_INITIATED',
  'RTO_IN_TRANSIT',
  'IN_TRANSIT_RETURN',
  'RETURNED_TO_WAREHOUSE',
  'QC_REJECTED',
]);
const VALID_ADJUST_ACTIONS = new Set([
  'RESTOCK',
  'ADD_AVAILABLE',
  'DEDUCT_AVAILABLE',
  'DISPATCH',
  'MARK_DAMAGED',
  'WRITE_OFF_DAMAGED',
  'RESERVE',
  'RELEASE',
]);

export class WarehouseOpsError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.name = 'WarehouseOpsError';
    this.statusCode = statusCode;
  }
}

async function withSerializableTx(db, fn) {
  if (typeof db?.$transaction === 'function') {
    return db.$transaction(fn, {
      isolationLevel: 'Serializable',
      maxWait: 10000,
      timeout: 20000,
    });
  }
  return fn(db);
}

function parseNonNegativeInt(value, fieldName, fallback = 0) {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'boolean') {
    throw new WarehouseOpsError(400, `${fieldName} must be a non-negative integer.`);
  }
  const num = Number(value);
  if (!Number.isInteger(num) || num < 0) {
    throw new WarehouseOpsError(400, `${fieldName} must be a non-negative integer.`);
  }
  return num;
}

function parsePositiveInt(value, fieldName = 'quantity') {
  if (typeof value === 'boolean') {
    throw new WarehouseOpsError(400, `${fieldName} must be a positive integer.`);
  }
  const num = Number(value);
  if (!Number.isInteger(num) || num <= 0) {
    throw new WarehouseOpsError(400, `${fieldName} must be a positive integer.`);
  }
  return num;
}

function parsePositiveNumber(value, fieldName, fallback = undefined) {
  if (value === undefined || value === null || value === '') {
    if (fallback !== undefined) return fallback;
    throw new WarehouseOpsError(400, `${fieldName} is required and must be greater than 0.`);
  }
  if (typeof value === 'boolean') {
    throw new WarehouseOpsError(400, `${fieldName} must be greater than 0.`);
  }
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) {
    throw new WarehouseOpsError(400, `${fieldName} must be greater than 0.`);
  }
  return num;
}

async function resolveStockRowInTx(
  tx,
  { stockId, warehouseId, productId, bin, minAvailable, minReserved, minDamaged }
) {
  if (stockId) {
    const byId = await tx.logisticsWarehouseStock.findUnique({ where: { id: stockId } });
    if (!byId) throw new WarehouseOpsError(404, 'Warehouse stock record not found.');
    return byId;
  }

  if (!warehouseId || !productId) {
    throw new WarehouseOpsError(400, 'stockId or (warehouseId and productId) are required.');
  }

  const cleanBin = bin ? String(bin).trim() : '';

  if (cleanBin && typeof tx.logisticsWarehouseStock.findUnique === 'function') {
    const byComposite = await tx.logisticsWarehouseStock.findUnique({
      where: {
        warehouseId_productId_bin: {
          warehouseId,
          productId,
          bin: cleanBin,
        },
      },
    });
    if (byComposite) return byComposite;
  }

  const byFirst = await tx.logisticsWarehouseStock.findFirst({
    where: {
      warehouseId,
      productId,
      ...(cleanBin ? { bin: cleanBin } : {}),
      ...(!cleanBin && minAvailable !== undefined ? { availableStock: { gte: minAvailable } } : {}),
      ...(!cleanBin && minReserved !== undefined ? { reservedStock: { gte: minReserved } } : {}),
      ...(!cleanBin && minDamaged !== undefined ? { damagedStock: { gte: minDamaged } } : {}),
    },
    orderBy: [{ bin: 'asc' }, { id: 'asc' }],
  });

  if (!byFirst) {
    if (!cleanBin && (minAvailable !== undefined || minReserved !== undefined || minDamaged !== undefined)) {
      const anyBin = await tx.logisticsWarehouseStock.findFirst({
        where: { warehouseId, productId },
      });
      if (anyBin) {
        throw new WarehouseOpsError(
          400,
          `Insufficient ${minReserved !== undefined ? 'reserved' : minDamaged !== undefined ? 'damaged' : 'available'} stock across warehouse bins.`
        );
      }
    }
    throw new WarehouseOpsError(404, 'Warehouse stock bin record not found.');
  }
  return byFirst;
}

/**
 * Lists warehouse bin stock rows with optional warehouse, product, SKU, or search filters.
 */
export async function listWarehouseStock(
  { warehouseId, productId, sku, search } = {},
  db = prisma
) {
  const where = {};
  if (warehouseId && warehouseId !== 'ALL') where.warehouseId = String(warehouseId).trim();
  if (productId) where.productId = String(productId).trim();

  const cleanSku = typeof sku === 'string' ? sku.trim() : '';
  const cleanSearch = typeof search === 'string' ? search.trim() : '';

  if (cleanSku) {
    where.OR = [
      { product: { sku: { contains: cleanSku, mode: 'insensitive' } } },
      { productId: { equals: cleanSku } },
    ];
  } else if (cleanSearch) {
    where.OR = [
      { bin: { contains: cleanSearch, mode: 'insensitive' } },
      { aisle: { contains: cleanSearch, mode: 'insensitive' } },
      { rack: { contains: cleanSearch, mode: 'insensitive' } },
      { zone: { contains: cleanSearch, mode: 'insensitive' } },
      { product: { title: { contains: cleanSearch, mode: 'insensitive' } } },
      { product: { sku: { contains: cleanSearch, mode: 'insensitive' } } },
    ];
  }

  const rows = await db.logisticsWarehouseStock.findMany({
    where,
    orderBy: [{ warehouseId: 'asc' }, { zone: 'asc' }, { aisle: 'asc' }, { rack: 'asc' }, { bin: 'asc' }],
    include: {
      warehouse: { select: { id: true, warehouseCode: true, name: true, city: true, state: true } },
      product: { select: { id: true, title: true, sku: true, price: true, stock: true, images: true, categorySlug: true } },
    },
  });

  const summary = rows.reduce(
    (acc, r) => {
      acc.totalAvailable += Number(r.availableStock || 0);
      acc.totalReserved += Number(r.reservedStock || 0);
      acc.totalDamaged += Number(r.damagedStock || 0);
      return acc;
    },
    { totalBins: rows.length, totalAvailable: 0, totalReserved: 0, totalDamaged: 0 }
  );

  return { rows, summary };
}

/**
 * Allocates or updates a physical bin (zone/aisle/rack/bin) for a product/SKU in a warehouse.
 */
export async function upsertWarehouseBin(
  {
    warehouseId,
    productId,
    sku,
    zone = 'Zone-A',
    aisle = 'Aisle-01',
    rack = 'Rack-01',
    bin = 'Bin-01',
    availableStock,
    reservedStock,
    damagedStock,
  } = {},
  db = prisma
) {
  if (!warehouseId) {
    throw new WarehouseOpsError(400, 'warehouseId is required.');
  }

  const warehouse = await db.logisticsWarehouse.findUnique({ where: { id: warehouseId } });
  if (!warehouse || warehouse.isDeleted) {
    throw new WarehouseOpsError(404, 'Target warehouse not found.');
  }

  let resolvedProductId = productId ? String(productId).trim() : '';
  if (!resolvedProductId && sku) {
    const productBySku = await db.product.findFirst({
      where: {
        isDeleted: false,
        OR: [
          { sku: { equals: String(sku).trim(), mode: 'insensitive' } },
          { id: String(sku).trim() },
        ],
      },
    });
    if (productBySku) resolvedProductId = productBySku.id;
  }

  if (!resolvedProductId) {
    throw new WarehouseOpsError(400, 'A valid productId or SKU is required.');
  }

  const product = await db.product.findUnique({ where: { id: resolvedProductId } });
  if (!product || product.isDeleted) {
    throw new WarehouseOpsError(404, 'Product not found for warehouse bin allocation.');
  }

  const cleanBin = String(bin || 'Bin-01').trim() || 'Bin-01';
  const cleanZone = String(zone || 'Zone-A').trim() || 'Zone-A';
  const cleanAisle = String(aisle || 'Aisle-01').trim() || 'Aisle-01';
  const cleanRack = String(rack || 'Rack-01').trim() || 'Rack-01';

  const avail = parseNonNegativeInt(availableStock, 'availableStock', 0);
  const resv = parseNonNegativeInt(reservedStock, 'reservedStock', 0);
  const dmg = parseNonNegativeInt(damagedStock, 'damagedStock', 0);

  // Never overwrite existing reservedStock or damagedStock on bin upsert conflict
  const updateData = {
    zone: cleanZone,
    aisle: cleanAisle,
    rack: cleanRack,
    ...(availableStock !== undefined ? { availableStock: avail } : {}),
  };

  return db.logisticsWarehouseStock.upsert({
    where: {
      warehouseId_productId_bin: {
        warehouseId,
        productId: resolvedProductId,
        bin: cleanBin,
      },
    },
    update: updateData,
    create: {
      warehouseId,
      productId: resolvedProductId,
      zone: cleanZone,
      aisle: cleanAisle,
      rack: cleanRack,
      bin: cleanBin,
      availableStock: avail,
      reservedStock: resv,
      damagedStock: dmg,
    },
    include: {
      warehouse: { select: { id: true, warehouseCode: true, name: true, city: true, state: true } },
      product: { select: { id: true, title: true, sku: true, price: true, stock: true } },
    },
  });
}

/**
 * Atomically reserves availableStock -> reservedStock inside a Serializable transaction.
 */
export async function reserveWarehouseStock(
  { stockId, warehouseId, productId, bin, quantity } = {},
  db = prisma
) {
  const qty = parsePositiveInt(quantity, 'quantity');

  return withSerializableTx(db, async (tx) => {
    const row = await resolveStockRowInTx(tx, {
      stockId,
      warehouseId,
      productId,
      bin,
      minAvailable: qty,
    });
    const upd = await tx.logisticsWarehouseStock.updateMany({
      where: { id: row.id, availableStock: { gte: qty } },
      data: {
        availableStock: { decrement: qty },
        reservedStock: { increment: qty },
      },
    });
    if (!upd || upd.count === 0) {
      throw new WarehouseOpsError(
        400,
        `Insufficient available stock in ${row.bin} (available: ${row.availableStock}, requested: ${qty}).`
      );
    }
    return tx.logisticsWarehouseStock.findUnique({
      where: { id: row.id },
      include: {
        warehouse: { select: { id: true, warehouseCode: true, name: true } },
        product: { select: { id: true, title: true, sku: true } },
      },
    });
  });
}

/**
 * Atomically releases reservedStock -> availableStock inside a Serializable transaction.
 */
export async function releaseWarehouseStock(
  { stockId, warehouseId, productId, bin, quantity } = {},
  db = prisma
) {
  const qty = parsePositiveInt(quantity, 'quantity');

  return withSerializableTx(db, async (tx) => {
    const row = await resolveStockRowInTx(tx, {
      stockId,
      warehouseId,
      productId,
      bin,
      minReserved: qty,
    });
    const upd = await tx.logisticsWarehouseStock.updateMany({
      where: { id: row.id, reservedStock: { gte: qty } },
      data: {
        reservedStock: { decrement: qty },
        availableStock: { increment: qty },
      },
    });
    if (!upd || upd.count === 0) {
      throw new WarehouseOpsError(
        400,
        `Insufficient reserved stock in ${row.bin} (reserved: ${row.reservedStock}, requested: ${qty}).`
      );
    }
    return tx.logisticsWarehouseStock.findUnique({
      where: { id: row.id },
      include: {
        warehouse: { select: { id: true, warehouseCode: true, name: true } },
        product: { select: { id: true, title: true, sku: true } },
      },
    });
  });
}

function parseSignedIntDelta(value, fieldName) {
  if (value === undefined || value === null || value === '') return 0;
  if (typeof value === 'boolean') {
    throw new WarehouseOpsError(400, `${fieldName} must be an integer.`);
  }
  if (typeof value === 'string' && value.trim() === '') return 0;
  const num = Number(value);
  if (!Number.isFinite(num) || !Number.isInteger(num)) {
    throw new WarehouseOpsError(400, `${fieldName} must be an integer.`);
  }
  return num;
}

/**
 * Atomically adjusts bin stock counters (RESTOCK, DEDUCT_AVAILABLE, MARK_DAMAGED, WRITE_OFF_DAMAGED, RESERVE, RELEASE).
 */
export async function adjustWarehouseStock(
  { stockId, warehouseId, productId, bin, action, quantity, deltaAvailable, deltaDamaged } = {},
  db = prisma
) {
  const normalizedAction = action ? String(action).trim().toUpperCase() : '';

  if (normalizedAction && !VALID_ADJUST_ACTIONS.has(normalizedAction)) {
    throw new WarehouseOpsError(
      400,
      'Invalid adjustment action. Use RESTOCK, RESERVE, RELEASE, DEDUCT_AVAILABLE, MARK_DAMAGED, or WRITE_OFF_DAMAGED.'
    );
  }

  if (normalizedAction === 'RESERVE') {
    return reserveWarehouseStock({ stockId, warehouseId, productId, bin, quantity }, db);
  }
  if (normalizedAction === 'RELEASE') {
    return releaseWarehouseStock({ stockId, warehouseId, productId, bin, quantity }, db);
  }

  return withSerializableTx(db, async (tx) => {
    if (normalizedAction === 'RESTOCK' || normalizedAction === 'ADD_AVAILABLE') {
      const qty = parsePositiveInt(quantity, 'quantity');
      const row = await resolveStockRowInTx(tx, { stockId, warehouseId, productId, bin });
      return tx.logisticsWarehouseStock.update({
        where: { id: row.id },
        data: { availableStock: { increment: qty } },
        include: {
          warehouse: { select: { id: true, warehouseCode: true, name: true } },
          product: { select: { id: true, title: true, sku: true } },
        },
      });
    }

    if (normalizedAction === 'DEDUCT_AVAILABLE' || normalizedAction === 'DISPATCH') {
      const qty = parsePositiveInt(quantity, 'quantity');
      const row = await resolveStockRowInTx(tx, { stockId, warehouseId, productId, bin, minAvailable: qty });
      const upd = await tx.logisticsWarehouseStock.updateMany({
        where: { id: row.id, availableStock: { gte: qty } },
        data: { availableStock: { decrement: qty } },
      });
      if (!upd || upd.count === 0) {
        throw new WarehouseOpsError(400, `Insufficient available stock in ${row.bin}.`);
      }
      return tx.logisticsWarehouseStock.findUnique({
        where: { id: row.id },
        include: {
          warehouse: { select: { id: true, warehouseCode: true, name: true } },
          product: { select: { id: true, title: true, sku: true } },
        },
      });
    }

    if (normalizedAction === 'MARK_DAMAGED') {
      const qty = parsePositiveInt(quantity, 'quantity');
      const row = await resolveStockRowInTx(tx, { stockId, warehouseId, productId, bin, minAvailable: qty });
      const upd = await tx.logisticsWarehouseStock.updateMany({
        where: { id: row.id, availableStock: { gte: qty } },
        data: {
          availableStock: { decrement: qty },
          damagedStock: { increment: qty },
        },
      });
      if (!upd || upd.count === 0) {
        throw new WarehouseOpsError(400, `Insufficient available stock in ${row.bin} to mark damaged.`);
      }
      return tx.logisticsWarehouseStock.findUnique({
        where: { id: row.id },
        include: {
          warehouse: { select: { id: true, warehouseCode: true, name: true } },
          product: { select: { id: true, title: true, sku: true } },
        },
      });
    }

    if (normalizedAction === 'WRITE_OFF_DAMAGED') {
      const qty = parsePositiveInt(quantity, 'quantity');
      const row = await resolveStockRowInTx(tx, { stockId, warehouseId, productId, bin, minDamaged: qty });
      const upd = await tx.logisticsWarehouseStock.updateMany({
        where: { id: row.id, damagedStock: { gte: qty } },
        data: { damagedStock: { decrement: qty } },
      });
      if (!upd || upd.count === 0) {
        throw new WarehouseOpsError(400, `Insufficient damaged stock in ${row.bin} to write off.`);
      }
      return tx.logisticsWarehouseStock.findUnique({
        where: { id: row.id },
        include: {
          warehouse: { select: { id: true, warehouseCode: true, name: true } },
          product: { select: { id: true, title: true, sku: true } },
        },
      });
    }

    if (deltaAvailable !== undefined || deltaDamaged !== undefined) {
      const dAvail = parseSignedIntDelta(deltaAvailable, 'deltaAvailable');
      const dDmg = parseSignedIntDelta(deltaDamaged, 'deltaDamaged');
      const row = await resolveStockRowInTx(tx, {
        stockId,
        warehouseId,
        productId,
        bin,
        ...(dAvail < 0 ? { minAvailable: -dAvail } : {}),
        ...(dDmg < 0 ? { minDamaged: -dDmg } : {}),
      });

      const updateWhere = {
        id: row.id,
        ...(dAvail < 0 ? { availableStock: { gte: -dAvail } } : {}),
        ...(dDmg < 0 ? { damagedStock: { gte: -dDmg } } : {}),
      };
      const updateData = {
        ...(dAvail !== 0
          ? { availableStock: dAvail > 0 ? { increment: dAvail } : { decrement: -dAvail } }
          : {}),
        ...(dDmg !== 0
          ? { damagedStock: dDmg > 0 ? { increment: dDmg } : { decrement: -dDmg } }
          : {}),
      };

      if (Object.keys(updateData).length > 0) {
        const upd = await tx.logisticsWarehouseStock.updateMany({
          where: updateWhere,
          data: updateData,
        });
        if (!upd || upd.count === 0) {
          throw new WarehouseOpsError(400, 'Stock adjustment cannot reduce bin stock below zero.');
        }
      }

      return tx.logisticsWarehouseStock.findUnique({
        where: { id: row.id },
        include: {
          warehouse: { select: { id: true, warehouseCode: true, name: true } },
          product: { select: { id: true, title: true, sku: true } },
        },
      });
    }

    throw new WarehouseOpsError(
      400,
      'Invalid adjustment action. Use RESTOCK, RESERVE, RELEASE, DEDUCT_AVAILABLE, MARK_DAMAGED, or WRITE_OFF_DAMAGED.'
    );
  });
}

/**
 * Fetches ShipmentPackage records for a shipment.
 */
export async function getShipmentPackages(shipmentId, db = prisma) {
  if (!shipmentId) {
    throw new WarehouseOpsError(400, 'shipmentId is required.');
  }
  const shipment = await db.logisticsShipment.findUnique({
    where: { id: shipmentId },
    select: {
      id: true,
      shipmentNumber: true,
      awbNumber: true,
      status: true,
      totalPackages: true,
      isDeleted: true,
      items: {
        include: {
          product: { select: { id: true, title: true, sku: true } },
        },
      },
    },
  });
  if (!shipment || shipment.isDeleted) {
    throw new WarehouseOpsError(404, 'Shipment not found.');
  }

  const packages = await db.shipmentPackage.findMany({
    where: { shipmentId },
    orderBy: { createdAt: 'asc' },
    include: {
      items: {
        include: { product: { select: { id: true, title: true, sku: true } } },
      },
    },
  });

  return { shipment, packages, items: shipment.items || [] };
}

/**
 * Splits a LogisticsShipment into multiple ShipmentPackage cartons inside a Serializable transaction,
 * generating unique Code128 barcodes (pre-transaction) and preserving/assigning ShipmentItems cleanly.
 */
export async function splitShipmentIntoPackages({ shipmentId, packages } = {}, db = prisma) {
  if (!shipmentId) {
    throw new WarehouseOpsError(400, 'shipmentId is required.');
  }
  if (!Array.isArray(packages) || packages.length === 0) {
    throw new WarehouseOpsError(400, 'At least one package definition is required.');
  }
  if (packages.length > 50) {
    throw new WarehouseOpsError(400, 'Cannot split a single shipment into more than 50 packages.');
  }

  const normalized = packages.map((pkg, idx) => {
    const weightKg = parsePositiveNumber(pkg?.weightKg, `packages[${idx}].weightKg`);
    const lengthCm = parsePositiveNumber(pkg?.lengthCm, `packages[${idx}].lengthCm`, 20);
    const widthCm = parsePositiveNumber(pkg?.widthCm, `packages[${idx}].widthCm`, 15);
    const heightCm = parsePositiveNumber(pkg?.heightCm, `packages[${idx}].heightCm`, 10);
    const rawBox = String(pkg?.boxType || 'MEDIUM_BOX').trim().toUpperCase();
    const boxType = VALID_BOX_TYPES.has(rawBox) ? rawBox : 'MEDIUM_BOX';

    return {
      boxType,
      weightKg: Math.round(weightKg * 1000) / 1000,
      lengthCm: Math.round(lengthCm * 100) / 100,
      widthCm: Math.round(widthCm * 100) / 100,
      heightCm: Math.round(heightCm * 100) / 100,
      shipmentItemIds: Array.isArray(pkg?.shipmentItemIds) ? pkg.shipmentItemIds.filter(Boolean) : [],
    };
  });

  // Pre-validate shipment state & generate barcode buffers BEFORE opening Serializable $transaction
  const preCheck = await db.logisticsShipment.findUnique({
    where: { id: shipmentId },
    select: { id: true, shipmentNumber: true, awbNumber: true, status: true, isDeleted: true },
  });
  if (!preCheck || preCheck.isDeleted) {
    throw new WarehouseOpsError(404, 'Shipment not found.');
  }
  if (SPLIT_BLOCKED_STATUSES.has(preCheck.status)) {
    throw new WarehouseOpsError(
      400,
      `Cannot split packages for a shipment in "${preCheck.status}" status.`
    );
  }

  const baseBarcode = preCheck.awbNumber || preCheck.shipmentNumber;
  const preparedBarcodes = await Promise.all(
    normalized.map(async (_p, idx) => {
      const suffix = crypto.randomBytes(2).toString('hex').toUpperCase();
      const packageNumber = `PKG-${preCheck.shipmentNumber}-${idx + 1}`;
      const barcode = `${baseBarcode}-P${String(idx + 1).padStart(2, '0')}-${suffix}`;
      const barcodeBuffer = await generateBarcodeBuffer(barcode, { height: 8, scale: 2 });
      return { packageNumber, barcode, barcodeGenerated: Boolean(barcodeBuffer) };
    })
  );

  const hasExplicitItemAssignments = normalized.some((p) => p.shipmentItemIds.length > 0);

  return withSerializableTx(db, async (tx) => {
    const shipment = await tx.logisticsShipment.findUnique({
      where: { id: shipmentId },
      include: {
        warehouse: true,
        packages: { orderBy: { createdAt: 'asc' } },
        items: true,
      },
    });

    if (!shipment || shipment.isDeleted) {
      throw new WarehouseOpsError(404, 'Shipment not found.');
    }

    if (SPLIT_BLOCKED_STATUSES.has(shipment.status)) {
      throw new WarehouseOpsError(
        400,
        `Cannot split packages for a shipment in "${shipment.status}" status.`
      );
    }

    const priorPkgIndexById = new Map();
    if (Array.isArray(shipment.packages)) {
      shipment.packages.forEach((oldPkg, idx) => {
        priorPkgIndexById.set(oldPkg.id, idx);
      });
    }
    const priorItems = Array.isArray(shipment.items)
      ? shipment.items.map((item) => ({ id: item.id, packageId: item.packageId }))
      : [];

    if (typeof tx.shipmentItem?.updateMany === 'function') {
      await tx.shipmentItem.updateMany({
        where: { shipmentId },
        data: { packageId: null },
      });
    }

    await tx.shipmentPackage.deleteMany({ where: { shipmentId } });

    const createdPackages = [];
    let totalDeadWeight = 0;
    let totalVolumetricWeight = 0;

    for (let idx = 0; idx < normalized.length; idx++) {
      const p = normalized[idx];
      const prep = preparedBarcodes[idx];

      const created = await tx.shipmentPackage.create({
        data: {
          shipmentId,
          packageNumber: prep.packageNumber,
          boxType: p.boxType,
          lengthCm: p.lengthCm,
          widthCm: p.widthCm,
          heightCm: p.heightCm,
          weightKg: p.weightKg,
          barcode: prep.barcode,
        },
      });

      if (p.shipmentItemIds.length > 0 && typeof tx.shipmentItem?.updateMany === 'function') {
        await tx.shipmentItem.updateMany({
          where: { shipmentId, id: { in: p.shipmentItemIds } },
          data: { packageId: created.id },
        });
      }

      totalDeadWeight += p.weightKg;
      totalVolumetricWeight += (p.lengthCm * p.widthCm * p.heightCm) / 5000;

      createdPackages.push({
        ...created,
        barcodeGenerated: prep.barcodeGenerated,
      });
    }

    if (!hasExplicitItemAssignments && priorItems.length > 0 && typeof tx.shipmentItem?.updateMany === 'function') {
      const itemIdsByTargetIdx = new Map();
      for (const item of priorItems) {
        if (!item.packageId) continue;
        const oldIdx = priorPkgIndexById.has(item.packageId) ? priorPkgIndexById.get(item.packageId) : 0;
        const targetIdx = Math.min(oldIdx, createdPackages.length - 1);
        if (!itemIdsByTargetIdx.has(targetIdx)) itemIdsByTargetIdx.set(targetIdx, []);
        itemIdsByTargetIdx.get(targetIdx).push(item.id);
      }
      for (const [targetIdx, ids] of itemIdsByTargetIdx.entries()) {
        await tx.shipmentItem.updateMany({
          where: { shipmentId, id: { in: ids } },
          data: { packageId: createdPackages[targetIdx].id },
        });
      }
    }

    const roundedDead = Math.round(totalDeadWeight * 1000) / 1000;
    const roundedVol = Math.round(totalVolumetricWeight * 1000) / 1000;
    const billableWeight = Math.round(Math.max(roundedDead, roundedVol) * 1000) / 1000;

    const updatedShipment = await tx.logisticsShipment.update({
      where: { id: shipmentId },
      data: {
        totalPackages: createdPackages.length,
        deadWeightKg: roundedDead,
        volumetricWeightKg: roundedVol,
        billableWeightKg: billableWeight,
      },
      include: {
        packages: {
          include: {
            items: { include: { product: { select: { id: true, title: true, sku: true } } } },
          },
        },
        items: {
          include: { product: { select: { id: true, title: true, sku: true } } },
        },
        warehouse: true,
        partner: true,
      },
    });

    const pkgSummary = normalized
      .map((p, idx) => `Box ${idx + 1} (${p.boxType}, ${p.weightKg}kg, ${p.lengthCm}x${p.widthCm}x${p.heightCm}cm)`)
      .join(', ');

    await tx.shipmentTrackingEvent.create({
      data: {
        shipmentId,
        status: shipment.status,
        eventName: 'SHIPMENT_SPLIT_PACKAGES',
        location: shipment.warehouse?.city || 'Origin Hub',
        description: `Shipment split into ${createdPackages.length} packages (Billable: ${billableWeight}kg): ${pkgSummary}`,
        source: 'ADMIN_MANUAL',
      },
    });

    return {
      shipment: updatedShipment,
      packages: updatedShipment.packages || createdPackages,
    };
  });
}
