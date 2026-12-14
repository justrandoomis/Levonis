/**
 * «ملاحظات الفريق» — STAFF NOTES (admin redesign, owner approval 2026-12-14; DECISIONS row 403; migration 0270).
 *
 *   GET    /api/admin/notes?subject_type=&subject_id=   the notes on one thing, newest first
 *   POST   /api/admin/notes                             { subject_type, subject_id, body }
 *   PATCH  /api/admin/notes/:id                         { body } — the author only, within 24 hours
 *   DELETE /api/admin/notes/:id                         soft — the author or the owner
 *
 * WHO. Every admin who can open the admin (requireAdmin: role 'admin' on the main host), assistants included —
 * a note is operations, not money and not cost. Customers and merchants are refused at the door; nothing here is
 * ever read by a customer route.
 *
 * WHAT A NOTE IS ABOUT. One of six subjects (SUBJECT_TYPES) and its id as the admin screens name it. The id is
 * checked for shape only: the six things live in six tables with different id kinds, and a note on a thing that
 * was later removed is still a true note.
 *
 * AUDIT. Every write lands in the same D1 batch as its `audit_log` row (staff_note.add / .edit / .delete), and an
 * edit or a delete keeps the text it replaced there, so «edited» never erases what was said.
 *
 * DEPLOY AHEAD OF 0270. A database without `staff_notes` answers GET with an empty list (`available: false`) and
 * every write with 503 STAFF_NOTES_NOT_READY — never a 500.
 */
import { Hono } from 'hono';
import type { Context } from 'hono';
import type { AppContext, SessionUser } from '../lib/types';
import { HttpError, badRequest, jsonObject, notFound, requireAdmin, unavailable } from '../lib/http';
import { limitByMethod } from '../lib/ratelimit';
import { auditStatements } from '../lib/audit';
import { isProvenOwner } from '../lib/adminScope';
import { newId } from '../lib/crypto';

export const STAFF_NOTE_SUBJECTS = ['user', 'ticket', 'chat', 'trade_in', 'price_report', 'review'] as const;
export type StaffNoteSubject = (typeof STAFF_NOTE_SUBJECTS)[number];
/** Characters (code points, as SQLite's length() counts them). */
export const STAFF_NOTE_MAX = 2000;
/** How long the author may edit a note after writing it. */
export const STAFF_NOTE_EDIT_MS = 24 * 3600 * 1000;
const LIST_LIMIT = 200;
const SUBJECT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,119}$/;

export const adminStaffNotesRoutes = new Hono<AppContext>();
adminStaffNotesRoutes.use('*', requireAdmin, limitByMethod(['notes-read', 1200], ['notes-write', 240]));

/** «no such table: staff_notes» — the database is older than 0270. Any other failure stays a failure. */
export function isMissingStaffNotes(e: unknown): boolean {
  return /no such table:?\s*(main\.)?staff_notes\b/i.test(e instanceof Error ? e.message : String(e));
}
const notReady = () =>
  unavailable('Staff notes are not ready on this database yet.', 'STAFF_NOTES_NOT_READY');

/** The 0270 refusal for a missing table; everything else as it was. */
async function writing<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    if (isMissingStaffNotes(e)) throw notReady();
    throw e;
  }
}

function subjectOf(type: unknown, id: unknown): { type: StaffNoteSubject; id: string } {
  if (typeof type !== 'string' || !(STAFF_NOTE_SUBJECTS as readonly string[]).includes(type)) {
    throw badRequest('subject_type is not one of the note subjects', 'NOTE_SUBJECT_INVALID');
  }
  const sid = typeof id === 'string' ? id.trim() : typeof id === 'number' && Number.isSafeInteger(id) ? String(id) : '';
  if (!SUBJECT_ID_RE.test(sid)) throw badRequest('subject_id is missing or malformed', 'NOTE_SUBJECT_INVALID');
  return { type: type as StaffNoteSubject, id: sid };
}

function bodyOf(v: unknown): string {
  if (typeof v !== 'string') throw badRequest('Write the note first', 'NOTE_BODY_REQUIRED');
  const body = v.replace(/\r\n?/g, '\n').trim();
  if (!body) throw badRequest('Write the note first', 'NOTE_BODY_REQUIRED');
  if ([...body].length > STAFF_NOTE_MAX) throw badRequest(`A note is at most ${STAFF_NOTE_MAX} characters`, 'NOTE_TOO_LONG');
  return body;
}

interface NoteRow {
  id: string;
  subject_type: StaffNoteSubject;
  subject_id: string;
  body: string;
  author_id: string;
  author_name: string | null;
  created_at: string;
  edited_at: string | null;
  deleted_at?: string | null;
}

const SELECT = `SELECT n.id, n.subject_type, n.subject_id, n.body, n.author_id, n.created_at, n.edited_at, n.deleted_at,
  COALESCE(NULLIF(TRIM(u.name), ''), u.username) AS author_name
  FROM staff_notes n LEFT JOIN users u ON u.id = n.author_id`;

const editable = (row: NoteRow, now: number) => {
  const at = Date.parse(row.created_at);
  return Number.isFinite(at) && now - at <= STAFF_NOTE_EDIT_MS;
};

/** What the screen needs: who wrote it, and what this caller may do with it. */
function present(c: Context<AppContext>, row: NoteRow, now = Date.now()) {
  const user = c.get('user') as SessionUser;
  const mine = row.author_id === user.id;
  return {
    id: row.id,
    subject_type: row.subject_type,
    subject_id: row.subject_id,
    body: row.body,
    author_id: row.author_id,
    author_name: row.author_name ?? '',
    created_at: row.created_at,
    edited_at: row.edited_at,
    mine,
    can_edit: mine && editable(row, now),
    can_delete: mine || isProvenOwner(c.env, user),
  };
}

async function loadLive(c: Context<AppContext>, id: string): Promise<NoteRow> {
  const row = await c.env.DB.prepare(`${SELECT} WHERE n.id = ?`).bind(id).first<NoteRow>();
  if (!row || row.deleted_at) throw notFound('Note not found');
  return row;
}

adminStaffNotesRoutes.get('/', async (c) => {
  const subject = subjectOf(c.req.query('subject_type'), c.req.query('subject_id'));
  try {
    const rows = (
      await c.env.DB.prepare(
        `${SELECT} WHERE n.subject_type = ? AND n.subject_id = ? AND n.deleted_at IS NULL
         ORDER BY n.created_at DESC, n.rowid DESC LIMIT ${LIST_LIMIT}`
      )
        .bind(subject.type, subject.id)
        .all<NoteRow>()
    ).results ?? [];
    const now = Date.now();
    return c.json({ success: true, available: true, notes: rows.map((r) => present(c, r, now)) });
  } catch (e) {
    if (isMissingStaffNotes(e)) return c.json({ success: true, available: false, notes: [] });
    throw e;
  }
});

adminStaffNotesRoutes.post('/', async (c) => {
  const user = c.get('user') as SessionUser;
  const input = await jsonObject(c);
  const subject = subjectOf(input.subject_type, input.subject_id);
  const body = bodyOf(input.body);
  const id = newId('note');
  const at = new Date().toISOString();
  return writing(async () => {
    const db = c.env.DB;
    const { statements } = await auditStatements(db, user.id, 'staff_note.add', `staff_note:${id}`, {
      subject_type: subject.type,
      subject_id: subject.id,
      length: [...body].length,
    });
    await db.batch([
      db
        .prepare('INSERT INTO staff_notes (id, subject_type, subject_id, body, author_id, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .bind(id, subject.type, subject.id, body, user.id, at),
      ...statements,
    ]);
    return c.json({ success: true, note: present(c, await loadLive(c, id)) });
  });
});

adminStaffNotesRoutes.patch('/:id', async (c) => {
  const user = c.get('user') as SessionUser;
  const input = await jsonObject(c);
  const body = bodyOf(input.body);
  return writing(async () => {
    const row = await loadLive(c, c.req.param('id'));
    if (row.author_id !== user.id) throw new HttpError(403, 'Only the author can edit a note', 'NOTE_NOT_AUTHOR');
    if (!editable(row, Date.now())) {
      throw new HttpError(409, 'A note can be edited for 24 hours after it is written', 'NOTE_EDIT_WINDOW_CLOSED');
    }
    if (row.body === body) return c.json({ success: true, note: present(c, row) });
    const db = c.env.DB;
    const at = new Date().toISOString();
    const { statements } = await auditStatements(db, user.id, 'staff_note.edit', `staff_note:${row.id}`, {
      subject_type: row.subject_type,
      subject_id: row.subject_id,
      previous_body: row.body,
    });
    const [res] = await db.batch([
      db
        .prepare('UPDATE staff_notes SET body = ?, edited_at = ? WHERE id = ? AND author_id = ? AND deleted_at IS NULL')
        .bind(body, at, row.id, user.id),
      ...statements,
    ]);
    if (!res.meta?.changes) throw notFound('Note not found');
    return c.json({ success: true, note: present(c, await loadLive(c, row.id)) });
  });
});

adminStaffNotesRoutes.delete('/:id', async (c) => {
  const user = c.get('user') as SessionUser;
  return writing(async () => {
    const row = await loadLive(c, c.req.param('id'));
    if (row.author_id !== user.id && !isProvenOwner(c.env, user)) {
      throw new HttpError(403, 'Only the author or the owner can delete a note', 'NOTE_NOT_AUTHOR');
    }
    const db = c.env.DB;
    const { statements } = await auditStatements(db, user.id, 'staff_note.delete', `staff_note:${row.id}`, {
      subject_type: row.subject_type,
      subject_id: row.subject_id,
      author_id: row.author_id,
      previous_body: row.body,
    });
    await db.batch([
      db.prepare('UPDATE staff_notes SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL').bind(new Date().toISOString(), row.id),
      ...statements,
    ]);
    return c.json({ success: true, id: row.id });
  });
});
