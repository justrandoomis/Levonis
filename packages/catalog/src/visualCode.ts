import { BOX_SN_RE, isValidGtin, looksLikeReceipt } from './deviceSerials';

export interface VisualCode { text: string; format: string }

/** Never send a URL, receipt, explicit serial or arbitrary QR payload into a search. */
export function productCode({ text, format }: VisualCode): VisualCode | null {
  let value = text.trim().replace(/[٠-٩۰-۹]/g, d => String(d.charCodeAt(0) & 15));
  // Only manual product-kit input may use separators and Arabic digits.
  // Scanned symbols stay byte-for-byte distinct. A suffix is never dropped.
  if (format === 'manual') {
    const kit = /^((?:b[-_ ]?)?[a-z]{2})\s*[-_]?\s*(\d{3})(?:\s*[-_/]\s*(\d{1,2}))?$/i.exec(
      value.normalize('NFKC').replace(/[\u200e\u200f\u061c\u2066-\u2069]/g,'').replace(/[\u2010-\u2015]/g,'-')
    );
    if (kit && /[\s/٠-٩۰-۹\u200e\u200f\u061c\u2066-\u2069\u2010-\u2015]/.test(text.trim())) {
      value = kit[1].replace(/^b /i,'B-') + kit[2] + (kit[3] ? '-' + kit[3] : '');
    }
  }
  const length = format === 'EAN_13' ? 13 : format === 'EAN_8' ? 8 : format === 'UPC_A' ? 12 : 0;
  if (length) return value.length === length && isValidGtin(value) ? { text: value, format } : null;
  if (!['QR_CODE', 'CODE_128', 'manual'].includes(format)) return null;
  if (!/^[A-Za-z0-9][A-Za-z0-9_+.-]{0,99}$/.test(value)
    || /(?:^www\.|\.[a-z]{2,}$|^(?:SN|SERIAL)[-_.]|^\d{5}[A-Z]\d{9}$)/i.test(value)
    || BOX_SN_RE.test(value.toUpperCase()) || looksLikeReceipt(value)) return null;
  if (format !== 'CODE_128' && /^(?:\d{8}|\d{12,14})$/.test(value) && !isValidGtin(value)) return null;
  return { text: value, format };
}
