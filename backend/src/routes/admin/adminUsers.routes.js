import { Router } from 'express';
import { verifyAuth, authorizeRole, authorizeAdminPermission } from '../../middlewares/auth.middleware.js';
import {
  getAllUsers,
  updateUserRole,
  updateUser,
  toggleUserStatus,
  deleteUser,
} from '../../controllers/admin/adminUsers.controller.js';

const router = Router();

router.use(verifyAuth, authorizeRole('ADMIN'), authorizeAdminPermission('users', 'partners-group'));
router.get('/', getAllUsers);
router.put('/:id/role', authorizeAdminPermission('ALL'), updateUserRole);
router.put('/:id/status', authorizeAdminPermission('ALL'), toggleUserStatus);
router.put('/:id', authorizeAdminPermission('ALL'), updateUser);
router.delete('/:id', authorizeAdminPermission('ALL'), deleteUser);

export default router;

