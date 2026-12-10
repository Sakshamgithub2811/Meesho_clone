// frontend/src/services/ecommerceService.js
import { API_V1_BASE } from '../config/apiConfig';
import { getStoredAuthTokenSync, resolveClientAuthToken } from '../utils/authToken';

const API_BASE_URL = API_V1_BASE;

export function getCustomerId() {
  try {
    // 1. Prioritize real authenticated user IDs (non-dummy, non-affiliate_ prefix)
    for (const key of ['mshoppy_customer_user', 'mshoppy_reseller_user', 'user', 'mshoppy_affiliate_user']) {
      const stored = localStorage.getItem(key);
      if (stored) {
        const parsed = JSON.parse(stored);
        const candidate = parsed?.id || parsed?.uid;
        if (candidate && !String(candidate).startsWith('affiliate_') && !String(candidate).startsWith('guest_') && !String(candidate).startsWith('customer_')) {
          return candidate;
        }
      }
    }
    // 2. Fallback to any user key if only prefixed is available
    for (const key of ['mshoppy_customer_user', 'mshoppy_affiliate_user', 'mshoppy_reseller_user', 'user']) {
      const stored = localStorage.getItem(key);
      if (stored) {
        const parsed = JSON.parse(stored);
        if (parsed?.id) return parsed.id;
        if (parsed?.uid) return parsed.uid;
      }
    }
  } catch {
    // ignore malformed localStorage user entry
  }

  let guestId = localStorage.getItem('mshoppy_guest_id');
  if (!guestId) {
    guestId = 'guest_' + Math.random().toString(36).substring(2, 10) + Date.now().toString(36);
    localStorage.setItem('mshoppy_guest_id', guestId);
  }
  return guestId;
}

function buildAuthHeadersWithToken(token) {
  const userId = getCustomerId();
  const headers = {
    'Content-Type': 'application/json',
    'x-user-id': userId,
  };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  try {
    const rawUser = localStorage.getItem('mshoppy_customer_user') || localStorage.getItem('user');
    if (rawUser) {
      const u = JSON.parse(rawUser);
      if (u?.email && !u.email.endsWith('@customer.meesho')) {
        headers['x-user-email'] = u.email;
      }
    }
  } catch {
    // ignore malformed localStorage user entry
  }
  return headers;
}

export function getAuthHeaders() {
  return buildAuthHeadersWithToken(getStoredAuthTokenSync());
}

export async function resolveAuthHeaders() {
  const token = await resolveClientAuthToken();
  return buildAuthHeadersWithToken(token);
}

// ── Ultra-Fast Client-side SWR Caching Layer (< 5ms response) ────────
const apiMemoryCache = new Map();
const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

function getCachedData(key) {
  const mem = apiMemoryCache.get(key);
  if (mem && (Date.now() - mem.timestamp < CACHE_TTL_MS)) {
    return mem.data;
  }
  if (typeof window !== 'undefined') {
    try {
      const raw = sessionStorage.getItem(`mshoppy_fast_${key}`);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Date.now() - parsed.timestamp < CACHE_TTL_MS) {
          apiMemoryCache.set(key, parsed);
          return parsed.data;
        }
      }
    } catch {
      // ignore sessionStorage error
    }
  }
  return null;
}

function setCachedData(key, data) {
  if (!data) return;
  const entry = { data, timestamp: Date.now() };
  apiMemoryCache.set(key, entry);
  if (typeof window !== 'undefined') {
    try {
      sessionStorage.setItem(`mshoppy_fast_${key}`, JSON.stringify(entry));
    } catch {
      // ignore sessionStorage quota error
    }
  }
}

// ── Products API ──────────────────────────────────────────────
export async function getProducts(params = {}) {
  const query = new URLSearchParams();
  if (params.category && params.category !== 'All') query.set('category', params.category);
  if (params.search) query.set('search', params.search);
  if (params.categories) query.set('categories', params.categories);
  if (params.gender) query.set('gender', params.gender);
  if (params.minRating) query.set('minRating', params.minRating);
  if (params.minDiscount) query.set('minDiscount', params.minDiscount);
  if (params.minPrice) query.set('minPrice', params.minPrice);
  if (params.maxPrice) query.set('maxPrice', params.maxPrice);
  if (params.sort) query.set('sort', params.sort);
  if (params.page) query.set('page', params.page);
  if (params.all) {
    query.set('all', 'true');
  } else if (params.limit) {
    query.set('limit', params.limit);
  } else {
    query.set('limit', '24');
  }

  const cacheKey = `prods_${query.toString()}_meta_${Boolean(params.withMeta)}`;
  const cached = getCachedData(cacheKey);

  // SWR: Return cached immediately (< 2ms) & revalidate in background (only if cache has actual products)
  const hasCachedProducts = params.withMeta ? (cached?.products?.length > 0) : (cached?.length > 0);
  if (cached && hasCachedProducts) {
    fetch(`${API_BASE_URL}/products?${query.toString()}`)
      .then(r => r.json())
      .then(json => {
        const prods = Array.isArray(json?.data) ? json.data : (Array.isArray(json) ? json : []);
        if (prods.length > 0) {
          const payload = params.withMeta ? {
            products: prods,
            total: json?.total ?? prods.length,
            page: json?.page || Number(params.page || 1),
            totalPages: json?.totalPages || 1,
            hasMore: json?.hasMore ?? (prods.length === Number(params.limit || 24))
          } : prods;
          setCachedData(cacheKey, payload);
        }
      })
      .catch(() => {});
    return cached;
  }

  try {
    const res = await fetch(`${API_BASE_URL}/products?${query.toString()}`);
    const json = await res.json();

    const prods = Array.isArray(json?.data) ? json.data : (Array.isArray(json) ? json : []);
    const payload = params.withMeta ? {
      products: prods,
      total: json?.total ?? prods.length,
      page: json?.page || Number(params.page || 1),
      totalPages: json?.totalPages || 1,
      hasMore: json?.hasMore ?? (prods.length === Number(params.limit || 24))
    } : prods;

    if (prods.length > 0) {
      setCachedData(cacheKey, payload);
    }
    return payload;
  } catch (error) {
    console.error('Failed to fetch products from database:', error);
    if (params.withMeta) {
      return { products: [], total: 0, page: 1, totalPages: 0, hasMore: false };
    }
    return [];
  }
}

export async function getProductById(id) {
  if (!id) return null;
  const cacheKey = `prod_${id}`;
  const cached = getCachedData(cacheKey);

  // If we already have cached product with full supplierStats, return immediately & revalidate in background
  if (cached && cached.supplierStats) {
    fetch(`${API_BASE_URL}/products/${id}`)
      .then(r => r.json())
      .then(data => { if (data?.data) setCachedData(cacheKey, data.data); })
      .catch(() => {});
    return cached;
  }

  try {
    const res = await fetch(`${API_BASE_URL}/products/${id}`);
    const data = await res.json();
    if (data?.data) {
      setCachedData(cacheKey, data.data);
      return data.data;
    }
    return cached || null;
  } catch (error) {
    console.error(`Failed to fetch product ${id}:`, error);
    return cached || null;
  }
}

export async function getCategories() {
  const cacheKey = 'categories';
  const cached = getCachedData(cacheKey);
  if (cached) {
    fetch(`${API_BASE_URL}/categories`)
      .then(r => r.json())
      .then(data => { if (data?.data && Array.isArray(data.data)) setCachedData(cacheKey, data.data); })
      .catch(() => {});
    return cached;
  }

  try {
    const res = await fetch(`${API_BASE_URL}/categories`);
    const data = await res.json();
    const result = data?.data || [];
    setCachedData(cacheKey, result);
    return result;
  } catch (error) {
    console.error('Failed to fetch categories:', error);
    return [];
  }
}

export async function getCategoryBySlug(slug) {
  const cacheKey = `cat_${slug}`;
  const cached = getCachedData(cacheKey);
  if (cached) return cached;

  try {
    const res = await fetch(`${API_BASE_URL}/categories/${slug}`);
    const data = await res.json();
    const result = data?.data || null;
    if (result) setCachedData(cacheKey, result);
    return result;
  } catch (error) {
    console.error(`Failed to fetch category ${slug}:`, error);
    return null;
  }
}

export async function fetchCategoryAttributes(slug) {
  if (!slug || slug === 'CUSTOM') return [];
  const cacheKey = `cat_attr_${slug}`;
  const cached = getCachedData(cacheKey);
  if (cached) return cached;

  try {
    const res = await fetch(`${API_BASE_URL}/categories/${encodeURIComponent(slug)}/attributes`);
    if (!res.ok) return [];
    const data = await res.json();
    const result = data?.attributes || [];
    if (result && result.length > 0) setCachedData(cacheKey, result);
    return result;
  } catch (error) {
    console.warn(`Failed to fetch category attributes for ${slug}:`, error);
    return [];
  }
}

export async function getBanners() {
  const cacheKey = 'banners';
  const cached = getCachedData(cacheKey);
  if (cached) {
    fetch(`${API_BASE_URL}/banners/active`)
      .then(r => r.json())
      .then(data => {
        if (data?.data && data.data.length > 0) setCachedData(cacheKey, data.data);
      })
      .catch(() => {});
    return cached;
  }

  try {
    const res = await fetch(`${API_BASE_URL}/banners/active`);
    if (res.ok) {
      const data = await res.json();
      if (data?.data && data.data.length > 0) {
        setCachedData(cacheKey, data.data);
        return data.data;
      }
    }
    const fallbackRes = await fetch(`${API_BASE_URL}/banners`);
    if (fallbackRes.ok) {
      const fallbackData = await fallbackRes.json();
      const list = fallbackData?.data || [];
      setCachedData(cacheKey, list);
      return list;
    }
    return [];
  } catch (error) {
    console.error('Failed to fetch banners:', error);
    return [];
  }
}

export async function createProduct(productData) {
  try {
    const headers = await resolveAuthHeaders();
    const res = await fetch(`${API_BASE_URL}/products`, {
      method: 'POST',
      headers,
      body: JSON.stringify(productData),
    });

    const text = await res.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      return {
        success: false,
        message: `Server returned status ${res.status}: ${text.slice(0, 120)}`
      };
    }
    return data;
  } catch (error) {
    console.error('Failed to create product:', error);
    return { success: false, message: error.message };
  }
}

export async function deleteProduct(productId) {
  try {
    const headers = await resolveAuthHeaders();
    const res = await fetch(`${API_BASE_URL}/products/${productId}`, {
      method: 'DELETE',
      headers,
    });
    return await res.json();
  } catch (error) {
    console.error('Failed to delete product:', error);
    return { success: false, message: error.message };
  }
}


// ── Cart Local Cache & Fallback Helpers ─────────────────────────
export function getLocalCart() {
  try {
    const raw = localStorage.getItem('mshoppy_local_cart');
    if (raw) {
      const items = JSON.parse(raw);
      if (Array.isArray(items)) {
        const totalItems = items.reduce((sum, item) => sum + (Number(item.quantity) || 1), 0);
        const subtotal = items.reduce(
          (sum, item) => sum + (Number(item.product?.price || item.price || 0) * (Number(item.quantity) || 1)),
          0
        );
        const originalSubtotal = items.reduce(
          (sum, item) =>
            sum +
            (Number(item.product?.originalPrice || item.originalPrice || item.product?.price || item.price || 0) *
              (Number(item.quantity) || 1)),
          0
        );
        return {
          items,
          totalItems,
          subtotal,
          originalSubtotal,
          totalDiscount: Math.max(0, originalSubtotal - subtotal),
          deliveryFee: 0,
        };
      }
    }
  } catch {
    // ignore corrupted local cart
  }
  return { items: [], totalItems: 0, subtotal: 0, originalSubtotal: 0, totalDiscount: 0, deliveryFee: 0 };
}

export function saveLocalCart(items, notify = true) {
  try {
    const list = Array.isArray(items) ? items : (items?.items || []);
    localStorage.setItem('mshoppy_local_cart', JSON.stringify(list));
    if (notify && typeof window !== 'undefined') {
      window.dispatchEvent(new Event('mshoppy-cart-changed'));
    }
  } catch {
    // ignore storage quota error
  }
}

// ── Cart API (100% PostgreSQL Database Driven for Authenticated Users) ───
export async function getCart() {
  const customerId = getCustomerId();
  const headers = await resolveAuthHeaders();
  const isAuthenticated = Boolean(headers.Authorization) || (customerId && !customerId.startsWith('guest_'));

  if (isAuthenticated) {
    const res = await fetch(`${API_BASE_URL}/cart`, {
      headers,
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.message || 'Failed to fetch cart from server');
    }
    const data = await res.json();
    if (data && Array.isArray(data.items)) {
      saveLocalCart(data.items, false);
      return data;
    }
    return data;
  }
  return getLocalCart();
}

export async function addToCart(productId, quantity = 1, size = 'Free Size', productData = null) {
  const customerId = getCustomerId();
  const headers = await resolveAuthHeaders();
  const isAuthenticated = Boolean(headers.Authorization) || (customerId && !customerId.startsWith('guest_'));

  if (isAuthenticated) {
    const res = await fetch(`${API_BASE_URL}/cart`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ productId, quantity, size }),
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.message || 'Failed to add item to database cart');
    }

    const apiResult = await res.json();
    if (apiResult?.items && Array.isArray(apiResult.items)) {
      saveLocalCart(apiResult.items);
    }
    return apiResult;
  }

  // Guest user mode (unauthenticated local cart)
  const local = getLocalCart();
  const items = [...local.items];
  const existingIdx = items.findIndex(
    (i) => (i.productId === productId || i.id === productId || i.product?.id === productId) && (i.size === size || !size)
  );

  let fullProduct = productData;
  if (!fullProduct) {
    try {
      const cached = JSON.parse(localStorage.getItem('mshoppy_cached_catalog_prods') || '[]');
      fullProduct = cached.find((p) => p.id === productId) || null;
    } catch {
      // ignore catalog cache error
    }
  }

  if (existingIdx > -1) {
    items[existingIdx].quantity = (Number(items[existingIdx].quantity) || 1) + Number(quantity);
    if (fullProduct && !items[existingIdx].product) {
      items[existingIdx].product = fullProduct;
    }
  } else {
    items.unshift({
      id: 'guest_cart_' + Date.now(),
      productId,
      quantity: Number(quantity) || 1,
      size: size || 'Free Size',
      product: fullProduct || { id: productId, title: 'Item in Cart', price: 0 },
      createdAt: new Date().toISOString(),
    });
  }

  saveLocalCart(items);
  return {
    success: true,
    message: 'Product added to cart',
    isLocal: true,
    items,
    totalItems: items.reduce((s, i) => s + (Number(i.quantity) || 1), 0),
  };
}

export async function updateCartItem(itemId, quantity, size) {
  const customerId = getCustomerId();
  const headers = await resolveAuthHeaders();
  const isAuthenticated = Boolean(headers.Authorization) || (customerId && !customerId.startsWith('guest_'));

  if (isAuthenticated) {
    const res = await fetch(`${API_BASE_URL}/cart/${itemId}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ quantity, size }),
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.message || 'Failed to update cart item in database');
    }

    const data = await res.json();
    if (data?.items && Array.isArray(data.items)) {
      saveLocalCart(data.items);
    }
    return data;
  }

  const local = getLocalCart();
  const items = local.items.map((i) =>
    i.id === itemId || i.productId === itemId ? { ...i, quantity, size: size || i.size } : i
  );
  saveLocalCart(items);
  return { success: true, message: 'Cart updated' };
}

export async function removeFromCart(itemId) {
  const customerId = getCustomerId();
  const headers = await resolveAuthHeaders();
  const isAuthenticated = Boolean(headers.Authorization) || (customerId && !customerId.startsWith('guest_'));

  if (isAuthenticated) {
    const res = await fetch(`${API_BASE_URL}/cart/${itemId}`, {
      method: 'DELETE',
      headers,
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.message || 'Failed to remove item from database cart');
    }

    const data = await res.json();
    const local = getLocalCart();
    const items = local.items.filter((i) => i.id !== itemId && i.productId !== itemId);
    saveLocalCart(items);
    return data;
  }

  const local = getLocalCart();
  const items = local.items.filter((i) => i.id !== itemId && i.productId !== itemId);
  saveLocalCart(items);
  return { success: true, message: 'Item removed from cart' };
}

export async function clearCart() {
  const customerId = getCustomerId();
  const headers = await resolveAuthHeaders();
  const isAuthenticated = Boolean(headers.Authorization) || (customerId && !customerId.startsWith('guest_'));

  if (isAuthenticated) {
    const res = await fetch(`${API_BASE_URL}/cart`, {
      method: 'DELETE',
      headers,
    });
    saveLocalCart([]);
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.message || 'Failed to clear database cart');
    }
    return await res.json();
  }

  saveLocalCart([]);
  return { success: true, message: 'Cart cleared' };
}

// ── Wishlist Local Cache & Fallback Helpers ──────────────────────
export function getLocalWishlist() {
  try {
    const raw = localStorage.getItem('mshoppy_wishlist');
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {
    // ignore wishlist parse error
  }
  return [];
}

export function saveLocalWishlist(items, notify = true) {
  try {
    const list = Array.isArray(items) ? items : [];
    localStorage.setItem('mshoppy_wishlist', JSON.stringify(list));
    if (notify && typeof window !== 'undefined') {
      window.dispatchEvent(new Event('mshoppy-wishlist-changed'));
    }
  } catch {
    // ignore storage quota error
  }
}

// ── Wishlist API (100% PostgreSQL Database Driven for Authenticated Users) ─────────
export async function getWishlist() {
  const customerId = getCustomerId();
  const headers = await resolveAuthHeaders();
  const isAuthenticated = Boolean(headers.Authorization) || (customerId && !customerId.startsWith('guest_'));

  if (isAuthenticated) {
    const res = await fetch(`${API_BASE_URL}/wishlist`, {
      headers,
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.message || 'Failed to fetch wishlist from server');
    }
    const data = await res.json();
    if (data && Array.isArray(data.data)) {
      saveLocalWishlist(data.data, false);
      return data.data;
    }
    return [];
  }
  return getLocalWishlist();
}

export async function toggleWishlist(productId, productData = null) {
  const customerId = getCustomerId();
  const headers = await resolveAuthHeaders();
  const isAuthenticated = Boolean(headers.Authorization) || (customerId && !customerId.startsWith('guest_'));

  // 1. Authenticated User: Strictly Database Driven
  if (isAuthenticated) {
    const res = await fetch(`${API_BASE_URL}/wishlist/toggle`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ productId }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.message || 'Failed to update wishlist in database');
    }
    const data = await res.json();
    return data;
  }

  // 2. Guest User Mode
  const local = getLocalWishlist();
  const existingIdx = local.findIndex(
    (item) => item.productId === productId || item.id === productId || item.product?.id === productId
  );

  let action;
  if (existingIdx > -1) {
    local.splice(existingIdx, 1);
    action = 'removed';
  } else {
    let fullProd = productData;
    if (!fullProd) {
      try {
        const cached = JSON.parse(localStorage.getItem('mshoppy_cached_catalog_prods') || '[]');
        fullProd = cached.find((p) => p.id === productId) || null;
      } catch {
        // ignore catalog cache error
      }
    }
    local.unshift({
      id: 'guest_wish_' + productId,
      productId,
      product: fullProd || { id: productId, title: 'Saved Item' },
      createdAt: new Date().toISOString(),
    });
    action = 'added';
  }

  saveLocalWishlist(local);

  return {
    success: true,
    action,
    message: action === 'added' ? 'Added to wishlist' : 'Removed from wishlist',
    isLocal: true,
  };
}

// ── Orders API ────────────────────────────────────────────────
export async function getOrders() {
  const userId = getCustomerId();
  const headers = await resolveAuthHeaders();
  const cacheKey = `orders_${userId}`;
  const cached = getCachedData(cacheKey);
  if (cached) {
    fetch(`${API_BASE_URL}/orders`, { headers })
      .then(r => r.json())
      .then(d => { if (d?.data) setCachedData(cacheKey, d.data); })
      .catch(() => {});
    return cached;
  }
  try {
    const res = await fetch(`${API_BASE_URL}/orders`, {
      headers,
    });
    const data = await res.json();
    const list = data?.data || [];
    setCachedData(cacheKey, list);
    return list;
  } catch (error) {
    console.error('Failed to fetch orders:', error);
    return [];
  }
}

export async function getOrderById(id) {
  try {
    const headers = await resolveAuthHeaders();
    const res = await fetch(`${API_BASE_URL}/orders/${id}`, {
      headers,
    });
    const data = await res.json();
    return data?.data || null;
  } catch (error) {
    console.error(`Failed to fetch order ${id}:`, error);
    return null;
  }
}

export async function createOrder({ items, shippingAddress, paymentMethod, totalAmount, couponCode, referralCode, customerEmail, codVerificationToken }) {
  try {
    const headers = await resolveAuthHeaders();
    const savedRef = referralCode || (typeof window !== 'undefined' ? localStorage.getItem('mshoppy_referral_code') : undefined) || undefined;
    let emailToSend = customerEmail;
    if (!emailToSend && typeof window !== 'undefined') {
      try {
        for (const key of ['mshoppy_customer_user', 'user', 'mshoppy_reseller_user', 'mshoppy_affiliate_user']) {
          const raw = localStorage.getItem(key);
          if (raw) {
            const u = JSON.parse(raw);
            if (u?.email && !u.email.endsWith('@customer.meesho')) {
              emailToSend = u.email;
              break;
            }
          }
        }
      } catch {
        // ignore malformed localStorage user entry
      }
    }
    const res = await fetch(`${API_BASE_URL}/orders`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        items,
        shippingAddress,
        paymentMethod,
        totalAmount,
        couponCode,
        referralCode: savedRef,
        customerEmail: emailToSend,
        ...(codVerificationToken ? { codVerificationToken } : {})
      }),
    });
    apiMemoryCache.delete(`orders_${getCustomerId()}`);
    return await res.json();
  } catch (error) {
    console.error('Failed to create order:', error);
    throw error;
  }
}

export async function sendCodOtp({ email, phone, name }) {
  try {
    const headers = await resolveAuthHeaders();
    const res = await fetch(`${API_BASE_URL}/orders/send-cod-otp`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ email, phone, name }),
    });
    return await res.json();
  } catch (error) {
    console.error('Failed to send COD OTP:', error);
    return { success: false, message: error.message };
  }
}

export async function verifyCodOtp({ email, phone, otp }) {
  try {
    const headers = await resolveAuthHeaders();
    const res = await fetch(`${API_BASE_URL}/orders/verify-cod-otp`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ email, phone, otp }),
    });
    return await res.json();
  } catch (error) {
    console.error('Failed to verify COD OTP:', error);
    return { success: false, message: error.message };
  }
}

export async function cancelOrder(orderId, reason = '') {
  try {
    const headers = await resolveAuthHeaders();
    const res = await fetch(`${API_BASE_URL}/orders/${orderId}/cancel`, {
      method: 'PATCH',
      headers: {
        ...headers,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ reason }),
    });
    apiMemoryCache.delete(`orders_${getCustomerId()}`);
    const data = await res.json();
    return data;
  } catch (error) {
    console.error(`Failed to cancel order ${orderId}:`, error);
    throw error;
  }
}

export async function submitReturnRequest(payload) {
  try {
    const headers = await resolveAuthHeaders();
    // Ensure images are formatted cleanly as string URLs/names
    const formattedPayload = {
      ...payload,
      images: Array.isArray(payload.images)
        ? payload.images.map((img) => (typeof img === 'string' ? img : img?.url || img?.name || '')).filter(Boolean)
        : []
    };

    const res = await fetch(`${API_BASE_URL}/returns`, {
      method: 'POST',
      headers,
      body: JSON.stringify(formattedPayload),
    });
    const data = await res.json();
    return data;
  } catch (error) {
    console.error('Failed to submit return request:', error);
    return { success: false, message: error.message };
  }
}




// ── Addresses API (100% PostgreSQL Database Driven) ─────────────
export async function getAddresses() {
  const userId = getCustomerId();
  const headers = await resolveAuthHeaders();
  const cacheKey = `addresses_${userId}`;
  const cached = getCachedData(cacheKey);
  if (cached) {
    fetch(`${API_BASE_URL}/addresses`, { headers })
      .then(r => r.json())
      .then(d => { if (d?.data) setCachedData(cacheKey, d.data); })
      .catch(() => {});
    return cached;
  }
  try {
    const res = await fetch(`${API_BASE_URL}/addresses`, {
      headers,
    });
    if (res.ok) {
      const data = await res.json();
      const list = data?.data || [];
      setCachedData(cacheKey, list);
      return list;
    }
    return [];
  } catch (error) {
    console.error('Failed to fetch addresses from database:', error);
    return [];
  }
}

export async function saveAddress(addressData) {
  try {
    const headers = await resolveAuthHeaders();
    const res = await fetch(`${API_BASE_URL}/addresses`, {
      method: 'POST',
      headers,
      body: JSON.stringify(addressData),
    });
    apiMemoryCache.delete(`addresses_${getCustomerId()}`);
    const data = await res.json();
    if (!res.ok || data?.success === false) {
      throw new Error(data?.message || 'Failed to save address to database');
    }
    return data;
  } catch (error) {
    console.error('saveAddress server error:', error);
    throw error;
  }
}

export async function deleteAddress(id) {
  try {
    const headers = await resolveAuthHeaders();
    const res = await fetch(`${API_BASE_URL}/addresses/${id}`, {
      method: 'DELETE',
      headers,
    });
    apiMemoryCache.delete(`addresses_${getCustomerId()}`);
    const data = await res.json();
    if (!res.ok || data?.success === false) {
      throw new Error(data?.message || 'Failed to delete address from database');
    }
    return data;
  } catch (error) {
    console.error(`Failed to delete address ${id}:`, error);
    throw error;
  }
}

// ── Reviews API ───────────────────────────────────────────────
export async function getProductReviews(productId) {
  try {
    const res = await fetch(`${API_BASE_URL}/reviews/product/${productId}`);
    const data = await res.json();
    return data?.data || null;
  } catch (error) {
    console.error(`Failed to fetch reviews for product ${productId}:`, error);
    return null;
  }
}

export async function checkCanReview(productId) {
  try {
    const headers = await resolveAuthHeaders();
    const res = await fetch(`${API_BASE_URL}/reviews/can-review/${productId}`, {
      headers,
    });
    const data = await res.json();
    return data?.data || { canReview: false, hasDeliveredOrder: false, hasReviewed: false };
  } catch (error) {
    console.error(`Failed to check review eligibility for ${productId}:`, error);
    return { canReview: false, hasDeliveredOrder: false, hasReviewed: false };
  }
}

export async function submitReview({ productId, rating, title, comment, images }) {
  try {
    const headers = await resolveAuthHeaders();
    const res = await fetch(`${API_BASE_URL}/reviews`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ productId, rating, title, comment, images }),
    });
    return await res.json();
  } catch (error) {
    console.error('Failed to submit review:', error);
    throw error;
  }
}

export async function updateOrderStatus(orderId, status) {
  try {
    const headers = await resolveAuthHeaders();
    const res = await fetch(`${API_BASE_URL}/orders/${orderId}/status`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ status }),
    });
    return await res.json();
  } catch (error) {
    console.error(`Failed to update status for order ${orderId}:`, error);
    throw error;
  }
}

// ── Coupons API ────────────────────────────────────────────────
export async function getActiveCoupons() {
  try {
    const res = await fetch(`${API_BASE_URL}/coupons`);
    const data = await res.json();
    return data?.data || [];
  } catch (error) {
    console.error('Failed to fetch coupons:', error);
    return [];
  }
}

export async function validateCoupon(code, cartTotal) {
  try {
    const res = await fetch(`${API_BASE_URL}/coupons/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, cartTotal }),
    });
    return await res.json();
  } catch (error) {
    console.error('Failed to validate coupon:', error);
    return {
      success: false,
      valid: false,
      message: error.message || 'Network error validating coupon'
    };
  }
}

export async function generateNewCoupon(payload = {}) {
  try {
    const res = await fetch(`${API_BASE_URL}/coupons/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return await res.json();
  } catch (error) {
    console.error('Failed to generate coupon:', error);
    return {
      success: false,
      message: error.message || 'Network error generating coupon'
    };
  }
}

// ── Review Helpful API ────────────────────────────────────────
export async function toggleReviewHelpful(reviewId) {
  try {
    const headers = await resolveAuthHeaders();
    const res = await fetch(`${API_BASE_URL}/reviews/${reviewId}/helpful`, {
      method: 'POST',
      headers,
    });
    return await res.json();
  } catch (error) {
    console.error(`Failed to vote helpful on review ${reviewId}:`, error);
    throw error;
  }
}

// ── Flash Sale Active Configuration API ───────────────────────
export async function getFlashSaleConfig() {
  try {
    const res = await fetch(`${API_BASE_URL}/flash-sale/active`);
    const data = await res.json();
    return data?.data || null;
  } catch (error) {
    console.error('Failed to fetch flash sale config from backend:', error);
    return null;
  }
}

// ── Razorpay Payment Gateway API ──────────────────────────────
export async function getRazorpayConfig() {
  try {
    const headers = await resolveAuthHeaders();
    const res = await fetch(`${API_BASE_URL}/payment/razorpay/config`, {
      headers,
    });
    return await res.json();
  } catch (error) {
    console.error('Failed to get Razorpay config:', error);
    return { success: false, isConfigured: false };
  }
}

export async function createRazorpayOrder({ amount, currency = 'INR', receipt, notes, items, couponCode, shippingAddress, resellerMargin }) {
  try {
    const headers = await resolveAuthHeaders();
    const res = await fetch(`${API_BASE_URL}/payment/razorpay/create-order`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ amount, currency, receipt, notes, items, couponCode, shippingAddress, resellerMargin }),
    });
    return await res.json();
  } catch (error) {
    console.error('Failed to create Razorpay order:', error);
    return { success: false, message: error.message };
  }
}

export async function verifyRazorpayPayment(payload) {
  try {
    const headers = await resolveAuthHeaders();
    const res = await fetch(`${API_BASE_URL}/payment/razorpay/verify`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });
    return await res.json();
  } catch (error) {
    console.error('Failed to verify Razorpay payment:', error);
    return { success: false, message: error.message };
  }
}

// ── Real PostgreSQL Wallet & Payout API ───────────────────────────
export async function getWalletDetails() {
  try {
    const headers = await resolveAuthHeaders();
    const res = await fetch(`${API_BASE_URL}/wallet`, {
      headers,
    });
    const data = await res.json();
    return data?.data || null;
  } catch (error) {
    console.error('Failed to fetch wallet:', error);
    return null;
  }
}

export async function requestWalletWithdrawal({ amount, method, destination }) {
  try {
    const headers = await resolveAuthHeaders();
    const res = await fetch(`${API_BASE_URL}/wallet/withdraw`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ amount, method, destination }),
    });
    return await res.json();
  } catch (error) {
    console.error('Failed to request withdrawal:', error);
    return { success: false, message: error.message };
  }
}

/**
 * Real Refer & Earn API (100% Dynamic Database Driven)
 */
export async function getReferralStats() {
  try {
    const headers = await resolveAuthHeaders();
    const res = await fetch(`${API_BASE_URL}/referrals/stats`, {
      headers,
    });
    const data = await res.json();
    return data?.data || null;
  } catch (error) {
    console.error('Failed to fetch referral stats:', error);
    return null;
  }
}

export async function applyReferralCode(code) {
  try {
    const headers = await resolveAuthHeaders();
    const res = await fetch(`${API_BASE_URL}/referrals/apply`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ code, userId: getCustomerId() })
    });
    return await res.json();
  } catch (error) {
    console.error('Failed to apply referral code:', error);
    return { success: false, message: error.message };
  }
}


