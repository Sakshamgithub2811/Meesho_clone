// frontend/src/services/customerAuthService.js
import { clearAffiliateApp } from './affiliateSessionStore';
import { resetCartCache } from '../hooks/useCart';
import { API_V1_BASE } from '../config/apiConfig';
import { resolveClientAuthToken } from '../utils/authToken';

const API_BASE_URL = API_V1_BASE;
const TOKEN_KEY = 'mshoppy_customer_token';
const USER_KEY = 'mshoppy_customer_user';

export { resolveClientAuthToken };

const listeners = new Set();

function notifyListeners() {
  const current = getStoredCustomer();
  listeners.forEach((fn) => {
    try {
      fn(current);
    } catch {
      // ignore listener errors
    }
  });
}

/**
 * Customer / User Login via Verified Firebase Bearer Token, Mobile/Email OTP
 */
export async function loginCustomer({ phone, email, fullName, otp, idToken, token }) {
  try {
    const prevCustomer = getStoredCustomer();
    const bearerToken = idToken || token || '';
    const headers = {
      'Content-Type': 'application/json',
      ...(bearerToken ? { Authorization: `Bearer ${bearerToken}` } : {}),
    };

    const response = await fetch(`${API_BASE_URL}/auth/customer-login`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ phone, email, fullName, otp }),
    });

    const data = await response.json();

    if (!response.ok || !data.success) {
      throw new Error(data.message || 'Customer authentication failed. Please check credentials.');
    }

    const sessionToken = data.token || bearerToken;
    if (sessionToken) {
      localStorage.setItem(TOKEN_KEY, sessionToken);
    }
    if (data.user) {
      localStorage.setItem(USER_KEY, JSON.stringify(data.user));
    }
    const prevUser = prevCustomer?.user;
    if (prevUser && data.user && prevUser.id !== data.user.id && prevUser.email !== data.user.email) {
      try {
        clearAffiliateApp();
      } catch {
        // ignore cleanup errors
      }
    }

    notifyListeners();
    return data;
  } catch (error) {
    console.error('Customer login API failed:', error);
    throw error;
  }
}

/**
 * Retrieve currently logged in Customer
 */
export function getStoredCustomer() {
  try {
    const userStr = localStorage.getItem(USER_KEY);
    const token = localStorage.getItem(TOKEN_KEY);

    if (!userStr || !token) return null;

    return {
      user: JSON.parse(userStr),
      token,
    };
  } catch {
    return null;
  }
}

/**
 * Check if Customer is logged in
 */
export function isCustomerAuthenticated() {
  const token = localStorage.getItem(TOKEN_KEY);
  const user = localStorage.getItem(USER_KEY);
  return Boolean(token && user);
}

/**
 * Update Customer Profile
 */
export async function updateCustomerProfile(updates) {
  const session = getStoredCustomer();
  const token = await resolveClientAuthToken();
  if (!token) throw new Error('Sign in again to update your profile.');

  const response = await fetch(`${API_BASE_URL}/auth/customer-profile`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(updates),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data?.user) throw new Error(data?.message || 'Could not update your profile.');

  const user = { ...session?.user, ...data.user };
  try {
    localStorage.setItem(USER_KEY, JSON.stringify(user));
  } catch {
    // The server has already saved the profile.
  }
  notifyListeners();
  return user;
}

/**
 * Logout Customer - Purge all session, address, KYC, and cart state
 */
export function logoutCustomer() {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(USER_KEY);
  localStorage.removeItem('persist:root');
  localStorage.removeItem('mshoppy_user_orders');
  localStorage.removeItem('mshoppy_user_addresses');
  localStorage.removeItem('mshoppy_wishlist');
  localStorage.removeItem('affiliate_kyc_application');
  localStorage.removeItem('current_session_affiliate_app');
  localStorage.removeItem('mshoppy_affiliate_token');
  localStorage.removeItem('mshoppy_affiliate_user');
  localStorage.removeItem('mshoppy_affiliate_stats');
  localStorage.removeItem('mshoppy_selected_address');
  localStorage.removeItem('mshoppy_applied_coupon');
  localStorage.removeItem('mshoppy_guest_id');
  localStorage.removeItem('mshoppy_customer_wallet');
  localStorage.removeItem('mshoppy_customer_wallet_txns');
  localStorage.removeItem('mshoppy_real_notifications');
  try {
    sessionStorage.clear();
  } catch {
    // ignore sessionStorage error
  }
  try {
    clearAffiliateApp();
  } catch {
    // ignore cleanup error
  }
  try {
    resetCartCache();
  } catch {
    // ignore cache reset error
  }
  notifyListeners();
}

/**
 * Subscribe to Customer auth updates
 */
export function subscribeCustomerAuth(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
