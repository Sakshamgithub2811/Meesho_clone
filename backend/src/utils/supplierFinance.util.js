import { getPlatformSettingsConfig } from './configStore.util.js';

export const STATUTORY_TDS_RATE_PERCENT = 1; // 1% TDS u/s 194O
export const STATUTORY_TDS_RATE_DECIMAL = 0.01;
export const SETTLED_ITEM_STATUSES = new Set(['DELIVERED', 'COMPLETED']);
export const ESCROW_ITEM_STATUSES = new Set(['SHIPPED', 'CONFIRMED', 'OUT_FOR_DELIVERY', 'ORDERED']);
export const TERMINAL_ORDER_STATUSES = new Set(['CANCELLED', 'RETURNED', 'REFUNDED']);
export const PROGRESSED_PARENT_STATUSES = new Set([
  'CONFIRMED',
  'SHIPPED',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
  'COMPLETED',
]);

/**
 * Resolve the effective lifecycle status of an OrderItem taking parent Order state
 * into account so terminal or progressed parent statuses are never shadowed by default
 * `itemStatus === 'ORDERED'` (or stale item status on cancelled/returned/refunded orders).
 * Returns `null` when the item or its parent order is deleted/invalid.
 *
 * @param {object|null|undefined} item
 * @returns {string|null}
 */
export function resolveEffectiveOrderItemStatus(item) {
  if (!item || item.order?.isDeleted === true) return null;

  const parentStatus = String(item.order?.orderStatus || '').trim().toUpperCase();
  const itemStatus = String(item.itemStatus || '').trim().toUpperCase();

  if (TERMINAL_ORDER_STATUSES.has(parentStatus)) {
    return parentStatus;
  }

  if ((!itemStatus || itemStatus === 'ORDERED') && PROGRESSED_PARENT_STATUSES.has(parentStatus)) {
    return parentStatus;
  }

  return itemStatus || parentStatus;
}

/**
 * Round a currency figure to 2 decimal places (paise precision).
 * @param {number|string|null|undefined} value
 * @returns {number}
 */
export function roundPaise(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.round(num * 100) / 100;
}

export function resolveSupplierUnitCost(item) {
  if (Number.isFinite(item.supplierCostSnapshot) && item.supplierCostSnapshot >= 0) {
    return item.supplierCostSnapshot;
  }

  let address = item.order?.shippingAddress;
  if (typeof address === 'string') {
    try {
      address = JSON.parse(address);
    } catch {
      return null;
    }
  }
  // Historical order metadata identifies orders that need an approved cost backfill.
  if (address?.wholesaleCost != null || address?.dropshipperMargin != null ||
      Number(address?.resellerMargin || address?.marginAmount) > 0) return null;
  return Number.isFinite(item.price) && item.price >= 0 ? item.price : null;
}

/**
 * Resolve the active platform commission rate percentage (default 0%).
 * Safely returns 0 when platformSettingsConfig delegate is unavailable in minimal test mocks.
 * @param {object} client
 * @param {number} [fallback=0]
 * @returns {Promise<number>}
 */
export async function resolveActiveCommissionRate(client, fallback = 0) {
  try {
    if (client?.platformSettingsConfig?.findUnique) {
      const settings = await getPlatformSettingsConfig(client);
      const parsed = Number(settings?.commissionRate);
      if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 100) {
        return parsed;
      }
    }
  } catch {
    // Fall back safely if settings table is not mocked or unavailable
  }
  return fallback;
}

/**
 * Pure supplier settlement, escrow, 0%-default commission, and 1% TDS u/s 194O calculation
 * shared by Supplier settlements/payouts and Admin Finance reconciliation.
 *
 * @param {{
 *   orderItems?: Array<object>,
 *   wallet?: object|null,
 *   transactions?: Array<object>|null,
 *   commissionRate?: number
 * }} params
 */
export function computeSupplierFinancialsFromData({
  orderItems = [],
  wallet = null,
  transactions = null,
  commissionRate = 0,
} = {}) {
  const parsedRate = Number(commissionRate);
  const activeCommissionRate =
    Number.isFinite(parsedRate) && parsedRate >= 0 && parsedRate <= 100 ? parsedRate : 0;

  let grossRevenue = 0;
  let settledAmount = 0;
  let escrowBalance = 0;
  let tdsWithheld = 0;
  let commissionDeducted = 0;
  let unreconciledItemCount = 0;

  for (const item of orderItems) {
    const itemStatus = resolveEffectiveOrderItemStatus(item);
    if (!itemStatus) continue;

    const isSettled = SETTLED_ITEM_STATUSES.has(itemStatus);
    const isEscrow = ESCROW_ITEM_STATUSES.has(itemStatus);
    if (!isSettled && !isEscrow) continue;

    const supplierUnitCost = resolveSupplierUnitCost(item);
    if (supplierUnitCost === null) {
      unreconciledItemCount += 1;
      continue;
    }
    const itemTotal = roundPaise(supplierUnitCost * (Number(item.quantity) || 1));
    grossRevenue = roundPaise(grossRevenue + itemTotal);

    const commission = roundPaise(itemTotal * (activeCommissionRate / 100));
    const tds = roundPaise(itemTotal * STATUTORY_TDS_RATE_DECIMAL);
    const net = roundPaise(itemTotal - commission - tds);

    if (isSettled) {
      settledAmount = roundPaise(settledAmount + net);
      tdsWithheld = roundPaise(tdsWithheld + tds);
      commissionDeducted = roundPaise(commissionDeducted + commission);
    } else if (isEscrow) {
      escrowBalance = roundPaise(escrowBalance + net);
    }
  }

  const txns = Array.isArray(transactions) ? transactions : wallet?.transactions || [];
  const spfCredits = txns.filter(
    (t) => t.type === 'credit' && (t.description || '').toLowerCase().includes('spf')
  );
  const totalSpfCredited = roundPaise(
    spfCredits.reduce((acc, t) => acc + (Number(t.amount) || 0), 0)
  );

  const withdrawalTxns = txns.filter((t) => t.type === 'debit');
  const rawWithdrawn = roundPaise(
    withdrawalTxns.reduce((acc, t) => acc + (Number(t.amount) || 0), 0)
  );
  const rejectedDebitTotal = roundPaise(
    withdrawalTxns
      .filter((t) => (t.description || '').toLowerCase().includes('rejected'))
      .reduce((acc, t) => acc + (Number(t.amount) || 0), 0)
  );
  const reversedTotal = roundPaise(
    txns
      .filter((t) => t.type === 'reversed')
      .reduce((acc, t) => acc + (Number(t.amount) || 0), 0)
  );
  const totalWithdrawn = Math.max(
    0,
    roundPaise(rawWithdrawn - Math.max(rejectedDebitTotal, reversedTotal))
  );

  const availableWithdrawable = Math.max(
    0,
    roundPaise(settledAmount + totalSpfCredited - totalWithdrawn)
  );
  const totalDeductions = roundPaise(commissionDeducted + tdsWithheld);

  return {
    orderItems,
    wallet,
    activeCommissionRate,
    commissionRate: `${activeCommissionRate}%`,
    tdsRate: `${STATUTORY_TDS_RATE_PERCENT}%`,
    grossRevenue,
    unreconciledItemCount,
    settledAmount,
    escrowBalance,
    tdsWithheld,
    commissionDeducted,
    totalDeductions,
    spfCredits,
    totalSpfCredited,
    withdrawalTxns,
    totalWithdrawn,
    availableWithdrawable,
  };
}

/**
 * Shared authoritative supplier settlement & withdrawable balance calculator.
 * Excludes un-delivered escrowBalance strictly from withdrawable funds:
 * availableWithdrawable = max(0, settledAmount + totalSpfCredited - totalWithdrawn)
 */
export async function computeSupplierFinancials(
  client,
  supplierId,
  { includeOrderProduct = false, commissionRate } = {}
) {
  const activeCommissionRate =
    commissionRate !== undefined
      ? Number(commissionRate)
      : await resolveActiveCommissionRate(client, 0);

  const orderItems = await client.orderItem.findMany({
    where: {
      product: { supplierId },
    },
    include: {
      order: true,
      ...(includeOrderProduct ? { product: true } : {}),
    },
    ...(includeOrderProduct ? { orderBy: { order: { createdAt: 'desc' } } } : {}),
  });

  let wallet = await client.wallet.findUnique({
    where: { userId: supplierId },
    include: {
      transactions: {
        orderBy: { createdAt: 'desc' },
      },
    },
  });

  if (!wallet) {
    wallet = await client.wallet.create({
      data: { userId: supplierId, balance: 0, pending: 0 },
      include: { transactions: true },
    });
  }

  return computeSupplierFinancialsFromData({
    orderItems,
    wallet,
    commissionRate: activeCommissionRate,
  });
}

/**
 * Aggregate per-supplier financials across the entire platform using the exact same
 * per-supplier rules as computeSupplierFinancials, guaranteeing 1:1 paise reconciliation
 * between Admin Finance and Supplier Settlements.
 *
 * @param {{
 *   orderItems?: Array<object>,
 *   wallets?: Array<object>,
 *   walletTransactions?: Array<object>,
 *   commissionRate?: number
 * }} params
 */
export function summarizeAllSuppliersFinancials({
  orderItems = [],
  wallets = [],
  walletTransactions = [],
  commissionRate = 0,
} = {}) {
  const itemsBySupplier = new Map();
  for (const item of orderItems) {
    if (!item || item.order?.isDeleted === true) continue;
    const supplierId = item.product?.supplierId;
    if (!supplierId) continue;
    if (!itemsBySupplier.has(supplierId)) {
      itemsBySupplier.set(supplierId, []);
    }
    itemsBySupplier.get(supplierId).push(item);
  }

  const txnsByWalletId = new Map();
  for (const txn of walletTransactions) {
    if (!txn?.walletId) continue;
    if (!txnsByWalletId.has(txn.walletId)) {
      txnsByWalletId.set(txn.walletId, []);
    }
    txnsByWalletId.get(txn.walletId).push(txn);
  }

  const walletByUserId = new Map();
  const supplierIds = new Set(itemsBySupplier.keys());
  for (const wallet of wallets) {
    if (!wallet?.userId) continue;
    walletByUserId.set(wallet.userId, wallet);
    if (String(wallet.user?.role || '').toUpperCase() === 'SUPPLIER') {
      supplierIds.add(wallet.userId);
    }
  }

  let tdsWithheld = 0;
  let supplierEscrowHeld = 0;
  let supplierSettledNetPayable = 0;
  let supplierCommissionDeducted = 0;
  let supplierGrossRevenue = 0;
  let supplierSettledAmount = 0;
  let supplierSpfCredited = 0;
  let supplierWithdrawn = 0;

  for (const supplierId of supplierIds) {
    const wallet = walletByUserId.get(supplierId) || null;
    const txns = wallet
      ? txnsByWalletId.get(wallet.id) || wallet.transactions || []
      : [];

    const fin = computeSupplierFinancialsFromData({
      orderItems: itemsBySupplier.get(supplierId) || [],
      wallet,
      transactions: txns,
      commissionRate,
    });

    tdsWithheld = roundPaise(tdsWithheld + fin.tdsWithheld);
    supplierEscrowHeld = roundPaise(supplierEscrowHeld + fin.escrowBalance);
    supplierSettledNetPayable = roundPaise(
      supplierSettledNetPayable + fin.availableWithdrawable
    );
    supplierCommissionDeducted = roundPaise(
      supplierCommissionDeducted + fin.commissionDeducted
    );
    supplierGrossRevenue = roundPaise(supplierGrossRevenue + fin.grossRevenue);
    supplierSettledAmount = roundPaise(supplierSettledAmount + fin.settledAmount);
    supplierSpfCredited = roundPaise(supplierSpfCredited + fin.totalSpfCredited);
    supplierWithdrawn = roundPaise(supplierWithdrawn + fin.totalWithdrawn);
  }

  return {
    tdsWithheld,
    supplierEscrowHeld,
    supplierSettledNetPayable,
    supplierCommissionDeducted,
    supplierGrossRevenue,
    supplierSettledAmount,
    supplierSpfCredited,
    supplierWithdrawn,
  };
}
