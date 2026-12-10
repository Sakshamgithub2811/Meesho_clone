# Meesho Clone Completion & Hardening — Implementation Plan

> **For agentic workers:** Execute tasks in exact order with TDD verification (`node --test` + syntax check + lint/build). Follow [2026-12-10-meesho-clone-completion-design.md](../specs/2026-12-10-meesho-clone-completion-design.md) as the single source of truth.

## Global Constraints
- **Worktree root:** All changes and commits MUST occur inside `/Users/pramodsingh/Desktop/meesho_clone/.worktrees/feat-complete-platform` (branch `feat/complete-platform`), never on `master`.
- **Zero Auth Fallbacks:** Reject unsigned/forged JWTs, raw UID Bearer strings, `x-user-id`, `?userId=`, `'guest_customer'`, and missing `role` defaults (`401`/`403`).
- **Revenue Model Single Source of Truth:** 0% Supplier Commission + 1% TDS u/s 194O across Admin Settings, Admin Finance, and Supplier Settlements (zero `+ 1250` synthetic offset, zero simulated metrics `954`/`4245`/`May..Oct`).
- **Serverless Safety & Transactions:** Zero runtime `fs.writeFile` JSON config persistence or RAM-only OTP maps; all multi-step ledger/wallet/stock mutations MUST use `prisma.$transaction`.
- **Clean Modularity:** Parameterized Prisma queries only; preserve unrelated existing comments/docstrings; no duplicate logic; no stray scripts/artifacts; mobile-first 360px–1440px UI on frontend edits.

**Goal:** Close all remaining P0 security/fintech holes, migrate ephemeral JSON/RAM/raw-SQL state to Prisma/PostgreSQL, complete forward/reverse logistics + Rider QC + Warehouse/Fleet/Freight/Rate-Engine features, enforce 0% Supplier Commission + 1% TDS u/s 194O, retire dead mocks/scripts, and verify with tests, ESLint, and Vite production build.

**Architecture:** Consolidated strict verification core (`tokenVerifier.util.js`), atomic `prisma.$transaction` financial/stock ledgers, full Prisma schema + SQL migration for Vercel serverless compatibility, modular logistics services cleanly isolated from `supplier.controller.js`, and React `ProtectedRoute` + Vite clean bundle.

---

## Phase 0 — Environment & Dependency Bootstrap

### Task 0: Install Dependencies & Unified Prisma Schema Bootstrap
- **Files:** `backend/package.json`, `frontend/package.json`, `backend/prisma/schema.prisma`
- **Steps:**
  1. Run `cd backend && npm install` and `cd frontend && npm install`.
  2. Inspect `LogisticsShipment` / `ProofOfDelivery` fields in `backend/prisma/schema.prisma`, then add all Track A/B/C schema additions (`CodOtpVerification`, `StaffRoleConfig`, `PlatformSettingsConfig`, `FlashSaleConfig`, `AdminAuditLog`, `NewsletterSubscriber`, `StoreSpfClaim`, `StoreAuditLog`, `LoginOtp`, and any reverse shipment QC metadata fields) and create `backend/prisma/migrations/<timestamp>_serverless_persistence_and_reverse_logistics/migration.sql`.
  3. Run `cd backend && npx prisma validate && npx prisma generate` so Tracks A–D compile and test cleanly against one finalized Prisma client.
  4. Run `find backend/index.js backend/src -name "*.js" -print0 | xargs -0 -n1 node --check` to record baseline backend syntax.

---

## Track A — P0 Security, Auth & Financial Integrity

### Task 1: [Track A1] Consolidated Strict Token Verification Core & Middleware Hardening
- **Create:** `backend/src/utils/tokenVerifier.util.js`, `backend/tests/trackA.auth.test.js`
- **Modify:**
  - `backend/src/middlewares/auth.middleware.js`
  - `backend/src/middlewares/firebaseAuth.middleware.js`
  - `backend/src/middlewares/supplierAuth.middleware.js`
- **TDD Steps:**
  1. Write failing unit tests in `backend/tests/trackA.auth.test.js` asserting:
     - Unsigned / base64-forged 3-part JWTs are rejected (`401`) by `verifyAuth`, `verifyFirebaseAuth`, and `verifySupplier`.
     - Raw UID strings `>= 10` chars in Bearer header are rejected (`401`) by `verifySupplier`.
     - Missing `firebaseAdmin` / invalid token rejects (`401`) with no synthetic `req.user` construction.
     - Valid verified Firebase / signed server tokens attach verified `req.user` / `req.supplier`.
  2. Run `node --test backend/tests/trackA.auth.test.js` -> observe FAIL against existing fallback paths.
  3. Create `backend/src/utils/tokenVerifier.util.js` wrapping strict Firebase ID token verification and server-signed HMAC JWT verification (`jsonwebtoken`/`jose`), with zero unverified decode fallbacks. Refactor all 3 middlewares to call it cleanly.
  4. Re-run `node --test backend/tests/trackA.auth.test.js` -> PASS.

### Task 2: [Track A2] Lock Down Unprotected Routes & Identity Binding
- **Create:** `backend/src/middlewares/ownership.middleware.js`, `backend/tests/trackA.routes.test.js`
- **Modify:**
  - `backend/src/routes/order.routes.js`
  - `backend/src/routes/wallet.routes.js`
  - `backend/src/routes/payment.routes.js`
  - `backend/src/routes/dropshipper/dropshipper.routes.js`
  - `backend/src/controllers/order.controller.js`
  - `backend/src/controllers/wallet.controller.js`
  - `backend/src/controllers/payment.controller.js`
  - `backend/src/controllers/dropshipper/dropshipper*.controller.js` (caller identity extraction)
- **TDD Steps:**
  1. Write failing route-guard & ownership tests checking `401` on unauthenticated calls to orders/wallet/payments/dropshipper endpoints, `403` when accessing another user's/dropshipper's record, and ignoring spoofed `x-user-id` headers or `?userId=` / `'guest_customer'`.
  2. Run `node --test backend/tests/trackA.routes.test.js` -> FAIL.
  3. Attach `verifyAuth` + ownership/role guards (`authorizeRole`, store/order ownership checks) to the 4 route files and replace all `req.headers['x-user-id'] || req.query.userId || 'guest_customer'` patterns with strict `req.user.id` resolution.
  4. Re-run `node --test backend/tests/trackA.routes.test.js` -> PASS.

### Task 3: [Track A3] Razorpay Server Amount Verification & Checkout Unverified-Fallback Removal
- **Create:** `backend/tests/trackA.payment.test.js`
- **Modify:**
  - `backend/src/controllers/payment.controller.js`
  - `frontend/src/pages/customer & Reseller/checkout_payment.jsx`
- **TDD Steps:**
  1. Write failing tests in `backend/tests/trackA.payment.test.js` verifying `verifyRazorpayPayment` calls `rzp.orders.fetch(razorpay_order_id)`, rejects mismatched `amount_paid` vs DB-computed `verifiedTotal` with `400`, rejects unpaid Razorpay status, and succeeds only when signature + fetched amount + paid state match.
  2. Run test -> FAIL.
  3. Update `verifyRazorpayPayment` in `payment.controller.js` to fetch Razorpay order/payment state from Razorpay SDK before finalizing order as `PAID`. Update `checkout_payment.jsx` to remove fallback `executeOrderPlacement('ONLINE')` and `paymentProcessing` `executeOrderPlacement('UPI')` paths.
  4. Re-run `node --test backend/tests/trackA.payment.test.js` -> PASS.

### Task 4: [Track A4] Financial Ledger Integrity (COD OTP Backdoor, Affiliate Clawback, Refer & Earn, Dropshipper & Supplier Escrow)
- **Create:** `backend/tests/trackA.ledger.test.js`
- **Modify:**
  - `backend/src/controllers/order.controller.js`
  - `backend/src/controllers/dropshipper/dropshipperSettlement.controller.js`
  - `backend/src/controllers/dropshipper/dropshipperWebhook.controller.js`
  - `backend/src/routes/dropshipper/dropshipper.routes.js`
  - `backend/src/controllers/supplier/supplier.controller.js`
- **TDD Steps:**
  1. Write failing tests in `backend/tests/trackA.ledger.test.js` verifying:
     - OTP `'123456'` is rejected by `verifyCodOtp`.
     - Affiliate margin is NOT credited on `COD` `createOrder`, IS credited on delivery settlement / verified prepaid order, and IS clawed back atomically in `cancelOrder`.
     - `Refer & Earn` awards bonus independently for the 1st, 2nd, and Nth distinct referred user without false duplicate block on `referrerWallet.id`.
     - `/dropshipper/settlements/recharge-wallet` is removed (`404`/`410`).
     - Dropshipper withdrawal deducts `wallet.balance` atomically (rejects double withdrawal instead of using `Math.max(wallet.balance, settledOrderMargin)`).
     - Supplier withdrawal excludes `escrowBalance` (`available = settledAmount + totalSpfCredited - totalWithdrawn`).
     - `dropshipperWebhook` enforces timing-safe HMAC signature & tenant-scoped Prisma filtering.
  2. Run test -> FAIL.
  3. Implement all ledger, OTP, clawback, webhook, and route fixes cleanly using `prisma.$transaction`.
  4. Re-run `node --test backend/tests/trackA.ledger.test.js` -> PASS.

### Task 5: [Track A5] Frontend ProtectedRoute & Portal Route Guards
- **Modify:**
  - `frontend/src/components/ProtectedRoute.jsx`
  - `frontend/src/App.jsx`
- **Steps:**
  1. Update `ProtectedRoute.jsx` so `allowedRoles` is enforced whenever provided (remove `role = 'customer'` silent default when `allowedRoles` exists) and block access when `currentUser` / verified session role does not satisfy `allowedRoles` even before Redux hydration completes.
  2. Wrap `/supplier/*`, `/reseller-wallet`, `/withdraw-earnings`, and logistics/admin portals cleanly in `App.jsx`.

---

## Track B — Serverless PostgreSQL Persistence & Core Flow Fixes

### Task 6: [Track B1] Migrate JSON Configs, RAM Stores & Raw SQL Tables to Prisma Controllers
- **Create:**
  - `backend/src/utils/configStore.util.js` (idempotent DB-backed config/defaults reader)
  - `backend/tests/trackB.persistence.test.js`
- **Modify:**
  - `backend/src/controllers/admin/adminStaff.controller.js` (`StaffRoleConfig`)
  - `backend/src/controllers/admin/adminSettings.controller.js` (`PlatformSettingsConfig`)
  - `backend/src/controllers/admin/adminFlashSale.controller.js` (`FlashSaleConfig`)
  - `backend/src/controllers/flashSale.controller.js` (`FlashSaleConfig`)
  - `backend/src/utils/auditLogger.js` (`AdminAuditLog`)
  - `backend/src/controllers/admin/adminAudit.controller.js` (`AdminAuditLog`)
  - `backend/src/controllers/user/userAuth.controller.js` (`LoginOtp`)
  - `backend/src/controllers/admin/adminReturns.controller.js` & `supplier.controller.js` (`StoreSpfClaim`)
  - `backend/src/utils/storeAudit.util.js` (`StoreAuditLog`)
- **TDD Steps:**
  1. Write failing tests verifying DB persistence & zero `fs.writeFile` / raw-SQL string table drift for staff roles, platform settings (`commissionRate: 0`), flash sale, audit logs, and login/SPF stores (schema already bootstrapped in Task 0).
  2. Implement `configStore.util.js` and refactor controllers/utils to use the generated Prisma models.
  3. Re-run `node --test backend/tests/trackB.persistence.test.js` -> PASS.

### Task 7: [Track B2] Newsletter Persistence, Route Deduplication, `baseWholesale` Crash Fix & Honest Analytics
- **Create:**
  - `backend/src/routes/newsletter.routes.js` & `backend/src/controllers/newsletter.controller.js` (if not present)
  - `backend/tests/trackB.fixes.test.js`
- **Modify:**
  - `backend/src/routes/api.routes.js` (remove duplicate `/banners` mount to `banner.routes.js`; mount newsletter route)
  - `backend/src/controllers/dropshipper/dropshipperOrder.controller.js` (`wholesale * qty` -> `baseWholesale * qty`)
  - `backend/src/controllers/admin/adminAnalytics.controller.js` (remove `|| 4245`, `: 80`, synthetic `['May'..'Oct']`)
  - `backend/src/controllers/auth.controller.js` & `backend/src/controllers/wallet.controller.js` (remove `954`, `affiliateOrdersCount * 3`, `'33.3%'`)
  - `frontend/src/components/customer/CustomerFooter.jsx` & `frontend/src/pages/customer & Reseller/HomeUserCustomer.jsx` (persist newsletter subscriptions via API instead of `localStorage` only)
  - `frontend/src/App.jsx` (remove duplicate routes `/supplier-login`, `/supplier-register`, `/support`, `/support-center`, `/raise-ticket`)
- **TDD Steps:**
  1. Write failing tests in `backend/tests/trackB.fixes.test.js` testing `pushBulkDropshipperOrders`, empty-DB analytics returning `0` (no `4245` / `80` / `954` / `33.3%`), newsletter API validation & upsert, and banner single-mount auth rules.
  2. Run test -> FAIL.
  3. Implement controller, route, and frontend fixes.
  4. Re-run `node --test backend/tests/trackB.fixes.test.js` -> PASS.

---

## Track C — Complete Supply Chain & Reverse Logistics

### Task 8: [Track C1] Delivery OTP Synchronization & Order Cancellation -> Shipment / Stock Release Hook
- **Create:** `backend/tests/trackC.sync.test.js`
- **Modify:**
  - `backend/src/controllers/order.controller.js` (expose `LogisticsShipment.deliveryOtp` cleanly; cancel un-dispatched `LogisticsShipment`s & release reserved `LogisticsWarehouseStock` on `cancelOrder`)
  - `backend/src/controllers/logistics/shipment.controller.js`
  - `frontend/src/pages/customer & Reseller/CustomerOrders.jsx`
  - `frontend/src/pages/customer & Reseller/OrderTrackingModal.jsx`
- **TDD Steps:**
  1. Write failing tests verifying customer order response returns `LogisticsShipment.deliveryOtp` when shipment exists, and `cancelOrder` updates `LogisticsShipment` to `CANCELLED`, records `ShipmentTrackingEvent`, and decrements `reservedQty` on `LogisticsWarehouseStock`.
  2. Run test -> FAIL.
  3. Implement backend sync + cancellation hook and update `CustomerOrders.jsx` + `OrderTrackingModal.jsx` to remove `getDynamicDeliveryOtp(order.id)`.
  4. Re-run `node --test backend/tests/trackC.sync.test.js` -> PASS.

### Task 9: [Track C2] Automated Reverse Pickup & Rider Doorstep QC Flow
- **Create:** `backend/src/services/logistics/reverseLogistics.service.js`, `backend/tests/trackC.reverse.test.js`
- **Modify:**
  - `backend/src/controllers/admin/adminReturns.controller.js`
  - `backend/src/controllers/logistics/riderOps.controller.js`
  - `backend/src/services/logistics/trackingStateMachine.js`
  - `backend/src/routes/logistics/logistics.routes.js`
  - `frontend/src/pages/logistics/RiderAppDashboard.jsx`
- **TDD Steps:**
  1. Write failing tests verifying:
     - Return approval creates a reverse `LogisticsShipment` + pickup OTP + pickup/runsheet assignment.
     - Rider `submitReverseQc` validates pickup OTP, stores QC checklist + photo proof (`ProofOfDelivery`), transitions PASS (`PICKED_UP` / `IN_TRANSIT_RETURN`) or FAIL (`QC_REJECTED` with reason).
     - Hub inbound return verification restocks `LogisticsWarehouseStock` (when restockable) and updates `ReturnRequest` refund status.
  2. Run test -> FAIL.
  3. Build `reverseLogistics.service.js`, wire controllers/routes, and build the responsive mobile-first Reverse Pickup QC workflow directly inside `RiderAppDashboard.jsx`.
  4. Re-run `node --test backend/tests/trackC.reverse.test.js` -> PASS.

### Task 10: [Track C3] Warehouse Stock/Bins, Fleet Vehicles, Multi-Package Split, Freight Reconciliation & Rate Engine Checkout
- **Create:**
  - `backend/src/services/logistics/warehouseOps.service.js`
  - `backend/src/controllers/logistics/fleetExpense.controller.js`
  - `backend/tests/trackC.opsAndRates.test.js`
- **Modify:**
  - `backend/src/controllers/logistics/warehouse.controller.js`
  - `backend/src/controllers/logistics/operations.controller.js`
  - `backend/src/controllers/logistics/shipment.controller.js`
  - `backend/src/routes/logistics/logistics.routes.js`
  - `backend/src/services/logistics/rateEngine.service.js`
  - `backend/src/controllers/order.controller.js` & `backend/src/controllers/dropshipper/dropshipperOrder.controller.js` (server-side shipping fee from `rateEngine`)
  - `frontend/src/pages/customer & Reseller/checkout_payment.jsx` (quote preview)
  - `frontend/src/pages/logistics/AdminLogisticsManagement.jsx` (Warehouse Bin Stock, Fleet Vehicle CRUD, Freight Expense Reconciliation, Multi-Package Split UI, CSV export)
- **TDD Steps:**
  1. Write failing tests covering warehouse bin reserve/adjust/restock, fleet vehicle CRUD, shipment multi-package split (`ShipmentPackage`), freight expense actual-vs-estimated variance reconciliation (`LogisticsExpense`), and checkout/dropshipper server-side rate calculation (`rateEngine`).
  2. Run test -> FAIL.
  3. Implement backend services/controllers/routes and Admin Logistics UI tabs with responsive mobile/desktop layout.
  4. Re-run `node --test backend/tests/trackC.opsAndRates.test.js` -> PASS.

---

## Track D — P2 Revenue Alignment, Legacy Cleanup & Final Verification

### Task 11: [Track D1] Enforce 0% Commission + 1% TDS Accounting Consistency
- **Create:** `backend/tests/trackD.finance.test.js`
- **Modify:**
  - `backend/src/config/platformSettingsConfig.json` (retain default fallback `commissionRate: 0` consistent with DB model defaults)
  - `backend/src/controllers/admin/adminSettings.controller.js`
  - `backend/src/controllers/admin/adminFinance.controller.js`
  - `backend/src/controllers/supplier/supplier.controller.js`
- **TDD Steps:**
  1. Write failing tests verifying Admin Finance computes `0` supplier commission (no `+ 1250` synthetic offset), accurate 1% TDS u/s 194O across eligible settlements, customer shipping / dropshipper fees, `LogisticsExpense` total, and matches Supplier settlement calculations.
  2. Run test -> FAIL.
  3. Update `adminFinance.controller.js`, `adminSettings.controller.js`, and verify parity with `supplier.controller.js`.
  4. Re-run `node --test backend/tests/trackD.finance.test.js` -> PASS.

### Task 12: [Track D2] Remove Legacy Mock UIs, Theme Prototypes, Clutter Scripts & Archives
- **Remove Files:**
  - `frontend/src/pages/delivery & driver logistics/` (all 10 mock JSX files)
  - `frontend/src/pages/Design_Ecosystem_&_Theme_Variations/` (all 6 theme JSX files + directory clutter)
  - `frontend/src/pages/supplier/CustomerOrderSupplierFulfilment.jsx`
  - `backend/scripts/` (ad-hoc scrape/discovery scripts), `backend/products_audit.json`, `project.tar`
- **Modify:**
  - `frontend/src/App.jsx` (strip deleted imports, routes, and `FloatingNavigator` links)
  - `backend/test-supplier-auth.js` (update or replace stale script to match strict auth expectations)
- **Steps:**
  1. Verify via `grep -rn` that no active component imports any removed file before deleting.
  2. Remove files cleanly and strip dead routes/links in `App.jsx`.

### Task 13: [Track D3] Final End-to-End Verification Gate
- **Run sequentially:**
  1. `cd backend && npx prisma validate && npx prisma generate`
  2. `find backend/index.js backend/src -name "*.js" -print0 | xargs -0 -n1 node --check`
  3. `cd backend && node --test tests/*.test.js`
  4. `cd frontend && npm run lint && npm run build`
  5. Confirm `git status` shows only clean, intentional code, tests, docs, and migrations with zero clutter files.
