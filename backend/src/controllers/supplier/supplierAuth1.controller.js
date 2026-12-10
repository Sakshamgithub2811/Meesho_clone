import prisma from '../../config/prisma.js';
import bcrypt from 'bcryptjs';
import {
  signServerToken,
  authenticateLoginToken,
  resolveLoginProfileByVerifiedToken,
} from '../../utils/tokenVerifier.util.js';

// 1. REGISTER SUPPLIER (Firebase UID Based with Pre-Authorized Staff Linking & Super Admin Approval Gate)
export const registerSupplier = async (req, res) => {
  try {
    const { fullName, storeName, phone, supplierRole, role, password } = req.body || {};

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

    const authCtx = await authenticateLoginToken(req, res);
    if (!authCtx) return;

    const firebaseUid = authCtx.uid;
    const cleanEmail = authCtx.tokenEmail;

    if (!cleanEmail) {
      return res.status(400).json({ error: "Verified email is required in authentication token" });
    }

    const cleanPhone = phone ? String(phone).trim().replace(/[^0-9]/g, '') : null;

    // Check if user already exists by verified ID first, then email/phone
    let profile = await prisma.profile.findFirst({
      where: { id: { in: authCtx.candidateIds } }
    });

    if (!profile) {
      const existingByContact = await prisma.profile.findFirst({
        where: {
          OR: [
            { email: { equals: cleanEmail, mode: 'insensitive' } },
            ...(cleanPhone ? [{ phone: cleanPhone }] : [])
          ]
        }
      });

      if (existingByContact) {
        if (!existingByContact.id.startsWith('staff_')) {
          return res.status(409).json({
            success: false,
            error: 'An account with this email or phone is already registered. Please login.'
          });
        }

        const passwordMatches =
          Boolean(password && existingByContact.passwordHash) &&
          (await bcrypt.compare(String(password), existingByContact.passwordHash));

        if (!authCtx.isEmailTrusted && !passwordMatches) {
          return res.status(401).json({
            success: false,
            error: 'Please verify your email or provide your assigned staff password to claim this staff profile.'
          });
        }

        profile = existingByContact;
      }
    }

    if (profile) {
      // Only link pre-created staff_* profile to verified Firebase UID
      if (profile.id !== firebaseUid && profile.id.startsWith('staff_') && authCtx.verified.authSource === 'firebase') {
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

// 2. LOGIN SUPPLIER (Verified Firebase Bearer Token OR Password-Verified PostgreSQL Login)
export const loginSupplier = async (req, res) => {
  try {
    const authCtx = await authenticateLoginToken(req, res, { allowMissing: true });
    if (!authCtx) return;

    const { email, phone, password } = req.body || {};
    const cleanEmail = email && typeof email === 'string' ? email.trim().toLowerCase() : null;
    const cleanPhone = phone && typeof phone === 'string' ? phone.trim().replace(/[^0-9]/g, '') : null;
    const hasPassword = typeof password === 'string' && password.length > 0;

    let profile = null;

    if (authCtx.provided) {
      profile = await resolveLoginProfileByVerifiedToken(prisma, authCtx, { allowPhoneFallback: true });

      // Allow claiming pre-authorized staff_* record on initial Firebase signup only when email is verified OR password matches
      if (!profile && authCtx.tokenEmail && hasPassword) {
        const staffCandidate = await prisma.profile.findFirst({
          where: { email: { equals: authCtx.tokenEmail, mode: 'insensitive' } },
        });
        if (
          staffCandidate &&
          staffCandidate.id.startsWith('staff_') &&
          staffCandidate.passwordHash &&
          (await bcrypt.compare(password, staffCandidate.passwordHash))
        ) {
          profile = staffCandidate;
        }
      }

      if (!profile) {
        return res.status(404).json({
          success: false,
          error: "Supplier profile not found in database. Please register as a supplier first or check your email."
        });
      }

      // Only update staff_* profile ID with a verified Firebase token whose UID/email matches
      if (
        authCtx.verified.authSource === 'firebase' &&
        profile.id !== authCtx.uid &&
        profile.id.startsWith('staff_') &&
        (authCtx.isEmailTrusted ||
          (hasPassword && profile.passwordHash && (await bcrypt.compare(password, profile.passwordHash))))
      ) {
        try {
          await prisma.$executeRawUnsafe(
            `UPDATE profiles SET id = $1, is_active = true, updated_at = NOW() WHERE id = $2`,
            authCtx.uid,
            profile.id
          );
          profile.id = authCtx.uid;
        } catch (linkErr) {
          console.warn('Failed to update profile PK to firebaseUid:', linkErr.message);
        }
      }
    } else {
      // No verified Bearer token: require non-empty password AND verified passwordHash (never trust raw firebaseUid)
      if (!hasPassword) {
        return res.status(401).json({
          success: false,
          error: "Authentication failed: Password or verified Firebase token is required."
        });
      }

      if (!cleanEmail && !cleanPhone) {
        return res.status(400).json({ success: false, error: "Email or Phone is required" });
      }

      if (cleanEmail) {
        profile = await prisma.profile.findFirst({
          where: { email: { equals: cleanEmail, mode: 'insensitive' } }
        });
      }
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

      if (!profile.passwordHash) {
        return res.status(401).json({
          success: false,
          needsFirebase: true,
          error: "Please authenticate using your registered Firebase account."
        });
      }

      const isPasswordValid = await bcrypt.compare(password, profile.passwordHash);
      if (!isPasswordValid) {
        return res.status(401).json({
          success: false,
          error: "Invalid Email or Password. Please verify your credentials or contact your Store Owner."
        });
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

    if (!process.env.JWT_SECRET || !process.env.JWT_SECRET.trim()) {
      return res.status(500).json({
        success: false,
        error: 'Server authentication is not configured (JWT_SECRET missing).',
      });
    }

    const signedToken = signServerToken(tokenClaims);

    return res.status(200).json({
      success: true,
      message: 'Login Success',
      token: signedToken,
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
