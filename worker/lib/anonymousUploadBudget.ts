/**
 * ONE DAILY CEILING FOR EVERY GUEST UPLOAD IN THE SHOP (security round
 * 2026-12-02, DECISIONS row 384).
 *
 * The print-quote calculator takes a model from a guest (§23: asking for an
 * account first is how a visitor goes elsewhere). Its limit is per address —
 * 20 files of up to 40 MB an hour — so anyone rotating addresses could keep
 * writing to R2, and paying for it, without end. The shop as a whole now takes
 * at most `ANON_UPLOAD_DAILY_FILES` guest files and `ANON_UPLOAD_DAILY_BYTES`
 * of them per Baghdad day; past either, a guest is asked to sign in (a
 * signed-in account and the staff are never counted here — their uploads
 * already carry their own per-account quotas).
 *
 * Charged BEFORE the R2 write, in ONE statement (two counters upserted in
 * the existing `rate_limits` table, keyed by the day). A refused upload is
 * charged too: a flood is what this exists to stop, and the window ends with
 * the day either way.
 */
import { HttpError } from './http';

const MiB = 1024 * 1024;
export const ANON_UPLOAD_DAILY_FILES = 300;
export const ANON_UPLOAD_DAILY_BYTES = 300 * MiB;

/** The start of the Baghdad day (UTC+3) holding `nowMs`, in epoch seconds — the `rate_limits.window_start` unit. */
export function baghdadDayStart(nowMs: number): number {
  const day = Math.floor((nowMs + 3 * 3_600_000) / 86_400_000);
  return day * 86_400 - 3 * 3_600;
}

export function anonymousUploadsPaused(): HttpError {
  return new HttpError(
    429,
    'استقبال ملفات الزوّار متوقف لبقية اليوم — سجّل الدخول لرفع ملفك. / Guest uploads are paused for the rest of today — sign in to upload your file. / وەرگرتنی فایلی میوانان بۆ ئەمڕۆ ڕاگیراوە — بچۆ ژوورەوە بۆ بارکردنی فایلەکەت.',
    'GUEST_UPLOADS_PAUSED'
  );
}

/**
 * Charges one guest file of `bytes` to today's shop-wide budget; throws
 * GUEST_UPLOADS_PAUSED when the day's count or bytes would pass the ceiling.
 */
export async function chargeAnonymousUpload(db: D1Database, bytes: number, nowMs = Date.now()): Promise<void> {
  const windowStart = baghdadDayStart(nowMs);
  const kib = Math.max(1, Math.ceil(bytes / 1024));
  const { results } = await db
    .prepare(
      `INSERT INTO rate_limits (key, window_start, count) VALUES ('anon-upload:files', ?1, 1), ('anon-upload:kib', ?1, ?2)
       ON CONFLICT(key) DO UPDATE SET
         count = CASE WHEN window_start = ?1 THEN count + excluded.count ELSE excluded.count END,
         window_start = ?1
       RETURNING key, count`
    )
    .bind(windowStart, kib)
    .all<{ key: string; count: number }>();
  const counted = new Map((results ?? []).map((r) => [String(r.key), Number(r.count)]));
  const fileCount = counted.get('anon-upload:files') ?? 0;
  const kibCount = counted.get('anon-upload:kib') ?? 0;
  if (fileCount > ANON_UPLOAD_DAILY_FILES || kibCount > ANON_UPLOAD_DAILY_BYTES / 1024) throw anonymousUploadsPaused();
}
