import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BACKEND_DIR = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(BACKEND_DIR, '..');

test('Track D2 Cleanup: legacy scripts, audit JSON, orphaned banner module, and project.tar archive are removed', () => {
  const removedPaths = [
    path.join(BACKEND_DIR, 'scripts'),
    path.join(BACKEND_DIR, 'products_audit.json'),
    path.join(BACKEND_DIR, 'clean_product_images.js'),
    path.join(BACKEND_DIR, 'list_products.js'),
    path.join(BACKEND_DIR, 'src/routes/banner.routes.js'),
    path.join(BACKEND_DIR, 'src/controllers/banner.controller.js'),
    path.join(REPO_ROOT, 'project.tar'),
  ];

  for (const target of removedPaths) {
    assert.equal(fs.existsSync(target), false, `Legacy artifact must be removed: ${path.relative(REPO_ROOT, target)}`);
  }
});

test('Track D2 Cleanup: backend/test-supplier-auth.js aligns with strict signServerToken auth and has no OTP/raw-UID fallback', () => {
  const scriptPath = path.join(BACKEND_DIR, 'test-supplier-auth.js');
  assert.equal(fs.existsSync(scriptPath), true, 'backend/test-supplier-auth.js must exist');
  const src = fs.readFileSync(scriptPath, 'utf8');

  assert.equal(src.includes('send-otp'), false, 'test-supplier-auth.js must not call removed /send-otp');
  assert.equal(src.includes('verify-otp'), false, 'test-supplier-auth.js must not call removed /verify-otp');
  assert.equal(src.includes("'123456'"), false, 'test-supplier-auth.js must not contain hardcoded 123456 OTP fallback');
  assert.equal(src.includes('signServerToken'), true, 'test-supplier-auth.js must import/use signServerToken');
  assert.equal(src.includes('/supplier/auth/me'), true, 'test-supplier-auth.js must verify /supplier/auth/me');
  assert.equal(src.includes('401'), true, 'test-supplier-auth.js must assert 401 on invalid/unsigned token');
});
