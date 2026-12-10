CREATE TABLE "razorpay_checkouts" (
  "gateway_order_id" TEXT PRIMARY KEY,
  "user_id" TEXT NOT NULL,
  "amount_paise" INTEGER NOT NULL,
  "snapshot" JSONB NOT NULL,
  "payment_id" TEXT,
  "order_id" TEXT,
  "review_reason" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "razorpay_checkouts_payment_id_key" ON "razorpay_checkouts"("payment_id");
CREATE UNIQUE INDEX "razorpay_checkouts_order_id_key" ON "razorpay_checkouts"("order_id");
