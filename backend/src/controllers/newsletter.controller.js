import prisma from '../config/prisma.js';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/**
 * Subscribe (or reactivate) an email address for storefront newsletter updates.
 * POST /api/v1/newsletter/subscribe
 */
export const subscribeNewsletter = async (req, res) => {
  try {
    const rawEmail = req.body?.email;
    const cleanEmail = typeof rawEmail === 'string' ? rawEmail.trim().toLowerCase() : '';

    if (!cleanEmail || cleanEmail.length > 254 || !EMAIL_REGEX.test(cleanEmail)) {
      return res.status(400).json({
        success: false,
        message: 'Please provide a valid email address.',
      });
    }

    const rawSource = typeof req.body?.source === 'string' ? req.body.source.trim() : '';
    const cleanSource = rawSource ? rawSource.slice(0, 64) : 'WEB_FOOTER';

    const subscriber = await prisma.newsletterSubscriber.upsert({
      where: { email: cleanEmail },
      update: {
        isActive: true,
        source: cleanSource,
        promoCode: 'WELCOME10',
        subscribedAt: new Date(),
        unsubscribedAt: null,
      },
      create: {
        email: cleanEmail,
        source: cleanSource,
        promoCode: 'WELCOME10',
        isActive: true,
        subscribedAt: new Date(),
      },
    });

    return res.status(200).json({
      success: true,
      message: 'Subscribed successfully! Use code WELCOME10 for 10% off.',
      promoCode: subscriber.promoCode || 'WELCOME10',
      subscriber,
    });
  } catch (error) {
    console.error('Error subscribing to newsletter:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to subscribe to newsletter',
      error: error.message,
    });
  }
};

/**
 * List persisted newsletter subscribers (Admin only).
 * GET /api/v1/newsletter/subscribers
 */
export const getNewsletterSubscribers = async (req, res) => {
  try {
    const activeOnly = String(req.query?.activeOnly || '').toLowerCase() === 'true';
    const subscribers = await prisma.newsletterSubscriber.findMany({
      ...(activeOnly ? { where: { isActive: true } } : {}),
      orderBy: { subscribedAt: 'desc' },
    });

    return res.status(200).json({
      success: true,
      count: subscribers.length,
      activeCount: subscribers.filter((s) => s.isActive).length,
      subscribers,
    });
  } catch (error) {
    console.error('Error fetching newsletter subscribers:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to retrieve newsletter subscribers',
      error: error.message,
    });
  }
};
