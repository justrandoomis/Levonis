import { detectConvertibleRaster, stillWebpDimensions } from '../../lib/imagePreprocess';
import { avifDimensions, rasterDimensions, validRasterDimensions } from '../../../worker/lib/imageMetadata';
import { type Box, whole } from './visualGeometry';

const MAX_FILE_BYTES = 20 * 1024 * 1024;
const MAX_PIXELS = 36_000_000;
const MAX_LOCAL_SIDE = 2048;
const MAX_UPLOAD_BYTES = 2 * 1024 * 1024;

function checkBounds(width: number, height: number) {
  if (!validRasterDimensions({ width, height }) || width * height > MAX_PIXELS) throw new Error('TOO_LARGE');
}

/** Preflight before decoding. Neither a file extension nor the client-supplied MIME is trusted. */
export function stillType(bytes: Uint8Array): string {
  const tag = (i: number) => String.fromCharCode(...bytes.subarray(i, i + 4));
  const format = detectConvertibleRaster(bytes);
  const webp = stillWebpDimensions(bytes);
  const heic = tag(4) === 'ftyp' && /^(heic|heix|mif1)$/.test(tag(8));
  const mime = format ? 'image/' + format : webp ? 'image/webp' : heic ? 'image/heic' : '';
  if (!mime) throw new Error('BAD_IMAGE');
  if (format === 'png') {
    const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (tag(12) !== 'IHDR') throw new Error('BAD_IMAGE');
    for (let i = 8; i + 8 <= bytes.length; i += 12 + data.getUint32(i)) {
      if (tag(i + 4) === 'acTL') throw new Error('BAD_IMAGE');
      if (tag(i + 4) === 'IDAT') break;
    }
  }
  // HEIC and AVIF both carry spatial extents in an ISO BMFF ispe box.
  const size = webp ?? (heic ? avifDimensions(bytes) : rasterDimensions(bytes, mime));
  if (!size) throw new Error(heic ? 'HEIC' : 'BAD_IMAGE');
  checkBounds(size.width, size.height);
  return mime;
}

export function context(width: number, height: number): CanvasRenderingContext2D {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { colorSpace: 'srgb', willReadFrequently: true });
  if (!ctx) throw new Error('BAD_IMAGE');
  return ctx;
}

/** Bound working memory on phones. Canvas sRGB converts profiled input and strips metadata. */
export function drawRegion(source: CanvasImageSource, box: Box, maxSide = MAX_LOCAL_SIDE): HTMLCanvasElement {
  const scale = Math.min(1, maxSide / Math.max(box.width, box.height));
  const ctx = context(Math.max(1, Math.round(box.width * scale)), Math.max(1, Math.round(box.height * scale)));
  ctx.drawImage(source, box.x, box.y, box.width, box.height, 0, 0, ctx.canvas.width, ctx.canvas.height);
  return ctx.canvas;
}

export async function readPhoto(file: File, signal: AbortSignal): Promise<HTMLCanvasElement> {
  if (file.size > MAX_FILE_BYTES) throw new Error('TOO_LARGE');
  const mime = stillType(new Uint8Array(await file.arrayBuffer()));
  if (signal.aborted) throw signal.reason;
  const url = URL.createObjectURL(file.slice(0, file.size, mime));
  const image = new Image();
  const release = () => { image.removeAttribute('src'); URL.revokeObjectURL(url); };
  try {
    // The browser's native decoder applies EXIF orientation before exposing dimensions.
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error(mime === 'image/heic' ? 'HEIC' : 'BAD_IMAGE'));
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      image.src = url;
    });
    if (signal.aborted) throw signal.reason;
    checkBounds(image.naturalWidth, image.naturalHeight);
    return drawRegion(image, whole({ width: image.naturalWidth, height: image.naturalHeight }));
  } finally {
    release();
  }
}

export function rotatePhoto(source: HTMLCanvasElement): HTMLCanvasElement {
  const ctx = context(source.height, source.width);
  ctx.translate(source.height, 0);
  ctx.rotate(Math.PI / 2);
  ctx.drawImage(source, 0, 0);
  return ctx.canvas;
}

/** Flatten only for the product comparison. Barcode and colour remain entirely local. */
export async function productCrop(source: HTMLCanvasElement, box: Box, signal: AbortSignal): Promise<Blob> {
  const { processPixels } = await import('./visualPixels');
  if (signal.aborted) throw signal.reason;
  const canvas = drawRegion(source, box);
  const ctx = canvas.getContext('2d')!;
  ctx.globalCompositeOperation = 'destination-over';
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const input = ctx.getImageData(0, 0, canvas.width, canvas.height);
  canvas.width = canvas.height = 0;
  const { image } = await processPixels(input, 1280, signal);
  if (signal.aborted) throw signal.reason;
  const target = context(image.width, image.height);
  target.putImageData(image, 0, 0);
  try {
    const blob = await new Promise<Blob | null>(resolve => target.canvas.toBlob(resolve, 'image/jpeg', 0.9));
    if (!blob?.size || blob.type !== 'image/jpeg' || blob.size > MAX_UPLOAD_BYTES) throw new Error('BAD_IMAGE');
    return blob;
  } finally {
    target.canvas.width = target.canvas.height = 0;
  }
}
