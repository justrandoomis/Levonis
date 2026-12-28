import type { Context } from 'hono';
import type { AppContext } from '../types';
import { HttpError } from '../http';
import { rateLimit } from '../ratelimit';
import { IMAGE_SEARCH_SETTING_KEY, imageSearchFromSetting } from './imageSearch';
import { isValidGtin } from '@levonis/catalog/deviceSerials';
import { isKitNumber } from './kitNumbers';
import { indexSearch } from '../visual/indexer';
import { barcodeItems, visualItems } from '../visual/choices';

export async function limitPhotoSearch(c: Context<AppContext>): Promise<void> {
  await rateLimit(c, 'search-image', 6, 60);
  await rateLimit(c, 'search-image-day', 40, 86_400);
}

export const IMAGE_DAY_KEY = 'search-image-day:all';

/** Take one slot of the shop's daily total if it stays at or under `cap`. Never throws: a failed write refuses. */
export async function takeDaySlot(db: D1Database, cap: number, nowMs = Date.now()): Promise<boolean> {
  if (cap <= 0) return false;
  const now = Math.floor(nowMs / 1000);
  const windowStart = now - (now % 86_400);
  try {
    const row = await db
      .prepare(
        `INSERT INTO rate_limits (key, window_start, count) VALUES (?1, ?2, 1)
         ON CONFLICT(key) DO UPDATE SET
           count = CASE WHEN window_start = ?2 THEN count + 1 ELSE 1 END,
           window_start = ?2
         WHERE rate_limits.window_start <> ?2 OR rate_limits.count < ?3
         RETURNING count`
      )
      .bind(IMAGE_DAY_KEY, windowStart, cap)
      .first<{ count: number }>();
    return !!row;
  } catch {
    return false;
  }
}

/** Photos taken from the shop's daily total today (0 once the day has turned), for the owner's card. */
export async function imageDayUsed(db: D1Database, nowMs = Date.now()): Promise<number> {
  const now = Math.floor(nowMs / 1000);
  try {
    const row = await db.prepare('SELECT window_start, count FROM rate_limits WHERE key = ?').bind(IMAGE_DAY_KEY).first<{ window_start: number; count: number }>();
    return row && row.window_start === now - (now % 86_400) ? row.count : 0;
  } catch {
    return 0;
  }
}

const unavailable = () => new HttpError(409, 'Search by photo is not available right now.', 'IMAGE_SEARCH_UNAVAILABLE');

async function readSetting(db: D1Database) {
  try {
    const row = await db.prepare('SELECT value FROM admin_settings WHERE key = ?').bind(IMAGE_SEARCH_SETTING_KEY).first<{ value: string }>();
    return imageSearchFromSetting(row?.value);
  } catch {
    throw unavailable();
  }
}

export async function searchPhoto(c: Context<AppContext>, bytes: Uint8Array, mime: string, photoCode?: unknown) {
  if (c.env.VISUAL_ENABLED !== '1') throw new HttpError(404, 'Disabled', 'DISABLED');
  await limitPhotoSearch(c);
  const config = await readSetting(c.env.DB);
  if (!config.enabled) throw new HttpError(403, 'Disabled', 'DISABLED');
  if (!await takeDaySlot(c.env.DB, config.daily)) throw new HttpError(429, 'Limit reached', 'RATE_LIMIT');
  const found = await indexSearch(c.env, bytes, mime, c.req.raw.signal);
  // A locally read kit number or GTIN can recover a label-only screenshot.
  // Recheck live visibility. A printed label alone never proves a variant,
  // and a conflicting guess cannot displace a strong geometric match.
  if (typeof photoCode === 'string' && photoCode.length <= 32 &&
      (isKitNumber(photoCode) || (/^\d{8,14}$/.test(photoCode) && isValidGtin(photoCode)))) {
    const suggestions = await barcodeItems(c, photoCode, 'manual');
    const rows = found.status === 'match'
      ? suggestions.items.filter(s => s.product.id === found.hits[0]?.product_id) : suggestions.items;
    if (rows.length) return { status: 'similar' as const, items: rows };
  }
  const items = await visualItems(c, found.hits.slice(0, 10));
  const first = items[0]?.product.id;
  const exact = found.status === 'match' && first && first === found.hits[0]?.product_id;
  return {status: !items.length ? 'none' as const : exact ? 'match' as const : 'similar' as const, items};
}
