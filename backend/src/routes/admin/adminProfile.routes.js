import { Router } from 'express';
import { verifyAuth, authorizeRole } from '../../middlewares/auth.middleware.js';
import { getMyProfile, updateMyProfile, changePassword } from '../../controllers/admin/adminProfile.controller.js';

const router = Router();

// Teeno routes token + ADMIN role protected hain
router.use(verifyAuth, authorizeRole('ADMIN'));
router.get('/me', getMyProfile);
router.put('/update', updateMyProfile);
router.post('/change-password', changePassword);

export default router;
