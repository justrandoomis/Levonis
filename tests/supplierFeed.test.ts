/**
 * «متابعة المورّد» — A PRODUCT THAT FOLLOWS A SUPPLIER'S PRICE AND STOCK
 * (owner 2026-12-01; DECISIONS row 378; migration 0247; worker/lib/supplierFeed/).
 *
 * The owner's example: alnashir sells the GETX 2 kVA online UPS at 439,000 IQD, so Levonis sells it at
 * 434,000 — and when alnashir says sold out, Levonis says «غير متوفر».
 *
 *   1. the pure rules: the Shopify page parser, the price less the discount, the held drop, and the
 *      dollar text that the V2 rounding turns back into the exact dinar price at any rate;
 *   2. the sync over the real V2 writer and inventory ledger, with a fake supplier: price and stock
 *      follow, sold out → 0 free units, a product gone from the complete feed → sold out, a feed that
 *      cannot be read changes nothing;
 *   2b. THE ANCHOR GUARD (security review follow-up, 2026-12-01; migration 0250): a price more than
 *      max_drop_pct (30) below the owner-approved anchor is held however small the steps; no anchor →
 *      no price written; rises and small drops follow; the person-set published price is adopted as
 *      the anchor on the first sync (never a price the sync itself wrote); re-linking with anchor_iqd
 *      approves a new level; GET shows why a link is held;
 *   3. the owner's routes: link (the card then hides the count), list, run, unlink;
 *   4. the card: «متوفر الآن» without a count for a linked product.
 *
 * Run: node --import tsx --test tests/supplierFeed.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { asD1 } from './fixtures/app';
import { pricingWorld } from './fixtures/procurementPricing';
import { seedOptionless, writeV2 } from './fixtures/pricingV2';
import { anchorDropHeld, feedPageUrl, feedPriceIqd, findLinked, followFloorIqd, indexFeed, maxDropPctOf, parseFeedPage, sellIqdFor, usdTextFor } from '../worker/lib/supplierFeed/feed';
import { SUPPLIER_FEED_ACTOR, runSupplierFeedSync } from '../worker/lib/supplierFeed/sync';
import { roundPriceIqd } from '../packages/pricing/src/priceRounding';
import { cardAvailability } from '../packages/catalog/src/availability';
import type { Env } from '../worker/lib/types';

// ------------------------------------------------------------- 1. pure rules

test('the Shopify page parser keeps id, handle and each variant\'s whole-dinar price and availability', () => {
  const page = parseFeedPage(
    JSON.stringify({
      products: [
        { id: 15535692349517, handle: 'ups-2000va-online-getx', variants: [{ id: 5551, price: '439000.000', available: true }] },
        { id: 2, handle: 'big-ups', variants: [{ id: 7, price: '0.000', available: false }] },
        { id: 'x', handle: 'bad id' },
        { id: 3, handle: 'Bad Handle!', variants: [] },
      ],
    })
  );
  assert.ok(page);
  assert.deepEqual(page, [
    { id: '15535692349517', handle: 'ups-2000va-online-getx', variants: [{ id: '5551', price_iqd: 439000, available: true }] },
    { id: '2', handle: 'big-ups', variants: [{ id: '7', price_iqd: null, available: false }] },
  ]);
  assert.equal(parseFeedPage('local_rate_limited'), null, 'a refusal is not a page');
  assert.equal(parseFeedPage('{"errors":[]}'), null);
  assert.equal(feedPriceIqd('1500000.000'), 1500000);
  assert.equal(feedPriceIqd(''), null);
  assert.equal(feedPriceIqd('-5'), null);
  assert.equal(feedPageUrl('alnashir', 1), 'https://alnashir.net/products.json?limit=250&page=1');
  assert.equal(feedPageUrl('alnashir', 2, 'ups_getx'), 'https://alnashir.net/collections/ups_getx/products.json?limit=250&page=2');
  assert.equal(feedPageUrl('alnashir', 1, '../admin'), 'https://alnashir.net/products.json?limit=250&page=1', 'a collection that is not a handle is never spliced');
});

test('the link finds its product by id first (a handle can change), its variant by id, else the first', () => {
  const feed = indexFeed([[{ id: '10', handle: 'renamed', variants: [{ id: '1', price_iqd: 1000, available: true }, { id: '2', price_iqd: 2000, available: false }] }]], true);
  assert.equal(findLinked(feed, { handle: 'old-handle', feed_product_id: '10', feed_variant_id: '2' })?.variant.id, '2');
  assert.equal(findLinked(feed, { handle: 'renamed', feed_product_id: null, feed_variant_id: null })?.variant.id, '1');
  assert.equal(findLinked(feed, { handle: 'gone', feed_product_id: '99', feed_variant_id: null }), null);
});

test('price = supplier − discount (439,000 → 434,000); below 1,000 nothing is sold', () => {
  assert.equal(sellIqdFor(439_000, 5_000), 434_000);
  assert.equal(sellIqdFor(5_500, 5_000), null);
});

test('the guard is measured against the ANCHOR: more than max_drop_pct below it is held, rises never are', () => {
  // Anchor 439,000 at 30%: the lowest price followed is 307,300.
  assert.equal(followFloorIqd(439_000, 30), 307_300);
  assert.equal(anchorDropHeld(307_300, 439_000, 30), false, 'exactly 30% below: followed');
  assert.equal(anchorDropHeld(307_299, 439_000, 30), true, 'one dinar more: held');
  assert.equal(anchorDropHeld(900_000, 439_000, 30), false, 'a rise is followed');
  assert.equal(anchorDropHeld(400_000, 439_000, 10), false);
  assert.equal(anchorDropHeld(390_000, 439_000, 10), true, 'the engine\'s max_drop_pct sets the floor');
  // The old rule's walk (each step above half of the last): every step after the floor is held.
  const steps = [439_000, 380_000, 330_000, 300_000, 200_000, 110_000];
  assert.deepEqual(steps.map((f) => anchorDropHeld(f, 439_000, 30)), [false, false, false, true, true, true]);
  assert.equal(maxDropPctOf(30), 30);
  assert.equal(maxDropPctOf(0), 30, 'out of range → the default');
  assert.equal(maxDropPctOf(101), 30);
  assert.equal(maxDropPctOf(undefined), 30);
  assert.equal(maxDropPctOf(12), 12);
});

test('the dollar text the V2 rounding turns back into exactly the dinar price, at awkward rates too', () => {
  for (const rate of ['1600', '1310', '1477.25', '1509.123456', '1', '0.5']) {
    for (const iqd of [434_000, 66_000, 1_495_000, 7_124_000, 11_511_000, 1_250]) {
      const usd = usdTextFor(iqd, rate);
      assert.ok(usd && /^[0-9]+\.[0-9]{6}$/.test(usd), `${iqd} @ ${rate}: ${usd}`);
      // D = roundPriceIqd(usd × U), exactly as priceV2 computes it.
      const [w, f] = usd.split('.');
      const [rw, rf = ''] = rate.split('.');
      const num = BigInt(w! + f!) * BigInt(rw! + rf);
      const den = 10n ** BigInt(6 + rf.length);
      assert.equal(roundPriceIqd({ num, den } as never), iqd, `${iqd} @ ${rate} → ${usd}`);
    }
  }
  assert.equal(usdTextFor(434_000, '0'), null);
  assert.equal(usdTextFor(434_000, 'abc'), null);
});

// ------------------------------------------------------------- 2. the sync

const PID = 'p_ups2k';

interface FakeProduct {
  id: number;
  handle: string;
  price: string;
  available: boolean;
}

/** A fake Shopify shop: page 1 holds the products, page 2 is empty; `fail` refuses every page. */
function shop(products: FakeProduct[], o: { fail?: boolean } = {}) {
  const asked: string[] = [];
  const fetcher = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    asked.push(url.toString());
    if (o.fail) return new Response('local_rate_limited', { status: 429 });
    const page = Number(url.searchParams.get('page'));
    const list = page === 1 ? products.map((p) => ({ id: p.id, handle: p.handle, variants: [{ id: p.id * 10, price: p.price, available: p.available }] })) : [];
    return new Response(JSON.stringify({ products: list }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { fetcher, asked };
}

async function world(o: { priceActor?: string } = {}) {
  const w = pricingWorld();
  const raw = w.raw as DatabaseSync;
  seedOptionless(raw, PID, { price: 480_000, saleTypes: ['direct_sale'] });
  const db = asD1(raw);
  // The owner's first price (the sync only follows a product already priced in dollars): $300 → 480,000.
  await writeV2(db, PID, { method: 'usd', points: [{ scope: 'product', scope_id: '', kind: 'fixed', usd: '300' }], actor: o.priceActor });
  raw.exec(`INSERT INTO supplier_feed_links (product_id, source, handle, discount_iqd, in_stock_units, created_by, created_at, updated_at)
            VALUES ('${PID}', 'alnashir', 'ups-2000va-online-getx', 5000, 20, 'usr_owner', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')`);
  raw.exec(`UPDATE supplier_feed_links SET collection = 'ups_getx' WHERE product_id = '${PID}'`);
  const env = { DB: db } as unknown as Env;
  return { w, raw, db, env };
}

const priceOf = (raw: DatabaseSync) =>
  (raw.prepare(`SELECT direct_price_iqd AS p FROM pricing_v2_sku_results WHERE product_id = ? AND channel = 'direct_sale'`).get(PID) as { p: number } | undefined)?.p ?? null;
const freeOf = (raw: DatabaseSync) => {
  const r = raw.prepare('SELECT stock, stock_reserved FROM products WHERE id = ?').get(PID) as { stock: number; stock_reserved: number | null };
  return r.stock - Number(r.stock_reserved ?? 0);
};
const linkOf = (raw: DatabaseSync) => raw.prepare('SELECT * FROM supplier_feed_links WHERE product_id = ?').get(PID) as Record<string, unknown>;

test('the sync follows the supplier: 439,000 → 434,000 published, 20 free units; sold out → 0; back → 20', async () => {
  const { raw, env } = await world();
  assert.equal(priceOf(raw), 480_000);
  const s1 = shop([{ id: 1555, handle: 'ups-2000va-online-getx', price: '439000.000', available: true }]);
  const r1 = await runSupplierFeedSync(env, { fetcher: s1.fetcher });
  assert.deepEqual(r1.feeds, { 'alnashir/ups_getx': 'ok' });
  assert.equal(r1.results[0]?.result, 'ok');
  assert.equal(priceOf(raw), 434_000);
  assert.equal(freeOf(raw), 20);
  assert.deepEqual(s1.asked, ['https://alnashir.net/collections/ups_getx/products.json?limit=250&page=1'], 'one short page of the link\'s collection: one request');
  const link = linkOf(raw);
  assert.equal(link.last_feed_price_iqd, 439_000);
  assert.equal(link.last_available, 1);
  assert.equal(link.feed_product_id, '1555', 'the supplier ids are learnt on the first read');
  // The stock moves are ledger rows, not silent writes.
  const moves = raw.prepare(`SELECT kind, qty FROM inventory_ledger WHERE product_id = ? ORDER BY rowid`).all(PID) as Array<{ kind: string; qty: number }>;
  assert.ok(moves.some((m) => m.kind === 'adjust_in'), JSON.stringify(moves));

  // Nothing changed: nothing is written (no second price row, no stock move).
  const r2 = await runSupplierFeedSync(env, { fetcher: s1.fetcher });
  assert.equal(r2.results[0]?.price_written, false);
  assert.equal(r2.results[0]?.stock_moved, 0);

  // Sold out at the supplier: no free unit, the price stays.
  const out = shop([{ id: 1555, handle: 'ups-2000va-online-getx', price: '439000.000', available: false }]);
  await runSupplierFeedSync(env, { fetcher: out.fetcher });
  assert.equal(freeOf(raw), 0);
  assert.equal(priceOf(raw), 434_000);
  assert.equal(linkOf(raw).last_available, 0);

  // Back, at a new price.
  const back = shop([{ id: 1555, handle: 'ups-2000va-online-getx', price: '455000.000', available: true }]);
  await runSupplierFeedSync(env, { fetcher: back.fetcher });
  assert.equal(freeOf(raw), 20);
  assert.equal(priceOf(raw), 450_000);
});

test('a feed that cannot be read changes nothing; a product gone from a COMPLETE feed is sold out', async () => {
  const { raw, env } = await world();
  await runSupplierFeedSync(env, { fetcher: shop([{ id: 1555, handle: 'ups-2000va-online-getx', price: '439000', available: true }]).fetcher });
  assert.equal(freeOf(raw), 20);
  const refused = await runSupplierFeedSync(env, { fetcher: shop([], { fail: true }).fetcher });
  assert.deepEqual(refused.feeds, { 'alnashir/ups_getx': 'unreadable' });
  assert.deepEqual(refused.feed_errors, { 'alnashir/ups_getx': 'HTTP_ERROR_429' }, 'the run report says why the feed was unreadable');
  assert.equal(refused.results.length, 0);
  assert.equal(freeOf(raw), 20, 'a refused read is not a sold-out product');
  const gone = await runSupplierFeedSync(env, { fetcher: shop([{ id: 9, handle: 'something-else', price: '1000', available: true }]).fetcher });
  assert.equal(gone.results[0]?.result, 'missing');
  assert.equal(freeOf(raw), 0);
});

test('a supplier price far below the anchor is held: the old price stays, the owner sees price_held', async () => {
  const { raw, env } = await world();
  await runSupplierFeedSync(env, { fetcher: shop([{ id: 1555, handle: 'ups-2000va-online-getx', price: '439000', available: true }]).fetcher });
  const r = await runSupplierFeedSync(env, { fetcher: shop([{ id: 1555, handle: 'ups-2000va-online-getx', price: '43900', available: true }]).fetcher });
  assert.equal(r.results[0]?.result, 'price_held');
  assert.equal(priceOf(raw), 434_000);
  assert.equal(linkOf(raw).last_feed_price_iqd, 43_900, 'what the supplier showed is recorded for the owner');
  assert.equal(linkOf(raw).anchor_feed_price_iqd, 485_000, 'the guard\'s reference does not move with it');
});

// ------------------------------------------------------------- 2b. the anchor guard

const feedAt = (price: number, available = true) => shop([{ id: 1555, handle: 'ups-2000va-online-getx', price: String(price), available }]).fetcher;

test('stepped drops: each step passes the old «half of the last» rule, but the walk stops 30% below the anchor', async () => {
  const { raw, env } = await world();
  // The first sync adopts the owner's published 480,000 + the 5,000 discount as the anchor: 485,000 (floor 339,500).
  const seen: Array<[string | undefined, number | null]> = [];
  for (const f of [439_000, 400_000, 360_000, 339_500, 330_000, 250_000, 160_000]) {
    const r = await runSupplierFeedSync(env, { fetcher: feedAt(f) });
    seen.push([r.results[0]?.result, priceOf(raw)]);
  }
  assert.deepEqual(seen, [
    ['ok', 434_000],
    ['ok', 395_000],
    ['ok', 355_000],
    ['ok', 334_500], // exactly 30% below the anchor: followed
    ['price_held', 334_500], // 32% below: held, the old price stays
    ['price_held', 334_500],
    ['price_held', 334_500],
  ]);
  const link = linkOf(raw);
  assert.equal(link.anchor_feed_price_iqd, 485_000);
  assert.equal(link.anchor_source, 'published');
  assert.equal(link.anchor_set_by, SUPPLIER_FEED_ACTOR);
  assert.equal(link.last_feed_price_iqd, 160_000);
  assert.equal(freeOf(raw), 20, 'stock still follows while the price is held');
  const audits = raw.prepare(`SELECT actor_id, detail FROM audit_log WHERE action = 'supplier_feed.anchor' AND target = ?`).all(PID) as Array<{ actor_id: string | null; detail: string }>;
  assert.equal(audits.length, 1, 'the adopted anchor is audited once');
  const detail = JSON.parse(audits[0]!.detail) as Record<string, unknown>;
  assert.equal(detail.anchor_iqd, 485_000);
  assert.equal(detail.published_price_iqd, 480_000);
  assert.equal(detail.price_set_by, 'usr_owner');
});

test('rises and small drops keep following automatically; the anchor does not move with them', async () => {
  const { raw, env } = await world();
  for (const [f, sell] of [[439_000, 434_000], [600_000, 595_000], [455_000, 450_000], [345_000, 340_000]] as const) {
    const r = await runSupplierFeedSync(env, { fetcher: feedAt(f) });
    assert.equal(r.results[0]?.result, 'ok', String(f));
    assert.equal(priceOf(raw), sell, String(f));
  }
  assert.equal(linkOf(raw).anchor_feed_price_iqd, 485_000);
});

test('the engine\'s max_drop_pct sets the floor (10% → a 15% drop is held)', async () => {
  const { raw, env } = await world();
  raw.exec('UPDATE pricing_engine_control SET max_drop_pct = 10 WHERE id = 1');
  const r = await runSupplierFeedSync(env, { fetcher: feedAt(412_000) }); // 15% below 485,000
  assert.equal(r.results[0]?.result, 'price_held');
  assert.equal(priceOf(raw), 480_000);
});

test('no anchor and a price the sync itself wrote: the first sync writes NO price (`needs_anchor`), stock only', async () => {
  // The published price's dollar point was last written by the sync (a link made before 0250 that already
  // followed a supplier price): it may be a walked-down price, so it is never adopted as the anchor.
  const { raw, env } = await world({ priceActor: SUPPLIER_FEED_ACTOR });
  const r = await runSupplierFeedSync(env, { fetcher: feedAt(300_000) });
  assert.equal(r.results[0]?.result, 'needs_anchor');
  assert.equal(r.results[0]?.price_written, false);
  assert.equal(priceOf(raw), 480_000, 'the price stays');
  assert.equal(freeOf(raw), 20, 'stock follows');
  assert.equal(linkOf(raw).anchor_feed_price_iqd, null);
  assert.equal(linkOf(raw).last_feed_price_iqd, 300_000);
  // A rise is not written either: without an approved level the sync writes nothing.
  const up = await runSupplierFeedSync(env, { fetcher: feedAt(600_000) });
  assert.equal(up.results[0]?.result, 'needs_anchor');
  assert.equal(priceOf(raw), 480_000);
});

test('the owner re-links with anchor_iqd to approve a held level; a re-link without it keeps the anchor; GET says why', async () => {
  const { w, raw, env } = await world();
  await runSupplierFeedSync(env, { fetcher: feedAt(439_000) });
  const held = await runSupplierFeedSync(env, { fetcher: feedAt(300_000) });
  assert.equal(held.results[0]?.result, 'price_held');

  type Guard = { state: string; reason: string | null; anchor_iqd: number | null; lowest_followed_iqd: number | null; feed_price_iqd: number | null; approve_anchor_iqd: number | null; max_drop_pct: number };
  const list = async () => ((await (await w.app.request('/api/admin/pricing/supplier-feed')).json()) as { links: Array<{ product_id: string; guard: Guard }> }).links[0]!.guard;
  const g = await list();
  assert.equal(g.state, 'held');
  assert.match(g.reason ?? '', /more than 30% below the approved 485000 IQD/);
  assert.equal(g.anchor_iqd, 485_000);
  assert.equal(g.lowest_followed_iqd, 339_500);
  assert.equal(g.feed_price_iqd, 300_000);
  assert.equal(g.approve_anchor_iqd, 300_000);

  const put = (body: Record<string, unknown>) =>
    w.app.request(`/api/admin/pricing/supplier-feed/links/${PID}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ source: 'alnashir', handle: 'ups-2000va-online-getx', collection: 'ups_getx', ...body }),
    });
  // A re-link that does not name an anchor keeps the one in force (still held).
  assert.equal((await put({ discount_iqd: 5000 })).status, 200);
  assert.equal(linkOf(raw).anchor_feed_price_iqd, 485_000);
  assert.equal((await runSupplierFeedSync(env, { fetcher: feedAt(300_000) })).results[0]?.result, 'price_held');
  // Bounds.
  for (const bad of [0, 999, 1.5, '300000', -1, 1_000_000_001]) assert.equal((await put({ anchor_iqd: bad })).status, 400, String(bad));
  // The owner approves 300,000.
  const ok = await put({ anchor_iqd: 300_000 });
  assert.equal(ok.status, 200, await ok.clone().text());
  const link = linkOf(raw);
  assert.equal(link.anchor_feed_price_iqd, 300_000);
  assert.equal(link.anchor_source, 'owner');
  assert.equal(link.anchor_set_by, 'usr_owner');
  assert.equal((await list()).state, 'following');
  const r = await runSupplierFeedSync(env, { fetcher: feedAt(300_000) });
  assert.equal(r.results[0]?.result, 'ok');
  assert.equal(priceOf(raw), 295_000);
  const audit = raw.prepare(`SELECT detail FROM audit_log WHERE action = 'supplier_feed.link' AND target = ? ORDER BY rowid DESC LIMIT 1`).get(PID) as { detail: string };
  const d = JSON.parse(audit.detail) as Record<string, unknown>;
  assert.equal(d.anchor_iqd, 300_000);
  assert.equal(d.previous_anchor_iqd, 485_000);
  assert.equal(d.anchor_changed, true);

  // Moved to ANOTHER supplier item without anchor_iqd: the approved 300,000 belonged to the old item.
  // The price in force was written by the sync, not a person, so nothing is adopted: the link waits.
  const moved = await w.app.request(`/api/admin/pricing/supplier-feed/links/${PID}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ source: 'alnashir', handle: 'ups-6kv-online-getx', collection: 'ups_getx' }),
  });
  assert.equal(moved.status, 200, await moved.clone().text());
  assert.equal(linkOf(raw).anchor_feed_price_iqd, null, 'an anchor does not follow the link to another item');
  assert.equal((await list()).state, 'needs_anchor');
  const r2 = await runSupplierFeedSync(env, { fetcher: shop([{ id: 1600, handle: 'ups-6kv-online-getx', price: '1500000', available: true }]).fetcher });
  assert.equal(r2.results[0]?.result, 'needs_anchor');
  assert.equal(priceOf(raw), 295_000, 'no price follows the new item until the owner approves one');
});

test('a new link takes the person-set published price + the discount as its anchor; an unpriced product has none', async () => {
  const w = pricingWorld();
  const raw = w.raw as DatabaseSync;
  seedOptionless(raw, PID, { price: 480_000, saleTypes: ['direct_sale'] });
  seedOptionless(raw, 'p_ups3k', { price: 600_000, saleTypes: ['direct_sale'] });
  await writeV2(asD1(raw), PID, { method: 'usd', points: [{ scope: 'product', scope_id: '', kind: 'fixed', usd: '300' }] });
  const link = (pid: string, body: Record<string, unknown> = {}) =>
    w.app.request(`/api/admin/pricing/supplier-feed/links/${pid}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ source: 'alnashir', handle: 'ups-2000va-online-getx', discount_iqd: 7000, ...body }),
    });
  const priced = await link(PID);
  assert.equal(priced.status, 200, await priced.clone().text());
  const body = (await priced.json()) as { link: { anchor_feed_price_iqd: number; anchor_source: string; guard: { state: string; lowest_followed_iqd: number } } };
  assert.equal(body.link.anchor_feed_price_iqd, 487_000, '480,000 published + 7,000 discount');
  assert.equal(body.link.anchor_source, 'published');
  assert.equal(body.link.guard.state, 'not_seen');
  assert.equal((await link('p_ups3k')).status, 200);
  const unpriced = raw.prepare('SELECT anchor_feed_price_iqd AS a FROM supplier_feed_links WHERE product_id = ?').get('p_ups3k') as { a: number | null };
  assert.equal(unpriced.a, null);
  const list = (await (await w.app.request('/api/admin/pricing/supplier-feed')).json()) as { links: Array<{ product_id: string; guard: { state: string; reason: string | null } }> };
  const g = list.links.find((l) => l.product_id === 'p_ups3k')!.guard;
  assert.equal(g.state, 'needs_anchor');
  assert.match(g.reason ?? '', /no approved supplier price/);
});

test('a product with no dollar price yet is not priced by the sync and not sold (`unpriced`)', async () => {
  const w = pricingWorld();
  const raw = w.raw as DatabaseSync;
  seedOptionless(raw, PID, { price: 480_000, saleTypes: ['direct_sale'] });
  raw.exec(`INSERT INTO supplier_feed_links (product_id, source, handle, created_by, created_at, updated_at)
            VALUES ('${PID}', 'alnashir', 'ups-2000va-online-getx', 'usr_owner', 'x', 'x')`);
  const r = await runSupplierFeedSync({ DB: asD1(raw) } as unknown as Env, { fetcher: shop([{ id: 1, handle: 'ups-2000va-online-getx', price: '439000', available: true }]).fetcher });
  assert.equal(r.results[0]?.result, 'unpriced');
  assert.equal(freeOf(raw), 0);
});

test('no link: nothing is fetched', async () => {
  const w = pricingWorld();
  const s = shop([]);
  const r = await runSupplierFeedSync({ DB: asD1(w.raw as DatabaseSync) } as unknown as Env, { fetcher: s.fetcher });
  assert.equal(r.links, 0);
  assert.equal(s.asked.length, 0);
});

// ------------------------------------------------------------- 3. the routes

test('the owner links a product (the card then hides its count), lists it and unlinks it', async () => {
  const w = pricingWorld();
  const raw = w.raw as DatabaseSync;
  seedOptionless(raw, PID, { price: 480_000, saleTypes: ['direct_sale'] });
  const put = await w.app.request(`/api/admin/pricing/supplier-feed/links/${PID}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ source: 'alnashir', handle: 'UPS-2000VA-online-getx', collection: 'ups_getx', discount_iqd: 5000 }),
  });
  assert.equal(put.status, 200, await put.clone().text());
  assert.equal(linkOf(raw).collection, 'ups_getx');
  assert.equal((raw.prepare('SELECT stock_count_hidden AS h FROM products WHERE id = ?').get(PID) as { h: number }).h, 1);
  assert.equal(linkOf(raw).handle, 'ups-2000va-online-getx');
  const list = (await (await w.app.request('/api/admin/pricing/supplier-feed')).json()) as { links: Array<{ product_id: string; product: { free_units: number } }> };
  assert.equal(list.links[0]?.product_id, PID);
  const bad = await w.app.request(`/api/admin/pricing/supplier-feed/links/${PID}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ source: 'other-shop', handle: 'x' }),
  });
  assert.equal(bad.status, 400);
  const del = await w.app.request(`/api/admin/pricing/supplier-feed/links/${PID}`, { method: 'DELETE' });
  assert.equal(del.status, 200);
  assert.equal((raw.prepare('SELECT stock_count_hidden AS h FROM products WHERE id = ?').get(PID) as { h: number }).h, 0);
});

// ------------------------------------------------------------- 4. the card

test('the card of a linked product says «متوفر الآن» with its stand-in count withheld', () => {
  const a = cardAvailability({ direct_stock_available: 20, sale_types: ['direct_sale'], price_status: 'priced' });
  assert.equal(a.state, 'available');
  // AvailabilityLine reads `stock_count_hidden` beside it and draws no count (src/components/product/AvailabilityLine.tsx).
});
