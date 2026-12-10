import { restoreCatalogStockInTx } from '../../utils/catalogStock.util.js';
import crypto from 'crypto';
import prisma from '../../config/prisma.js';
import { isValidTransition, syncShipmentToParentOrder } from './trackingStateMachine.js';
import { generate4DigitOtp } from './runsheet.service.js';

const REVERSE_PICKUP_COMMISSION = 35.0;

export class ReverseLogisticsError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.name = 'ReverseLogisticsError';
    this.statusCode = statusCode;
  }
}

async function withSerializableTx(tx, fn) {
  if (tx) return fn(tx);
  return prisma.$transaction(fn, {
    isolationLevel: 'Serializable',
    maxWait: 10000,
    timeout: 20000,
  });
}

function timingSafeOtpMatch(expected, provided) {
  const expectedBuf = Buffer.from(String(expected || '').trim(), 'utf8');
  const providedBuf = Buffer.from(String(provided || '').trim(), 'utf8');
  if (expectedBuf.length === 0 || expectedBuf.length !== providedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

function parseAddress(addr) {
  if (!addr) return {};
  if (typeof addr === 'string') {
    try {
      const parsed = JSON.parse(addr);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }
  return typeof addr === 'object' ? addr : {};
}

function generateReverseIds(partnerCode = 'DEL') {
  const today = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const prefix = String(partnerCode || 'DEL').slice(0, 3).toUpperCase();
  const shpRand = crypto.randomInt(100000, 1000000);
  const awbRand = crypto.randomInt(100000000, 1000000000);
  const pkpRand = crypto.randomInt(1000, 10000);
  return {
    shipmentNumber: `RVP-${today}-${shpRand}`,
    awbNumber: `RVP${prefix}${awbRand}`,
    pickupRequestNumber: `PKP-RVP-${today}-${pkpRand}`,
  };
}

const ALLOWED_PHOTO_URL_RE = /^(https?:\/\/|data:image\/)/i;

function sanitizePhotoList(photos) {
  if (!Array.isArray(photos)) return [];
  const sanitized = [];
  for (const p of photos) {
    const raw =
      typeof p === 'string'
        ? p.trim()
        : p && typeof p === 'object'
          ? String(p.url || p.dataUrl || '').trim()
          : '';
    if (!raw) continue;
    if (!ALLOWED_PHOTO_URL_RE.test(raw)) {
      throw new ReverseLogisticsError(
        400,
        'Invalid QC photo URL scheme. Only http(s) or data:image URLs are allowed.'
      );
    }
    sanitized.push(raw);
  }
  return sanitized;
}

function extractCoordinates(geoLocation, latitude, longitude) {
  const rawLat = geoLocation?.latitude ?? geoLocation?.lat ?? latitude;
  const rawLng = geoLocation?.longitude ?? geoLocation?.lng ?? longitude;
  const latNum = rawLat !== undefined && rawLat !== null && rawLat !== '' ? Number(rawLat) : null;
  const lngNum = rawLng !== undefined && rawLng !== null && rawLng !== '' ? Number(rawLng) : null;
  return {
    latitude: Number.isFinite(latNum) ? latNum : null,
    longitude: Number.isFinite(lngNum) ? lngNum : null,
  };
}

async function resolveWarehouseAndPartner(db, { orderId, warehouseId, partnerId }) {
  let warehouse = null;
  if (warehouseId) {
    warehouse = await db.logisticsWarehouse.findUnique({ where: { id: warehouseId } });
    if (!warehouse) {
      throw new ReverseLogisticsError(404, `Warehouse "${warehouseId}" not found.`);
    }
    if (warehouse.isDeleted || warehouse.isActive === false) {
      throw new ReverseLogisticsError(400, `Warehouse "${warehouseId}" is inactive.`);
    }
  } else {
    if (orderId && typeof db.logisticsShipment?.findFirst === 'function') {
      const forwardShipment = await db.logisticsShipment.findFirst({
        where: { orderId, isReverse: false, isDeleted: false },
        include: { warehouse: true },
      });
      if (forwardShipment?.warehouse?.isActive && !forwardShipment.warehouse?.isDeleted) {
        warehouse = forwardShipment.warehouse;
      }
    }
    if (!warehouse) {
      warehouse = await db.logisticsWarehouse.findFirst({
        where: { isActive: true, isDeleted: false },
        orderBy: { createdAt: 'asc' },
      });
    }
    if (!warehouse) {
      throw new ReverseLogisticsError(400, 'No active logistics warehouse hub found for reverse pickup.');
    }
  }

  let partner = null;
  if (partnerId) {
    partner = await db.logisticsPartner.findUnique({ where: { id: partnerId } });
    if (!partner) {
      throw new ReverseLogisticsError(404, `Logistics partner "${partnerId}" not found.`);
    }
    if (partner.status !== 'ACTIVE') {
      throw new ReverseLogisticsError(400, `Logistics partner "${partnerId}" is not ACTIVE.`);
    }
  } else {
    partner = await db.logisticsPartner.findFirst({
      where: { status: 'ACTIVE', supportsReverse: true },
      orderBy: { createdAt: 'asc' },
    });
    if (!partner) {
      partner = await db.logisticsPartner.findFirst({
        where: { status: 'ACTIVE' },
        orderBy: { createdAt: 'asc' },
      });
    }
    if (!partner) {
      throw new ReverseLogisticsError(400, 'No active logistics partner available for reverse pickup.');
    }
  }

  return { warehouse, partner };
}

/**
 * Idempotently creates a reverse LogisticsShipment, PickupRequest, ShipmentItems,
 * 4-digit pickup OTP, and tracking event inside a Serializable transaction.
 */
export async function createReversePickupForReturn(
  {
    returnRequestId,
    warehouseId,
    partnerId,
    scheduledDate,
    pickupSlot = '10:00 - 14:00',
    riderId,
  },
  tx = null
) {
  if (!returnRequestId) {
    throw new ReverseLogisticsError(400, 'returnRequestId is required.');
  }

  return withSerializableTx(tx, async (db) => {
    const returnRequest = await db.returnRequest.findUnique({
      where: { id: returnRequestId },
      include: {
        order: {
          include: {
            user: true,
            items: { include: { product: true } },
          },
        },
      },
    });

    if (!returnRequest) {
      throw new ReverseLogisticsError(404, 'Return request not found.');
    }

    const existingReverse = await db.logisticsShipment.findFirst({
      where: {
        returnRequestId,
        isDeleted: false,
        isReverse: true,
        status: { not: 'CANCELLED' },
      },
      include: {
        partner: true,
        warehouse: true,
        pickupRequest: true,
        items: true,
        packages: true,
      },
    });

    if (existingReverse) {
      return {
        alreadyExists: true,
        shipment: existingReverse,
        pickupRequest: existingReverse.pickupRequest || null,
        pickupOtp: existingReverse.deliveryOtp || returnRequest.pickupOtp || null,
        returnRequest,
      };
    }

    const { warehouse, partner } = await resolveWarehouseAndPartner(db, {
      orderId: returnRequest.orderId,
      warehouseId,
      partnerId,
    });

    const { shipmentNumber, awbNumber, pickupRequestNumber } = generateReverseIds(partner.partnerCode);
    const pickupOtp = returnRequest.pickupOtp || generate4DigitOtp();
    const customerAddr = parseAddress(returnRequest.order?.shippingAddress);
    const packageBarcode = `${awbNumber}-1`;

    const pickupRequest = await db.pickupRequest.create({
      data: {
        pickupRequestNumber,
        warehouseId: warehouse.id,
        partnerId: partner.id,
        scheduledDate: scheduledDate ? new Date(scheduledDate) : new Date(Date.now() + 24 * 60 * 60 * 1000),
        pickupSlot,
        expectedPackageCount: 1,
        status: 'REQUESTED',
        pickupType: 'REVERSE_PICKUP',
      },
    });

    const destinationHub = {
      warehouseId: warehouse.id,
      warehouseCode: warehouse.warehouseCode,
      name: warehouse.name,
      addressLine1: warehouse.addressLine1,
      city: warehouse.city,
      state: warehouse.state,
      pincode: warehouse.pincode,
    };

    const orderItems = Array.isArray(returnRequest.order?.items) ? returnRequest.order.items : [];
    const shipment = await db.logisticsShipment.create({
      data: {
        shipmentNumber,
        orderId: returnRequest.orderId,
        warehouseId: warehouse.id,
        partnerId: partner.id,
        awbNumber,
        shipmentType: 'REVERSE_PICKUP',
        isReverse: true,
        returnRequestId: returnRequest.id,
        pickupRequestId: pickupRequest.id,
        shippingMode: 'SURFACE',
        status: 'PICKUP_SCHEDULED',
        paymentMethod: 'PREPAID',
        codAmount: 0.0,
        totalPackages: 1,
        deliveryOtp: pickupOtp,
        reverseQcStatus: 'PENDING',
        shippingAddressSnapshot: {
          ...customerAddr,
          pickupAddress: customerAddr,
          destinationHub,
        },
        packages: {
          create: [
            {
              packageNumber: `PKG-${shipmentNumber}-1`,
              boxType: 'MEDIUM_BOX',
              lengthCm: 25.0,
              widthCm: 18.0,
              heightCm: 10.0,
              weightKg: 0.5,
              barcode: packageBarcode,
            },
          ],
        },
        items: {
          create: orderItems.map((item) => ({
            orderItemId: item.id,
            productId: item.productId,
            quantity: item.quantity || 1,
          })),
        },
        trackingEvents: {
          create: {
            status: 'PICKUP_SCHEDULED',
            eventName: 'REVERSE_PICKUP_SCHEDULED',
            location: customerAddr.city || warehouse.city || 'Customer Doorstep',
            description: `Reverse pickup scheduled (AWB: ${awbNumber}) for Return #${returnRequest.id.slice(-8).toUpperCase()}. Doorstep QC & 4-digit OTP required.`,
            source: 'SYSTEM',
          },
        },
      },
      include: {
        partner: true,
        warehouse: true,
        packages: true,
        items: true,
        pickupRequest: true,
      },
    });

    const updatedReturn = await db.returnRequest.update({
      where: { id: returnRequest.id },
      data: {
        pickupOtp,
        qcStatus: 'PENDING',
      },
    });

    let assignment = null;
    if (riderId) {
      assignment = await assignReverseShipmentToRider(
        { shipmentId: shipment.id, riderId, warehouseId: warehouse.id },
        db
      );
    }

    return {
      alreadyExists: false,
      shipment: assignment?.shipment || shipment,
      pickupRequest,
      runsheet: assignment?.runsheet || null,
      pickupOtp,
      returnRequest: updatedReturn,
    };
  });
}

/**
 * Assigns a reverse pickup shipment to an approved rider's REVERSE_PICKUP DeliveryRunsheet.
 */
export async function assignReverseShipmentToRider(
  { shipmentId, riderId, warehouseId, runsheetId },
  tx = null
) {
  if (!shipmentId || !riderId) {
    throw new ReverseLogisticsError(400, 'shipmentId and riderId are required.');
  }

  return withSerializableTx(tx, async (db) => {
    const shipment = await db.logisticsShipment.findUnique({
      where: { id: shipmentId },
      include: { partner: true, warehouse: true },
    });

    if (!shipment || shipment.isDeleted) {
      throw new ReverseLogisticsError(404, 'Shipment not found.');
    }
    if (!shipment.isReverse && shipment.shipmentType !== 'REVERSE_PICKUP') {
      throw new ReverseLogisticsError(400, 'Only reverse pickup shipments can be assigned via reverse runsheet.');
    }

    let rider = await db.logisticsRider.findUnique({
      where: { id: riderId },
      include: { profile: { select: { id: true, fullName: true, phone: true } } },
    });
    if (!rider) {
      rider = await db.logisticsRider.findUnique({
        where: { profileId: riderId },
        include: { profile: { select: { id: true, fullName: true, phone: true } } },
      });
    }

    if (!rider) {
      throw new ReverseLogisticsError(404, 'Rider not found.');
    }
    if (rider.kycStatus !== 'APPROVED') {
      throw new ReverseLogisticsError(400, `Rider ${rider.riderCode} is not KYC APPROVED.`);
    }

    const targetWarehouseId = warehouseId || shipment.warehouseId || rider.assignedWarehouseId;
    if (!targetWarehouseId) {
      throw new ReverseLogisticsError(400, 'warehouseId is required to create a reverse runsheet.');
    }

    let runsheet = runsheetId
      ? await db.deliveryRunsheet.findUnique({ where: { id: runsheetId } })
      : await db.deliveryRunsheet.findFirst({
          where: {
            riderId: rider.id,
            warehouseId: targetWarehouseId,
            runsheetType: 'REVERSE_PICKUP',
            status: { in: ['OPEN', 'IN_PROGRESS'] },
          },
        });

    if (!runsheet) {
      const today = new Date().toISOString().slice(0, 10).replace(/-/g, '');
      const runsheetNumber = `DRS-RVP-${today}-${crypto.randomInt(1000, 10000)}`;
      runsheet = await db.deliveryRunsheet.create({
        data: {
          runsheetNumber,
          warehouseId: targetWarehouseId,
          riderId: rider.id,
          runsheetType: 'REVERSE_PICKUP',
          totalShipments: 0,
          deliveredCount: 0,
          failedCount: 0,
          pendingCount: 0,
          expectedCodAmount: 0,
          status: 'OPEN',
        },
      });
    }

    const targetStatus = 'PICKUP_SCHEDULED';
    if (!isValidTransition(shipment.status, targetStatus)) {
      throw new ReverseLogisticsError(
        400,
        `Cannot assign reverse shipment in status "${shipment.status}".`
      );
    }

    const isSameRunsheet = shipment.runsheetId === runsheet.id;
    if (!isSameRunsheet && shipment.runsheetId) {
      const priorRunsheet = await db.deliveryRunsheet.findUnique({
        where: { id: shipment.runsheetId },
      });
      if (priorRunsheet) {
        await db.deliveryRunsheet.update({
          where: { id: priorRunsheet.id },
          data: {
            totalShipments: Math.max(0, Number(priorRunsheet.totalShipments ?? 1) - 1),
            pendingCount: Math.max(0, Number(priorRunsheet.pendingCount ?? 1) - 1),
          },
        });
      }
    }

    const updatedRunsheet = isSameRunsheet
      ? runsheet
      : await db.deliveryRunsheet.update({
          where: { id: runsheet.id },
          data: {
            totalShipments: { increment: 1 },
            pendingCount: { increment: 1 },
          },
        });

    const updatedShipment = await db.logisticsShipment.update({
      where: { id: shipmentId },
      data: {
        assignedDriverId: rider.profileId,
        runsheetId: runsheet.id,
        status: targetStatus,
      },
      include: { partner: true, warehouse: true, runsheet: true },
    });

    await db.shipmentTrackingEvent.create({
      data: {
        shipmentId,
        status: targetStatus,
        eventName: 'REVERSE_PICKUP_ASSIGNED',
        location: shipment.warehouse?.city || 'Hub Dispatch',
        description: `Reverse pickup assigned to Rider ${rider.profile?.fullName || rider.riderCode} on Runsheet ${runsheet.runsheetNumber}.`,
        source: 'ADMIN_MANUAL',
      },
    });

    await syncShipmentToParentOrder(db, updatedShipment, targetStatus);

    if (typeof db.notification?.create === 'function') {
      await db.notification
        .create({
          data: {
            userId: rider.profileId,
            title: 'New Reverse Pickup Assigned',
            body: `Reverse pickup AWB ${shipment.awbNumber} added to runsheet ${runsheet.runsheetNumber}.`,
            type: 'order',
            data: { shipmentId, awbNumber: shipment.awbNumber, runsheetId: runsheet.id },
          },
        })
        .catch(() => {});
    }

    return {
      shipment: updatedShipment,
      runsheet: updatedRunsheet,
      rider,
    };
  });
}

/**
 * Validates rider assignment, timing-safe pickup OTP, QC checklist, and photo proof.
 * Transitions PASS -> PICKED_UP -> IN_TRANSIT_RETURN or REJECT -> QC_REJECTED.
 */
export async function submitRiderReversePickupQc(
  {
    riderProfile,
    riderProfileId,
    shipmentId,
    otp,
    decision,
    qcChecklist,
    qcPhotos,
    qcNotes,
    rejectionReason,
    geoLocation,
    latitude,
    longitude,
  },
  tx = null
) {
  const profileId = riderProfile?.id || riderProfileId;
  if (!profileId || !shipmentId) {
    throw new ReverseLogisticsError(400, 'Rider identity and shipmentId are required.');
  }

  const normalizedDecision = String(decision || '').trim().toUpperCase();
  if (!['PASS', 'REJECT'].includes(normalizedDecision)) {
    throw new ReverseLogisticsError(400, 'decision must be either PASS or REJECT.');
  }

  if (!qcChecklist || typeof qcChecklist !== 'object' || Array.isArray(qcChecklist) || Object.keys(qcChecklist).length === 0) {
    throw new ReverseLogisticsError(400, 'Valid qcChecklist object is required.');
  }

  if (!Array.isArray(qcPhotos)) {
    throw new ReverseLogisticsError(400, 'qcPhotos must be an array.');
  }

  const sanitizedPhotos = sanitizePhotoList(qcPhotos);
  if (normalizedDecision === 'PASS') {
    if (sanitizedPhotos.length === 0) {
      throw new ReverseLogisticsError(400, 'At least one QC photo proof is required to PASS reverse pickup.');
    }
    const failedChecks = Object.entries(qcChecklist).filter(([, val]) => val === false);
    if (failedChecks.length > 0) {
      throw new ReverseLogisticsError(
        400,
        `Cannot PASS reverse pickup QC while checklist checks failed: ${failedChecks.map(([k]) => k).join(', ')}`
      );
    }
  } else if (!rejectionReason || !String(rejectionReason).trim()) {
    throw new ReverseLogisticsError(400, 'rejectionReason is required when rejecting reverse pickup QC.');
  }

  const coords = extractCoordinates(geoLocation, latitude, longitude);

  return withSerializableTx(tx, async (db) => {
    const shipment = await db.logisticsShipment.findUnique({
      where: { id: shipmentId },
      include: {
        partner: true,
        warehouse: true,
        runsheet: true,
        returnRequest: true,
        proofOfDelivery: true,
      },
    });

    if (!shipment || shipment.isDeleted) {
      throw new ReverseLogisticsError(404, 'Shipment not found.');
    }
    if (!shipment.isReverse && shipment.shipmentType !== 'REVERSE_PICKUP') {
      throw new ReverseLogisticsError(400, 'Shipment is not a reverse pickup shipment.');
    }

    const rider = await db.logisticsRider.findUnique({
      where: { profileId },
      include: { profile: { select: { fullName: true } } },
    });

    const isAssignedDirectly = shipment.assignedDriverId === profileId;
    const isAssignedViaRunsheet = Boolean(rider && shipment.runsheet && shipment.runsheet.riderId === rider.id);
    if (!isAssignedDirectly && !isAssignedViaRunsheet) {
      throw new ReverseLogisticsError(403, 'Forbidden: This reverse pickup is not assigned to your runsheet.');
    }

    if (['PICKED_UP', 'IN_TRANSIT_RETURN', 'RETURNED_TO_WAREHOUSE', 'QC_REJECTED', 'CANCELLED'].includes(shipment.status)) {
      throw new ReverseLogisticsError(
        400,
        `Reverse pickup QC cannot be submitted when shipment status is "${shipment.status}".`
      );
    }

    const expectedOtp = shipment.deliveryOtp || shipment.returnRequest?.pickupOtp || '';
    if (!timingSafeOtpMatch(expectedOtp, otp)) {
      throw new ReverseLogisticsError(400, 'Invalid 4-digit return pickup OTP.');
    }

    const now = new Date();
    const addr = parseAddress(shipment.shippingAddressSnapshot);
    const locationLabel = addr.city || shipment.warehouse?.city || 'Customer Doorstep';

    if (normalizedDecision === 'PASS') {
      if (!isValidTransition(shipment.status, 'PICKED_UP') || !isValidTransition('PICKED_UP', 'IN_TRANSIT_RETURN')) {
        throw new ReverseLogisticsError(400, `Cannot pass reverse QC in status "${shipment.status}".`);
      }

      const podData = {
        shipmentId,
        proofType: 'REVERSE_PICKUP_QC',
        receiverName: rider?.profile?.fullName || riderProfile?.fullName || 'Pickup Rider',
        receiverRelation: 'SELF',
        otpVerified: true,
        deliveryPhotoUrl: sanitizedPhotos[0] || null,
        photoUrls: sanitizedPhotos,
        qcPassed: true,
        qcChecklist,
        qcNotes: qcNotes || 'Doorstep reverse QC passed',
        deliveryLatitude: coords.latitude,
        deliveryLongitude: coords.longitude,
      };

      const proofOfDelivery = await db.proofOfDelivery.upsert({
        where: { shipmentId },
        update: podData,
        create: podData,
      });

      const updatedShipment = await db.logisticsShipment.update({
        where: { id: shipmentId },
        data: {
          status: 'IN_TRANSIT_RETURN',
          reverseQcStatus: 'QC_PASSED',
          reverseQcChecklist: qcChecklist,
          reverseQcNotes: qcNotes || 'Doorstep reverse QC passed',
          reverseQcPhotos: sanitizedPhotos,
          reverseQcCompletedAt: now,
          reverseQcCompletedBy: profileId,
        },
        include: { partner: true, warehouse: true, proofOfDelivery: true, runsheet: true },
      });

      await db.shipmentTrackingEvent.create({
        data: {
          shipmentId,
          status: 'PICKED_UP',
          eventName: 'REVERSE_PICKUP_QC_PASSED',
          location: locationLabel,
          latitude: coords.latitude,
          longitude: coords.longitude,
          description: `Doorstep QC passed & OTP verified by Rider ${rider?.riderCode || profileId}.`,
          source: 'DRIVER_APP',
        },
      });

      await db.shipmentTrackingEvent.create({
        data: {
          shipmentId,
          status: 'IN_TRANSIT_RETURN',
          eventName: 'IN_TRANSIT_RETURN',
          location: locationLabel,
          latitude: coords.latitude,
          longitude: coords.longitude,
          description: `Return parcel in transit to ${shipment.warehouse?.name || 'Return Hub'}.`,
          source: 'DRIVER_APP',
        },
      });

      if (shipment.pickupRequestId) {
        await db.pickupRequest.update({
          where: { id: shipment.pickupRequestId },
          data: { status: 'COMPLETED', actualPickedCount: { increment: 1 } },
        });
      }

      if (shipment.runsheetId && shipment.runsheet) {
        const nextPending = Math.max(0, Number(shipment.runsheet.pendingCount ?? 1) - 1);
        await db.deliveryRunsheet.update({
          where: { id: shipment.runsheetId },
          data: {
            deliveredCount: { increment: 1 },
            pendingCount: nextPending,
            status: nextPending === 0 ? 'PENDING_SETTLEMENT' : 'IN_PROGRESS',
          },
        });
      }

      if (rider) {
        await db.riderEarning.create({
          data: {
            riderId: rider.id,
            shipmentId,
            earningType: 'RVP_PICKUP',
            amount: REVERSE_PICKUP_COMMISSION,
            status: 'CREDITED',
            remarks: `Reverse pickup QC payout for ${shipment.awbNumber}`,
          },
        });

        await db.logisticsRider.update({
          where: { id: rider.id },
          data: {
            totalDeliveries: { increment: 1 },
            totalEarnings: { increment: REVERSE_PICKUP_COMMISSION },
          },
        });
      }

      let updatedReturn = null;
      if (shipment.returnRequestId) {
        updatedReturn = await db.returnRequest.update({
          where: { id: shipment.returnRequestId },
          data: {
            status: 'picked_up',
            qcStatus: 'PASSED',
            qcChecklist,
            qcPhotos: sanitizedPhotos,
            qcNotes: qcNotes || 'Doorstep reverse QC passed',
          },
        });
      }

      await syncShipmentToParentOrder(db, updatedShipment, 'IN_TRANSIT_RETURN');

      return {
        decision: 'PASS',
        shipment: updatedShipment,
        proofOfDelivery,
        returnRequest: updatedReturn,
      };
    }

    // REJECT path
    if (!isValidTransition(shipment.status, 'QC_REJECTED')) {
      throw new ReverseLogisticsError(400, `Cannot reject reverse QC in status "${shipment.status}".`);
    }

    const cleanReason = String(rejectionReason).trim();
    const updatedShipment = await db.logisticsShipment.update({
      where: { id: shipmentId },
      data: {
        status: 'QC_REJECTED',
        reverseQcStatus: 'QC_REJECTED',
        reverseQcChecklist: qcChecklist,
        reverseQcNotes: cleanReason,
        reverseQcPhotos: sanitizedPhotos,
        reverseQcCompletedAt: now,
        reverseQcCompletedBy: profileId,
      },
      include: { partner: true, warehouse: true, runsheet: true },
    });

    const pastAttempts = await db.deliveryAttempt.count({ where: { shipmentId } });
    const deliveryAttempt = await db.deliveryAttempt.create({
      data: {
        shipmentId,
        attemptNumber: pastAttempts + 1,
        reasonCode: 'QC_FAILED',
        driverRemarks: cleanReason,
      },
    });

    await db.shipmentTrackingEvent.create({
      data: {
        shipmentId,
        status: 'QC_REJECTED',
        eventName: 'REVERSE_PICKUP_QC_REJECTED',
        location: locationLabel,
        latitude: coords.latitude,
        longitude: coords.longitude,
        description: `Doorstep reverse pickup QC rejected: ${cleanReason}`,
        source: 'DRIVER_APP',
      },
    });

    if (shipment.pickupRequestId) {
      await db.pickupRequest.update({
        where: { id: shipment.pickupRequestId },
        data: { status: 'FAILED', failureReason: cleanReason },
      });
    }

    if (shipment.runsheetId && shipment.runsheet) {
      const nextPending = Math.max(0, Number(shipment.runsheet.pendingCount ?? 1) - 1);
      await db.deliveryRunsheet.update({
        where: { id: shipment.runsheetId },
        data: {
          failedCount: { increment: 1 },
          pendingCount: nextPending,
          status: nextPending === 0 ? 'PENDING_SETTLEMENT' : 'IN_PROGRESS',
        },
      });
    }

    let updatedReturn = null;
    if (shipment.returnRequestId) {
      updatedReturn = await db.returnRequest.update({
        where: { id: shipment.returnRequestId },
        data: {
          status: 'qc_rejected',
          qcStatus: 'REJECTED',
          qcChecklist,
          qcPhotos: sanitizedPhotos,
          qcNotes: cleanReason,
          refundEligible: false,
        },
      });
    }

    await syncShipmentToParentOrder(db, updatedShipment, 'QC_REJECTED');

    return {
      decision: 'REJECT',
      shipment: updatedShipment,
      deliveryAttempt,
      returnRequest: updatedReturn,
    };
  });
}

/**
 * Hub inbound verification for returned shipments: marks RETURNED_TO_WAREHOUSE,
 * atomically updates LogisticsWarehouseStock (availableStock vs damagedStock),
 * and unlocks ReturnRequest refund eligibility.
 */
export async function completeInboundReturnQc(
  { shipmentId, condition, warehouseId, notes, verifiedBy = 'HUB_MANAGER' },
  tx = null
) {
  if (!shipmentId) {
    throw new ReverseLogisticsError(400, 'shipmentId is required.');
  }

  const normalizedCondition = String(condition || '').trim().toUpperCase();
  if (!['RESTOCKABLE', 'DAMAGED'].includes(normalizedCondition)) {
    throw new ReverseLogisticsError(400, 'condition must be either RESTOCKABLE or DAMAGED.');
  }

  return withSerializableTx(tx, async (db) => {
    const shipment = await db.logisticsShipment.findUnique({
      where: { id: shipmentId },
      include: {
        items: true,
        warehouse: true,
        partner: true,
        returnRequest: true,
      },
    });

    if (!shipment || shipment.isDeleted) {
      throw new ReverseLogisticsError(404, 'Shipment not found.');
    }
    if (!shipment.isReverse && !['REVERSE_PICKUP', 'RTO'].includes(shipment.shipmentType) &&
        shipment.status !== 'RTO_IN_TRANSIT') {
      throw new ReverseLogisticsError(400, 'Inbound return QC requires a reverse pickup or RTO shipment.');
    }

    if (shipment.status === 'RETURNED_TO_WAREHOUSE') {
      throw new ReverseLogisticsError(400, 'Inbound return QC has already been completed for this shipment.');
    }
    const validInboundStatuses = ['IN_TRANSIT_RETURN', 'RTO_IN_TRANSIT', 'PICKED_UP', 'IN_TRANSIT'];
    if (!validInboundStatuses.includes(shipment.status)) {
      throw new ReverseLogisticsError(
        400,
        `Cannot complete inbound return QC while shipment status is "${shipment.status}".`
      );
    }
    if (!isValidTransition(shipment.status, 'RETURNED_TO_WAREHOUSE')) {
      throw new ReverseLogisticsError(
        400,
        `Invalid state transition from "${shipment.status}" to "RETURNED_TO_WAREHOUSE".`
      );
    }

    let targetWarehouseId = shipment.warehouseId;
    if (warehouseId) {
      const explicitWarehouse = await db.logisticsWarehouse.findUnique({ where: { id: warehouseId } });
      if (!explicitWarehouse) {
        throw new ReverseLogisticsError(404, `Warehouse "${warehouseId}" not found.`);
      }
      if (explicitWarehouse.isDeleted || explicitWarehouse.isActive === false) {
        throw new ReverseLogisticsError(400, `Warehouse "${warehouseId}" is inactive.`);
      }
      targetWarehouseId = explicitWarehouse.id;
    }
    const now = new Date();
    const isRestockable = normalizedCondition === 'RESTOCKABLE';

    const updatedShipment = await db.logisticsShipment.update({
      where: { id: shipmentId, status: shipment.status, hubInboundReceivedAt: null },
      data: {
        status: 'RETURNED_TO_WAREHOUSE',
        reverseQcStatus: isRestockable ? 'HUB_VERIFIED_RESTOCKABLE' : 'HUB_VERIFIED_DAMAGED',
        hubInboundDisposition: normalizedCondition,
        hubInboundNotes: notes || null,
        hubInboundReceivedAt: now,
        hubInboundVerifiedBy: verifiedBy,
        actualDeliveryDate: now,
      },
      include: { partner: true, warehouse: true, items: true },
    });

    await db.shipmentTrackingEvent.create({
      data: {
        shipmentId,
        status: 'RETURNED_TO_WAREHOUSE',
        eventName: isRestockable ? 'HUB_INBOUND_RESTOCKED' : 'HUB_INBOUND_DAMAGED',
        location: shipment.warehouse?.name || 'Return Hub',
        description: `Inbound return QC completed (${normalizedCondition}).${notes ? ` Notes: ${notes}` : ''}`,
        source: 'ADMIN_MANUAL',
      },
    });

    // Aggregate quantities per productId and update warehouse stock atomically
    let itemsToProcess = Array.isArray(shipment.items) ? shipment.items : [];
    if (itemsToProcess.length === 0 && shipment.orderId && typeof db.order?.findUnique === 'function') {
      const ord = await db.order.findUnique({
        where: { id: shipment.orderId },
        include: { items: true },
      });
      itemsToProcess = ord?.items || [];
    }

    const qtyByProduct = new Map();
    for (const item of itemsToProcess) {
      const pid = item?.productId;
      const qty = Math.max(0, parseInt(item?.quantity, 10) || 0);
      if (!pid || qty <= 0) continue;
      qtyByProduct.set(pid, (qtyByProduct.get(pid) || 0) + qty);
    }

    const stockUpdates = [];
    for (const [productId, qty] of qtyByProduct.entries()) {
      const stockField = isRestockable ? 'availableStock' : 'damagedStock';
      const existingRow = await db.logisticsWarehouseStock.findFirst({
        where: { warehouseId: targetWarehouseId, productId },
      });

      let updatedStock;
      if (existingRow) {
        updatedStock = await db.logisticsWarehouseStock.update({
          where: { id: existingRow.id },
          data: { [stockField]: { increment: qty } },
        });
      } else {
        updatedStock = await db.logisticsWarehouseStock.upsert({
          where: {
            warehouseId_productId_bin: {
              warehouseId: targetWarehouseId,
              productId,
              bin: 'Bin-01',
            },
          },
          update: { [stockField]: { increment: qty } },
          create: {
            warehouseId: targetWarehouseId,
            productId,
            bin: 'Bin-01',
            availableStock: isRestockable ? qty : 0,
            reservedStock: 0,
            damagedStock: isRestockable ? 0 : qty,
          },
        });
      }
      stockUpdates.push(updatedStock);
    }

    let updatedReturn = null;
    if (shipment.returnRequestId) {
      const isAlreadyRefunded = shipment.returnRequest?.status === 'refunded';
      updatedReturn = await db.returnRequest.update({
        where: { id: shipment.returnRequestId },
        data: {
          ...(isAlreadyRefunded ? {} : { status: 'received_at_hub' }),
          qcStatus: isRestockable ? 'HUB_RESTOCKABLE' : 'HUB_DAMAGED',
          refundEligible: true,
          hubReceivedAt: now,
          qcNotes: notes || shipment.reverseQcNotes || null,
        },
      });
    }

    if (isRestockable && shipment.orderId) {
      await restoreCatalogStockInTx(db, shipment.orderId, shipment.items?.length ? shipment.items : undefined);
    }

    await syncShipmentToParentOrder(db, updatedShipment, 'RETURNED_TO_WAREHOUSE');

    return {
      condition: normalizedCondition,
      shipment: updatedShipment,
      stockUpdates,
      returnRequest: updatedReturn,
    };
  });
}
