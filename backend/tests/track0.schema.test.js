import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Prisma } from '@prisma/client';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PRISMA_DIR = path.resolve(__dirname, '../prisma');
const MIGRATIONS_DIR = path.join(PRISMA_DIR, 'migrations');

function getModel(name) {
  return Prisma.dmmf.datamodel.models.find((m) => m.name === name);
}

function getField(model, fieldName) {
  return model?.fields.find((f) => f.name === fieldName);
}

test('Track 0 Schema: serverless persistence and raw-SQL Prisma models exist with expected mappings', () => {
  const expectedModels = [
    ['CodOtpVerification', 'cod_otp_verifications'],
    ['StaffRoleConfig', 'staff_role_configs'],
    ['PlatformSettingsConfig', 'platform_settings_configs'],
    ['FlashSaleConfig', 'flash_sale_configs'],
    ['AdminAuditLog', 'admin_audit_logs'],
    ['NewsletterSubscriber', 'newsletter_subscribers'],
    ['StoreSpfClaim', 'store_spf_claims'],
    ['StoreAuditLog', 'store_audit_logs'],
    ['LoginOtp', 'login_otps'],
  ];

  for (const [modelName, dbName] of expectedModels) {
    const model = getModel(modelName);
    assert.ok(model, `Expected Prisma model ${modelName} to exist`);
    assert.equal(model.dbName, dbName, `Expected ${modelName} to map to table "${dbName}"`);
  }

  const codOtp = getModel('CodOtpVerification');
  for (const field of ['lookupKey', 'email', 'phone', 'otp', 'expiresAt', 'lastSentAt', 'attempts', 'verified', 'verificationToken']) {
    assert.ok(getField(codOtp, field), `CodOtpVerification missing field "${field}"`);
  }

  const settings = getModel('PlatformSettingsConfig');
  const commissionField = getField(settings, 'commissionRate');
  assert.ok(commissionField, 'PlatformSettingsConfig missing commissionRate');
  assert.equal(commissionField.default, 0, 'PlatformSettingsConfig.commissionRate must default to 0');

  const spf = getModel('StoreSpfClaim');
  for (const field of [
    'storeId',
    'orderId',
    'returnRequestId',
    'productTitle',
    'productImage',
    'claimType',
    'claimAmount',
    'description',
    'unboxingProofUrls',
    'status',
    'compensationUtr',
    'reviewerNotes',
    'createdAt',
    'updatedAt',
  ]) {
    assert.ok(getField(spf, field), `StoreSpfClaim missing field "${field}"`);
  }

  const storeAudit = getModel('StoreAuditLog');
  for (const field of [
    'storeId',
    'staffId',
    'staffName',
    'staffRole',
    'action',
    'resourceType',
    'resourceId',
    'description',
    'metadata',
    'createdAt',
  ]) {
    assert.ok(getField(storeAudit, field), `StoreAuditLog missing field "${field}"`);
  }

  const loginOtp = getModel('LoginOtp');
  const emailField = getField(loginOtp, 'email');
  const expiresAtField = getField(loginOtp, 'expiresAt');
  assert.ok(emailField?.isId, 'LoginOtp.email must be @id');
  assert.equal(expiresAtField?.type, 'BigInt', 'LoginOtp.expiresAt must be BigInt');
});

test('Track 0 Schema: reverse pickup QC and Track C operations fields exist on logistics & return models', () => {
  const shipment = getModel('LogisticsShipment');
  for (const field of [
    'shipmentType',
    'isReverse',
    'returnRequestId',
    'returnRequest',
    'pickupRequestId',
    'pickupRequest',
    'reverseQcStatus',
    'reverseQcChecklist',
    'reverseQcNotes',
    'reverseQcPhotos',
    'reverseQcCompletedAt',
    'reverseQcCompletedBy',
    'hubInboundDisposition',
    'hubInboundNotes',
    'hubInboundReceivedAt',
    'hubInboundVerifiedBy',
  ]) {
    assert.ok(getField(shipment, field), `LogisticsShipment missing field "${field}"`);
  }

  const pod = getModel('ProofOfDelivery');
  for (const field of ['proofType', 'qcPassed', 'qcChecklist', 'qcNotes', 'photoUrls']) {
    assert.ok(getField(pod, field), `ProofOfDelivery missing field "${field}"`);
  }

  const returnReq = getModel('ReturnRequest');
  for (const field of [
    'adminNotes',
    'pickupOtp',
    'qcStatus',
    'qcChecklist',
    'qcNotes',
    'qcPhotos',
    'refundEligible',
    'hubReceivedAt',
    'reverseShipments',
  ]) {
    assert.ok(getField(returnReq, field), `ReturnRequest missing field "${field}"`);
  }

  const pickupReq = getModel('PickupRequest');
  assert.ok(getField(pickupReq, 'pickupType'), 'PickupRequest missing field "pickupType"');
  assert.ok(getField(pickupReq, 'shipments'), 'PickupRequest missing relation "shipments"');

  const fleet = getModel('LogisticsFleetVehicle');
  assert.ok(getField(fleet, 'assignedRiderId'), 'LogisticsFleetVehicle missing field "assignedRiderId"');
  assert.ok(getField(fleet, 'updatedAt'), 'LogisticsFleetVehicle missing field "updatedAt"');

  const expense = getModel('LogisticsExpense');
  assert.ok(getField(expense, 'manifestId'), 'LogisticsExpense missing field "manifestId"');
  assert.ok(getField(expense, 'varianceAmount'), 'LogisticsExpense missing field "varianceAmount"');

  const runsheet = getModel('DeliveryRunsheet');
  assert.ok(getField(runsheet, 'runsheetType'), 'DeliveryRunsheet missing field "runsheetType"');
});

test('Track 0 Migration: SQL migration covers all new tables and reverse logistics columns', () => {
  assert.ok(fs.existsSync(MIGRATIONS_DIR), 'Expected backend/prisma/migrations directory to exist');
  const entries = fs.readdirSync(MIGRATIONS_DIR).filter((e) => e.endsWith('_serverless_persistence_and_reverse_logistics'));
  assert.equal(entries.length, 1, 'Expected one *_serverless_persistence_and_reverse_logistics migration directory');

  const sqlPath = path.join(MIGRATIONS_DIR, entries[0], 'migration.sql');
  assert.ok(fs.existsSync(sqlPath), 'Expected migration.sql to exist');

  const sql = fs.readFileSync(sqlPath, 'utf-8');
  const requiredTokens = [
    'cod_otp_verifications',
    'staff_role_configs',
    'platform_settings_configs',
    'flash_sale_configs',
    'admin_audit_logs',
    'newsletter_subscribers',
    'store_spf_claims',
    'store_audit_logs',
    'login_otps',
    'ALTER TABLE "logistics_shipments"',
    '"shipment_type"',
    '"is_reverse"',
    '"return_request_id"',
    '"reverse_qc_status"',
    'ALTER TABLE "proof_of_delivery"',
    '"proof_type"',
    'ALTER TABLE "return_requests"',
    '"refund_eligible"',
    'ALTER TABLE "logistics_fleet_vehicles"',
    '"assigned_rider_id"',
    'ALTER TABLE "logistics_expenses"',
    '"manifest_id"',
  ];

  for (const token of requiredTokens) {
    assert.ok(sql.includes(token), `Expected migration.sql to contain "${token}"`);
  }

  assert.equal(
    sql.includes('idempotent for fresh and existing DBs'),
    false,
    'migration.sql must not claim to initialize fresh DBs standalone without baseline'
  );
  assert.ok(
    sql.includes('npx prisma db push') &&
      sql.includes('npx prisma migrate resolve --applied 20261210040937_serverless_persistence_and_reverse_logistics'),
    'Expected migration.sql header to document fresh-DB bootstrap order'
  );

  for (const col of ['"qc_photos"', '"reverse_qc_photos"', '"photo_urls"', '"featured_product_ids"']) {
    assert.ok(
      sql.includes(`${col} TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[]`),
      `Expected ${col} in migration.sql to be TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[]`
    );
  }
});
