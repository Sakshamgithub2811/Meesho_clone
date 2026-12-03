import prisma from '../config/prisma.js';

/**
 * Log a Store Staff Action to PostgreSQL store_audit_logs table
 */
export async function logStoreStaffAction({
  storeId,
  staffId = null,
  staffName = 'Staff Member',
  staffRole = 'STAFF',
  action = 'ACTION',
  resourceType = 'GENERAL',
  resourceId = null,
  description = '',
  metadata = {},
}) {
  if (!storeId) return;
  try {
    const id = `audit_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    await prisma.$executeRawUnsafe(
      `INSERT INTO store_audit_logs (
        id, store_id, staff_id, staff_name, staff_role, action, resource_type, resource_id, description, metadata, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, NOW())`,
      id,
      storeId,
      staffId,
      staffName || 'Staff Member',
      staffRole || 'STAFF',
      action,
      resourceType,
      resourceId,
      description,
      JSON.stringify(metadata)
    );
  } catch (err) {
    console.warn('Failed to record staff audit log:', err.message);
  }
}

/**
 * Retrieve recent staff activity audit logs for a store
 */
export async function getStoreAuditLogs(storeId, limit = 50) {
  if (!storeId) return [];
  try {
    const rows = await prisma.$queryRawUnsafe(
      `SELECT 
        id,
        store_id AS "storeId",
        staff_id AS "staffId",
        staff_name AS "staffName",
        staff_role AS "staffRole",
        action,
        resource_type AS "resourceType",
        resource_id AS "resourceId",
        description,
        metadata,
        created_at AS "createdAt"
      FROM store_audit_logs
      WHERE store_id = $1
      ORDER BY created_at DESC
      LIMIT $2`,
      storeId,
      Number(limit) || 50
    );
    return rows;
  } catch (err) {
    console.warn('Failed to fetch store audit logs:', err.message);
    return [];
  }
}
