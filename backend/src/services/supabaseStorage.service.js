import path from 'path';
import { randomUUID } from 'node:crypto';
import defaultSupabaseClient from '../config/supabaseClient.js';

const SUPABASE_URL = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;

export const DEFAULT_BUCKET = 'dropshipper-assets';
export const IMAGE_BUCKET = 'images';

const safeExtensions = {
  'image/jpeg': '.jpg', 'image/jpg': '.jpg', 'image/png': '.png', 'image/gif': '.gif',
  'image/webp': '.webp', 'video/mp4': '.mp4', 'video/webm': '.webm', 'video/ogg': '.ogv',
  'video/quicktime': '.mov', 'application/pdf': '.pdf', 'text/csv': '.csv',
  'application/octet-stream': '.bin',
};

export const supabase = defaultSupabaseClient;

/**
 * Universal upload function supporting both Dropshipper Assets and Supplier Images
 * @param {Object} params
 * @param {Buffer} [params.fileBuffer] - In-memory buffer
 * @param {Buffer} [params.buffer] - In-memory buffer (alias)
 * @param {string} [params.originalFilename] - Original filename
 * @param {string} [params.originalname] - Original filename (alias)
 * @param {string} [params.mimeType] - MIME type
 * @param {string} [params.mimetype] - MIME type (alias)
 * @param {string} [params.folder='general'] - Subfolder inside the bucket
 * @param {string} [params.bucket] - Supabase bucket ('dropshipper-assets' | 'images' | etc.)
 * @returns {Promise<{ success: boolean, url: string, path: string, fullPath?: string, bucket: string }>}
 */
export async function uploadFileToSupabase({
  fileBuffer,
  buffer,
  originalFilename = 'asset.png',
  originalname,
  mimeType,
  mimetype,
  folder = 'general',
  bucket
}) {
  const activeBuffer = fileBuffer || buffer;
  if (!activeBuffer) {
    throw new Error('No file buffer provided for Supabase upload.');
  }
  if (!supabase) {
    throw new Error('Supabase Storage Client is not available or configured.');
  }

  const activeName = originalname || originalFilename;
  const activeMime = mimetype || mimeType || 'image/png';

  // Automatically route to appropriate bucket if not explicitly passed
  let targetBucket = bucket;
  if (!targetBucket) {
    if (['banners', 'categories', 'products', 'supplier'].includes(folder.toLowerCase())) {
      targetBucket = IMAGE_BUCKET;
    } else {
      targetBucket = DEFAULT_BUCKET;
    }
  }

  try {
    const safeFolder = folder.toLowerCase().replace(/[^a-z0-9_-]/g, '') || 'general';
    const ext = safeExtensions[activeMime];
    if (!ext) throw new Error('Unsupported storage content type');
    const cleanBase = path.parse(activeName).name.replace(/[^a-zA-Z0-9]/g, '_').slice(0, 30);
    const remotePath = `${safeFolder}/${cleanBase}_${randomUUID()}${ext}`;

    const { data, error } = await supabase.storage.from(targetBucket).upload(remotePath, activeBuffer, {
      contentType: activeMime,
      cacheControl: '31536000',
      upsert: false
    });

    if (error) {
      console.error(`[SupabaseStorage] Upload error in bucket "${targetBucket}":`, error.message);
      throw error;
    }

    const { data: urlData } = supabase.storage.from(targetBucket).getPublicUrl(remotePath);
    const publicUrl = urlData?.publicUrl || `${SUPABASE_URL}/storage/v1/object/public/${targetBucket}/${remotePath}`;

    return {
      success: true,
      url: publicUrl,
      path: remotePath,
      fullPath: data?.fullPath || `${targetBucket}/${remotePath}`,
      bucket: targetBucket
    };
  } catch (err) {
    console.error(`[SupabaseStorage] Failed to upload asset to "${targetBucket}":`, err.message);
    throw err;
  }
}

/**
 * Upload a Base64 data string to Supabase Storage Bucket
 * @param {Object} params
 * @param {string} params.base64Data - Data URL string (e.g. data:image/png;base64,...)
 * @param {string} [params.filename] - Custom file name
 * @param {string} [params.folder='uploads'] - Subfolder destination
 * @param {string} [params.bucket] - Supabase bucket name
 * @returns {Promise<{ success: boolean, url: string, path: string }>}
 */
export async function uploadBase64ToSupabase({
  base64Data,
  filename = 'file.png',
  folder = 'uploads',
  bucket = DEFAULT_BUCKET
}) {
  try {
    if (!base64Data || typeof base64Data !== 'string') {
      throw new Error('Invalid base64 data string provided.');
    }

    const matches = base64Data.match(/^data:([A-Za-z-+\/]+);base64,(.+)$/);
    if (!matches || matches.length !== 3) {
      throw new Error('Invalid base64 format. Expected "data:<mime-type>;base64,<encoded-data>"');
    }

    const mimeType = matches[1];
    const buffer = Buffer.from(matches[2], 'base64');

    return await uploadFileToSupabase({
      fileBuffer: buffer,
      originalFilename: filename,
      mimeType,
      folder,
      bucket
    });
  } catch (err) {
    console.error('[SupabaseStorage] Base64 upload failed:', err.message);
    throw err;
  }
}

/**
 * Delete a file from Supabase Storage by its bucket path
 * @param {string} filePath - Path inside bucket (e.g. 'banners/hero_123.jpg')
 * @param {string} [bucket=IMAGE_BUCKET] - Target bucket
 */
export async function deleteFileFromSupabase(filePath, bucket = IMAGE_BUCKET) {
  if (!filePath) return;
  try {
    let cleanPath = filePath;
    const bucketPrefix = `/storage/v1/object/public/${bucket}/`;
    if (cleanPath.includes(bucketPrefix)) {
      cleanPath = cleanPath.split(bucketPrefix)[1];
    }

    const { error } = await supabase.storage
      .from(bucket)
      .remove([cleanPath]);

    if (error) {
      console.warn('⚠️ Supabase file delete warning:', error.message);
    }
  } catch (err) {
    console.warn('⚠️ Failed to delete file from Supabase:', err.message);
  }
}

export default {
  uploadFileToSupabase,
  uploadBase64ToSupabase,
  deleteFileFromSupabase,
  supabase,
  DEFAULT_BUCKET,
  IMAGE_BUCKET
};
