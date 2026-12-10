import prisma from '../../config/prisma.js';
import {
  resolveOrderAffiliateSettlement,
  awardReferralBonusOnDeliveryInTx,
  clawbackAffiliateMarginInTx,
} from '../../utils/affiliateSettlement.util.js';

// Strict directed state graph
export const ALLOWED_STATUS_TRANSITIONS = {
  ORDER_CONFIRMED: ['AWAITING_FULFILLMENT', 'READY_FOR_DISPATCH', 'PICKUP_SCHEDULED', 'CANCELLED'],
  AWAITING_FULFILLMENT: ['READY_FOR_DISPATCH', 'CANCELLED'],
  READY_FOR_DISPATCH: ['PICKUP_SCHEDULED', 'PICKED_UP', 'CANCELLED'],
  PICKUP_SCHEDULED: ['PICKED_UP', 'IN_TRANSIT_RETURN', 'READY_FOR_DISPATCH', 'QC_REJECTED', 'CANCELLED'],
  PICKED_UP: ['IN_TRANSIT', 'IN_TRANSIT_RETURN', 'RETURNED_TO_WAREHOUSE', 'CANCELLED'],
  IN_TRANSIT: ['REACHED_DESTINATION_HUB', 'OUT_FOR_DELIVERY', 'RETURNED_TO_WAREHOUSE', 'DELAYED'],
  IN_TRANSIT_RETURN: ['RETURNED_TO_WAREHOUSE', 'CANCELLED'],
  REACHED_DESTINATION_HUB: ['OUT_FOR_DELIVERY', 'DELAYED'],
  OUT_FOR_DELIVERY: ['DELIVERED', 'DELIVERY_ATTEMPTED', 'DELIVERY_FAILED'],
  DELIVERY_ATTEMPTED: ['OUT_FOR_DELIVERY', 'RTO_INITIATED'],
  DELIVERY_FAILED: ['OUT_FOR_DELIVERY', 'RTO_INITIATED'],
  QC_REJECTED: ['PICKUP_SCHEDULED', 'CANCELLED'],
  RTO_INITIATED: ['RTO_IN_TRANSIT'],
  RTO_IN_TRANSIT: ['RETURNED_TO_WAREHOUSE'],
  RETURNED_TO_WAREHOUSE: [], // Terminal
  DELIVERED: ['RETURN_REQUESTED'],
  CANCELLED: [], // Terminal
};

// Map logistics status to parent Order status (forward & shared states)
export const LOGISTICS_TO_ORDER_STATUS_MAP = {
  ORDER_CONFIRMED: 'CONFIRMED',
  READY_FOR_DISPATCH: 'CONFIRMED',
  PICKED_UP: 'SHIPPED',
  IN_TRANSIT: 'SHIPPED',
  IN_TRANSIT_RETURN: 'RETURN_REQUESTED',
  REACHED_DESTINATION_HUB: 'SHIPPED',
  OUT_FOR_DELIVERY: 'OUT_FOR_DELIVERY',
  DELIVERED: 'DELIVERY_CONFIRMED', // Triggers DELIVERED
  DELIVERY_ATTEMPTED: 'OUT_FOR_DELIVERY',
  QC_REJECTED: 'RETURN_REQUESTED',
  RTO_INITIATED: 'RETURN_REQUESTED',
  RETURNED_TO_WAREHOUSE: 'RETURNED',
  CANCELLED: 'CANCELLED',
};

/**
 * Validates whether a state hop is legal
 */
export function isValidTransition(currentStatus, targetStatus) {
  if (currentStatus === targetStatus) return true;
  const allowed = ALLOWED_STATUS_TRANSITIONS[currentStatus] || [];
  return allowed.includes(targetStatus);
}

/**
 * Synchronizes parent Order status and shippingAddress JSON
 */
export async function syncShipmentToParentOrder(tx, shipment, targetStatus) {
  const db = tx || prisma;
  const isReverseShipment = Boolean(shipment.isReverse || shipment.shipmentType === 'REVERSE_PICKUP');
  const mappedOrderStatus = isReverseShipment && targetStatus === 'PICKUP_SCHEDULED'
    ? 'RETURN_REQUESTED'
    : LOGISTICS_TO_ORDER_STATUS_MAP[targetStatus];
  if (!mappedOrderStatus || !shipment.orderId) return;

  const currentOrder = await db.order.findUnique({
    where: { id: shipment.orderId },
    select: {
      id: true,
      userId: true,
      orderStatus: true,
      shippingAddress: true,
      paymentMethod: true,
      paymentStatus: true,
    },
  });

  if (!currentOrder) return;

  const existingAddr = typeof currentOrder.shippingAddress === 'object' && currentOrder.shippingAddress !== null
    ? currentOrder.shippingAddress
    : {};

  const updatedAddress = {
    ...existingAddr,
    courier: shipment.partner?.name || existingAddr.courier || 'Delhivery',
    awb: shipment.awbNumber || existingAddr.awb,
    trackingNumber: shipment.awbNumber || existingAddr.trackingNumber,
    trackingUrl: shipment.partner?.trackingUrlTemplate
      ? shipment.partner.trackingUrlTemplate.replace('{AWB}', shipment.awbNumber)
      : existingAddr.trackingUrl,
    shippingStatus: targetStatus,
    lastUpdated: new Date().toISOString(),
  };

  const updateData = {
    shippingAddress: updatedAddress,
  };

  const isAlreadyRefunded =
    currentOrder.orderStatus === 'REFUNDED' && targetStatus === 'RETURNED_TO_WAREHOUSE';

  if (isReverseShipment) {
    if (targetStatus === 'RETURNED_TO_WAREHOUSE') {
      if (!isAlreadyRefunded) {
        updateData.orderStatus = 'RETURNED';
      }
    } else if (['PICKUP_SCHEDULED', 'PICKED_UP', 'IN_TRANSIT_RETURN', 'QC_REJECTED'].includes(targetStatus)) {
      if (currentOrder.orderStatus !== 'REFUNDED') {
        updateData.orderStatus = 'RETURN_REQUESTED';
      }
    }
  } else if (targetStatus === 'PICKED_UP' || targetStatus === 'IN_TRANSIT') {
    updateData.orderStatus = 'SHIPPED';
  } else if (targetStatus === 'OUT_FOR_DELIVERY') {
    updateData.orderStatus = 'OUT_FOR_DELIVERY';
  } else if (targetStatus === 'DELIVERED') {
    updateData.orderStatus = 'DELIVERED';
    if (currentOrder.paymentMethod === 'COD' && currentOrder.paymentStatus === 'PENDING') {
      updateData.paymentStatus = 'PAID';
    }
  } else if (targetStatus === 'RETURNED_TO_WAREHOUSE') {
    if (!isAlreadyRefunded) {
      updateData.orderStatus = 'RETURNED';
    }
  } else if (targetStatus === 'CANCELLED') {
    updateData.orderStatus = 'CANCELLED';
  }

  const updatedOrder = await db.order.update({
    where: { id: shipment.orderId },
    data: updateData,
  });

  if (updateData.orderStatus === 'DELIVERED') {
    const orderForSettlement = updatedOrder?.id ? updatedOrder : shipment.orderId;
    await resolveOrderAffiliateSettlement(db, orderForSettlement);
    await awardReferralBonusOnDeliveryInTx(db, orderForSettlement);
  } else if (updateData.orderStatus === 'CANCELLED' || updateData.orderStatus === 'RETURNED') {
    await clawbackAffiliateMarginInTx(db, updatedOrder?.id || shipment.orderId);
  }
}
