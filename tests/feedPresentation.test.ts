import { test } from 'node:test';
import assert from 'node:assert/strict';
import { feedCache, forgetAfterBlock, forgetCommunityFeed, FRESH_MS, type FeedEntry } from '../src/components/community/hub/feedCache';
import { appendRows, changeVisibility, freshPage, pageKey, rankingKey, rememberPage } from '../src/components/community/hub/feedPages';
import { feedHeading, HUB_STRINGS } from '../src/components/community/hub/strings';
import type { FeedRanking } from '../src/components/community/social/api';
import { feedApi } from '../src/components/community/feed/api';

const ranking: FeedRanking = { enabled: true, personalized: true, version: 'v1/ranked', mode: 'personalized' };
const page = (r: FeedRanking = ranking): FeedEntry => ({
  rows: [{ id: 'a' }, { id: 'b' }], next: 'opaque', total: null, at: Date.now(), ranking: r,
});

test('For You never reuses someone else’s pages, a different mode/version, or a Following filter', () => {
  feedCache.clear();
  const key = pageKey('reader', 'feed:foryou', '', '');
  const first = page();
  rememberPage(key, first);
  assert.equal(freshPage(key), first);
  assert.equal(freshPage(pageKey('guest', 'feed:foryou', '', '')), null);
  assert.equal(freshPage(pageKey('reader', 'feed:following', '', '')), null);
  assert.notEqual(pageKey('reader', 'feed:following', '', 'from=stores'), pageKey('reader', 'feed:following', '', 'from=makers'));
  assert.notEqual(rankingKey(ranking), rankingKey({ ...ranking, mode: 'latest' }));
  assert.notEqual(rankingKey(ranking), rankingKey({ ...ranking, privacy: true }));
  const privatePage = { ...ranking, privacy: true, personalized: false, mode: 'discovery' as const };
  assert.notEqual(rankingKey({ ...privatePage, localOrdering: true }), rankingKey({ ...privatePage, localOrdering: false }));
  assert.notEqual(rankingKey(privatePage), rankingKey({ ...privatePage, localOrdering: true }));
  const second = page({ ...ranking, version: 'v2/public', mode: 'discovery', personalized: false });
  rememberPage(key, second);
  assert.equal(freshPage(key), second);
  assert.equal(feedCache.size, 1);
  assert.ok([...feedCache.keys()][0].includes('v2/public'));
  forgetCommunityFeed('feed:foryou', key);
  assert.equal(freshPage(key), second);
  forgetAfterBlock();
  assert.equal(freshPage(key), null);
  rememberPage(key, { ...first, at: Date.now() - FRESH_MS });
  assert.equal(freshPage(key), null);
  assert.equal(feedCache.size, 0);
});

test('degraded results are usable in the moment but Back retries, while the chronological control is retained', () => {
  feedCache.clear();
  const key = pageKey('viewer', 'feed:foryou', '', '');
  const control = page({ ...ranking, mode: 'latest' });
  rememberPage(key, control);
  assert.equal(freshPage(key), control);
  const failed = page({ ...ranking, mode: 'latest', degraded: true });
  assert.notEqual(rankingKey(failed.ranking), rankingKey(control.ranking));
  rememberPage(key, failed);
  assert.equal(freshPage(key), null);
  assert.equal(feedCache.size, 0);
});

test('a page in flight cannot undo a hide or a local save; undo restores one card in place', () => {
  const live = page();
  const saved = { id: 'a', viewer: { saved: true } };
  live.rows[0] = saved;
  const dismissed = changeVisibility(live, live.rows[1]);
  const rows = appendRows(dismissed.rows, [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'c' }], dismissed.dismissed);
  assert.deepEqual(dismissed.rows, [saved]);
  assert.deepEqual(rows, [saved, { id: 'c' }]);
  const restored = changeVisibility({ ...dismissed, rows }, live.rows[1], 1);
  assert.deepEqual(restored.rows, [saved, { id: 'b' }, { id: 'c' }]);
  assert.equal(changeVisibility(restored, live.rows[1], 1), restored);
  assert.deepEqual(appendRows([], [{ id: 'a' }, { id: 'a' }]), [{ id: 'a' }]);
});

test('headings describe what arrived in every language and older responses stay chronological', () => {
  assert.equal(feedHeading(HUB_STRINGS.ar, 'personalized'), 'مشاريع مقترحة لك');
  for (const s of Object.values(HUB_STRINGS)) {
    assert.equal(feedHeading(s, undefined), s.latestProjects);
    assert.equal(feedHeading(s, 'latest'), s.latestProjects);
    assert.equal(feedHeading(s, 'discovery'), s.discoveryProjects);
    assert.notEqual(feedHeading(s, 'personalized'), s.discoveryProjects);
    assert.equal(Object.values(s.reasons).filter(Boolean).length, 8);
    for (const label of [s.feedUnavailable, s.retryFeed, s.discoveryHint, s.privacyHint, s.privacyLabel, s.localMatch, s.localEmpty, s.privacyOff,
      s.feedCheck, s.feedFetchTime, s.feedReadyTime, s.feedReused, s.repeatCheck]) {
      assert.ok(label.trim());
    }
  }
});

test('feed API retains ranking and an opaque cursor, keeps following filters and sends viewer-free mutations', async () => {
  const calls: { url: string; method: string; body?: string }[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, method: init?.method ?? 'GET', body: init?.body?.toString() });
    const post = { id: 'p', suggestion: { reason: 'material', value: 'PLA', token: 'abc' } };
    if (url.includes('scope=foryou')) return Response.json({ success: true, posts: [post], next_cursor: 'o+1/', ranking });
    return Response.json({ success: true, posts: [] });
  }) as typeof fetch;
  try {
    const page = await feedApi.feed('foryou');
    assert.deepEqual(page.ranking, ranking);
    assert.equal(page.posts[0].suggestion?.value, 'PLA');
    await feedApi.feed('foryou', page.next);
    const other = await feedApi.feed('following', null, 12, 'makers');
    assert.equal(other.ranking, undefined);
    await feedApi.hideFromFeed('a/b');
    await feedApi.restoreToFeed('a/b');
    await feedApi.setFeedPreference(false);
  } finally {
    globalThis.fetch = real;
  }
  assert.match(calls[1].url, /cursor=o%2B1%2F/);
  assert.match(calls[2].url, /scope=following&from=makers/);
  assert.deepEqual(calls.slice(3).map(c => [c.method, c.url]), [
    ['PUT', '/api/community/feed/hidden/a%2Fb'], ['DELETE', '/api/community/feed/hidden/a%2Fb'], ['PUT', '/api/community/feed/preference'],
  ]);
  assert.deepEqual(JSON.parse(calls[5].body ?? '{}'), { personalized: false });
});
