# MShoppy production readiness diff audit

**Release decision: blocked.** The local suites, isolated database and Redis checks, migration fixture, and frontend build passed. Production sign-off still depends on provider verification, historical financial and stock reconciliation, invoice data and tax review, and the unresolved items below.

**Baseline:** Git `d1583b6` plus the existing, uncommitted admin polling patch. This review rechecked the 14 P0, eight P1, and five P2 groups in the pasted audit against the working tree. It covered the listed controllers, application routes, middleware, data models, provider integrations, portal screens, deployment settings, and tests. The earlier polling changes remain part of the diff.

## Finding counts

| Priority | Total | FIXED | VERIFIED | PARTIALLY FIXED | OPEN | BLOCKED |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| P0 | 14 | 3 | 1 | 10 | 0 | 0 |
| P1 | 8 | 4 | 1 | 3 | 0 | 0 |
| P2 | 5 | 2 | 0 | 3 | 0 | 0 |

FIXED means code changed and relevant local tests or configuration checks passed. VERIFIED means the associated runtime or integration check also completed. PARTIALLY FIXED groups retain at least one open or externally blocked component. The release-gate table identifies those components separately.

## P0

| ID | Status | Changes and remaining work |
| --- | --- | --- |
| 1 · Credentials and owner access | PARTIALLY FIXED | Replaced the SMTP and storage fallbacks with environment configuration. Removed the embedded owner account from active code and seed records. Owner access uses a matching trusted email claim and the server-owned `PLATFORM_OWNER_EMAIL`. Production checks for database, JWT, and origin settings at boot. Exposed credentials need provider rotation and coordinated Git-history cleanup. |
| 2 · CORS, headers, and request limits | VERIFIED | Added exact configured origins, API security headers, and tiered global, auth, OTP, tracking, and payment limits. Verified the Redis-backed OTP budget across two middleware instances. The local fallback applies per process. Production proxy-hop and origin settings need deployment-specific values. |
| 3 · Withdrawals and ledger transitions | PARTIALLY FIXED | Added durable withdrawal states, conditional PENDING claims, one-time hold release, and a unique disbursement reference. Supplier requests reserve earnings through the supplier ledger. Rejection releases that reservation without creating spendable balance. Wallet-backed requests restore only previously reserved cash. PostgreSQL verified competing approval and rejection. Historical wallet balances and previously reported bank transfers still require reconciliation. |
| 4 · Supplier earnings | PARTIALLY FIXED | Checkout records supplier cost and item markup separately. Settlement uses the supplier snapshot. Historical marked-up lines with ambiguous cost are held for review. Legacy supplier costs need an approved backfill from transaction records. |
| 5 · Supplier changes and catalog review | FIXED | Removed supplier self-delivery and refund status actions. Added hub receipt acknowledgment separate from refund status. Restricted the general product-write routes, allowlisted supplier edits, and put supplier bulk uploads into moderation. Public catalog and checkout reject non-approved products. Supplier product creation now goes through the backend’s moderation path only. |
| 6 · Stock movements | PARTIALLY FIXED | Added stock deduction markers, bounded restoration, transactional dropshipper reservations, and restockable inbound/RTO handling. A PostgreSQL race test proved that one of two concurrent reservations wins when one unit remains. Existing order items start without a deduction marker, so historical reservations and recoverable restocks need reconciliation. End-to-end courier RTO execution is still pending. |
| 7 · Razorpay and refunds | PARTIALLY FIXED | Stored checkout details before the payment flow. A raw-body HMAC webhook and the browser callback share order finalization. A unique payment claim prevents duplicate orders. Captured payments that cannot be fulfilled leave a reconciliation record. Prepaid affiliate credit uses the verified amount. Admin wallet refunds require a paid, eligible return, enforce the amount cap, update items, and claw back affiliate credit. Razorpay test-mode checkout and refunds still require provider access. Captured payments awaiting fulfilment can require manual reconciliation. |
| 8 · Uploads and CMS | PARTIALLY FIXED | Restricted deletion to authorized admins, rejected SVG uploads, generated storage filenames from permitted media types, and rendered CMS content through an element and URL allowlist. Lint and build passed. Supabase bucket policies, historic uploads, and browser rendering still need verification. |
| 9 · Delivery verification | FIXED | Fixed shipment ownership to use the assigned driver. Public tracking no longer provides the delivery OTP. POD requires and consumes the stored recipient OTP. Tested rejection of the legacy verification flag and successful use of the stored code. |
| 10 · Authentication and sensitive data | PARTIALLY FIXED | Removed supplier password hashes from registration/login responses and preserved profile primary keys. Required reseller KYC, protected SEO stats, added OTP resending controls, and removed the shared rider password and plaintext response. Phone sign-in uses Firebase SMS. Firebase and SMTP flows still need staging verification. |
| 11 · Referral discounts | FIXED | Requires an authenticated active buyer, a unique matching referrer, and a first order. Self-referrals are rejected. A unique redemption row reserves one use per customer in the order transaction. Tests covered first-order and self-referral restrictions. |
| 12 · Dropshipper orders and settlements | PARTIALLY FIXED | Manual, bulk, and webhook orders resolve approved product IDs or SKUs and reserve real stock. Wholesale charges use database prices. Signed webhook replays use a unique external order key. Order deletion archives eligible cancelled records. Bank requests are pending until approved, order debits are excluded from cashouts, and settlement reads do not write ledger records. Shopify/WooCommerce validation, external prepaid settlement, and historical bank references still require reconciliation. |
| 13 · Admin workflows | PARTIALLY FIXED | Preserved the live-polling fix, standardized the three admin panels’ tokens, added staff permissions for order, return, finance, and staff actions, and connected cancellation, OTP, and settlement hooks. Supplier sales totals exclude terminal sales. A full browser role matrix and end-to-end fulfilment workflow remain open. |
| 14 · Invoice and PDF handling | PARTIALLY FIXED | Removed fictional GSTIN and invoice defaults. PDF generation uses checksum-validated GSTIN, configured product HSN and GST rates, and the delivery state to derive interstate or intrastate tax. Bad inputs fail before delivery of a tax invoice. Logistics PDFs use cloud storage or the direct label download instead of writing base64 files to PostgreSQL. Supplier tax details, tax treatment for complex orders, and historical invoice data still require accounting review. |

## P1

| Finding | Status | Changes and remaining work |
| --- | --- | --- |
| Logistics portal role mismatch | PARTIALLY FIXED | Added the two missing warehouse and logistics roles to Prisma and portal login. The migration succeeded. Role sign-in still needs Firebase staging verification. |
| Frontend API URL precedence | FIXED | Explicit Vite configuration takes priority over host defaults. A test covered localhost, Vercel, and a custom host. |
| Dropshipper webhook configuration | PARTIALLY FIXED | Uses the configured API base and an explicit server-generated, rotatable signing secret. Actual sales-channel credentials and delivery tests are pending. |
| Reseller payout navigation and status | FIXED | Added the confirmation route, pending status display, and correct payout-settings link. The route has a frontend regression check. |
| Cross-portal token fallback | FIXED | Admin login no longer writes the generic token. Supplier, hub, and rider checks use portal-specific credentials, with Firebase identity fallback where appropriate. Portal route tests passed. |
| Missing Prisma baseline | VERIFIED | Added a baseline so a fresh PostgreSQL 16 database accepts all migrations. A second deploy had no pending changes. An upgrade fixture preserved an existing profile row. |
| Pagination and local uploads | PARTIALLY FIXED | Bounded shipment page sizes and routed new product files to object storage. Existing local asset references and Supabase operations still need verification. |
| Missing return filters | FIXED | Added Received at Hub and QC Rejected tabs. The frontend regression check passed. |

## P2

| Finding | Status | Changes and remaining work |
| --- | --- | --- |
| Nginx caching and security headers | FIXED | Added an explicit service-worker no-cache rule, immutable caching for built assets, CSP, frame, MIME, and referrer headers. Nginx syntax passed with a loopback placeholder for the container backend upstream. Stage browser checks will exercise Firebase and payment frames. |
| JavaScript chunk sizes and monolithic files | PARTIALLY FIXED | Added route-level lazy loading. The largest built JavaScript chunk was 785.06 kB, the admin panel 662.07 kB, and the app entry 353.82 kB. Large source components are still present. |
| Hook warnings and observability | PARTIALLY FIXED | Added structured request logs and DB/Redis readiness checks. Frontend lint still reports 53 hook warnings. Centralized error tracking and alert routing remain open. |
| Obsolete files and image contents | PARTIALLY FIXED | Removed three unused JSON stores and kept the platform settings fixture that tests still use. Docker excludes backend secrets and manual test tools. Repository documentation generators and manual test scripts remain available. |
| Incomplete environment example | FIXED | Added owner, origin, proxy, Razorpay, and telephony entries, and removed embedded storage key defaults. CI now gates high/critical dependency audit failures. The registry audit itself was not run locally. |

## Database changes and rollout

The migration chain adds an initial baseline, structured withdrawal states, item cost and markup snapshots, supplier return acknowledgments, catalog stock restoration markers, Razorpay checkout records, first-order redemption records, logistics roles, and unique inbound order references.

Existing databases require a schema comparison against the baseline before marking it applied. The tested upgrade fixture imported the baseline and prior delta, recorded those versions as applied, and applied the remaining migrations. An existing profile survived the upgrade. Historical balances, cost snapshots, and stock markers require approved reconciliation records before a data backfill. The migration intentionally avoids inferring historical values.

## Verification performed

| Check | Observed result |
| --- | --- |
| Backend JavaScript syntax | Passed locally. |
| Backend test files and in-process Express API checks | 110 passed, 0 failed. The suite includes authentication, role and ownership checks and mocked payment flows. |
| Frontend test files | 17 passed, 0 failed. |
| Frontend lint | Passed with 0 errors and 53 warnings. |
| Frontend production build | Passed. Largest JS chunk was 785.06 kB uncompressed. |
| Prisma schema validation and client generation | Both passed. |
| Fresh PostgreSQL migration and repeat deploy | All 10 migrations applied. The repeat had no pending migrations. |
| Existing-schema upgrade fixture | Remaining migrations applied and the existing profile row survived. |
| PostgreSQL concurrency integration | 1 passed. Competing payout transitions produced one winner, and competing one-unit stock reservations produced one successful reservation. |
| Redis integration | 1 passed. Two middleware instances shared the same OTP limit through Redis. |
| Nginx configuration | Syntax passed with the container backend hostname replaced by loopback in a temporary copy. |
| Git whitespace check | `git diff --check` passed. |

The test, lint, and build suites used a temporary project copy. PostgreSQL and Redis used disposable Unix sockets in the local sandbox. No production deployment, customer payout, or external refund occurred.

## Unresolved release gates and provider access

- **BLOCKED · Credential rotation and history cleanup.** Rotate the previously exposed SMTP and storage credentials where applicable, verify Firebase credentials and the intended platform owner, and coordinate any history rewrite separately.
- **BLOCKED · Razorpay validation.** Requires a Razorpay test-mode project, authorization for its test credentials and webhook configuration, and verification of capture, retries, refund reconciliation, and recovery when stock or referral eligibility changes after payment.
- **BLOCKED · Historical settlement and stock reconciliation.** Requires approved ledger and bank statements, historical supplier acquisition costs, historical orders, and inventory records. Legacy rows remain available for review.
- **BLOCKED · Tax and supplier data sign-off.** Requires approved GSTIN, registered address, product HSN/rates, and accounting validation of discounts, shipping, multi-supplier orders, and special place-of-supply cases. The invoice implementation uses configured, tax-inclusive order line prices. [CBIC invoice rules](https://cbic-gst.gov.in/gst-invoice-rules.html) · [CBIC place-of-supply guidance](https://cbic-gst.gov.in/pdf/e-version-igst-fliers/eflier-IGST-23062017.pdf#page=3)
- **BLOCKED · Staging providers and portal flows.** Requires staging access for Firebase, SMTP, Supabase Storage, Shopify/WooCommerce, and any configured telephony providers, plus browser sign-in and role workflow tests in all six portals.
- **OPEN · Code and operations.** The 53 hook warnings, large source components, centralized error tracking, and the real CI dependency audit remain open. Production sign-off should also review the alternate fulfillment and payment reconciliation flows listed above.

## VPS rollout and checkout follow-up

The VPS workflow checks out the exact commit validated by CI, builds both images, and runs the complete Prisma migration chain in a one-off backend container before replacing the running services. It records the successful release only after the backend readiness endpoint, the same endpoint through the storefront proxy, and the storefront homepage all return HTTP 200. Deploy and rollback jobs share a concurrency group.

A failed migration leaves the existing service containers running. The workflow does not mark migrations as applied automatically. For a pre-existing database that was initialized with `db push` or the old raw SQL command, take a backup and compare the actual schema against the baseline and the old incremental migration. After the comparison confirms the schema already contains the corresponding changes, register only those already-applied versions with `prisma migrate resolve --applied <version>` before deploying. A fresh database needs no manual step. Rehearse the exact upgrade on a restored copy and confirm a safe application rollback before going live.

The supplied storefront returned HTTP 200. Its health endpoint reported `production`, its readiness endpoint returned 404, and its Razorpay configuration reported `isConfigured: false` and `isSandbox: false`. Verification on that host was read-only. Real Razorpay test-mode, hosted storefront checkout, and delivery through an actual courier still require a separately configured staging environment.

The local checkout fixtures run against disposable PostgreSQL and use simulated Razorpay and email responses. They assert one prepaid order after duplicate capture notifications, one refund ledger credit, single-use COD checkout OTP, rider collection, and a single hub deposit under competing settlement attempts. Hub settlement now rejects mismatched cash and runsheets with outstanding deliveries.

## Files changed

The inventory includes the existing polling patch, all modified and deleted tracked files, new migrations and tests, and this report.

**129 files** in the working tree diff.

- Added `.github/scripts/vps-release.sh`
- Added `.github/tests/test_vps_release.py`
- Modified `.github/workflows/ci.yml`
- Modified `.github/workflows/deploy.yml`
- Modified `.github/workflows/rollback.yml`
- Modified `backend/.dockerignore`
- Modified `backend/.env.example`
- Modified `backend/index.js`
- Added `backend/prisma/migrations/20261210040000_core_baseline/migration.sql`
- Added `backend/prisma/migrations/20261210173000_structure_withdrawal_transitions/migration.sql`
- Added `backend/prisma/migrations/20261210173100_order_item_financial_snapshots/migration.sql`
- Added `backend/prisma/migrations/20261210173200_supplier_return_acknowledgements/migration.sql`
- Added `backend/prisma/migrations/20261210173300_catalog_stock_reservations/migration.sql`
- Added `backend/prisma/migrations/20261210173400_razorpay_checkout_intents/migration.sql`
- Added `backend/prisma/migrations/20261210173500_referral_coupon_redemptions/migration.sql`
- Added `backend/prisma/migrations/20261210173600_logistics_portal_roles/migration.sql`
- Added `backend/prisma/migrations/20261210173700_unique_dropshipper_external_orders/migration.sql`
- Modified `backend/prisma/schema.prisma`
- Deleted `backend/src/config/auditLogs.json`
- Modified `backend/src/config/emailTransporter.js`
- Deleted `backend/src/config/flashSaleConfig.json`
- Added `backend/src/config/platformOwner.js`
- Added `backend/src/config/serverEnvironment.js`
- Deleted `backend/src/config/staffRolesConfig.json`
- Modified `backend/src/controllers/admin/adminAuth.controller.js`
- Modified `backend/src/controllers/admin/adminFinance.controller.js`
- Modified `backend/src/controllers/admin/adminOrders.controller.js`
- Modified `backend/src/controllers/admin/adminReturns.controller.js`
- Modified `backend/src/controllers/admin/adminStaff.controller.js`
- Modified `backend/src/controllers/auth.controller.js`
- Modified `backend/src/controllers/coupon.controller.js`
- Modified `backend/src/controllers/dropshipper/dropshipperIntegration.controller.js`
- Modified `backend/src/controllers/dropshipper/dropshipperOrder.controller.js`
- Modified `backend/src/controllers/dropshipper/dropshipperSettlement.controller.js`
- Modified `backend/src/controllers/dropshipper/dropshipperWebhook.controller.js`
- Modified `backend/src/controllers/health.controller.js`
- Modified `backend/src/controllers/logistics/document.controller.js`
- Modified `backend/src/controllers/logistics/operations.controller.js`
- Modified `backend/src/controllers/logistics/riderAuth.controller.js`
- Modified `backend/src/controllers/logistics/riderOps.controller.js`
- Modified `backend/src/controllers/logistics/shipment.controller.js`
- Modified `backend/src/controllers/order.controller.js`
- Modified `backend/src/controllers/payment.controller.js`
- Modified `backend/src/controllers/product.controller.js`
- Modified `backend/src/controllers/supplier/supplier.controller.js`
- Modified `backend/src/controllers/supplier/supplierAuth1.controller.js`
- Modified `backend/src/controllers/upload.controller.js`
- Modified `backend/src/controllers/user/userAuth.controller.js`
- Modified `backend/src/controllers/wallet.controller.js`
- Modified `backend/src/middlewares/auth.middleware.js`
- Modified `backend/src/middlewares/ownership.middleware.js`
- Added `backend/src/middlewares/requestSecurity.middleware.js`
- Modified `backend/src/middlewares/upload.middleware.js`
- Modified `backend/src/routes/admin/adminFinance.routes.js`
- Modified `backend/src/routes/admin/adminOrders.routes.js`
- Modified `backend/src/routes/admin/adminReturns.routes.js`
- Modified `backend/src/routes/admin/adminStaff.routes.js`
- Modified `backend/src/routes/coupon.routes.js`
- Modified `backend/src/routes/health.routes.js`
- Modified `backend/src/routes/payment.routes.js`
- Modified `backend/src/routes/product.routes.js`
- Modified `backend/src/routes/seo.routes.js`
- Modified `backend/src/routes/upload.routes.js`
- Modified `backend/src/services/dropshipperEmail.service.js`
- Modified `backend/src/services/invoicePdf.service.js`
- Modified `backend/src/services/logistics/ndr.service.js`
- Modified `backend/src/services/logistics/reverseLogistics.service.js`
- Modified `backend/src/services/logistics/runsheet.service.js`
- Modified `backend/src/services/supabaseStorage.service.js`
- Modified `backend/src/utils/affiliateSettlement.util.js`
- Added `backend/src/utils/catalogStock.util.js`
- Modified `backend/src/utils/configStore.util.js`
- Added `backend/src/utils/dropshipperCatalog.util.js`
- Modified `backend/src/utils/emailTemplates.js`
- Added `backend/src/utils/invoiceTax.util.js`
- Added `backend/src/utils/referralCoupon.util.js`
- Modified `backend/src/utils/shipmentOtp.util.js`
- Modified `backend/src/utils/supplierFinance.util.js`
- Modified `backend/src/utils/tokenVerifier.util.js`
- Added `backend/src/utils/walletWithdrawal.util.js`
- Added `backend/tests/checkoutLifecycle.postgres.js`
- Modified `backend/tests/finalReviewFixes.test.js`
- Added `backend/tests/productionReadiness.postgres.js`
- Added `backend/tests/productionReadiness.redis.js`
- Added `backend/tests/productionReadiness.test.js`
- Modified `backend/tests/trackA.ledger.test.js`
- Modified `backend/tests/trackA.payment.test.js`
- Modified `backend/tests/trackA.routes.test.js`
- Modified `backend/tests/trackB.fixes.test.js`
- Modified `backend/tests/trackB.persistence.test.js`
- Modified `backend/tests/trackC.opsAndRates.test.js`
- Modified `backend/tests/trackC.reverse.test.js`
- Added `docs/PRODUCTION_READINESS_DIFF.md`
- Modified `frontend/.dockerignore`
- Modified `frontend/.env.example`
- Modified `frontend/nginx.conf`
- Modified `frontend/src/App.jsx`
- Modified `frontend/src/components/admin/cms/CmsPageModal.jsx`
- Modified `frontend/src/components/admin/finance/AdminFinanceManagement.jsx`
- Modified `frontend/src/components/admin/logistics/RunsheetsRidersTab.jsx`
- Modified `frontend/src/components/admin/logistics/ShipmentDetailDrawer.jsx`
- Modified `frontend/src/components/admin/orders/AdminOrdersManagement.jsx`
- Modified `frontend/src/components/admin/orders/OrderSoundAlertWidget.jsx`
- Modified `frontend/src/components/admin/returns/AdminReturnsManagement.jsx`
- Modified `frontend/src/components/admin/staff/StaffTable.jsx`
- Added `frontend/src/components/shared/CmsContent.jsx`
- Modified `frontend/src/config/apiConfig.js`
- Added `frontend/src/pages/Reseller Earnings & Wallets/PayoutConfirmation.jsx`
- Modified `frontend/src/pages/Reseller Earnings & Wallets/WithdrawEarnings.jsx`
- Modified `frontend/src/pages/admin_panel/adminLogin.jsx`
- Modified `frontend/src/pages/admin_panel/admin_web_panel1.jsx`
- Modified `frontend/src/pages/customer & Reseller/PolicyPage.jsx`
- Modified `frontend/src/pages/customer & Reseller/UserLogin.jsx`
- Modified `frontend/src/pages/customer & Reseller/checkout_payment.jsx`
- Modified `frontend/src/pages/dropshipper/DropshipperIntegrations.jsx`
- Modified `frontend/src/pages/dropshipper/DropshipperOrdersPush.jsx`
- Modified `frontend/src/pages/dropshipper/DropshipperSettlementTracking.jsx`
- Modified `frontend/src/pages/logistics/PublicTrackingPage.jsx`
- Modified `frontend/src/pages/supplier/SellerAddProduct1.jsx`
- Modified `frontend/src/pages/supplier/SellerReturns1.jsx`
- Modified `frontend/src/services/ecommerceService.js`
- Modified `frontend/src/services/logisticsApiService.js`
- Modified `frontend/src/services/supplierApiService.js`
- Modified `frontend/src/utils/authToken.js`
- Modified `frontend/src/utils/firebase.js`
- Modified `frontend/src/utils/routeAccess.js`
- Deleted `frontend/src/utils/supabase.js`
- Added `frontend/tests/productionReadinessUi.test.js`
- Modified `frontend/vite.config.js`
