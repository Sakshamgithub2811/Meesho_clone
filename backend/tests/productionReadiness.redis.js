import assert from 'node:assert/strict';
import test from 'node:test';
import { createClient } from 'redis';
import { createRequestLimiter } from '../src/middlewares/requestSecurity.middleware.js';

const socketPath = process.env.MEESHO_EPHEMERAL_REDIS_SOCKET;
if (!socketPath?.startsWith('/')) throw new Error('An isolated Redis Unix socket is required');

test('two API instances share the OTP request budget through Redis', async () => {
  const redis = createClient({ socket: { path: socketPath, reconnectStrategy: false } });
  await redis.connect();
  try {
    const timestamp = Date.now();
    const limits = [1, 2].map(() => createRequestLimiter({ redis, now: () => timestamp }));
    for (let index = 0; index < 6; index += 1) {
      const req = { method: 'POST', path: '/api/v1/orders/send-cod-otp', ip: '192.0.2.24' };
      const res = {
        statusCode: 200,
        set() {},
        status(code) { this.statusCode = code; return this; },
        json() { return this; },
      };
      await limits[index % 2](req, res, () => {});
      assert.equal(res.statusCode, index < 5 ? 200 : 429);
    }
    const keys = await redis.keys('request-rate:*');
    assert.ok(keys.some((key) => key.includes('otp:192.0.2.24')));
  } finally {
    await redis.quit();
  }
});
