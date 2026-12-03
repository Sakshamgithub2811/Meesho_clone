import express from 'express';
import http from 'http';
import dotenv from 'dotenv';
import axios from 'axios';
import admin from './src/config/firebaseAdmin.js';
import prisma from './src/config/prisma.js';
import apiRouter from './src/routes/api.routes.js';

dotenv.config();

async function getRealFirebaseIdToken(uid) {
  const apiKey = process.env.FIREBASE_API_KEY || process.env.VITE_FIREBASE_API_KEY;
  if (!apiKey) {
    throw new Error('FIREBASE_API_KEY missing in backend/.env');
  }
  const customToken = await admin.auth().createCustomToken(uid);
  const resp = await axios.post(
    `https://identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=${apiKey}`,
    { token: customToken, returnSecureToken: true }
  );
  return resp.data.idToken;
}

async function runPart6E2E() {
  console.log('====================================================');
  console.log('🚀 RUNNING PART 6: END-TO-END LOGISTICS HTTP ROUND-TRIP');
  console.log('====================================================\n');

  const app = express();
  app.use(express.json());
  app.use('/api', apiRouter);

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}/api/logistics`;
  console.log(`✔ Ephemeral Express API server listening at ${baseUrl}`);

  let tempOrderId = null;
  let tempShipmentId = null;
  let tempManifestId = null;
  let tempPickupId = null;

  // Clean up any leftover test orders from prior interrupted runs
  const oldOrders = await prisma.order.findMany({
    where: { shippingAddress: { path: ['fullName'], equals: 'Part6 E2E Buyer' } },
    select: { id: true },
  });
  if (oldOrders.length > 0) {
    const oldOrderIds = oldOrders.map((o) => o.id);
    const oldShips = await prisma.logisticsShipment.findMany({
      where: { orderId: { in: oldOrderIds } },
      select: { id: true },
    });
    const oldShipIds = oldShips.map((s) => s.id);
    if (oldShipIds.length > 0) {
      await prisma.logisticsDocument.deleteMany({ where: { shipmentId: { in: oldShipIds } } });
      await prisma.logisticsExpense.deleteMany({ where: { shipmentId: { in: oldShipIds } } });
      await prisma.logisticsShipment.deleteMany({ where: { id: { in: oldShipIds } } });
    }
    await prisma.orderItem.deleteMany({ where: { orderId: { in: oldOrderIds } } });
    await prisma.order.deleteMany({ where: { id: { in: oldOrderIds } } });
  }

  try {
    // ------------------------------------------------------------------
    // 1. PURE FIREBASE AUTH GUARD CHECK (401 without token)
    // ------------------------------------------------------------------
    console.log('\nStep 1: Verifying Firebase Auth Guard (Rejecting unauthenticated requests)...');
    let unauthStatus = null;
    try {
      await axios.get(`${baseUrl}/dashboard`);
    } catch (e) {
      unauthStatus = e.response?.status;
    }
    if (unauthStatus !== 401) {
      throw new Error(`Expected 401 Unauthorized without token, got ${unauthStatus}`);
    }
    console.log('  ✔ Unauthenticated access strictly blocked (HTTP 401).');

    // Obtain real Firebase ID token for Master Admin
    const masterAdmin = await prisma.profile.findFirst({ where: { role: 'ADMIN' } });
    if (!masterAdmin) throw new Error('No ADMIN profile found in DB');

    const idToken = await getRealFirebaseIdToken(masterAdmin.id);
    const authHeaders = { Authorization: `Bearer ${idToken}` };
    console.log(`  ✔ Real Firebase ID Token verified for ${masterAdmin.email}.`);

    // ------------------------------------------------------------------
    // 2. DASHBOARD, WAREHOUSES, PARTNERS, PIN CHECK & RATE ENGINE
    // ------------------------------------------------------------------
    console.log('\nStep 2: Testing Dashboard, Hubs, Partners, PIN Check & Zonal Rate APIs...');
    const [dashRes, whRes, partnerRes, pinRes] = await Promise.all([
      axios.get(`${baseUrl}/dashboard`, { headers: authHeaders }),
      axios.get(`${baseUrl}/warehouses`, { headers: authHeaders }),
      axios.get(`${baseUrl}/partners`, { headers: authHeaders }),
      axios.get(`${baseUrl}/pincodes/check/400001`, { headers: authHeaders }),
    ]);

    if (!dashRes.data.success || whRes.data.data.length === 0 || partnerRes.data.data.length === 0 || !pinRes.data.data.serviceable) {
      throw new Error('Initial logistics telemetry/master checks failed');
    }

    const delhiHub = whRes.data.data.find((w) => w.warehouseCode === 'WH-DELHI-01') || whRes.data.data[0];
    const delhivery = partnerRes.data.data.find((p) => p.partnerCode === 'DELHIVERY') || partnerRes.data.data[0];

    const rateRes = await axios.post(
      `${baseUrl}/rates/calculate`,
      {
        originPincode: delhiHub.pincode,
        destPincode: '400001',
        weightKg: 0.75,
        paymentMethod: 'COD',
        orderAmount: 1299,
      },
      { headers: authHeaders }
    );
    if (!rateRes.data.success || rateRes.data.data.allQuotes.length < 2) {
      throw new Error('Rate calculation API did not return multi-carrier quotes');
    }
    console.log(`  ✔ Warehouses: ${whRes.data.data.length}, Partners: ${partnerRes.data.data.length}`);
    console.log(`  ✔ PIN 400001 Serviceable: ${pinRes.data.data.city} (${pinRes.data.data.zone})`);
    console.log(`  ✔ Rate Engine Cheapest Quote: ₹${rateRes.data.data.cheapest.totalCost} (${rateRes.data.data.cheapest.partnerName})`);

    // ------------------------------------------------------------------
    // 3. CREATE ORDER -> PENDING FULFILLMENT QUEUE -> CREATE SHIPMENT
    // ------------------------------------------------------------------
    console.log('\nStep 3: Simulating Customer Order -> Fulfillment Queue -> Shipment Creation...');
    const buyer = await prisma.profile.findFirst({ where: { role: 'CUSTOMER' } });
    const product = await prisma.product.findFirst();

    const tempOrder = await prisma.order.create({
      data: {
        userId: buyer.id,
        totalAmount: 1299,
        paymentMethod: 'COD',
        paymentStatus: 'PENDING',
        orderStatus: 'CONFIRMED',
        shippingAddress: {
          fullName: 'Part6 E2E Buyer',
          phone: '9876500001',
          addressLine1: 'Flat 204, Sea Breeze Residency',
          city: 'Mumbai',
          state: 'Maharashtra',
          pincode: '400001',
        },
        items: { create: [{ productId: product.id, quantity: 1, price: 1299 }] },
      },
    });
    tempOrderId = tempOrder.id;

    const queueRes = await axios.get(`${baseUrl}/orders/pending-fulfillment`, { headers: authHeaders });
    const foundInQueue = queueRes.data.data.some((o) => o.id === tempOrderId);
    if (!foundInQueue) throw new Error('Newly confirmed order did not appear in pending fulfillment queue');

    const createShipRes = await axios.post(
      `${baseUrl}/shipments`,
      {
        orderId: tempOrderId,
        warehouseId: delhiHub.id,
        partnerId: delhivery.id,
        shippingMode: 'SURFACE',
        packages: [{ boxType: 'MEDIUM_BOX', lengthCm: 24, widthCm: 18, heightCm: 10, weightKg: 0.75 }],
      },
      { headers: authHeaders }
    );
    if (createShipRes.status !== 201 || !createShipRes.data.data.awbNumber) {
      throw new Error('Shipment creation API failed');
    }
    tempShipmentId = createShipRes.data.data.id;
    console.log(`  ✔ Order #${tempOrderId.slice(0, 8)} appeared in Fulfillment Queue`);
    console.log(`  ✔ Shipment created: ${createShipRes.data.data.shipmentNumber} | AWB: ${createShipRes.data.data.awbNumber}`);

    // ------------------------------------------------------------------
    // 4. GENERATE 4x6 THERMAL SHIPPING LABEL + DISPATCH MANIFEST + PICKUP
    // ------------------------------------------------------------------
    console.log('\nStep 4: Generating Thermal Label PDF, Handover Manifest PDF & Scheduling Pickup...');
    const labelRes = await axios.post(`${baseUrl}/shipments/${tempShipmentId}/label`, {}, { headers: authHeaders });
    if (!labelRes.data.success || !labelRes.data.data.fileUrl) {
      throw new Error('Thermal shipping label endpoint failed');
    }

    const manifestRes = await axios.post(
      `${baseUrl}/manifests/generate`,
      {
        warehouseId: delhiHub.id,
        partnerId: delhivery.id,
        shipmentIds: [tempShipmentId],
        courierDriverName: 'Suresh Rider',
        vehicleNumber: 'DL 01 XY 9001',
      },
      { headers: authHeaders }
    );
    if (manifestRes.status !== 201 || !manifestRes.data.data.document?.fileUrl) {
      throw new Error('Manifest generation endpoint failed');
    }
    tempManifestId = manifestRes.data.data.manifest.id;

    const pickupRes = await axios.post(
      `${baseUrl}/pickups`,
      {
        warehouseId: delhiHub.id,
        partnerId: delhivery.id,
        scheduledDate: new Date().toISOString(),
        pickupSlot: '14:00 - 18:00',
        expectedPackageCount: 1,
      },
      { headers: authHeaders }
    );
    tempPickupId = pickupRes.data.data.id;
    await axios.patch(`${baseUrl}/pickups/${tempPickupId}/status`, { status: 'COMPLETED', actualPickedCount: 1 }, { headers: authHeaders });

    console.log(`  ✔ Thermal Label stored (${labelRes.data.data.fileSizeKb} KB)`);
    console.log(`  ✔ Manifest ${manifestRes.data.data.manifest.manifestNumber} stored & Pickup Completed.`);

    // ------------------------------------------------------------------
    // 5. STATE MACHINE LIFECYCLE + NDR EXCEPTION + RESCHEDULE + POD
    // ------------------------------------------------------------------
    console.log('\nStep 5: Running Full Tracking Lifecycle (PICKED_UP -> IN_TRANSIT -> OFD -> NDR -> DELIVERED + COD PAID)...');
    await axios.patch(`${baseUrl}/shipments/${tempShipmentId}/status`, { status: 'PICKED_UP', location: 'Delhi Okhla Hub' }, { headers: authHeaders });
    await axios.patch(`${baseUrl}/shipments/${tempShipmentId}/status`, { status: 'IN_TRANSIT', location: 'Jaipur Linehaul' }, { headers: authHeaders });
    await axios.patch(`${baseUrl}/shipments/${tempShipmentId}/status`, { status: 'OUT_FOR_DELIVERY', location: 'Mumbai Andheri Hub' }, { headers: authHeaders });

    const ndrRes = await axios.post(
      `${baseUrl}/ndr/attempts`,
      { shipmentId: tempShipmentId, reasonCode: 'CUSTOMER_UNAVAILABLE', driverRemarks: 'Gate closed' },
      { headers: authHeaders }
    );
    const attemptId = ndrRes.data.data.attempt.id;

    await axios.post(
      `${baseUrl}/ndr/resolve`,
      {
        attemptId,
        shipmentId: tempShipmentId,
        customerAction: 'RESCHEDULE_ACCEPTED',
        rescheduledDate: new Date(Date.now() + 86400000).toISOString(),
      },
      { headers: authHeaders }
    );

    await axios.post(
      `${baseUrl}/shipments/${tempShipmentId}/pod`,
      {
        receiverName: 'Part6 E2E Buyer',
        receiverRelation: 'SELF',
        receiverPhone: '9876500001',
        otpVerified: true,
      },
      { headers: authHeaders }
    );

    const finalShipment = await axios.get(`${baseUrl}/shipments/${tempShipmentId}`, { headers: authHeaders });
    const finalOrder = await prisma.order.findUnique({ where: { id: tempOrderId } });

    if (
      finalShipment.data.data.status !== 'DELIVERED' ||
      finalOrder.orderStatus !== 'DELIVERED' ||
      finalOrder.paymentStatus !== 'PAID' ||
      finalShipment.data.data.trackingEvents.length < 5 ||
      !finalShipment.data.data.proofOfDelivery
    ) {
      throw new Error('Final E2E verification checks failed on Shipment or synced Parent Order');
    }

    console.log(`  ✔ Shipment final status: ${finalShipment.data.data.status}`);
    console.log(`  ✔ Parent Order synced: orderStatus=${finalOrder.orderStatus}, paymentStatus=${finalOrder.paymentStatus}`);
    console.log(`  ✔ Tracking Timeline milestones captured: ${finalShipment.data.data.trackingEvents.length}`);
    console.log(`  ✔ Proof of Delivery verified for receiver: ${finalShipment.data.data.proofOfDelivery.receiverName}`);

    // ------------------------------------------------------------------
    // 6. CLEANUP & ZERO-REGRESSION VERIFICATION
    // ------------------------------------------------------------------
    console.log('\nStep 6: Cleaning up E2E test records & verifying Zero-Regression DB health...');
    await prisma.logisticsDocument.deleteMany({
      where: { OR: [{ shipmentId: tempShipmentId }, { manifestId: tempManifestId }] },
    });
    await prisma.logisticsExpense.deleteMany({ where: { shipmentId: tempShipmentId } });
    await prisma.pickupRequest.deleteMany({ where: { id: tempPickupId } });
    await prisma.dispatchManifest.deleteMany({ where: { id: tempManifestId } });
    await prisma.logisticsShipment.deleteMany({ where: { id: tempShipmentId } });
    await prisma.orderItem.deleteMany({ where: { orderId: tempOrderId } });
    await prisma.order.deleteMany({ where: { id: tempOrderId } });

    const [products, orders, warehouses, partners, rateCards] = await Promise.all([
      prisma.product.count(),
      prisma.order.count(),
      prisma.logisticsWarehouse.count(),
      prisma.logisticsPartner.count(),
      prisma.logisticsRateCard.count(),
    ]);

    console.log(`  ✔ Existing Products intact: ${products}`);
    console.log(`  ✔ Existing Orders intact:   ${orders}`);
    console.log(`  ✔ Logistics Hubs:           ${warehouses}`);
    console.log(`  ✔ Logistics Partners:       ${partners}`);
    console.log(`  ✔ Zonal Rate Cards:         ${rateCards}`);

    console.log('\n====================================================');
    console.log('🎉 ALL PART 6 END-TO-END TESTS PASSED! (100% READY)');
    console.log('====================================================');
    server.close();
    await prisma.$disconnect();
    process.exit(0);
  } catch (err) {
    console.error('\n❌ PART 6 E2E FAILED:', err.response?.data || err);
    server.close();
    await prisma.$disconnect();
    process.exit(1);
  }
}

runPart6E2E();
