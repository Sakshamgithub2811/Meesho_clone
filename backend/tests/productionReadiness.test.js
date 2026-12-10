import assert from 'node:assert/strict';
import test from 'node:test';
import crypto from 'node:crypto';
import { isPlatformOwnerEmail } from '../src/config/platformOwner.js';
import { validateProductionEnvironment } from '../src/config/serverEnvironment.js';
import { createOriginCheck, createRequestLimiter } from '../src/middlewares/requestSecurity.middleware.js';
import { computeSupplierFinancialsFromData } from '../src/utils/supplierFinance.util.js';
import { describeWithdrawal, finalizeWithdrawal } from '../src/utils/walletWithdrawal.util.js';
import { getReferralCouponDiscount } from '../src/utils/referralCoupon.util.js';
import { restoreCatalogStockInTx } from '../src/utils/catalogStock.util.js';
import { isValidGstin, buildInvoiceTaxDetails } from '../src/utils/invoiceTax.util.js';
import { createPaymentHandlers } from '../src/controllers/payment.controller.js';
import { escapeHtml, normalizeEmail, normalizeShippingAddress } from '../src/utils/customerInput.util.js';

function makeResponse() {
  return {
    headers: {},
    statusCode: 200,
    set(key, value) { this.headers[key] = value; },
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; },
  };
}

test('checkout contact validation keeps postal fields and excludes server metadata', () => {
  assert.deepEqual(normalizeShippingAddress({
    name: ' Shopper ', pincode: '110001', addressLine: 'Test Street', wholesaleCost: 40, affiliateId: 'demo',
  }), { name: 'Shopper', pincode: '110001', addressLine: 'Test Street' });
  assert.equal(normalizeShippingAddress({ phone: ['5550001234'] }), null);
  assert.equal(normalizeShippingAddress('{'), null);
  assert.equal(normalizeEmail('  Shopper+QA@Example.Test  '), 'shopper+qa@example.test');
  assert.equal(normalizeEmail('one@example.test, two@example.test'), '');
  assert.equal(escapeHtml('Shopper & Family'), 'Shopper &amp; Family');
});

test('production config requires server secrets and owner matching uses normalized configuration only', (t) => {
  const previous = process.env.PLATFORM_OWNER_EMAIL;
  t.after(() => {
    if (previous === undefined) delete process.env.PLATFORM_OWNER_EMAIL;
    else process.env.PLATFORM_OWNER_EMAIL = previous;
  });
  delete process.env.PLATFORM_OWNER_EMAIL;
  assert.equal(isPlatformOwnerEmail('owner@example.test'), false);
  process.env.PLATFORM_OWNER_EMAIL = ' Owner@Example.Test ';
  assert.equal(isPlatformOwnerEmail('owner@example.test'), true);
  assert.equal(isPlatformOwnerEmail('other@example.test'), false);
  assert.throws(() => validateProductionEnvironment({ NODE_ENV: 'production' }), /DATABASE_URL.*JWT_SECRET/);
});

test('CORS uses exact origins and OTP limits share a quota across API aliases', async () => {
  const checkOrigin = createOriginCheck({ NODE_ENV: 'production', ALLOWED_ORIGINS: 'https://shop.example.test' });
  assert.equal(checkOrigin('https://shop.example.test'), true);
  assert.equal(checkOrigin('https://localhost:3000'), false);
  assert.equal(checkOrigin('https://shop.example.test.invalid'), false);

  let now = 0;
  const limiter = createRequestLimiter({ now: () => now });
  const request = (path, ip = '192.0.2.1') => {
    const res = makeResponse();
    return limiter({ path, method: 'POST', ip }, res, () => {}).then(() => res);
  };
  for (let index = 0; index < 5; index += 1) {
    assert.equal((await request('/api/v1/orders/send-cod-otp')).statusCode, 200);
  }
  assert.equal((await request('/api/orders/send-cod-otp')).statusCode, 429);
  assert.equal((await request('/api/orders/send-cod-otp', '192.0.2.2')).statusCode, 200);
  now = 60_000;
  assert.equal((await request('/api/orders/send-cod-otp')).statusCode, 200);
});

test('withdrawal transitions release the held amount once and a supplier rejection creates no spendable balance', async () => {
  const row = {
    id: 'withdrawal-1', walletId: 'wallet-1', amount: 500, type: 'debit',
    description: 'Payout Request to Test Bank | Status: PENDING | Type: ON_DEMAND',
    withdrawalStatus: 'PENDING', withdrawalFromBalance: false,
  };
  const wallet = { balance: 0, pending: 500 };
  const tx = {
    walletTransaction: {
      findUnique: async () => ({ ...row }),
      updateMany: async ({ where, data }) => {
        if (row.withdrawalStatus !== where.withdrawalStatus) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      },
      create: async ({ data }) => data,
    },
    wallet: {
      updateMany: async ({ data }) => {
        wallet.pending -= data.pending.decrement;
        wallet.balance += data.balance?.increment || 0;
        return { count: 1 };
      },
    },
  };
  const client = { $transaction: (callback) => callback(tx) };
  const attempts = await Promise.allSettled([
    finalizeWithdrawal(client, row.id, { status: 'REJECTED', notes: 'Bank rejected request' }),
    finalizeWithdrawal(client, row.id, { status: 'REJECTED', notes: 'Duplicate request' }),
  ]);
  assert.equal(attempts.filter((outcome) => outcome.status === 'fulfilled').length, 1);
  assert.deepEqual(wallet, { balance: 0, pending: 0 });
  assert.equal(describeWithdrawal({ type: 'debit', description: 'Dropshipper Bulk Prepaid Settlement' }), null);
});

test('supplier payout uses cost snapshot and flags ambiguous historical marked-up lines', () => {
  const result = computeSupplierFinancialsFromData({ orderItems: [
    { price: 800, supplierCostSnapshot: 500, quantity: 1, itemStatus: 'DELIVERED' },
    { price: 800, quantity: 1, itemStatus: 'DELIVERED', order: { shippingAddress: { resellerMargin: 300 } } },
  ] });
  assert.equal(result.settledAmount, 495);
  assert.equal(result.unreconciledItemCount, 1);
});

test('stock restoration is capped to the original quantity', async () => {
  const line = { id: 'line-1', productId: 'product-1', quantity: 3, catalogRestockedQuantity: 0 };
  let restored = 0;
  const tx = {
    orderItem: {
      findMany: async () => [{ ...line }],
      updateMany: async ({ where, data }) => {
        if (line.catalogRestockedQuantity !== where.catalogRestockedQuantity) return { count: 0 };
        line.catalogRestockedQuantity += data.catalogRestockedQuantity.increment;
        return { count: 1 };
      },
    },
    product: { update: async ({ data }) => { restored += data.stock.increment; } },
  };
  await restoreCatalogStockInTx(tx, 'order-1', [{ orderItemId: line.id, quantity: 2 }]);
  await restoreCatalogStockInTx(tx, 'order-1');
  await restoreCatalogStockInTx(tx, 'order-1');
  assert.equal(restored, 3);
});

test('referral coupon is limited to an eligible first order and rejects self-referral', async () => {
  const client = {
    profile: {
      findUnique: async () => ({ id: 'customer', isActive: true, email: 'customer@example.test' }),
      findMany: async () => [{ id: 'referrer' }],
    },
    order: { findFirst: async () => null },
    referralCouponRedemption: { findUnique: async () => null },
  };
  assert.equal(await getReferralCouponDiscount(client, 'MSHOPPY1234', 500, 'customer'), 100);
  client.order.findFirst = async () => ({ id: 'prior' });
  assert.equal(await getReferralCouponDiscount(client, 'MSHOPPY1234', 500, 'customer'), 0);
  client.order.findFirst = async () => null;
  client.profile.findMany = async () => [{ id: 'customer' }];
  assert.equal(await getReferralCouponDiscount(client, 'MSHOPPY1234', 500, 'customer'), 0);
});

test('Razorpay webhook verifies raw bytes and an already applied capture returns its existing order', async (t) => {
  const saved = Object.fromEntries(['RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET'].map((key) => [key, process.env[key]]));
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  process.env.RAZORPAY_KEY_ID = 'rzp_test_example';
  process.env.RAZORPAY_KEY_SECRET = 'payment-test-key';
  process.env.RAZORPAY_WEBHOOK_SECRET = 'test-webhook-only';
  const { receiveRazorpayWebhook } = createPaymentHandlers({ prismaClient: {
    razorpayCheckout: {
      findUnique: async () => ({ userId: 'buyer', orderId: 'order-existing', paymentId: 'pay_test' }),
    },
    order: { findUnique: async () => ({ id: 'order-existing', items: [] }) },
  } });
  const raw = Buffer.from(JSON.stringify({
    event: 'payment.captured', payload: { payment: { entity: { id: 'pay_test', order_id: 'order_test', status: 'captured' } } },
  }));
  const signature = crypto.createHmac('sha256', process.env.RAZORPAY_WEBHOOK_SECRET).update(raw).digest('hex');
  const res = makeResponse();
  await receiveRazorpayWebhook({ body: raw, get: () => signature }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.data.id, 'order-existing');
  const invalid = makeResponse();
  await receiveRazorpayWebhook({ body: Buffer.concat([raw, Buffer.from(' ')]), get: () => signature }, invalid);
  assert.equal(invalid.statusCode, 400);
});

test('invoice tax splits the configured rate by place of supply', () => {
  const gstin = '27ABCDE1234F1Z' + [...'0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ'].find((digit) =>
    isValidGstin('27ABCDE1234F1Z' + digit));
  const items = [{ price: 118, quantity: 1, product: { title: 'Test item', specifications: [
    { label: 'HSN', value: '6204' }, { label: 'GST rate', value: '18%' },
  ] } }];
  const interstate = buildInvoiceTaxDetails(items, { gstin }, { state: 'Gujarat' });
  assert.deepEqual([interstate.taxable, interstate.igst, interstate.cgst], [10000, 1800, 0]);
  const intrastate = buildInvoiceTaxDetails(items, { gstin }, { state: 'Maharashtra' });
  assert.deepEqual([intrastate.igst, intrastate.cgst, intrastate.sgst], [0, 900, 900]);
  assert.throws(() => buildInvoiceTaxDetails(items, {}, { state: 'Gujarat' }), /valid supplier GSTIN/);
});

test('admin full refund rejects mismatched amounts before wallet mutation', async (t) => {
  const [{ default: prisma }, { updateReturnStatus }] = await Promise.all([
    import('../src/config/prisma.js'),
    import('../src/controllers/admin/adminReturns.controller.js'),
  ]);
  const oldReturnRequests = prisma.returnRequest;
  const oldTransaction = prisma.$transaction;
  t.after(() => {
    prisma.returnRequest = oldReturnRequests;
    prisma.$transaction = oldTransaction;
  });
  const record = {
    id: 'return-1', status: 'received_at_hub', refundEligible: true,
    orderId: 'order-1', order: { paymentStatus: 'PAID', totalAmount: 200, shippingAddress: {} },
  };
  prisma.returnRequest = { findUnique: async () => record };
  prisma.$transaction = async (run) => run({ returnRequest: prisma.returnRequest });
  for (const refundAmount of [201, 199, [200], true]) {
    const response = makeResponse();
    await updateReturnStatus({
      params: { id: record.id }, body: { status: 'refunded', refundAmount },
      adminPermissions: ['returns', 'finance'],
    }, response);
    assert.equal(response.statusCode, 400);
    assert.match(response.body.message, /match the amount paid/);
  }
});

test('proof of delivery requires the stored OTP and rejects the legacy verification flag', async (t) => {
  const [{ default: prisma }, { submitProofOfDelivery }] = await Promise.all([
    import('../src/config/prisma.js'),
    import('../src/services/logistics/ndr.service.js'),
  ]);
  const oldTransaction = prisma.$transaction;
  t.after(() => { prisma.$transaction = oldTransaction; });
  let written = 0;
  const shipment = { id: 'shipment-1', status: 'OUT_FOR_DELIVERY', deliveryOtp: '4382' };
  prisma.$transaction = async (run) => run({
    logisticsShipment: {
      findUnique: async () => ({ ...shipment }),
      updateMany: async ({ data }) => {
        written += 1;
        Object.assign(shipment, data);
        return { count: 1 };
      },
    },
    proofOfDelivery: { create: async ({ data }) => data },
    shipmentTrackingEvent: { create: async () => ({}) },
  });
  await assert.rejects(submitProofOfDelivery({
    shipmentId: shipment.id, receiverName: 'Recipient', otpVerified: true,
  }), /valid delivery OTP/);
  assert.equal(written, 0);
  const result = await submitProofOfDelivery({
    shipmentId: shipment.id, receiverName: 'Recipient', deliveryOtp: '4382',
  });
  assert.equal(result.pod.otpVerified, true);
  assert.equal(result.shipment.deliveryOtp, null);
  assert.equal(written, 1);
});
