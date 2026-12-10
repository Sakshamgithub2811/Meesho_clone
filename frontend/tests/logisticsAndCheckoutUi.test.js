import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FRONTEND_DIR = path.resolve(__dirname, '..');

test('logisticsUiHelpers module exists and exports required pure functions', async () => {
  const helperPath = path.join(FRONTEND_DIR, 'src/utils/logisticsUiHelpers.js');
  assert.equal(fs.existsSync(helperPath), true, 'src/utils/logisticsUiHelpers.js must exist');

  const mod = await import('../src/utils/logisticsUiHelpers.js');
  for (const fnName of [
    'buildShippingQuotePayload',
    'computeCheckoutTotals',
    'formatShippingLabel',
    'normalizeQuoteResponse',
    'buildWarehouseBinPayload',
    'buildAdjustStockPayload',
    'buildFleetVehiclePayload',
    'computeSplitWeights',
    'validateSplitPackages',
    'getExpenseVarianceInfo',
    'buildFreightExpensePayload',
  ]) {
    assert.equal(typeof mod[fnName], 'function', `Expected export ${fnName}`);
  }
});

test('checkout shipping quote helpers compute payload, totals, labels & fallback safely', async () => {
  const {
    buildShippingQuotePayload,
    computeCheckoutTotals,
    formatShippingLabel,
    normalizeQuoteResponse,
  } = await import('../src/utils/logisticsUiHelpers.js');

  const payloadCod = buildShippingQuotePayload({
    address: { pincode: '400001' },
    productSubtotal: 349,
    cartItems: [{ quantity: 2 }, { quantity: 1 }],
    selectedPayment: 'cod',
  });
  assert.deepEqual(payloadCod, {
    destinationPincode: '400001',
    subtotal: 349,
    weightKg: 1.5,
    paymentMethod: 'COD',
  });

  const payloadOnline = buildShippingQuotePayload({
    address: { pin: '110020' },
    productSubtotal: 199,
    cartItems: [{ quantity: 1 }],
    selectedPayment: 'online',
  });
  assert.deepEqual(payloadOnline, {
    destinationPincode: '110020',
    subtotal: 199,
    weightKg: 0.5,
    paymentMethod: 'PREPAID',
  });

  const totals = computeCheckoutTotals({
    basePrice: 349,
    couponDiscount: 50,
    shippingFee: 65,
  });
  assert.equal(totals.shippingFee, 65);
  assert.equal(totals.finalAmount, 364);

  const clampedTotals = computeCheckoutTotals({
    basePrice: 100,
    catalogSubtotal: 100,
    couponDiscount: 150,
    shippingFee: 40,
  });
  assert.equal(clampedTotals.finalAmount, 40, '100% coupon must still charge shippingFee');

  const resellerTotals = computeCheckoutTotals({
    basePrice: 150,
    catalogSubtotal: 100,
    couponDiscount: 100,
    shippingFee: 65,
  });
  assert.equal(resellerTotals.finalAmount, 115, 'Coupon caps at catalogSubtotal while preserving resellerMargin and shippingFee');

  assert.equal(formatShippingLabel(0), 'FREE');
  assert.equal(formatShippingLabel(65), '₹65');
  assert.equal(formatShippingLabel(49.5), '₹49.5');

  const normalizedOk = normalizeQuoteResponse({
    success: true,
    data: {
      shippingFee: 79,
      isFreeShipping: false,
      zone: 'ZONE_C',
      expectedSlaDays: 3,
      freeShippingThreshold: 499,
    },
  });
  assert.equal(normalizedOk.shippingFee, 79);
  assert.equal(normalizedOk.isFreeShipping, false);
  assert.equal(normalizedOk.expectedSlaDays, 3);

  const fallback = normalizeQuoteResponse(null);
  assert.equal(fallback.shippingFee, 0);
  assert.equal(fallback.isFreeShipping, true);
  assert.equal(fallback.source, 'FALLBACK');
});

test('warehouse bin & stock adjustment payload builders validate inputs and catch errors', async () => {
  const { buildWarehouseBinPayload, buildAdjustStockPayload } = await import(
    '../src/utils/logisticsUiHelpers.js'
  );

  assert.throws(
    () => buildWarehouseBinPayload({ warehouseId: '', sku: 'SKU-1', availableStock: 10 }),
    /warehouse/i
  );
  assert.throws(
    () => buildWarehouseBinPayload({ warehouseId: 'wh-1', sku: '', productId: '' }),
    /SKU|product/i
  );

  const binPayload = buildWarehouseBinPayload({
    warehouseId: 'wh-1',
    sku: ' sku-kurti-01 ',
    zone: 'Zone-B',
    aisle: 'Aisle-04',
    rack: 'Rack-02',
    bin: 'Bin-09',
    availableStock: '25',
  });
  assert.deepEqual(binPayload, {
    warehouseId: 'wh-1',
    sku: 'sku-kurti-01',
    zone: 'Zone-B',
    aisle: 'Aisle-04',
    rack: 'Rack-02',
    bin: 'Bin-09',
    availableStock: 25,
  });

  const actionPayload = buildAdjustStockPayload({ mode: 'ACTION', action: 'RESTOCK', quantity: '5' });
  assert.deepEqual(actionPayload, { action: 'RESTOCK', quantity: 5 });

  const deltaPayload = buildAdjustStockPayload({
    mode: 'DELTA',
    deltaAvailable: '-3',
    deltaDamaged: '1',
  });
  assert.deepEqual(deltaPayload, { deltaAvailable: -3, deltaDamaged: 1 });

  assert.throws(
    () => buildAdjustStockPayload({ mode: 'ACTION', action: 'RESTOCK', quantity: 0 }),
    /positive integer/i
  );
});

test('fleet vehicle, multi-package split & freight expense helpers enforce domain rules', async () => {
  const {
    buildFleetVehiclePayload,
    computeSplitWeights,
    validateSplitPackages,
    getExpenseVarianceInfo,
    buildFreightExpensePayload,
  } = await import('../src/utils/logisticsUiHelpers.js');

  assert.throws(
    () => buildFleetVehiclePayload({ vehicleNumber: '', capacityWeightKg: 50 }),
    /registration|vehicle/i
  );
  const vehicle = buildFleetVehiclePayload({
    vehicleNumber: ' dl-01-ab-9988 ',
    vehicleType: 'MINI_TRUCK',
    capacityWeightKg: '500',
    capacityVolumeCbm: '2.5',
    fuelType: 'DIESEL',
    assignedWarehouseId: 'wh-1',
    assignedRiderId: '',
    status: 'AVAILABLE',
  });
  assert.equal(vehicle.vehicleNumber, 'DL-01-AB-9988');
  assert.equal(vehicle.capacityWeightKg, 500);
  assert.equal(vehicle.assignedRiderId, null);

  const weights = computeSplitWeights([
    { weightKg: 1.2, lengthCm: 30, widthCm: 20, heightCm: 10 }, // vol = 1.2
    { weightKg: 0.8, lengthCm: 40, widthCm: 25, heightCm: 20 }, // vol = 4.0
  ]);
  assert.equal(weights.totalDeadWeightKg, 2);
  assert.equal(weights.totalVolumetricWeightKg, 5.2);
  assert.equal(weights.billableWeightKg, 5.2);

  assert.throws(() => validateSplitPackages([]), /at least one package/i);
  assert.throws(
    () => validateSplitPackages([{ weightKg: 0, lengthCm: 20, widthCm: 15, heightCm: 10 }]),
    /weight/i
  );
  const validated = validateSplitPackages([
    { boxType: 'LARGE_CARTON', weightKg: '1.5', lengthCm: '30', widthCm: '20', heightCm: '15', contents: '2x Kurtis' },
  ]);
  assert.equal(validated[0].weightKg, 1.5);
  assert.equal(validated[0].contents, '2x Kurtis');

  const over = getExpenseVarianceInfo({ estimatedCost: 100, actualCost: 135 });
  assert.equal(over.variance, 35);
  assert.equal(over.tone, 'DISCREPANCY_HIGH');

  const under = getExpenseVarianceInfo({ estimatedCost: 100, actualCost: 85 });
  assert.equal(under.variance, -15);
  assert.equal(under.tone, 'SAVING');

  const matched = getExpenseVarianceInfo({ estimatedCost: 100, actualCost: 100 });
  assert.equal(matched.variance, 0);
  assert.equal(matched.tone, 'MATCHED');

  assert.throws(() => buildFreightExpensePayload({ shipmentId: '' }), /shipment/i);
  const expPayload = buildFreightExpensePayload({
    shipmentId: 'shp-1',
    partnerId: 'pt-1',
    manifestId: '',
    expenseType: 'FORWARD_FREIGHT',
    estimatedAmount: '85',
    actualBilledAmount: '110',
    invoiceNumber: 'INV-44',
    notes: 'Fuel surcharge',
  });
  assert.equal(expPayload.shipmentId, 'shp-1');
  assert.equal(expPayload.manifestId, null);
  assert.equal(expPayload.actualBilledAmount, 110);
});

test('UI components wire server shipping quote, AdminLogisticsManagement tabs & multi-package split cleanly', () => {
  const checkoutSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/pages/customer & Reseller/checkout_payment.jsx'),
    'utf8'
  );
  assert.ok(
    checkoutSrc.includes('/logistics/public/shipping-quote'),
    'checkout_payment.jsx must query /logistics/public/shipping-quote'
  );
  assert.ok(
    checkoutSrc.includes('getCheckoutAuthHeaders'),
    'checkout_payment.jsx must use getCheckoutAuthHeaders'
  );
  assert.ok(
    checkoutSrc.includes('shippingQuoteLoading') && checkoutSrc.includes('Updating shipping...'),
    'checkout_payment.jsx must disable submit while shippingQuoteLoading is true'
  );
  assert.ok(
    checkoutSrc.includes('validateCoupon(codeToTest, productSubtotal)'),
    'checkout_payment.jsx must validate coupon strictly against productSubtotal (catalogSubtotal)'
  );

  const splitModalSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/components/admin/logistics/SplitPackagesModal.jsx'),
    'utf8'
  );
  assert.ok(
    splitModalSrc.includes('shipmentItemIds'),
    'SplitPackagesModal.jsx must wire shipmentItemIds assignment'
  );

  const adminLogisticsSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/components/admin/logistics/AdminLogisticsManagement.jsx'),
    'utf8'
  );
  assert.ok(adminLogisticsSrc.includes('WarehouseStockTab'), 'Must wire WarehouseStockTab');
  assert.ok(adminLogisticsSrc.includes('FleetVehiclesTab'), 'Must wire FleetVehiclesTab');
  assert.ok(adminLogisticsSrc.includes('FreightReconciliationTab'), 'Must wire FreightReconciliationTab');
  assert.ok(adminLogisticsSrc.includes('exportFreightExpensesCsv'), 'Must wire Overview CSV export');

  const shipmentsTabSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/components/admin/logistics/ShipmentsTab.jsx'),
    'utf8'
  );
  assert.ok(shipmentsTabSrc.includes('SplitPackagesModal'), 'ShipmentsTab must wire SplitPackagesModal');
  assert.ok(shipmentsTabSrc.includes('Split Packages'), 'ShipmentsTab must render Split Packages action');
});
