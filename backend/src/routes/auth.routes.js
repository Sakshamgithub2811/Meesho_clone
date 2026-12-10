import { Router } from 'express';
import { 
  sendAuthOtp,
  resellerLogin, 
  customerLogin, 
  affiliateLogin, 
  googleAuth,
  getCurrentUser, 
  getAffiliateStats,
  getPayoutSettings,
  updatePayoutSettings,
  updateResellerProfile, 
  updateCustomerProfile, 
  updateAffiliateProfile 
} from '../controllers/auth.controller.js';
import { verifyAuth, authorizeRole } from '../middlewares/auth.middleware.js';

const router = Router();

// Public auth endpoints (OTP issuance, Firebase Bearer Token / OTP Verification & Google)
router.post('/send-otp', sendAuthOtp);
router.post('/reseller-login', resellerLogin);
router.post('/customer-login', customerLogin);
router.post('/user-login', customerLogin); // Alias for user login
router.post('/affiliate-login', affiliateLogin);
router.post('/google', googleAuth);

// Protected Database Stats & Payout Settings (Requires valid Auth Token)
router.get('/affiliate-stats', verifyAuth, getAffiliateStats);
router.get('/payout-settings', verifyAuth, getPayoutSettings);
router.put('/payout-settings', verifyAuth, updatePayoutSettings);

// Protected endpoints (Requires valid Auth Token)
router.get('/me', verifyAuth, getCurrentUser);
router.put('/reseller-profile', verifyAuth, authorizeRole('RESELLER', 'ADMIN'), updateResellerProfile);
router.put('/customer-profile', verifyAuth, authorizeRole('CUSTOMER', 'ADMIN'), updateCustomerProfile);
router.put('/affiliate-profile', verifyAuth, authorizeRole('AFFILIATE', 'RESELLER', 'ADMIN'), updateAffiliateProfile);

export default router;
