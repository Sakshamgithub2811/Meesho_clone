import 'dotenv/config';
import bcrypt from 'bcryptjs';
import prisma from '../src/config/prisma.js';
import { auth as firebaseAuth } from '../src/config/firebaseAdmin.js';

const ALL_SUPER_ADMIN_PERMISSIONS = [
  'ALL',
  'overview',
  'inventory',
  'add-product',
  'orders',
  'finance',
  'dropship',
  'returns',
  'reviews',
  'kyc',
  'analytics',
  'profile',
  'staff',
  'super-admin',
];

async function run() {
  const email = (process.env.SUPPLIER_SUPER_ADMIN_EMAIL || 'mehakbhargava02@gmail.com').trim().toLowerCase();
  const password = process.env.SUPPLIER_SUPER_ADMIN_PASSWORD || '1234567890';
  const fullName = process.env.SUPPLIER_SUPER_ADMIN_NAME || 'Supplier Super Admin';
  const phone = process.env.SUPPLIER_SUPER_ADMIN_PHONE || '9000000001';

  console.log('1. Applying schema columns & singleton partial unique index...');
  await prisma.$executeRawUnsafe(`
    ALTER TABLE profiles
    ADD COLUMN IF NOT EXISTS approval_status VARCHAR(30) DEFAULT 'APPROVED';
  `);
  await prisma.$executeRawUnsafe(`
    ALTER TABLE profiles
    ADD COLUMN IF NOT EXISTS rejection_reason TEXT;
  `);
  await prisma.$executeRawUnsafe(`
    UPDATE profiles SET approval_status = 'APPROVED' WHERE approval_status IS NULL;
  `);
  await prisma.$executeRawUnsafe(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_single_supplier_super_admin
    ON profiles (supplier_role)
    WHERE supplier_role = 'SUPPLIER_SUPER_ADMIN' AND is_deleted = false;
  `);

  console.log('2. Ensuring single SUPPLIER_SUPER_ADMIN profile...');
  const passwordHash = await bcrypt.hash(password, 10);

  // Sync Firebase Auth user if Firebase Admin is configured
  let firebaseUid = null;
  if (firebaseAuth) {
    try {
      const existingFb = await firebaseAuth.getUserByEmail(email).catch(() => null);
      if (existingFb?.uid) {
        await firebaseAuth.updateUser(existingFb.uid, { password, displayName: fullName });
        firebaseUid = existingFb.uid;
      } else {
        const createdFb = await firebaseAuth.createUser({
          email,
          password,
          displayName: fullName,
        });
        firebaseUid = createdFb.uid;
      }
    } catch (fbErr) {
      console.warn('Firebase sync skipped/warning:', fbErr.message);
    }
  }

  const existingSuperAdmins = await prisma.$queryRawUnsafe(`
    SELECT id, email FROM profiles
    WHERE supplier_role = 'SUPPLIER_SUPER_ADMIN' AND is_deleted = false
    LIMIT 1
  `);

  if (existingSuperAdmins && existingSuperAdmins.length > 0) {
    const existing = existingSuperAdmins[0];
    await prisma.$executeRawUnsafe(
      `UPDATE profiles
       SET email = $1,
           full_name = $2,
           store_name = 'MShoppy Supplier HQ',
           phone = $3,
           password_hash = $4,
           role = 'SUPPLIER',
           supplier_role = 'SUPPLIER_SUPER_ADMIN',
           permissions = $5::jsonb,
           approval_status = 'APPROVED',
           is_active = true,
           is_deleted = false,
           parent_supplier_id = NULL,
           updated_at = NOW()
       WHERE id = $6`,
      email,
      fullName,
      phone,
      passwordHash,
      JSON.stringify(ALL_SUPER_ADMIN_PERMISSIONS),
      existing.id
    );
    console.log(`Updated existing singleton SUPPLIER_SUPER_ADMIN (${existing.id})`);
  } else {
    const superAdminId = firebaseUid || 'sup_super_admin_master';
    await prisma.$executeRawUnsafe(
      `INSERT INTO profiles (
        id, email, full_name, store_name, phone, password_hash,
        role, supplier_role, permissions, station, parent_supplier_id,
        approval_status, is_active, is_deleted, created_at, updated_at
      ) VALUES (
        $1, $2, $3, 'MShoppy Supplier HQ', $4, $5,
        'SUPPLIER', 'SUPPLIER_SUPER_ADMIN', $6::jsonb, 'Central Supplier Command', NULL,
        'APPROVED', true, false, NOW(), NOW()
      )
      ON CONFLICT (id) DO UPDATE SET
        email = EXCLUDED.email,
        full_name = EXCLUDED.full_name,
        password_hash = EXCLUDED.password_hash,
        role = 'SUPPLIER',
        supplier_role = 'SUPPLIER_SUPER_ADMIN',
        permissions = EXCLUDED.permissions,
        approval_status = 'APPROVED',
        is_active = true,
        is_deleted = false,
        parent_supplier_id = NULL,
        updated_at = NOW()`,
      superAdminId,
      email,
      fullName,
      phone,
      passwordHash,
      JSON.stringify(ALL_SUPER_ADMIN_PERMISSIONS)
    );
    console.log(`Seeded singleton SUPPLIER_SUPER_ADMIN (${superAdminId})`);
  }

  console.log('Done! Login via /supplier/auth/login with:');
  console.log(`  Email: ${email}`);
  console.log(`  Password: ${password}`);
}

run()
  .catch((err) => {
    console.error('Seed failed:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
