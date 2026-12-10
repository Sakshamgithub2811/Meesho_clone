import prisma from '../../config/prisma.js';
import {
  createDeliveryRunsheet,
  completeDeliveryWithOtp,
  failDeliveryFromRider,
  settleRunsheetCash,
} from '../../services/logistics/runsheet.service.js';
import {
  submitRiderReversePickupQc,
  completeInboundReturnQc,
  assignReverseShipmentToRider,
} from '../../services/logistics/reverseLogistics.service.js';
import {
  maskPhoneNumber,
  getVirtualPilotNumber,
  initiateCallBridge,
} from '../../services/telephony.service.js';

/**
 * Strips deliveryOtp before returning shipment payloads to the Rider App
 */
function sanitizeShipmentForRider(s) {
  if (!s) return s;
  const { deliveryOtp, ...safe } = s;
  const addr = typeof safe.shippingAddressSnapshot === 'object' && safe.shippingAddressSnapshot !== null
    ? safe.shippingAddressSnapshot
    : {};
  const isReverse = Boolean(safe.isReverse || safe.shipmentType === 'REVERSE_PICKUP');
  return {
    ...safe,
    isReverse,
    shipmentType: safe.shipmentType || 'FORWARD',
    requiresOtp: true,
    returnReason: safe.returnRequest?.reason || null,
    returnImages: safe.returnRequest?.images || [],
    pickupSlot: safe.pickupRequest?.pickupSlot || null,
    maskedCustomerPhone: maskPhoneNumber(addr.phone || ''),
    virtualHelpline: getVirtualPilotNumber(),
    shippingAddressSnapshot: {
      ...addr,
      phone: maskPhoneNumber(addr.phone || ''),
    },
  };
}

/**
 * POST /api/logistics/runsheets
 * Hub Manager creates DRS & assigns parcels to an approved rider
 */
export const createRunsheetController = async (req, res) => {
  try {
    const { warehouseId, riderId, shipmentIds } = req.body;
    const result = await createDeliveryRunsheet({
      warehouseId,
      riderId,
      shipmentIds,
      managerEmail: req.user?.email || 'HUB_MANAGER',
    });
    return res.status(201).json({
      success: true,
      message: `Delivery Runsheet ${result.runsheet.runsheetNumber} created for ${result.assignedCount} parcel(s).`,
      data: result,
    });
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message });
  }
};

/**
 * GET /api/logistics/runsheets
 */
export const listRunsheetsController = async (req, res) => {
  try {
    const { status, warehouseId, riderId } = req.query;
    const where = {};
    if (status && status !== 'ALL') where.status = status;
    if (warehouseId) where.warehouseId = warehouseId;
    if (riderId) where.riderId = riderId;

    const runsheets = await prisma.deliveryRunsheet.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      include: {
        warehouse: { select: { id: true, name: true, warehouseCode: true, city: true } },
        rider: {
          include: { profile: { select: { fullName: true, phone: true, email: true } } },
        },
        shipments: {
          select: {
            id: true,
            shipmentNumber: true,
            awbNumber: true,
            status: true,
            paymentMethod: true,
            codAmount: true,
            deliveryOtp: true,
          },
        },
      },
    });

    return res.status(200).json({ success: true, count: runsheets.length, data: runsheets });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * POST /api/logistics/runsheets/:id/settle
 * Hub Manager verifies cash deposit & closes DRS
 */
export const settleRunsheetController = async (req, res) => {
  try {
    const { id } = req.params;
    const { settledAmount, notes } = req.body;
    const result = await settleRunsheetCash({
      runsheetId: id,
      settledAmount,
      managerEmail: req.user?.email || 'HUB_MANAGER',
      notes,
    });
    return res.status(200).json({
      success: true,
      message: `Runsheet ${result.runsheetNumber} settled & closed.`,
      data: result,
    });
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message });
  }
};

/**
 * GET /api/logistics/rider/me
 * Rider App Home Payload: Rider Profile + Active Runsheet Parcels + Earnings & Cash Ledger
 * (Strictly omits customer 4-digit deliveryOtp so OTP verification cannot be bypassed!)
 */
export const getMyRiderDashboard = async (req, res) => {
  try {
    const profileId = req.user.id;
    const rider = await prisma.logisticsRider.findUnique({
      where: { profileId },
      include: {
        profile: { select: { id: true, fullName: true, email: true, phone: true } },
        assignedWarehouse: true,
        earnings: { take: 20, orderBy: { createdAt: 'desc' } },
        cashTransactions: { take: 20, orderBy: { createdAt: 'desc' } },
      },
    });

    if (!rider) {
      return res.status(404).json({ success: false, message: 'Rider profile not found.' });
    }

    const activeRunsheets = await prisma.deliveryRunsheet.findMany({
      where: { riderId: rider.id, status: { not: 'CLOSED_SETTLED' } },
      orderBy: { createdAt: 'desc' },
      include: {
        warehouse: { select: { name: true, city: true, addressLine1: true, phone: true } },
        shipments: {
          orderBy: { createdAt: 'asc' },
          include: {
            items: { include: { product: { select: { title: true, images: true } } } },
            deliveryAttempts: { orderBy: { attemptNumber: 'desc' } },
            returnRequest: { select: { id: true, reason: true, status: true, images: true, qcStatus: true } },
            pickupRequest: { select: { id: true, pickupRequestNumber: true, scheduledDate: true, pickupSlot: true, pickupType: true } },
          },
        },
      },
    });

    const sanitizedRunsheets = activeRunsheets.map((rs) => ({
      ...rs,
      shipments: (rs.shipments || []).map(sanitizeShipmentForRider),
    }));

    // Active assigned tasks directly on rider (in case unassigned to a runsheet)
    const activeParcels = await prisma.logisticsShipment.findMany({
      where: {
        assignedDriverId: profileId,
        isDeleted: false,
        status: { in: ['OUT_FOR_DELIVERY', 'DELIVERY_ATTEMPTED', 'PICKUP_SCHEDULED', 'PICKED_UP'] },
      },
      include: {
        items: { include: { product: { select: { title: true, images: true } } } },
        deliveryAttempts: { orderBy: { attemptNumber: 'desc' } },
        runsheet: { select: { runsheetNumber: true, runsheetType: true, status: true } },
        returnRequest: { select: { id: true, reason: true, status: true, images: true, qcStatus: true } },
        pickupRequest: { select: { id: true, pickupRequestNumber: true, scheduledDate: true, pickupSlot: true, pickupType: true } },
      },
      orderBy: { updatedAt: 'desc' },
    });

    const completedHistory = await prisma.logisticsShipment.findMany({
      where: {
        assignedDriverId: profileId,
        isDeleted: false,
        status: { in: ['DELIVERED', 'IN_TRANSIT_RETURN', 'QC_REJECTED', 'RTO_INITIATED', 'RETURNED_TO_WAREHOUSE'] },
      },
      take: 25,
      orderBy: { updatedAt: 'desc' },
      include: {
        proofOfDelivery: true,
        returnRequest: { select: { id: true, reason: true, status: true, qcStatus: true } },
      },
    });

    return res.status(200).json({
      success: true,
      data: {
        rider,
        activeRunsheets: sanitizedRunsheets,
        activeParcels: activeParcels.map(sanitizeShipmentForRider),
        completedHistory: completedHistory.map(sanitizeShipmentForRider),
      },
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * PATCH /api/logistics/rider/shift
 * Rider Online/Offline Toggle + Live GPS update
 */
export const toggleRiderShift = async (req, res) => {
  try {
    const profileId = req.user.id;
    const { isOnline, latitude, longitude } = req.body;

    const rider = await prisma.logisticsRider.findUnique({ where: { profileId } });
    if (!rider) {
      return res.status(404).json({ success: false, message: 'Rider profile not found.' });
    }
    if (rider.kycStatus !== 'APPROVED' && isOnline === true) {
      return res.status(403).json({
        success: false,
        message: 'Cannot go online until your KYC is verified & approved by Hub Manager.',
      });
    }

    const updated = await prisma.logisticsRider.update({
      where: { id: rider.id },
      data: {
        ...(isOnline !== undefined ? { isOnline: Boolean(isOnline) } : {}),
        ...(latitude !== undefined ? { currentLatitude: Number(latitude) } : {}),
        ...(longitude !== undefined ? { currentLongitude: Number(longitude) } : {}),
        lastLocationAt: new Date(),
      },
    });

    return res.status(200).json({
      success: true,
      message: `Shift status: ${updated.isOnline ? 'ONLINE' : 'OFFLINE'}`,
      data: updated,
    });
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message });
  }
};

/**
 * POST /api/logistics/rider/shipments/:id/deliver
 * Rider completes doorstep delivery with Compulsory 4-Digit OTP + Geo-tagged POD
 */
export const deliverParcelWithOtpController = async (req, res) => {
  try {
    const { id } = req.params;
    const {
      otp,
      receiverName,
      receiverRelation,
      receiverPhone,
      signatureImageUrl,
      deliveryPhotoUrl,
      latitude,
      longitude,
    } = req.body;

    const result = await completeDeliveryWithOtp({
      shipmentId: id,
      riderProfileId: req.user.id,
      otp,
      receiverName,
      receiverRelation,
      receiverPhone,
      signatureImageUrl,
      deliveryPhotoUrl,
      latitude,
      longitude,
    });

    return res.status(200).json({
      success: true,
      message: `Parcel delivered! OTP Verified & ₹${result.earningCredited} credited to your wallet.`,
      data: result,
    });
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message });
  }
};

/**
 * POST /api/logistics/rider/shipments/:id/ndr
 * Rider logs Failed Delivery Attempt (NDR)
 */
export const failParcelFromRiderController = async (req, res) => {
  try {
    const { id } = req.params;
    const { reasonCode, driverRemarks, latitude, longitude } = req.body;

    const result = await failDeliveryFromRider({
      shipmentId: id,
      riderProfileId: req.user.id,
      reasonCode,
      driverRemarks,
      latitude,
      longitude,
    });

    return res.status(200).json({
      success: true,
      message: result.autoRtoTriggered
        ? 'Max 3 attempts reached — parcel flagged for RTO return to hub.'
        : `NDR Attempt #${result.attemptNumber} logged.`,
      data: result,
    });
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message });
  }
};

/**
 * POST /api/v1/logistics/rider/reverse-pickup/:shipmentId/qc
 * Rider submits doorstep reverse pickup QC (PASS with OTP + checklist + photos OR REJECT with reason)
 */
export const submitReversePickupQcController = async (req, res) => {
  try {
    const shipmentId = req.params.shipmentId || req.params.id;
    const {
      otp,
      decision,
      qcChecklist,
      qcPhotos,
      qcNotes,
      rejectionReason,
      geoLocation,
      latitude,
      longitude,
    } = req.body || {};

    const result = await submitRiderReversePickupQc({
      riderProfile: req.user,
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
    });

    return res.status(200).json({
      success: true,
      message:
        result.decision === 'PASS'
          ? 'Reverse pickup QC passed! Shipment is in transit back to hub.'
          : 'Reverse pickup rejected at doorstep and reason logged.',
      data: result,
    });
  } catch (error) {
    return res.status(error?.statusCode || 400).json({
      success: false,
      message: error.message,
    });
  }
};

/**
 * POST /api/v1/logistics/returns/:shipmentId/inbound-qc
 * Hub/Warehouse Manager verifies returned parcel condition and updates warehouse stock
 */
export const completeInboundReturnQcController = async (req, res) => {
  try {
    const shipmentId = req.params.shipmentId || req.params.id;
    const { condition, warehouseId, notes } = req.body || {};

    const result = await completeInboundReturnQc({
      shipmentId,
      condition,
      warehouseId,
      notes,
      verifiedBy: req.user?.email || req.user?.id || 'HUB_MANAGER',
    });

    return res.status(200).json({
      success: true,
      message: `Inbound return QC completed (${result.condition}). Return marked eligible for refund.`,
      data: result,
    });
  } catch (error) {
    return res.status(error?.statusCode || 400).json({
      success: false,
      message: error.message,
    });
  }
};

/**
 * POST /api/v1/logistics/returns/assign-runsheet
 * Logistics/Hub Manager dispatches a reverse pickup shipment to a rider runsheet
 */
export const assignReverseRunsheetController = async (req, res) => {
  try {
    const { shipmentId, riderId, warehouseId, runsheetId } = req.body || {};
    const result = await assignReverseShipmentToRider({
      shipmentId,
      riderId,
      warehouseId,
      runsheetId,
    });

    return res.status(200).json({
      success: true,
      message: `Reverse pickup assigned to runsheet ${result.runsheet.runsheetNumber}.`,
      data: result,
    });
  } catch (error) {
    return res.status(error?.statusCode || 400).json({
      success: false,
      message: error.message,
    });
  }
};

/**
 * POST /api/logistics/rider/shipments/:id/call
 * Initiates Masked Virtual Number Call Bridge to Customer without exposing buyer mobile number
 */
export const initiateMaskedBuyerCall = async (req, res) => {
  try {
    const { id } = req.params;
    const shipment = await prisma.logisticsShipment.findUnique({
      where: { id },
      include: { order: { include: { user: { select: { phone: true } } } } },
    });

    if (!shipment) return res.status(404).json({ success: false, message: 'Shipment not found.' });
    if (shipment.assignedDriverId !== req.user.id) {
      return res.status(403).json({ success: false, message: 'Forbidden: Not assigned to your runsheet.' });
    }

    const riderProfile = await prisma.profile.findUnique({ where: { id: req.user.id } });
    const addr = typeof shipment.shippingAddressSnapshot === 'object' && shipment.shippingAddressSnapshot !== null
      ? shipment.shippingAddressSnapshot
      : {};
    const customerPhone = addr.phone || shipment.order?.user?.phone || '';

    const bridge = await initiateCallBridge({
      driverPhone: riderProfile?.phone || '9800000000',
      customerPhone,
      orderId: shipment.orderId,
      driverId: req.user.id,
    });

    return res.status(200).json({
      success: true,
      message: 'Secure Masked Call Bridge initialized',
      data: {
        ...bridge,
        maskedCustomerNumber: maskPhoneNumber(customerPhone),
        virtualHelpline: getVirtualPilotNumber(),
      },
    });
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message });
  }
};

/**
 * GET /api/logistics/public/track/:awb
 * Public Buyer Shipment Tracker (No auth required; masks personal details & reveals Delivery OTP ONLY if buyer phone verified)
 */
export const publicTrackByAwb = async (req, res) => {
  try {
    const { awb } = req.params;
    const { phoneLast4 } = req.query;

    const shipment = await prisma.logisticsShipment.findFirst({
      where: {
        OR: [{ awbNumber: awb }, { shipmentNumber: awb }],
        isDeleted: false,
      },
      include: {
        partner: { select: { name: true, partnerCode: true, serviceType: true } },
        warehouse: { select: { name: true, city: true, state: true } },
        assignedDriver: { select: { fullName: true } },
        trackingEvents: { orderBy: { eventTime: 'desc' } },
        proofOfDelivery: {
          select: { receiverName: true, receiverRelation: true, otpVerified: true, deliveredAt: true },
        },
        items: { include: { product: { select: { title: true, images: true } } } },
      },
    });

    if (!shipment) {
      return res.status(404).json({ success: false, message: 'No shipment found for this AWB or Shipment ID.' });
    }

    const addr = typeof shipment.shippingAddressSnapshot === 'object' && shipment.shippingAddressSnapshot !== null
      ? shipment.shippingAddressSnapshot
      : {};

    const cleanPhone = String(addr.phone || '').replace(/\D/g, '');
    const actualLast4 = cleanPhone.slice(-4);
    const isPhoneVerified = Boolean(phoneLast4 && actualLast4 && String(phoneLast4).trim() === actualLast4);

    return res.status(200).json({
      success: true,
      data: {
        shipmentNumber: shipment.shipmentNumber,
        awbNumber: shipment.awbNumber,
        status: shipment.status,
        shippingMode: shipment.shippingMode,
        paymentMethod: shipment.paymentMethod,
        codAmount: shipment.codAmount,
        estimatedDeliveryDate: shipment.estimatedDeliveryDate,
        actualDeliveryDate: shipment.actualDeliveryDate,
        partner: shipment.partner,
        originHub: shipment.warehouse,
        riderName: shipment.assignedDriver?.fullName || null,
        destinationSummary: {
          city: addr.city || 'India',
          state: addr.state || '',
          pincode: addr.pincode || addr.pin || '',
          recipientHint: addr.fullName ? `${addr.fullName.slice(0, 2)}***` : 'Buyer',
          maskedPhone: maskPhoneNumber(addr.phone || ''),
        },
        otpRequiredOnDelivery: true,
        otpUnlocked: isPhoneVerified,
        deliveryOtp: isPhoneVerified && shipment.status === 'OUT_FOR_DELIVERY' ? shipment.deliveryOtp : null,
        items: shipment.items.map((it) => ({
          title: it.product?.title || 'Package Item',
          quantity: it.quantity,
          image: it.product?.images?.[0] || null,
        })),
        proofOfDelivery: shipment.proofOfDelivery,
        trackingEvents: shipment.trackingEvents,
      },
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};
