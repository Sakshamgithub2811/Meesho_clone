// backend/src/routes/coupon.routes.js
import { Router } from 'express';
import { attachOptionalAuth, verifyAuth, authorizeRole } from '../middlewares/auth.middleware.js';
import {
  getActiveCoupons,
  validateCoupon,
  adminGetAllCoupons,
  adminCreateCoupon,
  adminUpdateCoupon,
  adminToggleCouponStatus,
  adminDeleteCoupon
} from '../controllers/coupon.controller.js';

const router = Router();

// -------------------------------------------------------------
// Customer / Public Routes (Checkout & Validation)
// -------------------------------------------------------------

// GET /api/v1/coupons - List all active valid coupons for customer
router.get('/', getActiveCoupons);

// POST /api/v1/coupons/validate - Validate a coupon code strictly
router.post('/validate', attachOptionalAuth, validateCoupon);


// -------------------------------------------------------------
// Admin Coupon Management Routes (Full CRUD)
// -------------------------------------------------------------

// GET /api/v1/coupons/admin/all - Get all coupons with filters & stats
router.get('/admin/all', verifyAuth, authorizeRole('ADMIN'), adminGetAllCoupons);

// POST /api/v1/coupons/admin/create - Create new coupon
router.post('/admin/create', verifyAuth, authorizeRole('ADMIN'), adminCreateCoupon);

// PUT /api/v1/coupons/admin/:id - Update existing coupon
router.put('/admin/:id', verifyAuth, authorizeRole('ADMIN'), adminUpdateCoupon);

// PATCH /api/v1/coupons/admin/:id/toggle - Toggle active/disabled
router.patch('/admin/:id/toggle', verifyAuth, authorizeRole('ADMIN'), adminToggleCouponStatus);

// DELETE /api/v1/coupons/admin/:id - Permanently delete coupon
router.delete('/admin/:id', verifyAuth, authorizeRole('ADMIN'), adminDeleteCoupon);

export default router;
