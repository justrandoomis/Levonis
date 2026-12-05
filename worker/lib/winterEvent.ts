/**
 * «مهرجان الشتاء» ON THE SERVER — the one reader every choke point asks
 * (owner, 2026-12-05; DECISIONS row 386). The rules and the pure "is it on"
 * are packages/pricing/src/winterEvent.ts; this is the half that reads D1 and
 * moves the memberships' clocks.
 *
 * `activeEvent(env, now)` is THE helper: null when there is no event in force,
 * else the perks that are. Every surface that prices, quotes, refuses or notes
 * something the event changes asks it (or reads the same stored value through
 * `getSettings(..., ['winterEvent'])` and judges it with `activeEventFrom`).
 *
 * THE MEMBERSHIP FREEZE. While `pauseMemberships` is on, every running
 * membership of every tier carries `paused_at = <the event's start>` (the
 * FREEZE STAMP, `freezeStampOf`): its clock stopped when the event began. It is
 * applied lazily (the account's next tier read, a page of badges) and in bulk
 * by the owner's switch; nothing is lost in between, because the stamp is the
 * START, not the moment the row happened to be read, and a row frozen late is
 * frozen as of the start. When the event ends (the owner's switch, or `ends_at`
 * passing) each frozen row's `expires_at` moves forward by exactly the time it
 * spent frozen and the stamp is cleared — the same arithmetic as the PRO pause
 * (worker/lib/tierPause.ts), whose rows carry their own, different stamp, so
 * neither pause ever thaws the other's rows.
 *
 * A frozen member is NOT demoted: unlike a PRO card frozen by the PRO pause, a
 * card frozen by the event keeps everything it gives (its store, its badge,
 * BNPL for PRO) — only the days stop running.
 */

import {
  WINTER_EVENT_DEFAULT,
  WINTER_EVENT_KEY,
  activeEventFrom,
  eventEndIso,
  eventPerk,
  freezeStampOf,
  normalizeWinterEvent,
  type ActiveWinterEvent,
  type WinterEventConfig,
} from '@levonis/pricing/winterEvent';
import type { TierStatus } from './entitlements';
import { isPausedAtMissing } from './tierPause';

export {
  WINTER_EVENT_KEY,
  activeEventFrom,
  eventEndIso,
  eventPerk,
  freezeStampOf,
  normalizeWinterEvent,
  type ActiveWinterEvent,
  type WinterEventConfig,
};

/** The stored switch, normalised; a missing or unreadable row is no event. */
export async function getWinterEvent(db: D1Database): Promise<WinterEventConfig> {
  try {
    const row = await db.prepare('SELECT value FROM admin_settings WHERE key = ?').bind(WINTER_EVENT_KEY).first<{ value: string }>();
    return row ? normalizeWinterEvent(row.value) : { ...WINTER_EVENT_DEFAULT };
  } catch {
    return { ...WINTER_EVENT_DEFAULT };
  }
}

/** THE helper: the event in force at `now` (default: this instant), or null. */
export async function activeEvent(env: { DB: D1Database }, now: number | string | Date = Date.now()): Promise<ActiveWinterEvent | null> {
  return activeEventFrom(await getWinterEvent(env.DB), now);
}

/** The event in force, from a settings batch that already read `winterEvent` (no extra statement). */
export function activeEventFromSettings(settings: Record<string, unknown>, now: number | string | Date = Date.now()): ActiveWinterEvent | null {
  return activeEventFrom(settings[WINTER_EVENT_KEY], now);
}

/* --------------------------------------------- restriction cases */

/**
 * AN EVENT PERK NEVER LIFTS A RESTRICTION (security review, 2026-12-05).
 *
 * The two perks that stand in for a membership benefit — free home delivery
 * and the courier-tax exemption — are withheld from an account whose ACTIVE
 * restriction cases gate that benefit (`TierStatus.gated_benefits`, admin
 * decisions), exactly as a paying PRO member with the same case is held back:
 *
 *   freeHomeDelivery → `freeDelivery`    (GATE.free_shipping.pro)
 *   noCourierTax     → `codTaxExemption` (GATE.cod_tax_exemption.pro)
 *
 * A guest has no cases: nothing gated. `noPrinterAdvance` and
 * `noFilamentLimit` are not membership benefits — no restriction case names
 * them — so they have no gate here. The event gives no other membership
 * benefit (owner's final ruling, 2026-12-05).
 */
export const EVENT_GRANT_GATES = {
  freeHomeDelivery: ['freeDelivery'],
  noCourierTax: ['codTaxExemption'],
} as const;
export type EventGrant = keyof typeof EVENT_GRANT_GATES;

/** True when no active restriction case on this account gates what the event would grant in `grant`'s place. */
export function eventGrantAllowed(status: Pick<TierStatus, 'gated_benefits'> | null | undefined, grant: EventGrant): boolean {
  const gated = status?.gated_benefits ?? [];
  return !EVENT_GRANT_GATES[grant].some((name) => gated.includes(name));
}

/* ------------------------------------------------------ the frozen clocks */

const ISO = `'%Y-%m-%dT%H:%M:%fZ'`;

/**
 * Freeze every running membership (all tiers) as of the event's start.
 *
 * A row that began AFTER the start (an order's membership activated during the
 * event) is frozen as of its own start: its expiry is moved back by the time
 * between the event's start and its own, so the thaw — which adds back
 * everything since the stamp — gives it exactly the days it had. A row that
 * already ran out before the start is not revived. `userIds` narrows it to a
 * page of accounts (JSON array, one bound parameter); omitted = everyone.
 * Returns the rows frozen; 0 on a database without 0145's column.
 */
export async function freezeForEvent(db: D1Database, stamp: string, nowIso: string, userIds?: readonly string[]): Promise<number> {
  const scoped = userIds !== undefined;
  if (scoped && userIds.length === 0) return 0;
  try {
    const res = await db
      .prepare(
        `UPDATE memberships
            SET expires_at = CASE
                  WHEN expires_at IS NULL OR starts_at IS NULL OR starts_at <= ?1 THEN expires_at
                  ELSE strftime(${ISO}, julianday(expires_at) - (julianday(MIN(starts_at, ?2)) - julianday(?1))) END,
                paused_at = ?1
          WHERE state = 'active' AND paused_at IS NULL
            AND (expires_at IS NULL OR expires_at > ?1)${scoped ? ' AND user_id IN (SELECT value FROM json_each(?3))' : ''}`
      )
      .bind(...(scoped ? [stamp, nowIso, JSON.stringify(userIds)] : [stamp, nowIso]))
      .run();
    return Number(res.meta?.changes ?? 0);
  } catch (e) {
    if (isPausedAtMissing(e)) return 0;
    throw e;
  }
}

/**
 * Thaw every row the event froze (`paused_at = stamp`): its expiry moves
 * forward by `endIso − stamp`, the time the event held it. A PRO row while the
 * PRO pause is ON is handed over to that pause instead of released: credited
 * the same way, and re-stamped at `endIso`, so the PRO pause's own resume gives
 * it the rest. `userId` narrows it to one account.
 */
export async function thawEvent(
  db: D1Database,
  stamp: string,
  endIso: string,
  opts: { proPaused: boolean; userId?: string }
): Promise<number> {
  try {
    const res = await db
      .prepare(
        `UPDATE memberships
            SET expires_at = CASE WHEN expires_at IS NULL THEN NULL
                  ELSE strftime(${ISO}, julianday(expires_at) + (julianday(?2) - julianday(paused_at))) END,
                paused_at = CASE WHEN ?3 = 1 AND tier = 'pro' THEN ?2 ELSE NULL END
          WHERE paused_at = ?1${opts.userId ? ' AND user_id = ?4' : ''}`
      )
      .bind(...(opts.userId ? [stamp, endIso, opts.proPaused ? 1 : 0, opts.userId] : [stamp, endIso, opts.proPaused ? 1 : 0]))
      .run();
    return Number(res.meta?.changes ?? 0);
  } catch (e) {
    if (isPausedAtMissing(e)) return 0;
    throw e;
  }
}

/** Memberships the event holds frozen right now; 0 on a database without 0145. */
export async function countEventFrozen(db: D1Database, stamp: string): Promise<number> {
  try {
    const row = await db.prepare('SELECT COUNT(*) AS n FROM memberships WHERE paused_at = ?').bind(stamp).first<{ n: number }>();
    return Number(row?.n ?? 0);
  } catch (e) {
    if (isPausedAtMissing(e)) return 0;
    throw e;
  }
}

/** Is the membership pause of the event in force at `now`? */
export function membershipsPausedBy(cfg: WinterEventConfig, now: number | string | Date): boolean {
  return eventPerk(activeEventFrom(cfg, now), 'pauseMemberships');
}

/**
 * Where a row frozen by THIS config should be thawed to, if it should be now:
 * the event's end once it has ended, `now` when the event is running with its
 * membership pause switched off. Null = keep it frozen.
 */
export function thawPointFor(cfg: WinterEventConfig, nowIso: string): string | null {
  if (membershipsPausedBy(cfg, nowIso)) return null;
  return eventEndIso(cfg, nowIso) ?? nowIso;
}

/**
 * The expiry a row frozen by the event would carry once thawed at `endIso`,
 * WITHOUT writing it — for a bulk reader (a page of badges) that meets a row
 * the lazy thaw has not reached yet.
 */
export function virtualThawExpiry(expiresAt: string | null, pausedAt: string, endIso: string): string | null {
  if (expiresAt === null) return null;
  const moved = Date.parse(expiresAt) + (Date.parse(endIso) - Date.parse(pausedAt));
  return Number.isFinite(moved) ? new Date(moved).toISOString() : expiresAt;
}

/** The refusal every membership sale meets while the event pauses them. */
export const MEMBERSHIPS_PAUSED_CODE = 'MEMBERSHIPS_PAUSED_WINTER_EVENT' as const;
export const MEMBERSHIPS_PAUSED_MESSAGE =
  'الاشتراكات متوقفة خلال مهرجان الشتاء / Memberships are paused during the Winter Event';
