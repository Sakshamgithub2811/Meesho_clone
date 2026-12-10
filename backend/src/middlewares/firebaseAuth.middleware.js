import prisma from '../config/prisma.js';
import {
  authenticateRequestToken,
  buildVerifiedFallbackUser,
  verifyAdminStaffGate,
  sendAuthError,
} from '../utils/tokenVerifier.util.js';

/**
 * Factory for Firebase / Logistics Authentication Middleware with injectable dependencies.
 * @param {{ authenticateRequest?: Function, prismaClient?: object, verifierOptions?: object }} [deps]
 */
export function createFirebaseAuthMiddleware(deps = {}) {
  const authenticateRequest = deps.authenticateRequest || authenticateRequestToken;
  const prismaClient = deps.prismaClient || prisma;

  /**
   * Strict Firebase / Server-Signed JWT Authentication Middleware
   * Validates Bearer token cryptographically and resolves user identity matching `Profile.id`
   */
  return async function verifyFirebaseAuthMiddleware(req, res, next) {
    try {
      const verified = await authenticateRequest(req, deps.verifierOptions);

      const profile = await prismaClient.profile.findUnique({
        where: { id: verified.uid },
        select: {
          id: true,
          email: true,
          fullName: true,
          phone: true,
          role: true,
          isActive: true,
          isDeleted: true,
        },
      });

      if (profile && (profile.isActive === false || profile.isDeleted === true)) {
        return res.status(403).json({
          success: false,
          error: 'Account Deactivated: Your account has been suspended by administrator.',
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

      // Least-privilege identity for verified accounts prior to DB profile creation (never default to ADMIN)
      req.user = profile
        ? { ...profile, uid: profile.id }
        : buildVerifiedFallbackUser(verified, {
            useCleanUid: false,
            emailDomain: 'firebase.meesho',
            defaultName: 'Logistics User',
          });

      req.firebaseUser = verified.claims;
      return next();
    } catch (error) {
      return sendAuthError(res, error, 'Unauthorized: Invalid Firebase ID Token');
    }
  };
}

export const verifyFirebaseAuth = createFirebaseAuthMiddleware();

/**
 * Role-Based Access Control Middleware for Logistics Operations
 */
export const authorizeLogisticsRole = (...allowedRoles) => {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ success: false, error: 'Unauthorized: User not authenticated' });
    }

    const userRole = (req.user.role || '').toUpperCase();
    const formattedAllowed = allowedRoles.map((r) => r.toUpperCase());

    // ADMIN has master super-user privilege
    if (userRole === 'ADMIN' || formattedAllowed.includes(userRole) || formattedAllowed.includes('ALL')) {
      return next();
    }

    return res.status(403).json({
      success: false,
      error: `Forbidden: Access restricted. Required roles: [${allowedRoles.join(', ')}]`,
      currentRole: userRole,
    });
  };
};
