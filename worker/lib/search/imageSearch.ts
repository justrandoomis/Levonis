// Retain the existing shop-wide switch, cap and backwards-compatible photo envelope.
/** One `admin_settings` row, written by the owner (Creative Studio settings). No migration. */
export const IMAGE_SEARCH_SETTING_KEY = 'searchImageAi';

export interface ImageSearchSettings {
  /** On unless the owner turned it off: the owner asked for it (2026-11-18). */
  enabled: boolean;
  /** Photos per UTC day, the whole shop together. */
  daily: number;
}

export const IMAGE_DAILY_DEFAULT = 300;
export const IMAGE_DAILY_MAX = 5000;
export const IMAGE_SEARCH_DEFAULT: ImageSearchSettings = Object.freeze({ enabled: true, daily: IMAGE_DAILY_DEFAULT }) as ImageSearchSettings;

/** A stored value → settings. Unreadable JSON keeps the default; only a literal `false` turns it off. */
export function imageSearchFromSetting(value: string | null | undefined): ImageSearchSettings {
  if (typeof value !== 'string' || !value.trim()) return IMAGE_SEARCH_DEFAULT;
  let raw: unknown;
  try {
    raw = JSON.parse(value);
  } catch {
    return IMAGE_SEARCH_DEFAULT;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return IMAGE_SEARCH_DEFAULT;
  const o = raw as Record<string, unknown>;
  const daily = typeof o.daily === 'number' && Number.isInteger(o.daily) && o.daily >= 0 && o.daily <= IMAGE_DAILY_MAX ? o.daily : IMAGE_DAILY_DEFAULT;
  return { enabled: o.enabled !== false, daily };
}

// ------------------------------------------------------------- the photo

/** What the page sends: a resized JPEG or WebP. */
export const IMAGE_MAX_BYTES = 1_500_000;
export type PhotoMime = 'image/jpeg' | 'image/webp' | 'image/png';

/** `data:image/jpeg;base64,…` → the base64 body and its type, or null. The bytes are sniffed, not trusted. */
export function photoOf(raw: unknown): { mime: PhotoMime; data: string } | null {
  if (typeof raw !== 'string' || raw.length > Math.ceil((IMAGE_MAX_BYTES * 4) / 3) + 64) return null;
  const m = /^data:(image\/(?:jpeg|webp|png));base64,([A-Za-z0-9+/]+={0,2})$/.exec(raw);
  if (!m) return null;
  const data = m[2];
  if (data.length % 4 !== 0 || data.length > Math.ceil(IMAGE_MAX_BYTES / 3) * 4) return null;
  let head: string;
  try {
    head = atob(data.slice(0, 24));
  } catch {
    return null;
  }
  const b = (i: number) => head.charCodeAt(i);
  const sniffed: PhotoMime | null =
    b(0) === 0xff && b(1) === 0xd8 && b(2) === 0xff
      ? 'image/jpeg'
      : head.startsWith('RIFF') && head.slice(8, 12) === 'WEBP'
        ? 'image/webp'
        : b(0) === 0x89 && head.slice(1, 4) === 'PNG'
          ? 'image/png'
          : null;
  if (!sniffed || sniffed !== m[1]) return null;
  return { mime: sniffed, data };
}
