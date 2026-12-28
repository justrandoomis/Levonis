import { whole, type Box, type Size } from './visualGeometry';
import { drawRegion } from './visualImage';

const EDGE = 192;
type Preview = Pick<ImageData, 'width' | 'height' | 'data'>;
interface Subject extends Box { count: number }

/** Compare opacity as well as premultiplied colour. Transparent margins may contain arbitrary RGB. */
function difference(data: Uint8ClampedArray, a: number, b: number) {
  const alpha = data[a + 3], beta = data[b + 3];
  let distance = Math.abs(alpha - beta);
  for (let channel = 0; channel < 3; channel++) {
    distance = Math.max(distance, Math.abs(data[a + channel] * alpha - data[b + channel] * beta) / 255);
  }
  return distance;
}

/** Find a common colour on opposite margins. A screen's toolbar and footer
 * may be different from the background immediately around the photograph. */
function marginColour({ width, height, data }: Preview) {
  const portrait = height >= width;
  const length = Math.max(width, height);
  const across = Math.min(width, height);
  const inset = Math.max(1, Math.round(across * 0.025));
  const edges: number[] = [];
  for (let i = 0; i < length; i++) {
    const start = portrait ? i * width : i;
    const stride = portrait ? 1 : width;
    const a = 4 * (start + inset * stride);
    const b = 4 * (start + (across - 1 - inset) * stride);
    if (difference(data, a, b) <= 18) edges.push(a);
  }
  let best = -1;
  let support = length * 0.4;
  for (const candidate of edges) {
    let count = 0;
    for (const edge of edges) if (difference(data, candidate, edge) <= 16) count++;
    if (count > support) { best = candidate; support = count; }
    if (count === edges.length) break;
  }
  return best;
}

/** One pass over an eight-connected foreground mask. Keep only a single
 * isolated subject. Competing products, clipped edges or a busy scene should
 * leave the shopper with the complete image, never a guessed selection. */
export function suggestSubject(preview: Preview, source: Size): Box | null {
  const { width, height, data } = preview;
  const size = width * height;
  if (Math.min(width, height) < 32 || Math.max(width, height) > EDGE || data.length !== 4 * size) return null;
  const background = marginColour(preview);
  if (background < 0) return null;
  const mask = new Uint8Array(size);
  for (let i = 0; i < size; i++) mask[i] = Number(difference(data, i * 4, background) >= 34);

  const queue = new Uint16Array(size);
  let largest: Subject | undefined;
  let second = 0;
  for (let start = 0; start < size; start++) {
    if (!mask[start]) continue;
    let x0 = width, y0 = height, x1 = 0, y1 = 0, count = 1;
    mask[start] = 0;
    queue[0] = start;
    for (let i = 0; i < count; i++) {
      const at = queue[i];
      const x = at % width, y = Math.floor(at / width);
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      y0 = Math.min(y0, y);
      y1 = Math.max(y1, y);
      for (let ny = Math.max(0, y - 1); ny <= Math.min(height - 1, y + 1); ny++) {
        for (let nx = Math.max(0, x - 1); nx <= Math.min(width - 1, x + 1); nx++) {
          const next = ny * width + nx;
          if (!mask[next]) continue;
          mask[next] = 0;
          queue[count++] = next;
        }
      }
    }
    if (count < size * 0.018) continue;
    const w = x1 - x0 + 1, h = y1 - y0 + 1;
    if (x0 === 0 || y0 === 0 || x1 === width - 1 || y1 === height - 1) {
      // Full-width app bars and letterboxing are common in screenshots.
      if ((w > 0.92 * width && h < 0.28 * height) || (h > 0.92 * height && w < 0.28 * width)) continue;
      return null;
    }
    if (w * h < 0.05 * size || Math.max(w, h) > 4 * Math.min(w, h) || count < 0.12 * w * h) continue;
    if (!largest || count > largest.count) {
      second = largest?.count ?? 0;
      largest = { x: x0, y: y0, width: w, height: h, count };
    } else second = Math.max(second, count);
  }
  if (!largest || second > largest.count * 0.35) return null;
  // Leave an adjustable border for fine protrusions, shadows and downsampling.
  const pad = Math.max(3, Math.ceil(Math.max(largest.width, largest.height) * 0.11));
  const left = Math.max(0, largest.x - pad), top = Math.max(0, largest.y - pad);
  const right = Math.min(width, largest.x + largest.width + pad);
  const bottom = Math.min(height, largest.y + largest.height + pad);
  if ((right - left) * (bottom - top) > 0.84 * size) return null;
  const x = Math.floor(left * source.width / width), y = Math.floor(top * source.height / height);
  return { x, y, width: Math.ceil(right * source.width / width) - x, height: Math.ceil(bottom * source.height / height) - y };
}

export function suggestedCrop(image: HTMLCanvasElement): Box | null {
  const small = drawRegion(image, whole(image), EDGE);
  try {
    const pixels = small.getContext('2d')?.getImageData(0, 0, small.width, small.height);
    return pixels ? suggestSubject(pixels, image) : null;
  } finally { small.width = small.height = 0; }
}
