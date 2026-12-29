/** Only the community home feed uses these short-lived ranked lists.
 * The chronological projects directory and the following feed keep their cursors. */
import type { Context } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import type { AppContext } from '../lib/types';
import { badRequest, HttpError, jsonObject, notFound } from '../lib/http';
import { feedCursor } from '../lib/feedCursor';
import { rootDomainFrom } from '../lib/hosts';
import { withApprovalSchema } from '../lib/merchantApproval';
import { optimisticEmbed, runListed } from '../lib/listing';
import { rankFeed, hasPersonalReasons } from '../lib/feedCandidates';
import type { FeedPick } from '../lib/feedRanking';
import { feedPolicy, FEED_VERSION, notReported, suggestionAllowed, type FeedPolicy } from '../lib/feedPolicy';
import { postColumns, POST_FROM, POST_PUBLIC_SQL, postCard, postExclusionSql, nextPostCursor } from './communityPosts';

type RequestContext = Context<AppContext>;
type Row = Record<string, unknown>;
type Mode = 'personalized' | 'discovery' | 'latest';
const visible = `${POST_PUBLIC_SQL} AND ${postExclusionSql('?1')} AND ${suggestionAllowed}`;
const expired = () => badRequest('Refresh the feed', 'FEED_CURSOR_EXPIRED');
const privateHeaders = (c: RequestContext) => c.header('Cache-Control', 'private, no-store');

// Only the page being hydrated needs marks. Both lookups use the existing
// (user_id, post_id) keys. No extra round trips and no marks inside a cursor.
const cardColumns = (db: D1Database, schema: boolean) => `${postColumns(schema)},
  s.merchant_id AS feed_merchant_id,
  (${optimisticEmbed(db, 'pp')}) AS printer_listed,
  (${optimisticEmbed(db, 'mp')}) AS material_listed,
  (?1<>'' AND EXISTS (SELECT 1 FROM community_likes l WHERE l.user_id=?1 AND l.post_id=p.id)) AS viewer_liked,
  (?1<>'' AND EXISTS (SELECT 1 FROM community_saves s WHERE s.user_id=?1 AND s.post_id=p.id)) AS viewer_saved`;

/** One indexed recheck on Back, before the browser restores its cached rows. */
export async function validateFeedPage(c: RequestContext) {
  privateHeaders(c);
  const policy = await feedPolicy(c);
  const { items, version, privacy, localOrdering } = await jsonObject(c);
  if (policy.arm === 'off' || version !== FEED_VERSION + '/' + policy.arm || privacy !== policy.privacy
    || localOrdering !== policy.localOrdering
    || !Array.isArray(items) || !items.length || items.length > 120
    || !items.every(item => Array.isArray(item) && item.length === (policy.personalized ? 3 : 2)
      && item.every(value => typeof value === 'string' && value.length > 0 && value.length <= 80))) {
    return c.json({ success: true, valid: false });
  }
  // A cookie can change in another tab. A private order may only return
  // to its original reader. Public discovery has no measurement receipts.
  // Likes, saves and counters change without updating the post revision.
  const { results } = await c.env.DB.prepare(`SELECT p.id,
      p.like_count AS likes, p.comment_count AS comments, p.save_count AS saves, p.view_count AS views,
      (?1<>'' AND EXISTS (SELECT 1 FROM community_likes l WHERE l.user_id=?1 AND l.post_id=p.id)) AS liked,
      (?1<>'' AND EXISTS (SELECT 1 FROM community_saves s WHERE s.user_id=?1 AND s.post_id=p.id)) AS saved
    FROM json_each(?2) j
    CROSS JOIN community_posts p ON p.id=json_extract(j.value,'$[0]')
    WHERE p.updated_at=json_extract(j.value,'$[1]') AND ${visible}
      AND (?3='public' OR EXISTS (SELECT 1 FROM community_feed_exposures e
        WHERE e.token=json_extract(j.value,'$[2]') AND e.post_id=p.id
          AND e.user_id=?1 AND e.arm=?3 AND e.version=?4))
    ORDER BY j.key`)
    .bind(c.get('user')?.id ?? '', JSON.stringify(items), policy.arm, FEED_VERSION)
    .all<{ id: string; likes: number; comments: number; saves: number; views: number; liked: number; saved: number }>();
  if (results.length !== items.length) return c.json({ success: true, valid: false });
  const updates = results.map(({ id, liked, saved, ...counts }) => ({ id, counts, viewer: { liked: !!liked, saved: !!saved } }));
  return c.json({ success: true, valid: true, updates });
}

export async function changePreference(c: RequestContext) {
  privateHeaders(c);
  const user = c.get('user')!.id;
  const { personalized } = await jsonObject(c);
  if (typeof personalized !== 'boolean') throw badRequest('Expected a boolean preference');
  const db = c.env.DB;
  await db.batch([
    db.prepare(`INSERT INTO community_feed_preferences(user_id,personalized) VALUES(?,?)
      ON CONFLICT(user_id) DO UPDATE SET personalized=excluded.personalized, updated_at=CURRENT_TIMESTAMP`)
      .bind(user, Number(personalized)),
    db.prepare('DELETE FROM community_feed_pages WHERE subject=?').bind('user:' + user),
    ...(!personalized ? [db.prepare('DELETE FROM community_feed_exposures WHERE user_id=?').bind(user)] : []),
  ]);
  return c.json({ success: true, personalized });
}

export async function changeHidden(c: RequestContext, post: string, hidden: boolean) {
  privateHeaders(c);
  const user = c.get('user')!.id;
  const db = c.env.DB;
  if (hidden) {
    const result = await db.prepare(`INSERT INTO community_feed_hidden(user_id,post_id)
      SELECT ?1,p.id FROM community_posts p WHERE p.id=?2 AND ${POST_PUBLIC_SQL} AND ${postExclusionSql('?1')}
      ON CONFLICT(user_id,post_id) DO UPDATE SET created_at=excluded.created_at`).bind(user,post).run();
    if (!result.meta.changes) throw notFound('Project not found');
  } else {
    await db.prepare('DELETE FROM community_feed_hidden WHERE user_id=? AND post_id=?').bind(user,post).run();
  }
  return c.json({ success: true, hidden });
}

/** Tokens are server-issued capabilities for measurements only. No anonymous
 * events. One conditional insert protects against an opt-out racing a request. */
async function issueTokens(c: RequestContext, rows: Row[], arm: FeedPolicy['arm'], session: string) {
  const user = c.get('user')?.id;
  if (!user || !rows.length || (arm !== 'ranked' && arm !== 'control')) return [];
  const entries = rows.map(row => ({ token: crypto.randomUUID(), id: row.id, author: row.author_id }));
  const write = c.env.DB.prepare(`INSERT INTO community_feed_exposures(token,session_id,user_id,post_id,author_id,arm,version)
    SELECT json_extract(value,'$.token'),?2,?1,json_extract(value,'$.id'),json_extract(value,'$.author'),?3,?4
    FROM json_each(?5)
    WHERE NOT EXISTS(SELECT 1 FROM community_feed_preferences WHERE user_id=?1 AND personalized=0)`)
    .bind(user, session, arm, FEED_VERSION, JSON.stringify(entries)).run().catch(() => undefined);
  // Unlike the stable cursor, analytics never holds up or breaks a feed.
  try { c.executionCtx.waitUntil(write); } catch { await write; }
  return entries.map(entry => entry.token);
}

async function deliver(c: RequestContext, policy: FeedPolicy, mode: Mode, rows: Row[], picks: FeedPick[],
  next: string | null, session: string, measure = true) {
  const root = rootDomainFrom(c.env);
  const cards = rows.map(row => ({
    ...postCard({ ...row, printer_status: row.printer_listed ? row.printer_status : null,
      mat_status: row.material_listed ? row.mat_status : null }, root),
    viewer: { liked: !!row.viewer_liked, saved: !!row.viewer_saved },
  }));
  if (policy.arm === 'off') return c.json({ success: true, scope: 'foryou', posts: cards, next_cursor: next });
  const tokens = measure && policy.personalized ? await issueTokens(c, rows, policy.arm, session) : [];
  const posts = cards.map((card, index) => {
    const pick = picks[index];
    // The author may have edited a tag or material since this list was ranked.
    const value = pick?.value;
    const labels = pick?.reason === 'material' ? [card.material.name] : pick?.reason === 'printer' ? [card.printer.name] : card.tags;
    const current = value && labels
      .some(word => word.trim().toLowerCase() === value.toLowerCase());
    // /me/social returns merchant IDs. The project links to a separate
    // storefront ID. Only an already public, visible store may supply both.
    const merchantId = rows[index].feed_merchant_id;
    const store = policy.localOrdering && card.store && typeof merchantId === 'string'
      ? { ...card.store, merchantId } : card.store;
    return { ...card, store, suggestion: { reason: value && !current ? 'discover' : pick?.reason ?? 'recent',
      revision: rows[index].updated_at, ...(current && { value }), ...(tokens[index] && { token: tokens[index] }) } };
  });
  return c.json({ success: true, scope: 'foryou', posts, next_cursor: next,
    ranking: { mode, version: FEED_VERSION + '/' + policy.arm, enabled: true,
      ...(mode === 'latest' && policy.arm !== 'control' && { degraded: true }),
      personalized: policy.personalized, privacy: policy.privacy, localOrdering: policy.localOrdering } });
}

async function latest(db: D1Database, user: string, raw: string, limit: number, skip: string[] = []) {
  const cursor = feedCursor(raw);
  const read = (where: string) => withApprovalSchema(schema => runListed(db,
    `SELECT ${cardColumns(db,schema)} ${POST_FROM}
       WHERE ${where} AND (?2='' OR p.published_at < ?2 OR (p.published_at=?2 AND p.id<?3))
       AND p.id NOT IN (SELECT value FROM json_each(?4))
       ORDER BY p.published_at DESC,p.id DESC LIMIT ?5`,
    sql => db.prepare(sql).bind(user, cursor.at, cursor.id, JSON.stringify(skip), limit + 1).all<Row>()));
  const { results } = await read(visible).catch((error: unknown) => {
    // Pre-0275 only. No hide state exists yet. Retain every older safety predicate.
    if (!(error instanceof Error) || !/no such table: (?:main\.)?community_feed_hidden\b/i.test(error.message)) throw error;
    return read(`${POST_PUBLIC_SQL} AND ${postExclusionSql('?1')} AND ${notReported}`);
  });
  const next = nextPostCursor(results, limit);
  return { rows: results, next };
}

const guestCookie = 'levo_feed_page';
const uuid = /^[a-f0-9-]{36}$/;
interface Snapshot { items: string; mode: Mode }
async function ranked(c: RequestContext, policy: FeedPolicy, raw: string, limit: number): Promise<Response> {
  const db = c.env.DB;
  const user = c.get('user')?.id ?? '';
  const guest = user ? '' : getCookie(c, guestCookie) ?? '';
  const guestKey = uuid.test(guest) ? guest : crypto.randomUUID();
  const subject = user ? 'user:' + user : 'guest:' + guestKey;
  const version = FEED_VERSION + '/' + policy.arm;
  const [, id, position, ...tail] = raw.split('.');
  const session = id || crypto.randomUUID();
  const offset = Number(position ?? '0');
  let picks: FeedPick[];
  let mode: Mode;
  if (raw) {
    if (!uuid.test(id) || !/^[0-9]{1,3}$/.test(position) || raw.length>280) throw expired();
    const snapshot = await db.prepare(`SELECT items,mode FROM community_feed_pages WHERE id=? AND subject=?
      AND version=? AND created_at>datetime('now','-20 minutes')`).bind(session,subject,version).first<Snapshot>();
    if (!snapshot) throw expired();
    picks = JSON.parse(snapshot.items);
    mode = snapshot.mode;
    if (offset > picks.length || (tail.length && offset !== picks.length)) throw expired();
  } else {
    picks = await rankFeed(db, user || null, policy.arm === 'ranked', suggestionAllowed, Date.now());
    mode = policy.arm === 'ranked' && hasPersonalReasons(picks) ? 'personalized' : 'discovery';
  }

  // Normally only limit+1 IDs need a visibility check. If any are gone,
  // refill once from the remaining IDs, preserving absolute cursor positions.
  const ids = picks.map(p => p.id);
  const hydrate = (start: number, end: number, count: number, persist = false) =>
    withApprovalSchema(schema => runListed(db,
    `WITH page AS MATERIALIZED (
       SELECT p.id,j.key+?3 AS pos FROM json_each(?2) j CROSS JOIN community_posts p ON p.id=j.value
       WHERE ${visible} ORDER BY j.key LIMIT ?4
     ) SELECT ${cardColumns(db,schema)},page.pos AS feed_position ${POST_FROM}
       JOIN page ON page.id=p.id ORDER BY page.pos`,
    async sql => {
      const read = db.prepare(sql).bind(user, JSON.stringify(ids.slice(start, end)), start, count);
      // Persist the cursor and read the first page in a single D1 transaction.
      return persist ? db.batch<Row>([read, snapshot()]) : [await read.all<Row>()];
    }));
  // An opt-out in another tab can race the initial policy read.
  const needsPreference = policy.personalized || policy.localOrdering === true;
  const snapshot = () => db.prepare(`INSERT INTO community_feed_pages(id,subject,version,items,mode)
    SELECT ?1,?2,?3,?4,?5 WHERE ?6=0 OR NOT EXISTS
      (SELECT 1 FROM community_feed_preferences WHERE user_id=?7 AND personalized=0)`)
    .bind(session,subject,version,JSON.stringify(picks),mode,Number(needsPreference),user);
  const publicPage = () => ranked(c, { ...policy, arm: 'public', personalized: false,
    localOrdering: policy.privacy ? false : undefined }, '', limit);
  const end = offset + limit + 1;
  const needsSnapshot = !raw && ids.length > limit;
  const results: Row[] = [];
  if (offset < ids.length) {
    const [page, saved] = await hydrate(offset, end, limit + 1, needsSnapshot);
    if (saved && !saved.meta.changes && needsPreference) return publicPage();
    results.push(...page.results);
    if (results.length <= limit && end < ids.length) {
      const [fill] = await hydrate(end, ids.length, limit + 1 - results.length);
      results.push(...fill.results);
    }
  }
  const rows = results.slice(0,limit);
  const reasons = rows.map(r => picks[Number(r.feed_position)]);
  let next: string | null = null;
  if (results.length > limit) {
    next = `fy1.${session}.${Number(rows[limit-1].feed_position)+1}`;
  } else {
    // The ranked pool is deliberately finite. Older work must remain reachable
    // without showing a previously ranked card again.
    const room = limit - rows.length;
    const older = await latest(db, user, tail.join('.'), Math.max(1,room), ids);
    rows.push(...older.rows.slice(0,room));
    const more = room === 0 ? older.rows.length > 0 : !!older.next;
    if (more) next = `fy1.${session}.${ids.length}` + (room && older.next ? '.' + older.next : '');
  }
  if (!raw && next) {
    if (!needsSnapshot) {
      const saved = await snapshot().run();
      if (!saved.meta.changes && needsPreference) return publicPage();
    }
    if (!user) setCookie(c,guestCookie,guestKey,{
      maxAge: 1200, path: '/api/community/feed', httpOnly: true, sameSite: 'Lax', secure: true,
    });
  }
  return deliver(c,policy,mode,rows,reasons,next,session);
}

export async function forYou(c: RequestContext, limit: number) {
  privateHeaders(c);
  const policy = await feedPolicy(c);
  const raw = c.req.query('cursor') ?? '';
  const opaque = raw.startsWith('fy1.');
  const useRank = policy.arm === 'ranked' || policy.arm === 'public';
  if (opaque && !useRank) throw expired();
  if (useRank && (!raw || opaque)) {
    try {
      return await ranked(c, policy, raw, limit);
    } catch (error) {
      if (error instanceof HttpError) throw error;
      if (opaque) throw expired(); // never treat the previous viewer's position as a date
      console.warn('community feed: ranking unavailable, serving latest');
    }
  }
  const page = await latest(c.env.DB,c.get('user')?.id ?? '',raw,limit);
  return deliver(c,policy,'latest',page.rows,[],page.next,crypto.randomUUID(),policy.arm === 'control');
}
