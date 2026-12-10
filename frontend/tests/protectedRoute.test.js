import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FRONTEND_DIR = path.resolve(__dirname, '..');

function makeStorage(initial = {}) {
  const map = new Map(
    Object.entries(initial).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)])
  );
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, val) {
      map.set(key, String(val));
    },
    removeItem(key) {
      map.delete(key);
    },
  };
}

const routeAccessPath = path.join(FRONTEND_DIR, 'src/utils/routeAccess.js');

test('routeAccess helper module exists and exports evaluateProtectedRouteAccess', async () => {
  assert.equal(fs.existsSync(routeAccessPath), true, 'src/utils/routeAccess.js must exist');
  const mod = await import('../src/utils/routeAccess.js');
  assert.equal(typeof mod.evaluateProtectedRouteAccess, 'function');
  assert.equal(typeof mod.deriveLoginRedirectPath, 'function');
});

test('Bug 1: missing role prop with allowedRoles never silently defaults to customer portal', async () => {
  const { evaluateProtectedRouteAccess } = await import('../src/utils/routeAccess.js');

  const adminRes = evaluateProtectedRouteAccess({
    allowedRoles: ['ADMIN'],
    pathname: '/admin',
    storage: makeStorage(),
  });
  assert.equal(adminRes.allowed, false);
  assert.equal(adminRes.isLoading, false);
  assert.ok(adminRes.redirectTo.startsWith('/admin/auth/login?redirect='), `Expected /admin/auth/login, got ${adminRes.redirectTo}`);
  assert.equal(adminRes.redirectTo.includes('role=customer'), false);

  const supplierRes = evaluateProtectedRouteAccess({
    allowedRoles: ['SUPPLIER'],
    pathname: '/supplier/orders',
    storage: makeStorage(),
  });
  assert.equal(supplierRes.allowed, false);
  assert.ok(supplierRes.redirectTo.startsWith('/supplier/auth/login?redirect='), `Expected /supplier/auth/login, got ${supplierRes.redirectTo}`);

  const logisticsRes = evaluateProtectedRouteAccess({
    allowedRoles: ['ADMIN', 'LOGISTICS_MANAGER'],
    pathname: '/logistics',
    search: '?tab=fleet',
    storage: makeStorage(),
  });
  assert.equal(logisticsRes.allowed, false);
  assert.equal(logisticsRes.redirectTo, '/logistics/login?redirect=%2Flogistics%3Ftab%3Dfleet');

  const riderRes = evaluateProtectedRouteAccess({
    allowedRoles: ['DRIVER', 'ADMIN', 'LOGISTICS_MANAGER'],
    pathname: '/rider',
    storage: makeStorage(),
  });
  assert.equal(riderRes.allowed, false);
  assert.equal(riderRes.redirectTo, '/rider/login?redirect=%2Frider');

  const dropshipRes = evaluateProtectedRouteAccess({
    allowedRoles: ['DROPSHIPPER'],
    pathname: '/dropshipper-dashboard',
    storage: makeStorage(),
  });
  assert.equal(dropshipRes.allowed, false);
  assert.equal(dropshipRes.redirectTo, '/dropshipper-login?redirect=%2Fdropshipper-dashboard');
});

test('Bug 2: currentUser === null + customer session/token cannot bypass allowedRoles on Admin/Supplier/Logistics/Rider', async () => {
  const { evaluateProtectedRouteAccess } = await import('../src/utils/routeAccess.js');
  const customerStorage = makeStorage({
    mshoppy_customer_user: { id: 'cust-1', email: 'c@example.com', role: 'CUSTOMER' },
    mshoppy_customer_token: 'customer-jwt-token',
  });

  const adminCheck = evaluateProtectedRouteAccess({
    allowedRoles: ['ADMIN'],
    reduxUser: null,
    isReduxAuth: false,
    pathname: '/admin',
    storage: customerStorage,
  });
  assert.equal(adminCheck.allowed, false);
  assert.ok(adminCheck.redirectTo.startsWith('/admin/auth/login'));

  const supplierCheck = evaluateProtectedRouteAccess({
    allowedRoles: ['SUPPLIER', 'SUPPLIER_SUPER_ADMIN'],
    redirectTo: '/supplier/auth/login',
    reduxUser: null,
    isReduxAuth: false,
    pathname: '/supplier/dashboard',
    storage: customerStorage,
  });
  assert.equal(supplierCheck.allowed, false);
  assert.equal(supplierCheck.redirectTo, '/supplier/auth/login?redirect=%2Fsupplier%2Fdashboard');

  const logisticsCheck = evaluateProtectedRouteAccess({
    allowedRoles: ['ADMIN', 'LOGISTICS_MANAGER', 'LOGISTICS_ADMIN', 'WAREHOUSE_MANAGER'],
    redirectTo: '/logistics/login',
    reduxUser: null,
    isReduxAuth: false,
    pathname: '/logistics',
    storage: customerStorage,
  });
  assert.equal(logisticsCheck.allowed, false);

  const riderCheck = evaluateProtectedRouteAccess({
    allowedRoles: ['DRIVER', 'RIDER', 'ADMIN', 'LOGISTICS_MANAGER'],
    redirectTo: '/rider/login',
    reduxUser: null,
    isReduxAuth: false,
    pathname: '/rider',
    storage: customerStorage,
  });
  assert.equal(riderCheck.allowed, false);

  const dropshipCheck = evaluateProtectedRouteAccess({
    role: 'dropshipper',
    reduxUser: null,
    isReduxAuth: false,
    pathname: '/dropshipper-dashboard',
    storage: customerStorage,
  });
  assert.equal(dropshipCheck.allowed, false);

  // Legitimate customer route still succeeds with persisted customer session + token even before Redux hydrates
  const customerOrdersCheck = evaluateProtectedRouteAccess({
    role: 'customer',
    reduxUser: null,
    isReduxAuth: false,
    pathname: '/orders',
    storage: customerStorage,
  });
  assert.equal(customerOrdersCheck.allowed, true);
  assert.equal(customerOrdersCheck.resolvedRole, 'CUSTOMER');
});

test('Token verification: rejects sessions missing a portal-appropriate token and blocks cross-portal token reuse', async () => {
  const { evaluateProtectedRouteAccess } = await import('../src/utils/routeAccess.js');

  // Redux admin user without any token
  const adminNoToken = evaluateProtectedRouteAccess({
    allowedRoles: ['ADMIN'],
    reduxUser: { id: 'adm-1', role: 'ADMIN' },
    isReduxAuth: true,
    pathname: '/admin',
    storage: makeStorage(),
  });
  assert.equal(adminNoToken.allowed, false);
  assert.equal(adminNoToken.reason, 'MISSING_TOKEN');

  // Redux admin user with ONLY a customer token must be rejected
  const adminWithCustomerToken = evaluateProtectedRouteAccess({
    allowedRoles: ['ADMIN'],
    reduxUser: { id: 'adm-1', role: 'ADMIN' },
    isReduxAuth: true,
    pathname: '/admin',
    storage: makeStorage({ mshoppy_customer_token: 'cust-tok-only' }),
  });
  assert.equal(adminWithCustomerToken.allowed, false);

  // Persisted supplier user without supplier token (even if customer token exists) must be rejected
  const supplierNoToken = evaluateProtectedRouteAccess({
    allowedRoles: ['SUPPLIER'],
    reduxUser: null,
    pathname: '/supplier/dashboard',
    storage: makeStorage({
      meesho_supplier_user: { id: 'sup-1', role: 'SUPPLIER', supplierRole: 'OWNER' },
      mshoppy_customer_token: 'cust-tok-only',
    }),
  });
  assert.equal(supplierNoToken.allowed, false);

  // Persisted dropshipper user without dropshipper token must be rejected
  const dropshipNoToken = evaluateProtectedRouteAccess({
    role: 'dropshipper',
    reduxUser: null,
    pathname: '/dropshipper-dashboard',
    storage: makeStorage({
      meesho_dropshipper_session: {
        isLoggedIn: true,
        role: 'DROPSHIPPER',
        dropshipperId: 'd-1',
        expiresAt: Date.now() + 60_000,
        rememberMe: true,
      },
    }),
  });
  assert.equal(dropshipNoToken.allowed, false);

  // Valid Redux admin WITH adminToken is allowed
  const validAdmin = evaluateProtectedRouteAccess({
    allowedRoles: ['ADMIN'],
    reduxUser: { id: 'adm-1', role: 'ADMIN' },
    isReduxAuth: true,
    pathname: '/admin',
    storage: makeStorage({ adminToken: 'admin-jwt-123' }),
  });
  assert.equal(validAdmin.allowed, true);

  // Firebase asyncToken for customer identity cannot validate a mismatched supplier user lacking supplier token
  const mismatchedFirebaseToken = evaluateProtectedRouteAccess({
    allowedRoles: ['SUPPLIER'],
    reduxUser: null,
    pathname: '/supplier/dashboard',
    asyncToken: 'customer-fb-id-token',
    firebaseUser: { uid: 'cust-fb-1', email: 'cust@example.com' },
    storage: makeStorage({
      meesho_supplier_user: { id: 'sup-1', email: 'sup@factory.com', role: 'SUPPLIER', supplierRole: 'OWNER' },
      mshoppy_customer_user: { id: 'cust-fb-1', email: 'cust@example.com', role: 'CUSTOMER' },
      mshoppy_customer_token: 'cust-tok',
    }),
  });
  assert.equal(mismatchedFirebaseToken.allowed, false);

  // Firebase asyncToken matching Logistics Manager identity validates cleanly
  const matchedFirebaseToken = evaluateProtectedRouteAccess({
    allowedRoles: ['ADMIN', 'LOGISTICS_MANAGER'],
    reduxUser: { id: 'hub-1', email: 'hub@mshoppy.in', role: 'LOGISTICS_MANAGER' },
    isReduxAuth: true,
    pathname: '/logistics',
    asyncToken: 'hub-fb-id-token',
    firebaseUser: { uid: 'hub-1', email: 'hub@mshoppy.in' },
    storage: makeStorage(),
  });
  assert.equal(matchedFirebaseToken.allowed, true);
});

test('Hydration & missing role: never grants access when role is missing or while hydrating without verified sync session', async () => {
  const { evaluateProtectedRouteAccess } = await import('../src/utils/routeAccess.js');

  const missingRoleRedux = evaluateProtectedRouteAccess({
    role: 'customer',
    reduxUser: { id: 'u-1', email: 'norole@example.com' },
    isReduxAuth: true,
    pathname: '/orders',
    storage: makeStorage({ mshoppy_customer_token: 'cust-tok' }),
  });
  assert.equal(missingRoleRedux.allowed, false);

  const missingRoleStorage = evaluateProtectedRouteAccess({
    allowedRoles: ['CUSTOMER'],
    reduxUser: null,
    pathname: '/orders',
    storage: makeStorage({
      mshoppy_customer_user: { id: 'u-1' },
      mshoppy_customer_token: 'cust-tok',
    }),
  });
  assert.equal(missingRoleStorage.allowed, false);

  // Hydrating state shows loading spinner and NEVER grants access prematurely
  const hydrating = evaluateProtectedRouteAccess({
    allowedRoles: ['ADMIN', 'LOGISTICS_MANAGER'],
    reduxUser: { id: 'log-1', role: 'LOGISTICS_MANAGER' },
    isReduxAuth: true,
    isHydrating: true,
    pathname: '/logistics',
    storage: makeStorage(),
  });
  assert.equal(hydrating.allowed, false);
  assert.equal(hydrating.isLoading, true);
  assert.equal(hydrating.redirectTo, null);

  // Once hydrated with Firebase asyncToken, Logistics Manager is granted access
  const hydrated = evaluateProtectedRouteAccess({
    allowedRoles: ['ADMIN', 'LOGISTICS_MANAGER'],
    reduxUser: { id: 'log-1', role: 'LOGISTICS_MANAGER' },
    isReduxAuth: true,
    isHydrating: false,
    asyncToken: 'firebase-id-token-xyz',
    pathname: '/logistics',
    storage: makeStorage(),
  });
  assert.equal(hydrated.allowed, true);
  assert.equal(hydrated.isLoading, false);
});

test('Role equivalences & portal sub-roles: staff/managers allowed on own portals, cross-portal strictly blocked', async () => {
  const { evaluateProtectedRouteAccess } = await import('../src/utils/routeAccess.js');

  // 1. SUPER_ADMIN satisfies ADMIN
  assert.equal(
    evaluateProtectedRouteAccess({
      allowedRoles: ['ADMIN'],
      reduxUser: { id: 'sa-1', role: 'SUPER_ADMIN' },
      isReduxAuth: true,
      storage: makeStorage({ adminToken: 'adm-tok' }),
    }).allowed,
    true
  );

  // 2. Supplier sub-roles satisfy SUPPLIER routes
  for (const subRole of ['OWNER', 'SUPPLIER_SUPER_ADMIN', 'CATALOG_STAFF', 'ORDER_STAFF', 'FINANCE_STAFF', 'DISPATCH_STAFF', 'CATALOG_EXECUTIVE', 'FINANCE_ACCOUNTS']) {
    const res = evaluateProtectedRouteAccess({
      allowedRoles: ['SUPPLIER', 'SUPPLIER_SUPER_ADMIN'],
      reduxUser: null,
      pathname: '/supplier/dashboard',
      storage: makeStorage({
        meesho_supplier_user: { id: `sup-${subRole}`, role: 'SUPPLIER', supplierRole: subRole },
        meesho_supplier_token: 'sup-tok',
      }),
    });
    assert.equal(res.allowed, true, `Supplier sub-role ${subRole} should access /supplier/dashboard`);
  }

  // 3. Only SUPPLIER_SUPER_ADMIN can access super-admin route; OWNER / CATALOG_STAFF blocked
  assert.equal(
    evaluateProtectedRouteAccess({
      allowedRoles: ['SUPPLIER_SUPER_ADMIN'],
      storage: makeStorage({
        meesho_supplier_user: { id: 'sup-sa', role: 'SUPPLIER', supplierRole: 'SUPPLIER_SUPER_ADMIN' },
        meesho_supplier_token: 'sup-tok',
      }),
    }).allowed,
    true
  );
  assert.equal(
    evaluateProtectedRouteAccess({
      allowedRoles: ['SUPPLIER_SUPER_ADMIN'],
      storage: makeStorage({
        meesho_supplier_user: { id: 'sup-owner', role: 'SUPPLIER', supplierRole: 'OWNER' },
        meesho_supplier_token: 'sup-tok',
      }),
    }).allowed,
    false
  );

  // Website ADMIN cannot enter SUPPLIER portal
  assert.equal(
    evaluateProtectedRouteAccess({
      allowedRoles: ['SUPPLIER'],
      reduxUser: { id: 'adm-1', role: 'ADMIN' },
      isReduxAuth: true,
      storage: makeStorage({ adminToken: 'adm-tok' }),
    }).allowed,
    false
  );

  // 4. RESELLER <-> AFFILIATE equivalence
  assert.equal(
    evaluateProtectedRouteAccess({
      allowedRoles: ['RESELLER', 'AFFILIATE'],
      storage: makeStorage({
        mshoppy_reseller_user: { id: 'r1', role: 'RESELLER' },
        mshoppy_reseller_token: 'res-tok',
      }),
    }).allowed,
    true
  );
  assert.equal(
    evaluateProtectedRouteAccess({
      allowedRoles: ['RESELLER'],
      storage: makeStorage({
        mshoppy_affiliate_user: { id: 'a1', role: 'AFFILIATE' },
        mshoppy_affiliate_token: 'aff-tok',
      }),
    }).allowed,
    true
  );
  // Strict reseller/affiliate-only guard blocks CUSTOMER unless CUSTOMER is explicitly in allowedRoles
  assert.equal(
    evaluateProtectedRouteAccess({
      allowedRoles: ['RESELLER', 'AFFILIATE'],
      storage: makeStorage({
        mshoppy_customer_user: { id: 'c1', role: 'CUSTOMER' },
        mshoppy_customer_token: 'cust-tok',
      }),
    }).allowed,
    false
  );

  // 5. LOGISTICS_MANAGER <-> LOGISTICS_ADMIN <-> WAREHOUSE_MANAGER
  for (const logRole of ['LOGISTICS_MANAGER', 'LOGISTICS_ADMIN', 'WAREHOUSE_MANAGER']) {
    assert.equal(
      evaluateProtectedRouteAccess({
        allowedRoles: ['ADMIN', 'LOGISTICS_MANAGER'],
        reduxUser: { id: `l-${logRole}`, role: logRole },
        isReduxAuth: true,
        asyncToken: 'fb-tok',
        storage: makeStorage(),
      }).allowed,
      true,
      `${logRole} should access /logistics`
    );
  }

  // 6. RIDER <-> DRIVER equivalence, and DRIVER blocked from /logistics & /admin
  for (const riderRole of ['DRIVER', 'RIDER']) {
    assert.equal(
      evaluateProtectedRouteAccess({
        allowedRoles: ['DRIVER', 'ADMIN', 'LOGISTICS_MANAGER'],
        reduxUser: { id: `r-${riderRole}`, role: riderRole },
        isReduxAuth: true,
        asyncToken: 'fb-tok',
        storage: makeStorage(),
      }).allowed,
      true
    );
    assert.equal(
      evaluateProtectedRouteAccess({
        allowedRoles: ['ADMIN', 'LOGISTICS_MANAGER'],
        reduxUser: { id: `r-${riderRole}`, role: riderRole },
        isReduxAuth: true,
        asyncToken: 'fb-tok',
        storage: makeStorage(),
      }).allowed,
      false
    );
  }
});

test('Dropshipper guard: enforces token, session expiry, temp session marker, dropshipper_user fallback, and KYC gate', async () => {
  const { evaluateProtectedRouteAccess } = await import('../src/utils/routeAccess.js');

  // Pending KYC blocked when requiresKyc=true, allowed when requiresKyc=false
  const pendingSession = {
    isLoggedIn: true,
    role: 'DROPSHIPPER',
    dropshipperId: 'dsp-1',
    kycStatus: 'PENDING',
    rememberMe: true,
    expiresAt: Date.now() + 60_000,
    token: 'dsp-tok',
  };
  const dashRes = evaluateProtectedRouteAccess({
    role: 'dropshipper',
    requiresKyc: false,
    pathname: '/dropshipper-dashboard',
    storage: makeStorage({ meesho_dropshipper_session: pendingSession, dropshipperToken: 'dsp-tok' }),
  });
  assert.equal(dashRes.allowed, true);

  const settleBlocked = evaluateProtectedRouteAccess({
    role: 'dropshipper',
    requiresKyc: true,
    pathname: '/dropshipper-settlements',
    storage: makeStorage({ meesho_dropshipper_session: pendingSession, dropshipperToken: 'dsp-tok' }),
  });
  assert.equal(settleBlocked.allowed, false);
  assert.equal(settleBlocked.requiresKycBlock, true);

  // Approved KYC allowed
  const approvedRes = evaluateProtectedRouteAccess({
    role: 'dropshipper',
    requiresKyc: true,
    pathname: '/dropshipper-settlements',
    storage: makeStorage({
      meesho_dropshipper_session: { ...pendingSession, kycStatus: 'APPROVED', isKycApproved: true },
      dropshipperToken: 'dsp-tok',
    }),
  });
  assert.equal(approvedRes.allowed, true);

  // Expired session rejected
  const expiredRes = evaluateProtectedRouteAccess({
    role: 'dropshipper',
    pathname: '/dropshipper-dashboard',
    storage: makeStorage({
      meesho_dropshipper_session: { ...pendingSession, expiresAt: Date.now() - 1000 },
      dropshipperToken: 'dsp-tok',
    }),
  });
  assert.equal(expiredRes.allowed, false);

  // Temporary session without sessionStorage marker rejected
  const closedTempRes = evaluateProtectedRouteAccess({
    role: 'dropshipper',
    pathname: '/dropshipper-dashboard',
    storage: makeStorage({
      meesho_dropshipper_session: { ...pendingSession, rememberMe: false },
      dropshipperToken: 'dsp-tok',
    }),
    sessionStore: makeStorage(),
  });
  assert.equal(closedTempRes.allowed, false);

  // dropshipper_user fallback with dropshipperToken works
  const altUserRes = evaluateProtectedRouteAccess({
    allowedRoles: ['DROPSHIPPER'],
    pathname: '/dropshipper-dashboard',
    storage: makeStorage({
      dropshipper_user: { id: 'dsp-2', role: 'DROPSHIPPER', kycStatus: 'APPROVED' },
      dropshipperToken: 'dsp-tok-2',
    }),
  });
  assert.equal(altUserRes.allowed, true);
});

test('ProtectedRoute.jsx and App.jsx enforce portal guards across all sensitive routes while keeping public auth/landing/tracking public', () => {
  const protectedRouteSrc = fs.readFileSync(path.join(FRONTEND_DIR, 'src/components/ProtectedRoute.jsx'), 'utf8');
  assert.equal(protectedRouteSrc.includes("role = 'customer'"), false, 'ProtectedRoute must not silently default role to customer');
  assert.equal(protectedRouteSrc.includes('evaluateProtectedRouteAccess'), true, 'ProtectedRoute must delegate to evaluateProtectedRouteAccess');

  const appSrc = fs.readFileSync(path.join(FRONTEND_DIR, 'src/App.jsx'), 'utf8');

  // Extract the <Routes>...</Routes> section and build a map of every route path -> whether it is guarded by ProtectedRoute
  const routesStart = appSrc.indexOf('<Routes>');
  const routesEnd = appSrc.indexOf('</Routes>');
  assert.ok(routesStart !== -1 && routesEnd !== -1, 'App.jsx must contain <Routes>...</Routes>');
  const routesSrc = appSrc.slice(routesStart, routesEnd);

  // Split out layout-protected blocks: <Route element={<ProtectedRoute ...>}> ... </Route>
  const layoutProtectedBlocks = [];
  const layoutRegex = /<Route\s+element=\{\s*<ProtectedRoute([\s\S]*?)\/>\s*\}\s*>([\s\S]*?)<\/Route>/g;
  let match;
  let strippedFromLayout = routesSrc;
  while ((match = layoutRegex.exec(routesSrc)) !== null) {
    layoutProtectedBlocks.push({ props: match[1], body: match[2] });
    strippedFromLayout = strippedFromLayout.replace(match[0], '');
  }

  // Also capture inline-protected routes: <Route path="..." element={<ProtectedRoute ...>...</ProtectedRoute>} />
  const inlineProtectedRoutes = [];
  const inlineRegex = /<Route\s+path="([^"]+)"(?:(?!<Route\b)[\s\S])*?<ProtectedRoute([\s\S]*?)>(?:(?!<Route\b)[\s\S])*?<\/ProtectedRoute>(?:(?!<Route\b)[\s\S])*?\/>/g;
  const inlineBase = strippedFromLayout;
  for (const m of inlineBase.matchAll(inlineRegex)) {
    inlineProtectedRoutes.push({ path: m[1], props: m[2] });
    strippedFromLayout = strippedFromLayout.replace(m[0], '');
  }

  const protectedPaths = new Map();
  for (const block of layoutProtectedBlocks) {
    const pathMatches = [...block.body.matchAll(/<Route[\s\S]*?path="([^"]+)"/g)];
    for (const pm of pathMatches) {
      protectedPaths.set(pm[1], block.props);
    }
  }
  for (const r of inlineProtectedRoutes) {
    protectedPaths.set(r.path, r.props);
  }

  const unprotectedPaths = new Set();
  for (const pm of strippedFromLayout.matchAll(/<Route[\s\S]*?path="([^"]+)"/g)) {
    unprotectedPaths.add(pm[1]);
  }

  // Verify every sensitive portal route is protected (and NOT left unprotected)
  const expectedProtectedPaths = [
    // Supplier workspace
    '/supplier/dashboard',
    '/supplier/inventory',
    '/supplier/orders',
    '/supplier/products/add',
    '/supplier/settlements',
    '/supplier/dropship',
    '/supplier/returns',
    '/supplier/reviews',
    '/supplier/kyc',
    '/supplier/analytics',
    '/supplier/profile',
    '/supplier/staff',
    '/supplier/super-admin',
    '/supplier/*',
    '/dropship-fulfilment',
    // Reseller / Affiliate wallet, earnings, KYC & panel
    '/reseller-wallet',
    '/withdraw-earnings',
    '/payout-settings',
    '/reseller-returns',
    '/earnings',
    '/earnings-dashboard',
    '/earnings-dashboard-1',
    '/affiliate-panel',
    '/affiliate-kyc',
    '/become-affiliate',
    '/affiliate-kyc-status',
    '/affiliate-status',
    // Dropshipper workspace
    '/dropshipper-dashboard',
    '/dropshipper-profile',
    '/dropshipper-margin-config',
    '/dropshipper-support',
    '/dropshipper-orders-push',
    '/dropshipper-integrations',
    '/dropshipper-wholesale-catalog',
    '/dropshipper-settlements',
    '/dropshipper-rot-manager',
    '/dropshipper-register',
    '/dropshipper/*',
    // Admin & Logistics & Rider
    '/admin',
    '/admin/dashboard',
    '/admin/*',
    '/logistics',
    '/rider',
    // Customer account, checkout, orders, returns & reviews
    '/orders',
    '/return-request',
    '/address',
    '/payment',
    '/checkout',
    '/user-dashboard1',
    '/user-web-dashboard1',
    '/write-review',
    '/profile',
  ];

  for (const p of expectedProtectedPaths) {
    assert.equal(protectedPaths.has(p), true, `Expected ${p} to be guarded by <ProtectedRoute>`);
    assert.equal(unprotectedPaths.has(p), false, `Expected ${p} NOT to appear outside <ProtectedRoute>`);
  }

  // Verify specific portal guards carry expected roles
  assert.ok(protectedPaths.get('/supplier/dashboard').includes("'SUPPLIER'"));
  assert.ok(protectedPaths.get('/supplier/super-admin').includes("'SUPPLIER_SUPER_ADMIN'"));
  assert.ok(protectedPaths.get('/admin').includes("'ADMIN'"));
  assert.ok(protectedPaths.get('/logistics').includes("'LOGISTICS_MANAGER'"));
  assert.ok(protectedPaths.get('/rider').includes("'DRIVER'"));

  // Public routes that must remain reachable outside ProtectedRoute
  for (const publicPath of [
    '/',
    '/user-home',
    '/supplier',
    '/supplier/auth/login',
    '/supplier/auth/register',
    '/supplier/login',
    '/supplier/register',
    '/admin/auth/login',
    '/dropshipper',
    '/dropshipper-login',
    '/logistics/login',
    '/rider/login',
    '/rider/register',
    '/track',
    '/track/:awb',
    '/login',
    '/user/login',
    '/affiliate/login',
    '/cart',
    '/wishlist',
  ]) {
    assert.equal(unprotectedPaths.has(publicPath), true, `Public route ${publicPath} must remain unprotected in App.jsx`);
  }
});

test('Track D2 Cleanup: legacy mock UIs, theme prototypes, deleted wallet endpoint caller, and shadowed routeMap keys are removed', () => {
  const removedDirsAndFiles = [
    path.join(FRONTEND_DIR, 'src/pages/delivery & driver logistics'),
    path.join(FRONTEND_DIR, 'src/pages/Design_Ecosystem_&_Theme_Variations'),
    path.join(FRONTEND_DIR, 'src/pages/supplier/CustomerOrderSupplierFulfilment.jsx'),
  ];
  for (const target of removedDirsAndFiles) {
    assert.equal(fs.existsSync(target), false, `Legacy frontend path must be deleted: ${path.relative(FRONTEND_DIR, target)}`);
  }

  const appSrc = fs.readFileSync(path.join(FRONTEND_DIR, 'src/App.jsx'), 'utf8');
  const deadTokens = [
    'delivery & driver logistics',
    'Design_Ecosystem_&_Theme_Variations',
    'CustomerOrderSupplierFulfilment',
    '/driver-dashboard',
    '/available-tasks',
    '/order-driver',
    '/active-delivery',
    '/delivery-history',
    '/driver-earnings',
    '/rider-express',
    '/meesho-velocity',
    '/swiftroute',
    '/driver-reverse-pickup',
    '/structure-flow',
    '/digital-curator',
    '/petal-collective',
    '/gilded-pulse',
    '/social-commerce-luxe',
    '/signal-core',
    '/customer-order-supplier-fulfilment',
  ];
  for (const token of deadTokens) {
    assert.equal(appSrc.includes(token), false, `App.jsx must not reference removed legacy token "${token}"`);
  }

  // Consumer routeMap keys must not be shadowed by supplier paths
  assert.match(appSrc, /\bprofile:\s*'\/user-dashboard1\?tab=profile'/);
  assert.match(appSrc, /\borders:\s*'\/orders'/);
  assert.match(appSrc, /\breturns:\s*'\/return-request'/);
  assert.equal(/^\s*profile:\s*'\/supplier-profile'/m.test(appSrc), false);
  assert.equal(/^\s*orders:\s*'\/supplier-orders'/m.test(appSrc), false);
  assert.equal(/^\s*returns:\s*'\/supplier-returns'/m.test(appSrc), false);

  const viteSrc = fs.readFileSync(path.join(FRONTEND_DIR, 'vite.config.js'), 'utf8');
  assert.equal(viteSrc.includes('Design_Ecosystem'), false, 'vite.config.js must not reference Design_Ecosystem');
  assert.equal(viteSrc.includes('panel-themes'), false, 'vite.config.js must not define unused panel-themes chunk');
  assert.equal(viteSrc.includes('driver logistics'), false, 'vite.config.js must not reference driver logistics');

  const dropshipperSvcSrc = fs.readFileSync(path.join(FRONTEND_DIR, 'src/services/dropshipperService.js'), 'utf8');
  assert.equal(dropshipperSvcSrc.includes('rechargeDropshipperWalletApi'), false, 'dropshipperService.js must remove rechargeDropshipperWalletApi');
  assert.equal(dropshipperSvcSrc.includes('recharge-wallet'), false, 'dropshipperService.js must not call deleted recharge-wallet endpoint');

  const settlementTrackingSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/pages/dropshipper/DropshipperSettlementTracking.jsx'),
    'utf8'
  );
  assert.equal(
    settlementTrackingSrc.includes('rechargeDropshipperWalletApi'),
    false,
    'DropshipperSettlementTracking.jsx must not import/call rechargeDropshipperWalletApi'
  );
});

test('Final Review Wave: fail-closed allowedRoles=[], ROLE_MISMATCH fast-exit, stale screenCatalog cleanup, memo/UX/token sync', async () => {
  const { evaluateProtectedRouteAccess } = await import('../src/utils/routeAccess.js');

  // 1. Explicit allowedRoles: [] must fail closed even for ADMIN
  const emptyAllowed = evaluateProtectedRouteAccess({
    allowedRoles: [],
    reduxUser: { id: 'adm-1', role: 'ADMIN' },
    isReduxAuth: true,
    pathname: '/admin',
    storage: makeStorage({ adminToken: 'admin-jwt-123' }),
  });
  assert.equal(emptyAllowed.allowed, false);
  assert.equal(emptyAllowed.reason, 'ROLE_MISMATCH');

  // 2. ProtectedRoute skips authStateReady() wait when syncDecision.reason === ROLE_MISMATCH
  const protectedRouteSrc = fs.readFileSync(path.join(FRONTEND_DIR, 'src/components/ProtectedRoute.jsx'), 'utf8');
  assert.equal(protectedRouteSrc.includes("syncDecision.reason !== 'ROLE_MISMATCH'"), true);

  // 3. Stale screenCatalog entries removed from App.jsx
  const appSrc = fs.readFileSync(path.join(FRONTEND_DIR, 'src/App.jsx'), 'utf8');
  const catalogStart = appSrc.indexOf('export const screenCatalog');
  const catalogSection = appSrc.slice(catalogStart, appSrc.indexOf('];', catalogStart));
  for (const stale of [
    '/earnings-dashboard-2',
    '/community-hub',
    '/messenger',
    '/conversation',
    '/luxe',
    '/supplier-dashboard-1',
    '/supplier-dashboard-2',
  ]) {
    assert.equal(catalogSection.includes(`'${stale}'`), false, `screenCatalog must not retain stale ${stale}`);
  }

  // 4. DropshipperWholesaleCatalog uses useMemo for filterAndSortWholesaleProducts
  const catalogSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/pages/dropshipper/DropshipperWholesaleCatalog.jsx'),
    'utf8'
  );
  assert.match(catalogSrc, /useMemo\(\s*\(\)\s*=>\s*filterAndSortWholesaleProducts\(/);

  // 5. RiderAppDashboard uses cursor-not-allowed opacity-60 when photo upload is disabled
  const riderSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/pages/logistics/RiderAppDashboard.jsx'),
    'utf8'
  );
  assert.equal(riderSrc.includes('cursor-not-allowed opacity-60'), true);

  // 6. PayoutSettings checks !res.ok
  const payoutSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/pages/Reseller Earnings & Wallets/PayoutSettings.jsx'),
    'utf8'
  );
  assert.match(payoutSrc, /if\s*\(!res\.ok\)/);

  // 7. Token sync across uploadService, SecureCallModal, Admin panels (no raw currentUser?.id Bearer fallback)
  for (const relPath of [
    'src/services/uploadService.js',
    'src/components/delivery/SecureCallModal.jsx',
  ]) {
    const src = fs.readFileSync(path.join(FRONTEND_DIR, relPath), 'utf8');
    assert.equal(src.includes('resolveClientAuthToken'), true, `${relPath} must use resolveClientAuthToken`);
    assert.equal(src.includes('currentUser?.id'), false, `${relPath} must not fall back to raw currentUser?.id`);
  }
  for (const relPath of [
    'src/components/admin/kyc/AdminKycManagement.jsx',
    'src/components/admin/support/AdminSupportManagement.jsx',
    'src/components/admin/coupons/AdminCouponsManagement.jsx',
    'src/components/admin/products/AdminProductsManagement.jsx',
  ]) {
    const src = fs.readFileSync(path.join(FRONTEND_DIR, relPath), 'utf8');
    assert.equal(src.includes("resolveClientAuthToken('admin')"), true, `${relPath} must pass 'admin' portal hint`);
    assert.equal(src.includes('currentUser?.id'), false, `${relPath} must not fall back to raw currentUser?.id`);
  }

  // 8. Portal token isolation & precedence in authToken.js (admin/supplier/dropshipper/rider/consumer + Firebase precedence)
  const authTokenRaw = fs.readFileSync(path.join(FRONTEND_DIR, 'src/utils/authToken.js'), 'utf8');
  const authTokenBody = authTokenRaw
    .replace(/import\s*\{[^}]*\}\s*from\s*['"][^'"]+['"];?/, '')
    .replace(/export async function /g, 'async function ')
    .replace(/export function /g, 'function ');
  const harness = new Function(
    'auth',
    'localStorage',
    'window',
    `${authTokenBody}\nreturn { getStoredAuthTokenSync, resolveAdminAuthToken, resolveClientAuthToken };`
  );

  const mockStore = makeStorage({
    mshoppy_customer_token: 'stale-cust-tok',
    meesho_admin_token: 'real-admin-jwt',
    meesho_supplier_token: 'real-sup-jwt',
    dropshipperToken: 'real-drop-jwt',
    riderToken: 'real-rider-jwt',
  });
  const mod = harness(
    { currentUser: { getIdToken: async () => 'fresh-firebase-id-tok' } },
    mockStore,
    { location: { pathname: '/admin-panel' } }
  );

  assert.equal(await mod.resolveAdminAuthToken(), 'real-admin-jwt');
  assert.equal(await mod.resolveClientAuthToken('admin'), 'real-admin-jwt');
  assert.equal(await mod.resolveClientAuthToken(), 'real-admin-jwt');
  assert.equal(await mod.resolveClientAuthToken('supplier'), 'real-sup-jwt');
  assert.equal(await mod.resolveClientAuthToken('dropshipper'), 'real-drop-jwt');
  assert.equal(await mod.resolveClientAuthToken('rider'), 'real-rider-jwt');

  // Even without adminToken, resolveAdminAuthToken never leaks stale consumer token
  const storeCustomerOnly = makeStorage({ mshoppy_customer_token: 'cust-only-tok' });
  const modCustOnly = harness({ currentUser: null }, storeCustomerOnly, { location: { pathname: '/admin-panel' } });
  assert.equal(await modCustOnly.resolveAdminAuthToken(), '');
  assert.equal(await modCustOnly.resolveClientAuthToken('admin'), '');

  // Storefront consumer prefers fresh Firebase ID token over stale consumer token
  const modConsumer = harness(
    { currentUser: { getIdToken: async () => 'fresh-fb-cust-tok' } },
    storeCustomerOnly,
    { location: { pathname: '/checkout' } }
  );
  assert.equal(await modConsumer.resolveClientAuthToken('consumer'), 'fresh-fb-cust-tok');
});
