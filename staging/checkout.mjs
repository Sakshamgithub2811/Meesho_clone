import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';

const { STAGING_API_PORT, STAGING_INBOX_PORT, DATABASE_URL, RAZORPAY_WEBHOOK_SECRET, RAZORPAY_KEY_SECRET } = process.env;
const database = new URL(DATABASE_URL);
if (!database.searchParams.get('host')?.startsWith('/private/tmp/meesho-staging-') ||
    database.pathname !== '/meesho_staging' || process.env.RAZORPAY_KEY_ID !== 'rzp_test_local_staging') {
  throw new Error('The checkout runner requires its isolated staging database and simulated gateway.');
}

const [{ default: app }, { default: prisma }, { paymentGateway }, { signServerToken }] = await Promise.all([
  import('./index.js'),
  import('./src/config/prisma.js'),
  import('./src/controllers/payment.controller.js'),
  import('./src/utils/tokenVerifier.util.js'),
]);

const gatewayOrders = new Map();
const gatewayPayments = new Map();
const emulatorAccounts = new Map();
paymentGateway.getRazorpayClient = () => ({
  orders: {
    create: async (data) => {
      const order = { ...data, id: 'order_' + randomUUID(), status: 'created', amount_paid: 0 };
      gatewayOrders.set(order.id, order);
      return order;
    },
    fetch: async (id) => gatewayOrders.get(id),
  },
  payments: { fetch: async (id) => gatewayPayments.get(id) },
});

// The normal request verifier deliberately excludes unsigned credentials.
// Translate verified Auth Emulator credentials only for seeded staging accounts.
const server = createServer(async (req, res) => {
  const bearer = req.headers.authorization;
  if (emulatorAccounts.size && bearer?.startsWith('Bearer ') && bearer.endsWith('.')) {
    try {
      const { auth } = await import('./src/config/firebaseAdmin.js');
      const decoded = await auth.verifyIdToken(bearer.slice(7), true);
      const account = emulatorAccounts.get(decoded.uid);
      if (account?.email === decoded.email && decoded.email_verified) {
        req.headers.authorization = `Bearer ${signServerToken({
          uid: account.id, email: account.email, role: account.role, fullName: account.fullName,
        })}`;
      }
    } catch {
      // Leave rejected credentials to the application's standard 401 path.
    }
  }
  app(req, res);
});
server.listen(Number(STAGING_API_PORT), '127.0.0.1');
await once(server, 'listening');
const apiBase = `http://127.0.0.1:${STAGING_API_PORT}/api/v1`;
const inboxBase = `http://127.0.0.1:${STAGING_INBOX_PORT}`;

async function request(path, { method = 'GET', token, body, raw, signature, status = 200 } = {}) {
  const response = await fetch(apiBase + path, {
    method,
    headers: {
      ...(body !== undefined || raw ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(signature ? { 'X-Razorpay-Signature': signature } : {}),
    },
    body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
    signal: AbortSignal.timeout(5000),
  });
  const payload = await response.json();
  const expectedStatuses = Array.isArray(status) ? status : [status];
  assert.ok(expectedStatuses.includes(response.status), `${method} ${path} returned ${response.status}: ${payload.message || payload.error || ''}`);
  return { ...payload, httpStatus: response.status };
}

async function getCodOtp(email) {
  for (let attempt = 0; attempt < 20; attempt++) {
    const response = await fetch(inboxBase + '/api/v1/messages', { signal: AbortSignal.timeout(3000) });
    assert.equal(response.status, 200);
    const { messages } = await response.json();
    const message = messages.find(({ To, Subject }) =>
      To.some(({ Address }) => Address === email) && Subject.includes('Cash on Delivery (COD) Verification Code'));
    const otp = message?.Subject.match(/\b\d{6}\b/)?.[0];
    if (otp) return otp;
    await delay(250);
  }
  throw new Error('COD email did not arrive in the test inbox');
}

async function seed() {
  const profile = async (role, name) => prisma.profile.create({
    data: { id: randomUUID(), fullName: name, email: `${randomUUID()}@example.test`, role },
  });
  const [buyer, manager, driver, owner, category, warehouse] = await Promise.all([
    profile('CUSTOMER', 'Staging Buyer'),
    profile('LOGISTICS_MANAGER', 'Staging Manager'),
    profile('DRIVER', 'Staging Rider'),
    prisma.profile.create({ data: {
      id: randomUUID(), fullName: 'Staging Owner', email: process.env.PLATFORM_OWNER_EMAIL, role: 'ADMIN',
    } }),
    prisma.category.create({ data: { name: 'Staging Catalog', slug: 'staging-catalog' } }),
    prisma.logisticsWarehouse.create({ data: {
      warehouseCode: 'STAGING', name: 'Staging Hub', phone: '0000000000', addressLine1: 'Test Street',
      city: 'Delhi', state: 'Delhi', pincode: '110001',
    } }),
  ]);
  const [rider, product] = await Promise.all([
    prisma.logisticsRider.create({ data: {
      profileId: driver.id, riderCode: 'STAGING-RIDER', assignedWarehouseId: warehouse.id, kycStatus: 'APPROVED',
    } }),
    prisma.product.create({ data: {
      title: 'Staging Product', price: 699, stock: 8, categorySlug: category.slug, images: [],
    } }),
  ]);
  const token = ({ id, email, role }) => signServerToken({ uid: id, email, role });
  return { buyer, rider, product, warehouse, manager, driver, owner,
    customer: token(buyer), hub: token(manager), courier: token(driver), admin: token(owner) };
}

async function seedBrowserRoles(fixture) {
  const { auth } = await import('./src/config/firebaseAdmin.js');
  const [supplier, partner, reseller, logisticsAdmin, warehouseManager] = await Promise.all([
    prisma.profile.create({ data: { id: randomUUID(), email: 'supplier@local-staging.test', fullName: 'QA Supplier',
      role: 'SUPPLIER', storeName: 'Staging Store' } }),
    prisma.profile.create({ data: { id: randomUUID(), email: 'dropshipper@local-staging.test', fullName: 'QA Dropshipper',
      role: 'DROPSHIPPER', storeName: 'Staging Dropship' } }),
    prisma.profile.create({ data: { id: randomUUID(), email: 'reseller@local-staging.test', fullName: 'QA Reseller',
      role: 'RESELLER' } }),
    prisma.profile.create({ data: { id: randomUUID(), email: 'logistics-admin@local-staging.test',
      fullName: 'QA Logistics Admin', role: 'LOGISTICS_ADMIN' } }),
    prisma.profile.create({ data: { id: randomUUID(), email: 'warehouse@local-staging.test',
      fullName: 'QA Warehouse Manager', role: 'WAREHOUSE_MANAGER' } }),
  ]);
  await prisma.kYCApplication.createMany({ data: [
    { userId: reseller.id, type: 'affiliate', status: 'APPROVED', documents: {} },
    { userId: partner.id, type: 'dropshipper', status: 'APPROVED', documents: {} },
  ] });
  const roles = [
    ['Customer', fixture.buyer, '/user/login?redirect=/orders', '^/orders$'],
    ['Admin', fixture.owner, '/admin/auth/login', '^/admin$'],
    ['Supplier', supplier, '/supplier/auth/login', '^/supplier/(dashboard|super-admin)$'],
    ['Dropshipper', partner, '/dropshipper-login', '^/dropshipper-dashboard$'],
    ['Reseller', reseller, '/affiliate/login', '^/affiliate-panel$'],
    ['Hub manager', fixture.manager, '/logistics/login', '^/logistics$'],
    ['Logistics admin', logisticsAdmin, '/logistics/login', '^/logistics$'],
    ['Warehouse manager', warehouseManager, '/logistics/login', '^/logistics$'],
    ['Rider', fixture.driver, '/rider/login', '^/rider$'],
  ];
  const password = `QA-${randomUUID()}!`;
  await Promise.all(roles.map(([, profile]) => auth.createUser({
    uid: profile.id, email: profile.email, emailVerified: true, displayName: profile.fullName, password,
  })));
  for (const [, profile] of roles) emulatorAccounts.set(profile.id, profile);
  await writeFile('browser-fixtures.json', JSON.stringify({
    password, roles: roles.map(([name, profile, path, target]) => ({ name, email: profile.email, path, target })),
  }), { mode: 0o600 });
}

async function deliver(order, fixture, isCod) {
  const { hub, courier, warehouse, rider } = fixture;
  const shipment = (await request('/logistics/shipments', { method: 'POST', token: hub, status: 201,
    body: { orderId: order.id, warehouseId: warehouse.id } })).data;
  const assigned = (await request('/logistics/runsheets', { method: 'POST', token: hub, status: 201,
    body: { warehouseId: warehouse.id, riderId: rider.id, shipmentIds: [shipment.id] } })).data;
  const orderBeforeDelivery = (await request(`/orders/${order.id}`, { token: fixture.customer })).data;
  const otp = orderBeforeDelivery.deliveryOtp;
  assert.match(otp, /^\d{4}$/);
  const delivered = (await request(`/logistics/rider/shipments/${shipment.id}/deliver`, {
    method: 'POST', token: courier, body: { otp, receiverName: 'Staging Buyer' },
  })).data;
  assert.equal(delivered.pod.otpVerified, true);
  assert.equal(delivered.codCollected, isCod ? order.totalAmount : 0);
  const updated = (await request(`/orders/${order.id}`, { token: fixture.customer })).data;
  assert.equal(updated.orderStatus, 'DELIVERED');
  assert.equal(updated.paymentStatus, 'PAID');

  const settlePath = `/logistics/runsheets/${assigned.runsheet.id}/settle`;
  if (isCod) {
    await request(settlePath, { method: 'POST', token: hub, body: { settledAmount: order.totalAmount + 1 }, status: 400 });
  }
  const settled = (await request(settlePath, {
    method: 'POST', token: hub, body: { settledAmount: delivered.codCollected },
  })).data;
  assert.equal(settled.status, 'CLOSED_SETTLED');
  const cashEntries = await prisma.riderCashTransaction.findMany({ where: { runsheetId: settled.id } });
  if (isCod) {
    assert.deepEqual(cashEntries.map((entry) => [entry.transactionType, entry.amount]).sort(),
      [['COD_COLLECTED', order.totalAmount], ['HUB_DEPOSIT', order.totalAmount]]);
  } else {
    assert.equal(cashEntries.length, 0);
  }
}

async function verify() {
  const readiness = await request('/readiness');
  assert.equal(readiness.dependencies.database, 'ready');
  const fixture = await seed();
  const { buyer, customer, product } = fixture;
  const orderBody = {
    items: [{ productId: product.id, quantity: 1 }],
    shippingAddress: { name: buyer.fullName, phone: '0000000000', addressLine: 'Test Street', city: 'Delhi', state: 'Delhi', pincode: '110001' },
  };

  const prepaidRequest = {
    method: 'POST', token: customer, body: { ...orderBody, checkoutAttemptId: randomUUID() },
  };
  const simultaneous = await Promise.all([
    request('/payment/razorpay/create-order', { ...prepaidRequest, status: [200, 409] }),
    request('/payment/razorpay/create-order', { ...prepaidRequest, status: [200, 409] }),
  ]);
  const initial = simultaneous.find(({ httpStatus }) => httpStatus === 200);
  assert.ok(initial);
  const retry = await request('/payment/razorpay/create-order', prepaidRequest);
  const intent = initial.data;
  assert.equal(retry.data.orderId, intent.orderId);
  assert.equal(gatewayOrders.size, 1);
  await request('/payment/razorpay/create-order', {
    ...prepaidRequest,
    body: { ...prepaidRequest.body, items: [{ productId: product.id, quantity: 2 }] },
    status: 409,
  });
  const gatewayOrder = gatewayOrders.get(intent.orderId);
  gatewayOrder.status = 'paid';
  gatewayOrder.amount_paid = gatewayOrder.amount;
  const payment = {
    id: 'pay_' + randomUUID(), order_id: intent.orderId, status: 'captured',
    currency: 'INR', amount: gatewayOrder.amount, method: 'upi',
  };
  gatewayPayments.set(payment.id, payment);
  const raw = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: payment } } });
  const signature = createHmac('sha256', RAZORPAY_WEBHOOK_SECRET).update(raw).digest('hex');
  const prepaid = (await request('/payment/razorpay/webhook', { method: 'POST', raw, signature })).data;
  const replay = (await request('/payment/razorpay/webhook', { method: 'POST', raw, signature })).data;
  assert.equal(prepaid.id, replay.id);
  const callback = (await request('/payment/razorpay/verify', { method: 'POST', token: customer, body: {
    razorpay_order_id: intent.orderId, razorpay_payment_id: payment.id,
    razorpay_signature: createHmac('sha256', RAZORPAY_KEY_SECRET).update(`${intent.orderId}|${payment.id}`).digest('hex'),
  } })).data;
  assert.equal(callback.id, prepaid.id);
  await deliver(prepaid, fixture, false);
  assert.equal(await prisma.order.count({ where: { userId: buyer.id } }), 1);
  console.log('PASS prepaid: duplicate submission, simulated capture and callback, replay protection, dispatch, OTP delivery');

  const contact = { email: buyer.email };
  const sent = await request('/orders/send-cod-otp', { method: 'POST', token: customer, body: contact });
  assert.equal(sent.emailSent, true);
  assert.equal(sent.devOtp, undefined);
  const verified = await request('/orders/verify-cod-otp', {
    method: 'POST', token: customer, body: { ...contact, otp: await getCodOtp(buyer.email) },
  });
  const codRequest = { method: 'POST', token: customer, body: {
    ...orderBody, paymentMethod: 'COD', codVerificationToken: verified.token,
  } };
  const cod = (await request('/orders', { ...codRequest, status: 201 })).data;
  assert.equal(cod.paymentStatus, 'PENDING');
  await request('/orders', { ...codRequest, status: 400 });
  await deliver(cod, fixture, true);
  assert.equal((await prisma.product.findUniqueOrThrow({ where: { id: product.id } })).stock, 6);
  console.log('PASS COD: SMTP inbox OTP, single order, dispatch, rider delivery, matching hub deposit');

  const returnRequest = await prisma.returnRequest.create({ data: {
    orderId: prepaid.id, reason: 'Staging return', status: 'received_at_hub', images: [], refundEligible: true,
  } });
  const refundPath = `/admin-returns/${returnRequest.id}/status`;
  await request(refundPath, {
    method: 'PATCH', token: fixture.admin, status: 400,
    body: { status: 'refunded', refundAmount: prepaid.totalAmount - 1 },
  });
  const refundable = { method: 'PATCH', token: fixture.admin, status: [200, 400, 409], body: { status: 'refunded' } };
  const refunded = await Promise.all([request(refundPath, refundable), request(refundPath, refundable)]);
  assert.equal(refunded.filter(({ httpStatus }) => httpStatus === 200).length, 1);
  const credits = await prisma.walletTransaction.findMany({ where: { orderId: prepaid.id, type: 'credit' } });
  assert.equal(credits.length, 1);
  assert.equal(credits[0].amount, prepaid.totalAmount);
  assert.equal((await prisma.order.findUniqueOrThrow({ where: { id: prepaid.id } })).paymentStatus, 'REFUNDED');
  console.log('PASS wallet refund: partial amount rejected and concurrent full refund produced one credit');
  if (process.argv.includes('--browser-fixtures')) await seedBrowserRoles(fixture);
}

try {
  await verify();
  if (process.argv.includes('--serve')) {
    process.send?.('checked');
    await Promise.race(['SIGINT', 'SIGTERM'].map((signal) => once(process, signal)));
  }
} finally {
  server.close();
  await prisma.$disconnect();
}
