import prisma from '../config/prisma.js';
import {
  requireAuthenticatedUser,
  ensureAuthenticatedProfile,
} from '../middlewares/ownership.middleware.js';

export const getWishlist = async (req, res) => {
  try {
    const userId = requireAuthenticatedUser(req, res);
    if (!userId) return;
    await ensureAuthenticatedProfile(prisma, userId, {
      email: req.user?.email,
      fullName: req.user?.fullName,
      phone: req.user?.phone,
      role: req.user?.role || 'CUSTOMER',
    });

    const items = await prisma.wishlistItem.findMany({
      where: { userId },
      include: {
        product: {
          include: {
            category: true
          }
        }
      },
      orderBy: { createdAt: 'desc' }
    });

    return res.status(200).json({
      success: true,
      count: items.length,
      data: items
    });
  } catch (error) {
    console.error('Error fetching wishlist:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch wishlist',
      error: error.message
    });
  }
};

export const toggleWishlist = async (req, res) => {
  try {
    const userId = requireAuthenticatedUser(req, res);
    if (!userId) return;
    await ensureAuthenticatedProfile(prisma, userId, {
      email: req.user?.email,
      fullName: req.user?.fullName,
      phone: req.user?.phone,
      role: req.user?.role || 'CUSTOMER',
    });

    const { productId } = req.body;
    if (!productId) {
      return res.status(400).json({ success: false, message: 'Product ID is required' });
    }

    const existing = await prisma.wishlistItem.findUnique({
      where: {
        userId_productId: {
          userId,
          productId
        }
      }
    });

    if (existing) {
      await prisma.wishlistItem.deleteMany({
        where: {
          userId,
          productId
        }
      });
      return res.status(200).json({
        success: true,
        action: 'removed',
        message: 'Removed from wishlist'
      });
    } else {
      try {
        const created = await prisma.wishlistItem.create({
          data: {
            userId,
            productId
          },
          include: {
            product: true
          }
        });

        return res.status(201).json({
          success: true,
          action: 'added',
          message: 'Added to wishlist',
          data: created
        });
      } catch (createErr) {
        // Concurrency handling: If concurrent request already inserted, return idempotent success
        if (createErr.code === 'P2002') {
          return res.status(200).json({
            success: true,
            action: 'added',
            message: 'Item already added to wishlist'
          });
        }
        throw createErr;
      }
    }
  } catch (error) {
    console.error('Error toggling wishlist:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to update wishlist',
      error: error.message
    });
  }
};

export const removeFromWishlist = async (req, res) => {
  try {
    const userId = requireAuthenticatedUser(req, res);
    if (!userId) return;
    const { productId } = req.params;

    await prisma.wishlistItem.deleteMany({
      where: {
        userId,
        productId
      }
    });

    return res.status(200).json({
      success: true,
      message: 'Removed from wishlist'
    });
  } catch (error) {
    console.error('Error removing from wishlist:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to remove from wishlist',
      error: error.message
    });
  }
};
