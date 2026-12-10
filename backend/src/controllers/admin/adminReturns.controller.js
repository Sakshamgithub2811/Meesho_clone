import { clawbackAffiliateMarginInTx } from '../../utils/affiliateSettlement.util.js';
import prisma from '../../config/prisma.js';
import { logAdminAction } from '../../utils/auditLogger.js';
import { formatSpfClaimRecord, summarizeSpfClaims } from '../../utils/storeAudit.util.js';
import { createReversePickupForReturn } from '../../services/logistics/reverseLogistics.service.js';

/**
 * 1. GET ALL RETURN REQUESTS FOR ADMIN (With Filters, Search & Summary KPIs)
 * Supports query params: ?status=requested&search=rahul
 */
export const getAllReturnRequests = async (req, res) => {
  try {
    const { status, search } = req.query;

    const where = {};

    // 1. Status Filter (requested | approved | picked_up | refunded | rejected)
    if (status && status.toUpperCase() !== 'ALL') {
      where.status = status.toLowerCase();
    }

    // 2. Search Filter (by Order ID, Return ID, Customer name, email, or Reason)
    if (search && search.trim()) {
      const q = search.trim();
      where.OR = [
        { id: { contains: q, mode: 'insensitive' } },
        { orderId: { contains: q, mode: 'insensitive' } },
        { reason: { contains: q, mode: 'insensitive' } },
        {
          order: {
            user: {
              OR: [
                { fullName: { contains: q, mode: 'insensitive' } },
                { email: { contains: q, mode: 'insensitive' } },
                { phone: { contains: q, mode: 'insensitive' } }
              ]
            }
          }
        }
      ];
    }

    // Parallel fetching of return requests and KPI stats
    const [
      returnRequests,
      totalCount,
      requestedCount,
      approvedCount,
      pickedUpCount,
      refundedCount,
      rejectedCount
    ] = await Promise.all([
      prisma.returnRequest.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        include: {
          order: {
            select: {
              id: true,
              totalAmount: true,
              paymentMethod: true,
              paymentStatus: true,
              orderStatus: true,
              shippingAddress: true,
              createdAt: true,
              user: {
                select: {
                  id: true,
                  fullName: true,
                  email: true,
                  phone: true,
                  avatarUrl: true
                }
              },
              items: {
                include: {
                  product: {
                    select: {
                      id: true,
                      title: true,
                      images: true,
                      price: true,
                      supplierName: true
                    }
                  }
                }
              }
            }
          }
        }
      }),
      prisma.returnRequest.count(),
      prisma.returnRequest.count({ where: { status: 'requested' } }),
      prisma.returnRequest.count({ where: { status: 'approved' } }),
      prisma.returnRequest.count({ where: { status: 'picked_up' } }),
      prisma.returnRequest.count({ where: { status: 'refunded' } }),
      prisma.returnRequest.count({ where: { status: 'rejected' } })
    ]);

    const stats = {
      totalReturns: totalCount,
      pendingApproval: requestedCount,
      approvedForPickup: approvedCount,
      pickedUp: pickedUpCount,
      refunded: refundedCount,
      rejected: rejectedCount
    };

    return res.status(200).json({
      success: true,
      count: returnRequests.length,
      stats,
      returnRequests
    });
  } catch (error) {
    console.error('Error fetching return requests:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch return requests',
      error: error.message
    });
  }
};

/**
 * 2. GET SINGLE RETURN REQUEST DETAILS
 */
export const getReturnRequestDetails = async (req, res) => {
  try {
    const { id } = req.params;

    const returnRequest = await prisma.returnRequest.findUnique({
      where: { id },
      include: {
        order: {
          include: {
            user: {
              select: {
                id: true,
                fullName: true,
                email: true,
                phone: true,
                avatarUrl: true
              }
            },
            items: {
              include: {
                product: true
              }
            }
          }
        }
      }
    });

    if (!returnRequest) {
      return res.status(404).json({
        success: false,
        message: 'Return request not found'
      });
    }

    return res.status(200).json({
      success: true,
      returnRequest
    });
  } catch (error) {
    console.error('Error fetching return details:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch return request details',
      error: error.message
    });
  }
};

/**
 * 3. UPDATE RETURN STATUS (Approve, Picked Up, Refund, Reject)
 * - When marked 'refunded': Automatically credits customer's wallet atomically,
 *   records a credit wallet_transaction, updates order status, and notifies customer.
 */
export const updateReturnStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const { status, refundAmount: customRefundAmount, adminNotes } = req.body;

    const validStatuses = ['requested', 'approved', 'picked_up', 'refunded', 'rejected'];

    if (typeof status !== 'string' || !validStatuses.includes(status.toLowerCase())) {
      return res.status(400).json({
        success: false,
        message: `Invalid status. Allowed values: ${validStatuses.join(', ')}`
      });
    }

    const lowerStatus = status.toLowerCase();
    if (lowerStatus === 'refunded' && req.adminPermissions &&
        !req.adminPermissions.includes('ALL') && !req.adminPermissions.includes('finance')) {
      return res.status(403).json({ success: false, message: 'Finance permission is required to issue refunds' });
    }

    // 1. Fetch existing ReturnRequest record
    const existingReturn = await prisma.returnRequest.findUnique({
      where: { id },
      include: {
        order: {
          include: {
            user: true,
            items: {
              include: { product: true }
            }
          }
        }
      }
    });

    if (!existingReturn) {
      return res.status(404).json({
        success: false,
        message: 'Return request not found'
      });
    }

    // Prevent any state mutation or double-refunding on already refunded returns
    if (existingReturn.status === 'refunded') {
      return res.status(400).json({
        success: false,
        message: 'Already refunded returns cannot change status.'
      });
    }

    // 2. Process status update with atomic database transaction
    const result = await prisma.$transaction(async (tx) => {
      const current = await tx.returnRequest.findUnique({
        where: { id },
        include: { order: true },
      });
      if (!current || current.status === 'refunded') {
        throw Object.assign(new Error('Return has already been processed'), { statusCode: 409 });
      }
      let refundAmt = 0;
      if (lowerStatus === 'refunded') {
        const order = current.order;
        if (!current.refundEligible || order?.paymentStatus !== 'PAID') {
          throw Object.assign(new Error('Refund requires an eligible return and confirmed payment'), { statusCode: 409 });
        }
        const address = typeof order.shippingAddress === 'string'
          ? JSON.parse(order.shippingAddress)
          : order.shippingAddress;
        if (address?.wholesaleCost != null) {
          throw Object.assign(new Error('Dropshipper returns require manual settlement reconciliation'), { statusCode: 409 });
        }
        refundAmt = Math.round(Number(order.totalAmount) * 100) / 100;
        const requested = typeof customRefundAmount === 'number' || typeof customRefundAmount === 'string'
          ? Number(customRefundAmount)
          : NaN;
        if (!Number.isFinite(refundAmt) || refundAmt <= 0 ||
            (customRefundAmount !== undefined && requested !== refundAmt)) {
          throw Object.assign(new Error('A full return refund must match the amount paid'), { statusCode: 400 });
        }
      }

      const updatedReturn = await tx.returnRequest.update({
        where: { id, status: current.status },
        data: {
          status: lowerStatus,
          ...(adminNotes !== undefined ? { adminNotes } : {}),
        },
        include: {
          order: {
            include: {
              user: { select: { id: true, fullName: true, email: true, phone: true } },
              items: {
                include: { product: true }
              }
            }
          }
        }
      });

      let reversePickup = null;

      // B. Synchronize Order status based on return state
      if (updatedReturn.orderId) {
        if (lowerStatus === 'refunded') {
          const refundedOrder = await tx.order.updateMany({
            where: { id: updatedReturn.orderId, paymentStatus: 'PAID' },
            data: { orderStatus: 'REFUNDED', paymentStatus: 'REFUNDED' },
          });
          if (refundedOrder.count !== 1) {
            throw Object.assign(new Error('Payment has already been refunded'), { statusCode: 409 });
          }
          await tx.orderItem.updateMany({
            where: { orderId: updatedReturn.orderId },
            data: { itemStatus: 'REFUNDED' },
          });
          await clawbackAffiliateMarginInTx(tx, updatedReturn.orderId);

          const customerId = updatedReturn.order?.userId;

          if (customerId && refundAmt > 0) {
            // Ensure customer wallet exists
            const wallet = await tx.wallet.upsert({
              where: { userId: customerId },
              update: {
                balance: { increment: refundAmt }
              },
              create: {
                userId: customerId,
                balance: refundAmt,
                pending: 0.0
              }
            });

            // Record double-entry credit in transaction ledger
            await tx.walletTransaction.create({
              data: {
                walletId: wallet.id,
                amount: refundAmt,
                type: 'credit',
                description: `Refund credited for Return #${id.slice(0, 8)} (Order #${updatedReturn.orderId.slice(-8)})`,
                orderId: updatedReturn.orderId
              }
            });

            // Send notification to customer
            await tx.notification.create({
              data: {
                userId: customerId,
                title: 'Refund Credited to Wallet! 💰',
                body: `₹${refundAmt.toLocaleString('en-IN')} has been refunded to your wallet for Order #${updatedReturn.orderId.slice(-8)}.`,
                type: 'order',
                data: {
                  returnId: id,
                  orderId: updatedReturn.orderId,
                  amount: refundAmt,
                  notes: adminNotes || 'Return approved and refunded'
                }
              }
            }).catch(() => {});
          }
        } else if (lowerStatus === 'approved' || lowerStatus === 'picked_up') {
          await tx.order.update({
            where: { id: updatedReturn.orderId },
            data: {
              orderStatus: lowerStatus === 'picked_up' ? 'RETURNED' : 'RETURN_REQUESTED'
            }
          });

          if (lowerStatus === 'approved') {
            reversePickup = await createReversePickupForReturn(
              {
                returnRequestId: id,
                warehouseId: req.body?.warehouseId,
                partnerId: req.body?.partnerId,
                scheduledDate: req.body?.scheduledDate,
                pickupSlot: req.body?.pickupSlot,
                riderId: req.body?.riderId,
              },
              tx
            );
          }
        } else if (lowerStatus === 'rejected') {
          // Notify customer of rejection
          const customerId = updatedReturn.order?.userId;
          if (customerId) {
            await tx.notification.create({
              data: {
                userId: customerId,
                title: 'Return Request Update',
                body: `Your return request for Order #${updatedReturn.orderId.slice(-8)} could not be approved.${adminNotes ? ` Reason: ${adminNotes}` : ''}`,
                type: 'order',
                data: { returnId: id, orderId: updatedReturn.orderId }
              }
            }).catch(() => {});
          }
        }
      }

      return { updatedReturn, reversePickup };
    }, { isolationLevel: 'Serializable', maxWait: 10000, timeout: 20000 });

    // Audit log
    await logAdminAction({
      adminEmail: req.user?.email || 'admin@meesho.com',
      adminName: req.user?.fullName || 'Super Admin',
      action: `RETURN_${lowerStatus.toUpperCase()}`,
      targetType: 'RETURN',
      targetId: id,
      details: `Return request #${id.slice(-6)} marked as ${lowerStatus.toUpperCase()} (Order #${existingReturn.orderId?.slice(-6) || 'N/A'})${adminNotes ? ` - Notes: ${adminNotes}` : ''}`
    });

    return res.status(200).json({
      success: true,
      message: lowerStatus === 'refunded'
        ? 'Return request approved and refund amount credited to customer wallet successfully!'
        : `Return request marked as ${lowerStatus}`,
      returnRequest: result.updatedReturn,
      ...(result.reversePickup ? { reversePickup: result.reversePickup } : {}),
    });
  } catch (error) {
    if (['P2034', 'P2025'].includes(error?.code)) {
      return res.status(409).json({ success: false, message: 'Return changed concurrently. Retry the operation.' });
    }
    if (error?.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        message: error.message,
      });
    }
    console.error('Error updating return status:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to update return request',
      error: error.message
    });
  }
};

/**
 * 4. GET ALL SPF (SUPPLIER PROTECTION FUND) CLAIMS FOR ADMIN
 * GET /api/v1/admin-returns/spf-claims
 */
export const getAllSpfClaims = async (req, res) => {
  try {
    const { status, search } = req.query || {};
    const where = {};

    if (status && String(status).toUpperCase() !== 'ALL') {
      where.status = String(status).toUpperCase();
    }

    if (search && String(search).trim()) {
      const q = String(search).trim();
      const matchingProfiles = await prisma.profile.findMany({
        where: {
          OR: [
            { storeName: { contains: q, mode: 'insensitive' } },
            { fullName: { contains: q, mode: 'insensitive' } },
          ],
        },
        select: { id: true },
      });
      const matchingStoreIds = matchingProfiles.map((p) => p.id).filter(Boolean);

      where.OR = [
        { id: { contains: q, mode: 'insensitive' } },
        { orderId: { contains: q, mode: 'insensitive' } },
        { productTitle: { contains: q, mode: 'insensitive' } },
        { claimType: { contains: q, mode: 'insensitive' } },
        ...(matchingStoreIds.length > 0 ? [{ storeId: { in: matchingStoreIds } }] : []),
      ];
    }

    const [rawRows, allStatsRows] = await Promise.all([
      prisma.storeSpfClaim.findMany({
        where,
        orderBy: { createdAt: 'desc' },
      }),
      prisma.storeSpfClaim.findMany({
        select: { status: true, claimAmount: true },
      }),
    ]);

    // Prioritize UNDER_REVIEW claims first, then newest createdAt
    rawRows.sort((a, b) => {
      const aPending = a.status === 'UNDER_REVIEW' ? 0 : 1;
      const bPending = b.status === 'UNDER_REVIEW' ? 0 : 1;
      if (aPending !== bPending) return aPending - bPending;
      return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    });

    const storeIds = [...new Set(rawRows.map((r) => r.storeId).filter(Boolean))];
    const profiles =
      storeIds.length > 0
        ? await prisma.profile.findMany({
            where: { id: { in: storeIds } },
            select: { id: true, storeName: true, fullName: true, email: true, phone: true },
          })
        : [];
    const profileMap = new Map(profiles.map((p) => [p.id, p]));

    const claims = rawRows.map((r) => formatSpfClaimRecord(r, profileMap.get(r.storeId) || {}));
    const summary = summarizeSpfClaims(allStatsRows);

    return res.status(200).json({
      success: true,
      stats: {
        totalClaims: summary.totalClaims,
        underReview: summary.underReview,
        approved: summary.approved,
        rejected: summary.rejected,
        totalApprovedAmount: summary.approvedAmount,
      },
      claims,
    });
  } catch (error) {
    console.error('Error fetching admin SPF claims:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch SPF protection claims',
      error: error.message,
    });
  }
};

class HttpSpfClaimError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.name = 'HttpSpfClaimError';
    this.statusCode = statusCode;
  }
}

/**
 * 5. RESOLVE (APPROVE / REJECT) AN SPF CLAIM WITH WALLET REIMBURSEMENT + UTR
 * PATCH /api/v1/admin-returns/spf-claims/:id
 */
export const resolveSpfClaim = async (req, res) => {
  try {
    const { id } = req.params;
    const { action, approvedAmount, utrNumber, reviewerNotes } = req.body || {};

    const normalizedAction = String(action || '').trim().toUpperCase();
    if (!['APPROVE', 'APPROVED', 'REJECT', 'REJECTED'].includes(normalizedAction)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid action. Use APPROVE or REJECT.',
      });
    }

    const isApprove = normalizedAction.startsWith('APPROV');

    const existing = await prisma.storeSpfClaim.findUnique({
      where: { id },
    });

    if (!existing) {
      return res.status(404).json({ success: false, message: 'SPF claim not found' });
    }

    if (existing.status === 'APPROVED') {
      return res.status(400).json({
        success: false,
        message: 'Approved SPF claims cannot be modified or re-processed.',
      });
    }

    const parsedApproved = parseFloat(approvedAmount);
    const creditAmount =
      approvedAmount !== undefined && Number.isFinite(parsedApproved)
        ? Math.max(0, parsedApproved)
        : Number(existing.claimAmount || 0);

    const cleanUtr = isApprove
      ? utrNumber && utrNumber.trim()
        ? utrNumber.trim().toUpperCase()
        : `SPF-UTR-${Date.now().toString().slice(-8)}`
      : `SPF-REJ-${Date.now().toString().slice(-6)}`;

    const finalStatus = isApprove ? 'APPROVED' : 'REJECTED';
    const finalNotes =
      (reviewerNotes && reviewerNotes.trim()) ||
      (isApprove
        ? `Approved for 100% SPF Protection payout (₹${creditAmount.toLocaleString('en-IN')}).`
        : 'Claim rejected after unboxing evidence review.');

    await prisma.$transaction(async (tx) => {
      const claimGuard = await tx.storeSpfClaim.updateMany({
        where: {
          id: existing.id,
          status: { not: 'APPROVED' },
        },
        data: {
          status: finalStatus,
          claimAmount: creditAmount,
          compensationUtr: cleanUtr,
          reviewerNotes: finalNotes,
        },
      });
      if (!claimGuard || claimGuard.count === 0) {
        throw new HttpSpfClaimError(
          400,
          'Approved SPF claims cannot be modified or re-processed.'
        );
      }

      if (isApprove && existing.storeId && creditAmount > 0) {
        const wallet = await tx.wallet.upsert({
          where: { userId: existing.storeId },
          update: { balance: { increment: creditAmount } },
          create: { userId: existing.storeId, balance: creditAmount, pending: 0.0 },
        });

        await tx.walletTransaction.create({
          data: {
            walletId: wallet.id,
            amount: creditAmount,
            type: 'credit',
            description: `SPF Protection Compensation Credited (UTR: ${cleanUtr}) | Claim #${id.slice(-8).toUpperCase()} | Order #${String(existing.orderId || '').slice(-8).toUpperCase()}`,
            orderId: existing.orderId || null,
          },
        });
      }

      if (existing.storeId) {
        await tx.notification
          .create({
            data: {
              userId: existing.storeId,
              title: isApprove ? '🛡️ SPF Claim Approved & Credited!' : '🛡️ SPF Claim Review Update',
              body: isApprove
                ? `₹${creditAmount.toLocaleString('en-IN')} has been credited to your supplier ledger for "${existing.productTitle || 'Return Item'}" (UTR: ${cleanUtr}).`
                : `Your SPF claim #${id.slice(-8).toUpperCase()} was rejected. Reason: ${finalNotes}`,
              type: 'earning',
              data: {
                claimId: id,
                orderId: existing.orderId,
                status: finalStatus,
                utr: cleanUtr,
                amount: creditAmount,
              },
            },
          })
          .catch(() => {});
      }
    });

    await logAdminAction({
      adminEmail: req.user?.email || 'admin@meesho.com',
      adminName: req.user?.fullName || 'Super Admin',
      action: `SPF_CLAIM_${finalStatus}`,
      targetType: 'SPF_CLAIM',
      targetId: id,
      details: `SPF Claim #${id.slice(-8)} (${existing.claimType}) marked ${finalStatus}. Amount: ₹${creditAmount}, UTR: ${cleanUtr}`,
    });

    return res.status(200).json({
      success: true,
      message: isApprove
        ? `SPF Claim approved! ₹${creditAmount.toLocaleString('en-IN')} credited to supplier wallet (UTR: ${cleanUtr}).`
        : 'SPF Claim rejected and supplier notified.',
      claim: {
        id,
        status: finalStatus,
        claimAmount: creditAmount,
        compensationUtr: cleanUtr,
        reviewerNotes: finalNotes,
      },
    });
  } catch (error) {
    if (error?.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        message: error.message,
      });
    }
    console.error('Error resolving SPF claim:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to resolve SPF protection claim',
      error: error.message,
    });
  }
};
