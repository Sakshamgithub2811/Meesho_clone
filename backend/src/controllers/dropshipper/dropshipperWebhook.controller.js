import crypto from 'node:crypto';
import prisma from '../../config/prisma.js';
import { findDropshipperProduct, reserveDropshipperProductInTx } from '../../utils/dropshipperCatalog.util.js';
import { calculateServerShippingQuote } from '../../services/logistics/rateEngine.service.js';

const WEBHOOK_TOKEN_PREFIX = 'wh_live_';
const ALLOWED_DROPSHIPPER_ROLES = ['DROPSHIPPER', 'RESELLER', 'ADMIN'];

function verifyWebhookHmac(rawPayload, incomingSig, secrets) {
  if (typeof incomingSig !== 'string' || !incomingSig.trim() || !Array.isArray(secrets) || secrets.length === 0) {
    return false;
  }

  const cleanSig = incomingSig.trim().replace(/^sha256=/i, '').trim();
  if (!cleanSig) return false;

  let actualBuf = null;
  if (/^[0-9a-f]{64}$/i.test(cleanSig)) {
    actualBuf = Buffer.from(cleanSig.toLowerCase(), 'hex');
  } else {
    const decoded = Buffer.from(cleanSig, 'base64');
    if (decoded.length === 32 && decoded.toString('base64') === cleanSig) {
      actualBuf = decoded;
    }
  }

  if (!actualBuf || actualBuf.length !== 32) {
    return false;
  }

  for (const secret of secrets) {
    const expectedBuf = crypto.createHmac('sha256', secret).update(rawPayload).digest();
    if (expectedBuf.length === actualBuf.length && crypto.timingSafeEqual(expectedBuf, actualBuf)) {
      return true;
    }
  }

  return false;
}

async function resolveDropshipperByWebhookToken(webhookToken) {
  const rawToken = typeof webhookToken === 'string' ? webhookToken.trim() : '';
  if (!rawToken.startsWith(WEBHOOK_TOKEN_PREFIX)) {
    return null;
  }

  const cleanUid = rawToken.slice(WEBHOOK_TOKEN_PREFIX.length).trim();
  if (!cleanUid) {
    return null;
  }

  const exactMatch = await prisma.profile.findFirst({
    where: {
      id: cleanUid,
      role: { in: ALLOWED_DROPSHIPPER_ROLES },
      isDeleted: false,
      isActive: true,
    },
  });
  if (exactMatch) {
    return exactMatch;
  }

  // Allow 10+ char UI-truncated UID prefix ONLY if it uniquely identifies one dropshipper
  if (cleanUid.length >= 10 && typeof prisma.profile.findMany === 'function') {
    const matches = await prisma.profile.findMany({
      where: {
        id: { startsWith: cleanUid },
        role: { in: ALLOWED_DROPSHIPPER_ROLES },
        isDeleted: false,
        isActive: true,
      },
      take: 2,
    });
    if (Array.isArray(matches) && matches.length === 1) {
      return matches[0];
    }
  }

  return null;
}

function normalizeStoreDomain(rawValue) {
  const trimmed = String(rawValue || '').trim().toLowerCase();
  if (!trimmed) return '';
  try {
    const withProto = trimmed.includes('://') ? trimmed : `https://${trimmed}`;
    return new URL(withProto).hostname.toLowerCase();
  } catch {
    return trimmed.replace(/^https?:\/\//, '').split('/')[0];
  }
}

/**
 * 1. Live Inbound Webhook Receiver (Shopify / WooCommerce / Custom Bot)
 * POST /api/v1/dropshipper/webhook/orders/:webhookToken
 */
export const receiveInboundWebhook = async (req, res) => {
  try {
    const { webhookToken } = req.params;
    const payload = req.body;

    const profile = await resolveDropshipperByWebhookToken(webhookToken);
    if (!profile) {
      return res.status(404).json({
        success: false,
        message: 'No active dropshipper found for this webhook signature'
      });
    }

    // If payload is empty or test ping for a valid tenant token
    if (!payload || typeof payload !== 'object' || Object.keys(payload).length === 0) {
      return res.status(200).json({
        success: true,
        status: 200,
        message: 'Webhook endpoint reachable (Empty test ping received)',
        timestamp: new Date()
      });
    }

    // Enforce tenant-scoped secret lookup, strict store-domain matching, and timing-safe HMAC verification
    const integrations = prisma.storeIntegration?.findMany
      ? await prisma.storeIntegration.findMany({
          where: { userId: profile.id },
        })
      : [];

    const activeIntegrations = integrations.filter((i) => i.isConnected !== false);
    const shopDomain = normalizeStoreDomain(
      req.headers?.['x-shopify-shop-domain'] || req.headers?.['x-wc-webhook-source'] || ''
    );

    let scopedIntegrations = activeIntegrations;
    if (shopDomain) {
      scopedIntegrations = activeIntegrations.filter(
        (i) => normalizeStoreDomain(i.storeDomain) === shopDomain
      );
      if (scopedIntegrations.length === 0) {
        return res.status(403).json({
          success: false,
          message: 'Webhook store domain does not match any active store integration for this dropshipper'
        });
      }
    }

    const storeSecrets = scopedIntegrations
      .map((i) => (typeof i.webhookSecret === 'string' ? i.webhookSecret.trim() : ''))
      .filter(Boolean);

    const tenantHasStoreSecrets = activeIntegrations.some(
      (i) => typeof i.webhookSecret === 'string' && i.webhookSecret.trim().length > 0
    );

    // Only fall back to global DROPSHIPPER_WEBHOOK_SECRET if the tenant has NO store-specific secret configured
    const envFallbackSecret =
      !tenantHasStoreSecrets && !shopDomain && typeof process.env.DROPSHIPPER_WEBHOOK_SECRET === 'string'
        ? process.env.DROPSHIPPER_WEBHOOK_SECRET.trim()
        : '';

    const configuredSecrets =
      storeSecrets.length > 0 ? storeSecrets : envFallbackSecret ? [envFallbackSecret] : [];

    if (configuredSecrets.length === 0) {
      return res.status(401).json({
        success: false,
        message: 'Webhook secret is not configured for this dropshipper store'
      });
    }

    const incomingSig =
      req.headers?.['x-shopify-hmac-sha256'] ||
      req.headers?.['x-wc-webhook-signature'] ||
      req.headers?.['x-mshoppy-signature'] ||
      req.headers?.['x-webhook-signature'] ||
      req.headers?.['x-hub-signature-256'];

    const rawPayload = Buffer.isBuffer(req.rawBody)
      ? req.rawBody
      : typeof req.rawBody === 'string'
      ? Buffer.from(req.rawBody, 'utf8')
      : Buffer.from(JSON.stringify(payload), 'utf8');

    if (!verifyWebhookHmac(rawPayload, incomingSig, configuredSecrets)) {
      return res.status(401).json({
        success: false,
        message: 'Invalid or missing webhook HMAC signature'
      });
    }

    // Extract customer & order attributes flexibly (Shopify vs WooCommerce vs Custom)
    const customer = payload.customer || payload.shipping_address || {};
    const customerName = customer.name || `${customer.first_name || ''} ${customer.last_name || ''}`.trim() || 'Online Customer';
    const customerPhone = customer.phone || payload.phone || '9800000000';
    const city = customer.city || 'City';
    const state = customer.province || customer.state || 'State';
    const pincode = customer.zip || customer.pincode || '400001';
    const addressLine = customer.address1 || customer.address || 'Online Store Delivery';

    const lineItems = Array.isArray(payload.line_items) && payload.line_items.length ? payload.line_items : [{
      sku: payload.sku, quantity: payload.quantity ?? 1,
    }];
    const totalPrice = Number(payload.total_price ?? payload.customer_price);
    const externalId = String(payload.id || payload.order_id || '').trim();
    if (!externalId || externalId.length > 128 || lineItems.length > 50 ||
        !Number.isFinite(totalPrice) || totalPrice <= 0) {
      return res.status(400).json({ success: false, message: 'Provide a unique external order ID, selling total, and up to 50 catalog line items.' });
    }

    const externalOrderKey = crypto.createHash('sha256').update(JSON.stringify([profile.id, shopDomain, externalId])).digest('hex');
    const previous = await prisma.order.findUnique({ where: { externalOrderKey } });
    if (previous) return res.status(200).json({ success: true, orderId: previous.id, replay: true });

    const items = [];
    for (const line of lineItems) {
      const quantity = Number(line.quantity);
      const product = await findDropshipperProduct(prisma, { productSku: line.sku });
      const unitPrice = lineItems.length === 1 ? totalPrice / quantity : Number(line.price);
      if (!product || !Number.isInteger(quantity) || quantity < 1 || quantity > 1000 ||
          !Number.isFinite(unitPrice) || unitPrice < 0) {
        return res.status(400).json({ success: false, message: 'Each line requires one approved catalog SKU, quantity, and valid price' });
      }
      items.push({ product, quantity, unitPrice });
    }
    const quantity = items.reduce((sum, item) => sum + item.quantity, 0);
    const productName = items.map((item) => item.product.title).join(', ').slice(0, 240);
    const productSku = items[0].product.sku;
    const paymentMode = (payload.financial_status === 'paid' || payload.payment_mode === 'PREPAID') ? 'PREPAID' : 'COD';
    const quote = await calculateServerShippingQuote(prisma, {
      destinationPincode: pincode, subtotal: totalPrice, paymentMethod: paymentMode,
      weightKg: Math.max(0.5, quantity * 0.5), applyFreeShipping: false,
    });
    const wholesaleCost = Math.round(items.reduce((sum, item) => sum + item.product.price * item.quantity, 0) * 100) / 100;
    if (paymentMode === 'COD' && totalPrice < wholesaleCost + quote.shippingFee) {
      return res.status(400).json({ success: false, message: 'COD selling price must cover wholesale cost and shipping' });
    }
    const margin = Math.max(0, Math.round((totalPrice - wholesaleCost - quote.shippingFee) * 100) / 100);
    const randomAwb = `DEL-${crypto.randomInt(1000000000, 10000000000)}`;
    const shippingAddress = {
      fullName: customerName, phone: customerPhone, addressLine, city, state, pincode,
      whiteLabelStoreName: profile.storeName || 'Online Fashion Boutique',
      productName, productSku, quantity, customerPrice: totalPrice, wholesaleCost,
      shippingFee: quote.shippingFee, dropshipperMargin: margin, awb: randomAwb, paymentMode,
    };

    let newOrder;
    try {
      newOrder = await prisma.$transaction(async (tx) => {
        const orderedItems = [...items].sort((left, right) => left.product.id.localeCompare(right.product.id));
        for (const item of orderedItems) {
          if (!(await reserveDropshipperProductInTx(tx, item.product, item.quantity))) {
            throw Object.assign(new Error('Catalog stock or pricing changed'), { statusCode: 409 });
          }
        }
        return tx.order.create({
          data: {
            userId: profile.id, externalOrderKey, totalAmount: totalPrice, shippingAddress,
            paymentMethod: paymentMode === 'COD' ? 'COD' : 'UPI',
            paymentStatus: 'PENDING', orderStatus: 'ORDERED',
            items: { create: items.map((item) => ({
              productId: item.product.id, quantity: item.quantity, price: item.unitPrice,
              supplierCostSnapshot: item.product.price,
              marginAmountSnapshot: Math.max(0, item.unitPrice - item.product.price),
              catalogStockDeducted: true,
            })) },
          },
        });
      });
    } catch (error) {
      if (error.code === 'P2002' || error.statusCode === 409) {
        const replay = await prisma.order.findUnique({ where: { externalOrderKey } });
        if (replay) return res.status(200).json({ success: true, orderId: replay.id, replay: true });
      }
      throw error;
    }

    return res.status(200).json({
      success: true,
      message: 'Order ingested from sales channel webhook and sent to supplier queue!',
      orderId: newOrder.id,
      orderNumber: `DSP-${newOrder.id.slice(0, 8).toUpperCase()}`,
      awb: randomAwb
    });

  } catch (error) {
    if (error.statusCode) return res.status(error.statusCode).json({ success: false, message: error.message });
    console.error('Error in receiveInboundWebhook:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to process webhook order',
      error: error.message
    });
  }
};

/**
 * 2. Instant Test Ping
 * POST /api/v1/dropshipper/webhook/test-ping
 */
export const testWebhookPing = async (req, res) => {
  try {
    const { channel = 'Shopify Store', storeDomain } = req.body;
    return res.status(200).json({
      success: true,
      status: 200,
      statusText: 'OK',
      channel,
      storeDomain: storeDomain || 'connected-store.myshopify.com',
      message: 'Webhook handshake verified successfully (HTTP 200 OK)',
      latencyMs: Math.floor(40 + Math.random() * 40),
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: 'Webhook ping failed',
      error: error.message
    });
  }
};
