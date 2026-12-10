import { Router } from 'express';
import {
  initiateSecureCall,
  getActiveSession,
  terminateSession,
  handleTwilioVoiceWebhook,
  getTelephonyInfo
} from '../controllers/telephony.controller.js';
import { verifyAuth, authorizeRole } from '../middlewares/auth.middleware.js';

const router = Router();

const TELEPHONY_OPERATOR_ROLES = [
  'ADMIN',
  'SUPER_ADMIN',
  'DRIVER',
  'SUPPLIER',
  'DROPSHIPPER',
  'LOGISTICS_ADMIN',
  'HUB_MANAGER',
];

// Public info & configuration
router.get('/info', getTelephonyInfo);

// Initiate secure call bridge
router.post('/initiate-call', verifyAuth, authorizeRole(...TELEPHONY_OPERATOR_ROLES), initiateSecureCall);

// Query active session
router.get('/session/:id', verifyAuth, authorizeRole(...TELEPHONY_OPERATOR_ROLES), getActiveSession);

// Terminate session
router.post('/terminate', verifyAuth, authorizeRole(...TELEPHONY_OPERATOR_ROLES), terminateSession);

// Voice webhooks (Twilio & Exotel)
router.post('/webhook/twilio-voice', handleTwilioVoiceWebhook);
router.all('/webhook/voice', handleTwilioVoiceWebhook);

export default router;
