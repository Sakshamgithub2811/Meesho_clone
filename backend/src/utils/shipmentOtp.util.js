import crypto from 'node:crypto';

/**
 * Select the primary forward LogisticsShipment from a list of shipments.
 * Prefers active (non-cancelled) forward shipments over cancelled ones.
 */
export function pickPrimaryForwardShipment(logisticsShipments = []) {
  if (!Array.isArray(logisticsShipments) || logisticsShipments.length === 0) return null;
  const forward = logisticsShipments.filter(
    (s) => s && !s.isDeleted && !s.isReverse && (!s.shipmentType || s.shipmentType === 'FORWARD')
  );
  if (forward.length === 0) return null;
  return forward.find((s) => s.status !== 'CANCELLED') || forward[0];
}

/**
 * Resolve the authoritative 4-digit delivery PIN from an active forward LogisticsShipment,
 * generating and persisting a cryptographic PIN if the shipment exists without one.
 * Returns `{ shipment: null, deliveryOtp: null }` when no active forward shipment exists.
 */
export async function resolveOrPersistForwardShipmentOtp(
  client,
  orderId,
  { preloadedShipments = null } = {}
) {
  let shipments = Array.isArray(preloadedShipments) ? preloadedShipments : null;

  if (shipments === null) {
    if (!client?.logisticsShipment?.findMany || !orderId) {
      return { shipment: null, deliveryOtp: null };
    }
    shipments = await client.logisticsShipment.findMany({
      where: { orderId, isDeleted: false },
      orderBy: { createdAt: 'desc' },
    });
  }

  const activeForward = pickPrimaryForwardShipment(
    (shipments || []).filter((s) => !['CANCELLED', 'RETURNED_TO_WAREHOUSE'].includes(s.status))
  );

  if (!activeForward) {
    return { shipment: null, deliveryOtp: null };
  }

  const existingOtp = String(activeForward.deliveryOtp || '').trim();
  if (existingOtp) {
    return {
      shipment: activeForward,
      deliveryOtp: existingOtp,
    };
  }

  const generatedOtp = String(crypto.randomInt(1000, 10000));
  const updatedShipment = client?.logisticsShipment?.update
    ? await client.logisticsShipment.update({
        where: { id: activeForward.id },
        data: { deliveryOtp: generatedOtp },
      })
    : { ...activeForward, deliveryOtp: generatedOtp };

  return {
    shipment: updatedShipment,
    deliveryOtp: generatedOtp,
  };
}
export async function hasVerifiedOrderDelivery(tx, orderId) {
  const shipments = await tx.logisticsShipment.findMany({
    where: { orderId, isDeleted: false, isReverse: false, shipmentType: 'FORWARD', status: { not: 'CANCELLED' } },
    select: { status: true, proofOfDelivery: { select: { otpVerified: true } } },
  });
  return shipments.length > 0 && shipments.every((shipment) =>
    shipment.status === 'DELIVERED' && shipment.proofOfDelivery?.otpVerified === true
  );
}
