import { Router } from 'express';
import { verifyAuth, authorizeRole, authorizeAdminPermission } from '../../middlewares/auth.middleware.js';
import {
  getStaffList,
  createStaffMember,
  updateStaffMember,
  verifyStaffMember,
  deleteStaffMember
} from '../../controllers/admin/adminStaff.controller.js';

const router = Router();

router.use(verifyAuth, authorizeRole('ADMIN'));

router.get('/', getStaffList);
router.post('/', authorizeAdminPermission('ALL'), createStaffMember);
router.patch('/:id', authorizeAdminPermission('ALL'), updateStaffMember);
router.patch('/:id/verify', authorizeAdminPermission('ALL'), verifyStaffMember);
router.delete('/:id', authorizeAdminPermission('ALL'), deleteStaffMember);

export default router;

