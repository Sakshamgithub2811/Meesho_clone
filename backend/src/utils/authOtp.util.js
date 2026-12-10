import crypto from 'node:crypto';
import { normalizeEmail } from './customerInput.util.js';

const MAX_OTP_ATTEMPTS = 5;
const OTP_TTL_MS = 10 * 60 * 1000;
const inactiveOtp = { ok: false, status: 401, message: 'This OTP is no longer active. Please request a new OTP.' };
const tooManyAttempts = { ok: false, status: 429, message: 'Too many invalid OTP attempts. Please request a new OTP.' };

export function buildAuthOtpKey(channel, value) {
  return `auth:${channel}:${value}`;
}

/**
 * Generate and persist a single-use 6-digit auth OTP in `cod_otp_verifications`.
 * @param {object} prismaClient
 * @param {{ email?: string, phone?: string }} target
 */
export async function issueStoredAuthOtp(prismaClient, { email = '', phone = '' } = {}) {
  const cleanEmail = normalizeEmail(email);
  const cleanPhone = phone ? String(phone).replace(/\D/g, '').slice(-10) : '';

  if (!cleanEmail && cleanPhone.length !== 10) {
    throw new Error('Valid email or 10-digit phone is required to issue auth OTP');
  }

  const channel = cleanEmail ? 'email' : 'phone';
  const value = cleanEmail || cleanPhone;
  const lookupKey = buildAuthOtpKey(channel, value);
  const otp = crypto.randomInt(100000, 1000000).toString();
  const expiresAt = new Date(Date.now() + OTP_TTL_MS);

  await prismaClient.codOtpVerification.upsert({
    where: { lookupKey },
    update: {
      email: cleanEmail || null,
      phone: cleanPhone || null,
      otp,
      expiresAt,
      lastSentAt: new Date(),
      attempts: 0,
      verified: false,
      verificationToken: null,
    },
    create: {
      lookupKey,
      email: cleanEmail || null,
      phone: cleanPhone || null,
      otp,
      expiresAt,
      lastSentAt: new Date(),
      attempts: 0,
      verified: false,
    },
  });

  return { otp, channel, value, lookupKey, expiresAt };
}

async function verifyCodOtpRecord(prismaClient, lookupKey, inputOtp, channel, value) {
  const record = await prismaClient.codOtpVerification?.findUnique({
    where: { lookupKey },
  });

  if (!record) return null;
  const challenge = { lookupKey, otp: record.otp, expiresAt: record.expiresAt };

  if (Date.now() > new Date(record.expiresAt).getTime()) {
    await prismaClient.codOtpVerification.deleteMany({ where: challenge });
    return { ok: false, status: 401, message: 'This OTP has expired. Please request a new OTP.' };
  }

  if ((record.attempts || 0) >= MAX_OTP_ATTEMPTS) {
    await prismaClient.codOtpVerification.deleteMany({ where: { ...challenge, attempts: { gte: MAX_OTP_ATTEMPTS } } });
    return tooManyAttempts;
  }

  if (String(record.otp).trim() !== inputOtp) {
    await prismaClient.codOtpVerification.updateMany({
      where: { ...challenge, attempts: { lt: MAX_OTP_ATTEMPTS } },
      data: { attempts: { increment: 1 } },
    });
    return { ok: false, status: 401, message: 'Invalid OTP code. Please enter the correct code.' };
  }

  const consumed = await prismaClient.codOtpVerification.deleteMany({
    where: { ...challenge, attempts: { lt: MAX_OTP_ATTEMPTS } },
  });
  return consumed.count === 1 ? { ok: true, channel, value } : inactiveOtp;
}

export async function verifyLoginOtpsTableRecord(prismaClient, cleanEmail, inputOtp) {
  if (typeof prismaClient?.loginOtp?.findUnique !== 'function') return null;

  const row = await prismaClient.loginOtp.findUnique({ where: { email: cleanEmail } });
  if (!row) return null;
  const challenge = { email: cleanEmail, otp: row.otp, expiresAt: row.expiresAt };

  if (Date.now() > Number(row.expiresAt)) {
    await prismaClient.loginOtp.deleteMany({ where: challenge });
    return { ok: false, status: 401, message: 'This OTP has expired. Please request a new OTP.' };
  }

  const active = { ...challenge, attempts: { lt: MAX_OTP_ATTEMPTS } };
  const locked = { ...challenge, attempts: { gte: MAX_OTP_ATTEMPTS } };
  if (row.attempts >= MAX_OTP_ATTEMPTS) {
    await prismaClient.loginOtp.deleteMany({ where: locked });
    return tooManyAttempts;
  }

  if (String(row.otp).trim() !== inputOtp) {
    await prismaClient.loginOtp.updateMany({ where: active, data: { attempts: { increment: 1 } } });
    const expired = await prismaClient.loginOtp.deleteMany({ where: locked });
    if (expired.count === 1) return tooManyAttempts;
    return { ok: false, status: 401, message: 'Invalid OTP code. Please enter the correct code.' };
  }

  const consumed = await prismaClient.loginOtp.deleteMany({ where: active });
  return consumed.count === 1 ? { ok: true, channel: 'email', value: cleanEmail, fullName: row.fullName } : inactiveOtp;
}

/**
 * Verify a server-stored OTP strictly against the exact channel/value whose OTP matched.
 * Never allows cross-binding an unverified email/phone onto another channel's OTP.
 * @param {object} prismaClient
 * @param {{ email?: string, phone?: string, otp?: string }} params
 */
export async function verifyStoredAuthOtp(prismaClient, { email = '', phone = '', otp = '' } = {}) {
  const inputOtp = typeof otp === 'string' || typeof otp === 'number' ? String(otp).trim() : '';
  if (!/^\d{6}$/.test(inputOtp)) {
    return { ok: false, status: 401, message: 'Authentication token or OTP verification is required.' };
  }

  const cleanEmail = normalizeEmail(email);
  const cleanPhone = phone ? String(phone).replace(/\D/g, '').slice(-10) : '';

  if (cleanEmail && cleanPhone) {
    return {
      ok: false,
      status: 400,
      message: 'Please authenticate using either email or phone for OTP verification, not both.',
    };
  }

  if (cleanPhone.length === 10) {
    const res = await verifyCodOtpRecord(
      prismaClient,
      buildAuthOtpKey('phone', cleanPhone),
      inputOtp,
      'phone',
      cleanPhone
    );
    return res || { ok: false, status: 401, message: 'No active OTP found for this mobile number. Please request an OTP first.' };
  }

  if (cleanEmail && cleanEmail.includes('@')) {
    const codRes = await verifyCodOtpRecord(
      prismaClient,
      buildAuthOtpKey('email', cleanEmail),
      inputOtp,
      'email',
      cleanEmail
    );
    if (codRes) return codRes;

    const loginOtpRes = await verifyLoginOtpsTableRecord(prismaClient, cleanEmail, inputOtp);
    if (loginOtpRes) return loginOtpRes;

    return { ok: false, status: 401, message: 'No active OTP found for this email address. Please request an OTP first.' };
  }

  return { ok: false, status: 400, message: 'Valid email or 10-digit phone is required.' };
}

export default {
  buildAuthOtpKey,
  issueStoredAuthOtp,
  verifyStoredAuthOtp,
};
