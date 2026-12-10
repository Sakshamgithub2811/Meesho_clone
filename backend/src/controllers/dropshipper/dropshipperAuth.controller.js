import prisma from '../../config/prisma.js';
import {
  signOptionalServerToken,
  authenticateLoginToken,
  resolveLoginProfileByVerifiedToken,
} from '../../utils/tokenVerifier.util.js';

// 1. REGISTER DROPSHIPPER
export const registerDropshipper = async (req, res) => {
  try {
    const authCtx = await authenticateLoginToken(req, res);
    if (!authCtx) return;

    const { fullName, phone, businessName } = req.body || {};
    const firebaseUid = authCtx.uid;
    const cleanEmail = authCtx.tokenEmail;

    if (!cleanEmail) {
      return res.status(400).json({ error: "Verified email is required in authentication token" });
    }

    const cleanPhone = (phone && typeof phone === 'string' && phone.trim().length > 0) ? phone.trim() : null;

    // Check if account already exists with this verified UID
    const existingProfile = await prisma.profile.findFirst({
      where: { id: { in: authCtx.candidateIds } }
    });

    if (existingProfile) {
      if (existingProfile.role !== 'DROPSHIPPER' && existingProfile.role !== 'RESELLER') {
        return res.status(403).json({
          error: "Access Denied: Your account role is not registered as a Dropshipper"
        });
      }
      return res.status(200).json({ 
        success: true, 
        message: "Dropshipper account already exists. Please login.", 
        user: existingProfile 
      });
    }

    // Check if email or phone is already taken by another account
    const conflictConditions = [{ email: { equals: cleanEmail, mode: 'insensitive' } }];
    if (cleanPhone) {
      conflictConditions.push({ phone: cleanPhone });
    }

    const existingConflict = await prisma.profile.findFirst({
      where: {
        OR: conflictConditions
      }
    });

    if (existingConflict) {
      if (existingConflict.email?.toLowerCase() === cleanEmail.toLowerCase()) {
        return res.status(400).json({ error: "An account with this email address already exists. Please login." });
      }
      if (cleanPhone && existingConflict.phone === cleanPhone) {
        return res.status(400).json({ error: "An account with this phone number already exists." });
      }
    }

    const profile = await prisma.profile.create({
      data: {
        id: firebaseUid,
        email: cleanEmail,
        phone: cleanPhone,
        role: "DROPSHIPPER",
        fullName: (fullName && fullName.trim()) || (businessName && businessName.trim()) || "Dropshipper Partner"
      }
    });

    // Auto-create wallet for dropshipper if not exists
    try {
      await prisma.wallet.create({
        data: {
          userId: profile.id,
          balance: 0,
          pending: 0
        }
      });
    } catch (wErr) {
      // Wallet creation non-blocking if already exists
    }

    return res.status(201).json({
      success: true,
      message: 'Dropshipper Registered Successfully',
      user: profile
    });

  } catch (error) {
    if (error.code === 'P2002') {
      const field = error.meta?.target ? (Array.isArray(error.meta.target) ? error.meta.target.join(', ') : error.meta.target) : 'field';
      return res.status(400).json({ error: `An account with this ${field} is already registered.` });
    }
    return res.status(500).json({ error: error.message });
  }
};

// 2. LOGIN DROPSHIPPER (With Self-Healing Auto-Sync)
export const loginDropshipper = async (req, res) => {
  try {
    const authCtx = await authenticateLoginToken(req, res);
    if (!authCtx) return;

    const firebaseUid = authCtx.uid;
    const cleanEmail = authCtx.tokenEmail;

    // Step 1 & 2: Find strictly by verified UID or verified email (never unverified email/body UID)
    let profile = await resolveLoginProfileByVerifiedToken(prisma, authCtx);

    // Step 3: Self-Healing: If user passed Firebase Auth but profile is missing in PostgreSQL, auto-create it!
    if (!profile) {
      if (!cleanEmail) {
        return res.status(400).json({ error: "Verified email is required to provision dropshipper profile" });
      }

      const emailConflict = await prisma.profile.findFirst({
        where: { email: { equals: cleanEmail, mode: 'insensitive' } }
      });
      if (emailConflict) {
        return res.status(403).json({
          error: "Email address is already registered to another account. Please verify your email or login with that account."
        });
      }

      profile = await prisma.profile.create({
        data: {
          id: firebaseUid,
          email: cleanEmail,
          role: "DROPSHIPPER",
          fullName: "Verified Dropshipper"
        }
      });

      try {
        await prisma.wallet.create({
          data: {
            userId: profile.id,
            balance: 0,
            pending: 0
          }
        });
      } catch (wErr) {
        // Non-blocking wallet creation
      }
    }

    // Step 4: Strict Role Guard (Only DROPSHIPPER or RESELLER can login here)
    if (profile.role !== 'DROPSHIPPER' && profile.role !== 'RESELLER') {
      return res.status(403).json({ error: 'Access Denied: Your account role is not registered as a Dropshipper' });
    }

    // Step 4b: Soft Delete / Suspension Guard (Prevent login if account is deactivated)
    if (profile.isDeleted || profile.isActive === false) {
      return res.status(403).json({
        error: 'Your Dropshipper account has been deactivated. Please contact support or admin to restore your account.',
        isDeactivated: true
      });
    }

    // Step 5: Fetch latest KYC application status from database
    const latestKycApp = await prisma.kYCApplication.findFirst({
      where: {
        userId: profile.id,
        type: { equals: 'dropshipper', mode: 'insensitive' }
      },
      orderBy: { createdAt: 'desc' }
    });

    const kycStatus = latestKycApp ? latestKycApp.status.toUpperCase() : 'NOT_SUBMITTED';

    const token = signOptionalServerToken({
      uid: profile.id,
      sub: profile.id,
      email: profile.email || undefined,
      role: profile.role,
    });

    return res.status(200).json({
      success: true,
      message: 'Dropshipper Login Success',
      ...(token ? { token } : {}),
      user: {
        ...profile,
        kycStatus
      }
    });

  } catch (error) {
    console.error("Dropshipper Login Error:", error);
    return res.status(500).json({ error: error.message });
  }
};
