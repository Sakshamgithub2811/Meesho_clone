import crypto from 'crypto';
import prisma from '../../config/prisma.js';
import { isValidTransition, syncShipmentToParentOrder } from './trackingStateMachine.js';
import { logDeliveryAttempt } from './ndr.service.js';

const BASE_DELIVERY_COMMISSION = 30.0;
const COD_HANDLING_BONUS = 10.0;

export function generate4DigitOtp() {
  return String(crypto.randomInt(1000, 10000));
}

function generateRunsheetNumber() {
  const today = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  return `DRS-${today}-${crypto.randomInt(1000, 9999)}`;
}

/**
 * Hub Manager assigns shipments to an approved rider in a Delivery Runsheet (DRS)
 * Generates mandatory 4-digit Delivery OTP for every parcel & moves them to OUT_FOR_DELIVERY
 */
export async function createDeliveryRunsheet({ warehouseId, riderId, shipmentIds = [], managerEmail = 'HUB_MANAGER' }) {
  if (!warehouseId || !riderId || !Array.isArray(shipmentIds) || shipmentIds.length === 0) {
    throw new Error('warehouseId, riderId, and at least one shipmentId are required.');
  }

  const [warehouse, rider, shipments] = await Promise.all([
    prisma.logisticsWarehouse.findUnique({ where: { id: warehouseId } }),
    prisma.logisticsRider.findUnique({
      where: { id: riderId },
      include: { profile: { select: { id: true, fullName: true, phone: true } } },
    }),
    prisma.logisticsShipment.findMany({
      where: { id: { in: shipmentIds }, isDeleted: false },
      include: { partner: true, warehouse: true },
    }),
  ]);

  if (!warehouse) throw new Error('Warehouse hub not found.');
  if (!rider) throw new Error('Selected Rider not found.');
  if (rider.kycStatus !== 'APPROVED') {
    throw new Error(`Rider ${rider.riderCode} is not KYC APPROVED (Current: ${rider.kycStatus}).`);
  }
  if (rider.cashInHand >= rider.cashLimit) {
    throw new Error(`Rider ${rider.riderCode} has reached COD Cash Limit (₹${rider.cashInHand} / ₹${rider.cashLimit}). Settle pending cash first.`);
  }
  if (shipments.length === 0) {
    throw new Error('No valid shipments found for Runsheet creation.');
  }

  const assignableStatuses = [
    'READY_FOR_DISPATCH',
    'PICKUP_SCHEDULED',
    'PICKED_UP',
    'IN_TRANSIT',
    'REACHED_DESTINATION_HUB',
    'DELIVERY_ATTEMPTED',
    'DELIVERY_FAILED',
  ];

  const invalidShipments = shipments.filter((s) => !assignableStatuses.includes(s.status));
  if (invalidShipments.length > 0) {
    throw new Error(
      `Shipment ${invalidShipments[0].shipmentNumber} cannot be dispatched in status "${invalidShipments[0].status}".`
    );
  }

  const expectedCodAmount = shipments.reduce(
    (sum, s) => sum + ((s.paymentMethod || '').toUpperCase() === 'COD' ? Number(s.codAmount || 0) : 0),
    0
  );

  return await prisma.$transaction(async (tx) => {
    const runsheetNumber = generateRunsheetNumber();

    const runsheet = await tx.deliveryRunsheet.create({
      data: {
        runsheetNumber,
        warehouseId,
        riderId: rider.id,
        totalShipments: shipments.length,
        deliveredCount: 0,
        failedCount: 0,
        pendingCount: shipments.length,
        expectedCodAmount: Math.round(expectedCodAmount * 100) / 100,
        status: 'OPEN',
      },
    });

    const otpAssignments = [];

    for (const s of shipments) {
      const otp = String(s.deliveryOtp || '').trim() || generate4DigitOtp();

      const updated = await tx.logisticsShipment.update({
        where: { id: s.id },
        data: {
          assignedDriverId: rider.profileId,
          runsheetId: runsheet.id,
          deliveryOtp: otp,
          status: 'OUT_FOR_DELIVERY',
        },
        include: { partner: true, warehouse: true },
      });

      await tx.shipmentTrackingEvent.create({
        data: {
          shipmentId: s.id,
          status: 'OUT_FOR_DELIVERY',
          eventName: 'OUT_FOR_DELIVERY',
          location: `${warehouse.name} (${warehouse.city})`,
          description: `Out for delivery via Courier Rider ${rider.profile?.fullName || rider.riderCode} (${runsheetNumber}). Share 4-digit OTP on doorstep.`,
          source: 'ADMIN_MANUAL',
        },
      });

      await syncShipmentToParentOrder(tx, updated, 'OUT_FOR_DELIVERY');
      otpAssignments.push({
        shipmentId: s.id,
        shipmentNumber: s.shipmentNumber,
        awbNumber: s.awbNumber,
        deliveryOtp: otp,
      });
    }

    return {
      runsheet,
      rider,
      assignedCount: shipments.length,
      otpAssignments,
      createdBy: managerEmail,
    };
  }, { maxWait: 10000, timeout: 25000 });
}

/**
 * Courier Rider delivers parcel ONLY after strictly verifying customer's 4-digit Delivery OTP.
 * Saves geo-tagged POD, updates Runsheet counters, logs COD cash-in-hand, and credits Rider Earning!
 */
export async function completeDeliveryWithOtp({
  shipmentId,
  riderProfileId,
  otp,
  receiverName,
  receiverRelation = 'SELF',
  receiverPhone,
  signatureImageUrl,
  deliveryPhotoUrl,
  latitude,
  longitude,
}) {
  if (!shipmentId || !otp || !receiverName) {
    throw new Error('shipmentId, 4-digit customer OTP, and receiverName are strictly required.');
  }

  const [shipment, rider] = await Promise.all([
    prisma.logisticsShipment.findUnique({
      where: { id: shipmentId },
      include: { partner: true, warehouse: true, proofOfDelivery: true, runsheet: true },
    }),
    prisma.logisticsRider.findUnique({
      where: { profileId: riderProfileId },
      include: { profile: { select: { fullName: true } } },
    }),
  ]);

  if (!shipment) throw new Error('Shipment not found.');
  if (!rider) throw new Error('Rider profile not found.');
  if (shipment.assignedDriverId !== riderProfileId) {
    throw new Error('Forbidden: This parcel is not assigned to your Delivery Runsheet.');
  }
  if (shipment.proofOfDelivery || shipment.status === 'DELIVERED') {
    throw new Error('Shipment has already been marked DELIVERED.');
  }
  if (!isValidTransition(shipment.status, 'DELIVERED')) {
    throw new Error(`Cannot deliver shipment in status "${shipment.status}".`);
  }

  // STRICT COMPULSORY 4-DIGIT OTP VALIDATION
  const cleanOtp = String(otp).trim();
  if (!shipment.deliveryOtp || cleanOtp !== String(shipment.deliveryOtp).trim()) {
    throw new Error('Invalid 4-Digit Delivery OTP! Please ask the customer for the OTP shown on their Order/Tracking screen.');
  }

  const isCod = (shipment.paymentMethod || '').toUpperCase() === 'COD';
  const codCollected = isCod ? Number(shipment.codAmount || 0) : 0;
  const earningAmount = BASE_DELIVERY_COMMISSION + (isCod ? COD_HANDLING_BONUS : 0);

  return await prisma.$transaction(async (tx) => {
    const pod = await tx.proofOfDelivery.create({
      data: {
        shipmentId,
        receiverName: receiverName.trim(),
        receiverRelation,
        receiverPhone: receiverPhone || null,
        otpVerified: true,
        signatureImageUrl: signatureImageUrl || null,
        deliveryPhotoUrl: deliveryPhotoUrl || null,
        deliveryLatitude: latitude ? Number(latitude) : null,
        deliveryLongitude: longitude ? Number(longitude) : null,
      },
    });

    const updatedShipment = await tx.logisticsShipment.update({
      where: { id: shipmentId },
      data: {
        status: 'DELIVERED',
        actualDeliveryDate: new Date(),
        actualShippingCost: shipment.estimatedShippingCost,
      },
      include: { partner: true, warehouse: true, proofOfDelivery: true },
    });

    await tx.shipmentTrackingEvent.create({
      data: {
        shipmentId,
        status: 'DELIVERED',
        eventName: 'DELIVERED_OTP_VERIFIED',
        location: shipment.shippingAddressSnapshot?.city || 'Customer Doorstep',
        latitude: latitude ? Number(latitude) : null,
        longitude: longitude ? Number(longitude) : null,
        description: `Delivered by Rider ${rider.riderCode} to ${receiverName} (${receiverRelation}). 4-Digit Customer OTP verified.${isCod ? ` COD ₹${codCollected} collected.` : ''}`,
        source: 'DRIVER_APP',
      },
    });

    await syncShipmentToParentOrder(tx, updatedShipment, 'DELIVERED');

    // Update Runsheet & COD Cash Ledger
    if (shipment.runsheetId && shipment.runsheet) {
      const nextPending = Math.max(0, shipment.runsheet.pendingCount - 1);
      await tx.deliveryRunsheet.update({
        where: { id: shipment.runsheetId },
        data: {
          deliveredCount: { increment: 1 },
          pendingCount: nextPending,
          collectedCodAmount: { increment: codCollected },
          status: nextPending === 0 && isCod ? 'PENDING_SETTLEMENT' : nextPending === 0 ? 'PENDING_SETTLEMENT' : 'IN_PROGRESS',
        },
      });
    }

    if (isCod && codCollected > 0) {
      await tx.riderCashTransaction.create({
        data: {
          riderId: rider.id,
          runsheetId: shipment.runsheetId || null,
          shipmentId,
          transactionType: 'COD_COLLECTED',
          amount: codCollected,
          remarks: `COD cash collected for AWB ${shipment.awbNumber}`,
        },
      });
    }

    await tx.riderEarning.create({
      data: {
        riderId: rider.id,
        shipmentId,
        earningType: isCod ? 'COD_BONUS' : 'BASE_DELIVERY',
        amount: earningAmount,
        status: 'CREDITED',
        remarks: `Delivery payout for ${shipment.awbNumber}`,
      },
    });

    const updatedRider = await tx.logisticsRider.update({
      where: { id: rider.id },
      data: {
        cashInHand: { increment: codCollected },
        totalDeliveries: { increment: 1 },
        totalEarnings: { increment: earningAmount },
      },
    });

    return {
      pod,
      shipment: updatedShipment,
      codCollected,
      earningCredited: earningAmount,
      riderCashInHand: updatedRider.cashInHand,
    };
  }, { maxWait: 10000, timeout: 20000 });
}

/**
 * Rider marks delivery failure (NDR) with reason & updates Runsheet failed count
 */
export async function failDeliveryFromRider({ shipmentId, riderProfileId, reasonCode, driverRemarks, latitude, longitude }) {
  const shipment = await prisma.logisticsShipment.findUnique({ where: { id: shipmentId } });
  if (!shipment) throw new Error('Shipment not found.');
  if (shipment.assignedDriverId !== riderProfileId) {
    throw new Error('Forbidden: Parcel is not assigned to you.');
  }

  const ndrRes = await logDeliveryAttempt({
    shipmentId,
    reasonCode,
    driverRemarks,
    location: latitude && longitude ? `GPS (${latitude.toFixed(4)}, ${longitude.toFixed(4)})` : 'Customer Doorstep',
    source: 'DRIVER_APP',
  });

  if (shipment.runsheetId) {
    const runsheet = await prisma.deliveryRunsheet.findUnique({ where: { id: shipment.runsheetId } });
    if (runsheet) {
      const nextPending = Math.max(0, runsheet.pendingCount - 1);
      await prisma.deliveryRunsheet.update({
        where: { id: shipment.runsheetId },
        data: {
          failedCount: { increment: 1 },
          pendingCount: nextPending,
          status: nextPending === 0 ? 'PENDING_SETTLEMENT' : 'IN_PROGRESS',
        },
      });
    }
  }

  return ndrRes;
}

/**
 * End-of-Day Hub Cash Handover & Runsheet Settlement by Hub Manager
 */
export async function settleRunsheetCash({ runsheetId, settledAmount, managerEmail = 'HUB_MANAGER', notes }) {
  return prisma.$transaction(async (tx) => {
    const runsheet = await tx.deliveryRunsheet.findUnique({
      where: { id: runsheetId },
      include: { rider: true },
    });
    if (!runsheet) throw new Error('Runsheet not found.');
    if (runsheet.status === 'CLOSED_SETTLED') {
      throw new Error('This Delivery Runsheet is already settled and closed.');
    }
    if (runsheet.status !== 'PENDING_SETTLEMENT' || runsheet.pendingCount !== 0) {
      throw new Error('Finish the outstanding deliveries before settling this runsheet.');
    }

    const collectedPaise = Math.round(runsheet.collectedCodAmount * 100);
    const submitted = settledAmount === undefined
      ? collectedPaise / 100
      : (typeof settledAmount === 'number' || typeof settledAmount === 'string' && settledAmount.trim()
        ? Number(settledAmount) : NaN);
    if (!Number.isFinite(submitted) || submitted < 0 || Math.round(submitted * 100) !== collectedPaise) {
      throw new Error('The cash deposit must match the collected COD total.');
    }
    const cashDeposited = collectedPaise / 100;

    const closedRunsheet = await tx.deliveryRunsheet.update({
      where: { id: runsheetId, status: 'PENDING_SETTLEMENT', pendingCount: 0, collectedCodAmount: runsheet.collectedCodAmount },
      data: {
        settledCodAmount: cashDeposited,
        status: 'CLOSED_SETTLED',
        closedBy: managerEmail,
        closedAt: new Date(),
        settlementNotes: notes || `EOD cash settled (${cashDeposited} INR) at Hub`,
      },
      include: {
        warehouse: true,
        rider: { include: { profile: { select: { fullName: true, phone: true } } } },
      },
    });

    if (cashDeposited > 0) {
      const cashInHandPaise = Math.round(runsheet.rider.cashInHand * 100);
      if (cashInHandPaise < collectedPaise) throw new Error('Reconcile the rider cash balance before settling.');
      await tx.logisticsRider.update({
        where: { id: runsheet.riderId, cashInHand: runsheet.rider.cashInHand },
        data: { cashInHand: (cashInHandPaise - collectedPaise) / 100 },
      });
      await tx.riderCashTransaction.create({
        data: {
          riderId: runsheet.riderId,
          runsheetId: runsheet.id,
          transactionType: 'HUB_DEPOSIT',
          amount: cashDeposited,
          remarks: notes || `EOD cash handover for ${runsheet.runsheetNumber}`,
          verifiedBy: managerEmail,
        },
      });
    }

    return closedRunsheet;
  }, { maxWait: 10000, timeout: 20000 }).catch((error) => {
    if (error.code === 'P2025') throw new Error('Runsheet or rider cash changed. Refresh before retrying settlement.');
    throw error;
  });
}
