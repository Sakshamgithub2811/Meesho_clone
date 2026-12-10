CREATE TYPE "WithdrawalStatus" AS ENUM ('PENDING', 'PAID', 'REJECTED');

ALTER TABLE "wallet_transactions"
  ADD COLUMN "withdrawal_status" "WithdrawalStatus",
  ADD COLUMN "withdrawal_from_balance" BOOLEAN,
  ADD COLUMN "withdrawal_reference" TEXT;

CREATE UNIQUE INDEX "wallet_transactions_withdrawal_reference_key"
  ON "wallet_transactions"("withdrawal_reference");
