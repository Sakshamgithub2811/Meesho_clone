import prisma from '../config/prisma.js';
import { authenticateRequestToken, sendAuthError } from '../utils/tokenVerifier.util.js';

const SUPPLIER_PROFILE_SELECT = {
  id: true,
  email: true,
  fullName: true,
  storeName: true,
  phone: true,
  role: true,
  tier: true,
  tierLabel: true,
  rating: true,
  followers: true,
  experienceYears: true,
  bankDetails: true,
  gstin: true,
  pan: true,
  supplierRole: true,
  permissions: true,
  station: true,
  parentSupplierId: true,
  approvalStatus: true,
  rejectionReason: true,
  isActive: true,
  isDeleted: true,
};

async function evaluateSupplierApproval(profile, prismaClient) {
  let effectiveOwner = profile;
  if (profile.parentSupplierId) {
    effectiveOwner = await prismaClient.profile.findUnique({
      where: { id: profile.parentSupplierId },
      select: {
        id: true,
        approvalStatus: true,
        rejectionReason: true,
        isActive: true,
        isDeleted: true,
      },
    });
    if (!effectiveOwner || effectiveOwner.isDeleted) {
      return {
        status: 403,
        body: { success: false, error: 'Store Owner account is no longer active.' },
      };
    }
  }

  const ownerApproval = (effectiveOwner.approvalStatus || 'APPROVED').toUpperCase();
  if (ownerApproval === 'PENDING') {
    return {
      status: 403,
      body: {
        success: false,
        approvalStatus: 'PENDING',
        error: 'Account Pending Verification: Your store registration is awaiting Supplier Super Admin approval.',
      },
    };
  }
  if (ownerApproval === 'REJECTED') {
    return {
      status: 403,
      body: {
        success: false,
        approvalStatus: 'REJECTED',
        rejectionReason: effectiveOwner.rejectionReason || null,
        error: 'Registration Rejected: Please contact Supplier Onboarding Support.',
      },
    };
  }
  if (profile.parentSupplierId && effectiveOwner.isActive === false) {
    return {
      status: 403,
      body: {
        success: false,
        isSuspended: true,
        error: 'Store Suspended: Your parent Store Owner account has been suspended.',
      },
    };
  }

  return null;
}

/**
 * Factory for Strict Supplier Authentication Middleware with injectable dependencies.
 * @param {{ authenticateRequest?: Function, prismaClient?: object, verifierOptions?: object, allowQueryImpersonation?: boolean, requireGetMethod?: boolean }} [deps]
 */
export function createSupplierAuthMiddleware(deps = {}) {
  const authenticateRequest = deps.authenticateRequest || authenticateRequestToken;
  const prismaClient = deps.prismaClient || prisma;
  const allowQueryImpersonation = Boolean(deps.allowQueryImpersonation);
  const requireGetMethod = Boolean(deps.requireGetMethod);

  /**
   * Strict Supplier Authentication Middleware
   * 100% Cryptographic Verification & Database Persistence - Zero Mock/Raw-UID Fallbacks
   */
  return async function verifySupplierMiddleware(req, res, next) {
    try {
      if (requireGetMethod && String(req.method || '').toUpperCase() !== 'GET') {
        return res.status(401).json({
          success: false,
          error: 'Unauthorized: Query-token SSE authentication is restricted to GET requests',
        });
      }

      const verified = await authenticateRequest(req, {
        allowAccessTokenHeader: true,
        allowQueryToken: false,
        ...(deps.verifierOptions || {}),
      });

      const profile = await prismaClient.profile.findUnique({
        where: { id: verified.uid },
        select: SUPPLIER_PROFILE_SELECT,
      });

      if (!profile) {
        return res.status(404).json({
          success: false,
          error: 'Unauthorized: Supplier account does not exist in database. Please register first.',
        });
      }

      profile.approvalStatus = profile.approvalStatus || 'APPROVED';
      profile.rejectionReason = profile.rejectionReason || null;

      // Strict Supplier-Panel Isolation: Website Admin Panel ADMIN role is NOT permitted here
      if (profile.role !== 'SUPPLIER') {
        return res.status(403).json({
          success: false,
          error: 'Access denied: Profile is not registered as a supplier',
        });
      }

      const supplierSubRole = (profile.supplierRole || 'OWNER').toUpperCase();
      const isSupplierSuperAdmin = supplierSubRole === 'SUPPLIER_SUPER_ADMIN';

      if (!isSupplierSuperAdmin) {
        const gateFailure = await evaluateSupplierApproval(profile, prismaClient);
        if (gateFailure) {
          return res.status(gateFailure.status).json(gateFailure.body);
        }
      }

      if (profile.isDeleted === true || profile.isActive === false) {
        return res.status(403).json({
          success: false,
          error: 'Account Suspended: Your account has been deactivated. Please contact your administrator.',
          isSuspended: true,
        });
      }

      // Store-Scoped Switching for SUPPLIER_SUPER_ADMIN
      let scopedSupplierId = profile.parentSupplierId || profile.id;
      let impersonatedStore = null;
      const isGetRequest = String(req.method || '').toUpperCase() === 'GET';
      const requestedImpersonateId =
        req.headers['x-impersonate-supplier-id'] ||
        (allowQueryImpersonation && isGetRequest ? req.query?.supplierId : null) ||
        null;

      if (isSupplierSuperAdmin && requestedImpersonateId && String(requestedImpersonateId).trim()) {
        const targetId = String(requestedImpersonateId).trim();
        const targetStore = await prismaClient.profile.findFirst({
          where: {
            id: targetId,
            role: 'SUPPLIER',
            parentSupplierId: null,
            isDeleted: false,
          },
          select: {
            id: true,
            fullName: true,
            storeName: true,
            email: true,
            supplierRole: true,
            isActive: true,
          },
        });

        if (!targetStore || (targetStore.supplierRole || '').toUpperCase() === 'SUPPLIER_SUPER_ADMIN') {
          return res.status(404).json({
            success: false,
            error: 'Target supplier store not found for Super Admin context switch.',
          });
        }

        scopedSupplierId = targetStore.id;
        impersonatedStore = targetStore;
      }

      const verifiedProfile = { ...profile, uid: profile.id };
      req.user = verifiedProfile;
      req.supplier = verifiedProfile;
      req.isSupplierSuperAdmin = isSupplierSuperAdmin;
      req.impersonatedStoreId = impersonatedStore ? impersonatedStore.id : null;
      req.impersonatedStore = impersonatedStore;
      req.staffProfile = profile.parentSupplierId ? verifiedProfile : null;
      req.staffId = profile.parentSupplierId ? profile.id : null;
      req.storeOwnerId = scopedSupplierId;
      // Multi-tenant Store Scoping: All catalog, order, and financial queries scope to the Store Owner (or impersonated Store)
      req.supplierId = scopedSupplierId;
      return next();
    } catch (error) {
      return sendAuthError(res, error, 'Unauthorized: Invalid authentication token');
    }
  };
}

export const verifySupplier = createSupplierAuthMiddleware();

/**
 * Dedicated SSE authentication middleware for GET /api/supplier/orders/live-stream.
 * EventSource cannot set custom headers, so query-token and query-supplierId impersonation
 * are permitted strictly on GET requests for this stream endpoint.
 */
export const verifySupplierSse = createSupplierAuthMiddleware({
  verifierOptions: { allowQueryToken: true },
  allowQueryImpersonation: true,
  requireGetMethod: true,
});

/**
 * Strict Guard for Singleton SUPPLIER_SUPER_ADMIN Governance Endpoints
 */
export const requireSupplierSuperAdmin = (req, res, next) => {
  const user = req.user || req.supplier;
  if (!user) {
    return res.status(401).json({
      success: false,
      error: 'Unauthorized: Authentication required',
    });
  }

  const isSuperAdmin =
    user.role === 'SUPPLIER' &&
    (user.supplierRole || '').toUpperCase() === 'SUPPLIER_SUPER_ADMIN';

  if (!isSuperAdmin) {
    return res.status(403).json({
      success: false,
      error: 'Access Denied: Only the Supplier Super Admin can access this resource.',
    });
  }

  return next();
};

/**
 * Strict Route-Level RBAC Permission Guard Middleware
 * Verifies that the authenticated supplier/staff has the required permission in PostgreSQL.
 * - SUPPLIER_SUPER_ADMIN & OWNER: Full unrestricted access to all modules.
 * - Staff members: Must have the specific permission in their `permissions` JSONB array.
 * Zero mock fallbacks, 100% database backed.
 */
export const requireSupplierPermission = (requiredPermission) => {
  return (req, res, next) => {
    const user = req.user || req.supplier;
    if (!user) {
      return res.status(401).json({
        success: false,
        error: 'Unauthorized: Authentication required',
      });
    }

    // 1. Supplier Super Admin or Store Owner has unrestricted access to all 12 modules
    const supplierSubRole = (user.supplierRole || 'OWNER').toUpperCase();

    if (
      req.isSupplierSuperAdmin ||
      supplierSubRole === 'SUPPLIER_SUPER_ADMIN' ||
      supplierSubRole === 'OWNER'
    ) {
      return next();
    }

    // 2. Parse permissions from JSON/Array
    let permissions = user.permissions;
    if (typeof permissions === 'string') {
      try {
        permissions = JSON.parse(permissions);
      } catch (_) {
        permissions = [];
      }
    }

    if (!Array.isArray(permissions)) {
      permissions = [];
    }

    // 3. Check if required permission is active
    if (permissions.includes(requiredPermission)) {
      return next();
    }

    // 4. Otherwise reject with 403 Forbidden
    return res.status(403).json({
      success: false,
      error: `Access Denied: You do not have permission to access the "${requiredPermission}" module.`,
      requiredPermission,
      currentRole: supplierSubRole,
    });
  };
};
