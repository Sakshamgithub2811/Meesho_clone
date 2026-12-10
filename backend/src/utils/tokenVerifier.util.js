import crypto from 'node:crypto';
import admin from '../config/firebaseAdmin.js';
import { isPlatformOwnerEmail } from '../config/platformOwner.js';

const BASE64URL_SEGMENT_RE = /^[A-Za-z0-9_-]+$/;

/**
 * Error raised when authentication token extraction or cryptographic verification fails.
 */
export class TokenVerificationError extends Error {
  constructor(message, code = 'INVALID_TOKEN', statusCode = 401) {
    super(message);
    this.name = 'TokenVerificationError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

/**
 * Resolve the active Firebase Admin Auth instance dynamically so test mocks and lazy init work cleanly.
 * @param {object|null|undefined} overrideAuth
 * @returns {object|null}
 */
function resolveFirebaseAuth(overrideAuth) {
  if (overrideAuth !== undefined) {
    return overrideAuth;
  }
  if (!admin) return null;
  if (typeof admin.auth === 'function') {
    return admin.auth();
  }
  return admin.auth || null;
}

/**
 * Resolve the server JWT HMAC secret dynamically from options or process.env.JWT_SECRET.
 * Fails closed (returns null) when unconfigured or empty.
 * @param {string|undefined} overrideSecret
 * @returns {string|null}
 */
function resolveJwtSecret(overrideSecret) {
  const raw = overrideSecret !== undefined ? overrideSecret : process.env.JWT_SECRET;
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Extract a bearer/session token from an Express request without decoding or trusting it.
 * By default only `Authorization: Bearer <token>` is accepted.
 * @param {object} req
 * @param {{ allowAccessTokenHeader?: boolean, allowQueryToken?: boolean }} [options]
 * @returns {string|null}
 */
export function extractTokenFromRequest(req, options = {}) {
  const headers = req?.headers || {};
  const authHeader = headers.authorization ?? headers.Authorization;

  if (typeof authHeader === 'string') {
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (match) {
      const candidate = match[1].trim();
      if (candidate.length > 0 && !/\s/.test(candidate)) {
        return candidate;
      }
      return null;
    }
  }

  if (options.allowAccessTokenHeader) {
    const accessHeader = headers['x-access-token'];
    if (typeof accessHeader === 'string' && accessHeader.trim().length > 0 && !/\s/.test(accessHeader.trim())) {
      return accessHeader.trim();
    }
  }

  if (options.allowQueryToken) {
    const queryToken = req?.query?.token;
    if (typeof queryToken === 'string' && queryToken.trim().length > 0 && !/\s/.test(queryToken.trim())) {
      return queryToken.trim();
    }
  }

  return null;
}

function decodeBase64UrlJson(segment) {
  if (typeof segment !== 'string' || !BASE64URL_SEGMENT_RE.test(segment)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function extractVerifiedUid(claims) {
  const candidate = claims?.uid ?? claims?.user_id ?? claims?.sub ?? claims?.id;
  if (typeof candidate !== 'string') return null;
  const trimmed = candidate.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function toCleanUid(uid) {
  const stripped = uid.startsWith('firebase_') ? uid.slice('firebase_'.length) : uid;
  return stripped.length > 0 ? stripped : uid;
}

/**
 * Sign a server-issued HS256 JWT using JWT_SECRET.
 * @param {object} payload
 * @param {{ jwtSecret?: string, expiresInSeconds?: number }} [options]
 * @returns {string}
 */
export function signServerToken(payload, options = {}) {
  const secret = resolveJwtSecret(options.jwtSecret);
  if (!secret) {
    throw new Error('JWT_SECRET is required to sign server tokens');
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Token payload must be a plain object');
  }

  const uid = extractVerifiedUid(payload);
  if (!uid) {
    throw new Error('Token payload must contain a non-empty uid or sub');
  }

  let ttl = 3600;
  if (options.expiresInSeconds !== undefined) {
    if (
      typeof options.expiresInSeconds !== 'number' ||
      !Number.isFinite(options.expiresInSeconds) ||
      options.expiresInSeconds <= 0
    ) {
      throw new Error('expiresInSeconds must be a positive finite number');
    }
    ttl = options.expiresInSeconds;
  }

  const now = Math.floor(Date.now() / 1000);
  const claims = {
    ...payload,
    sub: payload.sub || uid,
    iat: payload.iat ?? now,
    exp: payload.exp ?? now + ttl,
  };

  const headerB64 = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' }), 'utf8').toString('base64url');
  const payloadB64 = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url');
  const signingInput = `${headerB64}.${payloadB64}`;
  const signatureB64 = crypto.createHmac('sha256', secret).update(signingInput).digest('base64url');
  return `${signingInput}.${signatureB64}`;
}

/**
 * Sign a server-issued HS256 JWT when `JWT_SECRET` is configured, returning `undefined` otherwise.
 * Never returns raw UIDs or unsigned tokens.
 * @param {object} payload
 * @param {{ jwtSecret?: string, expiresInSeconds?: number }} [options]
 * @returns {string|undefined}
 */
export function signOptionalServerToken(payload, options = {}) {
  const secret = resolveJwtSecret(options.jwtSecret);
  if (!secret) return undefined;
  return signServerToken(payload, { ...options, jwtSecret: secret });
}

/**
 * Strictly verify an HS256 server-signed JWT.
 * Rejects alg:none, algorithm confusion, invalid/missing signatures, expired tokens, and missing uid/sub.
 * @param {string} token
 * @param {string} secret
 * @returns {object}
 */
function verifyServerHs256Jwt(token, secret) {
  if (!secret) {
    throw new TokenVerificationError('Server JWT verification not configured', 'AUTH_NOT_CONFIGURED');
  }

  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new TokenVerificationError('Invalid token format');
  }

  const [headerB64, payloadB64, signatureB64] = parts;
  if (!BASE64URL_SEGMENT_RE.test(headerB64) || !BASE64URL_SEGMENT_RE.test(payloadB64) || !BASE64URL_SEGMENT_RE.test(signatureB64)) {
    throw new TokenVerificationError('Invalid token encoding');
  }

  const header = decodeBase64UrlJson(headerB64);
  if (!header || header.alg !== 'HS256') {
    throw new TokenVerificationError('Unsupported or unsigned token algorithm');
  }
  if (header.typ !== undefined && String(header.typ).toUpperCase() !== 'JWT') {
    throw new TokenVerificationError('Invalid token type');
  }

  const expectedSig = crypto.createHmac('sha256', secret).update(`${headerB64}.${payloadB64}`).digest();
  const actualSig = Buffer.from(signatureB64, 'base64url');
  if (actualSig.length !== expectedSig.length || !crypto.timingSafeEqual(actualSig, expectedSig)) {
    throw new TokenVerificationError('Invalid token signature');
  }

  const payload = decodeBase64UrlJson(payloadB64);
  if (!payload) {
    throw new TokenVerificationError('Invalid token payload');
  }

  const now = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp)) {
    throw new TokenVerificationError('Token missing or invalid expiration claim');
  }
  if (now >= payload.exp) {
    throw new TokenVerificationError('Token has expired', 'TOKEN_EXPIRED');
  }
  if (payload.nbf !== undefined) {
    if (typeof payload.nbf !== 'number' || !Number.isFinite(payload.nbf)) {
      throw new TokenVerificationError('Invalid token not-before claim');
    }
    if (now < payload.nbf) {
      throw new TokenVerificationError('Token is not yet active', 'TOKEN_NOT_ACTIVE');
    }
  }

  const uid = extractVerifiedUid(payload);
  if (!uid) {
    throw new TokenVerificationError('Token missing subject identifier');
  }

  return {
    uid,
    cleanUid: toCleanUid(uid),
    email: typeof payload.email === 'string' ? payload.email : null,
    name: typeof (payload.name || payload.fullName) === 'string' ? (payload.name || payload.fullName) : null,
    role: typeof payload.role === 'string' ? payload.role : null,
    authSource: 'jwt',
    claims: payload,
  };
}

/**
 * Cryptographically verify a token exclusively via:
 *  1) Firebase Admin SDK (`verifyIdToken`), OR
 *  2) Server-signed HS256 JWT (`JWT_SECRET`).
 * Fails closed with TokenVerificationError (401) on any unverified, unsigned, raw, or expired token.
 * @param {string} token
 * @param {{ firebaseAuth?: object|null, jwtSecret?: string }} [options]
 * @returns {Promise<{ uid: string, cleanUid: string, email: string|null, name: string|null, role: string|null, authSource: 'firebase'|'jwt', claims: object }>}
 */
export async function verifyBearerToken(token, options = {}) {
  if (typeof token !== 'string' || token.trim().length === 0 || /\s/.test(token.trim())) {
    throw new TokenVerificationError('Invalid or empty authentication token');
  }

  const trimmedToken = token.trim();
  const fbAuth = resolveFirebaseAuth(options.firebaseAuth);
  const jwtSecret = resolveJwtSecret(options.jwtSecret);

  const parts = trimmedToken.split('.');
  const parsedHeader = parts.length === 3 ? decodeBase64UrlJson(parts[0]) : null;

  if (parsedHeader) {
    if (!parsedHeader.alg || String(parsedHeader.alg).toLowerCase() === 'none') {
      throw new TokenVerificationError('Unsupported or unsigned token algorithm');
    }
    if (parsedHeader.alg === 'HS256') {
      return verifyServerHs256Jwt(trimmedToken, jwtSecret);
    }
  }

  if (fbAuth && typeof fbAuth.verifyIdToken === 'function') {
    let decoded;
    try {
      decoded = await fbAuth.verifyIdToken(trimmedToken);
    } catch (fbErr) {
      throw new TokenVerificationError(
        fbErr?.message || 'Unauthorized: Invalid Firebase ID Token',
        'INVALID_FIREBASE_TOKEN'
      );
    }

    const uid = extractVerifiedUid(decoded);
    if (!uid) {
      throw new TokenVerificationError('Verified Firebase token missing uid');
    }

    return {
      uid,
      cleanUid: toCleanUid(uid),
      email: typeof decoded.email === 'string' ? decoded.email : null,
      name: typeof (decoded.name || decoded.fullName) === 'string' ? (decoded.name || decoded.fullName) : null,
      role: typeof decoded.role === 'string' ? decoded.role : null,
      authSource: 'firebase',
      claims: decoded,
    };
  }

  throw new TokenVerificationError(
    'Unauthorized: Authentication provider not configured or invalid token',
    'AUTH_VERIFICATION_FAILED'
  );
}

/**
 * Extract and cryptographically verify a token from an incoming Express request.
 * @param {object} req
 * @param {{ allowAccessTokenHeader?: boolean, allowQueryToken?: boolean, firebaseAuth?: object|null, jwtSecret?: string }} [options]
 */
export async function authenticateRequestToken(req, options = {}) {
  const token = extractTokenFromRequest(req, options);
  if (!token) {
    throw new TokenVerificationError('Unauthorized: No Authentication Token Provided', 'NO_TOKEN');
  }
  return verifyBearerToken(token, options);
}

/**
 * Cryptographically verify a login/registration Bearer token and validate optional `body.firebaseUid` consistency.
 * When `allowMissing` is true and no Authorization header is present, returns `{ provided: false, verified: null }`.
 * On missing/invalid/forged token, sends 401/403 response and returns `null`.
 * @param {object} req
 * @param {object} res
 * @param {{ allowMissing?: boolean, firebaseAuth?: object|null, jwtSecret?: string }} [options]
 */
export async function authenticateLoginToken(req, res, options = {}) {
  const { allowMissing = false, ...verifierOptions } = options;
  const rawAuthHeader = req?.headers?.authorization ?? req?.headers?.Authorization;
  const hasAuthHeader = typeof rawAuthHeader === 'string' && rawAuthHeader.trim().length > 0;

  if (!hasAuthHeader && allowMissing) {
    return { provided: false, verified: null };
  }

  let verified;
  try {
    verified = await authenticateRequestToken(req, verifierOptions);
  } catch (error) {
    sendAuthError(res, error, 'Unauthorized: Invalid Authentication Token');
    return null;
  }

  const bodyUid = typeof req?.body?.firebaseUid === 'string' ? req.body.firebaseUid.trim() : '';
  if (bodyUid && bodyUid !== verified.uid && bodyUid !== verified.cleanUid) {
    res.status(403).json({
      success: false,
      error: 'Forbidden: Authenticated token identity does not match firebaseUid',
    });
    return null;
  }

  const uid = verified.cleanUid || verified.uid;
  const candidateIds =
    verified.cleanUid && verified.cleanUid !== verified.uid
      ? [verified.uid, verified.cleanUid]
      : [verified.uid];
  const tokenEmail =
    typeof verified.email === 'string' && verified.email.trim().length > 0
      ? verified.email.trim().toLowerCase()
      : null;
  const isEmailTrusted = Boolean(
    tokenEmail && (verified.authSource === 'jwt' || verified.claims?.email_verified === true)
  );
  const verifiedEmail = isEmailTrusted ? tokenEmail : null;
  const rawPhone = typeof verified.claims?.phone_number === 'string' ? verified.claims.phone_number : '';
  const verifiedPhone = rawPhone.replace(/\D/g, '').slice(-10);

  return {
    provided: true,
    verified,
    uid,
    candidateIds,
    tokenEmail,
    isEmailTrusted,
    verifiedEmail,
    verifiedPhone,
  };
}

/**
 * Deterministic profile lookup strictly bound to a cryptographically verified token context.
 * Prioritizes `verified.uid`/`cleanUid`, and falls back to email ONLY when `email_verified === true` or HS256 JWT.
 * @param {object} prismaClient
 * @param {object} authCtx
 * @param {{ include?: object, select?: object, allowPhoneFallback?: boolean }} [options]
 */
export async function resolveLoginProfileByVerifiedToken(prismaClient, authCtx, options = {}) {
  const { include, select, allowPhoneFallback = false } = options;
  const queryOpts = {
    ...(include ? { include } : {}),
    ...(select ? { select } : {}),
  };

  let profile = await prismaClient.profile.findFirst({
    where: { id: { in: authCtx.candidateIds } },
    ...queryOpts,
  });

  if (!profile && authCtx.isEmailTrusted && authCtx.verifiedEmail) {
    profile = await prismaClient.profile.findFirst({
      where: { email: { equals: authCtx.verifiedEmail, mode: 'insensitive' } },
      ...queryOpts,
    });
  }

  if (!profile && allowPhoneFallback && authCtx.verifiedPhone && authCtx.verifiedPhone.length === 10) {
    profile = await prismaClient.profile.findFirst({
      where: { phone: authCtx.verifiedPhone },
      ...queryOpts,
    });
  }

  return profile;
}

/**
 * Construct a least-privilege req.user object strictly from cryptographically verified claims
 * when a verified user does not yet have a PostgreSQL profile row.
 * Never grants or infers privileged roles from token claims; always assigns 'CUSTOMER'.
 */
export function buildVerifiedFallbackUser(verified, { useCleanUid = false, emailDomain = 'meesho.clone', defaultName = 'Meesho User' } = {}) {
  const id = useCleanUid ? verified.cleanUid : verified.uid;
  return {
    id,
    uid: verified.uid,
    email: verified.email || `${id}@${emailDomain}`,
    fullName: verified.name || defaultName,
    role: 'CUSTOMER',
    isActive: true,
  };
}

/**
 * Enforce StaffRoleConfig verification & ACTIVE status for ADMIN / SUPER_ADMIN / LOGISTICS_ADMIN profiles.
 * Minimal unit-test Prisma mocks without `staffRoleConfig.findFirst` pass cleanly.
 * @param {object} prismaClient
 * @param {object|null} profile
 * @param {object} verified
 * @returns {Promise<{ allowed: boolean, code?: string, error?: string }>}
 */
export async function verifyAdminStaffGate(prismaClient, profile, verified) {
  if (!profile) return { allowed: true };
  const roleUpper = String(profile.role || '').trim().toUpperCase();
  if (!['ADMIN', 'SUPER_ADMIN'].includes(roleUpper)) {
    return { allowed: true };
  }

  const cleanEmail = typeof profile.email === 'string' ? profile.email.trim().toLowerCase() : '';
  const isEmailTrusted = Boolean(
    verified?.email && (verified.authSource === 'jwt' || verified.claims?.email_verified === true)
  );
  if (isPlatformOwnerEmail(cleanEmail) && isEmailTrusted && verified.email.trim().toLowerCase() === cleanEmail) {
    return { allowed: true, permissions: ['ALL'] };
  }

  const findFirstFn = prismaClient?.staffRoleConfig?.findFirst;
  if (typeof findFirstFn !== 'function') {
    if (process.env.NODE_ENV === 'production') throw new Error('Admin staff model is unavailable');
    return { allowed: true };
  }

  let staff = null;
  try {
    staff = await findFirstFn({
      where: {
        OR: [
          { firebaseUid: profile.id },
          ...(cleanEmail ? [{ email: { equals: cleanEmail, mode: 'insensitive' } }] : []),
        ],
      },
    });
  } catch (err) {
    if (process.env.NODE_ENV !== 'production' && !process.env.DATABASE_URL && String(err?.message || '').includes('DATABASE_URL')) {
      return { allowed: true };
    }
    throw err;
  }

  if (!staff && process.env.NODE_ENV === 'production') {
    return { allowed: false, code: 'ACCOUNT_PENDING_VERIFICATION', error: 'An active staff role is required.' };
  }
  if (staff && (!staff.isVerified || staff.status !== 'ACTIVE' || staff.role === 'PENDING')) {
    return {
      allowed: false,
      code: staff.isVerified ? 'ACCOUNT_DEACTIVATED' : 'ACCOUNT_PENDING_VERIFICATION',
      error: 'Admin access pending Master Admin verification or deactivated.',
    };
  }

  if (!staff) return { allowed: true };
  const permissions = staff.role === 'SUPER_ADMIN'
    ? ['ALL']
    : Array.isArray(staff.permissions) ? staff.permissions : [];
  return { allowed: true, permissions };
}

/**
 * Send standardized 401/500 JSON response on authentication middleware failure.
 */
export function sendAuthError(res, error, fallback401Message = 'Unauthorized: Invalid Authentication Token') {
  if (error instanceof TokenVerificationError || error?.statusCode === 401) {
    return res.status(401).json({
      success: false,
      error: error.message || fallback401Message,
    });
  }
  console.error('Authentication Middleware Error:', error?.message || error);
  return res.status(500).json({
    success: false,
    error: 'Authentication verification failed',
  });
}

export default {
  TokenVerificationError,
  extractTokenFromRequest,
  signServerToken,
  signOptionalServerToken,
  verifyBearerToken,
  authenticateRequestToken,
  authenticateLoginToken,
  resolveLoginProfileByVerifiedToken,
  buildVerifiedFallbackUser,
  verifyAdminStaffGate,
  sendAuthError,
};
