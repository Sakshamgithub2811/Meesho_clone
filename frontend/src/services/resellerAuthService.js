// frontend/src/services/resellerAuthService.js
import { API_V1_BASE } from '../config/apiConfig';

const API_BASE_URL = API_V1_BASE;
const TOKEN_KEY = 'mshoppy_reseller_token';
const USER_KEY = 'mshoppy_reseller_user';
const WALLET_KEY = 'mshoppy_reseller_wallet';

const listeners = new Set();

function notifyListeners() {
  const current = getStoredReseller();
  listeners.forEach(fn => {
    try { fn(current); } catch { /* ignore */ }
  });
}

/**
 * Reseller Login with Verified Bearer Token or 10-digit mobile number & stored OTP
 */
export async function loginReseller({ phone, fullName, otp, idToken, token }) {
  try {
    const bearerToken = idToken || token || '';
    const response = await fetch(`${API_BASE_URL}/auth/reseller-login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(bearerToken ? { Authorization: `Bearer ${bearerToken}` } : {}),
      },
      body: JSON.stringify({ phone, fullName, otp }),
    });

    const data = await response.json();

    if (!response.ok || !data.success) {
      throw new Error(data.message || 'Login failed. Please check credentials.');
    }

    // Persist session
    const sessionToken = data.token || bearerToken;
    if (sessionToken) {
      localStorage.setItem(TOKEN_KEY, sessionToken);
    }
    if (data.user) {
      localStorage.setItem(USER_KEY, JSON.stringify(data.user));
    }
    if (data.wallet) {
      localStorage.setItem(WALLET_KEY, JSON.stringify(data.wallet));
    }

    notifyListeners();
    return data;
  } catch (error) {
    console.error('Reseller login API error:', error);
    throw new Error(error.message || 'Reseller login failed. Please check your credentials or network connection.', { cause: error });
  }
}

/**
 * Get stored reseller profile and wallet
 */
export function getStoredReseller() {
  try {
    const userStr = localStorage.getItem(USER_KEY);
    const walletStr = localStorage.getItem(WALLET_KEY);
    const token = localStorage.getItem(TOKEN_KEY);

    if (!userStr || !token) return null;

    return {
      user: JSON.parse(userStr),
      wallet: walletStr ? JSON.parse(walletStr) : null,
      token,
    };
  } catch {
    return null;
  }
}

/**
 * Check if reseller is currently authenticated
 */
export function isResellerAuthenticated() {
  const token = localStorage.getItem(TOKEN_KEY);
  const user = localStorage.getItem(USER_KEY);
  return Boolean(token && user);
}

/**
 * Fetch fresh profile and wallet details from backend
 */
export async function fetchResellerProfile() {
  const token = localStorage.getItem(TOKEN_KEY);
  if (!token) return null;

  try {
    const response = await fetch(`${API_BASE_URL}/auth/me`, {
      headers: {
        'Authorization': `Bearer ${token}`,
      },
    });

    if (!response.ok) return null;
    const data = await response.json();

    if (data.success && data.user) {
      localStorage.setItem(USER_KEY, JSON.stringify(data.user));
      if (data.wallet) {
        localStorage.setItem(WALLET_KEY, JSON.stringify(data.wallet));
      }
      notifyListeners();
      return data;
    }
  } catch (e) {
    console.warn('Could not fetch fresh reseller profile from backend:', e);
  }
  return getStoredReseller();
}

/**
 * Logout Reseller
 */
export function logoutReseller() {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(USER_KEY);
  localStorage.removeItem(WALLET_KEY);
  notifyListeners();
}

/**
 * Subscribe to auth changes
 */
export function subscribeResellerAuth(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
