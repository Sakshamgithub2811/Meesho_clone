import prisma from '../../config/prisma.js';
import { getDirectStaff, saveStaff } from './adminStaff.controller.js';
import { logAdminAction } from '../../utils/auditLogger.js';
import { signOptionalServerToken } from '../../utils/tokenVerifier.util.js';

export const ROOT_MASTER_EMAIL = 'sakshamshrivastava2811@gmail.com';

// 1. REGISTER ADMIN
export const registerAdmin = async (req, res) => {
  try {
    const { firebaseUid, email, fullName } = req.body;

    if (!firebaseUid || !email) {
      return res.status(400).json({ error: "Missing Firebase Uid and Email" });
    }

    const cleanEmail = email.trim().toLowerCase();

    let profile = await prisma.profile.findFirst({
      where: {
        OR: [
          { id: firebaseUid },
          { email: cleanEmail }
        ]
      }
    });

    if (profile) {
      return res.status(400).json({ error: "User already registered with this email" });
    }

    profile = await prisma.profile.create({
      data: {
        id: firebaseUid,
        email: cleanEmail,
        role: "ADMIN",
        fullName: fullName || "New Admin"
      }
    });

    // Auto-register in Staff Roster with verification status
    const staffList = getDirectStaff();
    const existingIndex = staffList.findIndex((s) => s.email?.toLowerCase() === cleanEmail);
    const isMaster = cleanEmail === ROOT_MASTER_EMAIL;

    if (existingIndex === -1) {
      const newStaff = {
        id: 'staff_' + firebaseUid,
        firebaseUid,
        email: cleanEmail,
        fullName: (fullName || 'New Admin').trim(),
        role: isMaster ? 'SUPER_ADMIN' : 'PENDING',
        permissions: isMaster ? ['ALL'] : [],
        status: isMaster ? 'ACTIVE' : 'PENDING_VERIFICATION',
        isVerified: isMaster,
        createdAt: new Date().toISOString(),
        createdBy: 'Self Registration (Portal)'
      };
      staffList.push(newStaff);
      saveStaff(staffList);

      await logAdminAction({
        adminEmail: cleanEmail,
        adminName: fullName?.trim() || 'New Admin',
        action: 'ADMIN_REGISTERED',
        targetType: 'STAFF',
        targetId: newStaff.id,
        details: `New admin registered: ${cleanEmail}. Status: ${newStaff.status}, Verified: ${newStaff.isVerified}`
      });
    }

    return res.status(201).json({
      success: true,
      message: isMaster
        ? 'Master Admin Registered & Verified Successfully'
        : 'Admin registration submitted! Your account is pending verification and role assignment by the Master Admin.',
      user: profile,
      isPendingVerification: !isMaster
    });

  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
};

// 2. LOGIN ADMIN (Strict Verification Gate)
export const loginAdmin = async (req, res) => {
  try {
    const { firebaseUid, email } = req.body;

    if (!firebaseUid || !email) {
      return res.status(400).json({ error: "Missing Firebase Uid and Email" });
    }

    const cleanEmail = email.trim().toLowerCase();

    const profile = await prisma.profile.findFirst({
      where: {
        OR: [
          { id: firebaseUid },
          { email: cleanEmail }
        ]
      }
    });

    if (!profile) {
      return res.status(404).json({ error: "Admin Profile not found in database" });
    }

    if (profile.role !== 'ADMIN' && profile.role !== 'SUPER_ADMIN') {
      return res.status(403).json({ error: 'Access Denied: Your account does not have ADMIN privileges.' });
    }

    // Exclusive Root Master Admin is permanently verified
    const isMaster = cleanEmail === ROOT_MASTER_EMAIL;

    if (!isMaster) {
      const staffList = getDirectStaff();
      const staffMember = staffList.find(
        (s) => s.email?.toLowerCase() === cleanEmail || s.firebaseUid === firebaseUid
      );

      // If user is not yet verified or role is still PENDING
      if (!staffMember || staffMember.isVerified === false || staffMember.status === 'PENDING_VERIFICATION' || staffMember.role === 'PENDING') {
        return res.status(403).json({
          success: false,
          error: "Aapka admin account abhi verify nahi hua hai. Kripya Master Admin se account verify aur role assign karwayein.",
          code: "ACCOUNT_PENDING_VERIFICATION",
          isPendingVerification: true
        });
      }

      // If user is marked INACTIVE
      if (staffMember.status === 'INACTIVE') {
        return res.status(403).json({
          success: false,
          error: "Aapka admin account inactive/deactivated hai. Kripya Master Admin se contact karein.",
          code: "ACCOUNT_DEACTIVATED"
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
      user: profile
    });

  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
};