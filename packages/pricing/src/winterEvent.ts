/**
 * «مهرجان الشتاء» — THE WINTER EVENT (owner, 2026-12-05; DECISIONS row 386).
 *
 * ONE SWITCH, SIX PERKS, ONE ANSWER. The owner's rulings, for EVERY customer
 * while the event runs:
 *
 *   freeHomeDelivery     the local delivery fee «تكلفة التوصيل إلى البيت» is 0
 *                        (the shipping engine's `independentFreeDelivery`, its
 *                        waiver source 'promotion'). The pre-order transport
 *                        commission is NOT waived — it is the goods' journey,
 *                        not the last mile.
 *   noCourierTax         the courier's door charge «ضريبة شركة التوصيل» is 0.
 *   noPrinterAdvance     no 50,000 printer advance (عربون) and no printer
 *                        delivery-fee advance: the server stops asking for it
 *                        and every note about it hides.
 *   noFilamentLimit      the monthly filament limit is not enforced anywhere.
 *   membershipFreeForAll every customer gets the member SHOPPING benefits of
 *                        the top tier: the PRO services discount, the 14-day
 *                        free return (stamped on the order), the PRO benefit
 *                        rules' product discounts and the priority lane. NOT
 *                        BNPL, stores, badges, ×2 points, nor a typed PRO price
 *                        — the tier is never faked: the per-perk flags below
 *                        are read at each choke point instead.
 *   pauseMemberships     every tier's sale stops, and every running member's
 *                        days are frozen for the event and given back after it.
 *
 * This module is PURE (no D1, no clock of its own) so the Worker and the
 * storefront judge "is it on" with the same function and the same instant
 * rules. The Worker's reader is worker/lib/winterEvent.ts (`activeEvent`); the
 * storefront reads the same stored value from `/api/settings/public`.
 *
 * KEPT SMALL ON PURPOSE: the storefront's entry chunk carries this module (the
 * home page asks it), so the three-language sentences and the admin validator
 * live in ./winterEventText.ts, which only the lazy screens and the Worker load.
 */

export const WINTER_EVENT_KEY = 'winterEvent' as const;

export const WINTER_EVENT_PERKS = [
  'freeHomeDelivery',
  'noCourierTax',
  'noPrinterAdvance',
  'noFilamentLimit',
  'membershipFreeForAll',
  'pauseMemberships',
] as const;

export type WinterEventPerk = (typeof WINTER_EVENT_PERKS)[number];
export type WinterEventPerks = Record<WinterEventPerk, boolean>;

export interface WinterEventConfig {
  /** The owner's master switch. */
  enabled: boolean;
  /** When the event starts (ISO, UTC). The owner's first event: 2026-12-07 00:00 Baghdad = 2026-12-06T21:00Z. */
  starts_at: string;
  /** When it ends by itself, or null: it runs until the owner switches it off. */
  ends_at: string | null;
  perks: WinterEventPerks;
  /**
   * The moment the owner switched a started event off (null otherwise). It is
   * what the frozen memberships are thawed by: their days stopped at
   * `starts_at` and run again from here. Written by the admin route only.
   */
  ended_at: string | null;
  updated_at: string | null;
  updated_by: string | null;
}

/** 2026-12-07 00:00 in Baghdad (UTC+3, no daylight saving). */
export const WINTER_EVENT_FIRST_START = '2026-12-06T21:00:00.000Z';

export const WINTER_EVENT_DEFAULT_PERKS: Readonly<WinterEventPerks> = Object.freeze({
  freeHomeDelivery: true,
  noCourierTax: true,
  noPrinterAdvance: true,
  noFilamentLimit: true,
  membershipFreeForAll: true,
  pauseMemberships: true,
});

/** A database without the row runs no event: the switch is a decision, never a default. */
export const WINTER_EVENT_DEFAULT: Readonly<WinterEventConfig> = Object.freeze({
  enabled: false,
  starts_at: WINTER_EVENT_FIRST_START,
  ends_at: null,
  perks: WINTER_EVENT_DEFAULT_PERKS,
  ended_at: null,
  updated_at: null,
  updated_by: null,
});

/** What is ON right now: the perks in force, with the window they belong to. */
export interface ActiveWinterEvent {
  id: 'winter';
  starts_at: string;
  ends_at: string | null;
  perks: WinterEventPerks;
}

export const isoOrNull = (v: unknown): string | null => {
  if (typeof v !== 'string' || v.trim() === '') return null;
  const ms = Date.parse(v);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
};

const asObject = (v: unknown): Record<string, unknown> => {
  let o: unknown = v;
  if (typeof v === 'string') {
    try {
      o = JSON.parse(v);
    } catch {
      return {};
    }
  }
  return o && typeof o === 'object' && !Array.isArray(o) ? (o as Record<string, unknown>) : {};
};

/**
 * The stored value, tolerant of a hand-edited row. Anything unreadable reads
 * as OFF; a perk that is not a boolean keeps its default (on), because the
 * owner's ruling is that every perk comes with the event.
 */
export function normalizeWinterEvent(raw: unknown): WinterEventConfig {
  const o = asObject(raw);
  const p = asObject(o.perks);
  const perks = {} as WinterEventPerks;
  for (const k of WINTER_EVENT_PERKS) perks[k] = typeof p[k] === 'boolean' ? (p[k] as boolean) : WINTER_EVENT_DEFAULT_PERKS[k];
  const starts = isoOrNull(o.starts_at) ?? WINTER_EVENT_FIRST_START;
  const endsRaw = isoOrNull(o.ends_at);
  const ends = endsRaw !== null && Date.parse(endsRaw) > Date.parse(starts) ? endsRaw : null;
  return {
    enabled: o.enabled === true,
    starts_at: starts,
    ends_at: ends,
    perks,
    ended_at: isoOrNull(o.ended_at),
    updated_at: isoOrNull(o.updated_at),
    updated_by: typeof o.updated_by === 'string' && o.updated_by.trim() ? o.updated_by.trim().slice(0, 80) : null,
  };
}

const msOf = (now: number | string | Date): number =>
  typeof now === 'number' ? now : now instanceof Date ? now.getTime() : Date.parse(now);

/**
 * THE ONE QUESTION: is the event on at this instant, and with which perks?
 * Null before `starts_at`, at or after `ends_at`, and whenever the master
 * switch is off. Takes a raw stored value too (it is normalised first).
 */
export function activeEventFrom(raw: unknown, now: number | string | Date): ActiveWinterEvent | null {
  const cfg = isConfig(raw) ? raw : normalizeWinterEvent(raw);
  if (!cfg.enabled) return null;
  const t = msOf(now);
  if (!Number.isFinite(t)) return null;
  if (t < Date.parse(cfg.starts_at)) return null;
  if (cfg.ends_at !== null && t >= Date.parse(cfg.ends_at)) return null;
  return { id: 'winter', starts_at: cfg.starts_at, ends_at: cfg.ends_at, perks: { ...cfg.perks } };
}

function isConfig(v: unknown): v is WinterEventConfig {
  return !!v && typeof v === 'object' && 'perks' in v && 'starts_at' in v && 'enabled' in v && 'ended_at' in v;
}

/** One perk of the event in force (false when there is no event). */
export function eventPerk(ev: ActiveWinterEvent | null | undefined, perk: WinterEventPerk): boolean {
  return !!ev && ev.perks[perk] === true;
}

/**
 * THE FREEZE STAMP — the `memberships.paused_at` every membership frozen by
 * this event carries: the event's own start, to the millisecond. A frozen row
 * is told apart from one the PRO pause froze (worker/lib/tierPause.ts) by this
 * exact value, so the two pauses never thaw each other's rows.
 */
export function freezeStampOf(cfg: Pick<WinterEventConfig, 'starts_at'>): string {
  return new Date(Date.parse(cfg.starts_at)).toISOString();
}

/**
 * When the event's freeze ENDED, if it has: the earlier of `ends_at` (once it
 * has passed) and the moment the owner switched it off — never before the
 * start. Null while it is still running, or if it never started.
 */
export function eventEndIso(cfg: WinterEventConfig, now: number | string | Date): string | null {
  const t = msOf(now);
  const start = Date.parse(cfg.starts_at);
  const candidates: number[] = [];
  if (cfg.ends_at !== null && Date.parse(cfg.ends_at) <= t) candidates.push(Date.parse(cfg.ends_at));
  if (!cfg.enabled && cfg.ended_at !== null) candidates.push(Date.parse(cfg.ended_at));
  if (candidates.length === 0) return null;
  const end = Math.max(start, Math.min(...candidates));
  if (end > t) return null;
  return new Date(end).toISOString();
}
