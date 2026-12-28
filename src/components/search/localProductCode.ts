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
  return labels.size === 1 ? [...labels][0] : null;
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
