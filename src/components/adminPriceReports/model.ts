/**
 * «شكاوى الأسعار» — the screen's pure rules (no React, no requests), so they are tested on their own
 * (tests/priceReportsModel.test.ts).
 *
 * The report shape is GET /api/admin/price-reports (worker/routes/priceReports.ts). Nothing here is a
 * cost: every admin, assistants too, reaches the route.
 */

export const REPORT_STATES = ['new', 'reviewed', 'actioned', 'rejected'] as const;
export type ReportState = (typeof REPORT_STATES)[number];
export type StateFilter = ReportState | 'all';

export interface AdminPriceReport {
  id: string;
  product: {
    id: string | null;
    slug: string | null;
    name_ar: string;
    name_en: string;
    price_now_iqd: number | null;
    /** Added 2026-12-14 (absent from an older Worker). */
    status?: string | null;
    image?: string | null;
    stock?: number | null;
  };
  our_price_iqd: number;
  their_price_iqd: number;
  gap_iqd: number;
  gap_percent: number | null;
  seller_name: string;
  url: string;
  note: string;
  state: ReportState;
  admin_note: string;
  reviewed_by: string | null;
  reviewed_by_name?: string | null;
  reviewed_at: string | null;
  reported_by: { id: string; name: string; username: string; reports?: number };
  created_at: string;
}

export type StateCounts = Record<StateFilter, number>;

/**
 * «تغيّر سعرنا» — only when today's price is known AND differs from the one frozen at filing. Since the
 * snapshot fix both come from one source (priceReports.ts `priceNowSql`), so equal means nothing moved.
 */
export function priceMoved(r: Pick<AdminPriceReport, 'our_price_iqd' | 'product'>): boolean {
  return r.product.price_now_iqd !== null && r.product.price_now_iqd !== r.our_price_iqd;
}

/** The gap against today's price (positive = we are dearer), or null while «now» is unknown. */
export function gapNow(r: Pick<AdminPriceReport, 'their_price_iqd' | 'product'>): { iqd: number; percent: number | null } | null {
  const now = r.product.price_now_iqd;
  if (now === null) return null;
  const iqd = now - r.their_price_iqd;
  return { iqd, percent: now > 0 ? Math.round((iqd / now) * 1000) / 10 : null };
}

/** «Still cheaper there now»: their price is under ours as it stands today. */
export const stillCheaper = (r: AdminPriceReport): boolean => {
  const g = gapNow(r);
  return g !== null && g.iqd > 0;
};

/** A signed per cent: «+12.5%», «−3%», «0%»; «—» when there is none. U+2212 for the minus. */
export function signedPercent(p: number | null | undefined): string {
  if (p === null || p === undefined || !Number.isFinite(p)) return '—';
  const sign = p > 0 ? '+' : p < 0 ? '−' : '';
  return `${sign}${Math.abs(p).toLocaleString('en-US', { maximumFractionDigits: 1 })}%`;
}

/** Positive gap (we are dearer) is the only direction worth acting on: that alone is red. */
export const gapTone = (iqd: number): 'danger' | 'success' | 'neutral' => (iqd > 0 ? 'danger' : iqd < 0 ? 'success' : 'neutral');

/**
 * The link's host, for a short label — the full address stays on the anchor. Parsed only, never
 * requested (the module note in priceReports.ts: the link is text).
 */
export function linkHost(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./, '') || url;
  } catch {
    return url;
  }
}

// ---------------------------------------------------------------- reasons

/**
 * Why a report was rejected — kept in the existing `admin_note` (no migration): «[reason:grey_market] …».
 * A note without the prefix is plain text, as every note written before the redesign is.
 */
export const REJECT_REASONS = ['different_model', 'no_warranty', 'grey_market', 'not_true', 'other'] as const;
export type RejectReason = (typeof REJECT_REASONS)[number];
const REASON_RE = /^\[reason:([a-z_]+)\]\s?/;

export function parseNote(note: string | null | undefined): { reason: RejectReason | null; text: string } {
  const raw = note ?? '';
  const m = REASON_RE.exec(raw);
  if (!m || !(REJECT_REASONS as readonly string[]).includes(m[1])) return { reason: null, text: raw };
  return { reason: m[1] as RejectReason, text: raw.slice(m[0].length) };
}

/** The stored note: the reason prefix (when any) + the text, within the server's 500 characters. */
export function composeNote(reason: RejectReason | null, text: string, max = 500): string {
  const body = text.trim();
  const prefix = reason ? `[reason:${reason}]` : '';
  const joined = prefix && body ? `${prefix} ${body}` : prefix || body;
  return joined.slice(0, max);
}

// --------------------------------------------------------------- grouping

export interface ProductGroup {
  productId: string;
  name_ar: string;
  name_en: string;
  image: string | null;
  count: number;
  open: number;
  /** The widest per cent among them (null when none has one). */
  widest: number | null;
  lowestTheirs: number;
  newest: string;
  priceNow: number | null;
}

/** «حسب المنتج»: one line per product — how many, how wide, how recent — widest gap first. */
export function groupByProduct(rows: readonly AdminPriceReport[]): ProductGroup[] {
  const map = new Map<string, ProductGroup>();
  for (const r of rows) {
    const key = r.product.id ?? `?${r.id}`;
    let g = map.get(key);
    if (!g) {
      g = {
        productId: key,
        name_ar: r.product.name_ar,
        name_en: r.product.name_en,
        image: r.product.image ?? null,
        count: 0,
        open: 0,
        widest: null,
        lowestTheirs: r.their_price_iqd,
        newest: r.created_at,
        priceNow: r.product.price_now_iqd,
      };
      map.set(key, g);
    }
    g.count += 1;
    if (r.state === 'new') g.open += 1;
    if (r.gap_percent !== null && (g.widest === null || r.gap_percent > g.widest)) g.widest = r.gap_percent;
    if (r.their_price_iqd < g.lowestTheirs) g.lowestTheirs = r.their_price_iqd;
    if (r.created_at > g.newest) g.newest = r.created_at;
  }
  return [...map.values()].sort((a, b) => (b.widest ?? -Infinity) - (a.widest ?? -Infinity) || b.count - a.count || (a.newest < b.newest ? 1 : -1));
}

// ------------------------------------------------------------------ query

export interface ListQuery {
  state: StateFilter;
  q: string;
  sort: 'new' | 'old' | 'gap_pct' | 'gap_iqd';
  minGap: number;
  since: number;
  product: string;
}

/** The list request's query string (only what is set). */
export function listQuery(f: ListQuery, limit = 200): string {
  const p = new URLSearchParams({ state: f.state, limit: String(limit) });
  if (f.q.trim()) p.set('q', f.q.trim());
  if (f.sort !== 'new') p.set('sort', f.sort);
  if (f.minGap > 0) p.set('min_gap', String(f.minGap));
  if (f.since > 0) p.set('since', String(f.since));
  if (f.product) p.set('product', f.product);
  return p.toString();
}

/** The report ids an address may carry (`?report=`), as the server makes them (`newId('prep')`). */
export const isReportId = (v: string | null | undefined): v is string => !!v && /^[A-Za-z0-9_-]{1,60}$/.test(v);

// ------------------------------------------------------------------ dates

type Loc = (ar: string, en: string, ckb?: string) => string;

/** «قبل 3 ساعات» / «3 h ago» / «3 کاتژمێر لەمەوبەر» — the list's age column. Written words, not Intl
 *  (a browser without Sorani data would print English on the Kurdish screen). */
export function ageText(iso: string | null | undefined, loc: Loc, now = Date.now()): string {
  const t = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(t)) return '—';
  const min = Math.max(0, Math.floor((now - t) / 60_000));
  if (min < 1) return loc('الآن', 'just now', 'ئێستا');
  if (min < 60) return loc(`قبل ${min} دقيقة`, `${min} min ago`, `${min} خولەک لەمەوبەر`);
  const h = Math.floor(min / 60);
  if (h < 24) return loc(`قبل ${h} ساعة`, `${h} h ago`, `${h} کاتژمێر لەمەوبەر`);
  const d = Math.floor(h / 24);
  if (d < 45) return loc(`قبل ${d} يوم`, `${d} d ago`, `${d} ڕۆژ لەمەوبەر`);
  const m = Math.floor(d / 30);
  return loc(`قبل ${m} شهر`, `${m} mo ago`, `${m} مانگ لەمەوبەر`);
}

/** «14 Dec 2026, 14:05» in the reader's language, Latin digits (Baghdad time). */
export function dateText(iso: string | null | undefined, lang: 'ar' | 'en' | 'ckb'): string {
  const t = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(t)) return '—';
  const locales = lang === 'en' ? ['en-GB'] : lang === 'ckb' ? ['ckb-IQ-u-nu-latn', 'ar-IQ-u-nu-latn'] : ['ar-IQ-u-nu-latn'];
  try {
    return new Intl.DateTimeFormat(locales, { dateStyle: 'medium', timeStyle: 'short', hourCycle: 'h23', timeZone: 'Asia/Baghdad' }).format(t);
  } catch {
    return new Date(t).toISOString().slice(0, 16).replace('T', ' ');
  }
}
