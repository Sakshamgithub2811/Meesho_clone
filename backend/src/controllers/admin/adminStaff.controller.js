import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import prisma from '../../config/prisma.js';
import admin from '../../config/firebaseAdmin.js';
import { logAdminAction } from '../../utils/auditLogger.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const STAFF_FILE = path.resolve(__dirname, '../../config/staffRolesConfig.json');

export function getDirectStaff() {
  if (!fs.existsSync(STAFF_FILE)) {
    return [];
  }
  try {
    return JSON.parse(fs.readFileSync(STAFF_FILE, 'utf-8'));
  } catch (e) {
    return [];
  }
}

export function saveStaff(data) {
  fs.writeFileSync(STAFF_FILE, JSON.stringify(data, null, 2), 'utf-8');
}

export const ROLE_PERMISSIONS = {
  SUPER_ADMIN: ['ALL'],
  SUPPORT_AGENT: ['orders', 'returns', 'support'],
  CATALOG_MODERATOR: ['products', 'categories', 'reviews', 'banners'],
  FINANCE_OFFICER: ['finance', 'sellers', 'orders'],
  PENDING: []
};

/**
 * 1. GET ALL STAFF MEMBERS
 * Route: GET /api/v1/admin-staff
 * Automatically syncs with database registered admins from prisma.profile
 */
export const getStaffList = async (req, res) => {
  try {
    const staffList = getDirectStaff();

    // Sync all registered ADMIN users from PostgreSQL database
    let dbAdmins = [];
    try {
      if (prisma?.profile?.findMany) {
        dbAdmins = await prisma.profile.findMany({
          where: { role: 'ADMIN' },
          select: {
            id: true,
            email: true,
            fullName: true,
            createdAt: true,
            isActive: true
          }
        });
      }
    } catch (dbErr) {
      console.warn("Could not query DB profiles for admin sync:", dbErr.message);
    }

    let hasChanges = false;
    for (const adminUser of dbAdmins) {
      if (!adminUser.email) continue;
      const cleanEmail = adminUser.email.trim().toLowerCase();
      const existing = staffList.find((s) => s.email?.toLowerCase() === cleanEmail);

      const isMaster = cleanEmail === 'sakshamshrivastava2811@gmail.com';

      if (!existing) {
        staffList.push({
          id: 'staff_' + adminUser.id,
          firebaseUid: adminUser.id,
          email: cleanEmail,
          fullName: isMaster ? 'Saksham Shrivastava' : (adminUser.fullName || 'Registered Admin'),
          role: isMaster ? 'SUPER_ADMIN' : 'PENDING',
          permissions: isMaster ? ['ALL'] : [],
          status: isMaster ? 'ACTIVE' : 'PENDING_VERIFICATION',
          isVerified: isMaster,
          createdAt: adminUser.createdAt ? new Date(adminUser.createdAt).toISOString() : new Date().toISOString(),
          createdBy: 'Database Sync (Admin Registration)'
        });
        hasChanges = true;
      } else {
        if (!existing.firebaseUid && adminUser.id) {
          existing.firebaseUid = adminUser.id;
          hasChanges = true;
        }
        if (adminUser.fullName && existing.fullName !== adminUser.fullName && existing.fullName === 'New Admin') {
          existing.fullName = adminUser.fullName;
          hasChanges = true;
        }
        // Sole Root Master admin must always be verified
        if (isMaster && (!existing.isVerified || existing.role !== 'SUPER_ADMIN')) {
          existing.isVerified = true;
          existing.role = 'SUPER_ADMIN';
          existing.status = 'ACTIVE';
          existing.permissions = ['ALL'];
          existing.fullName = 'Saksham Shrivastava';
          hasChanges = true;
        }
      }
    }

    if (hasChanges) {
      saveStaff(staffList);
    }

    return res.status(200).json({ success: true, data: staffList });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * 2. CREATE NEW STAFF MEMBER
 * Route: POST /api/v1/admin-staff
 */
export const createStaffMember = async (req, res) => {
  try {
    const { email, fullName, password, role = 'SUPPORT_AGENT', customPermissions = [] } = req.body;

    if (!email || !email.trim() || !fullName || !fullName.trim()) {
      return res.status(400).json({ success: false, message: 'Name and email are required.' });
    }

    const cleanEmail = email.trim().toLowerCase();
    const staffList = getDirectStaff();

    if (staffList.some((s) => s.email.toLowerCase() === cleanEmail)) {
      return res.status(400).json({
        success: false,
        message: `Staff member with email "${cleanEmail}" already exists.`
      });
    }

    const permissions =
      role === 'SUPER_ADMIN'
        ? ['ALL']
        : role === 'CUSTOM'
        ? customPermissions
        : ROLE_PERMISSIONS[role] || ['orders', 'returns'];

    // 1. Sync or Create Firebase Auth User with Password
    let firebaseUid = null;
    const initialPassword = (password && password.trim().length >= 6) ? password.trim() : 'Meesho@123';

    try {
      if (admin?.auth) {
        try {
          const existingUser = await admin.auth().getUserByEmail(cleanEmail);
          firebaseUid = existingUser.uid;
          if (password && password.trim().length >= 6) {
            await admin.auth().updateUser(firebaseUid, {
              password: password.trim(),
              displayName: fullName.trim()
            });
          }
        } catch (getErr) {
          if (getErr.code === 'auth/user-not-found') {
            const createdUser = await admin.auth().createUser({
              email: cleanEmail,
              password: initialPassword,
              displayName: fullName.trim()
            });
            firebaseUid = createdUser.uid;
          } else {
            console.warn('[StaffController] Firebase lookup issue:', getErr.message);
          }
        }
      }
    } catch (fbErr) {
      console.warn('[StaffController] Firebase auth user provisioning warning:', fbErr.message);
    }

    // 2. Ensure Profile exists in PostgreSQL with ADMIN role
    if (firebaseUid) {
      await prisma.profile.upsert({
        where: { id: firebaseUid },
        update: {
          role: 'ADMIN',
          fullName: fullName.trim(),
          email: cleanEmail,
          isActive: true
        },
        create: {
          id: firebaseUid,
          email: cleanEmail,
          fullName: fullName.trim(),
          role: 'ADMIN',
          isActive: true
        }
      });
    } else {
      const existingProfile = await prisma.profile.findFirst({ where: { email: cleanEmail } });
      if (existingProfile) {
        await prisma.profile.update({
          where: { id: existingProfile.id },
          data: { role: 'ADMIN', fullName: fullName.trim(), isActive: true }
        });
        firebaseUid = existingProfile.id;
      }
    }

    // 3. Add to Staff Roster
    const newStaff = {
      id: 'staff_' + (firebaseUid || Date.now()),
      firebaseUid: firebaseUid || null,
      email: cleanEmail,
      fullName: fullName.trim(),
      role,
      permissions,
      status: 'ACTIVE',
      isVerified: true,
      createdAt: new Date().toISOString(),
      createdBy: req.user?.fullName || req.user?.email || 'Super Admin'
    };

    staffList.push(newStaff);
    saveStaff(staffList);

    // Audit log
    await logAdminAction({
      adminEmail: req.user?.email || 'Admin',
      adminName: req.user?.fullName || 'Super Admin',
      action: 'STAFF_MEMBER_CREATED',
      targetType: 'STAFF',
      targetId: newStaff.id,
      details: `Created new staff "${fullName.trim()}" with role ${role} (Firebase UID: ${firebaseUid || 'Pending'})`
    });

    return res.status(201).json({
      success: true,
      message: `Staff member "${fullName.trim()}" created successfully with login credentials! (Password: ${initialPassword})`,
      data: newStaff
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * 3. UPDATE STAFF STATUS OR PERMISSIONS
 * Route: PATCH /api/v1/admin-staff/:id
 */
export const updateStaffMember = async (req, res) => {
  try {
    const { id } = req.params;
    const { role, customPermissions, status, password } = req.body;

    const staffList = getDirectStaff();
    const index = staffList.findIndex((s) => s.id === id || s.firebaseUid === id);

    if (index === -1) {
      return res.status(404).json({ success: false, message: 'Staff member not found.' });
    }

    const prevRole = staffList[index].role;
    const prevStatus = staffList[index].status;

    // Optional Password Reset
    if (password && password.trim().length >= 6 && admin?.auth) {
      try {
        const uid = staffList[index].firebaseUid;
        if (uid) {
          await admin.auth().updateUser(uid, { password: password.trim() });
        } else if (staffList[index].email) {
          const fbUser = await admin.auth().getUserByEmail(staffList[index].email);
          await admin.auth().updateUser(fbUser.uid, { password: password.trim() });
          staffList[index].firebaseUid = fbUser.uid;
        }
      } catch (pwErr) {
        console.warn('[StaffController] Password update error:', pwErr.message);
      }
    }

    if (role) {
      staffList[index].role = role;
      if (role === 'SUPER_ADMIN') {
        staffList[index].permissions = ['ALL'];
      } else if (role === 'CUSTOM') {
        staffList[index].permissions = customPermissions || [];
      } else {
        staffList[index].permissions = ROLE_PERMISSIONS[role] || staffList[index].permissions;
      }

      // When role is assigned to a pending/unverified admin, verify and activate account
      if (!staffList[index].isVerified || staffList[index].status === 'PENDING_VERIFICATION' || staffList[index].status === 'PENDING_APPROVAL') {
        staffList[index].isVerified = true;
        staffList[index].status = 'ACTIVE';
        staffList[index].verifiedBy = req.user?.fullName || req.user?.email || 'Master Admin';
        staffList[index].verifiedAt = new Date().toISOString();
      }
    }

    if (status) {
      staffList[index].status = status;
    }

    staffList[index].updatedAt = new Date().toISOString();
    staffList[index].updatedBy = req.user?.fullName || req.user?.email || 'Super Admin';
    saveStaff(staffList);

    // Sync database profile isActive status if exists
    try {
      const email = staffList[index].email;
      if (prisma?.profile?.updateMany && email) {
        await prisma.profile.updateMany({
          where: { email: email.toLowerCase() },
          data: {
            isActive: staffList[index].status === 'ACTIVE'
          }
        });
      }
    } catch (dbErr) {
      console.warn("DB profile sync error:", dbErr.message);
    }

    // Audit log
    await logAdminAction({
      adminEmail: req.user?.email || 'Admin',
      adminName: req.user?.fullName || 'Super Admin',
      action: 'STAFF_MEMBER_UPDATED',
      targetType: 'STAFF',
      targetId: id,
      details: `Updated staff "${staffList[index].fullName}" (${staffList[index].email}): Role [${prevRole} -> ${staffList[index].role}], Status [${prevStatus} -> ${staffList[index].status}], Verified [${staffList[index].isVerified}]`
    });

    return res.status(200).json({
      success: true,
      message: `Admin "${staffList[index].fullName}" verified & updated successfully with role ${staffList[index].role}!`,
      data: staffList[index]
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * 4. VERIFY AND ASSIGN ROLE TO ADMIN
 * Route: PATCH /api/v1/admin-staff/:id/verify
 */
export const verifyStaffMember = async (req, res) => {
  try {
    const { id } = req.params;
    const { role = 'SUPPORT_AGENT', customPermissions = [] } = req.body;

    const staffList = getDirectStaff();
    const index = staffList.findIndex((s) => s.id === id || s.firebaseUid === id);

    if (index === -1) {
      return res.status(404).json({ success: false, message: 'Admin account not found in roster.' });
    }

    staffList[index].isVerified = true;
    staffList[index].status = 'ACTIVE';
    staffList[index].role = role;
    staffList[index].permissions =
      role === 'SUPER_ADMIN'
        ? ['ALL']
        : role === 'CUSTOM'
        ? customPermissions
        : ROLE_PERMISSIONS[role] || ['orders', 'returns'];
    staffList[index].verifiedBy = req.user?.fullName || req.user?.email || 'Master Admin';
    staffList[index].verifiedAt = new Date().toISOString();
    staffList[index].updatedAt = new Date().toISOString();

    saveStaff(staffList);

    // Sync database profile isActive status
    try {
      const email = staffList[index].email;
      if (prisma?.profile?.updateMany && email) {
        await prisma.profile.updateMany({
          where: { email: email.toLowerCase() },
          data: { isActive: true }
        });
      }
    } catch (dbErr) {
      console.warn("DB profile sync error on verify:", dbErr.message);
    }

    // Audit log
    await logAdminAction({
      adminEmail: req.user?.email || 'Admin',
      adminName: req.user?.fullName || 'Master Admin',
      action: 'ADMIN_ACCOUNT_VERIFIED',
      targetType: 'STAFF',
      targetId: id,
      details: `Verified admin "${staffList[index].fullName}" (${staffList[index].email}) and assigned role "${role}"`
    });

    return res.status(200).json({
      success: true,
      message: `Admin account "${staffList[index].fullName}" has been verified and activated with role "${role}"!`,
      data: staffList[index]
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * 4. DELETE STAFF MEMBER
 * Route: DELETE /api/v1/admin-staff/:id
 */
export const deleteStaffMember = async (req, res) => {
  try {
    const { id } = req.params;
    let staffList = getDirectStaff();
    const target = staffList.find((s) => s.id === id || s.firebaseUid === id);

    if (!target) {
      return res.status(404).json({ success: false, message: 'Staff member not found' });
    }

    staffList = staffList.filter((s) => s.id !== id && s.firebaseUid !== id);
    saveStaff(staffList);

    // Audit log
    await logAdminAction({
      adminEmail: req.user?.email || 'Admin',
      adminName: req.user?.fullName || 'Super Admin',
      action: 'STAFF_MEMBER_DELETED',
      targetType: 'STAFF',
      targetId: id,
      details: `Removed staff member "${target.fullName}" (${target.email})`
    });

    return res.status(200).json({
      success: true,
      message: `Staff member "${target.fullName}" removed successfully.`
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

