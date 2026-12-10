import crypto from 'node:crypto';
import prisma from '../config/prisma.js';
import {
  initiateCallBridge,
  getCallSession,
  terminateCallBridge,
  generateTwilioVoiceResponse,
  maskPhoneNumber,
  getVirtualPilotNumber
} from '../services/telephony.service.js';
import {
  requireAuthenticatedUser,
  isAdminUser,
} from '../middlewares/ownership.middleware.js';

function verifyTwilioWebhookSignature(req) {
  const authToken = typeof process.env.TWILIO_AUTH_TOKEN === 'string' ? process.env.TWILIO_AUTH_TOKEN.trim() : '';
  if (!authToken) return false;
  const incomingSig = req.headers?.['x-twilio-signature'];
  if (typeof incomingSig !== 'string' || !incomingSig.trim()) return false;

  const proto = req.headers?.['x-forwarded-proto'] || req.protocol || 'https';
  const host = req.headers?.['x-forwarded-host'] || req.get?.('host') || '';
  const url = `${proto}://${host}${req.originalUrl || req.url || ''}`;
  let data = url;
  if (req.body && typeof req.body === 'object' && !Array.isArray(req.body)) {
    const keys = Object.keys(req.body).sort();
    for (const k of keys) {
      data += `${k}${req.body[k]}`;
    }
  }
  const expected = crypto.createHmac('sha1', authToken).update(data).digest('base64');
  const expectedBuf = Buffer.from(expected, 'utf8');
  const actualBuf = Buffer.from(incomingSig.trim(), 'utf8');
  return expectedBuf.length === actualBuf.length && crypto.timingSafeEqual(expectedBuf, actualBuf);
}

/**
 * Controller to initiate secure call bridge between driver and customer
 * POST /api/v1/telephony/initiate-call
 */
export const initiateSecureCall = async (req, res) => {
  try {
    const callerId = requireAuthenticatedUser(req, res);
    if (!callerId) return;

    const { orderId, driverId } = req.body || {};
    if (typeof orderId !== 'string' || !orderId.trim() || orderId.length > 128) {
      return res.status(400).json({ success: false, message: 'A valid order ID is required' });
    }
    const admin = isAdminUser(req) && req.adminPermissions?.includes('ALL');
    const boundDriverId = admin && typeof driverId === 'string' ? driverId : callerId;
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      select: {
        orderStatus: true,
        deliveryTask: { select: { driverId: true } },
        logisticsShipments: { where: { isDeleted: false, isReverse: false }, select: { assignedDriverId: true } },
      },
    });
    if (!order) return res.status(404).json({ success: false, message: 'Order not found' });
    const assigned = order.logisticsShipments.length
      ? order.logisticsShipments.some((shipment) => shipment.assignedDriverId === boundDriverId)
      : order.deliveryTask?.driverId === boundDriverId;
    if (!assigned || ['DELIVERED', 'CANCELLED', 'RETURNED', 'REFUNDED'].includes(order.orderStatus)) {
      return res.status(403).json({ success: false, message: 'An active delivery assignment is required' });
    }
    const rider = await prisma.profile.findUnique({
      where: { id: boundDriverId },
      select: { phone: true, fullName: true, isActive: true, isDeleted: true },
    });
    const phone = rider?.phone?.replace(/[\s()-]/g, '');
    if (!rider?.isActive || rider.isDeleted || !/^\+?\d{10,15}$/.test(phone || '')) {
      return res.status(409).json({ success: false, message: 'The assigned rider needs a valid registered phone' });
    }

    const result = await initiateCallBridge({
      orderId,
      callerId,
      driverId: boundDriverId,
      driverPhone: phone,
      driverName: rider.fullName || 'Delivery Partner'
    });

    return res.status(200).json({
      success: true,
      message: 'Secure call bridge initialized successfully',
      data: result
    });
  } catch (err) {
    console.error('Telephony controller initiation error:', err.message);
    return res.status(500).json({
      success: false,
      message: 'Failed to initiate secure call bridge',
      error: err.message
    });
  }
};

/**
 * Get active session status for a delivery order
 * GET /api/v1/telephony/session/:id
 */
export const getActiveSession = (req, res) => {
  try {
    const callerId = requireAuthenticatedUser(req, res);
    if (!callerId) return;

    const { id } = req.params;
    const session = getCallSession(id);

    if (!session) {
      return res.status(404).json({
        success: false,
        message: 'No active call session found for this reference'
      });
    }

    if (!isAdminUser(req) && session.callerId !== callerId && session.driverId !== callerId) {
      return res.status(403).json({
        success: false,
        error: 'Forbidden: You do not have permission to view this call session'
      });
    }

    return res.status(200).json({
      success: true,
      data: session
    });
  } catch (err) {
    return res.status(500).json({
      success: false,
      message: 'Error retrieving call session',
      error: err.message
    });
  }
};

/**
 * Terminate a call bridge session
 * POST /api/v1/telephony/terminate
 */
export const terminateSession = (req, res) => {
  try {
    const callerId = requireAuthenticatedUser(req, res);
    if (!callerId) return;

    const { orderId } = req.body || {};
    const session = getCallSession(orderId);
    if (session && !isAdminUser(req) && session.callerId !== callerId && session.driverId !== callerId) {
      return res.status(403).json({
        success: false,
        error: 'Forbidden: You do not have permission to terminate this call session'
      });
    }

    const terminated = terminateCallBridge(orderId);

    return res.status(200).json({
      success: true,
      message: terminated ? 'Call bridge session terminated' : 'Session not found or already closed'
    });
  } catch (err) {
    return res.status(500).json({
      success: false,
      message: 'Error terminating call session',
      error: err.message
    });
  }
};

/**
 * Twilio Voice Webhook Handler
 * POST /api/v1/telephony/webhook/twilio-voice
 */
export const handleTwilioVoiceWebhook = (req, res) => {
  try {
    if (!verifyTwilioWebhookSignature(req)) {
      return res.status(403).json({ success: false, error: 'Invalid Twilio webhook signature' });
    }
    const sessionId = req.query.sessionId;
    const from = req.body.From || req.query.From;
    const to = req.body.To || req.query.To;

    const xml = generateTwilioVoiceResponse({ sessionId, from, to });
    res.type('text/xml');
    return res.send(xml);
  } catch (err) {
    console.error('Twilio voice webhook error:', err.message);
    res.type('text/xml');
    return res.send(`<?xml version="1.0" encoding="UTF-8"?><Response><Say>An error occurred connecting your call.</Say></Response>`);
  }
};

/**
 * General Telephony System Info / Pilot Number
 * GET /api/v1/telephony/info
 */
export const getTelephonyInfo = (req, res) => {
  return res.status(200).json({
    success: true,
    data: {
      provider: process.env.TELEPHONY_PROVIDER || 'simulator',
      virtualPilotNumber: getVirtualPilotNumber(),
      callRecordingEnabled: true,
      numberMaskingActive: true,
      autoExpiryMinutes: 45
    }
  });
};
