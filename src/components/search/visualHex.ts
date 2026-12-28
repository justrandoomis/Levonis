/** Canonical sRGB notation for both manual entry and local samples. */
export function normaliseHex(input: string): string | null {
  const match = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(input.normalize('NFKC').trim());
  if (!match) return null;
  const digits = match[1].toUpperCase();
  return '#' + (digits.length === 3 ? digits.split('').map(n => n + n).join('') : digits);
}
