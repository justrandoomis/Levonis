import { test } from 'node:test';
import assert from 'node:assert/strict';
import { asD1, freshDb, post, pending, row, all, stubApp } from './fixtures/app';
import { communitySocialRoutes } from '../worker/routes/communitySocial';
import { FEED_EVENT_SQL } from '../worker/lib/feedMetrics';
import { clipMeter, qualifyImpression } from '../src/components/community/feed/feedPlayback';

const path = '/api/community/feed/events';
function fixture() {
  const db = freshDb();
  db.exec(`
    INSERT INTO users (id,name,email,password_hash,role,username) VALUES
      ('a','Ali','a@x.co','h','customer','ali'),('b','Bob','b@x.co','h','customer','bob'),('c','Cam','c@x.co','h','customer','cam');
    INSERT OR REPLACE INTO admin_settings (key,value) VALUES
      ('communityGate','{"open":true}'),('communityFeedExperiment','{"enabled":true}');
    INSERT INTO community_posts (id,author_id,title,state,published_at) VALUES
      ('p','a','My project','published',CURRENT_TIMESTAMP), ('q','a','More','published',CURRENT_TIMESTAMP);
    INSERT INTO community_post_media(id,post_id,kind,media_key) VALUES
      ('v','p','video','v.mp4'),('v2','p','video','v2.mp4'),('i','p','image','i.webp');
    UPDATE community_post_media SET duration_s=10 WHERE id='v';
  `);
  const issue = (id: string) => {
    const token = crypto.randomUUID();
    db.prepare(`INSERT INTO community_feed_exposures(token,session_id,user_id,post_id,author_id,arm,version,created_at)
      VALUES (?,'home','b',?,'a','ranked','v1',datetime('now','-10 minutes'))`).run(token,id);
    return token;
  };
  const token = issue('p');
  const other = issue('q');
  const as = (id: string | null) => stubApp(asD1(db), id ? { id, role: 'customer', email: id + '@x.co' } : null,
    app => app.route('/api/community', communitySocialRoutes), { publishV2: false });
  async function send(events: unknown[], user: string | null = 'b', headers: Record<string, string> = {}) {
    const res = await post(as(user),path,{ events },headers);
    await Promise.all(pending.splice(0));
    return res;
  }
  return { db, send, token, other,
    read: (id = token) => row(db, 'SELECT * FROM community_feed_exposures WHERE token=?', id)! };
}

test('one qualified impression, one watch high-water mark and a save, independent of receipt order and retry', async t => {
  const { db, token, other, send, read } = fixture();
  t.after(() => db.close());
  const video = { mediaId: 'v', durationMs: 10000, watchMs: 1500, skipped: true, finished: false, replayed: false };
  const events = [{ token, loadMs: 305, impressionDelayMs: 1700, detail: true, share: true, photo: true, video },
    { token: other, loadMs: 101, video }];
  await send([{ token, video: { ...video, durationMs: 60_000 } }]);
  assert.equal(read().video_ms, 0, 'cannot replace a known duration to change duration bands');
  db.exec("INSERT INTO community_saves(user_id,post_id) VALUES ('b','p')");
  assert.equal((await send(events)).status, 200);
  const first = read();
  assert.ok(first.impression_at && first.photo_at && first.detail_at && first.share_at);
  assert.ok(first.saved_at, 'the save trigger keeps the real action before a delayed receipt arrives');
  // Both dates are written by the same SQL statement, so this is independent
  // of machine load or time spent in the request harness.
  assert.equal(row(db, 'SELECT unixepoch(detail_at)-unixepoch(impression_at) AS delay FROM community_feed_exposures WHERE token=?', token)?.delay, 2);
  assert.equal(first.video_ms, 1500);
  assert.equal(first.skipped, 1);
  assert.equal(first.load_ms, 305);
  assert.equal(read(other).video_ms, 0, 'a different post cannot claim the video');
  assert.equal(read(other).impression_at, null, 'a fetched card is not a view');
  await send([{ token, loadMs: 4000, video: { ...video, watchMs: 9800, finished: true, replayed: true, skipped: false } }]);
  await send(events);
  await send([{ token, video: { ...video, mediaId: 'v2', watchMs: 10000, skipped: false } }]);
  assert.deepEqual(read(), { ...first, video_ms: 9800, finished: 1, replayed: 1, skipped: 0 });
  const plan = all<{ detail: string }>(db, 'EXPLAIN QUERY PLAN ' + FEED_EVENT_SQL, 'b', JSON.stringify(events));
  assert.ok(plan.some(p => /SEARCH r USING.*token/.test(p.detail)), JSON.stringify(plan));
  assert.ok(!plan.some(p => /SCAN (e|r|p)$/.test(p.detail)), JSON.stringify(plan));
});

test('measurements are bound to the signed-in viewer and current permission even after a token was issued', async t => {
  const { db, token, send, read } = fixture();
  t.after(() => db.close());
  const events = [{ token, detail: true }];
  assert.equal((await send(events, null)).status, 401);
  assert.equal((await send(events, 'c')).status, 200);
  await send(events, 'b', { DNT: '1' });
  await send(events, 'b', { 'Sec-GPC': '1' });
  assert.equal(read().detail_at, null);
  for (const sql of [
    "INSERT INTO user_blocks(user_id,blocked_id) VALUES ('a','b')",
    "INSERT INTO user_blocks(user_id,blocked_id) VALUES ('b','a')",
    "INSERT INTO user_mutes(user_id,muted_id) VALUES ('b','a')",
    "UPDATE community_posts SET consent_status='declined'",
    "UPDATE community_posts SET visibility='private'",
    "UPDATE community_posts SET admin_hidden_at=CURRENT_TIMESTAMP",
    "INSERT INTO community_feed_hidden(user_id,post_id) VALUES ('b','p')",
    "INSERT INTO community_reports(id,reporter_id,target_type,target_id,reason) VALUES ('r','b','post','p','spam')",
    "INSERT INTO community_feed_preferences(user_id,personalized) VALUES ('b',0)",
    "UPDATE community_feed_exposures SET created_at=datetime('now','-61 minutes')",
    "UPDATE admin_settings SET value='{}' WHERE key='communityFeedExperiment'",
  ]) {
    db.exec('SAVEPOINT guard');
    db.exec(sql);
    await send(events);
    assert.equal(read().detail_at, null, sql);
    db.exec('ROLLBACK TO guard; RELEASE guard');
  }
});

test('reject oversized, duplicate and unrecognized events and impossible video states', async t => {
  const { db, token, send, read } = fixture();
  t.after(() => db.close());
  const ok = { token, detail: true };
  for (const batch of [
    [], [ok,ok], Array.from({length: 13}, () => ({ token: crypto.randomUUID(), share: true })),
    [{ token, search: 'private' }], [{ token, share: false }], [{ token, impressionDelayMs: 6001 }],
    [{ token, video: { mediaId: 'v', durationMs: 9000, watchMs: 250, finished: true, replayed: false, skipped: false } }],
    [{ token, video: { mediaId: 'v', durationMs: 9000, watchMs: 0, finished: false, replayed: false, skipped: true } }],
  ]) assert.equal((await send(batch)).status, 400);
  assert.equal(read().detail_at, null);
});

test('impression requires a continuous visible second and fires once', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let impressions = 0;
  const visible = qualifyImpression(() => { impressions++; });
  visible(true);
  t.mock.timers.tick(999);
  visible(false);
  t.mock.timers.tick(1000);
  visible(true);
  t.mock.timers.tick(999);
  assert.equal(impressions, 0);
  t.mock.timers.tick(1);
  visible(false);
  visible(true);
  t.mock.timers.tick(1500);
  assert.equal(impressions, 1);
});

test('a cover, a stall, background time and seeking are not play time or skips', () => {
  const clip = clipMeter('v');
  assert.equal(clip.reading(true), undefined);
  clip.sample(0, 30, 1, 0);
  clip.sample(0, 30, 1, 2600);
  assert.equal(clip.reading(true), undefined);
  clip.sample(0.5, 30, 1, 3100);
  assert.equal(clip.reading()?.skipped, false);
  assert.equal(clip.reading(true)?.skipped, true);
  clip.pause();
  clip.sample(17, 30, 1, 20100);
  clip.sample(29, 30, 1, 20350);
  clip.sample(30, 30, 1, 21350);
  clip.ended();
  assert.equal(clip.reading()?.watchMs, 1500);
  assert.equal(clip.reading()?.finished, false);
});

test('only a completed visible play and intentional restart with progress count as replay', () => {
  const clip = clipMeter('v');
  for (let t = 0; t <= 5; t++) clip.sample(t, 5, 1, t * 1000);
  clip.ended();
  assert.equal(clip.reading()?.finished, true);
  clip.restart();
  clip.sample(0, 5, 1, 6000);
  assert.equal(clip.reading()?.replayed, false);
  clip.sample(1, 5, 1, 7000);
  assert.deepEqual(clip.reading(true), { mediaId: 'v', durationMs: 5000, watchMs: 5000, finished: true, replayed: true, skipped: false });
});
