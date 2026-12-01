import bcrypt from 'bcryptjs';
import prisma from '../../config/prisma.js';
import { auth as firebaseAuth } from '../../config/firebaseAdmin.js';
import { logStoreStaffAction } from '../../utils/storeAudit.util.js';
import {
  ALL_SUPPLIER_PERMISSIONS,
  OWNER_DEFAULT_PERMISSIONS,
  ROLE_PRESETS,
} from '../../config/supplierRbacConfig.js';

const parseJsonPermissions = (raw, fallbackRole = 'OWNER') => {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    } catch (_) {}
  }
  return ROLE_PRESETS[fallbackRole]?.permissions || OWNER_DEFAULT_PERMISSIONS;
};

/**
 * Shared helper to fetch all Supplier Store Owners + their nested teams + KPIs
 */
async function loadEnrichedOwners({ status = 'ALL', search = '' } = {}) {
  const owners = await prisma.$queryRawUnsafe(`
    SELECT
      p.id,
      p.email,
      p.phone,
      COALESCE(p.full_name, 'Supplier Owner') AS "fullName",
      COALESCE(p.store_name, 'My Supplier Store') AS "storeName",
      p.avatar_url AS "avatarUrl",
      p.gstin,
      p.pan,
      p.bank_details AS "bankDetails",
      COALESCE(p.tier, 'Silver') AS "tier",
      COALESCE(p.tier_label, 'Silver Supplier') AS "tierLabel",
      COALESCE(p.rating, 5.0) AS "rating",
      COALESCE(p.supplier_role, 'OWNER') AS "supplierRole",
      COALESCE(p.station, 'Main Office & Hub') AS "station",
      COALESCE(p.approval_status, 'APPROVED') AS "approvalStatus",
      p.rejection_reason AS "rejectionReason",
      p.is_active AS "isActive",
      p.created_at AS "createdAt",
      p.updated_at AS "updatedAt"
    FROM profiles p
    WHERE p.role = 'SUPPLIER'
      AND p.parent_supplier_id IS NULL
      AND COALESCE(p.supplier_role, 'OWNER') != 'SUPPLIER_SUPER_ADMIN'
      AND p.is_deleted = false
    ORDER BY
      CASE WHEN COALESCE(p.approval_status, 'APPROVED') = 'PENDING' THEN 0 ELSE 1 END,
      p.created_at DESC
  `);

  const staffRows = await prisma.$queryRawUnsafe(`
    SELECT
      id,
      email,
      phone,
      COALESCE(full_name, 'Staff Member') AS "fullName",
      COALESCE(store_name, 'Supplier Store') AS "storeName",
      COALESCE(supplier_role, 'DISPATCH_STAFF') AS "supplierRole",
      COALESCE(permissions, '[]'::jsonb) AS "permissions",
      COALESCE(station, 'Warehouse Station 1') AS "station",
      parent_supplier_id AS "parentSupplierId",
      is_active AS "isActive",
      created_at AS "createdAt"
    FROM profiles
    WHERE role = 'SUPPLIER'
      AND parent_supplier_id IS NOT NULL
      AND is_deleted = false
    ORDER BY created_at DESC
  `);

  const [productAggRows, orderAggRows, kycRows, walletRows] = await Promise.all([
    prisma.$queryRawUnsafe(`
      SELECT supplier_id AS "supplierId", COUNT(*)::int AS "productCount"
      FROM products
      WHERE supplier_id IS NOT NULL AND is_deleted = false
      GROUP BY supplier_id
    `),
    prisma.$queryRawUnsafe(`
      SELECT
        pr.supplier_id AS "supplierId",
        COUNT(DISTINCT oi.order_id)::int AS "orderCount",
        COALESCE(SUM(oi.price * oi.quantity), 0)::float AS "grossRevenue"
      FROM order_items oi
      INNER JOIN products pr ON pr.id = oi.product_id
      WHERE pr.supplier_id IS NOT NULL
      GROUP BY pr.supplier_id
    `),
    prisma.$queryRawUnsafe(`
      SELECT DISTINCT ON (user_id)
        user_id AS "userId",
        status::text AS "kycStatus"
      FROM kyc_applications
      WHERE type = 'supplier'
      ORDER BY user_id, created_at DESC
    `),
    prisma.$queryRawUnsafe(`
      SELECT user_id AS "userId", COALESCE(balance, 0)::float AS "balance", COALESCE(pending, 0)::float AS "pending"
      FROM wallets
    `),
  ]);

  const teamMap = new Map();
  for (const s of staffRows) {
    const list = teamMap.get(s.parentSupplierId) || [];
    list.push({
      id: s.id,
      name: s.fullName,
      fullName: s.fullName,
      storeName: s.storeName,
      email: s.email,
      phone: s.phone || 'N/A',
      role: s.supplierRole,
      supplierRole: s.supplierRole,
      permissions: parseJsonPermissions(s.permissions, s.supplierRole),
      station: s.station,
      isActive: s.isActive !== false,
      status: s.isActive !== false ? 'ACTIVE' : 'SUSPENDED',
      parentSupplierId: s.parentSupplierId,
      createdAt: s.createdAt,
    });
    teamMap.set(s.parentSupplierId, list);
  }

  const productMap = new Map(productAggRows.map((r) => [r.supplierId, Number(r.productCount) || 0]));
  const orderMap = new Map(
    orderAggRows.map((r) => [
      r.supplierId,
      { orderCount: Number(r.orderCount) || 0, grossRevenue: Number(r.grossRevenue) || 0 },
    ])
  );
  const kycMap = new Map(kycRows.map((r) => [r.userId, r.kycStatus]));
  const walletMap = new Map(
    walletRows.map((r) => [
      r.userId,
      { balance: Number(r.balance) || 0, pending: Number(r.pending) || 0 },
    ])
  );

  const enriched = owners.map((o) => {
    const teamMembers = teamMap.get(o.id) || [];
    const orderStats = orderMap.get(o.id) || { orderCount: 0, grossRevenue: 0 };
    const wallet = walletMap.get(o.id) || { balance: 0, pending: 0 };
    const approvalStatus = (o.approvalStatus || 'APPROVED').toUpperCase();
    const effectiveState =
      approvalStatus === 'PENDING'
        ? 'PENDING'
        : approvalStatus === 'REJECTED'
        ? 'REJECTED'
        : o.isActive === false
        ? 'SUSPENDED'
        : 'APPROVED';

    return {
      ...o,
      approvalStatus,
      effectiveState,
      teamCount: teamMembers.length,
      teamMembers,
      productCount: productMap.get(o.id) || 0,
      orderCount: orderStats.orderCount,
      grossRevenue: orderStats.grossRevenue,
      kycStatus:
        kycMap.get(o.id) ||
        (String(o.tierLabel || '').toLowerCase().includes('verified') ? 'APPROVED' : 'NOT_SUBMITTED'),
      walletBalance: wallet.balance,
      walletPending: wallet.pending,
    };
  });

  const normalizedStatus = String(status || 'ALL').toUpperCase();
  const normalizedSearch = String(search || '').trim().toLowerCase();

  const filtered = enriched.filter((owner) => {
    if (normalizedStatus !== 'ALL') {
      if (normalizedStatus === 'SUSPENDED') {
        if (owner.effectiveState !== 'SUSPENDED') return false;
      } else if (normalizedStatus === 'APPROVED') {
        if (owner.effectiveState !== 'APPROVED') return false;
      } else if (owner.approvalStatus !== normalizedStatus) {
        return false;
      }
    }

    if (normalizedSearch) {
      const haystack = [
        owner.storeName,
        owner.fullName,
        owner.email,
        owner.phone,
        owner.gstin,
        owner.id,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(normalizedSearch)) return false;
    }

    return true;
  });

  const stats = {
    totalOwners: enriched.length,
    pendingCount: enriched.filter((o) => o.approvalStatus === 'PENDING').length,
    approvedCount: enriched.filter((o) => o.effectiveState === 'APPROVED').length,
    rejectedCount: enriched.filter((o) => o.approvalStatus === 'REJECTED').length,
    suspendedCount: enriched.filter((o) => o.effectiveState === 'SUSPENDED').length,
    totalStaff: enriched.reduce((sum, o) => sum + o.teamCount, 0),
    totalProducts: enriched.reduce((sum, o) => sum + o.productCount, 0),
    totalGmv: enriched.reduce((sum, o) => sum + o.grossRevenue, 0),
  };

  return { owners: filtered, allOwnersCount: enriched.length, stats };
}

/**
 * Shared password reset helper for Store Owners & Team Staff
 */
async function resetSupplierAccountPassword({ targetId, rawPassword, actor, expectOwner }) {
  const rows = await prisma.$queryRawUnsafe(
    `SELECT id, email, full_name AS "fullName", store_name AS "storeName",
            role, supplier_role AS "supplierRole", parent_supplier_id AS "parentSupplierId"
     FROM profiles
     WHERE id = $1 AND role = 'SUPPLIER' AND is_deleted = false
     LIMIT 1`,
    targetId
  );

  if (!rows || rows.length === 0) {
    return { status: 404, error: 'Target supplier account not found' };
  }

  const target = rows[0];
  if ((target.supplierRole || '').toUpperCase() === 'SUPPLIER_SUPER_ADMIN') {
    return { status: 403, error: 'Cannot modify singleton SUPPLIER_SUPER_ADMIN via this endpoint' };
  }

  if (expectOwner === true && target.parentSupplierId) {
    return { status: 400, error: 'Target account is a team member, not a Store Owner' };
  }
  if (expectOwner === false && !target.parentSupplierId) {
    return { status: 400, error: 'Target account is a Store Owner, not a team staff member' };
  }

  if (rawPassword && String(rawPassword).trim().length > 0 && String(rawPassword).trim().length < 6) {
    return { status: 400, error: 'Password must be at least 6 characters long' };
  }

  const firstWord =
    (target.fullName || 'Supplier').trim().split(' ')[0].replace(/[^a-zA-Z]/g, '') || 'Supplier';
  const finalPassword =
    rawPassword && String(rawPassword).trim().length >= 6
      ? String(rawPassword).trim()
      : `${firstWord}@${Math.floor(1000 + Math.random() * 9000)}`;

  const passwordHash = await bcrypt.hash(finalPassword, 10);

  await prisma.$executeRawUnsafe(
    `UPDATE profiles SET password_hash = $1, updated_at = NOW() WHERE id = $2`,
    passwordHash,
    target.id
  );

  if (firebaseAuth && target.email) {
    try {
      const fbUser = await firebaseAuth.getUserByEmail(target.email);
      if (fbUser?.uid) {
        await firebaseAuth.updateUser(fbUser.uid, { password: finalPassword });
      }
    } catch (_) {}
  }

  const auditStoreId = target.parentSupplierId || target.id;
  logStoreStaffAction({
    storeId: auditStoreId,
    staffId: actor.id,
    staffName: actor.fullName || 'Supplier Super Admin',
    staffRole: 'SUPPLIER_SUPER_ADMIN',
    action: expectOwner ? 'SUPER_ADMIN_RESET_OWNER_PASSWORD' : 'SUPER_ADMIN_RESET_STAFF_PASSWORD',
    resourceType: expectOwner ? 'OWNER' : 'STAFF',
    resourceId: target.id,
    description: `Supplier Super Admin reset password for ${target.fullName || target.email}`,
    metadata: { targetEmail: target.email, storeName: target.storeName },
  }).catch(() => {});

  return {
    status: 200,
    payload: {
      success: true,
      message: `Password reset successfully for ${target.fullName || target.email}`,
      accountId: target.id,
      email: target.email,
      name: target.fullName,
      newPassword: finalPassword,
    },
  };
}

/**
 * GET /api/supplier/super-admin/overview
 */
export const getSuperAdminOverview = async (req, res) => {
  try {
    const { stats } = await loadEnrichedOwners({ status: 'ALL', search: '' });
    return res.status(200).json({ success: true, stats });
  } catch (err) {
    console.error('getSuperAdminOverview error:', err);
    return res.status(500).json({ success: false, error: err.message });
  }
};

/**
 * GET /api/supplier/super-admin/owners?status=ALL&search=...
 */
export const getAllSupplierOwners = async (req, res) => {
  try {
    const { status = 'ALL', search = '' } = req.query;
    const { owners, stats } = await loadEnrichedOwners({ status, search });
    return res.status(200).json({
      success: true,
      count: owners.length,
      stats,
      owners,
      availablePermissions: ALL_SUPPLIER_PERMISSIONS,
      rolePresets: ROLE_PRESETS,
    });
  } catch (err) {
    console.error('getAllSupplierOwners error:', err);
    return res.status(500).json({ success: false, error: err.message });
  }
};

/**
 * POST /api/supplier/super-admin/owners
 * Directly create a pre-approved Supplier Store Owner with initial credentials & Wallet
 */
export const createSupplierOwnerBySuperAdmin = async (req, res) => {
  try {
    const actor = req.supplierSuperAdmin || req.user;
    const {
      fullName,
      storeName,
      email,
      phone,
      password,
      gstin,
      pan,
      tier = 'Silver',
      station = 'Main Office & Hub',
      supplierRole,
      role,
    } = req.body;

    if (
      String(supplierRole || '').toUpperCase() === 'SUPPLIER_SUPER_ADMIN' ||
      String(role || '').toUpperCase() === 'SUPPLIER_SUPER_ADMIN'
    ) {
      return res.status(403).json({
        success: false,
        error: 'Cannot create another SUPPLIER_SUPER_ADMIN. Only one singleton exists.',
      });
    }

    if (!fullName || !email || !storeName) {
      return res.status(400).json({
        success: false,
        error: 'Full Name, Store Name, and Email are required.',
      });
    }

    const cleanEmail = String(email).trim().toLowerCase();
    const cleanPhone = phone && String(phone).trim().replace(/[^0-9]/g, '').length > 0
      ? String(phone).trim().replace(/[^0-9]/g, '')
      : null;

    const conflicts = await prisma.$queryRawUnsafe(
      `SELECT id, email, phone FROM profiles
       WHERE (email IS NOT NULL AND LOWER(email) = LOWER($1))
          OR ($2::text IS NOT NULL AND phone = $2)
       LIMIT 1`,
      cleanEmail,
      cleanPhone
    );

    if (conflicts && conflicts.length > 0) {
      return res.status(409).json({
        success: false,
        error: 'An account with this email or mobile number already exists.',
      });
    }

    if (password && String(password).trim().length > 0 && String(password).trim().length < 6) {
      return res.status(400).json({
        success: false,
        error: 'Password must be at least 6 characters long.',
      });
    }

    const firstWord =
      fullName.trim().split(' ')[0].replace(/[^a-zA-Z]/g, '') || 'Owner';
    const rawPassword =
      password && String(password).trim().length >= 6
        ? String(password).trim()
        : `${firstWord}@${Math.floor(1000 + Math.random() * 9000)}`;

    const passwordHash = await bcrypt.hash(rawPassword, 10);
    let newId = `sup_owner_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

    if (firebaseAuth) {
      try {
        const existingFb = await firebaseAuth.getUserByEmail(cleanEmail).catch(() => null);
        if (existingFb?.uid) {
          await firebaseAuth.updateUser(existingFb.uid, { password: rawPassword, displayName: fullName.trim() });
          newId = existingFb.uid;
        } else {
          const fbUser = await firebaseAuth.createUser({
            email: cleanEmail,
            password: rawPassword,
            displayName: fullName.trim(),
          });
          if (fbUser?.uid) newId = fbUser.uid;
        }
      } catch (_) {}
    }

    const tierLabel = `${tier} Supplier`;

    await prisma.$executeRawUnsafe(
      `INSERT INTO profiles (
        id, email, phone, full_name, store_name, password_hash,
        role, tier, tier_label, gstin, pan,
        supplier_role, permissions, station, parent_supplier_id,
        approval_status, is_active, is_deleted, created_at, updated_at
      ) VALUES (
        $1, $2, $3, $4, $5, $6,
        'SUPPLIER', $7, $8, $9, $10,
        'OWNER', $11::jsonb, $12, NULL,
        'APPROVED', true, false, NOW(), NOW()
      )`,
      newId,
      cleanEmail,
      cleanPhone,
      fullName.trim(),
      storeName.trim(),
      passwordHash,
      tier,
      tierLabel,
      gstin ? String(gstin).trim().toUpperCase() : null,
      pan ? String(pan).trim().toUpperCase() : null,
      JSON.stringify(OWNER_DEFAULT_PERMISSIONS),
      station.trim()
    );

    // Ensure Wallet exists for new Store Owner
    await prisma.wallet.upsert({
      where: { userId: newId },
      update: {},
      create: { userId: newId, balance: 0, pending: 0 },
    });

    await logStoreStaffAction({
      storeId: newId,
      staffId: actor.id,
      staffName: actor.fullName || 'Supplier Super Admin',
      staffRole: 'SUPPLIER_SUPER_ADMIN',
      action: 'SUPER_ADMIN_CREATED_OWNER',
      resourceType: 'OWNER',
      resourceId: newId,
      description: `Created new approved Store Owner "${storeName.trim()}" (${cleanEmail})`,
      metadata: { email: cleanEmail, storeName: storeName.trim(), tier },
    });

    return res.status(201).json({
      success: true,
      message: `Supplier Store Owner "${storeName.trim()}" created and activated!`,
      owner: {
        id: newId,
        fullName: fullName.trim(),
        storeName: storeName.trim(),
        email: cleanEmail,
        phone: cleanPhone,
        tier,
        tierLabel,
        gstin: gstin ? String(gstin).trim().toUpperCase() : null,
        pan: pan ? String(pan).trim().toUpperCase() : null,
        supplierRole: 'OWNER',
        approvalStatus: 'APPROVED',
        isActive: true,
        permissions: OWNER_DEFAULT_PERMISSIONS,
        teamCount: 0,
        teamMembers: [],
      },
      credentials: {
        email: cleanEmail,
        phone: cleanPhone,
        password: rawPassword,
        loginPath: '/supplier-login',
      },
    });
  } catch (err) {
    console.error('createSupplierOwnerBySuperAdmin error:', err);
    return res.status(500).json({ success: false, error: err.message });
  }
};

/**
 * PATCH /api/supplier/super-admin/owners/:id/approval
 * Body: { decision: 'APPROVE' | 'REJECT', reason?: string }
 */
export const reviewSupplierOwnerApproval = async (req, res) => {
  try {
    const { id } = req.params;
    const { decision, action, reason } = req.body;
    const actor = req.supplierSuperAdmin || req.user;

    const normalized = String(decision || action || '').toUpperCase();
    if (!['APPROVE', 'APPROVED', 'REJECT', 'REJECTED'].includes(normalized)) {
      return res.status(400).json({
        success: false,
        error: "Invalid decision. Expected 'APPROVE' or 'REJECT'.",
      });
    }

    const isApprove = normalized.startsWith('APPROV');
    if (!isApprove && (!reason || !String(reason).trim())) {
      return res.status(400).json({
        success: false,
        error: 'Rejection reason is required when rejecting a supplier owner.',
      });
    }

    const rows = await prisma.$queryRawUnsafe(
      `SELECT id, full_name AS "fullName", store_name AS "storeName", email, supplier_role AS "supplierRole", parent_supplier_id AS "parentSupplierId"
       FROM profiles
       WHERE id = $1 AND role = 'SUPPLIER' AND is_deleted = false
       LIMIT 1`,
      id
    );

    if (!rows || rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Supplier Owner not found' });
    }

    const target = rows[0];
    if (target.parentSupplierId || (target.supplierRole || '').toUpperCase() === 'SUPPLIER_SUPER_ADMIN') {
      return res.status(400).json({
        success: false,
        error: 'Approval workflow applies only to Store Owners.',
      });
    }

    const nextApprovalStatus = isApprove ? 'APPROVED' : 'REJECTED';
    const nextIsActive = isApprove;
    const nextReason = isApprove ? null : String(reason).trim();

    await prisma.$executeRawUnsafe(
      `UPDATE profiles
       SET approval_status = $1,
           is_active = $2,
           rejection_reason = $3,
           updated_at = NOW()
       WHERE id = $4`,
      nextApprovalStatus,
      nextIsActive,
      nextReason,
      id
    );

    if (isApprove) {
      await prisma.wallet
        .upsert({
          where: { userId: id },
          update: {},
          create: { userId: id, balance: 0, pending: 0 },
        })
        .catch(() => {});
    }

    await prisma.notification
      .create({
        data: {
          userId: id,
          title: isApprove ? 'Supplier Store Approved' : 'Supplier Registration Rejected',
          body: isApprove
            ? `Congratulations! "${target.storeName || target.fullName}" has been approved by Supplier Super Admin.`
            : `Your store registration was rejected. Reason: ${nextReason}`,
          type: 'system',
          data: { approvalStatus: nextApprovalStatus, rejectionReason: nextReason },
        },
      })
      .catch(() => {});

    await logStoreStaffAction({
      storeId: id,
      staffId: actor.id,
      staffName: actor.fullName || 'Supplier Super Admin',
      staffRole: 'SUPPLIER_SUPER_ADMIN',
      action: isApprove ? 'SUPER_ADMIN_APPROVED_OWNER' : 'SUPER_ADMIN_REJECTED_OWNER',
      resourceType: 'OWNER',
      resourceId: id,
      description: isApprove
        ? `Approved supplier owner "${target.storeName || target.fullName}"`
        : `Rejected supplier owner "${target.storeName || target.fullName}": ${nextReason}`,
      metadata: { approvalStatus: nextApprovalStatus, reason: nextReason },
    });

    return res.status(200).json({
      success: true,
      message: isApprove
        ? `Store Owner "${target.storeName || target.fullName}" approved and activated.`
        : `Store Owner "${target.storeName || target.fullName}" rejected.`,
      owner: {
        id,
        approvalStatus: nextApprovalStatus,
        isActive: nextIsActive,
        rejectionReason: nextReason,
      },
    });
  } catch (err) {
    console.error('reviewSupplierOwnerApproval error:', err);
    return res.status(500).json({ success: false, error: err.message });
  }
};

/**
 * PATCH /api/supplier/super-admin/owners/:id/status
 * Suspend or Reactivate a Store Owner (with optional cascadeTeam: true)
 */
export const toggleSupplierOwnerStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const { isActive, cascadeTeam = false } = req.body;
    const actor = req.supplierSuperAdmin || req.user;

    if (typeof isActive !== 'boolean') {
      return res.status(400).json({ success: false, error: 'isActive boolean is required' });
    }

    const rows = await prisma.$queryRawUnsafe(
      `SELECT id, store_name AS "storeName", full_name AS "fullName", supplier_role AS "supplierRole", parent_supplier_id AS "parentSupplierId"
       FROM profiles
       WHERE id = $1 AND role = 'SUPPLIER' AND is_deleted = false
       LIMIT 1`,
      id
    );

    if (!rows || rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Supplier Owner not found' });
    }
    const target = rows[0];
    if (target.parentSupplierId || (target.supplierRole || '').toUpperCase() === 'SUPPLIER_SUPER_ADMIN') {
      return res.status(400).json({ success: false, error: 'Target must be a Store Owner' });
    }

    await prisma.$executeRawUnsafe(
      `UPDATE profiles SET is_active = $1, updated_at = NOW() WHERE id = $2`,
      isActive,
      id
    );

    let cascadedCount = 0;
    if (cascadeTeam) {
      const updated = await prisma.$executeRawUnsafe(
        `UPDATE profiles SET is_active = $1, updated_at = NOW()
         WHERE parent_supplier_id = $2 AND is_deleted = false`,
        isActive,
        id
      );
      cascadedCount = Number(updated) || 0;
    }

    await logStoreStaffAction({
      storeId: id,
      staffId: actor.id,
      staffName: actor.fullName || 'Supplier Super Admin',
      staffRole: 'SUPPLIER_SUPER_ADMIN',
      action: isActive ? 'SUPER_ADMIN_ACTIVATED_OWNER' : 'SUPER_ADMIN_SUSPENDED_OWNER',
      resourceType: 'OWNER',
      resourceId: id,
      description: `${isActive ? 'Reactivated' : 'Suspended'} store "${target.storeName || target.fullName}"${cascadeTeam ? ` (+ ${cascadedCount} team members)` : ''}`,
      metadata: { isActive, cascadeTeam, cascadedCount },
    });

    return res.status(200).json({
      success: true,
      message: `Store "${target.storeName || target.fullName}" ${isActive ? 'activated' : 'suspended'} successfully.`,
      isActive,
      cascadedCount,
    });
  } catch (err) {
    console.error('toggleSupplierOwnerStatus error:', err);
    return res.status(500).json({ success: false, error: err.message });
  }
};

/**
 * PATCH /api/supplier/super-admin/owners/:id/reset-password
 */
export const resetOwnerPasswordBySuperAdmin = async (req, res) => {
  try {
    const result = await resetSupplierAccountPassword({
      targetId: req.params.id,
      rawPassword: req.body?.password,
      actor: req.supplierSuperAdmin || req.user,
      expectOwner: true,
    });
    return res.status(result.status).json(result.payload || { success: false, error: result.error });
  } catch (err) {
    console.error('resetOwnerPasswordBySuperAdmin error:', err);
    return res.status(500).json({ success: false, error: err.message });
  }
};

/**
 * PATCH /api/supplier/super-admin/staff/:id/reset-password
 */
export const resetStaffPasswordBySuperAdmin = async (req, res) => {
  try {
    const result = await resetSupplierAccountPassword({
      targetId: req.params.id,
      rawPassword: req.body?.password,
      actor: req.supplierSuperAdmin || req.user,
      expectOwner: false,
    });
    return res.status(result.status).json(result.payload || { success: false, error: result.error });
  } catch (err) {
    console.error('resetStaffPasswordBySuperAdmin error:', err);
    return res.status(500).json({ success: false, error: err.message });
  }
};

/**
 * PATCH /api/supplier/super-admin/staff/:id/status
 */
export const toggleStaffStatusBySuperAdmin = async (req, res) => {
  try {
    const { id } = req.params;
    const { isActive } = req.body;
    const actor = req.supplierSuperAdmin || req.user;

    if (typeof isActive !== 'boolean') {
      return res.status(400).json({ success: false, error: 'isActive boolean is required' });
    }

    const rows = await prisma.$queryRawUnsafe(
      `SELECT id, full_name AS "fullName", parent_supplier_id AS "parentSupplierId"
       FROM profiles
       WHERE id = $1 AND role = 'SUPPLIER' AND parent_supplier_id IS NOT NULL AND is_deleted = false
       LIMIT 1`,
      id
    );

    if (!rows || rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Staff member not found' });
    }

    const staff = rows[0];
    await prisma.$executeRawUnsafe(
      `UPDATE profiles SET is_active = $1, updated_at = NOW() WHERE id = $2`,
      isActive,
      id
    );

    await logStoreStaffAction({
      storeId: staff.parentSupplierId,
      staffId: actor.id,
      staffName: actor.fullName || 'Supplier Super Admin',
      staffRole: 'SUPPLIER_SUPER_ADMIN',
      action: isActive ? 'SUPER_ADMIN_ACTIVATED_STAFF' : 'SUPER_ADMIN_SUSPENDED_STAFF',
      resourceType: 'STAFF',
      resourceId: id,
      description: `${isActive ? 'Activated' : 'Suspended'} staff member "${staff.fullName}"`,
      metadata: { isActive },
    });

    return res.status(200).json({
      success: true,
      message: `Staff member "${staff.fullName}" ${isActive ? 'activated' : 'suspended'} successfully.`,
      isActive,
      staffId: id,
    });
  } catch (err) {
    console.error('toggleStaffStatusBySuperAdmin error:', err);
    return res.status(500).json({ success: false, error: err.message });
  }
};
