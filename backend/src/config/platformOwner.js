export function getPlatformOwnerEmail() {
  return process.env.PLATFORM_OWNER_EMAIL?.trim().toLowerCase() || '';
}

export function isPlatformOwnerEmail(email) {
  const ownerEmail = getPlatformOwnerEmail();
  return Boolean(ownerEmail && typeof email === 'string' && email.trim().toLowerCase() === ownerEmail);
}
