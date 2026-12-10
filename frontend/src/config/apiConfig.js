// frontend/src/config/apiConfig.js
// Centralized API configuration for Development and Production deployment

export function resolveApiBackendUrl(env = {}, location = null) {
  const configured = [env.VITE_BACKEND_URL, env.VITE_API_URL, env.VITE_API_BASE_URL]
    .find((value) => typeof value === 'string' && value.trim());
  if (configured) return configured.trim();

  if (location) {
    const { hostname, origin } = location;
    if (hostname.endsWith('.vercel.app')) {
      return 'https://meesho-clone-backend-beta.vercel.app/api/v1';
    }
    if (!['localhost', '127.0.0.1'].includes(hostname)) return `${origin}/api/v1`;
  }
  return 'http://localhost:5000/api/v1';
}

const rawBackendUrl = resolveApiBackendUrl(
  import.meta.env,
  typeof window === 'undefined' ? null : window.location,
);

// Base host without trailing paths (e.g. "http://localhost:5000" or "https://api.yourdomain.com")
export const BACKEND_ROOT = rawBackendUrl
  .replace(/\/api(\/v1)?\/?$/, '')
  .replace(/\/+$/, '');

// /api root (e.g. "http://localhost:5000/api" or "https://api.yourdomain.com/api")
export const API_BASE = `${BACKEND_ROOT}/api`;

// /api/v1 root (e.g. "http://localhost:5000/api/v1" or "https://api.yourdomain.com/api/v1")
export const API_V1_BASE = `${BACKEND_ROOT}/api/v1`;

export default API_BASE;
