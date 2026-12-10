import { Router } from 'express';
import { verifyAuth, authorizeRole } from '../middlewares/auth.middleware.js';
import { getActiveFlashSale, updateFlashSale } from '../controllers/flashSale.controller.js';

const router = Router();

// Public / Customer endpoint to get active sale timer & banner info
router.get('/active', getActiveFlashSale);
router.get('/', getActiveFlashSale);

// Admin-only Flash Sale configuration endpoints
router.post('/config', verifyAuth, authorizeRole('ADMIN'), updateFlashSale);
router.put('/config', verifyAuth, authorizeRole('ADMIN'), updateFlashSale);

export default router;
