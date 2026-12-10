// frontend/src/utils/authToken.js
import { auth } from './firebase';

const CLIENT_TOKEN_KEYS = [
  'mshoppy_affiliate_token',
  'mshoppy_reseller_token',
  'mshoppy_customer_token',
  'mshoppy_auth_token',
  'firebase_token',
  'token',
];

/**
 * Synchronously resolve the best stored Bearer token from localStorage.
 */
export function getStoredAuthTokenSync() {
  try {
    for (const key of CLIENT_TOKEN_KEYS) {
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

/**
 * Resolve the best available Bearer token for authenticated consumer/partner calls.
 * Checks stored portal JWT tokens first, falling back to active Firebase ID token.
 */
export async function resolveClientAuthToken() {
  const stored = getStoredAuthTokenSync();
  if (stored) {
    return stored;
  }
  if (auth?.currentUser) {
    try {
      const idToken = await auth.currentUser.getIdToken();
      if (idToken) return idToken;
    } catch {
      // ignore Firebase token retrieval error
    }
  }
  return '';
}
