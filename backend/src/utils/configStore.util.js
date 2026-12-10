import prisma from '../config/prisma.js';

const DEFAULT_CACHE_TTL_MS = 30_000;

export const DEFAULT_PLATFORM_SETTINGS = Object.freeze({
  id: 'default',
  commissionRate: 0, // 0% Supplier Commission + 1% TDS u/s 194O
  minPayoutThreshold: 500,
  freeShippingThreshold: 499,
  shippingFee: 49,
  codEnabled: true,
  maintenanceMode: false,
  supportEmail: 'support@mshoppy.in',
  supportPhone: '1800-890-1234',
  updatedBy: 'Super Admin',
});

export const DEFAULT_FLASH_SALE_BASE = Object.freeze({
  id: 'flash_sale_active',
  title: 'Midnight Flash Sale',
  subtitle: 'Up to 75% Off Everything',
  bannerBadge: 'Live Lightning Drops',
  dealBadge: '⚡ Limited Stock • Extra 15% Off',
  resellerBonusNote:
    'Earn up to ₹150 extra reseller commission per order during this flash sale!',
  status: 'ACTIVE',
  minDiscount: 40,
  featuredProductIds: [],
});

export const DEFAULT_STAFF_ROLES = Object.freeze([
  Object.freeze({
    id: 'staff_kFjygNCVA0Ur4heuGfkVYEPv64v2',
    firebaseUid: 'kFjygNCVA0Ur4heuGfkVYEPv64v2',
    email: 'sakshamshrivastava2811@gmail.com',
    fullName: 'Saksham Shrivastava (Master Admin)',
    role: 'SUPER_ADMIN',
    permissions: ['ALL'],
    status: 'ACTIVE',
    isVerified: true,
    createdBy: 'System Root',
  }),
]);

// Cache keyed per Prisma delegate instance to avoid cross-test / DI cache bleed
let settingsCache = new WeakMap();
let flashSaleCache = new WeakMap();
let settingsWriteGeneration = new WeakMap();
let flashSaleWriteGeneration = new WeakMap();

function getWriteGeneration(genMap, delegate) {
  return genMap.get(delegate) || 0;
}

function bumpWriteGeneration(genMap, delegate) {
  const next = getWriteGeneration(genMap, delegate) + 1;
  genMap.set(delegate, next);
  return next;
}

export function clearConfigCache() {
  settingsCache = new WeakMap();
  flashSaleCache = new WeakMap();
  settingsWriteGeneration = new WeakMap();
  flashSaleWriteGeneration = new WeakMap();
}

function resolveClient(prismaClient) {
  return prismaClient || prisma;
}

async function upsertIdempotent(delegate, where, createData, updateData = {}) {
  try {
    if (typeof delegate.upsert === 'function') {
      return await delegate.upsert({
        where,
        update: updateData,
        create: createData,
      });
    }
    return await delegate.create({ data: createData });
  } catch (error) {
    if (error?.code === 'P2002' && typeof delegate.findUnique === 'function') {
      const existing = await delegate.findUnique({ where });
      if (existing) return existing;
    }
    throw error;
  }
}

function normalizePlatformSettings(row) {
  return {
    id: row?.id || DEFAULT_PLATFORM_SETTINGS.id,
    commissionRate:
      row?.commissionRate !== undefined && row?.commissionRate !== null
        ? Number(row.commissionRate)
        : DEFAULT_PLATFORM_SETTINGS.commissionRate,
    minPayoutThreshold: Number(
      row?.minPayoutThreshold ?? DEFAULT_PLATFORM_SETTINGS.minPayoutThreshold
    ),
    freeShippingThreshold: Number(
      row?.freeShippingThreshold ?? DEFAULT_PLATFORM_SETTINGS.freeShippingThreshold
    ),
    shippingFee: Number(row?.shippingFee ?? DEFAULT_PLATFORM_SETTINGS.shippingFee),
    codEnabled: Boolean(row?.codEnabled ?? DEFAULT_PLATFORM_SETTINGS.codEnabled),
    maintenanceMode: Boolean(
      row?.maintenanceMode ?? DEFAULT_PLATFORM_SETTINGS.maintenanceMode
    ),
    supportEmail: row?.supportEmail || DEFAULT_PLATFORM_SETTINGS.supportEmail,
    supportPhone: row?.supportPhone || DEFAULT_PLATFORM_SETTINGS.supportPhone,
    updatedBy: row?.updatedBy || DEFAULT_PLATFORM_SETTINGS.updatedBy,
    updatedAt: row?.updatedAt
      ? new Date(row.updatedAt).toISOString()
      : new Date().toISOString(),
  };
}

/**
 * Read PlatformSettingsConfig from PostgreSQL with short TTL cache and idempotent upsert seeding.
 */
export async function getPlatformSettingsConfig(
  prismaClient = prisma,
  { bypassCache = false, ttlMs = DEFAULT_CACHE_TTL_MS } = {}
) {
  const client = resolveClient(prismaClient);
  const delegate = client?.platformSettingsConfig;
  if (!delegate?.findUnique) {
    throw new Error('Prisma platformSettingsConfig model delegate is unavailable');
  }

  const now = Date.now();
  if (!bypassCache) {
    const cached = settingsCache.get(delegate);
    if (cached && now - cached.ts < ttlMs) {
      return { ...cached.value };
    }
  }

  const startGeneration = getWriteGeneration(settingsWriteGeneration, delegate);
  let row = await delegate.findUnique({
    where: { id: DEFAULT_PLATFORM_SETTINGS.id },
  });

  if (!row) {
    row = await upsertIdempotent(
      delegate,
      { id: DEFAULT_PLATFORM_SETTINGS.id },
      { ...DEFAULT_PLATFORM_SETTINGS },
      {}
    );
  }

  const normalized = normalizePlatformSettings(row);
  if (getWriteGeneration(settingsWriteGeneration, delegate) === startGeneration) {
    settingsCache.set(delegate, { value: normalized, ts: Date.now() });
  }
  return { ...normalized };
}

/**
 * Persist updates to PlatformSettingsConfig and invalidate cache cleanly.
 */
export async function updatePlatformSettingsConfig(updates = {}, prismaClient = prisma) {
  const client = resolveClient(prismaClient);
  const delegate = client?.platformSettingsConfig;
  if (!delegate) {
    throw new Error('Prisma platformSettingsConfig model delegate is unavailable');
  }

  const current = await getPlatformSettingsConfig(client, { bypassCache: true });

  const merged = {
    commissionRate:
      updates.commissionRate !== undefined
        ? Number(updates.commissionRate)
        : current.commissionRate,
    minPayoutThreshold:
      updates.minPayoutThreshold !== undefined
        ? Number(updates.minPayoutThreshold)
        : current.minPayoutThreshold,
    freeShippingThreshold:
      updates.freeShippingThreshold !== undefined
        ? Number(updates.freeShippingThreshold)
        : current.freeShippingThreshold,
    shippingFee:
      updates.shippingFee !== undefined
        ? Number(updates.shippingFee)
        : current.shippingFee,
    codEnabled:
      updates.codEnabled !== undefined
        ? Boolean(updates.codEnabled)
        : current.codEnabled,
    maintenanceMode:
      updates.maintenanceMode !== undefined
        ? Boolean(updates.maintenanceMode)
        : current.maintenanceMode,
    supportEmail:
      updates.supportEmail !== undefined
        ? String(updates.supportEmail).trim()
        : current.supportEmail,
    supportPhone:
      updates.supportPhone !== undefined
        ? String(updates.supportPhone).trim()
        : current.supportPhone,
    updatedBy: updates.updatedBy || current.updatedBy || 'Admin',
  };

  bumpWriteGeneration(settingsWriteGeneration, delegate);
  settingsCache.delete(delegate);

  const row = await upsertIdempotent(
    delegate,
    { id: DEFAULT_PLATFORM_SETTINGS.id },
    { id: DEFAULT_PLATFORM_SETTINGS.id, ...merged },
    merged
  );

  bumpWriteGeneration(settingsWriteGeneration, delegate);
  settingsCache.delete(delegate);
  return normalizePlatformSettings(row);
}

/**
 * Default FlashSaleConfig factory with endTime strictly in the future.
 */
export function getDefaultFlashSaleConfig(now = new Date()) {
  const endOfDay = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    23,
    59,
    59,
    999
  );
  if (endOfDay.getTime() <= now.getTime()) {
    endOfDay.setDate(endOfDay.getDate() + 1);
  }

  return {
    ...DEFAULT_FLASH_SALE_BASE,
    featuredProductIds: [],
    endTime: endOfDay.toISOString(),
    updatedAt: now.toISOString(),
  };
}

function normalizeFlashSale(row) {
  const fallback = getDefaultFlashSaleConfig();
  return {
    id: row?.id || fallback.id,
    title: row?.title ?? fallback.title,
    subtitle: row?.subtitle ?? fallback.subtitle,
    bannerBadge: row?.bannerBadge ?? fallback.bannerBadge,
    dealBadge: row?.dealBadge ?? fallback.dealBadge,
    resellerBonusNote: row?.resellerBonusNote ?? fallback.resellerBonusNote,
    endTime: row?.endTime ? new Date(row.endTime).toISOString() : fallback.endTime,
    status: row?.status || fallback.status,
    minDiscount: Number(row?.minDiscount ?? fallback.minDiscount),
    featuredProductIds: Array.isArray(row?.featuredProductIds)
      ? [...row.featuredProductIds]
      : [],
    updatedAt: row?.updatedAt
      ? new Date(row.updatedAt).toISOString()
      : new Date().toISOString(),
  };
}

function toFlashSaleDbData(config) {
  const fallback = getDefaultFlashSaleConfig();
  const parsedEnd = config?.endTime ? new Date(config.endTime) : new Date(fallback.endTime);
  return {
    id: config?.id || DEFAULT_FLASH_SALE_BASE.id,
    title: config?.title ?? fallback.title,
    subtitle: config?.subtitle ?? fallback.subtitle,
    bannerBadge: config?.bannerBadge ?? fallback.bannerBadge,
    dealBadge: config?.dealBadge ?? fallback.dealBadge,
    resellerBonusNote: config?.resellerBonusNote ?? fallback.resellerBonusNote,
    endTime: Number.isNaN(parsedEnd.getTime()) ? new Date(fallback.endTime) : parsedEnd,
    status: config?.status || fallback.status,
    minDiscount: Number(config?.minDiscount ?? fallback.minDiscount),
    featuredProductIds: Array.isArray(config?.featuredProductIds)
      ? [...config.featuredProductIds]
      : [],
  };
}

function isFlashSaleExpired(row) {
  if (!row) return false;
  const status = String(row.status || 'ACTIVE').toUpperCase();
  if (status === 'INACTIVE' || status === 'PAUSED') return false;
  const ts = new Date(row.endTime).getTime();
  return !Number.isFinite(ts) || ts <= Date.now();
}

/**
 * Shared FlashSaleConfig reader with short TTL cache, idempotent DB seeding, and automatic expired-timer reset.
 */
export async function readFlashSaleConfig(
  prismaClient = prisma,
  { bypassCache = false, ttlMs = DEFAULT_CACHE_TTL_MS } = {}
) {
  const client = resolveClient(prismaClient);
  const delegate = client?.flashSaleConfig;
  if (!delegate?.findUnique) {
    throw new Error('Prisma flashSaleConfig model delegate is unavailable');
  }

  const now = Date.now();
  if (!bypassCache) {
    const cached = flashSaleCache.get(delegate);
    if (cached && now - cached.ts < ttlMs && !isFlashSaleExpired(cached.value)) {
      return {
        ...cached.value,
        featuredProductIds: [...cached.value.featuredProductIds],
      };
    }
  }

  const startGeneration = getWriteGeneration(flashSaleWriteGeneration, delegate);
  let row = await delegate.findUnique({
    where: { id: DEFAULT_FLASH_SALE_BASE.id },
  });

  if (!row) {
    const defaults = toFlashSaleDbData(getDefaultFlashSaleConfig());
    row = await upsertIdempotent(
      delegate,
      { id: DEFAULT_FLASH_SALE_BASE.id },
      defaults,
      {}
    );
  } else if (isFlashSaleExpired(row)) {
    const freshDefaults = getDefaultFlashSaleConfig();
    const resetDbData = toFlashSaleDbData({
      ...normalizeFlashSale(row),
      endTime: freshDefaults.endTime,
      status: 'ACTIVE',
    });
    const { id: _id, ...resetUpdate } = resetDbData;
    row = await upsertIdempotent(
      delegate,
      { id: DEFAULT_FLASH_SALE_BASE.id },
      resetDbData,
      resetUpdate
    );
  }

  const normalized = normalizeFlashSale(row);
  if (getWriteGeneration(flashSaleWriteGeneration, delegate) === startGeneration) {
    flashSaleCache.set(delegate, { value: normalized, ts: Date.now() });
  }
  return {
    ...normalized,
    featuredProductIds: [...normalized.featuredProductIds],
  };
}

/**
 * Shared FlashSaleConfig writer with idempotent upsert and clean cache invalidation.
 */
export async function writeFlashSaleConfig(updates = {}, prismaClient = prisma) {
  const client = resolveClient(prismaClient);
  const delegate = client?.flashSaleConfig;
  if (!delegate) {
    throw new Error('Prisma flashSaleConfig model delegate is unavailable');
  }

  const dbData = toFlashSaleDbData(updates);
  const { id: _id, ...updateFields } = dbData;

  bumpWriteGeneration(flashSaleWriteGeneration, delegate);
  flashSaleCache.delete(delegate);

  const row = await upsertIdempotent(
    delegate,
    { id: DEFAULT_FLASH_SALE_BASE.id },
    dbData,
    updateFields
  );

  bumpWriteGeneration(flashSaleWriteGeneration, delegate);
  flashSaleCache.delete(delegate);
  return normalizeFlashSale(row);
}

/**
 * Seed default StaffRoleConfig entries idempotently when the table is empty.
 */
export async function seedDefaultStaffRoles(prismaClient = prisma) {
  const client = resolveClient(prismaClient);
  const delegate = client?.staffRoleConfig;
  if (!delegate) {
    throw new Error('Prisma staffRoleConfig model delegate is unavailable');
  }

  const existingCount =
    typeof delegate.count === 'function'
      ? await delegate.count()
      : (await delegate.findMany({ take: 1 })).length;

  if (existingCount > 0) {
    return false;
  }

  for (const seed of DEFAULT_STAFF_ROLES) {
    const createPayload = {
      ...seed,
      permissions: [...seed.permissions],
    };
    await upsertIdempotent(
      delegate,
      { email: seed.email.toLowerCase() },
      createPayload,
      {}
    );
  }
  return true;
}

export default {
  DEFAULT_PLATFORM_SETTINGS,
  DEFAULT_FLASH_SALE_BASE,
  DEFAULT_STAFF_ROLES,
  clearConfigCache,
  getPlatformSettingsConfig,
  updatePlatformSettingsConfig,
  getDefaultFlashSaleConfig,
  readFlashSaleConfig,
  writeFlashSaleConfig,
  seedDefaultStaffRoles,
};
