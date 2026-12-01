/**
 * THE WORK OF ONE SERVICE TASK in the admin order window (service funds stage 2, owner spec §6–§7, §13; DECISIONS row
 * 373; worker/lib/serviceTasks.ts): who does it (claim, assign with shares), its work status (start), the pre-shipping
 * inspection report with its evidence (uploaded through the private claims door), a failed inspection's hold and the
 * owner's release, the owner's review. Money never shows here — commissions live on the owner's Employee Commissions
 * page and in each employee's own «أرباحي».
 */
import { useState } from 'react';
import { Camera, Play, UserPlus, Users, X } from 'lucide-react';
import { useLanguage } from '../../LanguageContext';
import { api, ApiError, uploadTimeoutMs, type AdminServiceTask, type AdminTaskWork } from '../../lib/api';
import { apiRefusal } from '../../lib/refusalStrings';
import { cm, itemWord, workWord } from '../../lib/commissionStrings';
import { inspectionChecklistFor } from '../../../packages/contracts/src/inspectionChecklist';
import { formatDateTime } from '../orders/format';

export interface TaskStaff { id: string; name: string; me: boolean }
const BASE = '/api/admin/order-service-tasks';
type FileKind = 'printer_photo' | 'test_print' | 'video' | 'defect';

export default function ServiceTaskWork({ task, staff, reviewer, open, onChanged }: {
  task: AdminServiceTask & { work: AdminTaskWork };
  staff: TaskStaff[];
  reviewer: boolean;
  open: boolean;
  onChanged: (tasks: AdminServiceTask[]) => void;
}) {
  const { loc, lang } = useLanguage();
  const w = task.work;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<'none' | 'assign' | 'inspect' | 'override'>('none');
  const me = staff.find((s) => s.me) ?? null;
  const mine = !!me && w.assignees.some((a) => a.staff_id === me.id);
  const isOpen = open && task.status === 'open';
  const lg = lang === 'en' || lang === 'ckb' ? lang : 'ar';
  const call = async (path: string, body: unknown = {}) => {
    setBusy(true); setError(null);
    try {
      const data = await api.post<{ tasks: AdminServiceTask[] }>(`${BASE}/${encodeURIComponent(task.id)}/${path}`, body);
      setMode('none');
      onChanged(data.tasks);
      return true;
    } catch (e) {
      setError(e instanceof ApiError ? apiRefusal(e, lg, cm(loc, 'cancel')) : loc('تعذّر الحفظ — أعد المحاولة.', 'Could not save — try again.', 'پاشەکەوت نەکرا — دووبارە هەوڵ بدەرەوە.'));
      return false;
    } finally { setBusy(false); }
  };
  const share = (a: AdminTaskWork['assignees'][number]) => (a.share_kind === 'fixed' ? `${a.share_value.toLocaleString('en-US')} ${loc('د.ع', 'IQD', 'د.ع')}` : `${a.share_value}%`);
  const lastReport = w.reports[w.reports.length - 1] ?? null;
  return (
    <div className="mt-2 ps-6 space-y-2" data-service-task-work={w.work_status}>
      <p className="flex flex-wrap items-center gap-1.5 text-[12px] text-text-secondary">
        <Users className="w-3.5 h-3.5" aria-hidden="true" />
        <span className="font-bold text-text-primary">{workWord(loc, w.work_status)}</span>
        <span aria-hidden="true">·</span>
        {w.assignees.length
          ? <span>{w.assignees.map((a) => `${a.name || a.staff_id} (${share(a)})`).join('، ')}</span>
          : <span>{cm(loc, 'nobody')}</span>}
      </p>
      {w.review && (
        <p className={`text-[12px] font-bold ${w.review.decision === 'approved' ? 'text-success' : 'text-danger'}`} data-service-task-review={w.review.decision}>
          {w.review.decision === 'approved' ? cm(loc, 'approvedBy') : cm(loc, 'rejectedBy')}{w.review.note ? ` — ${w.review.note}` : ''}
        </p>
      )}
      {w.work_status === 'failed' && <p role="status" className="rounded-md bg-surface-selected px-2 py-1.5 text-[12px] font-bold text-danger">{cm(loc, 'failedHold')}</p>}
      {w.work_status === 'overridden' && w.override_reason && <p className="text-[12px] text-text-secondary">{workWord(loc, 'overridden')} — {w.override_reason}</p>}
      {lastReport && (
        <details className="text-[12px]" data-service-task-reports={w.reports.length}>
          <summary className="cursor-pointer font-bold text-text-secondary">
            {cm(loc, 'inspect')} · {cm(loc, 'attempt', { n: lastReport.attempt })} · {lastReport.result === 'pass' ? cm(loc, 'pass') : cm(loc, 'fail')}
          </summary>
          {w.reports.slice().reverse().map((r) => (
            <div key={r.id} className="mt-1 rounded-md border border-border-subtle p-2">
              <p className="font-bold">{cm(loc, 'attempt', { n: r.attempt })} — {r.result === 'pass' ? cm(loc, 'pass') : cm(loc, 'fail')} · {formatDateTime(r.created_at, lang)}</p>
              {r.serial && <p>{cm(loc, 'serial')}: <bdi dir="ltr">{r.serial}</bdi>{r.serial_check === 'match' ? ` — ${cm(loc, 'serialMatch')}` : r.serial_check === 'unknown' ? ` — ${cm(loc, 'serialUnknown')}` : ''}</p>}
              {r.checklist.filter((c) => c.result === 'fail').length > 0 && <p className="text-danger">{r.checklist.filter((c) => c.result === 'fail').map((c) => itemWord(loc, c.key)).join('، ')}</p>}
              {r.defects && <p className="whitespace-pre-wrap break-words">{cm(loc, 'defects')}: {r.defects}</p>}
              {r.notes && <p className="whitespace-pre-wrap break-words">{cm(loc, 'notes')}: {r.notes}</p>}
              {r.files.length > 0 && <div className="mt-1 flex flex-wrap gap-1.5">{r.files.map((f) => <a key={f.url} href={f.url} target="_blank" rel="noopener noreferrer" className="underline">{fileWord(loc, f.kind)}</a>)}</div>}
            </div>
          ))}
        </details>
      )}
      {isOpen && mode === 'none' && (
        <div className="flex flex-wrap gap-2">
          {!w.assignees.length && me && <button type="button" className="lv-button lv-button-secondary" disabled={busy} onClick={() => void call('claim')} data-service-task-claim><UserPlus className="w-4 h-4" aria-hidden="true" />{cm(loc, 'claim')}</button>}
          {(mine || reviewer) && w.work_status !== 'in_progress' && w.work_status !== 'failed' && w.assignees.length > 0 && <button type="button" className="lv-button lv-button-secondary" disabled={busy} onClick={() => void call('start')} data-service-task-start><Play className="w-4 h-4" aria-hidden="true" />{cm(loc, 'start')}</button>}
          {staff.length > 0 && <button type="button" className="lv-button lv-button-secondary" disabled={busy} onClick={() => setMode('assign')} data-service-task-assign><Users className="w-4 h-4" aria-hidden="true" />{cm(loc, 'assign')}</button>}
          {task.kind === 'inspection' && (mine || reviewer || !w.assignees.length) && <button type="button" className="lv-button lv-button-primary" disabled={busy} onClick={() => setMode('inspect')} data-service-task-inspect><Camera className="w-4 h-4" aria-hidden="true" />{cm(loc, 'inspect')}</button>}
          {task.kind === 'inspection' && w.work_status === 'failed' && reviewer && <button type="button" className="lv-button lv-button-secondary" disabled={busy} onClick={() => setMode('override')} data-service-task-override>{cm(loc, 'override')}</button>}
        </div>
      )}
      {/* A done task's people can still change until its completion is approved. */}
      {open && task.status === 'done' && mode === 'none' && w.review?.decision !== 'approved' && reviewer && staff.length > 0 && (
        <button type="button" className="lv-button lv-button-secondary" disabled={busy} onClick={() => setMode('assign')}><Users className="w-4 h-4" aria-hidden="true" />{cm(loc, 'assign')}</button>
      )}
      {mode === 'assign' && <AssignEditor task={task} staff={staff} reviewer={reviewer} busy={busy} onCancel={() => setMode('none')} onSave={(assignees) => void call('assign', { assignees })} />}
      {mode === 'inspect' && <InspectionForm multi={w.multi_material} busy={busy} setBusy={setBusy} setError={setError} onCancel={() => setMode('none')} onSubmit={(body) => call('inspection', body)} />}
      {mode === 'override' && <OverrideForm busy={busy} onCancel={() => setMode('none')} onSubmit={(reason) => void call('override', { reason })} />}
      {error && <p role="alert" className="text-[12px] font-bold text-danger">{error}</p>}
    </div>
  );
}

function fileWord(loc: (a: string, e: string, c?: string) => string, kind: string) {
  return kind === 'test_print' ? cm(loc, 'photoTest') : kind === 'video' ? cm(loc, 'video') : kind === 'defect' ? cm(loc, 'photosDefect') : cm(loc, 'photosPrinter');
}

function AssignEditor({ task, staff, reviewer, busy, onCancel, onSave }: {
  task: AdminServiceTask & { work: AdminTaskWork }; staff: TaskStaff[]; reviewer: boolean; busy: boolean; onCancel: () => void;
  onSave: (a: Array<{ staff_id: string; share_kind: 'pct' | 'fixed'; share_value: number }>) => void;
}) {
  const { loc } = useLanguage();
  const [rows, setRows] = useState(() => task.work.assignees.map((a) => ({ staff_id: a.staff_id, share_kind: (a.share_kind === 'fixed' ? 'fixed' : 'pct') as 'pct' | 'fixed', share_value: String(a.share_value) })));
  // Nobody sets his own share (§13): an employee assigns others; he takes a task by claiming it.
  const choosable = staff.filter((s) => reviewer || !s.me);
  const pctSum = rows.filter((r) => r.share_kind === 'pct').reduce((t, r) => t + (Number(r.share_value) || 0), 0);
  const valid = rows.every((r) => r.staff_id && Number.isInteger(Number(r.share_value)) && Number(r.share_value) >= 0) && pctSum <= 100 && new Set(rows.map((r) => r.staff_id)).size === rows.length;
  const set = (i: number, patch: Partial<(typeof rows)[number]>) => setRows((v) => v.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <div className="rounded-md border border-border-subtle p-2 space-y-2" data-service-task-assign-editor>
      <p className="text-[12px] font-bold">{cm(loc, 'assignTitle')}</p>
      <p className="text-[11.5px] text-text-secondary">{cm(loc, 'assignHint')}</p>
      {rows.map((r, i) => (
        <div key={i} className="flex flex-wrap items-center gap-1.5">
          <select className="lv-input h-11 min-w-0 flex-1 px-2 text-[13px]" aria-label={cm(loc, 'colEmployee')} value={r.staff_id} onChange={(e) => set(i, { staff_id: e.target.value })}>
            <option value="">—</option>
            {choosable.map((s) => <option key={s.id} value={s.id}>{s.name}{s.me ? ` ${cm(loc, 'me')}` : ''}</option>)}
          </select>
          <select className="lv-input h-11 px-2 text-[13px]" aria-label={cm(loc, 'colShare')} value={r.share_kind} onChange={(e) => set(i, { share_kind: e.target.value === 'fixed' ? 'fixed' : 'pct' })}>
            <option value="pct">{cm(loc, 'pct')}</option><option value="fixed">{cm(loc, 'fixed')}</option>
          </select>
          <input className="lv-input h-11 w-24 px-2 text-[13px]" type="number" inputMode="numeric" min={0} max={r.share_kind === 'pct' ? 100 : undefined} dir="ltr" aria-label={cm(loc, 'amount')} value={r.share_value} onChange={(e) => set(i, { share_value: e.target.value })} />
          <button type="button" className="lv-button lv-button-ghost" aria-label={cm(loc, 'remove')} onClick={() => setRows((v) => v.filter((_, j) => j !== i))}><X className="w-4 h-4" aria-hidden="true" /></button>
        </div>
      ))}
      <button type="button" className="lv-button lv-button-ghost" onClick={() => setRows((v) => [...v, { staff_id: '', share_kind: 'pct', share_value: String(Math.max(0, 100 - pctSum)) }])}><UserPlus className="w-4 h-4" aria-hidden="true" />{cm(loc, 'addPerson')}</button>
      <div className="flex gap-2">
        <button type="button" className="lv-button lv-button-primary" disabled={busy || !valid} onClick={() => onSave(rows.map((r) => ({ staff_id: r.staff_id, share_kind: r.share_kind, share_value: Number(r.share_value) })))}>{cm(loc, 'save')}</button>
        <button type="button" className="lv-button lv-button-ghost" onClick={onCancel}>{cm(loc, 'cancel')}</button>
      </div>
    </div>
  );
}

function OverrideForm({ busy, onCancel, onSubmit }: { busy: boolean; onCancel: () => void; onSubmit: (reason: string) => void }) {
  const { loc } = useLanguage();
  const [reason, setReason] = useState('');
  return (
    <div className="rounded-md border border-border-subtle p-2 space-y-2">
      <label className="block text-[12px] font-bold">{cm(loc, 'overrideReason')}
        <textarea className="lv-input mt-1 w-full p-2 text-[13px]" rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
      </label>
      <div className="flex gap-2">
        <button type="button" className="lv-button lv-button-primary" disabled={busy || reason.trim().length < 3} onClick={() => onSubmit(reason.trim())}>{cm(loc, 'override')}</button>
        <button type="button" className="lv-button lv-button-ghost" onClick={onCancel}>{cm(loc, 'cancel')}</button>
      </div>
    </div>
  );
}

function InspectionForm({ multi, busy, setBusy, setError, onCancel, onSubmit }: {
  multi: boolean; busy: boolean; setBusy: (b: boolean) => void; setError: (e: string | null) => void; onCancel: () => void;
  onSubmit: (body: unknown) => Promise<boolean>;
}) {
  const { loc, lang } = useLanguage();
  const items = inspectionChecklistFor(multi);
  const [answers, setAnswers] = useState<Record<string, 'pass' | 'fail'>>({});
  const [serial, setSerial] = useState('');
  const [notes, setNotes] = useState('');
  const [defects, setDefects] = useState('');
  const [included, setIncluded] = useState(false);
  const [files, setFiles] = useState<Array<{ kind: FileKind; key: string; name: string }>>([]);
  const [uploading, setUploading] = useState<FileKind | null>(null);
  const failed = items.some((k) => answers[k] === 'fail');
  const answered = items.every((k) => answers[k]);
  const has = (k: FileKind) => files.some((f) => f.kind === k);
  const ready = answered && (failed ? defects.trim().length >= 3 && (has('defect') || has('printer_photo')) : has('printer_photo') && has('test_print') && serial.trim() && included);
  const lg = lang === 'en' || lang === 'ckb' ? lang : 'ar';
  const upload = async (kind: FileKind, list: FileList | null) => {
    if (!list?.length) return;
    setUploading(kind); setBusy(true); setError(null);
    try {
      for (const file of Array.from(list).slice(0, 6)) {
        const form = new FormData();
        form.append('file', file);
        const up = await api.post<{ key: string }>('/api/devices/claims/upload', form, { timeoutMs: uploadTimeoutMs(file.size) });
        setFiles((v) => [...v, { kind, key: up.key, name: file.name }]);
      }
    } catch (e) {
      setError(e instanceof ApiError ? apiRefusal(e, lg, loc('تعذّر رفع الملف.', 'The file could not be uploaded.', 'فایلەکە بار نەکرا.')) : loc('تعذّر رفع الملف.', 'The file could not be uploaded.', 'فایلەکە بار نەکرا.'));
    } finally { setUploading(null); setBusy(false); }
  };
  const picker = (kind: FileKind, label: string, accept: string, multiple = true) => (
    <label className="lv-button lv-button-secondary cursor-pointer" data-inspection-upload={kind}>
      <Camera className="w-4 h-4" aria-hidden="true" />
      {uploading === kind ? cm(loc, 'uploading') : `${label}${files.filter((f) => f.kind === kind).length ? ` (${files.filter((f) => f.kind === kind).length})` : ''}`}
      <input type="file" className="sr-only" accept={accept} multiple={multiple} disabled={busy} onChange={(e) => { void upload(kind, e.target.files); e.target.value = ''; }} />
    </label>
  );
  return (
    <div className="rounded-md border border-border-subtle p-2 space-y-2" data-inspection-form>
      <p className="text-[12px] font-bold">{cm(loc, 'inspect')}</p>
      <p className="text-[11.5px] text-text-secondary">{cm(loc, 'inspectHint')}</p>
      <ul className="space-y-1">
        {items.map((k) => (
          <li key={k} className="flex flex-wrap items-center justify-between gap-2 text-[12.5px]">
            <span>{itemWord(loc, k)}</span>
            <span className="flex gap-1" role="radiogroup" aria-label={itemWord(loc, k)}>
              {(['pass', 'fail'] as const).map((v) => (
                <button key={v} type="button" role="radio" aria-checked={answers[k] === v} className={`lv-button ${answers[k] === v ? (v === 'pass' ? 'lv-button-primary' : 'lv-button-danger') : 'lv-button-ghost'}`}
                  onClick={() => setAnswers((a) => ({ ...a, [k]: v }))}>{cm(loc, v)}</button>
              ))}
            </span>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        {picker('printer_photo', cm(loc, 'photosPrinter'), 'image/*')}
        {picker('test_print', cm(loc, 'photoTest'), 'image/*')}
        {picker('video', cm(loc, 'video'), 'video/mp4,video/*', false)}
        {failed && picker('defect', cm(loc, 'photosDefect'), 'image/*')}
      </div>
      <input className="lv-input h-11 w-full px-2 text-[13px]" dir="ltr" maxLength={80} placeholder={cm(loc, 'serial')} aria-label={cm(loc, 'serial')} value={serial} onChange={(e) => setSerial(e.target.value)} />
      <textarea className="lv-input w-full p-2 text-[13px]" rows={2} maxLength={2000} placeholder={cm(loc, 'notes')} aria-label={cm(loc, 'notes')} value={notes} onChange={(e) => setNotes(e.target.value)} />
      {failed && <textarea className="lv-input w-full p-2 text-[13px]" rows={2} maxLength={2000} placeholder={cm(loc, 'defects')} aria-label={cm(loc, 'defects')} value={defects} onChange={(e) => setDefects(e.target.value)} />}
      {!failed && <label className="flex items-center gap-2 text-[12.5px]"><input type="checkbox" checked={included} onChange={(e) => setIncluded(e.target.checked)} />{cm(loc, 'testObject')}</label>}
      <div className="flex gap-2">
        <button type="button" className="lv-button lv-button-primary" disabled={busy || !ready} data-inspection-submit
          onClick={() => void onSubmit({ checklist: items.map((k) => ({ key: k, result: answers[k] })), serial: serial.trim(), notes: notes.trim(), defects: defects.trim(), test_object_included: !failed && included, files: files.map((f) => ({ kind: f.kind, key: f.key })) })}>
          {cm(loc, 'submitPass')}
        </button>
        <button type="button" className="lv-button lv-button-ghost" onClick={onCancel}>{cm(loc, 'cancel')}</button>
      </div>
    </div>
  );
}
