import prisma from '../../config/prisma.js';
import { isPlatformOwnerEmail } from '../../config/platformOwner.js';
import { logAdminAction } from '../../utils/auditLogger.js';
import {
  signOptionalServerToken,
  authenticateLoginToken,
  resolveLoginProfileByVerifiedToken,
} from '../../utils/tokenVerifier.util.js';

// 1. REGISTER ADMIN
export const registerAdmin = async (req, res) => {
  try {
    const authCtx = await authenticateLoginToken(req, res);
    if (!authCtx) return;

    const { fullName } = req.body || {};
    const firebaseUid = authCtx.uid;
    const cleanEmail = authCtx.tokenEmail;

    if (!cleanEmail) {
      return res.status(400).json({ error: 'Verified email is required in authentication token' });
    }

    let profile = await prisma.profile.findFirst({
      where: {
        OR: [
          { id: { in: authCtx.candidateIds } },
          { email: { equals: cleanEmail, mode: 'insensitive' } },
        ],
      },
    });

    if (profile) {
      return res.status(400).json({ error: 'User already registered with this email' });
    }

    const isMaster = isPlatformOwnerEmail(cleanEmail) && authCtx.verifiedEmail === cleanEmail;

    profile = await prisma.profile.create({
      data: {
        id: firebaseUid,
        email: cleanEmail,
        role: isMaster ? 'ADMIN' : 'CUSTOMER',
        isActive: isMaster,
        fullName: fullName || 'New Admin',
      },
    });

    const existingStaff = await prisma.staffRoleConfig?.findFirst?.({
      where: {
        OR: [
          { email: { equals: cleanEmail, mode: 'insensitive' } },
          { firebaseUid },
        ],
      },
    });

    if (!existingStaff && prisma.staffRoleConfig?.upsert) {
      const newStaff = await prisma.staffRoleConfig.upsert({
        where: { email: cleanEmail },
        update: {},
        create: {
          id: 'staff_' + firebaseUid,
          firebaseUid,
          email: cleanEmail,
          fullName: (fullName || 'New Admin').trim(),
          role: isMaster ? 'SUPER_ADMIN' : 'PENDING',
          permissions: isMaster ? ['ALL'] : [],
          status: isMaster ? 'ACTIVE' : 'PENDING_VERIFICATION',
          isVerified: isMaster,
          createdBy: 'Self Registration (Portal)',
        },
      });

      await logAdminAction({
        adminEmail: cleanEmail,
        adminName: fullName?.trim() || 'New Admin',
        action: 'ADMIN_REGISTERED',
        targetType: 'STAFF',
        targetId: newStaff.id,
        details: `New admin registered: ${cleanEmail}. Status: ${newStaff.status}, Verified: ${newStaff.isVerified}`,
      });
    }

    return res.status(201).json({
      success: true,
      message: isMaster
        ? 'Master Admin Registered & Verified Successfully'
        : 'Admin registration submitted! Your account is pending verification and role assignment by the Master Admin.',
      user: profile,
      isPendingVerification: !isMaster,
    });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
};

// 2. LOGIN ADMIN (Strict Verification Gate)
export const loginAdmin = async (req, res) => {
  try {
    const authCtx = await authenticateLoginToken(req, res);
    if (!authCtx) return;

    const profile = await resolveLoginProfileByVerifiedToken(prisma, authCtx);

    if (!profile) {
      return res.status(404).json({ error: 'Admin Profile not found in database' });
    }

    if (profile.isActive === false || profile.isDeleted === true) {
      return res.status(403).json({
        success: false,
        error: 'Aapka admin account inactive/deactivated hai. Kripya Master Admin se contact karein.',
        code: 'ACCOUNT_DEACTIVATED',
      });
    }

    if (profile.role !== 'ADMIN' && profile.role !== 'SUPER_ADMIN') {
      return res
        .status(403)
        .json({ error: 'Access Denied: Your account does not have ADMIN privileges.' });
    }

    const cleanEmail = (profile.email || authCtx.verifiedEmail || '').trim().toLowerCase();

    // Exclusive Root Master Admin is permanently verified only with trusted email claim
    const isMaster = isPlatformOwnerEmail(cleanEmail) && authCtx.verifiedEmail === cleanEmail;

    if (!isMaster) {
      const staffMember = await prisma.staffRoleConfig?.findFirst?.({
        where: {
          OR: [
            ...(cleanEmail ? [{ email: { equals: cleanEmail, mode: 'insensitive' } }] : []),
            { firebaseUid: profile.id },
          ],
        },
      });

      if (
        !staffMember ||
        staffMember.isVerified === false ||
        staffMember.status === 'PENDING_VERIFICATION' ||
        staffMember.role === 'PENDING'
      ) {
        return res.status(403).json({
          success: false,
          error:
            'Aapka admin account abhi verify nahi hua hai. Kripya Master Admin se account verify aur role assign karwayein.',
          code: 'ACCOUNT_PENDING_VERIFICATION',
          isPendingVerification: true,
        });
      }

      if (staffMember.status === 'INACTIVE') {
        return res.status(403).json({
          success: false,
          error:
            'Aapka admin account inactive/deactivated hai. Kripya Master Admin se contact karein.',
          code: 'ACCOUNT_DEACTIVATED',
        });
      }
    }

    const token = signOptionalServerToken({
      uid: profile.id,
      sub: profile.id,
      email: profile.email || undefined,
      role: profile.role,
    });

    return res.status(200).json({
      success: true,
      message: 'Login Success',
      ...(token ? { token } : {}),
      user: profile,
    });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
};
