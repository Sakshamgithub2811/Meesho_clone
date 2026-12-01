import prisma from '../../config/prisma.js';
import bcrypt from 'bcryptjs';
import { auth as firebaseAuth } from '../../config/firebaseAdmin.js';
import { getStoreAuditLogs, logStoreStaffAction } from '../../utils/storeAudit.util.js';

export const ALL_SUPPLIER_PERMISSIONS = [
  {
    id: 'overview',
    label: 'Dashboard Overview',
    category: 'Dashboard & Metrics',
    desc: 'Live incoming orders chime, key performance indicators & daily gross revenue',
    icon: 'LayoutDashboard'
  },
  {
    id: 'inventory',
    label: 'Products & Inventory',
    category: 'Catalog & Inventory',
    desc: 'Manage products, variant matrix (Size × Color × Stock), and bulk actions',
    icon: 'Package'
  },
  {
    id: 'add-product',
    label: 'Add New Products',
    category: 'Catalog & Inventory',
    desc: 'Single product creation with dynamic specs & bulk CSV/Excel catalog ingestion',
    icon: 'PlusCircle'
  },
  {
    id: 'orders',
    label: 'Orders & Dispatch',
    category: 'Orders & Fulfillment',
    desc: 'Incoming order pipeline, 4x6 thermal shipping labels & courier pickup manifest',
    icon: 'ShoppingCart'
  },
  {
    id: 'finance',
    label: 'Settlements & Payouts',
    category: 'Finance & Bank',
    desc: '0% commission ledger, TDS deduction, Escrow balance & 7-day payout withdrawals',
    icon: 'Banknote'
  },
  {
    id: 'dropship',
    label: 'Dropship Fulfillment',
    category: 'Orders & Fulfillment',
    desc: 'B2B orders, wholesale catalog sync & marketplace dropship dispatch',
    icon: 'Truck'
  },
  {
    id: 'returns',
    label: 'Returns & RTO Hub',
    category: 'Orders & Fulfillment',
    desc: 'Doorstep parcel inspection, ₹0 penalty checks & Wrong Return SPF safety claims',
    icon: 'RotateCcw'
  },
  {
    id: 'reviews',
    label: 'Ratings & Reviews',
    category: 'Customer Experience',
    desc: 'Customer ratings, verified reviews & unboxing photo feedback monitor',
    icon: 'Star'
  },
  {
    id: 'kyc',
    label: 'Supplier KYC Hub',
    category: 'Business Compliance',
    desc: 'GSTIN, PAN verification, Bank account penny-drop & Warehouse address docs',
    icon: 'ShieldCheck'
  },
  {
    id: 'analytics',
    label: 'Sales Analytics',
    category: 'Dashboard & Metrics',
    desc: 'Comprehensive sales analytics, revenue trends & top-performing SKUs',
    icon: 'LineChart'
  },
  {
    id: 'profile',
    label: 'Store Profile & Bank',
    category: 'Store Settings',
    desc: 'Edit legal business name, registered GSTIN, and beneficiary bank account',
    icon: 'Store'
  },
  {
    id: 'staff',
    label: 'Team & RBAC Permissions',
    category: 'Store Settings',
    desc: 'Manage store staff accounts, customize roles & grant/revoke granular permissions',
    icon: 'Users'
  }
];

export const ROLE_PRESETS = {
  OWNER: {
    id: 'OWNER',
    label: 'Store Owner (Admin)',
    badgeClass: 'bg-emerald-100 text-emerald-800 border-emerald-300',
    description: 'Complete Access: Bank KYC, Financial Payouts, Staff Management, Orders & Catalog.',
    permissions: [
      'overview', 'inventory', 'add-product', 'orders', 'finance',
      'dropship', 'returns', 'reviews', 'kyc', 'analytics', 'profile', 'staff'
    ]
  },
  DISPATCH_STAFF: {
    id: 'DISPATCH_STAFF',
    label: 'Warehouse & Dispatch Staff',
    badgeClass: 'bg-blue-100 text-blue-800 border-blue-300',
    description: 'Orders & Dispatch access: Packing slips, labels & courier manifest. Financial payouts & bank details hidden.',
    permissions: ['orders', 'dropship', 'returns', 'staff']
  },
  CATALOG_EXECUTIVE: {
    id: 'CATALOG_EXECUTIVE',
    label: 'Catalog & Inventory Executive',
    badgeClass: 'bg-purple-100 text-purple-800 border-purple-300',
    description: 'Products & Inventory access: Add new products, update stock & variant matrix. Orders & payouts hidden.',
    permissions: ['inventory', 'add-product', 'reviews', 'staff']
  },
  FINANCE_ACCOUNTS: {
    id: 'FINANCE_ACCOUNTS',
    label: 'Finance & Accounts Specialist',
    badgeClass: 'bg-amber-100 text-amber-800 border-amber-300',
    description: 'Finance access: Settlements ledger, payout history, bank accounts & sales analytics. Catalog editing hidden.',
    permissions: ['overview', 'finance', 'analytics', 'staff']
  },
  CUSTOM: {
    id: 'CUSTOM',
    label: 'Custom Role',
    badgeClass: 'bg-slate-100 text-slate-800 border-slate-300',
    description: 'Custom Granular Access: Configured specifically by the Store Owner/Admin.',
    permissions: []
  }
};

/**
 * GET /api/supplier/rbac/staff
 * Returns all supplier & staff profiles with their database-backed roles & permissions
 */
export const getSupplierStaffList = async (req, res) => {
  try {
    const user = req.user || req.supplier || {};
    const currentSupplierId = user.id || req.supplierId;
    const isSuperAdmin = (user.role || '').toUpperCase() === 'ADMIN';
    const storeOwnerId = user.parentSupplierId || currentSupplierId;

    let whereClause = `WHERE role = 'SUPPLIER' AND is_deleted = false`;
    const queryParams = [currentSupplierId || ''];

    // Multi-Tenant Store Scoping: Store owners and staff see only their own store team
    if (!isSuperAdmin && storeOwnerId) {
      whereClause += ` AND (id = $2 OR parent_supplier_id = $2)`;
      queryParams.push(storeOwnerId);
    }

    const rows = await prisma.$queryRawUnsafe(`
      SELECT 
        id,
        COALESCE(full_name, store_name, 'Supplier') AS "fullName",
        COALESCE(store_name, 'My Supplier Store') AS "storeName",
        email,
        phone,
        avatar_url AS "avatarUrl",
        role,
        COALESCE(supplier_role, 'OWNER') AS "supplierRole",
        COALESCE(permissions, '[]'::jsonb) AS "permissions",
        COALESCE(station, 'Main Office & Hub') AS "station",
        COALESCE(tier, 'Silver') AS "tier",
        COALESCE(tier_label, 'Silver Supplier') AS "tierLabel",
        COALESCE(rating, 5.0) AS "rating",
        is_active AS "isActive",
        created_at AS "createdAt",
        parent_supplier_id AS "parentSupplierId"
      FROM profiles
      ${whereClause}
      ORDER BY 
        CASE WHEN id = $1 THEN 0 ELSE 1 END,
        created_at DESC
    `, ...queryParams);

    const staff = rows.map((r) => {
      let perms = r.permissions;
      if (typeof perms === 'string') {
        try { perms = JSON.parse(perms); } catch (_) { perms = []; }
      }
      if (!Array.isArray(perms) || perms.length === 0) {
        perms = ROLE_PRESETS[r.supplierRole]?.permissions || ROLE_PRESETS.OWNER.permissions;
      }

      return {
        id: r.id,
        name: r.fullName,
        storeName: r.storeName,
        email: r.email || `${r.id.slice(0, 8)}@supplier.in`,
        phone: r.phone || 'N/A',
        avatarUrl: r.avatarUrl || null,
        role: r.supplierRole || 'OWNER',
        station: r.station || 'Main Office & Hub',
        permissions: perms,
        status: r.isActive !== false ? 'ACTIVE' : 'INACTIVE',
        tier: r.tier,
        tierLabel: r.tierLabel,
        rating: Number(r.rating) || 5.0,
        dateAdded: r.createdAt ? new Date(r.createdAt).toISOString().split('T')[0] : '2026-01-01',
        isCurrent: r.id === currentSupplierId,
        parentSupplierId: r.parentSupplierId
      };
    });

    return res.json({
      success: true,
      currentSupplierId,
      total: staff.length,
      staff,
      availablePermissions: ALL_SUPPLIER_PERMISSIONS,
      rolePresets: ROLE_PRESETS
    });
  } catch (err) {
    console.error('getSupplierStaffList error:', err);
    return res.status(500).json({
      success: false,
      error: 'Failed to retrieve supplier staff profiles',
      details: err.message
    });
  }
};

/**
 * GET /api/supplier/rbac/my-permissions
 * Returns active permissions for the logged-in supplier
 */
export const getMySupplierPermissions = async (req, res) => {
  try {
    const supplierId = req.supplier?.id || req.user?.id || req.supplierId;
    if (!supplierId) {
      return res.status(401).json({ success: false, error: 'Unauthorized' });
    }

    const rows = await prisma.$queryRawUnsafe(`
      SELECT 
        id,
        full_name AS "fullName",
        store_name AS "storeName",
        email,
        phone,
        COALESCE(supplier_role, 'OWNER') AS "supplierRole",
        COALESCE(permissions, '[]'::jsonb) AS "permissions",
        COALESCE(station, 'Main Office & Hub') AS "station"
      FROM profiles
      WHERE id = $1
      LIMIT 1
    `, supplierId);

    if (rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Supplier profile not found' });
    }

    const s = rows[0];
    let perms = s.permissions;
    if (typeof perms === 'string') {
      try { perms = JSON.parse(perms); } catch (_) { perms = []; }
    }
    if (!Array.isArray(perms) || perms.length === 0) {
      perms = ROLE_PRESETS[s.supplierRole]?.permissions || ROLE_PRESETS.OWNER.permissions;
    }

    return res.json({
      success: true,
      supplierId: s.id,
      fullName: s.fullName,
      storeName: s.storeName,
      supplierRole: s.supplierRole,
      station: s.station,
      permissions: perms,
      isOwner: s.supplierRole === 'OWNER'
    });
  } catch (err) {
    console.error('getMySupplierPermissions error:', err);
    return res.status(500).json({ success: false, error: err.message });
  }
};

/**
 * GET /api/supplier/rbac/audit-trail
 * Retrieves live audit trail of staff actions (Order dispatch, stock edits, payouts) for this store
 */
export const getSupplierAuditTrail = async (req, res) => {
  try {
    const storeId = req.supplierId || req.user?.id;
    if (!storeId) {
      return res.status(401).json({ success: false, error: 'Unauthorized: Supplier session missing' });
    }
    const limit = Number(req.query.limit) || 50;
    const logs = await getStoreAuditLogs(storeId, limit);
    return res.status(200).json({
      success: true,
      logs,
    });
  } catch (err) {
    console.error('getSupplierAuditTrail error:', err);
    return res.status(500).json({ success: false, error: err.message });
  }
};

/**
 * PUT /api/supplier/rbac/staff/:id/permissions
 * Updates a supplier or staff profile's role, permissions, and station in PostgreSQL
 */
export const updateSupplierStaffPermissions = async (req, res) => {
  try {
    const { id } = req.params;
    let { supplierRole, permissions, station, storeName, isActive } = req.body;

    if (!id) {
      return res.status(400).json({ success: false, error: 'Supplier ID is required' });
    }

    const user = req.user || req.supplier || {};
    const currentSupplierId = user.id || req.supplierId;
    const isSuperAdmin = (user.role || '').toUpperCase() === 'ADMIN';
    const callerSubRole = (user.supplierRole || 'OWNER').toUpperCase();
    const storeOwnerId = user.parentSupplierId || currentSupplierId;

    // Only Store Owner or Super Admin can modify permissions
    if (!isSuperAdmin && callerSubRole !== 'OWNER') {
      return res.status(403).json({
        success: false,
        error: 'Access Denied: Only the Store Owner can modify staff permissions.'
      });
    }

    // Multi-tenant check: Target profile must belong to this store
    if (!isSuperAdmin && storeOwnerId) {
      const targetCheck = await prisma.$queryRawUnsafe(`
        SELECT id FROM profiles
        WHERE id = $1 AND (id = $2 OR parent_supplier_id = $2)
        LIMIT 1
      `, id, storeOwnerId);

      if (!targetCheck || targetCheck.length === 0) {
        return res.status(403).json({
          success: false,
          error: 'Access Denied: You cannot modify permissions of a user outside your store.'
        });
      }
    }

    // Default permissions based on role if not explicitly provided
    if ((!permissions || !Array.isArray(permissions) || permissions.length === 0) && supplierRole) {
      permissions = ROLE_PRESETS[supplierRole]?.permissions || ROLE_PRESETS.OWNER.permissions;
    }

    // Ensure permissions are valid allowed IDs
    const validIds = new Set(ALL_SUPPLIER_PERMISSIONS.map(p => p.id));
    const sanitizedPermissions = Array.isArray(permissions)
      ? permissions.filter(p => validIds.has(p))
      : ROLE_PRESETS.OWNER.permissions;

    await prisma.$executeRawUnsafe(`
      UPDATE profiles
      SET
        supplier_role = COALESCE($1, supplier_role),
        permissions = $2::jsonb,
        station = COALESCE($3, station),
        store_name = COALESCE($4, store_name),
        is_active = COALESCE($5, is_active),
        updated_at = NOW()
      WHERE id = $6
    `,
      supplierRole || 'OWNER',
      JSON.stringify(sanitizedPermissions),
      station || null,
      storeName || null,
      typeof isActive === 'boolean' ? isActive : null,
      id
    );

    const updatedRows = await prisma.$queryRawUnsafe(`
      SELECT 
        id,
        COALESCE(full_name, store_name, 'Supplier') AS "fullName",
        COALESCE(store_name, 'My Supplier Store') AS "storeName",
        email,
        phone,
        COALESCE(supplier_role, 'OWNER') AS "supplierRole",
        COALESCE(permissions, '[]'::jsonb) AS "permissions",
        COALESCE(station, 'Main Office & Hub') AS "station",
        is_active AS "isActive"
      FROM profiles
      WHERE id = $1
      LIMIT 1
    `, id);

    if (updatedRows.length === 0) {
      return res.status(404).json({ success: false, error: 'Profile not found' });
    }

    const updated = updatedRows[0];
    let finalPerms = updated.permissions;
    if (typeof finalPerms === 'string') {
      try { finalPerms = JSON.parse(finalPerms); } catch (_) { finalPerms = sanitizedPermissions; }
    }

    return res.json({
      success: true,
      message: `Permissions updated successfully for ${updated.fullName}`,
      staff: {
        id: updated.id,
        name: updated.fullName,
        storeName: updated.storeName,
        email: updated.email,
        phone: updated.phone,
        role: updated.supplierRole,
        station: updated.station,
        permissions: finalPerms,
        status: updated.isActive ? 'ACTIVE' : 'INACTIVE'
      }
    });
  } catch (err) {
    console.error('updateSupplierStaffPermissions error:', err);
    return res.status(500).json({
      success: false,
      error: 'Failed to update supplier permissions in database',
      details: err.message
    });
  }
};

/**
 * POST /api/supplier/rbac/staff
 * Invites or creates a new staff member under the supplier store in PostgreSQL
 */
export const createSupplierStaff = async (req, res) => {
  try {
    const currentSupplier = req.supplier || req.user || {};
    const currentSupplierId = currentSupplier.id || req.supplierId;
    const isSuperAdmin = (currentSupplier.role || '').toUpperCase() === 'ADMIN';
    const callerSubRole = (currentSupplier.supplierRole || 'OWNER').toUpperCase();
    const storeOwnerId = currentSupplier.parentSupplierId || currentSupplierId;

    // Only Store Owner or Super Admin can create staff accounts
    if (!isSuperAdmin && callerSubRole !== 'OWNER') {
      return res.status(403).json({
        success: false,
        error: 'Access Denied: Only the Store Owner can add or invite store team members.'
      });
    }

    const { name, email, phone, role, station, permissions, password } = req.body;

    if (!name || (!email && !phone)) {
      return res.status(400).json({
        success: false,
        error: 'Staff full name and at least Email or Mobile Phone are required'
      });
    }

    const assignedRole = role || 'DISPATCH_STAFF';
    let assignedPermissions = permissions;
    if (!Array.isArray(assignedPermissions) || assignedPermissions.length === 0) {
      assignedPermissions = ROLE_PRESETS[assignedRole]?.permissions || ROLE_PRESETS.DISPATCH_STAFF.permissions;
    }

    const cleanEmail = email && typeof email === 'string' && email.trim()
      ? email.trim().toLowerCase()
      : `${name.toLowerCase().replace(/[^a-z0-9]/g, '')}.${Date.now()}@supplier.meesho`;

    const cleanPhone = phone && typeof phone === 'string' && phone.trim().replace(/[^0-9]/g, '').length > 0
      ? phone.trim().replace(/[^0-9]/g, '')
      : null;

    // Secure Initial Password Generation or user-supplied password
    const rawPassword = (password && typeof password === 'string' && password.trim().length >= 6)
      ? password.trim()
      : `${(name.trim().split(' ')[0] || 'Staff').replace(/[^a-zA-Z]/g, '') || 'Staff'}@${Math.floor(1000 + Math.random() * 9000)}`;

    const passwordHash = await bcrypt.hash(rawPassword, 10);

    // If Firebase Admin Auth is active, provision Firebase account directly
    if (firebaseAuth) {
      try {
        await firebaseAuth.createUser({
          email: cleanEmail,
          password: rawPassword,
          displayName: name.trim()
        });
      } catch (fbErr) {
        if (fbErr.code === 'auth/email-already-exists') {
          try {
            const existingFb = await firebaseAuth.getUserByEmail(cleanEmail);
            if (existingFb?.uid) {
              await firebaseAuth.updateUser(existingFb.uid, { password: rawPassword });
            }
          } catch (_) {}
        }
      }
    }

    // Check if a profile with this phone or email already exists in PostgreSQL
    const existingProfiles = await prisma.$queryRawUnsafe(`
      SELECT id, full_name AS "fullName", email, phone, role, supplier_role AS "supplierRole", store_name AS "storeName", parent_supplier_id AS "parentSupplierId"
      FROM profiles
      WHERE (email IS NOT NULL AND LOWER(email) = LOWER($1))
         OR (phone IS NOT NULL AND phone = $2)
      LIMIT 1
    `, cleanEmail, cleanPhone || '___NO_PHONE___');

    if (existingProfiles && existingProfiles.length > 0) {
      const existing = existingProfiles[0];

      // If user tries to add their own current account
      if (existing.id === currentSupplierId || existing.id === storeOwnerId) {
        return res.status(400).json({
          success: false,
          error: 'You cannot add your own Store Owner account as staff. Store Owner already has full access across all 12 modules.'
        });
      }

      // Do NOT allow hijacking or demoting an existing independent Store Owner
      if (existing.role === 'SUPPLIER' && (existing.supplierRole || 'OWNER').toUpperCase() === 'OWNER' && !existing.parentSupplierId) {
        return res.status(400).json({
          success: false,
          error: `This mobile or email belongs to an independent Store Owner ("${existing.storeName || existing.fullName}"). A Store Owner cannot be converted into a staff member.`
        });
      }

      // Do NOT allow linking a staff member belonging to another supplier store
      if (existing.parentSupplierId && existing.parentSupplierId !== storeOwnerId) {
        return res.status(400).json({
          success: false,
          error: 'This staff member is already assigned to another supplier store.'
        });
      }

      // Seamlessly link and update the existing profile with the new staff role and permissions
      await prisma.$executeRawUnsafe(`
        UPDATE profiles
        SET role = 'SUPPLIER',
            supplier_role = $1,
            permissions = $2::jsonb,
            station = $3,
            parent_supplier_id = $4,
            password_hash = $5,
            is_active = true,
            is_deleted = false,
            updated_at = NOW()
        WHERE id = $6
      `,
        assignedRole,
        JSON.stringify(assignedPermissions),
        station ? station.trim() : 'Warehouse Station 1',
        storeOwnerId,
        passwordHash,
        existing.id
      );

      return res.status(200).json({
        success: true,
        message: `User "${existing.fullName || name}" linked as staff member with ${ROLE_PRESETS[assignedRole]?.label || assignedRole} permissions`,
        initialPassword: rawPassword,
        staff: {
          id: existing.id,
          name: existing.fullName || name.trim(),
          storeName: currentSupplier.storeName || 'My Supplier Store',
          email: existing.email || cleanEmail,
          phone: existing.phone || cleanPhone,
          role: assignedRole,
          station: station ? station.trim() : 'Warehouse Station 1',
          permissions: assignedPermissions,
          status: 'ACTIVE',
          dateAdded: new Date().toISOString().split('T')[0],
          parentSupplierId: storeOwnerId
        }
      });
    }

    // Otherwise create brand new staff profile in PostgreSQL
    const newId = `staff_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

    await prisma.$executeRawUnsafe(`
      INSERT INTO profiles (
        id,
        full_name,
        store_name,
        email,
        phone,
        password_hash,
        role,
        supplier_role,
        permissions,
        station,
        parent_supplier_id,
        is_active,
        created_at,
        updated_at
      ) VALUES (
        $1, $2, $3, $4, $5, $6, 'SUPPLIER', $7, $8::jsonb, $9, $10, true, NOW(), NOW()
      )
    `,
      newId,
      name.trim(),
      currentSupplier.storeName || 'My Supplier Store',
      cleanEmail,
      cleanPhone,
      passwordHash,
      assignedRole,
      JSON.stringify(assignedPermissions),
      station ? station.trim() : 'Warehouse Station 1',
      storeOwnerId
    );

    return res.status(201).json({
      success: true,
      message: `Staff member "${name}" added successfully`,
      initialPassword: rawPassword,
      staff: {
        id: newId,
        name: name.trim(),
        storeName: currentSupplier.storeName || 'My Supplier Store',
        email: cleanEmail,
        phone: cleanPhone,
        role: assignedRole,
        station: station ? station.trim() : 'Warehouse Station 1',
        permissions: assignedPermissions,
        status: 'ACTIVE',
        dateAdded: new Date().toISOString().split('T')[0],
        parentSupplierId: storeOwnerId
      }
    });
  } catch (err) {
    console.error('createSupplierStaff error:', err);
    return res.status(500).json({
      success: false,
      error: 'Failed to create staff member in database',
      details: err.message
    });
  }
};

/**
 * DELETE /api/supplier/rbac/staff/:id
 * Deactivates or removes a staff member from PostgreSQL
 */
export const deleteSupplierStaff = async (req, res) => {
  try {
    const { id } = req.params;

    const user = req.user || req.supplier || {};
    const currentSupplierId = user.id || req.supplierId;
    const isSuperAdmin = (user.role || '').toUpperCase() === 'ADMIN';
    const callerSubRole = (user.supplierRole || 'OWNER').toUpperCase();
    const storeOwnerId = user.parentSupplierId || currentSupplierId;

    // Only Store Owner or Super Admin can delete staff
    if (!isSuperAdmin && callerSubRole !== 'OWNER') {
      return res.status(403).json({
        success: false,
        error: 'Access Denied: Only the Store Owner can remove staff members.'
      });
    }

    if (id === currentSupplierId || id === storeOwnerId) {
      return res.status(400).json({
        success: false,
        error: 'Cannot delete the primary Store Owner account'
      });
    }

    // Multi-tenant check: Target profile must belong to this store
    if (!isSuperAdmin && storeOwnerId) {
      const targetCheck = await prisma.$queryRawUnsafe(`
        SELECT id FROM profiles
        WHERE id = $1 AND parent_supplier_id = $2
        LIMIT 1
      `, id, storeOwnerId);

      if (!targetCheck || targetCheck.length === 0) {
        return res.status(403).json({
          success: false,
          error: 'Access Denied: You cannot delete a staff member outside your store.'
        });
      }
    }

    await prisma.$executeRawUnsafe(`
      UPDATE profiles
      SET is_deleted = true, is_active = false, updated_at = NOW()
      WHERE id = $1
    `, id);

    return res.json({
      success: true,
      message: 'Staff member removed successfully'
    });
  } catch (err) {
    console.error('deleteSupplierStaff error:', err);
    return res.status(500).json({
      success: false,
      error: 'Failed to remove staff member',
      details: err.message
    });
  }
};

/**
 * PATCH /api/supplier/rbac/staff/:id/status
 * Toggles a staff member's active/suspended status in PostgreSQL
 */
export const toggleSupplierStaffStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const { isActive } = req.body;

    if (typeof isActive !== 'boolean') {
      return res.status(400).json({ success: false, error: 'isActive boolean flag is required' });
    }

    const user = req.user || req.supplier || {};
    const currentSupplierId = user.id || req.supplierId;
    const isSuperAdmin = (user.role || '').toUpperCase() === 'ADMIN';
    const callerSubRole = (user.supplierRole || 'OWNER').toUpperCase();
    const storeOwnerId = user.parentSupplierId || currentSupplierId;

    // Only Store Owner or Super Admin can toggle staff status
    if (!isSuperAdmin && callerSubRole !== 'OWNER') {
      return res.status(403).json({
        success: false,
        error: 'Access Denied: Only the Store Owner can suspend or activate staff members.'
      });
    }

    // Prevent suspending the primary Store Owner
    if (id === currentSupplierId || id === storeOwnerId) {
      return res.status(400).json({
        success: false,
        error: 'Cannot suspend the primary Store Owner account.'
      });
    }

    // Multi-tenant check: Target profile must belong to this store
    if (!isSuperAdmin && storeOwnerId) {
      const targetCheck = await prisma.$queryRawUnsafe(`
        SELECT id, full_name AS "fullName" FROM profiles
        WHERE id = $1 AND parent_supplier_id = $2
        LIMIT 1
      `, id, storeOwnerId);

      if (!targetCheck || targetCheck.length === 0) {
        return res.status(403).json({
          success: false,
          error: 'Access Denied: You cannot modify the status of a staff member outside your store.'
        });
      }
    }

    await prisma.$executeRawUnsafe(`
      UPDATE profiles
      SET is_active = $1, updated_at = NOW()
      WHERE id = $2
    `, isActive, id);

    return res.json({
      success: true,
      message: `Staff member account ${isActive ? 'activated' : 'suspended'} successfully.`,
      isActive,
      staffId: id
    });
  } catch (err) {
    console.error('toggleSupplierStaffStatus error:', err);
    return res.status(500).json({
      success: false,
      error: 'Failed to update staff status',
      details: err.message
    });
  }
};

/**
 * PUT /api/supplier/rbac/staff/:id
 * Updates staff member's basic details (fullName, phone, station)
 */
export const updateSupplierStaffProfile = async (req, res) => {
  try {
    const { id } = req.params;
    const { name, phone, station } = req.body;

    const user = req.user || req.supplier || {};
    const currentSupplierId = user.id || req.supplierId;
    const isSuperAdmin = (user.role || '').toUpperCase() === 'ADMIN';
    const callerSubRole = (user.supplierRole || 'OWNER').toUpperCase();
    const storeOwnerId = user.parentSupplierId || currentSupplierId;

    // Only Store Owner or Super Admin can edit staff
    if (!isSuperAdmin && callerSubRole !== 'OWNER') {
      return res.status(403).json({
        success: false,
        error: 'Access Denied: Only the Store Owner can edit staff member details.'
      });
    }

    // Multi-tenant check: Target profile must belong to this store
    if (!isSuperAdmin && storeOwnerId) {
      const targetCheck = await prisma.$queryRawUnsafe(`
        SELECT id FROM profiles
        WHERE id = $1 AND (id = $2 OR parent_supplier_id = $2)
        LIMIT 1
      `, id, storeOwnerId);

      if (!targetCheck || targetCheck.length === 0) {
        return res.status(403).json({
          success: false,
          error: 'Access Denied: You cannot edit a staff member outside your store.'
        });
      }
    }

    const cleanPhone = phone && typeof phone === 'string' && phone.trim().replace(/[^0-9]/g, '').length > 0
      ? phone.trim().replace(/[^0-9]/g, '')
      : null;

    if (cleanPhone) {
      const phoneConflict = await prisma.$queryRawUnsafe(`
        SELECT id FROM profiles
        WHERE phone = $1 AND id != $2
        LIMIT 1
      `, cleanPhone, id);

      if (phoneConflict && phoneConflict.length > 0) {
        return res.status(400).json({
          success: false,
          error: 'Mobile phone number is already registered to another account.'
        });
      }
    }

    await prisma.$executeRawUnsafe(`
      UPDATE profiles
      SET full_name = COALESCE($1, full_name),
          phone = COALESCE($2, phone),
          station = COALESCE($3, station),
          updated_at = NOW()
      WHERE id = $4
    `,
      name && name.trim() ? name.trim() : null,
      cleanPhone,
      station && station.trim() ? station.trim() : null,
      id
    );

    return res.json({
      success: true,
      message: 'Staff member details updated successfully.',
      staff: {
        id,
        name: name ? name.trim() : undefined,
        phone: cleanPhone,
        station: station ? station.trim() : undefined
      }
    });
  } catch (err) {
    console.error('updateSupplierStaffProfile error:', err);
    return res.status(500).json({
      success: false,
      error: 'Failed to update staff member details',
      details: err.message
    });
  }
};

/**
 * PATCH /api/supplier/rbac/staff/:id/reset-password
 * Store Owner / Admin resets a staff member's direct PostgreSQL login password
 */
export const resetSupplierStaffPassword = async (req, res) => {
  try {
    const { id } = req.params;
    const { password } = req.body;

    const user = req.user || req.supplier || {};
    const currentSupplierId = user.id || req.supplierId;
    const isSuperAdmin = (user.role || '').toUpperCase() === 'ADMIN';
    const callerSubRole = (user.supplierRole || 'OWNER').toUpperCase();
    const storeOwnerId = user.parentSupplierId || currentSupplierId;

    if (!isSuperAdmin && callerSubRole !== 'OWNER') {
      return res.status(403).json({
        success: false,
        error: 'Access Denied: Only the Store Owner can reset staff passwords.'
      });
    }

    const targetRows = await prisma.$queryRawUnsafe(`
      SELECT id, full_name AS "fullName", email, parent_supplier_id AS "parentSupplierId", supplier_role AS "supplierRole"
      FROM profiles
      WHERE id = $1 AND is_deleted = false
      LIMIT 1
    `, id);

    if (!targetRows || targetRows.length === 0) {
      return res.status(404).json({ success: false, error: 'Staff member not found' });
    }

    const target = targetRows[0];
    if (!isSuperAdmin && storeOwnerId && target.id !== storeOwnerId && target.parentSupplierId !== storeOwnerId) {
      return res.status(403).json({
        success: false,
        error: 'Access Denied: Staff member does not belong to your store.'
      });
    }

    if (password && typeof password === 'string' && password.trim().length > 0 && password.trim().length < 6) {
      return res.status(400).json({
        success: false,
        error: 'Password must be at least 6 characters long.'
      });
    }

    const firstWord = (target.fullName || 'Staff').trim().split(' ')[0].replace(/[^a-zA-Z]/g, '') || 'Staff';
    const newPassword = (password && typeof password === 'string' && password.trim().length >= 6)
      ? password.trim()
      : `${firstWord}@${Math.floor(1000 + Math.random() * 9000)}`;

    const passwordHash = await bcrypt.hash(newPassword, 10);

    await prisma.$executeRawUnsafe(`
      UPDATE profiles
      SET password_hash = $1, updated_at = NOW()
      WHERE id = $2
    `, passwordHash, id);

    // Sync Firebase password if Firebase Admin SDK is configured
    if (firebaseAuth && target.email) {
      try {
        const fbUser = await firebaseAuth.getUserByEmail(target.email);
        if (fbUser?.uid) {
          await firebaseAuth.updateUser(fbUser.uid, { password: newPassword });
        }
      } catch (_) {}
    }

    logStoreStaffAction({
      storeId: storeOwnerId,
      staffId: user.id,
      staffName: user.fullName || user.name || 'Store Owner',
      staffRole: callerSubRole,
      action: 'STAFF_PASSWORD_RESET',
      resourceType: 'STAFF',
      resourceId: id,
      description: `Reset PostgreSQL login password for ${target.fullName || target.email}`,
      metadata: { targetEmail: target.email, targetRole: target.supplierRole },
    }).catch(() => {});

    return res.json({
      success: true,
      message: `Password reset successfully for ${target.fullName || target.email}.`,
      staffId: id,
      email: target.email,
      name: target.fullName,
      newPassword,
    });
  } catch (err) {
    console.error('resetSupplierStaffPassword error:', err);
    return res.status(500).json({
      success: false,
      error: 'Failed to reset staff password',
      details: err.message
    });
  }
};

/**
 * PATCH /api/supplier/rbac/change-password
 * Allows any authenticated supplier or staff member to update their own PostgreSQL login password
 */
export const changeOwnSupplierPassword = async (req, res) => {
  try {
    const user = req.user || req.supplier || {};
    const userId = user.id;
    if (!userId) {
      return res.status(401).json({ success: false, error: 'Unauthorized: Supplier session missing' });
    }

    const { currentPassword, newPassword } = req.body;
    if (!newPassword || typeof newPassword !== 'string' || newPassword.trim().length < 6) {
      return res.status(400).json({
        success: false,
        error: 'New password must be at least 6 characters long.'
      });
    }

    const rows = await prisma.$queryRawUnsafe(`
      SELECT id, email, password_hash AS "passwordHash"
      FROM profiles
      WHERE id = $1
      LIMIT 1
    `, userId);

    if (!rows || rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Profile not found' });
    }

    const profile = rows[0];
    if (profile.passwordHash) {
      if (!currentPassword) {
        return res.status(400).json({ success: false, error: 'Current password is required' });
      }
      const matches = await bcrypt.compare(currentPassword, profile.passwordHash);
      if (!matches) {
        return res.status(401).json({ success: false, error: 'Current password is incorrect' });
      }
    }

    const cleanNew = newPassword.trim();
    const newHash = await bcrypt.hash(cleanNew, 10);

    await prisma.$executeRawUnsafe(`
      UPDATE profiles
      SET password_hash = $1, updated_at = NOW()
      WHERE id = $2
    `, newHash, userId);

    if (firebaseAuth && profile.email) {
      try {
        const fbUser = await firebaseAuth.getUserByEmail(profile.email);
        if (fbUser?.uid) {
          await firebaseAuth.updateUser(fbUser.uid, { password: cleanNew });
        }
      } catch (_) {}
    }

    return res.json({
      success: true,
      message: 'Your login password has been updated in database successfully!'
    });
  } catch (err) {
    console.error('changeOwnSupplierPassword error:', err);
    return res.status(500).json({
      success: false,
      error: 'Failed to update password',
      details: err.message
    });
  }
};
