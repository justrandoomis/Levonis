/**
 * A CLOSED MONTH NEVER CHANGES (owner decision (b), 2026-12-14; money-fix stage F5; DECISIONS row 402;
 * docs/FINANCE-DECISIONS.md §2 as amended that day; migration 0269).
 *
 * The owner's rule, as this file applies it:
 *
 *   1. Closing a month stores its figures: the headline the owner's period report shows, each of its orders' own
 *      figures, and the dated lines of older closed months that landed in it (`finance_month_snapshots`, kind
 *      'closed'). Months closed before this code ran get theirs at the first close-snapshot run after the deploy —
 *      the figures of that run's day, never back-dated.
 *   2. With the owner's switch ON («تجميد الأشهر المغلقة», `ops:` row of admin_settings, default OFF), the owner's
 *      period reports («المال والأرباح» → /summary and everything built on it) read each order of a closed month at its
 *      stored figures. A later refund of such a sale, a cancel after its delivery, or any other later change of it (a
 *      wage recalculation, a pinned goods cost, an investor settlement, a report deduction) becomes ONE DATED LINE
 *      («استرجاع لبيع من شهر مغلق», «تغيّر في بيع من شهر مغلق»), worth exactly what the sale's figures moved since they
 *      were stored less the lines already written for it. THE LINES ARE WRITTEN, NOT COMPUTED AT READ TIME
 *      (finance_closed_month_lines, append-only, one key per event): the sweep (sweepClosedLines) finds the difference
 *      and writes it once, dated the event's own day when that falls after the close in a month still open, otherwise
 *      the day it is first found. A line counts in the open month of its day and is stored with that month when it
 *      closes; no line is ever dated in a closed month (the database refuses it: MONTH_CLOSED).
 *   3. While the sale's own month is still open, today's rule stands: a refund reduces its sale's period (§2).
 *   4. With the switch OFF every figure is exactly what it was before this stage, and the sweep does not run.
 *
 * What does NOT follow the switch: the journal (it books each refund on its own day already), the staff wages and the
 * investors' shares (their own rules: settled stays settled), and the report's detail tables (the orders, products,
 * sections and days still show each order as it is today; only the headline totals and the dated lines are frozen).
 *
 * Every reader tolerates a database without 0269: no table, no snapshot, no freeze.
 */
import type { OrderProfitBase } from './orderProfit';
import { newId } from './crypto';
import { baghdadDayOf } from './baghdadTime';
import { auditStatements } from './audit';

type Row = Record<string, unknown>;
const n = (v: unknown) => Number(v ?? 0);

/** The owner's switch. Not a SettingKey: operator state, like ops:finance_checks_alert. */
export const FREEZE_KEY = 'ops:finance_freeze_closed_months';

/** The figures of one order that the period headline adds up (the additive fields of the workspace's sumRows). */
export const ORDER_FIELDS = ['net_goods_iqd', 'refund_iqd', 'refunded_iqd', 'retained_revenue_iqd', 'cogs_iqd', 'gross_profit_iqd',
  'shipping_income_iqd', 'cod_tax_iqd', 'direct_cost_iqd', 'wages_iqd', 'materials_iqd', 'manual_direct_iqd', 'courier_fee_iqd',
  'payment_fee_iqd', 'contribution_profit_iqd', 'profit_basis_iqd', 'promotion_iqd', 'investor_iqd', 'owner_net_iqd', 'coupon_iqd',
  'price_protection_iqd', 'trade_in_credit_returned_iqd', 'net_after_report_adjustments_iqd'] as const;
/** The period's headline: the orders' sums and the overheads. */
export const HEADLINE_FIELDS = [...ORDER_FIELDS, 'orders_count', 'general_expenses_iqd', 'unallocated_promotion_iqd', 'service_income_iqd',
  'owner_period_net_iqd', 'owner_period_net_after_report_adjustments_iqd'] as const;

export type Figures = Record<string, number | null>;
export type BookLineKind = 'refund' | 'cancel' | 'change';
/** One dated line of a closed month's sale, written once (finance_closed_month_lines), counting in the open month of its day. */
export interface BookLine { event_key: string; day: string; order_id: string; sale_month: string; kind: BookLineKind; figures: string[]; delta: Figures }
export interface ClosedSnapshot {
  month: string; created_at: string;
  headline: Figures;
  /** Each order's own figures at the close, and the refund cases they already held. */
  orders: Record<string, { day: string; f: Figures; cases?: string[] }>;
  /** The dated lines of older closed months' sales that counted in this month (stored with it at its close). */
  lines: BookLine[];
}

export function pick(row: Row, fields: readonly string[]): Figures {
  const out: Figures = {};
  for (const f of fields) { const v = row[f]; out[f] = v === null ? null : v === undefined ? 0 : Number(v); }
  return out;
}
/** Adds figures field by field; an unknown (null) stays unknown, as the workspace's sums do. */
export function sumFigures(rows: Figures[], fields: readonly string[] = ORDER_FIELDS): Figures {
  const out: Figures = {};
  for (const f of fields) out[f] = rows.some((r) => r[f] === null) ? null : rows.reduce((v, r) => v + n(r[f]), 0);
  return out;
}
const zeros = (): Figures => Object.fromEntries(ORDER_FIELDS.map((f) => [f, 0])) as Figures;

const installedOnce = new WeakMap<object, true>();
/** Is migration 0269 there? Remembered once true. */
export async function closedBooksInstalled(db: D1Database): Promise<boolean> {
  if (installedOnce.has(db)) return true;
  const row = await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='finance_month_snapshots'").first();
  if (row) installedOnce.set(db, true);
  return !!row;
}

export interface FreezeState { on: boolean; changed_at: string | null; changed_by: string | null }
const OFF: FreezeState = { on: false, changed_at: null, changed_by: null };
/** The owner's switch: OFF unless the owner turned it on (and never on without 0269). One read, never cached. */
export async function freezeState(db: D1Database): Promise<FreezeState> {
  const got = await db.prepare("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='finance_month_snapshots') AS installed,(SELECT value FROM admin_settings WHERE key=?) AS value")
    .bind(FREEZE_KEY).first<{ installed: number; value: string | null }>();
  if (!got?.installed) return OFF;
  try {
    const v = got.value ? JSON.parse(got.value) as Row : null;
    return { on: v?.on === true, changed_at: typeof v?.at === 'string' ? v.at : null, changed_by: typeof v?.by === 'string' ? v.by : null };
  } catch { return OFF; }
}
/**
 * The switch as the period reports read it: remembered for a minute per database binding, so a report with the switch
 * OFF reads nothing for it (the first report of a minute pays one read beside its own first reads). The owner's own
 * change is seen at once by the isolate that made it; another isolate sees it within the minute.
 */
export const FREEZE_MEMO_MS = 60_000;
const freezeMemo = new WeakMap<object, { at: number; on: Promise<boolean> }>();
export function freezeOn(db: D1Database, now = Date.now()): Promise<boolean> {
  const got = freezeMemo.get(db);
  if (got && now - got.at < FREEZE_MEMO_MS) return got.on;
  const on = freezeState(db).then((f) => f.on, () => false);
  freezeMemo.set(db, { at: now, on });
  return on;
}
export async function setFreeze(db: D1Database, actor: string, on: boolean, audit: Row): Promise<FreezeState> {
  const at = new Date().toISOString();
  const { statements } = await auditStatements(db, actor, 'finance.freeze_closed_months', FREEZE_KEY, { on, authority: audit });
  await db.batch([
    db.prepare('INSERT INTO admin_settings(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').bind(FREEZE_KEY, JSON.stringify({ on, at, by: actor })),
    ...statements,
  ]);
  freezeMemo.set(db, { at: Date.now(), on: Promise.resolve(on) });
  return { on, changed_at: at, changed_by: actor };
}

function parseSnapshot(month: string, createdAt: string, json: string): ClosedSnapshot | null {
  try {
    const v = JSON.parse(json) as Row;
    return { month, created_at: createdAt, headline: (v.headline ?? {}) as Figures, orders: (v.orders ?? {}) as ClosedSnapshot['orders'], lines: Array.isArray(v.lines) ? v.lines as BookLine[] : [] };
  } catch { return null; }
}
/** Every closed month's stored figures, by month (an empty map without 0269). */
export async function closedSnapshots(db: D1Database): Promise<Map<string, ClosedSnapshot>> {
  const out = new Map<string, ClosedSnapshot>();
  if (!(await closedBooksInstalled(db))) return out;
  const rows = (await db.prepare("SELECT month,created_at,figures_json FROM finance_month_snapshots WHERE kind='closed' ORDER BY month").all<{ month: string; created_at: string; figures_json: string }>()).results ?? [];
  for (const r of rows) { const s = parseSnapshot(r.month, r.created_at, r.figures_json); if (s) out.set(r.month, s); }
  return out;
}

interface LineRow { event_key: string; order_id: string; sale_month: string; kind: BookLineKind; day: string; figures: string; delta_json: string; cases_json: string }
const LINE_COLUMNS = 'event_key,order_id,sale_month,kind,day,figures,delta_json,cases_json';
function parseLine(r: LineRow): BookLine & { cases: string[] } {
  let delta: Figures = {}, cases: string[] = [];
  try { delta = JSON.parse(r.delta_json) as Figures; } catch { /* json_valid CHECK */ }
  try { cases = JSON.parse(r.cases_json) as string[]; } catch { /* json_valid CHECK */ }
  return { event_key: r.event_key, day: r.day, order_id: r.order_id, sale_month: r.sale_month, kind: r.kind, figures: r.figures ? r.figures.split(',') : [], delta, cases };
}
/** The written lines dated in [from,to] (none without 0269). */
export async function linesIn(db: D1Database, r: { from: string; to: string }): Promise<BookLine[]> {
  if (!(await closedBooksInstalled(db))) return [];
  const rows = (await db.prepare(`SELECT ${LINE_COLUMNS} FROM finance_closed_month_lines WHERE day BETWEEN ? AND ? ORDER BY day,order_id,event_key`).bind(r.from, r.to).all<LineRow>().catch(() => ({ results: [] as LineRow[] }))).results ?? [];
  return rows.map((x) => { const { cases: _cases, ...line } = parseLine(x); return line; });
}

export interface FreezeView {
  /** One row per order the headline counts: a closed month's order at its stored figures, any other at today's. */
  orderRows: Figures[];
  /** The written lines dated in the period. */
  lines: BookLine[];
  /** The closed months (with stored figures) whose orders the period holds. */
  frozenMonths: string[];
}

/**
 * The period [from,to] read with closed months frozen. `bases` are the period's delivered orders as they are today.
 * Reads only what is stored and written: nothing here depends on the day it runs.
 */
export async function freezeView(db: D1Database, r: { from: string; to: string }, bases: OrderProfitBase[]): Promise<FreezeView> {
  const [snaps, lines] = await Promise.all([closedSnapshots(db), linesIn(db, r)]);
  const inRange = (day: string) => day >= r.from && day <= r.to;
  const frozen = new Map<string, { month: string; day: string; f: Figures }>();
  for (const s of snaps.values()) for (const [id, o] of Object.entries(s.orders)) frozen.set(id, { month: s.month, day: o.day, f: o.f });
  const orderRows: Figures[] = [], months = new Set<string>(), seen = new Set<string>();
  for (const b of bases) {
    seen.add(b.order_id);
    const fz = frozen.get(b.order_id);
    if (fz) { orderRows.push(fz.f); months.add(fz.month); } else orderRows.push(pick(b.totals as unknown as Row, ORDER_FIELDS));
  }
  // A closed month's sale that left «تم التوصيل» since (cancelled after delivery) still counts in its month, as stored.
  for (const [id, fz] of frozen) if (!seen.has(id) && inRange(fz.day)) { orderRows.push(fz.f); months.add(fz.month); }
  return { orderRows, lines, frozenMonths: [...months].sort() };
}

/** The headline of a frozen view: the order rows and the lines, with the period's overheads. */
export function frozenHeadline(view: FreezeView, totals: Row, truncated: boolean): Figures {
  const sums = sumFigures([...view.orderRows, ...view.lines.map((l) => l.delta)]);
  const overhead = n(totals.general_expenses_iqd) + n(totals.unallocated_promotion_iqd) - n(totals.service_income_iqd);
  return {
    ...sums,
    orders_count: view.orderRows.length,
    owner_period_net_iqd: sums.owner_net_iqd === null || truncated ? null : n(sums.owner_net_iqd) - overhead,
    owner_period_net_after_report_adjustments_iqd: sums.owner_net_iqd === null || truncated || sums.net_after_report_adjustments_iqd === null ? null : n(sums.net_after_report_adjustments_iqd) - overhead,
  };
}

// ───────────────────────────────────────── the sweep: finding a change once and writing it

/** The orders of these ids as the reports read them today (delivered ones only, after investors and report deductions). */
export type LiveOrders = (ids: string[]) => Promise<OrderProfitBase[]>;
export interface SweepResult { written: BookLine[]; checked: number; waiting: string[] }

/**
 * THE SWEEP: for each order of a stored closed month, today's figures against its stored figures plus the lines already
 * written for it; a difference becomes ONE new line. `full` checks every such order (once a day, and when the switch is
 * turned on); otherwise only the ones with a sign of an event (a refund case not yet counted, or a sale no longer
 * delivered that still counts). An order whose figure today is unknown (null) waits: nothing is guessed.
 *
 * Exactly once: a line's key is the order's next line number, so two runs that read the same figures write the same key
 * and the second insert does nothing; a run that reads after it sees the line and finds no difference.
 */
export async function sweepClosedLines(db: D1Database, actor: string, liveOf: LiveOrders, opts: { full: boolean; today: string }): Promise<SweepResult> {
  const out: SweepResult = { written: [], checked: 0, waiting: [] };
  if (!(await closedBooksInstalled(db))) return out;
  const [snaps, lineRows, periods] = await Promise.all([
    closedSnapshots(db),
    db.prepare(`SELECT ${LINE_COLUMNS} FROM finance_closed_month_lines ORDER BY order_id,event_key`).all<LineRow>().then((x) => x.results ?? []),
    db.prepare('SELECT month FROM accounting_periods').all<{ month: string }>().then((x) => new Set((x.results ?? []).map((p) => p.month))),
  ]);
  const frozen = new Map<string, { month: string; f: Figures; closedDay: string; cases: Set<string> }>();
  for (const s of snaps.values()) {
    const closedDay = baghdadDayOf(s.created_at) || s.created_at.slice(0, 10);
    for (const [id, o] of Object.entries(s.orders)) frozen.set(id, { month: s.month, f: o.f, closedDay, cases: new Set(o.cases ?? []) });
  }
  if (!frozen.size) return out;
  const prior = new Map<string, { count: number; deltas: Figures[] }>();
  for (const r of lineRows) {
    const l = parseLine(r), fz = frozen.get(l.order_id);
    const p = prior.get(l.order_id) ?? { count: 0, deltas: [] };
    p.count++; p.deltas.push(l.delta); prior.set(l.order_id, p);
    if (fz) for (const c of l.cases) fz.cases.add(c);
  }
  const events = (await db.prepare(`SELECT o.id,o.status,
      (SELECT json_group_array(json_object('c',f.case_id,'d',f.refunded_day)) FROM finance_refund_facts f WHERE f.order_id=o.id) AS refunds,
      (SELECT MAX(e.entry_day) FROM accounting_entries e WHERE e.source_type='order_cancel' AND e.source_id=o.id) AS cancel_day
    FROM orders o WHERE o.id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify([...frozen.keys()]))
    .all<{ id: string; status: string; refunds: string | null; cancel_day: string | null }>()).results ?? [];
  const stillCounts = (id: string) => { const fz = frozen.get(id)!; const now = sumFigures([fz.f, ...(prior.get(id)?.deltas ?? [])]); return ORDER_FIELDS.some((f) => n(now[f]) !== 0); };
  const due = events.map((e) => {
    let refunds: Array<{ c: string; d: string | null }> = [];
    try { refunds = (JSON.parse(e.refunds ?? '[]') as Array<{ c: string; d: string | null }>).filter((x) => x && x.c); } catch { /* a json_group_array is valid JSON */ }
    const fz = frozen.get(e.id)!;
    return { ...e, delivered: e.status === 'delivered', fresh: refunds.filter((x) => !fz.cases.has(x.c)) };
  }).filter((e) => opts.full || e.fresh.length > 0 || (!e.delivered && stillCounts(e.id)));
  out.checked = due.length;
  if (!due.length) return out;
  const live = new Map((await liveOf(due.filter((d) => d.delivered).map((d) => d.id))).map((b) => [b.order_id, b]));
  const statements: D1PreparedStatement[] = [];
  const at = new Date().toISOString();
  for (const e of due) {
    const fz = frozen.get(e.id)!, base = live.get(e.id);
    if (e.delivered && !base) continue;
    const now = base ? pick(base.totals as unknown as Row, ORDER_FIELDS) : zeros();
    const before = sumFigures([fz.f, ...(prior.get(e.id)?.deltas ?? [])]);
    // A figure unknown today that was known before: wait until it is known (the line would carry a guess).
    if (ORDER_FIELDS.some((f) => now[f] === null && before[f] !== null)) { out.waiting.push(e.id); continue; }
    const delta: Figures = {};
    for (const f of ORDER_FIELDS) delta[f] = now[f] === null || before[f] === null ? 0 : n(now[f]) - n(before[f]);
    const figures = ORDER_FIELDS.filter((f) => delta[f] !== 0);
    if (!figures.length) continue;
    const kind: BookLineKind = !e.delivered ? 'cancel' : e.fresh.length ? 'refund' : 'change';
    const eventDay = kind === 'cancel' ? e.cancel_day : kind === 'refund' ? e.fresh.map((x) => x.d ?? '').sort().pop() || null : null;
    // The event's own day when it falls after the close, in a month still open; otherwise the day it is found.
    const day = eventDay && eventDay >= fz.closedDay && eventDay <= opts.today && eventDay.slice(0, 7) > fz.month && !periods.has(eventDay.slice(0, 7)) ? eventDay : opts.today;
    const line: BookLine = { event_key: `${e.id}#${(prior.get(e.id)?.count ?? 0) + 1}`, day, order_id: e.id, sale_month: fz.month, kind, figures, delta };
    statements.push(db.prepare(`INSERT INTO finance_closed_month_lines(id,${LINE_COLUMNS},created_at,created_by)
        SELECT ?,?,?,?,?,?,?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM accounting_periods WHERE month=?) ON CONFLICT(event_key) DO NOTHING`)
      .bind(newId('fcl'), line.event_key, e.id, fz.month, kind, day, figures.join(','), JSON.stringify(delta), JSON.stringify(e.fresh.map((x) => x.c)), at, actor, day.slice(0, 7)));
    out.written.push(line);
  }
  // Each insert stands alone (a line refused by a month closed meanwhile is found again, dated the day it is found).
  for (let i = 0; i < statements.length; i += 50) {
    const res = await db.batch(statements.slice(i, i + 50));
    res.forEach((x, j) => { if ((x.meta?.changes ?? 0) === 0) out.written[i + j] = null as unknown as BookLine; });
  }
  out.written = out.written.filter(Boolean);
  return out;
}

// ───────────────────────────────────────── the stored months

const monthEnd = (month: string) => { const [y, m] = month.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); };
export const monthRange = (month: string) => ({ from: `${month}-01`, to: monthEnd(month) });
export const nextMonth = (month: string) => { const [y, m] = month.split('-').map(Number); return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`; };

/** What a month's figures computation gives back (the workspace's period read, frozen view forced). */
export interface MonthFigures { totals: Row; bases: OrderProfitBase[]; lines: BookLine[]; dayOf: (b: OrderProfitBase) => string }
export type ComputeMonth = (month: string) => Promise<MonthFigures>;

/** Writes the 'closed' snapshot of one closed month, once: its headline, its orders (with the refund cases they hold) and its lines. */
export async function writeClosedSnapshot(db: D1Database, month: string, actor: string, compute: ComputeMonth): Promise<boolean> {
  const got = await compute(month);
  const cases = new Map<string, string[]>();
  const ids = got.bases.map((b) => b.order_id);
  if (ids.length) {
    const rows = (await db.prepare('SELECT order_id,case_id FROM finance_refund_facts WHERE order_id IN (SELECT value FROM json_each(?)) ORDER BY case_id').bind(JSON.stringify(ids)).all<{ order_id: string; case_id: string }>()).results ?? [];
    for (const r of rows) { const list = cases.get(r.order_id) ?? []; list.push(r.case_id); cases.set(r.order_id, list); }
  }
  const figures = {
    version: 2, month,
    headline: pick(got.totals, HEADLINE_FIELDS),
    orders: Object.fromEntries(got.bases.map((b) => [b.order_id, { day: got.dayOf(b), f: pick(b.totals as unknown as Row, ORDER_FIELDS), cases: cases.get(b.order_id) ?? [] }])),
    lines: got.lines,
  };
  const res = await db.prepare("INSERT INTO finance_month_snapshots(id,month,kind,figures_json,created_at,created_by) VALUES (?,?,'closed',?,?,?) ON CONFLICT(month,kind) DO NOTHING")
    .bind(newId('fms'), month, JSON.stringify(figures), new Date().toISOString(), actor).run();
  return (res.meta?.changes ?? 0) > 0;
}

/** A month whose store failed: how often, when last, and the first words of why. Owner-only (admin_settings ops: row). */
export const FAILURES_KEY = 'ops:finance_close_snapshot_failures';
export const MAX_SNAPSHOT_ATTEMPTS = 3;
export const SNAPSHOT_BACKOFF_MS = 24 * 3600_000;
export interface SnapshotFailure { count: number; last_at: string; error: string }
export async function snapshotFailures(db: D1Database): Promise<Record<string, SnapshotFailure>> {
  const got = await db.prepare('SELECT value FROM admin_settings WHERE key=?').bind(FAILURES_KEY).first<{ value: string }>().catch(() => null);
  try { const v = got?.value ? JSON.parse(got.value) as Record<string, SnapshotFailure> : {}; return v && typeof v === 'object' ? v : {}; } catch { return {}; }
}
/** The closed months that have no stored figures yet, oldest first. */
export async function missingClosedMonths(db: D1Database): Promise<string[]> {
  if (!(await closedBooksInstalled(db))) return [];
  return ((await db.prepare("SELECT p.month FROM accounting_periods p WHERE NOT EXISTS(SELECT 1 FROM finance_month_snapshots s WHERE s.month=p.month AND s.kind='closed') ORDER BY p.month").all<{ month: string }>()).results ?? []).map((r) => r.month);
}

export interface CloseRunResult { written: string[]; failed: string[]; backed_off: string[]; waiting: number }
/**
 * THE CLOSE-SNAPSHOT RUN: closed months without stored figures get them, oldest first, at most `max` attempts a run
 * (`months` limits it to those months: the close stores only the month it closes). A month that fails is remembered and
 * the run moves on to the next one; after MAX_SNAPSHOT_ATTEMPTS failures it is tried again only once a day (or when the
 * owner presses «خزّن الآن»: `force`), and the owner's screen names it. Months closed before this deploy are stored at
 * the first run after it, as of that day.
 */
export async function runCloseSnapshots(db: D1Database, actor: string, compute: ComputeMonth,
  opts: { max?: number; months?: string[]; force?: boolean; now?: number } = {}): Promise<CloseRunResult> {
  const out: CloseRunResult = { written: [], failed: [], backed_off: [], waiting: 0 };
  if (!(await closedBooksInstalled(db))) return out;
  const now = opts.now ?? Date.now(), max = opts.max ?? 12;
  const missing = (await missingClosedMonths(db)).filter((m) => !opts.months || opts.months.includes(m));
  if (!missing.length) return out;
  const failures = await snapshotFailures(db);
  let attempts = 0, changed = false;
  for (const month of missing) {
    const f = failures[month];
    if (!opts.force && f && f.count >= MAX_SNAPSHOT_ATTEMPTS && now - Date.parse(f.last_at) < SNAPSHOT_BACKOFF_MS) { out.backed_off.push(month); continue; }
    if (attempts >= max) break;
    attempts++;
    try {
      await writeClosedSnapshot(db, month, actor, compute);
      out.written.push(month);
      if (f) { delete failures[month]; changed = true; }
    } catch (e) {
      failures[month] = { count: (f?.count ?? 0) + 1, last_at: new Date(now).toISOString(), error: (e instanceof Error ? e.message : String(e)).slice(0, 160) };
      out.failed.push(month); changed = true;
    }
  }
  if (changed) await db.prepare('INSERT INTO admin_settings(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').bind(FAILURES_KEY, JSON.stringify(failures)).run();
  out.waiting = missing.length - out.written.length;
  return out;
}

/**
 * THE BASELINE: each month's headline as the owner's screens show it now, written once per month and never changed
 * (an existing month is skipped). The row of the month it is taken in also holds each person's balances.
 */
export async function writeBaseline(db: D1Database, actor: string, months: string[], compute: (month: string) => Promise<Row>, people: () => Promise<unknown[]>, thisMonth: string): Promise<{ written: string[]; skipped: string[] }> {
  const have = new Set(((await db.prepare("SELECT month FROM finance_month_snapshots WHERE kind='baseline'").all<{ month: string }>()).results ?? []).map((r) => r.month));
  const written: string[] = [], skipped: string[] = [];
  for (const month of months) {
    if (have.has(month)) { skipped.push(month); continue; }
    const totals = await compute(month);
    const figures: Row = { version: 1, month, headline: pick(totals, HEADLINE_FIELDS) };
    if (month === thisMonth) figures.people = await people();
    const res = await db.prepare("INSERT INTO finance_month_snapshots(id,month,kind,figures_json,created_at,created_by) VALUES (?,?,'baseline',?,?,?) ON CONFLICT(month,kind) DO NOTHING")
      .bind(newId('fms'), month, JSON.stringify(figures), new Date().toISOString(), actor).run();
    ((res.meta?.changes ?? 0) > 0 ? written : skipped).push(month);
  }
  return { written, skipped };
}

/** The stored rows, for the owner's screen: month, kind, when and the headline (people only on request). */
export async function listSnapshots(db: D1Database): Promise<Array<{ month: string; kind: string; created_at: string; created_by: string; headline: Figures; people_count: number; lines: number }>> {
  if (!(await closedBooksInstalled(db))) return [];
  const rows = (await db.prepare('SELECT month,kind,created_at,created_by,figures_json FROM finance_month_snapshots ORDER BY month DESC,kind').all<{ month: string; kind: string; created_at: string; created_by: string; figures_json: string }>()).results ?? [];
  return rows.map((r) => {
    let v: Row = {};
    try { v = JSON.parse(r.figures_json) as Row; } catch { /* a stored row is valid JSON (CHECK); never throw on a read */ }
    return { month: r.month, kind: r.kind, created_at: r.created_at, created_by: r.created_by, headline: (v.headline ?? {}) as Figures,
      people_count: Array.isArray(v.people) ? v.people.length : 0, lines: Array.isArray(v.lines) ? v.lines.length : 0 };
  });
}
