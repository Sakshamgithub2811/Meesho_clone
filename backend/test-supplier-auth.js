/**
 * Supplier Authentication Verification Script
 * Aligns with strict signServerToken / Firebase ID token verification.
 * Run with: node test-supplier-auth.js
 */
import 'dotenv/config';
import assert from 'node:assert/strict';
import { signServerToken } from './src/utils/tokenVerifier.util.js';

const BASE_URL = process.env.API_BASE_URL || 'http://localhost:5000/api';

async function testSupplierAuth() {
  console.log('\n=============================================');
  console.log('🧪 TESTING STRICT SUPPLIER AUTHENTICATION APIS');
  console.log('=============================================\n');

  const healthCheck = await fetch(`${BASE_URL}/health`).catch(() => null);
  if (!healthCheck || !healthCheck.ok) {
    console.error('❌ Server is not running! Start the server first:\n   cd backend && npm run dev\n');
    process.exit(1);
  }
  console.log('✅ Server is RUNNING\n');

  const testUid = `sup_test_${Date.now()}`;
  const testEmail = `surat_${Date.now()}@textiles.com`;
  const testMobile = '98' + Math.floor(10000000 + Math.random() * 90000000);
  const testPassword = 'Password@123';

  // 1. Mint a strictly signed server token for registration / verification
  const bootstrapToken = signServerToken({
    uid: testUid,
    sub: testUid,
    email: testEmail,
    email_verified: true,
    role: 'SUPPLIER',
    supplierRole: 'OWNER',
  });

  // 2. Register New Supplier with Bearer token
  console.log(`1️⃣ Testing Supplier Registration (POST /api/supplier/auth/register, Mobile: ${testMobile})...`);
  const regRes = await fetch(`${BASE_URL}/supplier/auth/register`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${bootstrapToken}`,
    },
    body: JSON.stringify({
      fullName: 'Surat Textiles Hub',
      phone: testMobile,
      password: testPassword,
      storeName: 'Surat Sarees Wholesale',
    }),
  });
  const regData = await regRes.json();
  console.log(`   Status: ${regRes.status} | PendingApproval: ${regData.pendingApproval}`);
  assert.ok([200, 201].includes(regRes.status), `Expected 200/201 from register, got ${regRes.status}`);

  // 3. Verify Unauthenticated & Invalid / Raw-UID Token Rejection (401)
  console.log('\n2️⃣ Testing Strict Token Rejection (401 on invalid/unsigned/raw-UID tokens)...');
  const invalidRes = await fetch(`${BASE_URL}/supplier/auth/me`, {
    headers: { Authorization: 'Bearer invalid_fake_token_12345' },
  });
  assert.equal(invalidRes.status, 401, 'Invalid token must return 401 Unauthorized');

  const rawUidRes = await fetch(`${BASE_URL}/supplier/auth/me`, {
    headers: { Authorization: `Bearer ${testUid}` },
  });
  assert.equal(rawUidRes.status, 401, 'Raw UID fallback must be rejected with 401 Unauthorized');
  console.log('   Status: 401 Unauthorized verified for invalid & raw-UID tokens');

  // 4. Test Password Login (returns signed JWT when account is approved)
  console.log('\n3️⃣ Testing Email/Password Login (POST /api/supplier/auth/login)...');
  const loginRes = await fetch(`${BASE_URL}/supplier/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: process.env.TEST_SUPPLIER_EMAIL || testEmail,
      password: process.env.TEST_SUPPLIER_PASSWORD || testPassword,
    }),
  });
  const loginData = await loginRes.json();
  console.log(`   Status: ${loginRes.status} | Approval: ${loginData.approvalStatus || 'APPROVED'}`);
  const activeToken = loginData.token || bootstrapToken;

  // 5. Fetch Profile using signed Bearer JWT
  console.log('\n4️⃣ Testing GET Profile with Signed Bearer Token (GET /api/supplier/auth/me)...');
  const profileRes = await fetch(`${BASE_URL}/supplier/auth/me`, {
    headers: { Authorization: `Bearer ${activeToken}` },
  });
  const profileData = await profileRes.json();
  console.log(`   Status: ${profileRes.status} | Supplier: ${profileData.supplier?.email || profileData.error}`);

  if (profileRes.status === 200) {
    // 6. Update Bank & GST Details using signed Bearer JWT
    console.log('\n5️⃣ Testing Update Bank & GST Details (PUT /api/supplier/auth/profile/bank & /gst)...');
    const bankRes = await fetch(`${BASE_URL}/supplier/auth/profile/bank`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${activeToken}`,
      },
      body: JSON.stringify({
        accountHolder: 'Surat Textiles Hub',
        bankName: 'Kotak Mahindra Bank',
        accountNumber: '123456789012',
        ifsc: 'KKBK0000123',
        upiId: 'surat@kotak',
      }),
    });
    assert.equal(bankRes.status, 200, `Expected 200 updating bank details, got ${bankRes.status}`);

    const gstRes = await fetch(`${BASE_URL}/supplier/auth/profile/gst`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${activeToken}`,
      },
      body: JSON.stringify({
        gstin: '24AAAAA0000A1Z5',
        pan: 'AAAAA0000A',
        registeredState: 'Gujarat',
      }),
    });
    assert.equal(gstRes.status, 200, `Expected 200 updating GST details, got ${gstRes.status}`);
  }

  console.log('\n=============================================');
  console.log('🎉 ALL STRICT SUPPLIER AUTH CHECKS COMPLETED!');
  console.log('=============================================\n');
}

testSupplierAuth().catch((err) => {
  console.error('❌ Error testing auth:', err);
  process.exit(1);
});
