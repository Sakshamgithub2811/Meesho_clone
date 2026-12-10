-- CreateEnum
CREATE TYPE "UserRole" AS ENUM ('CUSTOMER', 'RESELLER', 'SUPPLIER', 'DRIVER', 'ADMIN', 'DROPSHIPPER', 'LOGISTICS_MANAGER');

-- CreateEnum
CREATE TYPE "KYCStatus" AS ENUM ('PENDING', 'UNDER_REVIEW', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "OrderStatus" AS ENUM ('ORDERED', 'CONFIRMED', 'SHIPPED', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED', 'RETURN_REQUESTED', 'RETURNED', 'REFUNDED');

-- CreateEnum
CREATE TYPE "PaymentStatus" AS ENUM ('PENDING', 'PAID', 'FAILED', 'REFUNDED');

-- CreateEnum
CREATE TYPE "PaymentMethod" AS ENUM ('COD', 'UPI', 'CARD', 'NETBANKING', 'WALLET');

-- CreateEnum
CREATE TYPE "TicketStatus" AS ENUM ('OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED');

-- CreateEnum
CREATE TYPE "PageStatus" AS ENUM ('PUBLISHED', 'DRAFT');

-- CreateTable
CREATE TABLE "profiles" (
    "id" TEXT NOT NULL,
    "email" TEXT,
    "phone" TEXT,
    "full_name" TEXT,
    "avatar_url" TEXT,
    "role" "UserRole" NOT NULL DEFAULT 'CUSTOMER',
    "password_hash" TEXT,
    "store_name" TEXT,
    "gstin" TEXT,
    "pan" TEXT,
    "bank_details" JSONB,
    "tier" TEXT DEFAULT 'Silver',
    "tier_label" TEXT DEFAULT 'Silver Supplier',
    "rating" DOUBLE PRECISION NOT NULL DEFAULT 5.0,
    "followers" TEXT DEFAULT '0',
    "experience_years" TEXT DEFAULT '1+',
    "supplier_role" TEXT DEFAULT 'OWNER',
    "permissions" JSONB DEFAULT '[]',
    "station" TEXT DEFAULT 'Main Office & Hub',
    "parent_supplier_id" TEXT,
    "approval_status" TEXT DEFAULT 'APPROVED',
    "rejection_reason" TEXT,
    "is_deleted" BOOLEAN NOT NULL DEFAULT false,
    "deleted_at" TIMESTAMP(3),
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "profiles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "addresses" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "full_name" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "pincode" TEXT NOT NULL,
    "address_line" TEXT NOT NULL,
    "city" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "addresses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "categories" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "image_url" TEXT,
    "parent_id" TEXT,
    "status" TEXT NOT NULL DEFAULT 'APPROVED',
    "requested_by_supplier_id" TEXT,
    "rejection_reason" TEXT,
    "attribute_schema" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "categories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "products" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "price" DOUBLE PRECISION NOT NULL,
    "original_price" DOUBLE PRECISION,
    "discount_percentage" INTEGER NOT NULL DEFAULT 0,
    "rating" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "reviews_count" INTEGER NOT NULL DEFAULT 0,
    "category_slug" TEXT NOT NULL,
    "sub_category" TEXT,
    "images" TEXT[],
    "sizes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "colors" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "thickness" TEXT,
    "thicknesses" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "sku" TEXT,
    "variants" JSONB DEFAULT '[]',
    "specifications" JSONB DEFAULT '[]',
    "video_url" TEXT,
    "video_type" TEXT,
    "stock" INTEGER NOT NULL DEFAULT 50,
    "is_free_delivery" BOOLEAN NOT NULL DEFAULT true,
    "supplier_name" TEXT NOT NULL DEFAULT 'Verified Supplier',
    "supplier_id" TEXT,
    "is_deleted" BOOLEAN NOT NULL DEFAULT false,
    "deleted_at" TIMESTAMP(3),
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "approval_status" TEXT NOT NULL DEFAULT 'APPROVED',
    "rejection_reason" TEXT,
    "approved_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "products_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cart_items" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL DEFAULT 1,
    "size" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cart_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "wishlist_items" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "wishlist_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "orders" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "total_amount" DOUBLE PRECISION NOT NULL,
    "shipping_address" JSONB NOT NULL,
    "payment_method" "PaymentMethod" NOT NULL DEFAULT 'COD',
    "payment_status" "PaymentStatus" NOT NULL DEFAULT 'PENDING',
    "order_status" "OrderStatus" NOT NULL DEFAULT 'ORDERED',
    "is_deleted" BOOLEAN NOT NULL DEFAULT false,
    "deleted_at" TIMESTAMP(3),
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_items" (
    "id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "price" DOUBLE PRECISION NOT NULL,
    "size" TEXT,
    "item_status" "OrderStatus" NOT NULL DEFAULT 'ORDERED',

    CONSTRAINT "order_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reviews" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "rating" INTEGER NOT NULL,
    "title" TEXT,
    "comment" TEXT,
    "images" TEXT[],
    "is_hidden" BOOLEAN NOT NULL DEFAULT false,
    "admin_reply" TEXT,
    "status" TEXT NOT NULL DEFAULT 'APPROVED',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "reviews_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "wallets" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "balance" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "pending" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "wallets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "wallet_transactions" (
    "id" TEXT NOT NULL,
    "wallet_id" TEXT NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL,
    "type" TEXT NOT NULL,
    "description" TEXT,
    "order_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "wallet_transactions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "kyc_applications" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "status" "KYCStatus" NOT NULL DEFAULT 'PENDING',
    "documents" JSONB NOT NULL,
    "admin_notes" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "kyc_applications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "return_requests" (
    "id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'requested',
    "images" TEXT[],
    "admin_notes" TEXT,
    "pickup_otp" TEXT,
    "qc_status" TEXT,
    "qc_checklist" JSONB,
    "qc_notes" TEXT,
    "qc_photos" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "refund_eligible" BOOLEAN NOT NULL DEFAULT false,
    "hub_received_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "return_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notifications" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "is_read" BOOLEAN NOT NULL DEFAULT false,
    "data" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "support_tickets" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "status" "TicketStatus" NOT NULL DEFAULT 'OPEN',
    "priority" TEXT NOT NULL DEFAULT 'normal',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "support_tickets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "delivery_tasks" (
    "id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "driver_id" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "pickup_time" TIMESTAMP(3),
    "delivery_time" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "delivery_tasks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "referrals" (
    "id" TEXT NOT NULL,
    "referrer_id" TEXT NOT NULL,
    "referred_id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "reward_amount" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "is_redeemed" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "referrals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "banners" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "subtitle" TEXT,
    "image_url" TEXT NOT NULL,
    "target_url" TEXT NOT NULL DEFAULT '/',
    "badge_text" TEXT DEFAULT 'MEGA SALE',
    "badge_color" TEXT DEFAULT 'bg-purple-600 text-white',
    "display_order" INTEGER NOT NULL DEFAULT 1,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "clicks_count" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "banners_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "coupons" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "type" TEXT NOT NULL DEFAULT 'FLAT',
    "value" DOUBLE PRECISION NOT NULL,
    "min_order" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "max_discount" DOUBLE PRECISION,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "usage_limit" INTEGER,
    "used_count" INTEGER NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "coupons_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "store_integrations" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "store_domain" TEXT,
    "access_token" TEXT,
    "webhook_secret" TEXT,
    "is_connected" BOOLEAN NOT NULL DEFAULT false,
    "auto_sync_orders" BOOLEAN NOT NULL DEFAULT true,
    "auto_push_tracking" BOOLEAN NOT NULL DEFAULT true,
    "inventory_sync" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "store_integrations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "webhook_logs" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "status" INTEGER NOT NULL DEFAULT 200,
    "status_text" TEXT NOT NULL DEFAULT 'OK',
    "latency" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "webhook_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dropshipper_margin_configs" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "pricing_strategy" TEXT NOT NULL DEFAULT 'FIXED',
    "fixed_markup" DOUBLE PRECISION NOT NULL DEFAULT 200,
    "percentage_markup" DOUBLE PRECISION NOT NULL DEFAULT 25,
    "smart_rounding" BOOLEAN NOT NULL DEFAULT true,
    "shipping_mode" TEXT NOT NULL DEFAULT 'FREE_TO_CUSTOMER',
    "estimated_shipping_fee" DOUBLE PRECISION NOT NULL DEFAULT 60,
    "category_rules" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "dropshipper_margin_configs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cms_pages" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "status" "PageStatus" NOT NULL DEFAULT 'PUBLISHED',
    "meta_title" TEXT,
    "meta_description" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "cms_pages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fcm_devices" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "device_type" TEXT DEFAULT 'web',
    "user_agent" TEXT,
    "last_seen" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fcm_devices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "logistics_warehouses" (
    "id" TEXT NOT NULL,
    "warehouse_code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" TEXT NOT NULL DEFAULT 'CENTRAL_HUB',
    "contact_person" TEXT,
    "phone" TEXT NOT NULL,
    "email" TEXT,
    "address_line1" TEXT NOT NULL,
    "address_line2" TEXT,
    "city" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "pincode" TEXT NOT NULL,
    "latitude" DOUBLE PRECISION,
    "longitude" DOUBLE PRECISION,
    "operating_hours" TEXT DEFAULT '08:00 - 20:00 IST',
    "max_daily_capacity" INTEGER NOT NULL DEFAULT 5000,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "is_deleted" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "logistics_warehouses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "logistics_warehouse_stock" (
    "id" TEXT NOT NULL,
    "warehouse_id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "zone" TEXT NOT NULL DEFAULT 'Zone-A',
    "aisle" TEXT NOT NULL DEFAULT 'Aisle-01',
    "rack" TEXT NOT NULL DEFAULT 'Rack-01',
    "bin" TEXT NOT NULL DEFAULT 'Bin-01',
    "available_stock" INTEGER NOT NULL DEFAULT 0,
    "reserved_stock" INTEGER NOT NULL DEFAULT 0,
    "damaged_stock" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "logistics_warehouse_stock_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "logistics_partners" (
    "id" TEXT NOT NULL,
    "partner_code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "tracking_url_template" TEXT,
    "api_endpoint" TEXT,
    "api_key_encrypted" TEXT,
    "webhook_secret" TEXT,
    "serviceType" TEXT NOT NULL DEFAULT 'SURFACE',
    "supports_cod" BOOLEAN NOT NULL DEFAULT true,
    "supports_reverse" BOOLEAN NOT NULL DEFAULT true,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "logistics_partners_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "logistics_rate_cards" (
    "id" TEXT NOT NULL,
    "partner_id" TEXT NOT NULL,
    "zone" TEXT NOT NULL,
    "base_weight_grams" INTEGER NOT NULL DEFAULT 500,
    "base_rate" DOUBLE PRECISION NOT NULL DEFAULT 45.0,
    "incremental_slab_grams" INTEGER NOT NULL DEFAULT 500,
    "incremental_slab_rate" DOUBLE PRECISION NOT NULL DEFAULT 25.0,
    "cod_charge_fixed" DOUBLE PRECISION NOT NULL DEFAULT 30.0,
    "cod_charge_percentage" DOUBLE PRECISION NOT NULL DEFAULT 1.5,
    "fuel_surcharge_percentage" DOUBLE PRECISION NOT NULL DEFAULT 5.0,
    "expected_sla_days" INTEGER NOT NULL DEFAULT 3,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "logistics_rate_cards_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "logistics_serviceable_pincodes" (
    "id" TEXT NOT NULL,
    "pincode" TEXT NOT NULL,
    "city" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "zone" TEXT NOT NULL DEFAULT 'ZONE_D',
    "partner_id" TEXT NOT NULL,
    "is_prepaid_available" BOOLEAN NOT NULL DEFAULT true,
    "is_cod_available" BOOLEAN NOT NULL DEFAULT true,
    "is_reverse_pickup_available" BOOLEAN NOT NULL DEFAULT true,
    "delivery_sla_days" INTEGER NOT NULL DEFAULT 3,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "logistics_serviceable_pincodes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "logistics_shipments" (
    "id" TEXT NOT NULL,
    "shipment_number" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "warehouse_id" TEXT NOT NULL,
    "partner_id" TEXT,
    "awb_number" TEXT,
    "shipment_type" TEXT NOT NULL DEFAULT 'FORWARD',
    "is_reverse" BOOLEAN NOT NULL DEFAULT false,
    "return_request_id" TEXT,
    "pickup_request_id" TEXT,
    "shipping_mode" TEXT NOT NULL DEFAULT 'SURFACE',
    "status" TEXT NOT NULL DEFAULT 'ORDER_CONFIRMED',
    "payment_method" TEXT NOT NULL DEFAULT 'COD',
    "cod_amount" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "total_packages" INTEGER NOT NULL DEFAULT 1,
    "dead_weight_kg" DOUBLE PRECISION NOT NULL DEFAULT 0.5,
    "volumetric_weight_kg" DOUBLE PRECISION NOT NULL DEFAULT 0.5,
    "billable_weight_kg" DOUBLE PRECISION NOT NULL DEFAULT 0.5,
    "estimated_shipping_cost" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "actual_shipping_cost" DOUBLE PRECISION,
    "estimated_delivery_date" TIMESTAMP(3),
    "actual_delivery_date" TIMESTAMP(3),
    "assigned_driver_id" TEXT,
    "delivery_otp" TEXT,
    "runsheet_id" TEXT,
    "shipping_address_snapshot" JSONB NOT NULL,
    "reverse_qc_status" TEXT,
    "reverse_qc_checklist" JSONB,
    "reverse_qc_notes" TEXT,
    "reverse_qc_photos" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "reverse_qc_completed_at" TIMESTAMP(3),
    "reverse_qc_completed_by" TEXT,
    "hub_inbound_disposition" TEXT,
    "hub_inbound_notes" TEXT,
    "hub_inbound_received_at" TIMESTAMP(3),
    "hub_inbound_verified_by" TEXT,
    "is_deleted" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "logistics_shipments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shipment_packages" (
    "id" TEXT NOT NULL,
    "shipment_id" TEXT NOT NULL,
    "package_number" TEXT NOT NULL,
    "box_type" TEXT NOT NULL DEFAULT 'MEDIUM_BOX',
    "length_cm" DOUBLE PRECISION NOT NULL DEFAULT 20.0,
    "width_cm" DOUBLE PRECISION NOT NULL DEFAULT 15.0,
    "height_cm" DOUBLE PRECISION NOT NULL DEFAULT 10.0,
    "weight_kg" DOUBLE PRECISION NOT NULL DEFAULT 0.5,
    "barcode" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "shipment_packages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shipment_items" (
    "id" TEXT NOT NULL,
    "shipment_id" TEXT NOT NULL,
    "package_id" TEXT,
    "order_item_id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "shipment_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shipment_tracking_events" (
    "id" TEXT NOT NULL,
    "shipment_id" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "event_name" TEXT NOT NULL,
    "location" TEXT,
    "latitude" DOUBLE PRECISION,
    "longitude" DOUBLE PRECISION,
    "description" TEXT,
    "source" TEXT NOT NULL DEFAULT 'SYSTEM',
    "event_time" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "shipment_tracking_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pickup_requests" (
    "id" TEXT NOT NULL,
    "pickup_request_number" TEXT NOT NULL,
    "warehouse_id" TEXT NOT NULL,
    "partner_id" TEXT NOT NULL,
    "scheduled_date" TIMESTAMP(3) NOT NULL,
    "pickup_slot" TEXT NOT NULL DEFAULT '14:00 - 18:00',
    "expected_package_count" INTEGER NOT NULL DEFAULT 1,
    "actual_picked_count" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'REQUESTED',
    "pickup_type" TEXT NOT NULL DEFAULT 'FORWARD_MANIFEST',
    "failure_reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "pickup_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dispatch_manifests" (
    "id" TEXT NOT NULL,
    "manifest_number" TEXT NOT NULL,
    "warehouse_id" TEXT NOT NULL,
    "partner_id" TEXT NOT NULL,
    "total_shipments" INTEGER NOT NULL DEFAULT 0,
    "total_weight_kg" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "handover_person_name" TEXT,
    "courier_driver_name" TEXT,
    "courier_driver_phone" TEXT,
    "vehicle_number" TEXT,
    "signature_url" TEXT,
    "status" TEXT NOT NULL DEFAULT 'GENERATED',
    "handed_over_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "dispatch_manifests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "delivery_attempts" (
    "id" TEXT NOT NULL,
    "shipment_id" TEXT NOT NULL,
    "attempt_number" INTEGER NOT NULL DEFAULT 1,
    "attempt_time" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reason_code" TEXT NOT NULL,
    "driver_remarks" TEXT,
    "customer_action" TEXT,
    "rescheduled_date" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "delivery_attempts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "proof_of_delivery" (
    "id" TEXT NOT NULL,
    "shipment_id" TEXT NOT NULL,
    "proof_type" TEXT NOT NULL DEFAULT 'FORWARD_DELIVERY',
    "receiver_name" TEXT NOT NULL,
    "receiver_relation" TEXT NOT NULL DEFAULT 'SELF',
    "receiver_phone" TEXT,
    "otp_verified" BOOLEAN NOT NULL DEFAULT true,
    "signature_image_url" TEXT,
    "delivery_photo_url" TEXT,
    "photo_urls" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "qc_passed" BOOLEAN,
    "qc_checklist" JSONB,
    "qc_notes" TEXT,
    "delivery_latitude" DOUBLE PRECISION,
    "delivery_longitude" DOUBLE PRECISION,
    "delivered_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "proof_of_delivery_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "logistics_fleet_vehicles" (
    "id" TEXT NOT NULL,
    "vehicle_number" TEXT NOT NULL,
    "vehicle_type" TEXT NOT NULL DEFAULT 'TWO_WHEELER',
    "capacity_weight_kg" DOUBLE PRECISION NOT NULL DEFAULT 50.0,
    "capacity_volume_cbm" DOUBLE PRECISION NOT NULL DEFAULT 0.5,
    "fuel_type" TEXT NOT NULL DEFAULT 'ELECTRIC',
    "assigned_warehouse_id" TEXT,
    "assigned_rider_id" TEXT,
    "status" TEXT NOT NULL DEFAULT 'AVAILABLE',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "logistics_fleet_vehicles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "logistics_expenses" (
    "id" TEXT NOT NULL,
    "shipment_id" TEXT NOT NULL,
    "partner_id" TEXT NOT NULL,
    "manifest_id" TEXT,
    "expense_type" TEXT NOT NULL DEFAULT 'FORWARD_FREIGHT',
    "estimated_amount" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "actual_billed_amount" DOUBLE PRECISION,
    "variance_amount" DOUBLE PRECISION,
    "invoice_number" TEXT,
    "invoice_date" TIMESTAMP(3),
    "reconciliation_status" TEXT NOT NULL DEFAULT 'MATCHED',
    "notes" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "logistics_expenses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "logistics_documents" (
    "id" TEXT NOT NULL,
    "shipment_id" TEXT,
    "manifest_id" TEXT,
    "document_type" TEXT NOT NULL,
    "file_url" TEXT NOT NULL,
    "bucket_name" TEXT NOT NULL DEFAULT 'logistics-documents',
    "storage_path" TEXT NOT NULL,
    "file_size_kb" INTEGER,
    "created_by" TEXT NOT NULL DEFAULT 'SYSTEM',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "logistics_documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "logistics_riders" (
    "id" TEXT NOT NULL,
    "profile_id" TEXT NOT NULL,
    "rider_code" TEXT NOT NULL,
    "assigned_warehouse_id" TEXT,
    "vehicle_type" TEXT NOT NULL DEFAULT 'TWO_WHEELER',
    "vehicle_number" TEXT,
    "driving_license_no" TEXT,
    "aadhaar_last4" TEXT,
    "license_image_url" TEXT,
    "aadhaar_image_url" TEXT,
    "upi_id" TEXT,
    "onboarding_source" TEXT NOT NULL DEFAULT 'SELF_REGISTER',
    "kyc_status" TEXT NOT NULL DEFAULT 'PENDING_APPROVAL',
    "rejection_reason" TEXT,
    "approved_by" TEXT,
    "approved_at" TIMESTAMP(3),
    "is_online" BOOLEAN NOT NULL DEFAULT false,
    "current_latitude" DOUBLE PRECISION,
    "current_longitude" DOUBLE PRECISION,
    "last_location_at" TIMESTAMP(3),
    "cash_in_hand" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "cash_limit" DOUBLE PRECISION NOT NULL DEFAULT 15000.0,
    "total_deliveries" INTEGER NOT NULL DEFAULT 0,
    "total_earnings" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "logistics_riders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "delivery_runsheets" (
    "id" TEXT NOT NULL,
    "runsheet_number" TEXT NOT NULL,
    "warehouse_id" TEXT NOT NULL,
    "rider_id" TEXT NOT NULL,
    "runsheet_type" TEXT NOT NULL DEFAULT 'DELIVERY',
    "total_shipments" INTEGER NOT NULL DEFAULT 0,
    "delivered_count" INTEGER NOT NULL DEFAULT 0,
    "failed_count" INTEGER NOT NULL DEFAULT 0,
    "pending_count" INTEGER NOT NULL DEFAULT 0,
    "expected_cod_amount" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "collected_cod_amount" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "settled_cod_amount" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "closed_by" TEXT,
    "closed_at" TIMESTAMP(3),
    "settlement_notes" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "delivery_runsheets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rider_cash_transactions" (
    "id" TEXT NOT NULL,
    "rider_id" TEXT NOT NULL,
    "runsheet_id" TEXT,
    "shipment_id" TEXT,
    "transaction_type" TEXT NOT NULL DEFAULT 'COD_COLLECTED',
    "amount" DOUBLE PRECISION NOT NULL,
    "remarks" TEXT,
    "verified_by" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "rider_cash_transactions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rider_earnings" (
    "id" TEXT NOT NULL,
    "rider_id" TEXT NOT NULL,
    "shipment_id" TEXT,
    "earning_type" TEXT NOT NULL DEFAULT 'BASE_DELIVERY',
    "amount" DOUBLE PRECISION NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'CREDITED',
    "remarks" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "rider_earnings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cod_otp_verifications" (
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
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "cod_otp_verifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "staff_role_configs" (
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
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "staff_role_configs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "platform_settings_configs" (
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
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "platform_settings_configs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "flash_sale_configs" (
    "id" TEXT NOT NULL DEFAULT 'flash_sale_active',
    "title" TEXT NOT NULL DEFAULT 'Midnight Flash Sale',
    "subtitle" TEXT NOT NULL DEFAULT 'Up to 75% Off Everything',
    "banner_badge" TEXT NOT NULL DEFAULT 'Live Lightning Drops',
    "deal_badge" TEXT NOT NULL DEFAULT '⚡ Limited Stock • Extra 15% Off',
    "reseller_bonus_note" TEXT NOT NULL DEFAULT 'Earn up to ₹150 extra reseller commission per order during this flash sale!',
    "end_time" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "min_discount" INTEGER NOT NULL DEFAULT 40,
    "featured_product_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "flash_sale_configs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "admin_audit_logs" (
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

-- CreateTable
CREATE TABLE "newsletter_subscribers" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'WEB_FOOTER',
    "promo_code" TEXT NOT NULL DEFAULT 'WELCOME10',
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "subscribed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "unsubscribed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "newsletter_subscribers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "store_spf_claims" (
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
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "store_spf_claims_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "store_audit_logs" (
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

-- CreateTable
CREATE TABLE "login_otps" (
    "email" VARCHAR(255) NOT NULL,
    "otp" VARCHAR(10) NOT NULL,
    "full_name" VARCHAR(255),
    "expires_at" BIGINT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "login_otps_pkey" PRIMARY KEY ("email")
);

-- CreateIndex
CREATE UNIQUE INDEX "profiles_email_key" ON "profiles"("email");

-- CreateIndex
CREATE UNIQUE INDEX "profiles_phone_key" ON "profiles"("phone");

-- CreateIndex
CREATE UNIQUE INDEX "categories_name_key" ON "categories"("name");

-- CreateIndex
CREATE UNIQUE INDEX "categories_slug_key" ON "categories"("slug");

-- CreateIndex
CREATE INDEX "categories_parent_id_idx" ON "categories"("parent_id");

-- CreateIndex
CREATE INDEX "categories_status_idx" ON "categories"("status");

-- CreateIndex
CREATE UNIQUE INDEX "cart_items_user_id_product_id_size_key" ON "cart_items"("user_id", "product_id", "size");

-- CreateIndex
CREATE UNIQUE INDEX "wishlist_items_user_id_product_id_key" ON "wishlist_items"("user_id", "product_id");

-- CreateIndex
CREATE UNIQUE INDEX "reviews_user_id_product_id_key" ON "reviews"("user_id", "product_id");

-- CreateIndex
CREATE UNIQUE INDEX "wallets_user_id_key" ON "wallets"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "return_requests_order_id_key" ON "return_requests"("order_id");

-- CreateIndex
CREATE UNIQUE INDEX "delivery_tasks_order_id_key" ON "delivery_tasks"("order_id");

-- CreateIndex
CREATE UNIQUE INDEX "coupons_code_key" ON "coupons"("code");

-- CreateIndex
CREATE UNIQUE INDEX "store_integrations_user_id_platform_key" ON "store_integrations"("user_id", "platform");

-- CreateIndex
CREATE UNIQUE INDEX "dropshipper_margin_configs_user_id_key" ON "dropshipper_margin_configs"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "cms_pages_slug_key" ON "cms_pages"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "fcm_devices_token_key" ON "fcm_devices"("token");

-- CreateIndex
CREATE INDEX "fcm_devices_user_id_idx" ON "fcm_devices"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "logistics_warehouses_warehouse_code_key" ON "logistics_warehouses"("warehouse_code");

-- CreateIndex
CREATE INDEX "logistics_warehouses_pincode_idx" ON "logistics_warehouses"("pincode");

-- CreateIndex
CREATE INDEX "logistics_warehouse_stock_product_id_idx" ON "logistics_warehouse_stock"("product_id");

-- CreateIndex
CREATE UNIQUE INDEX "logistics_warehouse_stock_warehouse_id_product_id_bin_key" ON "logistics_warehouse_stock"("warehouse_id", "product_id", "bin");

-- CreateIndex
CREATE UNIQUE INDEX "logistics_partners_partner_code_key" ON "logistics_partners"("partner_code");

-- CreateIndex
CREATE UNIQUE INDEX "logistics_rate_cards_partner_id_zone_key" ON "logistics_rate_cards"("partner_id", "zone");

-- CreateIndex
CREATE INDEX "logistics_serviceable_pincodes_pincode_idx" ON "logistics_serviceable_pincodes"("pincode");

-- CreateIndex
CREATE UNIQUE INDEX "logistics_serviceable_pincodes_pincode_partner_id_key" ON "logistics_serviceable_pincodes"("pincode", "partner_id");

-- CreateIndex
CREATE UNIQUE INDEX "logistics_shipments_shipment_number_key" ON "logistics_shipments"("shipment_number");

-- CreateIndex
CREATE UNIQUE INDEX "logistics_shipments_awb_number_key" ON "logistics_shipments"("awb_number");

-- CreateIndex
CREATE INDEX "logistics_shipments_order_id_idx" ON "logistics_shipments"("order_id");

-- CreateIndex
CREATE INDEX "logistics_shipments_status_idx" ON "logistics_shipments"("status");

-- CreateIndex
CREATE INDEX "logistics_shipments_awb_number_idx" ON "logistics_shipments"("awb_number");

-- CreateIndex
CREATE INDEX "logistics_shipments_shipment_type_idx" ON "logistics_shipments"("shipment_type");

-- CreateIndex
CREATE INDEX "logistics_shipments_return_request_id_idx" ON "logistics_shipments"("return_request_id");

-- CreateIndex
CREATE INDEX "logistics_shipments_pickup_request_id_idx" ON "logistics_shipments"("pickup_request_id");

-- CreateIndex
CREATE INDEX "shipment_packages_shipment_id_idx" ON "shipment_packages"("shipment_id");

-- CreateIndex
CREATE INDEX "shipment_tracking_events_shipment_id_idx" ON "shipment_tracking_events"("shipment_id");

-- CreateIndex
CREATE UNIQUE INDEX "pickup_requests_pickup_request_number_key" ON "pickup_requests"("pickup_request_number");

-- CreateIndex
CREATE UNIQUE INDEX "dispatch_manifests_manifest_number_key" ON "dispatch_manifests"("manifest_number");

-- CreateIndex
CREATE UNIQUE INDEX "proof_of_delivery_shipment_id_key" ON "proof_of_delivery"("shipment_id");

-- CreateIndex
CREATE UNIQUE INDEX "logistics_fleet_vehicles_vehicle_number_key" ON "logistics_fleet_vehicles"("vehicle_number");

-- CreateIndex
CREATE INDEX "logistics_fleet_vehicles_assigned_rider_id_idx" ON "logistics_fleet_vehicles"("assigned_rider_id");

-- CreateIndex
CREATE INDEX "logistics_expenses_shipment_id_idx" ON "logistics_expenses"("shipment_id");

-- CreateIndex
CREATE INDEX "logistics_expenses_manifest_id_idx" ON "logistics_expenses"("manifest_id");

-- CreateIndex
CREATE UNIQUE INDEX "logistics_riders_profile_id_key" ON "logistics_riders"("profile_id");

-- CreateIndex
CREATE UNIQUE INDEX "logistics_riders_rider_code_key" ON "logistics_riders"("rider_code");

-- CreateIndex
CREATE INDEX "logistics_riders_kyc_status_idx" ON "logistics_riders"("kyc_status");

-- CreateIndex
CREATE INDEX "logistics_riders_assigned_warehouse_id_idx" ON "logistics_riders"("assigned_warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "delivery_runsheets_runsheet_number_key" ON "delivery_runsheets"("runsheet_number");

-- CreateIndex
CREATE INDEX "delivery_runsheets_rider_id_idx" ON "delivery_runsheets"("rider_id");

-- CreateIndex
CREATE INDEX "delivery_runsheets_warehouse_id_idx" ON "delivery_runsheets"("warehouse_id");

-- CreateIndex
CREATE INDEX "rider_cash_transactions_rider_id_idx" ON "rider_cash_transactions"("rider_id");

-- CreateIndex
CREATE INDEX "rider_earnings_rider_id_idx" ON "rider_earnings"("rider_id");

-- CreateIndex
CREATE UNIQUE INDEX "cod_otp_verifications_lookup_key_key" ON "cod_otp_verifications"("lookup_key");

-- CreateIndex
CREATE INDEX "cod_otp_verifications_email_idx" ON "cod_otp_verifications"("email");

-- CreateIndex
CREATE INDEX "cod_otp_verifications_phone_idx" ON "cod_otp_verifications"("phone");

-- CreateIndex
CREATE INDEX "cod_otp_verifications_expires_at_idx" ON "cod_otp_verifications"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "staff_role_configs_firebase_uid_key" ON "staff_role_configs"("firebase_uid");

-- CreateIndex
CREATE UNIQUE INDEX "staff_role_configs_email_key" ON "staff_role_configs"("email");

-- CreateIndex
CREATE INDEX "staff_role_configs_role_idx" ON "staff_role_configs"("role");

-- CreateIndex
CREATE INDEX "staff_role_configs_status_idx" ON "staff_role_configs"("status");

-- CreateIndex
CREATE INDEX "admin_audit_logs_target_type_idx" ON "admin_audit_logs"("target_type");

-- CreateIndex
CREATE INDEX "admin_audit_logs_admin_email_idx" ON "admin_audit_logs"("admin_email");

-- CreateIndex
CREATE INDEX "admin_audit_logs_timestamp_idx" ON "admin_audit_logs"("timestamp" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "newsletter_subscribers_email_key" ON "newsletter_subscribers"("email");

-- CreateIndex
CREATE INDEX "newsletter_subscribers_is_active_idx" ON "newsletter_subscribers"("is_active");

-- CreateIndex
CREATE INDEX "store_spf_claims_store_id_idx" ON "store_spf_claims"("store_id");

-- CreateIndex
CREATE INDEX "store_spf_claims_order_id_idx" ON "store_spf_claims"("order_id");

-- CreateIndex
CREATE INDEX "store_spf_claims_return_request_id_idx" ON "store_spf_claims"("return_request_id");

-- CreateIndex
CREATE INDEX "store_spf_claims_status_idx" ON "store_spf_claims"("status");

-- CreateIndex
CREATE INDEX "store_audit_logs_store_id_idx" ON "store_audit_logs"("store_id");

-- CreateIndex
CREATE INDEX "store_audit_logs_created_at_idx" ON "store_audit_logs"("created_at" DESC);

-- AddForeignKey
ALTER TABLE "addresses" ADD CONSTRAINT "addresses_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "categories" ADD CONSTRAINT "categories_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "categories"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "products" ADD CONSTRAINT "products_category_slug_fkey" FOREIGN KEY ("category_slug") REFERENCES "categories"("slug") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cart_items" ADD CONSTRAINT "cart_items_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cart_items" ADD CONSTRAINT "cart_items_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wishlist_items" ADD CONSTRAINT "wishlist_items_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wishlist_items" ADD CONSTRAINT "wishlist_items_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wallets" ADD CONSTRAINT "wallets_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wallet_transactions" ADD CONSTRAINT "wallet_transactions_wallet_id_fkey" FOREIGN KEY ("wallet_id") REFERENCES "wallets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "kyc_applications" ADD CONSTRAINT "kyc_applications_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "return_requests" ADD CONSTRAINT "return_requests_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "support_tickets" ADD CONSTRAINT "support_tickets_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delivery_tasks" ADD CONSTRAINT "delivery_tasks_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delivery_tasks" ADD CONSTRAINT "delivery_tasks_driver_id_fkey" FOREIGN KEY ("driver_id") REFERENCES "profiles"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_referrer_id_fkey" FOREIGN KEY ("referrer_id") REFERENCES "profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_referred_id_fkey" FOREIGN KEY ("referred_id") REFERENCES "profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "store_integrations" ADD CONSTRAINT "store_integrations_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "webhook_logs" ADD CONSTRAINT "webhook_logs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dropshipper_margin_configs" ADD CONSTRAINT "dropshipper_margin_configs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fcm_devices" ADD CONSTRAINT "fcm_devices_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "logistics_warehouse_stock" ADD CONSTRAINT "logistics_warehouse_stock_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "logistics_warehouses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "logistics_warehouse_stock" ADD CONSTRAINT "logistics_warehouse_stock_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "logistics_rate_cards" ADD CONSTRAINT "logistics_rate_cards_partner_id_fkey" FOREIGN KEY ("partner_id") REFERENCES "logistics_partners"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "logistics_serviceable_pincodes" ADD CONSTRAINT "logistics_serviceable_pincodes_partner_id_fkey" FOREIGN KEY ("partner_id") REFERENCES "logistics_partners"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "logistics_shipments" ADD CONSTRAINT "logistics_shipments_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "logistics_shipments" ADD CONSTRAINT "logistics_shipments_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "logistics_warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "logistics_shipments" ADD CONSTRAINT "logistics_shipments_partner_id_fkey" FOREIGN KEY ("partner_id") REFERENCES "logistics_partners"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "logistics_shipments" ADD CONSTRAINT "logistics_shipments_return_request_id_fkey" FOREIGN KEY ("return_request_id") REFERENCES "return_requests"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "logistics_shipments" ADD CONSTRAINT "logistics_shipments_pickup_request_id_fkey" FOREIGN KEY ("pickup_request_id") REFERENCES "pickup_requests"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "logistics_shipments" ADD CONSTRAINT "logistics_shipments_assigned_driver_id_fkey" FOREIGN KEY ("assigned_driver_id") REFERENCES "profiles"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "logistics_shipments" ADD CONSTRAINT "logistics_shipments_runsheet_id_fkey" FOREIGN KEY ("runsheet_id") REFERENCES "delivery_runsheets"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipment_packages" ADD CONSTRAINT "shipment_packages_shipment_id_fkey" FOREIGN KEY ("shipment_id") REFERENCES "logistics_shipments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipment_items" ADD CONSTRAINT "shipment_items_shipment_id_fkey" FOREIGN KEY ("shipment_id") REFERENCES "logistics_shipments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipment_items" ADD CONSTRAINT "shipment_items_package_id_fkey" FOREIGN KEY ("package_id") REFERENCES "shipment_packages"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipment_items" ADD CONSTRAINT "shipment_items_order_item_id_fkey" FOREIGN KEY ("order_item_id") REFERENCES "order_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipment_items" ADD CONSTRAINT "shipment_items_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipment_tracking_events" ADD CONSTRAINT "shipment_tracking_events_shipment_id_fkey" FOREIGN KEY ("shipment_id") REFERENCES "logistics_shipments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pickup_requests" ADD CONSTRAINT "pickup_requests_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "logistics_warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pickup_requests" ADD CONSTRAINT "pickup_requests_partner_id_fkey" FOREIGN KEY ("partner_id") REFERENCES "logistics_partners"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispatch_manifests" ADD CONSTRAINT "dispatch_manifests_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "logistics_warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispatch_manifests" ADD CONSTRAINT "dispatch_manifests_partner_id_fkey" FOREIGN KEY ("partner_id") REFERENCES "logistics_partners"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delivery_attempts" ADD CONSTRAINT "delivery_attempts_shipment_id_fkey" FOREIGN KEY ("shipment_id") REFERENCES "logistics_shipments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "proof_of_delivery" ADD CONSTRAINT "proof_of_delivery_shipment_id_fkey" FOREIGN KEY ("shipment_id") REFERENCES "logistics_shipments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "logistics_fleet_vehicles" ADD CONSTRAINT "logistics_fleet_vehicles_assigned_warehouse_id_fkey" FOREIGN KEY ("assigned_warehouse_id") REFERENCES "logistics_warehouses"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "logistics_fleet_vehicles" ADD CONSTRAINT "logistics_fleet_vehicles_assigned_rider_id_fkey" FOREIGN KEY ("assigned_rider_id") REFERENCES "logistics_riders"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "logistics_expenses" ADD CONSTRAINT "logistics_expenses_shipment_id_fkey" FOREIGN KEY ("shipment_id") REFERENCES "logistics_shipments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "logistics_expenses" ADD CONSTRAINT "logistics_expenses_partner_id_fkey" FOREIGN KEY ("partner_id") REFERENCES "logistics_partners"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "logistics_expenses" ADD CONSTRAINT "logistics_expenses_manifest_id_fkey" FOREIGN KEY ("manifest_id") REFERENCES "dispatch_manifests"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "logistics_documents" ADD CONSTRAINT "logistics_documents_shipment_id_fkey" FOREIGN KEY ("shipment_id") REFERENCES "logistics_shipments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "logistics_documents" ADD CONSTRAINT "logistics_documents_manifest_id_fkey" FOREIGN KEY ("manifest_id") REFERENCES "dispatch_manifests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "logistics_riders" ADD CONSTRAINT "logistics_riders_profile_id_fkey" FOREIGN KEY ("profile_id") REFERENCES "profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "logistics_riders" ADD CONSTRAINT "logistics_riders_assigned_warehouse_id_fkey" FOREIGN KEY ("assigned_warehouse_id") REFERENCES "logistics_warehouses"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delivery_runsheets" ADD CONSTRAINT "delivery_runsheets_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "logistics_warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delivery_runsheets" ADD CONSTRAINT "delivery_runsheets_rider_id_fkey" FOREIGN KEY ("rider_id") REFERENCES "logistics_riders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rider_cash_transactions" ADD CONSTRAINT "rider_cash_transactions_rider_id_fkey" FOREIGN KEY ("rider_id") REFERENCES "logistics_riders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rider_cash_transactions" ADD CONSTRAINT "rider_cash_transactions_runsheet_id_fkey" FOREIGN KEY ("runsheet_id") REFERENCES "delivery_runsheets"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rider_cash_transactions" ADD CONSTRAINT "rider_cash_transactions_shipment_id_fkey" FOREIGN KEY ("shipment_id") REFERENCES "logistics_shipments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rider_earnings" ADD CONSTRAINT "rider_earnings_rider_id_fkey" FOREIGN KEY ("rider_id") REFERENCES "logistics_riders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rider_earnings" ADD CONSTRAINT "rider_earnings_shipment_id_fkey" FOREIGN KEY ("shipment_id") REFERENCES "logistics_shipments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

