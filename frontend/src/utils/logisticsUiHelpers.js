/**
 * Shared pure validation, payload building, and calculation helpers
 * for Admin Logistics Control Tower and Buyer Checkout Shipping Quote UI.
 */

export function buildShippingQuotePayload({
  address,
  productSubtotal = 0,
  cartItems = [],
  selectedPayment = 'cod',
} = {}) {
  const rawPincode = String(address?.pincode || address?.pin || '')
    .replace(/\D/g, '')
    .slice(0, 6);
  const totalQty = Array.isArray(cartItems)
    ? cartItems.reduce((sum, item) => sum + Math.max(1, Number(item?.quantity || 1)), 0)
    : 1;

  return {
    destinationPincode: rawPincode,
    subtotal: Math.max(0, Math.round(Number(productSubtotal || 0) * 100) / 100),
    weightKg: Math.max(0.5, Math.round(totalQty * 0.5 * 1000) / 1000),
    paymentMethod: String(selectedPayment || 'cod').toLowerCase() === 'cod' ? 'COD' : 'PREPAID',
  };
}

export function normalizeQuoteResponse(res) {
  const data = res?.data || res;
  const rawFee = Number(data?.shippingFee);
  if (!data || !Number.isFinite(rawFee) || rawFee < 0) {
    return {
      shippingFee: 0,
      isFreeShipping: true,
      freeShippingThreshold: 0,
      source: 'FALLBACK',
      zone: null,
      zoneLabel: null,
      expectedSlaDays: null,
      estimatedDeliveryDate: null,
    };
  }
  const fee = Math.round(rawFee * 100) / 100;
  return {
    shippingFee: fee,
    isFreeShipping: fee === 0 || Boolean(data.isFreeShipping),
    freeShippingThreshold: Number(data.freeShippingThreshold || 0),
    source: data.source || 'SERVER_QUOTE',
    zone: data.zone || null,
    zoneLabel: data.zoneLabel || null,
    expectedSlaDays: data.expectedSlaDays || null,
    estimatedDeliveryDate: data.estimatedDeliveryDate || null,
    partnerName: data.partnerName || null,
  };
}

export function computeCheckoutTotals({
  basePrice = 0,
  catalogSubtotal,
  couponDiscount = 0,
  shippingFee = 0,
} = {}) {
  const cleanBase = Math.max(0, Number(basePrice) || 0);
  const discountCap =
    catalogSubtotal !== undefined && catalogSubtotal !== null
      ? Math.max(0, Number(catalogSubtotal) || 0)
      : cleanBase;
  const appliedDiscount = Math.min(discountCap, Math.max(0, Number(couponDiscount) || 0));
  const cleanShipping = Math.max(0, Number(shippingFee) || 0);
  const finalAmount = Math.max(
    0,
    Math.round((Math.max(0, cleanBase - appliedDiscount) + cleanShipping) * 100) / 100
  );

  return {
    basePrice: Math.round(cleanBase * 100) / 100,
    couponDiscount: Math.round(appliedDiscount * 100) / 100,
    shippingFee: Math.round(cleanShipping * 100) / 100,
    finalAmount,
  };
}

export function formatShippingLabel(shippingFee = 0) {
  const fee = Number(shippingFee || 0);
  if (!Number.isFinite(fee) || fee <= 0) return 'FREE';
  const rounded = Math.round(fee * 100) / 100;
  return `₹${rounded}`;
}

export function buildWarehouseBinPayload({
  warehouseId,
  productId,
  sku,
  zone = 'Zone-A',
  aisle = 'Aisle-01',
  rack = 'Rack-01',
  bin = 'Bin-01',
  availableStock = 0,
  reservedStock,
  damagedStock,
} = {}) {
  const cleanWh = String(warehouseId || '').trim();
  if (!cleanWh) {
    throw new Error('Please select a target warehouse.');
  }

  const cleanProductId = String(productId || '').trim();
  const cleanSku = String(sku || '').trim();
  if (!cleanProductId && !cleanSku) {
    throw new Error('Please enter a SKU or select a product.');
  }

  const parseCount = (val, label) => {
    const n = Number(val === '' || val === undefined || val === null ? 0 : val);
    if (!Number.isInteger(n) || n < 0) {
      throw new Error(`${label} must be a non-negative integer.`);
    }
    return n;
  };

  return {
    warehouseId: cleanWh,
    ...(cleanProductId ? { productId: cleanProductId } : {}),
    ...(cleanSku ? { sku: cleanSku } : {}),
    zone: String(zone || 'Zone-A').trim() || 'Zone-A',
    aisle: String(aisle || 'Aisle-01').trim() || 'Aisle-01',
    rack: String(rack || 'Rack-01').trim() || 'Rack-01',
    bin: String(bin || 'Bin-01').trim() || 'Bin-01',
    availableStock: parseCount(availableStock, 'Available stock'),
    ...(reservedStock !== undefined && reservedStock !== null && reservedStock !== ''
      ? { reservedStock: parseCount(reservedStock, 'Reserved stock') }
      : {}),
    ...(damagedStock !== undefined && damagedStock !== null && damagedStock !== ''
      ? { damagedStock: parseCount(damagedStock, 'Damaged stock') }
      : {}),
  };
}

export function buildAdjustStockPayload({
  mode = 'ACTION',
  action = 'RESTOCK',
  quantity = 1,
  deltaAvailable = 0,
  deltaDamaged = 0,
} = {}) {
  if (mode === 'DELTA') {
    const dAvail = Number(deltaAvailable === '' ? 0 : deltaAvailable);
    const dDmg = Number(deltaDamaged === '' ? 0 : deltaDamaged);
    if (!Number.isInteger(dAvail) || !Number.isInteger(dDmg)) {
      throw new Error('Delta values must be whole integers.');
    }
    if (dAvail === 0 && dDmg === 0) {
      throw new Error('Enter a non-zero delta adjustment.');
    }
    return { deltaAvailable: dAvail, deltaDamaged: dDmg };
  }

  const qty = Number(quantity);
  if (!Number.isInteger(qty) || qty <= 0) {
    throw new Error('Quantity must be a positive integer.');
  }

  return {
    action: String(action || 'RESTOCK').trim().toUpperCase(),
    quantity: qty,
  };
}

export function buildFleetVehiclePayload({
  vehicleNumber,
  vehicleType = 'TWO_WHEELER',
  capacityWeightKg = 50,
  capacityVolumeCbm = 0.5,
  fuelType = 'ELECTRIC',
  assignedWarehouseId = '',
  assignedRiderId = '',
  status = 'AVAILABLE',
} = {}) {
  const cleanNum = String(vehicleNumber || '').trim().toUpperCase();
  if (!cleanNum) {
    throw new Error('Vehicle registration number is required.');
  }

  const weight = Number(capacityWeightKg);
  if (!Number.isFinite(weight) || weight <= 0) {
    throw new Error('Capacity weight (kg) must be greater than 0.');
  }

  const vol = Number(capacityVolumeCbm === '' || capacityVolumeCbm === undefined ? 0.5 : capacityVolumeCbm);
  if (!Number.isFinite(vol) || vol <= 0) {
    throw new Error('Capacity volume (CBM) must be greater than 0.');
  }

  return {
    vehicleNumber: cleanNum,
    vehicleType: String(vehicleType || 'TWO_WHEELER').trim().toUpperCase(),
    capacityWeightKg: Math.round(weight * 100) / 100,
    capacityVolumeCbm: Math.round(vol * 100) / 100,
    fuelType: String(fuelType || 'ELECTRIC').trim().toUpperCase(),
    assignedWarehouseId: assignedWarehouseId ? String(assignedWarehouseId).trim() : null,
    assignedRiderId: assignedRiderId ? String(assignedRiderId).trim() : null,
    status: String(status || 'AVAILABLE').trim().toUpperCase(),
  };
}

export function computeSplitWeights(packages = []) {
  let totalDead = 0;
  let totalVol = 0;

  for (const pkg of packages) {
    const w = Math.max(0, Number(pkg?.weightKg) || 0);
    const l = Math.max(0, Number(pkg?.lengthCm) || 0);
    const wi = Math.max(0, Number(pkg?.widthCm) || 0);
    const h = Math.max(0, Number(pkg?.heightCm) || 0);
    totalDead += w;
    totalVol += (l * wi * h) / 5000;
  }

  const totalDeadWeightKg = Math.round(totalDead * 1000) / 1000;
  const totalVolumetricWeightKg = Math.round(totalVol * 1000) / 1000;
  const billableWeightKg = Math.round(Math.max(totalDeadWeightKg, totalVolumetricWeightKg) * 1000) / 1000;

  return {
    totalDeadWeightKg,
    totalVolumetricWeightKg,
    billableWeightKg,
  };
}

export function validateSplitPackages(packages = []) {
  if (!Array.isArray(packages) || packages.length === 0) {
    throw new Error('At least one package definition is required.');
  }
  if (packages.length > 50) {
    throw new Error('Cannot split a shipment into more than 50 packages.');
  }

  return packages.map((pkg, idx) => {
    const weightKg = Number(pkg?.weightKg);
    const lengthCm = Number(pkg?.lengthCm);
    const widthCm = Number(pkg?.widthCm);
    const heightCm = Number(pkg?.heightCm);

    if (!Number.isFinite(weightKg) || weightKg <= 0) {
      throw new Error(`Box ${idx + 1}: weight (kg) must be greater than 0.`);
    }
    if (!Number.isFinite(lengthCm) || lengthCm <= 0 || !Number.isFinite(widthCm) || widthCm <= 0 || !Number.isFinite(heightCm) || heightCm <= 0) {
      throw new Error(`Box ${idx + 1}: length, width, and height (cm) must be greater than 0.`);
    }

    return {
      boxType: String(pkg?.boxType || 'MEDIUM_BOX').trim().toUpperCase(),
      weightKg: Math.round(weightKg * 1000) / 1000,
      lengthCm: Math.round(lengthCm * 100) / 100,
      widthCm: Math.round(widthCm * 100) / 100,
      heightCm: Math.round(heightCm * 100) / 100,
      ...(typeof pkg?.contents === 'string' && pkg.contents.trim()
        ? { contents: pkg.contents.trim() }
        : {}),
      shipmentItemIds: Array.isArray(pkg?.shipmentItemIds) ? pkg.shipmentItemIds.filter(Boolean) : [],
    };
  });
}

export function getExpenseVarianceInfo({ estimatedCost = 0, actualCost = null } = {}) {
  const est = Number(estimatedCost || 0);
  if (actualCost === null || actualCost === undefined || actualCost === '') {
    return {
      estimatedCost: est,
      actualCost: null,
      variance: 0,
      tone: 'PENDING',
      label: 'Pending Invoice',
    };
  }
  const act = Number(actualCost);
  const variance = Math.round((act - est) * 100) / 100;
  if (variance > 0.01) {
    return {
      estimatedCost: est,
      actualCost: act,
      variance,
      tone: 'DISCREPANCY_HIGH',
      label: `+₹${variance}`,
    };
  }
  if (variance < -0.01) {
    return {
      estimatedCost: est,
      actualCost: act,
      variance,
      tone: 'SAVING',
      label: `-₹${Math.abs(variance)}`,
    };
  }
  return {
    estimatedCost: est,
    actualCost: act,
    variance: 0,
    tone: 'MATCHED',
    label: '₹0 Matched',
  };
}

export function buildFreightExpensePayload({
  shipmentId,
  partnerId = '',
  manifestId = '',
  expenseType = 'FORWARD_FREIGHT',
  estimatedAmount,
  actualBilledAmount,
  invoiceNumber = '',
  notes = '',
} = {}) {
  const cleanShipmentId = String(shipmentId || '').trim();
  if (!cleanShipmentId) {
    throw new Error('Please select a shipment for this freight expense.');
  }

  const parseNonNeg = (v, label) => {
    if (v === '' || v === undefined || v === null) return null;
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) {
      throw new Error(`${label} must be a non-negative amount.`);
    }
    return Math.round(n * 100) / 100;
  };

  const est = parseNonNeg(estimatedAmount, 'Estimated cost');
  const act = parseNonNeg(actualBilledAmount, 'Actual billed cost');

  return {
    shipmentId: cleanShipmentId,
    ...(partnerId ? { partnerId: String(partnerId).trim() } : {}),
    manifestId: manifestId ? String(manifestId).trim() : null,
    expenseType: String(expenseType || 'FORWARD_FREIGHT').trim().toUpperCase(),
    ...(est !== null ? { estimatedAmount: est } : {}),
    ...(act !== null ? { actualBilledAmount: act } : {}),
    invoiceNumber: invoiceNumber ? String(invoiceNumber).trim() : null,
    notes: notes ? String(notes).trim() : null,
  };
}
