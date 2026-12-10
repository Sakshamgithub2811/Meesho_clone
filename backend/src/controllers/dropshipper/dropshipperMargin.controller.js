import prisma from '../../config/prisma.js';
import { resolveTargetUserId } from '../../middlewares/ownership.middleware.js';

// Platform standard default template (Clean Enterprise Standard)
export const DEFAULT_MARGIN_CONFIG = {
  pricingStrategy: 'FIXED', // 'FIXED' | 'PERCENTAGE'
  fixedMarkup: 200,
  percentageMarkup: 25,
  smartRounding: true,
  shippingMode: 'FREE_TO_CUSTOMER', // 'FREE_TO_CUSTOMER' | 'SEPARATE'
  estimatedShippingFee: 60,
  categoryRules: [], // Category / Niche level overrides (Tier 2 Priority)
  productRules: [] // Product SKU specific custom overrides (Tier 1 Priority)
};

/**
 * 1. GET DROPSHIPPER MARGIN CONFIGURATION
 * Route: GET /api/v1/dropshipper/margin-config/:firebaseUid
 */
export const getDropshipperMarginConfig = async (req, res) => {
  try {
    const firebaseUid = resolveTargetUserId(req, res, { paramKey: 'firebaseUid' });
    if (!firebaseUid) return;

    const user = await prisma.profile.findUnique({
      where: { id: firebaseUid }
    });
    if (!user) {
      return res.status(404).json({ error: "Dropshipper profile not found in database" });
    }

    const savedConfig = await prisma.dropshipperMarginConfig.findUnique({
      where: { userId: firebaseUid }
    });

    if (!savedConfig) {
      // User has not customized their margin rules yet -> return platform standard template
      return res.status(200).json({
        success: true,
        isCustom: false,
        config: DEFAULT_MARGIN_CONFIG
      });
    }

    let unpackedCategories = [];
    let unpackedProducts = [];

    if (Array.isArray(savedConfig.categoryRules)) {
      unpackedCategories = savedConfig.categoryRules;
    } else if (savedConfig.categoryRules && typeof savedConfig.categoryRules === 'object') {
      unpackedCategories = Array.isArray(savedConfig.categoryRules.categories)
        ? savedConfig.categoryRules.categories
        : [];
      unpackedProducts = Array.isArray(savedConfig.categoryRules.products)
        ? savedConfig.categoryRules.products
        : [];
    }

    return res.status(200).json({
      success: true,
      isCustom: true,
      config: {
        pricingStrategy: savedConfig.pricingStrategy,
        fixedMarkup: savedConfig.fixedMarkup,
        percentageMarkup: savedConfig.percentageMarkup,
        smartRounding: savedConfig.smartRounding,
        shippingMode: savedConfig.shippingMode,
        estimatedShippingFee: savedConfig.estimatedShippingFee,
        categoryRules: unpackedCategories,
        productRules: unpackedProducts,
        updatedAt: savedConfig.updatedAt
      }
    });
  } catch (error) {
    console.error("Get Margin Config Error:", error);
    return res.status(500).json({ error: error.message || "Failed to fetch margin config" });
  }
};

/**
 * 2. SAVE OR UPDATE MARGIN CONFIGURATION
 * Route: POST /api/v1/dropshipper/margin-config/save
 */
export const saveDropshipperMarginConfig = async (req, res) => {
  try {
    const firebaseUid = resolveTargetUserId(req, res, { bodyKey: 'firebaseUid' });
    if (!firebaseUid) return;

    const { 
      pricingStrategy,
      fixedMarkup,
      percentageMarkup,
      smartRounding,
      shippingMode,
      estimatedShippingFee,
      categoryRules,
      productRules
    } = req.body;

    const user = await prisma.profile.findUnique({
      where: { id: firebaseUid }
    });
    if (!user) {
      return res.status(404).json({ error: "Dropshipper profile not found in database" });
    }

    // Package categories and products together into categoryRules JSON column
    let dbCategoryData;
    if (Array.isArray(productRules)) {
      const cats = Array.isArray(categoryRules) ? categoryRules : [];
      dbCategoryData = {
        categories: cats,
        products: productRules
      };
    } else if (categoryRules !== undefined) {
      dbCategoryData = categoryRules;
    }

    const saved = await prisma.dropshipperMarginConfig.upsert({
      where: { userId: firebaseUid },
      update: {
        pricingStrategy: pricingStrategy || 'FIXED',
        fixedMarkup: Number(fixedMarkup) >= 0 ? Number(fixedMarkup) : 200,
        percentageMarkup: Number(percentageMarkup) >= 0 ? Number(percentageMarkup) : 25,
        smartRounding: typeof smartRounding === 'boolean' ? smartRounding : true,
        shippingMode: shippingMode || 'FREE_TO_CUSTOMER',
        estimatedShippingFee: Number(estimatedShippingFee) >= 0 ? Number(estimatedShippingFee) : 60,
        categoryRules: dbCategoryData ?? undefined
      },
      create: {
        userId: firebaseUid,
        pricingStrategy: pricingStrategy || 'FIXED',
        fixedMarkup: Number(fixedMarkup) >= 0 ? Number(fixedMarkup) : 200,
        percentageMarkup: Number(percentageMarkup) >= 0 ? Number(percentageMarkup) : 25,
        smartRounding: typeof smartRounding === 'boolean' ? smartRounding : true,
        shippingMode: shippingMode || 'FREE_TO_CUSTOMER',
        estimatedShippingFee: Number(estimatedShippingFee) >= 0 ? Number(estimatedShippingFee) : 60,
        categoryRules: dbCategoryData || DEFAULT_MARGIN_CONFIG.categoryRules
      }
    });

    let unpackedCategories = [];
    let unpackedProducts = [];
    if (Array.isArray(saved.categoryRules)) {
      unpackedCategories = saved.categoryRules;
    } else if (saved.categoryRules && typeof saved.categoryRules === 'object') {
      unpackedCategories = Array.isArray(saved.categoryRules.categories)
        ? saved.categoryRules.categories
        : [];
      unpackedProducts = Array.isArray(saved.categoryRules.products)
        ? saved.categoryRules.products
        : [];
    }

    return res.status(200).json({
      success: true,
      message: "Margin & Pricing rules saved to database",
      config: {
        ...saved,
        categoryRules: unpackedCategories,
        productRules: unpackedProducts
      }
    });
  } catch (error) {
    console.error("Save Margin Config Error:", error);
    return res.status(500).json({ error: error.message || "Failed to save margin config" });
  }
};

/**
 * 3. RESET MARGIN CONFIGURATION TO DEFAULTS
 * Route: DELETE /api/v1/dropshipper/margin-config/:firebaseUid
 */
export const resetDropshipperMarginConfig = async (req, res) => {
  try {
    const firebaseUid = resolveTargetUserId(req, res, { paramKey: 'firebaseUid' });
    if (!firebaseUid) return;

    await prisma.dropshipperMarginConfig.deleteMany({
      where: { userId: firebaseUid }
    });

    return res.status(200).json({
      success: true,
      message: "Margin configuration reset to platform defaults",
      config: DEFAULT_MARGIN_CONFIG
    });
  } catch (error) {
    console.error("Reset Margin Config Error:", error);
    return res.status(500).json({ error: error.message || "Failed to reset margin config" });
  }
};
