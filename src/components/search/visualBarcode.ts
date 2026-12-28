import { BarcodeFormat, BrowserMultiFormatOneDReader, BrowserQRCodeReader, type BrowserCodeReader } from '@zxing/browser';
import DecodeHintType from '@zxing/library/esm/core/DecodeHintType';
import { drawRegion } from './visualImage';
import { productCode, type VisualCode } from './visualCode';

function reader(formats: BarcodeFormat[], thorough = false) {
  const hints = new Map<DecodeHintType, unknown>([[DecodeHintType.POSSIBLE_FORMATS, formats]]);
  if (thorough) hints.set(DecodeHintType.TRY_HARDER, true);
  return new BrowserMultiFormatOneDReader(hints);
}

const formats = [BarcodeFormat.EAN_13, BarcodeFormat.EAN_8, BarcodeFormat.CODE_128];
const qr = new BrowserQRCodeReader();
const quick = reader(formats);
const detailed = reader(formats, true);
const upc = reader([BarcodeFormat.UPC_A]);

function read(canvas: HTMLCanvasElement, decoder: BrowserCodeReader): VisualCode | undefined {
  try {
    const result = decoder.decodeFromCanvas(canvas);
    return { text: result.getText(), format: BarcodeFormat[result.getBarcodeFormat()] };
  } catch (error) {
    const kind = (error as { getKind?(): string }).getKind?.();
    if (kind === 'NotFoundException' || kind === 'ChecksumException' || kind === 'FormatException') return;
    throw error;
  }
}

/** UPC-A and a zero-prefixed EAN-13 have identical bars. ZXing strips the zero
 * if configured for both, so run a separate reader and let the shopper choose. */
export function readRegion(canvas: HTMLCanvasElement, thorough = false): VisualCode[] {
  const code = read(canvas, thorough ? detailed : quick);
  const square = read(canvas, qr);
  const codes = square ? [square] : [];
  if (!code) return codes;
  if (code.format === 'EAN_13' && code.text.startsWith('0')) {
    const other = read(canvas, upc);
    if (other?.text === code.text.slice(1)) return [code, other, ...codes];
  }
  return [code, ...codes];
}

/** ZXing returns one label per canvas. Cover stacked labels and side-by-side
 * codes with overlapping crops. Yield between reads so a close interrupts a scan. */
export async function readCodes(canvas: HTMLCanvasElement, signal: AbortSignal, live = false) {
  const found = new Map<string, VisualCode>();
  let excluded = false;
  const collect = (codes: VisualCode[]) => {
    for (const code of codes) {
      const valid = productCode(code);
      if (valid) found.set(valid.text, valid);
      else excluded = true;
    }
  };
  if (signal.aborted) throw signal.reason;
  collect(readRegion(canvas));
  const { width, height } = canvas;
  const regions = [
    [0, 0, 1, 0.58], [0, 0.42, 1, 0.58], [0, 0, 0.58, 1], [0.42, 0, 0.58, 1],
    [0, 0, 0.6, 0.6], [0.4, 0, 0.6, 0.6], [0, 0.4, 0.6, 0.6], [0.4, 0.4, 0.6, 0.6],
  ];
  for (const [x, y, w, h] of regions) {
    await new Promise(resolve => setTimeout(resolve, 0));
    if (signal.aborted) throw signal.reason;
    const tile = drawRegion(canvas, {
      x: Math.round(x * width), y: Math.round(y * height),
      width: Math.round(w * width), height: Math.round(h * height),
    });
    try { collect(readRegion(tile)); }
    finally { tile.width = tile.height = 0; }
  }
  if (!live && !excluded && !found.size) {
    // TRY_HARDER also rotates the bitmap. Reserve the extra pass for difficult stills.
    await new Promise(resolve => setTimeout(resolve, 0));
    if (signal.aborted) throw signal.reason;
    collect(readRegion(canvas, true));
  }
  return { codes: Array.from(found.values()), excluded };
}
