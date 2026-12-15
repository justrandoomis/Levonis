/**
 * THE ADMIN'S REVIEWS SCREEN, ROUND 2026-12-14 (admin redesign; DECISIONS row 403):
 *
 *   GET /api/reviews/admin/list   every review, not only those with a reward row:
 *                                 complaints, one-star reviews and the automatic
 *                                 seven-day «Levonis» reviews are reachable, with
 *                                 filters, search, paging, counts per publication
 *                                 state and the 1–5★ breakdown. Staff-safe fields.
 *   GET /api/reviews/admin/queue  `counts` per reward state, `?review=<id>` for one
 *                                 row whatever its state, who decided, the customer's id.
 *   POST …/:id/moderate           «request changes» only where the customer can edit
 *                                 (the dead end: a hidden review its author could never
 *                                 fix); refused otherwise and the review stays as it was.
 *
 * Run: TZ=UTC node --import tsx --test tests/reviewsAdminList.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { asD1, freshDb, get, json, post, put, row, stubApp, type StubUser } from './fixtures/app';
import { reviewRoutes } from '../worker/routes/reviews';

const BOSS: StubUser = { id: 'boss', role: 'admin', email: 'boss@x.co' };
const HELPER: StubUser = { id: 'helper', role: 'admin', email: 'helper@x.co', admin_scope: 'assistant' };
const BUYER: StubUser = { id: 'buyer', role: 'customer', email: 'buyer@x.co' };

const mount = (a: Parameters<Parameters<typeof stubApp>[2]>[0]) => {
  a.route('/api/reviews', reviewRoutes);
};

function world() {
  const raw: DatabaseSync = freshDb();
  raw.exec(`
    INSERT INTO users (id,name,email,password_hash,role,username,admin_scope) VALUES
      ('buyer','Sara Buyer','buyer@x.co','h','customer','sara',NULL),
      ('other','Omar Other','other@x.co','h','customer','omar',NULL),
      ('third','Zainab 50%_off','zainab@x.co','h','customer','zainab',NULL),
      ('boss','The Admin','boss@x.co','h','admin','boss',NULL),
      ('helper','Helper','helper@x.co','h','admin','helper','assistant');
    INSERT INTO products (id,slug,name,name_ar,name_ku,price_iqd,status,stock,options,colors,selling_type,sale_types,preorder_transports,images)
      VALUES ('p_a','printer-a','Bambu Lab A1','طابعة A1','چاپکەری A1',600000,'active',5,'[]','[]','direct_sale','["direct_sale"]','[]','[]'),
             ('p_b','filament-b','eSUN PLA+','فلمنت eSUN','فیلامێنتی eSUN',20000,'active',5,'[]','[]','direct_sale','["direct_sale"]','[]','[]');
    INSERT INTO reviews (id,user_id,product_id,stars,body,media,status,source,quality_score,created_at) VALUES
      ('rev_gift','buyer','p_a',5,'Excellent printer, detailed notes','[{"key":"reviews/buyer/a.jpg","kind":"image"}]','published','user',88,'2026-12-01T10:00:00.000Z'),
      ('rev_bad','other','p_a',1,'Arrived broken and nobody answered','[]','published','user',12,'2026-12-02T10:00:00.000Z'),
      ('rev_sys','third','p_b',5,'','[]','published','system',NULL,'2026-12-03T10:00:00.000Z'),
      ('rev_old','buyer','p_b',2,'Tangles a lot','[]','rejected','user',20,'2026-11-01T10:00:00.000Z'),
      ('rev_done','other','p_b',4,'Good value','[{"key":"reviews/other/v.mp4","kind":"video"}]','published','user',70,'2026-12-04T10:00:00.000Z');
    INSERT INTO review_rewards (id,review_id,user_id,kind,instagram_evidence,eligibility,state,reason,decided_by,decided_at,quality_snapshot) VALUES
      ('rr_gift','rev_gift','buyer','printer_gift','{"link":"https://instagram.com/p/secret","key":""}','{}','submitted','',NULL,NULL,'{}'),
      ('rr_done','rev_done','other','points','','{}','approved','Clear and useful','boss','2026-12-05T10:00:00.000Z','{}');
    UPDATE review_rewards SET redeem_code = 'GFT7KQ4MZX' WHERE id = 'rr_gift';
    INSERT INTO orders (id,user_id,status,address_snapshot,delivery_method_id,delivery_method_snapshot,payment_method_id,
                        subtotal_iqd,shipping_iqd,exchange_rate,total_iqd,due_on_delivery_iqd,delivered_at)
      VALUES ('ord_b','buyer','delivered','{}','standard','{}','cash',600000,0,1400,600000,0,'2026-11-20T00:00:00.000Z');
    INSERT INTO order_items (id,order_id,product_id,name_snapshot,image_snapshot,option_snapshot,shipping_method_id,qty,unit_price_iqd,line_total_iqd)
      VALUES ('oi_b','ord_b','p_a','Bambu Lab A1','','','standard',1,600000,600000);
    UPDATE reviews SET order_id = 'ord_b', order_item_id = 'oi_b' WHERE id = 'rev_gift';
  `);
  const db = asD1(raw);
  return { raw, admin: stubApp(db, BOSS, mount), helper: stubApp(db, HELPER, mount), buyer: stubApp(db, BUYER, mount) };
}

const list = async (app: ReturnType<typeof world>['admin'], query = '') => {
  const res = await get(app, `/api/reviews/admin/list${query}`);
  const out = await json(res);
  assert.equal(res.status, 200, JSON.stringify(out));
  return out;
};
const ids = (out: Record<string, any>) => out.rows.map((r: Record<string, any>) => r.review_id);

test('the list holds every review — the ones without a reward row and the automatic «Levonis» one included — newest first', async () => {
  const w = world();
  const out = await list(w.admin);
  assert.deepEqual(ids(out), ['rev_done', 'rev_sys', 'rev_bad', 'rev_gift', 'rev_old']);
  assert.equal(out.total, 5);
  assert.equal(out.page_count, 1);
  assert.deepEqual(out.counts, { all: 5, published: 4, pending: 0, rejected: 1 });
  assert.deepEqual(out.stars.counts, { 1: 1, 2: 1, 3: 0, 4: 1, 5: 2 });
  assert.equal(out.stars.avg, 3.4);
  const bad = out.rows.find((r: Record<string, any>) => r.review_id === 'rev_bad');
  assert.equal(bad.reward, null, 'a complaint has no reward row, and is listed all the same');
  assert.equal(bad.customer_can_edit, false);
  assert.deepEqual(bad.customer, { id: 'other', name: 'Omar Other', username: 'omar', email: 'other@x.co' });
  const gift = out.rows.find((r: Record<string, any>) => r.review_id === 'rev_gift');
  assert.deepEqual(gift.reward, { kind: 'printer_gift', state: 'submitted' });
  assert.equal(gift.customer_can_edit, true);
  assert.deepEqual(gift.media, [{ url: '/api/reviews/media/reviews/buyer/a.jpg', kind: 'image' }]);
  assert.equal(out.rows.find((r: Record<string, any>) => r.review_id === 'rev_sys').source, 'system');
  assert.deepEqual(out.products.map((p: Record<string, any>) => [p.id, p.count]), [['p_b', 3], ['p_a', 2]]);
});

test('staff-safe: no Instagram evidence, no phone, no gift code, no cost in the list', async () => {
  const w = world();
  const text = JSON.stringify(await list(w.admin));
  for (const secret of ['instagram', 'secret', 'GFT7KQ4MZX', 'phone', 'cost', 'password_hash', 'instagram_evidence']) {
    assert.ok(!text.includes(secret), `the list leaks ${secret}`);
  }
});

test('filters: publication state, stars (the quick ≤2★), product, source, media; the counts follow the other filters', async () => {
  const w = world();
  const low = await list(w.admin, '?stars=1,2');
  assert.deepEqual(ids(low), ['rev_bad', 'rev_old']);
  assert.deepEqual(low.counts, { all: 2, published: 1, pending: 0, rejected: 1 }, 'the tabs count under the stars filter');
  assert.deepEqual(low.stars.counts, { 1: 1, 2: 1, 3: 0, 4: 1, 5: 2 }, 'the breakdown ignores its own filter');
  assert.deepEqual(ids(await list(w.admin, '?status=rejected')), ['rev_old']);
  assert.deepEqual(ids(await list(w.admin, '?status=pending')), []);
  assert.deepEqual(ids(await list(w.admin, '?product=p_a')), ['rev_bad', 'rev_gift']);
  assert.deepEqual(ids(await list(w.admin, '?source=system')), ['rev_sys']);
  assert.deepEqual(ids(await list(w.admin, '?source=user&product=p_b')), ['rev_done', 'rev_old']);
  assert.deepEqual(ids(await list(w.admin, '?media=1')), ['rev_done', 'rev_gift']);
  assert.deepEqual(ids(await list(w.admin, '?sort=low')), ['rev_bad', 'rev_old', 'rev_done', 'rev_sys', 'rev_gift']);
  assert.deepEqual(ids(await list(w.admin, '?sort=old&status=bogus&source=bogus&stars=9,x')), ['rev_old', 'rev_gift', 'rev_bad', 'rev_sys', 'rev_done'], 'an unknown value is no filter');
});

test('search: customer, product, text, review id, order id and a gift code’s tail; % and _ are letters, not wildcards', async () => {
  const w = world();
  assert.deepEqual(ids(await list(w.admin, '?q=omar')), ['rev_done', 'rev_bad']);
  assert.deepEqual(ids(await list(w.admin, '?q=' + encodeURIComponent('buyer@x'))), ['rev_gift', 'rev_old']);
  assert.deepEqual(ids(await list(w.admin, '?q=' + encodeURIComponent('طابعة A1'))), ['rev_bad', 'rev_gift']);
  assert.deepEqual(ids(await list(w.admin, '?q=broken')), ['rev_bad']);
  assert.deepEqual(ids(await list(w.admin, '?q=rev_sys')), ['rev_sys']);
  assert.deepEqual(ids(await list(w.admin, '?q=4mzx')), ['rev_gift'], 'the last characters of a code find its review');
  assert.deepEqual(ids(await list(w.admin, '?q=' + encodeURIComponent('50%_'))), ['rev_sys']);
  assert.deepEqual(ids(await list(w.admin, '?q=' + encodeURIComponent('%'))), ['rev_sys'], 'a bare % matches only a real %');
});

test('paging: 2 a page, the total and the page count stay whole', async () => {
  const w = world();
  const p1 = await list(w.admin, '?limit=2');
  const p3 = await list(w.admin, '?limit=2&page=3');
  assert.deepEqual(ids(p1), ['rev_done', 'rev_sys']);
  assert.deepEqual(ids(p3), ['rev_old']);
  assert.equal(p1.total, 5);
  assert.equal(p1.page_count, 3);
  assert.equal((await list(w.admin, '?limit=999')).page_size, 100, 'never more than 100');
});

test('the list is an admin door: a customer is refused, an assistant reads it', async () => {
  const w = world();
  assert.equal((await get(w.buyer, '/api/reviews/admin/list')).status, 403);
  assert.equal((await get(w.helper, '/api/reviews/admin/list')).status, 200);
});

test('the queue counts each reward state, opens one review whatever its state, and names who decided', async () => {
  const w = world();
  const q = await json(await get(w.admin, '/api/reviews/admin/queue'));
  assert.deepEqual(q.counts, { submitted: 1, revision_needed: 0, approved: 1, rejected: 0, all: 2 });
  assert.deepEqual(q.queue.map((r: Record<string, any>) => r.review_id), ['rev_gift']);
  assert.equal(q.queue[0].customer.id, 'buyer', 'the owner’s own review is known by its id');
  assert.equal(q.queue[0].customer_can_edit, true);
  assert.equal(q.queue[0].decided_by, null);
  const one = await json(await get(w.admin, '/api/reviews/admin/queue?state=submitted&review=rev_done'));
  assert.deepEqual(one.queue.map((r: Record<string, any>) => r.review_id), ['rev_done'], 'one review, whatever the state filter');
  assert.deepEqual(one.queue[0].decided_by, { id: 'boss', name: 'The Admin' });
  assert.equal(one.queue[0].customer_can_edit, false, 'a decided reward cannot be edited by its author');
  assert.deepEqual((await json(await get(w.admin, '/api/reviews/admin/queue?review=rev_bad'))).queue, [], 'no reward row, no queue row');
});

test('the dead end is closed: «request changes» is refused where the author cannot edit, and the review stays published', async () => {
  const w = world();
  for (const id of ['rev_bad', 'rev_sys', 'rev_done', 'rev_old']) {
    const res = await post(w.admin, `/api/reviews/admin/${id}/moderate`, { action: 'request_changes', reason: 'Please add a photo' });
    assert.equal(res.status, 409, id);
    assert.equal((await json(res)).code, 'REVIEW_NOT_EDITABLE', id);
  }
  assert.equal(row(w.raw, 'SELECT status FROM reviews WHERE id = ?', 'rev_bad')?.status, 'published', 'nothing was hidden');
  assert.equal(row(w.raw, 'SELECT status FROM reviews WHERE id = ?', 'rev_old')?.status, 'rejected');
  // Rejecting publication (the team's way to take such a review down) still works, and publishing it back.
  assert.equal((await post(w.admin, '/api/reviews/admin/rev_bad/moderate', { action: 'reject', reason: 'Abusive words' })).status, 200);
  assert.equal(row(w.raw, 'SELECT status FROM reviews WHERE id = ?', 'rev_bad')?.status, 'rejected');
  assert.equal((await post(w.admin, '/api/reviews/admin/rev_bad/moderate', { action: 'approve' })).status, 200);
  assert.equal(row(w.raw, 'SELECT status FROM reviews WHERE id = ?', 'rev_bad')?.status, 'published');
});

test('where the author can edit, «request changes» hides the review, the author sees the note, edits, and it is live again', async () => {
  const w = world();
  // Any admin may moderate: the assistant asks.
  const res = await post(w.helper, '/api/reviews/admin/rev_gift/moderate', { action: 'request_changes', reason: 'Please add the print settings' });
  assert.equal(res.status, 200, JSON.stringify(await json(res.clone())));
  assert.deepEqual(row(w.raw, 'SELECT status, moderation_note FROM reviews WHERE id = ?', 'rev_gift'), { status: 'pending', moderation_note: 'Please add the print settings' });
  const listed = await list(w.admin, '?status=pending');
  assert.deepEqual(ids(listed), ['rev_gift'], 'the hidden tab holds it');
  assert.equal(listed.rows[0].customer_can_edit, true);
  // The author's own door is open: the edit goes through and the review is live again.
  const edit = await put(w.buyer, '/api/reviews/rev_gift', { stars: 5, body: 'Excellent printer, detailed notes and the print settings: 0.2 mm layers, 220 °C.' });
  assert.equal(edit.status, 200, JSON.stringify(await json(edit.clone())));
  assert.equal(row(w.raw, 'SELECT status FROM reviews WHERE id = ?', 'rev_gift')?.status, 'published');
});

test('the sidebar badge counts the reviews waiting for a gift decision — a count only, any admin, on an index', async () => {
  const w = world();
  // One more waiting, one waiting on the CUSTOMER (needs changes): only `submitted` waits on staff.
  w.raw.exec(`
    INSERT INTO users (id,name,email,password_hash,role,username) VALUES ('fourth','Dara','dara@x.co','h','customer','dara');
    INSERT INTO reviews (id,user_id,product_id,stars,body,media,status,source,quality_score,created_at) VALUES
      ('rev_w2','third','p_a',4,'Works well','[]','published','user',60,'2026-12-06T10:00:00.000Z'),
      ('rev_fix','fourth','p_b',3,'ok','[]','pending','user',30,'2026-12-07T10:00:00.000Z');
    INSERT INTO review_rewards (id,review_id,user_id,kind,instagram_evidence,eligibility,state,reason,quality_snapshot) VALUES
      ('rr_w2','rev_w2','third','points','','{}','submitted','','{}'),
      ('rr_fix','rev_fix','fourth','points','','{}','revision_needed','add a photo','{}');
  `);
  const res = await get(w.helper, '/api/reviews/admin/badge');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'private, no-store');
  const body = await json(res);
  assert.deepEqual(body, { success: true, waiting: 2 });
  // The very number the gift queue's «waiting» tab shows.
  const queue = await json(await get(w.admin, '/api/reviews/admin/queue'));
  assert.equal(queue.counts.submitted, body.waiting);
  // A decision moves it.
  w.raw.exec("UPDATE review_rewards SET state = 'approved' WHERE id = 'rr_w2'");
  assert.equal((await json(await get(w.admin, '/api/reviews/admin/badge'))).waiting, 1);
  // Staff only.
  assert.equal((await get(w.buyer, '/api/reviews/admin/badge')).status, 403);
  // Index-backed (0271): the count reads idx_review_rewards_state, not the whole table.
  const plan = w.raw
    .prepare("EXPLAIN QUERY PLAN SELECT COUNT(*) AS n FROM review_rewards rr JOIN reviews r ON r.id = rr.review_id WHERE rr.state = 'submitted'")
    .all() as Array<{ detail: string }>;
  assert.ok(plan.some((p) => /idx_review_rewards_state/.test(p.detail)), JSON.stringify(plan));
});
