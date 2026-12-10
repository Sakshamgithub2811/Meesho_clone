ALTER TABLE "orders" ADD COLUMN "external_order_key" TEXT;
CREATE UNIQUE INDEX "orders_external_order_key_key" ON "orders"("external_order_key");
