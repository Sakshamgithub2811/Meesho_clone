import { Router } from 'express';
import { getMyWallet, requestWithdrawal } from '../controllers/wallet.controller.js';
import { verifyAuth, authorizeRole } from '../middlewares/auth.middleware.js';

const router = Router();

router.use(verifyAuth, authorizeRole('CUSTOMER', 'RESELLER', 'AFFILIATE', 'DROPSHIPPER', 'ADMIN'));

router.get('/', getMyWallet);
router.get('/me', getMyWallet);
router.post('/withdraw', requestWithdrawal);

export default router;
