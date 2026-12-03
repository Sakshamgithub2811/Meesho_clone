import express from 'express';
import http from 'http';
import dotenv from 'dotenv';
import axios from 'axios';
import admin from './src/config/firebaseAdmin.js';
import prisma from './src/config/prisma.js';
import apiRouter from './src/routes/api.routes.js';

dotenv.config();

async function getIdTokenForUid(uid) {
  const apiKey = process.env.FIREBASE_API_KEY || process.env.VITE_FIREBASE_API_KEY;
  const customToken = await admin.auth().createCustomToken(uid);
  const resp = await axios.post(
    `https://identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=${apiKey}`,
    { token: customToken, returnSecureToken: true }
  );
  return resp.data.idToken;
}

async function runStandaloneRiderE2E() {
  console.log('==========================================================');
  console.log('🛵 RUNNING STANDALONE HUB + RIDER + 4-DIGIT OTP E2E SUITE');
  console.log('==========================================================\n');

  const app = express();
  app.use(express.json());
  app.use('/api', apiRouter);

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}/api/logistics`;
  console.log(`✔ Ephemeral API Server at ${baseUrl}`);

  const selfEmail = `self_rider_${Date.now()}@mshoppy.test`;
  const hubEmail = `hub_rider_${Date.now()}@mshoppy.test`;
  let selfUid = null;
  let hubRiderUid = null;
  let tempOrderId = null;
  let tempShipmentId = null;
  let tempRunsheetId = null;

  try {
    const masterAdmin = await prisma.profile.findFirst({ where: { role: 'ADMIN' } });
    const hubHeaders = { Authorization: `Bearer ${await getIdTokenForUid(masterAdmin.id)}` };
    const delhiHub = await prisma.logisticsWarehouse.findFirst({ where: { warehouseCode: 'WH-DELHI-01' } });
    const delhivery = await prisma.logisticsPartner.findFirst({ where: { partnerCode: 'DELHIVERY' } });

    // ----------------------------------------------------------------
    // STEP 1: DUAL ONBOARDING (A) SELF-REGISTRATION -> PENDING -> HUB APPROVE
    // ----------------------------------------------------------------
    console.log('\nStep 1A: Testing Rapido-style Rider Self-Registration + KYC Gate...');
    const fbSelf = await admin.auth().createUser({
      email: selfEmail,
      password: 'SelfRider@123',
      displayName: 'Vikram Self Rider',
    });
    selfUid = fbSelf.uid;
    const selfHeaders = { Authorization: `Bearer ${await getIdTokenForUid(selfUid)}` };

    const regRes = await axios.post(
      `${baseUrl}/rider/auth/register`,
      {
        fullName: 'Vikram Self Rider',
        phone: '9811001122',
        email: selfEmail,
        vehicleType: 'TWO_WHEELER',
        vehicleNumber: 'DL05XY8899',
        drivingLicenseNo: 'DL052024001122',
        aadhaarLast4: '4321',
        upiId: 'vikram@upi',
      },
      { headers: selfHeaders }
    );
    const selfRider = regRes.data.data.rider;
    if (selfRider.kycStatus !== 'PENDING_APPROVAL' || selfRider.onboardingSource !== 'SELF_REGISTER') {
      throw new Error('Self-registered rider did not enter PENDING_APPROVAL!');
    }

    // Verify cannot go online while pending KYC
    let blockedStatus = null;
    try {
      await axios.patch(`${baseUrl}/rider/shift`, { isOnline: true }, { headers: selfHeaders });
    } catch (e) {
      blockedStatus = e.response?.status;
    }
    if (blockedStatus !== 403) {
      throw new Error(`Expected 403 when unverified rider goes online, got ${blockedStatus}`);
    }
    console.log('  ✔ Unapproved self-registered rider strictly blocked from going online (HTTP 403).');

    // Hub Manager approves KYC & assigns WH-DELHI-01
    await axios.patch(
      `${baseUrl}/riders/${selfRider.id}/kyc`,
      { kycStatus: 'APPROVED', assignedWarehouseId: delhiHub.id },
      { headers: hubHeaders }
    );
    const shiftRes = await axios.patch(
      `${baseUrl}/rider/shift`,
      { isOnline: true, latitude: 28.5355, longitude: 77.269 },
      { headers: selfHeaders }
    );
    if (!shiftRes.data.data.isOnline) throw new Error('Approved rider failed to go online');
    console.log(`  ✔ Hub Manager approved ${selfRider.riderCode} -> Rider is now ONLINE at ${delhiHub.name}.`);

    // ----------------------------------------------------------------
    // STEP 1B: DUAL ONBOARDING (B) HUB MANAGER DIRECT RIDER CREATION
    // ----------------------------------------------------------------
    console.log('\nStep 1B: Testing Flipkart Ekart style Direct Rider Creation by Hub Manager...');
    const directRes = await axios.post(
      `${baseUrl}/riders`,
      {
        fullName: 'Ramesh Hub Rider',
        email: hubEmail,
        phone: '9822003344',
        password: 'HubRider@999',
        assignedWarehouseId: delhiHub.id,
        vehicleType: 'ELECTRIC_SCOOTER',
        vehicleNumber: 'DL01EV1234',
        drivingLicenseNo: 'DL012023998877',
      },
      { headers: hubHeaders }
    );
    const directRider = directRes.data.data;
    hubRiderUid = directRider.profileId;
    if (directRider.kycStatus !== 'APPROVED' || directRider.onboardingSource !== 'HUB_MANAGER') {
      throw new Error('Manager-created rider should be immediately APPROVED!');
    }
    console.log(`  ✔ Direct Rider ${directRider.riderCode} created & immediately APPROVED!`);

    // ----------------------------------------------------------------
    // STEP 2: HUB MANAGER CREATES ORDER + SHIPMENT + DELIVERY RUNSHEET (DRS)
    // ----------------------------------------------------------------
    console.log('\nStep 2: Creating COD Order, Shipment & Assigning Delivery Runsheet (DRS)...');
    const buyer = await prisma.profile.findFirst({ where: { role: 'CUSTOMER' } });
    const product = await prisma.product.findFirst();

    const tempOrder = await prisma.order.create({
      data: {
        userId: buyer.id,
        totalAmount: 899,
        paymentMethod: 'COD',
        paymentStatus: 'PENDING',
        orderStatus: 'CONFIRMED',
        shippingAddress: {
          fullName: 'Anjali Doorstep Buyer',
          phone: '9899887766',
          addressLine1: 'C-12 Lajpat Nagar',
          city: 'New Delhi',
          state: 'Delhi',
          pincode: '110024',
        },
        items: { create: [{ productId: product.id, quantity: 1, price: 899 }] },
      },
    });
    tempOrderId = tempOrder.id;

    const shipRes = await axios.post(
      `${baseUrl}/shipments`,
      { orderId: tempOrderId, warehouseId: delhiHub.id, partnerId: delhivery.id },
      { headers: hubHeaders }
    );
    tempShipmentId = shipRes.data.data.id;
    const awbNumber = shipRes.data.data.awbNumber;

    const drsRes = await axios.post(
      `${baseUrl}/runsheets`,
      { warehouseId: delhiHub.id, riderId: selfRider.id, shipmentIds: [tempShipmentId] },
      { headers: hubHeaders }
    );
    tempRunsheetId = drsRes.data.data.runsheet.id;
    const realOtp = drsRes.data.data.otpAssignments[0].deliveryOtp;
    if (!/^\d{4}$/.test(realOtp)) throw new Error('Expected 4-digit deliveryOtp!');
    console.log(`  ✔ Runsheet ${drsRes.data.data.runsheet.runsheetNumber} assigned to ${selfRider.riderCode} | 4-Digit OTP active.`);

    // ----------------------------------------------------------------
    // STEP 3: SECURITY CHECKS (RIDER OTP HIDDEN + PUBLIC BUYER TRACKING)
    // ----------------------------------------------------------------
    console.log('\nStep 3: Verifying OTP Security (Hidden from Rider, Unlocked for Verified Buyer)...');
    const riderDash = await axios.get(`${baseUrl}/rider/me`, { headers: selfHeaders });
    const riderParcel = riderDash.data.data.activeParcels[0];
    if (riderParcel.deliveryOtp !== undefined) {
      throw new Error('SECURITY FAILURE: deliveryOtp leaked to Rider payload!');
    }
    console.log('  ✔ Rider payload hides 4-digit OTP and masks customer phone:', riderParcel.maskedCustomerPhone);

    const trackUnverified = await axios.get(`${baseUrl}/public/track/${awbNumber}`);
    if (trackUnverified.data.data.deliveryOtp !== null) {
      throw new Error('SECURITY FAILURE: Public tracker leaked OTP without phone last-4 verification!');
    }
    const trackVerified = await axios.get(`${baseUrl}/public/track/${awbNumber}?phoneLast4=7766`);
    if (trackVerified.data.data.deliveryOtp !== realOtp) {
      throw new Error('Verified buyer did not receive their 4-digit delivery OTP!');
    }
    console.log(`  ✔ Public AWB tracker kept OTP locked until phone last-4 verified, then returned OTP ${realOtp}.`);

    // ----------------------------------------------------------------
    // STEP 4: MASKED BUYER CALL + STRICT OTP REJECTION + OTP DELIVERY POD
    // ----------------------------------------------------------------
    console.log('\nStep 4: Testing Masked Call, Wrong OTP Rejection, and Real OTP Delivery...');
    const callRes = await axios.post(`${baseUrl}/rider/shipments/${tempShipmentId}/call`, {}, { headers: selfHeaders });
    if (!callRes.data.success || !callRes.data.data.virtualHelpline) {
      throw new Error('Masked call bridge failed');
    }
    console.log(`  ✔ Masked Call bridged cleanly (${callRes.data.data.maskedCustomerNumber}).`);

    // Wrong OTP must fail
    let wrongOtpCode = null;
    try {
      await axios.post(
        `${baseUrl}/rider/shipments/${tempShipmentId}/deliver`,
        { otp: realOtp === '0000' ? '9999' : '0000', receiverName: 'Anjali' },
        { headers: selfHeaders }
      );
    } catch (e) {
      wrongOtpCode = e.response?.status;
    }
    if (wrongOtpCode !== 400) {
      throw new Error(`Expected 400 rejection for invalid OTP, got ${wrongOtpCode}`);
    }
    console.log('  ✔ Wrong 4-digit OTP strictly rejected (HTTP 400).');

    // Valid 4-digit OTP delivery
    const deliverRes = await axios.post(
      `${baseUrl}/rider/shipments/${tempShipmentId}/deliver`,
      {
        otp: realOtp,
        receiverName: 'Anjali Doorstep Buyer',
        receiverRelation: 'SELF',
        latitude: 28.5677,
        longitude: 77.2433,
      },
      { headers: selfHeaders }
    );
    if (deliverRes.data.data.codCollected !== 899 || deliverRes.data.data.earningCredited !== 40) {
      throw new Error('COD collection or Rider ₹40 payout mismatch!');
    }
    const syncedOrder = await prisma.order.findUnique({ where: { id: tempOrderId } });
    if (syncedOrder.orderStatus !== 'DELIVERED' || syncedOrder.paymentStatus !== 'PAID') {
      throw new Error('Parent COD Order did not sync to DELIVERED + PAID!');
    }
    console.log('  ✔ Real 4-Digit OTP verified -> Order DELIVERED + PAID, Cash-in-Hand ₹899, Rider Earned ₹40!');

    // ----------------------------------------------------------------
    // STEP 5: END-OF-DAY COD CASH SETTLEMENT BY HUB MANAGER
    // ----------------------------------------------------------------
    console.log('\nStep 5: Testing End-of-Day COD Cash Handover & Runsheet Settlement...');
    const settleRes = await axios.post(
      `${baseUrl}/runsheets/${tempRunsheetId}/settle`,
      { settledAmount: 899, notes: 'Cash verified at Delhi Hub' },
      { headers: hubHeaders }
    );
    if (settleRes.data.data.status !== 'CLOSED_SETTLED') {
      throw new Error('Runsheet did not transition to CLOSED_SETTLED!');
    }
    const postRider = await prisma.logisticsRider.findUnique({ where: { id: selfRider.id } });
    if (postRider.cashInHand !== 0 || postRider.totalDeliveries !== 1 || postRider.totalEarnings !== 40) {
      throw new Error('Post-settlement Rider balance mismatch!');
    }
    console.log('  ✔ EOD Settlement closed! Rider Cash-in-Hand reset to ₹0 | Earnings ₹40 intact.');

    // ----------------------------------------------------------------
    // CLEANUP TEMP TEST ENTITIES
    // ----------------------------------------------------------------
    console.log('\nStep 6: Cleaning up test entities & verifying DB health...');
    await prisma.riderCashTransaction.deleteMany({ where: { rider: { profileId: { in: [selfUid, hubRiderUid] } } } });
    await prisma.riderEarning.deleteMany({ where: { rider: { profileId: { in: [selfUid, hubRiderUid] } } } });
    await prisma.logisticsExpense.deleteMany({ where: { shipmentId: tempShipmentId } });
    await prisma.logisticsShipment.deleteMany({ where: { id: tempShipmentId } });
    await prisma.deliveryRunsheet.deleteMany({ where: { id: tempRunsheetId } });
    await prisma.logisticsRider.deleteMany({ where: { profileId: { in: [selfUid, hubRiderUid] } } });
    await prisma.orderItem.deleteMany({ where: { orderId: tempOrderId } });
    await prisma.order.deleteMany({ where: { id: tempOrderId } });
    await prisma.profile.deleteMany({ where: { id: { in: [selfUid, hubRiderUid] } } });
    await admin.auth().deleteUser(selfUid);
    await admin.auth().deleteUser(hubRiderUid);

    const [products, orders] = await Promise.all([prisma.product.count(), prisma.order.count()]);
    console.log(`  ✔ Cleaned up temp test users & records. Intact: ${products} products, ${orders} orders.`);

    console.log('\n==========================================================');
    console.log('🎉 ALL STANDALONE HUB + RIDER + OTP E2E TESTS PASSED (100%)');
    console.log('==========================================================');
    server.close();
    await prisma.$disconnect();
    process.exit(0);
  } catch (err) {
    console.error('\n❌ E2E FAILED:', err.response?.data || err);
    try {
      if (selfUid) await admin.auth().deleteUser(selfUid).catch(() => {});
      if (hubRiderUid) await admin.auth().deleteUser(hubRiderUid).catch(() => {});
    } catch {}
    server.close();
    await prisma.$disconnect();
    process.exit(1);
  }
}

runStandaloneRiderE2E();
