import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolveApiBackendUrl } from '../src/config/apiConfig.js';

test('explicit backend URL overrides Vercel and same-origin defaults', () => {
  const env = { VITE_BACKEND_URL: 'https://staging-api.example.test/api/v1' };
  for (const hostname of ['shop.vercel.app', 'shop.example.test', 'localhost']) {
    assert.equal(resolveApiBackendUrl(env, { hostname, origin: `https://${hostname}` }), env.VITE_BACKEND_URL);
  }
});

test('payout confirmation uses its receipt route and returns expose hub QC filters', async () => {
  const [app, returns] = await Promise.all([
    readFile(new URL('../src/App.jsx', import.meta.url), 'utf8'),
    readFile(new URL('../src/components/admin/returns/AdminReturnsManagement.jsx', import.meta.url), 'utf8'),
  ]);
  assert.match(app, /path="\/payout-confirmation" element=\{<PayoutConfirmation \/>\}/);
  for (const status of ['received_at_hub', 'qc_rejected']) {
    assert.match(returns, new RegExp(`id: '${status}'`));
  }
});
