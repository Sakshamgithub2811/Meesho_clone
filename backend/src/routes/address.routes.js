import { Router } from 'express';
import {
  getAddresses,
  createAddress,
  deleteAddress
} from '../controllers/address.controller.js';
import { attachOptionalAuth } from '../middlewares/auth.middleware.js';

const router = Router();

router.use(attachOptionalAuth);

router.get('/', getAddresses);
router.post('/', createAddress);
router.delete('/:id', deleteAddress);

export default router;
