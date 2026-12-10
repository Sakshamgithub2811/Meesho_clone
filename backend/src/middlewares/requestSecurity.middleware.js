import cors from 'cors';

const WINDOW_MS = 60_000;
const MAX_LOCAL_CLIENTS = 10_000;
const limits = { api: 180, auth: 10, otp: 5, tracking: 15, payment: 20 };
const rateScript = `
  local count = redis.call('INCR', KEYS[1])
  if count == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
  return count
`;

export function createOriginCheck(env = process.env) {
  const origins = new Set(
    [env.ALLOWED_ORIGINS, env.CLIENT_URL, env.FRONTEND_URL].flatMap((value) =>
      (value || '').split(',').map((origin) => origin.trim().replace(/\/+$/, '')).filter(Boolean)
    )
  );

  return (origin) => {
    if (!origin || origins.has(origin)) return true;
    return env.NODE_ENV !== 'production' && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
  };
}

export function createCorsMiddleware(env = process.env) {
  const isAllowed = createOriginCheck(env);
  const applyCors = cors({ origin: true, credentials: true, methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] });

  return (req, res, next) => {
    if (!isAllowed(req.headers.origin)) {
      return res.status(403).json({ success: false, message: 'Origin is not allowed' });
    }
    return applyCors(req, res, next);
  };
}

export function setSecurityHeaders(req, res, next) {
  res.set({
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
  });
  if (req.secure) {
    res.set('Strict-Transport-Security', 'max-age=31536000');
  }
  next();
}

function classifyRequest(path) {
  const route = path.toLowerCase().replace(/^\/api(?:\/v1)?(?=\/|$)/, '');
  if (/^\/logistics\/public\/track(?:\/|$)/.test(route)) return 'tracking';
  if (/\/otp(?:\/|$)|[-_]otp(?:\/|$)|\/rider\/shipments\/[^/]+\/deliver$|\/shipments\/[^/]+\/pod$/.test(route)) return 'otp';
  if (/^\/payment(?:\/|$)|\/razorpay(?:\/|$)/.test(route)) return 'payment';
  if (/(?:\/|-)auth(?:\/|$)|\/(?:login|register)(?:\/|$)/.test(route)) return 'auth';
  return 'api';
}

export function createRequestLimiter({ redis, now = Date.now } = {}) {
  let localWindow;
  const localCounts = new Map();

  function incrementLocal(key, window) {
    if (window !== localWindow) {
      localWindow = window;
      localCounts.clear();
    }
    if (!localCounts.has(key) && localCounts.size >= MAX_LOCAL_CLIENTS) return Infinity;
    const count = (localCounts.get(key) || 0) + 1;
    localCounts.set(key, count);
    return count;
  }

  return async (req, res, next) => {
    if (req.method === 'OPTIONS') return next();

    const timestamp = now();
    const window = Math.floor(timestamp / WINDOW_MS);
    const resetMs = WINDOW_MS - timestamp % WINDOW_MS;
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const type = classifyRequest(req.path);
    const groups = type === 'api' ? ['api'] : ['api', type];

    for (const group of groups) {
      const key = `${group}:${ip}`;
      let count;
      try {
        count = redis?.isReady
          ? Number(await redis.eval(rateScript, { keys: [`request-rate:${window}:${key}`], arguments: [String(resetMs + 1000)] }))
          : incrementLocal(key, window);
      } catch {
        count = incrementLocal(key, window);
      }
      if (count > limits[group]) {
        res.set('Retry-After', String(Math.ceil(resetMs / 1000)));
        return res.status(429).json({ success: false, message: 'Too many requests. Try again shortly.' });
      }
    }
    return next();
  };
}
