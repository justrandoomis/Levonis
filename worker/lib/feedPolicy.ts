import type { Context } from 'hono';
import type { AppContext } from './types';
import { FEED_WEIGHTS } from './feedRanking';

/** Used on both retrieval and delivery, even when the ranker is off or failed.
 * A report excludes only its author's own recommendations. */
export const notReported = `NOT EXISTS (SELECT 1 FROM community_reports r
  WHERE r.reporter_id=?1 AND r.target_type='post' AND r.target_id=p.id)`;
export const suggestionAllowed = `(?1 = '' OR (
  NOT EXISTS (SELECT 1 FROM community_feed_hidden h WHERE h.user_id=?1 AND h.post_id=p.id)
  AND ${notReported}))`;

export const FEED_SWITCH = 'communityFeedExperiment';
export const FEED_VERSION = FEED_WEIGHTS.version;
export type FeedArm = 'control' | 'ranked' | 'public' | 'off';
export interface FeedPolicy {
  arm: FeedArm;
  personalized: boolean;
  privacy: boolean;
  /** On-device ordering only. A privacy signal always keeps the server on public results. */
  localOrdering?: boolean;
}

/** A stable, non-secret bucket per user, independent of refresh, time and device. */
export function feedBucket(user: string): number {
  let value = 2166136261;
  for (const character of 'levo-feed-1/' + user) value = Math.imul(value ^ character.charCodeAt(0), 16777619);
  return (value >>> 0) % 100;
}

export async function feedPolicy(c: Context<AppContext>): Promise<FeedPolicy> {
  const id = c.get('user')?.id ?? '';
  const privacy = c.req.header('DNT') === '1' || c.req.header('Sec-GPC') === '1';
  const off: FeedPolicy = { arm: 'off', personalized: false, privacy };
  try {
    const row = await c.env.DB.prepare(
      `SELECT value, COALESCE((SELECT personalized FROM community_feed_preferences WHERE user_id=?1),1) AS opted
       FROM admin_settings WHERE key=?2`
    ).bind(id, FEED_SWITCH).first<{ value: string; opted: number }>();
    if (!row) return off;
    const config = JSON.parse(row.value);
    const percent = config?.rankedPercent ?? 50;
    if (config?.enabled !== true || !Number.isInteger(percent) || percent < 0 || percent > 100) return off;
    if (id && privacy) return { arm: 'public', personalized: false, privacy, localOrdering: row.opted === 1 };
    if (!id || !row.opted) return { arm: 'public', personalized: false, privacy };
    return { arm: feedBucket(id) < percent ? 'ranked' : 'control', personalized: true, privacy };
  } catch {
    // No valid switch means no personalized results and no measurement.
    return off;
  }
}

/** Expired cursors stop working at read time, even if this maintenance tick is delayed. */
export async function pruneFeedData(db: D1Database) {
  await db.batch([
    db.prepare(`DELETE FROM community_feed_pages WHERE id IN
      (SELECT id FROM community_feed_pages WHERE created_at<=datetime('now','-20 minutes') ORDER BY created_at LIMIT 2000)`),
    db.prepare(`DELETE FROM community_feed_exposures WHERE token IN
      (SELECT token FROM community_feed_exposures WHERE created_at<datetime('now','-14 days') ORDER BY created_at LIMIT 10000)`),
  ]);
}
