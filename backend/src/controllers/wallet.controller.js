import prisma from '../config/prisma.js';
import { getDirectSettings } from './admin/adminSettings.controller.js';
import {
  requireAuthenticatedUser,
  resolveTargetUserId,
  assertResourceOwnership,
  isAdminUser,
  ensureAuthenticatedProfile,
} from '../middlewares/ownership.middleware.js';

const ensureWallet = async (userId, req = null, { createProfileIfMissing = true } = {}) => {
  if (!userId) return null;

  let profile = await prisma.profile.findUnique({
    where: { id: userId }
  });

  if (!profile) {
    if (!createProfileIfMissing) return null;
    profile = await ensureAuthenticatedProfile(prisma, userId, {
      email: req?.user?.email,
      fullName: req?.user?.fullName || 'Customer',
      phone: req?.user?.phone,
      role: req?.user?.role || 'CUSTOMER'
    });
  }

  // Ensure wallet exists
  let wallet = await prisma.wallet.findUnique({
    where: { userId: profile.id },
    include: {
      transactions: {
        orderBy: { createdAt: 'desc' },
        take: 50
      },
      user: {
        select: {
          bankDetails: true,
          fullName: true,
          phone: true
        }
      }
    }
  });

  if (!wallet) {
    wallet = await prisma.wallet.create({
      data: {
        userId: profile.id,
        balance: 0.0,
        pending: 0.0,
      },
      include: {
        transactions: true,
        user: {
          select: {
            bankDetails: true,
            fullName: true,
            phone: true
          }
        }
      }
    });
  }

  return wallet;
};

/**
 * GET /api/v1/wallet
 * Returns current user's authoritative wallet balance and ledger history
 */
export const getMyWallet = async (req, res) => {
  try {
    const callerId = requireAuthenticatedUser(req, res);
    if (!callerId) return;

    const userId = resolveTargetUserId(req, res, { queryKey: 'userId' });
    if (!userId) return;

    const isAdminTargetLookup = isAdminUser(req) && userId !== callerId;
    const wallet = await ensureWallet(userId, req, { createProfileIfMissing: !isAdminTargetLookup });
    if (!assertResourceOwnership(req, res, wallet, { ownerField: 'userId', resourceName: 'Wallet' })) {
      return;
    }

    const transactions = await prisma.walletTransaction.findMany({
      where: { walletId: wallet.id },
      orderBy: { createdAt: 'desc' },
      take: 50
    });

    // Look up real order totals from database for transactions linked to orders
    const orderIds = transactions.map(t => t.orderId).filter(Boolean);
    let orderMap = new Map();
    if (orderIds.length > 0) {
      const orders = await prisma.order.findMany({
        where: { id: { in: orderIds } },
        select: { id: true, totalAmount: true }
      });
      orderMap = new Map(orders.map(o => [o.id, Number(o.totalAmount || 0)]));
    }

    const enrichedTransactions = transactions.map(t => ({
      ...t,
      orderTotal: t.orderId ? (orderMap.get(t.orderId) || null) : null
    }));

    const totalReferredRevenue = transactions
      .filter(t => t.type === 'credit' && /affiliate|commission|referral|margin/i.test(t.description || ''))
      .reduce((sum, t) => sum + (t.orderId ? (orderMap.get(t.orderId) || 0) : 0), 0);

    return res.status(200).json({
      success: true,
      data: {
        walletId: wallet.id,
        userId: wallet.userId,
        balance: wallet.balance,
        pending: wallet.pending,
        totalWithdrawn: transactions
          .filter(t => t.type === 'debit')
          .reduce((sum, t) => sum + t.amount, 0),
        totalReferredRevenue: Number(totalReferredRevenue || 0),
        transactions: enrichedTransactions
      }
    });
  } catch (error) {
    console.error('Error fetching wallet:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to retrieve wallet details',
      error: error.message
    });
  }
};

class HttpWalletError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.name = 'HttpWalletError';
    this.statusCode = statusCode;
  }
}

/**
 * POST /api/v1/wallet/withdraw
 * Authenticated atomic withdrawal request with double-entry ledger transaction
 */
export const requestWithdrawal = async (req, res) => {
  try {
    const userId = requireAuthenticatedUser(req, res);
    if (!userId) return;

    const { amount, method = 'bank', destination = 'Bank Account' } = req.body;

    const currentSettings = await getDirectSettings();
    const minPayout = Number(currentSettings.minPayoutThreshold ?? 500);

    const numAmount = parseFloat(amount);
    if (!numAmount || !Number.isFinite(numAmount) || numAmount < minPayout) {
      return res.status(400).json({
        success: false,
        message: `Minimum withdrawal amount is ₹${minPayout.toFixed(2)}`
      });
    }

    const wallet = await ensureWallet(userId, req);
    if (!assertResourceOwnership(req, res, wallet, { ownerField: 'userId', resourceName: 'Wallet' })) {
      return;
    }

    // Atomic withdrawal transaction with conditional balance guard
    const result = await prisma.$transaction(async (tx) => {
      let updatedWallet;
      if (typeof tx.wallet?.updateMany === 'function') {
        const debited = await tx.wallet.updateMany({
          where: {
            id: wallet.id,
            balance: { gte: numAmount }
          },
          data: {
            balance: { decrement: numAmount },
            pending: { increment: numAmount }
          }
        });
        if (!debited || debited.count === 0) {
          const latestWallet = await tx.wallet.findUnique({ where: { id: wallet.id } });
          const avail = Number(latestWallet?.balance || 0);
          throw new HttpWalletError(
            400,
            `Insufficient wallet balance. Available: ₹${avail.toFixed(2)}, Requested: ₹${numAmount.toFixed(2)}`
          );
        }
        updatedWallet = await tx.wallet.findUnique({ where: { id: wallet.id } });
      } else {
        const latestWallet = await tx.wallet.findUnique({ where: { id: wallet.id } });
        const avail = Number(latestWallet?.balance || 0);
        if (avail < numAmount) {
          throw new HttpWalletError(
            400,
            `Insufficient wallet balance. Available: ₹${avail.toFixed(2)}, Requested: ₹${numAmount.toFixed(2)}`
          );
        }
        updatedWallet = await tx.wallet.update({
          where: { id: wallet.id },
          data: {
            balance: { decrement: numAmount },
            pending: { increment: numAmount }
          }
        });
      }

      // Record debit in transaction ledger marked as PENDING payout
      const txn = await tx.walletTransaction.create({
        data: {
          walletId: wallet.id,
          amount: numAmount,
          type: 'debit',
          withdrawalStatus: 'PENDING',
          withdrawalFromBalance: true,
          description: `Withdrawal Request: PENDING | Method: ${method.toUpperCase()} | Dest: ${destination}`
        }
      });

      return { updatedWallet, txn };
    }, { isolationLevel: 'Serializable' });

    // Create persistent user notification outside tx so notification errors never poison tx
    await prisma.notification?.create?.({
      data: {
        userId,
        title: 'Payout Request Initiated! 🏦',
        body: `Your withdrawal of ₹${numAmount.toLocaleString('en-IN')} to ${destination} is being processed. Ref: ${result.txn.id}`,
        type: 'earning',
        data: {
          txnId: result.txn.id,
          amount: numAmount,
          method,
          destination
        }
      }
    }).catch(() => {});

    return res.status(200).json({
      success: true,
      message: 'Withdrawal processed successfully!',
      data: {
        txnId: result.txn.id,
        amount: numAmount,
        remainingBalance: result.updatedWallet.balance,
        method,
        destination,
        date: new Date().toISOString()
      }
    });
  } catch (error) {
    if (error instanceof HttpWalletError) {
      return res.status(error.statusCode).json({
        success: false,
        message: error.message
      });
    }
    console.error('Error processing withdrawal:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to process withdrawal request',
      error: error.message
    });
  }
};
