import prisma from '../../config/prisma.js';

const VALID_VEHICLE_TYPES = new Set(['TWO_WHEELER', 'THREE_WHEELER', 'MINI_TRUCK', 'HEAVY_VAN']);
const VALID_FUEL_TYPES = new Set(['ELECTRIC', 'PETROL', 'DIESEL', 'CNG']);
const VALID_VEHICLE_STATUSES = new Set(['AVAILABLE', 'ON_TRIP', 'MAINTENANCE', 'INACTIVE']);
const VALID_EXPENSE_TYPES = new Set(['FORWARD_FREIGHT', 'REVERSE_FREIGHT', 'COD_FEE', 'RTO_SURCHARGE']);
const VALID_RECON_STATUSES = new Set(['PENDING', 'MATCHED', 'DISCREPANCY', 'SETTLED']);

function parseOptionalDate(val, fieldName = 'invoiceDate') {
  if (val === undefined || val === null || val === '') return null;
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) {
    throw Object.assign(new Error(`Invalid ${fieldName}.`), { statusCode: 400 });
  }
  return d;
}

function parsePositiveFloat(val, fieldName, fallback = undefined) {
  if (val === undefined || val === null || val === '') {
    if (fallback !== undefined) return fallback;
    throw Object.assign(new Error(`${fieldName} is required and must be greater than 0.`), { statusCode: 400 });
  }
  if (typeof val === 'boolean') {
    throw Object.assign(new Error(`${fieldName} must be a positive number.`), { statusCode: 400 });
  }
  const num = Number(val);
  if (!Number.isFinite(num) || num <= 0) {
    throw Object.assign(new Error(`${fieldName} must be greater than 0.`), { statusCode: 400 });
  }
  return Math.round(num * 100) / 100;
}

function parseNonNegativeFloat(val, fieldName, fallback = undefined) {
  if (val === undefined || val === null || val === '') {
    if (fallback !== undefined) return fallback;
    throw Object.assign(new Error(`${fieldName} is required and must be a non-negative number.`), { statusCode: 400 });
  }
  if (typeof val === 'boolean') {
    throw Object.assign(new Error(`${fieldName} must be a non-negative number.`), { statusCode: 400 });
  }
  const num = Number(val);
  if (!Number.isFinite(num) || num < 0) {
    throw Object.assign(new Error(`${fieldName} must be a non-negative number.`), { statusCode: 400 });
  }
  return Math.round(num * 100) / 100;
}

/**
 * Neutralizes CSV spreadsheet formula injection (leading =, +, -, @, tab, CR)
 * and escapes RFC-4180 quotes cleanly.
 */
export function sanitizeCsvCell(value) {
  if (value === null || value === undefined) return '""';
  if (typeof value === 'number') {
    return Number.isFinite(value) ? `"${value}"` : '""';
  }
  let str = String(value);
  if (/^[\t\r\n ]*[=+\-@]|^[\t\r\n]/.test(str)) {
    str = `'${str}`;
  }
  return `"${str.replace(/"/g, '""')}"`;
}

function formatExpenseRecord(row) {
  if (!row) return null;
  const estimated = Number(row.estimatedAmount ?? row.shipment?.estimatedShippingCost ?? 0);
  const actual = row.actualBilledAmount !== null && row.actualBilledAmount !== undefined
    ? Number(row.actualBilledAmount)
    : null;
  const variance = actual === null
    ? null
    : row.varianceAmount !== null && row.varianceAmount !== undefined
      ? Number(row.varianceAmount)
      : Math.round((actual - estimated) * 100) / 100;

  return {
    ...row,
    estimatedCost: estimated,
    actualCost: actual,
    variance,
    reconciled: row.reconciliationStatus === 'SETTLED',
  };
}

// ============================================================================
// FLEET VEHICLES CRUD
// ============================================================================

export const listFleetVehicles = async (req, res) => {
  try {
    const { warehouseId, status, vehicleType, search } = req.query;
    const where = {};
    if (warehouseId && warehouseId !== 'ALL') where.assignedWarehouseId = String(warehouseId).trim();
    if (status && status !== 'ALL') where.status = String(status).trim().toUpperCase();
    if (vehicleType && vehicleType !== 'ALL') where.vehicleType = String(vehicleType).trim().toUpperCase();
    if (search && String(search).trim()) {
      const q = String(search).trim();
      where.OR = [
        { vehicleNumber: { contains: q, mode: 'insensitive' } },
        { vehicleType: { contains: q, mode: 'insensitive' } },
        { fuelType: { contains: q, mode: 'insensitive' } },
      ];
    }

    const vehicles = await prisma.logisticsFleetVehicle.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      include: {
        assignedWarehouse: { select: { id: true, warehouseCode: true, name: true, city: true } },
        assignedRider: {
          include: {
            profile: { select: { id: true, fullName: true, phone: true } },
          },
        },
      },
    });

    return res.status(200).json({
      success: true,
      count: vehicles.length,
      data: vehicles,
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

export const createFleetVehicle = async (req, res) => {
  try {
    const body = req.body || {};
    const rawNumber = body.vehicleNumber ?? body.registrationNumber ?? '';
    const vehicleNumber = String(rawNumber).trim().toUpperCase();
    if (!vehicleNumber) {
      return res.status(400).json({ success: false, message: 'vehicleNumber is required.' });
    }

    const capacityWeightKg = parsePositiveFloat(
      body.capacityWeightKg ?? body.capacityKg,
      'capacityWeightKg'
    );
    const capacityVolumeCbm = parsePositiveFloat(body.capacityVolumeCbm, 'capacityVolumeCbm', 0.5);

    const rawType = body.vehicleType !== undefined && body.vehicleType !== ''
      ? String(body.vehicleType).trim().toUpperCase()
      : 'TWO_WHEELER';
    if (!VALID_VEHICLE_TYPES.has(rawType)) {
      return res.status(400).json({ success: false, message: 'Invalid vehicleType.' });
    }
    const vehicleType = rawType;

    const rawFuel = body.fuelType !== undefined && body.fuelType !== ''
      ? String(body.fuelType).trim().toUpperCase()
      : 'ELECTRIC';
    if (!VALID_FUEL_TYPES.has(rawFuel)) {
      return res.status(400).json({ success: false, message: 'Invalid fuelType.' });
    }
    const fuelType = rawFuel;

    const rawStatus = String(body.status || 'AVAILABLE').trim().toUpperCase();
    const status = VALID_VEHICLE_STATUSES.has(rawStatus) ? rawStatus : 'AVAILABLE';

    const existing = await prisma.logisticsFleetVehicle.findFirst({
      where: { vehicleNumber: { equals: vehicleNumber, mode: 'insensitive' } },
    });
    if (existing) {
      return res.status(409).json({
        success: false,
        message: `Vehicle with registration "${vehicleNumber}" already exists.`,
      });
    }

    const assignedWarehouseId = body.assignedWarehouseId ? String(body.assignedWarehouseId).trim() : null;
    if (assignedWarehouseId) {
      const wh = await prisma.logisticsWarehouse.findUnique({ where: { id: assignedWarehouseId } });
      if (!wh || wh.isDeleted) {
        return res.status(404).json({ success: false, message: 'Assigned warehouse not found.' });
      }
    }

    const assignedRiderId = body.assignedRiderId ? String(body.assignedRiderId).trim() : null;
    if (assignedRiderId) {
      const rider = await prisma.logisticsRider.findUnique({ where: { id: assignedRiderId } });
      if (!rider) {
        return res.status(404).json({ success: false, message: 'Assigned rider not found.' });
      }
    }

    const created = await prisma.logisticsFleetVehicle.create({
      data: {
        vehicleNumber,
        vehicleType,
        capacityWeightKg,
        capacityVolumeCbm,
        fuelType,
        assignedWarehouseId,
        assignedRiderId,
        status,
      },
      include: {
        assignedWarehouse: { select: { id: true, warehouseCode: true, name: true, city: true } },
        assignedRider: {
          include: {
            profile: { select: { id: true, fullName: true, phone: true } },
          },
        },
      },
    });

    return res.status(201).json({
      success: true,
      message: `Vehicle ${created.vehicleNumber} registered cleanly.`,
      data: created,
    });
  } catch (error) {
    if (error?.code === 'P2002') {
      return res.status(409).json({
        success: false,
        message: 'A vehicle with this registration number already exists.',
      });
    }
    return res.status(error.statusCode || 400).json({ success: false, message: error.message });
  }
};

export const updateFleetVehicle = async (req, res) => {
  try {
    const { id } = req.params;
    const body = req.body || {};

    const existing = await prisma.logisticsFleetVehicle.findUnique({ where: { id } });
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Fleet vehicle not found.' });
    }

    const updateData = {};

    if (body.vehicleNumber !== undefined || body.registrationNumber !== undefined) {
      const cleanNum = String(body.vehicleNumber ?? body.registrationNumber).trim().toUpperCase();
      if (!cleanNum) {
        return res.status(400).json({ success: false, message: 'vehicleNumber cannot be empty.' });
      }
      if (cleanNum !== existing.vehicleNumber) {
        const dup = await prisma.logisticsFleetVehicle.findFirst({
          where: { vehicleNumber: { equals: cleanNum, mode: 'insensitive' } },
        });
        if (dup && dup.id !== id) {
          return res.status(409).json({
            success: false,
            message: `Vehicle registration "${cleanNum}" is already in use.`,
          });
        }
      }
      updateData.vehicleNumber = cleanNum;
    }

    if (body.capacityWeightKg !== undefined || body.capacityKg !== undefined) {
      updateData.capacityWeightKg = parsePositiveFloat(
        body.capacityWeightKg ?? body.capacityKg,
        'capacityWeightKg'
      );
    }

    if (body.capacityVolumeCbm !== undefined) {
      updateData.capacityVolumeCbm = parsePositiveFloat(body.capacityVolumeCbm, 'capacityVolumeCbm');
    }

    if (body.vehicleType !== undefined) {
      const vt = String(body.vehicleType).trim().toUpperCase();
      if (!VALID_VEHICLE_TYPES.has(vt)) {
        return res.status(400).json({ success: false, message: 'Invalid vehicleType.' });
      }
      updateData.vehicleType = vt;
    }

    if (body.fuelType !== undefined) {
      const ft = String(body.fuelType).trim().toUpperCase();
      if (!VALID_FUEL_TYPES.has(ft)) {
        return res.status(400).json({ success: false, message: 'Invalid fuelType.' });
      }
      updateData.fuelType = ft;
    }

    if (body.status !== undefined) {
      const st = String(body.status).trim().toUpperCase();
      if (!VALID_VEHICLE_STATUSES.has(st)) {
        return res.status(400).json({ success: false, message: 'Invalid vehicle status.' });
      }
      updateData.status = st;
    }

    if (body.assignedWarehouseId !== undefined) {
      const whId = body.assignedWarehouseId ? String(body.assignedWarehouseId).trim() : null;
      if (whId) {
        const wh = await prisma.logisticsWarehouse.findUnique({ where: { id: whId } });
        if (!wh || wh.isDeleted) {
          return res.status(404).json({ success: false, message: 'Assigned warehouse not found.' });
        }
      }
      updateData.assignedWarehouseId = whId;
    }

    if (body.assignedRiderId !== undefined) {
      const riderId = body.assignedRiderId ? String(body.assignedRiderId).trim() : null;
      if (riderId) {
        const rider = await prisma.logisticsRider.findUnique({ where: { id: riderId } });
        if (!rider) {
          return res.status(404).json({ success: false, message: 'Assigned rider not found.' });
        }
      }
      updateData.assignedRiderId = riderId;
    }

    const updated = await prisma.logisticsFleetVehicle.update({
      where: { id },
      data: updateData,
      include: {
        assignedWarehouse: { select: { id: true, warehouseCode: true, name: true, city: true } },
        assignedRider: {
          include: {
            profile: { select: { id: true, fullName: true, phone: true } },
          },
        },
      },
    });

    return res.status(200).json({ success: true, message: 'Vehicle updated.', data: updated });
  } catch (error) {
    if (error?.code === 'P2002') {
      return res.status(409).json({
        success: false,
        message: 'A vehicle with this registration number already exists.',
      });
    }
    return res.status(error.statusCode || 400).json({ success: false, message: error.message });
  }
};

export const toggleFleetVehicleStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const existing = await prisma.logisticsFleetVehicle.findUnique({ where: { id } });
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Fleet vehicle not found.' });
    }

    const requested = req.body?.status ? String(req.body.status).trim().toUpperCase() : null;
    const nextStatus = requested || (existing.status === 'INACTIVE' ? 'AVAILABLE' : 'INACTIVE');
    if (!VALID_VEHICLE_STATUSES.has(nextStatus)) {
      return res.status(400).json({ success: false, message: 'Invalid vehicle status.' });
    }
    if (existing.status === 'ON_TRIP' && nextStatus !== 'AVAILABLE') {
      return res.status(400).json({
        success: false,
        message: 'Cannot deactivate or change a vehicle currently ON_TRIP. Mark it AVAILABLE after trip completion first.',
      });
    }

    const updated = await prisma.logisticsFleetVehicle.update({
      where: { id },
      data: { status: nextStatus },
      include: {
        assignedWarehouse: { select: { id: true, warehouseCode: true, name: true, city: true } },
        assignedRider: {
          include: {
            profile: { select: { id: true, fullName: true, phone: true } },
          },
        },
      },
    });

    return res.status(200).json({
      success: true,
      message: `Vehicle ${updated.vehicleNumber} status set to ${nextStatus}.`,
      data: updated,
    });
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message });
  }
};

export const deleteFleetVehicle = async (req, res) => {
  try {
    const { id } = req.params;
    const existing = await prisma.logisticsFleetVehicle.findUnique({ where: { id } });
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Fleet vehicle not found.' });
    }
    if (existing.status === 'ON_TRIP') {
      return res.status(400).json({
        success: false,
        message: 'Cannot delete a vehicle currently ON_TRIP. Mark it AVAILABLE or INACTIVE first.',
      });
    }

    await prisma.logisticsFleetVehicle.delete({ where: { id } });
    return res.status(200).json({
      success: true,
      message: `Vehicle ${existing.vehicleNumber} removed from fleet.`,
    });
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message });
  }
};

// ============================================================================
// FREIGHT EXPENSE RECONCILIATION & CSV EXPORT
// ============================================================================

async function queryFreightExpenses(query = {}) {
  const { reconciliationStatus, partnerId, shipmentId, manifestId, search } = query;
  const where = {};
  if (reconciliationStatus && reconciliationStatus !== 'ALL') {
    where.reconciliationStatus = String(reconciliationStatus).trim().toUpperCase();
  }
  if (partnerId && partnerId !== 'ALL') where.partnerId = String(partnerId).trim();
  if (shipmentId) where.shipmentId = String(shipmentId).trim();
  if (manifestId) where.manifestId = String(manifestId).trim();
  if (search && String(search).trim()) {
    const q = String(search).trim();
    where.OR = [
      { invoiceNumber: { contains: q, mode: 'insensitive' } },
      { notes: { contains: q, mode: 'insensitive' } },
      { shipment: { shipmentNumber: { contains: q, mode: 'insensitive' } } },
      { shipment: { awbNumber: { contains: q, mode: 'insensitive' } } },
    ];
  }

  const rows = await prisma.logisticsExpense.findMany({
    where,
    orderBy: { createdAt: 'desc' },
    include: {
      shipment: {
        select: {
          id: true,
          shipmentNumber: true,
          awbNumber: true,
          orderId: true,
          estimatedShippingCost: true,
          actualShippingCost: true,
          status: true,
        },
      },
      partner: { select: { id: true, name: true, partnerCode: true } },
      manifest: { select: { id: true, manifestNumber: true } },
    },
  });

  const data = rows.map(formatExpenseRecord);
  const summary = data.reduce(
    (acc, r) => {
      acc.totalEstimated = Math.round((acc.totalEstimated + Number(r.estimatedCost || 0)) * 100) / 100;
      if (r.actualCost !== null && r.actualCost !== undefined) {
        acc.totalActual = Math.round((acc.totalActual + Number(r.actualCost)) * 100) / 100;
      }
      acc.totalVariance = Math.round((acc.totalVariance + Number(r.variance || 0)) * 100) / 100;
      if (r.reconciliationStatus === 'DISCREPANCY') acc.discrepancyCount += 1;
      if (r.reconciliationStatus === 'SETTLED') acc.settledCount += 1;
      if (r.reconciliationStatus === 'MATCHED') acc.matchedCount += 1;
      return acc;
    },
    { totalEstimated: 0, totalActual: 0, totalVariance: 0, discrepancyCount: 0, settledCount: 0, matchedCount: 0 }
  );

  return { data, summary };
}

export const listFreightExpenses = async (req, res) => {
  try {
    const { data, summary } = await queryFreightExpenses(req.query);
    return res.status(200).json({
      success: true,
      count: data.length,
      summary,
      data,
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

export const upsertFreightExpense = async (req, res) => {
  try {
    const body = req.body || {};
    const shipmentId = body.shipmentId ? String(body.shipmentId).trim() : '';
    if (!shipmentId) {
      return res.status(400).json({ success: false, message: 'shipmentId is required to log a freight expense.' });
    }

    const shipment = await prisma.logisticsShipment.findUnique({ where: { id: shipmentId } });
    if (!shipment || shipment.isDeleted) {
      return res.status(404).json({ success: false, message: 'Referenced shipment not found.' });
    }

    const partnerId = body.partnerId ? String(body.partnerId).trim() : shipment.partnerId;
    if (!partnerId) {
      return res.status(400).json({
        success: false,
        message: 'partnerId is required (shipment has no assigned courier partner).',
      });
    }

    const manifestId = body.manifestId ? String(body.manifestId).trim() : null;
    if (manifestId) {
      const manifest = await prisma.dispatchManifest.findUnique({ where: { id: manifestId } });
      if (!manifest) {
        return res.status(404).json({ success: false, message: 'Referenced dispatch manifest not found.' });
      }
    }

    const rawType = String(body.expenseType || 'FORWARD_FREIGHT').trim().toUpperCase();
    const expenseType = VALID_EXPENSE_TYPES.has(rawType) ? rawType : 'FORWARD_FREIGHT';

    const estimatedAmount = parseNonNegativeFloat(
      body.estimatedAmount ?? body.estimatedCost,
      'estimatedAmount',
      Number(shipment.estimatedShippingCost || 0)
    );
    const actualBilledAmount = parseNonNegativeFloat(
      body.actualBilledAmount ?? body.actualCost ?? body.amount,
      'actualBilledAmount',
      null
    );
    const invoiceDate = parseOptionalDate(body.invoiceDate, 'invoiceDate');

    const varianceAmount =
      actualBilledAmount !== null
        ? Math.round((actualBilledAmount - estimatedAmount) * 100) / 100
        : null;

    let reconciliationStatus = 'PENDING';
    if (body.reconciled === true || String(body.reconciliationStatus || '').toUpperCase() === 'SETTLED') {
      reconciliationStatus = 'SETTLED';
    } else if (actualBilledAmount !== null) {
      reconciliationStatus = Math.abs(varianceAmount) > 0.01 ? 'DISCREPANCY' : 'MATCHED';
    }

    const expenseInclude = {
      shipment: {
        select: {
          id: true,
          shipmentNumber: true,
          awbNumber: true,
          orderId: true,
          estimatedShippingCost: true,
          actualShippingCost: true,
        },
      },
      partner: { select: { id: true, name: true, partnerCode: true } },
      manifest: { select: { id: true, manifestNumber: true } },
    };

    const existingExpense =
      typeof prisma.logisticsExpense?.findFirst === 'function'
        ? await prisma.logisticsExpense.findFirst({
            where: { shipmentId, expenseType },
          })
        : null;

    const expenseData = {
      shipmentId,
      partnerId,
      manifestId: body.manifestId !== undefined ? manifestId : (existingExpense?.manifestId ?? null),
      expenseType,
      estimatedAmount,
      actualBilledAmount,
      varianceAmount,
      invoiceNumber:
        body.invoiceNumber !== undefined
          ? (body.invoiceNumber ? String(body.invoiceNumber).trim() : null)
          : (existingExpense?.invoiceNumber ?? null),
      invoiceDate:
        body.invoiceDate !== undefined ? invoiceDate : (existingExpense?.invoiceDate ?? null),
      reconciliationStatus,
      notes:
        body.notes !== undefined
          ? (body.notes ? String(body.notes).trim() : null)
          : (existingExpense?.notes ?? null),
    };

    const saved = existingExpense
      ? await prisma.logisticsExpense.update({
          where: { id: existingExpense.id },
          data: expenseData,
          include: expenseInclude,
        })
      : await prisma.logisticsExpense.create({
          data: expenseData,
          include: expenseInclude,
        });

    if (expenseType === 'FORWARD_FREIGHT') {
      await prisma.logisticsShipment.update({
        where: { id: shipmentId },
        data: { actualShippingCost: actualBilledAmount },
      });
    }

    return res.status(existingExpense ? 200 : 201).json({
      success: true,
      message: existingExpense ? 'Freight expense updated.' : 'Freight expense logged successfully.',
      data: formatExpenseRecord(saved),
    });
  } catch (error) {
    return res.status(error.statusCode || 400).json({ success: false, message: error.message });
  }
};

export const reconcileFreightExpense = async (req, res) => {
  try {
    const { id } = req.params;
    const body = req.body || {};

    const existing = await prisma.logisticsExpense.findUnique({ where: { id } });
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Freight expense record not found.' });
    }

    const nextEstimated =
      body.estimatedAmount !== undefined || body.estimatedCost !== undefined
        ? parseNonNegativeFloat(body.estimatedAmount ?? body.estimatedCost, 'estimatedAmount')
        : Number(existing.estimatedAmount || 0);

    const hasActualUpdate =
      body.actualBilledAmount !== undefined || body.actualCost !== undefined || body.amount !== undefined;
    const nextActual = hasActualUpdate
      ? parseNonNegativeFloat(body.actualBilledAmount ?? body.actualCost ?? body.amount, 'actualBilledAmount', null)
      : existing.actualBilledAmount;

    const nextVariance =
      nextActual !== null && nextActual !== undefined
        ? Math.round((Number(nextActual) - nextEstimated) * 100) / 100
        : null;

    let nextStatus = existing.reconciliationStatus;
    if (body.reconciled === true) {
      nextStatus = 'SETTLED';
    } else if (body.reconciled === false) {
      nextStatus =
        nextActual === null || nextActual === undefined
          ? 'PENDING'
          : Math.abs(Number(nextVariance || 0)) > 0.01
            ? 'DISCREPANCY'
            : 'MATCHED';
    } else if (body.reconciliationStatus !== undefined) {
      const requestedStatus = String(body.reconciliationStatus).trim().toUpperCase();
      if (!VALID_RECON_STATUSES.has(requestedStatus)) {
        return res.status(400).json({ success: false, message: 'Invalid reconciliationStatus.' });
      }
      nextStatus = requestedStatus;
    } else if (hasActualUpdate) {
      nextStatus =
        nextActual === null || nextActual === undefined
          ? 'PENDING'
          : Math.abs(Number(nextVariance || 0)) > 0.01
            ? 'DISCREPANCY'
            : 'MATCHED';
    }

    const parsedInvoiceDate =
      body.invoiceDate !== undefined ? parseOptionalDate(body.invoiceDate, 'invoiceDate') : undefined;

    const updated = await prisma.logisticsExpense.update({
      where: { id },
      data: {
        estimatedAmount: nextEstimated,
        actualBilledAmount: nextActual,
        varianceAmount: nextVariance,
        reconciliationStatus: nextStatus,
        ...(body.invoiceNumber !== undefined
          ? { invoiceNumber: body.invoiceNumber ? String(body.invoiceNumber).trim() : null }
          : {}),
        ...(body.invoiceDate !== undefined ? { invoiceDate: parsedInvoiceDate } : {}),
        ...(body.notes !== undefined ? { notes: body.notes ? String(body.notes).trim() : null } : {}),
      },
      include: {
        shipment: {
          select: {
            id: true,
            shipmentNumber: true,
            awbNumber: true,
            orderId: true,
            estimatedShippingCost: true,
            actualShippingCost: true,
          },
        },
        partner: { select: { id: true, name: true, partnerCode: true } },
        manifest: { select: { id: true, manifestNumber: true } },
      },
    });

    if (existing.expenseType === 'FORWARD_FREIGHT' && (hasActualUpdate || nextActual !== undefined)) {
      await prisma.logisticsShipment.update({
        where: { id: existing.shipmentId },
        data: { actualShippingCost: nextActual !== null && nextActual !== undefined ? Number(nextActual) : null },
      });
    }

    return res.status(200).json({
      success: true,
      message: `Expense ${updated.reconciliationStatus === 'SETTLED' ? 'reconciled & settled' : 'updated'}.`,
      data: formatExpenseRecord(updated),
    });
  } catch (error) {
    return res.status(error.statusCode || 400).json({ success: false, message: error.message });
  }
};

export const exportFreightExpensesCsv = async (req, res) => {
  try {
    const { data } = await queryFreightExpenses(req.query);
    const headers = [
      'Expense ID',
      'Shipment Number',
      'AWB Number',
      'Courier Partner',
      'Manifest Number',
      'Expense Type',
      'Estimated Cost (INR)',
      'Actual Billed Cost (INR)',
      'Variance (INR)',
      'Reconciliation Status',
      'Reconciled',
      'Invoice Number',
      'Notes',
    ];

    const rows = data.map((item) =>
      [
        item.id,
        item.shipment?.shipmentNumber || item.shipmentId,
        item.shipment?.awbNumber || '',
        item.partner?.name || item.partnerId || '',
        item.manifest?.manifestNumber || '',
        item.expenseType,
        item.estimatedCost,
        item.actualCost ?? '',
        item.variance,
        item.reconciliationStatus,
        item.reconciled ? 'YES' : 'NO',
        item.invoiceNumber || '',
        item.notes || '',
      ]
        .map(sanitizeCsvCell)
        .join(',')
    );

    const csv = '\uFEFF' + [headers.map(sanitizeCsvCell).join(','), ...rows].join('\r\n');

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="freight_reconciliation.csv"');
    return res.status(200).send(csv);
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};
