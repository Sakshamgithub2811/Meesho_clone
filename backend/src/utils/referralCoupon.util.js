export async function getReferralCouponDiscount(client, code, subtotal, userId) {
  if (!userId || !/^(?:MSHOPPY|REF)[A-Z0-9-]{4,30}$/.test(code) || !(subtotal > 0)) return 0;

  const [customer, referrers, priorOrder, redemption] = await Promise.all([
    client.profile.findUnique({ where: { id: userId }, select: { id: true, isActive: true, isDeleted: true, email: true, phone: true } }),
    client.profile.findMany({
      where: { storeName: { equals: code, mode: 'insensitive' }, isActive: true, isDeleted: false },
      select: { id: true },
      take: 2,
    }),
    client.order.findFirst({ where: { userId }, select: { id: true } }),
    client.referralCouponRedemption.findUnique({ where: { userId }, select: { userId: true } }),
  ]);
  if (!customer?.isActive || customer.isDeleted || !(customer.email || customer.phone) ||
      referrers.length !== 1 || referrers[0].id === userId || priorOrder || redemption) return 0;
  return Math.min(Math.round(subtotal * 0.40), 100);
}

export async function recordReferralCouponRedemption(client, userId, orderId, code) {
  return client.referralCouponRedemption.create({ data: { userId, orderId, code } });
}
