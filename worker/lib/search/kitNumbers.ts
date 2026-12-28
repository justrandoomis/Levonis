/** A maker kit is often labelled XX000 in the photo and B-XX000 in
 * the import. Preserve leading zeros and a delimited B prefix. */
export function normalizeKitText(text: string): string {
  return text.normalize('NFKC')
    .replace(/[\u200e\u200f\u061c\u2066-\u2069]/g, '')
    .replace(/[\u2010-\u2015]/g, '-')
    .replace(/(?<![a-z0-9])((?:b[-_ ]?)?[a-z]{2})\s*[-_]?\s*[0-9٠-٩۰-۹]{3}(?![a-z0-9٠-٩۰-۹])/gi,
      (full, prefix: string) => /^(of|to|at|in|by|up)$/i.test(prefix) ? full : full.replace(/^b /i, 'B-').replace(/\s/g, ''));
}

/** Whole field only. Used by both barcode scanning and model recognition. */
export function isKitNumber(text: string): boolean {
  return /^(?:B[-_]?)?[A-Z]{2}[-_]?[0-9٠-٩۰-۹]{3}$/i.test(normalizeKitText(text.trim()));
}
