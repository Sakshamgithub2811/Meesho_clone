import admin from '../../config/firebaseAdmin.js';
import prisma from '../../config/prisma.js';
import { uploadBase64ToSupabase } from '../../services/supabaseStorage.service.js';

function generateRiderCode() {
  return `RDR-${Math.floor(10000 + Math.random() * 90000)}`;
}

async function storeKycAsset(dataOrUrl, filename) {
  if (!dataOrUrl) return null;
  if (dataOrUrl.startsWith('http://') || dataOrUrl.startsWith('https://')) {
    return dataOrUrl;
  }
  if (dataOrUrl.startsWith('data:')) {
    try {
      const res = await uploadBase64ToSupabase({
        base64Data: dataOrUrl,
        filename,
        folder: 'rider-kyc',
      });
      if (res?.url) return res.url;
    } catch {
      return dataOrUrl;
    }
  }
  return dataOrUrl;
}

/**
 * POST /api/logistics/portal/login
 * Pure Firebase Auth gate for Standalone /logistics (Hub Manager) and /rider (Courier Boy) portals
 */
export const loginStandalonePortal = async (req, res) => {
  try {
    const portalType = String(req.body?.portalType || 'HUB_MANAGER').toUpperCase();
    const uid = req.user.id;
    const email = req.user.email;

    const profile = await prisma.profile.findFirst({
      where: {
        OR: [{ id: uid }, ...(email ? [{ email: email.toLowerCase() }] : [])],
      },
      include: {
        riderProfile: {
          include: { assignedWarehouse: true },
        },
      },
    });

    if (!profile) {
      return res.status(404).json({
        success: false,
        message: 'Account profile not found. Please register first.',
      });
    }

    if (profile.isActive === false) {
      return res.status(403).json({
        success: false,
        message: 'Your account has been suspended by administration.',
      });
    }

    const role = (profile.role || '').toUpperCase();

    if (portalType === 'RIDER') {
      if (!['DRIVER', 'ADMIN'].includes(role) && !profile.riderProfile) {
        return res.status(403).json({
          success: false,
          message: 'Access Denied: This portal is restricted to Courier Delivery Riders.',
        });
      }

      if (!profile.riderProfile) {
        return res.status(403).json({
          success: false,
          code: 'RIDER_ONBOARDING_INCOMPLETE',
          message: 'Rider KYC profile not found. Please complete Rider Onboarding.',
        });
      }

      return res.status(200).json({
        success: true,
        message: 'Rider authenticated successfully',
        data: {
          user: {
            id: profile.id,
            email: profile.email,
            fullName: profile.fullName,
            phone: profile.phone,
            role: profile.role,
          },
          rider: profile.riderProfile,
        },
      });
    }

    // HUB_MANAGER portal
    if (!['ADMIN', 'LOGISTICS_MANAGER', 'LOGISTICS_ADMIN', 'WAREHOUSE_MANAGER'].includes(role)) {
      return res.status(403).json({
        success: false,
        message: 'Access Denied: Hub Manager or Admin role required for /logistics control tower.',
      });
    }

    return res.status(200).json({
      success: true,
      message: 'Logistics Control Tower authenticated successfully',
      data: {
        user: {
          id: profile.id,
          email: profile.email,
          fullName: profile.fullName,
          phone: profile.phone,
          role: profile.role,
        },
      },
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * POST /api/logistics/rider/auth/register
 * Rapido-style Self-Registration by Courier Boy (Firebase verified -> enters PENDING_APPROVAL until Hub Manager approves)
 */
export const selfRegisterRider = async (req, res) => {
  try {
    const uid = req.user.id;
    const email = (req.body.email || req.user.email || '').trim().toLowerCase();
    const {
      fullName,
      phone,
      vehicleType = 'TWO_WHEELER',
      vehicleNumber,
      drivingLicenseNo,
      aadhaarLast4,
      upiId,
      preferredWarehouseId,
      licenseImageBase64,
      aadhaarImageBase64,
    } = req.body;

    if (!fullName || !phone || !drivingLicenseNo || !vehicleNumber) {
      return res.status(400).json({
        success: false,
        message: 'fullName, phone, vehicleNumber, and drivingLicenseNo are required.',
      });
    }

    const [licenseImageUrl, aadhaarImageUrl] = await Promise.all([
      storeKycAsset(licenseImageBase64, `dl_${uid}.png`),
      storeKycAsset(aadhaarImageBase64, `aadhaar_${uid}.png`),
    ]);

    const result = await prisma.$transaction(async (tx) => {
      const profile = await tx.profile.upsert({
        where: { id: uid },
        update: {
          fullName: fullName.trim(),
          phone: phone.trim(),
          email: email || undefined,
        },
        create: {
          id: uid,
          email: email || `${uid}@rider.meesho`,
          fullName: fullName.trim(),
          phone: phone.trim(),
          role: 'CUSTOMER',
        },
      });

      const existingRider = await tx.logisticsRider.findUnique({ where: { profileId: uid } });
      if (existingRider) {
        const updatedRider = await tx.logisticsRider.update({
          where: { id: existingRider.id },
          data: {
            vehicleType,
            vehicleNumber: vehicleNumber.trim().toUpperCase(),
            drivingLicenseNo: drivingLicenseNo.trim().toUpperCase(),
            aadhaarLast4: aadhaarLast4 ? String(aadhaarLast4).slice(-4) : existingRider.aadhaarLast4,
            upiId: upiId || existingRider.upiId,
            assignedWarehouseId: preferredWarehouseId || existingRider.assignedWarehouseId,
            licenseImageUrl: licenseImageUrl || existingRider.licenseImageUrl,
            aadhaarImageUrl: aadhaarImageUrl || existingRider.aadhaarImageUrl,
            kycStatus: existingRider.kycStatus === 'REJECTED' ? 'PENDING_APPROVAL' : existingRider.kycStatus,
          },
          include: { assignedWarehouse: true },
        });
        return { profile, rider: updatedRider };
      }

      const rider = await tx.logisticsRider.create({
        data: {
          profileId: uid,
          riderCode: generateRiderCode(),
          assignedWarehouseId: preferredWarehouseId || null,
          vehicleType,
          vehicleNumber: vehicleNumber.trim().toUpperCase(),
          drivingLicenseNo: drivingLicenseNo.trim().toUpperCase(),
          aadhaarLast4: aadhaarLast4 ? String(aadhaarLast4).slice(-4) : null,
          upiId: upiId || null,
          licenseImageUrl,
          aadhaarImageUrl,
          onboardingSource: 'SELF_REGISTER',
          kycStatus: 'PENDING_APPROVAL',
        },
        include: { assignedWarehouse: true },
      });

      return { profile, rider };
    }, { maxWait: 10000, timeout: 20000 });

    return res.status(201).json({
      success: true,
      message: 'Rider registration submitted! Awaiting Hub Manager verification & hub assignment.',
      data: result,
    });
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message });
  }
};

/**
 * POST /api/logistics/riders
 * Flipkart Ekart style Direct Rider Creation by Hub Manager (Instantly APPROVED & Hub-Assigned with Password)
 */
export const createRiderByManager = async (req, res) => {
  try {
    const {
      fullName,
      email,
      phone,
      password,
      assignedWarehouseId,
      vehicleType = 'TWO_WHEELER',
      vehicleNumber,
      drivingLicenseNo,
      aadhaarLast4,
      upiId,
      cashLimit = 15000,
    } = req.body;

    if (!fullName || !email || !phone || !assignedWarehouseId || !vehicleNumber) {
      return res.status(400).json({
        success: false,
        message: 'fullName, email, phone, assignedWarehouseId, and vehicleNumber are required.',
      });
    }

    const cleanEmail = email.trim().toLowerCase();
    const initialPassword = typeof password === 'string' ? password.trim() : '';
    if (initialPassword.length < 12 || initialPassword.length > 128) {
      return res.status(400).json({ success: false, message: 'Provide an initial rider password of 12 to 128 characters.' });
    }

    let firebaseUid = null;
    if (admin?.auth) {
      try {
        await admin.auth().getUserByEmail(cleanEmail);
        return res.status(409).json({
          success: false,
          message: 'This identity is already registered. Use rider approval or the account recovery flow.',
        });
      } catch (err) {
        if (err.code === 'auth/user-not-found') {
          const createdFb = await admin.auth().createUser({
            email: cleanEmail,
            password: initialPassword,
            displayName: fullName.trim(),
          });
          firebaseUid = createdFb.uid;
        } else {
          throw err;
        }
      }
    }

    if (!firebaseUid) {
      throw new Error('Firebase Auth could not provision UID for rider.');
    }

    const result = await prisma.$transaction(async (tx) => {
      const profile = await tx.profile.upsert({
        where: { id: firebaseUid },
        update: {
          email: cleanEmail,
          fullName: fullName.trim(),
          phone: phone.trim(),
          role: 'DRIVER',
          isActive: true,
        },
        create: {
          id: firebaseUid,
          email: cleanEmail,
          fullName: fullName.trim(),
          phone: phone.trim(),
          role: 'DRIVER',
          isActive: true,
        },
      });

      const existingRider = await tx.logisticsRider.findUnique({ where: { profileId: firebaseUid } });
      const rider = existingRider
        ? await tx.logisticsRider.update({
            where: { id: existingRider.id },
            data: {
              assignedWarehouseId,
              vehicleType,
              vehicleNumber: vehicleNumber.trim().toUpperCase(),
              drivingLicenseNo: drivingLicenseNo ? drivingLicenseNo.trim().toUpperCase() : existingRider.drivingLicenseNo,
              aadhaarLast4: aadhaarLast4 ? String(aadhaarLast4).slice(-4) : existingRider.aadhaarLast4,
              upiId: upiId || existingRider.upiId,
              cashLimit: Number(cashLimit) || 15000,
              onboardingSource: 'HUB_MANAGER',
              kycStatus: 'APPROVED',
              approvedBy: req.user?.email || 'Hub Manager',
              approvedAt: new Date(),
            },
            include: { assignedWarehouse: true, profile: { select: { id: true, fullName: true, email: true, phone: true } } },
          })
        : await tx.logisticsRider.create({
            data: {
              profileId: firebaseUid,
              riderCode: generateRiderCode(),
              assignedWarehouseId,
              vehicleType,
              vehicleNumber: vehicleNumber.trim().toUpperCase(),
              drivingLicenseNo: drivingLicenseNo ? drivingLicenseNo.trim().toUpperCase() : null,
              aadhaarLast4: aadhaarLast4 ? String(aadhaarLast4).slice(-4) : null,
              upiId: upiId || null,
              cashLimit: Number(cashLimit) || 15000,
              onboardingSource: 'HUB_MANAGER',
              kycStatus: 'APPROVED',
              approvedBy: req.user?.email || 'Hub Manager',
              approvedAt: new Date(),
            },
            include: { assignedWarehouse: true, profile: { select: { id: true, fullName: true, email: true, phone: true } } },
          });

      return { profile, rider };
    }, { maxWait: 10000, timeout: 20000 });

    return res.status(201).json({
      success: true,
      message: `Rider "${fullName.trim()}" onboarded & activated.`,
      data: result.rider,
    });
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message });
  }
};

/**
 * GET /api/logistics/riders
 * Lists all riders with KYC status, hub, online state, cash-in-hand & deliveries
 */
export const listRiders = async (req, res) => {
  try {
    const { kycStatus, warehouseId, isOnline } = req.query;
    const where = {};
    if (kycStatus && kycStatus !== 'ALL') where.kycStatus = kycStatus;
    if (warehouseId) where.assignedWarehouseId = warehouseId;
    if (isOnline === 'true') where.isOnline = true;

    const riders = await prisma.logisticsRider.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      include: {
        profile: { select: { id: true, fullName: true, email: true, phone: true, isActive: true } },
        assignedWarehouse: { select: { id: true, warehouseCode: true, name: true, city: true } },
        _count: { select: { runsheets: true } },
      },
    });

    return res.status(200).json({ success: true, count: riders.length, data: riders });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * PATCH /api/logistics/riders/:id/kyc
 * Hub Manager approves/rejects/suspends a self-registered rider & assigns Hub
 */
export const reviewRiderKyc = async (req, res) => {
  try {
    const { id } = req.params;
    const { kycStatus, assignedWarehouseId, rejectionReason, cashLimit } = req.body;

    if (!['APPROVED', 'REJECTED', 'SUSPENDED', 'PENDING_APPROVAL'].includes(kycStatus)) {
      return res.status(400).json({ success: false, message: 'Invalid kycStatus value.' });
    }

    if (kycStatus === 'APPROVED' && !assignedWarehouseId) {
      const existing = await prisma.logisticsRider.findUnique({ where: { id } });
      if (!existing?.assignedWarehouseId) {
        return res.status(400).json({
          success: false,
          message: 'Please assign a Home Warehouse Hub before approving this rider.',
        });
      }
    }

    const updated = await prisma.$transaction(async (tx) => {
      const riderRow = await tx.logisticsRider.update({
        where: { id },
        data: {
          kycStatus,
          ...(assignedWarehouseId ? { assignedWarehouseId } : {}),
          ...(cashLimit !== undefined ? { cashLimit: Number(cashLimit) } : {}),
          ...(kycStatus === 'APPROVED'
            ? { approvedBy: req.user?.email || 'Hub Manager', approvedAt: new Date(), rejectionReason: null }
            : { rejectionReason: rejectionReason || null }),
        },
        include: {
          profile: { select: { id: true, fullName: true, email: true, phone: true, role: true } },
          assignedWarehouse: true,
        },
      });

      if (riderRow?.profileId) {
        if (kycStatus === 'APPROVED') {
          await tx.profile.update({
            where: { id: riderRow.profileId },
            data: { role: 'DRIVER', isActive: true },
          });
        } else if (kycStatus === 'SUSPENDED') {
          await tx.profile.update({
            where: { id: riderRow.profileId },
            data: { isActive: false },
          });
        }
      }

      return riderRow;
    });

    return res.status(200).json({
      success: true,
      message: `Rider ${updated.riderCode} updated to ${kycStatus}.`,
      data: updated,
    });
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message });
  }
};
