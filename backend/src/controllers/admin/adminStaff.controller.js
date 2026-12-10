import { randomBytes } from 'node:crypto';
import prisma from '../../config/prisma.js';
import { isPlatformOwnerEmail } from '../../config/platformOwner.js';
import admin from '../../config/firebaseAdmin.js';
import { logAdminAction } from '../../utils/auditLogger.js';

export const ROLE_PERMISSIONS = {
  SUPER_ADMIN: ['ALL'],
  SUPPORT_AGENT: ['orders', 'returns', 'support'],
  CATALOG_MODERATOR: ['products', 'categories', 'reviews', 'banners'],
  FINANCE_OFFICER: ['finance', 'sellers', 'orders'],
  PENDING: [],
};

function resolvePermissions(role, customPermissions = [], fallback = []) {
  if (role === 'SUPER_ADMIN') return ['ALL'];
  if (role === 'CUSTOM') return Array.isArray(customPermissions) ? customPermissions : [];
  return ROLE_PERMISSIONS[role] || fallback;
}

function normalizeStaffRecord(row) {
  if (!row) return null;
  let perms = row.permissions;
  if (typeof perms === 'string') {
    try {
      perms = JSON.parse(perms);
    } catch {
      perms = [];
    }
  }
  return {
    ...row,
    permissions: Array.isArray(perms) ? perms : [],
    isPlatformOwner: isPlatformOwnerEmail(row.email),
  };
}

async function findStaffByIdentifier(id) {
  if (!id) return null;
  return prisma.staffRoleConfig.findFirst({
    where: {
      OR: [{ id }, { firebaseUid: id }],
    },
  });
}

async function syncLinkedAdminProfile(staffRow, { promote = false, demote = false } = {}) {
  if (!staffRow || !prisma?.profile?.updateMany) return;
  const cleanEmail = typeof staffRow.email === 'string' ? staffRow.email.trim().toLowerCase() : '';
  if (demote && isPlatformOwnerEmail(cleanEmail)) return;

  const orClauses = [];
  if (staffRow.firebaseUid) orClauses.push({ id: staffRow.firebaseUid });
  if (cleanEmail) orClauses.push({ email: { equals: cleanEmail, mode: 'insensitive' } });
  if (orClauses.length === 0) return;

  const data = promote
    ? { role: 'ADMIN', isActive: true }
    : demote
    ? { role: 'CUSTOMER', isActive: false }
    : null;
  if (!data) return;

  try {
    await prisma.profile.updateMany({
      where: { OR: orClauses },
      data,
    });
  } catch (dbErr) {
    console.warn('DB profile sync error:', dbErr.message);
  }
}

/**
 * 1. GET ALL STAFF MEMBERS
 * Route: GET /api/v1/admin-staff
 * Automatically syncs with database registered admins from prisma.profile
 */
export const getStaffList = async (req, res) => {
  try {
    let staffList = await prisma.staffRoleConfig.findMany({
      orderBy: { createdAt: 'asc' },
    });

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
            isActive: true,
          },
        });
      }
    } catch (dbErr) {
      console.warn('Could not query DB profiles for admin sync:', dbErr.message);
    }

    let hasChanges = false;
    for (const adminUser of dbAdmins) {
      if (!adminUser.email) continue;
      const cleanEmail = adminUser.email.trim().toLowerCase();
      const existing = staffList.find(
        (s) =>
          s.email?.toLowerCase() === cleanEmail ||
          (adminUser.id && s.firebaseUid === adminUser.id) ||
          s.firebaseUid === cleanEmail
      );
      const isMaster = isPlatformOwnerEmail(cleanEmail);

      if (!existing) {
        try {
          await prisma.staffRoleConfig.upsert({
            where: { email: cleanEmail },
            update: {},
            create: {
              id: 'staff_' + adminUser.id,
              firebaseUid: adminUser.id,
              email: cleanEmail,
              fullName: adminUser.fullName || 'Registered Admin',
              role: isMaster ? 'SUPER_ADMIN' : 'PENDING',
              permissions: isMaster ? ['ALL'] : [],
              status: isMaster ? 'ACTIVE' : 'PENDING_VERIFICATION',
              isVerified: isMaster,
              createdAt: adminUser.createdAt ? new Date(adminUser.createdAt) : new Date(),
              createdBy: 'Database Sync (Admin Registration)',
            },
          });
          hasChanges = true;
        } catch (syncErr) {
          if (syncErr?.code !== 'P2002') throw syncErr;
          console.warn('Skipped duplicate StaffRoleConfig sync for', cleanEmail);
        }
      } else {
        const patch = {};
        const uidAlreadyUsed =
          adminUser.id &&
          staffList.some((s) => s.id !== existing.id && s.firebaseUid === adminUser.id);
        if (!existing.firebaseUid && adminUser.id && !uidAlreadyUsed) {
          patch.firebaseUid = adminUser.id;
        }
        if (
          adminUser.fullName &&
          existing.fullName !== adminUser.fullName &&
          existing.fullName === 'New Admin'
        ) {
          patch.fullName = adminUser.fullName;
        }
        if (isMaster && (!existing.isVerified || existing.role !== 'SUPER_ADMIN')) {
          patch.isVerified = true;
          patch.role = 'SUPER_ADMIN';
          patch.status = 'ACTIVE';
          patch.permissions = ['ALL'];
        }
        if (Object.keys(patch).length > 0) {
          try {
            await prisma.staffRoleConfig.update({
              where: { id: existing.id },
              data: patch,
            });
            hasChanges = true;
          } catch (updErr) {
            if (updErr?.code !== 'P2002') throw updErr;
            console.warn('Skipped conflicting StaffRoleConfig update for', existing.id);
          }
        }
      }
    }

    if (hasChanges) {
      staffList = await prisma.staffRoleConfig.findMany({
        orderBy: { createdAt: 'asc' },
      });
    }

    return res.status(200).json({
      success: true,
      data: staffList.map(normalizeStaffRecord),
    });
  } catch (error) {
    if (error?.code === 'P2002') {
      return res.status(400).json({
        success: false,
        message: 'Staff member with this email or Firebase UID already exists.',
      });
    }
    return res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * 2. CREATE NEW STAFF MEMBER
 * Route: POST /api/v1/admin-staff
 */
export const createStaffMember = async (req, res) => {
  try {
    const {
      email,
      fullName,
      password,
      role = 'SUPPORT_AGENT',
      customPermissions = [],
    } = req.body || {};

    if (!email || !email.trim() || !fullName || !fullName.trim()) {
      return res.status(400).json({ success: false, message: 'Name and email are required.' });
    }

    const cleanEmail = email.trim().toLowerCase();
    if (isPlatformOwnerEmail(cleanEmail)) {
      return res.status(403).json({ success: false, message: 'The platform owner must register using their verified identity' });
    }
    const existingStaff = await prisma.staffRoleConfig.findFirst({
      where: { email: { equals: cleanEmail, mode: 'insensitive' } },
    });

    if (existingStaff) {
      return res.status(400).json({
        success: false,
        message: `Staff member with email "${cleanEmail}" already exists.`,
      });
    }

    const permissions = resolvePermissions(role, customPermissions, ['orders', 'returns']);

    let firebaseUid = null;
    const initialPassword = typeof password === 'string' && password.trim().length >= 6
      ? password.trim()
      : randomBytes(24).toString('base64url');

    try {
      const authInstance = typeof admin?.auth === 'function' ? admin.auth() : admin?.auth;
      if (authInstance?.getUserByEmail) {
        try {
          const existingUser = await authInstance.getUserByEmail(cleanEmail);
          firebaseUid = existingUser.uid;
          if (password && password.trim().length >= 6 && authInstance.updateUser) {
            await authInstance.updateUser(firebaseUid, {
              password: password.trim(),
              displayName: fullName.trim(),
            });
          }
        } catch (getErr) {
          if (getErr.code === 'auth/user-not-found' && authInstance.createUser) {
            const createdUser = await authInstance.createUser({
              email: cleanEmail,
              password: initialPassword,
              displayName: fullName.trim(),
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

    let existingProfile = null;
    if (!firebaseUid) {
      existingProfile = await prisma.profile.findFirst({
        where: { email: { equals: cleanEmail, mode: 'insensitive' } },
      });
      if (existingProfile) {
        firebaseUid = existingProfile.id;
      }
    }

    const staffConflict = await prisma.staffRoleConfig.findFirst({
      where: firebaseUid
        ? { OR: [{ email: cleanEmail }, { firebaseUid }] }
        : { email: cleanEmail },
    });
    if (staffConflict) {
      return res.status(400).json({
        success: false,
        message:
          staffConflict.email?.toLowerCase() === cleanEmail
            ? `Staff member with email "${cleanEmail}" already exists.`
            : `Staff member with Firebase UID "${firebaseUid}" already exists.`,
      });
    }

    if (firebaseUid && !existingProfile) {
      await prisma.profile.upsert({
        where: { id: firebaseUid },
        update: {
          role: 'ADMIN',
          fullName: fullName.trim(),
          email: cleanEmail,
          isActive: true,
        },
        create: {
          id: firebaseUid,
          email: cleanEmail,
          fullName: fullName.trim(),
          role: 'ADMIN',
          isActive: true,
        },
      });
    } else if (existingProfile) {
      await prisma.profile.update({
        where: { id: existingProfile.id },
        data: { role: 'ADMIN', fullName: fullName.trim(), isActive: true },
      });
    }

    const newStaff = await prisma.staffRoleConfig.create({
      data: {
        id: 'staff_' + (firebaseUid || Date.now()),
        firebaseUid: firebaseUid || null,
        email: cleanEmail,
        fullName: fullName.trim(),
        role,
        permissions,
        status: 'ACTIVE',
        isVerified: true,
        createdBy: req.user?.fullName || req.user?.email || 'Super Admin',
      },
    });

    await logAdminAction({
      adminEmail: req.user?.email || 'Admin',
      adminName: req.user?.fullName || 'Super Admin',
      action: 'STAFF_MEMBER_CREATED',
      targetType: 'STAFF',
      targetId: newStaff.id,
      details: `Created new staff "${fullName.trim()}" with role ${role} (Firebase UID: ${firebaseUid || 'Pending'})`,
    });

    return res.status(201).json({
      success: true,
      message: `Staff member "${fullName.trim()}" created. The account holder can set or reset their password through sign-in.`,
      data: normalizeStaffRecord(newStaff),
    });
  } catch (error) {
    if (error?.code === 'P2002') {
      return res.status(400).json({
        success: false,
        message: 'Staff member with this email or Firebase UID already exists.',
      });
    }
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
    const { role, customPermissions, status, password } = req.body || {};

    const existing = await findStaffByIdentifier(id);
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Staff member not found.' });
    }

    const prevRole = existing.role;
    const prevStatus = existing.status;
    let resolvedFirebaseUid = existing.firebaseUid;

    if (password && password.trim().length >= 6) {
      try {
        const authInstance = typeof admin?.auth === 'function' ? admin.auth() : admin?.auth;
        if (authInstance?.updateUser) {
          if (resolvedFirebaseUid) {
            await authInstance.updateUser(resolvedFirebaseUid, { password: password.trim() });
          } else if (existing.email && authInstance.getUserByEmail) {
            const fbUser = await authInstance.getUserByEmail(existing.email);
            await authInstance.updateUser(fbUser.uid, { password: password.trim() });
            resolvedFirebaseUid = fbUser.uid;
          }
        }
      } catch (pwErr) {
        console.warn('[StaffController] Password update error:', pwErr.message);
      }
    }

    const updateData = {
      updatedBy: req.user?.fullName || req.user?.email || 'Super Admin',
      ...(resolvedFirebaseUid !== existing.firebaseUid ? { firebaseUid: resolvedFirebaseUid } : {}),
    };

    if (role) {
      updateData.role = role;
      updateData.permissions = resolvePermissions(
        role,
        customPermissions,
        normalizeStaffRecord(existing).permissions
      );

      if (
        !existing.isVerified ||
        existing.status === 'PENDING_VERIFICATION' ||
        existing.status === 'PENDING_APPROVAL'
      ) {
        updateData.isVerified = true;
        updateData.status = 'ACTIVE';
        updateData.verifiedBy = req.user?.fullName || req.user?.email || 'Master Admin';
        updateData.verifiedAt = new Date();
      }
    }

    if (status) {
      updateData.status = status;
    }

    const updated = await prisma.staffRoleConfig.update({
      where: { id: existing.id },
      data: updateData,
    });

    const isActiveVerified = updated.isVerified === true && updated.status === 'ACTIVE' && updated.role !== 'PENDING';
    await syncLinkedAdminProfile(updated, {
      promote: isActiveVerified,
      demote: !isActiveVerified,
    });

    await logAdminAction({
      adminEmail: req.user?.email || 'Admin',
      adminName: req.user?.fullName || 'Super Admin',
      action: 'STAFF_MEMBER_UPDATED',
      targetType: 'STAFF',
      targetId: id,
      details: `Updated staff "${updated.fullName}" (${updated.email}): Role [${prevRole} -> ${updated.role}], Status [${prevStatus} -> ${updated.status}], Verified [${updated.isVerified}]`,
    });

    return res.status(200).json({
      success: true,
      message: `Admin "${updated.fullName}" verified & updated successfully with role ${updated.role}!`,
      data: normalizeStaffRecord(updated),
    });
  } catch (error) {
    if (error?.code === 'P2002') {
      return res.status(400).json({
        success: false,
        message: 'Staff member with this email or Firebase UID already exists.',
      });
    }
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
    const { role = 'SUPPORT_AGENT', customPermissions = [] } = req.body || {};

    const existing = await findStaffByIdentifier(id);
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Admin account not found in roster.' });
    }

    const permissions = resolvePermissions(role, customPermissions, ['orders', 'returns']);

    const updated = await prisma.staffRoleConfig.update({
      where: { id: existing.id },
      data: {
        isVerified: true,
        status: 'ACTIVE',
        role,
        permissions,
        verifiedBy: req.user?.fullName || req.user?.email || 'Master Admin',
        verifiedAt: new Date(),
      },
    });

    await syncLinkedAdminProfile(updated, { promote: true });

    await logAdminAction({
      adminEmail: req.user?.email || 'Admin',
      adminName: req.user?.fullName || 'Master Admin',
      action: 'ADMIN_ACCOUNT_VERIFIED',
      targetType: 'STAFF',
      targetId: id,
      details: `Verified admin "${updated.fullName}" (${updated.email}) and assigned role "${role}"`,
    });

    return res.status(200).json({
      success: true,
      message: `Admin account "${updated.fullName}" has been verified and activated with role "${role}"!`,
      data: normalizeStaffRecord(updated),
    });
  } catch (error) {
    if (error?.code === 'P2002') {
      return res.status(400).json({
        success: false,
        message: 'Staff member with this email or Firebase UID already exists.',
      });
    }
    return res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * 5. DELETE STAFF MEMBER
 * Route: DELETE /api/v1/admin-staff/:id
 */
export const deleteStaffMember = async (req, res) => {
  try {
    const { id } = req.params;
    const target = await findStaffByIdentifier(id);

    if (!target) {
      return res.status(404).json({ success: false, message: 'Staff member not found' });
    }

    await prisma.staffRoleConfig.delete({
      where: { id: target.id },
    });

    await syncLinkedAdminProfile(target, { demote: true });

    await logAdminAction({
      adminEmail: req.user?.email || 'Admin',
      adminName: req.user?.fullName || 'Super Admin',
      action: 'STAFF_MEMBER_DELETED',
      targetType: 'STAFF',
      targetId: id,
      details: `Removed staff member "${target.fullName}" (${target.email})`,
    });

    return res.status(200).json({
      success: true,
      message: `Staff member "${target.fullName}" removed successfully.`,
    });
  } catch (error) {
    if (error?.code === 'P2002') {
      return res.status(400).json({
        success: false,
        message: 'Staff member with this email or Firebase UID already exists.',
      });
    }
    return res.status(500).json({ success: false, message: error.message });
  }
};
