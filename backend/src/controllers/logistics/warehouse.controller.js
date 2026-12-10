import prisma from '../../config/prisma.js';
import {
  WarehouseOpsError,
  listWarehouseStock,
  upsertWarehouseBin,
  reserveWarehouseStock,
  releaseWarehouseStock,
  adjustWarehouseStock,
} from '../../services/logistics/warehouseOps.service.js';

export const getWarehouses = async (req, res) => {
  try {
    const warehouses = await prisma.logisticsWarehouse.findMany({
      where: { isDeleted: false },
      orderBy: { createdAt: 'asc' },
      include: {
        _count: {
          select: { shipments: true, fleetVehicles: true },
        },
      },
    });

    return res.status(200).json({ success: true, count: warehouses.length, data: warehouses });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

export const createWarehouse = async (req, res) => {
  try {
    const { warehouseCode, name, type, contactPerson, phone, email, addressLine1, city, state, pincode, maxDailyCapacity } = req.body;

    if (!warehouseCode || !name || !phone || !addressLine1 || !city || !state || !pincode) {
      return res.status(400).json({ success: false, message: 'All essential address fields are required.' });
    }

    const warehouse = await prisma.logisticsWarehouse.create({
      data: {
        warehouseCode: warehouseCode.trim().toUpperCase(),
        name,
        type: type || 'REGIONAL_DEPOT',
        contactPerson,
        phone,
        email,
        addressLine1,
        city,
        state,
        pincode,
        maxDailyCapacity: parseInt(maxDailyCapacity, 10) || 5000,
      },
    });

    return res.status(201).json({ success: true, message: 'Warehouse created successfully!', data: warehouse });
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message });
  }
};

export const getWarehouseStock = async (req, res) => {
  try {
    const warehouseId = req.params.warehouseId || req.query.warehouseId;
    const { productId, sku, search } = req.query;
    const { rows, summary } = await listWarehouseStock({ warehouseId, productId, sku, search });
    return res.status(200).json({
      success: true,
      count: rows.length,
      summary,
      data: rows,
    });
  } catch (error) {
    const code = error instanceof WarehouseOpsError ? error.statusCode : 500;
    return res.status(code).json({ success: false, message: error.message });
  }
};

export const upsertWarehouseStockBin = async (req, res) => {
  try {
    const warehouseId = req.params.warehouseId || req.body?.warehouseId;
    const stock = await upsertWarehouseBin({ ...req.body, warehouseId });
    return res.status(201).json({
      success: true,
      message: `Bin ${stock.bin} allocated for ${stock.product?.title || stock.productId}.`,
      data: stock,
    });
  } catch (error) {
    const code = error instanceof WarehouseOpsError ? error.statusCode : 400;
    return res.status(code).json({ success: false, message: error.message });
  }
};

export const reserveWarehouseStockController = async (req, res) => {
  try {
    const stock = await reserveWarehouseStock(req.body);
    return res.status(200).json({
      success: true,
      message: 'Warehouse bin stock reserved atomically.',
      data: stock,
    });
  } catch (error) {
    const code = error instanceof WarehouseOpsError ? error.statusCode : 400;
    return res.status(code).json({ success: false, message: error.message });
  }
};

export const releaseWarehouseStockController = async (req, res) => {
  try {
    const stock = await releaseWarehouseStock(req.body);
    return res.status(200).json({
      success: true,
      message: 'Reserved warehouse bin stock released.',
      data: stock,
    });
  } catch (error) {
    const code = error instanceof WarehouseOpsError ? error.statusCode : 400;
    return res.status(code).json({ success: false, message: error.message });
  }
};

export const adjustWarehouseStockController = async (req, res) => {
  try {
    const stockId = req.params.id || req.body?.stockId;
    const stock = await adjustWarehouseStock({ ...req.body, stockId });
    return res.status(200).json({
      success: true,
      message: 'Warehouse bin stock adjusted.',
      data: stock,
    });
  } catch (error) {
    const code = error instanceof WarehouseOpsError ? error.statusCode : 400;
    return res.status(code).json({ success: false, message: error.message });
  }
};
