import { Router } from 'express';
import {
  getDashboardStats,
  getSupplierProducts,
  addProduct,
  updateProduct,
  updateProductStock,
  updateProductPrice,
  deleteProduct,
  bulkUpdateProducts,
  bulkDeleteProducts,
  bulkUploadProducts,
  getCategories,
  addCategory,
  getSupplierOrders,
  streamSupplierOrders,
  updateOrderStatus,
  getSupplierSettlements,
  getSupplierGstReport,
  requestSupplierPayout,
  getSupplierAnalytics,
  downloadOrderInvoice,
  downloadShippingLabel,
  downloadBatchShippingLabels,
  bulkUpdateOrderStatus,
  getSupplierReturns,
  updateReturnStatus,
  uploadReturnProofMedia,
  submitSpfClaim,
  getSpfClaims,
  getSupplierReviews,
  replyToProductReview,
} from '../controllers/supplier/supplier.controller.js';
import {
  getSupplierProfile,
  updateSupplierProfile,
  updateBankDetails,
  updateGstDetails,
} from '../controllers/supplier/supplierAuth.controller.js';
import {
  getSupplierKyc,
  submitSupplierKyc,
} from '../controllers/supplier/supplierKyc.controller.js';
import {
  getSupplierStaffList,
  getMySupplierPermissions,
  updateSupplierStaffPermissions,
  createSupplierStaff,
  deleteSupplierStaff,
  toggleSupplierStaffStatus,
  updateSupplierStaffProfile,
  getSupplierAuditTrail,
  resetSupplierStaffPassword,
  changeOwnSupplierPassword,
} from '../controllers/supplier/supplierRbac.controller.js';
import { uploadProductMedia, uploadSpfProofMedia } from '../middlewares/upload.middleware.js';
import {
  verifySupplier,
  verifySupplierSse,
  requireSupplierPermission,
  requireSupplierSuperAdmin,
} from '../middlewares/supplierAuth.middleware.js';
import {
  getSuperAdminOverview,
  getAllSupplierOwners,
  createSupplierOwnerBySuperAdmin,
  reviewSupplierOwnerApproval,
  toggleSupplierOwnerStatus,
  resetOwnerPasswordBySuperAdmin,
  resetStaffPasswordBySuperAdmin,
  toggleStaffStatusBySuperAdmin,
} from '../controllers/supplier/supplierSuperAdmin.controller.js';

const router = Router();

// Public / Unauthenticated category read for suppliers and catalog picker
router.get('/categories', getCategories);

// SSE live stream route uses dedicated GET-only query-token middleware before standard REST auth
router.get('/orders/live-stream', verifySupplierSse, requireSupplierPermission('orders'), streamSupplierOrders);

// Apply supplier authentication middleware to all protected supplier REST routes
router.use(verifySupplier);

// Profile & KYC Management
router.get('/profile', getSupplierProfile);
router.put('/profile', requireSupplierPermission('profile'), updateSupplierProfile);
router.put('/profile/bank', requireSupplierPermission('profile'), updateBankDetails);
router.put('/profile/gst', requireSupplierPermission('profile'), updateGstDetails);

// Supplier KYC Application
router.get('/kyc', requireSupplierPermission('kyc'), getSupplierKyc);
router.post('/kyc', requireSupplierPermission('kyc'), submitSupplierKyc);

// Dashboard & Analytics
router.get('/dashboard-stats', requireSupplierPermission('overview'), getDashboardStats);
router.get('/finance-settlements', requireSupplierPermission('finance'), getSupplierSettlements);
router.get('/finance-settlements/gst-report', requireSupplierPermission('finance'), getSupplierGstReport);
router.post('/finance-settlements/withdraw', requireSupplierPermission('finance'), requestSupplierPayout);
router.get('/analytics', requireSupplierPermission('analytics'), getSupplierAnalytics);

// Products / Catalog
router.get('/products', requireSupplierPermission('inventory'), getSupplierProducts);
router.post('/products', requireSupplierPermission('add-product'), uploadProductMedia.array('images', 8), addProduct);
router.post('/products/bulk-upload', requireSupplierPermission('add-product'), bulkUploadProducts);
router.patch('/products/bulk', requireSupplierPermission('inventory'), bulkUpdateProducts);
router.patch('/products/:id/stock', requireSupplierPermission('inventory'), updateProductStock);
router.patch('/products/:id/price', requireSupplierPermission('inventory'), updateProductPrice);
router.post('/products/bulk-delete', requireSupplierPermission('inventory'), bulkDeleteProducts);
router.delete('/products/bulk', requireSupplierPermission('inventory'), bulkDeleteProducts);
router.put('/products/:id', requireSupplierPermission('inventory'), uploadProductMedia.array('images', 8), updateProduct);
router.delete('/products/:id', requireSupplierPermission('inventory'), deleteProduct);

// Categories (Creation requires authenticated supplier with add-product permission)
router.post('/categories', requireSupplierPermission('add-product'), addCategory);

// Orders & Fulfillment
router.get('/orders', requireSupplierPermission('orders'), getSupplierOrders);
router.post('/orders/batch-shipping-labels', requireSupplierPermission('orders'), downloadBatchShippingLabels);
router.get('/orders/batch-shipping-labels', requireSupplierPermission('orders'), downloadBatchShippingLabels);
router.post('/orders/bulk-status', requireSupplierPermission('orders'), bulkUpdateOrderStatus);
router.patch('/orders/:id/status', requireSupplierPermission('orders'), updateOrderStatus);
router.get('/orders/:id/invoice', requireSupplierPermission('orders'), downloadOrderInvoice);
router.get('/orders/:id/shipping-label', requireSupplierPermission('orders'), downloadShippingLabel);

// Returns & RTO Hub & SPF Claims
router.get('/returns', requireSupplierPermission('returns'), getSupplierReturns);
router.patch('/returns/:id/status', requireSupplierPermission('returns'), updateReturnStatus);
router.post('/returns/upload-proof', requireSupplierPermission('returns'), uploadSpfProofMedia.array('proofs', 5), uploadReturnProofMedia);
router.post('/returns/spf-claims', requireSupplierPermission('returns'), submitSpfClaim);
router.get('/returns/spf-claims', requireSupplierPermission('returns'), getSpfClaims);

// Product Reviews & Ratings (UGC & Feedback Hub)
router.get('/reviews', requireSupplierPermission('reviews'), getSupplierReviews);
router.post('/reviews/:id/reply', requireSupplierPermission('reviews'), replyToProductReview);

// Team & RBAC Permissions Hub (100% Database-Driven)
router.get('/rbac/staff', requireSupplierPermission('staff'), getSupplierStaffList);
router.get('/rbac/audit-trail', requireSupplierPermission('staff'), getSupplierAuditTrail);
router.get('/rbac/my-permissions', getMySupplierPermissions);
router.put('/rbac/staff/:id/permissions', requireSupplierPermission('staff'), updateSupplierStaffPermissions);
router.post('/rbac/staff', requireSupplierPermission('staff'), createSupplierStaff);
router.delete('/rbac/staff/:id', requireSupplierPermission('staff'), deleteSupplierStaff);
router.patch('/rbac/staff/:id/status', requireSupplierPermission('staff'), toggleSupplierStaffStatus);
router.put('/rbac/staff/:id', requireSupplierPermission('staff'), updateSupplierStaffProfile);
router.patch('/rbac/staff/:id/reset-password', requireSupplierPermission('staff'), resetSupplierStaffPassword);
router.patch('/rbac/change-password', changeOwnSupplierPassword);

// Dedicated Supplier Super Admin Governance Routes (Strictly SUPPLIER_SUPER_ADMIN only)
router.get('/super-admin/overview', requireSupplierSuperAdmin, getSuperAdminOverview);
router.get('/super-admin/owners', requireSupplierSuperAdmin, getAllSupplierOwners);
router.post('/super-admin/owners', requireSupplierSuperAdmin, createSupplierOwnerBySuperAdmin);
router.patch('/super-admin/owners/:id/approval', requireSupplierSuperAdmin, reviewSupplierOwnerApproval);
router.patch('/super-admin/owners/:id/status', requireSupplierSuperAdmin, toggleSupplierOwnerStatus);
router.patch('/super-admin/owners/:id/reset-password', requireSupplierSuperAdmin, resetOwnerPasswordBySuperAdmin);
router.patch('/super-admin/staff/:id/reset-password', requireSupplierSuperAdmin, resetStaffPasswordBySuperAdmin);
router.patch('/super-admin/staff/:id/status', requireSupplierSuperAdmin, toggleStaffStatusBySuperAdmin);

export default router;
