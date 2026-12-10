import prisma from '../../config/prisma.js';
import bcrypt from 'bcryptjs';
import { signServerToken, signOptionalServerToken } from '../../utils/tokenVerifier.util.js';

// 1. REGISTER SUPPLIER (Firebase UID Based with Pre-Authorized Staff Linking & Super Admin Approval Gate)
export const registerSupplier = async (req, res) => {
  try {
    const { firebaseUid, email, fullName, storeName, phone, supplierRole, role, password } = req.body;

    // Strictly block self-registration or privilege escalation as SUPPLIER_SUPER_ADMIN
    if (
      String(supplierRole || '').toUpperCase() === 'SUPPLIER_SUPER_ADMIN' ||
      String(role || '').toUpperCase() === 'SUPPLIER_SUPER_ADMIN'
    ) {
      return res.status(403).json({
        success: false,
        error: 'SUPPLIER_SUPER_ADMIN is a protected singleton role and cannot be registered publicly.',
      });
    }

    if (!firebaseUid || !email) {
      return res.status(400).json({ error: "Missing Firebase Uid and Email" });
    }

    const cleanEmail = email.trim().toLowerCase();
    const cleanPhone = phone ? phone.trim().replace(/[^0-9]/g, '') : null;

    // Check if user already exists by ID, email or phone
    let profile = await prisma.profile.findFirst({
      where: {
        OR: [
          { id: firebaseUid },
          { email: { equals: cleanEmail, mode: 'insensitive' } },
          ...(cleanPhone ? [{ phone: cleanPhone }] : [])
        ]
      }
    });

    if (profile) {
      // If user was pre-created as staff by Store Owner (id: staff_...), link to their new Firebase UID!
      if (profile.id !== firebaseUid) {
        await prisma.$executeRawUnsafe(`
          UPDATE profiles
          SET id = $1,
              full_name = COALESCE(full_name, $2),
              store_name = COALESCE(store_name, $3),
              phone = COALESCE(phone, $4),
              approval_status = COALESCE(approval_status, 'APPROVED'),
              is_active = true,
              updated_at = NOW()
          WHERE id = $5
        `, firebaseUid, fullName || profile.fullName, storeName || profile.storeName, cleanPhone || profile.phone, profile.id);
        profile.id = firebaseUid;
      }

      const approvalRows = await prisma.$queryRawUnsafe(
        `SELECT COALESCE(approval_status, 'APPROVED') AS "approvalStatus", rejection_reason AS "rejectionReason" FROM profiles WHERE id = $1 LIMIT 1`,
        profile.id
      );
      const approvalStatus = approvalRows?.[0]?.approvalStatus || 'APPROVED';

      return res.status(200).json({
        success: true,
        pendingApproval: approvalStatus === 'PENDING',
        approvalStatus,
        message: 'Pre-registered account linked successfully!',
        user: { ...profile, approvalStatus }
      });
    }

    const ownerPermissions = [
      "overview", "inventory", "add-product", "orders", "finance",
      "dropship", "returns", "reviews", "kyc", "analytics", "profile", "staff"
    ];
    const passwordHash = password && String(password).trim().length >= 6
      ? await bcrypt.hash(String(password).trim(), 10)
      : null;

    // Brand-new self-registered Store Owner starts in PENDING approval status until SUPPLIER_SUPER_ADMIN approves
    await prisma.$executeRawUnsafe(`
      INSERT INTO profiles (
        id, email, full_name, store_name, phone, password_hash,
        role, tier, tier_label, supplier_role, permissions,
        approval_status, is_active, is_deleted, created_at, updated_at
      ) VALUES (
        $1, $2, $3, $4, $5, $6,
        'SUPPLIER', 'Silver', 'Silver Supplier', 'OWNER', $7::jsonb,
        'PENDING', false, false, NOW(), NOW()
      )
    `,
      firebaseUid,
      cleanEmail,
      fullName || "New Supplier",
      storeName || `${fullName || 'Supplier'}'s Store`,
      cleanPhone,
      passwordHash,
      JSON.stringify(ownerPermissions)
    );

    profile = await prisma.profile.findUnique({ where: { id: firebaseUid } });

    return res.status(201).json({
      success: true,
      pendingApproval: true,
      approvalStatus: 'PENDING',
      message: 'Registration submitted! Your store is pending Supplier Super Admin approval.',
      user: { ...profile, approvalStatus: 'PENDING' }
    });

  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
};

// 2. LOGIN SUPPLIER (Firebase UID Based with Pre-Authorized Staff Fallback)
export const loginSupplier = async (req, res) => {
  try {
    const { firebaseUid, email, phone, password } = req.body;

    if (!firebaseUid && !email && !phone) {
      return res.status(400).json({ success: false, error: "Missing Email, Phone, or Firebase Uid" });
    }

    const cleanEmail = email && typeof email === 'string' ? email.trim().toLowerCase() : null;
    const cleanPhone = phone && typeof phone === 'string' ? phone.trim().replace(/[^0-9]/g, '') : null;

    let profile = null;

    if (firebaseUid) {
      profile = await prisma.profile.findUnique({
        where: { id: firebaseUid }
      });
    }

    // Fallback: If not found by Firebase UID, lookup by email (case-insensitive)
    if (!profile && cleanEmail) {
      profile = await prisma.profile.findFirst({
        where: { email: { equals: cleanEmail, mode: 'insensitive' } }
      });
    }

    // Fallback: If still not found, lookup by phone
    if (!profile && cleanPhone) {
      profile = await prisma.profile.findFirst({
        where: { phone: cleanPhone }
      });
    }

    if (!profile) {
      return res.status(404).json({
        success: false,
        error: "Supplier profile not found in database. Please register as a supplier first or check your email."
      });
    }

    // Direct Database Password Verification (for Staff and Suppliers with passwordHash)
    if (password) {
      if (profile.passwordHash) {
        const isPasswordValid = await bcrypt.compare(password, profile.passwordHash);
        if (!isPasswordValid) {
          return res.status(401).json({
            success: false,
            error: "Invalid Email or Password. Please verify your credentials or contact your Store Owner."
          });
        }
      } else if (!firebaseUid) {
        // User has no passwordHash in DB and didn't provide Firebase Auth verification
        return res.status(400).json({
          success: false,
          needsFirebase: true,
          error: "Please authenticate using your registered Firebase account."
        });
      }
    }

    // If user was created with a temporary ID (like staff_...), link to firebaseUid if provided!
    if (profile && firebaseUid && profile.id !== firebaseUid && profile.id.startsWith('staff_')) {
      try {
        await prisma.$executeRawUnsafe(
          `UPDATE profiles SET id = $1, is_active = true, updated_at = NOW() WHERE id = $2`,
          firebaseUid,
          profile.id
        );
        profile.id = firebaseUid;
      } catch (linkErr) {
        console.warn('Failed to update profile PK to firebaseUid:', linkErr.message);
      }
    }

    if (profile.role !== 'SUPPLIER') {
      return res.status(403).json({
        success: false,
        error: 'Access Denied: Your role is not SUPPLIER'
      });
    }

    const approvalRows = await prisma.$queryRawUnsafe(
      `SELECT COALESCE(approval_status, 'APPROVED') AS "approvalStatus", rejection_reason AS "rejectionReason" FROM profiles WHERE id = $1 LIMIT 1`,
      profile.id
    );
    const ownApprovalStatus = (approvalRows?.[0]?.approvalStatus || 'APPROVED').toUpperCase();
    const ownRejectionReason = approvalRows?.[0]?.rejectionReason || null;
    const isSupplierSuperAdmin = (profile.supplierRole || '').toUpperCase() === 'SUPPLIER_SUPER_ADMIN';

    if (!isSupplierSuperAdmin) {
      let effectiveApproval = ownApprovalStatus;
      let effectiveReason = ownRejectionReason;
      let effectiveParentActive = true;

      if (profile.parentSupplierId) {
        const parentRows = await prisma.$queryRawUnsafe(
          `SELECT COALESCE(approval_status, 'APPROVED') AS "approvalStatus", rejection_reason AS "rejectionReason", is_active AS "isActive", is_deleted AS "isDeleted" FROM profiles WHERE id = $1 LIMIT 1`,
          profile.parentSupplierId
        );
        const parent = parentRows?.[0];
        if (!parent || parent.isDeleted) {
          return res.status(403).json({
            success: false,
            error: 'Store Owner account is no longer active.'
          });
        }
        effectiveApproval = (parent.approvalStatus || 'APPROVED').toUpperCase();
        effectiveReason = parent.rejectionReason || null;
        effectiveParentActive = parent.isActive !== false;
      }

      if (effectiveApproval === 'PENDING') {
        return res.status(403).json({
          success: false,
          approvalStatus: 'PENDING',
          error: 'Account Pending Verification: Your store registration is awaiting Supplier Super Admin approval.'
        });
      }

      if (effectiveApproval === 'REJECTED') {
        return res.status(403).json({
          success: false,
          approvalStatus: 'REJECTED',
          rejectionReason: effectiveReason,
          error: 'Registration Rejected: Please contact Supplier Onboarding Support.'
        });
      }

      if (!effectiveParentActive) {
        return res.status(403).json({
          success: false,
          isSuspended: true,
          error: 'Store Suspended: Your Store Owner account has been suspended by Supplier Super Admin.'
        });
      }
    }

    if (profile.isDeleted === true || profile.isActive === false) {
      return res.status(403).json({
        success: false,
        error: 'Account Suspended: Your supplier account has been deactivated. Please contact your administrator.',
        isSuspended: true,
      });
    }

    const tokenClaims = {
      uid: profile.id,
      sub: profile.id,
      email: profile.email || undefined,
      role: profile.role,
      supplierRole: profile.supplierRole || 'OWNER',
    };

    let signedToken;
    if (!firebaseUid) {
      if (!process.env.JWT_SECRET || !process.env.JWT_SECRET.trim()) {
        return res.status(500).json({
          success: false,
          error: 'Server authentication is not configured (JWT_SECRET missing).',
        });
      }
      signedToken = signServerToken(tokenClaims);
    } else {
      signedToken = signOptionalServerToken(tokenClaims);
    }

    return res.status(200).json({
      success: true,
      message: 'Login Success',
      ...(signedToken ? { token: signedToken } : {}),
      user: {
        ...profile,
        approvalStatus: ownApprovalStatus,
        rejectionReason: ownRejectionReason,
      }
    });

  } catch (error) {
    console.error('loginSupplier error:', error);
    return res.status(500).json({ success: false, error: error.message });
  }
};
