import crypto from 'node:crypto';
import prisma from '../../config/prisma.js';
import admin from '../../config/firebaseAdmin.js';
import { sendVerificationEmail, sendLoginOtpEmail } from '../../utils/emailTemplates.js';
import {
  signServerToken,
  signOptionalServerToken,
  authenticateLoginToken,
  resolveLoginProfileByVerifiedToken,
} from '../../utils/tokenVerifier.util.js';

// Ensure PostgreSQL login_otps table exists for durable multi-instance Serverless OTP storage
let isOtpTableReady = false;
async function ensureOtpTable() {
  if (isOtpTableReady) return;
  try {
    await prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS login_otps (
        email VARCHAR(255) PRIMARY KEY,
        otp VARCHAR(10) NOT NULL,
        full_name VARCHAR(255),
        expires_at BIGINT NOT NULL,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );
    `);
    isOtpTableReady = true;
  } catch (err) {
    console.warn("ensureOtpTable warning:", err.message);
  }
}

// 1. REGISTER USER / CUSTOMER
export const registerUser = async (req, res) => {
  try {
    const authCtx = await authenticateLoginToken(req, res);
    if (!authCtx) return;

    const { fullName, phone } = req.body || {};
    const firebaseUid = authCtx.uid;
    const email = authCtx.tokenEmail;

    if (!email) {
      return res.status(400).json({ error: "Verified email is required in authentication token" });
    }

    let profile;
    try {
      profile = await prisma.profile.findFirst({
        where: { id: { in: authCtx.candidateIds } },
        include: { wallet: true }
      });

      if (!profile) {
        const emailConflict = await prisma.profile.findFirst({
          where: { email: { equals: email, mode: 'insensitive' } },
        });
        if (emailConflict) {
          return res.status(400).json({ error: "An account with this email is already registered. Please login." });
        }

        profile = await prisma.profile.create({
          data: {
            id: firebaseUid,
            email,
            phone: phone || null,
            role: "CUSTOMER",
            fullName: fullName || "MShoppy Customer",
            wallet: {
              create: {
                balance: 0.0,
                pending: 0.0
              }
            }
          },
          include: {
            wallet: true
          }
        });
      }
    } catch (dbError) {
      console.error("Prisma DB error during user register:", dbError.message);
      return res.status(500).json({ 
        error: "Database error during registration. User profile could not be created." 
      });
    }

    // Automatically send high-impact, branded Meesho HTML Verification Email
    try {
      const authInstance = typeof admin?.auth === 'function' ? admin.auth() : admin?.auth;
      if (authInstance?.generateEmailVerificationLink) {
        const verificationLink = await authInstance.generateEmailVerificationLink(email);
        const emailRes = await sendVerificationEmail({
          email,
          name: fullName || profile.fullName || email.split('@')[0],
          verificationLink
        });
        console.log(`✨ Designed verification email successfully sent to ${email}:`, emailRes);
      } else {
        console.warn("Firebase Admin auth instance not available for email link generation");
      }
    } catch (emailErr) {
      console.error("Could not dispatch custom branded verification email:", emailErr.message);
    }

    return res.status(201).json({ 
      success: true, 
      message: 'User Registered Successfully. Branded verification email dispatched.', 
      user: profile 
    });

  } catch (error) {
    console.error("Register User Error:", error);
    return res.status(500).json({ error: error.message });
  }
};

// 2. RESEND BRANDED VERIFICATION EMAIL
export const resendVerificationEmail = async (req, res) => {
  try {
    const { email, fullName } = req.body;
    if (!email) {
      return res.status(400).json({ error: "Email is required" });
    }

    const authInstance = typeof admin?.auth === 'function' ? admin.auth() : admin?.auth;
    if (authInstance?.generateEmailVerificationLink) {
      const verificationLink = await authInstance.generateEmailVerificationLink(email);
      const result = await sendVerificationEmail({
        email,
        name: fullName || email.split('@')[0],
        verificationLink
      });

      if (result.success) {
        return res.status(200).json({
          success: true,
          message: "Branded verification email resent successfully"
        });
      } else {
        return res.status(500).json({
          success: false,
          error: result.error || "Failed to deliver email"
        });
      }
    } else {
      return res.status(500).json({ error: "Firebase Admin is not configured" });
    }
  } catch (err) {
    console.error("Resend verification error:", err);
    return res.status(500).json({ error: err.message });
  }
};

// 3. LOGIN USER / CUSTOMER (DIRECT EMAIL & PASSWORD LOGIN - NO OTP REQUIRED)
export const loginUser = async (req, res) => {
  try {
    const authCtx = await authenticateLoginToken(req, res);
    if (!authCtx) return;

    const firebaseUid = authCtx.uid;
    const cleanEmail = authCtx.tokenEmail;
    let profile;
    try {
      profile = await resolveLoginProfileByVerifiedToken(prisma, authCtx, {
        include: { wallet: true },
      });

      if (!profile) {
        if (!cleanEmail) {
          return res.status(400).json({ error: "Verified email is required to provision user profile" });
        }

        const emailConflict = await prisma.profile.findFirst({
          where: { email: { equals: cleanEmail, mode: 'insensitive' } },
        });
        if (emailConflict) {
          return res.status(403).json({
            error: "Email address is already registered to another account. Please verify your email or login with that account."
          });
        }

        // Auto-provision if user exists in Firebase but not in DB yet
        profile = await prisma.profile.create({
          data: {
            id: firebaseUid,
            email: cleanEmail,
            role: "CUSTOMER",
            fullName: cleanEmail.split('@')[0] || "MShoppy Customer",
            wallet: {
              create: {
                balance: 0.0,
                pending: 0.0
              }
            }
          },
          include: {
            wallet: true
          }
        });
      }
    } catch (dbError) {
      console.error("Prisma DB error during user login:", dbError.message);
      return res.status(500).json({ 
        error: "Database error during login. Unable to verify user profile." 
      });
    }

    if (profile.isDeleted === true || profile.isActive === false) {
      return res.status(403).json({
        success: false,
        error: "Your account has been deactivated by administrator. Please contact customer support."
      });
    }

    const token = signOptionalServerToken({
      uid: profile.id,
      sub: profile.id,
      email: profile.email || undefined,
      role: profile.role,
    });

    return res.status(200).json({ 
      success: true, 
      message: 'User Login Success', 
      ...(token ? { token } : {}),
      user: profile 
    });

  } catch (error) {
    console.error("Login User Error:", error);
    return res.status(500).json({ error: error.message });
  }
};

// 4. SEND LOGIN OTP TO USER EMAIL
export const sendLoginOtp = async (req, res) => {
  try {
    const { email } = req.body;
    if (!email) {
      return res.status(400).json({ error: "Email address is required" });
    }

    const cleanEmail = email.toLowerCase().trim();
    // 6-digit numeric OTP
    const otp = Math.floor(100000 + Math.random() * 900000).toString();
    const expiresAt = Date.now() + 10 * 60 * 1000; // 10 minutes

    let fullName = "MShoppy Customer";
    try {
      const user = await prisma.profile.findFirst({
        where: { email: { equals: cleanEmail, mode: 'insensitive' } }
      });
      if (user?.fullName) fullName = user.fullName;
    } catch (e) {}

    // 1. Durable PostgreSQL storage (persists across all Vercel Serverless containers & cold starts)
    await ensureOtpTable();
    try {
      await prisma.$executeRawUnsafe(`
        INSERT INTO login_otps (email, otp, full_name, expires_at)
        VALUES ($1, $2, $3, $4)
        ON CONFLICT (email) DO UPDATE
        SET otp = EXCLUDED.otp, expires_at = EXCLUDED.expires_at, full_name = EXCLUDED.full_name, created_at = CURRENT_TIMESTAMP;
      `, cleanEmail, otp, fullName, BigInt(expiresAt));
    } catch (dbErr) {
      console.error("DB login_otps save failed:", dbErr.message);
      return res.status(500).json({ error: "Failed to store login OTP. Database is unavailable." });
    }

    const emailRes = await sendLoginOtpEmail({
      email: cleanEmail,
      name: fullName,
      otp
    });

    console.log(`🔐 Login OTP generated for ${cleanEmail}: ${otp}`);

    return res.status(200).json({
      success: true,
      message: `Login OTP dispatched to ${cleanEmail}`,
      emailSent: emailRes?.success || false,
      devOtp: process.env.NODE_ENV !== 'production' ? otp : undefined
    });
  } catch (error) {
    console.error("sendLoginOtp Error:", error);
    return res.status(500).json({ error: error.message });
  }
};

// 5. VERIFY LOGIN OTP
export const verifyLoginOtp = async (req, res) => {
  try {
    const { email, otp } = req.body || {};
    if (!email || !otp) {
      return res.status(400).json({ error: "Email and OTP are required" });
    }

    if (!process.env.JWT_SECRET || !process.env.JWT_SECRET.trim()) {
      return res.status(500).json({
        success: false,
        error: "Server authentication is not configured (JWT_SECRET missing)."
      });
    }

    const cleanEmail = email.toLowerCase().trim();
    let record = null;

    // 1. Fetch from durable PostgreSQL storage first (handles serverless cold starts across any container)
    await ensureOtpTable();
    try {
      const rows = await prisma.$queryRawUnsafe(
        'SELECT * FROM login_otps WHERE email = $1',
        cleanEmail
      );
      if (Array.isArray(rows) && rows.length > 0) {
        record = {
          otp: String(rows[0].otp).trim(),
          expiresAt: Number(rows[0].expires_at),
          fullName: rows[0].full_name
        };
      }
    } catch (dbErr) {
      console.error("DB login_otps query failed:", dbErr.message);
      return res.status(500).json({ error: "Failed to verify OTP. Database unavailable." });
    }

    if (!record) {
      return res.status(400).json({ 
        error: "No active OTP request found. Please request a new OTP code." 
      });
    }

    if (Date.now() > record.expiresAt) {
      try {
        await prisma.$executeRawUnsafe('DELETE FROM login_otps WHERE email = $1', cleanEmail);
      } catch (_) {}
      return res.status(400).json({ 
        error: "This OTP has expired. Please request a fresh OTP code." 
      });
    }

    if (record.otp !== otp.toString().trim()) {
      return res.status(400).json({ 
        error: "Invalid OTP code. Please enter the correct 6-digit code sent to your email." 
      });
    }

    // OTP Verified! Clear it from DB
    try {
      await prisma.$executeRawUnsafe('DELETE FROM login_otps WHERE email = $1', cleanEmail);
    } catch (_) {}

    let profile;
    try {
      const candidates = await prisma.profile.findMany({
        where: { email: { equals: cleanEmail, mode: 'insensitive' } },
        include: { wallet: true }
      });

      if (candidates.length > 0) {
        candidates.sort((a, b) => {
          const aGhost = a.id.startsWith('customer_') ? 1 : 0;
          const bGhost = b.id.startsWith('customer_') ? 1 : 0;
          return aGhost - bGhost;
        });
        profile = candidates[0];
      }

      if (profile) {
        const roleUpper = String(profile.role || '').toUpperCase();
        if (roleUpper === 'ADMIN' || roleUpper === 'SUPER_ADMIN') {
          return res.status(403).json({
            success: false,
            error: "Forbidden: Admin accounts cannot sign in via passwordless email OTP."
          });
        }
        if (profile.isDeleted === true || profile.isActive === false) {
          return res.status(403).json({
            success: false,
            error: "Your account has been deactivated. Please contact customer support."
          });
        }
      }

      if (!profile) {
        const generatedId = `customer_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
        profile = await prisma.profile.create({
          data: {
            id: generatedId,
            email: cleanEmail,
            role: "CUSTOMER",
            fullName: record.fullName || cleanEmail.split('@')[0],
            wallet: {
              create: { balance: 0.0, pending: 0.0 }
            }
          },
          include: { wallet: true }
        });
      }
    } catch (dbError) {
      console.error("Prisma error during OTP login profile resolution:", dbError.message);
      return res.status(500).json({ error: "Database error while verifying login session." });
    }

    const token = signServerToken({
      uid: profile.id,
      sub: profile.id,
      email: profile.email || undefined,
      role: profile.role,
    });

    return res.status(200).json({
      success: true,
      message: "Login OTP verified successfully",
      token,
      user: profile
    });
  } catch (error) {
    console.error("verifyLoginOtp Error:", error);
    return res.status(500).json({ error: error.message });
  }
};
