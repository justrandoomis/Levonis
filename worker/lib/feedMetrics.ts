/**
 * One receipt per served card. A batch updates existing receipts only.
 * Ignore times and identities supplied by clients except a small allowance
 * for the foreground impression waiting in the client's three-second queue.
 */
import type { Context } from 'hono';
import type { AppContext } from './types';
import { badRequest, unauthorized } from './http';
import { waitUntilFrom } from './eventBus';
import { POST_PUBLIC_SQL, postExclusionSql } from '../routes/communityPosts';
import { suggestionAllowed } from './feedPolicy';

const TOKEN = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const object = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const natural = (n: unknown, max: number): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= max;
const keys = new Set(['token', 'impressionDelayMs', 'loadMs', 'detail', 'photo', 'share', 'video']);
const videoKeys = new Set(['mediaId', 'watchMs', 'durationMs', 'finished', 'replayed', 'skipped']);

function validVideo(v: unknown) {
  if (!object(v) || Object.keys(v).some(k => !videoKeys.has(k))) return false;
  if (typeof v.mediaId !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(v.mediaId)) return false;
  if (!natural(v.durationMs, 36_000_000) || !natural(v.watchMs, v.durationMs) || v.watchMs === 0) return false;
  if (['finished', 'replayed', 'skipped'].some(k => typeof v[k] !== 'boolean')) return false;
  if (v.finished && v.watchMs < 0.9 * v.durationMs) return false;
  if (v.replayed && !v.finished) return false;
  return !v.skipped || (v.watchMs < 3000 && v.watchMs < 0.25 * v.durationMs);
}

function validBatch(data: unknown): data is { events: unknown[] } {
  if (!object(data) || Object.keys(data).length !== 1 || !Array.isArray(data.events)) return false;
  if (data.events.length < 1 || data.events.length > 12) return false;
  const tokens = new Set<string>();
  return data.events.every((e: unknown) => {
    if (!object(e) || Object.keys(e).length < 2 || Object.keys(e).some(k => !keys.has(k))) return false;
    if (typeof e.token !== 'string' || !TOKEN.test(e.token) || tokens.has(e.token)) return false;
    tokens.add(e.token);
    return (!('impressionDelayMs' in e) || natural(e.impressionDelayMs, 6000))
      && (!('loadMs' in e) || natural(e.loadMs, 60_000))
      && ['detail', 'photo', 'share'].every(k => !(k in e) || e[k] === true)
      && (!('video' in e) || validVideo(e.video));
  });
}

// Start at the small batch and look up receipts by primary key. The media
// check disallows playing a static cover or attaching another post's clip.
// Video progress is a monotonic high-water mark for the first played clip.
// A later, longer play can clear an early skip, even out of delivery order.
export const FEED_EVENT_SQL = `
WITH permitted AS MATERIALIZED (
 SELECT r.token AS receipt,
        json_extract(j.value,'$.impressionDelayMs') AS delay,
        json_extract(j.value,'$.loadMs') AS latency,
        json_extract(j.value,'$.detail') AS opened,
        CASE WHEN json_extract(j.value,'$.photo') THEN EXISTS (
          SELECT 1 FROM community_post_media pic WHERE pic.post_id=p.id AND pic.kind='image'
        ) END AS browsed,
        json_extract(j.value,'$.share') AS shared,
        m.id AS clip,
        json_extract(j.value,'$.video.watchMs') AS watched,
        json_extract(j.value,'$.video.durationMs') AS duration,
        json_extract(j.value,'$.video.finished') AS ended,
        json_extract(j.value,'$.video.replayed') AS replay,
        json_extract(j.value,'$.video.skipped') AS skip
 FROM json_each(?2) j
 CROSS JOIN community_feed_exposures r ON r.token=json_extract(j.value,'$.token')
 CROSS JOIN community_posts p ON p.id=r.post_id
 LEFT JOIN community_post_media m ON m.id=json_extract(j.value,'$.video.mediaId')
   AND m.post_id=p.id AND m.kind='video'
   AND (COALESCE(m.duration_s,0)<=0 OR ABS(1000*m.duration_s-json_extract(j.value,'$.video.durationMs'))<=1500)
   AND (r.video_id IS NULL OR r.video_id=m.id)
   AND (r.duration_ms=0 OR r.duration_ms=json_extract(j.value,'$.video.durationMs'))
 WHERE r.user_id=?1 AND r.created_at BETWEEN datetime('now','-1 hour') AND datetime('now')
   AND NOT EXISTS (SELECT 1 FROM community_feed_preferences WHERE user_id=?1 AND personalized=0)
   AND ${POST_PUBLIC_SQL} AND ${postExclusionSql('?1')} AND ${suggestionAllowed}
)
UPDATE community_feed_exposures AS e SET
 impression_at = COALESCE(e.impression_at, CASE WHEN delay IS NOT NULL THEN
   MAX(e.created_at, datetime('now', '-' || CAST((delay+999)/1000 AS INTEGER) || ' seconds')) END),
 load_ms = COALESCE(e.load_ms, latency),
 detail_at = COALESCE(e.detail_at, CASE WHEN opened THEN datetime('now') END),
 photo_at = COALESCE(e.photo_at, CASE WHEN browsed THEN datetime('now') END),
 share_at = COALESCE(e.share_at, CASE WHEN shared THEN datetime('now') END),
 video_id = COALESCE(e.video_id,clip),
 duration_ms = CASE WHEN clip IS NOT NULL THEN duration ELSE e.duration_ms END,
 video_ms = CASE WHEN clip IS NOT NULL THEN MAX(e.video_ms, watched) ELSE e.video_ms END,
 finished = CASE WHEN clip IS NOT NULL THEN MAX(e.finished, ended) ELSE e.finished END,
 replayed = CASE WHEN clip IS NOT NULL THEN MAX(e.replayed, replay) ELSE e.replayed END,
 skipped = CASE WHEN clip IS NULL THEN e.skipped
                WHEN MAX(e.video_ms, watched) >= MIN(3000, 0.25*duration) THEN 0
                ELSE MAX(e.skipped, skip) END
FROM permitted WHERE e.token = receipt`;

export async function recordFeedEvents(c: Context<AppContext>) {
  const user = c.get('user');
  if (!user) throw unauthorized();
  const ack = () => c.json({ success: true });
  c.header('Cache-Control', 'private, no-store');
  if (c.req.header('DNT') === '1' || c.req.header('Sec-GPC') === '1') return ack();
  const invalid = () => badRequest('Invalid feed events', 'INVALID_FEED_EVENTS');
  if (Number(c.req.header('Content-Length')) > 8192) throw invalid();
  const body = await c.req.text();
  if (body.length > 8192) throw invalid();
  let data: unknown;
  try { data = JSON.parse(body); } catch { throw invalid(); }
  if (!validBatch(data)) throw invalid();
  const events = JSON.stringify(data.events);

  // No per-token acknowledgement or retries. Neither an old schema nor
  // unavailable metrics should change what the reader sees.
  const write = async () => {
    try {
      await c.env.DB.prepare(FEED_EVENT_SQL).bind(user.id, events).run();
    } catch {
      console.warn('feed metrics unavailable');
    }
  };
  const defer = waitUntilFrom(c);
  if (defer) defer(write());
  else await write();
  return ack();
}
