import PDFDocument from 'pdfkit';
import { generateBarcodeBuffer, generateQrBuffer } from './barcode.service.js';
import { maskPhoneNumber, getVirtualPilotNumber } from '../telephony.service.js';

/**
 * Procedurally generates a 4x6 inch (288x432 pt) thermal shipping label PDF buffer
 * @param {Object} shipment - Full shipment object with items, warehouse, partner, order
 * @returns {Promise<Buffer>} - Resolves to PDF Buffer ready for Supabase or streaming
 */
export async function generateThermalShippingLabel(shipment) {
  return new Promise(async (resolve, reject) => {
    try {
      // 4x6 inch thermal paper size (288 x 432 points)
      const doc = new PDFDocument({
        size: [288, 432],
        margin: 8,
        info: {
          Title: `Shipping Label - ${shipment.awbNumber || shipment.shipmentNumber}`,
          Author: 'Meesho Logistics Engine',
          Subject: 'Thermal 4x6 Shipping Label',
        },
      });

      const chunks = [];
      doc.on('data', (chunk) => chunks.push(chunk));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', (err) => reject(err));

      const isCod = (shipment.paymentMethod || 'COD').toUpperCase() === 'COD';
      const codAmount = Number(shipment.codAmount || shipment.order?.totalAmount || 0);
      const partnerName = shipment.partner?.name || 'Meesho Express Surface';
      const awb = shipment.awbNumber || `AWB-${shipment.shipmentNumber || 'UNKNOWN'}`;

      // Snapshot parsing
      let shippingAddress = {};
      if (typeof shipment.shippingAddressSnapshot === 'string') {
        try {
          shippingAddress = JSON.parse(shipment.shippingAddressSnapshot);
        } catch {
          shippingAddress = {};
        }
      } else if (shipment.shippingAddressSnapshot) {
        shippingAddress = shipment.shippingAddressSnapshot;
      } else if (shipment.order?.shippingAddress) {
        try {
          shippingAddress = typeof shipment.order.shippingAddress === 'string'
            ? JSON.parse(shipment.order.shippingAddress)
            : shipment.order.shippingAddress;
        } catch {
          shippingAddress = {};
        }
      }

      const recipientName = shippingAddress.fullName || shippingAddress.name || shipment.order?.user?.fullName || shipment.order?.user?.name || 'Valued Customer';
      const rawPhone = shippingAddress.phone || shipment.order?.user?.phone || '';
      const maskedPhone = maskPhoneNumber(rawPhone);
      const virtualPilot = getVirtualPilotNumber();
      const destPin = shippingAddress.pincode || shippingAddress.pin || '000000';
      const destCity = shippingAddress.city || 'City';
      const destState = shippingAddress.state || 'State';
      const addressLines = [
        shippingAddress.addressLine1 || shippingAddress.street || shippingAddress.address,
        shippingAddress.addressLine2,
        shippingAddress.landmark,
      ].filter(Boolean).join(', ') || 'Address on file';

      const warehouse = shipment.warehouse || {};
      const returnAddress = [
        warehouse.addressLine1 || warehouse.address,
        warehouse.city,
        warehouse.state,
        warehouse.pincode ? `PIN: ${warehouse.pincode}` : '',
      ].filter(Boolean).join(', ') || 'Meesho Logistics Fulfillment Center';

      // 1. OUTER BORDER
      doc.lineWidth(1.5).rect(8, 8, 272, 416).stroke('#000000');

      // 2. HEADER BAR
      doc.rect(8, 8, 272, 38).fill('#000000');
      doc.fillColor('#FFFFFF').fontSize(12).font('Helvetica-Bold').text('MEESHO LOGISTICS', 14, 14);
      doc.fontSize(8).font('Helvetica').text(partnerName.toUpperCase(), 14, 28);

      // Payment Badge (Top Right)
      const badgeText = isCod ? `COD: ₹${Math.round(codAmount).toLocaleString('en-IN')}` : 'PREPAID';
      doc.rect(170, 13, 102, 26).fillAndStroke('#FFFFFF', '#FFFFFF');
      doc.fillColor('#000000').fontSize(10).font('Helvetica-Bold')
        .text(badgeText, 172, 20, { width: 98, align: 'center' });

      // 3. BARCODE SECTION
      const barcodeBuffer = await generateBarcodeBuffer(awb, { scale: 3, height: 12 });
      if (barcodeBuffer) {
        doc.image(barcodeBuffer, 18, 52, { width: 170, height: 38 });
      } else {
        // Fallback vector block
        doc.rect(18, 52, 170, 38).fill('#000000');
      }

      // Routing Pincode Box (Next to barcode)
      doc.lineWidth(1).rect(194, 50, 78, 42).stroke('#000000');
      doc.fillColor('#000000').fontSize(7).font('Helvetica-Bold').text('DESTINATION PIN', 196, 54, { width: 74, align: 'center' });
      doc.fontSize(13).font('Helvetica-Bold').text(destPin, 196, 68, { width: 74, align: 'center' });

      // AWB text below barcode
      doc.fillColor('#000000').fontSize(9).font('Helvetica-Bold').text(`AWB: ${awb}`, 18, 93);
      doc.fontSize(8).font('Helvetica').text(`Order: #${shipment.orderId?.slice(0, 12).toUpperCase() || shipment.shipmentNumber}`, 18, 104);

      // Divider line
      doc.lineWidth(1).moveTo(8, 118).lineTo(280, 118).stroke('#000000');

      // 4. SHIP TO (CONSIGNEE) DETAILS
      doc.rect(8, 118, 272, 14).fill('#E5E7EB');
      doc.fillColor('#000000').fontSize(8).font('Helvetica-Bold').text('DELIVERY ADDRESS (CONSIGNEE):', 14, 121);

      doc.fillColor('#000000').fontSize(10).font('Helvetica-Bold').text(recipientName, 14, 136);
      doc.fontSize(8).font('Helvetica').text(addressLines, 14, 149, { width: 260, height: 32, ellipsis: true });
      doc.font('Helvetica-Bold').text(`${destCity}, ${destState} - ${destPin}`, 14, 184);

      // Phone & Helpline Badge
      doc.font('Helvetica').text(`Customer Tel: ${maskedPhone || 'Masked on file'}`, 14, 196);
      doc.fontSize(7.5).font('Helvetica-Oblique').fillColor('#4B5563')
        .text(`Helpline: ${virtualPilot} (Dial with registered PIN)`, 14, 208);

      // Divider line
      doc.lineWidth(1).moveTo(8, 222).lineTo(280, 222).stroke('#000000');

      // 5. SHIPPER / RETURN ADDRESS
      doc.rect(8, 222, 272, 14).fill('#E5E7EB');
      doc.fillColor('#000000').fontSize(8).font('Helvetica-Bold').text('RETURN TO (RTO CENTER):', 14, 225);

      doc.fillColor('#000000').fontSize(9).font('Helvetica-Bold').text(warehouse.name || 'Central Logistics Hub', 14, 240);
      doc.fontSize(7.5).font('Helvetica').text(returnAddress, 14, 252, { width: 260, height: 24, ellipsis: true });

      // Divider line
      doc.lineWidth(1).moveTo(8, 278).lineTo(280, 278).stroke('#000000');

      // 6. PACKAGE SPECIFICATIONS & ROUTING MATRIX
      doc.rect(8, 278, 272, 14).fill('#E5E7EB');
      doc.fillColor('#000000').fontSize(8).font('Helvetica-Bold').text('PACKAGE & CARRIER SPECIFICATIONS:', 14, 281);

      const billableWeight = shipment.billableWeightKg || shipment.deadWeightKg || 0.5;
      const deadWeight = shipment.deadWeightKg || 0.5;
      const shippingMode = shipment.shippingMode || 'SURFACE';

      doc.fillColor('#000000').fontSize(8).font('Helvetica')
        .text(`Billable Wt: ${billableWeight.toFixed(2)} kg`, 14, 296)
        .text(`Actual Wt: ${deadWeight.toFixed(2)} kg`, 100, 296)
        .text(`Mode: ${shippingMode}`, 190, 296);

      doc.text(`Packages: ${shipment.totalPackages || 1} Pcs`, 14, 308)
        .text(`Date: ${new Date().toISOString().split('T')[0]}`, 100, 308)
        .text(`Hub: ${warehouse.code || 'DEL-01'}`, 190, 308);

      // Divider line
      doc.lineWidth(1).moveTo(8, 322).lineTo(280, 322).stroke('#000000');

      // 7. ITEM DETAILS / PACKING MANIFEST
      doc.rect(8, 322, 272, 14).fill('#E5E7EB');
      doc.fillColor('#000000').fontSize(8).font('Helvetica-Bold').text('ORDER CONTENTS:', 14, 325);

      let itemY = 340;
      const items = Array.isArray(shipment.items) && shipment.items.length > 0
        ? shipment.items
        : Array.isArray(shipment.order?.items) ? shipment.order.items : [];

      if (items.length > 0) {
        items.slice(0, 3).forEach((item, idx) => {
          const title = item.productTitle || item.product?.title || item.title || `Item #${idx + 1}`;
          const qty = item.quantity || 1;
          const sku = item.sku || `SKU-${idx + 1}`;
          doc.fillColor('#000000').fontSize(7.5).font('Helvetica')
            .text(`${qty}x ${title.slice(0, 32)} (${sku})`, 14, itemY, { width: 260, ellipsis: true });
          itemY += 12;
        });
        if (items.length > 3) {
          doc.fontSize(7).font('Helvetica-Oblique').text(`+ ${items.length - 3} more items in parcel`, 14, itemY);
        }
      } else {
        doc.fillColor('#4B5563').fontSize(7.5).font('Helvetica').text('Standard E-Commerce Goods & Apparel', 14, itemY);
      }

      // 8. FOOTER / LEGAL
      doc.lineWidth(1).moveTo(8, 388).lineTo(280, 388).stroke('#000000');
      doc.fillColor('#374151').fontSize(6.5).font('Helvetica')
        .text('Goods intended for end-consumer delivery. Tax paid by seller under GST rules.', 12, 394, { align: 'center', width: 264 })
        .text('System Generated Thermal Shipping Label - No physical signature required.', 12, 404, { align: 'center', width: 264 })
        .text(`Generated on: ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}`, 12, 414, { align: 'center', width: 264 });

      doc.end();
    } catch (err) {
      reject(err);
    }
  });
}

export const generateShippingLabelPdf = generateThermalShippingLabel;
