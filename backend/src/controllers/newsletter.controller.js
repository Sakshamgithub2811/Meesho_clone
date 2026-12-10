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
    const page = Math.max(1, parseInt(req.query?.page, 10) || 1);
    const limit = Math.min(200, Math.max(1, parseInt(req.query?.limit, 10) || 50));
    const skip = (page - 1) * limit;
    const where = activeOnly ? { isActive: true } : undefined;

    const [subscribers, total] = await Promise.all([
      prisma.newsletterSubscriber.findMany({
        ...(where ? { where } : {}),
        orderBy: { subscribedAt: 'desc' },
        skip,
        take: limit,
      }),
      typeof prisma.newsletterSubscriber.count === 'function'
        ? prisma.newsletterSubscriber.count(where ? { where } : undefined)
        : Promise.resolve(0),
    ]);

    const resolvedTotal = total || subscribers.length;

    return res.status(200).json({
      success: true,
      count: subscribers.length,
      total: resolvedTotal,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(resolvedTotal / limit)),
      activeCount: subscribers.filter((s) => s.isActive).length,
      subscribers,
    });
  } catch (error) {
    console.error('Error fetching newsletter subscribers:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to retrieve newsletter subscribers',
    });
  }
};
