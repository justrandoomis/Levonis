/**
 * «عمولات الموظفين» — the Employee Commissions page of Service Funds (stage 2, owner spec §7; DECISIONS row 373):
 *   - the approvals queue: completed tasks waiting for the owner, selected and approved (or rejected) in bulk;
 *   - every employee: earned, payable now, pending, paid, reversed, debt, completed tasks; a manual payout (method,
 *     reference, partial allowed, never above what is payable) and his statement as Excel or PDF;
 *   - the commission rows, filtered by employee and status, each opening its order.
 * Every figure is the server's (GET /api/admin/service-funds/commissions*); nothing is ever paid automatically.
 */
import { useState, type ReactNode } from 'react';
import { api, ApiError } from '../../lib/api';
import { useLanguage } from '../../LanguageContext';
import { Button, Empty, Field, Money, Status, Surface } from './ui';
import { cm, serviceWord, statusTone, statusWord, type CmKey } from '../../lib/commissionStrings';
import { useRead, FUNDS_API } from './ServiceFunds';

interface Summary { staff_id: string; name: string; earned_iqd: number; paid_iqd: number; payable_iqd: number; pending_iqd: number; reversed_iqd: number; debt_iqd: number; completed_tasks: number }
interface CRow { id: string; order_id: string; staff_name: string; service_key: string; share_kind: string; share_value: number; amount_iqd: number; accrued_iqd: number | null; paid_iqd: number; status: string; product: string | null }
interface Data { installed: boolean; rows: CRow[]; total: number; summaries: Summary[]; staff: Array<{ id: string; name: string }>; methods: string[] }
interface Approval { id: string; order_id: string; kind: string; product: string | null; done_at: string; last_decision: string | null; commissions: Array<{ staff_name: string; share_kind: string; share_value: number; amount_iqd: number }> }
const errorText = (e: unknown) => (e instanceof ApiError || e instanceof Error ? e.message : String(e));
const STATUSES = ['pending', 'estimated', 'pending_completion', 'pending_payment', 'pending_approval', 'payable', 'partially_paid', 'paid', 'reversed'];

export default function ServiceCommissions({ revision, openOrder, loading }: { revision: number; openOrder: (id: string) => void; loading: ReactNode }) {
  const { loc } = useLanguage();
  const [own, setOwn] = useState(0);
  const [staff, setStaff] = useState('');
  const [status, setStatus] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const list = useRead<Data>(`${FUNDS_API}/commissions?${staff ? `staff=${encodeURIComponent(staff)}&` : ''}${status ? `status=${status}` : ''}`, revision + own);
  const queue = useRead<{ installed: boolean; tasks: Approval[] }>(`${FUNDS_API}/commissions/approvals`, revision + own);
  const changed = (text: string) => { setMessage(text); setOwn((v) => v + 1); };
  if (list.error) return <div className="fw-error" role="alert">{list.error}</div>;
  if (!list.data) return <>{loading}</>;
  const d = list.data;
  if (!d.installed) return <Surface><Empty title={loc('تحديث العمولات لم يُطبَّق بعد.', 'The commissions update is not applied yet.', 'نوێکردنەوەی کۆمیسیۆنەکان هێشتا جێبەجێ نەکراوە.')} /></Surface>;
  return <div className="fw-body" data-funds-commissions>
    {message && <div className="fw-success" role="status">{message}</div>}
    <Surface title={cm(loc, 'approvals')} subtitle={cm(loc, 'pageHint')}>
      <Approvals tasks={queue.data?.tasks ?? []} openOrder={openOrder} onDone={changed} />
    </Surface>
    <Surface title={cm(loc, 'employees')}>
      {!d.summaries.length ? <Empty title={cm(loc, 'none')} /> : <div className="fw-grid">{d.summaries.map((s) => <Employee key={s.staff_id} s={s} methods={d.methods} onPaid={changed} />)}</div>}
    </Surface>
    <Surface title={cm(loc, 'history')}>
      <div className="fw-toolbar" style={{ flexWrap: 'wrap' }}>
        <select className="fw-select" style={{ maxWidth: 220 }} aria-label={cm(loc, 'colEmployee')} value={staff} onChange={(e) => setStaff(e.target.value)}>
          <option value="">{cm(loc, 'allEmployees')}</option>{d.staff.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <select className="fw-select" style={{ maxWidth: 220 }} aria-label={cm(loc, 'colStatus')} value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">{cm(loc, 'allStatuses')}</option>{STATUSES.map((k) => <option key={k} value={k}>{k === 'pending' ? cm(loc, 'pending') : statusWord(loc, k)}</option>)}
        </select>
      </div>
      {!d.rows.length ? <Empty title={cm(loc, 'none')} /> : <div className="fw-table-wrap"><table className="fw-table fw-report">
        <thead><tr><th className="fw-start">{cm(loc, 'colOrder')}</th><th className="fw-start">{cm(loc, 'colEmployee')}</th><th className="fw-start">{cm(loc, 'colService')}</th><th>{cm(loc, 'colShare')}</th><th>{cm(loc, 'colAmount')}</th><th>{cm(loc, 'paid')}</th><th className="fw-start">{cm(loc, 'colStatus')}</th></tr></thead>
        <tbody>{d.rows.map((r) => <tr key={r.id}>
          <td className="fw-start"><button type="button" className="fw-link" dir="ltr" onClick={() => openOrder(r.order_id)}>{r.order_id}</button>{r.product && <small className="fw-muted" style={{ display: 'block' }}>{r.product}</small>}</td>
          <td className="fw-start">{r.staff_name}</td><td className="fw-start">{serviceWord(loc, r.service_key)}</td>
          <td>{r.share_kind === 'fixed' ? <Money value={r.share_value} /> : `${r.share_value}%`}</td>
          <td><Money value={r.accrued_iqd ?? r.amount_iqd} /></td><td><Money value={r.paid_iqd} /></td>
          <td className="fw-start"><Status tone={statusTone(r.status)}>{statusWord(loc, r.status)}</Status></td>
        </tr>)}</tbody>
      </table></div>}
    </Surface>
  </div>;
}

function Approvals({ tasks, openOrder, onDone }: { tasks: Approval[]; openOrder: (id: string) => void; onDone: (text: string) => void }) {
  const { loc } = useLanguage();
  const [picked, setPicked] = useState<string[]>([]);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!tasks.length) return <Empty title={cm(loc, 'noApprovals')} />;
  const decide = async (decision: 'approved' | 'rejected') => {
    setBusy(true); setError(null);
    try {
      const r = await api.post<{ results: Array<{ ok: boolean; code?: string }> }>(`${FUNDS_API}/commissions/approve`, { task_ids: picked, decision, note });
      const refused = r.results.filter((x) => !x.ok);
      setPicked([]); setNote('');
      onDone(`${cm(loc, 'done')}: ${r.results.length - refused.length}${refused.length ? ` · ${refused.map((x) => x.code === 'NO_ASSIGNEE' ? cm(loc, 'needsAssignee') : x.code).join('، ')}` : ''}`);
    } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  };
  return <>
    <div className="fw-table-wrap"><table className="fw-table fw-report" data-commission-approvals>
      <thead><tr><th aria-label={cm(loc, 'approveSel')}><input type="checkbox" checked={picked.length === tasks.length} onChange={(e) => setPicked(e.target.checked ? tasks.map((t) => t.id) : [])} /></th>
        <th className="fw-start">{cm(loc, 'colOrder')}</th><th className="fw-start">{cm(loc, 'colService')}</th><th className="fw-start">{cm(loc, 'colEmployee')}</th><th>{cm(loc, 'colAmount')}</th></tr></thead>
      <tbody>{tasks.map((t) => <tr key={t.id}>
        <td><input type="checkbox" aria-label={t.order_id} checked={picked.includes(t.id)} onChange={(e) => setPicked((v) => e.target.checked ? [...v, t.id] : v.filter((x) => x !== t.id))} /></td>
        <td className="fw-start"><button type="button" className="fw-link" dir="ltr" onClick={() => openOrder(t.order_id)}>{t.order_id}</button>{t.product && <small className="fw-muted" style={{ display: 'block' }}>{t.product}</small>}</td>
        <td className="fw-start">{serviceWord(loc, t.kind)}{t.last_decision === 'rejected' && <> <Status tone="danger">{cm(loc, 'rejectedBy')}</Status></>}</td>
        <td className="fw-start">{t.commissions.length ? t.commissions.map((c) => `${c.staff_name} (${c.share_kind === 'fixed' ? c.share_value.toLocaleString('en-US') : `${c.share_value}%`})`).join('، ') : <Status tone="warning">{cm(loc, 'needsAssignee')}</Status>}</td>
        <td><Money value={t.commissions.reduce((s, c) => s + c.amount_iqd, 0)} /></td>
      </tr>)}</tbody>
    </table></div>
    <div className="fw-toolbar" style={{ flexWrap: 'wrap', marginTop: 12 }}>
      <input className="fw-input" maxLength={500} placeholder={cm(loc, 'rejectNote')} aria-label={cm(loc, 'rejectNote')} value={note} onChange={(e) => setNote(e.target.value)} />
      <Button variant="primary" busy={busy} disabled={!picked.length} onClick={() => void decide('approved')} data-commission-approve>{cm(loc, 'approveSel')}</Button>
      <Button variant="secondary" busy={busy} disabled={!picked.length || note.trim().length < 3} onClick={() => void decide('rejected')}>{cm(loc, 'rejectSel')}</Button>
    </div>
    {error && <div className="fw-error" role="alert">{error}</div>}
  </>;
}

const opId = () => `scpay_${Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('')}`.slice(0, 40);
function Employee({ s, methods, onPaid }: { s: Summary; methods: string[]; onPaid: (text: string) => void }) {
  const { loc, lang } = useLanguage();
  const [paying, setPaying] = useState(false);
  const [amount, setAmount] = useState(String(s.payable_iqd));
  const [method, setMethod] = useState('cash');
  const [reference, setReference] = useState('');
  const [operation, setOperation] = useState(opId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const q = `staff=${encodeURIComponent(s.staff_id)}&lang=${lang}`;
  const pay = async () => {
    setBusy(true); setError(null);
    try {
      await api.post(`${FUNDS_API}/commissions/payouts`, { operation_id: operation, staff_id: s.staff_id, amount_iqd: Number(amount), method, reference });
      setPaying(false); setOperation(opId()); onPaid(`${cm(loc, 'done')} — ${s.name}`);
    } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  };
  const row = (k: CmKey, v: number) => <div className="fw-metric"><span>{cm(loc, k)}</span><Money value={v} /></div>;
  return <Surface title={s.name} subtitle={cm(loc, 'tasksDone', { n: s.completed_tasks })} action={<Button variant="secondary" disabled={s.payable_iqd <= 0} onClick={() => setPaying((v) => !v)}>{cm(loc, 'pay')}</Button>}>
    <div className="fw-kpis">{row('payable', s.payable_iqd)}{row('earned', s.earned_iqd)}{row('pending', s.pending_iqd)}{row('paid', s.paid_iqd)}{s.reversed_iqd > 0 && row('reversed', s.reversed_iqd)}{s.debt_iqd > 0 && row('debt', s.debt_iqd)}</div>
    <p className="fw-note"><a className="fw-link" href={`${FUNDS_API}/commissions/statement.xlsx?${q}`}>{cm(loc, 'statementXlsx')}</a> · <a className="fw-link" href={`${FUNDS_API}/commissions/statement/print?${q}`} target="_blank" rel="noopener noreferrer">{cm(loc, 'statementPrint')}</a></p>
    {paying && <div className="fw-inline-editor" data-commission-payout>
      <p className="fw-note">{cm(loc, 'payTitle', { name: s.name })}</p>
      <Field label={cm(loc, 'amount')}><input className="fw-input" type="number" inputMode="numeric" min={1} max={s.payable_iqd} dir="ltr" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
      <Field label={cm(loc, 'method')}><select className="fw-select" value={method} onChange={(e) => setMethod(e.target.value)}>{methods.map((m) => <option key={m} value={m}>{cm(loc, `m_${m}` as CmKey)}</option>)}</select></Field>
      <Field label={cm(loc, 'reference')}><input className="fw-input" dir="ltr" maxLength={120} value={reference} onChange={(e) => setReference(e.target.value)} /></Field>
      {error && <div className="fw-error" role="alert">{error}</div>}
      <div className="fw-inline-editor-actions"><Button variant="ghost" onClick={() => setPaying(false)}>{cm(loc, 'cancel')}</Button>
        <Button variant="primary" busy={busy} disabled={!(Number(amount) > 0 && Number(amount) <= s.payable_iqd) || (method !== 'cash' && reference.trim().length < 2)} onClick={() => void pay()}>{cm(loc, 'pay')}</Button></div>
    </div>}
  </Surface>;
}
