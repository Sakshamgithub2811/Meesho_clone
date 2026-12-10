import prisma from '../../config/prisma.js';
import { getDirectSettings } from './adminSettings.controller.js';
import { logAdminAction } from '../../utils/auditLogger.js';
import {
  describeWithdrawal,
  finalizeWithdrawal,
  WithdrawalTransitionError,
} from '../../utils/walletWithdrawal.util.js';
import {
  roundPaise,
  summarizeAllSuppliersFinancials,
} from '../../utils/supplierFinance.util.js';

const EXCLUDED_ORDER_STATUSES = new Set(['CANCELLED', 'REFUNDED', 'RETURNED']);

function parseShippingAddress(raw) {
  if (!raw) return {};
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }
  return typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
}

/**
 * 1. GET FINANCE OVERVIEW, WALLETS & TRANSACTIONS
 * Query Params: ?role=DROPSHIPPER&type=credit&search=Ramesh
 */
export const getFinanceOverview = async (req, res) => {
  try {
    const { role, type, search } = req.query;

    const walletWhere = {};
    if (role && role.toUpperCase() !== 'ALL') {
      walletWhere.user = { role: role.toUpperCase() };
    }

    if (search && search.trim()) {
      const q = search.trim();
      walletWhere.user = {
        ...walletWhere.user,
        OR: [
          { fullName: { contains: q, mode: 'insensitive' } },
          { storeName: { contains: q, mode: 'insensitive' } },
          { email: { contains: q, mode: 'insensitive' } },
          { phone: { contains: q, mode: 'insensitive' } }
        ]
      };
    }

    const txWhere = {};
    if (type && type.toLowerCase() !== 'all') {
      txWhere.type = type.toLowerCase();
    }

    const [
      wallets,
      transactions,
      orders,
      allWallets,
      allOrderItems,
      allWalletTxns,
      logisticsExpenses,
      approvedSpfClaims,
      currentSettings
    ] = await Promise.all([
      prisma.wallet.findMany({
        where: walletWhere,
        orderBy: [{ balance: 'desc' }, { updatedAt: 'desc' }],
        include: {
          user: {
            select: {
              id: true,
              fullName: true,
              storeName: true,
              email: true,
              phone: true,
              role: true,
              avatarUrl: true,
              bankDetails: true
            }
          },
          _count: {
            select: { transactions: true }
          }
        }
      }),
      prisma.walletTransaction.findMany({
        where: txWhere,
        orderBy: { createdAt: 'desc' },
        take: 50,
        include: {
          wallet: {
            include: {
              user: {
                select: {
                  id: true,
                  fullName: true,
                  storeName: true,
                  role: true
                }
              }
            }
          }
        }
      }),
      prisma.order.findMany({
        where: { isDeleted: false },
        include: {
          user: {
            select: { id: true, role: true }
          }
        }
      }),
      prisma.wallet.findMany({
        include: {
          user: {
            select: { id: true, role: true }
          }
        }
      }),
      prisma.orderItem?.findMany
        ? prisma.orderItem.findMany({
            include: {
              order: {
                select: { id: true, orderStatus: true, isDeleted: true }
              },
              product: {
                select: { id: true, supplierId: true }
              }
            }
          })
        : Promise.resolve([]),
      prisma.walletTransaction.findMany({
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          walletId: true,
          amount: true,
          type: true,
          description: true,
          createdAt: true
        }
      }),
      prisma.logisticsExpense?.findMany
        ? prisma.logisticsExpense.findMany()
        : Promise.resolve([]),
      prisma.storeSpfClaim?.findMany
        ? prisma.storeSpfClaim.findMany({ where: { status: 'APPROVED' } })
        : Promise.resolve([]),
      getDirectSettings()
    ]);

    const totalEscrow = roundPaise(
      allWallets.reduce((acc, w) => acc + (Number(w.balance) || 0), 0)
    );
    const totalPending = roundPaise(
      allWallets.reduce((acc, w) => acc + (Number(w.pending) || 0), 0)
    );

    const activeOrders = orders.filter(
      (o) =>
        o &&
        o.isDeleted !== true &&
        !EXCLUDED_ORDER_STATUSES.has(String(o.orderStatus || '').toUpperCase())
    );

    let grossVolume = 0;
    let shippingRevenue = 0;
    let dropshipperFees = 0;

    for (const order of activeOrders) {
      grossVolume += Number(order.totalAmount) || 0;

      const addr = parseShippingAddress(order.shippingAddress);
      shippingRevenue += Number(addr.shippingFee) || 0;

      const isDropshipperOrder =
        String(order.user?.role || '').toUpperCase() === 'DROPSHIPPER' ||
        Boolean(addr.whiteLabelStoreName) ||
        Number(addr.handlingFee) > 0 ||
        Number(addr.serviceFee) > 0;
      if (isDropshipperOrder) {
        dropshipperFees += (Number(addr.handlingFee) || 0) + (Number(addr.serviceFee) || 0);
      }
    }

    grossVolume = roundPaise(grossVolume);
    shippingRevenue = roundPaise(shippingRevenue);
    dropshipperFees = roundPaise(dropshipperFees);

    const parsedCommission = Number(currentSettings?.commissionRate ?? 0);
    const activeCommissionRate = Math.min(
      100,
      Math.max(0, Number.isFinite(parsedCommission) ? parsedCommission : 0)
    );

    const logisticsFreightExpense = roundPaise(
      logisticsExpenses.reduce((acc, exp) => {
        const cost =
          exp?.actualBilledAmount ??
          exp?.actualCost ??
          exp?.estimatedAmount ??
          exp?.estimatedCost ??
          0;
        return acc + (Number(cost) || 0);
      }, 0)
    );

    const spfClaimsApprovedTotal = roundPaise(
      approvedSpfClaims
        .filter((c) => String(c?.status || '').toUpperCase() === 'APPROVED')
        .reduce((acc, c) => acc + (Number(c.claimAmount) || 0), 0)
    );

    const supplierSummary = summarizeAllSuppliersFinancials({
      orderItems: allOrderItems,
      wallets: allWallets,
      walletTransactions: allWalletTxns,
      commissionRate: activeCommissionRate,
    });

    const platformCommissions = roundPaise(supplierSummary.supplierCommissionDeducted);

    const netPlatformCashflow = roundPaise(
      platformCommissions + shippingRevenue + dropshipperFees - logisticsFreightExpense
    );

    const stats = {
      totalEscrowBalance: totalEscrow,
      totalPendingWithdrawals: totalPending,
      grossMarketplaceVolume: grossVolume,
      grossVolume,
      gmv: grossVolume,
      activeCommissionRate,
      platformCommissions,
      tdsWithheld: supplierSummary.tdsWithheld,
      shippingRevenue,
      dropshipperFees,
      platformFees: dropshipperFees,
      logisticsFreightExpense,
      spfClaimsApprovedTotal,
      supplierEscrowHeld: supplierSummary.supplierEscrowHeld,
      supplierSettledNetPayable: supplierSummary.supplierSettledNetPayable,
      netPlatformCashflow,
      netPlatformMargin: netPlatformCashflow,
      netRevenue: netPlatformCashflow,
      activeWalletsCount: allWallets.length,
      totalTransactionsCount: transactions.length
    };

    return res.status(200).json({
      success: true,
      stats,
      wallets,
      transactions
    });
  } catch (error) {
    console.error('Error fetching finance overview:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch finance records',
      error: error.message
    });
  }
};

/**
 * 2. ADJUST WALLET BALANCE (CREDIT / DEBIT)
 */
export const adjustWalletBalance = async (req, res) => {
  try {
    const { walletId } = req.params;
    const { amount, type, description } = req.body;

    const numAmount = parseFloat(amount);
    if (isNaN(numAmount) || numAmount <= 0) {
      return res.status(400).json({
        success: false,
        message: 'Amount must be a positive number'
      });
    }

    const normType = (type || 'credit').toLowerCase();
    if (!['credit', 'debit'].includes(normType)) {
      return res.status(400).json({
        success: false,
        message: 'Transaction type must be credit or debit'
      });
    }

    const wallet = await prisma.wallet.findUnique({
      where: { id: walletId },
      include: { user: true }
    });

    if (!wallet) {
      return res.status(404).json({
        success: false,
        message: 'Wallet not found'
      });
    }

    if (normType === 'debit' && wallet.balance < numAmount) {
      return res.status(400).json({
        success: false,
        message: `Insufficient wallet balance (Current: ₹${wallet.balance})`
      });
    }

    const newBalance = normType === 'credit'
      ? wallet.balance + numAmount
      : wallet.balance - numAmount;

    // Transactional update
    const [updatedWallet, transaction] = await prisma.$transaction([
      prisma.wallet.update({
        where: { id: walletId },
        data: { balance: newBalance }
      }),
      prisma.walletTransaction.create({
        data: {
          walletId,
          amount: numAmount,
          type: normType,
          description: description || `Manual admin adjustment (${normType.toUpperCase()})`
        }
      })
    ]);

    // Audit log
    await logAdminAction({
      adminEmail: req.user?.email || 'admin@meesho.com',
      adminName: req.user?.fullName || 'Super Admin',
      action: `WALLET_BALANCE_${normType.toUpperCase()}`,
      targetType: 'FINANCE',
      targetId: walletId,
      details: `Admin ${normType === 'credit' ? 'credited' : 'debited'} ₹${numAmount} to wallet #${walletId.slice(-6)} (${description || 'Manual adjustment'})`
    });

    return res.status(200).json({
      success: true,
      message: `Wallet successfully ${normType === 'credit' ? 'credited' : 'debited'} with ₹${numAmount}`,
      wallet: updatedWallet,
      transaction
    });
  } catch (error) {
    console.error('Error adjusting wallet balance:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to adjust wallet balance',
      error: error.message
    });
  }
};

/**
 * Helper to compute payout status, UTR, and destination from transaction description
 */
/**
 * 3. GET WITHDRAWALS & PAYOUTS QUEUE
 * Query params: ?status=PENDING&role=ALL&search=Ramesh
 */
export const getWithdrawalsQueue = async (req, res) => {
  try {
    const { status, role, search } = req.query;

    const whereClause = {
      type: 'debit',
      orderId: null,
      OR: [
        { withdrawalStatus: { not: null } },
        ...['Payout Request to ', 'Withdrawal Request:', 'Withdrawal PAID', 'Payout PAID',
          'Instant Bank Payout to ', 'Withdrawal REJECTED:'].map((prefix) => ({
          description: { startsWith: prefix, mode: 'insensitive' },
        })),
      ],
    };

    if (role && role.toUpperCase() !== 'ALL') {
      whereClause.wallet = {
        user: { role: role.toUpperCase() }
      };
    }

    if (search && search.trim()) {
      const q = search.trim();
      whereClause.AND = [{ OR: [
        { id: { contains: q, mode: 'insensitive' } },
        {
          wallet: {
            user: {
              OR: [
                { fullName: { contains: q, mode: 'insensitive' } },
                { storeName: { contains: q, mode: 'insensitive' } },
                { email: { contains: q, mode: 'insensitive' } },
                { phone: { contains: q, mode: 'insensitive' } }
              ]
            }
          }
        }
      ] }];
    }

    const rawTransactions = await prisma.walletTransaction.findMany({
      where: whereClause,
      orderBy: { createdAt: 'desc' },
      take: 200,
      include: {
        wallet: {
          include: {
            user: {
              select: {
                id: true,
                fullName: true,
                storeName: true,
                email: true,
                phone: true,
                role: true,
                avatarUrl: true,
                bankDetails: true
              }
            }
          }
        }
      }
    });

    // Map each transaction into structured withdrawal item
    const allWithdrawals = rawTransactions.flatMap((tx) => {
      const meta = describeWithdrawal(tx);
      if (!meta) return [];
      return [{
        id: tx.id,
        walletId: tx.walletId,
        amount: tx.amount,
        type: tx.type,
        description: tx.description,
        createdAt: tx.createdAt,
        status: meta.status,
        utrNumber: meta.utr,
        destination: meta.destination,
        user: tx.wallet?.user || null
      }];
    });

    // Compute stats
    const pendingWithdrawals = allWithdrawals.filter((w) => w.status === 'PENDING');
    const paidWithdrawals = allWithdrawals.filter((w) => w.status === 'PAID');
    const rejectedWithdrawals = allWithdrawals.filter((w) => w.status === 'REJECTED');

    const stats = {
      totalCount: allWithdrawals.length,
      pendingCount: pendingWithdrawals.length,
      paidCount: paidWithdrawals.length,
      rejectedCount: rejectedWithdrawals.length,
      pendingAmount: pendingWithdrawals.reduce((sum, w) => sum + w.amount, 0),
      totalPaidAmount: paidWithdrawals.reduce((sum, w) => sum + w.amount, 0)
    };

    // Filter by status if requested
    let filteredList = allWithdrawals;
    if (status && status.toUpperCase() !== 'ALL') {
      filteredList = allWithdrawals.filter(
        (w) => w.status.toUpperCase() === status.toUpperCase()
      );
    }

    return res.status(200).json({
      success: true,
      stats,
      withdrawals: filteredList
    });
  } catch (error) {
    console.error('Error fetching withdrawals queue:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch withdrawals queue',
      error: error.message
    });
  }
};

/**
 * 4. APPROVE WITHDRAWAL & MARK PAID (DISBURSE WITH UTR)
 */
export const approveWithdrawal = async (req, res) => {
  try {
    const { id } = req.params;
    const { utrNumber, adminNotes } = req.body;
    const reference = typeof utrNumber === 'string' ? utrNumber.trim().toUpperCase() : '';
    if (!/^[A-Z0-9_-]{1,80}$/.test(reference)) {
      return res.status(400).json({ success: false, message: 'A valid bank reference (UTR) is required' });
    }

    const { transaction, updatedTx } = await finalizeWithdrawal(prisma, id, {
      status: 'PAID', reference, notes: adminNotes,
    });
    await notifyWithdrawal(transaction, {
      title: 'Payout Disbursed to Bank',
      body: `Your payout of ₹${transaction.amount.toLocaleString('en-IN')} was marked paid. UTR: ${reference}.`,
      data: { utrNumber: reference },
    });
    await logAdminAction({
      adminEmail: req.user?.email || 'admin@meesho.com',
      adminName: req.user?.fullName || 'Super Admin',
      action: 'WITHDRAWAL_APPROVED',
      targetType: 'FINANCE',
      targetId: id,
      details: `Approved payout of ₹${transaction.amount} (UTR: ${reference})`,
    });

    return res.status(200).json({
      success: true,
      message: `Withdrawal successfully approved! UTR: ${reference}`,
      transaction: updatedTx,
    });
  } catch (error) {
    return sendWithdrawalError(res, error);
  }
};

export const rejectWithdrawal = async (req, res) => {
  try {
    const { id } = req.params;
    const { reason } = req.body;
    const notes = typeof reason === 'string' ? reason.trim() : '';
    if (!notes || notes.length > 1000) {
      return res.status(400).json({ success: false, message: 'A rejection reason of up to 1,000 characters is required' });
    }

    const { transaction, reversalTx, restoreBalance } = await finalizeWithdrawal(prisma, id, {
      status: 'REJECTED', notes,
    });
    const releaseMessage = restoreBalance ? 'Funds were restored to your wallet.' : 'The settlement reservation was released.';
    await notifyWithdrawal(transaction, {
      title: 'Withdrawal Request Rejected',
      body: `Your withdrawal was rejected. Reason: ${notes}. ${releaseMessage}`,
      data: { reason: notes },
    });
    await logAdminAction({
      adminEmail: req.user?.email || 'admin@meesho.com',
      adminName: req.user?.fullName || 'Super Admin',
      action: 'WITHDRAWAL_REJECTED',
      targetType: 'FINANCE',
      targetId: id,
      details: `Rejected payout request of ₹${transaction.amount}. Reason: ${notes}`,
    });

    return res.status(200).json({
      success: true,
      message: `Withdrawal rejected. ${releaseMessage}`,
      reversalTransaction: reversalTx,
    });
  } catch (error) {
    return sendWithdrawalError(res, error);
  }
};

async function notifyWithdrawal(transaction, { title, body, data }) {
  try {
    await prisma.notification.create({
      data: {
        userId: transaction.wallet.userId,
        title,
        body,
        type: 'earning',
        data: { ...data, txnId: transaction.id, amount: transaction.amount },
      },
    });
  } catch (error) {
    console.warn('Withdrawal notification could not be sent:', error.message);
  }
}

function sendWithdrawalError(res, error) {
  if (error instanceof WithdrawalTransitionError) {
    return res.status(error.statusCode).json({ success: false, message: error.message });
  }
  if (error.code === 'P2002') {
    return res.status(409).json({ success: false, message: 'The bank reference has already been recorded' });
  }
  console.error('Error finalizing withdrawal:', error);
  return res.status(500).json({ success: false, message: 'Failed to process withdrawal' });
}
