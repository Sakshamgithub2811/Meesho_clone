import fs from 'fs';
import path from 'path';
import prisma from '../../config/prisma.js';
import { uploadFileToSupabase } from '../../services/supabaseStorage.service.js';
import {
  requireAuthenticatedUser,
  resolveTargetUserId,
  assertHasRole,
  isAdminUser,
} from '../../middlewares/ownership.middleware.js';

function cleanupTempFile(file) {
  try {
    if (file?.path && fs.existsSync(file.path)) {
      fs.unlinkSync(file.path);
    }
  } catch (_) {}
}

/**
 * 1. GET DROPSHIPPER PROFILE
 * Route: GET /api/v1/dropshipper/profile/:firebaseUid
 */
export const getDropshipperProfile = async (req, res) => {
  try {
    const firebaseUid = resolveTargetUserId(req, res, { paramKey: 'firebaseUid' });
    if (!firebaseUid) return;

    const profile = await prisma.profile.findUnique({
      where: { id: firebaseUid },
      include: {
        wallet: {
          select: {
            id: true,
            balance: true,
            pending: true
          }
        }
      }
    });

    if (!profile) {
      return res.status(404).json({ error: "Dropshipper profile not found in database" });
    }

    // Role Guard: Ensure user is authorized as DROPSHIPPER or RESELLER
    if (profile.role !== 'DROPSHIPPER' && profile.role !== 'RESELLER') {
      return res.status(403).json({ error: "Access Denied: Account is not authorized as a Dropshipper" });
    }

    return res.status(200).json({
      success: true,
      profile
    });

  } catch (error) {
    console.error("Get Dropshipper Profile Error:", error);
    return res.status(500).json({ error: error.message || "Failed to fetch dropshipper profile" });
  }
};

/**
 * 2. UPDATE DROPSHIPPER PROFILE
 * Route: PUT /api/v1/dropshipper/profile
 * Body: { firebaseUid, fullName, phone, avatarUrl }
 */
export const updateDropshipperProfile = async (req, res) => {
  try {
    const firebaseUid = resolveTargetUserId(req, res, { bodyKey: 'firebaseUid' });
    if (!firebaseUid) return;

    const { fullName, phone, avatarUrl, storeName, bankDetails, pan, gstin } = req.body;

    // Find existing profile
    const existingProfile = await prisma.profile.findUnique({
      where: { id: firebaseUid }
    });

    if (!existingProfile) {
      return res.status(404).json({ error: "Dropshipper profile not found in database" });
    }

    if (existingProfile.role !== 'DROPSHIPPER' && existingProfile.role !== 'RESELLER') {
      return res.status(403).json({ error: "Access Denied: Account is not authorized as a Dropshipper" });
    }

    // Sanitize inputs
    const cleanName = typeof fullName === 'string' && fullName.trim().length > 0 
      ? fullName.trim() 
      : existingProfile.fullName;

    const cleanPhone = typeof phone === 'string' && phone.trim().length > 0 
      ? phone.trim() 
      : null;

    const cleanAvatar = typeof avatarUrl === 'string' && avatarUrl.trim().length > 0
      ? avatarUrl.trim()
      : existingProfile.avatarUrl;

    // Check duplicate phone number if changing
    if (cleanPhone && cleanPhone !== existingProfile.phone) {
      const conflictPhone = await prisma.profile.findFirst({
        where: {
          phone: cleanPhone,
          id: { not: firebaseUid }
        }
      });

      if (conflictPhone) {
        return res.status(400).json({ 
          error: "An account with this phone number already exists. Please use a different number." 
        });
      }
    }

    // Update profile in PostgreSQL
    const updateData = {
      fullName: cleanName,
      phone: cleanPhone !== null ? cleanPhone : existingProfile.phone,
      avatarUrl: cleanAvatar
    };

    if (typeof storeName === 'string') {
      updateData.storeName = storeName.trim();
    }

    if (typeof pan === 'string' && pan.trim()) {
      updateData.pan = pan.trim().toUpperCase();
    }

    if (typeof gstin === 'string' && gstin.trim()) {
      updateData.gstin = gstin.trim().toUpperCase();
    }

    if (bankDetails && typeof bankDetails === 'object') {
      updateData.bankDetails = bankDetails;
    }

    const updatedProfile = await prisma.profile.update({
      where: { id: firebaseUid },
      data: updateData,
      include: {
        wallet: {
          select: {
            id: true,
            balance: true,
            pending: true
          }
        }
      }
    });

    // Also sync updated storeName and bankDetails with the user's KYCApplication documents in DB
    try {
      const existingKyc = await prisma.kYCApplication.findFirst({
        where: { userId: firebaseUid, type: 'dropshipper' },
        orderBy: { createdAt: 'desc' }
      });

      if (existingKyc) {
        const docs = typeof existingKyc.documents === 'object' && existingKyc.documents !== null 
          ? { ...existingKyc.documents } 
          : {};

        if (typeof storeName === 'string' && storeName.trim()) {
          docs.brandName = storeName.trim();
          docs.businessName = storeName.trim();
        }
        if (cleanName) {
          docs.proprietorName = cleanName;
        }
        if (cleanPhone) {
          docs.phone = cleanPhone;
        }
        if (typeof pan === 'string' && pan.trim()) {
          docs.pan = { ...(docs.pan || {}), number: pan.trim().toUpperCase() };
          docs.panNumber = pan.trim().toUpperCase();
        }
        if (typeof gstin === 'string' && gstin.trim()) {
          docs.tax = { ...(docs.tax || {}), gstin: gstin.trim().toUpperCase() };
          docs.gstin = gstin.trim().toUpperCase();
        }
        if (bankDetails && typeof bankDetails === 'object') {
          docs.bank = {
            ...(docs.bank || {}),
            bankName: bankDetails.bankName || docs.bank?.bankName || '',
            accountNumber: bankDetails.accountNumber || docs.bank?.accountNumber || '',
            ifsc: (bankDetails.ifscCode || bankDetails.ifsc || docs.bank?.ifsc || '').toUpperCase(),
            upiId: bankDetails.upiId || docs.bank?.upiId || '',
            holderName: bankDetails.accountHolder || docs.bank?.holderName || cleanName
          };
          if (bankDetails.storeUrl) docs.storeUrl = bankDetails.storeUrl;
          if (bankDetails.platform) docs.platform = bankDetails.platform;
        }

        await prisma.kYCApplication.update({
          where: { id: existingKyc.id },
          data: { documents: docs }
        });
      }
    } catch (kycSyncErr) {
      console.warn("KYC documents sync warning:", kycSyncErr.message);
    }

    return res.status(200).json({
      success: true,
      message: "Dropshipper profile updated successfully",
      profile: updatedProfile
    });

  } catch (error) {
    console.error("Update Dropshipper Profile Error:", error);
    if (error.code === 'P2002') {
      return res.status(400).json({ 
        error: "A unique constraint conflict occurred. Please verify your phone number." 
      });
    }
    return res.status(500).json({ error: error.message || "Failed to update profile" });
  }
};

/**
 * 3. UPLOAD DROPSHIPPER AVATAR
 * Route: POST /api/v1/dropshipper/profile/avatar
 * Multipart Form Data: { firebaseUid, avatar (file) }
 */
export const uploadDropshipperAvatar = async (req, res) => {
  let keepLocalAvatar = false;
  try {
    const firebaseUid = resolveTargetUserId(req, res, { bodyKey: 'firebaseUid' });
    if (!firebaseUid) {
      return;
    }

    if (!req.file) {
      return res.status(400).json({ error: "No image file provided for avatar upload" });
    }

    const profile = await prisma.profile.findUnique({
      where: { id: firebaseUid }
    });

    if (!profile) {
      return res.status(404).json({ error: "Dropshipper profile not found in database" });
    }

    // Default local fallback path relative to static server
    let avatarPath = `/uploads/avatars/${req.file.filename}`;
    let storageEngine = 'local';

    // 1. Auto-Upload to Supabase Storage Bucket ('dropshipper-assets/avatars')
    try {
      if (req.file?.path && fs.existsSync(req.file.path)) {
        const fileBuffer = fs.readFileSync(req.file.path);
        const uploadResult = await uploadFileToSupabase({
          fileBuffer,
          originalFilename: req.file.originalname || req.file.filename,
          mimeType: req.file.mimetype || 'image/png',
          folder: 'avatars',
          bucket: 'dropshipper-assets'
        });

        if (uploadResult?.url) {
          avatarPath = uploadResult.url;
          storageEngine = 'supabase';
        }
      }
    } catch (sbErr) {
      console.warn('[AvatarUpload] Supabase auto-upload failed, using local storage fallback:', sbErr.message);
    }

    if (storageEngine === 'local') {
      keepLocalAvatar = true;
    }

    const updatedProfile = await prisma.profile.update({
      where: { id: firebaseUid },
      data: {
        avatarUrl: avatarPath
      },
      include: {
        wallet: {
          select: {
            id: true,
            balance: true,
            pending: true
          }
        }
      }
    });

    return res.status(200).json({
      success: true,
      message: `Profile avatar uploaded successfully (${storageEngine === 'supabase' ? 'Cloud CDN' : 'Local Storage'})`,
      avatarUrl: avatarPath,
      storage: storageEngine,
      profile: updatedProfile
    });

  } catch (error) {
    console.error("Upload Avatar Error:", error);
    return res.status(500).json({ error: error.message || "Failed to upload avatar" });
  } finally {
    if (!keepLocalAvatar) {
      cleanupTempFile(req.file);
    }
  }
};

/**
 * 4. DEACTIVATE DROPSHIPPER ACCOUNT (SOFT DELETE)
 * Route: POST /api/v1/dropshipper/profile/deactivate
 * Body: { firebaseUid, reason }
 */
export const deactivateDropshipperAccount = async (req, res) => {
  try {
    const callerId = requireAuthenticatedUser(req, res);
    if (!callerId) return;

    const { reason, email, firebaseUid } = req.body || {};
    let profile = null;

    if (isAdminUser(req) && email && !firebaseUid) {
      profile = await prisma.profile.findFirst({
        where: { email: { equals: String(email).trim(), mode: 'insensitive' } }
      });
    } else {
      const targetUid = resolveTargetUserId(req, res, { bodyKey: 'firebaseUid' });
      if (!targetUid) return;

      if (!isAdminUser(req) && email) {
        const callerEmail = req.user?.email ? String(req.user.email).trim().toLowerCase() : '';
        if (!callerEmail || String(email).trim().toLowerCase() !== callerEmail) {
          return res.status(403).json({ error: "Forbidden: Cannot deactivate another user's account" });
        }
      }

      profile = await prisma.profile.findUnique({
        where: { id: targetUid }
      });

      if (!profile && isAdminUser(req) && email) {
        profile = await prisma.profile.findFirst({
          where: { email: { equals: String(email).trim(), mode: 'insensitive' } }
        });
      }
    }

    if (!profile) {
      return res.status(404).json({ error: "Dropshipper profile not found in database" });
    }

    if (profile.role !== 'DROPSHIPPER' && profile.role !== 'RESELLER') {
      return res.status(403).json({ error: "Access Denied: Account is not authorized as a Dropshipper" });
    }

    // Soft delete: Mark account as deleted with timestamp without purging historical orders/wallets
    const deactivatedProfile = await prisma.profile.update({
      where: { id: profile.id },
      data: {
        isDeleted: true,
        deletedAt: new Date()
      }
    });

    return res.status(200).json({
      success: true,
      message: "Dropshipper account deactivated successfully. Historical order and margin ledger preserved.",
      profile: deactivatedProfile
    });

  } catch (error) {
    console.error("Deactivate Dropshipper Account Error:", error);
    return res.status(500).json({ error: error.message || "Failed to deactivate account" });
  }
};

/**
 * 5. RESTORE DROPSHIPPER ACCOUNT
 * Route: POST /api/v1/dropshipper/profile/restore
 * Body: { firebaseUid, email }
 */
export const restoreDropshipperAccount = async (req, res) => {
  try {
    if (!assertHasRole(req, res, ['ADMIN'])) return;

    const { firebaseUid, email } = req.body;

    if (!firebaseUid && !email) {
      return res.status(400).json({ error: "Missing Firebase UID or email in request body" });
    }

    let profile = null;
    if (firebaseUid) {
      profile = await prisma.profile.findUnique({
        where: { id: firebaseUid }
      });
    }

    if (!profile && email) {
      profile = await prisma.profile.findFirst({
        where: { email: { equals: email.trim(), mode: 'insensitive' } }
      });
    }

    if (!profile) {
      return res.status(404).json({ error: "Dropshipper profile not found in database" });
    }

    const restoredProfile = await prisma.profile.update({
      where: { id: profile.id },
      data: {
        isDeleted: false,
        deletedAt: null
      }
    });

    return res.status(200).json({
      success: true,
      message: "Dropshipper account restored successfully.",
      profile: restoredProfile
    });

  } catch (error) {
    console.error("Restore Dropshipper Account Error:", error);
    return res.status(500).json({ error: error.message || "Failed to restore account" });
  }
};

