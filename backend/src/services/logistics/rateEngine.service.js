import prisma from '../../config/prisma.js';
import {
  DEFAULT_PLATFORM_SETTINGS,
  getPlatformSettingsConfig,
} from '../../utils/configStore.util.js';

const METRO_PREFIXES = new Set([
  '110', // Delhi
  '122', // Gurugram
  '201', // Noida / Ghaziabad
  '400', // Mumbai
  '411', // Pune
  '500', // Hyderabad
  '560', // Bengaluru
  '600', // Chennai
  '700', // Kolkata
  '380', // Ahmedabad
]);

const SPECIAL_STATE_PREFIXES = new Set([
  '17', // Himachal Pradesh
  '18', // Jammu & Kashmir
  '19', // Kashmir / Ladakh
  '78', // Assam
  '79', // North East states
]);

const SPECIAL_3DIGIT_PREFIXES = new Set([
  '744', // Andaman & Nicobar
  '682', // Lakshadweep / Kochi islands
  '737', // Sikkim
]);

export const ZONE_LABELS = {
  ZONE_A: 'Within City (Intra-City)',
  ZONE_B: 'Regional (Intra-State / NCR)',
  ZONE_C: 'Metro to Metro',
  ZONE_D: 'Rest of India (National)',
  ZONE_E: 'Special Zone (J&K / North East / Islands)',
};

function cleanPincode(pin) {
  return String(pin || '').replace(/\D/g, '').slice(0, 6);
}

/**
 * Computes Indian Postal Shipping Zone (ZONE_A .. ZONE_E) between two 6-digit PIN codes.
 */
export function determineShippingZone(originPincode, destPincode) {
  const origin = cleanPincode(originPincode);
  const dest = cleanPincode(destPincode);

  if (origin.length < 3 || dest.length < 3) {
    return 'ZONE_D';
  }

  if (SPECIAL_STATE_PREFIXES.has(dest.slice(0, 2)) || SPECIAL_3DIGIT_PREFIXES.has(dest.slice(0, 3))) {
    return 'ZONE_E';
  }

  if (origin.slice(0, 3) === dest.slice(0, 3)) {
    return 'ZONE_A';
  }

  if (origin.slice(0, 2) === dest.slice(0, 2)) {
    return 'ZONE_B';
  }

  if (METRO_PREFIXES.has(origin.slice(0, 3)) && METRO_PREFIXES.has(dest.slice(0, 3))) {
    return 'ZONE_C';
  }

  return 'ZONE_D';
}

/**
 * Pure calculation of freight quote from a single LogisticsRateCard row.
 */
export function computeQuoteFromRateCard(rateCard, { zone, weightKg = 0.5, paymentMethod = 'COD', orderAmount = 0 }) {
  const billableGrams = Math.max(100, Number(weightKg) * 1000);
  const baseGrams = rateCard.baseWeightGrams || 500;
  const stepGrams = rateCard.incrementalSlabGrams || 500;

  const extraGrams = Math.max(0, billableGrams - baseGrams);
  const extraSlabs = Math.ceil(extraGrams / stepGrams);

  const baseCharge = Number(rateCard.baseRate || 45);
  const incrementalCharge = extraSlabs * Number(rateCard.incrementalSlabRate || 25);
  const freightBeforeFuel = baseCharge + incrementalCharge;

  const fuelPercent = Number(rateCard.fuelSurchargePercentage || 0);
  const fuelSurcharge = Math.round(freightBeforeFuel * (fuelPercent / 100) * 100) / 100;

  let codCharge = 0;
  if (String(paymentMethod).toUpperCase() === 'COD') {
    const pctCharge = (Number(orderAmount || 0) * Number(rateCard.codChargePercentage || 1.5)) / 100;
    codCharge = Math.round(Math.max(Number(rateCard.codChargeFixed || 30), pctCharge) * 100) / 100;
  }

  const subtotal = freightBeforeFuel + fuelSurcharge + codCharge;
  const gstAmount = Math.round(subtotal * 0.18 * 100) / 100;
  const totalCost = Math.round((subtotal + gstAmount) * 100) / 100;

  return {
    rateCardId: rateCard.id,
    partnerId: rateCard.partnerId,
    partnerCode: rateCard.partner?.partnerCode,
    partnerName: rateCard.partner?.name,
    serviceType: rateCard.partner?.serviceType || 'SURFACE',
    supportsCod: rateCard.partner?.supportsCod ?? true,
    zone,
    zoneLabel: ZONE_LABELS[zone] || zone,
    expectedSlaDays: rateCard.expectedSlaDays || 3,
    estimatedDeliveryDate: new Date(Date.now() + (rateCard.expectedSlaDays || 3) * 24 * 60 * 60 * 1000).toISOString(),
    totalCost,
    breakdown: {
      baseRate: baseCharge,
      extraWeightCharge: incrementalCharge,
      extraSlabs,
      fuelSurcharge,
      codCharge,
      gstAmount,
    },
  };
}

/**
 * Compares all active courier partners for a route + weight + payment mode.
 */
export async function calculateShippingRates({
  originPincode = '110020',
  destPincode,
  weightKg = 0.5,
  dimensionsCm = null,
  paymentMethod = 'COD',
  orderAmount = 0,
}) {
  const cleanOrigin = cleanPincode(originPincode);
  const cleanDest = cleanPincode(destPincode);

  if (cleanDest.length !== 6) {
    throw new Error('A valid 6-digit destination PIN code is required.');
  }

  const deadWeightKg = Math.max(0.1, Number(weightKg) || 0.5);
  let volumetricWeightKg = deadWeightKg;
  if (dimensionsCm && dimensionsCm.length && dimensionsCm.width && dimensionsCm.height) {
    volumetricWeightKg =
      (Number(dimensionsCm.length) * Number(dimensionsCm.width) * Number(dimensionsCm.height)) / 5000;
  }
  const billableWeightKg = Math.round(Math.max(deadWeightKg, volumetricWeightKg) * 1000) / 1000;

  // Check if destination pincode has explicit zone metadata in directory
  const dirEntry = await prisma.logisticsServiceablePincode.findFirst({
    where: { pincode: cleanDest },
  });

  const zone = determineShippingZone(cleanOrigin, cleanDest);
  const isCod = String(paymentMethod).toUpperCase() === 'COD';

  const rateCards = await prisma.logisticsRateCard.findMany({
    where: {
      zone,
      isActive: true,
      partner: {
        status: 'ACTIVE',
        ...(isCod ? { supportsCod: true } : {}),
      },
    },
    include: { partner: true },
  });

  const quotes = rateCards.map((rc) =>
    computeQuoteFromRateCard(rc, {
      zone,
      weightKg: billableWeightKg,
      paymentMethod,
      orderAmount,
    })
  );

  quotes.sort((a, b) => a.totalCost - b.totalCost);
  const bySpeed = [...quotes].sort((a, b) => a.expectedSlaDays - b.expectedSlaDays || a.totalCost - b.totalCost);

  return {
    originPincode: cleanOrigin,
    destPincode: cleanDest,
    destinationCity: dirEntry?.city || null,
    destinationState: dirEntry?.state || null,
    zone,
    zoneLabel: ZONE_LABELS[zone] || zone,
    deadWeightKg,
    volumetricWeightKg: Math.round(volumetricWeightKg * 1000) / 1000,
    billableWeightKg,
    cheapest: quotes[0] || null,
    fastest: bySpeed[0] || null,
    allQuotes: quotes,
  };
}

/**
 * Checks PIN code serviceability across directory + active partners.
 */
export async function checkPincodeServiceability(rawPincode) {
  const pincode = cleanPincode(rawPincode);
  if (!/^\d{6}$/.test(pincode)) {
    throw new Error('Invalid PIN code. Expected 6 numeric digits.');
  }

  const entries = await prisma.logisticsServiceablePincode.findMany({
    where: { pincode },
    include: {
      partner: {
        select: {
          id: true,
          partnerCode: true,
          name: true,
          serviceType: true,
          supportsCod: true,
          supportsReverse: true,
          status: true,
        },
      },
    },
  });

  if (entries.length > 0) {
    return {
      pincode,
      serviceable: true,
      inDirectory: true,
      city: entries[0].city,
      state: entries[0].state,
      zone: entries[0].zone,
      zoneLabel: ZONE_LABELS[entries[0].zone] || entries[0].zone,
      codAvailable: entries.some((e) => e.isCodAvailable),
      prepaidAvailable: entries.some((e) => e.isPrepaidAvailable),
      reversePickupAvailable: entries.some((e) => e.isReversePickupAvailable),
      minDeliverySlaDays: Math.min(...entries.map((e) => e.deliverySlaDays)),
      partners: entries.map((e) => ({
        partnerId: e.partnerId,
        partnerCode: e.partner.partnerCode,
        partnerName: e.partner.name,
        serviceType: e.partner.serviceType,
        cod: e.isCodAvailable,
        prepaid: e.isPrepaidAvailable,
        reversePickup: e.isReversePickupAvailable,
        slaDays: e.deliverySlaDays,
      })),
    };
  }

  // Fallback derived estimate for valid 6-digit Indian PIN codes using active national partners
  const derivedZone = determineShippingZone('110020', pincode);
  const activePartners = await prisma.logisticsPartner.findMany({
    where: {
      status: 'ACTIVE',
      serviceType: { in: ['SURFACE', 'AIR'] },
    },
  });

  return {
    pincode,
    serviceable: activePartners.length > 0,
    inDirectory: false,
    city: null,
    state: null,
    zone: derivedZone,
    zoneLabel: ZONE_LABELS[derivedZone] || derivedZone,
    codAvailable: derivedZone !== 'ZONE_E' && activePartners.some((p) => p.supportsCod),
    prepaidAvailable: activePartners.length > 0,
    reversePickupAvailable: activePartners.some((p) => p.supportsReverse),
    minDeliverySlaDays: derivedZone === 'ZONE_E' ? 6 : 4,
    partners: activePartners.map((p) => ({
      partnerId: p.id,
      partnerCode: p.partnerCode,
      partnerName: p.name,
      serviceType: p.serviceType,
      cod: derivedZone !== 'ZONE_E' && p.supportsCod,
      prepaid: true,
      reversePickup: p.supportsReverse,
      slaDays: derivedZone === 'ZONE_E' ? 6 : 4,
    })),
  };
}

/**
 * Computes authoritative server-side shipping quote for checkout & dropshipper order push.
 * Honors PlatformSettingsConfig (freeShippingThreshold, fallback shippingFee) and zonal LogisticsRateCards.
 */
export async function calculateServerShippingQuote(
  prismaClient = prisma,
  {
    destinationPincode,
    originPincode = '110020',
    subtotal = 0,
    weightKg = 0.5,
    paymentMethod = 'PREPAID',
    applyFreeShipping = true,
    fallbackShippingFee,
  } = {}
) {
  const client = prismaClient || prisma;

  let settings = { ...DEFAULT_PLATFORM_SETTINGS };
  let settingsAvailable = false;
  if (typeof client?.platformSettingsConfig?.findUnique === 'function') {
    try {
      settings = await getPlatformSettingsConfig(client);
      settingsAvailable = true;
    } catch {
      settingsAvailable = false;
    }
  }

  const numericSubtotal = Math.max(0, Number(subtotal) || 0);
  const freeThreshold = Math.max(0, Number(settings.freeShippingThreshold ?? DEFAULT_PLATFORM_SETTINGS.freeShippingThreshold));
  const cleanOrigin = cleanPincode(originPincode) || '110020';
  const cleanDest = cleanPincode(destinationPincode);
  const zone = determineShippingZone(cleanOrigin, cleanDest || cleanOrigin);
  const defaultSlaDays = zone === 'ZONE_E' ? 6 : 3;

  if (applyFreeShipping && freeThreshold > 0 && numericSubtotal >= freeThreshold) {
    return {
      shippingFee: 0,
      isFreeShipping: true,
      freeShippingThreshold: freeThreshold,
      source: 'FREE_SHIPPING_THRESHOLD',
      zone,
      zoneLabel: ZONE_LABELS[zone] || zone,
      expectedSlaDays: defaultSlaDays,
      estimatedDeliveryDate: new Date(Date.now() + defaultSlaDays * 24 * 60 * 60 * 1000).toISOString(),
    };
  }

  let rateCardsQueried = false;
  if (cleanDest.length === 6 && typeof client?.logisticsRateCard?.findMany === 'function') {
    try {
      const isCod = String(paymentMethod).toUpperCase() === 'COD';
      const rateCards = await client.logisticsRateCard.findMany({
        where: {
          zone,
          isActive: true,
          partner: {
            status: 'ACTIVE',
            ...(isCod ? { supportsCod: true } : {}),
          },
        },
        include: { partner: true },
      });
      rateCardsQueried = true;

      if (Array.isArray(rateCards) && rateCards.length > 0) {
        const billableWeightKg = Math.max(0.1, Number(weightKg) || 0.5);
        const quotes = rateCards
          .map((rc) =>
            computeQuoteFromRateCard(rc, {
              zone,
              weightKg: billableWeightKg,
              paymentMethod,
              orderAmount: numericSubtotal,
            })
          )
          .sort((a, b) => a.totalCost - b.totalCost);

        const cheapest = quotes[0];
        const fee = Math.round(Number(cheapest.totalCost || 0) * 100) / 100;
        return {
          shippingFee: fee,
          isFreeShipping: fee === 0,
          freeShippingThreshold: freeThreshold,
          source: 'RATE_CARD',
          zone,
          zoneLabel: ZONE_LABELS[zone] || zone,
          expectedSlaDays: cheapest.expectedSlaDays || defaultSlaDays,
          estimatedDeliveryDate: cheapest.estimatedDeliveryDate,
          partnerCode: cheapest.partnerCode || null,
          partnerName: cheapest.partnerName || null,
          rateCardId: cheapest.rateCardId || null,
          breakdown: cheapest.breakdown || null,
        };
      }
    } catch {
      rateCardsQueried = false;
    }
  }

  const useOfflineFallback =
    fallbackShippingFee !== undefined &&
    fallbackShippingFee !== null &&
    !settingsAvailable &&
    !rateCardsQueried;

  const resolvedFee = useOfflineFallback
    ? Math.max(0, Math.round(Number(fallbackShippingFee || 0) * 100) / 100)
    : Math.max(0, Math.round(Number(settings.shippingFee ?? DEFAULT_PLATFORM_SETTINGS.shippingFee) * 100) / 100);

  return {
    shippingFee: resolvedFee,
    isFreeShipping: resolvedFee === 0,
    freeShippingThreshold: freeThreshold,
    source: useOfflineFallback
      ? 'OFFLINE_FALLBACK'
      : settingsAvailable
        ? 'PLATFORM_SETTINGS'
        : 'DEFAULT_FALLBACK',
    zone,
    zoneLabel: ZONE_LABELS[zone] || zone,
    expectedSlaDays: defaultSlaDays,
    estimatedDeliveryDate: new Date(Date.now() + defaultSlaDays * 24 * 60 * 60 * 1000).toISOString(),
  };
}
