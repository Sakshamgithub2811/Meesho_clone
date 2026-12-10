-- Migration: serverless_persistence_and_reverse_logistics
-- Incremental PostgreSQL migration matching backend/prisma/schema.prisma 1:1.
-- Applies idempotently onto an existing baseline schema (where the 23 pre-existing core & logistics tables already exist).
-- Fresh empty DB bootstrap order:
--   1) npx prisma db push
--   2) npx prisma migrate resolve --applied 20261210040937_serverless_persistence_and_reverse_logistics

-- ── 1. Extend existing tables for Reverse Logistics, Rider QC & Track C Ops ──

ALTER TABLE "return_requests"
  ADD COLUMN IF NOT EXISTS "admin_notes" TEXT,
  ADD COLUMN IF NOT EXISTS "pickup_otp" TEXT,
  ADD COLUMN IF NOT EXISTS "qc_status" TEXT,
  ADD COLUMN IF NOT EXISTS "qc_checklist" JSONB,
  ADD COLUMN IF NOT EXISTS "qc_notes" TEXT,
  ADD COLUMN IF NOT EXISTS "qc_photos" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN IF NOT EXISTS "refund_eligible" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "hub_received_at" TIMESTAMP(3);

ALTER TABLE "logistics_shipments"
  ADD COLUMN IF NOT EXISTS "shipment_type" TEXT NOT NULL DEFAULT 'FORWARD',
  ADD COLUMN IF NOT EXISTS "is_reverse" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "return_request_id" TEXT,
  ADD COLUMN IF NOT EXISTS "pickup_request_id" TEXT,
  ADD COLUMN IF NOT EXISTS "reverse_qc_status" TEXT,
  ADD COLUMN IF NOT EXISTS "reverse_qc_checklist" JSONB,
  ADD COLUMN IF NOT EXISTS "reverse_qc_notes" TEXT,
  ADD COLUMN IF NOT EXISTS "reverse_qc_photos" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN IF NOT EXISTS "reverse_qc_completed_at" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "reverse_qc_completed_by" TEXT,
  ADD COLUMN IF NOT EXISTS "hub_inbound_disposition" TEXT,
  ADD COLUMN IF NOT EXISTS "hub_inbound_notes" TEXT,
  ADD COLUMN IF NOT EXISTS "hub_inbound_received_at" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "hub_inbound_verified_by" TEXT;

ALTER TABLE "pickup_requests"
  ADD COLUMN IF NOT EXISTS "pickup_type" TEXT NOT NULL DEFAULT 'FORWARD_MANIFEST';

ALTER TABLE "proof_of_delivery"
  ADD COLUMN IF NOT EXISTS "proof_type" TEXT NOT NULL DEFAULT 'FORWARD_DELIVERY',
  ADD COLUMN IF NOT EXISTS "qc_passed" BOOLEAN,
  ADD COLUMN IF NOT EXISTS "qc_checklist" JSONB,
  ADD COLUMN IF NOT EXISTS "qc_notes" TEXT,
  ADD COLUMN IF NOT EXISTS "photo_urls" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

ALTER TABLE "logistics_fleet_vehicles"
  ADD COLUMN IF NOT EXISTS "assigned_rider_id" TEXT,
  ADD COLUMN IF NOT EXISTS "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

ALTER TABLE "logistics_expenses"
  ADD COLUMN IF NOT EXISTS "manifest_id" TEXT,
  ADD COLUMN IF NOT EXISTS "variance_amount" DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS "notes" TEXT,
  ADD COLUMN IF NOT EXISTS "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

ALTER TABLE "delivery_runsheets"
  ADD COLUMN IF NOT EXISTS "runsheet_type" TEXT NOT NULL DEFAULT 'DELIVERY';

-- ── 2. Serverless Persistence & Configuration Tables ──

CREATE TABLE IF NOT EXISTS "cod_otp_verifications" (
  "id" TEXT NOT NULL,
  "lookup_key" TEXT NOT NULL,
  "email" TEXT,
  "phone" TEXT,
  "otp" TEXT NOT NULL,
  "expires_at" TIMESTAMP(3) NOT NULL,
  "last_sent_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "verified" BOOLEAN NOT NULL DEFAULT false,
  "verification_token" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "cod_otp_verifications_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "staff_role_configs" (
  "id" TEXT NOT NULL,
  "firebase_uid" TEXT,
  "email" TEXT NOT NULL,
  "full_name" TEXT NOT NULL,
  "role" TEXT NOT NULL DEFAULT 'PENDING',
  "permissions" JSONB NOT NULL DEFAULT '[]',
  "status" TEXT NOT NULL DEFAULT 'PENDING_VERIFICATION',
  "is_verified" BOOLEAN NOT NULL DEFAULT false,
  "created_by" TEXT,
  "verified_by" TEXT,
  "verified_at" TIMESTAMP(3),
  "updated_by" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "staff_role_configs_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "platform_settings_configs" (
  "id" TEXT NOT NULL DEFAULT 'default',
  "commission_rate" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "min_payout_threshold" DOUBLE PRECISION NOT NULL DEFAULT 500,
  "free_shipping_threshold" DOUBLE PRECISION NOT NULL DEFAULT 499,
  "shipping_fee" DOUBLE PRECISION NOT NULL DEFAULT 49,
  "cod_enabled" BOOLEAN NOT NULL DEFAULT true,
  "maintenance_mode" BOOLEAN NOT NULL DEFAULT false,
  "support_email" TEXT NOT NULL DEFAULT 'support@mshoppy.in',
  "support_phone" TEXT NOT NULL DEFAULT '1800-890-1234',
  "updated_by" TEXT DEFAULT 'Super Admin',
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "platform_settings_configs_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "flash_sale_configs" (
  "id" TEXT NOT NULL DEFAULT 'flash_sale_active',
  "title" TEXT NOT NULL DEFAULT 'Midnight Flash Sale',
  "subtitle" TEXT NOT NULL DEFAULT 'Up to 75% Off Everything',
  "banner_badge" TEXT NOT NULL DEFAULT 'Live Lightning Drops',
  "deal_badge" TEXT NOT NULL DEFAULT '⚡ Limited Stock • Extra 15% Off',
  "reseller_bonus_note" TEXT NOT NULL DEFAULT 'Earn up to ₹150 extra reseller commission per order during this flash sale!',
  "end_time" TIMESTAMP(3) NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "min_discount" INTEGER NOT NULL DEFAULT 40,
  "featured_product_ids" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "flash_sale_configs_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "admin_audit_logs" (
  "id" TEXT NOT NULL,
  "admin_email" TEXT NOT NULL DEFAULT 'admin@meesho.com',
  "admin_name" TEXT NOT NULL DEFAULT 'Admin',
  "action" TEXT NOT NULL DEFAULT 'GENERAL_ACTION',
  "target_type" TEXT NOT NULL DEFAULT 'GENERAL',
  "target_id" TEXT,
  "details" TEXT NOT NULL DEFAULT '',
  "ip_address" TEXT NOT NULL DEFAULT '127.0.0.1',
  "timestamp" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "admin_audit_logs_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "newsletter_subscribers" (
  "id" TEXT NOT NULL,
  "email" TEXT NOT NULL,
  "source" TEXT NOT NULL DEFAULT 'WEB_FOOTER',
  "promo_code" TEXT NOT NULL DEFAULT 'WELCOME10',
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "subscribed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "unsubscribed_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "newsletter_subscribers_pkey" PRIMARY KEY ("id")
);

-- ── 3. Formalized Existing Raw-SQL Tables ──

CREATE TABLE IF NOT EXISTS "store_spf_claims" (
  "id" TEXT NOT NULL,
  "store_id" TEXT NOT NULL,
  "order_id" TEXT NOT NULL,
  "return_request_id" TEXT,
  "product_title" TEXT NOT NULL DEFAULT 'Returned Item',
  "product_image" TEXT,
  "claim_type" TEXT NOT NULL DEFAULT 'WRONG_ITEM',
  "claim_amount" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "description" TEXT NOT NULL DEFAULT '',
  "unboxing_proof_urls" JSONB NOT NULL DEFAULT '[]',
  "status" TEXT NOT NULL DEFAULT 'UNDER_REVIEW',
  "compensation_utr" TEXT,
  "reviewer_notes" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "store_spf_claims_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "store_audit_logs" (
  "id" TEXT NOT NULL,
  "store_id" TEXT NOT NULL,
  "staff_id" TEXT,
  "staff_name" TEXT NOT NULL DEFAULT 'Staff Member',
  "staff_role" TEXT NOT NULL DEFAULT 'STAFF',
  "action" TEXT NOT NULL DEFAULT 'ACTION',
  "resource_type" TEXT NOT NULL DEFAULT 'GENERAL',
  "resource_id" TEXT,
  "description" TEXT NOT NULL DEFAULT '',
  "metadata" JSONB NOT NULL DEFAULT '{}',
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "store_audit_logs_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "login_otps" (
  "email" VARCHAR(255) NOT NULL,
  "otp" VARCHAR(10) NOT NULL,
  "full_name" VARCHAR(255),
  "expires_at" BIGINT NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "login_otps_pkey" PRIMARY KEY ("email")
);

-- ── 4. Indexes & Unique Constraints ──

CREATE UNIQUE INDEX IF NOT EXISTS "cod_otp_verifications_lookup_key_key" ON "cod_otp_verifications"("lookup_key");
CREATE INDEX IF NOT EXISTS "cod_otp_verifications_email_idx" ON "cod_otp_verifications"("email");
CREATE INDEX IF NOT EXISTS "cod_otp_verifications_phone_idx" ON "cod_otp_verifications"("phone");
CREATE INDEX IF NOT EXISTS "cod_otp_verifications_expires_at_idx" ON "cod_otp_verifications"("expires_at");

CREATE UNIQUE INDEX IF NOT EXISTS "staff_role_configs_firebase_uid_key" ON "staff_role_configs"("firebase_uid");
CREATE UNIQUE INDEX IF NOT EXISTS "staff_role_configs_email_key" ON "staff_role_configs"("email");
CREATE INDEX IF NOT EXISTS "staff_role_configs_role_idx" ON "staff_role_configs"("role");
CREATE INDEX IF NOT EXISTS "staff_role_configs_status_idx" ON "staff_role_configs"("status");

CREATE INDEX IF NOT EXISTS "admin_audit_logs_target_type_idx" ON "admin_audit_logs"("target_type");
CREATE INDEX IF NOT EXISTS "admin_audit_logs_admin_email_idx" ON "admin_audit_logs"("admin_email");
CREATE INDEX IF NOT EXISTS "admin_audit_logs_timestamp_idx" ON "admin_audit_logs"("timestamp" DESC);

CREATE UNIQUE INDEX IF NOT EXISTS "newsletter_subscribers_email_key" ON "newsletter_subscribers"("email");
CREATE INDEX IF NOT EXISTS "newsletter_subscribers_is_active_idx" ON "newsletter_subscribers"("is_active");

CREATE INDEX IF NOT EXISTS "store_spf_claims_store_id_idx" ON "store_spf_claims"("store_id");
CREATE INDEX IF NOT EXISTS "store_spf_claims_order_id_idx" ON "store_spf_claims"("order_id");
CREATE INDEX IF NOT EXISTS "store_spf_claims_return_request_id_idx" ON "store_spf_claims"("return_request_id");
CREATE INDEX IF NOT EXISTS "store_spf_claims_status_idx" ON "store_spf_claims"("status");

CREATE INDEX IF NOT EXISTS "store_audit_logs_store_id_idx" ON "store_audit_logs"("store_id");
CREATE INDEX IF NOT EXISTS "store_audit_logs_created_at_idx" ON "store_audit_logs"("created_at" DESC);

CREATE INDEX IF NOT EXISTS "logistics_warehouse_stock_product_id_idx" ON "logistics_warehouse_stock"("product_id");
CREATE INDEX IF NOT EXISTS "logistics_shipments_shipment_type_idx" ON "logistics_shipments"("shipment_type");
CREATE INDEX IF NOT EXISTS "logistics_shipments_return_request_id_idx" ON "logistics_shipments"("return_request_id");
CREATE INDEX IF NOT EXISTS "logistics_shipments_pickup_request_id_idx" ON "logistics_shipments"("pickup_request_id");
CREATE INDEX IF NOT EXISTS "shipment_packages_shipment_id_idx" ON "shipment_packages"("shipment_id");
CREATE INDEX IF NOT EXISTS "logistics_fleet_vehicles_assigned_rider_id_idx" ON "logistics_fleet_vehicles"("assigned_rider_id");
CREATE INDEX IF NOT EXISTS "logistics_expenses_shipment_id_idx" ON "logistics_expenses"("shipment_id");
CREATE INDEX IF NOT EXISTS "logistics_expenses_manifest_id_idx" ON "logistics_expenses"("manifest_id");

-- ── 5. Idempotent Foreign Key Constraints ──

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'logistics_shipments_return_request_id_fkey') THEN
    ALTER TABLE "logistics_shipments"
      ADD CONSTRAINT "logistics_shipments_return_request_id_fkey"
      FOREIGN KEY ("return_request_id") REFERENCES "return_requests"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'logistics_shipments_pickup_request_id_fkey') THEN
    ALTER TABLE "logistics_shipments"
      ADD CONSTRAINT "logistics_shipments_pickup_request_id_fkey"
      FOREIGN KEY ("pickup_request_id") REFERENCES "pickup_requests"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'logistics_fleet_vehicles_assigned_rider_id_fkey') THEN
    ALTER TABLE "logistics_fleet_vehicles"
      ADD CONSTRAINT "logistics_fleet_vehicles_assigned_rider_id_fkey"
      FOREIGN KEY ("assigned_rider_id") REFERENCES "logistics_riders"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'logistics_expenses_manifest_id_fkey') THEN
    ALTER TABLE "logistics_expenses"
      ADD CONSTRAINT "logistics_expenses_manifest_id_fkey"
      FOREIGN KEY ("manifest_id") REFERENCES "dispatch_manifests"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
