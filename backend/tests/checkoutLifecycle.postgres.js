import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import test from 'node:test';

const database = process.env.DATABASE_URL && new URL(process.env.DATABASE_URL);
if (process.env.MEESHO_EPHEMERAL_DB !== 'true' || process.env.NODE_ENV === 'production' ||
    !database || database.pathname !== '/meesho_ci' ||
    !['localhost', '127.0.0.1'].includes(database.hostname)) {
  throw new Error('Checkout verification requires a disposable local PostgreSQL database named meesho_ci');
}

const [{ default: prisma }, { transporter }, checkout, orders, { submitProofOfDelivery }, returns, { completeDeliveryWithOtp, settleRunsheetCash }] = await Promise.all([
  import('../src/config/prisma.js'),
  import('../src/config/emailTransporter.js'),
  import('../src/controllers/payment.controller.js'),
  import('../src/controllers/order.controller.js'),
  import('../src/services/logistics/ndr.service.js'),
  import('../src/controllers/admin/adminReturns.controller.js'),
  import('../src/services/logistics/runsheet.service.js'),
]);

test.after(() => prisma.$disconnect());

async function call(handler, request, expectedStatus) {
  const response = {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
  await handler({ headers: {}, query: {}, ...request }, response);
  assert.equal(response.statusCode, expectedStatus, response.body?.message);
  return response.body;
}

async function createFixture() {
  const id = randomUUID();
  const [user, category, warehouse] = await Promise.all([
    prisma.profile.create({ data: { id, email: `${id}@example.test`, fullName: 'Test Buyer' } }),
    prisma.category.create({ data: { name: id, slug: id } }),
    prisma.logisticsWarehouse.create({
      data: {
        warehouseCode: id, name: 'Test Hub', phone: '0000000000',
        addressLine1: 'Test Street', city: 'Delhi', state: 'Delhi', pincode: '110001',
      },
    }),
  ]);
  const product = await prisma.product.create({
    data: { title: 'Test Product', price: 699, stock: 3, images: [], categorySlug: category.slug },
  });
  return {
    user, product, warehouse,
    shippingAddress: { name: user.fullName, addressLine: 'Test Street', city: 'Delhi', state: 'Delhi', pincode: '110001' },
  };
}

async function confirmDelivery(fixture, order, expectedPayment) {
  const shipment = await prisma.logisticsShipment.create({
    data: {
      orderId: order.id, warehouseId: fixture.warehouse.id, shipmentNumber: randomUUID(),
      paymentMethod: order.paymentMethod, status: 'OUT_FOR_DELIVERY', deliveryOtp: '4832',
      shippingAddressSnapshot: fixture.shippingAddress,
    },
  });
  assert.equal(order.paymentStatus, expectedPayment);
  const pod = await submitProofOfDelivery({ shipmentId: shipment.id, receiverName: 'Test Buyer', deliveryOtp: '4832' });
  assert.equal(pod.pod.otpVerified, true);
  assert.equal(pod.shipment.deliveryOtp, null);
  const delivered = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
  assert.equal(delivered.orderStatus, 'DELIVERED');
  assert.equal(delivered.paymentStatus, 'PAID');
}

test('prepaid capture creates one paid order, confirms delivery, and refunds the wallet exactly once', async (t) => {
  const fixture = await createFixture();
  const gatewayOrderId = `order_${randomUUID()}`;
  const paymentId = `pay_${randomUUID()}`;
  const secrets = {
    RAZORPAY_KEY_ID: 'rzp_test_fixture',
    RAZORPAY_KEY_SECRET: 'local-payment-fixture',
    RAZORPAY_WEBHOOK_SECRET: 'local-webhook-fixture',
  };
  const previous = Object.fromEntries(Object.keys(secrets).map((key) => [key, process.env[key]]));
  Object.assign(process.env, secrets);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  let gatewayOrder;
  const payment = checkout.createPaymentHandlers({
    getRazorpayClient: () => ({
      orders: {
        create: async (data) => (gatewayOrder = { ...data, id: gatewayOrderId }),
        fetch: async () => ({ ...gatewayOrder, status: 'paid', amount_paid: gatewayOrder.amount }),
      },
      payments: {
        fetch: async () => ({
          id: paymentId, order_id: gatewayOrderId, status: 'captured',
          currency: 'INR', method: 'upi', amount: gatewayOrder.amount,
        }),
      },
    }),
    sendOrderConfirmationEmailFn: async () => ({ success: true }),
    broadcastNewOrderToSuppliersFn: () => {},
  });
  const initial = await call(payment.createRazorpayOrder, {
    user: fixture.user,
    body: { items: [{ productId: fixture.product.id, quantity: 1 }], shippingAddress: fixture.shippingAddress },
  }, 200);
  assert.equal(initial.data.amount, 69900);

  const raw = Buffer.from(JSON.stringify({
    event: 'payment.captured',
    payload: { payment: { entity: { id: paymentId, order_id: gatewayOrderId, status: 'captured' } } },
  }));
  const signature = createHmac('sha256', secrets.RAZORPAY_WEBHOOK_SECRET).update(raw).digest('hex');
  const event = { body: raw, get: (header) => header === 'x-razorpay-signature' ? signature : undefined };
  const first = await call(payment.receiveRazorpayWebhook, event, 200);
  const replay = await call(payment.receiveRazorpayWebhook, event, 200);
  assert.equal(replay.data.id, first.data.id);
  assert.equal(await prisma.order.count({ where: { userId: fixture.user.id } }), 1);
  assert.equal((await prisma.product.findUniqueOrThrow({ where: { id: fixture.product.id } })).stock, 2);
  await confirmDelivery(fixture, first.data, 'PAID');

  const receipt = await prisma.returnRequest.create({
    data: { orderId: first.data.id, status: 'received_at_hub', refundEligible: true, reason: 'Test return', images: [] },
  });
  const refund = { params: { id: receipt.id }, body: { status: 'refunded' } };
  await call(returns.updateReturnStatus, refund, 200);
  await call(returns.updateReturnStatus, refund, 400);
  const wallet = await prisma.wallet.findUniqueOrThrow({ where: { userId: fixture.user.id } });
  assert.equal(wallet.balance, 699);
  assert.equal(await prisma.walletTransaction.count({ where: { walletId: wallet.id, orderId: first.data.id, type: 'credit' } }), 1);
});

test('COD email OTP places one order and the rider settles its cash with the hub exactly once', async (t) => {
  const fixture = await createFixture();
  let emailOtp;
  t.mock.method(transporter, 'sendMail', async ({ subject }) => {
    emailOtp ||= subject.match(/\b\d{6}\b/)?.[0];
    return { messageId: 'local-otp-fixture' };
  });
  await call(orders.sendCodOtp, { user: fixture.user, body: { email: fixture.user.email } }, 200);
  assert.match(emailOtp, /^\d{6}$/);
  const verified = await call(orders.verifyCodOtp, {
    user: fixture.user, body: { email: fixture.user.email, otp: emailOtp },
  }, 200);
  const checkoutRequest = {
    user: fixture.user,
    body: {
      paymentMethod: 'COD', codVerificationToken: verified.token, shippingAddress: fixture.shippingAddress,
      items: [{ productId: fixture.product.id, quantity: 1 }],
    },
  };
  const result = await call(orders.createOrder, checkoutRequest, 201);
  await call(orders.createOrder, checkoutRequest, 400);
  assert.equal(await prisma.order.count({ where: { userId: fixture.user.id } }), 1);
  assert.equal((await prisma.product.findUniqueOrThrow({ where: { id: fixture.product.id } })).stock, 2);
  const order = result.data;
  assert.equal(order.paymentStatus, 'PENDING');
  const driver = await prisma.profile.create({ data: { id: randomUUID(), role: 'DRIVER' } });
  const rider = await prisma.logisticsRider.create({
    data: { profileId: driver.id, riderCode: randomUUID(), assignedWarehouseId: fixture.warehouse.id, kycStatus: 'APPROVED' },
  });
  const runsheet = await prisma.deliveryRunsheet.create({
    data: { riderId: rider.id, warehouseId: fixture.warehouse.id, runsheetNumber: randomUUID(),
      status: 'IN_PROGRESS', totalShipments: 1, pendingCount: 1, expectedCodAmount: order.totalAmount },
  });
  const shipment = await prisma.logisticsShipment.create({
    data: {
      orderId: order.id, warehouseId: fixture.warehouse.id, shipmentNumber: randomUUID(),
      runsheetId: runsheet.id, assignedDriverId: driver.id, paymentMethod: 'COD',
      codAmount: order.totalAmount, status: 'OUT_FOR_DELIVERY', deliveryOtp: '4812',
      shippingAddressSnapshot: fixture.shippingAddress,
    },
  });
  await assert.rejects(settleRunsheetCash({ runsheetId: runsheet.id }), /outstanding deliveries/);
  const delivered = await completeDeliveryWithOtp({
    shipmentId: shipment.id, riderProfileId: driver.id, otp: '4812', receiverName: 'Test Buyer',
  });
  assert.equal(delivered.pod.otpVerified, true);
  assert.equal(delivered.codCollected, order.totalAmount);
  assert.equal(delivered.riderCashInHand, order.totalAmount);
  assert.equal((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).paymentStatus, 'PAID');
  await assert.rejects(settleRunsheetCash({ runsheetId: runsheet.id, settledAmount: order.totalAmount + 1 }), /must match/);

  const settlements = await Promise.allSettled([
    settleRunsheetCash({ runsheetId: runsheet.id }),
    settleRunsheetCash({ runsheetId: runsheet.id }),
  ]);
  assert.equal(settlements.filter(({ status }) => status === 'fulfilled').length, 1);
  assert.equal((await prisma.logisticsRider.findUniqueOrThrow({ where: { id: rider.id } })).cashInHand, 0);
  const ledger = await prisma.riderCashTransaction.findMany({ where: { runsheetId: runsheet.id } });
  assert.deepEqual(ledger.map(({ transactionType, amount }) => [transactionType, amount]).sort(),
    [['COD_COLLECTED', order.totalAmount], ['HUB_DEPOSIT', order.totalAmount]]);

});
