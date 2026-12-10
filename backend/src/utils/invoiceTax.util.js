const alphabet = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const indiaStates = new Map(Object.entries({
  'jammu and kashmir': '01', 'himachal pradesh': '02', punjab: '03', chandigarh: '04',
  uttarakhand: '05', haryana: '06', delhi: '07', 'new delhi': '07', rajasthan: '08',
  'uttar pradesh': '09', bihar: '10', sikkim: '11', 'arunachal pradesh': '12', nagaland: '13',
  manipur: '14', mizoram: '15', tripura: '16', meghalaya: '17', assam: '18', 'west bengal': '19',
  jharkhand: '20', odisha: '21', chhattisgarh: '22', 'madhya pradesh': '23', gujarat: '24',
  'dadra and nagar haveli and daman and diu': '26', maharashtra: '27', karnataka: '29', goa: '30',
  lakshadweep: '31', kerala: '32', 'tamil nadu': '33', puducherry: '34',
  'andaman and nicobar islands': '35', telangana: '36', 'andhra pradesh': '37', ladakh: '38',
}));

function invalidInvoice(message) {
  return Object.assign(new Error(message), { statusCode: 422 });
}

export function isValidGstin(gstin) {
  if (typeof gstin !== 'string' || !/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[A-Z0-9]$/.test(gstin) ||
      ![...indiaStates.values()].includes(gstin.slice(0, 2))) return false;

  let sum = 0;
  let weight = 2;
  for (const digit of [...gstin.slice(0, -1)].reverse()) {
    const weighted = alphabet.indexOf(digit) * weight;
    sum += Math.floor(weighted / 36) + weighted % 36;
    weight = weight === 2 ? 1 : 2;
  }
  return alphabet[(36 - sum % 36) % 36] === gstin.at(-1);
}

export function readProductInvoiceClassification(product) {
  const specifications = Array.isArray(product?.specifications) ? product.specifications : [];
  const byLabel = new Map(specifications.map(({ label, value }) => [String(label).trim().toLowerCase(), value]));
  const hsn = String(byLabel.get('hsn') ?? byLabel.get('hsn code') ?? '').trim();
  const rate = String(byLabel.get('gst rate') ?? byLabel.get('gst') ?? '').trim().replace(/%$/, '');
  if (!/^\d{4}(?:\d{2}){0,2}$/.test(hsn) || !/^\d{1,2}(?:\.\d{1,3})?$/.test(rate)) return null;
  return { hsn, rate: Number(rate) };
}

export function buildInvoiceTaxDetails(items, supplier, shipping) {
  const gstin = String(supplier?.gstin || supplier?.gstDetails?.gstin || '').trim().toUpperCase();
  if (!isValidGstin(gstin)) throw invalidInvoice('A valid supplier GSTIN is required for the tax invoice');
  const placeOfSupply = indiaStates.get(String(shipping.state || '').trim().toLowerCase().replace(/&/g, 'and'));
  if (!placeOfSupply) throw invalidInvoice('The delivery state is required for the tax invoice');
  if (!items?.length) throw invalidInvoice('An invoice requires at least one order item');

  const interstate = gstin.slice(0, 2) !== placeOfSupply;
  const lines = items.map((item) => {
    const classification = readProductInvoiceClassification(item.product);
    if (!classification) throw invalidInvoice('Every product must have an HSN code and a GST rate');
    const unitPrice = Number(item.price);
    const quantity = Number(item.quantity);
    if (!Number.isFinite(unitPrice) || unitPrice < 0 || !Number.isInteger(quantity) || quantity < 1) {
      throw invalidInvoice('Invoice item prices and quantities must be valid');
    }
    const total = Math.round(unitPrice * quantity * 100);
    const taxable = Math.round(total * 100 / (100 + classification.rate));
    return { ...classification, unitPrice, quantity, total, taxable, tax: total - taxable, title: item.product.title };
  });
  const tax = lines.reduce((sum, line) => sum + line.tax, 0);
  return {
    lines, gstin, placeOfSupply, interstate,
    taxable: lines.reduce((sum, line) => sum + line.taxable, 0),
    total: lines.reduce((sum, line) => sum + line.total, 0),
    igst: interstate ? tax : 0,
    cgst: interstate ? 0 : Math.floor(tax / 2),
    sgst: interstate ? 0 : Math.ceil(tax / 2),
  };
}
