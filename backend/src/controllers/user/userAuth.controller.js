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
import { assertConsumerPortalRole } from '../../middlewares/ownership.middleware.js';

const MAX_LOGIN_OTP_ATTEMPTS = 5;
const loginOtpAttemptKey = (email) => `login_otp:${email}`;

async function clearLoginOtpRecords(cleanEmail) {
  await prisma.loginOtp.delete({ where: { email: cleanEmail } }).catch(() => {});
  await prisma.codOtpVerification
    ?.delete?.({ where: { lookupKey: loginOtpAttemptKey(cleanEmail) } })
    .catch(() => {});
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
    const authContext = await authenticateLoginToken(req, res);
    if (!authContext) return;
    const { email, fullName } = req.body || {};
    const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
    if (!cleanEmail || cleanEmail !== authContext.tokenEmail || authContext.verified.authSource !== 'firebase') {
      return res.status(403).json({ success: false, error: 'A matching Firebase signup session is required' });
    }

    const allowed = await prisma.$transaction(async (tx) => {
      const lookupKey = `verification-email:${authContext.uid}`;
      const now = new Date();
      const existing = await tx.codOtpVerification.findUnique({ where: { lookupKey } });
      if (existing && now.getTime() - new Date(existing.lastSentAt).getTime() < 45_000) return false;
      await tx.codOtpVerification.upsert({
        where: { lookupKey },
        create: { lookupKey, email: cleanEmail, otp: '', lastSentAt: now, expiresAt: new Date(now.getTime() + 45_000) },
        update: { lastSentAt: now, expiresAt: new Date(now.getTime() + 45_000) },
      });
      return true;
    }, { isolationLevel: 'Serializable' });
    if (!allowed) return res.status(429).json({ success: false, error: 'Wait before requesting another verification email' });

    const authInstance = typeof admin?.auth === 'function' ? admin.auth() : admin?.auth;
    if (authInstance?.generateEmailVerificationLink) {
      const verificationLink = await authInstance.generateEmailVerificationLink(cleanEmail);
      const result = await sendVerificationEmail({
        email: cleanEmail,
        name: fullName || cleanEmail.split('@')[0],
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

    if (!assertConsumerPortalRole(res, profile, 'User Login')) return;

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
    const { email } = req.body || {};
    if (!email || typeof email !== 'string' || !email.trim()) {
      return res.status(400).json({ error: "Email address is required" });
    }

    const cleanEmail = email.toLowerCase().trim();
    // 6-digit numeric OTP
    const otp = crypto.randomInt(100000, 1000000).toString();
    const expiresAt = Date.now() + 10 * 60 * 1000; // 10 minutes

    let fullName = "MShoppy Customer";
    try {
      const user = await prisma.profile.findFirst({
        where: { email: { equals: cleanEmail, mode: 'insensitive' } }
      });
      if (user?.fullName) fullName = user.fullName;
    } catch (e) {}

    const allowed = await prisma.$transaction(async (tx) => {
      const existing = await tx.loginOtp.findUnique({ where: { email: cleanEmail } });
      if (existing?.createdAt && Date.now() - new Date(existing.createdAt).getTime() < 45_000) return false;
      await tx.loginOtp.upsert({
        where: { email: cleanEmail },
        update: { otp, fullName, expiresAt: BigInt(expiresAt), createdAt: new Date() },
        create: { email: cleanEmail, otp, fullName, expiresAt: BigInt(expiresAt) },
      });
      return true;
    }, { isolationLevel: 'Serializable' });
    if (!allowed) return res.status(429).json({ success: false, error: 'Wait before requesting another login code' });

    // Track OTP attempts cleanly in cod_otp_verifications without altering login_otps schema
    try {
      if (prisma.codOtpVerification?.upsert) {
        const key = loginOtpAttemptKey(cleanEmail);
        await prisma.codOtpVerification.upsert({
          where: { lookupKey: key },
          update: {
            email: cleanEmail,
            otp,
            expiresAt: new Date(expiresAt),
            lastSentAt: new Date(),
            attempts: 0,
            verified: false,
          },
          create: {
            lookupKey: key,
            email: cleanEmail,
            otp,
            expiresAt: new Date(expiresAt),
            lastSentAt: new Date(),
            attempts: 0,
            verified: false,
          },
        });
      }
    } catch (_) {}

    const emailRes = await sendLoginOtpEmail({
      email: cleanEmail,
      name: fullName,
      otp
    });

    return res.status(200).json({
      success: true,
      message: `Login OTP dispatched to ${cleanEmail}`,
      emailSent: emailRes?.success || false,
      devOtp: process.env.NODE_ENV === 'test' ? otp : undefined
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

    // 1. Fetch from durable PostgreSQL storage via Prisma LoginOtp
    try {
      const row = await prisma.loginOtp.findUnique({
        where: { email: cleanEmail },
      });
      if (row) {
        record = {
          otp: String(row.otp).trim(),
          expiresAt: Number(row.expiresAt),
          fullName: row.fullName,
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
      await clearLoginOtpRecords(cleanEmail);
      return res.status(400).json({ 
        error: "This OTP has expired. Please request a fresh OTP code." 
      });
    }

    const attemptKey = loginOtpAttemptKey(cleanEmail);
    let attemptRecord = null;
    let currentAttempts = 0;
    try {
      attemptRecord = await prisma.codOtpVerification?.findUnique?.({ where: { lookupKey: attemptKey } });
      currentAttempts = Number(attemptRecord?.attempts || 0);
      if (currentAttempts >= MAX_LOGIN_OTP_ATTEMPTS) {
        await clearLoginOtpRecords(cleanEmail);
        return res.status(429).json({
          error: "Too many invalid OTP attempts. Please request a fresh OTP code."
        });
      }
    } catch (_) {}

    if (record.otp !== otp.toString().trim()) {
      const nextAttempts = currentAttempts + 1;
      try {
        if (nextAttempts >= MAX_LOGIN_OTP_ATTEMPTS) {
          await clearLoginOtpRecords(cleanEmail);
          return res.status(429).json({
            error: "Too many invalid OTP attempts. Please request a fresh OTP code."
          });
        }
        if (attemptRecord) {
          await prisma.codOtpVerification?.update?.({
            where: { lookupKey: attemptKey },
            data: { attempts: { increment: 1 } },
          }).catch(() => {});
        } else {
          await prisma.codOtpVerification?.upsert?.({
            where: { lookupKey: attemptKey },
            update: { attempts: { increment: 1 } },
            create: {
              lookupKey: attemptKey,
              email: cleanEmail,
              otp: record.otp,
              expiresAt: new Date(record.expiresAt),
              attempts: 1,
              verified: false,
            },
          }).catch(() => {});
        }
      } catch (_) {}
      return res.status(400).json({ 
        error: "Invalid OTP code. Please enter the correct 6-digit code sent to your email." 
      });
    }

    // OTP Verified! Clear it from DB
    await clearLoginOtpRecords(cleanEmail);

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

      if (profile && !assertConsumerPortalRole(res, profile, 'Email OTP Login')) {
        return;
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
