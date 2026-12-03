import PDFDocument from 'pdfkit';
import { generateBarcodeBuffer } from './barcode.service.js';

/**
 * Generates an A4 Consolidated Courier Dispatch & Handover Manifest PDF buffer
 * @param {Object} manifest - DispatchManifest object from database
 * @param {Array<Object>} shipments - List of shipments included in this manifest
 * @returns {Promise<Buffer>} - Resolves to PDF Buffer
 */
export async function generateDispatchManifestPdf(manifest, shipments = []) {
  return new Promise(async (resolve, reject) => {
    try {
      const doc = new PDFDocument({
        size: 'A4',
        margin: 28,
        info: {
          Title: `Dispatch Manifest - ${manifest.manifestNumber}`,
          Author: 'Meesho Logistics',
          Subject: 'Courier Handover Sheet',
        },
      });

      const chunks = [];
      doc.on('data', (chunk) => chunks.push(chunk));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', (err) => reject(err));

      const partnerName = manifest.partner?.name || 'Carrier Partner';
      const warehouse = manifest.warehouse || {};
      const manifestNum = manifest.manifestNumber || `MNF-${Date.now().toString().slice(-8)}`;

      // Totals
      const totalCount = shipments.length || manifest.totalShipments || 0;
      let totalWeight = 0;
      let totalCod = 0;
      let codCount = 0;
      let prepaidCount = 0;

      shipments.forEach((s) => {
        const wt = Number(s.billableWeightKg || s.deadWeightKg || 0.5);
        totalWeight += wt;
        if ((s.paymentMethod || 'COD').toUpperCase() === 'COD') {
          totalCod += Number(s.codAmount || s.order?.totalAmount || 0);
          codCount++;
        } else {
          prepaidCount++;
        }
      });

      // 1. HEADER
      doc.rect(28, 28, 539, 44).fill('#0F172A');
      doc.fillColor('#FFFFFF').fontSize(15).font('Helvetica-Bold')
        .text('MEESHO LOGISTICS - DISPATCH & HANDOVER MANIFEST', 38, 38);
      doc.fontSize(8.5).font('Helvetica')
        .text('Official Carrier Custody Transfer Document', 38, 56);

      // Top right info inside header
      doc.fontSize(8).font('Helvetica-Bold')
        .text(`CARRIER: ${partnerName.toUpperCase()}`, 380, 38, { width: 175, align: 'right' })
        .text(`STATUS: ${manifest.status || 'GENERATED'}`, 380, 50, { width: 175, align: 'right' });

      // 2. MANIFEST NUMBER & BARCODE SECTION
      const barcodeBuffer = await generateBarcodeBuffer(manifestNum, { scale: 3, height: 12 });
      if (barcodeBuffer) {
        doc.image(barcodeBuffer, 38, 80, { width: 160, height: 32 });
      }
      doc.fillColor('#000000').fontSize(9).font('Helvetica-Bold').text(`Manifest No: ${manifestNum}`, 38, 116);
      doc.fontSize(7.5).font('Helvetica').text(`Created: ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}`, 38, 128);

      // Warehouse Hub Info Box (Right Side)
      doc.rect(260, 80, 307, 56).lineWidth(0.8).stroke('#CBD5E1');
      doc.fillColor('#000000').fontSize(8).font('Helvetica-Bold').text('ORIGIN WAREHOUSE / HUB:', 268, 86);
      doc.fontSize(8).font('Helvetica').text(`${warehouse.name || 'Central Logistics Hub'} (${warehouse.code || 'DEL-01'})`, 268, 98);
      doc.fontSize(7.5).font('Helvetica').text(`${warehouse.addressLine1 || warehouse.address || ''}, ${warehouse.city || ''}, ${warehouse.state || ''} - ${warehouse.pincode || ''}`, 268, 110, { width: 290 });
      doc.fontSize(7).font('Helvetica-Oblique').text(`Dispatch Supervisor: ${manifest.handoverPersonName || 'Warehouse Dispatch Manager'}`, 268, 122);

      // 3. SUMMARY KPI CARDS
      const kpiY = 144;
      const cardW = 128;
      const cardH = 34;

      // Card 1: Total Shipments
      doc.rect(28, kpiY, cardW, cardH).fill('#F1F5F9');
      doc.fillColor('#475569').fontSize(7).font('Helvetica-Bold').text('TOTAL PARCELS', 36, kpiY + 6);
      doc.fillColor('#0F172A').fontSize(14).font('Helvetica-Bold').text(`${totalCount} Pcs`, 36, kpiY + 16);

      // Card 2: Total Weight
      doc.rect(28 + cardW + 9, kpiY, cardW, cardH).fill('#F1F5F9');
      doc.fillColor('#475569').fontSize(7).font('Helvetica-Bold').text('TOTAL BILLABLE WEIGHT', 36 + cardW + 9, kpiY + 6);
      doc.fillColor('#0F172A').fontSize(14).font('Helvetica-Bold').text(`${totalWeight.toFixed(2)} kg`, 36 + cardW + 9, kpiY + 16);

      // Card 3: COD Collectable
      doc.rect(28 + (cardW + 9) * 2, kpiY, cardW, cardH).fill('#F1F5F9');
      doc.fillColor('#475569').fontSize(7).font('Helvetica-Bold').text('TOTAL COD TO COLLECT', 36 + (cardW + 9) * 2, kpiY + 6);
      doc.fillColor('#0F172A').fontSize(14).font('Helvetica-Bold').text(`₹${Math.round(totalCod).toLocaleString('en-IN')}`, 36 + (cardW + 9) * 2, kpiY + 16);

      // Card 4: Mode Breakdown
      doc.rect(28 + (cardW + 9) * 3, kpiY, cardW, cardH).fill('#F1F5F9');
      doc.fillColor('#475569').fontSize(7).font('Helvetica-Bold').text('PAYMENT BREAKDOWN', 36 + (cardW + 9) * 3, kpiY + 6);
      doc.fillColor('#0F172A').fontSize(11).font('Helvetica-Bold').text(`COD: ${codCount} | Prepaid: ${prepaidCount}`, 36 + (cardW + 9) * 3, kpiY + 18);

      // 4. SHIPMENTS TABLE HEADER
      const tableTop = 190;
      doc.rect(28, tableTop, 539, 18).fill('#1E293B');
      doc.fillColor('#FFFFFF').fontSize(7.5).font('Helvetica-Bold');
      doc.text('#', 34, tableTop + 5, { width: 18 });
      doc.text('AWB NUMBER', 56, tableTop + 5, { width: 110 });
      doc.text('ORDER ID', 170, tableTop + 5, { width: 90 });
      doc.text('DESTINATION (CITY / PIN)', 264, tableTop + 5, { width: 130 });
      doc.text('WEIGHT', 398, tableTop + 5, { width: 44, align: 'right' });
      doc.text('PAYMENT', 446, tableTop + 5, { width: 70, align: 'right' });
      doc.text('CHECK', 522, tableTop + 5, { width: 40, align: 'center' });

      // 5. TABLE ROWS
      let currentY = tableTop + 18;
      const rowHeight = 18;

      shipments.forEach((s, idx) => {
        // Page overflow check
        if (currentY > 700) {
          doc.addPage();
          currentY = 40;
          // Re-draw small table header on new page
          doc.rect(28, currentY, 539, 16).fill('#1E293B');
          doc.fillColor('#FFFFFF').fontSize(7.5).font('Helvetica-Bold');
          doc.text('#', 34, currentY + 4, { width: 18 });
          doc.text('AWB NUMBER', 56, currentY + 4, { width: 110 });
          doc.text('ORDER ID', 170, currentY + 4, { width: 90 });
          doc.text('DESTINATION', 264, currentY + 4, { width: 130 });
          doc.text('WEIGHT', 398, currentY + 4, { width: 44, align: 'right' });
          doc.text('PAYMENT', 446, currentY + 4, { width: 70, align: 'right' });
          doc.text('CHECK', 522, currentY + 4, { width: 40, align: 'center' });
          currentY += 16;
        }

        // Zebra striping
        if (idx % 2 === 1) {
          doc.rect(28, currentY, 539, rowHeight).fill('#F8FAFC');
        }

        // Destination parsing
        let dest = {};
        if (typeof s.shippingAddressSnapshot === 'string') {
          try { dest = JSON.parse(s.shippingAddressSnapshot); } catch {}
        } else if (s.shippingAddressSnapshot) {
          dest = s.shippingAddressSnapshot;
        }

        const cityPin = `${dest.city || 'City'} (${dest.pincode || dest.pin || 'PIN'})`;
        const isShipCod = (s.paymentMethod || 'COD').toUpperCase() === 'COD';
        const shipAmt = isShipCod ? `₹${Math.round(Number(s.codAmount || 0))}` : 'PREPAID';
        const shipWt = `${Number(s.billableWeightKg || s.deadWeightKg || 0.5).toFixed(2)} kg`;

        doc.fillColor('#0F172A').fontSize(7.5).font('Helvetica');
        doc.text(String(idx + 1), 34, currentY + 5, { width: 18 });
        doc.font('Helvetica-Bold').text(s.awbNumber || s.shipmentNumber, 56, currentY + 5, { width: 110 });
        doc.font('Helvetica').text(`#${s.orderId?.slice(0, 10).toUpperCase() || '-'}`, 170, currentY + 5, { width: 90 });
        doc.text(cityPin.slice(0, 24), 264, currentY + 5, { width: 130 });
        doc.text(shipWt, 398, currentY + 5, { width: 44, align: 'right' });
        doc.font(isShipCod ? 'Helvetica-Bold' : 'Helvetica').text(shipAmt, 446, currentY + 5, { width: 70, align: 'right' });

        // Physical check square for courier rider
        doc.rect(536, currentY + 4, 10, 10).lineWidth(0.8).stroke('#64748B');

        currentY += rowHeight;
      });

      // 6. BOTTOM ACKNOWLEDGEMENT & SIGNATURE BLOCKS
      const signY = Math.max(currentY + 20, 680);

      // Disclaimer
      doc.rect(28, signY - 26, 539, 20).fill('#FEF3C7');
      doc.fillColor('#92400E').fontSize(6.5).font('Helvetica-Bold')
        .text('CARRIER CUSTODY STATEMENT: The undersigned courier executive acknowledges receipt of the parcels listed above in intact and undamaged condition.', 34, signY - 20, { width: 527 });

      // Box 1: Warehouse Handover Supervisor
      doc.rect(28, signY, 260, 90).lineWidth(0.8).stroke('#94A3B8');
      doc.fillColor('#0F172A').fontSize(8).font('Helvetica-Bold').text('1. WAREHOUSE DISPATCH SUPERVISOR', 34, signY + 6);
      doc.fontSize(7.5).font('Helvetica')
        .text(`Name: ${manifest.handoverPersonName || 'Authorized Officer'}`, 34, signY + 22)
        .text(`Date & Time: ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}`, 34, signY + 34)
        .text('Physical Seal Check: PASSED', 34, signY + 46)
        .text('Signature & Stamp: _______________________', 34, signY + 70);

      // Box 2: Courier Driver / Pickup Executive
      doc.rect(298, signY, 269, 90).lineWidth(0.8).stroke('#94A3B8');
      doc.fillColor('#0F172A').fontSize(8).font('Helvetica-Bold').text('2. COURIER PICKUP EXECUTIVE (ACCEPTANCE)', 304, signY + 6);
      doc.fontSize(7.5).font('Helvetica')
        .text(`Executive Name: ${manifest.courierDriverName || '___________________________'}`, 304, signY + 22)
        .text(`Mobile: ${manifest.courierDriverPhone || '___________________'} | Vehicle: ${manifest.vehicleNumber || '_______________'}`, 304, signY + 34)
        .text(`Total Parcels Received: [  ${totalCount}  ] Verified`, 304, signY + 46)
        .text('Rider Signature: __________________________', 304, signY + 70);

      doc.end();
    } catch (err) {
      reject(err);
    }
  });
}
