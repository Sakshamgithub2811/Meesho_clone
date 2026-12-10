import { Router } from 'express';
import {
  getWishlist,
  toggleWishlist,
  removeFromWishlist
} from '../controllers/wishlist.controller.js';
import { verifyAuth } from '../middlewares/auth.middleware.js';

const router = Router();

router.use(verifyAuth);

router.get('/', getWishlist);
router.post('/toggle', toggleWishlist);
router.delete('/:productId', removeFromWishlist);

export default router;
