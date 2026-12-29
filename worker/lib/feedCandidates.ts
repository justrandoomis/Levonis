/**
 * Bounded source reads for «لك». The first batch reads the viewer's active
 * signals. The second read joins narrow, indexed pools to the visibility
 * predicate. Hydrating full cards remains the route's job, one page at a time.
 */
import { POST_PUBLIC_SQL, postExclusionSql } from '../routes/communityPosts';
import { buildInterests, selectFeed, FEED_WEIGHTS as W, type FeedCandidate, type FeedHistory, type FeedPick } from './feedRanking';

export { hasPersonalReasons } from './feedRanking';

const FEATURES = `p.id, p.author_id, p.material_product_id, p.material,
                  p.printer_product_id, p.printer_name, p.tags`;

// These are the three partial indexes' predicates, not the eligibility rule.
// Limit the key scans before checking consent and blocks, so even years of
// revoked posts or drafts never turn one page request into a full scan.
const INDEX_FILTER = "p.state = 'published' AND p.visibility = 'public' AND p.admin_hidden_at IS NULL";

// The extra condition is trusted route SQL for reports and «not interested».
// No filter, post ID, tag or free text from a request is interpolated.
const eligibility = (extraSql: string) =>
  `${POST_PUBLIC_SQL} AND ${postExclusionSql('?1')} AND (${extraSql || '1'})`;

async function interests(db: D1Database, viewer: string, eligible: string, now: number) {
  const [activity, following] = await db.batch<FeedHistory | { user_id: string }>([
    db.prepare(`
      WITH saves AS MATERIALIZED (
        SELECT post_id, created_at FROM community_saves WHERE user_id = ?1 ORDER BY created_at DESC LIMIT 32
      ), likes AS MATERIALIZED (
        SELECT post_id, created_at FROM community_likes WHERE user_id = ?1 ORDER BY created_at DESC LIMIT 32
      ), visits AS MATERIALIZED (
        SELECT post_id, created_at, detail_at, photo_at, share_at, video_ms, duration_ms, finished, replayed, skipped
          FROM community_feed_exposures WHERE user_id = ?1 AND created_at>=datetime('now','-14 days') ORDER BY created_at DESC LIMIT 72
      ), signals(post_id, at, action, detail_at, photo_at, share_at, video_ms, duration_ms, finished, replayed, skipped) AS (
        SELECT post_id, created_at, 'save', NULL, NULL, NULL, 0, 0, 0, 0, 0 FROM saves
        UNION ALL SELECT post_id, created_at, 'like', NULL, NULL, NULL, 0, 0, 0, 0, 0 FROM likes
        UNION ALL SELECT post_id, created_at, 'visit', detail_at, photo_at, share_at,
                         video_ms, duration_ms, finished, replayed, skipped FROM visits
             WHERE detail_at IS NOT NULL OR photo_at IS NOT NULL OR share_at IS NOT NULL OR video_ms > 0
      )
      SELECT ${FEATURES}, s.at, s.action, s.detail_at, s.photo_at, s.share_at, s.video_ms,
             s.duration_ms, s.finished, s.replayed, s.skipped
        FROM signals s JOIN community_posts p ON p.id = s.post_id
       WHERE p.author_id <> ?1 AND ${eligible}
    `).bind(viewer),
    db.prepare(`
      SELECT * FROM (
        SELECT * FROM (SELECT user_id, created_at FROM user_follows WHERE follower_id = ?1 LIMIT 64)
        UNION ALL
        SELECT * FROM (SELECT m.user_id, f.created_at FROM follows f JOIN community_merchants m ON m.id = f.merchant_id
                       WHERE f.user_id = ?1 LIMIT 64)
      ) ORDER BY created_at DESC, user_id
    `).bind(viewer),
  ]);
  return buildInterests(
    activity.results.filter((r): r is FeedHistory => 'action' in r),
    following.results.flatMap(r => 'user_id' in r ? [r.user_id] : []),
    now,
  );
}

const strongest = (scores: Map<string, number>) => [...scores]
  .filter(([, strength]) => strength > 0)
  .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  .slice(0, 3).map(([id]) => id);

/** The three existing chronological indexes (feed, engagement, author) and
 * two partial product indexes bound the work even for a very common material.
 * Each branch selects only IDs. Apply the same eligibility gate to their union.
 * Extra keys cannot multiply requests and each key is a bound parameter. */
export async function rankFeed(
  db: D1Database,
  viewer: string | null,
  personalize: boolean,
  extraSql: string,
  now: number,
): Promise<FeedPick[]> {
  const eligible = eligibility(extraSql);
  const interest = viewer && personalize
    ? await interests(db, viewer, eligible, now)
    : buildInterests([], [], now);

  // One compound term per source, never per key. Each key performs an
  // indexed top-12 seek, with no unbounded IN-list sort or N+1 D1 calls.
  const source = (column: 'material_product_id' | 'printer_product_id' | 'author_id', bind: number) => {
    const byMaker = column === 'author_id';
    return `SELECT found.value AS id FROM json_each(?${bind}) k
      CROSS JOIN json_each((SELECT json_group_array(id) FROM (
        SELECT p.id FROM community_posts p
         WHERE p.${column} = k.value ${byMaker ? '' : 'AND ' + INDEX_FILTER}
         ORDER BY ${byMaker ? 'p.created_at DESC' : 'p.published_at DESC, p.id DESC'} LIMIT 12))) found`;
  };
  // Include both followed accounts and affinity for creators without a follow.
  const makers = new Set([...interest.followed].slice(0, 8).concat(strongest(interest.authors)));

  // One bounded sample across the community replaces a count query per card.
  // A member contributes at most one success and one impression per project.
  // No member IDs or event details from other viewers leave the query.
  const { results } = await db.prepare(`
    WITH sample AS (
      SELECT user_id, post_id, impression_at, saved_at, detail_at, photo_at, share_at,
             video_ms, duration_ms
        FROM community_feed_exposures WHERE created_at>=datetime('now','-14 days') ORDER BY created_at DESC LIMIT 480
    ), quality AS MATERIALIZED (
      SELECT post_id, COUNT(DISTINCT user_id) AS viewers,
             COUNT(DISTINCT CASE WHEN saved_at IS NOT NULL OR detail_at IS NOT NULL OR photo_at IS NOT NULL OR share_at IS NOT NULL
                 OR (video_ms > 0 AND duration_ms > 0 AND video_ms >= duration_ms *
                       CASE WHEN duration_ms <= ${W.shortMs} THEN ${W.shortFraction}
                            WHEN duration_ms <= ${W.mediumMs} THEN ${W.mediumFraction} ELSE ${W.longFraction} END)
                   THEN user_id END) AS engaged
        FROM sample WHERE impression_at IS NOT NULL GROUP BY post_id
    ), pool(id) AS MATERIALIZED (
      SELECT id FROM (SELECT p.id FROM community_posts p WHERE ${INDEX_FILTER}
                      ORDER BY p.published_at DESC, p.id DESC LIMIT 180)
      UNION SELECT id FROM (SELECT post_id AS id FROM quality WHERE engaged > 0
                      ORDER BY engaged * 1.0 / (viewers + ${W.priorUsers}) DESC, post_id LIMIT 24)
      UNION ${source('material_product_id', 2)}
      UNION ${source('printer_product_id', 3)}
      UNION ${source('author_id', 4)}
    )
    SELECT ${FEATURES}, p.published_at, p.like_count AS likes, p.save_count AS saves,
           u.follower_count AS followers, COALESCE(q.viewers, 0) AS viewers, COALESCE(q.engaged, 0) AS engaged
      FROM pool CROSS JOIN community_posts p ON p.id = pool.id
      JOIN users u ON u.id = p.author_id
      LEFT JOIN quality q ON q.post_id = p.id
     WHERE ${eligible}
  `).bind(viewer ?? '', JSON.stringify(strongest(interest.materials)),
    JSON.stringify(strongest(interest.printers)), JSON.stringify([...makers])).all<FeedCandidate>();
  return selectFeed(results, interest, now);
}
