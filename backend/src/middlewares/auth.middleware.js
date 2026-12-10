import prisma from '../config/prisma.js';
import {
  authenticateRequestToken,
  buildVerifiedFallbackUser,
  sendAuthError,
} from '../utils/tokenVerifier.util.js';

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

      const profile = await prismaClient.profile.findFirst({
        where: {
          OR: [
            { id: verified.uid },
            { id: verified.cleanUid },
            ...(verified.email ? [{ email: verified.email.toLowerCase() }] : []),
          ],
        },
        select: {
          id: true,
          email: true,
          fullName: true,
          phone: true,
          avatarUrl: true,
          role: true,
          isActive: true,
          isDeleted: true,
        },
      });

      if (profile && (profile.isActive === false || profile.isDeleted === true)) {
        return res.status(403).json({
          success: false,
          error: 'Your account has been deactivated by administrator. Please contact customer support.',
          code: 'ACCOUNT_DEACTIVATED',
        });
      }

      req.user = profile
        ? { ...profile, uid: profile.id }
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

    const userRole = (req.user.role || '').toUpperCase();
    const formattedAllowed = allowedRoles.map((r) => r.toUpperCase());

    // Allow RESELLER if looking for AFFILIATE, or vice-versa
    const effectiveRoles = [userRole];
    if (userRole === 'RESELLER') effectiveRoles.push('AFFILIATE');
    if (userRole === 'AFFILIATE') effectiveRoles.push('RESELLER');
    if (userRole === 'ADMIN') effectiveRoles.push('CUSTOMER', 'RESELLER', 'AFFILIATE', 'SUPPLIER');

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

// Aliases for compatibility across existing routes
export const authenticateToken = verifyAuth;
export const authorizeRoles = authorizeRole;

export default {
  verifyAuth,
  authorizeRole,
  authenticateToken,
  authorizeRoles,
  createAuthMiddleware,
};
