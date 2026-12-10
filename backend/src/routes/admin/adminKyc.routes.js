import { Router } from 'express';
import { verifyAuth, authorizeRole } from '../../middlewares/auth.middleware.js';
import { 
  getAllKycApplications, 
  updateKycStatus, 
  getKycDetails,
  submitAffiliateKyc,
  getAffiliateKycStatus,
  getAllAffiliateKyc
} from '../../controllers/admin/adminKyc.controller.js';

const router = Router();

// Authenticated Creator Desk routes for Affiliate KYC (identity strictly bound to req.user.id)
router.post('/submit-affiliate', verifyAuth, submitAffiliateKyc);
router.get('/affiliate-status', verifyAuth, getAffiliateKycStatus);
router.get('/affiliates', verifyAuth, authorizeRole('ADMIN'), getAllAffiliateKyc);

// Admin KYC management endpoints
router.get('/', verifyAuth, authorizeRole('ADMIN'), getAllKycApplications);
router.get('/:id', verifyAuth, authorizeRole('ADMIN'), getKycDetails);
router.put('/:id/status', verifyAuth, authorizeRole('ADMIN'), updateKycStatus);

export default router;
