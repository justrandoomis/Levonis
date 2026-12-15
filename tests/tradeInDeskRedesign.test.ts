/**
 * The trade-in desk redesign (admin redesign 2026-12-14, DECISIONS row 403) — the small server
 * additions behind the new desk, all backward compatible:
 *
 *   GET /requests?chip=needs_owner   «بانتظار مراجعة المالك» (round 2: tests/tradeInOwnerReview.test.ts pins
 *                                    the definition): a received device whose serial is unrecorded or
 *                                    did not match, or a delivered credit not completed — with its count
 *   GET /requests?sort=old           oldest first (the work tabs), keyset pages in that order
 *   row.intake_at, row.flags.needs_owner
 *   GET /requests/:id                staff read the serial ON RECORD (owner decision 2026-12-14) and the
 *                                    AI issues in words; the customer reads neither
 *   DELETE /requests/:id/photos/:pid a wrong intake photo taken back while the device is at the counter;
 *                                    never a customer photo, never after the receipt, never one's own
 *
 * LOCAL ONLY. Run: TZ=UTC node --import tsx --test tests/tradeInDeskRedesign.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { count, ctx, get, json, post, row, send, type StubUser } from './fixtures/app';
import { CUSTOMER, OWNER, STAFF, adminApp, customerApp, received, restoreFetch, seed, submitted } from './sv2_tradein_fixture';

test.after(restoreFetch);

const ASSISTANT: StubUser = { id: 'helper', role: 'admin', email: 'helper@x.co', admin_scope: 'assistant' };
const helperRow = (raw: DatabaseSync) =>
  raw.exec(`INSERT INTO users (id,name,email,password_hash,role,admin_scope) VALUES ('helper','Mona','helper@x.co','h','admin','assistant')`);
const code = async (res: Response) => [res.status, (await json(res)).code] as const;
const queue = async (raw: DatabaseSync, qs: string, who: StubUser = ASSISTANT) => {
  const res = await get(adminApp(raw, who), `/api/admin/trade-in/requests${qs}`);
  const body = await json(res);
  assert.equal(res.status, 200, JSON.stringify(body));
  return body as { requests: Array<Record<string, any>>; counts: Record<string, number>; next_cursor: string | null };
};
const ids = (b: { requests: Array<Record<string, any>> }) => b.requests.map((r) => r.id as string);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xd9]);

async function intakePhoto(raw: DatabaseSync, id: string, who: StubUser, component = 'device', proves = 'serial') {
  const form = new FormData();
  form.set('file', new File([JPEG as unknown as BlobPart], 'p.jpg', { type: 'image/jpeg' }));
  form.set('component', component);
  form.set('proves', proves);
  const res = await adminApp(raw, who).request(`/api/admin/trade-in/requests/${id}/photos`, { method: 'POST', body: form }, undefined, ctx);
  const body = await json(res);
  assert.equal(res.status, 201, JSON.stringify(body));
  return body.photo as { id: string; component: string; proves: string };
}

test('«needs owner»: a received device with no serial on record waits for the owner — its own chip, its count, its row flag', async () => {
  const raw = seed();
  helperRow(raw);
  const plain = await submitted(raw);
  let b = await queue(raw, '');
  assert.equal(b.counts.needs_owner, 0);
  assert.equal(b.requests[0].flags.needs_owner, false);
  assert.equal(b.requests[0].intake_at, null);
  // No serial on record: received and flagged; approving it is the owner's.
  const res = await post(adminApp(raw, STAFF), `/api/admin/trade-in/requests/${plain}/intake`, { serial: 'SCANNED00042', handover: 'store', hours: 0 });
  assert.equal(res.status, 200, await res.clone().text());
  b = await queue(raw, '?chip=needs_owner');
  assert.deepEqual(ids(b), [plain]);
  assert.equal(b.counts.needs_owner, 1);
  assert.equal(b.requests[0].flags.needs_owner, true);
  assert.ok(typeof b.requests[0].intake_at === 'string' && b.requests[0].intake_at.length > 0);
  // The owner approves it: nothing waits on them any more.
  assert.equal((await post(adminApp(raw, OWNER), `/api/admin/trade-in/requests/${plain}/approve`, { owner_reason: 'serial read off the plate' })).status, 200);
  b = await queue(raw, '?chip=needs_owner');
  assert.deepEqual(ids(b), []);
  assert.equal(b.counts.needs_owner, 0);
  // A matching serial never waits on the owner.
  const raw2 = seed();
  helperRow(raw2);
  const id2 = await submitted(raw2);
  await received(raw2, id2);
  assert.equal((await queue(raw2, '?chip=needs_owner')).counts.needs_owner, 0);
});

test('sort=old: oldest first, keyset pages in that order, nothing twice; an unknown sort is refused', async () => {
  const raw = seed();
  helperRow(raw);
  const newest = await submitted(raw);
  const insert = raw.prepare(
    `INSERT INTO trade_in_requests (id, user_id, status, order_id, order_item_id, unit_index, family, scope, created_at, updated_at, submitted_at)
     VALUES (?, 'cust', 'submitted', 'ORD-OLD', ?, 1, 'fdm', 'whole', ?, ?, ?)`
  );
  for (let i = 0; i < 35; i++) {
    const at = new Date(Date.parse('2026-09-01T00:00:00.000Z') + (i % 12) * 3_600_000).toISOString(); // ties on purpose
    insert.run(`tin_sort_${String(i).padStart(3, '0')}`, `oi_sort_${i}`, at, at, at);
  }
  const first = await queue(raw, '?sort=old');
  assert.equal(first.requests.length, 30);
  assert.equal(first.requests[0].submitted_at, '2026-09-01T00:00:00.000Z', 'oldest first');
  assert.ok(first.next_cursor);
  const second = await queue(raw, `?sort=old&cursor=${encodeURIComponent(first.next_cursor!)}`);
  const all = [...ids(first), ...ids(second)];
  assert.equal(new Set(all).size, 36);
  assert.equal(all[all.length - 1], newest, 'the newest last');
  const at = [...first.requests, ...second.requests].map((r) => String(r.submitted_at ?? r.created_at));
  assert.deepEqual(at, [...at].sort(), 'ascending throughout');
  // The default is unchanged: newest first.
  assert.equal((await queue(raw, '')).requests[0].id, newest);
  assert.deepEqual(await code(await get(adminApp(raw, ASSISTANT), '/api/admin/trade-in/requests?sort=sideways')), [400, undefined]);
});

test('owner decision 2026-12-14: the desk SEES the serial on record beside the scan — staff and assistants, never the customer', async () => {
  const raw = seed();
  helperRow(raw);
  raw.prepare("INSERT INTO device_serials (serial_norm, serial_raw, unit_id, assigned_by) VALUES ('A1SERIAL0001', 'A1SERIAL0001', 'unit_a1', 'staff')").run();
  const id = await submitted(raw);
  for (const who of [ASSISTANT, STAFF, OWNER]) {
    const view = (await json(await get(adminApp(raw, who), `/api/admin/trade-in/requests/${id}`))).request;
    assert.equal(view.expected_serial, 'A1SERIAL0001', who.id);
  }
  const mine = (await json(await get(customerApp(raw), `/api/trade-in/requests/${id}`))).request;
  assert.equal('expected_serial' in mine, false);
  assert.ok(!JSON.stringify(mine).includes('A1SERIAL0001'));
  // No serial on record: null, never a guess.
  const raw2 = seed();
  const id2 = await submitted(raw2);
  assert.equal((await json(await get(adminApp(raw2, STAFF), `/api/admin/trade-in/requests/${id2}`))).request.expected_serial, null);
});

test('the AI look’s issues reach the desk in words (Arabic, English, Sorani) beside their codes; an unknown code is dropped, never shown raw', async () => {
  const raw = seed();
  const id = await submitted(raw);
  const detail = {
    status: 'ok',
    fingerprint: 'fp1',
    at: '2026-12-01T10:00:00.000Z',
    photos: 4,
    verdict: { grade: 'good', confidence: 'high', model_match: 'yes', hours_seen: 120, issues: ['dirty', 'not_a_code'], asked_bp: -500, adjust_bp: -500, reason_ar: 'نظيف نسبياً', reason_en: 'Fairly clean', staff_note: 'check the plate' },
  };
  raw
    .prepare(`INSERT INTO trade_in_events (id, request_id, actor_id, actor_role, action, from_status, to_status, detail_json, created_at) VALUES ('tie_test_1', ?, NULL, 'system', 'ai_assessment', NULL, NULL, ?, ?)`)
    .run(id, JSON.stringify(detail), '2026-12-01T10:00:00.000Z');
  const view = (await json(await get(adminApp(raw, STAFF), `/api/admin/trade-in/requests/${id}`))).request;
  const look = view.ai_assessments.find((a: { fingerprint?: string }) => a.fingerprint === 'fp1');
  assert.ok(look, JSON.stringify(view.ai_assessments));
  assert.deepEqual(look.verdict.issues, ['dirty', 'not_a_code'], 'the codes are kept');
  assert.deepEqual(look.verdict.issue_labels, [{ code: 'dirty', ar: 'يحتاج تنظيفاً', en: 'Needs cleaning', ckb: 'پێویستی بە پاککردنەوە هەیە' }]);
});

test('a wrong intake photo is taken back at the counter by any admin — audited; never a customer photo, never after the receipt, never on one’s own request, never by the customer', async () => {
  const raw = seed();
  helperRow(raw);
  const id = await submitted(raw);
  const wrong = await intakePhoto(raw, id, ASSISTANT, 'ams', 'serial');
  const keep = await intakePhoto(raw, id, ASSISTANT, 'device', 'hours');
  assert.equal(wrong.component, 'ams', 'filed under the part it shows');
  // The customer's own photo is not the desk's to delete.
  const customerPhoto = row<{ id: string }>(raw, "SELECT id FROM trade_in_photos WHERE request_id = ? AND COALESCE(phase, 'customer') = 'customer' LIMIT 1", id);
  if (customerPhoto) assert.deepEqual(await code(await send(adminApp(raw, ASSISTANT), 'DELETE', `/api/admin/trade-in/requests/${id}/photos/${customerPhoto.id}`)), [404, 'NOT_FOUND']);
  // Not a photo id at all.
  assert.equal((await send(adminApp(raw, ASSISTANT), 'DELETE', `/api/admin/trade-in/requests/${id}/photos/nope`)).status, 404);
  // The customer has no admin door.
  assert.equal((await send(adminApp(raw, CUSTOMER), 'DELETE', `/api/admin/trade-in/requests/${id}/photos/${wrong.id}`)).status, 403);
  // An assistant deletes the wrong one; it is gone and the act is audited.
  const res = await send(adminApp(raw, ASSISTANT), 'DELETE', `/api/admin/trade-in/requests/${id}/photos/${wrong.id}`);
  assert.equal(res.status, 200, await res.clone().text());
  assert.equal(count(raw, 'SELECT COUNT(*) AS n FROM trade_in_photos WHERE id = ?', wrong.id), 0);
  assert.equal(count(raw, 'SELECT COUNT(*) AS n FROM trade_in_photos WHERE id = ?', keep.id), 1);
  const audit = row<{ detail: string; actor_id: string }>(raw, "SELECT detail, actor_id FROM audit_log WHERE action = 'trade_in.intake_photo.delete' AND target = ?", id);
  assert.ok(audit, 'audited');
  assert.equal(JSON.parse(audit!.detail).photo_id, wrong.id);
  // Twice: nothing left to delete.
  assert.equal((await send(adminApp(raw, ASSISTANT), 'DELETE', `/api/admin/trade-in/requests/${id}/photos/${wrong.id}`)).status, 404);
  // Once the receipt is recorded the photos are its evidence.
  await received(raw, id);
  assert.deepEqual(await code(await send(adminApp(raw, ASSISTANT), 'DELETE', `/api/admin/trade-in/requests/${id}/photos/${keep.id}`)), [409, 'TRADE_IN_ALREADY_RECEIVED']);
  assert.equal(count(raw, 'SELECT COUNT(*) AS n FROM trade_in_photos WHERE id = ?', keep.id), 1);
  // Never on one's own request.
  const raw2 = seed();
  const id2 = await submitted(raw2);
  const p2 = await intakePhoto(raw2, id2, STAFF);
  raw2.prepare('UPDATE trade_in_requests SET user_id = ? WHERE id = ?').run(STAFF.id, id2);
  assert.deepEqual(await code(await send(adminApp(raw2, STAFF), 'DELETE', `/api/admin/trade-in/requests/${id2}/photos/${p2.id}`)), [403, 'TRADE_IN_OWN_REQUEST']);
});
