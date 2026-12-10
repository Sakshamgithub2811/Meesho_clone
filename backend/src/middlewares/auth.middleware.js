import prisma from '../config/prisma.js';
import {
  authenticateRequestToken,
  buildVerifiedFallbackUser,
  verifyAdminStaffGate,
  sendAuthError,
} from '../utils/tokenVerifier.util.js';
import { normalizeRole, getEffectiveRoles } from './ownership.middleware.js';

const AUTH_PROFILE_SELECT = {
  id: true,
  email: true,
  fullName: true,
  phone: true,
  avatarUrl: true,
  role: true,
  storeName: true,
  supplierRole: true,
  parentSupplierId: true,
  approvalStatus: true,
  isActive: true,
  isDeleted: true,
};

/**
 * Factory for authentication middleware with injectable dependencies for offline testing.
 * @param {{ authenticateRequest?: Function, prismaClient?: object, verifierOptions?: object }} [deps]
 */
export function createAuthMiddleware(deps = {}) {
  const authenticateRequest = deps.authenticateRequest || authenticateRequestToken;
  const prismaClient = deps.prismaClient || prisma;

  /**
   * Firebase & Server-Signed JWT Authentication Middleware.
   * Verifies token cryptographically via tokenVerifier.util.js and loads user profile from PostgreSQL.
   */
  return async function verifyAuthMiddleware(req, res, next) {
    try {
      const verified = await authenticateRequest(req, deps.verifierOptions);

      const candidateIds =
        verified.cleanUid && verified.cleanUid !== verified.uid
          ? [verified.uid, verified.cleanUid]
          : [verified.uid];

      let profile = await prismaClient.profile.findFirst({
        where: { id: { in: candidateIds } },
        select: AUTH_PROFILE_SELECT,
      });

      // Fallback to email lookup ONLY when email is verified (server-signed JWT or email_verified Firebase token)
      const isEmailTrusted = Boolean(
        verified.email &&
          (verified.authSource === 'jwt' || verified.claims?.email_verified === true)
      );

      if (!profile && isEmailTrusted) {
        profile = await prismaClient.profile.findFirst({
          where: {
            email: { equals: verified.email.trim(), mode: 'insensitive' },
          },
          select: AUTH_PROFILE_SELECT,
        });
      }

      if (profile && (profile.isActive === false || profile.isDeleted === true)) {
        return res.status(403).json({
          success: false,
          error: 'Your account has been deactivated by administrator. Please contact customer support.',
          code: 'ACCOUNT_DEACTIVATED',
        });
      }

      const staffGate = await verifyAdminStaffGate(prismaClient, profile, verified);
      if (!staffGate.allowed) {
        return res.status(403).json({
          success: false,
          error: staffGate.error,
          code: staffGate.code,
        });
      }

      req.adminPermissions = staffGate.permissions;

      let parentSupplier = undefined;
      if (profile && normalizeRole(profile.role) === 'SUPPLIER' && profile.parentSupplierId) {
        parentSupplier = await prismaClient.profile.findFirst({
          where: { id: profile.parentSupplierId },
          select: {
            id: true,
            isActive: true,
            isDeleted: true,
            approvalStatus: true,
          },
        });
      }

      req.user = profile
        ? {
            ...profile,
            uid: profile.id,
            ...(parentSupplier !== undefined ? { parentSupplier: parentSupplier || null } : {}),
          }
        : buildVerifiedFallbackUser(verified, {
            useCleanUid: true,
            emailDomain: 'meesho.clone',
            defaultName: 'Meesho User',
          });

      return next();
    } catch (error) {
      return sendAuthError(res, error, 'Unauthorized: Invalid Authentication Token');
    }
  };
}

export const verifyAuth = createAuthMiddleware();

/**
 * Optional Authentication Middleware for guest-capable endpoints (cart, addresses).
 * - When an Authorization header is present, strictly verifies the token via `verifyAuth` (401 on invalid/forged).
 * - When NO Authorization header is present, continues as unauthenticated guest (`req.user` remains undefined).
 */
export function createOptionalAuthMiddleware(deps = {}) {
  const verifyMiddleware = createAuthMiddleware(deps);
  return async function attachOptionalAuthMiddleware(req, res, next) {
    const rawAuthHeader = req?.headers?.authorization ?? req?.headers?.Authorization;
    const hasAuthHeader = typeof rawAuthHeader === 'string' && rawAuthHeader.trim().length > 0;
    if (!hasAuthHeader) {
      return next();
    }
    return verifyMiddleware(req, res, next);
  };
}

export const attachOptionalAuth = createOptionalAuthMiddleware();

/**
 * Role-Based Access Control (RBAC) Middleware
 * Checks if authenticated user has required role
 */
export const authorizeRole = (...allowedRoles) => {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({
        success: false,
        error: 'Unauthorized: User not authenticated',
      });
    }

    const userRole = normalizeRole(req.user.role);
    const formattedAllowed = allowedRoles.map((r) => normalizeRole(r));
    const effectiveRoles = getEffectiveRoles(userRole);

    const hasPermission = effectiveRoles.some((r) => formattedAllowed.includes(r));

    if (!hasPermission) {
      return res.status(403).json({
        success: false,
        error: `Forbidden: Access restricted. Required roles: [${allowedRoles.join(', ')}]`,
        currentRole: userRole,
      });
    }
    return next();
  };
};

export function authorizeAdminPermission(...requiredPermissions) {
  return (req, res, next) => {
    const permissions = req.adminPermissions;
    if (permissions?.includes('ALL') || requiredPermissions.some((permission) => permissions?.includes(permission)) ||
        (!permissions && process.env.NODE_ENV !== 'production' && getEffectiveRoles(req.user?.role).includes('ADMIN'))) {
      return next();
    }
    return res.status(403).json({ success: false, error: 'The current staff role does not allow this action' });
  };
}

// Aliases for compatibility across existing routes
export const authenticateToken = verifyAuth;
export const authorizeRoles = authorizeRole;

export default {
  verifyAuth,
  attachOptionalAuth,
  authorizeRole,
  authenticateToken,
  authorizeRoles,
  createAuthMiddleware,
  createOptionalAuthMiddleware,
};
