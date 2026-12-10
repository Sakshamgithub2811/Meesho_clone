import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mock } from 'node:test';

import admin from '../src/config/firebaseAdmin.js';
import prisma from '../src/config/prisma.js';
import { verifyAuth, authorizeRole, authorizeAdminPermission } from '../src/middlewares/auth.middleware.js';
import { verifyFirebaseAuth, authorizeLogisticsRole } from '../src/middlewares/firebaseAuth.middleware.js';
import {
  verifySupplier,
  verifySupplierSse,
  requireSupplierSuperAdmin,
  requireSupplierPermission,
} from '../src/middlewares/supplierAuth.middleware.js';

function createMockRes() {
  const res = {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
  return res;
}

function base64UrlJson(obj) {
  return Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url');
}

function createUnsignedJwt(payload, header = { alg: 'none', typ: 'JWT' }) {
  return `${base64UrlJson(header)}.${base64UrlJson(payload)}.`;
}

function createSignedHs256Jwt(payload, secret, header = { alg: 'HS256', typ: 'JWT' }) {
  const signingInput = `${base64UrlJson(header)}.${base64UrlJson(payload)}`;
  const signature = crypto.createHmac('sha256', secret).update(signingInput).digest('base64url');
  return `${signingInput}.${signature}`;
}

async function withMockedAuthEnv({ firebaseAuth = null, jwtSecret = undefined, profileFindFirst, profileFindUnique } = {}, fn) {
  const prevJwtSecret = process.env.JWT_SECRET;
  const origProfile = prisma.profile;
  const authMock = mock.method(admin, 'auth', () => firebaseAuth);

  if (jwtSecret === undefined) {
    delete process.env.JWT_SECRET;
  } else {
    process.env.JWT_SECRET = jwtSecret;
  }

  if (profileFindFirst || profileFindUnique) {
    prisma.profile = {
      findFirst: profileFindFirst || (async () => null),
      findUnique: profileFindUnique || (async () => null),
    };
  }

  try {
    await fn();
  } finally {
    authMock.mock.restore();
    prisma.profile = origProfile;
    if (prevJwtSecret === undefined) {
      delete process.env.JWT_SECRET;
    } else {
      process.env.JWT_SECRET = prevJwtSecret;
    }
  }
}

test('tokenVerifier.util: verifies strict Firebase/HS256 tokens and rejects all unverified forms', async () => {
  const tokenVerifier = await import('../src/utils/tokenVerifier.util.js');
  const { verifyBearerToken, extractTokenFromRequest, signServerToken } = tokenVerifier;

  assert.equal(typeof verifyBearerToken, 'function');
  assert.equal(typeof extractTokenFromRequest, 'function');
  assert.equal(typeof signServerToken, 'function');

  // Extraction checks
  assert.equal(extractTokenFromRequest({ headers: {} }), null);
  assert.equal(extractTokenFromRequest({ headers: { authorization: 'Basic abc' } }), null);
  assert.equal(extractTokenFromRequest({ headers: { authorization: 'Bearer   ' } }), null);
  assert.equal(extractTokenFromRequest({ headers: { authorization: 'Bearer tok_123' } }), 'tok_123');
  assert.equal(extractTokenFromRequest({ headers: { 'x-access-token': 'xtok' }, query: { token: 'qtok' } }), null);
  assert.equal(
    extractTokenFromRequest(
      { headers: { 'x-access-token': 'xtok' } },
      { allowAccessTokenHeader: true }
    ),
    'xtok'
  );
  assert.equal(
    extractTokenFromRequest({ headers: {}, query: { token: 'qtok' } }, { allowQueryToken: true }),
    'qtok'
  );

  const secret = 'super-strong-test-secret-key-32-chars';

  // Rejects alg: none even when JWT_SECRET is set
  await assert.rejects(
    () =>
      verifyBearerToken(createUnsignedJwt({ uid: 'admin_1', role: 'ADMIN' }), {
        firebaseAuth: null,
        jwtSecret: secret,
      }),
    /Invalid|alg|Unauthorized/i
  );

  // Rejects forged HS256 signature
  const forged = `${base64UrlJson({ alg: 'HS256', typ: 'JWT' })}.${base64UrlJson({ uid: 'admin_1', role: 'ADMIN' })}.forged_sig`;
  await assert.rejects(
    () => verifyBearerToken(forged, { firebaseAuth: null, jwtSecret: secret }),
    /Invalid|signature|Unauthorized/i
  );

  // Rejects HS512 / algorithm confusion
  const hs512Header = base64UrlJson({ alg: 'HS512', typ: 'JWT' });
  const hs512Payload = base64UrlJson({ uid: 'admin_1', exp: Math.floor(Date.now() / 1000) + 300 });
  const hs512Sig = crypto.createHmac('sha512', secret).update(`${hs512Header}.${hs512Payload}`).digest('base64url');
  await assert.rejects(
    () => verifyBearerToken(`${hs512Header}.${hs512Payload}.${hs512Sig}`, { firebaseAuth: null, jwtSecret: secret }),
    /Invalid|alg|Unauthorized/i
  );

  // Rejects signed token when JWT_SECRET is missing
  const validJwt = signServerToken({ uid: 'user_1', role: 'CUSTOMER', email: 'u@example.com' }, { jwtSecret: secret });
  await assert.rejects(
    () => verifyBearerToken(validJwt, { firebaseAuth: null, jwtSecret: '' }),
    /Invalid|configured|Unauthorized/i
  );

  // Rejects expired JWT
  const expiredJwt = createSignedHs256Jwt(
    { uid: 'user_1', exp: Math.floor(Date.now() / 1000) - 60 },
    secret
  );
  await assert.rejects(
    () => verifyBearerToken(expiredJwt, { firebaseAuth: null, jwtSecret: secret }),
    /expired|Invalid|Unauthorized/i
  );

  // Rejects raw UID string >= 10 chars
  await assert.rejects(
    () => verifyBearerToken('sup_super_admin_master', { firebaseAuth: null, jwtSecret: secret }),
    /Invalid|Unauthorized/i
  );

  // Accepts valid HS256 server-signed JWT
  const verifiedJwt = await verifyBearerToken(validJwt, { firebaseAuth: null, jwtSecret: secret });
  assert.equal(verifiedJwt.uid, 'user_1');
  assert.equal(verifiedJwt.email, 'u@example.com');
  assert.equal(verifiedJwt.role, 'CUSTOMER');
  assert.equal(verifiedJwt.authSource, 'jwt');

  // Accepts valid Firebase ID token via firebaseAuth.verifyIdToken
  const verifiedFb = await verifyBearerToken('firebase-id-token-xyz', {
    firebaseAuth: {
      verifyIdToken: async (tok) => {
        assert.equal(tok, 'firebase-id-token-xyz');
        return { uid: 'fb_user_99', email: 'fb@example.com', name: 'FB User' };
      },
    },
    jwtSecret: '',
  });
  assert.equal(verifiedFb.uid, 'fb_user_99');
  assert.equal(verifiedFb.email, 'fb@example.com');
  assert.equal(verifiedFb.authSource, 'firebase');
});

test('verifyAuth: rejects unsigned/forged 3-part JWT and raw strings with 401 and no synthetic req.user', async () => {
  const forgedAdminJwt = createUnsignedJwt({
    uid: 'admin_forged_1',
    email: 'hacker@evil.com',
    role: 'ADMIN',
  });

  await withMockedAuthEnv({ firebaseAuth: null, jwtSecret: 'server-secret-abc' }, async () => {
    for (const badToken of [
      forgedAdminJwt,
      `${base64UrlJson({ alg: 'HS256', typ: 'JWT' })}.${base64UrlJson({ uid: 'admin_2', role: 'ADMIN' })}.bad_signature`,
      'raw_uid_string_over_10_chars',
      'fb_token_hacker_99999',
    ]) {
      const req = { headers: { authorization: `Bearer ${badToken}` } };
      const res = createMockRes();
      let nextCalled = false;

      await verifyAuth(req, res, () => {
        nextCalled = true;
      });

      assert.equal(nextCalled, false, `Expected next() NOT to be called for token: ${badToken}`);
      assert.equal(res.statusCode, 401, `Expected 401 for token: ${badToken}`);
      assert.equal(res.body?.success, false);
      assert.equal(req.user, undefined, 'Must never attach synthetic req.user on failure');
    }
  });
});

test('verifyAuth: rejects when Firebase Admin is unconfigured and no valid server JWT is provided', async () => {
  await withMockedAuthEnv({ firebaseAuth: null, jwtSecret: undefined }, async () => {
    const req = { headers: { authorization: 'Bearer eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ1MSJ9.sig' } };
    const res = createMockRes();
    let nextCalled = false;

    await verifyAuth(req, res, () => {
      nextCalled = true;
    });

    assert.equal(nextCalled, false);
    assert.equal(res.statusCode, 401);
    assert.equal(req.user, undefined);
  });
});

test('verifyAuth: attaches DB profile for valid Firebase token and valid server HS256 JWT, blocks deactivated users', async () => {
  const secret = 'test-auth-jwt-secret-12345';
  const dbProfile = {
    id: 'user_abc',
    email: 'buyer@example.com',
    fullName: 'Buyer One',
    phone: '9999999999',
    avatarUrl: null,
    role: 'CUSTOMER',
    isActive: true,
    isDeleted: false,
  };

  // 1. Valid Firebase ID token
  await withMockedAuthEnv(
    {
      firebaseAuth: {
        verifyIdToken: async () => ({ uid: 'user_abc', email: 'buyer@example.com' }),
      },
      profileFindFirst: async () => dbProfile,
    },
    async () => {
      const req = { headers: { authorization: 'Bearer valid_fb_token' } };
      const res = createMockRes();
      let nextCalled = false;

      await verifyAuth(req, res, () => {
        nextCalled = true;
      });

      assert.equal(nextCalled, true);
      assert.equal(req.user.id, 'user_abc');
      assert.equal(req.user.uid, 'user_abc');
      assert.equal(req.user.role, 'CUSTOMER');
    }
  );

  // 2. Valid server HS256 JWT
  const signedJwt = createSignedHs256Jwt(
    { uid: 'user_abc', email: 'buyer@example.com', role: 'CUSTOMER', exp: Math.floor(Date.now() / 1000) + 600 },
    secret
  );
  await withMockedAuthEnv(
    {
      firebaseAuth: null,
      jwtSecret: secret,
      profileFindFirst: async () => dbProfile,
    },
    async () => {
      const req = { headers: { authorization: `Bearer ${signedJwt}` } };
      const res = createMockRes();
      let nextCalled = false;

      await verifyAuth(req, res, () => {
        nextCalled = true;
      });

      assert.equal(nextCalled, true);
      assert.equal(req.user.id, 'user_abc');
      assert.equal(req.user.email, 'buyer@example.com');
    }
  );

  // 3. Deactivated DB profile is blocked with 403
  await withMockedAuthEnv(
    {
      firebaseAuth: null,
      jwtSecret: secret,
      profileFindFirst: async () => ({ ...dbProfile, isActive: false }),
    },
    async () => {
      const req = { headers: { authorization: `Bearer ${signedJwt}` } };
      const res = createMockRes();
      let nextCalled = false;

      await verifyAuth(req, res, () => {
        nextCalled = true;
      });

      assert.equal(nextCalled, false);
      assert.equal(res.statusCode, 403);
      assert.equal(req.user, undefined);
    }
  );
});

test('authorizeRole: enforces role permissions and preserves RESELLER/AFFILIATE and ADMIN equivalence', () => {
  const guard = authorizeRole('RESELLER');

  const reqNoUser = {};
  const resNoUser = createMockRes();
  guard(reqNoUser, resNoUser, () => {});
  assert.equal(resNoUser.statusCode, 401);

  const reqCustomer = { user: { id: 'c1', role: 'CUSTOMER' } };
  const resCustomer = createMockRes();
  guard(reqCustomer, resCustomer, () => {});
  assert.equal(resCustomer.statusCode, 403);

  let affiliateAllowed = false;
  guard({ user: { id: 'a1', role: 'AFFILIATE' } }, createMockRes(), () => {
    affiliateAllowed = true;
  });
  assert.equal(affiliateAllowed, true);

  let adminAllowed = false;
  guard({ user: { id: 'adm1', role: 'ADMIN' } }, createMockRes(), () => {
    adminAllowed = true;
  });
  assert.equal(adminAllowed, true);
});

test('staff directory grants permit reads while account mutations require full administration', () => {
  const directory = authorizeAdminPermission('users', 'partners-group');
  const mutation = authorizeAdminPermission('ALL');
  for (const permission of ['users', 'partners-group']) {
    const staff = { user: { role: 'ADMIN' }, adminPermissions: [permission] };
    assert.equal(directory(staff, createMockRes(), () => true), true);
    const response = createMockRes();
    mutation(staff, response, () => assert.fail('Scoped staff may not change accounts'));
    assert.equal(response.statusCode, 403);
  }
  assert.equal(mutation({ adminPermissions: ['ALL'] }, createMockRes(), () => true), true);
});

test('verifyFirebaseAuth: rejects forged/unsigned JWTs and missing Firebase Admin with 401, never defaults missing profile to ADMIN', async () => {
  const forgedJwt = createUnsignedJwt({ uid: 'hacker_1', role: 'ADMIN' });

  // 1. Missing Firebase Admin & invalid token -> 401, no req.user
  await withMockedAuthEnv({ firebaseAuth: null, jwtSecret: 'secret-xyz' }, async () => {
    for (const badToken of [forgedJwt, 'sup_super_admin_master', 'eyJhbGciOiJSUzI1NiJ9.e30.bad']) {
      const req = { headers: { authorization: `Bearer ${badToken}` } };
      const res = createMockRes();
      let nextCalled = false;

      await verifyFirebaseAuth(req, res, () => {
        nextCalled = true;
      });

      assert.equal(nextCalled, false);
      assert.equal(res.statusCode, 401);
      assert.equal(req.user, undefined);
    }
  });

  // 2. Verified Firebase user with NO DB profile row yet MUST NOT default to ADMIN
  await withMockedAuthEnv(
    {
      firebaseAuth: {
        verifyIdToken: async () => ({ uid: 'new_user_1', email: 'new@example.com' }),
      },
      profileFindUnique: async () => null,
    },
    async () => {
      const req = { headers: { authorization: 'Bearer valid_new_user_fb_token' } };
      const res = createMockRes();
      let nextCalled = false;

      await verifyFirebaseAuth(req, res, () => {
        nextCalled = true;
      });

      assert.equal(nextCalled, true);
      assert.notEqual(req.user.role, 'ADMIN', 'Missing DB profile must NEVER default to ADMIN');
      assert.equal(req.user.role, 'CUSTOMER');

      const adminRes = createMockRes();
      let adminAllowed = false;
      authorizeLogisticsRole('ADMIN', 'LOGISTICS_MANAGER')(req, adminRes, () => {
        adminAllowed = true;
      });
      assert.equal(adminAllowed, false);
      assert.equal(adminRes.statusCode, 403);
    }
  );

  // 3. Valid server-signed HS256 JWT + DB logistics profile succeeds
  const secret = 'logistics-jwt-secret-key';
  const logisticsJwt = createSignedHs256Jwt(
    { uid: 'hub_mgr_1', email: 'hub@example.com', exp: Math.floor(Date.now() / 1000) + 600 },
    secret
  );
  await withMockedAuthEnv(
    {
      firebaseAuth: null,
      jwtSecret: secret,
      profileFindUnique: async () => ({
        id: 'hub_mgr_1',
        email: 'hub@example.com',
        fullName: 'Hub Manager',
        phone: '9888888888',
        role: 'LOGISTICS_MANAGER',
        isActive: true,
      }),
    },
    async () => {
      const req = { headers: { authorization: `Bearer ${logisticsJwt}` } };
      const res = createMockRes();
      let nextCalled = false;

      await verifyFirebaseAuth(req, res, () => {
        nextCalled = true;
      });

      assert.equal(nextCalled, true);
      assert.equal(req.user.id, 'hub_mgr_1');
      assert.equal(req.user.role, 'LOGISTICS_MANAGER');

      let roleAllowed = false;
      authorizeLogisticsRole('LOGISTICS_MANAGER')(req, createMockRes(), () => {
        roleAllowed = true;
      });
      assert.equal(roleAllowed, true);
    }
  );
});

test('verifySupplier: rejects raw UID strings >= 10 chars, prefixed tokens, and forged JWTs with 401', async () => {
  const supplierProfile = {
    id: 'sup_super_admin_master',
    email: 'master@supplier.com',
    fullName: 'Master Supplier',
    storeName: 'Master Store',
    phone: '9876543210',
    role: 'SUPPLIER',
    supplierRole: 'SUPPLIER_SUPER_ADMIN',
    permissions: ['ALL'],
    parentSupplierId: null,
    approvalStatus: 'APPROVED',
    rejectionReason: null,
    isActive: true,
    isDeleted: false,
  };

  const forgedSupplierJwt = createUnsignedJwt({
    uid: 'sup_super_admin_master',
    role: 'SUPPLIER',
  });
  const tamperedHs256Jwt = `${base64UrlJson({ alg: 'HS256', typ: 'JWT' })}.${base64UrlJson({
    uid: 'sup_super_admin_master',
  })}.tampered_sig`;

  await withMockedAuthEnv(
    {
      firebaseAuth: null,
      jwtSecret: 'supplier-jwt-secret',
      profileFindUnique: async () => supplierProfile,
    },
    async () => {
      for (const badToken of [
        'sup_super_admin_master',
        'sup_owner_1234567890',
        'fb_token_sup_super_admin_master_999',
        'sup_token_sup_super_admin_master_999',
        'firebase_sup_super_admin_master',
        forgedSupplierJwt,
        tamperedHs256Jwt,
      ]) {
        const req = { headers: { authorization: `Bearer ${badToken}` }, query: {} };
        const res = createMockRes();
        let nextCalled = false;

        await verifySupplier(req, res, () => {
          nextCalled = true;
        });

        assert.equal(nextCalled, false, `Expected verifySupplier to reject token: ${badToken}`);
        assert.equal(res.statusCode, 401, `Expected 401 for token: ${badToken}`);
        assert.equal(req.supplier, undefined);
        assert.equal(req.user, undefined);
      }
    }
  );
});

test('verifySupplier: accepts verified Firebase ID token and HS256 JWT, attaches req.supplier and enforces RBAC', async () => {
  const secret = 'supplier-jwt-secret-key';
  const staffProfile = {
    id: 'sup_staff_1',
    email: 'staff@store.com',
    fullName: 'Store Catalog Staff',
    storeName: 'Store One',
    phone: '9000000001',
    role: 'SUPPLIER',
    supplierRole: 'CATALOG_STAFF',
    permissions: ['inventory', 'add-product'],
    station: 'Bay 2',
    parentSupplierId: 'sup_owner_1',
    approvalStatus: 'APPROVED',
    rejectionReason: null,
    isActive: true,
    isDeleted: false,
  };
  const ownerProfile = {
    id: 'sup_owner_1',
    approvalStatus: 'APPROVED',
    rejectionReason: null,
    isActive: true,
    isDeleted: false,
  };

  // 1. Valid Firebase ID token
  await withMockedAuthEnv(
    {
      firebaseAuth: {
        verifyIdToken: async () => ({ uid: 'sup_staff_1', email: 'staff@store.com' }),
      },
      profileFindUnique: async ({ where }) => {
        if (where.id === 'sup_staff_1') return staffProfile;
        if (where.id === 'sup_owner_1') return ownerProfile;
        return null;
      },
    },
    async () => {
      const req = { headers: { authorization: 'Bearer valid_firebase_supplier_tok' }, query: {} };
      const res = createMockRes();
      let nextCalled = false;

      await verifySupplier(req, res, () => {
        nextCalled = true;
      });

      assert.equal(nextCalled, true);
      assert.equal(req.supplier.id, 'sup_staff_1');
      assert.equal(req.user.id, 'sup_staff_1');
      assert.equal(req.supplierId, 'sup_owner_1');
      assert.equal(req.staffId, 'sup_staff_1');

      // Check requireSupplierSuperAdmin blocks staff
      const superRes = createMockRes();
      let superAllowed = false;
      requireSupplierSuperAdmin(req, superRes, () => {
        superAllowed = true;
      });
      assert.equal(superAllowed, false);
      assert.equal(superRes.statusCode, 403);

      // Check requireSupplierPermission allows granted module and blocks missing module
      let invAllowed = false;
      requireSupplierPermission('inventory')(req, createMockRes(), () => {
        invAllowed = true;
      });
      assert.equal(invAllowed, true);

      const finRes = createMockRes();
      let finAllowed = false;
      requireSupplierPermission('finance')(req, finRes, () => {
        finAllowed = true;
      });
      assert.equal(finAllowed, false);
      assert.equal(finRes.statusCode, 403);
    }
  );

  // 2. Query token on standard verifySupplier MUST be rejected (401); only verifySupplierSse on GET allows ?token=
  const validStaffJwt = createSignedHs256Jwt(
    { uid: 'sup_staff_1', exp: Math.floor(Date.now() / 1000) + 300 },
    secret
  );
  await withMockedAuthEnv(
    {
      firebaseAuth: null,
      jwtSecret: secret,
      profileFindUnique: async ({ where }) => {
        if (where.id === 'sup_staff_1') return staffProfile;
        if (where.id === 'sup_owner_1') return ownerProfile;
        return null;
      },
    },
    async () => {
      const stdReq = { method: 'GET', headers: {}, query: { token: validStaffJwt } };
      const stdRes = createMockRes();
      let stdNextCalled = false;

      await verifySupplier(stdReq, stdRes, () => {
        stdNextCalled = true;
      });

      assert.equal(stdNextCalled, false, 'Standard verifySupplier must reject ?token= query parameter');
      assert.equal(stdRes.statusCode, 401);
      assert.equal(stdReq.supplier, undefined);

      // SSE GET request with ?token= succeeds via verifySupplierSse
      const sseReq = { method: 'GET', headers: {}, query: { token: validStaffJwt } };
      const sseRes = createMockRes();
      let sseNextCalled = false;

      await verifySupplierSse(sseReq, sseRes, () => {
        sseNextCalled = true;
      });

      assert.equal(sseNextCalled, true);
      assert.equal(sseReq.supplier.id, 'sup_staff_1');
      assert.equal(sseReq.supplierId, 'sup_owner_1');

      // SSE POST request with ?token= MUST be rejected (401)
      const ssePostReq = { method: 'POST', headers: {}, query: { token: validStaffJwt } };
      const ssePostRes = createMockRes();
      let ssePostNext = false;

      await verifySupplierSse(ssePostReq, ssePostRes, () => {
        ssePostNext = true;
      });

      assert.equal(ssePostNext, false);
      assert.equal(ssePostRes.statusCode, 401);
    }
  );

  // 3. Rejects non-SUPPLIER role with 403
  await withMockedAuthEnv(
    {
      firebaseAuth: null,
      jwtSecret: secret,
      profileFindUnique: async () => ({ ...staffProfile, role: 'CUSTOMER' }),
    },
    async () => {
      const req = { headers: { authorization: `Bearer ${validStaffJwt}` }, query: {} };
      const res = createMockRes();
      let nextCalled = false;

      await verifySupplier(req, res, () => {
        nextCalled = true;
      });

      assert.equal(nextCalled, false);
      assert.equal(res.statusCode, 403);
    }
  );
});

test('verifySupplier: enforces approval gates, suspension, missing profile (404), x-access-token, and super-admin impersonation', async () => {
  const secret = 'supplier-edge-secret-key';
  const baseSupplier = {
    id: 'sup_owner_1',
    email: 'owner@store.com',
    fullName: 'Store Owner',
    storeName: 'Store One',
    phone: '9000000002',
    role: 'SUPPLIER',
    supplierRole: 'OWNER',
    permissions: [],
    station: 'Hub A',
    parentSupplierId: null,
    approvalStatus: 'APPROVED',
    rejectionReason: null,
    isActive: true,
    isDeleted: false,
  };
  const ownerJwt = createSignedHs256Jwt(
    { uid: 'sup_owner_1', exp: Math.floor(Date.now() / 1000) + 300 },
    secret
  );

  // 1. Missing supplier profile -> 404
  await withMockedAuthEnv(
    { firebaseAuth: null, jwtSecret: secret, profileFindUnique: async () => null },
    async () => {
      const req = { headers: { authorization: `Bearer ${ownerJwt}` }, query: {} };
      const res = createMockRes();
      let nextCalled = false;
      await verifySupplier(req, res, () => {
        nextCalled = true;
      });
      assert.equal(nextCalled, false);
      assert.equal(res.statusCode, 404);
    }
  );

  // 2. PENDING / REJECTED / suspended -> 403
  for (const variant of [
    { approvalStatus: 'PENDING' },
    { approvalStatus: 'REJECTED', rejectionReason: 'Invalid GSTIN' },
    { isActive: false },
    { isDeleted: true },
  ]) {
    await withMockedAuthEnv(
      {
        firebaseAuth: null,
        jwtSecret: secret,
        profileFindUnique: async () => ({ ...baseSupplier, ...variant }),
      },
      async () => {
        const req = { headers: { 'x-access-token': ownerJwt }, query: {} };
        const res = createMockRes();
        let nextCalled = false;
        await verifySupplier(req, res, () => {
          nextCalled = true;
        });
        assert.equal(nextCalled, false);
        assert.equal(res.statusCode, 403);
      }
    );
  }

  // 3. Super Admin impersonation via x-access-token + x-impersonate-supplier-id
  const superAdminJwt = createSignedHs256Jwt(
    { uid: 'sup_super_admin', exp: Math.floor(Date.now() / 1000) + 300 },
    secret
  );
  await withMockedAuthEnv(
    {
      firebaseAuth: null,
      jwtSecret: secret,
      profileFindUnique: async () => ({
        ...baseSupplier,
        id: 'sup_super_admin',
        supplierRole: 'SUPPLIER_SUPER_ADMIN',
      }),
      profileFindFirst: async () => ({
        id: 'sup_target_store',
        fullName: 'Target Owner',
        storeName: 'Target Store',
        email: 'target@store.com',
        supplierRole: 'OWNER',
        isActive: true,
      }),
    },
    async () => {
      const req = {
        headers: {
          'x-access-token': superAdminJwt,
          'x-impersonate-supplier-id': 'sup_target_store',
        },
        query: {},
      };
      const res = createMockRes();
      let nextCalled = false;
      await verifySupplier(req, res, () => {
        nextCalled = true;
      });
      assert.equal(nextCalled, true);
      assert.equal(req.isSupplierSuperAdmin, true);
      assert.equal(req.impersonatedStoreId, 'sup_target_store');
      assert.equal(req.supplierId, 'sup_target_store');
    }
  );
});

test('tokenVerifier.util: rejects future nbf, non-numeric exp, and JWTs missing subject identifier', async () => {
  const { verifyBearerToken } = await import('../src/utils/tokenVerifier.util.js');
  const secret = 'nbf-exp-sub-test-secret';

  const futureNbfJwt = createSignedHs256Jwt(
    { uid: 'u1', nbf: Math.floor(Date.now() / 1000) + 600, exp: Math.floor(Date.now() / 1000) + 1200 },
    secret
  );
  await assert.rejects(
    () => verifyBearerToken(futureNbfJwt, { firebaseAuth: null, jwtSecret: secret }),
    /not yet active/i
  );

  const badExpJwt = createSignedHs256Jwt({ uid: 'u1', exp: 'tomorrow' }, secret);
  await assert.rejects(
    () => verifyBearerToken(badExpJwt, { firebaseAuth: null, jwtSecret: secret }),
    /expiration/i
  );

  const missingUidJwt = createSignedHs256Jwt({ email: 'nouid@example.com', role: 'ADMIN', exp: Math.floor(Date.now() / 1000) + 300 }, secret);
  await assert.rejects(
    () => verifyBearerToken(missingUidJwt, { firebaseAuth: null, jwtSecret: secret }),
    /subject/i
  );

  // Rejects HS256 token lacking exp claim
  const noExpJwt = createSignedHs256Jwt({ uid: 'u1', role: 'CUSTOMER' }, secret);
  await assert.rejects(
    () => verifyBearerToken(noExpJwt, { firebaseAuth: null, jwtSecret: secret }),
    /expiration/i
  );
});

test('tokenVerifier.util: handles dual Firebase + JWT_SECRET dispatch, cleanUid guard, signServerToken validation, and safe 500 error output', async () => {
  const {
    verifyBearerToken,
    signServerToken,
    buildVerifiedFallbackUser,
    sendAuthError,
  } = await import('../src/utils/tokenVerifier.util.js');

  const secret = 'dual-dispatch-jwt-secret';
  let fbCalled = 0;
  const mockFbAuth = {
    verifyIdToken: async (tok) => {
      fbCalled += 1;
      if (tok.startsWith('eyJ')) {
        throw new Error('Firebase ID token has expired');
      }
      return { uid: 'firebase_' };
    },
  };

  // 1. Valid HS256 JWT succeeds without invoking Firebase verifyIdToken
  const hs256 = signServerToken({ uid: 'jwt_user_1', role: 'ADMIN' }, { jwtSecret: secret, expiresInSeconds: 120 });
  const verifiedHs = await verifyBearerToken(hs256, { firebaseAuth: mockFbAuth, jwtSecret: secret });
  assert.equal(verifiedHs.uid, 'jwt_user_1');
  assert.equal(verifiedHs.authSource, 'jwt');
  assert.equal(fbCalled, 0, 'HS256 token should not call Firebase verifyIdToken');

  // 2. Expired/forged Firebase RS256 token preserves Firebase error and rejects even when jwtSecret is set
  const rs256Token = `${base64UrlJson({ alg: 'RS256', typ: 'JWT', kid: 'k1' })}.${base64UrlJson({ sub: 'fb1' })}.sig`;
  await assert.rejects(
    () => verifyBearerToken(rs256Token, { firebaseAuth: mockFbAuth, jwtSecret: secret }),
    /Firebase ID token has expired/i
  );
  assert.equal(fbCalled, 1);

  // 3. cleanUid guard: stripping 'firebase_' from 'firebase_' does not produce empty string
  const verifiedEdgeUid = await verifyBearerToken('opaque_fb_tok', { firebaseAuth: mockFbAuth, jwtSecret: secret });
  assert.equal(verifiedEdgeUid.cleanUid, 'firebase_');

  // 4. signServerToken validates positive finite expiresInSeconds
  assert.throws(() => signServerToken({ uid: 'u1' }, { jwtSecret: secret, expiresInSeconds: 0 }), /positive finite/i);
  assert.throws(() => signServerToken({ uid: 'u1' }, { jwtSecret: secret, expiresInSeconds: -5 }), /positive finite/i);
  assert.throws(() => signServerToken({ uid: 'u1' }, { jwtSecret: secret, expiresInSeconds: NaN }), /positive finite/i);

  // 5. buildVerifiedFallbackUser always assigns 'CUSTOMER' regardless of authSource
  const jwtFallback = buildVerifiedFallbackUser({
    uid: 'u_jwt',
    cleanUid: 'u_jwt',
    email: 'a@b.com',
    name: 'Jwt User',
    role: 'ADMIN',
    authSource: 'jwt',
  });
  assert.equal(jwtFallback.role, 'CUSTOMER');

  // 6. sendAuthError does not leak internal error message in 500 body
  const errRes = createMockRes();
  sendAuthError(errRes, new Error('ECONNREFUSED postgresql://internal:5432/db'));
  assert.equal(errRes.statusCode, 500);
  assert.equal(errRes.body.success, false);
  assert.equal(errRes.body.error, 'Authentication verification failed');
  assert.equal(errRes.body.details, undefined);
});

test('verifyAuth & verifyFirebaseAuth: missing DB profile with privileged HS256 JWT role resolves strictly to CUSTOMER, blocks deleted/deactivated accounts', async () => {
  const secret = 'least-privilege-secret';
  const adminRoleJwt = createSignedHs256Jwt(
    { uid: 'unregistered_1', email: 'ghost@example.com', role: 'ADMIN', exp: Math.floor(Date.now() / 1000) + 300 },
    secret
  );
  const logisticsRoleJwt = createSignedHs256Jwt(
    { uid: 'unregistered_2', email: 'ghost2@example.com', role: 'LOGISTICS_MANAGER', exp: Math.floor(Date.now() / 1000) + 300 },
    secret
  );

  // 1. verifyAuth with null DB profile -> role MUST be CUSTOMER (never ADMIN)
  await withMockedAuthEnv(
    { firebaseAuth: null, jwtSecret: secret, profileFindFirst: async () => null },
    async () => {
      const req = { headers: { authorization: `Bearer ${adminRoleJwt}` } };
      const res = createMockRes();
      let nextCalled = false;
      await verifyAuth(req, res, () => {
        nextCalled = true;
      });
      assert.equal(nextCalled, true);
      assert.equal(req.user.role, 'CUSTOMER');
    }
  );

  // 2. verifyFirebaseAuth with null DB profile -> role MUST be CUSTOMER (never ADMIN/LOGISTICS_MANAGER)
  await withMockedAuthEnv(
    { firebaseAuth: null, jwtSecret: secret, profileFindUnique: async () => null },
    async () => {
      const req = { headers: { authorization: `Bearer ${logisticsRoleJwt}` } };
      const res = createMockRes();
      let nextCalled = false;
      await verifyFirebaseAuth(req, res, () => {
        nextCalled = true;
      });
      assert.equal(nextCalled, true);
      assert.equal(req.user.role, 'CUSTOMER');
    }
  );

  // 3. verifyAuth rejects isDeleted: true with 403
  await withMockedAuthEnv(
    {
      firebaseAuth: null,
      jwtSecret: secret,
      profileFindFirst: async () => ({ id: 'unregistered_1', role: 'CUSTOMER', isActive: true, isDeleted: true }),
    },
    async () => {
      const req = { headers: { authorization: `Bearer ${adminRoleJwt}` } };
      const res = createMockRes();
      let nextCalled = false;
      await verifyAuth(req, res, () => {
        nextCalled = true;
      });
      assert.equal(nextCalled, false);
      assert.equal(res.statusCode, 403);
      assert.equal(req.user, undefined);
    }
  );

  // 4. verifyFirebaseAuth rejects isActive: false and isDeleted: true with 403
  for (const flags of [
    { isActive: false, isDeleted: false },
    { isActive: true, isDeleted: true },
  ]) {
    await withMockedAuthEnv(
      {
        firebaseAuth: null,
        jwtSecret: secret,
        profileFindUnique: async () => ({ id: 'unregistered_2', role: 'DRIVER', ...flags }),
      },
      async () => {
        const req = { headers: { authorization: `Bearer ${logisticsRoleJwt}` } };
        const res = createMockRes();
        let nextCalled = false;
        await verifyFirebaseAuth(req, res, () => {
          nextCalled = true;
        });
        assert.equal(nextCalled, false);
        assert.equal(res.statusCode, 403);
        assert.equal(req.user, undefined);
      }
    );
  }
});

test('verifyAuth: deterministic ID lookup precedes email fallback and rejects unverified Firebase email matching', async () => {
  const secret = 'email-lookup-test-secret';
  const queriesSeen = [];

  // 1. Unverified Firebase email (email_verified missing/false) MUST NOT trigger email fallback
  await withMockedAuthEnv(
    {
      firebaseAuth: {
        verifyIdToken: async () => ({
          uid: 'attacker_uid',
          email: 'victim-admin@example.com',
          email_verified: false,
        }),
      },
      profileFindFirst: async (args) => {
        queriesSeen.push(args.where);
        if (args.where?.email) {
          return { id: 'victim_admin', email: 'victim-admin@example.com', role: 'ADMIN', isActive: true };
        }
        return null;
      },
    },
    async () => {
      const req = { headers: { authorization: 'Bearer unverified_email_fb_tok' } };
      const res = createMockRes();
      let nextCalled = false;
      await verifyAuth(req, res, () => {
        nextCalled = true;
      });
      assert.equal(nextCalled, true);
      assert.equal(req.user.id, 'attacker_uid');
      assert.equal(req.user.role, 'CUSTOMER');
      assert.equal(queriesSeen.length, 1, 'Must only query by ID when Firebase email is unverified');
      assert.deepEqual(queriesSeen[0], { id: { in: ['attacker_uid'] } });
    }
  );

  // 2. Verified Firebase email (email_verified: true) falls back to case-insensitive email match when ID not found
  queriesSeen.length = 0;
  await withMockedAuthEnv(
    {
      firebaseAuth: {
        verifyIdToken: async () => ({
          uid: 'firebase_new_uid',
          email: 'Verified.Admin@Example.com',
          email_verified: true,
        }),
      },
      profileFindFirst: async (args) => {
        queriesSeen.push(args.where);
        if (args.where?.email) {
          return { id: 'existing_admin_id', email: 'verified.admin@example.com', role: 'ADMIN', isActive: true, isDeleted: false };
        }
        return null;
      },
    },
    async () => {
      const req = { headers: { authorization: 'Bearer verified_email_fb_tok' } };
      const res = createMockRes();
      let nextCalled = false;
      await verifyAuth(req, res, () => {
        nextCalled = true;
      });
      assert.equal(nextCalled, true);
      assert.equal(req.user.id, 'existing_admin_id');
      assert.equal(req.user.role, 'ADMIN');
      assert.equal(queriesSeen.length, 2);
      assert.deepEqual(queriesSeen[0], { id: { in: ['firebase_new_uid', 'new_uid'] } });
      assert.deepEqual(queriesSeen[1], { email: { equals: 'Verified.Admin@Example.com', mode: 'insensitive' } });
    }
  );

  // 3. Server-signed HS256 JWT also permits deterministic email fallback when ID lookup misses
  queriesSeen.length = 0;
  const jwt = createSignedHs256Jwt(
    { uid: 'jwt_alias_id', email: 'User@Example.com', exp: Math.floor(Date.now() / 1000) + 300 },
    secret
  );
  await withMockedAuthEnv(
    {
      firebaseAuth: null,
      jwtSecret: secret,
      profileFindFirst: async (args) => {
        queriesSeen.push(args.where);
        if (args.where?.email) {
          return { id: 'real_user_id', email: 'user@example.com', role: 'RESELLER', isActive: true, isDeleted: false };
        }
        return null;
      },
    },
    async () => {
      const req = { headers: { authorization: `Bearer ${jwt}` } };
      const res = createMockRes();
      let nextCalled = false;
      await verifyAuth(req, res, () => {
        nextCalled = true;
      });
      assert.equal(nextCalled, true);
      assert.equal(req.user.id, 'real_user_id');
      assert.equal(req.user.role, 'RESELLER');
      assert.equal(queriesSeen.length, 2);
    }
  );
});

test('verifySupplier & verifySupplierSse: impersonation isolation, parent owner gates, and SSE route mounting', async () => {
  const secret = 'supplier-isolation-secret';
  const ownerProfile = {
    id: 'sup_owner_own',
    email: 'own@store.com',
    fullName: 'Owner',
    storeName: 'Own Store',
    phone: '9111111111',
    role: 'SUPPLIER',
    supplierRole: 'OWNER',
    permissions: [],
    parentSupplierId: null,
    approvalStatus: 'APPROVED',
    rejectionReason: null,
    isActive: true,
    isDeleted: false,
  };
  const staffProfile = {
    ...ownerProfile,
    id: 'sup_staff_own',
    supplierRole: 'CATALOG_STAFF',
    parentSupplierId: 'sup_owner_own',
  };
  const superAdminProfile = {
    ...ownerProfile,
    id: 'sup_super_admin',
    supplierRole: 'SUPPLIER_SUPER_ADMIN',
  };

  // 1. Non-SUPPLIER_SUPER_ADMIN sending x-impersonate-supplier-id or ?supplierId stays bound to own store
  for (const [label, profile, tokenUid] of [
    ['OWNER', ownerProfile, 'sup_owner_own'],
    ['CATALOG_STAFF', staffProfile, 'sup_staff_own'],
  ]) {
    const tok = createSignedHs256Jwt({ uid: tokenUid, exp: Math.floor(Date.now() / 1000) + 300 }, secret);
    await withMockedAuthEnv(
      {
        firebaseAuth: null,
        jwtSecret: secret,
        profileFindUnique: async ({ where }) => (where.id === tokenUid ? profile : ownerProfile),
        profileFindFirst: async () => {
          throw new Error(`profileFindFirst must not run impersonation lookup for ${label}`);
        },
      },
      async () => {
        const req = {
          method: 'GET',
          headers: {
            authorization: `Bearer ${tok}`,
            'x-impersonate-supplier-id': 'victim_store_99',
          },
          query: { supplierId: 'victim_store_99' },
        };
        const res = createMockRes();
        let nextCalled = false;
        await verifySupplier(req, res, () => {
          nextCalled = true;
        });
        assert.equal(nextCalled, true);
        assert.equal(req.supplierId, 'sup_owner_own', `${label} must remain scoped to own store`);
        assert.equal(req.impersonatedStoreId, null);
      }
    );
  }

  // 2. SUPPLIER_SUPER_ADMIN trying to impersonate another SUPPLIER_SUPER_ADMIN or missing store -> 404
  const superTok = createSignedHs256Jwt({ uid: 'sup_super_admin', exp: Math.floor(Date.now() / 1000) + 300 }, secret);
  for (const targetResult of [
    null,
    { id: 'sup_super_admin_2', supplierRole: 'SUPPLIER_SUPER_ADMIN', isActive: true },
  ]) {
    await withMockedAuthEnv(
      {
        firebaseAuth: null,
        jwtSecret: secret,
        profileFindUnique: async () => superAdminProfile,
        profileFindFirst: async () => targetResult,
      },
      async () => {
        const req = {
          method: 'GET',
          headers: {
            authorization: `Bearer ${superTok}`,
            'x-impersonate-supplier-id': 'other_id',
          },
          query: {},
        };
        const res = createMockRes();
        let nextCalled = false;
        await verifySupplier(req, res, () => {
          nextCalled = true;
        });
        assert.equal(nextCalled, false);
        assert.equal(res.statusCode, 404);
      }
    );
  }

  // 3. Standard verifySupplier ignores ?supplierId even for SUPPLIER_SUPER_ADMIN, whereas verifySupplierSse GET honors ?supplierId
  await withMockedAuthEnv(
    {
      firebaseAuth: null,
      jwtSecret: secret,
      profileFindUnique: async () => superAdminProfile,
      profileFindFirst: async () => ({
        id: 'sup_target_sse',
        fullName: 'Target',
        storeName: 'Target SSE',
        email: 't@s.com',
        supplierRole: 'OWNER',
        isActive: true,
      }),
    },
    async () => {
      const restReq = {
        method: 'GET',
        headers: { authorization: `Bearer ${superTok}` },
        query: { supplierId: 'sup_target_sse' },
      };
      const restRes = createMockRes();
      let restNext = false;
      await verifySupplier(restReq, restRes, () => {
        restNext = true;
      });
      assert.equal(restNext, true);
      assert.equal(restReq.supplierId, 'sup_super_admin', 'Standard REST verifySupplier must ignore ?supplierId');
      assert.equal(restReq.impersonatedStoreId, null);

      const sseReq = {
        method: 'GET',
        headers: {},
        query: { token: superTok, supplierId: 'sup_target_sse' },
      };
      const sseRes = createMockRes();
      let sseNext = false;
      await verifySupplierSse(sseReq, sseRes, () => {
        sseNext = true;
      });
      assert.equal(sseNext, true);
      assert.equal(sseReq.supplierId, 'sup_target_sse');
      assert.equal(sseReq.impersonatedStoreId, 'sup_target_sse');
    }
  );

  // 4. Staff rejected with 403 when parentSupplierId owner is PENDING, REJECTED, isActive: false, or isDeleted: true
  const staffTok = createSignedHs256Jwt({ uid: 'sup_staff_own', exp: Math.floor(Date.now() / 1000) + 300 }, secret);
  for (const parentVariant of [
    { approvalStatus: 'PENDING' },
    { approvalStatus: 'REJECTED', rejectionReason: 'Docs invalid' },
    { isActive: false },
    { isDeleted: true },
  ]) {
    await withMockedAuthEnv(
      {
        firebaseAuth: null,
        jwtSecret: secret,
        profileFindUnique: async ({ where }) => {
          if (where.id === 'sup_staff_own') return staffProfile;
          if (where.id === 'sup_owner_own') return { ...ownerProfile, ...parentVariant };
          return null;
        },
      },
      async () => {
        const req = { method: 'GET', headers: { authorization: `Bearer ${staffTok}` }, query: {} };
        const res = createMockRes();
        let nextCalled = false;
        await verifySupplier(req, res, () => {
          nextCalled = true;
        });
        assert.equal(nextCalled, false);
        assert.equal(res.statusCode, 403);
      }
    );
  }

  // 5. Verify supplier.routes.js mounts GET /orders/live-stream with verifySupplierSse before router.use(verifySupplier)
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const supplierRoutesSrc = fs.readFileSync(
    path.resolve(__dirname, '../src/routes/supplier.routes.js'),
    'utf8'
  );
  const sseMount = "router.get('/orders/live-stream', verifySupplierSse, requireSupplierPermission('orders'), streamSupplierOrders)";
  const restMount = 'router.use(verifySupplier)';
  const sseIdx = supplierRoutesSrc.indexOf(sseMount);
  const restIdx = supplierRoutesSrc.indexOf(restMount);
  assert.ok(sseIdx >= 0, 'Expected GET /orders/live-stream to mount verifySupplierSse');
  assert.ok(restIdx > sseIdx, 'Expected /orders/live-stream to be mounted before router.use(verifySupplier)');
  assert.equal(
    supplierRoutesSrc.match(/\/orders\/live-stream/g)?.length,
    1,
    'Expected /orders/live-stream to be declared exactly once'
  );
});
