/**
 * Live Order Broadcaster via Server-Sent Events (SSE)
 * Allows suppliers to receive instant 0ms real-time incoming order notifications and chime alerts.
 */

// Map of storeId/supplierId -> Set of active Express Response objects
const activeSseClients = new Map();

/**
 * Register a supplier's client connection for live SSE order streaming
 */
export function registerSupplierSseClient(supplierId, req, res) {
  if (!supplierId) {
    return res.status(400).json({ error: 'Missing supplier ID' });
  }

  // Set SSE headers
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no',
    'Access-Control-Allow-Origin': '*',
  });

  // Flush headers immediately
  if (typeof res.flushHeaders === 'function') {
    res.flushHeaders();
  }

  // Add to active clients map
  if (!activeSseClients.has(supplierId)) {
    activeSseClients.set(supplierId, new Set());
  }
  const clientSet = activeSseClients.get(supplierId);
  clientSet.add(res);

  // Send initial connected handshake
  res.write(`event: connected\ndata: ${JSON.stringify({ status: 'connected', supplierId, time: Date.now() })}\n\n`);

  // Heartbeat ping every 25 seconds to prevent proxy/cloud timeout
  const heartbeatTimer = setInterval(() => {
    try {
      res.write(`:heartbeat ${Date.now()}\n\n`);
    } catch (_) {
      clearInterval(heartbeatTimer);
    }
  }, 25000);

  // Cleanup when client disconnects
  req.on('close', () => {
    clearInterval(heartbeatTimer);
    const clients = activeSseClients.get(supplierId);
    if (clients) {
      clients.delete(res);
      if (clients.size === 0) {
        activeSseClients.delete(supplierId);
      }
    }
  });
}

/**
 * Broadcast a new incoming order event to relevant suppliers in real-time
 */
export function broadcastNewOrderToSuppliers(order) {
  if (!order || !Array.isArray(order.items)) return;

  // Extract unique supplier IDs from the order items
  const supplierIds = new Set();
  for (const item of order.items) {
    const sId = item.product?.supplierId || item.supplierId;
    if (sId) supplierIds.add(sId);
  }

  const payload = {
    type: 'NEW_ORDER',
    order: {
      id: order.id,
      displayId: String(order.id).slice(-8).toUpperCase(),
      totalAmount: order.totalAmount,
      itemCount: order.items.length,
      customerName: order.user?.fullName || order.shippingAddress?.name || 'Customer',
      createdAt: order.createdAt || new Date().toISOString(),
    },
    timestamp: Date.now(),
  };

  const sseData = `event: NEW_ORDER\ndata: ${JSON.stringify(payload)}\n\n`;

  for (const sId of supplierIds) {
    const clients = activeSseClients.get(sId);
    if (clients && clients.size > 0) {
      clients.forEach((clientRes) => {
        try {
          clientRes.write(sseData);
        } catch (err) {
          console.warn(`[SSE Broadcaster] Failed writing to client for supplier ${sId}:`, err.message);
        }
      });
    }
  }
}
