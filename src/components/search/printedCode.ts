/** Read a high-contrast, upright maker-kit number (two capitals and three
 * digits, optionally followed by a dash and one digit). Never guess a whole
 * product from an uncertain glyph or pick between two printed numbers. */
type Box = { x: number; y: number; w: number; h: number };
type Glyph = { pixels: Float32Array; aspect: number };
const COLS = 12, ROWS = 16;
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const DIGITS = '0123456789';

function glyph(mask: Uint8Array, stride: number, box: Box): Glyph {
  const pixels = new Float32Array(COLS * ROWS);
  // Supersample every cell to account for strokes between cell boundaries.
  for (let y = 0; y < ROWS * 3; y++) {
    const row = (box.y + Math.floor((y + 0.5) * box.h / (ROWS * 3))) * stride;
    for (let x = 0; x < COLS * 3; x++) {
      const col = box.x + Math.floor((x + 0.5) * box.w / (COLS * 3));
      if (mask[row + col]) pixels[Math.floor(y / 3) * COLS + Math.floor(x / 3)] += 1 / 9;
    }
  }
  return { pixels, aspect: box.w / box.h };
}

/** Four-connected strokes. Stop on very noisy images instead of letting
 * the number of groups sent to the matcher grow without bound. */
function components(mask: Uint8Array, stride: number, queue: Int32Array, minH: number): Box[] {
  const boxes: Box[] = [];
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] !== 1) continue;
    const top = Math.floor(i / stride);
    let left = i % stride, right = left, bottom = top;
    let end = 1;
    queue[0] = i;
    mask[i] = 2;
    for (let j = 0; j < end; j++) {
      const at = queue[j], x = at % stride;
      left = Math.min(left, x);
      right = Math.max(right, x);
      bottom = Math.max(bottom, Math.floor(at / stride));
      if (x && mask[at - 1] === 1) { mask[at - 1] = 2; queue[end++] = at - 1; }
      if (x + 1 < stride && mask[at + 1] === 1) { mask[at + 1] = 2; queue[end++] = at + 1; }
      if (mask[at - stride] === 1) { mask[at - stride] = 2; queue[end++] = at - stride; }
      if (mask[at + stride] === 1) { mask[at + stride] = 2; queue[end++] = at + stride; }
    }
    const w = right - left + 1, h = bottom - top + 1;
    if (h < minH || w < h * 0.22 || w > h * 1.15 || end < w * h * 0.18 || end > w * h * 0.88) continue;
    boxes.push({ x: left, y: top, w, h });
    if (boxes.length > 800) return [];
  }
  return boxes.sort((a, b) => a.x - b.x);
}

let cached: Map<string, Glyph[]> | undefined;
function templates() {
  if (cached) return cached;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.direction = 'ltr';
  ctx.textAlign = 'left';
  const refs = new Map<string, Glyph[]>();
  const queue = new Int32Array(4096), mask = new Uint8Array(4096);
  for (const font of ['700 48px Arial, sans-serif', '700 48px system-ui', '400 48px Arial, sans-serif']) {
    ctx.font = font;
    for (const c of LETTERS + DIGITS) {
      ctx.clearRect(0, 0, 64, 64);
      ctx.fillText(c, 4, 48);
      const data = ctx.getImageData(0, 0, 64, 64).data;
      for (let i = 0; i < mask.length; i++) mask[i] = Number(data[4 * i + 3] >= 128);
      const box = components(mask, 64, queue, 18)[0];
      if (box) refs.set(c, [...(refs.get(c) ?? []), glyph(mask, 64, box)]);
    }
  }
  cached = refs;
  return refs;
}

function distance(a: Glyph, b: Glyph, start: number) {
  let total = 0;
  for (let i = start; i < a.pixels.length; i++) total += (a.pixels[i] - b.pixels[i]) ** 2;
  return total / (a.pixels.length - start) + (a.aspect - b.aspect) ** 2 * 0.2;
}

function recognize(row: Box[], mask: Uint8Array, stride: number): string | null {
  let code = '', total = 0, hasLetter = false;
  const top = Math.min(...row.map((b) => b.y));
  for (let i = 0; i < row.length; i++) {
    // A screenshot toolbar can cover the tops of some characters. Use
    // the common cap height and compare only the still-visible strokes.
    const box = row[i];
    const clipped = box.y - top > 2 ? box.y - top : 0;
    const height = box.h + clipped;
    const start = Math.round(ROWS * clipped / height) * COLS;
    const sample = glyph(mask, stride, { ...box, y: box.y - clipped, h: height });
    const alphabet = i < 2 ? LETTERS : DIGITS;
    let best = 1, next = 1, other = 1, char = '';
    for (const [c, shapes] of templates()) {
      const d = Math.min(...shapes.map((shape) => distance(sample, shape, start)));
      if (!alphabet.includes(c)) other = Math.min(other, d);
      else if (d < best) { next = best; best = d; char = c; }
      else if (d < next) next = d;
    }
    // Require a larger gap to the runner-up on imperfect shapes. At least
    // one capital must also beat every digit to exclude prices and dates.
    if (best > 0.18 || next - best < (best > 0.125 ? 0.06 : 0.015) || other + 0.025 < best) return null;
    if (i < 2 && best + 0.04 < other) hasLetter = true;
    total += best;
    code += char;
  }
  return total < 0.42 && hasLetter ? code : null;
}

/** A hyphen is too short for components(). Inspect the actual ink beside
 * the last digit, including narrow or clipped marks that could be a suffix. */
function followingStroke(last: Box, mask: Uint8Array, stride: number): Box | null {
  const start = last.x + last.w;
  const limit = Math.min(stride, start + Math.ceil(last.h * 1.6));
  let left = -1, right = start, top = last.y + last.h, bottom = last.y;
  for (let x = start; x < limit; x++) {
    if (left < 0 && x - start > last.h * 0.85) break;
    for (let y = last.y; y < last.y + last.h; y++) {
      if (!mask[y * stride + x]) continue;
      if (left < 0) left = x;
      right = x;
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
    if (left >= 0 && right < x) break;
  }
  return left < 0 ? null : { x: left, y: top, w: right - left + 1, h: bottom - top + 1 };
}

/** A missing separator means a plain code. A damaged or unsupported suffix
 * must instead reject the entire match, never select its sibling option. */
export function printedSuffix(last: Box, boxes: Box[], mask: Uint8Array, stride: number): Box | null | 'ambiguous' {
  const mark = followingStroke(last, mask, stride);
  if (!mark) return null;
  const mid = (mark.y + mark.h / 2 - last.y) / last.h;
  if (mid < 0.4 || mid > 0.75 || mark.h > last.h * 0.25 || mark.w < last.h * 0.18
    || mark.w > last.h * 0.7 || mark.w < mark.h * 1.5) return 'ambiguous';
  const next = followingStroke({ ...last, x: mark.x, w: mark.w }, mask, stride);
  const digit = next && boxes.find(b => b.x === next.x && b.w === next.w
    && Math.abs(b.y - last.y) <= last.h * 0.12 && Math.abs(b.h - last.h) <= last.h * 0.12);
  return digit && !followingStroke(digit, mask, stride) ? digit : 'ambiguous';
}

function scan(data: Uint8ClampedArray, stride: number): string | null {
  const mask = new Uint8Array(data.length / 4), queue = new Int32Array(mask.length);
  const codes = new Set<string>();
  for (const threshold of [196, 154, 85]) {
    for (let i = 0, p = 0; i < mask.length; i++, p += 4) {
      mask[i] = Number(threshold > 128 ? Math.min(data[p], data[p + 1], data[p + 2]) > threshold
        : Math.max(data[p], data[p + 1], data[p + 2]) < threshold);
    }
    const boxes = components(mask, stride, queue, 12);
    let attempts = 0;
    for (const first of boxes) {
      // Require five adjacent strokes on a shared baseline. A code-sized
      // substring of a longer number is not evidence of a kit.
      const row = [first];
      for (const b of boxes) {
        const prev = row[row.length - 1];
        if (b.x - prev.x - prev.w > first.h * 0.55) break;
        if (b === first || Math.abs(b.y + b.h - first.y - first.h) > first.h * 0.12 || Math.abs(b.h - first.h) > first.h * 0.38) continue;
        if (b.x < first.x) {
          if (first.x - b.x - b.w <= first.h * 0.55) break;
          continue;
        }
        if (b.x >= prev.x + prev.w - 1) row.push(b);
        if (row.length > 5) break;
      }
      if (row.length !== 5) continue;
      if (++attempts > 48) return null;
      const code = recognize(row, mask, stride);
      if (!code) continue;
      const digit = printedSuffix(row[4], boxes, mask, stride);
      if (digit === 'ambiguous') return null;
      if (!digit) codes.add(code);
      else {
        const full = recognize([...row, digit], mask, stride);
        if (!full || !full.startsWith(code)) return null;
        codes.add(code + '-' + full[5]);
      }
      if (codes.size > 1) return null;
    }
  }
  return [...codes][0] ?? null;
}

export async function printedKitCode(src: string): Promise<string | null> {
  if (!/^(?:data:image\/(?:jpeg|png|webp);base64,|blob:)/i.test(src)) return null;
  try {
    const image = new Image();
    image.src = src;
    await image.decode();
    const scale = Math.min(1, 1280 / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(image.naturalWidth * scale);
    canvas.height = Math.round(image.naturalHeight * scale);
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    return scan(ctx.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width);
  } catch {
    return null;
  }
}
