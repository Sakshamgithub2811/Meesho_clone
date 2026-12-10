import { Router, raw } from 'express';
import {
  getRazorpayConfig,
  createRazorpayOrder,
  verifyRazorpayPayment,
  receiveRazorpayWebhook,
} from '../controllers/payment.controller.js';
import { verifyAuth } from '../middlewares/auth.middleware.js';

const router = Router();

// Publishable Razorpay key config for checkout initialization (no secrets exposed)
router.get('/razorpay/config', getRazorpayConfig);
router.post('/razorpay/create-order', verifyAuth, createRazorpayOrder);
router.post('/razorpay/webhook', raw({ type: 'application/json', limit: '256kb' }), receiveRazorpayWebhook);
router.post('/razorpay/verify', verifyAuth, verifyRazorpayPayment);

export default router;
