import crypto from 'node:crypto';

const MAX_OTP_ATTEMPTS = 5;
const OTP_TTL_MS = 10 * 60 * 1000;

export function buildAuthOtpKey(channel, value) {
  return `auth:${channel}:${value}`;
}

/**
 * Generate and persist a single-use 6-digit auth OTP in `cod_otp_verifications`.
 * @param {object} prismaClient
 * @param {{ email?: string, phone?: string }} target
 */
export async function issueStoredAuthOtp(prismaClient, { email = '', phone = '' } = {}) {
  const cleanEmail = email ? String(email).trim().toLowerCase() : '';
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

  if (Date.now() > new Date(record.expiresAt).getTime()) {
    await prismaClient.codOtpVerification.delete({ where: { lookupKey } }).catch(() => {});
    return { ok: false, status: 401, message: 'This OTP has expired. Please request a new OTP.' };
  }

  if ((record.attempts || 0) >= MAX_OTP_ATTEMPTS) {
    await prismaClient.codOtpVerification.delete({ where: { lookupKey } }).catch(() => {});
    return { ok: false, status: 429, message: 'Too many invalid OTP attempts. Please request a new OTP.' };
  }

  if (String(record.otp).trim() !== inputOtp) {
    await prismaClient.codOtpVerification
      .update({
        where: { lookupKey },
        data: { attempts: { increment: 1 } },
      })
      .catch(() => {});
    return { ok: false, status: 401, message: 'Invalid OTP code. Please enter the correct code.' };
  }

  await prismaClient.codOtpVerification.delete({ where: { lookupKey } }).catch(() => {});
  return { ok: true, channel, value };
}

async function verifyLoginOtpsTableRecord(prismaClient, cleanEmail, inputOtp) {
  if (typeof prismaClient.$queryRawUnsafe !== 'function') return null;

  let rows = [];
  try {
    rows = await prismaClient.$queryRawUnsafe('SELECT * FROM login_otps WHERE email = $1', cleanEmail);
  } catch {
    return null;
  }

  if (!Array.isArray(rows) || rows.length === 0) return null;
  const row = rows[0];

  if (Date.now() > Number(row.expires_at)) {
    await prismaClient.$executeRawUnsafe?.('DELETE FROM login_otps WHERE email = $1', cleanEmail).catch(() => {});
    return { ok: false, status: 401, message: 'This OTP has expired. Please request a new OTP.' };
  }

  if (String(row.otp).trim() !== inputOtp) {
    return { ok: false, status: 401, message: 'Invalid OTP code. Please enter the correct code.' };
  }

  await prismaClient.$executeRawUnsafe?.('DELETE FROM login_otps WHERE email = $1', cleanEmail).catch(() => {});
  return { ok: true, channel: 'email', value: cleanEmail };
}

/**
 * Verify a server-stored OTP strictly against the exact channel/value whose OTP matched.
 * Never allows cross-binding an unverified email/phone onto another channel's OTP.
 * @param {object} prismaClient
 * @param {{ email?: string, phone?: string, otp?: string }} params
 */
export async function verifyStoredAuthOtp(prismaClient, { email = '', phone = '', otp = '' } = {}) {
  const inputOtp = typeof otp === 'string' || typeof otp === 'number' ? String(otp).trim() : '';
  if (!inputOtp) {
    return { ok: false, status: 401, message: 'Authentication token or OTP verification is required.' };
  }

  const cleanEmail = email ? String(email).trim().toLowerCase() : '';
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
