// frontend/src/utils/authToken.js
import { auth } from './firebase';

const ADMIN_TOKEN_KEYS = [
  'meesho_admin_token',
  'adminToken',
];

const SUPPLIER_TOKEN_KEYS = [
  'meesho_supplier_token',
  'supplierToken',
  'supplier_token',
  'mshoppy_supplier_token',
];

const DROPSHIPPER_TOKEN_KEYS = [
  'dropshipperToken',
];

const RIDER_TOKEN_KEYS = ['riderToken'];
const LOGISTICS_TOKEN_KEYS = ['logisticsToken'];

const CONSUMER_TOKEN_KEYS = [
  'mshoppy_affiliate_token',
  'mshoppy_reseller_token',
  'mshoppy_customer_token',
  'mshoppy_auth_token',
  'firebase_token',
  'token',
];

function readFirstValidToken(keys) {
  try {
    for (const key of keys) {
      const tok = localStorage.getItem(key);
      if (tok && tok !== 'null' && tok !== 'undefined') {
        return tok;
      }
    }
  } catch {
    // ignore storage access errors
  }
  return '';
}

function readDropshipperSessionToken() {
  const direct = readFirstValidToken(DROPSHIPPER_TOKEN_KEYS);
  if (direct) return direct;
  try {
    const raw = localStorage.getItem('meesho_dropshipper_session');
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed?.token && parsed.token !== 'null' && parsed.token !== 'undefined') {
        return parsed.token;
      }
    }
  } catch {
    // ignore storage/JSON parse errors
  }
  return '';
}

async function getActiveFirebaseIdToken() {
  if (!auth?.currentUser) return '';
  try {
    const idToken = await auth.currentUser.getIdToken();
    return idToken || '';
  } catch {
    return '';
  }
}

function detectPortalFromPathname() {
  try {
    const p = typeof window !== 'undefined' ? String(window.location?.pathname || '').toLowerCase() : '';
    if (p.startsWith('/admin')) return 'admin';
    if (p.startsWith('/supplier')) return 'supplier';
    if (p.startsWith('/dropshipper')) return 'dropshipper';
    if (p.startsWith('/rider')) return 'rider';
    if (p.startsWith('/logistics')) return 'logistics';
  } catch {
    // ignore window errors
  }
  return 'consumer';
}

/**
 * Synchronously resolve the best stored consumer/portal Bearer token from localStorage.
 * @param {string} [portalHint]
 */
export function getStoredAuthTokenSync(portalHint) {
  const portal = portalHint || detectPortalFromPathname();
  if (portal === 'admin') return readFirstValidToken(ADMIN_TOKEN_KEYS);
  if (portal === 'supplier') return readFirstValidToken(SUPPLIER_TOKEN_KEYS);
  if (portal === 'dropshipper') return readDropshipperSessionToken();
  if (portal === 'rider') return readFirstValidToken(RIDER_TOKEN_KEYS);
  if (portal === 'logistics') return readFirstValidToken(LOGISTICS_TOKEN_KEYS);
  return readFirstValidToken(CONSUMER_TOKEN_KEYS);
}

/**
 * Resolve Admin Bearer token, prioritizing dedicated admin keys and Firebase ID token,
 * without ever falling back to storefront consumer tokens.
 */
export async function resolveAdminAuthToken() {
  const adminStored = readFirstValidToken(ADMIN_TOKEN_KEYS);
  if (adminStored) return adminStored;
  return getActiveFirebaseIdToken();
}

/**
 * Resolve the best available Bearer token for the active portal/caller.
 * Portal hints ('admin' | 'supplier' | 'dropshipper' | 'rider' | 'consumer') or window.location.pathname
 * prevent consumer tokens from overriding admin/partner sessions and ensure active Firebase tokens
 * take precedence over stale consumer storage tokens.
 * @param {string} [portalHint]
 */
export async function resolveClientAuthToken(portalHint) {
  const portal = portalHint || detectPortalFromPathname();

  if (portal === 'admin') {
    return resolveAdminAuthToken();
  }
  if (portal === 'supplier') {
    return readFirstValidToken(SUPPLIER_TOKEN_KEYS) || getActiveFirebaseIdToken();
  }
  if (portal === 'dropshipper') {
    return readDropshipperSessionToken() || getActiveFirebaseIdToken();
  }
  if (portal === 'rider') {
    return readFirstValidToken(RIDER_TOKEN_KEYS) || getActiveFirebaseIdToken();
  }
  if (portal === 'logistics') {
    return readFirstValidToken(LOGISTICS_TOKEN_KEYS) || getActiveFirebaseIdToken();
  }

  // Consumer / Affiliate / Reseller storefront: prefer fresh Firebase ID token if signed in via Firebase
  const firebaseToken = await getActiveFirebaseIdToken();
  if (firebaseToken) return firebaseToken;

  const stored = readFirstValidToken(CONSUMER_TOKEN_KEYS);
  if (stored) return stored;

  return readFirstValidToken([
    ...SUPPLIER_TOKEN_KEYS,
    ...DROPSHIPPER_TOKEN_KEYS,
    ...RIDER_TOKEN_KEYS,
  ]);
}
