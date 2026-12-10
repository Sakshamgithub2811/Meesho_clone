import { Router } from 'express';
import { verifyAuth, authorizeRole, authorizeAdminPermission } from '../../middlewares/auth.middleware.js';
import {
  getAllReturnRequests,
  getReturnRequestDetails,
  updateReturnStatus,
  getAllSpfClaims,
  resolveSpfClaim
} from '../../controllers/admin/adminReturns.controller.js';

const router = Router();

// Admin SPF (Supplier Protection Fund) Claims Endpoints (registered before /:id)
router.get('/spf-claims', verifyAuth, authorizeRole('ADMIN'), authorizeAdminPermission('returns'), getAllSpfClaims);
router.patch('/spf-claims/:id', verifyAuth, authorizeRole('ADMIN'), authorizeAdminPermission('returns'), resolveSpfClaim);

// All Returns & Refunds admin endpoints require valid token and ADMIN role
router.get('/', verifyAuth, authorizeRole('ADMIN'), authorizeAdminPermission('returns'), getAllReturnRequests);
router.get('/:id', verifyAuth, authorizeRole('ADMIN'), authorizeAdminPermission('returns'), getReturnRequestDetails);
router.patch('/:id/status', verifyAuth, authorizeRole('ADMIN'), authorizeAdminPermission('returns'), updateReturnStatus);

export default router;
