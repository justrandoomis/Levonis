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
 *      stored figures. A later refund of such a sale, a cancel after its delivery, or any other later change of it
 *      becomes ONE DATED LINE in the open month of the event («استرجاع لبيع من شهر مغلق»), worth exactly what the sale's
 *      figures moved since they were stored (less what older closed months already carried).
 *   3. While the sale's own month is still open, today's rule stands: a refund reduces its sale's period (§2).
 *   4. With the switch OFF every figure is exactly what it was before this stage.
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
/** One dated line of a closed month's sale, landing in the open month of its event. */
export interface BookLine { day: string; order_id: string; sale_month: string; kind: BookLineKind; delta: Figures; stored?: boolean }
export interface ClosedSnapshot {
  month: string; created_at: string;
  headline: Figures;
  orders: Record<string, { day: string; f: Figures }>;
  /** The lines of older closed months' sales that landed in this month when it closed. */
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

const installedOnce = new WeakMap<object, true>();
/** Is migration 0269 there? Remembered once true. */
export async function closedBooksInstalled(db: D1Database): Promise<boolean> {
  if (installedOnce.has(db)) return true;
  const row = await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='finance_month_snapshots'").first();
  if (row) installedOnce.set(db, true);
  return !!row;
}

export interface FreezeState { on: boolean; changed_at: string | null; changed_by: string | null }
/** The owner's switch: OFF unless the owner turned it on (and never on without 0269). */
export async function freezeState(db: D1Database): Promise<FreezeState> {
  // ONE read (it starts beside the period's first reads, so it costs the summary no round trip of its own).
  const got = await db.prepare("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='finance_month_snapshots') AS installed,(SELECT value FROM admin_settings WHERE key=?) AS value")
    .bind(FREEZE_KEY).first<{ installed: number; value: string | null }>();
  if (!got?.installed) return { on: false, changed_at: null, changed_by: null };
  const raw = got.value;
  try {
    const v = raw ? JSON.parse(raw) as Row : null;
    return { on: v?.on === true, changed_at: typeof v?.at === 'string' ? v.at : null, changed_by: typeof v?.by === 'string' ? v.by : null };
  } catch { return { on: false, changed_at: null, changed_by: null }; }
}
export async function setFreeze(db: D1Database, actor: string, on: boolean, audit: Row): Promise<FreezeState> {
  const at = new Date().toISOString();
  const { statements } = await auditStatements(db, actor, 'finance.freeze_closed_months', FREEZE_KEY, { on, authority: audit });
  await db.batch([
    db.prepare('INSERT INTO admin_settings(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').bind(FREEZE_KEY, JSON.stringify({ on, at, by: actor })),
    ...statements,
  ]);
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

/** The orders of these ids as the reports read them today (delivered, after investors and report deductions). */
export type LiveOrders = (ids: string[]) => Promise<OrderProfitBase[]>;

export interface FreezeView {
  /** One row per order the headline counts: a closed month's order at its stored figures, any other at today's. */
  orderRows: Figures[];
  /** The dated lines landing in the period: stored ones of closed months, live ones of open months. */
  lines: BookLine[];
  /** The closed months (with stored figures) whose orders the period holds. */
  frozenMonths: string[];
}

/**
 * The period [from,to] read with closed months frozen. `bases` are the period's delivered orders as they are today.
 * `today` (Baghdad day) dates a change that has no event of its own (an order walked back out of «تم التوصيل»).
 */
export async function freezeView(db: D1Database, r: { from: string; to: string }, bases: OrderProfitBase[], snaps: Map<string, ClosedSnapshot>,
  liveOf: LiveOrders, today: string): Promise<FreezeView> {
  const inRange = (day: string) => day >= r.from && day <= r.to;
  const frozen = new Map<string, { month: string; day: string; f: Figures; closedDay: string; closedAt: string }>();
  const carried = new Map<string, Figures[]>();
  for (const s of snaps.values()) {
    for (const [id, o] of Object.entries(s.orders)) frozen.set(id, { month: s.month, day: o.day, f: o.f, closedDay: baghdadDayOf(s.created_at) || s.created_at.slice(0, 10), closedAt: s.created_at });
    for (const l of s.lines) { const list = carried.get(l.order_id) ?? []; list.push(l.delta); carried.set(l.order_id, list); }
  }
  const orderRows: Figures[] = [], months = new Set<string>(), seen = new Set<string>();
  for (const b of bases) {
    seen.add(b.order_id);
    const fz = frozen.get(b.order_id);
    if (fz) { orderRows.push(fz.f); months.add(fz.month); } else orderRows.push(pick(b.totals as unknown as Row, ORDER_FIELDS));
  }
  // A closed month's sale that left «تم التوصيل» since (cancelled after delivery) still counts in its month, as stored.
  for (const [id, fz] of frozen) if (!seen.has(id) && inRange(fz.day)) { orderRows.push(fz.f); months.add(fz.month); }
  const lines: BookLine[] = [];
  for (const s of snaps.values()) for (const l of s.lines) if (inRange(l.day)) lines.push({ ...l, stored: true });
  if (frozen.size) {
    const events = (await db.prepare(`SELECT o.id,o.status,
        (SELECT MAX(f.refunded_day) FROM finance_refund_facts f WHERE f.order_id=o.id) AS refund_day,
        (SELECT MAX(f.posted_at) FROM finance_refund_facts f WHERE f.order_id=o.id) AS refund_posted_at,
        (SELECT COUNT(*) FROM finance_refund_facts f WHERE f.order_id=o.id AND f.posted_at IS NULL) AS refund_unposted,
        (SELECT MAX(e.entry_day) FROM accounting_entries e WHERE e.source_type='order_cancel' AND e.source_id=o.id) AS cancel_day
      FROM orders o WHERE o.id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify([...frozen.keys()]))
      .all<{ id: string; status: string; refund_day: string | null; refund_posted_at: string | null; refund_unposted: number; cancel_day: string | null }>()).results ?? [];
    const due: Array<{ id: string; day: string; kind: BookLineKind; delivered: boolean }> = [];
    for (const e of events) {
      const fz = frozen.get(e.id)!;
      const after = (day: string | null) => !!day && day >= fz.closedDay;
      let day: string, kind: BookLineKind;
      if (e.status !== 'delivered') { kind = 'cancel'; day = after(e.cancel_day) ? e.cancel_day! : today; }
      // A refund dated after the close lands on its day; one recorded after the close with an earlier date (or not posted
      // yet) lands today. A refund the stored figures already hold moves nothing and leaves no line (delta 0 below).
      else if (after(e.refund_day)) { kind = 'refund'; day = e.refund_day!; }
      else if ((e.refund_posted_at && e.refund_posted_at > fz.closedAt) || Number(e.refund_unposted) > 0) { kind = 'refund'; day = today; }
      else continue;
      // Lands in the open month of its event; a month already stored carries its own lines.
      if (!inRange(day) || snaps.has(day.slice(0, 7))) continue;
      due.push({ id: e.id, day, kind, delivered: e.status === 'delivered' });
    }
    const live = new Map((await liveOf(due.filter((d) => d.delivered).map((d) => d.id))).map((b) => [b.order_id, b]));
    for (const d of due) {
      const fz = frozen.get(d.id)!, now = live.get(d.id);
      const today_ = now ? pick(now.totals as unknown as Row, ORDER_FIELDS) : Object.fromEntries(ORDER_FIELDS.map((f) => [f, 0])) as Figures;
      const already = sumFigures([fz.f, ...(carried.get(d.id) ?? [])]);
      const delta: Figures = {};
      for (const f of ORDER_FIELDS) delta[f] = today_[f] === null || already[f] === null ? null : n(today_[f]) - n(already[f]);
      if (ORDER_FIELDS.every((f) => delta[f] === 0)) continue;
      lines.push({ day: d.day, order_id: d.id, sale_month: fz.month, kind: d.kind, delta });
    }
  }
  lines.sort((a, b) => a.day.localeCompare(b.day) || a.order_id.localeCompare(b.order_id));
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

// ───────────────────────────────────────── the stored months

const monthEnd = (month: string) => { const [y, m] = month.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); };
export const monthRange = (month: string) => ({ from: `${month}-01`, to: monthEnd(month) });
export const nextMonth = (month: string) => { const [y, m] = month.split('-').map(Number); return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`; };

/** What a month's figures computation gives back (the workspace's period read, frozen view forced). */
export interface MonthFigures { totals: Row; bases: OrderProfitBase[]; lines: BookLine[]; dayOf: (b: OrderProfitBase) => string }
export type ComputeMonth = (month: string) => Promise<MonthFigures>;

/** Writes the 'closed' snapshot of one closed month, once. Returns false when it already exists. */
export async function writeClosedSnapshot(db: D1Database, month: string, actor: string, compute: ComputeMonth): Promise<boolean> {
  const got = await compute(month);
  const figures = {
    version: 1, month,
    headline: pick(got.totals, HEADLINE_FIELDS),
    orders: Object.fromEntries(got.bases.map((b) => [b.order_id, { day: got.dayOf(b), f: pick(b.totals as unknown as Row, ORDER_FIELDS) }])),
    lines: got.lines.filter((l) => !l.stored).map(({ stored: _stored, ...l }) => l),
  };
  const res = await db.prepare("INSERT INTO finance_month_snapshots(id,month,kind,figures_json,created_at,created_by) VALUES (?,?,'closed',?,?,?) ON CONFLICT(month,kind) DO NOTHING")
    .bind(newId('fms'), month, JSON.stringify(figures), new Date().toISOString(), actor).run();
  return (res.meta?.changes ?? 0) > 0;
}

/**
 * THE CLOSE-SNAPSHOT RUN: every closed month without stored figures gets them, oldest first (a month's lines need its
 * elders' stored figures). At most `max` months a run. Called by the close itself and by the quarter-hour jobs, so a
 * month closed before this deploy is stored at the first run after it.
 */
export async function runCloseSnapshots(db: D1Database, actor: string, compute: ComputeMonth, max = 12): Promise<{ written: string[]; waiting: number }> {
  if (!(await closedBooksInstalled(db))) return { written: [], waiting: 0 };
  const missing = ((await db.prepare("SELECT p.month FROM accounting_periods p WHERE NOT EXISTS(SELECT 1 FROM finance_month_snapshots s WHERE s.month=p.month AND s.kind='closed') ORDER BY p.month").all<{ month: string }>()).results ?? []).map((r) => r.month);
  const written: string[] = [];
  for (const month of missing.slice(0, max)) if (await writeClosedSnapshot(db, month, actor, compute)) written.push(month);
  return { written, waiting: Math.max(0, missing.length - written.length) };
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
