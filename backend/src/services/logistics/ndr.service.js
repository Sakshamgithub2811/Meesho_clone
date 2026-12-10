import { timingSafeEqual } from 'node:crypto';
import prisma from '../../config/prisma.js';
import { isValidTransition, syncShipmentToParentOrder } from './trackingStateMachine.js';

const MAX_DELIVERY_ATTEMPTS = 3;

export const NDR_REASON_CODES = [
  'CUSTOMER_UNAVAILABLE',
  'INCORRECT_ADDRESS',
  'CASH_NOT_READY',
  'CUSTOMER_REFUSED',
  'DOOR_LOCKED',
  'RESCHEDULE_REQUESTED',
];

/**
 * Records a failed delivery attempt (NDR) and auto-escalates to RTO after MAX_DELIVERY_ATTEMPTS.
 */
export async function logDeliveryAttempt({
  shipmentId,
  reasonCode,
  driverRemarks,
  location = 'Destination Delivery Hub',
  source = 'NDR_ENGINE',
}) {
  if (!shipmentId || !reasonCode) {
    throw new Error('shipmentId and reasonCode are required.');
  }

  return await prisma.$transaction(async (tx) => {
    const shipment = await tx.logisticsShipment.findUnique({
      where: { id: shipmentId },
      include: { partner: true, warehouse: true },
    });

    if (!shipment) {
      throw new Error('Shipment not found.');
    }

    const eligibleStatuses = ['OUT_FOR_DELIVERY', 'DELIVERY_ATTEMPTED', 'DELIVERY_FAILED'];
    if (!eligibleStatuses.includes(shipment.status)) {
      throw new Error(
        `Cannot log NDR attempt while shipment status is "${shipment.status}". Shipment must be OUT_FOR_DELIVERY or DELIVERY_ATTEMPTED.`
      );
    }

    const pastCount = await tx.deliveryAttempt.count({ where: { shipmentId } });
    const attemptNumber = pastCount + 1;

    const attempt = await tx.deliveryAttempt.create({
      data: {
        shipmentId,
        attemptNumber,
        reasonCode,
        driverRemarks: driverRemarks || `Attempt #${attemptNumber} unsuccessful (${reasonCode})`,
      },
    });

    const reachedMax = attemptNumber >= MAX_DELIVERY_ATTEMPTS;
    const targetStatus = reachedMax ? 'RTO_INITIATED' : 'DELIVERY_ATTEMPTED';

    // Ensure transition follows directed graph
    if (shipment.status === 'OUT_FOR_DELIVERY' && reachedMax && !isValidTransition('OUT_FOR_DELIVERY', 'RTO_INITIATED')) {
      await tx.logisticsShipment.update({
        where: { id: shipmentId },
        data: { status: 'DELIVERY_ATTEMPTED' },
      });
    }

    const updatedShipment = await tx.logisticsShipment.update({
      where: { id: shipmentId },
      data: { status: targetStatus },
      include: { partner: true, warehouse: true },
    });

    await tx.shipmentTrackingEvent.create({
      data: {
        shipmentId,
        status: targetStatus,
        eventName: reachedMax ? 'NDR_MAX_ATTEMPTS_RTO' : 'DELIVERY_ATTEMPT_FAILED',
        location,
        description: reachedMax
          ? `Max attempts (${MAX_DELIVERY_ATTEMPTS}) exceeded. Reason: ${reasonCode}. Return to Origin (RTO) initiated.`
          : `Delivery Attempt #${attemptNumber} failed: ${reasonCode}. ${driverRemarks || 'Awaiting buyer action.'}`,
        source,
      },
    });

    await syncShipmentToParentOrder(tx, updatedShipment, targetStatus);

    return {
      attempt,
      shipment: updatedShipment,
      attemptNumber,
      autoRtoTriggered: reachedMax,
      remainingAttempts: Math.max(0, MAX_DELIVERY_ATTEMPTS - attemptNumber),
    };
  }, { maxWait: 10000, timeout: 20000 });
}

/**
 * Resolves an NDR exception by scheduling a re-attempt, updating address, or confirming RTO.
 */
export async function resolveNdrException({
  shipmentId,
  attemptId,
  customerAction, // RESCHEDULE_ACCEPTED | ADDRESS_UPDATED | RETURN_CONFIRMED
  rescheduledDate,
  updatedAddress,
  remarks,
  source = 'ADMIN_MANUAL',
}) {
  if ((!shipmentId && !attemptId) || !customerAction) {
    throw new Error('shipmentId or attemptId, along with customerAction, are required.');
  }

  return await prisma.$transaction(async (tx) => {
    let resolvedShipmentId = shipmentId;
    let targetAttempt = null;
    if (attemptId) {
      targetAttempt = await tx.deliveryAttempt.findUnique({ where: { id: attemptId } });
      if (!resolvedShipmentId && targetAttempt) {
        resolvedShipmentId = targetAttempt.shipmentId;
      }
    }

    if (!resolvedShipmentId) {
      throw new Error('Shipment could not be resolved from attemptId.');
    }

    const shipment = await tx.logisticsShipment.findUnique({
      where: { id: resolvedShipmentId },
      include: { partner: true, warehouse: true },
    });

    if (!shipment) {
      throw new Error('Shipment not found.');
    }

    // Locate latest unresolved attempt if attemptId not passed
    if (!targetAttempt) {
      targetAttempt = await tx.deliveryAttempt.findFirst({
        where: { shipmentId: resolvedShipmentId },
        orderBy: { attemptNumber: 'desc' },
      });
    }

    if (targetAttempt) {
      await tx.deliveryAttempt.update({
        where: { id: targetAttempt.id },
        data: {
          customerAction,
          rescheduledDate: rescheduledDate ? new Date(rescheduledDate) : null,
        },
      });
    }

    let nextStatus = 'OUT_FOR_DELIVERY';
    let eventName = 'NDR_REATTEMPT_SCHEDULED';
    let description = remarks || 'Customer confirmed availability. Scheduled for re-attempt.';

    if (customerAction === 'RETURN_CONFIRMED') {
      nextStatus = 'RTO_INITIATED';
      eventName = 'RTO_CONFIRMED';
      description = remarks || 'Return to Origin (RTO) confirmed by operations desk.';
    } else if (customerAction === 'ADDRESS_UPDATED' && updatedAddress) {
      eventName = 'NDR_ADDRESS_UPDATED';
      description = remarks || 'Delivery address updated per buyer confirmation. Re-dispatched.';
    }

    if (!isValidTransition(shipment.status, nextStatus)) {
      throw new Error(`Cannot transition from "${shipment.status}" to "${nextStatus}" during NDR resolution.`);
    }

    let addressSnapshot = shipment.shippingAddressSnapshot;
    if (updatedAddress && typeof updatedAddress === 'object') {
      const existing =
        typeof addressSnapshot === 'object' && addressSnapshot !== null ? addressSnapshot : {};
      addressSnapshot = { ...existing, ...updatedAddress };
    }

    const updatedShipment = await tx.logisticsShipment.update({
      where: { id: resolvedShipmentId },
      data: {
        status: nextStatus,
        shippingAddressSnapshot: addressSnapshot,
      },
      include: { partner: true, warehouse: true },
    });

    await tx.shipmentTrackingEvent.create({
      data: {
        shipmentId: resolvedShipmentId,
        status: nextStatus,
        eventName,
        location: shipment.warehouse?.city || 'Destination Hub',
        description,
        source,
      },
    });

    await syncShipmentToParentOrder(tx, updatedShipment, nextStatus);

    return {
      shipment: updatedShipment,
      customerAction,
      nextStatus,
    };
  }, { maxWait: 10000, timeout: 20000 });
}

/**
 * Records digital Proof of Delivery (POD) and marks shipment & parent order as DELIVERED.
 */
export async function submitProofOfDelivery({
  shipmentId,
  receiverName,
  receiverRelation = 'SELF',
  receiverPhone,
  deliveryOtp,
  signatureImageUrl,
  deliveryPhotoUrl,
  deliveryLatitude,
  deliveryLongitude,
  remarks,
}) {
  if (!shipmentId || typeof receiverName !== 'string' || !receiverName.trim()) {
    throw new Error('shipmentId and receiverName are required for Proof of Delivery.');
  }

  return await prisma.$transaction(async (tx) => {
    const shipment = await tx.logisticsShipment.findUnique({
      where: { id: shipmentId },
      include: { partner: true, warehouse: true, proofOfDelivery: true },
    });

    if (!shipment) throw new Error('Shipment not found.');
    if (shipment.proofOfDelivery) {
      throw new Error('Proof of Delivery has already been recorded for this shipment.');
    }

    if (!isValidTransition(shipment.status, 'DELIVERED')) {
      throw new Error(`Shipment in status "${shipment.status}" cannot be marked DELIVERED directly.`);
    }

    const supplied = typeof deliveryOtp === 'string' ? deliveryOtp.trim() : '';
    const expected = shipment.deliveryOtp;
    if (!/^\d{4}$/.test(supplied) || !/^\d{4}$/.test(expected || '') ||
        !timingSafeEqual(Buffer.from(supplied), Buffer.from(expected))) {
      throw new Error('A valid delivery OTP is required.');
    }

    const claimed = await tx.logisticsShipment.updateMany({
      where: { id: shipmentId, status: shipment.status, deliveryOtp: expected },
      data: {
        status: 'DELIVERED',
        actualDeliveryDate: new Date(),
        actualShippingCost: shipment.estimatedShippingCost,
        deliveryOtp: null,
      },
    });
    if (claimed.count !== 1) throw new Error('Delivery was already processed.');

    const pod = await tx.proofOfDelivery.create({
      data: {
        shipmentId,
        receiverName: receiverName.trim(),
        receiverRelation,
        receiverPhone: receiverPhone || null,
        otpVerified: true,
        signatureImageUrl: signatureImageUrl || null,
        deliveryPhotoUrl: deliveryPhotoUrl || null,
        deliveryLatitude: deliveryLatitude ? Number(deliveryLatitude) : null,
        deliveryLongitude: deliveryLongitude ? Number(deliveryLongitude) : null,
      },
    });

    const updatedShipment = await tx.logisticsShipment.findUnique({
      where: { id: shipmentId },
      include: { partner: true, warehouse: true, proofOfDelivery: true },
    });

    await tx.shipmentTrackingEvent.create({
      data: {
        shipmentId,
        status: 'DELIVERED',
        eventName: 'DELIVERED',
        location: updatedShipment.shippingAddressSnapshot?.city || 'Customer Doorstep',
        description:
          remarks || `Delivered to ${receiverName} (${receiverRelation}). OTP Verified.`.trim(),
        source: 'DRIVER_APP',
      },
    });

    await syncShipmentToParentOrder(tx, updatedShipment, 'DELIVERED');

    return { pod, shipment: updatedShipment };
  }, { maxWait: 10000, timeout: 20000 });
}
