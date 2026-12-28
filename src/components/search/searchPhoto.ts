import { DecodeEngine, guideCrop, type Crop } from '../scanner/decodeEngine';

export type CameraMode = 'scan' | 'photo' | 'ask' | 'translate';

/** Draw only the area the visitor framed. Never send an uncropped video frame or a file's metadata. */
function jpeg(source: CanvasImageSource, crop: Crop): string {
  const { sx, sy, sw, sh } = crop;
  if (sw < 1 || sh < 1) throw new Error('Empty photo');
  const scale = Math.min(1, 1280 / Math.max(sw, sh));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(sw * scale));
  canvas.height = Math.max(1, Math.round(sh * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(source, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
  const url = canvas.toDataURL('image/jpeg', 0.84);
  if (!url.startsWith('data:image/jpeg;base64,')) throw new Error('Cannot encode photo');
  return url.length > 2_000_000 ? canvas.toDataURL('image/jpeg', 0.68) : url;
}

export function capturePhoto(video: HTMLVideoElement, guide: HTMLElement): string {
  const crop = guideCrop(video, guide, 0);
  if (!crop || video.readyState < 2) throw new Error('No frame');
  return jpeg(video, crop);
}

function loadImage(src: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Invalid picture'));
    image.src = src;
  });
}

export async function scaledPhoto(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const image = await loadImage(url);
    return jpeg(image, { sx: 0, sy: 0, sw: image.naturalWidth, sh: image.naturalHeight });
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function photoCodes(preview: string) {
  const reader = new DecodeEngine({ qr: true });
  const [image] = await Promise.all([loadImage(preview), reader.init()]);
  return reader.decode(image, { sx: 0, sy: 0, sw: image.naturalWidth, sh: image.naturalHeight }, true);
}

export function chatFile(preview: string): File {
  const bytes = Uint8Array.from(atob(preview.slice(preview.indexOf(',') + 1)), c => c.charCodeAt(0));
  return new File([bytes], 'product.jpg', { type: 'image/jpeg' });
}
