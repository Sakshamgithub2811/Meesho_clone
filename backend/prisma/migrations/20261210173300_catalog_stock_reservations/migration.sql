ALTER TABLE "order_items"
  ADD COLUMN "catalog_stock_deducted" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "catalog_restocked_quantity" INTEGER NOT NULL DEFAULT 0,
  ADD CONSTRAINT "order_items_catalog_restocked_quantity_check"
    CHECK ("catalog_restocked_quantity" BETWEEN 0 AND "quantity");
