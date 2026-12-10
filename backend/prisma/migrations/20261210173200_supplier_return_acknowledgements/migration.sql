ALTER TABLE "return_requests"
  ADD COLUMN "supplier_acknowledgements" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
