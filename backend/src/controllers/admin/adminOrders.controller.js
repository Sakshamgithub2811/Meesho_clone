import prisma from '../../config/prisma.js';
import { cancelOrderShipmentsAndReleaseStockInTx, dispatchDeliveryOtpEmail } from '../order.controller.js';
import {
  awardReferralBonusOnDeliveryInTx,
  clawbackAffiliateMarginInTx,
  ensureWalletInTx,
  resolveOrderAffiliateSettlement,
} from '../../utils/affiliateSettlement.util.js';
import { hasVerifiedOrderDelivery, resolveOrPersistForwardShipmentOtp } from '../../utils/shipmentOtp.util.js';
import { logAdminAction } from '../../utils/auditLogger.js';
import {
  sendOrderDispatchedEmail,
  sendOrderOutForDeliveryEmail
} from '../../utils/emailTemplates.js';

/**
 * 1. GET ALL ORDERS FOR ADMIN (With Filters, Search & Summary KPIs)
 * Supports query params: ?status=SHIPPED&paymentStatus=PAID&search=rahul
 */
export const getAllOrders = async (req, res) => {
  try {
    const { status, paymentStatus, search } = req.query;

    const where = {};

    // 1. Order Status Filter
    if (status && status.toUpperCase() !== 'ALL') {
      where.orderStatus = status.toUpperCase();
    }

    // 2. Payment Status Filter
    if (paymentStatus && paymentStatus.toUpperCase() !== 'ALL') {
      where.paymentStatus = paymentStatus.toUpperCase();
    }

    // 3. Search Filter (by Order ID, Customer name, email, or phone)
    if (search && search.trim()) {
      const q = search.trim();
      where.OR = [
        { id: { contains: q, mode: 'insensitive' } },
        {
          user: {
            OR: [
              { fullName: { contains: q, mode: 'insensitive' } },
              { email: { contains: q, mode: 'insensitive' } },
              { phone: { contains: q, mode: 'insensitive' } }
            ]
          }
        }
      ];
    }

    // Fetch filtered orders and aggregation stats simultaneously
    const [
      orders,
      totalOrders,
      revenueAggregate,
      pendingCount,
      shippedCount,
      deliveredCount,
      cancelledCount
    ] = await Promise.all([
      prisma.order.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        include: {
          user: {
            select: {
              id: true,
              fullName: true,
              email: true,
              phone: true,
              avatarUrl: true,
              role: true
            }
          },
          items: {
            include: {
              product: {
                select: {
                  id: true,
                  title: true,
                  images: true,
                  price: true,
                  supplierName: true
                }
              }
            }
          }
        }
      }),
      prisma.order.count(),
      prisma.order.aggregate({
        _sum: { totalAmount: true }
      }),
      prisma.order.count({
        where: { orderStatus: { in: ['ORDERED', 'CONFIRMED'] } }
      }),
      prisma.order.count({
        where: { orderStatus: { in: ['SHIPPED', 'OUT_FOR_DELIVERY'] } }
      }),
      prisma.order.count({
        where: { orderStatus: 'DELIVERED' }
      }),
      prisma.order.count({
        where: { orderStatus: 'CANCELLED' }
      })
    ]);

    const stats = {
      totalOrders,
      totalRevenue: revenueAggregate._sum.totalAmount || 0,
      pendingOrders: pendingCount,
      shippedOrders: shippedCount,
      deliveredOrders: deliveredCount,
      cancelledOrders: cancelledCount
    };

    return res.status(200).json({
      success: true,
      count: orders.length,
      stats,
      orders
    });
  } catch (error) {
    console.error('Error fetching admin orders:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch orders',
      error: error.message
    });
  }
};

/**
 * 2. GET SINGLE ORDER DETAILS
 */
export const getOrderDetails = async (req, res) => {
  try {
    const { id } = req.params;

    const order = await prisma.order.findUnique({
      where: { id },
      include: {
        user: {
          select: {
            id: true,
            fullName: true,
            email: true,
            phone: true,
            avatarUrl: true,
            role: true,
            createdAt: true
          }
        },
        items: {
          include: {
            product: true
          }
        },
        deliveryTask: true,
        returnRequest: true
      }
    });

    if (!order) {
      return res.status(404).json({
        success: false,
        message: 'Order not found'
      });
    }

    return res.status(200).json({
      success: true,
      order
    });
  } catch (error) {
    console.error('Error fetching order details:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch order details',
      error: error.message
    });
  }
};

/**
 * Helper to generate official public tracking URLs for Indian couriers
 */
export const getCourierTrackingUrl = (courier = '', awb = '') => {
  if (!awb) return '';
  const c = (courier || '').toLowerCase();
  const cleanAwb = String(awb).trim();

  if (c.includes('delhivery')) {
    return `https://www.delhivery.com/track/package/${cleanAwb}`;
  }
  if (c.includes('blue') || c.includes('bluedart')) {
    return `https://www.bluedart.com/tracking?trackNumber=${cleanAwb}`;
  }
  if (c.includes('shadowfax')) {
    return `https://tracker.shadowfax.in/#/track?awb=${cleanAwb}`;
  }
  if (c.includes('dtdc')) {
    return `https://www.dtdc.in/tracking/tracking_results.asp?trType=awb_no&strAwbNo=${cleanAwb}`;
  }
  if (c.includes('xpress') || c.includes('xpressbees')) {
    return `https://www.xpressbees.com/track?awb=${cleanAwb}`;
  }
  if (c.includes('ekart')) {
    return `https://ekartlogistics.com/shipmenttrack/${cleanAwb}`;
  }
  if (c.includes('speed') || c.includes('post') || c.includes('india post')) {
    return `https://www.indiapost.gov.in/_layouts/15/dop.portal.tracking/trackconsignment.aspx`;
  }
  return '';
};

/**
 * 3. UPDATE ORDER STATUS & PAYMENT STATUS (With Logistics AWB Tracking)
 */
export const updateOrderStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const {
      orderStatus,
      paymentStatus,
      courierPartner,
      trackingNumber,
      trackingUrl,
      estimatedDelivery
    } = req.body;

    const validOrderStatuses = [
      'ORDERED',
      'CONFIRMED',
      'SHIPPED',
      'OUT_FOR_DELIVERY',
      'DELIVERED',
      'CANCELLED',
      'RETURN_REQUESTED',
      'RETURNED',
      'REFUNDED'
    ];

    const validPaymentStatuses = ['PENDING', 'PAID', 'FAILED', 'REFUNDED'];

    const existingOrder = await prisma.order.findUnique({
      where: { id },
      include: {
        user: true,
        items: { include: { product: true } }
      }
    });

    if (!existingOrder) {
      return res.status(404).json({
        success: false,
        message: 'Order not found'
      });
    }

    if (existingOrder.isDeleted) return res.status(404).json({ success: false, message: 'Order not found' });
    const updateData = {};
    let upperOrder = null;

    if (orderStatus) {
      upperOrder = orderStatus.toUpperCase();
      if (!validOrderStatuses.includes(upperOrder)) {
        return res.status(400).json({
          success: false,
          message: `Invalid order status. Allowed: ${validOrderStatuses.join(', ')}`
        });
      }
      updateData.orderStatus = upperOrder;

      // Auto update payment status for COD on delivery if still pending
      if (upperOrder === 'DELIVERED') {
        if (existingOrder.paymentMethod === 'COD' && existingOrder.paymentStatus === 'PENDING') {
          updateData.paymentStatus = 'PAID';
        }
      }
    }

    if (paymentStatus) {
      const upperPayment = String(paymentStatus).toUpperCase();
      if (!validPaymentStatuses.includes(upperPayment)) {
        return res.status(400).json({
          success: false,
          message: `Invalid payment status. Allowed: ${validPaymentStatuses.join(', ')}`
        });
      }
      if (upperPayment !== existingOrder.paymentStatus &&
          !(upperPayment === 'PAID' && existingOrder.paymentMethod === 'COD' && upperOrder === 'DELIVERED')) {
        return res.status(409).json({ success: false, message: 'Payment state changes require delivery or the payment/refund workflow' });
      }
    }

    // Process Courier Partner & AWB tracking details into shippingAddress JSON
    const currAddr = (typeof existingOrder.shippingAddress === 'object' && existingOrder.shippingAddress !== null)
      ? existingOrder.shippingAddress
      : {};

    const cleanCourier = courierPartner !== undefined ? courierPartner : (currAddr.courier || currAddr.courierPartner || '');
    const cleanAwb = trackingNumber !== undefined ? trackingNumber : (currAddr.awb || currAddr.trackingNumber || '');
    const computedTrackingUrl = trackingUrl || getCourierTrackingUrl(cleanCourier, cleanAwb) || currAddr.trackingUrl || '';

    if (courierPartner !== undefined || trackingNumber !== undefined || upperOrder === 'SHIPPED') {
      const fallbackAwb = cleanAwb || (upperOrder === 'SHIPPED' ? `AWB${Date.now().toString().slice(-8)}` : null);
      const fallbackCourier = cleanCourier || (upperOrder === 'SHIPPED' ? 'Delhivery Surface' : '');
      const finalTrackingUrl = computedTrackingUrl || getCourierTrackingUrl(fallbackCourier, fallbackAwb);

      updateData.shippingAddress = {
        ...currAddr,
        courier: fallbackCourier,
        courierPartner: fallbackCourier,
        awb: fallbackAwb,
        trackingNumber: fallbackAwb,
        trackingUrl: finalTrackingUrl,
        shippedAt: upperOrder === 'SHIPPED' ? (currAddr.shippedAt || new Date().toISOString()) : currAddr.shippedAt,
        estimatedDelivery: estimatedDelivery || currAddr.estimatedDelivery || null
      };
    }

    let resolvedOtp;
    const updatedOrder = await prisma.$transaction(async (tx) => {
      const changed = upperOrder && upperOrder !== existingOrder.orderStatus;
      const terminalStatuses = ['CANCELLED', 'RETURNED', 'REFUNDED'];
      if (changed && (terminalStatuses.includes(existingOrder.orderStatus) || ['RETURNED', 'REFUNDED'].includes(upperOrder))) {
        throw Object.assign(new Error('Use the returns and refunds workflow for this order'), { statusCode: 409 });
      }
      if (changed && upperOrder === 'DELIVERED' && !(await hasVerifiedOrderDelivery(tx, id))) {
        throw Object.assign(new Error('Verified courier proof of delivery is required'), { statusCode: 409 });
      }
      if (changed && upperOrder === 'CANCELLED') {
        if (currAddr.wholesaleCost != null) {
          throw Object.assign(new Error('Use the dropshipper cancellation workflow'), { statusCode: 409 });
        }
        if (existingOrder.orderStatus === 'DELIVERED') {
          throw Object.assign(new Error('Delivered orders require a return request'), { statusCode: 409 });
        }
        await cancelOrderShipmentsAndReleaseStockInTx(tx, id, { items: existingOrder.items });
        if (existingOrder.paymentStatus === 'PAID') {
          const wallet = await ensureWalletInTx(tx, existingOrder.userId);
          await tx.wallet.update({
            where: { id: wallet.id },
            data: { balance: { increment: existingOrder.totalAmount } },
          });
          await tx.walletTransaction.create({
            data: {
              walletId: wallet.id, orderId: id, type: 'credit', amount: existingOrder.totalAmount,
              description: 'Refund for cancelled order',
            },
          });
          updateData.paymentStatus = 'REFUNDED';
        }
      }
      if (changed) {
        await tx.orderItem.updateMany({ where: { orderId: id }, data: { itemStatus: upperOrder } });
      }
      const order = await tx.order.update({
        where: { id },
        data: updateData,
        include: {
          user: { select: { id: true, fullName: true, email: true, phone: true } },
          items: { include: { product: true } },
          deliveryTask: true,
        },
      });
      if (changed && upperOrder === 'DELIVERED') {
        await resolveOrderAffiliateSettlement(tx, order);
        await awardReferralBonusOnDeliveryInTx(tx, order);
      } else if (changed && upperOrder === 'CANCELLED') {
        await clawbackAffiliateMarginInTx(tx, id);
      } else if (upperOrder === 'OUT_FOR_DELIVERY') {
        const info = await resolveOrPersistForwardShipmentOtp(tx, id);
        resolvedOtp = info.deliveryOtp;
      }
      return order;
    }, { isolationLevel: 'Serializable' });

    // Synchronize DeliveryTask state based on order progress
    if (upperOrder === 'SHIPPED') {
      await prisma.deliveryTask.upsert({
        where: { orderId: id },
        update: {
          status: 'in_transit',
          pickupTime: new Date()
        },
        create: {
          orderId: id,
          status: 'in_transit',
          pickupTime: new Date()
        }
      }).catch(() => {});

      // In-App Notification to Customer
      if (existingOrder.userId) {
        const finalCourier = updateData.shippingAddress?.courier || 'Delhivery';
        const finalAwb = updateData.shippingAddress?.awb || '';
        await prisma.notification.create({
          data: {
            userId: existingOrder.userId,
            title: 'Order Dispatched! 📦',
            body: `Your order #${id.slice(-8)} has been shipped via ${finalCourier}${finalAwb ? ` (AWB: ${finalAwb})` : ''}. Tap to track live.`,
            type: 'order',
            data: {
              orderId: id,
              courier: finalCourier,
              awb: finalAwb,
              trackingUrl: updateData.shippingAddress?.trackingUrl
            }
          }
        }).catch(() => {});
      }

      // Automated Dispatched Branded Email via SMTP
      sendOrderDispatchedEmail({
        order: updatedOrder,
        courierPartner: updateData.shippingAddress?.courier,
        trackingNumber: updateData.shippingAddress?.awb,
        trackingUrl: updateData.shippingAddress?.trackingUrl
      })
        .then((resEmail) => console.log(`📦 [Admin Order ${id}] Automated SHIPPED email sent to: ${resEmail.sentTo} (AWB: ${resEmail.awb})`))
        .catch((err) => console.warn(`⚠️ [Admin Order ${id}] Automated SHIPPED email notice:`, err.message));

    } else if (upperOrder === 'DELIVERED') {
      await prisma.deliveryTask.updateMany({
        where: { orderId: id },
        data: {
          status: 'delivered',
          deliveryTime: new Date()
        }
      }).catch(() => {});
    }

    if (resolvedOtp) {
      sendOrderOutForDeliveryEmail({ order: updatedOrder, otp: resolvedOtp })
        .catch((err) => console.warn(`⚠️ [Admin Order ${id}] OTP email notice:`, err.message));
    }

    // Audit log
    await logAdminAction({
      adminEmail: req.user?.email || 'admin@meesho.com',
      adminName: req.user?.fullName || 'Super Admin',
      action: 'ORDER_STATUS_UPDATED',
      targetType: 'ORDER',
      targetId: id,
      details: `Updated order #${id.slice(-6)} status to ${upperOrder} (Courier: ${courierPartner || 'N/A'}, AWB: ${trackingNumber || 'N/A'})`
    });

    return res.status(200).json({
      success: true,
      message: 'Order updated successfully with logistics details',
      order: updatedOrder
    });
  } catch (error) {
    if (error.statusCode || error.code === 'P2034') {
      return res.status(error.statusCode || 409).json({ success: false, message: 'Order update blocked: ' + error.message });
    }
    console.error('Error updating order status:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to update order status',
      error: error.message
    });
  }
};

/**
 * 4. GET LIVE ORDER UPDATES (Heartbeat Polling for Real-Time Chime & Toasts)
 * Route: GET /api/v1/admin-orders/live-poll?since=<ISOString>
 */
export const getLiveOrderUpdates = async (req, res) => {
  try {
    const { since } = req.query;

    if (since === undefined || since === '') {
      const latestOrder = await prisma.order.findFirst({
        orderBy: { createdAt: 'desc' },
        select: { id: true, createdAt: true }
      });
      return res.status(200).json({
        success: true,
        hasNewOrders: false,
        count: 0,
        latestTimestamp: latestOrder?.createdAt || new Date().toISOString(),
        orders: []
      });
    }

    const sinceDate = typeof since === 'string' ? new Date(since) : null;
    if (!sinceDate || Number.isNaN(sinceDate.getTime())) {
      return res.status(400).json({ success: false, message: 'Invalid since timestamp' });
    }

    const newOrders = await prisma.order.findMany({
      where: {
        createdAt: { gt: sinceDate }
      },
      orderBy: { createdAt: 'desc' },
      take: 10,
      select: {
        id: true,
        totalAmount: true,
        orderStatus: true,
        createdAt: true,
        user: { select: { fullName: true } },
        items: {
          take: 1,
          select: {
            product: {
              select: { title: true }
            }
          }
        }
      }
    });

    const hasNewOrders = newOrders.length > 0;
    const latestTimestamp = hasNewOrders ? newOrders[0].createdAt : since;

    return res.status(200).json({
      success: true,
      hasNewOrders,
      count: newOrders.length,
      latestTimestamp,
      orders: newOrders.map((o) => ({
        id: o.id,
        orderNumber: o.id ? `#ORD-${o.id.slice(-6).toUpperCase()}` : '#ORD',
        customerName: o.user?.fullName || 'Customer',
        totalAmount: o.totalAmount,
        status: o.orderStatus,
        createdAt: o.createdAt,
        firstItemTitle: o.items[0]?.product?.title || 'Meesho Product'
      }))
    });
  } catch (error) {
    console.error('Error in live order polling:', error);
    return res.status(500).json({ success: false, message: 'Failed to fetch live order updates' });
  }
};

/**
 * 5. ADMIN MANUAL RESEND: Order Dispatched (SHIPPED) Email
 * POST /api/v1/admin-orders/:id/resend-dispatch-email
 */
export const resendAdminOrderDispatchEmail = async (req, res) => {
  try {
    const { id } = req.params;
    const { customEmail, courierPartner, trackingNumber, trackingUrl, recipientName } = req.body;

    const result = await sendOrderDispatchedEmail({
      orderId: id,
      customEmail,
      courierPartner,
      trackingNumber,
      trackingUrl,
      recipientName
    });

    if (!result.success) {
      return res.status(400).json(result);
    }

    await logAdminAction({
      adminEmail: req.user?.email || 'admin@meesho.com',
      adminName: req.user?.fullName || 'Super Admin',
      action: 'ORDER_DISPATCH_EMAIL_RESENT',
      targetType: 'ORDER',
      targetId: id,
      details: `Manually resent dispatch email to ${result.sentTo} (AWB: ${result.awb || 'N/A'})`
    });

    return res.status(200).json({
      success: true,
      message: `Dispatch alert email successfully sent to ${result.sentTo}`,
      data: result
    });
  } catch (error) {
    console.error('Error in resendAdminOrderDispatchEmail:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to resend dispatch email',
      error: error.message
    });
  }
};

/**
 * 6. ADMIN MANUAL RESEND: Out for Delivery OTP Email
 * POST /api/v1/admin-orders/:id/resend-delivery-otp
 */
export const resendAdminOrderDeliveryOtp = async (req, res) => {
  try {
    const { id } = req.params;
    const { customEmail, otp, recipientName, slotLabel } = req.body;

    const result = await sendOrderOutForDeliveryEmail({
      orderId: id,
      otp,
      customEmail,
      recipientName,
      slotLabel
    });

    if (!result.success) {
      return res.status(400).json(result);
    }

    await logAdminAction({
      adminEmail: req.user?.email || 'admin@meesho.com',
      adminName: req.user?.fullName || 'Super Admin',
      action: 'ORDER_DELIVERY_OTP_RESENT',
      targetType: 'ORDER',
      targetId: id,
      details: `Manually resent delivery OTP email to ${result.sentTo} (OTP: ${result.otp})`
    });

    return res.status(200).json({
      success: true,
      message: `Delivery OTP email successfully sent to ${result.sentTo} (OTP: ${result.otp})`,
      data: result
    });
  } catch (error) {
    console.error('Error in resendAdminOrderDeliveryOtp:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to resend delivery OTP email',
      error: error.message
    });
  }
};
