import assert from 'node:assert/strict';
import { test } from 'node:test';
import { asD1, freshDb } from './fixtures/app';
import { hasPersonalReasons, rankFeed } from '../worker/lib/feedCandidates';
import { suggestionAllowed as extra } from '../worker/lib/feedPolicy';
import {
  buildInterests, FEED_WEIGHTS, selectFeed, watchStrength, type FeedCandidate, type FeedHistory,
} from '../worker/lib/feedRanking';

const date = '2026-12-15T12:00:00.000Z';
const now = Date.parse(date);
const candidate = (id: string, override: Partial<FeedCandidate> = {}): FeedCandidate => ({
  id, author_id: 'a-' + id, material: '', material_product_id: null, printer_name: '', printer_product_id: null,
  tags: '[]', published_at: date, likes: 0, saves: 0, viewers: 0, engaged: 0, followers: 40, ...override,
});
const event = (id: string, override: Partial<FeedHistory> = {}): FeedHistory => ({
  ...candidate(id), action: 'save', at: date, detail_at: null, photo_at: null, share_at: null,
  video_ms: 0, duration_ms: 0, finished: 0, replayed: 0, skipped: 0, ...override,
});
const cold = buildInterests([], [], now);

test('equal age and popularity, different interests; switching material outranks old habits', () => {
  const pla = candidate('sculpture', { material: 'PLA', tags: '["Art","sculpture"]' });
  const petg = candidate('gears', { material: 'PETG', tags: '["mechanical"]' });
  const saved = event('prior', { material: 'pla', tags: '["ART"]' });
  const pick = (history: FeedHistory[], follows: string[] = []) =>
    selectFeed([petg, pla], buildInterests(history, follows, now), now)[0];
  assert.deepEqual(pick([saved]), { id: 'sculpture', reason: 'material', value: 'PLA' });
  assert.deepEqual(pick([], [petg.author_id]), { id: 'gears', reason: 'following' });
  const recent = event('new', { action: 'like', material: 'PETG' });
  assert.equal(pick([saved, recent]).id, 'sculpture');
  assert.equal(pick([{ ...saved, at: '2026-10-01 00:00:00' }, recent]).id, 'gears');
  assert.equal(pick([event('saved', { tags: '["mechanical"]' })]).reason, 'tag');
  assert.equal(pick([event('saved', { author_id: pla.author_id })]).reason, 'maker');
});

test('12 independent projects can fill the 6/3/2/1 mix; new makers are visible even with zero engagement', () => {
  const six = Array.from({ length: 6 }, (_, i) => candidate('p' + i, { material: 'PLA' }));
  const three = ['a', 'b', 'c'].map(k => candidate(k));
  const two = ['d', 'e'].map(k => candidate(k, { followers: 0 }));
  const popular = candidate('f', { viewers: 30, engaged: 24 });
  const rows = [...six, ...three, ...two, popular, popular];
  const mix = selectFeed(rows, buildInterests([event('s', { material: 'PLA' })], three.map(p => p.author_id), now), now);
  assert.equal(new Set(mix.map(p => p.id)).size, 12);
  assert.equal(mix.length, 12);
  assert.deepEqual(mix.map(p => p.reason).sort(), [
    'discover', 'discover', 'following', 'following', 'following',
    'material', 'material', 'material', 'material', 'material', 'material', 'popular',
  ]);
  const general = selectFeed(rows, cold, now);
  assert.equal(hasPersonalReasons(general), false);
  assert.equal(general[1].reason, 'discover');
  assert.ok(general.some(p => p.id === 'f'));
});

test('avoid adjacent makers, fill sparse pages and cap one creator and duplicate interactions', () => {
  const rows = ['z', 'y', 'x'].map(id => candidate(id, { author_id: 'one', saves: 10 }));
  rows.push(candidate('a'));
  const picks = selectFeed(rows, cold, now);
  assert.equal(picks.length, 4);
  assert.equal(picks[1].id, 'a');
  const activity = rows.map(p => event(p.id, { author_id: p.author_id, material: 'PLA' }));
  assert.equal(buildInterests([activity[0], activity[0]], [], now).materialNames.get('pla'), FEED_WEIGHTS.save);
  assert.equal(buildInterests(activity.slice(0, 3), [], now).materialNames.get('pla'), FEED_WEIGHTS.authorCap);
  const reliable = candidate('a', { viewers: 60, engaged: 30 });
  const thin = candidate('b', { viewers: 1, engaged: 1 });
  assert.equal(selectFeed([thin, reliable], cold, now)[0].id, 'a');
});

test('viewing a cover or stalling never counts as video; skip, watch duration, completion and active replay differ', () => {
  const clip = event('clip', { action: 'visit', duration_ms: 10_000 });
  assert.equal(watchStrength({ ...clip, skipped: 1 }), 0);
  assert.ok(watchStrength({ ...clip, video_ms: 500, skipped: 1 }) < 0);
  const half = watchStrength({ ...clip, video_ms: 5000 });
  const halfOfLong = watchStrength({ ...clip, video_ms: 60_000, duration_ms: 120_000 });
  assert.ok(halfOfLong > half && half > 0);
  const complete = { ...clip, video_ms: 10_000, finished: 1 };
  assert.ok(watchStrength(complete) > halfOfLong);
  assert.ok(watchStrength({ ...complete, replayed: 1 }) > watchStrength(complete));
  const photo = { ...clip, photo_at: date, duration_ms: 0, material: 'PETG' };
  assert.equal(buildInterests([photo], [], now).materialNames.get('petg'), FEED_WEIGHTS.photo);
});

function seed() {
  const raw = freshDb();
  for (const id of ['reader','artist','maker','shop','other','teacher','printer']) {
    raw.prepare("INSERT INTO users (id,name,email,password_hash,role) VALUES (?,?,?,'h','customer')").run(id, id, id + '@x.co');
  }
  raw.exec(`
    INSERT INTO products (id,slug,name) VALUES ('pla','pla','PLA'),('a1','a1','A1');
    INSERT INTO community_merchants (id,user_id,name,status) VALUES ('m','shop','Store','active');
    INSERT INTO follows (user_id,merchant_id) VALUES ('reader','m');
    INSERT INTO user_follows (follower_id,user_id) VALUES ('reader','maker');
    INSERT INTO community_posts (id,title,state,published_at,author_id,material_product_id,printer_product_id) VALUES
      ('signal','Saved','published','${date}','teacher','pla','a1'),
      ('print','Printer','published','${date}','printer',NULL,'a1'),
      ('art','Material','published','${date}','artist','pla',NULL),
      ('work','Workshop','published','${date}','maker',NULL,NULL),
      ('store','Store','published','${date}','shop',NULL,NULL);
    INSERT INTO community_saves (user_id,post_id,created_at) VALUES ('reader','signal','${date}');
    INSERT INTO community_likes (user_id,post_id,created_at) VALUES ('reader','signal','${date}');
  `);
  return raw;
}

test('an older material, printer, maker and shop are reached by index, beyond 180 newer posts, in three statements', async t => {
  const raw = seed();
  t.after(() => raw.close());
  raw.exec(`
    INSERT INTO community_feed_exposures
      (token, session_id, user_id, post_id, author_id, arm, version, impression_at, detail_at, created_at)
      VALUES ('one','s','reader','signal','teacher','ranked','test',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,'2026-12-15 12:00:00');
    WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<500)
    INSERT INTO community_posts (id,title,state,published_at,author_id)
    SELECT 'new'||i,'New','published','2026-12-16T00:00:00Z','other' FROM n`);
  const db = asD1(raw);
  const queries: string[] = [];
  const prepare = db.prepare.bind(db);
  db.prepare = sql => { queries.push(sql); return prepare(sql); };
  const picks = await rankFeed(db, 'reader', true, extra, now);
  assert.equal(queries.length, 3);
  assert.equal(picks.length, FEED_WEIGHTS.maxResults);
  assert.deepEqual(picks[0], { id: 'art', reason: 'material' });
  assert.equal(picks.find(p => p.id === 'print')?.reason, 'printer');
  for (const id of ['work','store']) assert.equal(picks.find(p => p.id === id)?.reason, 'following');
  const plan = queries.flatMap(sql => {
    const binds = Math.max(...Array.from(sql.matchAll(/\?(\d+)/g), m => Number(m[1])));
    return raw.prepare('EXPLAIN QUERY PLAN ' + sql).all(...Array(binds).fill('reader')).map(r => String(r.detail));
  }).join('\n');
  for (const name of ['idx_community_posts_feed','idx_community_posts_author','feed_material_posts','feed_printer_posts',
    'idx_community_saves_user','feed_recent_likes','feed_viewer_recent','feed_expiry']) assert.ok(plan.includes(name), plan);
  assert.doesNotMatch(plan, /^SCAN (p|community_posts|community_likes|community_saves|community_feed_exposures)$/m);
  queries.length = 0;
  const optedOut = await rankFeed(db, 'reader', false, extra, now);
  assert.equal(queries.length, 1);
  assert.equal(hasPersonalReasons(optedOut), false);
  assert.deepEqual(optedOut, await rankFeed(db, null, true, extra, now));
});

test('hidden, reported, blocked in both directions, muted, moderated, private and revoked items are ineligible even via affinity', async t => {
  const raw = seed();
  t.after(() => raw.close());
  const picks = () => rankFeed(asD1(raw), 'reader', true, extra, now);
  const includesArt = async () => (await picks()).some(p => p.id === 'art');
  for (const SQL of [
    "INSERT INTO user_blocks (user_id,blocked_id) VALUES ('reader','artist')",
    "INSERT INTO user_blocks (user_id,blocked_id) VALUES ('artist','reader')",
    "INSERT INTO user_mutes (user_id,muted_id) VALUES ('reader','artist')",
    "INSERT INTO community_feed_hidden (user_id,post_id) VALUES ('reader','art')",
    "INSERT INTO community_reports (id,reporter_id,target_type,target_id,reason) VALUES ('r','reader','post','art','spam')",
    "UPDATE community_posts SET admin_hidden_at=CURRENT_TIMESTAMP WHERE id='art'",
    "UPDATE community_posts SET visibility='private' WHERE id='art'",
    "UPDATE community_posts SET consent_status='declined' WHERE id='art'",
  ]) {
    raw.exec(SQL);
    assert.equal(await includesArt(), false, SQL);
    raw.exec("DELETE FROM user_blocks; DELETE FROM user_mutes; DELETE FROM community_feed_hidden; DELETE FROM community_reports; UPDATE community_posts SET admin_hidden_at=NULL,visibility='public',consent_status='not_needed' WHERE id='art';");
  }
  assert.equal(await includesArt(), true);
  raw.exec("DELETE FROM community_saves; DELETE FROM community_likes; DELETE FROM user_follows; DELETE FROM follows;");
  assert.equal(hasPersonalReasons(await picks()), false);
});

test('a single account cannot manufacture per-project popularity by loading more pages', async t => {
  const raw = seed();
  t.after(() => raw.close());
  raw.exec(`
    DELETE FROM community_saves;
    DELETE FROM community_likes;
    DELETE FROM user_follows;
    DELETE FROM follows;
    WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<25)
      INSERT INTO community_feed_exposures
        (token, session_id, user_id, post_id, author_id, arm, version, impression_at, photo_at)
      SELECT 'visit'||i,'session'||i,'other','art','artist','ranked','test',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP FROM n;
    INSERT INTO community_feed_exposures
      (token,session_id,user_id,post_id,author_id,arm,version,impression_at,photo_at)
      SELECT 'unique'||id,'s',id,'print','printer','ranked','test',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP
        FROM users WHERE id IN ('teacher','artist','shop');
  `);
  const picks = await rankFeed(asD1(raw), null, false, extra, now);
  assert.equal(picks[0].id, 'print');
  assert.equal(hasPersonalReasons(picks), false);
});
