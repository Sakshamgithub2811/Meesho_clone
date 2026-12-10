const HTML_ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => HTML_ENTITIES[character]);
}

export function normalizeEmail(value) {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return email.length <= 254 && /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(email)
    ? email
    : '';
}

const SHIPPING_FIELDS = {
  name: 120, fullName: 120, phone: 24, mobileNumber: 24, phoneNumber: 24,
  pincode: 12, postalCode: 12, pin: 12, addressLine: 300, addressLine1: 300, addressLine2: 300,
  address: 300, street: 300, details: 500, city: 100, state: 100, district: 100,
  landmark: 150, houseNo: 100, area: 150, type: 24, addressType: 24, email: 254,
};

// Checkout accepts only postal/contact data. Pricing, fulfillment and payment
// metadata are added by the owning backend workflow.
export function normalizeShippingAddress(input) {
  let address = input;
  if (typeof address === 'string') {
    try {
      address = JSON.parse(address);
    } catch {
      return null;
    }
  }
  if (!address || typeof address !== 'object' || Array.isArray(address)) return null;

  const result = {};
  for (const [field, maxLength] of Object.entries(SHIPPING_FIELDS)) {
    const value = address[field];
    if (value === undefined || value === null) continue;
    if (typeof value !== 'string' || value.length > maxLength || /[\x00-\x1f\x7f]/.test(value)) return null;
    result[field] = value.trim();
  }
  if (result.email && !normalizeEmail(result.email)) return null;
  return result;
}
