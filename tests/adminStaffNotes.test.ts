/**
 * «ملاحظات الفريق» — STAFF NOTES (migration 0270; DECISIONS row 403; worker/routes/adminStaffNotes.ts).
 *
 * The real router on the real migrations: who may read and write, the author's 24-hour edit window, who may
 * delete, what a malformed request hears, that every write is audited with what it replaced, and that a database
 * older than 0270 answers an empty list and a clear 503 instead of a 500.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { OWNER, all, asD1, dbThrough, freshDb, get, json, post, patch, row, send, stubApp, type StubUser } from './fixtures/app';
import { adminStaffNotesRoutes, isMissingStaffNotes, STAFF_NOTE_MAX } from '../worker/routes/adminStaffNotes';

const ASSISTANT: StubUser = { id: 'usr_asst', role: 'admin', email: 'asst@x.co', admin_scope: 'assistant' } as StubUser;
const FULL: StubUser = { id: 'usr_full', role: 'admin', email: 'full@x.co', admin_scope: 'full' } as StubUser;
const CUSTOMER: StubUser = { id: 'usr_cust', role: 'customer', email: 'c@x.co' };
const MERCHANT: StubUser = { id: 'usr_merch', role: 'merchant', email: 'm@x.co' };

function seed(raw: DatabaseSync): DatabaseSync {
  raw.exec(`INSERT INTO users (id, name, email, password_hash) VALUES
    ('usr_owner', 'علي الحسيني', 'boss@x.co', 'h'),
    ('usr_asst', 'سارة', 'asst@x.co', 'h'),
    ('usr_full', '', 'full@x.co', 'h'),
    ('usr_cust', 'Customer', 'c@x.co', 'h'),
    ('usr_merch', 'Merchant', 'm@x.co', 'h');
    UPDATE users SET username = 'fulladmin' WHERE id = 'usr_full';`);
  return raw;
}

const appFor = (raw: DatabaseSync, user: StubUser | null) =>
  stubApp(asD1(raw), user, (a) => a.route('/api/admin/notes', adminStaffNotesRoutes));

const LIST = '/api/admin/notes?subject_type=user&subject_id=usr_cust';
const del = (a: ReturnType<typeof appFor>, path: string) => send(a, 'DELETE', path);

async function addNote(raw: DatabaseSync, user: StubUser, body = 'يتصل مساءً فقط', subject = { subject_type: 'user', subject_id: 'usr_cust' }) {
  const res = await post(appFor(raw, user), '/api/admin/notes', { ...subject, body });
  assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));
  return (await json(res)).note as Record<string, unknown>;
}

test('customers, merchants and guests are refused on every route; nothing is written', async () => {
  const raw = seed(freshDb());
  const note = await addNote(raw, ASSISTANT);
  for (const who of [CUSTOMER, MERCHANT, null]) {
    const a = appFor(raw, who);
    const expected = who ? 403 : 401;
    assert.equal((await get(a, LIST)).status, expected, `${who?.role ?? 'guest'} GET`);
    assert.equal((await post(a, '/api/admin/notes', { subject_type: 'user', subject_id: 'usr_cust', body: 'x' })).status, expected);
    assert.equal((await patch(a, `/api/admin/notes/${note.id}`, { body: 'changed' })).status, expected);
    assert.equal((await del(a, `/api/admin/notes/${note.id}`)).status, expected);
  }
  assert.deepEqual(all(raw, 'SELECT body, deleted_at FROM staff_notes'), [{ body: 'يتصل مساءً فقط', deleted_at: null }]);
});

test('a merchant-store host never serves the notes, even to an admin', async () => {
  const raw = seed(freshDb());
  const a = stubApp(asD1(raw), OWNER, (x) => x.route('/api/admin/notes', adminStaffNotesRoutes), { host: 'somestore.levonis-iq.com' });
  assert.equal((await get(a, LIST)).status, 404);
});

test('an assistant adds and reads notes: newest first, the author name, mine and rights per caller', async () => {
  const raw = seed(freshDb());
  const first = await addNote(raw, ASSISTANT, '  first line\r\nsecond line  ');
  assert.equal(first.body, 'first line\nsecond line', 'trimmed, newlines normalised');
  assert.equal(first.author_name, 'سارة');
  assert.equal(first.mine, true);
  assert.equal(first.can_edit, true);
  assert.equal(first.edited_at, null);
  await addNote(raw, FULL, 'second note');
  await addNote(raw, FULL, 'another subject', { subject_type: 'ticket', subject_id: 'TCK-1' });

  const mine = await json(await get(appFor(raw, ASSISTANT), LIST));
  assert.equal(mine.available, true);
  assert.deepEqual(mine.notes.map((n: { body: string }) => n.body), ['second note', 'first line\nsecond line']);
  const [byFull, byAsst] = mine.notes;
  assert.equal(byFull.author_name, 'fulladmin', 'a blank name falls back to the username');
  assert.deepEqual([byFull.mine, byFull.can_edit, byFull.can_delete], [false, false, false]);
  assert.deepEqual([byAsst.mine, byAsst.can_edit, byAsst.can_delete], [true, true, true]);

  const owner = await json(await get(appFor(raw, OWNER), LIST));
  assert.ok(owner.notes.every((n: { can_delete: boolean; can_edit: boolean }) => n.can_delete && !n.can_edit), 'the owner may delete anybody’s note, edit none');

  const audit = all(raw, "SELECT actor_id, action, detail FROM audit_log WHERE action = 'staff_note.add' ORDER BY id");
  assert.equal(audit.length, 3);
  assert.equal(audit[0]!.actor_id, 'usr_asst');
  assert.deepEqual(JSON.parse(String(audit[0]!.detail)), { subject_type: 'user', subject_id: 'usr_cust', length: 22 });
});

test('validation: subject, id shape, empty and too-long bodies', async () => {
  const raw = seed(freshDb());
  const a = appFor(raw, ASSISTANT);
  const codeOf = async (r: Response) => [r.status, (await json(r)).code];
  assert.deepEqual(await codeOf(await get(a, '/api/admin/notes?subject_type=order&subject_id=x')), [400, 'NOTE_SUBJECT_INVALID']);
  assert.deepEqual(await codeOf(await get(a, '/api/admin/notes?subject_type=user')), [400, 'NOTE_SUBJECT_INVALID']);
  assert.deepEqual(await codeOf(await get(a, '/api/admin/notes?subject_type=user&subject_id=a%20b')), [400, 'NOTE_SUBJECT_INVALID']);
  const write = (body: unknown) => post(a, '/api/admin/notes', body);
  assert.deepEqual(await codeOf(await write({ subject_type: 'constructor', subject_id: 'u', body: 'x' })), [400, 'NOTE_SUBJECT_INVALID']);
  assert.deepEqual(await codeOf(await write({ subject_type: 'user', subject_id: 'x'.repeat(121), body: 'x' })), [400, 'NOTE_SUBJECT_INVALID']);
  assert.deepEqual(await codeOf(await write({ subject_type: 'user', subject_id: 'u1', body: '   ' })), [400, 'NOTE_BODY_REQUIRED']);
  assert.deepEqual(await codeOf(await write({ subject_type: 'user', subject_id: 'u1', body: 42 })), [400, 'NOTE_BODY_REQUIRED']);
  assert.deepEqual(await codeOf(await write({ subject_type: 'user', subject_id: 'u1', body: 'ب'.repeat(STAFF_NOTE_MAX + 1) })), [400, 'NOTE_TOO_LONG']);
  // Exactly the limit is accepted, counted as SQLite counts (code points: an emoji is one).
  assert.equal((await write({ subject_type: 'review', subject_id: 17, body: '😀'.repeat(STAFF_NOTE_MAX) })).status, 200);
  assert.equal((await post(a, '/api/admin/notes', null)).status, 400);
  assert.equal(row<{ n: number }>(raw, 'SELECT COUNT(*) AS n FROM staff_notes')!.n, 1);
  assert.equal(row<{ subject_id: string }>(raw, 'SELECT subject_id FROM staff_notes')!.subject_id, '17');
});

test('edit: the author only, within 24 hours; the old text stays in the audit log', async () => {
  const raw = seed(freshDb());
  const note = await addNote(raw, ASSISTANT, 'old text');
  const path = `/api/admin/notes/${note.id}`;

  const other = await patch(appFor(raw, FULL), path, { body: 'hijack' });
  assert.equal(other.status, 403);
  assert.equal((await json(other)).code, 'NOTE_NOT_AUTHOR');
  const byOwner = await patch(appFor(raw, OWNER), path, { body: 'owner edit' });
  assert.equal(byOwner.status, 403, 'the owner deletes, but does not rewrite another person’s words');

  const ok = await patch(appFor(raw, ASSISTANT), path, { body: 'new text' });
  assert.equal(ok.status, 200);
  const edited = (await json(ok)).note;
  assert.equal(edited.body, 'new text');
  assert.ok(edited.edited_at, 'marked edited');
  const trail = row<{ detail: string }>(raw, "SELECT detail FROM audit_log WHERE action = 'staff_note.edit'");
  assert.equal(JSON.parse(trail!.detail).previous_body, 'old text');

  // Unchanged text writes nothing.
  assert.equal((await patch(appFor(raw, ASSISTANT), path, { body: 'new text' })).status, 200);
  assert.equal(row<{ n: number }>(raw, "SELECT COUNT(*) AS n FROM audit_log WHERE action = 'staff_note.edit'")!.n, 1);

  // 25 hours later the window is closed.
  raw.prepare('UPDATE staff_notes SET created_at = ? WHERE id = ?').run(new Date(Date.now() - 25 * 3600_000).toISOString(), String(note.id));
  const late = await patch(appFor(raw, ASSISTANT), path, { body: 'too late' });
  assert.equal(late.status, 409);
  assert.equal((await json(late)).code, 'NOTE_EDIT_WINDOW_CLOSED');
  const listed = await json(await get(appFor(raw, ASSISTANT), LIST));
  assert.equal(listed.notes[0].can_edit, false);
  assert.equal(listed.notes[0].can_delete, true, 'the author may still delete it');

  assert.equal((await patch(appFor(raw, ASSISTANT), '/api/admin/notes/note_missing', { body: 'x' })).status, 404);
});

test('delete: soft, by the author or the owner only; a deleted note is gone from the list and cannot be edited', async () => {
  const raw = seed(freshDb());
  const a = await addNote(raw, ASSISTANT, 'by the assistant');
  const b = await addNote(raw, FULL, 'by the full admin');

  const refused = await del(appFor(raw, ASSISTANT), `/api/admin/notes/${b.id}`);
  assert.equal(refused.status, 403);
  assert.equal((await json(refused)).code, 'NOTE_NOT_AUTHOR');

  assert.equal((await del(appFor(raw, ASSISTANT), `/api/admin/notes/${a.id}`)).status, 200);
  assert.equal((await del(appFor(raw, OWNER), `/api/admin/notes/${b.id}`)).status, 200);

  // An owner address that is not proven is not the owner.
  const c = await addNote(raw, FULL, 'third');
  const unproven = stubApp(asD1(raw), { ...OWNER, email_verified_at: null } as StubUser, (x) => x.route('/api/admin/notes', adminStaffNotesRoutes));
  assert.equal((await del(unproven, `/api/admin/notes/${c.id}`)).status, 403);

  const rows = all<{ id: string; deleted_at: string | null }>(raw, 'SELECT id, deleted_at FROM staff_notes ORDER BY rowid');
  assert.equal(rows.length, 3, 'soft: the rows stay');
  assert.ok(rows[0]!.deleted_at && rows[1]!.deleted_at && !rows[2]!.deleted_at);
  const listed = await json(await get(appFor(raw, OWNER), LIST));
  assert.deepEqual(listed.notes.map((n: { body: string }) => n.body), ['third']);

  assert.equal((await del(appFor(raw, ASSISTANT), `/api/admin/notes/${a.id}`)).status, 404, 'twice is not found');
  assert.equal((await patch(appFor(raw, ASSISTANT), `/api/admin/notes/${a.id}`, { body: 'revive' })).status, 404);
  const trail = all<{ actor_id: string; detail: string }>(raw, "SELECT actor_id, detail FROM audit_log WHERE action = 'staff_note.delete' ORDER BY id");
  assert.deepEqual(trail.map((t) => [t.actor_id, JSON.parse(t.detail).previous_body]), [
    ['usr_asst', 'by the assistant'],
    ['usr_owner', 'by the full admin'],
  ]);
});

test('a database older than 0270: GET answers an empty list, writes a clear 503', async () => {
  const raw = seed(dbThrough('0269'));
  assert.equal(row(raw, "SELECT name FROM sqlite_master WHERE name = 'staff_notes'"), undefined);
  const a = appFor(raw, ASSISTANT);
  const list = await get(a, LIST);
  assert.equal(list.status, 200);
  assert.deepEqual(await json(list), { success: true, available: false, notes: [] });
  for (const res of [
    await post(a, '/api/admin/notes', { subject_type: 'user', subject_id: 'usr_cust', body: 'x' }),
    await patch(a, '/api/admin/notes/note_1', { body: 'x' }),
    await del(a, '/api/admin/notes/note_1'),
  ]) {
    assert.equal(res.status, 503);
    assert.equal((await json(res)).code, 'STAFF_NOTES_NOT_READY');
  }
  // A missing OTHER table is not ours to excuse.
  assert.equal(isMissingStaffNotes(new Error('D1_ERROR: no such table: staff_notes: SQLITE_ERROR')), true);
  assert.equal(isMissingStaffNotes(new Error('no such table: staff_notes_archive')), false);
  assert.equal(isMissingStaffNotes(new Error('no such table: users')), false);
});

test('the table refuses what the route refuses, so a stray writer cannot bypass it', () => {
  const raw = freshDb();
  const ins = raw.prepare('INSERT INTO staff_notes (id, subject_type, subject_id, body, author_id, created_at) VALUES (?, ?, ?, ?, ?, ?)');
  assert.throws(() => ins.run('n1', 'order', 'x', 'b', 'u', 'now'), /CHECK/);
  assert.throws(() => ins.run('n2', 'user', 'x', '', 'u', 'now'), /CHECK/);
  assert.throws(() => ins.run('n3', 'user', 'x', 'b'.repeat(2001), 'u', 'now'), /CHECK/);
  assert.throws(() => ins.run('n4', 'user', '', 'b', 'u', 'now'), /CHECK/);
  ins.run('n5', 'trade_in', 'TI-1', 'b'.repeat(2000), 'u', 'now');
  const idx = all<{ name: string }>(raw, "PRAGMA index_list('staff_notes')").map((r) => r.name);
  assert.ok(idx.includes('idx_staff_notes_subject'));
  assert.deepEqual(
    all<{ name: string }>(raw, "PRAGMA index_info('idx_staff_notes_subject')").map((r) => r.name),
    ['subject_type', 'subject_id', 'created_at']
  );
});
