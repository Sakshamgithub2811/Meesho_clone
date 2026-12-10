// frontend/src/utils/routeAccess.js
// Pure, framework-agnostic route access decision engine for ProtectedRoute.

const SUPPLIER_SUB_ROLES = new Set([
  'SUPPLIER_SUPER_ADMIN',
  'OWNER',
  'CATALOG_STAFF',
  'ORDER_STAFF',
  'FINANCE_STAFF',
  'DISPATCH_STAFF',
  'CATALOG_EXECUTIVE',
  'FINANCE_ACCOUNTS',
  'SUPPLIER_OWNER',
  'SUPPLIER_STAFF',
  'CUSTOM',
]);

const LOGISTICS_MANAGER_ROLES = new Set([
  'LOGISTICS_MANAGER',
  'LOGISTICS_ADMIN',
  'WAREHOUSE_MANAGER',
]);

const RIDER_ROLES = new Set(['DRIVER', 'RIDER']);

const ROLE_TO_ALLOWED_MAP = {
  dropshipper: ['DROPSHIPPER'],
  supplier: ['SUPPLIER', ...SUPPLIER_SUB_ROLES],
  admin: ['ADMIN', 'SUPER_ADMIN'],
  logistics: ['ADMIN', 'SUPER_ADMIN', ...LOGISTICS_MANAGER_ROLES],
  rider: ['DRIVER', 'RIDER', 'ADMIN', 'SUPER_ADMIN', ...LOGISTICS_MANAGER_ROLES],
  driver: ['DRIVER', 'RIDER', 'ADMIN', 'SUPER_ADMIN', ...LOGISTICS_MANAGER_ROLES],
  reseller: ['RESELLER', 'AFFILIATE'],
  affiliate: ['AFFILIATE', 'RESELLER', 'CUSTOMER'],
  customer: ['CUSTOMER', 'RESELLER', 'AFFILIATE'],
  any: null,
};

function safeJsonParse(raw) {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function normalizeToken(val) {
  if (typeof val !== 'string') return '';
  const trimmed = val.trim();
  if (!trimmed || trimmed === 'null' || trimmed === 'undefined') return '';
  return trimmed;
}

function normalizeRoleToken(val) {
  return typeof val === 'string' ? val.trim().toUpperCase() : '';
}

function getDefaultStorage(storage) {
  if (storage) return storage;
  if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
  return null;
}

function getDefaultSessionStore(sessionStore) {
  if (sessionStore) return sessionStore;
  if (typeof window !== 'undefined' && window.sessionStorage) return window.sessionStorage;
  return null;
}

function readFirstToken(storage, keys = []) {
  if (!storage) return '';
  for (const key of keys) {
    try {
      const tok = normalizeToken(storage.getItem(key));
      if (tok) return tok;
    } catch {
      // ignore storage read error
    }
  }
  return '';
}

/**
 * Expand a user's primary role and supplier sub-role into all equivalent RBAC roles
 * without granting cross-portal privileges (e.g., CUSTOMER never gains ADMIN or SUPPLIER).
 * @param {{ role?: string, supplierRole?: string } | null} user
 * @returns {Set<string>}
 */
export function expandUserRoles(user) {
  const effective = new Set();
  if (!user || typeof user !== 'object') return effective;

  const primaryRole = normalizeRoleToken(user.role);
  const subRole = normalizeRoleToken(user.supplierRole);

  if (!primaryRole && !subRole) {
    return effective;
  }

  if (primaryRole) effective.add(primaryRole);
  if (subRole) effective.add(subRole);

  // Admin equivalence
  if (effective.has('ADMIN') || effective.has('SUPER_ADMIN')) {
    effective.add('ADMIN');
    effective.add('SUPER_ADMIN');
  }

  // Reseller / Affiliate equivalence
  if (effective.has('RESELLER') || effective.has('AFFILIATE')) {
    effective.add('RESELLER');
    effective.add('AFFILIATE');
  }

  // Supplier & sub-role equivalence (never grants SUPPLIER_SUPER_ADMIN unless explicitly held)
  if (primaryRole === 'SUPPLIER' || SUPPLIER_SUB_ROLES.has(primaryRole) || SUPPLIER_SUB_ROLES.has(subRole)) {
    effective.add('SUPPLIER');
    if (effective.has('CATALOG_STAFF') || effective.has('CATALOG_EXECUTIVE')) {
      effective.add('CATALOG_STAFF');
      effective.add('CATALOG_EXECUTIVE');
    }
    if (effective.has('ORDER_STAFF') || effective.has('DISPATCH_STAFF')) {
      effective.add('ORDER_STAFF');
      effective.add('DISPATCH_STAFF');
    }
    if (effective.has('FINANCE_STAFF') || effective.has('FINANCE_ACCOUNTS')) {
      effective.add('FINANCE_STAFF');
      effective.add('FINANCE_ACCOUNTS');
    }
  }

  // Logistics Manager / Admin / Warehouse Manager equivalence
  if (LOGISTICS_MANAGER_ROLES.has(primaryRole)) {
    for (const r of LOGISTICS_MANAGER_ROLES) {
      effective.add(r);
    }
  }

  // Driver / Rider equivalence
  if (RIDER_ROLES.has(primaryRole)) {
    effective.add('DRIVER');
    effective.add('RIDER');
  }

  return effective;
}

function classifyUserPortal(user) {
  const roles = expandUserRoles(user);
  if (roles.has('DROPSHIPPER')) return 'dropshipper';
  if (roles.has('SUPPLIER')) return 'supplier';
  if (roles.has('DRIVER') || roles.has('RIDER')) return 'rider';
  if (
    roles.has('LOGISTICS_MANAGER') ||
    roles.has('LOGISTICS_ADMIN') ||
    roles.has('WAREHOUSE_MANAGER')
  ) {
    return 'logistics';
  }
  if (roles.has('ADMIN') || roles.has('SUPER_ADMIN')) return 'admin';
  if (roles.has('AFFILIATE')) return 'affiliate';
  if (roles.has('RESELLER')) return 'reseller';
  if (roles.has('CUSTOMER')) return 'customer';
  return 'unknown';
}

function doesFirebaseTokenMatchUser(userObj, asyncToken, firebaseUser) {
  const cleanAsyncToken = normalizeToken(asyncToken);
  if (!cleanAsyncToken) return '';
  if (!firebaseUser || (!firebaseUser.uid && !firebaseUser.email)) {
    return cleanAsyncToken;
  }
  const candidateIds = [
    userObj?.id,
    userObj?.uid,
    userObj?.firebaseUid,
    userObj?.dropshipperId,
  ]
    .filter(Boolean)
    .map((v) => String(v));
  if (firebaseUser.uid && candidateIds.includes(String(firebaseUser.uid))) {
    return cleanAsyncToken;
  }
  if (
    firebaseUser.email &&
    userObj?.email &&
    String(firebaseUser.email).trim().toLowerCase() === String(userObj.email).trim().toLowerCase()
  ) {
    return cleanAsyncToken;
  }
  return '';
}

function resolveTokenForPortal(portalKind, userObj, storage, asyncToken, firebaseUser) {
  const embeddedToken = normalizeToken(userObj?.token);
  const matchedAsyncToken = doesFirebaseTokenMatchUser(userObj, asyncToken, firebaseUser);

  switch (portalKind) {
    case 'dropshipper':
      return embeddedToken || readFirstToken(storage, ['dropshipperToken']) || matchedAsyncToken;
    case 'supplier':
      return (
        embeddedToken ||
        readFirstToken(storage, [
          'meesho_supplier_token',
          'supplierToken',
          'supplier_token',
          'mshoppy_supplier_token',
        ]) ||
        matchedAsyncToken
      );
    case 'admin':
      return (
        readFirstToken(storage, ['adminToken', 'meesho_admin_token', 'token', 'firebase_token']) ||
        embeddedToken ||
        matchedAsyncToken
      );
    case 'logistics':
      return (
        readFirstToken(storage, ['adminToken', 'logisticsToken', 'token', 'firebase_token']) ||
        embeddedToken ||
        matchedAsyncToken
      );
    case 'rider':
      return (
        readFirstToken(storage, ['riderToken', 'adminToken', 'token', 'firebase_token']) ||
        embeddedToken ||
        matchedAsyncToken
      );
    case 'affiliate':
      return (
        readFirstToken(storage, ['mshoppy_affiliate_token', 'mshoppy_auth_token', 'firebase_token', 'token']) ||
        embeddedToken ||
        matchedAsyncToken
      );
    case 'reseller':
      return (
        readFirstToken(storage, ['mshoppy_reseller_token', 'mshoppy_auth_token', 'firebase_token', 'token']) ||
        embeddedToken ||
        matchedAsyncToken
      );
    case 'customer':
      return (
        readFirstToken(storage, ['mshoppy_customer_token', 'mshoppy_auth_token', 'firebase_token', 'token']) ||
        embeddedToken ||
        matchedAsyncToken
      );
    default:
      return embeddedToken || matchedAsyncToken;
  }
}

function isDropshipperSessionFresh(session, sessionStore, nowMs) {
  if (!session || typeof session !== 'object') return false;
  if (session.isLoggedIn === false) return false;
  if (session.expiresAt && nowMs > Number(session.expiresAt)) return false;
  if (session.rememberMe === false && sessionStore) {
    try {
      if (!sessionStore.getItem('meesho_dropshipper_temp_active')) {
        return false;
      }
    } catch {
      return false;
    }
  }
  return true;
}

/**
 * Derive the portal login path from explicit redirectTo, role, or allowedRoles.
 * Never falls back to customer login when admin/supplier/logistics/rider/dropshipper roles are requested.
 */
export function deriveLoginRedirectPath({ role, allowedRoles, redirectTo } = {}) {
  if (typeof redirectTo === 'string' && redirectTo.trim()) {
    return redirectTo.trim();
  }

  const normalizedRole = typeof role === 'string' ? role.trim().toLowerCase() : '';
  const upperAllowed = Array.isArray(allowedRoles)
    ? allowedRoles.map(normalizeRoleToken).filter(Boolean)
    : [];

  if (normalizedRole === 'dropshipper' || (upperAllowed.includes('DROPSHIPPER') && !upperAllowed.includes('CUSTOMER'))) {
    return '/dropshipper-login';
  }

  if (
    normalizedRole === 'supplier' ||
    upperAllowed.some((r) => r === 'SUPPLIER' || SUPPLIER_SUB_ROLES.has(r))
  ) {
    return '/supplier/auth/login';
  }

  if (
    normalizedRole === 'rider' ||
    normalizedRole === 'driver' ||
    upperAllowed.some((r) => RIDER_ROLES.has(r))
  ) {
    return '/rider/login';
  }

  if (
    normalizedRole === 'logistics' ||
    upperAllowed.some((r) => LOGISTICS_MANAGER_ROLES.has(r))
  ) {
    return '/logistics/login';
  }

  if (
    normalizedRole === 'admin' ||
    (upperAllowed.some((r) => r === 'ADMIN' || r === 'SUPER_ADMIN') &&
      !upperAllowed.includes('CUSTOMER') &&
      !upperAllowed.includes('RESELLER') &&
      !upperAllowed.includes('AFFILIATE'))
  ) {
    return '/admin/auth/login';
  }

  if (
    normalizedRole === 'affiliate' ||
    (upperAllowed.some((r) => r === 'AFFILIATE' || r === 'RESELLER') && !upperAllowed.includes('CUSTOMER'))
  ) {
    return '/login?role=affiliate';
  }

  if (normalizedRole === 'reseller') {
    return '/login?role=reseller';
  }

  return '/login?role=customer';
}

export function buildRedirectUrl(loginBase, pathname = '/', search = '') {
  const fullTarget = `${pathname || '/'}${search || ''}`;
  const separator = loginBase.includes('?') ? '&' : '?';
  return `${loginBase}${separator}redirect=${encodeURIComponent(fullTarget)}`;
}

function collectCandidateSessions({
  reduxUser,
  isReduxAuth,
  storage,
  sessionStore,
  asyncToken,
  firebaseUser,
  nowMs,
}) {
  const candidates = [];

  const rawDropshipSession = storage ? safeJsonParse(storage.getItem('meesho_dropshipper_session')) : null;
  const dropshipSessionInvalid = rawDropshipSession && !isDropshipperSessionFresh(rawDropshipSession, sessionStore, nowMs);

  // 1. Redux session (when authenticated or not explicitly marked false)
  if (reduxUser && typeof reduxUser === 'object' && isReduxAuth !== false) {
    const portal = classifyUserPortal(reduxUser);
    const isInvalidDropshipRedux = portal === 'dropshipper' && dropshipSessionInvalid;
    if (!isInvalidDropshipRedux) {
      const effectiveRoles = expandUserRoles(reduxUser);
      const token =
        portal === 'unknown'
          ? ''
          : resolveTokenForPortal(portal, reduxUser, storage, asyncToken, firebaseUser);
      candidates.push({
        source: 'redux',
        portal,
        user: reduxUser,
        effectiveRoles,
        token,
      });
    }
  }

  if (!storage) return candidates;

  // 2. Dropshipper persisted session
  if (rawDropshipSession && !dropshipSessionInvalid) {
    const dropshipUser = {
      ...rawDropshipSession,
      role: rawDropshipSession.role || 'DROPSHIPPER',
    };
    candidates.push({
      source: 'meesho_dropshipper_session',
      portal: 'dropshipper',
      user: dropshipUser,
      effectiveRoles: expandUserRoles(dropshipUser),
      token: resolveTokenForPortal('dropshipper', dropshipUser, storage, asyncToken, firebaseUser),
    });
  }

  const altDropshipperUser = safeJsonParse(storage.getItem('dropshipper_user'));
  if (altDropshipperUser) {
    candidates.push({
      source: 'dropshipper_user',
      portal: 'dropshipper',
      user: altDropshipperUser,
      effectiveRoles: expandUserRoles(altDropshipperUser),
      token: resolveTokenForPortal('dropshipper', altDropshipperUser, storage, asyncToken, firebaseUser),
    });
  }

  // 3. Supplier persisted session
  const supplierUser =
    safeJsonParse(storage.getItem('meesho_supplier_user')) ||
    safeJsonParse(storage.getItem('supplier'));
  if (supplierUser) {
    candidates.push({
      source: 'meesho_supplier_user',
      portal: 'supplier',
      user: supplierUser,
      effectiveRoles: expandUserRoles(supplierUser),
      token: resolveTokenForPortal('supplier', supplierUser, storage, asyncToken, firebaseUser),
    });
  }

  // 4. Admin persisted session
  const adminUser = safeJsonParse(storage.getItem('meesho_admin_user'));
  if (adminUser) {
    candidates.push({
      source: 'meesho_admin_user',
      portal: 'admin',
      user: adminUser,
      effectiveRoles: expandUserRoles(adminUser),
      token: resolveTokenForPortal('admin', adminUser, storage, asyncToken, firebaseUser),
    });
  }

  // 5. Affiliate persisted session
  const affiliateUser = safeJsonParse(storage.getItem('mshoppy_affiliate_user'));
  if (affiliateUser) {
    candidates.push({
      source: 'mshoppy_affiliate_user',
      portal: 'affiliate',
      user: affiliateUser,
      effectiveRoles: expandUserRoles(affiliateUser),
      token: resolveTokenForPortal('affiliate', affiliateUser, storage, asyncToken, firebaseUser),
    });
  }

  // 6. Reseller persisted session
  const resellerUser = safeJsonParse(storage.getItem('mshoppy_reseller_user'));
  if (resellerUser) {
    candidates.push({
      source: 'mshoppy_reseller_user',
      portal: 'reseller',
      user: resellerUser,
      effectiveRoles: expandUserRoles(resellerUser),
      token: resolveTokenForPortal('reseller', resellerUser, storage, asyncToken, firebaseUser),
    });
  }

  // 7. Customer persisted session
  const customerUser = safeJsonParse(storage.getItem('mshoppy_customer_user'));
  if (customerUser) {
    candidates.push({
      source: 'mshoppy_customer_user',
      portal: 'customer',
      user: customerUser,
      effectiveRoles: expandUserRoles(customerUser),
      token: resolveTokenForPortal('customer', customerUser, storage, asyncToken, firebaseUser),
    });
  }

  // 8. Generic `user` key fallback (only when a valid role & matching token exist)
  const genericUser = safeJsonParse(storage.getItem('user'));
  if (genericUser) {
    const portal = classifyUserPortal(genericUser);
    if (portal !== 'unknown') {
      candidates.push({
        source: 'user',
        portal,
        user: genericUser,
        effectiveRoles: expandUserRoles(genericUser),
        token: resolveTokenForPortal(portal, genericUser, storage, asyncToken, firebaseUser),
      });
    }
  }

  return candidates;
}

function getRequiredRolesList(role, allowedRoles) {
  if (Array.isArray(allowedRoles)) {
    if (allowedRoles.length === 0) return [];
    return allowedRoles.map(normalizeRoleToken).filter(Boolean);
  }
  const effectiveRole = typeof role === 'string' && role.trim() ? role.trim().toLowerCase() : 'customer';
  if (effectiveRole in ROLE_TO_ALLOWED_MAP) {
    return ROLE_TO_ALLOWED_MAP[effectiveRole];
  }
  return [effectiveRole.toUpperCase()];
}

function checkDropshipperKycApproved(matchedSession, storage) {
  const userKyc = normalizeRoleToken(matchedSession?.user?.kycStatus);
  if (matchedSession?.user?.isKycApproved === true || userKyc === 'APPROVED') {
    return true;
  }
  if (!storage) return false;
  const session = safeJsonParse(storage.getItem('meesho_dropshipper_session'));
  if (session && (session.isKycApproved === true || normalizeRoleToken(session.kycStatus) === 'APPROVED')) {
    return true;
  }
  const altUser = safeJsonParse(storage.getItem('dropshipper_user'));
  if (altUser && (altUser.isKycApproved === true || normalizeRoleToken(altUser.kycStatus) === 'APPROVED')) {
    return true;
  }
  return false;
}

/**
 * Determine whether any user object is present in Redux or persisted localStorage portals
 * (used by ProtectedRoute to know whether waiting for Firebase authStateReady() is worthwhile).
 */
export function hasAnyPortalUserHint({ reduxUser = null, isReduxAuth, storage = null } = {}) {
  if (reduxUser && typeof reduxUser === 'object' && isReduxAuth !== false) return true;
  const store = getDefaultStorage(storage);
  if (!store) return false;
  const userKeys = [
    'meesho_dropshipper_session',
    'dropshipper_user',
    'meesho_supplier_user',
    'supplier',
    'meesho_admin_user',
    'mshoppy_affiliate_user',
    'mshoppy_reseller_user',
    'mshoppy_customer_user',
    'user',
  ];
  return userKeys.some((key) => {
    try {
      return Boolean(store.getItem(key));
    } catch {
      return false;
    }
  });
}

/**
 * Pure access decision evaluator for ProtectedRoute.
 */
export function evaluateProtectedRouteAccess({
  role,
  allowedRoles,
  requiresKyc = false,
  redirectTo,
  pathname = '/',
  search = '',
  reduxUser = null,
  isReduxAuth,
  isHydrating = false,
  storage = null,
  sessionStore = null,
  asyncToken = '',
  firebaseUser = null,
  nowMs = Date.now(),
} = {}) {
  const resolvedStorage = getDefaultStorage(storage);
  const resolvedSessionStore = getDefaultSessionStore(sessionStore);
  const requiredRoles = getRequiredRolesList(role, allowedRoles);
  const loginBase = deriveLoginRedirectPath({ role, allowedRoles, redirectTo });
  const targetRedirectUrl = buildRedirectUrl(loginBase, pathname, search);

  const candidates = collectCandidateSessions({
    reduxUser,
    isReduxAuth,
    storage: resolvedStorage,
    sessionStore: resolvedSessionStore,
    asyncToken,
    firebaseUser,
    nowMs,
  });

  const sessionsWithRole = candidates.filter((c) => c.effectiveRoles.size > 0);
  const verifiedSessions = sessionsWithRole.filter((c) => Boolean(c.token));

  const matchedSession = verifiedSessions.find((session) => {
    if (requiredRoles === null) return true; // role="any"
    return requiredRoles.some((reqRole) => session.effectiveRoles.has(reqRole));
  });

  if (matchedSession) {
    const isDropshipperGate =
      String(role || '').trim().toLowerCase() === 'dropshipper' ||
      (Array.isArray(requiredRoles) && requiredRoles.includes('DROPSHIPPER'));

    if (requiresKyc && isDropshipperGate) {
      const kycApproved = checkDropshipperKycApproved(matchedSession, resolvedStorage);
      if (!kycApproved) {
        return {
          allowed: false,
          isLoading: false,
          requiresKycBlock: true,
          reason: 'KYC_REQUIRED',
          redirectTo: null,
          resolvedUser: matchedSession.user,
          resolvedRole: normalizeRoleToken(matchedSession.user?.role) || null,
        };
      }
    }

    return {
      allowed: true,
      isLoading: false,
      requiresKycBlock: false,
      reason: 'AUTHORIZED',
      redirectTo: null,
      resolvedUser: matchedSession.user,
      resolvedRole: normalizeRoleToken(matchedSession.user?.role) || null,
    };
  }

  // While Redux-persist or Firebase auth state is still hydrating, block access with loading spinner
  if (isHydrating) {
    return {
      allowed: false,
      isLoading: true,
      requiresKycBlock: false,
      reason: 'HYDRATING',
      redirectTo: null,
      resolvedUser: null,
      resolvedRole: null,
    };
  }

  let reason = 'UNAUTHENTICATED';
  if (candidates.length > 0 && sessionsWithRole.length === 0) {
    reason = 'MISSING_ROLE';
  } else if (sessionsWithRole.length > 0 && verifiedSessions.length === 0) {
    reason = 'MISSING_TOKEN';
  } else if (verifiedSessions.length > 0) {
    reason = 'ROLE_MISMATCH';
  }

  return {
    allowed: false,
    isLoading: false,
    requiresKycBlock: false,
    reason,
    redirectTo: targetRedirectUrl,
    resolvedUser: null,
    resolvedRole: null,
  };
}
