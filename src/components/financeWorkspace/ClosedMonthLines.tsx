import { useLanguage } from '../../LanguageContext';
import { Money, Surface } from './ui';
import type { FinanceSummary } from './types';
import { cds, type CdsKey } from './correctionsStrings';

/** The moved figures a line names, in the bridge's words; anything else is «other figures». */
const FIGURE_WORDS: Record<string, CdsKey> = { retained_revenue_iqd: 'f_sale', cogs_iqd: 'f_cogs', wages_iqd: 'f_wages', investor_iqd: 'f_investors' };

/**
 * «أسطر من أشهر مغلقة» (money-fix stage F5, owner decision (b) 2026-12-14; DECISIONS row 402; worker/lib/closedBooks.ts).
 *
 * Shown only while the owner's freeze switch is on and the period touches a closed month: which closed months the
 * headline reads from their stored figures, and each dated line a closed month's sale left in this period — a later
 * refund («استرجاع لبيع من شهر مغلق»), a cancel after delivery, a wage or cost that changed — with the figures it moved, what
 * it moved in sales and in the owner's net.
 * The headline above already counts these lines; nothing else on the page is frozen.
 */
export default function ClosedMonthLines({ data, onOpenOrder }: { data: FinanceSummary; onOpenOrder?: (orderId: string) => void }) {
  const { loc } = useLanguage();
  const books = data.closed_books;
  if (!books || (!books.frozen_months.length && !books.lines.length)) return null;
  return <Surface title={cds(loc, 'linesTitle')} subtitle={cds(loc, 'linesSubtitle')}>
    <div data-closed-month-lines>
      {!!books.frozen_months.length && <p className="fw-note">{cds(loc, 'frozenMonths', { months: books.frozen_months.join('، ') })}</p>}
      {!!books.lines.length && <ul className="fw-att">{books.lines.map((l) => <li key={l.event_key} data-closed-month-line={l.order_id}>
        <small dir="ltr">{l.day}</small>
        <div><strong>{cds(loc, `line_${l.kind}` as CdsKey)}</strong>
          <small>{onOpenOrder ? <button type="button" className="fw-link" onClick={() => onOpenOrder(l.order_id)}>{l.order_id}</button> : l.order_id} · {cds(loc, 'saleOf', { month: l.sale_month })}
            {' · '}{cds(loc, 'revenue')} <Money value={l.delta.retained_revenue_iqd ?? null} />
            {' · '}{cds(loc, 'moved', { figures: [...new Set((l.figures ?? []).map((f) => cds(loc, FIGURE_WORDS[f] ?? 'f_other')))].join('، ') })}</small></div>
        <span>{cds(loc, 'ownerNet')} <Money value={l.delta.net_after_report_adjustments_iqd ?? l.delta.owner_net_iqd ?? null} /></span>
      </li>)}</ul>}
    </div>
  </Surface>;
}
