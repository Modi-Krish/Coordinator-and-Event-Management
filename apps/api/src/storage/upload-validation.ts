import {
  BadRequestException,
  PayloadTooLargeException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';

export interface DetectedFile {
  mime: string;
  ext: string;
}

export const ALLOWED_UPLOAD_LABEL = 'JPEG, PNG, WebP, GIF, MP4, MOV or WebM';

/** Extension → Content-Type for the formats we will serve inline. */
export const INLINE_CONTENT_TYPES: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
};

/** MIME types accepted by the early (declared-type) multer filter. */
export const ALLOWED_DECLARED_MIME = new Set([
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
  'video/mp4',
  'video/quicktime',
  'video/webm',
]);

// ISO-BMFF "ftyp" major brands we accept. Deliberately excludes the HEIF
// family (heic, mif1, …): those are images browsers cannot render.
const MP4_BRANDS = new Set([
  'isom', 'iso2', 'iso4', 'iso5', 'iso6', 'mp41', 'mp42', 'avc1', 'M4V ', 'dash', 'MSNV',
]);

const ascii = (buf: Buffer, start: number, end: number): string =>
  buf.toString('latin1', start, end);

/**
 * Identifies a file by its content, never by the client-supplied name or MIME
 * type (both are attacker-controlled). Returns null for anything not on the
 * allow-list.
 */
export function detectFileType(buf: Buffer): DetectedFile | null {
  if (buf.length < 12) return null;

  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { mime: 'image/jpeg', ext: 'jpg' };
  }
  if (
    buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
    buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a
  ) {
    return { mime: 'image/png', ext: 'png' };
  }
  const head6 = ascii(buf, 0, 6);
  if (head6 === 'GIF87a' || head6 === 'GIF89a') {
    return { mime: 'image/gif', ext: 'gif' };
  }
  if (ascii(buf, 0, 4) === 'RIFF' && ascii(buf, 8, 12) === 'WEBP') {
    return { mime: 'image/webp', ext: 'webp' };
  }
  if (ascii(buf, 4, 8) === 'ftyp') {
    const brand = ascii(buf, 8, 12);
    if (brand === 'qt  ') return { mime: 'video/quicktime', ext: 'mov' };
    if (MP4_BRANDS.has(brand)) return { mime: 'video/mp4', ext: 'mp4' };
    return null;
  }
  // EBML header (WebM / Matroska); only the "webm" doctype is accepted.
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) {
    return ascii(buf, 0, Math.min(buf.length, 64)).includes('webm')
      ? { mime: 'video/webm', ext: 'webm' }
      : null;
  }
  return null;
}

/** Full server-side validation of an uploaded file; returns its canonical type. */
export function validateUpload(
  file: Express.Multer.File | undefined,
  maxBytes: number,
): DetectedFile {
  if (!file) {
    throw new BadRequestException('A file is required (multipart field "file")');
  }
  if (!file.buffer || file.size === 0) {
    throw new BadRequestException('The uploaded file is empty');
  }
  if (file.size > maxBytes) {
    throw new PayloadTooLargeException(
      `File exceeds the ${Math.floor(maxBytes / (1024 * 1024))} MB limit`,
    );
  }
  const detected = detectFileType(file.buffer);
  if (!detected) {
    throw new UnsupportedMediaTypeException(`Unsupported file type. Allowed: ${ALLOWED_UPLOAD_LABEL}`);
  }
  return detected;
}
