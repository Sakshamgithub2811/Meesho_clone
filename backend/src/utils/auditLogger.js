import prisma from '../config/prisma.js';

/**
 * Global Admin Activity Audit Logger
 * Records administrative operations in PostgreSQL (`admin_audit_logs`) for security compliance and oversight.
 * Never throws if DB logging fails cleanly so primary operations are not disrupted.
 */
export async function logAdminAction(
  {
    adminEmail = 'admin@meesho.com',
    adminName = 'Admin',
    action = 'GENERAL_ACTION',
    targetType = 'GENERAL',
    targetId = null,
    details = '',
    ipAddress = '127.0.0.1',
  } = {},
  prismaClient = prisma
) {
  try {
    if (!prismaClient?.adminAuditLog?.create) {
      return null;
    }

    const record = await prismaClient.adminAuditLog.create({
      data: {
        adminEmail: String(adminEmail || 'admin@meesho.com'),
        adminName: String(adminName || 'Admin'),
        action: String(action || 'GENERAL_ACTION'),
        targetType: String(targetType || 'GENERAL'),
        targetId: targetId != null ? String(targetId) : null,
        details: String(details || ''),
        ipAddress: String(ipAddress || '127.0.0.1'),
        timestamp: new Date(),
      },
    });

    return record;
  } catch (err) {
    console.warn('Audit logger warning:', err.message);
    return null;
  }
}
