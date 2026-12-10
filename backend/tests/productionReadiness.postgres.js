import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { finalizeWithdrawal } from '../src/utils/walletWithdrawal.util.js';
import { reserveDropshipperProductInTx } from '../src/utils/dropshipperCatalog.util.js';

const databaseUrl = process.env.DATABASE_URL;
if (process.env.MEESHO_EPHEMERAL_DB !== 'true' || !databaseUrl ||
    new URL(databaseUrl).pathname !== '/meesho_ci') {
  throw new Error('This test requires a disposable database named meesho_ci');
}

const prisma = new PrismaClient();
test.after(() => prisma.$disconnect());

test('PostgreSQL allows only one competing payout transition and one stock reservation', async () => {
  const prefix = 'readiness-' + randomUUID();
  const profile = await prisma.profile.create({ data: { id: prefix } });
  const wallet = await prisma.wallet.create({
    data: { userId: profile.id, balance: 100, pending: 200 },
  });
  const withdrawal = await prisma.walletTransaction.create({
    data: { walletId: wallet.id, amount: 200, type: 'debit', withdrawalStatus: 'PENDING', withdrawalFromBalance: true },
  });
  const category = await prisma.category.create({ data: { name: 'Test category', slug: prefix } });
  const product = await prisma.product.create({
    data: { title: 'Test product', price: 50, categorySlug: category.slug, images: [], stock: 1 },
  });

  try {
    const transitions = await Promise.allSettled([
      finalizeWithdrawal(prisma, withdrawal.id, { status: 'PAID', reference: prefix }),
      finalizeWithdrawal(prisma, withdrawal.id, { status: 'REJECTED', notes: 'Test return' }),
    ]);
    assert.equal(transitions.filter((result) => result.status === 'fulfilled').length, 1);
    const current = await prisma.wallet.findUniqueOrThrow({ where: { id: wallet.id } });
    const finalized = await prisma.walletTransaction.findUniqueOrThrow({ where: { id: withdrawal.id } });
    assert.equal(current.pending, 0);
    assert.equal(current.balance, finalized.withdrawalStatus === 'PAID' ? 100 : 300);

    const stock = await Promise.all([
      prisma.$transaction((tx) => reserveDropshipperProductInTx(tx, product, 1)),
      prisma.$transaction((tx) => reserveDropshipperProductInTx(tx, product, 1)),
    ]);
    assert.deepEqual(stock.sort(), [false, true]);
    assert.equal((await prisma.product.findUniqueOrThrow({ where: { id: product.id } })).stock, 0);
  } finally {
    await prisma.product.delete({ where: { id: product.id } });
    await prisma.category.delete({ where: { id: category.id } });
    await prisma.walletTransaction.deleteMany({ where: { walletId: wallet.id } });
    await prisma.wallet.delete({ where: { id: wallet.id } });
    await prisma.profile.delete({ where: { id: profile.id } });
  }
});
