/**
 * «ملاحظات الفريق» — STAFF NOTES on one thing: a customer, a ticket, an order chat, a trade-in, a price report or
 * a review (migration 0270; DECISIONS row 403; server: worker/routes/adminStaffNotes.ts).
 *
 *   <StaffNotes subjectType="user" subjectId={user.id} />
 *   <StaffNotes subjectType="ticket" subjectId={ticket.id} compact />   // inside a narrow detail pane
 *
 * Admin staff only — the routes refuse everyone else, and no customer screen ever mounts this. The list is newest
 * first; the author edits their own note for 24 hours and deletes it any time (the owner deletes any note). The
 * composer keeps Enter for a new line; Ctrl+Enter / ⌘+Enter saves. `compact` shows the three newest with «show all».
 *
 * Styles: the «staff notes» block of ./admin.css (`adm-notes-*`). No Tailwind utility (docs/ADMIN_DESIGN.md).
 */
import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Lock } from 'lucide-react';
import { useLanguage } from '../../LanguageContext';
import { api, ApiError, isAborted } from '../../lib/api';
import { toast } from '../../lib/toastStore';
import { Button } from '../ui/Button';
import { Avatar, EmptyState, Kbd } from './display';
import { ConfirmAction } from './layout';
import type { Words } from './strings';

export type StaffNoteSubject = 'user' | 'ticket' | 'chat' | 'trade_in' | 'price_report' | 'review';

export interface StaffNotesProps {
  subjectType: StaffNoteSubject;
  subjectId: string;
  /** A narrow place (a drawer, a card): the three newest notes, a smaller composer, no frame. */
  compact?: boolean;
}

export interface StaffNote {
  id: string;
  body: string;
  author_id: string;
  author_name: string;
  created_at: string;
  edited_at: string | null;
  mine: boolean;
  can_edit: boolean;
  can_delete: boolean;
}

const MAX = 2000;
const COMPACT_SHOWN = 3;

const W = {
  title: ['ملاحظات الفريق', 'Staff notes', 'تێبینییەکانی تیم'],
  private: ['يراها الفريق فقط', 'Staff only', 'تەنها تیم دەیبینێت'],
  placeholder: ['اكتب ملاحظة للفريق…', 'Write a note for the team…', 'تێبینییەک بۆ تیم بنووسە…'],
  label: ['ملاحظة جديدة', 'New note', 'تێبینیی نوێ'],
  add: ['إضافة ملاحظة', 'Add note', 'زیادکردنی تێبینی'],
  adding: ['جارٍ الحفظ…', 'Saving…', 'پاشەکەوت دەکرێت…'],
  saveHint: ['للحفظ', 'to save', 'بۆ پاشەکەوتکردن'],
  save: ['حفظ', 'Save', 'پاشەکەوت'],
  cancel: ['إلغاء', 'Cancel', 'هەڵوەشاندنەوە'],
  edit: ['تعديل', 'Edit', 'دەستکاری'],
  editLabel: ['تعديل الملاحظة', 'Edit note', 'دەستکاریی تێبینی'],
  del: ['حذف', 'Delete', 'سڕینەوە'],
  delQ: ['حذف هذه الملاحظة؟', 'Delete this note?', 'ئەم تێبینییە بسڕدرێتەوە؟'],
  delWhy: [
    'ستختفي من القائمة عند الجميع. يبقى نصها في سجل التدقيق.',
    'It disappears from the list for everyone. Its text stays in the audit log.',
    'لە لیستەکە بۆ هەمووان نامێنێت. دەقەکەی لە تۆماری چاودێریدا دەمێنێتەوە.',
  ],
  edited: ['معدّلة', 'edited', 'دەستکاریکراو'],
  you: ['أنت', 'you', 'تۆ'],
  unknown: ['موظف سابق', 'Former staff', 'کارمەندی پێشوو'],
  emptyT: ['لا ملاحظات بعد', 'No notes yet', 'هێشتا تێبینی نییە'],
  emptyD: [
    'اكتب ما يجب أن يعرفه زملاؤك. لا يراها العميل أبدًا.',
    'Write what your colleagues should know. The customer never sees it.',
    'ئەوەی هاوکارەکانت پێویستە بیزانن بینووسە. کڕیار هەرگیز نایبینێت.',
  ],
  loading: ['جارٍ تحميل الملاحظات…', 'Loading notes…', 'تێبینییەکان باردەکرێن…'],
  showAll: ['عرض الكل', 'Show all', 'هەمووی پیشان بدە'],
  showLess: ['عرض أقل', 'Show less', 'کەمتر پیشان بدە'],
  retry: ['إعادة المحاولة', 'Try again', 'دووبارە هەوڵبدەرەوە'],
  added: ['أُضيفت الملاحظة', 'Note added', 'تێبینی زیادکرا'],
  saved: ['حُفظ التعديل', 'Note updated', 'تێبینی نوێکرایەوە'],
  deleted: ['حُذفت الملاحظة', 'Note deleted', 'تێبینی سڕایەوە'],
  notReady: [
    'ملاحظات الفريق ستعمل بعد التحديث القادم للموقع.',
    'Staff notes start working after the next site update.',
    'تێبینییەکانی تیم دوای نوێکردنەوەی داهاتووی ماڵپەڕ کار دەکەن.',
  ],
  loadFail: ['تعذّر تحميل الملاحظات.', 'Could not load the notes.', 'نەتوانرا تێبینییەکان باربکرێن.'],
  // Refusals, by the server's code (never its raw text).
  NOTE_BODY_REQUIRED: ['اكتب الملاحظة أولًا.', 'Write the note first.', 'سەرەتا تێبینییەکە بنووسە.'],
  NOTE_TOO_LONG: ['الملاحظة أطول من 2000 حرف.', 'The note is longer than 2000 characters.', 'تێبینییەکە لە 2000 پیت درێژترە.'],
  NOTE_NOT_AUTHOR: ['هذه ليست ملاحظتك.', 'This is not your note.', 'ئەمە تێبینیی تۆ نییە.'],
  NOTE_EDIT_WINDOW_CLOSED: [
    'مرّت 24 ساعة على كتابتها، لم يعد تعديلها ممكنًا. يمكنك حذفها وكتابة غيرها.',
    'It is more than 24 hours old and can no longer be edited. You can delete it and write a new one.',
    'زیاتر لە 24 کاتژمێر تێپەڕیوە و ناتوانرێت دەستکاری بکرێت. دەتوانیت بیسڕیتەوە و یەکێکی نوێ بنووسیت.',
  ],
  NOT_FOUND: ['حُذفت هذه الملاحظة.', 'This note was deleted.', 'ئەم تێبینییە سڕاوەتەوە.'],
  RATE_LIMITED: ['محاولات كثيرة، انتظر قليلًا ثم أعد المحاولة.', 'Too many tries. Wait a moment and try again.', 'هەوڵی زۆر. کەمێک چاوەڕێ بکە و دووبارە هەوڵبدەرەوە.'],
  STAFF_NOTES_NOT_READY: [
    'ملاحظات الفريق ستعمل بعد التحديث القادم للموقع.',
    'Staff notes start working after the next site update.',
    'تێبینییەکانی تیم دوای نوێکردنەوەی داهاتووی ماڵپەڕ کار دەکەن.',
  ],
  failed: ['تعذّر الحفظ. تحقق من الاتصال وأعد المحاولة.', 'Could not save. Check the connection and try again.', 'پاشەکەوت نەکرا. پەیوەندییەکە بپشکنە و دووبارە هەوڵبدەرەوە.'],
} as const satisfies Record<string, Words>;

type Loc = (ar: string, en: string, ckb?: string) => string;
const say = (loc: Loc, w: Words) => loc(w[0], w[1], w[2]);

/** The sentence for a failed write, in the reader's language — the server's code decides, never its text. */
function refusal(loc: Loc, e: unknown): string {
  const code = e instanceof ApiError ? (e.status === 429 ? 'RATE_LIMITED' : e.status === 404 ? 'NOT_FOUND' : e.code ?? '') : '';
  const words = (W as Record<string, Words>)[code];
  return say(loc, words && code !== '' ? words : W.failed);
}

/** «قبل 3 ساعات», «yesterday», «پێش 3 کاتژمێر» — Intl for Arabic and English, written Sorani. */
export function noteAgo(iso: string, lang: string, now = Date.now()): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  const sec = Math.max(0, Math.round((now - t) / 1000));
  if (lang === 'ckb') {
    const min = Math.floor(sec / 60);
    if (min < 1) return 'ئێستا';
    if (min < 60) return `پێش ${min} خولەک`;
    const h = Math.floor(min / 60);
    if (h < 24) return `پێش ${h} کاتژمێر`;
    const d = Math.floor(h / 24);
    if (d === 1) return 'دوێنێ';
    if (d < 30) return `پێش ${d} ڕۆژ`;
    const mo = Math.floor(d / 30);
    return mo < 12 ? `پێش ${mo} مانگ` : `پێش ${Math.floor(mo / 12)} ساڵ`;
  }
  const rtf = new Intl.RelativeTimeFormat(lang === 'en' ? 'en' : 'ar', { numeric: 'auto' });
  if (sec < 45) return rtf.format(0, 'second');
  const units: Array<[Intl.RelativeTimeFormatUnit, number]> = [['year', 31_536_000], ['month', 2_592_000], ['week', 604_800], ['day', 86_400], ['hour', 3_600], ['minute', 60]];
  for (const [unit, size] of units) if (sec >= size) return rtf.format(-Math.round(sec / size), unit);
  return rtf.format(-1, 'minute');
}

const fullDate = (iso: string, lang: string) => {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  return new Intl.DateTimeFormat(lang === 'en' ? 'en-GB' : lang === 'ckb' ? 'ckb-IQ' : 'ar-IQ', { dateStyle: 'medium', timeStyle: 'short' }).format(t);
};

const length = (s: string) => [...s].length;
const saveKey = (e: React.KeyboardEvent) => e.key === 'Enter' && (e.ctrlKey || e.metaKey);

/** A note box: Enter is a new line, Ctrl/⌘+Enter saves, the counter shows near the limit. */
function NoteBox({ id, value, onChange, onSave, onCancel, rows, label, placeholder, error, autoFocus }: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  onSave: () => void;
  onCancel?: () => void;
  rows: number;
  label: string;
  placeholder?: string;
  error?: string | null;
  autoFocus?: boolean;
}) {
  const n = length(value);
  return (
    <>
      <textarea
        id={id}
        className="lv-input adm-notes-box"
        rows={rows}
        value={value}
        aria-label={label}
        placeholder={placeholder}
        aria-invalid={error || n > MAX ? true : undefined}
        aria-describedby={error ? `${id}-err` : undefined}
        autoFocus={autoFocus}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (saveKey(e)) {
            e.preventDefault();
            onSave();
          } else if (e.key === 'Escape' && onCancel) {
            e.preventDefault();
            onCancel();
          }
        }}
      />
      {n > MAX * 0.9 && (
        <span className="adm-notes-count adm-num" data-over={n > MAX || undefined} aria-live="polite">
          {n}/{MAX}
        </span>
      )}
      {error && (
        <p id={`${id}-err`} className="lv-field-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

export function StaffNotes({ subjectType, subjectId, compact = false }: StaffNotesProps) {
  const { loc, lang } = useLanguage();
  const uid = useId();
  const [notes, setNotes] = useState<StaffNote[] | null>(null);
  const [available, setAvailable] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [draft, setDraft] = useState('');
  const [draftError, setDraftError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<{ id: string; text: string; error: string | null; busy: boolean } | null>(null);
  const [all, setAll] = useState(false);
  const [, tick] = useState(0);
  const seq = useRef(0);

  const load = useCallback(
    (signal?: AbortSignal) => {
      const mine = ++seq.current;
      setLoadError(false);
      const q = `?subject_type=${encodeURIComponent(subjectType)}&subject_id=${encodeURIComponent(subjectId)}`;
      api
        .get<{ notes: StaffNote[]; available?: boolean }>(`/api/admin/notes${q}`, { signal, mascot: 'silent' })
        .then((r) => {
          if (mine !== seq.current) return;
          setNotes(r.notes ?? []);
          setAvailable(r.available !== false);
        })
        .catch((e) => {
          if (isAborted(e) || mine !== seq.current) return;
          setLoadError(true);
        });
    },
    [subjectType, subjectId]
  );

  useEffect(() => {
    setNotes(null);
    setDraft('');
    setDraftError(null);
    setEditing(null);
    setAll(false);
    const ac = new AbortController();
    load(ac.signal);
    return () => ac.abort();
  }, [load]);

  // «قبل دقيقة» keeps telling the truth while the pane stays open.
  useEffect(() => {
    const t = window.setInterval(() => tick((x) => x + 1), 60_000);
    return () => window.clearInterval(t);
  }, []);

  const add = async () => {
    if (busy) return;
    const body = draft.trim();
    if (!body) return setDraftError(say(loc, W.NOTE_BODY_REQUIRED));
    if (length(body) > MAX) return setDraftError(say(loc, W.NOTE_TOO_LONG));
    setBusy(true);
    setDraftError(null);
    try {
      const r = await api.post<{ note: StaffNote }>('/api/admin/notes', { subject_type: subjectType, subject_id: subjectId, body });
      setNotes((list) => [r.note, ...(list ?? [])]);
      setDraft('');
      toast.success(say(loc, W.added));
    } catch (e) {
      if (e instanceof ApiError && e.code === 'STAFF_NOTES_NOT_READY') setAvailable(false);
      setDraftError(refusal(loc, e));
    } finally {
      setBusy(false);
    }
  };

  const saveEdit = async () => {
    if (!editing || editing.busy) return;
    const body = editing.text.trim();
    if (!body) return setEditing({ ...editing, error: say(loc, W.NOTE_BODY_REQUIRED) });
    if (length(body) > MAX) return setEditing({ ...editing, error: say(loc, W.NOTE_TOO_LONG) });
    setEditing({ ...editing, busy: true, error: null });
    try {
      const r = await api.patch<{ note: StaffNote }>(`/api/admin/notes/${encodeURIComponent(editing.id)}`, { body });
      setNotes((list) => (list ?? []).map((n) => (n.id === r.note.id ? r.note : n)));
      setEditing(null);
      toast.success(say(loc, W.saved));
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) setNotes((list) => (list ?? []).filter((n) => n.id !== editing.id));
      if (e instanceof ApiError && e.code === 'NOTE_EDIT_WINDOW_CLOSED') {
        setNotes((list) => (list ?? []).map((n) => (n.id === editing.id ? { ...n, can_edit: false } : n)));
      }
      setEditing((cur) => (cur ? { ...cur, busy: false, error: refusal(loc, e) } : cur));
    }
  };

  const remove = async (note: StaffNote) => {
    try {
      await api.delete(`/api/admin/notes/${encodeURIComponent(note.id)}`);
    } catch (e) {
      // Already gone is what the person asked for.
      if (!(e instanceof ApiError && e.status === 404)) throw e;
    }
    setNotes((list) => (list ?? []).filter((n) => n.id !== note.id));
    if (editing?.id === note.id) setEditing(null);
    toast.success(say(loc, W.deleted));
  };

  const list = notes ?? [];
  const shown = compact && !all ? list.slice(0, COMPACT_SHOWN) : list;
  const titleId = `${uid}-t`;

  return (
    <section className="adm-notes" data-compact={compact || undefined} aria-labelledby={titleId}>
      <header className="adm-notes-head">
        <h3 id={titleId} className="adm-notes-title">
          {say(loc, W.title)}
          {list.length > 0 && <span className="adm-notes-n adm-num">{list.length}</span>}
        </h3>
        <span className="adm-notes-private adm-muted adm-small">
          <Lock size={12} aria-hidden="true" />
          {say(loc, W.private)}
        </span>
      </header>

      {available ? (
        <div className="adm-notes-compose">
          <NoteBox
            id={`${uid}-new`}
            value={draft}
            onChange={(v) => {
              setDraft(v);
              if (draftError) setDraftError(null);
            }}
            onSave={add}
            rows={compact ? 2 : 3}
            label={say(loc, W.label)}
            placeholder={say(loc, W.placeholder)}
            error={draftError}
          />
          <div className="adm-notes-bar">
            <span className="adm-muted adm-small adm-notes-kbd">
              <Kbd>{/Mac|iPhone|iPad/.test(typeof navigator === 'undefined' ? '' : navigator.platform) ? '⌘' : 'Ctrl'}+Enter</Kbd> {say(loc, W.saveHint)}
            </span>
            <Button size="sm" onClick={add} loading={busy} loadingLabel={say(loc, W.adding)} disabled={!draft.trim()}>
              {say(loc, W.add)}
            </Button>
          </div>
        </div>
      ) : (
        <p className="adm-notes-msg adm-muted adm-small">{say(loc, W.notReady)}</p>
      )}

      {notes === null && !loadError && (
        <p className="adm-notes-msg adm-muted adm-small" role="status">
          {say(loc, W.loading)}
        </p>
      )}
      {loadError && (
        <div className="adm-notes-msg adm-row" data-wrap role="alert">
          <span className="adm-grow">{say(loc, W.loadFail)}</span>
          <Button size="sm" variant="ghost" onClick={() => load()}>
            {say(loc, W.retry)}
          </Button>
        </div>
      )}
      {notes !== null && list.length === 0 && available && (
        <EmptyState title={say(loc, W.emptyT)} description={say(loc, W.emptyD)} className="adm-notes-empty" />
      )}

      {shown.length > 0 && (
        <ol className="adm-notes-list">
          {shown.map((n) => {
            const name = n.author_name || say(loc, W.unknown);
            const isEditing = editing?.id === n.id;
            return (
              <li key={n.id} className="adm-notes-item" data-mine={n.mine || undefined}>
                <Avatar name={name} size={compact ? 24 : 28} />
                <div className="adm-notes-main">
                  <div className="adm-notes-meta">
                    <span className="adm-notes-author adm-trunc">{name}</span>
                    {n.mine && <span className="adm-muted adm-small">({say(loc, W.you)})</span>}
                    <span className="adm-muted adm-small">·</span>
                    <time className="adm-muted adm-small" dateTime={n.created_at} title={fullDate(n.created_at, lang)}>
                      {noteAgo(n.created_at, lang)}
                    </time>
                    {n.edited_at && (
                      <span className="adm-muted adm-small" title={fullDate(n.edited_at, lang)}>
                        · {say(loc, W.edited)}
                      </span>
                    )}
                  </div>
                  {isEditing && editing ? (
                    <div className="adm-notes-compose">
                      <NoteBox
                        id={`${uid}-e-${n.id}`}
                        value={editing.text}
                        onChange={(v) => setEditing({ ...editing, text: v, error: null })}
                        onSave={saveEdit}
                        onCancel={() => setEditing(null)}
                        rows={3}
                        label={say(loc, W.editLabel)}
                        error={editing.error}
                        autoFocus
                      />
                      <div className="adm-notes-bar">
                        <Button size="sm" variant="ghost" onClick={() => setEditing(null)} disabled={editing.busy}>
                          {say(loc, W.cancel)}
                        </Button>
                        <Button size="sm" onClick={saveEdit} loading={editing.busy} disabled={!editing.text.trim()}>
                          {say(loc, W.save)}
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <p className="adm-notes-body" dir="auto">
                      {n.body}
                    </p>
                  )}
                  {!isEditing && (n.can_edit || n.can_delete) && (
                    <div className="adm-notes-acts">
                      {n.can_edit && (
                        <Button size="sm" variant="ghost" onClick={() => setEditing({ id: n.id, text: n.body, error: null, busy: false })}>
                          {say(loc, W.edit)}
                        </Button>
                      )}
                      {n.can_delete && (
                        <ConfirmAction
                          title={say(loc, W.delQ)}
                          consequence={say(loc, W.delWhy)}
                          confirmLabel={say(loc, W.del)}
                          cancelLabel={say(loc, W.cancel)}
                          destructive
                          errorText={(e) => refusal(loc, e)}
                          onConfirm={() => remove(n)}
                        >
                          {(open) => (
                            <Button size="sm" variant="ghost" className="adm-notes-del" onClick={open}>
                              {say(loc, W.del)}
                            </Button>
                          )}
                        </ConfirmAction>
                      )}
                    </div>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      )}
      {compact && list.length > COMPACT_SHOWN && (
        <Button size="sm" variant="ghost" className="adm-notes-more" onClick={() => setAll((x) => !x)} aria-expanded={all}>
          {all ? say(loc, W.showLess) : `${say(loc, W.showAll)} (${list.length})`}
        </Button>
      )}
    </section>
  );
}

export default StaffNotes;
