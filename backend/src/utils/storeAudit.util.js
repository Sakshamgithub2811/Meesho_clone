import prisma from '../config/prisma.js';

/**
 * Log a Store Staff Action to PostgreSQL (`store_audit_logs`) via Prisma.
 * Non-throwing so audit log failures never disrupt primary store operations.
 */
export async function logStoreStaffAction(
  {
    storeId,
    staffId = null,
    staffName = 'Staff Member',
    staffRole = 'STAFF',
    action = 'ACTION',
    resourceType = 'GENERAL',
    resourceId = null,
    description = '',
    metadata = {},
  } = {},
  prismaClient = prisma
) {
  if (!storeId) return null;
  try {
    if (!prismaClient?.storeAuditLog?.create) return null;
    const record = await prismaClient.storeAuditLog.create({
      data: {
        storeId,
        staffId: staffId || null,
        staffName: staffName || 'Staff Member',
        staffRole: staffRole || 'STAFF',
        action: action || 'ACTION',
        resourceType: resourceType || 'GENERAL',
        resourceId: resourceId || null,
        description: description || '',
        metadata: metadata && typeof metadata === 'object' ? metadata : {},
      },
    });
    return record;
  } catch (err) {
    console.warn('Failed to record staff audit log:', err.message);
    return null;
  }
}

/**
 * Retrieve recent staff activity audit logs for a store via Prisma.
 */
export async function getStoreAuditLogs(storeId, limit = 50, prismaClient = prisma) {
  if (!storeId) return [];
  try {
    if (!prismaClient?.storeAuditLog?.findMany) return [];
    const parsedLimit = Number(limit);
    const take =
      Number.isFinite(parsedLimit) && parsedLimit > 0 ? Math.min(Math.floor(parsedLimit), 200) : 50;
    return await prismaClient.storeAuditLog.findMany({
      where: { storeId },
      orderBy: { createdAt: 'desc' },
      take,
    });
  } catch (err) {
    console.warn('Failed to fetch store audit logs:', err.message);
    return [];
  }
}

/**
 * Normalize a Prisma StoreSpfClaim row into the API response shape shared by Supplier & Admin.
 */
export function formatSpfClaimRecord(row, storeProfile = null) {
  let urls = row?.unboxingProofUrls ?? row?.proofUrls;
  if (typeof urls === 'string') {
    try {
      urls = JSON.parse(urls);
    } catch {
      urls = [];
    }
  }

  const base = {
    id: row.id,
    storeId: row.storeId,
    orderId: row.orderId,
    returnRequestId: row.returnRequestId ?? null,
    productTitle: row.productTitle || 'Returned Item',
    productImage: row.productImage ?? null,
    claimType: row.claimType || 'WRONG_ITEM',
    claimAmount: Number(row.claimAmount || 0),
    description: row.description || '',
    proofUrls: Array.isArray(urls) ? urls : [],
    status: row.status || 'UNDER_REVIEW',
    compensationUtr: row.compensationUtr ?? null,
    reviewerNotes: row.reviewerNotes ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };

  if (storeProfile !== null && storeProfile !== undefined) {
    base.storeName = storeProfile.storeName || storeProfile.fullName || 'Supplier Store';
    base.storeEmail = storeProfile.email ?? null;
    base.storePhone = storeProfile.phone ?? null;
  }

  return base;
}

/**
 * Compute aggregate SPF Claim KPI counts & approved payout total.
 */
export function summarizeSpfClaims(rows = []) {
  let underReview = 0;
  let approved = 0;
  let rejected = 0;
  let approvedAmount = 0;

  for (const r of rows) {
    const status = String(r.status || '').toUpperCase();
    if (status === 'UNDER_REVIEW') underReview += 1;
    else if (status === 'APPROVED') {
      approved += 1;
      approvedAmount += Number(r.claimAmount || 0);
    } else if (status === 'REJECTED') rejected += 1;
  }

  return {
    totalClaims: rows.length,
    underReview,
    approved,
    rejected,
    approvedAmount,
  };
}
