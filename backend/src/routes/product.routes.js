import { Router } from 'express';
import { getProducts, getProductById, createProduct, updateProduct, deleteProduct, restoreProduct } from '../controllers/product.controller.js';
import { uploadProductMedia } from '../middlewares/upload.middleware.js';
import { verifyAuth, authorizeRole } from '../middlewares/auth.middleware.js';

const router = Router();

router.get('/', getProducts);
router.get('/:id', getProductById);
router.post('/', verifyAuth, authorizeRole('ADMIN', 'SUPPLIER', 'SUPER_ADMIN'), uploadProductMedia.array('images', 8), createProduct);
router.put('/:id', verifyAuth, authorizeRole('ADMIN', 'SUPPLIER', 'SUPER_ADMIN'), uploadProductMedia.array('images', 8), updateProduct);
router.delete('/:id', verifyAuth, authorizeRole('ADMIN', 'SUPPLIER', 'SUPER_ADMIN'), deleteProduct);
router.post('/:id/restore', verifyAuth, authorizeRole('ADMIN', 'SUPPLIER', 'SUPER_ADMIN'), restoreProduct);

export default router;


