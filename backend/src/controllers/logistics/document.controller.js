import prisma from '../../config/prisma.js';
import { generateShippingLabelPdf } from '../../services/logistics/labelGenerator.service.js';
import { generateDispatchManifestPdf } from '../../services/logistics/manifestGenerator.service.js';
import { uploadFileToSupabase } from '../../services/supabaseStorage.service.js';
import { ShipmentService } from '../../services/logistics/shipment.service.js';

const BUCKET_NAME = 'logistics-documents';

/**
 * Generates and uploads a 4x6 thermal shipping label PDF for a shipment
 * POST /api/logistics/shipments/:id/label
 */
export async function generateShippingLabel(req, res) {
  try {
    const id = req.params.id || req.params.shipmentId;
    const { stream, download } = req.query;

    const shipment = await prisma.logisticsShipment.findUnique({
      where: { id },
      include: {
        warehouse: true,
        partner: true,
        items: true,
        packages: true,
        order: {
          include: {
            user: { select: { id: true, fullName: true, phone: true, email: true } },
          },
        },
      },
    });

    if (!shipment) {
      return res.status(404).json({ success: false, message: 'Shipment not found' });
    }

    // Generate PDF Buffer in-memory
    const pdfBuffer = await generateShippingLabelPdf(shipment);

    // If client requested direct download or streaming
    if (stream === 'true' || download === 'true') {
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader(
        'Content-Disposition',
        `${download === 'true' ? 'attachment' : 'inline'}; filename="label_${shipment.awbNumber || shipment.shipmentNumber}.pdf"`
      );
      res.setHeader('Content-Length', pdfBuffer.length);
      return res.end(pdfBuffer);
    }

    // Upload to Supabase Storage
    const fileName = `shipping_label_${shipment.awbNumber || shipment.id}.pdf`;
    let fileUrl = null;
    let storagePath = `labels/${fileName}`;

    try {
      const uploadResult = await uploadFileToSupabase({
        fileBuffer: pdfBuffer,
        originalFilename: fileName,
        mimeType: 'application/pdf',
        folder: 'labels',
        bucket: BUCKET_NAME,
      });
      fileUrl = uploadResult?.url;
      storagePath = uploadResult?.path || storagePath;
    } catch (uploadErr) {
      console.warn('Shipping label storage unavailable:', uploadErr.message);
      return res.status(503).json({ success: false, message: 'Storage is unavailable. Use the direct PDF download.' });
    }

    // Save record to LogisticsDocument table
    const document = await prisma.logisticsDocument.create({
      data: {
        shipmentId: shipment.id,
        documentType: 'SHIPPING_LABEL',
        fileUrl,
        bucketName: BUCKET_NAME,
        storagePath,
        fileSizeKb: Math.max(1, Math.round(pdfBuffer.length / 1024)),
        createdBy: req.user?.uid || req.user?.id || 'SYSTEM',
      },
    });

    return res.status(200).json({
      success: true,
      message: 'Shipping label generated and stored successfully',
      data: {
        document,
        awbNumber: shipment.awbNumber,
        fileUrl: document.fileUrl,
        fileSizeKb: document.fileSizeKb,
      },
    });
  } catch (error) {
    console.error('[DocumentController] Error generating shipping label:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to generate shipping label',
      error: error.message,
    });
  }
}

/**
 * Generates an A4 consolidated handover dispatch manifest
 * POST /api/logistics/manifests/generate
 */
export async function generateDispatchManifest(req, res) {
  try {
    const {
      warehouseId,
      partnerId,
      shipmentIds = [],
      courierDriverName,
      courierDriverPhone,
      vehicleNumber,
      handoverPersonName,
    } = req.body;

    if (!warehouseId || !partnerId) {
      return res.status(400).json({
        success: false,
        message: 'warehouseId and partnerId are required',
      });
    }

    if (!Array.isArray(shipmentIds) || shipmentIds.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'At least one shipmentId must be provided for manifest generation',
      });
    }

    // Verify warehouse & partner
    const [warehouse, partner] = await Promise.all([
      prisma.logisticsWarehouse.findUnique({ where: { id: warehouseId } }),
      prisma.logisticsPartner.findUnique({ where: { id: partnerId } }),
    ]);

    if (!warehouse) return res.status(404).json({ success: false, message: 'Warehouse not found' });
    if (!partner) return res.status(404).json({ success: false, message: 'Logistics Partner not found' });

    // Fetch shipments
    const shipments = await prisma.logisticsShipment.findMany({
      where: {
        id: { in: shipmentIds },
      },
      include: {
        items: true,
      },
    });

    if (shipments.length === 0) {
      return res.status(404).json({ success: false, message: 'No valid shipments found for the provided IDs' });
    }

    const totalWeight = shipments.reduce((sum, s) => sum + (Number(s.billableWeightKg) || 0.5), 0);
    const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const randSuffix = Math.floor(1000 + Math.random() * 9000);
    const manifestNumber = `MNF-${dateStr}-${randSuffix}`;

    const manifestData = {
      manifestNumber,
      warehouseId,
      partnerId,
      totalShipments: shipments.length,
      totalWeightKg: Math.round(totalWeight * 100) / 100,
      handoverPersonName: handoverPersonName || 'Warehouse Dispatch Manager',
      courierDriverName: courierDriverName || null,
      courierDriverPhone: courierDriverPhone || null,
      vehicleNumber: vehicleNumber || null,
      status: 'GENERATED',
    };
    const pdfBuffer = await generateDispatchManifestPdf({ ...manifestData, warehouse, partner }, shipments);

    // Upload to Supabase Storage
    const fileName = `manifest_${manifestNumber}.pdf`;
    let fileUrl = null;
    let storagePath = `manifests/${fileName}`;

    try {
      const uploadResult = await uploadFileToSupabase({
        fileBuffer: pdfBuffer,
        originalFilename: fileName,
        mimeType: 'application/pdf',
        folder: 'manifests',
        bucket: BUCKET_NAME,
      });
      fileUrl = uploadResult?.url;
      storagePath = uploadResult?.path || storagePath;
    } catch (uploadErr) {
      console.warn('Manifest storage unavailable:', uploadErr.message);
      return res.status(503).json({ success: false, message: 'Manifest storage is unavailable. Retry when storage is available.' });
    }

    const { manifest, document } = await prisma.$transaction(async (tx) => {
      const manifest = await tx.dispatchManifest.create({
        data: manifestData,
        include: { warehouse: true, partner: true },
      });
      const document = await tx.logisticsDocument.create({
        data: {
          manifestId: manifest.id,
          documentType: 'MANIFEST',
          fileUrl,
          bucketName: BUCKET_NAME,
          storagePath,
          fileSizeKb: Math.max(1, Math.round(pdfBuffer.length / 1024)),
          createdBy: req.user?.uid || req.user?.id || 'SYSTEM',
        },
      });
      return { manifest, document };
    });

    // Update shipments if in ORDER_CONFIRMED to READY_FOR_DISPATCH
    for (const s of shipments) {
      if (s.status === 'ORDER_CONFIRMED') {
        try {
          await ShipmentService.updateStatus({
            shipmentId: s.id,
            targetStatus: 'READY_FOR_DISPATCH',
            location: `${warehouse.city || 'Central Hub'} Warehouse`,
            remarks: `Manifested under ${manifestNumber}. Ready for courier handover.`,
            source: 'SYSTEM',
          });
        } catch (stErr) {
          console.warn(`[DocumentController] Could not transition shipment ${s.id} to READY_FOR_DISPATCH:`, stErr.message);
        }
      }
    }

    return res.status(201).json({
      success: true,
      message: 'Dispatch manifest created and stored successfully',
      data: {
        manifest,
        document,
      },
    });
  } catch (error) {
    console.error('[DocumentController] Error creating dispatch manifest:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to generate dispatch manifest',
      error: error.message,
    });
  }
}

/**
 * Lists all dispatch manifests with filters
 * GET /api/logistics/manifests
 */
export async function getManifests(req, res) {
  try {
    const { warehouseId, partnerId, status, page = 1, limit = 20 } = req.query;
    const skip = (Number(page) - 1) * Number(limit);

    const where = {};
    if (warehouseId) where.warehouseId = warehouseId;
    if (partnerId) where.partnerId = partnerId;
    if (status) where.status = status;

    const [total, manifests] = await Promise.all([
      prisma.dispatchManifest.count({ where }),
      prisma.dispatchManifest.findMany({
        where,
        skip,
        take: Number(limit),
        orderBy: { createdAt: 'desc' },
        include: {
          warehouse: true,
          partner: true,
          documents: true,
        },
      }),
    ]);

    return res.status(200).json({
      success: true,
      data: {
        manifests,
        pagination: {
          total,
          page: Number(page),
          totalPages: Math.ceil(total / Number(limit)),
        },
      },
    });
  } catch (error) {
    console.error('[DocumentController] Error fetching manifests:', error);
    return res.status(500).json({ success: false, message: 'Failed to fetch manifests', error: error.message });
  }
}

/**
 * Gets details of a single manifest
 * GET /api/logistics/manifests/:id
 */
export async function getManifestById(req, res) {
  try {
    const { id } = req.params;
    const manifest = await prisma.dispatchManifest.findUnique({
      where: { id },
      include: {
        warehouse: true,
        partner: true,
        documents: true,
      },
    });

    if (!manifest) {
      return res.status(404).json({ success: false, message: 'Manifest not found' });
    }

    return res.status(200).json({ success: true, data: manifest });
  } catch (error) {
    console.error('[DocumentController] Error fetching manifest:', error);
    return res.status(500).json({ success: false, message: 'Failed to fetch manifest', error: error.message });
  }
}

/**
 * Fetches all documents associated with a shipment
 * GET /api/logistics/shipments/:id/documents
 */
export async function getShipmentDocuments(req, res) {
  try {
    const { id } = req.params;
    const documents = await prisma.logisticsDocument.findMany({
      where: { shipmentId: id },
      orderBy: { createdAt: 'desc' },
    });

    return res.status(200).json({ success: true, data: documents });
  } catch (error) {
    console.error('[DocumentController] Error fetching shipment documents:', error);
    return res.status(500).json({ success: false, message: 'Failed to fetch documents', error: error.message });
  }
}
