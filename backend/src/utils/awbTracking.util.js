/**
 * Realistic Courier AWB & Tracking Generator for Meesho Clone
 * Formats match real top Indian e-commerce 3PL logistics carriers:
 * - Delhivery Express (DEL-XXXXXXXX)
 * - Shadowfax Logistics (SFX-XXXXXXXX)
 * - XpressBees Surface (XPB-XXXXXXXX)
 * - BlueDart Express (BLU-XXXXXXXX)
 * - Ecom Express (ECM-XXXXXXXX)
 */

export const COURIER_PARTNERS = [
  { name: 'Delhivery Express', prefix: 'DEL', digits: 8 },
  { name: 'Shadowfax Logistics', prefix: 'SFX', digits: 8 },
  { name: 'XpressBees Surface', prefix: 'XPB', digits: 8 },
  { name: 'BlueDart Express', prefix: 'BLU', digits: 8 },
  { name: 'Ecom Express', prefix: 'ECM', digits: 8 },
];

/**
 * Generate a realistic, deterministic AWB & Courier partner for an order
 * Uses orderId hashing so repeated calls on the same order produce stable results
 */
export function generateRealisticAwb(orderId, preferredPartner = null) {
  let partner = COURIER_PARTNERS.find((p) => p.name === preferredPartner);

  if (!partner) {
    let hash = 0;
    const str = String(orderId || 'default-seed');
    for (let i = 0; i < str.length; i++) {
      hash = (hash << 5) - hash + str.charCodeAt(i);
      hash |= 0;
    }
    const partnerIdx = Math.abs(hash) % COURIER_PARTNERS.length;
    partner = COURIER_PARTNERS[partnerIdx];
  }

  // Generate numeric suffix
  let numHash = 0;
  const seed = `${orderId || ''}-awb-seed`;
  for (let i = 0; i < seed.length; i++) {
    numHash = (numHash << 7) - numHash + seed.charCodeAt(i);
    numHash |= 0;
  }
  const positiveNum = Math.abs(numHash);
  const rawDigits = (positiveNum * 9301 + 49297) % 100000000;
  const paddedDigits = String(rawDigits).padStart(partner.digits, '7');
  const awbNumber = `${partner.prefix}-${paddedDigits.slice(0, partner.digits)}`;

  return {
    awb: awbNumber,
    trackingNumber: awbNumber,
    courierPartner: partner.name,
    courier: partner.name,
    barcode: `*${awbNumber}*`,
    trackingUrl: partner.prefix === 'DEL' 
      ? `https://www.delhivery.com/track/package/${awbNumber}`
      : partner.prefix === 'SFX'
      ? `https://tracker.shadowfax.in/#/track/${awbNumber}`
      : `https://www.xpressbees.com/shipment/tracking?awb=${awbNumber}`,
  };
}

/**
 * Inspect an order's shippingAddress; if missing awb/trackingNumber, populate and return
 */
export function ensureOrderAwb(order) {
  let shipping = {};
  if (typeof order?.shippingAddress === 'string') {
    try {
      shipping = JSON.parse(order.shippingAddress || '{}');
    } catch {
      shipping = {};
    }
  } else if (order?.shippingAddress && typeof order.shippingAddress === 'object') {
    shipping = { ...order.shippingAddress };
  }

  // Already has valid AWB
  if (shipping.awb && shipping.courierPartner) {
    return { shipping, wasUpdated: false };
  }

  const generated = generateRealisticAwb(order?.id);
  const updatedShipping = {
    ...shipping,
    awb: shipping.awb || generated.awb,
    trackingNumber: shipping.trackingNumber || shipping.awb || generated.trackingNumber,
    courierPartner: shipping.courierPartner || shipping.courier || generated.courierPartner,
    courier: shipping.courier || shipping.courierPartner || generated.courier,
    trackingUrl: shipping.trackingUrl || generated.trackingUrl,
    assignedAt: shipping.assignedAt || new Date().toISOString(),
  };

  return { shipping: updatedShipping, wasUpdated: true };
}
