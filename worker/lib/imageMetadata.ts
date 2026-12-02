export interface RasterDimensions {
  width: number;
  height: number;
}

const u16be = (b: Uint8Array, i: number) => (b[i] << 8) | b[i + 1];
const u16le = (b: Uint8Array, i: number) => b[i] | (b[i + 1] << 8);
const u24le = (b: Uint8Array, i: number) => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16);
const u32be = (b: Uint8Array, i: number) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;

/** Header-only dimensions. No untrusted compressed image is decoded here. */
export function rasterDimensions(bytes: Uint8Array, mime: string): RasterDimensions | null {
  if (mime === 'image/png' && bytes.length >= 24) {
    return { width: u32be(bytes, 16), height: u32be(bytes, 20) };
  }
  if (mime === 'image/gif' && bytes.length >= 10) {
    return { width: u16le(bytes, 6), height: u16le(bytes, 8) };
  }
  if (mime === 'image/webp' && bytes.length >= 30) {
    const tag = String.fromCharCode(...bytes.slice(12, 16));
    if (tag === 'VP8X') return { width: 1 + u24le(bytes, 24), height: 1 + u24le(bytes, 27) };
    if (tag === 'VP8 ' && bytes.length >= 30) return { width: u16le(bytes, 26) & 0x3fff, height: u16le(bytes, 28) & 0x3fff };
    if (tag === 'VP8L' && bytes.length >= 25) {
      const bits = (bytes[21] | (bytes[22] << 8) | (bytes[23] << 16) | (bytes[24] << 24)) >>> 0;
      return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    }
  }
  if (mime === 'image/jpeg' && bytes.length >= 4) {
    let i = 2;
    while (i + 8 < bytes.length) {
      if (bytes[i] !== 0xff) { i += 1; continue; }
      const marker = bytes[i + 1];
      if (marker === 0xd8 || marker === 0xd9) { i += 2; continue; }
      const length = u16be(bytes, i + 2);
      if (length < 2 || i + 2 + length > bytes.length) return null;
      if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) || (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)) {
        return { width: u16be(bytes, i + 7), height: u16be(bytes, i + 5) };
      }
      i += 2 + length;
    }
  }
  return null;
}

export function validRasterDimensions(dimensions: RasterDimensions | null): dimensions is RasterDimensions {
  if (!dimensions) return false;
  const { width, height } = dimensions;
  return Number.isInteger(width) && Number.isInteger(height) && width >= 1 && height >= 1 && width <= 12_000 && height <= 12_000 && width * height <= 48_000_000;
}

/**
 * An AVIF's canvas size, read from its `ispe` (image spatial extents)
 * properties — header-only, like `rasterDimensions`, and kept apart from it so
 * no existing caller starts measuring AVIF uploads it never measured before.
 *
 * Layout of one property: u32 size, `ispe`, u8 version + u24 flags, u32 width,
 * u32 height. A picture with an alpha plane or a grid carries several; the
 * widest is the canvas. Only the header is scanned (the `meta` box sits before
 * the pixel data), so a truncated or lying file reads as null, never as a
 * megabyte of pixels taken for boxes.
 */
export function avifDimensions(bytes: Uint8Array): RasterDimensions | null {
  const end = Math.min(bytes.length, 16 * 1024) - 16;
  let best: RasterDimensions | null = null;
  for (let i = 4; i <= end; i++) {
    if (bytes[i] !== 0x69 || bytes[i + 1] !== 0x73 || bytes[i + 2] !== 0x70 || bytes[i + 3] !== 0x65) continue; // 'ispe'
    const width = u32be(bytes, i + 8);
    const height = u32be(bytes, i + 12);
    if (width >= 1 && height >= 1 && (!best || width > best.width)) best = { width, height };
  }
  return best;
}


const u32le = (b: Uint8Array, i: number) => (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0;
const fourcc = (b: Uint8Array, i: number) => String.fromCharCode(b[i], b[i + 1], b[i + 2], b[i + 3]);

/**
 * A PUBLIC WEBP SAYS NOTHING ABOUT WHERE IT WAS TAKEN.
 *
 * A WebP that arrives as WebP is stored byte for byte (the converter never
 * sees it), and an extended WebP (`VP8X`) may carry an `EXIF` chunk — a
 * phone's GPS position, its make and serial, the time — and an `XMP ` chunk.
 * Served at `/files/<key>` (and by `?w=` whenever it falls back to the
 * original) to anyone, that is a customer's home address on a public post.
 *
 * This returns the same picture without those two chunks — the RIFF size and
 * the VP8X flags (EXIF 0x08, XMP 0x04) corrected — and every other chunk
 * untouched, in order: the bitstream, alpha, the colour profile, animation.
 * Anything that is not a well-formed extended WebP (a simple `VP8 `/`VP8L`
 * file cannot carry either chunk) comes back as it was. Pure; no binding.
 */
export function stripWebpMetadata(bytes: Uint8Array): Uint8Array {
  if (bytes.byteLength < 30 || fourcc(bytes, 0) !== 'RIFF' || fourcc(bytes, 8) !== 'WEBP' || fourcc(bytes, 12) !== 'VP8X') return bytes;
  const end = Math.min(bytes.byteLength, 8 + u32le(bytes, 4));
  const keep: Array<[number, number]> = [];
  let dropped = false;
  for (let at = 12; at < end; ) {
    if (at + 8 > end) return bytes;
    const size = u32le(bytes, at + 4);
    const next = at + 8 + size + (size & 1);
    if (next > end + (size & 1)) return bytes;
    const tag = fourcc(bytes, at);
    if (tag === 'EXIF' || tag === 'XMP ') dropped = true;
    else keep.push([at, Math.min(next, end)]);
    at = next;
  }
  if (!dropped) return bytes;
  const length = keep.reduce((sum, [a, b]) => sum + (b - a), 12);
  const out = new Uint8Array(length);
  out.set(bytes.subarray(0, 12));
  let w = 12;
  for (const [a, b] of keep) {
    out.set(bytes.subarray(a, b), w);
    w += b - a;
  }
  const riff = length - 8;
  out[4] = riff & 255;
  out[5] = (riff >>> 8) & 255;
  out[6] = (riff >>> 16) & 255;
  out[7] = (riff >>> 24) & 255;
  // The VP8X flags byte (first byte of its payload): clear EXIF and XMP.
  out[20] &= ~(0x08 | 0x04);
  return out;
}

/**
 * A CUSTOMER'S PHOTO SAYS NOTHING ABOUT WHERE IT WAS TAKEN — WHATEVER ITS
 * FORMAT, WHOEVER MAY READ IT (security round 2026-12-02, DECISIONS row 384).
 *
 * The converter re-encodes JPEG and PNG to WebP, which leaves no metadata —
 * but only on the doors that convert, only when the Images binding answers,
 * and never on the resumable session door, the request board's files or a
 * phone video. A phone JPEG carries the GPS position of the room it was taken
 * in; it reached other customers (community posts, published reviews) and
 * workshops on the request board byte for byte.
 *
 * These are pure, header-only rewrites (no pixel is decoded):
 *   - JPEG: the Exif block is replaced by a 26-byte one holding only the
 *     Orientation (so a portrait photo still stands up); XMP, IPTC/Photoshop
 *     and comments are dropped; everything after the main picture's end
 *     marker (a phone's secondary pictures — depth maps, HDR gain maps — each
 *     with its own Exif) is cut, with the MPF index that pointed at them.
 *   - PNG: the eXIf, tEXt, iTXt, zTXt and tIME chunks are dropped.
 *   - WebP: `stripWebpMetadata` above.
 *   - MP4 / QuickTime: the `udta` and `meta` boxes of the movie and of each
 *     track (where a phone writes ©xyz / ISO 6709 location, make, model and
 *     time) become zero-filled `free` boxes — same length, so no sample offset
 *     moves and every player skips them.
 * Anything malformed comes back unchanged (the upload's own sniffing already
 * decided what it is; a picture that cannot be parsed here is not refused).
 */
export function stripJpegMetadata(bytes: Uint8Array): Uint8Array {
  if (bytes.byteLength < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return bytes;
  const parts: Uint8Array[] = [bytes.subarray(0, 2)];
  let changed = false;
  let i = 2;
  for (;;) {
    if (i + 4 > bytes.length || bytes[i] !== 0xff) return bytes;
    const marker = bytes[i + 1];
    if (marker === 0xff) {
      i += 1; // fill byte
      continue;
    }
    if (marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) return bytes;
    const length = u16be(bytes, i + 2);
    if (length < 2 || i + 2 + length > bytes.length) return bytes;
    const payload = bytes.subarray(i + 4, i + 2 + length);
    if (marker === 0xda) {
      // Start of scan: copy through to the main picture's EOI and stop there.
      const end = jpegMainEnd(bytes, i + 2 + length);
      if (end < 0) return bytes;
      parts.push(bytes.subarray(i, end));
      if (end < bytes.length) changed = true;
      break;
    }
    const isApp1 = marker === 0xe1;
    if (isApp1 && startsWithAscii(payload, 'Exif\0\0')) {
      const orientation = exifOrientation(payload.subarray(6));
      if (orientation && orientation !== 1) parts.push(minimalExif(orientation));
      changed = true;
    } else if (isApp1 || marker === 0xed || marker === 0xfe || (marker === 0xe2 && startsWithAscii(payload, 'MPF\0'))) {
      // XMP / extended XMP / any other APP1, Photoshop-IPTC, comment, the MPF index.
      changed = true;
    } else {
      parts.push(bytes.subarray(i, i + 2 + length));
    }
    i += 2 + length;
  }
  if (!changed) return bytes;
  const out = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
  let w = 0;
  for (const p of parts) {
    out.set(p, w);
    w += p.byteLength;
  }
  return out;
}

/** The index just past the main picture's EOI, scanning entropy-coded data from `from`; -1 if none.
 *  Inside a scan 0xFF is followed by 0x00 (stuffing) or a marker; the first EOI ends the main picture. */
function jpegMainEnd(bytes: Uint8Array, from: number): number {
  for (let i = from; i + 1 < bytes.length; i++) {
    if (bytes[i] === 0xff && bytes[i + 1] === 0xd9) return i + 2;
  }
  return -1;
}

function startsWithAscii(b: Uint8Array, s: string): boolean {
  if (b.byteLength < s.length) return false;
  for (let k = 0; k < s.length; k++) if (b[k] !== s.charCodeAt(k)) return false;
  return true;
}

/** Orientation (tag 0x0112, IFD0) from a TIFF block, or null. */
function exifOrientation(tiff: Uint8Array): number | null {
  if (tiff.byteLength < 8) return null;
  const le = tiff[0] === 0x49 && tiff[1] === 0x49;
  const be = tiff[0] === 0x4d && tiff[1] === 0x4d;
  if (!le && !be) return null;
  const r16 = (o: number) => (le ? u16le(tiff, o) : u16be(tiff, o));
  const r32 = (o: number) => (le ? u32le(tiff, o) : u32be(tiff, o));
  const ifd = r32(4);
  if (ifd + 2 > tiff.byteLength) return null;
  const count = r16(ifd);
  for (let k = 0; k < count; k++) {
    const e = ifd + 2 + k * 12;
    if (e + 12 > tiff.byteLength) return null;
    if (r16(e) === 0x0112 && r16(e + 2) === 3) {
      const v = r16(e + 8);
      return v >= 1 && v <= 8 ? v : null;
    }
  }
  return null;
}

/** An APP1 Exif segment holding one tag, Orientation: FFE1, length 34, "Exif\0\0", big-endian TIFF, one IFD0 entry. */
function minimalExif(orientation: number): Uint8Array {
  return Uint8Array.from([
    0xff, 0xe1, 0x00, 0x22,
    0x45, 0x78, 0x69, 0x66, 0x00, 0x00,
    0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08,
    0x00, 0x01,
    0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, orientation & 0xff, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00,
  ]);
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const PNG_DROPPED = new Set(['eXIf', 'tEXt', 'iTXt', 'zTXt', 'tIME']);

export function stripPngMetadata(bytes: Uint8Array): Uint8Array {
  if (bytes.byteLength < 8 || PNG_SIGNATURE.some((v, k) => bytes[k] !== v)) return bytes;
  const keep: Array<[number, number]> = [[0, 8]];
  let dropped = false;
  for (let at = 8; at < bytes.byteLength; ) {
    if (at + 12 > bytes.byteLength) return bytes;
    const next = at + 12 + u32be(bytes, at);
    if (next > bytes.byteLength) return bytes;
    const type = fourcc(bytes, at + 4);
    if (PNG_DROPPED.has(type)) dropped = true;
    else keep.push([at, next]);
    at = next;
    if (type === 'IEND') break;
  }
  if (!dropped) return bytes;
  const out = new Uint8Array(keep.reduce((n, [a, b]) => n + (b - a), 0));
  let w = 0;
  for (const [a, b] of keep) {
    out.set(bytes.subarray(a, b), w);
    w += b - a;
  }
  return out;
}

/** Renames the movie's and each track's `udta` / `meta` boxes to `free` and zeroes them, in a copy; the length never changes. */
export function stripMp4Metadata(bytes: Uint8Array): Uint8Array {
  if (bytes.byteLength < 16 || fourcc(bytes, 4) !== 'ftyp') return bytes;
  let out: Uint8Array | null = null;
  const walk = (start: number, end: number, depth: number): boolean => {
    for (let at = start; at < end; ) {
      if (at + 8 > end) return false;
      let size = u32be(bytes, at);
      let header = 8;
      if (size === 1) {
        if (at + 16 > end || u32be(bytes, at + 8) !== 0) return false; // a box past 4 GiB is not a file this site stores
        size = u32be(bytes, at + 12);
        header = 16;
      } else if (size === 0) {
        size = end - at;
      }
      if (size < header || at + size > end) return false;
      const type = fourcc(bytes, at + 4);
      if (depth > 0 && (type === 'udta' || type === 'meta')) {
        out ??= bytes.slice();
        out.set([0x66, 0x72, 0x65, 0x65], at + 4); // 'free'
        out.fill(0, at + header, at + size); // and nothing left inside it to read
      } else if ((depth === 0 && type === 'moov') || (depth === 1 && type === 'trak')) {
        if (!walk(at + header, at + size, depth + 1)) return false;
      }
      at += size;
    }
    return true;
  };
  if (!walk(0, bytes.byteLength, 0)) return bytes;
  return out ?? bytes;
}

/** The one call the customer upload doors make on the bytes they are about to store. */
export function stripCustomerMediaMetadata(bytes: Uint8Array, mime: string): Uint8Array {
  switch (mime) {
    case 'image/jpeg':
      return stripJpegMetadata(bytes);
    case 'image/png':
      return stripPngMetadata(bytes);
    case 'image/webp':
      return stripWebpMetadata(bytes);
    case 'video/mp4':
    case 'video/quicktime':
      return stripMp4Metadata(bytes);
    default:
      return bytes;
  }
}
