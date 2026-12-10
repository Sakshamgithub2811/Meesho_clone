/**
 * Shared transactional helpers for affiliate margin settlement, cancellation/return clawbacks,
 * and Refer & Earn first-delivered-order bonuses.
 */

const AFFILIATE_MARGIN_DESC_REGEX = /affiliate.*margin|custom margin|reseller.*margin/i;

export async function ensureWalletInTx(tx, userId) {
  let wallet = await tx.wallet.findUnique({ where: { userId } });
  if (!wallet) {
    wallet = await tx.wallet.create({
      data: { userId, balance: 0, pending: 0 },
    });
  }
  return wallet;
}

export async function findAffiliateByReferralCode(client, referralCode, excludeUserId) {
  const cleanRef = typeof referralCode === 'string' ? referralCode.trim().toUpperCase() : '';
  if (!cleanRef) return null;
  const cleanSuffix = cleanRef.replace(/^(MSHOPPY|AFF-)/, '');
  const profile = await client.profile.findFirst({
    where: {
      OR: [
        { storeName: cleanRef },
        { id: cleanRef },
        ...(cleanSuffix.length >= 3 ? [{ email: { startsWith: cleanSuffix.toLowerCase() } }] : []),
        ...(cleanSuffix.length >= 4 ? [{ phone: { endsWith: cleanSuffix } }] : []),
      ],
    },
    include: { wallet: true },
  });
  if (!profile || (excludeUserId && profile.id === excludeUserId)) return null;
  return profile;
}

/**
 * Idempotently credit custom reseller/affiliate margin for a settled or prepaid order.
 */
export async function creditAffiliateMarginIdempotent(tx, { orderId, affiliateId, amount }) {
  const creditAmount = Math.round(Number(amount || 0) * 100) / 100;
  if (!orderId || !affiliateId || !(creditAmount > 0)) {
    return { credited: false };
  }

  const wallet = await ensureWalletInTx(tx, affiliateId);
  const existingTxns = await tx.walletTransaction.findMany({
    where: { walletId: wallet.id, orderId },
  });

  const alreadyCredited = existingTxns.some(
    (t) => t.type === 'credit' && AFFILIATE_MARGIN_DESC_REGEX.test(t.description || '')
  );
  const alreadyClawedBack = existingTxns.some(
    (t) => t.type === 'debit' && /clawback|reversal/i.test(t.description || '')
  );
  if (alreadyCredited || alreadyClawedBack) {
    return { credited: false };
  }

  await tx.wallet.update({
    where: { id: wallet.id },
    data: { balance: { increment: creditAmount } },
  });

  const txn = await tx.walletTransaction.create({
    data: {
      walletId: wallet.id,
      amount: creditAmount,
      type: 'credit',
      description: `Affiliate Custom Margin for Order #${orderId.slice(-6).toUpperCase()}`,
      orderId,
    },
  });

  return { credited: true, walletId: wallet.id, amount: creditAmount, transaction: txn };
}

/**
 * Atomically claw back any previously credited affiliate margin for a cancelled, returned, or refunded order.
 */
export async function clawbackAffiliateMarginInTx(tx, orderId) {
  if (!orderId || typeof tx?.walletTransaction?.findMany !== 'function') return;
  const txnsForOrder = await tx.walletTransaction.findMany({
    where: { orderId },
  });

  const creditedByWallet = new Map();
  const clawedByWallet = new Map();

  for (const t of txnsForOrder) {
    if (t.type === 'credit' && AFFILIATE_MARGIN_DESC_REGEX.test(t.description || '')) {
      creditedByWallet.set(t.walletId, (creditedByWallet.get(t.walletId) || 0) + Number(t.amount || 0));
    } else if (t.type === 'debit' && /clawback|reversal/i.test(t.description || '')) {
      clawedByWallet.set(t.walletId, (clawedByWallet.get(t.walletId) || 0) + Number(t.amount || 0));
    }
  }

  for (const [walletId, creditedTotal] of creditedByWallet.entries()) {
    const alreadyClawed = clawedByWallet.get(walletId) || 0;
    const clawbackNeeded = Math.max(0, Math.round((creditedTotal - alreadyClawed) * 100) / 100);
    if (clawbackNeeded <= 0) continue;

    const affWallet = await tx.wallet.findUnique({ where: { id: walletId } });
    if (!affWallet) continue;

    let deductAmount = Math.min(Math.max(0, Number(affWallet.balance || 0)), clawbackNeeded);
    if (deductAmount > 0) {
      if (typeof tx.wallet?.updateMany === 'function') {
        const res = await tx.wallet.updateMany({
          where: { id: walletId, balance: { gte: deductAmount } },
          data: { balance: { decrement: deductAmount } },
        });
        if (!res || res.count === 0) {
          const latest = await tx.wallet.findUnique({ where: { id: walletId } });
          deductAmount = Math.min(Math.max(0, Number(latest?.balance || 0)), clawbackNeeded);
          if (deductAmount > 0) {
            await tx.wallet.update({
              where: { id: walletId },
              data: { balance: { decrement: deductAmount } },
            });
          }
        }
      } else {
        await tx.wallet.update({
          where: { id: walletId },
          data: { balance: { decrement: deductAmount } },
        });
      }
    }

    await tx.walletTransaction.create({
      data: {
        walletId,
        amount: clawbackNeeded,
        type: 'debit',
        description: `Affiliate Margin Clawback for Cancelled Order #${orderId.slice(-6).toUpperCase()}`,
        orderId,
      },
    });
  }
}

/**
 * Resolve affiliate attribution from shippingAddress or Referral table and settle margin idempotently.
 */
export async function resolveOrderAffiliateSettlement(tx, orderOrId) {
  if (!orderOrId || typeof tx?.walletTransaction?.findMany !== 'function') return;
  let order = orderOrId;
  if (typeof orderOrId === 'string') {
    if (typeof tx?.order?.findUnique !== 'function') return;
    order = await tx.order.findUnique({
      where: { id: orderOrId },
      include: { items: { include: { product: true } } },
    });
  }
  if (!order || ['CANCELLED', 'RETURNED', 'REFUNDED'].includes(order.orderStatus)) return;
  const addr = order.shippingAddress && typeof order.shippingAddress === 'object' ? order.shippingAddress : {};
  if (addr.wholesaleCost != null) return;
  const itemMargin = (order.items || []).reduce((acc, item) => {
    if (Number.isFinite(item.marginAmountSnapshot)) {
      return acc + item.marginAmountSnapshot * Number(item.quantity || 1);
    }
    const basePrice = Number(item.product?.price || 0);
    const difference = basePrice > 0 ? Math.max(0, Number(item.price || 0) - basePrice) : 0;
    return acc + difference * Number(item.quantity || 1);
  }, 0);
  const savedMargin = Number(addr.resellerMargin ?? addr.marginAmount ?? 0);
  const commissionAmount = Math.round(Math.max(0, Number.isFinite(savedMargin) ? savedMargin : 0, itemMargin));
  if (commissionAmount <= 0) return;

  let affiliateId = null;
  if (addr.affiliateId && addr.affiliateId !== order.userId && typeof tx?.profile?.findUnique === 'function') {
    const p = await tx.profile.findUnique({ where: { id: addr.affiliateId } });
    if (p) affiliateId = p.id;
  }
  if (!affiliateId && addr.referralCode && typeof tx?.profile?.findFirst === 'function') {
    const p = await findAffiliateByReferralCode(tx, addr.referralCode, order.userId);
    if (p) affiliateId = p.id;
  }
  if (!affiliateId && itemMargin > 0 && typeof tx?.referral?.findFirst === 'function') {
    const ref = await tx.referral.findFirst({ where: { referredId: order.userId } });
    if (ref && ref.referrerId !== order.userId) affiliateId = ref.referrerId;
  }

  if (affiliateId) {
    await creditAffiliateMarginIdempotent(tx, {
      orderId: order.id,
      affiliateId,
      amount: commissionAmount,
    });
  }
}

/**
 * Award the ₹123 Refer & Earn bonus once per (referrer, referredUser) pair upon first delivered order.
 */
export async function awardReferralBonusOnDeliveryInTx(tx, orderOrId) {
  if (!orderOrId || typeof tx?.referral?.findFirst !== 'function' || typeof tx?.walletTransaction?.findMany !== 'function') {
    return;
  }
  let order = orderOrId;
  if (typeof orderOrId === 'string') {
    if (typeof tx?.order?.findUnique !== 'function') return;
    order = await tx.order.findUnique({ where: { id: orderOrId } });
  }
  if (!order?.userId) return;

  const referral = await tx.referral.findFirst({
    where: { referredId: order.userId },
    include: { referrer: { include: { wallet: true } } },
  });
  if (!referral || referral.isRedeemed) return;

  const referrerWallet = referral.referrer?.wallet || (await ensureWalletInTx(tx, referral.referrerId));
  const friendDeliveredOrders = await tx.order.findMany({
    where: { userId: referral.referredId, orderStatus: 'DELIVERED' },
    select: { id: true },
  });
  const friendDeliveredIds = new Set(friendDeliveredOrders.map((o) => o.id));

  const walletCredits = await tx.walletTransaction.findMany({
    where: { walletId: referrerWallet.id, type: 'credit' },
  });
  const alreadyCreditedForFriend = walletCredits.some((t) => {
    const desc = t.description || '';
    if (!desc.includes('Refer & Earn')) return false;
    return (
      desc.includes(`Referral #${referral.id}`) ||
      desc.includes(`Friend #${referral.referredId}`) ||
      (t.orderId && friendDeliveredIds.has(t.orderId))
    );
  });
  if (alreadyCreditedForFriend) return;

  if (typeof tx.referral?.updateMany === 'function') {
    const claim = await tx.referral.updateMany({
      where: { id: referral.id, isRedeemed: false },
      data: { isRedeemed: true, rewardAmount: (referral.rewardAmount || 0) + 123 },
    });
    if (!claim || claim.count === 0) return;
  } else {
    await tx.referral.update({
      where: { id: referral.id },
      data: { isRedeemed: true, rewardAmount: (referral.rewardAmount || 0) + 123 },
    });
  }

  await tx.wallet.update({
    where: { id: referrerWallet.id },
    data: { balance: { increment: 123 } },
  });

  await tx.walletTransaction.create({
    data: {
      walletId: referrerWallet.id,
      amount: 123,
      type: 'credit',
      description: `Refer & Earn: ₹123 credited! Friend's 1st order was delivered! (Referral #${referral.id}, Friend #${referral.referredId})`,
      orderId: order.id,
    },
  });

  console.log(`🎁 [Referral Reward] Credited ₹123 cash into referrer ${referral.referrerId}'s wallet!`);
}
