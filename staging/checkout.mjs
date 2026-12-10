import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { once } from 'node:events';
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

const server = app.listen(Number(STAGING_API_PORT), '127.0.0.1');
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
  assert.equal(response.status, status, `${method} ${path}: ${payload.message || payload.error || response.status}`);
  return payload;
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
  const [buyer, manager, driver, category, warehouse] = await Promise.all([
    profile('CUSTOMER', 'Staging Buyer'),
    profile('LOGISTICS_MANAGER', 'Staging Manager'),
    profile('DRIVER', 'Staging Rider'),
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
  return { buyer, rider, product, warehouse, customer: token(buyer), hub: token(manager), courier: token(driver) };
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

  const intent = (await request('/payment/razorpay/create-order', { method: 'POST', token: customer, body: orderBody })).data;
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
  console.log('PASS prepaid: simulated capture and callback, replay protection, dispatch, OTP delivery');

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
