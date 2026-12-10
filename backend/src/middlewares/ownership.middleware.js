/**
 * Reusable identity binding and resource ownership helpers & Express middlewares.
 * Caller identity is resolved exclusively from verified `req.user` (never headers, query, or guest fallbacks).
 */

/**
 * Extract the authenticated caller ID exclusively from `req.user`.
 * Ignores `x-user-id`, `query.userId`, `body.userId`, and synthetic guest IDs.
 * @param {object} req
 * @returns {string|null}
 */
export function getAuthenticatedUserId(req) {
  const raw = req?.user?.id ?? req?.user?.uid;
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

const VALID_PRISMA_ROLES = new Set([
  'CUSTOMER',
  'RESELLER',
  'SUPPLIER',
  'DRIVER',
  'ADMIN',
  'DROPSHIPPER',
  'LOGISTICS_MANAGER',
]);

/**
 * Normalize role string and collapse SUPER_ADMIN -> ADMIN.
 * @param {string} role
 * @returns {string}
 */
export function normalizeRole(role) {
  const upper = String(role || '').trim().toUpperCase();
  return upper === 'SUPER_ADMIN' ? 'ADMIN' : upper;
}

/**
 * Coerce arbitrary role strings into a valid Prisma `UserRole` enum value.
 * @param {string} role
 * @param {string} [fallback]
 * @returns {string}
 */
export function coercePrismaUserRole(role, fallback = 'CUSTOMER') {
  const normalized = normalizeRole(role);
  if (normalized === 'AFFILIATE') return 'CUSTOMER';
  if (VALID_PRISMA_ROLES.has(normalized)) return normalized;
  return VALID_PRISMA_ROLES.has(fallback) ? fallback : 'CUSTOMER';
}

/**
 * Expand a normalized role into its effective RBAC permissions list.
 * Preserves RESELLER/AFFILIATE and ADMIN/SUPER_ADMIN equivalences.
 * @param {string} role
 * @returns {string[]}
 */
export function getEffectiveRoles(role) {
  const normalized = normalizeRole(role);
  const effective = [normalized];
  if (normalized === 'RESELLER') effective.push('AFFILIATE');
  if (normalized === 'AFFILIATE') effective.push('RESELLER');
  if (normalized === 'ADMIN') {
    effective.push(
      'SUPER_ADMIN',
      'CUSTOMER',
      'RESELLER',
      'AFFILIATE',
      'SUPPLIER',
      'DROPSHIPPER',
      'LOGISTICS_MANAGER',
      'DRIVER'
    );
  }
  return effective;
}

/**
 * Validate and parse a prefixed short-hex identifier (e.g. `DSP-AABBCCDD` or `TCK-ABCDEF12`)
 * without permitting empty or short prefix wildcard matches.
 * @param {string} rawId
 * @param {string} prefix
 * @returns {{ isPrefixed: boolean, valid: boolean, hex?: string, id?: string }}
 */
export function parsePrefixedHexId(rawId, prefix) {
  const trimmed = typeof rawId === 'string' ? rawId.trim() : '';
  if (!trimmed) {
    return { isPrefixed: false, valid: false };
  }
  const upperPrefix = `${String(prefix).toUpperCase()}-`;
  if (trimmed.toUpperCase().startsWith(upperPrefix)) {
    const suffix = trimmed.slice(upperPrefix.length).trim();
    const isValidHexPrefix = /^[0-9a-f]{6,32}$/i.test(suffix);
    const isValidUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(suffix);
    if (!isValidHexPrefix && !isValidUuid) {
      return { isPrefixed: true, valid: false };
    }
    return { isPrefixed: true, valid: true, hex: suffix.toLowerCase() };
  }
  return { isPrefixed: false, valid: true, id: trimmed };
}

/**
 * Resolve normalized uppercase role from `req.user`.
 * @param {object} req
 * @returns {string}
 */
export function getAuthenticatedUserRole(req) {
  return normalizeRole(req?.user?.role);
}

/**
 * Whether the authenticated caller holds platform ADMIN privileges.
 * @param {object} req
 * @returns {boolean}
 */
export function isAdminUser(req) {
  const role = getAuthenticatedUserRole(req);
  return role === 'ADMIN' || role === 'SUPER_ADMIN';
}

/**
 * Require a verified authenticated user on `req.user` or respond `401`.
 * @param {object} req
 * @param {object} res
 * @returns {string|null}
 */
export function requireAuthenticatedUser(req, res) {
  const userId = getAuthenticatedUserId(req);
  if (!userId) {
    res.status(401).json({
      success: false,
      error: 'Unauthorized: Authentication required',
    });
    return null;
  }
  return userId;
}

/**
 * Verify that `req.user` satisfies at least one role in `allowedRoles`, or respond `401`/`403`.
 * Preserves RESELLER/AFFILIATE and ADMIN equivalences consistent with `authorizeRole`.
 * @param {object} req
 * @param {object} res
 * @param {string[]} allowedRoles
 * @returns {boolean}
 */
export function assertHasRole(req, res, allowedRoles = []) {
  const callerId = requireAuthenticatedUser(req, res);
  if (!callerId) return false;

  const userRole = getAuthenticatedUserRole(req);
  const formattedAllowed = allowedRoles.map((r) => normalizeRole(r));
  const effectiveRoles = getEffectiveRoles(userRole);

  if (!effectiveRoles.some((r) => formattedAllowed.includes(r))) {
    res.status(403).json({
      success: false,
      error: `Forbidden: Access restricted. Required roles: [${allowedRoles.join(', ')}]`,
      currentRole: userRole,
    });
    return false;
  }
  return true;
}

/**
 * Resolve the target user ID for self-owned or admin-scoped routes.
 * - Non-admin callers requesting a mismatched param/body user ID receive `403 Forbidden`.
 * - Non-admin `queryKey` values are ignored (never trigger cross-user reads).
 * - Admin callers may target any valid `paramKey`, `bodyKey`, or `queryKey`.
 * @param {object} req
 * @param {object} res
 * @param {{ paramKey?: string|null, bodyKey?: string|null, queryKey?: string|null }} [options]
 * @returns {string|null}
 */
export function resolveTargetUserId(req, res, options = {}) {
  const callerId = requireAuthenticatedUser(req, res);
  if (!callerId) return null;

  const { paramKey = null, bodyKey = null, queryKey = null } = options;
  const admin = isAdminUser(req);

  if (paramKey) {
    const rawParam = req?.params?.[paramKey];
    const targetParam = typeof rawParam === 'string' ? rawParam.trim() : '';
    if (!targetParam) {
      res.status(400).json({
        success: false,
        message: `${paramKey} param is required`,
      });
      return null;
    }
    if (targetParam !== callerId && !admin) {
      res.status(403).json({
        success: false,
        error: 'Forbidden: You can only access your own resources',
      });
      return null;
    }
    return targetParam;
  }

  if (bodyKey) {
    const rawBody = req?.body?.[bodyKey];
    const targetBody = typeof rawBody === 'string' ? rawBody.trim() : '';
    if (targetBody) {
      if (targetBody !== callerId && !admin) {
        res.status(403).json({
          success: false,
          error: 'Forbidden: Cannot perform actions on behalf of another user',
        });
        return null;
      }
      return targetBody;
    }
  }

  if (queryKey && admin) {
    const rawQuery = req?.query?.[queryKey];
    const targetQuery = typeof rawQuery === 'string' ? rawQuery.trim() : '';
    if (targetQuery) {
      return targetQuery;
    }
  }

  return callerId;
}

/**
 * Express middleware enforcing that the caller owns the target `:firebaseUid` / body `firebaseUid` or is ADMIN.
 * Attaches `req.targetUserId`.
 * @param {{ paramKey?: string|null, bodyKey?: string|null, queryKey?: string|null }} [options]
 */
export function requireSelfOrAdmin(options = {}) {
  return (req, res, next) => {
    const targetId = resolveTargetUserId(req, res, options);
    if (!targetId) return;
    req.targetUserId = targetId;
    return next();
  };
}

/**
 * Check whether an authenticated caller has operational (non-customer) permission on an order.
 * @param {object} req
 * @param {object} order
 * @param {{ allowSupplierOwner?: boolean, allowAssignedDriver?: boolean, allowLogisticsManager?: boolean }} [options]
 * @returns {boolean}
 */
export function hasOperationalOrderAccess(req, order, options = {}) {
  if (!order) return false;
  if (isAdminUser(req)) return true;

  const callerId = getAuthenticatedUserId(req);
  if (!callerId) return false;

  const role = getAuthenticatedUserRole(req);
  const {
    allowSupplierOwner = false,
    allowAssignedDriver = false,
    allowLogisticsManager = false,
  } = options;

  if (allowLogisticsManager && ['LOGISTICS_MANAGER', 'LOGISTICS_ADMIN', 'WAREHOUSE_MANAGER'].includes(role)) {
    return true;
  }

  if (allowSupplierOwner && role === 'SUPPLIER') {
    const isSuperAdmin = String(req.user?.supplierRole || '').toUpperCase() === 'SUPPLIER_SUPER_ADMIN';
    if (!isSuperAdmin) {
      const ownApproval = String(req.user?.approvalStatus || 'APPROVED').toUpperCase();
      if (
        req.user?.isActive === false ||
        req.user?.isDeleted === true ||
        ownApproval === 'REJECTED' ||
        ownApproval === 'PENDING'
      ) {
        return false;
      }

      if (req.user?.parentSupplierId) {
        const parent = req.user.parentSupplier;
        if (!parent || parent.isActive === false || parent.isDeleted === true) {
          return false;
        }
        const parentApproval = String(parent.approvalStatus || 'APPROVED').toUpperCase();
        if (parentApproval === 'REJECTED' || parentApproval === 'PENDING') {
          return false;
        }
      }
    }

    const storeId = req.supplierId || req.user?.parentSupplierId || callerId;
    if (Array.isArray(order.items) && order.items.some((item) => item?.product?.supplierId === storeId)) {
      return true;
    }
  }

  if (allowAssignedDriver && role === 'DRIVER') {
    if (order.deliveryTask?.driverId === callerId) {
      return true;
    }
    if (Array.isArray(order.logisticsShipments) && order.logisticsShipments.some((shipment) => shipment?.assignedDriverId === callerId)) {
      return true;
    }
  }

  return false;
}

/**
 * Enforce operational-only authorization on an order (`401`/`404`/`403`).
 * Does NOT grant access to a customer merely because `order.userId === callerId`.
 * @param {object} req
 * @param {object} res
 * @param {object|null} order
 * @param {{ allowSupplierOwner?: boolean, allowAssignedDriver?: boolean, allowLogisticsManager?: boolean }} [options]
 * @returns {boolean}
 */
export function assertOperationalOrderAccess(req, res, order, options = {}) {
  const callerId = requireAuthenticatedUser(req, res);
  if (!callerId) return false;

  if (!order) {
    res.status(404).json({
      success: false,
      message: 'Order not found',
    });
    return false;
  }

  if (!hasOperationalOrderAccess(req, order, options)) {
    res.status(403).json({
      success: false,
      error: 'Forbidden: You do not have operational permission for this order',
    });
    return false;
  }

  return true;
}

/**
 * Enforce ownership or authorized operational access on an order (`401`/`404`/`403`).
 * @param {object} req
 * @param {object} res
 * @param {object|null} order
 * @param {{ allowSupplierOwner?: boolean, allowAssignedDriver?: boolean, allowLogisticsManager?: boolean }} [options]
 * @returns {boolean}
 */
export function assertOrderAccess(req, res, order, options = {}) {
  const callerId = requireAuthenticatedUser(req, res);
  if (!callerId) return false;

  if (!order) {
    res.status(404).json({
      success: false,
      message: 'Order not found',
    });
    return false;
  }

  if (isAdminUser(req) || order.userId === callerId || hasOperationalOrderAccess(req, order, options)) {
    return true;
  }

  res.status(403).json({
    success: false,
    error: 'Forbidden: You do not have permission to access this order',
  });
  return false;
}

/**
 * Enforce single-owner ownership on any loaded resource (`401`/`404`/`403`).
 * @param {object} req
 * @param {object} res
 * @param {object|null} resource
 * @param {{ ownerField?: string, resourceName?: string, allowAdmin?: boolean }} [options]
 * @returns {boolean}
 */
export function assertResourceOwnership(req, res, resource, options = {}) {
  const callerId = requireAuthenticatedUser(req, res);
  if (!callerId) return false;

  const { ownerField = 'userId', resourceName = 'Resource', allowAdmin = true } = options;

  if (!resource) {
    res.status(404).json({
      success: false,
      message: `${resourceName} not found`,
    });
    return false;
  }

  if ((allowAdmin && isAdminUser(req)) || resource[ownerField] === callerId) {
    return true;
  }

  res.status(403).json({
    success: false,
    error: `Forbidden: You do not have permission to access this ${resourceName.toLowerCase()}`,
  });
  return false;
}

/**
 * Ensure a PostgreSQL `Profile` row exists strictly for the authenticated `userId`.
 * Never resolves or hijacks another user's profile by untrusted email or phone.
 * @param {object} prismaClient
 * @param {string} userId
 * @param {{ email?: string|null, fullName?: string|null, phone?: string|null, role?: string, defaultEmailDomain?: string, defaultName?: string }} [details]
 * @returns {Promise<object|null>}
 */
export async function ensureAuthenticatedProfile(prismaClient, userId, details = {}) {
  if (!userId) return null;
  const {
    email = null,
    fullName = null,
    phone = null,
    role = 'CUSTOMER',
    defaultEmailDomain = 'customer.meesho',
    defaultName = 'Customer',
  } = details;

  const cleanEmail =
    typeof email === 'string' && email.includes('@') && !email.endsWith('@customer.meesho')
      ? email.toLowerCase().trim()
      : `${userId}@${defaultEmailDomain}`;
  const validRole = coercePrismaUserRole(role, 'CUSTOMER');

  try {
    return await prismaClient.profile.upsert({
      where: { id: userId },
      update: {},
      create: {
        id: userId,
        fullName: fullName || defaultName,
        email: cleanEmail,
        phone: phone || null,
        role: validRole,
      },
    });
  } catch (err) {
    if (err.code === 'P2002') {
      try {
        return await prismaClient.profile.upsert({
          where: { id: userId },
          update: {},
          create: {
            id: userId,
            fullName: fullName || defaultName,
            email: `${userId}@${defaultEmailDomain}`,
            phone: null,
            role: validRole,
          },
        });
      } catch (_) {
        return await prismaClient.profile.findUnique({ where: { id: userId } });
      }
    }
    throw err;
  }
}

const ALLOWED_CONSUMER_PORTAL_ROLES = new Set(['CUSTOMER', 'RESELLER', 'AFFILIATE']);

/**
 * Restrict consumer/partner login portals to CUSTOMER, RESELLER, or AFFILIATE profiles.
 * Rejects deactivated accounts and privileged/operational roles (ADMIN, SUPPLIER, DROPSHIPPER, DRIVER, logistics) with 403.
 * @param {object} res
 * @param {object|null} profile
 * @param {string} [portalName]
 * @returns {boolean}
 */
export function assertConsumerPortalRole(res, profile, portalName = 'this portal') {
  if (!profile) return true;
  if (profile.isDeleted === true || profile.isActive === false) {
    res.status(403).json({
      success: false,
      error: 'Your account has been deactivated. Please contact customer support.',
      message: 'Your account has been deactivated. Please contact customer support.',
      code: 'ACCOUNT_DEACTIVATED',
    });
    return false;
  }
  const roleUpper = String(profile.role || '').trim().toUpperCase();
  if (!ALLOWED_CONSUMER_PORTAL_ROLES.has(roleUpper)) {
    const msg = `Access Denied: ${roleUpper || 'UNKNOWN'} accounts cannot sign in via ${portalName}. Please use your dedicated portal.`;
    res.status(403).json({
      success: false,
      error: msg,
      message: msg,
    });
    return false;
  }
  return true;
}

/**
 * Resolve caller ID for optional-auth endpoints (e.g. cart, addresses):
 * - When `req.user` is populated by `attachOptionalAuth`, strictly returns `req.user.id` (never overridden by headers/query).
 * - When unauthenticated guest, falls back to client guest/session header or `'guest_customer'`.
 * @param {object} req
 * @returns {string}
 */
export function resolveOptionalActorId(req) {
  const authId = getAuthenticatedUserId(req);
  if (authId) return authId;
  const candidate =
    req?.headers?.['x-user-id'] ??
    req?.headers?.['x-customer-id'] ??
    req?.headers?.['x-affiliate-id'] ??
    req?.headers?.['x-reseller-id'] ??
    req?.query?.userId;
  if (typeof candidate === 'string' && /^guest_[A-Za-z0-9_-]{4,64}$/.test(candidate.trim())) {
    return candidate.trim();
  }
  return 'guest_customer';
}

/**
 * Ensure a `Profile` row exists for either an authenticated caller (strictly via `ensureAuthenticatedProfile`)
 * or an unauthenticated guest session.
 * @param {object} prismaClient
 * @param {object} req
 * @param {string} userId
 * @returns {Promise<object|null>}
 */
export async function ensureActorProfile(prismaClient, req, userId) {
  if (!userId) return null;
  if (getAuthenticatedUserId(req)) {
    return ensureAuthenticatedProfile(prismaClient, userId, {
      email: req.user?.email,
      fullName: req.user?.fullName || 'Customer',
      phone: req.user?.phone,
      role: req.user?.role || 'CUSTOMER',
    });
  }
  try {
    return await prismaClient.profile.upsert({
      where: { id: userId },
      update: {},
      create: {
        id: userId,
        fullName: 'Customer',
        email: `${userId}@customer.meesho`,
        role: 'CUSTOMER',
      },
    });
  } catch (err) {
    if (err.code === 'P2002') {
      return await prismaClient.profile.findUnique({ where: { id: userId } });
    }
    throw err;
  }
}

export default {
  normalizeRole,
  coercePrismaUserRole,
  getEffectiveRoles,
  parsePrefixedHexId,
  assertConsumerPortalRole,
  getAuthenticatedUserId,
  getAuthenticatedUserRole,
  isAdminUser,
  requireAuthenticatedUser,
  assertHasRole,
  resolveTargetUserId,
  requireSelfOrAdmin,
  hasOperationalOrderAccess,
  assertOperationalOrderAccess,
  assertOrderAccess,
  assertResourceOwnership,
  ensureAuthenticatedProfile,
  resolveOptionalActorId,
  ensureActorProfile,
};
