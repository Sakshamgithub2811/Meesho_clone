export async function restoreCatalogStockInTx(tx, orderId, shipmentItems) {
  const orderItems = await tx.orderItem.findMany({
    where: { orderId, catalogStockDeducted: true },
    select: { id: true, productId: true, quantity: true, catalogRestockedQuantity: true },
  });
  const returnedByItem = new Map();
  for (const item of shipmentItems || []) {
    if (!item.orderItemId) continue;
    returnedByItem.set(item.orderItemId, (returnedByItem.get(item.orderItemId) || 0) + item.quantity);
  }

  for (const item of orderItems) {
    const remaining = item.quantity - item.catalogRestockedQuantity;
    const quantity = shipmentItems ? Math.min(remaining, returnedByItem.get(item.id) || 0) : remaining;
    if (!Number.isInteger(quantity) || quantity <= 0) continue;

    const claim = await tx.orderItem.updateMany({
      where: { id: item.id, catalogRestockedQuantity: item.catalogRestockedQuantity },
      data: { catalogRestockedQuantity: { increment: quantity } },
    });
    if (claim.count !== 1) throw new Error('Inventory changed concurrently. Retry the operation.');
    await tx.product.update({ where: { id: item.productId }, data: { stock: { increment: quantity } } });
  }
}
