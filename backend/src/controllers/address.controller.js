import prisma from '../config/prisma.js';
import { normalizeShippingAddress } from '../utils/customerInput.util.js';
import {
  requireAuthenticatedUser,
  assertResourceOwnership,
  ensureAuthenticatedProfile,
} from '../middlewares/ownership.middleware.js';

export const getAddresses = async (req, res) => {
  try {
    const userId = requireAuthenticatedUser(req, res);
    if (!userId) return;
    await ensureAuthenticatedProfile(prisma, userId, {
      email: req.user?.email,
      fullName: req.user?.fullName,
      phone: req.user?.phone,
      role: req.user?.role || 'CUSTOMER',
    });

    const addresses = await prisma.address.findMany({
      where: { userId },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }]
    });

    return res.status(200).json({
      success: true,
      count: addresses.length,
      data: addresses
    });
  } catch (error) {
    console.error('Error fetching addresses:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch addresses',
      error: error.message
    });
  }
};

export const createAddress = async (req, res) => {
  try {
    const userId = requireAuthenticatedUser(req, res);
    if (!userId) return;
    const address = normalizeShippingAddress(req.body);
    if (!address) return res.status(400).json({ success: false, message: 'Invalid address fields' });
    const cleanName = address.fullName || address.name;
    const phone = address.phone || address.mobileNumber || address.phoneNumber || '';
    const cleanPincode = address.pincode || address.postalCode || address.pin || '';
    const cleanLine = address.addressLine || address.address || address.street;
    const { city: cleanCity, state: cleanState } = address;
    const isDefault = req.body.isDefault ?? false;
    const cleanPhone = phone.replace(/[()\s-]/g, '').replace(/^\+91(?=\d{10}$)/, '');

    if (!cleanName || !/^\d{10}$/.test(cleanPhone) || !/^\d{6}$/.test(cleanPincode) ||
        !cleanLine || !cleanCity || !cleanState || typeof isDefault !== 'boolean') {
      return res.status(400).json({
        success: false,
        message: 'Enter a name, 10-digit phone, 6-digit PIN, street address, city and state.'
      });
    }

    await ensureAuthenticatedProfile(prisma, userId, {
      email: req.user?.email,
      fullName: req.user?.fullName,
      phone: req.user?.phone,
      role: req.user?.role || 'CUSTOMER',
    });

    // Deduplication check: Avoid double address creation under fast clicks or duplicate submissions
    const existing = await prisma.address.findFirst({
      where: {
        userId,
        phone: { contains: cleanPhone },
        pincode: cleanPincode,
        addressLine: { equals: cleanLine, mode: 'insensitive' }
      }
    });

    if (existing) {
      if (isDefault && !existing.isDefault) {
        await prisma.address.updateMany({
          where: { userId },
          data: { isDefault: false }
        });
        const updated = await prisma.address.update({
          where: { id: existing.id },
          data: { isDefault: true }
        });
        return res.status(200).json({
          success: true,
          message: 'Address already exists and set as default',
          data: updated
        });
      }
      return res.status(200).json({
        success: true,
        message: 'Address already exists in your account',
        data: existing
      });
    }

    if (isDefault) {
      await prisma.address.updateMany({
        where: { userId },
        data: { isDefault: false }
      });
    }

    const newAddress = await prisma.address.create({
      data: {
        userId,
        fullName: cleanName,
        phone: cleanPhone,
        pincode: cleanPincode,
        addressLine: cleanLine,
        city: cleanCity,
        state: cleanState,
        isDefault
      }
    });

    return res.status(201).json({
      success: true,
      message: 'Address saved successfully to database',
      data: newAddress
    });
  } catch (error) {
    console.error('Error creating address:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to save address',
      error: error.message
    });
  }
};

export const deleteAddress = async (req, res) => {
  try {
    const userId = requireAuthenticatedUser(req, res);
    if (!userId) return;
    const { id } = req.params;

    const existing = await prisma.address.findUnique({
      where: { id }
    });
    if (!assertResourceOwnership(req, res, existing, { resourceName: 'Address' })) return;

    if (typeof prisma.address.deleteMany === 'function') {
      await prisma.address.deleteMany({
        where: { id, userId: existing.userId }
      });
    } else {
      await prisma.address.delete({
        where: { id }
      });
    }

    return res.status(200).json({
      success: true,
      message: 'Address deleted successfully'
    });
  } catch (error) {
    console.error('Error deleting address:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to delete address',
      error: error.message
    });
  }
};
