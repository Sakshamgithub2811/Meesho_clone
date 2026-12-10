import prisma from '../../config/prisma.js';
import {
  calculateShippingRates,
  calculateServerShippingQuote,
  checkPincodeServiceability,
} from '../../services/logistics/rateEngine.service.js';
import {
  logDeliveryAttempt,
  resolveNdrException,
  submitProofOfDelivery as recordProofOfDelivery,
} from '../../services/logistics/ndr.service.js';

/**
 * GET /api/logistics/dashboard
 * Real-time Supply Chain KPIs, status distribution, and recent tracking activity
 */
export const getLogisticsDashboard = async (req, res) => {
  try {
    const [
      totalShipments,
      statusGroups,
      activeWarehouses,
      activePartners,
      openNdrCount,
      pendingPickups,
      manifestCount,
      documentCount,
      expenseAgg,
      recentEvents,
      unfulfilledOrdersCount,
    ] = await Promise.all([
      prisma.logisticsShipment.count({ where: { isDeleted: false } }),
      prisma.logisticsShipment.groupBy({
        by: ['status'],
        where: { isDeleted: false },
        _count: { status: true },
      }),
      prisma.logisticsWarehouse.count({ where: { isDeleted: false, isActive: true } }),
      prisma.logisticsPartner.count({ where: { status: 'ACTIVE' } }),
      prisma.deliveryAttempt.count({ where: { customerAction: null } }),
      prisma.pickupRequest.count({ where: { status: { in: ['REQUESTED', 'CONFIRMED'] } } }),
      prisma.dispatchManifest.count(),
      prisma.logisticsDocument.count(),
      prisma.logisticsShipment.aggregate({
        where: { isDeleted: false },
        _sum: { estimatedShippingCost: true, codAmount: true },
      }),
      prisma.shipmentTrackingEvent.findMany({
        take: 10,
        orderBy: { eventTime: 'desc' },
        include: {
          shipment: {
            select: { shipmentNumber: true, awbNumber: true, status: true },
          },
        },
      }),
      prisma.order.count({
        where: {
          orderStatus: { in: ['ORDERED', 'CONFIRMED'] },
          logisticsShipments: { none: { isDeleted: false, status: { notIn: ['CANCELLED'] } } },
        },
      }),
    ]);

    const statusBreakdown = {};
    statusGroups.forEach((g) => {
      statusBreakdown[g.status] = g._count.status;
    });

    const delivered = statusBreakdown.DELIVERED || 0;
    const inTransit =
      (statusBreakdown.PICKED_UP || 0) +
      (statusBreakdown.IN_TRANSIT || 0) +
      (statusBreakdown.REACHED_DESTINATION_HUB || 0) +
      (statusBreakdown.OUT_FOR_DELIVERY || 0);
    const readyToShip =
      (statusBreakdown.ORDER_CONFIRMED || 0) +
      (statusBreakdown.READY_FOR_DISPATCH || 0) +
      (statusBreakdown.PICKUP_SCHEDULED || 0);
    const ndrOrRto =
      (statusBreakdown.DELIVERY_ATTEMPTED || 0) +
      (statusBreakdown.DELIVERY_FAILED || 0) +
      (statusBreakdown.RTO_INITIATED || 0) +
      (statusBreakdown.RTO_IN_TRANSIT || 0);

    return res.status(200).json({
      success: true,
      data: {
        kpis: {
          totalShipments,
          unfulfilledOrdersCount,
          readyToShip,
          inTransit,
          delivered,
          ndrOrRto,
          openNdrCount,
          activeWarehouses,
          activePartners,
          pendingPickups,
          manifestCount,
          documentCount,
          totalEstimatedFreight: Math.round((expenseAgg._sum.estimatedShippingCost || 0) * 100) / 100,
          totalCodExposure: Math.round((expenseAgg._sum.codAmount || 0) * 100) / 100,
        },
        statusBreakdown,
        recentEvents,
      },
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * GET /api/logistics/orders/pending-fulfillment
 * Lists customer orders that do not yet have an active LogisticsShipment
 */
export const getUnfulfilledOrders = async (req, res) => {
  try {
    const orders = await prisma.order.findMany({
      where: {
        orderStatus: { in: ['ORDERED', 'CONFIRMED'] },
        logisticsShipments: {
          none: {
            isDeleted: false,
            status: { notIn: ['CANCELLED', 'RETURNED_TO_WAREHOUSE'] },
          },
        },
      },
      take: 50,
      orderBy: { createdAt: 'desc' },
      include: {
        user: { select: { id: true, fullName: true, email: true, phone: true } },
        items: {
          include: {
            product: { select: { id: true, title: true, price: true, images: true } },
          },
        },
      },
    });

    return res.status(200).json({ success: true, count: orders.length, data: orders });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * POST /api/logistics/rates/calculate
 */
export const calculateRatesController = async (req, res) => {
  try {
    const { originPincode, destPincode, weightKg, dimensionsCm, paymentMethod, orderAmount } = req.body;
    const result = await calculateShippingRates({
      originPincode,
      destPincode,
      weightKg,
      dimensionsCm,
      paymentMethod,
      orderAmount,
    });

    return res.status(200).json({ success: true, data: result });
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message });
  }
};

/**
 * POST /api/logistics/public/shipping-quote
 * Public checkout shipping quote powered by PlatformSettingsConfig + LogisticsRateCard
 */
export const calculatePublicShippingQuoteController = async (req, res) => {
  try {
    const {
      destinationPincode,
      destPincode,
      pincode,
      originPincode,
      subtotal,
      orderAmount,
      weightKg,
      paymentMethod,
    } = req.body || {};

    const quote = await calculateServerShippingQuote(prisma, {
      destinationPincode: destinationPincode || destPincode || pincode,
      originPincode,
      subtotal: subtotal ?? orderAmount ?? 0,
      weightKg: weightKg ?? 0.5,
      paymentMethod: paymentMethod || 'PREPAID',
    });

    return res.status(200).json({ success: true, data: quote });
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message });
  }
};

/**
 * GET /api/logistics/pincodes/check/:pincode
 */
export const checkPincodeController = async (req, res) => {
  try {
    const { pincode } = req.params;
    const result = await checkPincodeServiceability(pincode);
    return res.status(200).json({ success: true, data: result });
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message });
  }
};

/**
 * GET /api/logistics/pincodes
 */
export const getServiceablePincodes = async (req, res) => {
  try {
    const { search } = req.query;
    const where = {};
    if (search && search.trim()) {
      const q = search.trim();
      where.OR = [
        { pincode: { contains: q } },
        { city: { contains: q, mode: 'insensitive' } },
        { state: { contains: q, mode: 'insensitive' } },
      ];
    }

    const pincodes = await prisma.logisticsServiceablePincode.findMany({
      where,
      take: 100,
      orderBy: { pincode: 'asc' },
      include: { partner: { select: { id: true, name: true, partnerCode: true } } },
    });

    return res.status(200).json({ success: true, count: pincodes.length, data: pincodes });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * GET /api/logistics/partners
 */
export const getPartners = async (req, res) => {
  try {
    const partners = await prisma.logisticsPartner.findMany({
      orderBy: { createdAt: 'asc' },
      include: {
        rateCards: { orderBy: { zone: 'asc' } },
        _count: { select: { shipments: true, serviceablePincodes: true, manifests: true } },
      },
    });
    return res.status(200).json({ success: true, count: partners.length, data: partners });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * PATCH /api/logistics/partners/:id/status
 */
export const togglePartnerStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const { status } = req.body;
    const partner = await prisma.logisticsPartner.update({
      where: { id },
      data: { status: status || 'ACTIVE' },
    });
    return res.status(200).json({ success: true, data: partner });
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message });
  }
};

/**
 * GET /api/logistics/pickups
 */
export const getPickupRequests = async (req, res) => {
  try {
    const pickups = await prisma.pickupRequest.findMany({
      orderBy: { createdAt: 'desc' },
      include: {
        warehouse: true,
        partner: true,
      },
    });
    return res.status(200).json({ success: true, count: pickups.length, data: pickups });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * POST /api/logistics/pickups
 */
export const schedulePickupRequest = async (req, res) => {
  try {
    const { warehouseId, partnerId, scheduledDate, pickupSlot = '14:00 - 18:00', expectedPackageCount = 1 } = req.body;
    if (!warehouseId || !partnerId || !scheduledDate) {
      return res.status(400).json({
        success: false,
        message: 'warehouseId, partnerId, and scheduledDate are required.',
      });
    }

    const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const pickupRequestNumber = `PKP-${dateStr}-${Math.floor(1000 + Math.random() * 9000)}`;

    const pickup = await prisma.pickupRequest.create({
      data: {
        pickupRequestNumber,
        warehouseId,
        partnerId,
        scheduledDate: new Date(scheduledDate),
        pickupSlot,
        expectedPackageCount: parseInt(expectedPackageCount, 10) || 1,
        status: 'REQUESTED',
      },
      include: { warehouse: true, partner: true },
    });

    return res.status(201).json({ success: true, message: 'Pickup scheduled successfully!', data: pickup });
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message });
  }
};

/**
 * PATCH /api/logistics/pickups/:id/status
 */
export const updatePickupStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const { status, actualPickedCount, failureReason } = req.body;

    const updated = await prisma.pickupRequest.update({
      where: { id },
      data: {
        ...(status ? { status } : {}),
        ...(actualPickedCount !== undefined ? { actualPickedCount: parseInt(actualPickedCount, 10) } : {}),
        ...(failureReason !== undefined ? { failureReason } : {}),
      },
      include: { warehouse: true, partner: true },
    });

    return res.status(200).json({ success: true, data: updated });
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message });
  }
};

/**
 * GET /api/logistics/ndr
 */
export const getNdrQueue = async (req, res) => {
  try {
    const attempts = await prisma.deliveryAttempt.findMany({
      orderBy: { createdAt: 'desc' },
      include: {
        shipment: {
          include: {
            partner: { select: { id: true, name: true, partnerCode: true } },
            warehouse: { select: { id: true, name: true, city: true } },
          },
        },
      },
    });

    return res.status(200).json({ success: true, count: attempts.length, data: attempts });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * POST /api/logistics/ndr/attempts
 */
export const logFailedDeliveryAttempt = async (req, res) => {
  try {
    const { shipmentId, reasonCode, driverRemarks, rescheduledDate } = req.body;
    if (!shipmentId) {
      return res.status(400).json({ success: false, message: 'shipmentId is required.' });
    }

    const result = await logDeliveryAttempt({ shipmentId, reasonCode, driverRemarks, rescheduledDate });
    return res.status(201).json({
      success: true,
      message: result.autoRtoTriggered
        ? 'Max 3 delivery attempts reached — RTO automatically initiated!'
        : `Delivery attempt #${result.attempt.attemptNumber} logged in NDR Desk.`,
      data: result,
    });
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message });
  }
};

/**
 * POST /api/logistics/ndr/resolve
 */
export const resolveNdrCase = async (req, res) => {
  try {
    const { attemptId, shipmentId, customerAction, rescheduledDate, updatedAddress, remarks } = req.body;
    if (!shipmentId && !attemptId) {
      return res.status(400).json({ success: false, message: 'shipmentId or attemptId is required.' });
    }

    let resolvedShipmentId = shipmentId;
    if (!resolvedShipmentId && attemptId) {
      const attempt = await prisma.deliveryAttempt.findUnique({ where: { id: attemptId }, select: { shipmentId: true } });
      if (!attempt) return res.status(404).json({ success: false, message: 'Delivery attempt not found.' });
      resolvedShipmentId = attempt.shipmentId;
    }

    const result = await resolveNdrException({
      attemptId,
      shipmentId: resolvedShipmentId,
      customerAction,
      rescheduledDate,
      updatedAddress,
      remarks,
    });

    return res.status(200).json({
      success: true,
      message:
        customerAction === 'RETURN_CONFIRMED'
          ? 'RTO confirmed and shipment transitioned to RTO_INITIATED.'
          : 'Re-attempt scheduled! Shipment moved back to OUT_FOR_DELIVERY.',
      data: result,
    });
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message });
  }
};

/**
 * POST /api/logistics/shipments/:id/pod
 */
export const submitProofOfDelivery = async (req, res) => {
  try {
    const { id } = req.params;
    const { receiverName, receiverRelation, receiverPhone, otpVerified } = req.body;
    const result = await recordProofOfDelivery({
      shipmentId: id,
      receiverName,
      receiverRelation,
      receiverPhone,
      otpVerified,
    });

    return res.status(200).json({
      success: true,
      message: 'Proof of Delivery recorded and shipment marked DELIVERED!',
      data: result,
    });
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message });
  }
};

/**
 * GET /api/logistics/documents
 * Lists all generated shipping labels & manifests
 */
export const getAllDocuments = async (req, res) => {
  try {
    const documents = await prisma.logisticsDocument.findMany({
      take: 100,
      orderBy: { createdAt: 'desc' },
      include: {
        shipment: { select: { shipmentNumber: true, awbNumber: true, orderId: true } },
        manifest: { select: { manifestNumber: true, totalShipments: true } },
      },
    });
    return res.status(200).json({ success: true, count: documents.length, data: documents });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};
