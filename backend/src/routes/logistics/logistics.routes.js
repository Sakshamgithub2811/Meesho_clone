import { Router } from 'express';
import { verifyFirebaseAuth, authorizeLogisticsRole } from '../../middlewares/firebaseAuth.middleware.js';
import {
  getShipments,
  getShipmentById,
  createShipment,
  updateShipmentStatus,
} from '../../controllers/logistics/shipment.controller.js';
import {
  getWarehouses,
  createWarehouse,
} from '../../controllers/logistics/warehouse.controller.js';
import {
  generateShippingLabel,
  generateDispatchManifest,
  getManifests,
  getManifestById,
  getShipmentDocuments,
} from '../../controllers/logistics/document.controller.js';
import {
  getLogisticsDashboard,
  getUnfulfilledOrders,
  calculateRatesController,
  checkPincodeController,
  getServiceablePincodes,
  getPartners,
  togglePartnerStatus,
  getPickupRequests,
  schedulePickupRequest,
  updatePickupStatus,
  getNdrQueue,
  logFailedDeliveryAttempt,
  resolveNdrCase,
  submitProofOfDelivery,
  getAllDocuments,
} from '../../controllers/logistics/operations.controller.js';
import {
  loginStandalonePortal,
  selfRegisterRider,
  createRiderByManager,
  listRiders,
  reviewRiderKyc,
} from '../../controllers/logistics/riderAuth.controller.js';
import {
  createRunsheetController,
  listRunsheetsController,
  settleRunsheetController,
  getMyRiderDashboard,
  toggleRiderShift,
  deliverParcelWithOtpController,
  failParcelFromRiderController,
  initiateMaskedBuyerCall,
  publicTrackByAwb,
  submitReversePickupQcController,
  completeInboundReturnQcController,
  assignReverseRunsheetController,
} from '../../controllers/logistics/riderOps.controller.js';

const router = Router();

const HUB_ROLES = ['ADMIN', 'LOGISTICS_MANAGER', 'LOGISTICS_ADMIN', 'WAREHOUSE_MANAGER'];
const RIDER_ROLES = ['DRIVER', 'ADMIN', 'LOGISTICS_MANAGER'];

// ── Public Buyer AWB Live Tracking (No login required; masks phone & gates OTP) ──
router.get('/public/track/:awb', publicTrackByAwb);

// Apply Pure Firebase Authentication to all Protected Logistics & Rider Endpoints
router.use(verifyFirebaseAuth);

// ── Standalone Portal Auth & Dual Rider Onboarding ───────────────
router.post('/portal/login', loginStandalonePortal);
router.post('/rider/auth/register', selfRegisterRider);

// ── Hub Manager Rider Fleet & KYC Approval ───────────────────────
router.get('/riders', authorizeLogisticsRole(...HUB_ROLES), listRiders);
router.post('/riders', authorizeLogisticsRole(...HUB_ROLES), createRiderByManager);
router.patch('/riders/:id/kyc', authorizeLogisticsRole(...HUB_ROLES), reviewRiderKyc);

// ── Delivery Runsheet (DRS) & End-of-Day Cash Settlement ─────────
router.get('/runsheets', authorizeLogisticsRole(...HUB_ROLES), listRunsheetsController);
router.post('/runsheets', authorizeLogisticsRole(...HUB_ROLES), createRunsheetController);
router.post('/runsheets/:id/settle', authorizeLogisticsRole(...HUB_ROLES), settleRunsheetController);

// ── Courier Boy / Rider Mobile App Endpoints ─────────────────────
router.get('/rider/me', authorizeLogisticsRole(...RIDER_ROLES), getMyRiderDashboard);
router.patch('/rider/shift', authorizeLogisticsRole(...RIDER_ROLES), toggleRiderShift);
router.post('/rider/shipments/:id/deliver', authorizeLogisticsRole(...RIDER_ROLES), deliverParcelWithOtpController);
router.post('/rider/shipments/:id/ndr', authorizeLogisticsRole(...RIDER_ROLES), failParcelFromRiderController);
router.post('/rider/shipments/:id/call', authorizeLogisticsRole(...RIDER_ROLES), initiateMaskedBuyerCall);
router.post('/rider/reverse-pickup/:shipmentId/qc', authorizeLogisticsRole(...RIDER_ROLES), submitReversePickupQcController);

// ── Reverse Pickup Dispatch & Hub Inbound QC ─────────────────────
router.post('/returns/assign-runsheet', authorizeLogisticsRole(...HUB_ROLES), assignReverseRunsheetController);
router.post('/returns/:shipmentId/inbound-qc', authorizeLogisticsRole(...HUB_ROLES), completeInboundReturnQcController);

// ── Dashboard & Fulfillment Queue ────────────────────────────────
router.get('/dashboard', authorizeLogisticsRole(...HUB_ROLES), getLogisticsDashboard);
router.get('/orders/pending-fulfillment', authorizeLogisticsRole(...HUB_ROLES), getUnfulfilledOrders);

// ── Shipments Endpoints ──────────────────────────────────────────
router.get('/shipments', authorizeLogisticsRole(...HUB_ROLES), getShipments);
router.get('/shipments/:id', authorizeLogisticsRole(...HUB_ROLES), getShipmentById);
router.post('/shipments', authorizeLogisticsRole(...HUB_ROLES), createShipment);
router.patch('/shipments/:id/status', authorizeLogisticsRole(...HUB_ROLES), updateShipmentStatus);
router.post('/shipments/:id/pod', authorizeLogisticsRole(...HUB_ROLES), submitProofOfDelivery);

// ── Shipping Labels & Documents ──────────────────────────────────
router.post('/shipments/:id/label', authorizeLogisticsRole(...HUB_ROLES, 'PACKER'), generateShippingLabel);
router.get('/shipments/:id/documents', authorizeLogisticsRole(...HUB_ROLES), getShipmentDocuments);
router.get('/documents', authorizeLogisticsRole(...HUB_ROLES), getAllDocuments);

// ── Dispatch Handover Manifests ──────────────────────────────────
router.post('/manifests/generate', authorizeLogisticsRole(...HUB_ROLES), generateDispatchManifest);
router.get('/manifests', authorizeLogisticsRole(...HUB_ROLES), getManifests);
router.get('/manifests/:id', authorizeLogisticsRole(...HUB_ROLES), getManifestById);

// ── Rate Engine & Serviceable PIN Directory ──────────────────────
router.post('/rates/calculate', authorizeLogisticsRole(...HUB_ROLES), calculateRatesController);
router.get('/pincodes', authorizeLogisticsRole(...HUB_ROLES), getServiceablePincodes);
router.get('/pincodes/check/:pincode', authorizeLogisticsRole(...HUB_ROLES), checkPincodeController);

// ── Courier Partners ─────────────────────────────────────────────
router.get('/partners', authorizeLogisticsRole(...HUB_ROLES), getPartners);
router.patch('/partners/:id/status', authorizeLogisticsRole('ADMIN', 'LOGISTICS_MANAGER', 'LOGISTICS_ADMIN'), togglePartnerStatus);

// ── Pickup Scheduling ────────────────────────────────────────────
router.get('/pickups', authorizeLogisticsRole(...HUB_ROLES), getPickupRequests);
router.post('/pickups', authorizeLogisticsRole(...HUB_ROLES), schedulePickupRequest);
router.patch('/pickups/:id/status', authorizeLogisticsRole(...HUB_ROLES), updatePickupStatus);

// ── NDR (Non-Delivery Report) Exception Desk ─────────────────────
router.get('/ndr', authorizeLogisticsRole(...HUB_ROLES), getNdrQueue);
router.post('/ndr/attempts', authorizeLogisticsRole(...HUB_ROLES), logFailedDeliveryAttempt);
router.post('/ndr/resolve', authorizeLogisticsRole(...HUB_ROLES), resolveNdrCase);

// ── Warehouses Endpoints ─────────────────────────────────────────
router.get('/warehouses', authorizeLogisticsRole(...HUB_ROLES), getWarehouses);
router.post('/warehouses', authorizeLogisticsRole('ADMIN', 'LOGISTICS_MANAGER', 'LOGISTICS_ADMIN'), createWarehouse);

export default router;
