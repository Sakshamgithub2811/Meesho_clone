CREATE TABLE "referral_coupon_redemptions" (
  "user_id" TEXT PRIMARY KEY,
  "order_id" TEXT NOT NULL UNIQUE,
  "code" TEXT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
