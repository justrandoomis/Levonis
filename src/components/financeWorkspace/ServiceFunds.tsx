import { lazy, Suspense, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight, Plus } from 'lucide-react';
import { api, ApiError } from '../../lib/api';
import { useLanguage } from '../../LanguageContext';
import { Button, Empty, Field, Loading, Money, Row, Status, Surface } from './ui';
import { dayText } from './overviewStrings';
import { sf, type SfKey } from './serviceFundsStrings';
import { cm } from '../../lib/commissionStrings';

/**
 * «صناديق الخدمات» — THE SERVICE FUNDS PAGES (stage 1, owner spec 2026-12-01; DECISIONS row 372). Lazy: its code and
 * words load only when the owner opens the tab.
 *
 *   funds         every fund as a card (collected, refunds, net, balance, expected, earmarked) and the totals; a card
 *                 opens its fund: the same figures, its daily movement, what was earmarked per service, its rule
 *   fundTxns      the movements, filtered by fund, kind and order — any figure above opens here on its own movements
 *   fundSettings  the distribution rules (each edit is a NEW version; orders keep theirs), and a new custom fund
 *
 * Every figure is the server's (GET /api/admin/service-funds/*); the screen only formats it. Dinars only.
 */
export const FUNDS_API = '/api/admin/service-funds';
export type FundsPage = 'funds' | 'fundTxns' | 'fundCommissions' | 'fundSettings';
/** Stage 2 (DECISIONS row 373): the Employee Commissions page, its own chunk. */
const ServiceCommissions = lazy(() => import('./ServiceCommissions'));
type L = 'ar' | 'en' | 'ckb';

export interface FundRule { id: string; fund_id: string; version: number; employee_pct: number; levonis_pct: number; reserve_pct: number; employee_fixed_iqd: number | null;
  basis: 'gross' | 'net'; expenses_from: 'pool' | 'levonis_share'; approval_required: number; note: string; effective_from: string }
export interface FundFigures { collected_iqd: number; refunds_iqd: number; expenses_iqd: number; other_iqd: number; net_iqd: number; movements: number;
  balance_iqd: number; expected_iqd: number; expected_orders: number; earmarked_iqd: number; earmarked_gross_iqd: number; earmarked_lines: number;
  commissions_earned_iqd?: number; commissions_pending_iqd?: number; commissions_paid_iqd?: number; retained_iqd?: number }
export interface Fund { id: string; code: string; kind: 'reserve' | 'service' | 'custom'; name_ar: string; name_en: string; name_ckb: string; active: boolean;
  services: string[]; rule: FundRule | null; figures?: FundFigures }
interface Overview { installed: boolean; from_day: string; funds: Fund[]; totals: FundFigures }
interface FundDetail { installed: boolean; fund: Fund; figures: FundFigures; days: Array<{ day: string; in_iqd: number; out_iqd: number; moves: number }>;
  by_service: Array<{ service_key: string; choice: string; lines: number; units: number; gross_iqd: number; allocated_iqd: number }>; rules: FundRule[] }
interface Txn { id: string; fund_id: string; kind: string; amount_iqd: number; order_id: string | null; service_key: string | null; txn_day: string; note: string;
  choice: string | null; package: string | null; qty: number | null; name_snapshot: string | null; customer_name: string | null }
interface TxnPage { installed: boolean; rows: Txn[]; total: number; sum_iqd: number; offset: number; page: number }
interface Settings { installed: boolean; from_day: string; funds: Fund[]; definitions: Array<{ service_key: string; fund_id: string }>; rules: FundRule[] }

export const fundName = (f: Pick<Fund, 'name_ar' | 'name_en' | 'name_ckb'>, lang: L) => lang === 'en' ? f.name_en : lang === 'ckb' ? f.name_ckb : f.name_ar;
const svcKey = (k: string) => `svc_${k}` as SfKey;
const kindKey = (k: string) => `kind_${k}` as SfKey;
const errorText = (e: unknown) => e instanceof ApiError || e instanceof Error ? e.message : String(e);
/** The movements a figure opens on: its fund and the kind it adds up. */
export type TxnFilter = { fund?: string; kind?: string; order?: string };

export function useRead<T>(path: string | null, revision: number) {
  // `path`: the read the data answers — a page that pages (the movements) takes only the answer to what it asked.
  const [state, setState] = useState<{ data: T | null; error: string | null; busy: boolean; path: string | null }>({ data: null, error: null, busy: !!path, path: null });
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    setState((s) => ({ ...s, busy: true, error: null }));
    api.get<T>(path, { signal: controller.signal })
      .then((data) => { if (!controller.signal.aborted) setState({ data, error: null, busy: false, path }); })
      .catch((e) => { if (!controller.signal.aborted) setState({ data: null, error: errorText(e), busy: false, path }); });
    return () => controller.abort();
  }, [path, revision]);
  return state;
}

export default function ServiceFunds({ page, from, to, revision, filter, onFilter, onPage, openOrder }: {
  page: FundsPage; from: string; to: string; revision: number; filter: TxnFilter; onFilter: (f: TxnFilter) => void;
  onPage: (p: FundsPage) => void; openOrder: (id: string) => void;
}) {
  const { loc } = useLanguage();
  const [fundId, setFundId] = useState<string | null>(null);
  const [own, setOwn] = useState(0);
  // A figure opens the movements page on its own movements (the filter is the frame's, kept across the funds' pages).
  const openTxns = (f: TxnFilter) => { onFilter(f); onPage('fundTxns'); };
  const loading = <Loading text={loc('جارٍ التحميل…', 'Loading…', 'بارکردن…')} />;
  if (page === 'fundTxns') return <Transactions from={from} to={to} revision={revision + own} filter={filter} onFilter={onFilter} openOrder={openOrder} loading={loading} />;
  if (page === 'fundCommissions') return <Suspense fallback={loading}><ServiceCommissions revision={revision + own} openOrder={openOrder} loading={loading} /></Suspense>;
  if (page === 'fundSettings') return <SettingsPage revision={revision + own} onChanged={() => setOwn((v) => v + 1)} loading={loading} />;
  return fundId
    ? <FundPage id={fundId} from={from} to={to} revision={revision + own} onBack={() => setFundId(null)} openTxns={openTxns} loading={loading} />
    : <OverviewPage from={from} to={to} revision={revision + own} onFund={setFundId} openTxns={openTxns} loading={loading} />;
}

function Failed({ error }: { error: string }) {
  return <div className="fw-error" role="alert">{error}</div>;
}

/** The figures of one fund (or all): each opens the movements that make it. */
function Figures({ f, fund, to, openTxns, reserve }: { f: FundFigures; fund?: string; to: string; openTxns: (x: TxnFilter) => void; reserve?: boolean }) {
  const { loc, lang } = useLanguage();
  const metric = (label: ReactNode, value: number, open?: TxnFilter, small?: ReactNode, primary = false) =>
    <div className={`fw-metric${primary ? ' fw-metric--primary' : ''}`}>
      <span>{label}</span>
      {open ? <button type="button" className="fw-link fw-open" onClick={() => openTxns(open)}><Money value={value} /></button> : <Money value={value} />}
      {small && <small>{small}</small>}
    </div>;
  return <div className="fw-kpis" data-funds-figures>
    {metric(sf(loc, 'collected'), f.collected_iqd, { fund, kind: 'collection' }, sf(loc, 'movesN', { n: f.movements }), true)}
    {metric(sf(loc, 'refunds'), f.refunds_iqd, { fund, kind: 'refunds' })}
    {metric(sf(loc, 'expenses'), f.expenses_iqd, { fund, kind: 'expense' })}
    {metric(sf(loc, 'net'), f.net_iqd, { fund })}
    {metric(sf(loc, reserve ? 'reserved' : 'balance'), f.balance_iqd, undefined, sf(loc, 'balanceAt', { d: dayText(lang as L, to) }), true)}
    {metric(sf(loc, 'expected'), f.expected_iqd, undefined, sf(loc, 'ordersN', { n: f.expected_orders }))}
    {metric(sf(loc, 'earmarked'), f.earmarked_iqd, undefined, sf(loc, 'linesN', { n: f.earmarked_lines }))}
    {/* Stage 2 (DECISIONS row 373): the employees' commissions and what Levonis keeps. */}
    {!reserve && metric(cm(loc, 'earned'), f.commissions_earned_iqd ?? 0, undefined, cm(loc, 'pageTitle'))}
    {!reserve && metric(cm(loc, 'pending'), f.commissions_pending_iqd ?? 0, undefined, cm(loc, 'pageTitle'))}
    {!reserve && metric(cm(loc, 'paid'), f.commissions_paid_iqd ?? 0, undefined, cm(loc, 'pageTitle'))}
    {!reserve && metric(loc('ما تحتفظ به Levonis', 'Levonis retains', 'ئەوەی Levonis دەیهێڵێتەوە'), f.retained_iqd ?? 0)}
  </div>;
}

function RuleLine({ rule }: { rule: FundRule | null }) {
  const { loc } = useLanguage();
  if (!rule) return null;
  return <span className="fw-muted" data-fund-rule>{sf(loc, 'ruleSplit', { e: rule.employee_pct, l: rule.levonis_pct, r: rule.reserve_pct })}
    {rule.employee_fixed_iqd ? ` · ${sf(loc, 'ruleFixed', { v: rule.employee_fixed_iqd.toLocaleString('en-US') })}` : ''} · {sf(loc, rule.basis === 'net' ? 'basisNet' : 'basisGross')} · {sf(loc, 'version', { v: rule.version })}</span>;
}

function FundBadge({ fund }: { fund: Fund }) {
  const { loc } = useLanguage();
  return <>{fund.kind === 'reserve' && <Status tone="positive">{sf(loc, 'kindReserve')}</Status>}{fund.kind === 'custom' && <Status>{sf(loc, 'kindCustom')}</Status>}
    {!fund.active && <Status tone="warning">{sf(loc, 'inactive')}</Status>}</>;
}

function OverviewPage({ from, to, revision, onFund, openTxns, loading }: { from: string; to: string; revision: number; onFund: (id: string) => void; openTxns: (f: TxnFilter) => void; loading: ReactNode }) {
  const { loc, lang } = useLanguage();
  const read = useRead<Overview>(`${FUNDS_API}/overview?from=${from}&to=${to}`, revision);
  if (read.error) return <Failed error={read.error} />;
  if (!read.data) return <>{loading}</>;
  const d = read.data;
  if (!d.installed) return <Surface><Empty title={sf(loc, 'notInstalled')} /></Surface>;
  return <div className={read.busy ? 'fw-reloading' : undefined} data-funds-overview>
    <Surface title={sf(loc, 'allFunds')} subtitle={sf(loc, 'subtitle')}>
      <Figures f={d.totals} to={to} openTxns={openTxns} />
      <p className="fw-note">{sf(loc, 'rulesNote')} {sf(loc, 'fromDay', { d: dayText(lang as L, d.from_day) })}</p>
    </Surface>
    <div className="fw-grid" style={{ marginTop: 16 }}>
      {d.funds.map((fund) => <Surface key={fund.id} title={<span>{fundName(fund, lang as L)} <FundBadge fund={fund} /></span>}
        subtitle={fund.services.length ? sf(loc, 'fedBy', { list: fund.services.map((k) => sf(loc, svcKey(k))).join('، ') }) : sf(loc, 'noService')}
        action={<Button variant="secondary" onClick={() => onFund(fund.id)} data-fund-open={fund.code}>{sf(loc, 'openFund')}</Button>}>
        <Row label={sf(loc, 'collected')} value={<Money value={fund.figures?.collected_iqd ?? 0} />} onClick={() => openTxns({ fund: fund.id, kind: 'collection' })} />
        <Row label={sf(loc, 'refunds')} value={<Money value={fund.figures?.refunds_iqd ?? 0} />} onClick={() => openTxns({ fund: fund.id, kind: 'refunds' })} />
        <Row label={sf(loc, fund.kind === 'reserve' ? 'reserved' : 'balance')} value={<Money value={fund.figures?.balance_iqd ?? 0} />} prominent />
        <Row label={sf(loc, 'expected')} hint={sf(loc, 'ordersN', { n: fund.figures?.expected_orders ?? 0 })} value={<Money value={fund.figures?.expected_iqd ?? 0} />} />
        <p className="fw-note"><RuleLine rule={fund.rule} /></p>
      </Surface>)}
    </div>
  </div>;
}

function FundPage({ id, from, to, revision, onBack, openTxns, loading }: { id: string; from: string; to: string; revision: number; onBack: () => void; openTxns: (f: TxnFilter) => void; loading: ReactNode }) {
  const { loc, lang, dir } = useLanguage();
  const Back = dir === 'rtl' ? ArrowRight : ArrowLeft;
  const read = useRead<FundDetail>(`${FUNDS_API}/funds/${encodeURIComponent(id)}?from=${from}&to=${to}`, revision);
  const back = <Button variant="ghost" onClick={onBack} data-funds-back><Back size={16} aria-hidden />{sf(loc, 'back')}</Button>;
  if (read.error) return <>{back}<Failed error={read.error} /></>;
  if (!read.data) return <>{loading}</>;
  const { fund, figures, days, by_service, rules } = read.data;
  const peak = Math.max(1, ...days.map((x) => Math.max(x.in_iqd, -x.out_iqd)));
  return <div className={read.busy ? 'fw-reloading' : undefined} data-fund-page={fund.code}>
    {back}
    <Surface title={<span>{fundName(fund, lang as L)} <FundBadge fund={fund} /></span>} subtitle={fund.services.length ? sf(loc, 'fedBy', { list: fund.services.map((k) => sf(loc, svcKey(k))).join('، ') }) : sf(loc, 'noService')}
      action={<Button variant="secondary" onClick={() => openTxns({ fund: fund.id })}>{sf(loc, 'openTxns')}</Button>}>
      <Figures f={figures} fund={fund.id} to={to} openTxns={openTxns} reserve={fund.kind === 'reserve'} />
      <p className="fw-note"><RuleLine rule={fund.rule} /></p>
    </Surface>
    <div className="fw-grid fw-grid--wide" style={{ marginTop: 16 }}>
      <Surface title={sf(loc, 'days')}>
        {!days.length ? <Empty title={sf(loc, 'noMoves')} text={sf(loc, 'noMovesText')} /> : <div className="fw-table-wrap"><table className="fw-table">
          <thead><tr><th>{sf(loc, 'colDay')}</th><th>{sf(loc, 'colIn')}</th><th>{sf(loc, 'colOut')}</th><th aria-hidden /></tr></thead>
          <tbody>{days.map((x) => <tr key={x.day}><th scope="row">{dayText(lang as L, x.day)}</th><td><Money value={x.in_iqd} /></td><td className={x.out_iqd < 0 ? 'fw-neg' : undefined}><Money value={x.out_iqd} /></td>
            <td style={{ width: 120 }}><span className="fw-gbar" aria-hidden><i style={{ width: `${Math.round((Math.max(x.in_iqd, -x.out_iqd) / peak) * 100)}%`, background: x.in_iqd >= -x.out_iqd ? 'var(--color-success)' : 'var(--fw-danger)' }} /></span></td></tr>)}</tbody>
        </table></div>}
      </Surface>
      <Surface title={sf(loc, 'byService')}>
        {!by_service.length ? <Empty title={sf(loc, 'noMoves')} /> : <div className="fw-table-wrap"><table className="fw-table">
          <thead><tr><th>{sf(loc, 'colService')}</th><th>{sf(loc, 'colUnits')}</th><th>{sf(loc, 'colCharged')}</th><th>{sf(loc, 'colEarmarked')}</th></tr></thead>
          <tbody>{by_service.map((x) => <tr key={`${x.service_key}:${x.choice}`}><th scope="row">{sf(loc, svcKey(x.service_key))} <small className="fw-muted">{x.choice}</small></th>
            <td>{x.units}</td><td><Money value={x.gross_iqd} /></td><td><Money value={x.allocated_iqd} /></td></tr>)}</tbody>
        </table></div>}
      </Surface>
    </div>
    <Surface title={sf(loc, 'versions')} className="fw-history-wrap">
      <div className="fw-history">{rules.map((r) => <div key={r.id} className="fw-history-row"><div><RuleLine rule={r} /><p>{sf(loc, 'since', { d: dayText(lang as L, r.effective_from.slice(0, 10)) })}{r.note ? ` · ${r.note}` : ''}</p></div></div>)}</div>
    </Surface>
  </div>;
}

function Transactions({ from, to, revision, filter, onFilter, openOrder, loading }: { from: string; to: string; revision: number; filter: TxnFilter; onFilter: (f: TxnFilter) => void; openOrder: (id: string) => void; loading: ReactNode }) {
  const { loc, lang } = useLanguage();
  const [offset, setOffset] = useState(0);
  const [rows, setRows] = useState<Txn[]>([]);
  const [orderDraft, setOrderDraft] = useState(filter.order ?? '');
  useEffect(() => { setOrderDraft(filter.order ?? ''); }, [filter.order]);
  const overview = useRead<Overview>(`${FUNDS_API}/overview?from=${from}&to=${to}`, revision);
  const query = `from=${from}&to=${to}${filter.fund ? `&fund=${encodeURIComponent(filter.fund)}` : ''}${filter.kind ? `&kind=${filter.kind}` : ''}${filter.order ? `&order=${encodeURIComponent(filter.order)}` : ''}`;
  useEffect(() => { setOffset(0); setRows([]); }, [query, revision]);
  const path = `${FUNDS_API}/transactions?${query}&offset=${offset}`;
  const read = useRead<TxnPage>(path, revision);
  // Only the answer to this filter and this page: an older answer never shows as the new filter's first page.
  const current = read.path === path && !read.busy;
  useEffect(() => { if (current && read.data) setRows((prev) => offset === 0 ? read.data!.rows : [...prev, ...read.data!.rows.filter((r) => !prev.some((p) => p.id === r.id))]); }, [current, read.data, offset]);
  const funds = useMemo(() => overview.data?.funds ?? [], [overview.data]);
  const nameOf = useMemo(() => new Map(funds.map((f) => [f.id, fundName(f, lang as L)])), [funds, lang]);
  const kinds = ['collection', 'refunds', 'refund', 'reversal', 'expense', 'release', 'transfer', 'adjustment'];
  return <Surface title={sf(loc, 'txnsTitle')} subtitle={sf(loc, 'rulesNote')}>
    <div className="fw-toolbar" style={{ flexWrap: 'wrap' }}>
      <select className="fw-select" style={{ maxWidth: 220 }} aria-label={sf(loc, 'colFund')} value={filter.fund ?? ''} onChange={(e) => onFilter({ ...filter, fund: e.target.value || undefined })} data-funds-filter-fund>
        <option value="">{sf(loc, 'allFunds')}</option>{funds.map((f) => <option key={f.id} value={f.id}>{fundName(f, lang as L)}</option>)}
      </select>
      <select className="fw-select" style={{ maxWidth: 200 }} aria-label={sf(loc, 'colKind')} value={filter.kind ?? ''} onChange={(e) => onFilter({ ...filter, kind: e.target.value || undefined })} data-funds-filter-kind>
        <option value="">{sf(loc, 'allKinds')}</option>{kinds.map((k) => <option key={k} value={k}>{sf(loc, kindKey(k))}</option>)}
      </select>
      <form onSubmit={(e) => { e.preventDefault(); onFilter({ ...filter, order: orderDraft.trim() || undefined }); }} style={{ display: 'flex', gap: 6 }}>
        <input className="fw-input" dir="ltr" placeholder={sf(loc, 'orderSearch')} aria-label={sf(loc, 'orderSearch')} value={orderDraft} onChange={(e) => setOrderDraft(e.target.value)} />
      </form>
    </div>
    {read.error ? <Failed error={read.error} /> : !current && !rows.length ? loading : !rows.length ? <Empty title={sf(loc, 'noMoves')} text={sf(loc, 'noMovesText')} /> : <>
      <div className="fw-table-wrap"><table className="fw-table fw-report" data-funds-txns>
        <thead><tr><th>{sf(loc, 'colDay')}</th><th className="fw-start">{sf(loc, 'colFund')}</th><th className="fw-start">{sf(loc, 'colKind')}</th><th className="fw-start">{sf(loc, 'colOrder')}</th><th className="fw-start">{sf(loc, 'colService')}</th><th>{sf(loc, 'colAmount')}</th></tr></thead>
        <tbody>{rows.map((r) => <tr key={r.id}>
          <th scope="row">{dayText(lang as L, r.txn_day)}</th>
          <td className="fw-start">{nameOf.get(r.fund_id) ?? r.fund_id}</td>
          <td className="fw-start"><Status tone={r.amount_iqd > 0 ? 'positive' : 'warning'}>{sf(loc, kindKey(r.kind))}</Status></td>
          <td className="fw-start">{r.order_id ? <button type="button" className="fw-link" onClick={() => openOrder(r.order_id!)} dir="ltr">{r.order_id}</button> : '—'}
            {(r.customer_name || r.name_snapshot) && <small className="fw-muted" style={{ display: 'block' }}>{[r.customer_name, r.name_snapshot].filter(Boolean).join(' · ')}</small>}</td>
          <td className="fw-start">{r.service_key ? sf(loc, svcKey(r.service_key)) : '—'}{r.qty && r.qty > 1 ? ` ×${r.qty}` : ''}</td>
          <td className={r.amount_iqd < 0 ? 'fw-neg' : undefined}><Money value={r.amount_iqd} /></td>
        </tr>)}</tbody>
        <tfoot><tr><td colSpan={5} className="fw-start">{sf(loc, 'total')} · {sf(loc, 'shownOf', { n: rows.length, t: read.data?.total ?? rows.length })}</td><td><Money value={read.data?.sum_iqd ?? 0} /></td></tr></tfoot>
      </table></div>
      {read.data && rows.length < read.data.total && <Button variant="secondary" busy={read.busy} onClick={() => setOffset(rows.length)}>{sf(loc, 'more')}</Button>}
    </>}
  </Surface>;
}

const randomRequest = () => Array.from(crypto.getRandomValues(new Uint8Array(10)), (b) => b.toString(36).padStart(2, '0')).join('').slice(0, 20).replace(/[^a-z0-9]/g, 'a');

function SettingsPage({ revision, onChanged, loading }: { revision: number; onChanged: () => void; loading: ReactNode }) {
  const { loc, lang } = useLanguage();
  const read = useRead<Settings>(`${FUNDS_API}/settings`, revision);
  const [editing, setEditing] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  if (read.error) return <Failed error={read.error} />;
  if (!read.data) return <>{loading}</>;
  const d = read.data;
  if (!d.installed) return <Surface><Empty title={sf(loc, 'notInstalled')} /></Surface>;
  return <div className="fw-body" data-funds-settings>
    {message && <div className="fw-success" role="status">{message}</div>}
    <Surface title={sf(loc, 'rulesTitle')} subtitle={sf(loc, 'rulesHint')}>
      <p className="fw-note">{sf(loc, 'stageNote')}</p>
      {d.funds.map((fund) => {
        const versions = d.rules.filter((r) => r.fund_id === fund.id);
        const services = d.definitions.filter((x) => x.fund_id === fund.id).map((x) => sf(loc, svcKey(x.service_key)));
        return <div key={fund.id} className="fw-advanced" data-fund-settings={fund.code}>
          <div className="fw-section-heading"><div><h2 style={{ fontSize: 15 }}>{fundName(fund, lang as L)} <FundBadge fund={fund} /></h2>
            <p>{services.length ? sf(loc, 'fedBy', { list: services.join('، ') }) : sf(loc, 'noService')}</p><p><RuleLine rule={versions[0] ?? null} /></p></div>
            {editing !== fund.id && <Button variant="secondary" onClick={() => { setEditing(fund.id); setMessage(null); }}>{sf(loc, 'editRule')}</Button>}</div>
          {editing === fund.id && <RuleEditor fundId={fund.id} current={versions[0] ?? null} onCancel={() => setEditing(null)}
            onSaved={(text) => { setEditing(null); setMessage(text); onChanged(); }} />}
          {versions.length > 1 && <details><summary className="fw-muted" style={{ cursor: 'pointer', fontSize: 12 }}>{sf(loc, 'versions')} ({versions.length})</summary>
            <div className="fw-history">{versions.map((r) => <div key={r.id} className="fw-history-row"><div><RuleLine rule={r} /><p>{sf(loc, 'since', { d: dayText(lang as L, r.effective_from.slice(0, 10)) })}{r.note ? ` · ${r.note}` : ''}</p></div></div>)}</div></details>}
        </div>;
      })}
    </Surface>
    <NewFund onCreated={(text) => { setMessage(text); onChanged(); }} />
  </div>;
}

function RuleEditor({ fundId, current, onCancel, onSaved }: { fundId: string; current: FundRule | null; onCancel: () => void; onSaved: (text: string) => void }) {
  const { loc } = useLanguage();
  const [draft, setDraft] = useState({
    employee_pct: String(current?.employee_pct ?? 0), levonis_pct: String(current?.levonis_pct ?? 100), reserve_pct: String(current?.reserve_pct ?? 0),
    employee_fixed_iqd: current?.employee_fixed_iqd == null ? '' : String(current.employee_fixed_iqd), basis: current?.basis ?? 'gross',
    expenses_from: current?.expenses_from ?? 'pool', approval_required: (current?.approval_required ?? 1) === 1, note: current?.note ?? '',
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sum = ['employee_pct', 'levonis_pct', 'reserve_pct'].reduce((t, k) => t + (Number(draft[k as 'employee_pct']) || 0), 0);
  const set = (k: keyof typeof draft) => (e: { target: { value: string } }) => setDraft((v) => ({ ...v, [k]: e.target.value }));
  const save = async () => {
    if (sum !== 100) { setError(sf(loc, 'sumMust', { n: sum })); return; }
    setBusy(true); setError(null);
    try {
      const r = await api.post<{ already: boolean; version: number }>(`${FUNDS_API}/funds/${encodeURIComponent(fundId)}/rules`, {
        employee_pct: Number(draft.employee_pct), levonis_pct: Number(draft.levonis_pct), reserve_pct: Number(draft.reserve_pct),
        employee_fixed_iqd: draft.employee_fixed_iqd.trim() === '' ? null : Number(draft.employee_fixed_iqd), basis: draft.basis,
        expenses_from: draft.expenses_from, approval_required: draft.approval_required, note: draft.note,
      });
      onSaved(r.already ? sf(loc, 'sameRule') : sf(loc, 'saved', { v: r.version }));
    } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  };
  const pctField = (k: 'employee_pct' | 'levonis_pct' | 'reserve_pct', label: SfKey) =>
    <Field label={sf(loc, label)}><input className="fw-input" type="number" inputMode="numeric" min={0} max={100} step={1} dir="ltr" value={draft[k]} onChange={set(k)} /></Field>;
  return <div className="fw-inline-editor" data-fund-rule-editor>
    <div className="fw-line-metrics">{pctField('employee_pct', 'employeePct')}{pctField('levonis_pct', 'levonisPct')}{pctField('reserve_pct', 'reservePct')}</div>
    {sum !== 100 && <p className="fw-missing" role="status">{sf(loc, 'sumMust', { n: sum })}</p>}
    <Field label={sf(loc, 'fixedIqd')}><input className="fw-input" type="number" inputMode="numeric" min={0} step={1} dir="ltr" value={draft.employee_fixed_iqd} onChange={set('employee_fixed_iqd')} /></Field>
    <Field label={sf(loc, 'basis')}><select className="fw-select" value={draft.basis} onChange={set('basis')}><option value="gross">{sf(loc, 'basisGross')}</option><option value="net">{sf(loc, 'basisNet')}</option></select></Field>
    <Field label={sf(loc, 'expensesFrom')}><select className="fw-select" value={draft.expenses_from} onChange={set('expenses_from')}><option value="pool">{sf(loc, 'fromPool')}</option><option value="levonis_share">{sf(loc, 'fromLevonis')}</option></select></Field>
    <label className="fw-chip"><input type="checkbox" checked={draft.approval_required} onChange={(e) => setDraft((v) => ({ ...v, approval_required: e.target.checked }))} />{sf(loc, 'approval')}</label>
    <Field label={sf(loc, 'note')}><input className="fw-input" maxLength={300} value={draft.note} onChange={set('note')} /></Field>
    {error && <div className="fw-error" role="alert">{error}</div>}
    <div className="fw-inline-editor-actions"><Button variant="ghost" onClick={onCancel}>{sf(loc, 'cancel')}</Button><Button variant="primary" busy={busy} onClick={save}>{sf(loc, 'saveVersion')}</Button></div>
  </div>;
}

function NewFund({ onCreated }: { onCreated: (text: string) => void }) {
  const { loc } = useLanguage();
  const [names, setNames] = useState({ name_ar: '', name_en: '', name_ckb: '' });
  const [request, setRequest] = useState(randomRequest);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ready = names.name_ar.trim() && names.name_en.trim() && names.name_ckb.trim();
  const create = async () => {
    setBusy(true); setError(null);
    try {
      await api.post(`${FUNDS_API}/funds`, { ...names, request_id: request });
      setNames({ name_ar: '', name_en: '', name_ckb: '' }); setRequest(randomRequest()); onCreated(sf(loc, 'created'));
    } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  };
  return <Surface title={sf(loc, 'newFund')} subtitle={sf(loc, 'newFundHint')}>
    <div className="fw-line-metrics" data-funds-new>
      <Field label={sf(loc, 'nameAr')}><input className="fw-input" dir="rtl" maxLength={80} value={names.name_ar} onChange={(e) => setNames((v) => ({ ...v, name_ar: e.target.value }))} /></Field>
      <Field label={sf(loc, 'nameEn')}><input className="fw-input" dir="ltr" maxLength={80} value={names.name_en} onChange={(e) => setNames((v) => ({ ...v, name_en: e.target.value }))} /></Field>
      <Field label={sf(loc, 'nameCkb')}><input className="fw-input" dir="rtl" maxLength={80} value={names.name_ckb} onChange={(e) => setNames((v) => ({ ...v, name_ckb: e.target.value }))} /></Field>
    </div>
    {error && <div className="fw-error" role="alert">{error}</div>}
    <div className="fw-inline-editor-actions" style={{ marginTop: 12 }}><Button variant="primary" busy={busy} disabled={!ready} onClick={create}><Plus size={16} aria-hidden />{sf(loc, 'createFund')}</Button></div>
  </Surface>;
}
