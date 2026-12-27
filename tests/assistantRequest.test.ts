import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CHAT_ACCOUNT_HEADER } from '../packages/contracts/src/chatLive';
import { asD1, count, get, json, post, put, stubApp } from './fixtures/app';
import { world, mount } from './fixtures/requestModelWorld';
import { requestEntryRoutes } from '../worker/routes/requestEntries';

const base = '/api/marketplace/print/requests';
const entry = { kind: 'assistant', client_id: 'test-print-order-35' };
const brief = {
  schema_version: 3, quantity: 3, quality: 'standard', title: 'حامل هاتف', description: 'أريد طباعة حامل للهاتف',
  governorate: 'baghdad', budget_iqd: 25000, budget_visible: false, sources: [],
  parts: [{ process: 'fdm', quantity: 1, source_ids: [], measured_file_id: null,
    stated_dimensions_mm: { x: 150, y: 80, z: 40 }, materials: [{ material_id: 'pla', colors: [{ mode: 'any' }] }] }],
};

function setup() {
  const db = world();
  const client = (id: string | null) => stubApp(asD1(db), id ? { id, role: 'customer', email: id + '@example.org' } : null, a => {
    mount(a);
    a.route('/api/marketplace/print', requestEntryRoutes);
  });
  return { db, buyer: client('buyer'), other: client('stranger'), guest: client(null) };
}

test('the private assistant entry reopens only its own draft and approval publishes the saved version once', async () => {
  const { db, buyer, other } = setup();
  const made = await post(buyer, base, { entry, brief });
  const first = await json(made);
  assert.equal(made.status, 201, JSON.stringify(first));
  const { request_id: id, draft } = first;
  assert.equal(draft.assistant, true);
  assert.equal(draft.direct, null);
  assert.equal(draft.state, 'draft');
  assert.equal(draft.quantity, 3);
  assert.equal(draft.budget_visible, false);
  assert.equal(draft.title, brief.title);
  assert.ok(!JSON.stringify(first).includes(entry.client_id));
  const path = base + '/' + id;
  const publish = path + '/publish';
  assert.equal((await get(other, path + '/draft')).status, 404);
  assert.equal((await post(other, publish, { approved_updated_at: draft.updated_at })).status, 404);
  assert.equal((await post(buyer, publish, brief)).status, 409);
  const edited = await json(await put(buyer, path + '/draft', {
    schema_version: 3, title: 'حامل هاتف معدّل', quantity: 5, expected_updated_at: draft.updated_at,
  }));
  const retry = await json(await post(buyer, base, { entry, brief }));
  assert.equal(retry.replayed, true);
  assert.equal(retry.request_id, id);
  assert.equal(retry.draft.quantity, 5);
  assert.notEqual((await json(await post(other, base, { entry, brief }))).request_id, id);
  assert.equal((await post(buyer, publish, { approved_updated_at: draft.updated_at })).status, 409);
  assert.equal(count(db, "SELECT COUNT(*) AS n FROM community_requests WHERE state = 'open'"), 0);
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM community_requests WHERE customer_id = ?', 'buyer'), 1);
  const approved = { approved_updated_at: edited.draft.updated_at };
  const saved = await post(buyer, publish, { ...approved, quantity: 99, budget_visible: true, title: 'Never shown' });
  assert.equal(saved.status, 200, JSON.stringify(await json(saved.clone())));
  assert.equal((await post(buyer, publish, approved)).status, 409);
  assert.equal((await post(buyer, base, { entry, brief })).status, 409);
  const result = await json(await get(buyer, path + '/draft'));
  assert.equal(result.draft.state, 'open');
  assert.equal(result.draft.quantity, 5);
  assert.equal(result.draft.budget_visible, false);
  assert.equal(result.draft.title, 'حامل هاتف معدّل');
  db.close();
});

test('the assistant cannot publish during creation, attach sources, target a store or use a different signed-in account', async () => {
  const { db, buyer, guest } = setup();
  assert.equal((await post(guest, base, { entry, brief })).status, 401);
  assert.equal((await post(buyer, base, { entry, brief }, { [CHAT_ACCOUNT_HEADER]: 'stranger' })).status, 409);
  for (const extra of [
    { budget_visible: true }, { sources: [{ kind: 'text_ref', ref_text: 'secret' }] },
    { visibility: 'direct' }, { direct: true }, { title: 'x' }, { publish: true }, { parts: [] },
    { parts: [{ ...brief.parts[0], measured_file_id: 'file' }] }, { description: 'x'.repeat(6001) },
  ]) {
    assert.equal((await post(buyer, base, { entry, brief: { ...brief, ...extra } })).status, 400);
  }
  db.prepare(`UPDATE admin_settings SET value = '{"open":false}' WHERE key = 'communityGate'`).run();
  assert.equal((await post(buyer, base, { entry, brief })).status, 503);
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM community_requests'), 0);
  db.close();
});

test('a newer save between the approval read and write keeps the job private', async () => {
  const { db, buyer } = setup();
  const { request_id: id, draft } = await json(await post(buyer, base, { entry, brief }));
  const d1 = asD1(db);
  const batch = d1.batch.bind(d1);
  let armed = true;
  (d1 as unknown as { batch: typeof d1.batch }).batch = (async (stmts: D1PreparedStatement[]) => {
    if (armed) {
      armed = false;
      db.prepare("UPDATE community_requests SET title = 'Another edit', updated_at = '2099-01-01T00:00:00.000Z' WHERE id = ?").run(id);
    }
    return batch(stmts);
  }) as typeof d1.batch;
  const tab = stubApp(d1, { id: 'buyer', role: 'customer', email: 'buyer@example.org' }, mount);
  const res = await post(tab, base + '/' + id + '/publish', { approved_updated_at: draft.updated_at });
  assert.equal(res.status, 409);
  assert.equal((await json(res)).code, 'REQUEST_CHANGED');
  assert.equal(count(db, "SELECT COUNT(*) AS n FROM community_requests WHERE id = ? AND title = 'Another edit' AND state = 'draft'", id), 1);
  db.close();
});
