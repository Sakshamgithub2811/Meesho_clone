const supplierRequest = /^Payout Request to .+ \| Status: PENDING(?: \||$)/i;
const walletRequest = /^Withdrawal Request: PENDING(?: \||$)/i;
const paidRequest = /^(?:Withdrawal PAID|Payout PAID|Instant Bank Payout to )/i;
const rejectedRequest = /^Withdrawal REJECTED:/i;

export function describeWithdrawal(transaction) {
  if (!transaction || transaction.type !== 'debit' || transaction.orderId) return null;
  const description = transaction.description || '';
  const isSupplierRequest = supplierRequest.test(description);
  let status = transaction.withdrawalStatus;
  if (!status) {
    if (isSupplierRequest || walletRequest.test(description)) status = 'PENDING';
    else if (paidRequest.test(description)) status = 'PAID';
    else if (rejectedRequest.test(description)) status = 'REJECTED';
    else return null;
  }

  const reference = description.match(/UTR[:\s]+([A-Za-z0-9_-]+)/i)?.[1];
  const destination = description.match(/(?:Request to |Dest:\s*)([^|]+)/i)?.[1]?.trim();
  return {
    status,
    fromBalance: transaction.withdrawalFromBalance ?? !isSupplierRequest,
    utr: status === 'PAID' ? transaction.withdrawalReference || reference || null : null,
    destination: destination || 'Bank Account',
  };
}

export class WithdrawalTransitionError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.statusCode = statusCode;
  }
}

export async function finalizeWithdrawal(client, id, { status, reference, notes }) {
  return client.$transaction(async (tx) => {
    const transaction = await tx.walletTransaction.findUnique({
      where: { id },
      include: { wallet: { include: { user: { select: { fullName: true } } } } },
    });
    const withdrawal = describeWithdrawal(transaction);
    if (!withdrawal) throw new WithdrawalTransitionError(404, 'Withdrawal transaction not found');
    if (withdrawal.status !== 'PENDING') {
      throw new WithdrawalTransitionError(409, `Withdrawal is already ${withdrawal.status.toLowerCase()}`);
    }

    const approved = status === 'PAID';
    const description = approved
      ? `Withdrawal PAID (UTR: ${reference}) | Dest: ${withdrawal.destination} | Ref: ${notes || 'Disbursed'}`
      : `Withdrawal REJECTED: ${notes} | Original: ${transaction.description || ''}`;
    const claimed = await tx.walletTransaction.updateMany({
      where: transaction.withdrawalStatus
        ? { id, withdrawalStatus: 'PENDING' }
        : { id, withdrawalStatus: null, description: transaction.description },
      data: {
        withdrawalStatus: status,
        withdrawalFromBalance: withdrawal.fromBalance,
        withdrawalReference: approved ? reference : null,
        description,
      },
    });
    if (claimed.count !== 1) throw new WithdrawalTransitionError(409, 'Withdrawal has already been processed');

    const { amount, walletId } = transaction;
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new WithdrawalTransitionError(409, 'Withdrawal amount requires reconciliation');
    }
    const restoreBalance = !approved && withdrawal.fromBalance;
    const released = await tx.wallet.updateMany({
      where: { id: walletId, pending: { gte: amount } },
      data: { pending: { decrement: amount }, ...(restoreBalance && { balance: { increment: amount } }) },
    });
    if (released.count !== 1) {
      throw new WithdrawalTransitionError(409, 'Withdrawal balance reservation requires reconciliation');
    }

    const updatedTx = await tx.walletTransaction.findUnique({ where: { id } });
    const reversalTx = approved ? null : await tx.walletTransaction.create({
      data: {
        walletId,
        amount,
        type: 'reversed',
        description: `Refund for Rejected Withdrawal: ${notes} (Ref: ${id.slice(0, 8)})`,
      },
    });
    return { transaction, updatedTx, reversalTx, restoreBalance };
  });
}
