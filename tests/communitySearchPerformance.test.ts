/**
 * Local SQLite route smoke test. Elapsed time includes the Hono request, SQL,
 * projection, serialization and response parsing. No network or migration time.
 * Report percentiles for comparison, without an environment-dependent deadline.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import type { DatabaseSync } from 'node:sqlite';
import { marketplaceRoutes } from '../worker/routes/marketplace';
import { asD1, freshDb, get, json, stubApp } from './fixtures/app';

const rows = 1536;
const search = 'حامل';
const vendor = 'دجلة';
const common = '/api/marketplace/';

function seed(db: DatabaseSync) {
  db.exec(`BEGIN;
    INSERT INTO users (id,name,email,password_hash,role) VALUES
      ('buyer','Sara','buyer@x.co','x','customer'),('peer','Nour','peer@x.co','x','customer'),
      ('seller','Ali','seller@x.co','x','customer');
    INSERT INTO community_merchants(id,user_id,name) VALUES ('m','seller','دجلة للطباعة');
    INSERT INTO merchant_stores(id,merchant_id,user_id,slug,name) VALUES ('s','m','seller','tigris','دجلة للطباعة');
    INSERT OR REPLACE INTO admin_settings(key,value) VALUES ('communityGate','{"open":true}');`);
  const request = db.prepare(`INSERT INTO community_requests
    (id,customer_id,title,description,governorate,material,notes,budget_iqd,state,visibility,
     offer_count,accepted_offer_id,expires_at,created_at,target_merchant_id)
    VALUES (?,?,?,?,?,'PETG','PRIVATE_NOTE',851239,?,?,?,?,?,?,?)`);
  const offer = db.prepare(`INSERT INTO community_offers
    (id,request_id,merchant_id,store_id,price_iqd,state) VALUES (?,?,'m','s',15000,?)`);
  const order = db.prepare(`INSERT INTO community_orders
    (id,request_id,offer_id,merchant_id,store_id,customer_id,price_iqd,merchant_receivable_iqd,
     state,created_at,offer_snapshot)
    VALUES (?,?,?,'m','s',?,15000,15000,?,?,'{"private":"PRIVATE_SNAPSHOT"}')`);
  const publicIds: string[] = [];
  const filteredIds: string[] = [];
  const orderIds: string[] = [];
  const awardedIds = new Set<string>();
  for (let i = 0; i < rows; i++) {
    const group = Math.floor(i / 8);
    const kind = i % 8;
    const suffix = String(i).padStart(4, '0');
    const id = 'r' + suffix;
    const customer = group % 2 ? 'buyer' : 'peer';
    const direct = kind === 2 || kind === 6;
    const awarded = kind === 5 || kind === 6;
    const active = group % 3 !== 0;
    const state = awarded ? (active ? 'in_progress' : 'completed') :
      ['open','receiving_offers','open','open','draft','','','cancelled'][kind];
    const visible = kind === 0 || kind === 1 || kind === 5;
    const matches = group % 5 !== 0;
    const title = (matches ? 'حامل هاتف' : 'صندوق أدوات') + ' ' + suffix;
    const location = i % 3 === 0 ? 'basra' : 'baghdad';
    const hasOffer = kind === 1 || awarded;
    // Repeated timestamps force the secondary ID cursor across page boundaries.
    const at = new Date(Date.UTC(2026, 0, 1, 0, 0, Math.floor(i / 83))).toISOString();
    request.run(id, customer, title, visible ? 'قطعة مطبوعة' : 'HIDDEN_REQUEST', location, state,
      direct ? 'direct' : 'public', Number(hasOffer), awarded ? 'o' + suffix : null,
      kind === 3 || awarded ? '2020-01-01T00:00:00.000Z' : '2099-01-01T00:00:00.000Z', at, direct ? 'm' : null);
    if (hasOffer) offer.run('o' + suffix, id, awarded ? 'accepted' : 'pending');
    if (awarded) {
      order.run('job' + suffix, id, 'o' + suffix, customer, state, at);
      if (customer === 'buyer' && active) orderIds.push('job' + suffix);
    }
    if (visible && matches) {
      publicIds.push(id);
      if (awarded) awardedIds.add(id);
      if (hasOffer && location === 'baghdad') filteredIds.push(id);
    }
  }
  db.exec('COMMIT');
  return { publicIds: publicIds.reverse(), filteredIds: filteredIds.reverse(), orderIds: orderIds.reverse(), awardedIds };
}

test('community search returns only visible requests and own orders across tied timestamps', async (t) => {
  const db = freshDb();
  t.after(() => db.close());
  const expected = seed(db);
  const app = stubApp(asD1(db), { id: 'buyer', role: 'customer', email: 'buyer@x.co' },
    a => a.route('/api/marketplace', marketplaceRoutes), { publishV2: false });
  const board = common + 'requests?q=' + encodeURIComponent(search) + '&limit=20';
  const filtered = board + '&governorate=baghdad&offers=some';
  const orders = common + 'orders?role=customer&state=active&q=' + encodeURIComponent(vendor) + '&limit=20';

  async function read(path: string) {
    const start = performance.now();
    const res = await get(app, path);
    const body = await json(res);
    const ms = performance.now() - start;
    assert.equal(res.status, 200, body._debug ?? body.error);
    assert.equal(body.success, true);
    return { body, ms };
  }

  async function paginate(path: string, key: 'requests' | 'orders', ids: string[]) {
    let cursor = '';
    const seen: string[] = [];
    do {
      const { body } = await read(path + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''));
      assert.doesNotMatch(JSON.stringify(body), /PRIVATE_NOTE|PRIVATE_SNAPSHOT|HIDDEN_REQUEST|851239/);
      assert.ok(body[key].length <= 20);
      for (const item of body[key]) {
        if (key === 'requests') {
          assert.equal(item.budget_iqd, null);
          assert.ok(!('customer_id' in item || 'accepted_offer_id' in item || 'notes' in item));
          assert.equal(item.state === 'awarded', expected.awardedIds.has(item.id));
        } else {
          assert.equal(item.role, 'customer');
          assert.equal(item.state, 'in_progress');
          assert.ok(!('offer_snapshot' in item || 'request_snapshot' in item));
        }
        seen.push(item.id);
      }
      const next = body.next_cursor ?? '';
      if (next) assert.ok(next !== cursor && body[key].length !== 0 && seen.length <= ids.length);
      cursor = next;
    } while (cursor);
    assert.deepEqual(seen, ids);
  }
  await paginate(board, 'requests', expected.publicIds);
  await paginate(filtered, 'requests', expected.filteredIds);
  await paginate(orders, 'orders', expected.orderIds);
  for (const needle of ['HIDDEN_REQUEST', 'PRIVATE_NOTE', '100%']) {
    assert.deepEqual((await read(common + 'requests?q=' + encodeURIComponent(needle))).body.requests, []);
  }

  t.diagnostic(`Local SQLite fixture: ${rows} requests, ${rows / 4} orders`);
  for (const [label, path, key, ids] of [
    ['board', board, 'requests', expected.publicIds],
    ['board with filters', filtered, 'requests', expected.filteredIds],
    ['customer active orders', orders, 'orders', expected.orderIds],
  ] as const) {
    const samples: number[] = [];
    for (let i = 0; i < 40; i++) {
      const { body, ms } = await read(path);
      assert.deepEqual(body[key].map((item: { id: string }) => item.id), ids.slice(0, 20));
      samples.push(ms);
    }
    samples.sort((a,b) => a - b);
    const percentile = (fraction: number) => samples[Math.ceil(samples.length * fraction) - 1].toFixed(2);
    t.diagnostic(`${label}: ${ids.length} matches, ${samples.length} warm first-page GETs, p50 ${percentile(.5)} ms, p95 ${percentile(.95)} ms`);
  }
});
