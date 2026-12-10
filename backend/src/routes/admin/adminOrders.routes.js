import { Router } from 'express';
import { verifyAuth, authorizeRole, authorizeAdminPermission } from '../../middlewares/auth.middleware.js';
import {
  getAllOrders,
  getOrderDetails,
  updateOrderStatus,
  getLiveOrderUpdates,
  resendAdminOrderDispatchEmail,
  resendAdminOrderDeliveryOtp
} from '../../controllers/admin/adminOrders.controller.js';

const router = Router();

// All Admin Orders endpoints require valid authentication and ADMIN role
router.get('/', verifyAuth, authorizeRole('ADMIN'), authorizeAdminPermission('orders'), getAllOrders);
router.get('/live-poll', verifyAuth, authorizeRole('ADMIN'), authorizeAdminPermission('orders'), getLiveOrderUpdates);
router.get('/:id', verifyAuth, authorizeRole('ADMIN'), authorizeAdminPermission('orders'), getOrderDetails);
router.patch('/:id/status', verifyAuth, authorizeRole('ADMIN'), authorizeAdminPermission('orders'), updateOrderStatus);
router.post('/:id/resend-dispatch-email', verifyAuth, authorizeRole('ADMIN'), authorizeAdminPermission('orders'), resendAdminOrderDispatchEmail);
router.post('/:id/resend-delivery-otp', verifyAuth, authorizeRole('ADMIN'), authorizeAdminPermission('orders'), resendAdminOrderDeliveryOtp);

export default router;
