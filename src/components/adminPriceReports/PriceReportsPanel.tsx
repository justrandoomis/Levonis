import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import VariantImg from '../ui/VariantImg';
import { Link2, RefreshCw, X } from 'lucide-react';
import { useLanguage } from '../../LanguageContext';
import { api, ApiError } from '../../lib/api';
import { formatMoney, formatSignedMoney } from '../../lib/money';
import { toast } from '../../lib/toastStore';
import { Button } from '../ui/Button';
import {
  ConfirmAction,
  DataView,
  DetailPane,
  FilterChips,
  PageHeader,
  SearchInput,
  SortSelect,
  SplitView,
  StatusPill,
  StatusTabs,
  Toolbar,
  say,
  type DataColumn,
} from '../adminKit';
import {
  REPORT_STATES,
  ageText,
  composeNote,
  dateText,
  gapTone,
  groupByProduct,
  isReportId,
  listQuery,
  parseNote,
  priceMoved,
  signedPercent,
  stillCheaper,
  type AdminPriceReport,
  type ListQuery,
  type ProductGroup,
  type RejectReason,
  type ReportState,
  type StateCounts,
  type StateFilter,
} from './model';
import { refreshPriceReportsBadge } from './reportsBadge';
import { BulkSheet, ReportDetail, STATE_TONE, type BulkKind, type DetailContext } from './ReportDetail';
import { W, fill, type WordKey } from './words';

/**
 * «شكاوى الأسعار» — the admin's queue of «لكيتها أرخص» reports (tab `price_reports`), rebuilt in the
 * admin kit (2026-12-14, docs/ADMIN_DESIGN.md). The detail and the reject / bulk sheet are in
 * ./ReportDetail.tsx; the pure rules in ./model.ts; the words in ./words.ts.
 *
 * WHAT THE SCREEN IS FOR. Answering "where are we being beaten, and by how much" on one screen: status
 * tabs with counts, a search that finds the report id the Telegram message names, sort by the gap, a
 * «حسب المنتج» view, and a detail that puts our price THEN (frozen at filing), NOW and THEIRS side by
 * side with the way to act: the product page and the price editor.
 *
 * THE TWO PRICES. `our_price_iqd` is frozen when the customer files; `product.price_now_iqd` is what the
 * catalogue charges today. Since 2026-12-14 both come from ONE expression on the server
 * (worker/routes/priceReports.ts `priceNowSql`), so «تغيّر سعرنا» shows only when the price really moved.
 *
 * THE LINK IS TEXT, NOT A FETCH. The competitor's address is an `<a>` the admin may open, with
 * `rel="noreferrer noopener"` (CompetitorLink below) so the competitor never learns which admin of which
 * shop clicked. This screen never requests it, never previews it, never draws its favicon.
 *
 * WHAT IS NOT HERE. A cost or a margin: every admin, assistants too, reaches this route. A message to
 * the customer: a report is a record, not a conversation (owner decision pending).
 */

type Sort = ListQuery['sort'];

const GAP_STEPS = [5, 10, 20] as const;
const DAY_STEPS = [7, 30, 90] as const;

/** A sentence for a failed request — in the reader's language, never the server's raw text. */
function errText(e: unknown, loc: DetailContext['loc'], fallback: WordKey = 'errSave'): string {
  const status = e instanceof ApiError ? e.status : 0;
  const code = e instanceof ApiError ? e.code : '';
  const k: WordKey =
    code === 'REPORT_CHANGED' ? 'errChanged' : status === 404 ? 'errGone' : status === 403 ? 'errForbidden' : status === 429 ? 'errBusy' : fallback;
  return say(loc, W[k]);
}

/** The competitor's address: opened only by the admin's own press, never fetched by this app. */
export function CompetitorLink({ url, label, className }: { url: string; label: React.ReactNode; className?: string }) {
  return (
    <a className={className} href={url} target="_blank" rel="noreferrer noopener" title={url}>
      {label}
    </a>
  );
}

export default function PriceReportsPanel() {
  const { lang, loc } = useLanguage();
  const w = useCallback((k: WordKey) => say(loc, W[k]), [loc]);
  const money = (n: number | null | undefined) => formatMoney(n, lang);
  const stateLabel = (s: StateFilter) => w(s);
  // The house rule: the English name wherever the reader is not on Arabic; each falls back to the other.
  const productName = (p: { name_ar: string; name_en: string }) => (lang === 'ar' ? p.name_ar || p.name_en : p.name_en || p.name_ar);
  const reporterName = (r: AdminPriceReport) => r.reported_by.name || r.reported_by.username || r.reported_by.id;

  // ------------------------------------------------------------ filters
  const [state, setState] = useState<StateFilter>('new');
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<Sort>('new');
  const [minGap, setMinGap] = useState(0);
  const [since, setSince] = useState(0);
  const [product, setProduct] = useState<{ id: string; name: string } | null>(null);
  const [extras, setExtras] = useState<string[]>([]);
  const [grouped, setGrouped] = useState(false);

  // ------------------------------------------------------------ data
  const [rows, setRows] = useState<AdminPriceReport[] | null>(null);
  const [counts, setCounts] = useState<StateCounts | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const seq = useRef(0);

  // ------------------------------------------------------------ detail + selection
  const [openId, setOpenId] = useState<string | null>(null);
  /** The open report as last seen — kept when a decision moves it out of the current tab, and for a
   *  deep-linked report that is not in the list. */
  const [pinned, setPinned] = useState<AdminPriceReport | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  /** Notes being typed, per report — they survive a refresh of the list. */
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [bulk, setBulk] = useState<{ kind: BulkKind; reports: AdminPriceReport[] } | null>(null);

  const queryText = listQuery({ state, q, sort, minGap, since, product: product?.id ?? '' });

  const load = useCallback(async () => {
    const mine = ++seq.current;
    setLoading(true);
    try {
      const d = await api.get<{ reports: AdminPriceReport[]; counts?: StateCounts }>(`/api/admin/price-reports?${queryText}`);
      if (mine !== seq.current) return;
      setRows(d.reports);
      setCounts(d.counts ?? null);
      setError(null);
    } catch (e) {
      if (mine !== seq.current) return;
      // A refusal's raw sentence never reaches the screen: the kit's error state, in our words.
      setError(e instanceof ApiError && e.status >= 400 && e.status < 500 && ![401, 403, 404].includes(e.status) ? new ApiError(e.status, w('errLoad')) : e);
    } finally {
      if (mine === seq.current) setLoading(false);
    }
  }, [queryText, w]);

  useEffect(() => {
    void load();
  }, [load]);

  // The selection belongs to the rows on screen.
  useEffect(() => setSelected(new Set()), [queryText]);

  // «?tab=price_reports&report=<id>» — the Telegram message's link opens the report, whatever its state.
  useEffect(() => {
    const url = new URL(window.location.href);
    const id = url.searchParams.get('report');
    if (!isReportId(id)) return;
    url.searchParams.delete('report');
    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
    void (async () => {
      try {
        const d = await api.get<{ reports: AdminPriceReport[] }>(`/api/admin/price-reports?state=all&id=${encodeURIComponent(id)}`);
        const found = d.reports[0];
        if (!found) {
          toast.error(fill(say(loc, W.errNotFoundLink), { id }));
          return;
        }
        setState(found.state);
        setPinned(found);
        setOpenId(found.id);
      } catch (e) {
        toast.error(errText(e, loc, 'errLoad'));
      }
    })();
    // Once, on arrival.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // An id typed into search is looked up across every state, and opened when it is the only match.
  const onSearch = (v: string) => {
    setQ(v);
    if (/^prep_[\w-]+$/i.test(v.trim())) setState('all');
  };
  useEffect(() => {
    const id = q.trim();
    if (rows && rows.length === 1 && rows[0].id === id) {
      setPinned(rows[0]);
      setOpenId(id);
    }
  }, [rows, q]);

  // ------------------------------------------------------------ what is shown
  const shown = useMemo(() => {
    let list = rows;
    if (list && extras.includes('cheaper')) list = list.filter(stillCheaper);
    if (list && extras.includes('link')) list = list.filter((r) => !!r.url);
    return list;
  }, [rows, extras]);
  const groups = useMemo(() => (shown ? groupByProduct(shown) : null), [shown]);
  const open = (openId && (rows?.find((r) => r.id === openId) ?? (pinned?.id === openId ? pinned : null))) || null;
  const filtered = !!(q || minGap || since || product || extras.length);

  const openReport = (r: AdminPriceReport) => {
    setPinned(r);
    setOpenId(r.id);
  };

  // ------------------------------------------------------------ the decision (the one write)
  async function send(report: AdminPriceReport, next: ReportState | null, adminNote: string): Promise<AdminPriceReport> {
    await api.patch(`/api/admin/price-reports/${report.id}`, next === null ? { adminNote } : { state: next, adminNote });
    if (next === null) return { ...report, admin_note: adminNote };
    const stamped = next !== 'new';
    return {
      ...report,
      state: next,
      admin_note: adminNote,
      reviewed_at: stamped ? new Date().toISOString() : null,
      reviewed_by: stamped ? report.reviewed_by : null,
      reviewed_by_name: stamped ? say(loc, ['أنت', 'You', 'تۆ']) : null,
    };
  }

  const afterWrite = (updated: AdminPriceReport[]) => {
    setRows((list) => list && list.map((r) => updated.find((u) => u.id === r.id) ?? r));
    setPinned((p) => (p ? (updated.find((u) => u.id === p.id) ?? p) : p));
    setNotes((n) => {
      const next = { ...n };
      for (const u of updated) delete next[u.id];
      return next;
    });
    void load();
    void refreshPriceReportsBadge();
  };

  /** A state change from the detail, after its confirm step; a failure stays in the dialog, in our words. */
  async function decide(report: AdminPriceReport, next: ReportState) {
    const draft = notes[report.id] ?? parseNote(report.admin_note).text;
    try {
      const updated = await send(report, next, composeNote(null, draft));
      afterWrite([updated]);
      toast.success(fill(w('savedAs'), { state: stateLabel(next) }));
    } catch (e) {
      throw new Error(errText(e, loc));
    }
  }

  /** «حفظ الملاحظة» — the note alone; the state and its stamp stay as they are (PATCH without `state`). */
  async function saveNote(report: AdminPriceReport) {
    const { reason } = parseNote(report.admin_note);
    try {
      const updated = await send(report, null, composeNote(reason, notes[report.id] ?? ''));
      afterWrite([updated]);
      toast.success(w('noteSaved'));
    } catch (e) {
      toast.error(errText(e, loc));
    }
  }

  /**
   * Reject (one or several) or bulk «روجعت». One report: its PATCH. Several: ONE request
   * (POST /api/admin/price-reports/bulk, round 2), so each customer hears once however many of their reports
   * are in it; the answer says per report whether it saved, and the failed ones stay selected.
   */
  async function runBulk(kind: BulkKind, reports: AdminPriceReport[], reason: RejectReason | null, text: string, onProgress: (done: number) => void) {
    const done: AdminPriceReport[] = [];
    const failed: string[] = [];
    const adminNote = composeNote(kind === 'rejected' ? reason : null, text);
    if (reports.length === 1) {
      try {
        done.push(await send(reports[0], kind, adminNote));
      } catch {
        failed.push(reports[0].id);
      }
      onProgress(1);
    } else {
      try {
        const res = await api.post<{ results: Array<{ id: string; ok: boolean }> }>('/api/admin/price-reports/bulk', {
          ids: reports.map((r) => r.id),
          state: kind,
          adminNote,
        });
        const ok = new Set((res.results ?? []).filter((r) => r.ok).map((r) => r.id));
        const at = new Date().toISOString();
        for (const report of reports) {
          if (ok.has(report.id)) {
            done.push({ ...report, state: kind, admin_note: adminNote, reviewed_at: at, reviewed_by_name: say(loc, ['أنت', 'You', 'تۆ']) });
          } else failed.push(report.id);
        }
      } catch {
        failed.push(...reports.map((r) => r.id));
      }
      onProgress(reports.length);
    }
    if (done.length) {
      afterWrite(done);
      toast.success(reports.length === 1 ? fill(w('savedAs'), { state: stateLabel(kind) }) : fill(w('bulkDone'), { n: done.length }));
    }
    setSelected(new Set(failed));
    return failed;
  }

  const showProduct = (p: { id: string | null; name_ar: string; name_en: string }) => {
    if (!p.id) return;
    setProduct({ id: p.id, name: productName(p) });
    setGrouped(false);
    setState('all');
    setOpenId(null);
  };

  // ------------------------------------------------------------ columns
  const thumb = (src: string | null | undefined) =>
    src ? <VariantImg className="adm-pr-thumb" sizes="36px" src={src} alt="" width={36} height={36} loading="lazy" decoding="async" /> : <span className="adm-pr-thumb" aria-hidden="true" />;

  const compact = !!open && !grouped;
  const columns: DataColumn<AdminPriceReport>[] = [
    {
      id: 'product',
      header: w('product'),
      card: 'title',
      cell: (r) => (
        <span className="adm-pr-prod">
          {thumb(r.product.image)}
          <span className="adm-clamp2">{productName(r.product) || w('productGone')}</span>
        </span>
      ),
    },
    {
      id: 'gap',
      header: w('gap'),
      numeric: true,
      width: '7.5rem',
      cell: (r) => (
        <span className="adm-pr-gap" data-tone={gapTone(r.gap_iqd)}>
          <bdi dir="ltr">{signedPercent(r.gap_percent)}</bdi>
          <small>
            <bdi dir="ltr">{formatSignedMoney(r.gap_iqd, lang)}</bdi>
          </small>
        </span>
      ),
    },
    { id: 'theirs', header: w('theirs'), numeric: true, width: '8.5rem', tableHidden: compact, cell: (r) => <bdi dir="ltr">{money(r.their_price_iqd)}</bdi> },
    {
      id: 'ours',
      header: compact ? w('oursNow') : w('ours'),
      numeric: true,
      width: '9.5rem',
      cell: (r) =>
        priceMoved(r) ? (
          <span className="adm-pr-then">
            <s>
              <bdi dir="ltr">{money(r.our_price_iqd)}</bdi>
            </s>
            <bdi dir="ltr">{money(r.product.price_now_iqd)}</bdi>
          </span>
        ) : (
          <bdi dir="ltr">{money(r.product.price_now_iqd ?? r.our_price_iqd)}</bdi>
        ),
    },
    {
      id: 'seller',
      header: w('seller'),
      card: 'meta',
      tableHidden: compact,
      cell: (r) => (
        <span className="adm-pr-seller">
          <span className="adm-trunc">{r.seller_name || w('noSeller')}</span>
          {!!r.url && <Link2 className="adm-pr-ico" role="img" aria-label={w('link')} />}
        </span>
      ),
    },
    { id: 'reporter', header: w('reporter'), card: 'hidden', tableHidden: compact, cell: (r) => <span className="adm-trunc">{reporterName(r)}</span> },
    { id: 'age', header: w('age'), card: 'meta', width: '7rem', tableHidden: compact, cell: (r) => <time dateTime={r.created_at}>{ageText(r.created_at, loc)}</time> },
    { id: 'state', header: w('status'), card: 'badge', width: '8rem', cell: (r) => <StatusPill tone={STATE_TONE[r.state]}>{stateLabel(r.state)}</StatusPill> },
  ];

  const groupColumns: DataColumn<ProductGroup>[] = [
    {
      id: 'product',
      header: w('product'),
      card: 'title',
      cell: (g) => (
        <span className="adm-pr-prod">
          {thumb(g.image)}
          <span className="adm-clamp2">{productName(g) || w('productGone')}</span>
        </span>
      ),
    },
    {
      id: 'count',
      header: w('reports'),
      numeric: true,
      width: '7rem',
      cell: (g) => (
        <span>
          <bdi dir="ltr">{g.count}</bdi>
          {g.open > 0 && (
            <small className="adm-muted">
              {' · '}
              {w('openCount')} <bdi dir="ltr">{g.open}</bdi>
            </small>
          )}
        </span>
      ),
    },
    {
      id: 'widest',
      header: w('widest'),
      numeric: true,
      width: '7rem',
      cell: (g) => (
        <span className="adm-pr-gap" data-tone={gapTone(g.widest ?? 0)}>
          <bdi dir="ltr">{signedPercent(g.widest)}</bdi>
        </span>
      ),
    },
    { id: 'lowest', header: w('lowestTheirs'), numeric: true, width: '9rem', cell: (g) => <bdi dir="ltr">{money(g.lowestTheirs)}</bdi> },
    { id: 'now', header: w('oursNow'), numeric: true, width: '9rem', cell: (g) => (g.priceNow === null ? w('needsPricing') : <bdi dir="ltr">{money(g.priceNow)}</bdi>) },
    { id: 'latest', header: w('latest'), card: 'meta', width: '7rem', cell: (g) => <time dateTime={g.newest}>{ageText(g.newest, loc)}</time> },
  ];

  // ------------------------------------------------------------ the detail's footer
  const confirmBtn = (report: AdminPriceReport, next: ReportState, qk: WordKey, whyK: WordKey, labelK: WordKey, variant: 'ghost' | 'secondary' | 'primary') => (
    <ConfirmAction
      key={next}
      title={w(qk)}
      consequence={`${w(whyK)} ${next === 'new' ? w('customerNotToldReopen') : w('customerTold')}`}
      confirmLabel={w(labelK)}
      onConfirm={() => decide(report, next)}
      errorText={(e) => (e instanceof Error ? e.message : w('errSave'))}
    >
      {(ask) => (
        <Button variant={variant} className={variant === 'primary' ? 'adm-primary' : undefined} onClick={ask} data-decide={next}>
          {w(labelK)}
        </Button>
      )}
    </ConfirmAction>
  );

  const decisionBar = (report: AdminPriceReport) => (
    <>
      {report.state !== 'new' && confirmBtn(report, 'new', 'reopenQ', 'reopenWhy', 'reopen', 'ghost')}
      {report.state !== 'rejected' && (
        <Button variant="secondary" onClick={() => setBulk({ kind: 'rejected', reports: [report] })} data-decide="rejected">
          {w('reject')}
        </Button>
      )}
      {report.state !== 'reviewed' && confirmBtn(report, 'reviewed', 'reviewedQ', 'reviewedWhy', 'markReviewed', 'secondary')}
      {report.state !== 'actioned' && confirmBtn(report, 'actioned', 'actionedQ', 'actionedWhy', 'markActioned', 'primary')}
    </>
  );

  const ctx: DetailContext = {
    w,
    loc,
    lang,
    money,
    productName,
    reporterName,
    stateLabel,
    draftOf: (r) => notes[r.id] ?? parseNote(r.admin_note).text,
    setDraft: (id, v) => setNotes((n) => ({ ...n, [id]: v })),
    saveNote,
    openReport,
    showProduct,
    searchReporter: (r) => {
      setProduct(null);
      setState('all');
      setOpenId(null);
      setQ(r.reported_by.username || r.reported_by.name);
    },
    competitorLink: (url, label) => <CompetitorLink className="adm-pr-link" url={url} label={label} />,
  };

  // ------------------------------------------------------------ the screen
  const statusOptions = [...REPORT_STATES, 'all' as const].map((s) => ({ id: s, label: stateLabel(s), count: counts ? counts[s] : undefined }));
  const emptyText = { title: w('none'), description: filtered ? w('noneFiltered') : state === 'new' ? w('noneNew') : undefined };
  const picked = () => (shown ?? []).filter((r) => selected.has(r.id));

  const list = grouped ? (
    <DataView
      label={w('groups')}
      rows={groups}
      rowKey={(g) => g.productId}
      loading={loading}
      error={error}
      onRetry={() => void load()}
      columns={groupColumns}
      rowLabel={(g) => productName(g)}
      onRowClick={(g) => showProduct({ id: g.productId.startsWith('?') ? null : g.productId, name_ar: g.name_ar, name_en: g.name_en })}
      empty={emptyText}
    />
  ) : (
    <DataView
      label={w('list')}
      rows={shown}
      rowKey={(r) => r.id}
      loading={loading}
      error={error}
      onRetry={() => void load()}
      columns={columns}
      rowLabel={(r) => productName(r.product)}
      onRowClick={openReport}
      activeKey={openId}
      selection={{
        selected,
        onChange: setSelected,
        actions: (
          <>
            <Button size="sm" variant="secondary" onClick={() => setBulk({ kind: 'reviewed', reports: picked() })}>
              {w('bulkReviewed')}
            </Button>
            <Button size="sm" variant="secondary" onClick={() => setBulk({ kind: 'rejected', reports: picked() })}>
              {w('bulkReject')}
            </Button>
          </>
        ),
      }}
      empty={emptyText}
    />
  );

  return (
    <div className="adm-pr adm-stack" data-price-reports>
      <PageHeader
        title={w('title')}
        subtitle={
          <>
            {counts && (
              <b className="adm-pr-waiting">
                <bdi dir="ltr">{counts.new}</bdi> {w('waiting')}
              </b>
            )}
            {w('subtitle')}
          </>
        }
        actions={
          <Button variant="secondary" size="sm" icon={<RefreshCw aria-hidden="true" />} onClick={() => load()} loading={loading && rows !== null}>
            {w('refresh')}
          </Button>
        }
      />

      <Toolbar label={w('filters')}>
        <StatusTabs label={w('status')} value={state} onChange={(s) => setState(s as StateFilter)} options={statusOptions} />
        <SearchInput value={q} onChange={onSearch} placeholder={w('search')} />
        <SortSelect
          label={w('sort')}
          value={sort}
          onChange={(s) => setSort(s as Sort)}
          options={[
            { id: 'new', label: w('sortNew') },
            { id: 'old', label: w('sortOld') },
            { id: 'gap_pct', label: w('sortGapPct') },
            { id: 'gap_iqd', label: w('sortGapIqd') },
          ]}
        />
      </Toolbar>

      <div className="adm-pr-filters">
        <FilterChips
          label={w('gapSize')}
          value={minGap ? String(minGap) : ''}
          onChange={(v) => setMinGap(Number(v) || 0)}
          options={GAP_STEPS.map((n) => ({ id: String(n), label: fill(w('gapAtLeast'), { n }) }))}
        />
        <FilterChips
          label={w('date')}
          value={since ? String(since) : ''}
          onChange={(v) => setSince(Number(v) || 0)}
          options={DAY_STEPS.map((n) => ({ id: String(n), label: n === 7 ? w('lastWeek') : fill(w('lastDays'), { n }) }))}
        />
        <FilterChips
          label={w('more')}
          multiple
          value={extras}
          onChange={(v) => setExtras(v as string[])}
          options={[
            { id: 'cheaper', label: w('stillCheaper') },
            { id: 'link', label: w('hasLink') },
          ]}
        />
        <FilterChips label={w('view')} value={grouped ? 'product' : ''} onChange={(v) => setGrouped(v === 'product')} options={[{ id: 'product', label: w('byProduct') }]} />
        {product && (
          <button type="button" className="adm-chip adm-pr-on" aria-label={`${fill(w('productFilter'), { name: product.name })} — ${w('clearProduct')}`} onClick={() => setProduct(null)}>
            <span className="adm-trunc">{fill(w('productFilter'), { name: product.name })}</span>
            <X aria-hidden="true" />
          </button>
        )}
        {filtered && (
          <Button variant="ghost" size="sm" onClick={() => { setQ(''); setMinGap(0); setSince(0); setProduct(null); setExtras([]); }}>
            {w('clearFilters')}
          </Button>
        )}
      </div>

      <SplitView
        open={compact}
        list={list}
        detail={
          <DetailPane
            open={compact}
            onClose={() => setOpenId(null)}
            title={open ? productName(open.product) || w('report') : ''}
            subtitle={
              open ? (
                <>
                  <bdi dir="ltr">{open.id}</bdi> · <time dateTime={open.created_at}>{dateText(open.created_at, lang)}</time>
                </>
              ) : undefined
            }
            footer={open ? decisionBar(open) : undefined}
          >
            {open && <ReportDetail key={open.id} report={open} ctx={ctx} />}
          </DetailPane>
        }
      />

      <BulkSheet request={bulk} onClose={() => setBulk(null)} run={runBulk} w={w} />
    </div>
  );
}
