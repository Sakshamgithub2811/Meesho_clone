import bwipjs from 'bwip-js';

/**
 * Generates a scannable Code128 barcode as a PNG buffer
 * @param {string} text - Text/AWB to encode
 * @param {Object} [options]
 * @returns {Promise<Buffer|null>}
 */
export async function generateBarcodeBuffer(text, options = {}) {
  if (!text) return null;
  try {
    const pngBuffer = await bwipjs.toBuffer({
      bcid: options.bcid || 'code128',
      text: String(text).trim(),
      scale: options.scale || 3,
      height: options.height || 10,
      includetext: options.includetext ?? false,
      textxalign: 'center',
      backgroundcolor: 'ffffff',
    });
    return pngBuffer;
  } catch (err) {
    console.warn(`[BarcodeService] Failed to generate barcode for "${text}":`, err?.message || err);
    return null;
  }
}

/**
 * Generates a standard QR code as a PNG buffer
 * @param {string} text - URL or data to encode
 * @param {Object} [options]
 * @returns {Promise<Buffer|null>}
 */
export async function generateQrBuffer(text, options = {}) {
  if (!text) return null;
  try {
    const pngBuffer = await bwipjs.toBuffer({
      bcid: 'qrcode',
      text: String(text).trim(),
      scale: options.scale || 3,
      backgroundcolor: 'ffffff',
    });
    return pngBuffer;
  } catch (err) {
    console.warn(`[BarcodeService] Failed to generate QR for "${text}":`, err?.message || err);
    return null;
  }
}
