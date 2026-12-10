import { Router } from 'express';
import { verifyAuth, authorizeRole, authorizeAdminPermission } from '../../middlewares/auth.middleware.js';
import {
  getFinanceOverview,
  adjustWalletBalance,
  getWithdrawalsQueue,
  approveWithdrawal,
  rejectWithdrawal
} from '../../controllers/admin/adminFinance.controller.js';

const router = Router();

// All Admin Finance endpoints require valid token and ADMIN role
router.get('/', verifyAuth, authorizeRole('ADMIN'), authorizeAdminPermission('finance'), getFinanceOverview);
router.post('/wallets/:walletId/adjust', verifyAuth, authorizeRole('ADMIN'), authorizeAdminPermission('finance'), adjustWalletBalance);

// Withdrawals & Payouts Queue
router.get('/withdrawals', verifyAuth, authorizeRole('ADMIN'), authorizeAdminPermission('finance'), getWithdrawalsQueue);
router.post('/withdrawals/:id/approve', verifyAuth, authorizeRole('ADMIN'), authorizeAdminPermission('finance'), approveWithdrawal);
router.post('/withdrawals/:id/reject', verifyAuth, authorizeRole('ADMIN'), authorizeAdminPermission('finance'), rejectWithdrawal);

export default router;
