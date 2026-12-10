import { Router } from 'express';
import {
  getRazorpayConfig,
  createRazorpayOrder,
  verifyRazorpayPayment
} from '../controllers/payment.controller.js';
import { verifyAuth } from '../middlewares/auth.middleware.js';

const router = Router();

// Publishable Razorpay key config for checkout initialization (no secrets exposed)
router.get('/razorpay/config', getRazorpayConfig);
router.post('/razorpay/create-order', verifyAuth, createRazorpayOrder);
router.post('/razorpay/verify', verifyAuth, verifyRazorpayPayment);

export default router;
