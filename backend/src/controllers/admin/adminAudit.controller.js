import prisma from '../../config/prisma.js';

/**
 * 1. GET ALL ADMIN ACTIVITY AUDIT LOGS
 * Supports query params: ?category=PRODUCT&search=Saksham
 * Route: GET /api/v1/admin-audit
 */
export const getAuditLogs = async (req, res) => {
  try {
    const { category, search, limit } = req.query || {};
    const where = {};

    if (category && String(category).trim().toUpperCase() !== 'ALL') {
      where.targetType = {
        equals: String(category).trim(),
        mode: 'insensitive',
      };
    }

    if (search && String(search).trim()) {
      const q = String(search).trim();
      where.OR = [
        { adminName: { contains: q, mode: 'insensitive' } },
        { adminEmail: { contains: q, mode: 'insensitive' } },
        { action: { contains: q, mode: 'insensitive' } },
        { details: { contains: q, mode: 'insensitive' } },
      ];
    }

    const parsedLimit = Number.parseInt(limit, 10);
    const take = Number.isFinite(parsedLimit) && parsedLimit > 0 ? Math.min(parsedLimit, 500) : 500;

    const [logs, totalCount] = await Promise.all([
      prisma.adminAuditLog.findMany({
        where,
        orderBy: { timestamp: 'desc' },
        take,
      }),
      typeof prisma.adminAuditLog.count === 'function'
        ? prisma.adminAuditLog.count({ where })
        : Promise.resolve(null),
    ]);

    return res.status(200).json({
      success: true,
      data: logs,
      totalCount: totalCount !== null ? totalCount : logs.length,
    });
  } catch (error) {
    console.error('Error fetching audit logs:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};
