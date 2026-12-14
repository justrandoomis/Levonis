import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api';
import { useLanguage } from '../../LanguageContext';
import { Button, Loading, Money, Status, Surface } from './ui';
import { WORKSPACE_API, type FinanceCheck, type FinanceChecksAnswer, type RecomputeDiff, type RecomputeSummary, type Settlement2990Statement } from './types';
import { acs, checkWords, type AsKey } from './accountingStrings';

/**
 * «المال والأرباح» → المحاسبة: THE BOOKS' OWN CHECKS, first on the page (the owner's brief, 2026-11-12, part 4: «automated
 * consistency checks»; worker/lib/financeChecks.ts, which the daily alert runs too).
 *
 * The page reads GET /accounting-checks once when it opens and again on «افحص الآن». Nothing found: one line that says so
 * and when it was checked. Something found: one row per check that found it — the faults first, each with a chip that says
 * which kind it is («خلل» or «للمراجعة»), its name, one sentence of what to do, its first ids, and its count with its money
 * where it is money. An order's id opens its sheet (the workspace's `onOpenOrder`); the other ids (an entry, a payment, an
 * expense, a month) are named to be found. The page writes nothing.
 *
 * Under the checks (money-fix F4, DECISIONS row 401): the nightly recompute — its last finished night, how many orders and
 * differences, each difference with what the screens show beside what the raw rows give, a known one with the stage that
 * fixes it — and the statement that explains the order settlement account 2990 by reason class.
 */
const ORDER_ID = /^ORD-/;
const clockOf = (at: string) => { const t = Date.parse(at); return Number.isFinite(t) ? new Date(t + 3 * 3600000).toISOString().slice(11, 16) : ''; };

export default function AccountingChecks({ onOpenOrder }: { onOpenOrder: (orderId: string) => void }) {
  const { loc } = useLanguage();
  const [data, setData] = useState<FinanceChecksAnswer | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const live = useRef<AbortController | null>(null);

  const read = useCallback(() => {
    live.current?.abort();
    const controller = new AbortController();
    live.current = controller;
    setBusy(true);
    setFailed(false);
    api.get<FinanceChecksAnswer>(`${WORKSPACE_API}/accounting-checks`, { signal: controller.signal })
      .then((r) => { if (!controller.signal.aborted) setData(r); })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); })
      .finally(() => { if (!controller.signal.aborted) setBusy(false); });
  }, []);
  useEffect(() => { read(); return () => live.current?.abort(); }, [read]);

  const found = (data?.checks ?? []).filter((c) => c.count > 0).sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'error' ? -1 : 1));
  const action = <Button variant="ghost" onClick={read} busy={busy} data-finance-checks-again>{acs(loc, 'again')}</Button>;

  return <Surface title={acs(loc, 'title')} subtitle={acs(loc, 'sub')} action={action}>
    <div data-finance-checks aria-busy={busy}>
      {failed ? <p className="fw-note" role="alert">{acs(loc, 'failed')}</p>
        : !data ? <Loading text={acs(loc, 'title')} />
          : found.length === 0 ? <p className="fw-note" data-finance-checks-clear>{acs(loc, 'clear')}</p>
            : <ul className="fw-att">{found.map((c) => <CheckRow key={c.key} check={c} onOpenOrder={onOpenOrder} />)}</ul>}
      {data && !failed && <p className="fw-note">{acs(loc, 'checked', { time: clockOf(data.checked_at) })}</p>}
      {data && !failed && data.recompute && <Nightly summary={data.recompute} onOpenOrder={onOpenOrder} />}
      {data && !failed && data.settlement_2990 && data.settlement_2990.classes.length > 0 && <Settlement2990 statement={data.settlement_2990} />}
    </div>
  </Surface>;
}

const FIGURES: Array<[prefix: string, key: AsKey]> = [
  ['owner_net', 'figOwner'], ['wage:new:', 'figWageNew'], ['wage:', 'figWage'], ['investor_profit:', 'figInvestorProfit'],
  ['investor_capital:', 'figInvestorCapital'], ['investor_loss:', 'figInvestorLoss'], ['unchecked', 'figUnchecked'],
];
const figureKey = (figure: string): AsKey => FIGURES.find(([prefix]) => figure.startsWith(prefix))?.[1] ?? 'colFigure';

function Nightly({ summary, onOpenOrder }: { summary: RecomputeSummary; onOpenOrder: (orderId: string) => void }) {
  const { loc } = useLanguage();
  const { latest, finished, diffs } = summary;
  const running = latest && !latest.finished_at ? latest : null;
  const unchecked = finished?.orders_unchecked ?? 0;
  return <section data-finance-nightly aria-labelledby="fw-nightly-h">
    <h3 id="fw-nightly-h" className="fw-courier-h">{acs(loc, 'nightTitle')}</h3>
    <p className="fw-note">{acs(loc, 'nightSub')}</p>
    {finished
      ? <p className="fw-note" data-finance-nightly-done>{acs(loc, 'nightDone', { day: finished.started_at.slice(0, 10), n: finished.orders_checked, d: finished.differences })}
        {finished.differences === 0 && <> {acs(loc, 'nightClean')}</>}{unchecked > 0 && <> {acs(loc, 'nightUnchecked', { n: unchecked })}</>}</p>
      : <p className="fw-note" data-finance-nightly-never>{acs(loc, 'nightNever')}</p>}
    {running && <p className="fw-note" data-finance-nightly-running>{acs(loc, 'nightRunning', { n: running.orders_checked })}</p>}
    {diffs.length > 0 && <div className="fw-table-wrap"><table className="fw-table" data-finance-nightly-diffs>
      <thead><tr><th scope="col">{acs(loc, 'colOrder')}</th><th scope="col">{acs(loc, 'colFigure')}</th><th scope="col">{acs(loc, 'colShown')}</th><th scope="col">{acs(loc, 'colRecomputed')}</th></tr></thead>
      <tbody>{diffs.map((d) => <DiffRow key={`${d.order_id}|${d.figure}`} diff={d} onOpenOrder={onOpenOrder} />)}</tbody>
    </table></div>}
  </section>;
}

function DiffRow({ diff, onOpenOrder }: { diff: RecomputeDiff; onOpenOrder: (orderId: string) => void }) {
  const { loc } = useLanguage();
  const detail = diff.figure.includes(':') ? diff.figure.slice(diff.figure.indexOf(':') + 1) : '';
  return <tr data-finance-nightly-diff={diff.figure} data-finance-nightly-known={diff.known_stage ?? undefined}>
    <td dir="ltr" data-label={acs(loc, 'colOrder')}>{ORDER_ID.test(diff.order_id) ? <button type="button" className="fw-link" onClick={() => onOpenOrder(diff.order_id)}>{diff.order_id}</button> : diff.order_id}</td>
    <td data-label={acs(loc, 'colFigure')}>{acs(loc, figureKey(diff.figure))}{detail && <> <small dir="ltr" className="fw-muted">{detail}</small></>}
      {diff.known_stage && <> <Status tone="neutral">{acs(loc, 'nightKnown', { stage: diff.known_stage })}</Status></>}</td>
    <td data-label={acs(loc, 'colShown')}>{diff.shown_iqd === null ? '' : <Money value={diff.shown_iqd} />}</td>
    <td data-label={acs(loc, 'colRecomputed')}>{diff.recomputed_iqd === null ? '' : <Money value={diff.recomputed_iqd} />}</td>
  </tr>;
}

function Settlement2990({ statement }: { statement: Settlement2990Statement }) {
  const { loc } = useLanguage();
  return <section data-finance-2990 aria-labelledby="fw-2990-h">
    <h3 id="fw-2990-h" className="fw-courier-h">{acs(loc, 's2990Title')}</h3>
    <p className="fw-note">{acs(loc, 's2990Sub')}</p>
    <div className="fw-table-wrap"><table className="fw-table">
      <thead><tr><th scope="col">{acs(loc, 'colReason')}</th><th scope="col">{acs(loc, 'colOrders')}</th><th scope="col">{acs(loc, 'colSince')}</th><th scope="col">{acs(loc, 'colBalance')}</th></tr></thead>
      <tbody>{statement.classes.map((c) => <tr key={c.class} data-finance-2990-class={c.class}>
        <td data-label={acs(loc, 'colReason')}>{acs(loc, `cls_${c.class}` as AsKey)}</td>
        <td data-label={acs(loc, 'colOrders')}>{c.orders.toLocaleString('en-US')}</td>
        <td dir="ltr" data-label={acs(loc, 'colSince')}>{c.since ?? ''}</td>
        <td data-label={acs(loc, 'colBalance')}><Money value={c.amount_iqd} /></td>
      </tr>)}
      <tr data-finance-2990-total><th scope="row" colSpan={3}>{acs(loc, 'total')}</th><td><Money value={statement.balance_iqd} /></td></tr></tbody>
    </table></div>
  </section>;
}

function CheckRow({ check, onOpenOrder }: { check: FinanceCheck; onOpenOrder: (orderId: string) => void }) {
  const { loc } = useLanguage();
  const { title, note } = checkWords(loc, check.key);
  const rest = check.count - check.sample.length;
  return <li data-finance-check={check.key} data-finance-check-severity={check.severity}>
    <Status tone={check.severity === 'error' ? 'danger' : 'warning'}>{acs(loc, check.severity === 'error' ? 'fault' : 'look')}</Status>
    <div>
      <strong>{title}</strong>
      <small>{note}</small>
      <small dir="ltr" data-finance-check-ids>{check.sample.map((id, i) => <Fragment key={id}>
        {i > 0 && ' · '}
        {ORDER_ID.test(id) ? <button type="button" className="fw-link" onClick={() => onOpenOrder(id)}>{id}</button> : id}
      </Fragment>)}{rest > 0 && <> · {acs(loc, 'more', { n: rest })}</>}</small>
    </div>
    <span data-finance-check-count>{check.count.toLocaleString('en-US')}{check.amount_iqd !== null && <> · <Money value={check.amount_iqd} /></>}</span>
  </li>;
}
