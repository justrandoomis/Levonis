import { rasterDimensions, validRasterDimensions, type RasterDimensions } from '../imageMetadata';
import { IndexError } from './indexing/engine';

const invalid = () => new IndexError('invalid_image', 400);
const tag = (b: Uint8Array, i: number) => String.fromCharCode(b[i], b[i + 1], b[i + 2], b[i + 3]);

// The extended canvas can disagree with the compressed frame. Check both
// before decoding since the decoder allocates from the inner dimensions.
function checkWebp(b: Uint8Array, view: DataView, size: RasterDimensions) {
  if (tag(b, 0) !== 'RIFF' || tag(b, 8) !== 'WEBP' || view.getUint32(4, true) + 8 !== b.length) throw invalid();
  let frame = false;
  for (let i = 12, count = 0; i < b.length;) {
    if (++count > 128 || i + 8 > b.length) throw invalid();
    const type = tag(b, i);
    const n = view.getUint32(i + 4, true);
    const next = i + 8 + n + (n & 1);
    if (next > b.length || type === 'ANIM' || type === 'ANMF') throw invalid();
    if (type === 'VP8X') {
      if (i !== 12 || n !== 10 || (b[i + 8] & 2)) throw invalid();
    } else if (type === 'VP8L' || type === 'VP8 ') {
      if (frame || (type === 'VP8L' ? n < 5 || b[i + 8] !== 47 : n < 10)) throw invalid();
      const inner = rasterDimensions(b.subarray(i - 12), 'image/webp');
      if (size.width !== inner?.width || size.height !== inner.height) throw invalid();
      frame = true;
    }
    i = next;
  }
  if (!frame) throw invalid();
}

// Drop ancillary data including compressed text and ICC profiles. Keep palette
// transparency and reject animation even when its first frame looks valid.
function stillPng(b: Uint8Array, view: DataView) {
  if (view.getUint32(0) !== 0x89504e47 || view.getUint32(4) !== 0x0d0a1a0a ||
      view.getUint32(8) !== 13 || tag(b, 12) !== 'IHDR') throw invalid();
  const out = new Uint8Array(b.length);
  out.set(b.subarray(0, 8));
  let write = 8;
  let data = false;
  for (let i = 8, count = 0; i + 12 <= b.length;) {
    if (++count > 4096) throw invalid();
    const n = view.getUint32(i);
    const next = i + 12 + n;
    const type = tag(b, i + 4);
    if (next > b.length || (i !== 8 && type === 'IHDR') ||
        type === 'acTL' || type === 'fcTL' || type === 'fdAT') throw invalid();
    if (!(b[i + 4] & 32) || type === 'tRNS') {
      out.set(b.subarray(i, next), write);
      write += next - i;
    }
    if (type === 'IDAT') data = true;
    if (type === 'IEND') {
      if (!data || n || next !== b.length) throw invalid();
      return out.subarray(0, write);
    }
    i = next;
  }
  throw invalid();
}

function checkJpeg(b: Uint8Array, view: DataView) {
  if (view.getUint16(0) !== 0xffd8 || view.getUint16(b.length - 2) !== 0xffd9) throw invalid();
  let frame = false;
  for (let i = 2, count = 0; i + 4 <= b.length;) {
    if (++count > 1024 || b[i] !== 0xff) throw invalid();
    const marker = b[i + 1];
    const n = view.getUint16(i + 2);
    if (n < 2 || i + 2 + n > b.length) throw invalid();
    if (marker === 0xda && frame) return;
    if ([0xc0, 0xc1, 0xc2].includes(marker)) {
      if (frame || n < 11 || b[i + 4] !== 8) throw invalid();
      frame = true;
    } else if (!(marker >= 0xe0 && marker <= 0xef) && ![0xc4, 0xdb, 0xdd, 0xfe].includes(marker)) {
      throw invalid();
    }
    i += 2 + n;
  }
  throw invalid();
}

/** Decode only a bounded still raster. Client crops are already oriented.
 * No metadata, file names, storage, external calls or shared pixel buffers. */
export async function decodeCrop(bytes: Uint8Array, mime: string) {
  if (bytes.length < 30 || bytes.length > 8 * 1024 * 1024) throw invalid();
  const size = rasterDimensions(bytes, mime);
  if (!validRasterDimensions(size) || size.width > 4096 || size.height > 4096 ||
      size.width * size.height > 2048 * 2048) throw invalid();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (mime === 'image/webp') checkWebp(bytes, view, size);
  else if (mime === 'image/png') bytes = stillPng(bytes, view);
  else if (mime === 'image/jpeg') checkJpeg(bytes, view);
  else throw invalid();

  const { PhotonImage } = await import('@cf-wasm/photon');
  try {
    const image = PhotonImage.new_from_byteslice(bytes);
    try {
      if (image.get_width() !== size.width || image.get_height() !== size.height) throw invalid();
      // The binding copies pixels out of WASM before releasing its slice.
      const data = image.get_raw_pixels();
      if (data.length !== size.width * size.height * 4) throw invalid();
      return { data, ...size };
    } finally {
      image.free();
    }
  } catch {
    throw invalid();
  }
}
