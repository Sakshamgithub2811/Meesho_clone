const availability = { isDeleted: false, isActive: true, approvalStatus: 'APPROVED' };

export async function findDropshipperProduct(client, { productId, productSku }) {
  const id = typeof productId === 'string' ? productId.trim() : '';
  const sku = typeof productSku === 'string' ? productSku.trim() : '';
  if (id) return client.product.findFirst({ where: { id, ...availability } });
  if (!sku) return null;

  const products = await client.product.findMany({
    where: { ...availability, sku: { equals: sku, mode: 'insensitive' } },
    take: 2,
  });
  return products.length === 1 ? products[0] : null;
}

export async function reserveDropshipperProductInTx(client, product, quantity) {
  const result = await client.product.updateMany({
    where: { id: product.id, ...availability, price: product.price, stock: { gte: quantity } },
    data: { stock: { decrement: quantity } },
  });
  return result.count === 1;
}
