import prisma from './src/config/prisma.js';
import { verifyFirebaseAuth } from './src/middlewares/firebaseAuth.middleware.js';
import { calculateShippingRates, checkPincodeServiceability } from './src/services/logistics/rateEngine.service.js';
import { ShipmentService } from './src/services/logistics/shipment.service.js';
import { generateShippingLabelPdf } from './src/services/logistics/labelGenerator.service.js';
import { generateDispatchManifestPdf } from './src/services/logistics/manifestGenerator.service.js';
import { logDeliveryAttempt, resolveNdrException, submitProofOfDelivery } from './src/services/logistics/ndr.service.js';
import { getLogisticsDashboard } from './src/controllers/logistics/operations.controller.js';

async function runEndToEndVerification() {
  console.log('====================================================');
  console.log('🚀 PART 6: END-TO-END LOGISTICS VERIFICATION SUITE');
  console.log('====================================================\n');

  let e2eOrderId = null;
  let e2eShipmentId = null;
  let e2eManifestId = null;
  let e2ePickupId = null;

  try {
    // 1. Firebase Auth Guard Check (Zero Custom JWT Bypass)
    console.log('Step 1: Verifying strict Firebase Auth rejection for unauthenticated callers...');
    let authRejectedStatus = null;
    await verifyFirebaseAuth(
      { headers: {} },
      {
        status(code) { authRejectedStatus = code; return this; },
        json() { return this; },
      },
      () => { throw new Error('SECURITY VIOLATION: Middleware allowed unauthenticated request!'); }
    );
    if (authRejectedStatus !== 401) {
      throw new Error(`Expected 401 from Firebase Auth middleware, got ${authRejectedStatus}`);
    }
    console.log('  ✔ Firebase Auth strictly blocked missing token with HTTP 401.\n');

    // 2. Multi-Carrier Rate Engine & PIN Check
    console.log('Step 2: Rate Engine & PIN Code Serviceability...');
    const warehouse = await prisma.logisticsWarehouse.findFirst({ where: { warehouseCode: 'WH-DELHI-01' } })
      || await prisma.logisticsWarehouse.findFirst();
    const pinCheck = await checkPincodeServiceability('400001');
    const rateCheck = await calculateShippingRates({
      originPincode: warehouse.pincode,
      destPincode: '400001',
      weightKg: 1.0,
      paymentMethod: 'COD',
      orderAmount: 1850,
    });
    if (!pinCheck.serviceable || !rateCheck.cheapest || !rateCheck.fastest) {
      throw new Error('Rate Engine or PIN Check failed to produce carrier recommendation.');
    }
    console.log(`  ✔ PIN 400001 (${pinCheck.city}): COD=${pinCheck.codAvailable}, Cheapest=${rateCheck.cheapest.partnerName} (₹${rateCheck.cheapest.totalCost})\n`);

    // 3. Real Order -> Dynamic Shipment + Expense + Tracking
    console.log('Step 3: Order Creation -> Shipment Allocation -> Dynamic Rate...');
    const buyer = await prisma.profile.findFirst({ where: { role: 'CUSTOMER' } }) || await prisma.profile.findFirst();
    const product = await prisma.product.findFirst();

    const order = await prisma.order.create({
      data: {
        userId: buyer.id,
        totalAmount: 1850,
        paymentMethod: 'COD',
        paymentStatus: 'PENDING',
        orderStatus: 'CONFIRMED',
        shippingAddress: {
          fullName: 'E2E Logistics Customer',
          phone: '9876501234',
          addressLine1: '404 Nariman Point',
          city: 'Mumbai',
          state: 'Maharashtra',
          pincode: '400001',
        },
        items: { create: [{ productId: product.id, quantity: 1, price: 1850 }] },
      },
    });
    e2eOrderId = order.id;

    const shipment = await ShipmentService.createShipment({
      orderId: order.id,
      warehouseId: warehouse.id,
      partnerId: rateCheck.cheapest.partnerId,
      shippingMode: 'SURFACE',
      packages: [{ boxType: 'MEDIUM_BOX', lengthCm: 25, widthCm: 20, heightCm: 10, weightKg: 1.0 }],
    });
    e2eShipmentId = shipment.id;
    console.log(`  ✔ Shipment ${shipment.shipmentNumber} created | AWB: ${shipment.awbNumber} | Est. Freight: ₹${shipment.estimatedShippingCost}\n`);

    // 4. Document Engine (4x6 Label + A4 Manifest + Pickup)
    console.log('Step 4: Generating 4x6 Label PDF & A4 Manifest PDF...');
    const fullShipment = await prisma.logisticsShipment.findUnique({
      where: { id: shipment.id },
      include: { warehouse: true, partner: true, items: true, order: { include: { user: true } } },
    });
    const labelPdf = await generateShippingLabelPdf(fullShipment);
    if (!labelPdf || labelPdf.toString('utf8', 0, 4) !== '%PDF') {
      throw new Error('E2E Thermal Label PDF generation failed.');
    }

    const manifest = await prisma.dispatchManifest.create({
      data: {
        manifestNumber: `MNF-E2E-${Date.now()}`,
        warehouseId: warehouse.id,
        partnerId: rateCheck.cheapest.partnerId,
        totalShipments: 1,
        totalWeightKg: shipment.billableWeightKg,
        handoverPersonName: 'E2E Hub Supervisor',
        status: 'GENERATED',
      },
      include: { warehouse: true, partner: true },
    });
    e2eManifestId = manifest.id;

    const manifestPdf = await generateDispatchManifestPdf(manifest, [fullShipment]);
    if (!manifestPdf || manifestPdf.toString('utf8', 0, 4) !== '%PDF') {
      throw new Error('E2E Dispatch Manifest PDF generation failed.');
    }

    const pickup = await prisma.pickupRequest.create({
      data: {
        pickupRequestNumber: `PKP-E2E-${Date.now()}`,
        warehouseId: warehouse.id,
        partnerId: rateCheck.cheapest.partnerId,
        scheduledDate: new Date(),
        pickupSlot: '14:00 - 18:00',
        expectedPackageCount: 1,
        status: 'COMPLETED',
        actualPickedCount: 1,
      },
    });
    e2ePickupId = pickup.id;
    console.log(`  ✔ Generated Label (${labelPdf.length}B), Manifest ${manifest.manifestNumber} (${manifestPdf.length}B), & Pickup.\n`);

    // 5. Full State Lifecycle + NDR Attempt + Recovery + POD Delivery
    console.log('Step 5: Running Full Tracking Lifecycle -> NDR -> Re-attempt -> POD Delivered...');
    await ShipmentService.updateStatus({ shipmentId: shipment.id, targetStatus: 'PICKED_UP', location: warehouse.city });
    await ShipmentService.updateStatus({ shipmentId: shipment.id, targetStatus: 'IN_TRANSIT', location: 'Mumbai Hub' });
    await ShipmentService.updateStatus({ shipmentId: shipment.id, targetStatus: 'OUT_FOR_DELIVERY', location: 'South Mumbai Hub' });

    const ndr = await logDeliveryAttempt({ shipmentId: shipment.id, reasonCode: 'CUSTOMER_UNAVAILABLE' });
    await resolveNdrException({
      shipmentId: shipment.id,
      attemptId: ndr.attempt.id,
      customerAction: 'RESCHEDULE_ACCEPTED',
      rescheduledDate: new Date().toISOString(),
    });

    await submitProofOfDelivery({
      shipmentId: shipment.id,
      receiverName: 'E2E Logistics Customer',
      receiverRelation: 'SELF',
      otpVerified: true,
    });

    const syncedOrder = await prisma.order.findUnique({ where: { id: order.id } });
    if (syncedOrder.orderStatus !== 'DELIVERED' || syncedOrder.paymentStatus !== 'PAID') {
      throw new Error(`Parent Order sync mismatch: status=${syncedOrder.orderStatus}, payment=${syncedOrder.paymentStatus}`);
    }
    console.log('  ✔ Complete lifecycle passed! Parent Order automatically synced to DELIVERED & COD PAID.\n');

    // 6. Dashboard Controller Check
    console.log('Step 6: Verifying Logistics Dashboard Aggregation API...');
    let dashPayload = null;
    await getLogisticsDashboard(
      {},
      {
        status() { return this; },
        json(body) { dashPayload = body; return this; },
      }
    );
    if (!dashPayload?.success || typeof dashPayload.data?.kpis?.totalShipments !== 'number') {
      throw new Error('Dashboard controller returned invalid shape');
    }
    console.log(`  ✔ Dashboard KPIs verified: ${dashPayload.data.kpis.totalShipments} shipments, ${dashPayload.data.kpis.activePartners} active couriers.\n`);

    // 7. Clean up E2E synthetic records + Final DB Health Check
    console.log('Step 7: Cleaning E2E synthetic test data & checking zero-regression DB state...');
    await prisma.pickupRequest.delete({ where: { id: e2ePickupId } });
    await prisma.dispatchManifest.delete({ where: { id: e2eManifestId } });
    await prisma.logisticsExpense.deleteMany({ where: { shipmentId: e2eShipmentId } });
    await prisma.logisticsShipment.delete({ where: { id: e2eShipmentId } });
    await prisma.orderItem.deleteMany({ where: { orderId: e2eOrderId } });
    await prisma.order.delete({ where: { id: e2eOrderId } });

    const [products, orders, warehouses, partners, rateCards] = await Promise.all([
      prisma.product.count(),
      prisma.order.count(),
      prisma.logisticsWarehouse.count(),
      prisma.logisticsPartner.count(),
      prisma.logisticsRateCard.count(),
    ]);

    console.log(`  ✔ Products: ${products} | Orders: ${orders} | Warehouses: ${warehouses} | Partners: ${partners} | RateCards: ${rateCards}`);
    console.log('\n====================================================');
    console.log('🎉 ALL PART 6 END-TO-END VERIFICATION CHECKS PASSED!');
    console.log('====================================================');
    await prisma.$disconnect();
    process.exit(0);
  } catch (err) {
    console.error('\n❌ E2E VERIFICATION FAILED:', err);
    await prisma.$disconnect();
    process.exit(1);
  }
}

runEndToEndVerification();
