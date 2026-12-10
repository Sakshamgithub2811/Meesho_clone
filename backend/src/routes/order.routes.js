import { Router } from 'express';
import {
  createOrder,
  getOrders,
  getOrderById,
  cancelOrder,
  updateOrderStatus,
  sendOtpEmail,
  submitReturnRequest,
  resendDispatchEmail,
  resendDeliveryOtpEmail,
  sendCodOtp,
  verifyCodOtp
} from '../controllers/order.controller.js';
import { verifyAuth, authorizeRole } from '../middlewares/auth.middleware.js';

const router = Router();

router.use(verifyAuth);

router.get('/', getOrders);
router.post('/', createOrder);
router.post('/send-otp-email', sendOtpEmail);
router.post('/send-cod-otp', sendCodOtp);
router.post('/verify-cod-otp', verifyCodOtp);
router.post('/return-request', submitReturnRequest);
router.post('/return', submitReturnRequest);
router.get('/:id', getOrderById);
router.patch('/:id/cancel', cancelOrder);
router.patch(
  '/:id/status',
  authorizeRole('ADMIN', 'SUPPLIER', 'DRIVER', 'LOGISTICS_MANAGER', 'LOGISTICS_ADMIN', 'WAREHOUSE_MANAGER'),
  updateOrderStatus
);
router.post(
  '/:id/resend-dispatch-email',
  authorizeRole('ADMIN', 'SUPPLIER', 'LOGISTICS_MANAGER', 'LOGISTICS_ADMIN', 'WAREHOUSE_MANAGER'),
  resendDispatchEmail
);
router.post(
  '/:id/resend-delivery-otp',
  authorizeRole('ADMIN', 'DRIVER', 'LOGISTICS_MANAGER', 'LOGISTICS_ADMIN', 'WAREHOUSE_MANAGER'),
  resendDeliveryOtpEmail
);

export default router;
