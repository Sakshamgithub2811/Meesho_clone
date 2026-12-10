import prisma from '../../config/prisma.js';
import { logAdminAction } from '../../utils/auditLogger.js';
import {
  getPlatformSettingsConfig,
  updatePlatformSettingsConfig,
} from '../../utils/configStore.util.js';

function parseStrictNumber(value) {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : NaN;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return NaN;
    const num = Number(trimmed);
    return Number.isFinite(num) ? num : NaN;
  }
  return NaN;
}

/**
 * Async helper to read PlatformSettingsConfig from PostgreSQL (with short TTL cache & 0% commission default).
 */
export async function getDirectSettings(prismaClient = prisma) {
  return getPlatformSettingsConfig(prismaClient);
}

/**
 * 1. GET ALL PLATFORM SETTINGS (ADMIN)
 * Route: GET /api/v1/admin-settings
 */
export const getPlatformSettings = async (req, res) => {
  try {
    const settings = await getPlatformSettingsConfig();
    return res.status(200).json({
      success: true,
      message: 'Platform settings retrieved successfully',
      data: settings,
    });
  } catch (error) {
    console.error('Error reading platform settings:', error);
    return res.status(500).json({
      success: false,
      message: `Failed to load platform settings: ${error.message}`,
    });
  }
};

/**
 * 2. UPDATE PLATFORM SETTINGS (ADMIN)
 * Route: PUT /api/v1/admin-settings
 */
export const updatePlatformSettings = async (req, res) => {
  try {
    const {
      commissionRate,
      minPayoutThreshold,
      freeShippingThreshold,
      shippingFee,
      codEnabled,
      maintenanceMode,
      supportEmail,
      supportPhone,
    } = req.body || {};

    const validatedUpdates = {};

    if (commissionRate !== undefined) {
      const comm = parseStrictNumber(commissionRate);
      if (Number.isNaN(comm) || comm < 0 || comm > 100) {
        return res.status(400).json({
          success: false,
          message: 'Commission rate must be a valid number between 0% and 100%.',
        });
      }
      validatedUpdates.commissionRate = comm;
    }

    if (minPayoutThreshold !== undefined) {
      const payout = parseStrictNumber(minPayoutThreshold);
      if (Number.isNaN(payout) || payout < 0) {
        return res.status(400).json({
          success: false,
          message: 'Minimum payout threshold must be a positive number.',
        });
      }
      validatedUpdates.minPayoutThreshold = payout;
    }

    if (freeShippingThreshold !== undefined) {
      const freeShip = parseStrictNumber(freeShippingThreshold);
      if (Number.isNaN(freeShip) || freeShip < 0) {
        return res.status(400).json({
          success: false,
          message: 'Free shipping threshold must be a positive number.',
        });
      }
      validatedUpdates.freeShippingThreshold = freeShip;
    }

    if (shippingFee !== undefined) {
      const fee = parseStrictNumber(shippingFee);
      if (Number.isNaN(fee) || fee < 0) {
        return res.status(400).json({
          success: false,
          message: 'Shipping fee must be a positive number.',
        });
      }
      validatedUpdates.shippingFee = fee;
    }

    if (supportEmail !== undefined) {
      const emailStr = typeof supportEmail === 'string' ? supportEmail.trim() : '';
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!emailRegex.test(emailStr)) {
        return res.status(400).json({
          success: false,
          message: 'Please provide a valid support email address.',
        });
      }
      validatedUpdates.supportEmail = emailStr;
    }

    if (supportPhone !== undefined) {
      const phoneStr = typeof supportPhone === 'string' ? supportPhone.trim() : String(supportPhone ?? '').trim();
      if (!phoneStr) {
        return res.status(400).json({
          success: false,
          message: 'Please provide a valid support phone number.',
        });
      }
      validatedUpdates.supportPhone = phoneStr;
    }

    if (codEnabled !== undefined) {
      validatedUpdates.codEnabled = Boolean(codEnabled);
    }

    if (maintenanceMode !== undefined) {
      validatedUpdates.maintenanceMode = Boolean(maintenanceMode);
    }

    validatedUpdates.updatedBy = req.user?.fullName || req.user?.email || 'Admin';

    const updatedSettings = await updatePlatformSettingsConfig(validatedUpdates);

    await logAdminAction({
      adminEmail: req.user?.email || 'admin@meesho.com',
      adminName: req.user?.fullName || 'Super Admin',
      action: 'PLATFORM_SETTINGS_UPDATED',
      targetType: 'SETTINGS',
      targetId: 'BUSINESS_CONFIG',
      details: `Commission: ${updatedSettings.commissionRate}%, Free Delivery: ₹${updatedSettings.freeShippingThreshold}, COD: ${updatedSettings.codEnabled ? 'ON' : 'OFF'}`,
    });

    return res.status(200).json({
      success: true,
      message: 'Platform settings saved and applied successfully!',
      data: updatedSettings,
    });
  } catch (error) {
    console.error('Error saving platform settings:', error);
    return res.status(500).json({
      success: false,
      message: `Failed to save platform settings: ${error.message}`,
    });
  }
};

/**
 * 3. GET PUBLIC SETTINGS FOR STOREFRONT & CHECKOUT (PUBLIC)
 * Route: GET /api/v1/settings/public
 */
export const getPublicSettings = async (req, res) => {
  try {
    const settings = await getPlatformSettingsConfig();
    return res.status(200).json({
      success: true,
      data: {
        codEnabled: settings.codEnabled,
        freeShippingThreshold: settings.freeShippingThreshold,
        shippingFee: settings.shippingFee,
        maintenanceMode: settings.maintenanceMode,
        supportEmail: settings.supportEmail,
        supportPhone: settings.supportPhone,
      },
    });
  } catch (error) {
    console.error('Error retrieving public platform settings:', error);
    return res.status(500).json({
      success: false,
      message: `Failed to retrieve public settings: ${error.message}`,
    });
  }
};
