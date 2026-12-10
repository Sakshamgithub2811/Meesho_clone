import prisma from '../config/prisma.js';
import {
  readFlashSaleConfig,
  writeFlashSaleConfig,
} from '../utils/configStore.util.js';

export const FLASH_SALE_PRODUCT_SELECT = {
  id: true,
  title: true,
  price: true,
  images: true,
  rating: true,
  reviewsCount: true,
  categorySlug: true,
  stock: true,
  supplierName: true,
};

export async function fetchFlashSaleFeaturedProducts(featuredIds, prismaClient = prisma) {
  if (!Array.isArray(featuredIds) || featuredIds.length === 0) {
    return [];
  }
  return prismaClient.product.findMany({
    where: { id: { in: featuredIds } },
    select: FLASH_SALE_PRODUCT_SELECT,
  });
}

export function buildFlashSaleUpdatePayload(current, body = {}, { trimStrings = false } = {}) {
  const {
    title,
    subtitle,
    bannerBadge,
    dealBadge,
    resellerBonusNote,
    endTime,
    minDiscount,
    status,
    featuredProductIds,
  } = body;

  const stringFields = {
    title,
    subtitle,
    bannerBadge,
    dealBadge,
    resellerBonusNote,
    status,
  };
  for (const [field, value] of Object.entries(stringFields)) {
    if (value !== undefined && typeof value !== 'string') {
      return { error: `${field} must be a string` };
    }
  }

  const norm = (val) => (trimStrings && typeof val === 'string' ? val.trim() : val);

  if (endTime !== undefined && endTime !== null && endTime !== '') {
    if (typeof endTime !== 'string') {
      return { error: 'endTime must be an ISO date string' };
    }
    const parsed = new Date(endTime);
    if (Number.isNaN(parsed.getTime())) {
      return { error: 'Invalid endTime date format' };
    }
  }

  if (minDiscount !== undefined) {
    const isBlankString = typeof minDiscount === 'string' && minDiscount.trim() === '';
    const disc = Number(minDiscount);
    if (
      minDiscount === null ||
      isBlankString ||
      typeof minDiscount === 'boolean' ||
      Array.isArray(minDiscount) ||
      !Number.isInteger(disc) ||
      disc < 0 ||
      disc > 100
    ) {
      return { error: 'minDiscount must be an integer percentage between 0 and 100' };
    }
  }

  let sanitizedFeaturedIds;
  if (featuredProductIds !== undefined) {
    if (!Array.isArray(featuredProductIds)) {
      return { error: 'featuredProductIds must be an array of product IDs' };
    }
    sanitizedFeaturedIds = featuredProductIds
      .filter((id) => typeof id === 'string')
      .map((id) => id.trim())
      .filter((id) => id.length > 0);
  }

  return {
    payload: {
      ...current,
      ...(title !== undefined && { title: norm(title) }),
      ...(subtitle !== undefined && { subtitle: norm(subtitle) }),
      ...(bannerBadge !== undefined && { bannerBadge: norm(bannerBadge) }),
      ...(dealBadge !== undefined && { dealBadge: norm(dealBadge) }),
      ...(resellerBonusNote !== undefined && { resellerBonusNote: norm(resellerBonusNote) }),
      ...(endTime && { endTime: new Date(endTime).toISOString() }),
      ...(minDiscount !== undefined && { minDiscount: Number(minDiscount) }),
      ...(typeof status === 'string' && status.trim() !== '' && { status: norm(status) }),
      ...(sanitizedFeaturedIds !== undefined && { featuredProductIds: sanitizedFeaturedIds }),
      updatedAt: new Date().toISOString(),
    },
  };
}

/**
 * GET /api/v1/flash-sale/active
 * Returns current active flash sale metadata, timer, and featured products
 */
export const getActiveFlashSale = async (req, res) => {
  try {
    const config = await readFlashSaleConfig();
    const featuredProducts = await fetchFlashSaleFeaturedProducts(config.featuredProductIds);

    return res.status(200).json({
      success: true,
      data: {
        ...config,
        featuredProducts,
      },
    });
  } catch (error) {
    console.error('Error in getActiveFlashSale:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to retrieve active flash sale configuration',
      error: error.message,
    });
  }
};

/**
 * POST / PUT /api/v1/flash-sale/config
 * Admin endpoint to update flash sale timer and settings
 */
export const updateFlashSale = async (req, res) => {
  try {
    const current = await readFlashSaleConfig();
    const { payload, error } = buildFlashSaleUpdatePayload(current, req.body || {});
    if (error) {
      return res.status(400).json({ success: false, message: error });
    }

    const updated = await writeFlashSaleConfig(payload);

    return res.status(200).json({
      success: true,
      message: 'Flash sale configuration updated successfully',
      data: updated,
    });
  } catch (error) {
    console.error('Error in updateFlashSale:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to update flash sale configuration',
      error: error.message,
    });
  }
};
