import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { useLanguage } from '../../LanguageContext';
import { Button, Field, Money, Status } from './ui';
import { cds, type CdsKey } from './correctionsStrings';

/**
 * «اقترح تصحيحًا» (money-fix stage F5; DECISIONS row 402; POST /api/admin/finance-corrections, worker/lib/correctionsDesk.ts).
 *
 * The form a financial admin (and the owner) uses to propose one correction of the books, and the proposer's own rows
 * with their decisions. Nothing posts here: the journal pair posts only when the owner approves in «بانتظار موافقتك».
 * The server refuses an assistant (FINANCIAL_SCOPE_REQUIRED) and a closed month (MONTH_CLOSED); its message is shown.
 */
export const CORRECTIONS_API = '/api/admin/finance-corrections';
export interface CorrectionRow {
  id: string; kind: string; finding: string; order_id: string | null; person_id: string | null; amount_iqd: number;
  debit_account: string; credit_account: string; effective_month: string; reason: string; proposed_by: string; proposed_at: string;
  state: 'proposed' | 'approved' | 'declined'; decided_at: string | null; decision_note: string; proposer_name?: string | null;
}
interface Account { code: string; name: string; kind: string }

export const stateKey = (s: CorrectionRow['state']): CdsKey => (s === 'approved' ? 'stateApproved' : s === 'declined' ? 'stateDeclined' : 'stateProposed');
export const kindKey = (k: string): CdsKey => (`kind_${k}` as CdsKey);

export default function CorrectionProposalForm({ onProposed, showMine = true }: { onProposed?: () => void; showMine?: boolean }) {
  const { loc } = useLanguage();
  const thisMonth = new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 7);
  const [kinds, setKinds] = useState<string[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [mine, setMine] = useState<CorrectionRow[]>([]);
  const [form, setForm] = useState({ kind: 'other', finding: '', order_id: '', person_id: '', amount_iqd: '', debit_account: '', credit_account: '', effective_month: thisMonth, reason: '' });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const readMine = () => { if (showMine) api.get<{ corrections: CorrectionRow[] }>(`${CORRECTIONS_API}/mine`).then((r) => setMine(r.corrections)).catch(() => undefined); };
  useEffect(() => {
    api.get<{ kinds: string[]; accounts: Account[] }>(`${CORRECTIONS_API}/options`).then((r) => { setKinds(r.kinds); setAccounts(r.accounts); }).catch(() => undefined);
    readMine();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      await api.post(CORRECTIONS_API, { ...form, amount_iqd: Number(form.amount_iqd) });
      setMessage({ ok: true, text: cds(loc, 'sent') });
      setForm((f) => ({ ...f, finding: '', order_id: '', person_id: '', amount_iqd: '', reason: '' }));
      readMine();
      onProposed?.();
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : cds(loc, 'failed') });
    } finally {
      setBusy(false);
    }
  };
  const accountOptions = accounts.map((a) => <option key={a.code} value={a.code}>{a.code} · {a.name}</option>);

  return <div data-correction-form>
    <p className="fw-note">{cds(loc, 'proposeHint')}</p>
    <form className="fw-fields" onSubmit={submit}>
      <Field label={cds(loc, 'kind')}><select className="fw-select" value={form.kind} onChange={set('kind')}>{kinds.map((k) => <option key={k} value={k}>{cds(loc, kindKey(k))}</option>)}</select></Field>
      <Field label={cds(loc, 'amount')}><input className="fw-input" inputMode="numeric" dir="ltr" required value={form.amount_iqd} onChange={set('amount_iqd')} /></Field>
      <Field label={cds(loc, 'debit')}><select className="fw-select" required value={form.debit_account} onChange={set('debit_account')}><option value="" />{accountOptions}</select></Field>
      <Field label={cds(loc, 'credit')}><select className="fw-select" required value={form.credit_account} onChange={set('credit_account')}><option value="" />{accountOptions}</select></Field>
      <Field label={cds(loc, 'month')}><input className="fw-input" type="month" dir="ltr" required max={thisMonth} value={form.effective_month} onChange={set('effective_month')} /></Field>
      <Field label={cds(loc, 'finding')}><input className="fw-input" dir="ltr" maxLength={40} value={form.finding} onChange={set('finding')} /></Field>
      <Field label={cds(loc, 'order')}><input className="fw-input" dir="ltr" maxLength={80} value={form.order_id} onChange={set('order_id')} /></Field>
      <Field label={cds(loc, 'person')}><input className="fw-input" dir="ltr" maxLength={80} value={form.person_id} onChange={set('person_id')} /></Field>
      <Field label={cds(loc, 'reason')}><input className="fw-input" required minLength={5} maxLength={500} value={form.reason} onChange={set('reason')} /></Field>
      <Button type="submit" variant="primary" busy={busy} data-correction-send>{cds(loc, 'send')}</Button>
    </form>
    {message && <p className="fw-note" role={message.ok ? 'status' : 'alert'}>{message.text}</p>}
    {showMine && mine.length > 0 && <>
      <h3 className="fw-note">{cds(loc, 'mine')}</h3>
      <ul className="fw-att" data-correction-mine>{mine.map((c) => <li key={c.id}>
        <small dir="ltr">{c.effective_month}</small>
        <div><strong>{cds(loc, kindKey(c.kind))}{c.finding ? ` · ${c.finding}` : ''}{c.order_id ? ` · ${c.order_id}` : ''}</strong>
          <small><bdi dir="ltr">{c.debit_account} → {c.credit_account}</bdi> · {c.reason}{c.decision_note ? ` · ${c.decision_note}` : ''}</small></div>
        <span><Money value={c.amount_iqd} /> <Status tone={c.state === 'approved' ? 'positive' : c.state === 'declined' ? 'danger' : 'warning'}>{cds(loc, stateKey(c.state))}</Status></span>
      </li>)}</ul>
    </>}
  </div>;
}
