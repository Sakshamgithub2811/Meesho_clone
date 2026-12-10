import prisma from '../../config/prisma.js';
import admin from '../../config/firebaseAdmin.js';
import { logAdminAction } from '../../utils/auditLogger.js';

const ALLOWED_ROLES = ['CUSTOMER', 'RESELLER', 'SUPPLIER', 'DRIVER', 'ADMIN', 'DROPSHIPPER'];

// 1. GET ALL USERS (with Search, Role, and Status Filter)
export const getAllUsers = async (req, res) => {
  try {
    const { search = '', role = '', status = '' } = req.query;

    const where = {};
    if (role && role !== 'ALL') {
      const formattedRole = role.toUpperCase();
      if (ALLOWED_ROLES.includes(formattedRole)) {
        where.role = formattedRole;
      }
    }

    if (status && status !== 'ALL') {
      if (status === 'ACTIVE') {
        where.isActive = true;
      } else if (status === 'INACTIVE' || status === 'DEACTIVATED') {
        where.isActive = false;
      }
    }

    if (search.trim()) {
      where.OR = [
        { fullName: { contains: search.trim(), mode: 'insensitive' } },
        { email: { contains: search.trim(), mode: 'insensitive' } },
        { phone: { contains: search.trim(), mode: 'insensitive' } },
      ];
    }

    const users = await prisma.profile.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        email: true,
        fullName: true,
        phone: true,
        role: true,
        isActive: true,
        avatarUrl: true,
        createdAt: true,
        _count: {
          select: {
            orders: true
          }
        }
      }
    });

    return res.status(200).json({
      success: true,
      total: users.length,
      users
    });
  } catch (error) {
    console.error("Get All Users Error:", error);
    return res.status(500).json({ success: false, error: error.message });
  }
};

// 2. UPDATE USER ROLE
export const updateUserRole = async (req, res) => {
  try {
    const { id } = req.params;
    const { role } = req.body;

    const formattedRole = typeof role === 'string' ? role.trim().toUpperCase() : '';
    if (!ALLOWED_ROLES.includes(formattedRole)) {
      return res.status(400).json({
        success: false,
        error: `Invalid role. Allowed roles: ${ALLOWED_ROLES.join(', ')}`
      });
    }

    const existing = await prisma.profile.findUnique({ where: { id }, select: { role: true } });
    if (!existing) return res.status(404).json({ success: false, error: 'User profile not found' });

    const updatedUser = await prisma.profile.update({
      where: { id, role: existing.role },
      data: { role: formattedRole },
      select: {
        id: true,
        email: true,
        fullName: true,
        phone: true,
        role: true,
        isActive: true,
        avatarUrl: true,
        createdAt: true,
      }
    });

    // Audit log
    await logAdminAction({
      adminEmail: req.user?.email || 'admin@meesho.com',
      adminName: req.user?.fullName || 'Super Admin',
      action: 'USER_ROLE_CHANGED',
      targetType: 'USER',
      targetId: id,
      details: `Changed role of user "${updatedUser.fullName || updatedUser.email}" from ${existing.role} to ${formattedRole}`
    });

    return res.status(200).json({
      success: true,
      message: `User role updated to ${formattedRole}`,
      user: updatedUser
    });
  } catch (error) {
    if (error.code === 'P2025') {
      return res.status(409).json({ success: false, error: 'The user role changed. Refresh before retrying.' });
    }
    console.error("Update User Role Error:", error);
    return res.status(500).json({ success: false, error: error.message });
  }
};

// 3. UPDATE USER DETAILS (Name, Email, Phone, Role, Password, and Status)
export const updateUser = async (req, res) => {
  try {
    const { id } = req.params;
    const { fullName, email, phone, role, password, isActive } = req.body;

    // Check existing
    const existing = await prisma.profile.findUnique({ where: { id } });
    if (!existing) {
      return res.status(404).json({ success: false, error: 'User profile not found' });
    }

    // Validate role if passed
    let formattedRole = existing.role;
    if (role) {
      formattedRole = role.toUpperCase();
      if (!ALLOWED_ROLES.includes(formattedRole)) {
        return res.status(400).json({
          success: false,
          error: `Invalid role. Allowed roles: ${ALLOWED_ROLES.join(', ')}`
        });
      }
    }

    // Check duplicate email if changed
    if (email && email.trim().toLowerCase() !== existing.email?.toLowerCase()) {
      const emailDuplicate = await prisma.profile.findFirst({
        where: {
          AND: [
            { id: { not: id } },
            { email: { equals: email.trim(), mode: 'insensitive' } }
          ]
        }
      });
      if (emailDuplicate) {
        return res.status(400).json({
          success: false,
          error: 'Another user with this email address already exists'
        });
      }
    }

    // Update in Firebase Auth if password, email, displayName, or disabled status changed
    if (admin?.auth) {
      const authInstance = admin.auth();
      const firebaseUpdates = {};

      if (password && password.trim()) {
        if (password.trim().length < 6) {
          return res.status(400).json({
            success: false,
            error: 'Password must be at least 6 characters long'
          });
        }
        firebaseUpdates.password = password.trim();
      }

      if (email && email.trim() !== existing.email) {
        firebaseUpdates.email = email.trim();
      }

      if (fullName && fullName.trim() !== existing.fullName) {
        firebaseUpdates.displayName = fullName.trim();
      }

      if (typeof isActive === 'boolean' && isActive !== existing.isActive) {
        firebaseUpdates.disabled = !isActive;
      }

      if (Object.keys(firebaseUpdates).length > 0) {
        try {
          await authInstance.updateUser(id, firebaseUpdates);
          if (firebaseUpdates.disabled) {
            await authInstance.revokeRefreshTokens(id);
          }
        } catch (firebaseErr) {
          console.warn('Firebase Auth updateUser notice:', firebaseErr.message);
        }
      }
    }

    // Update in PostgreSQL (Prisma)
    const updatedUser = await prisma.profile.update({
      where: { id },
      data: {
        ...(fullName !== undefined && { fullName: fullName?.trim() }),
        ...(email !== undefined && { email: email?.trim() }),
        ...(phone !== undefined && { phone: phone?.trim() || null }),
        ...(role && { role: formattedRole }),
        ...(typeof isActive === 'boolean' && { isActive }),
      },
      select: {
        id: true,
        email: true,
        fullName: true,
        phone: true,
        role: true,
        isActive: true,
        avatarUrl: true,
        createdAt: true,
        _count: {
          select: {
            orders: true
          }
        }
      }
    });

    return res.status(200).json({
      success: true,
      message: 'User account updated successfully',
      user: updatedUser
    });
  } catch (error) {
    console.error("Update User Error:", error);
    return res.status(500).json({ success: false, error: error.message });
  }
};

// 4. TOGGLE USER ACTIVE / DEACTIVATED STATUS
export const toggleUserStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const { isActive } = req.body;

    if (typeof isActive !== 'boolean') {
      return res.status(400).json({
        success: false,
        error: 'isActive must be a boolean (true or false)'
      });
    }

    // Safety guard: Prevent deactivating self
    if (req.user && req.user.id === id && !isActive) {
      return res.status(400).json({
        success: false,
        error: 'You cannot deactivate your own admin account!'
      });
    }

    const existing = await prisma.profile.findUnique({ where: { id } });
    if (!existing) {
      return res.status(404).json({ success: false, error: 'User profile not found' });
    }

    // 1. Firebase Auth sync
    if (admin?.auth) {
      try {
        const authInstance = admin.auth();
        await authInstance.updateUser(id, { disabled: !isActive });
        if (!isActive) {
          // Immediately revoke refresh tokens so user session terminates
          await authInstance.revokeRefreshTokens(id);
        }
      } catch (fbErr) {
        console.warn('Firebase Auth toggle status notice:', fbErr.message);
      }
    }

    // 2. PostgreSQL update
    const updatedUser = await prisma.profile.update({
      where: { id },
      data: { isActive },
      select: {
        id: true,
        email: true,
        fullName: true,
        phone: true,
        role: true,
        isActive: true,
        avatarUrl: true,
        createdAt: true,
        _count: {
          select: {
            orders: true
          }
        }
      }
    });

    // Audit log
    await logAdminAction({
      adminEmail: req.user?.email || 'admin@meesho.com',
      adminName: req.user?.fullName || 'Super Admin',
      action: isActive ? 'USER_ACCOUNT_ACTIVATED' : 'USER_ACCOUNT_SUSPENDED',
      targetType: 'USER',
      targetId: id,
      details: `${isActive ? 'Activated' : 'Suspended/Deactivated'} account for user "${updatedUser.fullName || updatedUser.email}"`
    });

    return res.status(200).json({
      success: true,
      message: `User account has been ${isActive ? 'activated' : 'deactivated'} successfully`,
      user: updatedUser
    });
  } catch (error) {
    console.error("Toggle User Status Error:", error);
    return res.status(500).json({ success: false, error: error.message });
  }
};

// 5. DELETE USER
export const deleteUser = async (req, res) => {
  try {
    const { id } = req.params;

    // Prevent deleting self
    if (req.user && req.user.id === id) {
      return res.status(400).json({
        success: false,
        error: "You cannot delete your own admin account!"
      });
    }

    await prisma.profile.delete({
      where: { id },
      select: { id: true }
    });

    // Also attempt delete in Firebase Auth if available
    if (admin?.auth) {
      try {
        await admin.auth().deleteUser(id);
      } catch (fbErr) {
        console.warn("Firebase Auth deleteUser notice:", fbErr.message);
      }
    }

    // Audit log
    await logAdminAction({
      adminEmail: req.user?.email || 'admin@meesho.com',
      adminName: req.user?.fullName || 'Super Admin',
      action: 'USER_DELETED',
      targetType: 'USER',
      targetId: id,
      details: `Permanently deleted user account with ID ${id}`
    });

    return res.status(200).json({
      success: true,
      message: "User deleted successfully"
    });
  } catch (error) {
    console.error("Delete User Error:", error);
    return res.status(500).json({ success: false, error: error.message });
  }
};


