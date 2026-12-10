# Meesho Clone — Completion & Hardening Design Specification

**Date:** 2026-12-10  
**Scope:** Full completion of remaining P0 security/fintech fixes, P1 serverless DB persistence & core bugfixes, end-to-end supply chain & reverse logistics, P2 0% commission alignment, and legacy codebase cleanup across `/Users/pramodsingh/Desktop/meesho_clone`.  
**Architecture Decision:** **Approach 1** — Consolidated strict token verification core + Prisma-first serverless persistence + modular transactional logistics services + legacy mock retirement.

---

## 1. Confirmed Business & Environment Constraints

1. **Revenue Model (Single Source of Truth):**
   - **0% Supplier Commission** (Meesho marketplace model) across Admin Platform Settings, Admin Finance reports, and Supplier Settlement calculations.
   - **1% TDS (Section 194O)** withheld cleanly per eligible supplier settlement and tracked distinctly from commission.
   - **Platform Revenue Streams:** Explicitly reported as Customer Shipping Fees, Dropshipper Service/Handling Fees, COD Collection Fees, and Logistics Expense margin/recovery — removing artificial commission estimates and synthetic offsets (`+ 1250`).
2. **Cleanup Scope:**
   - Remove all 10 static mock files in `frontend/src/pages/delivery & driver logistics/`, the 6 static theme prototypes in `frontend/src/pages/Design_Ecosystem_&_Theme_Variations/`, `frontend/src/pages/supplier/CustomerOrderSupplierFulfilment.jsx`, ad-hoc scripts in `backend/scripts/`, and `project.tar`.
3. **Environment & Verification Target:**
   - Local `.env` / PostgreSQL credentials and `node_modules` are not present initially. Execution must install `node_modules` for `backend` and `frontend`, add reproducible Prisma SQL migrations ready for `.env` deployment, validate/generate Prisma client, execute comprehensive offline unit & contract tests (using mocked Prisma, Firebase Admin, and Razorpay clients), and pass `eslint` + Vite production build.

---

## 2. Track Decomposition

Work is decomposed into four sequential tracks that build cleanly on one another:

| Track | Focus Area | Primary Outcome |
|---|---|---|
| **Track A (P0)** | Security, Auth & Financial Integrity | Zero unverified tokens/bypassed routes, strict Razorpay & ledger verification, safe OTP & escrow withdrawals |
| **Track B (P1)** | Serverless Persistence & Core Fixes | Zero runtime JSON disk files / RAM OTP maps / raw SQL table drift; crash fixes & honest DB analytics |
| **Track C (Logistics)** | Forward Sync, Reverse Pickup QC & Logistics Ops | Synced delivery OTP, cancel-shipment hook, full Rider Reverse QC, Warehouse Bin Stock, Fleet, Freight & Multi-Package UI, Rate Engine checkout integration |
| **Track D (P2)** | Revenue Alignment, Legacy Cleanup & Verification | 0% commission + 1% TDS consistency, mock/script removal, clean install/lint/build/test green gate |

---

## 3. Track A — Security, Auth & Financial Integrity

### 3.1 Consolidated Token Verification Core
- Create `backend/src/utils/tokenVerifier.util.js` as the single verification primitive used by:
  - `backend/src/middlewares/auth.middleware.js` (`verifyAuth`, `authorizeRole`)
  - `backend/src/middlewares/firebaseAuth.middleware.js` (`verifyFirebaseAuth`, `authorizeLogisticsRole`)
  - `backend/src/middlewares/supplierAuth.middleware.js` (`verifySupplier`, `requireSupplierSuperAdmin`, `requireSupplierPermission`)
- **Invariants:**
  - Verify Firebase ID tokens exclusively through `firebaseAdmin.auth().verifyIdToken(token)` or backend-signed HMAC/JWT session tokens with explicit server secret (`JWT_SECRET`).
  - **Delete** unverified base64 JWT payload decoding (`parseTokenPayload`) and raw `token.length >= 10` UID fallbacks (`uid = token`).
  - If verification fails or auth config is unavailable, reject strictly with `401 Unauthorized` (never construct synthetic fallback `req.user`).

### 3.2 Protected API Boundaries & Ownership Enforcement
- Attach `verifyAuth` + ownership/role checks to:
  - `backend/src/routes/order.routes.js`
  - `backend/src/routes/wallet.routes.js`
  - `backend/src/routes/payment.routes.js`
  - `backend/src/routes/dropshipper/dropshipper.routes.js`
- **Identity Binding:** Resolve caller identity exclusively from `req.user` (`req.user.id`, `req.user.uid`, `req.user.role`). Never trust `req.headers['x-user-id']`, `req.query.userId`, or default `'guest_customer'` on authenticated endpoints.
- **Public vs Protected Boundaries:** Public catalog/category/banner GET endpoints, `/api/v1/flash-sale/active`, `/api/v1/logistics/track/:awb`, and auth login/OTP endpoints remain publicly reachable; order, cart, wallet, payment, dropshipper, supplier, admin, and rider-ops endpoints require verified auth and strict ownership checks (user owns `order.userId`, supplier owns `product.supplierId`, dropshipper owns store/orders).
- **Frontend Route Guard (`frontend/src/components/ProtectedRoute.jsx` & `frontend/src/App.jsx`):**
  - Remove implicit `role = 'customer'` fallback when `allowedRoles` is provided.
  - Enforce `allowedRoles` deterministically even while Redux `currentUser` is hydrating (show loading/auth check gate or read verified stored session/role rather than bypassing `if (allowedRoles && currentUser)`).
  - Protect `/supplier/*`, `/reseller-wallet`, `/withdraw-earnings`, and admin/logistics portals cleanly.

### 3.3 Payment, Ledger & OTP Security Fixes
1. **Razorpay Server Verification (`backend/src/controllers/payment.controller.js` & `frontend/src/pages/customer & Reseller/checkout_payment.jsx`):**
   - In `verifyRazorpayPayment`, verify HMAC SHA-256 signature AND fetch the authoritative order/payment from Razorpay API (`rzp.orders.fetch(razorpay_order_id)` / `rzp.payments.fetch(razorpay_payment_id)`). Assert `status === 'paid'` and `amount_paid` (paise) equals `Math.round(verifiedTotal * 100)` computed strictly from DB product prices + server-calculated shipping/discounts before creating/marking an `Order` as `PAID`.
   - Remove unverified frontend fallbacks (`executeOrderPlacement('ONLINE')` and `paymentProcessing` `executeOrderPlacement('UPI')`) in `checkout_payment.jsx`.
2. **COD Delivery OTP & Storage (`backend/src/controllers/order.controller.js`):**
   - Delete the hardcoded `'123456'` OTP backdoor check (`verifyCodOtp`).
   - Replace `codOtpStore = new Map()` in RAM with Prisma model `CodOtpVerification` featuring expiration timestamps and attempt throttling.
3. **Affiliate Commission & Refer-and-Earn Integrity (`backend/src/controllers/order.controller.js`):**
   - Stop crediting `affiliateProfile.wallet.balance` at `createOrder` time for `COD` (`PENDING` payment). Credit reseller margin only when payment is verified/settled (online verified payment or `DELIVERED` COD order).
   - Add an idempotent clawback reversal inside `cancelOrder` if an order with credited affiliate margin is cancelled/refunded.
   - Fix `Refer & Earn` bonus eligibility check to check referral pair (`referrerId` + `referredUserId` / `Referral` record) instead of `description: { contains: 'Refer & Earn' }` across the entire `referrerWallet.id` (which currently blocks the 2nd+ referred user bonus).
4. **Dropshipper Settlement & Webhook Hardening (`dropshipperSettlement.controller.js`, `dropshipperWebhook.controller.js`):**
   - Remove `/dropshipper/settlements/recharge-wallet` free credit endpoint entirely.
   - Replace `availableBalance = Math.max(wallet.balance, settledOrderMargin)` with transactional ledger accounting: settled margins credit `wallet.balance` once (tracked by ledger status/transaction), and withdrawals atomically decrement `wallet.balance` inside `prisma.$transaction`.
   - In `dropshipperWebhook.controller.js`, enforce timing-safe HMAC signature comparison using raw/validated payload and fix Prisma `OR` scoping so webhook lookups cannot match across unintended stores/tenants.
5. **Supplier Escrow Withdrawal Guard (`backend/src/controllers/supplier/supplier.controller.js`):**
   - Exclude un-delivered `escrowBalance` from supplier withdrawable calculation; withdrawable balance equals `settledAmount + totalSpfCredited - totalWithdrawn` (clamped at zero and decremented atomically inside `prisma.$transaction`).

---

## 4. Track B — Serverless PostgreSQL Persistence & Core Bugfixes

### 4.1 Schema & Migration Alignment (`backend/prisma/schema.prisma`)
Add formal Prisma models so Vercel serverless deployments never lose state across instances or read/write local config files:
- `StaffRoleConfig` (replaces `backend/src/config/staffRolesConfig.json` in `adminStaff.controller.js`)
- `PlatformSettingsConfig` (replaces `backend/src/config/platformSettingsConfig.json` in `adminSettings.controller.js`, defaulting `commissionRate` to `0`)
- `FlashSaleConfig` (replaces `backend/src/config/flashSaleConfig.json` in `flashSale.controller.js` / `adminFlashSale.controller.js`)
- `AdminAuditLog` (replaces `backend/src/config/auditLogs.json` in `auditLogger.js` & `adminAudit.controller.js`)
- `CodOtpVerification` (replaces volatile `codOtpStore` Map in `order.controller.js`)
- `NewsletterSubscriber` (replaces `localStorage` newsletter writes in `CustomerFooter.jsx` / `HomeUserCustomer.jsx` with `POST /api/v1/newsletter/subscribe` & `DELETE` / unsubscribe if needed)
- Map existing raw-SQL tables cleanly into Prisma:
  - `StoreSpfClaim` (`@@map("store_spf_claims")`)
  - `StoreAuditLog` (`@@map("store_audit_logs")`)
  - `LoginOtp` (`@@map("login_otps")`)
- Add SQL migration under `backend/prisma/migrations/` matching `schema.prisma` 1:1. Read helpers for settings/flash-sale/roles will seed defaults idempotently in DB when missing rather than touching `fs.writeFile`.

### 4.2 Routing & Controller Bugfixes
- **API Route Conflict (`backend/src/routes/api.routes.js`):** Remove duplicate `/banners` mount (`banner.routes.js`) so `/api/v1/banners` resolves strictly through `adminBanners.routes.js` (public GET + Admin-authenticated POST/PUT/DELETE via Prisma `Banner`).
- **Frontend Route Deduplication (`frontend/src/App.jsx`):** Remove duplicate route declarations for `/supplier-login`, `/supplier-register`, `/support`, `/support-center`, `/raise-ticket`, legacy mock routes, and theme prototype routes.
- **Dropshipper Bulk Push Crash (`backend/src/controllers/dropshipper/dropshipperOrder.controller.js`):** Fix `wholesale * qty` -> `baseWholesale * qty` in `pushBulkDropshipperOrders`.
- **Replace Simulated/Hardcoded Metrics with Real DB Queries:**
  - `backend/src/controllers/admin/adminAnalytics.controller.js`: Remove `|| 4245`, `: 80`, and synthetic `['May'..'Oct']` array; return true DB aggregates bucketed by month (`0` if empty).
  - `backend/src/controllers/auth.controller.js` & `wallet.controller.js`: Remove fake `954` referred revenue fallback, `affiliateOrdersCount * 3` clicks, and `'33.3%'` conversion string; return honest DB counts (`0` when absent).

---

## 5. Track C — Complete Supply Chain & Reverse Logistics

### 5.1 Forward Order, Delivery OTP & Cancellation Synchronization
- **Single Delivery OTP Truth:** Read `LogisticsShipment.deliveryOtp` in order/tracking API responses (`order.controller.js` / `shipment.controller.js`) and display it in `CustomerOrders.jsx` and `OrderTrackingModal.jsx`, retiring `getDynamicDeliveryOtp(order.id)`. Fall back cleanly only when a shipment is not yet created (`Pending Dispatch` badge instead of generating a conflicting fake OTP).
- **Order Cancellation Hook (`order.controller.js:cancelOrder`):** When cancelling an order, transactionally look up linked `LogisticsShipment` records; if not yet out for delivery / delivered, transition them to `CANCELLED` via `trackingStateMachine.js`, append a `ShipmentTrackingEvent`, and release any reserved `LogisticsWarehouseStock`.

### 5.2 Automated Reverse Pickup & Rider QC Pipeline
- **Return Approval -> Reverse Shipment (`adminReturns.controller.js` + `services/logistics/reverseLogistics.service.js`):**
  - When an admin approves a `ReturnRequest` (or triggers pickup dispatch), transactionally create a reverse `LogisticsShipment` (`shipmentType: 'REVERSE_PICKUP'`), generate AWB + return pickup OTP, link `returnRequestId` / `orderId`, and assign it to an active pickup request / runsheet.
- **Rider Reverse Pickup QC (`riderOps.controller.js` + `RiderAppDashboard.jsx`):**
  - Upgrade `RiderAppDashboard.jsx` to support reverse pickup runsheet tasks alongside forward deliveries:
    - Structured **QC Checklist** (tag intact, packaging intact, item matches category/description, damage inspection notes),
    - **Photo Proof Upload / Capture** (`ProofOfDelivery` / reverse QC media record),
    - **Return Pickup OTP Verification**,
    - **Pass vs Reject** disposition (`PICKED_UP` -> `IN_TRANSIT_RETURN` -> Hub inbound QC vs `QC_REJECTED` with mandatory rejection reason).
- **Hub Inbound QC & Refund Unlock:** Hub receives returned shipment -> verifies condition (`RESTOCKABLE` increments `LogisticsWarehouseStock`, `DAMAGED` logs spoilage) -> updates `ReturnRequest` status so supplier/admin refund flows can complete cleanly.

### 5.3 Warehouse Bin Stock, Fleet, Freight Reconciliation, Multi-Package & Rate Engine
- Add modular backend controllers/services and mount endpoints under `backend/src/routes/logistics/logistics.routes.js` (protected via Admin / Logistics Staff roles):
  1. **Warehouse Bin Stock (`LogisticsWarehouseStock`):** List stock by warehouse, create/update aisle/rack/bin SKU allocation, reserve stock on dispatch, release on cancel, restock on return QC pass.
  2. **Fleet Vehicles (`LogisticsFleetVehicle`):** CRUD vehicles (registration, type, capacityKg, assigned hub/rider, active status).
  3. **Freight Expense Reconciliation (`LogisticsExpense`):** Log actual carrier/hub freight bills per shipment/manifest, compare against estimated shipment rate, flag variance, and export CSV reconciliation report.
  4. **Multi-Package Splitting (`ShipmentPackage`):** Split multi-item orders into multiple packages with per-package weight/dimensions/contents and barcode generation (`barcode.service.js`).
- **Admin UI (`frontend/src/pages/logistics/AdminLogisticsManagement.jsx`):** Add dedicated tabs/panels for Warehouse Stock/Bins, Fleet Vehicles, Freight Expenses, Multi-Package Split modal inside Shipments, and real Logistics Analytics / CSV Export.
- **Rate Engine Checkout & Dropshipper Wiring (`rateEngine.service.js`):**
  - Expose server-side shipping quote calculation used by `checkout_payment.jsx`, `order.controller.js`, and `dropshipperOrder.controller.js` (replacing flat `49` / client-supplied `60` fees, honoring platform free-shipping thresholds cleanly).

---

## 6. Track D — P2 Revenue Model Alignment, Legacy Cleanup & Verification

### 6.1 0% Commission + 1% TDS Reconciliation
- Set `PlatformSettingsConfig.commissionRate` default to `0`.
- Update `adminFinance.controller.js` to remove synthetic `+ 1250` commission offsets and accurately compute:
  - Gross Merchandise Value (GMV)
  - Supplier Commission (`0%` = ₹0)
  - Statutory 1% TDS withheld u/s 194O
  - Customer Shipping Fees & Dropshipper Handling Revenue
  - Recorded Logistics Freight Expenses (`LogisticsExpense`)
  - Net Supplier Payables & Escrow Held
- Keep `supplier.controller.js` financial summaries (`0%` commission, `1%` TDS, real settled vs escrow split) matching Admin Finance down to the rupee.

### 6.2 Legacy & Dead Artifact Removal
- Delete obsolete static mock directories and prototype files:
  - All 10 files under `frontend/src/pages/delivery & driver logistics/`
  - All 6 theme files + `.gitkeep` under `frontend/src/pages/Design_Ecosystem_&_Theme_Variations/`
  - `frontend/src/pages/supplier/CustomerOrderSupplierFulfilment.jsx`
  - One-off scraping/harvest clutter scripts under `backend/scripts/` and root archival `project.tar`
  - Stale root helper scripts (`backend/products_audit.json`, one-off test clutter replaced by structured `backend/tests/` suite while retaining clean `test-db.js` / updated `test-supplier-auth.js`)
- Clean `frontend/src/App.jsx` imports, routes, and `FloatingNavigator` links so zero dead routes or broken imports remain.

### 6.3 Verification Gate
All tracks are verified before completion via:
1. `cd backend && npm install` and `cd frontend && npm install`
2. `npx prisma validate` and `npx prisma generate` (with reproducible SQL migration file verified against `schema.prisma`)
3. `find backend/index.js backend/src -name "*.js" -print0 | xargs -0 -n1 node --check`
4. Automated `backend` unit + contract tests (`node --test`) using mocked Prisma/Firebase/Razorpay verifying:
   - Token rejection of unsigned/tampered JWTs & raw UIDs
   - Unauthenticated `401` and cross-user `403` on orders/wallets/payments/dropshipper/supplier/logistics routes
   - Razorpay amount mismatch rejection & removal of `'123456'` OTP & free wallet recharge
   - COD affiliate deferment & cancellation clawback, Refer & Earn multi-friend bonus, dropshipper single-withdrawal & `baseWholesale` calculation
   - Supplier escrow withdrawal blocking & 0% commission + 1% TDS calculation
   - Logistics OTP sync, cancel-order shipment release, reverse pickup QC state transitions, warehouse stock reserve/restock, and rateEngine calculation
5. `cd frontend && npm run lint && npm run build` with zero errors.
