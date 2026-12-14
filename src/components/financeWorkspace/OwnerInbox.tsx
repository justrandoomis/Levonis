import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api';
import { useLanguage } from '../../LanguageContext';
import { Button, Money, Surface } from './ui';
import { WORKSPACE_API } from './types';
import { cds } from './correctionsStrings';
import CorrectionProposalForm, { kindKey, type CorrectionRow } from './CorrectionProposalForm';

/**
 * «بانتظار موافقتك» — THE OWNER'S INBOX (money-fix stage F5, owner decisions 2026-12-14; DECISIONS row 402;
 * GET /api/admin/finance-workspace/inbox, worker/lib/correctionsDesk.ts).
 *
 * Everything that waits for the owner, in one place: the proposed corrections (tick and approve as one batch — the
 * journal pairs post with the approval; or decline one), the deliveries marked by the person they pay (their own card
 * just below, DeliveryMarksToConfirm), the withdrawals waiting for approval (the settlements page approves them), and
 * the last approval batches with their time — each one a restore point of the database. The owner may propose too.
 */
interface InboxWithdrawal { id: string; name: string | null; amount_iqd: number; created_at: string }
interface InboxBatch { id: string; approved_at: string; approver_name: string | null; corrections: number; amount_iqd: number }
interface Inbox { corrections: CorrectionRow[]; delivery_marks: unknown[]; withdrawals: InboxWithdrawal[]; batches: InboxBatch[] }

const whenOf = (at: string) => { const t = Date.parse(at); return Number.isFinite(t) ? new Date(t + 3 * 3600000).toISOString().slice(0, 16).replace('T', ' ') : at; };

export default function OwnerInbox({ onChanged, onSettlements }: { onChanged?: () => void; onSettlements?: () => void }) {
  const { loc } = useLanguage();
  const [data, setData] = useState<Inbox | null>(null);
  const [failed, setFailed] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const live = useRef<AbortController | null>(null);

  const read = useCallback(() => {
    live.current?.abort();
    const controller = new AbortController();
    live.current = controller;
    setFailed(false);
    api.get<Inbox>(`${WORKSPACE_API}/inbox`, { signal: controller.signal })
      .then((r) => { if (!controller.signal.aborted) { setData(r); setPicked((p) => p.filter((id) => r.corrections.some((c) => c.id === id))); } })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
  }, []);
  useEffect(() => { read(); return () => live.current?.abort(); }, [read]);

  const act = async (key: string, run: () => Promise<unknown>) => {
    setBusy(key);
    setError(null);
    try { await run(); setNote(''); read(); onChanged?.(); } catch (e) { setError(e instanceof Error ? e.message : cds(loc, 'failed')); } finally { setBusy(null); }
  };
  const approve = () => act('approve', () => api.post(`${WORKSPACE_API}/corrections/approve`, { ids: picked, note }));
  const decline = (id: string) => act(id, () => api.post(`${WORKSPACE_API}/corrections/${encodeURIComponent(id)}/decline`, { note }));
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  const nothing = !!data && !data.corrections.length && !data.delivery_marks.length && !data.withdrawals.length;

  return <Surface title={cds(loc, 'inboxTitle')} subtitle={cds(loc, 'inboxSubtitle')}>
    <div data-owner-inbox>
      {failed && <p className="fw-note" role="alert">{cds(loc, 'loadFailed')}</p>}
      {nothing && <p className="fw-note">{cds(loc, 'nothingWaiting')}</p>}
      {!!data?.corrections.length && <>
        <h3 className="fw-note">{cds(loc, 'corrections')}</h3>
        <ul className="fw-att" data-inbox-corrections>{data.corrections.map((c) => <li key={c.id} data-inbox-correction={c.id}>
          <input type="checkbox" aria-label={c.reason} checked={picked.includes(c.id)} onChange={() => toggle(c.id)} />
          <div><strong>{cds(loc, kindKey(c.kind))}{c.finding ? ` · ${c.finding}` : ''}{c.order_id ? ` · ${c.order_id}` : ''} · <bdi dir="ltr">{c.effective_month}</bdi></strong>
            <small><bdi dir="ltr">{cds(loc, 'debit')} {c.debit_account} / {cds(loc, 'credit')} {c.credit_account}</bdi> · {c.reason}</small>
            <small>{cds(loc, 'proposedBy')} {c.proposer_name || c.proposed_by} · <bdi dir="ltr">{whenOf(c.proposed_at)}</bdi></small></div>
          <span><Money value={c.amount_iqd} /> <Button variant="ghost" busy={busy === c.id} disabled={busy !== null} onClick={() => decline(c.id)}>{cds(loc, 'decline')}</Button></span>
        </li>)}</ul>
        <div className="fw-fields">
          <input className="fw-input" aria-label={cds(loc, 'note')} placeholder={cds(loc, 'note')} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
          <Button variant="primary" busy={busy === 'approve'} disabled={!picked.length || busy !== null} onClick={approve} data-inbox-approve>{cds(loc, 'approveSelected')} ({picked.length})</Button>
        </div>
      </>}
      {!!data?.delivery_marks.length && <p className="fw-note">{cds(loc, 'deliveriesWaiting')}: {data.delivery_marks.length}</p>}
      {!!data?.withdrawals.length && <>
        <h3 className="fw-note">{cds(loc, 'withdrawals')}</h3>
        <ul className="fw-att">{data.withdrawals.map((w) => <li key={w.id}><small dir="ltr">{whenOf(w.created_at).slice(5)}</small><div><strong>{w.name || w.id}</strong></div><span><Money value={w.amount_iqd} /></span></li>)}</ul>
        {onSettlements && <Button variant="secondary" onClick={onSettlements}>{cds(loc, 'openSettlements')}</Button>}
      </>}
      {error && <p className="fw-note" role="alert">{error}</p>}
      {!!data?.batches.length && <details className="fw-advanced"><summary>{cds(loc, 'batches')}</summary>
        <p className="fw-note">{cds(loc, 'restorePoint')}</p>
        <ul className="fw-att">{data.batches.map((b) => <li key={b.id}><small dir="ltr">{b.approved_at}</small><div><strong>{cds(loc, 'batchLine', { count: b.corrections, amount: b.amount_iqd.toLocaleString('en-US') })}</strong><small>{b.approver_name}</small></div><span /></li>)}</ul>
      </details>}
      <details className="fw-advanced"><summary>{cds(loc, 'propose')}</summary><CorrectionProposalForm showMine={false} onProposed={read} /></details>
    </div>
  </Surface>;
}
