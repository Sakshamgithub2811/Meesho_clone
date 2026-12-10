ALTER TABLE "razorpay_checkouts" ADD COLUMN "attempt_key" TEXT;
ALTER TABLE "razorpay_checkouts" ADD COLUMN "request_hash" TEXT;
CREATE UNIQUE INDEX "razorpay_checkouts_attempt_key_key" ON "razorpay_checkouts"("attempt_key");
