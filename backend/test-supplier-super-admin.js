import 'dotenv/config';
import express from 'express';
import http from 'http';
import assert from 'node:assert/strict';
import apiRouter from './src/routes/api.routes.js';
import prisma from './src/config/prisma.js';

const app = express();
app.use(express.json());
app.use('/api', apiRouter);

let server;
let baseUrl;
const createdProfileIds = [];

async function api(path, options = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

async function runTests() {
  await new Promise((resolve) => {
    server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      baseUrl = `http://127.0.0.1:${port}/api`;
      resolve();
    });
  });

  console.log(`Testing against ephemeral API at ${baseUrl}`);

  // 1. Verify Singleton Constraint in PostgreSQL
  console.log('1. Checking PostgreSQL singleton partial unique index...');
  const duplicateId = `dup_super_${Date.now()}`;
  let singletonBlocked = false;
  try {
    await prisma.$executeRawUnsafe(
      `INSERT INTO profiles (id, email, role, supplier_role, is_deleted, created_at, updated_at) VALUES ($1, $2, 'SUPPLIER', 'SUPPLIER_SUPER_ADMIN', false, NOW(), NOW())`,
      duplicateId,
      `dup_${Date.now()}@test.in`
    );
  } catch (err) {
    singletonBlocked = err.message.includes('idx_single_supplier_super_admin') || err.code === '23505' || err.meta?.code === '23505';
  }
  assert.equal(singletonBlocked, true, 'PostgreSQL must reject a 2nd active SUPPLIER_SUPER_ADMIN');
  console.log('   PASS: Singleton unique index blocked 2nd SUPPLIER_SUPER_ADMIN');

  // 2. Verify Admin Panel ADMIN role cannot access Supplier Super Admin or Supplier RBAC
  console.log('2. Checking strict isolation from Website Admin Panel (ADMIN role)...');
  const adminProfile = await prisma.profile.findFirst({ where: { role: 'ADMIN', isDeleted: false } });
  if (adminProfile) {
    const adminOnSuper = await api('/supplier/super-admin/owners', {
      headers: { Authorization: `Bearer ${adminProfile.id}` },
    });
    assert.equal(adminOnSuper.status, 403, 'ADMIN must get 403 on /supplier/super-admin/owners');

    const adminOnRbac = await api('/supplier/rbac/staff', {
      headers: { Authorization: `Bearer ${adminProfile.id}` },
    });
    assert.equal(adminOnRbac.status, 403, 'ADMIN must get 403 on /supplier/rbac/staff');
    console.log('   PASS: ADMIN role blocked (403) from Supplier Panel & Super Admin');
  } else {
    console.log('   INFO: No ADMIN profile in DB; skipped live ADMIN token test');
  }

  // 3. Login as Singleton SUPPLIER_SUPER_ADMIN
  console.log('3. Logging in as SUPPLIER_SUPER_ADMIN...');
  const superEmail = process.env.SUPPLIER_SUPER_ADMIN_EMAIL || 'mehakbhargava02@gmail.com';
  const superPassword = process.env.SUPPLIER_SUPER_ADMIN_PASSWORD || '1234567890';
  const superLogin = await api('/supplier/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: superEmail, password: superPassword }),
  });
  assert.equal(superLogin.status, 200, `Super Admin login failed: ${JSON.stringify(superLogin.data)}`);
  assert.equal(superLogin.data.user.supplierRole, 'SUPPLIER_SUPER_ADMIN');
  const superToken = superLogin.data.token;
  console.log('   PASS: Logged in as SUPPLIER_SUPER_ADMIN');

  // 4. Self-Registration -> Pending Approval Gate -> Super Admin Approve -> Login Succeeds
  console.log('4. Testing self-registration PENDING gate & approval flow...');
  const pendingId = `test_pending_${Date.now()}`;
  const pendingEmail = `pending_${Date.now()}@teststore.in`;
  createdProfileIds.push(pendingId);

  const regRes = await api('/supplier/auth/register', {
    method: 'POST',
    body: JSON.stringify({
      firebaseUid: pendingId,
      email: pendingEmail,
      fullName: 'Test Pending Owner',
      storeName: 'Pending Test Store',
      phone: `91${String(Date.now()).slice(-8)}`,
      password: 'Password@123',
    }),
  });
  assert.equal(regRes.status, 201);
  assert.equal(regRes.data.approvalStatus, 'PENDING');

  const pendingLogin = await api('/supplier/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: pendingEmail, password: 'Password@123' }),
  });
  assert.equal(pendingLogin.status, 403);
  assert.equal(pendingLogin.data.approvalStatus, 'PENDING');

  const approveRes = await api(`/supplier/super-admin/owners/${pendingId}/approval`, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${superToken}` },
    body: JSON.stringify({ decision: 'APPROVE' }),
  });
  assert.equal(approveRes.status, 200);

  const approvedLogin = await api('/supplier/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: pendingEmail, password: 'Password@123' }),
  });
  assert.equal(approvedLogin.status, 200);
  console.log('   PASS: Pending owner blocked (403), then approved & logged in (200)');

  // 5. Reject Flow
  console.log('5. Testing rejection flow with reason...');
  const rejectId = `test_reject_${Date.now()}`;
  const rejectEmail = `reject_${Date.now()}@teststore.in`;
  createdProfileIds.push(rejectId);

  await api('/supplier/auth/register', {
    method: 'POST',
    body: JSON.stringify({
      firebaseUid: rejectId,
      email: rejectEmail,
      fullName: 'Test Reject Owner',
      storeName: 'Reject Test Store',
      phone: `92${String(Date.now()).slice(-8)}`,
      password: 'Password@123',
    }),
  });

  const rejectRes = await api(`/supplier/super-admin/owners/${rejectId}/approval`, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${superToken}` },
    body: JSON.stringify({ decision: 'REJECT', reason: 'Invalid GSTIN document' }),
  });
  assert.equal(rejectRes.status, 200);

  const rejectedLogin = await api('/supplier/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: rejectEmail, password: 'Password@123' }),
  });
  assert.equal(rejectedLogin.status, 403);
  assert.equal(rejectedLogin.data.approvalStatus, 'REJECTED');
  assert.equal(rejectedLogin.data.rejectionReason, 'Invalid GSTIN document');
  console.log('   PASS: Rejected owner blocked (403) with rejection reason');

  // 6. Direct Creation of New Supplier Owner by SUPPLIER_SUPER_ADMIN
  console.log('6. Testing direct owner creation & login...');
  const directEmail = `direct_${Date.now()}@teststore.in`;
  const createRes = await api('/supplier/super-admin/owners', {
    method: 'POST',
    headers: { Authorization: `Bearer ${superToken}` },
    body: JSON.stringify({
      fullName: 'Direct Owner',
      storeName: 'Direct Created Emporium',
      email: directEmail,
      phone: `93${String(Date.now()).slice(-8)}`,
      tier: 'Gold',
    }),
  });
  assert.equal(createRes.status, 201, `Direct create failed: ${JSON.stringify(createRes.data)}`);
  createdProfileIds.push(createRes.data.owner.id);

  const directLogin = await api('/supplier/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: directEmail, password: createRes.data.credentials.password }),
  });
  assert.equal(directLogin.status, 200);
  console.log('   PASS: Directly created owner & verified login credentials');

  // 7. List Owners & Nested Teams + Store-Scoped Impersonation
  console.log('7. Testing GET /owners & 100% store-scoped impersonation...');
  const ownersRes = await api('/supplier/super-admin/owners', {
    headers: { Authorization: `Bearer ${superToken}` },
  });
  assert.equal(ownersRes.status, 200);
  const mehakStore = ownersRes.data.owners.find((o) =>
    String(o.storeName || '').toLowerCase().includes('mehak')
  );
  assert.ok(mehakStore, "Expected Mehak's Store in owners list");
  assert.ok(mehakStore.teamCount >= 2, "Expected Mehak's Store to include her team members");

  const impStats = await api('/supplier/dashboard-stats', {
    headers: {
      Authorization: `Bearer ${superToken}`,
      'X-Impersonate-Supplier-Id': mehakStore.id,
    },
  });
  assert.equal(impStats.status, 200);

  const impStaff = await api('/supplier/rbac/staff', {
    headers: {
      Authorization: `Bearer ${superToken}`,
      'X-Impersonate-Supplier-Id': mehakStore.id,
    },
  });
  assert.equal(impStaff.status, 200);
  assert.ok(impStaff.data.staff.some((s) => s.id === mehakStore.id));
  console.log(`   PASS: Verified Mehak's Store (${mehakStore.teamCount} team members) + impersonated store access`);
}

runTests()
  .catch((err) => {
    console.error('❌ Test failed:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    // Cleanup temporary test rows
    if (createdProfileIds.length > 0) {
      await prisma.notification.deleteMany({ where: { userId: { in: createdProfileIds } } }).catch(() => {});
      await prisma.wallet.deleteMany({ where: { userId: { in: createdProfileIds } } }).catch(() => {});
      await prisma.$executeRawUnsafe(
        `DELETE FROM store_audit_logs WHERE store_id = ANY($1::text[])`,
        createdProfileIds
      ).catch(() => {});
      await prisma.profile.deleteMany({ where: { id: { in: createdProfileIds } } }).catch(() => {});
    }
    if (server) {
      server.closeAllConnections?.();
      server.close();
    }
    await prisma.$disconnect();
    process.exit(process.exitCode || 0);
  });
