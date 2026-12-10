import express from 'express';
import { randomUUID } from 'node:crypto';
import { validateProductionEnvironment } from './src/config/serverEnvironment.js';
import path from 'path';
import os from 'os';
import fs from 'fs';
import { fileURLToPath } from 'url';
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Auto-reloaded for soft-delete & Prisma client sync

// Initialize services
import './src/config/firebaseAdmin.js';
import redisClient from './src/config/redisClient.js';
import './src/config/supabaseClient.js';
import './src/config/emailTransporter.js';
import prisma from './src/config/prisma.js';

// Import Routes and Middlewares
import apiRouter from './src/routes/api.routes.js';
import seoRoutes from './src/routes/seo.routes.js';
import { notFoundHandler, errorHandler } from './src/middlewares/errorHandler.js';

import {
  createCorsMiddleware,
  createRequestLimiter,
  setSecurityHeaders,
} from './src/middlewares/requestSecurity.middleware.js';

validateProductionEnvironment();

const app = express();
const trustProxyHops = Number(process.env.TRUST_PROXY_HOPS || 0);
if (Number.isSafeInteger(trustProxyHops) && trustProxyHops > 0) {
  app.set('trust proxy', trustProxyHops);
}
app.disable('x-powered-by');
const port = process.env.PORT || 5000;

// Middleware
if (process.env.NODE_ENV === 'production' || process.env.HTTP_ACCESS_LOGS === 'true') {
  app.use((req, res, next) => {
    const requestId = randomUUID();
    const start = performance.now();
    res.set('X-Request-ID', requestId);
    res.once('finish', () => {
      console.info(JSON.stringify({
        event: 'http_request',
        requestId,
        method: req.method,
        route: req.route?.path,
        status: res.statusCode,
        durationMs: Math.round(performance.now() - start),
      }));
    });
    next();
  });
}
app.use(setSecurityHeaders);
app.use(createCorsMiddleware());
app.use(createRequestLimiter({ redis: redisClient }));
const razorpayWebhookPath = /^\/api(?:\/v1)?\/payment\/razorpay\/webhook\/?$/i;
const parseJson = express.json({
  limit: '50mb',
  verify: (req, _res, buf) => {
    if (buf && buf.length) {
      req.rawBody = buf;
    }
  }
});
app.use((req, res, next) => {
  if (req.method === 'POST' && razorpayWebhookPath.test(req.path)) return next();
  return parseJson(req, res, next);
});
app.use(express.urlencoded({ limit: '50mb', extended: true }));

// Static uploads directory for product images & SPF proofs (supports local, cwd, & Vercel /tmp)
const localUploads = path.join(__dirname, 'uploads');
const cwdUploads = path.resolve('uploads');
const tmpUploads = path.join(os.tmpdir(), 'uploads');
app.use('/uploads', express.static(localUploads));
if (cwdUploads !== localUploads) {
  app.use('/uploads', express.static(cwdUploads));
}
app.use('/uploads', express.static(tmpUploads));

// Root welcome route
app.get('/', (req, res) => {
  res.status(200).json({
    message: 'Welcome to the Meesho SuperApp API Server!',
    status: 'online',
    health: '/api/health',
    version: '1.0.0',
    documentation: '/api',
  });
});

// Root documentation route
app.get('/api', (req, res) => {
  res.json({
    message: 'Welcome to the Meesho SuperApp API!',
    status: 'online',
    version: '1.0.0',
    documentation: {
      adminAuth: '/api/v1/admin-auth',
      adminProfile: '/api/v1/admin-profile',
      supplierAuth: '/api/supplier/auth',
      supplier: '/api/supplier',
      health: '/api/health',
    },
  });
});

// Root SEO routes (sitemap.xml and robots.txt must be at root domain)
app.use('/', seoRoutes);

// Mount Main API Router (Supports both /api and /api/v1 prefix)
app.use('/api', apiRouter);
app.use('/api/v1', apiRouter);

// Error Handling
app.use(notFoundHandler);
app.use(errorHandler);

// Start the server (standalone only; in Vercel serverless the exported app is invoked)
if (!process.env.VERCEL) {
  app.listen(port, '0.0.0.0', () => {
    console.log(`🚀 Backend server is running on http://0.0.0.0:${port}`);
  });
}

export default app;
