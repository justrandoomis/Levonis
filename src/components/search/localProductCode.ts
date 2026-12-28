import { classifyLabel } from '../../../packages/catalog/src/deviceSerials';
import { isKitNumber } from '../../../worker/lib/search/kitNumbers';
import { printedKitCode } from './printedCode';
import { photoCodes, scaledPhoto } from './searchPhoto';

/** Only an unambiguous retail or kit label can stand in for a visual match.
 * Never forward a device serial, QR link or the rest of a screenshot's text. */
async function readLabel(source: File | string): Promise<string | null> {
  const preview = typeof source === 'string' ? source : await scaledPhoto(source);
  const printed = await printedKitCode(preview);
  if (printed) return printed;
  const codes = await photoCodes(preview).catch(() => []);
  const labels = new Set<string>();
  for (const raw of codes) {
    const ean = classifyLabel([raw]).ean;
    if (ean) labels.add(ean);
    if (isKitNumber(raw.text)) labels.add(raw.text.trim().toUpperCase());
  }
  if (labels.size) return labels.size === 1 ? [...labels][0] : null;
  // Original gallery downloads are content-addressed WebP. Re-encoding
  // strips metadata but changes the bytes, so retain only the public file
  // reference when the downloaded name agrees with the content.
  if (typeof source !== 'string' && source.type === 'image/webp' && source.size <= 8_000_000
    && /^[a-f0-9]{64}(?: \(\d+\))?\.webp$/i.test(source.name)) {
    const digest = await crypto.subtle.digest('SHA-256', await source.arrayBuffer());
    const key = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
    if (source.name.toLowerCase().startsWith(key)) return 'gallery:' + key;
  }
  return null;
}

export async function localProductCode(source: File | string): Promise<string | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      readLabel(source),
      new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 3000); }),
    ]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
