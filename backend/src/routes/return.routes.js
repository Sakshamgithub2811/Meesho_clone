import { Router } from 'express';
import { submitReturnRequest } from '../controllers/order.controller.js';
import { verifyAuth } from '../middlewares/auth.middleware.js';

const router = Router();

router.use(verifyAuth);

// Customer Return Submission endpoint: POST /api/v1/returns
router.post('/', submitReturnRequest);
router.post('/request', submitReturnRequest);

export default router;
