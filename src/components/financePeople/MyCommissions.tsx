/**
 * «عمولاتي على الخدمات» in «أرباحي» (service funds stage 2; DECISIONS row 373): the employee's own service commissions —
 * earned, payable now, pending, paid, reversed, per service, the completed tasks and the history — and his statement as
 * Excel or PDF. GET /api/finance-earnings/commissions answers only his own; an account that is not an employee, or a
 * database before 0248, shows nothing. The money is the same work-earnings rows the balance above already counts.
 */
import { Download, Printer } from 'lucide-react';
import { cm, serviceWord, statusWord } from '../../lib/commissionStrings';
import { dateLabel, EARNINGS, Empty, Money, Surface, useLanguage, useRemote } from './shared';

interface Summary { earned_iqd: number; payable_iqd: number; pending_iqd: number; paid_iqd: number; reversed_iqd: number; debt_iqd: number; completed_tasks: number;
  by_service: Record<string, { earned_iqd: number; pending_iqd: number; tasks: number }> }
interface Mine { staff: boolean; summary: Summary | null; rows: Array<{ id: string; order_id: string; product: string | null; service_key: string; amount_iqd: number; paid_iqd: number; status: string; order_created_at: string }> }

export default function MyCommissions() {
  const { loc, lang } = useLanguage();
  const remote = useRemote<Mine>(`${EARNINGS}/commissions`);
  const d = remote.data;
  if (!d || !d.staff || (!d.summary && !d.rows.length)) return null;
  const s = d.summary;
  const q = `lang=${lang}`;
  return (
    <Surface title={cm(loc, 'mine')} hint={cm(loc, 'mineHint')} action={<span className="flex gap-2">
      <a className="fp-link" href={`${EARNINGS}/commissions/statement.xlsx?${q}`}><Download size={15} aria-hidden="true" /> {cm(loc, 'statementXlsx')}</a>
      <a className="fp-link" href={`${EARNINGS}/commissions/statement/print?${q}`} target="_blank" rel="noopener noreferrer"><Printer size={15} aria-hidden="true" /> {cm(loc, 'statementPrint')}</a>
    </span>}>
      {s && <div className="fp-stats" data-my-commissions>
        <div className="fp-stat"><span>{cm(loc, 'payable')}</span><Money value={s.payable_iqd} /></div>
        <div className="fp-stat"><span>{cm(loc, 'earned')}</span><Money value={s.earned_iqd} /></div>
        <div className="fp-stat"><span>{cm(loc, 'pending')}</span><Money value={s.pending_iqd} /></div>
        <div className="fp-stat"><span>{cm(loc, 'paid')}</span><Money value={s.paid_iqd} /></div>
        {s.reversed_iqd > 0 && <div className="fp-stat"><span>{cm(loc, 'reversed')}</span><Money value={s.reversed_iqd} /></div>}
        {s.debt_iqd > 0 && <div className="fp-stat"><span>{cm(loc, 'debt')}</span><Money value={s.debt_iqd} className="fp-negative" /></div>}
      </div>}
      {s && <p className="fp-muted">{cm(loc, 'tasksDone', { n: s.completed_tasks })}{Object.entries(s.by_service).map(([k, v]) => ` · ${serviceWord(loc, k)}: ${v.tasks}`).join('')}</p>}
      {!d.rows.length ? <Empty>{cm(loc, 'none')}</Empty> : <details className="fp-detail"><summary>{cm(loc, 'history')}</summary><div className="fp-rows">
        {d.rows.map((r) => <div className="fp-row" key={r.id}>
          <div className="min-w-0"><strong>{serviceWord(loc, r.service_key)}</strong><div className="fp-row-meta">{r.product ?? ''} · {dateLabel(r.order_created_at, lang)}</div>
            <div className="fp-row-meta">{statusWord(loc, r.status)}</div></div>
          <div className="text-end"><Money value={r.amount_iqd} />{r.paid_iqd > 0 && r.status !== 'paid' && <p className="fp-row-meta">{cm(loc, 'paid')}: <Money value={r.paid_iqd} /></p>}</div>
        </div>)}
      </div></details>}
    </Surface>
  );
}
