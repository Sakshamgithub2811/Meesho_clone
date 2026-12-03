import prisma from '../../config/prisma.js';
import { logAdminAction } from '../../utils/auditLogger.js';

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

    if (!status || !validStatuses.includes(status.toLowerCase())) {
      return res.status(400).json({
        success: false,
        message: `Invalid status. Allowed values: ${validStatuses.join(', ')}`
      });
    }

    const lowerStatus = status.toLowerCase();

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

    // Prevent double-refunding
    if (lowerStatus === 'refunded' && existingReturn.status === 'refunded') {
      return res.status(400).json({
        success: false,
        message: 'This return request has already been refunded.'
      });
    }

    // 2. Process status update with atomic database transaction
    const result = await prisma.$transaction(async (tx) => {
      // A. Update ReturnRequest status
      const updatedReturn = await tx.returnRequest.update({
        where: { id },
        data: {
          status: lowerStatus
        },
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

      // B. Synchronize Order status based on return state
      if (updatedReturn.orderId) {
        if (lowerStatus === 'refunded') {
          await tx.order.update({
            where: { id: updatedReturn.orderId },
            data: {
              orderStatus: 'REFUNDED',
              paymentStatus: 'REFUNDED'
            }
          });

          // C. Compute refund amount (custom or entire order amount)
          const refundAmt = customRefundAmount !== undefined && !isNaN(parseFloat(customRefundAmount))
            ? parseFloat(customRefundAmount)
            : (updatedReturn.order?.totalAmount || 0);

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

      return updatedReturn;
    });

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
      returnRequest: result
    });
  } catch (error) {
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
    const { status, search } = req.query;

    const params = [];
    const conditions = [];

    if (status && status.toUpperCase() !== 'ALL') {
      params.push(status.toUpperCase());
      conditions.push(`c.status = $${params.length}`);
    }

    if (search && search.trim()) {
      params.push(`%${search.trim()}%`);
      const idx = `$${params.length}`;
      conditions.push(`(
        c.id ILIKE ${idx}
        OR c.order_id ILIKE ${idx}
        OR c.product_title ILIKE ${idx}
        OR c.claim_type ILIKE ${idx}
        OR COALESCE(p.store_name, '') ILIKE ${idx}
        OR COALESCE(p.full_name, '') ILIKE ${idx}
      )`);
    }

    const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const rows = await prisma.$queryRawUnsafe(`
      SELECT
        c.id,
        c.store_id AS "storeId",
        c.order_id AS "orderId",
        c.return_request_id AS "returnRequestId",
        c.product_title AS "productTitle",
        c.product_image AS "productImage",
        c.claim_type AS "claimType",
        c.claim_amount AS "claimAmount",
        c.description,
        c.unboxing_proof_urls AS "proofUrls",
        c.status,
        c.compensation_utr AS "compensationUtr",
        c.reviewer_notes AS "reviewerNotes",
        c.created_at AS "createdAt",
        c.updated_at AS "updatedAt",
        COALESCE(p.store_name, p.full_name, 'Supplier Store') AS "storeName",
        p.email AS "storeEmail",
        p.phone AS "storePhone"
      FROM store_spf_claims c
      LEFT JOIN profiles p ON p.id = c.store_id
      ${whereSql}
      ORDER BY
        CASE WHEN c.status = 'UNDER_REVIEW' THEN 0 ELSE 1 END,
        c.created_at DESC
    `, ...params);

    const allStatsRows = await prisma.$queryRawUnsafe(`
      SELECT
        COUNT(*)::int AS total,
        COUNT(*) FILTER (WHERE status = 'UNDER_REVIEW')::int AS "underReview",
        COUNT(*) FILTER (WHERE status = 'APPROVED')::int AS approved,
        COUNT(*) FILTER (WHERE status = 'REJECTED')::int AS rejected,
        COALESCE(SUM(claim_amount) FILTER (WHERE status = 'APPROVED'), 0)::float AS "totalApprovedAmount"
      FROM store_spf_claims
    `);

    const claims = rows.map((r) => {
      let urls = r.proofUrls;
      if (typeof urls === 'string') {
        try { urls = JSON.parse(urls); } catch (_) { urls = []; }
      }
      return {
        ...r,
        claimAmount: Number(r.claimAmount || 0),
        proofUrls: Array.isArray(urls) ? urls : [],
      };
    });

    const s = allStatsRows?.[0] || {};
    return res.status(200).json({
      success: true,
      stats: {
        totalClaims: Number(s.total || 0),
        underReview: Number(s.underReview || 0),
        approved: Number(s.approved || 0),
        rejected: Number(s.rejected || 0),
        totalApprovedAmount: Number(s.totalApprovedAmount || 0),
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

/**
 * 5. RESOLVE (APPROVE / REJECT) AN SPF CLAIM WITH WALLET REIMBURSEMENT + UTR
 * PATCH /api/v1/admin-returns/spf-claims/:id
 */
export const resolveSpfClaim = async (req, res) => {
  try {
    const { id } = req.params;
    const { action, approvedAmount, utrNumber, reviewerNotes } = req.body;

    const normalizedAction = String(action || '').trim().toUpperCase();
    if (!['APPROVE', 'APPROVED', 'REJECT', 'REJECTED'].includes(normalizedAction)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid action. Use APPROVE or REJECT.',
      });
    }

    const isApprove = normalizedAction.startsWith('APPROV');

    const existingRows = await prisma.$queryRawUnsafe(`
      SELECT
        id, store_id AS "storeId", order_id AS "orderId",
        claim_type AS "claimType", claim_amount AS "claimAmount",
        status, product_title AS "productTitle"
      FROM store_spf_claims
      WHERE id = $1
      LIMIT 1
    `, id);

    if (!existingRows || existingRows.length === 0) {
      return res.status(404).json({ success: false, message: 'SPF claim not found' });
    }

    const existing = existingRows[0];
    if (existing.status === 'APPROVED' && isApprove) {
      return res.status(400).json({
        success: false,
        message: 'This SPF claim has already been approved and reimbursed.',
      });
    }

    const creditAmount = approvedAmount !== undefined && !isNaN(parseFloat(approvedAmount))
      ? Math.max(0, parseFloat(approvedAmount))
      : Number(existing.claimAmount || 0);

    const cleanUtr = isApprove
      ? (utrNumber && utrNumber.trim()
          ? utrNumber.trim().toUpperCase()
          : `SPF-UTR-${Date.now().toString().slice(-8)}`)
      : `SPF-REJ-${Date.now().toString().slice(-6)}`;

    const finalStatus = isApprove ? 'APPROVED' : 'REJECTED';
    const finalNotes = (reviewerNotes && reviewerNotes.trim())
      || (isApprove
        ? `Approved for 100% SPF Protection payout (₹${creditAmount.toLocaleString('en-IN')}).`
        : 'Claim rejected after unboxing evidence review.');

    await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`
        UPDATE store_spf_claims
        SET status = $1,
            claim_amount = $2,
            compensation_utr = $3,
            reviewer_notes = $4,
            updated_at = NOW()
        WHERE id = $5
      `, finalStatus, creditAmount, cleanUtr, finalNotes, id);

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
        await tx.notification.create({
          data: {
            userId: existing.storeId,
            title: isApprove ? '🛡️ SPF Claim Approved & Credited!' : '🛡️ SPF Claim Review Update',
            body: isApprove
              ? `₹${creditAmount.toLocaleString('en-IN')} has been credited to your supplier ledger for "${existing.productTitle || 'Return Item'}" (UTR: ${cleanUtr}).`
              : `Your SPF claim #${id.slice(-8).toUpperCase()} was rejected. Reason: ${finalNotes}`,
            type: 'earning',
            data: { claimId: id, orderId: existing.orderId, status: finalStatus, utr: cleanUtr, amount: creditAmount },
          },
        }).catch(() => {});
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
    console.error('Error resolving SPF claim:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to resolve SPF protection claim',
      error: error.message,
    });
  }
};
