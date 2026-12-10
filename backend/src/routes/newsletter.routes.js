import { Router } from 'express';
import { verifyAuth, authorizeRole } from '../middlewares/auth.middleware.js';
import {
  subscribeNewsletter,
  getNewsletterSubscribers,
} from '../controllers/newsletter.controller.js';

const router = Router();

// Public storefront subscription endpoint
router.post('/subscribe', subscribeNewsletter);

// Admin-only subscriber roster endpoint
router.get('/subscribers', verifyAuth, authorizeRole('ADMIN'), getNewsletterSubscribers);

export default router;
