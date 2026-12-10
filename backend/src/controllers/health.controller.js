import prisma from '../config/prisma.js';
import redisClient from '../config/redisClient.js';

/**
 * Health Check Controller
 */
export const checkHealth = (req, res) => {
  res.status(200).json({
    success: true,
    message: 'MShoppy SuperApp Backend API is running smoothly 🚀',
    uptime: process.uptime(),
    timestamp: new Date().toISOString(),
    environment: process.env.NODE_ENV || 'development',
    version: '1.0.0',

    modules: [
      'Customer & Reseller Shopping Flow',
      'Reseller & Dropshipper Hub',
      'Supplier / Seller Management',
      'Delivery Fleet & Logistics Logistics',
      'Super Admin Console & KYC Hub',
    ],
  });
};

export const checkReadiness = async (_req, res) => {
  const checks = [
    ['database', () => prisma.$queryRaw`SELECT 1`],
    ...(redisClient ? [['redis', () => redisClient.isReady ? redisClient.ping() : Promise.reject(new Error('Redis unavailable'))]] : []),
  ];
  const dependencies = Object.fromEntries(await Promise.all(checks.map(async ([name, check]) => {
    let timer;
    try {
      await Promise.race([
        check(),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('readiness timeout')), 1500); }),
      ]);
      return [name, 'ready'];
    } catch {
      return [name, 'unavailable'];
    } finally {
      clearTimeout(timer);
    }
  })));
  const success = Object.values(dependencies).every((status) => status === 'ready');
  return res.status(success ? 200 : 503).json({ success, dependencies });
};
