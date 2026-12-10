import dotenv from 'dotenv';
import { fileURLToPath } from 'node:url';

dotenv.config({ path: fileURLToPath(new URL('../../.env', import.meta.url)) });
dotenv.config();

export function validateProductionEnvironment(env = process.env) {
  if (env.NODE_ENV !== 'production') return;

  const missing = ['DATABASE_URL', 'JWT_SECRET'].filter((key) => !env[key]?.trim());
  if (!(env.ALLOWED_ORIGINS || env.CLIENT_URL || env.FRONTEND_URL)?.trim()) {
    missing.push('ALLOWED_ORIGINS or CLIENT_URL');
  }
  if (missing.length) {
    throw new Error(`Missing production configuration: ${missing.join(', ')}`);
  }
  if (Buffer.byteLength(env.JWT_SECRET.trim()) < 32) {
    throw new Error('JWT_SECRET must be at least 32 bytes in production');
  }
}
