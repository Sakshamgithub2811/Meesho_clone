import prisma from './src/config/prisma.js';
import {
  determineShippingZone,
  calculateShippingRates,
  checkPincodeServiceability,
} from './src/services/logistics/rateEngine.service.js';
import {
  logDeliveryAttempt,
  resolveNdrException,
  submitProofOfDelivery,
} from './src/services/logistics/ndr.service.js';
import { ShipmentService } from './src/services/logistics/shipment.service.js';

async function runPart4Tests() {
  console.log('====================================================');
  console.log('🧪 RUNNING PART 4: RATE ENGINE & NDR DESK TESTS');
  console.log('====================================================\n');

  let tempOrderId = null;
  let tempShipmentId = null;

  try {
    // 1. Zonal Determination
    console.log('Test 1: Zonal Classification...');
    const zA = determineShippingZone('110020', '110001'); // Same 3 digits
    const zB = determineShippingZone('110020', '118001'); // Same 2 digits
    const zC = determineShippingZone('110020', '400001'); // Metro-to-Metro
    const zD = determineShippingZone('110020', '302001'); // Rest of India
    const zE = determineShippingZone('110020', '781001'); // Special NE

    if (zA !== 'ZONE_A' || zB !== 'ZONE_B' || zC !== 'ZONE_C' || zD !== 'ZONE_D' || zE !== 'ZONE_E') {
      throw new Error(`Unexpected zone classification: ${zA}, ${zB}, ${zC}, ${zD}, ${zE}`);
    }
    console.log(`  ✔ All 5 zones resolved accurately (${zA}, ${zB}, ${zC}, ${zD}, ${zE}).\n`);

    // 2. Multi-Courier Rate Calculation
    console.log('Test 2: Multi-Courier Rate Quotes (1.2kg volumetric COD)...');
    const quotes = await calculateShippingRates({
      originPincode: '110020',
      destPincode: '400001',
      weightKg: 0.6,
      dimensionsCm: { length: 30, width: 20, height: 10 }, // 1.2kg volumetric
      paymentMethod: 'COD',
      orderAmount: 1499,
    });

    if (!quotes.allQuotes || quotes.allQuotes.length < 2) {
      throw new Error('Expected at least 2 active courier quotes for Metro-to-Metro.');
    }
    console.log(`  ✔ Billable Weight: ${quotes.billableWeightKg}kg (Dead: ${quotes.deadWeightKg}kg, Vol: ${quotes.volumetricWeightKg}kg)`);
    console.log(`  ✔ Quotes returned: ${quotes.allQuotes.length}`);
    console.log(`  ✔ Cheapest: ${quotes.cheapest.partnerName} @ ₹${quotes.cheapest.totalCost} (${quotes.cheapest.expectedSlaDays}d)`);
    console.log(`  ✔ Fastest:  ${quotes.fastest.partnerName} @ ₹${quotes.fastest.totalCost} (${quotes.fastest.expectedSlaDays}d)\n`);

    // 3. PIN Serviceability
    console.log('Test 3: PIN Serviceability Check...');
    const pinKnown = await checkPincodeServiceability('110001');
    const pinFallback = await checkPincodeServiceability('226001'); // Lucknow
    if (!pinKnown.serviceable || !pinKnown.inDirectory || !pinFallback.serviceable || pinFallback.inDirectory) {
      throw new Error('PIN code serviceability behavior mismatch.');
    }
    console.log(`  ✔ 110001 (Directory): Serviceable=${pinKnown.serviceable}, City=${pinKnown.city}, COD=${pinKnown.codAvailable}`);
    console.log(`  ✔ 226001 (Fallback):  Serviceable=${pinFallback.serviceable}, Zone=${pinFallback.zone}\n`);

    // 4. NDR Lifecycle + Auto-RTO + POD Simulation on Temp Shipment
    console.log('Test 4: NDR Exception Lifecycle & Auto-RTO after 3 Attempts...');
    const warehouse = await prisma.logisticsWarehouse.findFirst();
    const partner = await prisma.logisticsPartner.findFirst({ where: { partnerCode: 'DELHIVERY' } });
    const someUser = await prisma.profile.findFirst();
    const someProduct = await prisma.product.findFirst();

    const tempOrder = await prisma.order.create({
      data: {
        userId: someUser.id,
        totalAmount: 999,
        paymentMethod: 'COD',
        paymentStatus: 'PENDING',
        orderStatus: 'CONFIRMED',
        shippingAddress: {
          fullName: 'Part4 Test Buyer',
          phone: '9876543210',
          addressLine1: '12 MG Road',
          city: 'Mumbai',
          state: 'Maharashtra',
          pincode: '400001',
        },
        items: {
          create: [{ productId: someProduct.id, quantity: 1, price: 999 }],
        },
      },
    });
    tempOrderId = tempOrder.id;

    const shipment = await ShipmentService.createShipment({
      orderId: tempOrder.id,
      warehouseId: warehouse.id,
      partnerId: partner.id,
      shippingMode: 'SURFACE',
    });
    tempShipmentId = shipment.id;
    console.log(`  ✔ Created Shipment ${shipment.shipmentNumber} (Dynamic Estimated Cost: ₹${shipment.estimatedShippingCost})`);

    // Move READY_FOR_DISPATCH -> PICKED_UP -> IN_TRANSIT -> OUT_FOR_DELIVERY
    await ShipmentService.updateStatus({ shipmentId: shipment.id, targetStatus: 'PICKED_UP' });
    await ShipmentService.updateStatus({ shipmentId: shipment.id, targetStatus: 'IN_TRANSIT' });
    await ShipmentService.updateStatus({ shipmentId: shipment.id, targetStatus: 'OUT_FOR_DELIVERY' });

    // Attempt 1 failed
    const a1 = await logDeliveryAttempt({
      shipmentId: shipment.id,
      reasonCode: 'CUSTOMER_UNAVAILABLE',
      driverRemarks: 'Phone switched off',
    });
    if (a1.attemptNumber !== 1 || a1.shipment.status !== 'DELIVERY_ATTEMPTED') {
      throw new Error('Attempt 1 state mismatch.');
    }
    console.log('  ✔ NDR Attempt #1 logged -> DELIVERY_ATTEMPTED');

    // Resolve NDR -> Re-attempt
    const res1 = await resolveNdrException({
      shipmentId: shipment.id,
      attemptId: a1.attempt.id,
      customerAction: 'RESCHEDULE_ACCEPTED',
      rescheduledDate: new Date(Date.now() + 86400000).toISOString(),
    });
    if (res1.nextStatus !== 'OUT_FOR_DELIVERY') {
      throw new Error('Expected re-attempt to move shipment back to OUT_FOR_DELIVERY');
    }
    console.log('  ✔ NDR Resolved (Rescheduled) -> OUT_FOR_DELIVERY');

    // Attempt 2 & Attempt 3 -> Auto RTO
    await logDeliveryAttempt({ shipmentId: shipment.id, reasonCode: 'DOOR_LOCKED' });
    const a3 = await logDeliveryAttempt({ shipmentId: shipment.id, reasonCode: 'CUSTOMER_REFUSED' });
    if (!a3.autoRtoTriggered || a3.shipment.status !== 'RTO_INITIATED') {
      throw new Error('Expected Attempt #3 to auto-trigger RTO_INITIATED');
    }
    console.log('  ✔ Attempt #3 exceeded limit -> Automatically transitioned to RTO_INITIATED!\n');

    // Test 5: Proof of Delivery on a fresh transition
    console.log('Test 5: Proof of Delivery & COD Sync...');
    const tempOrder2 = await prisma.order.create({
      data: {
        userId: someUser.id,
        totalAmount: 499,
        paymentMethod: 'COD',
        paymentStatus: 'PENDING',
        orderStatus: 'CONFIRMED',
        shippingAddress: { fullName: 'POD Buyer', city: 'Delhi', state: 'Delhi', pincode: '110001' },
        items: { create: [{ productId: someProduct.id, quantity: 1, price: 499 }] },
      },
    });
    const ship2 = await ShipmentService.createShipment({
      orderId: tempOrder2.id,
      warehouseId: warehouse.id,
      partnerId: partner.id,
    });
    await ShipmentService.updateStatus({ shipmentId: ship2.id, targetStatus: 'PICKED_UP' });
    await ShipmentService.updateStatus({ shipmentId: ship2.id, targetStatus: 'IN_TRANSIT' });
    await ShipmentService.updateStatus({ shipmentId: ship2.id, targetStatus: 'OUT_FOR_DELIVERY' });

    const podRes = await submitProofOfDelivery({
      shipmentId: ship2.id,
      receiverName: 'POD Buyer',
      receiverRelation: 'SELF',
      otpVerified: true,
    });
    const syncedOrder2 = await prisma.order.findUnique({ where: { id: tempOrder2.id } });
    if (podRes.shipment.status !== 'DELIVERED' || syncedOrder2.orderStatus !== 'DELIVERED' || syncedOrder2.paymentStatus !== 'PAID') {
      throw new Error('POD did not sync DELIVERED + PAID back to parent COD order!');
    }
    console.log('  ✔ POD recorded -> Shipment DELIVERED & Parent COD Order marked DELIVERED + PAID.\n');

    // Cleanup temporary test data
    await prisma.logisticsExpense.deleteMany({ where: { shipmentId: { in: [tempShipmentId, ship2.id] } } });
    await prisma.logisticsShipment.deleteMany({ where: { id: { in: [tempShipmentId, ship2.id] } } });
    await prisma.orderItem.deleteMany({ where: { orderId: { in: [tempOrderId, tempOrder2.id] } } });
    await prisma.order.deleteMany({ where: { id: { in: [tempOrderId, tempOrder2.id] } } });
    // Also remove any leftover test orders from prior failed cleanup
    const orphanShipments = await prisma.logisticsShipment.findMany({
      where: {
        OR: [
          { shippingAddressSnapshot: { path: ['fullName'], equals: 'Part4 Test Buyer' } },
          { shippingAddressSnapshot: { path: ['fullName'], equals: 'POD Buyer' } },
        ],
      },
      select: { id: true },
    });
    const orphanIds = orphanShipments.map((s) => s.id);
    if (orphanIds.length > 0) {
      await prisma.logisticsExpense.deleteMany({ where: { shipmentId: { in: orphanIds } } });
      await prisma.logisticsShipment.deleteMany({ where: { id: { in: orphanIds } } });
    }
    await prisma.orderItem.deleteMany({
      where: {
        OR: [
          { order: { shippingAddress: { path: ['fullName'], equals: 'Part4 Test Buyer' } } },
          { order: { shippingAddress: { path: ['fullName'], equals: 'POD Buyer' } } },
        ],
      },
    });
    await prisma.order.deleteMany({
      where: {
        OR: [
          { shippingAddress: { path: ['fullName'], equals: 'Part4 Test Buyer' } },
          { shippingAddress: { path: ['fullName'], equals: 'POD Buyer' } },
        ],
      },
    });
    console.log('✔ Temporary test records cleaned up.\n');

    console.log('====================================================');
    console.log('🎉 ALL PART 4 TESTS PASSED SUCCESSFULLY! (100% HEALTHY)');
    console.log('====================================================');
    await prisma.$disconnect();
    process.exit(0);
  } catch (err) {
    console.error('\n❌ PART 4 TEST FAILED:', err);
    await prisma.$disconnect();
    process.exit(1);
  }
}

runPart4Tests();
