import assert from 'node:assert/strict';
import test from 'node:test';
import { orderByFollows } from '../src/components/community/feed/localOrder';
import type { PostCard } from '../src/components/community/projects/api';

function post(id: string, author = id, store?: string): PostCard {
  return {
    id, title: id, excerpt: '', kind: 'project', cover: null, media_count: 0,
    author: { id: author, name: author, username: null, avatarUrl: null },
    store: store ? { id: 'store-' + store, merchantId: store, name: store, slug: store, logoUrl: null, url: '/' + store } : null,
    product: null, printer: { name: '', product: null }, material: { name: '', product: null },
    color: '', print_time_minutes: null, dimensions: {}, tags: [],
    counts: { likes: 0, saves: 0, comments: 0, views: 0 },
    state: 'published', visibility: 'public', published_at: null, created_at: '', url: '/' + id,
    suggestion: { reason: 'popular', revision: 'v1' },
  };
}

const ids = (rows: PostCard[]) => rows.map(row => row.id);

test('explicit maker and store follows alternate with discovery without changing the public page', () => {
  const source = [post('1'), post('2', 'a'), post('3', 'a'), post('4'), post('5', 'b', 'shop'), post('6')];
  source[1].suggestion = { revision: 'v2', reason: 'material', value: 'PLA' };
  const before = structuredClone(source);
  const { rows, matched } = orderByFollows(source, new Set(['a']), new Set(['shop']));
  assert.equal(matched, true);
  assert.deepEqual(ids(rows), ['2', '1', '5', '4', '3', '6']);
  assert.deepEqual(rows[0].suggestion, { reason: 'following', revision: 'v2' });
  assert.equal(rows[2].suggestion?.reason, 'following');
  assert.equal(rows[1].suggestion?.reason, 'popular');
  assert.ok(rows.every(p => !p.suggestion?.token));
  assert.deepEqual(source, before);
});

test('no matching follows means discovery even when there are reactions or a similar store name', () => {
  const source = [post('1', 'a', 'shop'), post('2', 'b')];
  source[1].viewer = { liked: true, saved: true };
  source[0].store!.name = 'other';
  for (const posts of [[], source]) {
    assert.deepEqual(orderByFollows(posts, new Set(['shop']), new Set(['a', 'other', 'store-shop'])), { rows: posts, matched: false });
  }
});

test('multiple follows never duplicate a post and a single maker cannot starve another', () => {
  const source = [post('1', 'a', 'shop'), post('2', 'a', 'shop'), post('3', 'a'), post('4', 'b')];
  const result = orderByFollows(source, new Set(['a', 'b']), new Set(['shop']));
  assert.deepEqual(ids(result.rows), ['1', '4', '2', '3']);
  assert.ok(result.rows.every(row => row.suggestion?.reason === 'following'));
});

test('appending a page keeps every prior position, even when the first matching author arrives late', () => {
  const source = Array.from({ length: 27 }, (_, i) => post(String(i)));
  const order = (size: number) => orderByFollows(source.slice(0, size), new Set(['23', '26']), new Set());
  assert.equal(order(12).matched, false);
  assert.equal(order(24).matched, true);
  assert.deepEqual(order(24).rows.slice(0, 12), order(12).rows);
  const all = order(27).rows;
  assert.deepEqual(all.slice(0, 24), order(24).rows);
  assert.equal(all[12].id, '23');
  assert.equal(all[24].id, '26');
  assert.deepEqual(new Set(ids(all)), new Set(ids(source)));
});
