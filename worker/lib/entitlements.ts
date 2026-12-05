/**
 * Membership tiers and benefit checks — SERVER-SIDE ONLY source of truth.
 * Never trust a browser-supplied tier, localStorage flag, or request field.
 *
 * States (mandate §8.1):
 *   pending_payment          — created, wallet charge not completed
 *   prepaid_pending_launch   — paid before the owner's launch event; reserves
 *                              the full duration, clock not started. LEGACY
 *                              since the site went live: nothing writes one
 *                              while the launch is activated, and one left
 *                              over is converted on its account's next read
 *   active                   — running; expires_at set
 *   expired / cancelled      — terminal
 *
 * Launch: admin_settings key `launchConfig` = {launch_at: ISO|null,
 * activated: bool, activated_at}. THE SITE IS LIVE: a missing row means
 * "activated" (DEFAULT_LAUNCH below), migration 0109 writes the row as
 * activated on every database that had not been, and a reservation still
 * waiting from before is converted the first time its account is read
 * (`getTierStatus` → worker/lib/launchActivation.ts). The admin button
 * (POST /api/memberships/admin/activate-launch) remains for any leftovers.
 */

import type { Env, SessionUser } from './types';
import { safeParse } from './types';
import { TIER_RANK, type Tier } from './pricing';
import { normalizePhone } from './phone';
import { PAUSED_PRO_ACTS_AS, freezeMembership, frozenRemainingDays, getProPause, isPausedAtMissing, thawMembership } from './tierPause';
import { freezeForEvent, freezeStampOf, membershipsPausedBy, normalizeWinterEvent, thawEvent, thawPointFor, virtualThawExpiry } from './winterEvent';

export interface LaunchConfig {
  launch_at: string | null;
  activated: boolean;
  activated_at: string | null;
}

/**
 * «الموقع يعمل» — THE DEFAULT IS LIVE. This used to say `activated: false`, so
 * a database nobody had pressed the launch button on sold every card as a
 * reservation that granted nothing (`getTierStatus` counts only `active`
 * rows) and told the customer «تُفعّل عند إطلاق الموقع» on a site that was
 * already running. An owner who genuinely wants a pre-launch gate again writes
 * `activated: false` into the setting on purpose; forgetting to write it can
 * no longer switch the memberships off.
 */
export const DEFAULT_LAUNCH: LaunchConfig = { launch_at: null, activated: true, activated_at: null };

export interface MembershipRow {
  id: string;
  user_id: string;
  plan_id: string;
  tier: 'plus' | 'pro' | 'prime';
  state: string;
  duration_months: number;
  starts_at: string | null;
  expires_at: string | null;
  source: string;
  /** Migration 0145: set while a PRO membership is frozen (worker/lib/tierPause.ts). */
  paused_at?: string | null;
}

/**
 * A membership whose clock is stopped — shown to the member, never a benefit.
 *
 * Two pauses can stop it (DECISIONS row 386):
 *   'pro_pause'    the PRO pause (0145, worker/lib/tierPause.ts): a PRO card,
 *                  and it ACTS AS PREMIUM while it waits;
 *   'winter_event' «مهرجان الشتاء» (worker/lib/winterEvent.ts): any tier, and
 *                  the member keeps their own tier and every benefit — only the
 *                  days stop, and they come back in full after the event.
 */
export interface PausedMembership {
  tier: 'plus' | 'prime' | 'pro';
  /** Which pause stopped it. Absent on a server older than row 386 = 'pro_pause'. */
  reason: 'pro_pause' | 'winter_event';
  /** When its clock stopped. */
  since: string;
  /** Whole days it still holds — returned to it, in full, on resume. */
  remaining_days: number | null;
}

export interface TierStatus {
  tier: Tier;
  active: boolean;
  expires_at: string | null;
  pending_launch: { tier: 'plus' | 'pro' | 'prime'; duration_months: number } | null;
  /** Benefit names gated by ACTIVE restriction cases (admin decisions,
   *  final phase §10). Gates benefit computation only — never data access,
   *  support, warranty, repayment or login. */
  gated_benefits: string[];
  /**
   * The member's card while its clock is stopped. Under the PRO pause (0145)
   * `tier` above is what the frozen PRO card ACTS AS (PREMIUM); under the
   * Winter Event (row 386) it is the card's own tier. Either way `expires_at`
   * is null: a frozen clock has no end date until it resumes.
   */
  paused?: PausedMembership | null;
}

/**
 * The canonical membership contract.  A benefit is introduced once, at the
 * lowest tier that owns it; higher tiers inherit it through TIER_RANK.
 *
 * Database values keep the historical `prime` id for compatibility, while
 * every customer-facing surface calls that tier PREMIUM.  Nothing may infer
 * access from the label sent by a browser: routes resolve TierStatus from the
 * memberships ledger and ask this table.
 */
export const ENTITLEMENT_MINIMUM_TIER = {
  merchantProfile: 'plus',
  merchantStore: 'plus',
  merchantProducts: 'plus',
  merchantOrders: 'plus',
  communityOffers: 'plus',
  merchantAnalytics: 'plus',
  merchantSubdomain: 'plus',
  exclusiveCoupons: 'plus',
  exclusiveSections: 'plus',
  memberOffers: 'plus',

  /**
   * PREMIUM, AS THE OWNER DEFINED IT ON 2026-09-27: «البريميوم … فقط إضافة ميزة
   * أنه توصيل مجاني للعادي فوق 75 ألف … وإشارة بأنه مشترك في البريميوم … أما
   * المميزات الأخرى فألغيها». Everything PLUS gives, plus exactly two things:
   * free standard delivery (the rule decides the threshold — 75,000, 0145) and
   * its badge in the community.
   */
  premiumDelivery: 'prime',
  premiumBadge: 'prime',

  /**
   * NO LONGER PREMIUM'S — «اشتراك البريميوم لا يحمل خصومات». Member prices and
   * discount rules, the points multiplier and the cash-on-delivery exemption
   * now start at PRO. They keep their names because restriction cases, rule
   * gates and order snapshots already carry them; what moved is who holds
   * them. A PREMIUM discount rule an admin re-enabled would therefore still
   * apply to nobody at the PREMIUM tier (`GATE`, worker/lib/membershipBenefits.ts),
   * and the rules door refuses to write one (worker/routes/adminMembershipBenefits.ts).
   *
   * `codTaxExemption` says which tiers MAY be exempt; the configured rule in
   * `membership_benefit_rules` says whether they actually are.
   */
  premiumPricing: 'pro',
  premiumRewards: 'pro',
  codTaxExemption: 'pro',

  proPricing: 'pro',
  freeDelivery: 'pro',
  noPreorderCommission: 'pro',
  proMerchantBadge: 'pro',
  priorityService: 'pro',
  priorityDelivery12h: 'pro',
  bnpl: 'pro',
  proExclusive: 'pro',
  /**
   * PRO, RETURNED (owner, 2026-11-19). `proServicesDiscount`: the printer
   * services (warranty, Levo Care, extra packaging, inspection, academy) and
   * Personal delivery at the price list's `pro_discount_pct` off (50% unless
   * the owner changes it) — applied by the price resolver for a line priced in
   * the PRO context (packages/pricing/src/printerServices.ts `priceServices`).
   * `proFreeReturn14`: 14 days to request a return instead of 7, and no return
   * delivery or restocking fee — judged by the tier the order was bought under
   * (worker/lib/returnWindow.ts).
   */
  proServicesDiscount: 'pro',
  proFreeReturn14: 'pro',
} as const satisfies Record<string, Exclude<Tier, 'free'>>;

export type MembershipEntitlement = keyof typeof ENTITLEMENT_MINIMUM_TIER;

/** The inheritance relation exposed to offer/configuration tooling. */
export const TIER_INHERITANCE: Record<Tier, Tier[]> = {
  free: ['free'],
  plus: ['free', 'plus'],
  prime: ['free', 'plus', 'prime'],
  pro: ['free', 'plus', 'prime', 'pro'],
};

export function tierInherits(tier: Tier, required: Tier): boolean {
  return TIER_INHERITANCE[tier].includes(required);
}

/** True only for a live server-resolved membership with this entitlement. */
export function hasEntitlement(status: TierStatus, entitlement: MembershipEntitlement): boolean {
  if (!status.active) return false;
  const minimum = ENTITLEMENT_MINIMUM_TIER[entitlement];
  if ((TIER_RANK[status.tier] ?? 0) < TIER_RANK[minimum]) return false;
  const gated = status.gated_benefits ?? [];
  // `verifiedMerchant` was the old restriction flag.  Honour it as an alias
  // during the rename so an existing safety restriction cannot be bypassed.
  if (entitlement === 'proMerchantBadge' && gated.includes('verifiedMerchant')) return false;
  if (entitlement === 'premiumDelivery' && gated.includes('primeDeliveryEligible')) return false;
  return !gated.includes(entitlement);
}

/** Safe public snapshot: facts derived on the server, never accepted back. */
export function entitlementSnapshot(status: TierStatus): Record<MembershipEntitlement, boolean> {
  return Object.fromEntries(
    (Object.keys(ENTITLEMENT_MINIMUM_TIER) as MembershipEntitlement[]).map((name) => [name, hasEntitlement(status, name)])
  ) as Record<MembershipEntitlement, boolean>;
}

/**
 * Resolve one entitlement for a page of users without moving membership
 * lifecycle/ranking logic into a route. This is the bulk counterpart of
 * `getTierStatus`; community/store lists use it for the PRO status badge.
 */
export async function usersWithEntitlement(
  db: D1Database,
  userIds: unknown[],
  entitlement: MembershipEntitlement
): Promise<Set<string>> {
  const entitled = new Set<string>();
  for (const [userId, status] of await statusesFor(db, userIds)) if (hasEntitlement(status, entitlement)) entitled.add(userId);
  return entitled;
}

/**
 * THE TWO COMMUNITY BADGES FOR A PAGE OF PEOPLE, in one resolution.
 *
 * `pro` is the PRO status badge (`proMerchantBadge`). `premium` is PREMIUM's
 * own mark — «شارة مميزة في مجتمع ليفو» (owner, 2026-09-27) — and a PRO
 * member, who inherits it, shows the PRO badge instead: one badge per person,
 * the highest they hold.
 */
export async function membershipBadges(db: D1Database, userIds: unknown[]): Promise<{ pro: Set<string>; premium: Set<string> }> {
  const pro = new Set<string>();
  const premium = new Set<string>();
  for (const [userId, status] of await statusesFor(db, userIds)) {
    if (hasEntitlement(status, 'proMerchantBadge')) pro.add(userId);
    else if (hasEntitlement(status, 'premiumBadge')) premium.add(userId);
  }
  return { pro, premium };
}

/** Every listed account's resolved status (active memberships only), for the bulk readers above. */
async function statusesFor(db: D1Database, userIds: unknown[]): Promise<Map<string, TierStatus>> {
  const ids = [...new Set(userIds.filter((id): id is string => typeof id === 'string' && id.length > 0))];
  const statusByUser = new Map<string, TierStatus>();
  if (ids.length === 0) return statusByUser;

  // ONE bound parameter for the whole list (json_each), not one per id: the
  // live D1 refuses a statement over 100 bound parameters, and a followed-shops
  // list or a community page can name more users than that (review F1).
  const idsJson = JSON.stringify(ids);
  const inIds = `(SELECT value FROM json_each(?))`;
  const nowIso = new Date().toISOString();
  /**
   * «مهرجان الشتاء» (DECISIONS row 386), WITHOUT A STATEMENT OF ITS OWN. The
   * switch comes from the isolate's pricing inputs (worker/lib/membershipBenefits.ts
   * `pricingInputsFor`, the same 30-second memo every priced page already
   * warmed — imported lazily: that module imports this one), and nothing is
   * written here: while the event pauses the memberships the sweep below only
   * ends cards that ran out BEFORE the event began (`expiryCutoff`), and a
   * running card not yet frozen is counted as frozen — what `getTierStatus`
   * makes it on the account's next read. After the event, a row the lazy thaw
   * has not reached yet is judged by the expiry it WILL have
   * (`virtualThawExpiry`).
   */
  const { pricingInputsFor } = await import('./membershipBenefits');
  /**
   * ONE WAVE (tests/offersV2.test.ts, tests/d1Waves*): the switch, the active
   * rows and the restriction cases start together. The rows are read WITHOUT
   * the expiry filter — the cutoff depends on the switch — and filtered below;
   * the sweep that marks a card expired runs after, and only when one did.
   */
  type MembershipRow = { user_id: string; tier: Exclude<Tier, 'free'>; expires_at: string | null; paused_at: string | null };
  let pausable = true;
  const readRows = async (): Promise<MembershipRow[]> => {
    try {
      return (
        await db
          .prepare(`SELECT user_id, tier, expires_at, paused_at FROM memberships WHERE state = 'active' AND user_id IN ${inIds}`)
          .bind(idsJson)
          .all<MembershipRow>()
      ).results;
    } catch (e) {
      // A database that has not run 0145 has no frozen row and no column to name.
      if (!isPausedAtMissing(e)) throw e;
      pausable = false;
      return (
        await db
          .prepare(`SELECT user_id, tier, expires_at, NULL AS paused_at FROM memberships WHERE state = 'active' AND user_id IN ${inIds}`)
          .bind(idsJson)
          .all<MembershipRow>()
      ).results;
    }
  };
  const [inputs, activeRows, { results: restrictions }] = await Promise.all([
    pricingInputsFor(db),
    readRows(),
    db
      .prepare(`SELECT user_id, benefit_flags FROM restriction_cases WHERE state = 'active' AND user_id IN ${inIds}`)
      .bind(idsJson)
      .all<{ user_id: string; benefit_flags: string }>(),
  ]);
  const winter = normalizeWinterEvent(inputs.settings.winterEvent);
  const winterStamp = freezeStampOf(winter);
  const winterPaused = membershipsPausedBy(winter, nowIso);
  const winterThawAt = winterPaused ? null : thawPointFor(winter, nowIso);
  const expiryCutoff = winterPaused && winterStamp < nowIso ? winterStamp : nowIso;
  // A frozen PRO membership (0145) never expires while it waits.
  const ranOut = (r: MembershipRow) => r.expires_at !== null && r.expires_at < expiryCutoff && !r.paused_at;
  const memberships = activeRows.filter((r) => !ranOut(r));
  if (memberships.length < activeRows.length) {
    await db
      .prepare(
        pausable
          ? `UPDATE memberships SET state = 'expired'
              WHERE state = 'active' AND expires_at IS NOT NULL AND expires_at < ? AND paused_at IS NULL
                AND user_id IN ${inIds}`
          : `UPDATE memberships SET state = 'expired'
              WHERE state = 'active' AND expires_at IS NOT NULL AND expires_at < ?
                AND user_id IN ${inIds}`
      )
      .bind(expiryCutoff, idsJson)
      .run();
  }

  const flagsByUser = new Map<string, Set<string>>();
  for (const row of restrictions) {
    const flags = flagsByUser.get(row.user_id) ?? new Set<string>();
    for (const flag of safeParse<unknown[]>(row.benefit_flags, [])) if (typeof flag === 'string') flags.add(flag);
    flagsByUser.set(row.user_id, flags);
  }
  // The PRO pause's switch, read only when an event-frozen PRO card needs it (both pauses at once).
  const proPaused = memberships.some((row) => row.tier === 'pro' && row.paused_at === winterStamp)
    ? (await getProPause(db)).paused
    : false;
  for (const row of memberships) {
    // A row the event froze, once the event no longer holds it: counted with the expiry its thaw will give it.
    const eventStale = winterThawAt !== null && row.paused_at === winterStamp;
    const effectiveExpiry = eventStale ? virtualThawExpiry(row.expires_at, winterStamp, winterThawAt) : row.expires_at;
    if (eventStale && effectiveExpiry !== null && effectiveExpiry < nowIso) continue;
    // Not frozen yet, but the event holds it: frozen as of the start on the account's next read.
    const eventHeld = winterPaused && pausable && !row.paused_at;
    const frozen = (!!row.paused_at && !eventStale) || eventHeld;
    // The same answer `getTierStatus` gives one account: a PRO card the PRO
    // pause froze counts as PREMIUM (worker/lib/tierPause.ts); one the event
    // froze keeps its tier unless the PRO pause is on too.
    const tier: Exclude<Tier, 'free'> =
      row.tier === 'pro' && frozen && !eventHeld && (row.paused_at !== winterStamp || proPaused) ? PAUSED_PRO_ACTS_AS : row.tier;
    const previous = statusByUser.get(row.user_id);
    if (previous && TIER_RANK[previous.tier] >= TIER_RANK[tier]) continue;
    statusByUser.set(row.user_id, {
      tier,
      active: true,
      expires_at: frozen ? null : effectiveExpiry,
      pending_launch: null,
      gated_benefits: [...(flagsByUser.get(row.user_id) ?? [])],
    });
  }
  return statusByUser;
}

/**
 * Reward multiplier in hundredths: PRO 2× (1.5× while its priority service is
 * restricted), everyone else 1× — PREMIUM's 1.5× ended with its other extras
 * (0145). A frozen PRO card acts as PREMIUM, so it earns 1× until it resumes.
 */
export function dailyRewardMultiplierX100(status: TierStatus): number {
  if (!status.active || !hasEntitlement(status, 'premiumRewards')) return 100;
  return hasEntitlement(status, 'priorityService') ? 200 : 150;
}

export async function getLaunchConfig(db: D1Database): Promise<LaunchConfig> {
  const row = await db.prepare("SELECT value FROM admin_settings WHERE key = 'launchConfig'").first<{ value: string }>();
  if (!row) return DEFAULT_LAUNCH;
  return safeParse(row.value, DEFAULT_LAUNCH);
}

/**
 * Resolves the user's effective tier from the memberships ledger.
 * Precedence is PRO > PRIME > PLUS when several are active (product-form
 * mandate §5: "PRO الفعّال أولًا، ثم PRIME الفعّال، ثم المستخدم الاعتيادي").
 * Also lazily marks
 * overdue rows expired (idempotent, safe under concurrency: conditional
 * UPDATE on state+expiry).
 */
export async function getTierStatus(db: D1Database, userId: string): Promise<TierStatus> {
  const nowIso = new Date().toISOString();
  const readMemberships = () => db
    .prepare(
      `SELECT * FROM memberships
        WHERE user_id = ? AND state IN ('active','prepaid_pending_launch')
        ORDER BY CASE tier WHEN 'pro' THEN 0 WHEN 'prime' THEN 1 ELSE 2 END, expires_at DESC`
    )
    .bind(userId)
    .all<MembershipRow>();

  // This is on every signed-in catalogue read. Previously even a free
  // account paid four sequential D1 trips, including two UPDATE attempts.
  // Read fresh authority and its derived cache together; write only when a
  // transition is needed. Nothing is memoised across requests, so revocation,
  // expiry and benefit restrictions still take effect on the next read.
  const [{ results }, { results: cases }, cachedUser] = await Promise.all([
    readMemberships(),
    db.prepare("SELECT benefit_flags FROM restriction_cases WHERE user_id = ? AND state = 'active'")
      .bind(userId).all<{ benefit_flags: string }>(),
    // «مهرجان الشتاء» (DECISIONS row 386) rides on the cached-tier read as a scalar subquery: this is on
    // every signed-in read, and its statement count is a measured budget (tests/d1Waves.test.ts).
    db.prepare(`SELECT membership_tier, subscription_plan, subscription_expiry,
                       (SELECT value FROM admin_settings WHERE key = 'winterEvent') AS winter_event
                  FROM users WHERE id = ?`)
      .bind(userId).first<{ membership_tier: string; subscription_plan: string; subscription_expiry: number; winter_event: string | null }>(),
  ]);
  const winter = normalizeWinterEvent(cachedUser?.winter_event ?? null);

  // SELECT * also tells us whether 0145 exists without a schema probe. A
  // frozen PRO never expires. A real expiry keeps the conditional write and
  // re-read, including a renewal that races with that write.
  const pausable = results.every((row) => Object.hasOwn(row, 'paused_at'));
  let rows = results;

  /**
   * «مهرجان الشتاء» — THE EVENT'S FREEZE, BEFORE THE EXPIRY (DECISIONS row 386).
   * While the event pauses the memberships, a running row of this account is
   * frozen as of the event's START (worker/lib/winterEvent.ts), so a card whose
   * expiry fell inside the event is held, not ended, whenever it is first read.
   * Once the event no longer holds it, the row is thawed by exactly the time it
   * was held. Rows the PRO pause froze carry their own stamp and are untouched.
   */
  const winterStamp = freezeStampOf(winter);
  if (pausable && results.length > 0) {
    if (membershipsPausedBy(winter, nowIso)) {
      if (rows.some((r) => r.state === 'active' && !r.paused_at && (r.expires_at === null || Date.parse(r.expires_at) > Date.parse(winterStamp)))) {
        await freezeForEvent(db, winterStamp, nowIso, [userId]);
        rows = (await readMemberships()).results;
      }
    } else if (rows.some((r) => r.paused_at === winterStamp)) {
      const at = thawPointFor(winter, nowIso);
      if (at) {
        await thawEvent(db, winterStamp, at, { proPaused: (await getProPause(db)).paused, userId });
        rows = (await readMemberships()).results;
      }
    }
  }
  if (rows.some((row) => row.state === 'active' && row.expires_at !== null && row.expires_at < nowIso && row.paused_at == null)) {
    await db.prepare(
      "UPDATE memberships SET state = 'expired' WHERE user_id = ? AND state = 'active' AND expires_at IS NOT NULL AND expires_at < ?" +
      (pausable ? ' AND paused_at IS NULL' : '')
    ).bind(userId, nowIso).run();
    rows = (await readMemberships()).results;
  }
  if (rows.some((m) => m.state === 'prepaid_pending_launch')) {
    rows = await convertReservationOnRead(db, userId, rows, nowIso);
  }
  let active = rows.find((m) => m.state === 'active');
  const pending = rows.find((m) => m.state === 'prepaid_pending_launch');

  // PRO, PAUSED (worker/lib/tierPause.ts). The switch is read only for a PRO
  // member, so nobody else pays a query for it. A PRO row that became active
  // while the pause was on (a legacy reservation converted above) is frozen
  // here; a frozen row whose pause the owner has lifted is thawed here if the
  // bulk resume has not reached it yet.
  let paused: PausedMembership | null = null;
  if (pausable && active && active.tier === 'pro') {
    const pause = await getProPause(db);
    // A row the EVENT froze is the event's to thaw, never the PRO pause's.
    const eventFrozen = active.paused_at === winterStamp;
    if (pause.paused && !active.paused_at) {
      await freezeMembership(db, active.id, nowIso);
      active = { ...active, paused_at: nowIso };
    } else if (!pause.paused && active.paused_at && !eventFrozen) {
      await thawMembership(db, active.id, active.paused_at, nowIso);
      const fresh = await db.prepare('SELECT * FROM memberships WHERE id = ?').bind(active.id).first<MembershipRow>();
      if (fresh) active = fresh;
    }
    // ACTS AS PREMIUM only under the PRO pause: its own freeze, or the event's while PRO is paused too.
    if (active.paused_at && (active.paused_at !== winterStamp || pause.paused)) {
      paused = { tier: 'pro', reason: 'pro_pause', since: active.paused_at, remaining_days: frozenRemainingDays(active.paused_at, active.expires_at) };
    }
  }
  if (!paused && pausable && active && active.paused_at && active.paused_at === winterStamp) {
    paused = {
      tier: active.tier,
      reason: 'winter_event',
      since: active.paused_at,
      remaining_days: frozenRemainingDays(active.paused_at, active.expires_at),
    };
  }

  // Active restriction cases gate specific benefits (admin decision with
  // reason + audit, worker/routes/support.ts). Merged here — the single
  // choke point — so checkout, pricing, community and support all honor
  // the same decision without separate wiring.
  const gated = new Set<string>();
  for (const r of cases) {
    for (const f of safeParse<unknown[]>(r.benefit_flags, [])) {
      if (typeof f === 'string') gated.add(f);
    }
  }

  const status: TierStatus = {
    tier: active ? (paused?.reason === 'pro_pause' ? PAUSED_PRO_ACTS_AS : active.tier) : 'free',
    active: !!active,
    expires_at: paused ? null : active?.expires_at ?? null,
    pending_launch: pending ? { tier: pending.tier, duration_months: pending.duration_months } : null,
    gated_benefits: [...gated],
    paused,
  };

  // Cache the resolved tier on the user row. `membership_tier` (migration
  // 0018) is the column every reader uses; it is unconstrained, so it can
  // carry 'prime'.
  //
  // `subscription_plan` is the pre-0018 column and its CHECK only admits
  // free/plus/pro. Rebuilding `users` to widen that CHECK would mean dropping
  // and re-creating a table that 60 foreign keys point at, which is not a
  // proportionate risk for a column nothing reads any more — so it keeps
  // being maintained for its legal domain and a PRIME member reads 'free'
  // there. Do not reintroduce a reader; the column is dropped in a later
  // migration.
  const legacyPlan = status.tier === 'prime' ? 'free' : status.tier;
  const expiryMs = status.expires_at ? new Date(status.expires_at).getTime() : 0;
  if (cachedUser && (cachedUser.membership_tier !== status.tier || cachedUser.subscription_plan !== legacyPlan || cachedUser.subscription_expiry !== expiryMs)) {
    await db
      .prepare(
        `UPDATE users SET membership_tier = ?, subscription_plan = ?, subscription_expiry = ?
          WHERE id = ? AND (membership_tier IS NOT ? OR subscription_plan IS NOT ? OR subscription_expiry IS NOT ?)`
      )
      .bind(status.tier, legacyPlan, expiryMs, userId, status.tier, legacyPlan, expiryMs)
      .run();
  }

  return status;
}

/**
 * A RESERVATION MET AFTER THE LAUNCH STARTS HERE, ON ITS OWN.
 *
 * The owner's option 1b: rather than asking anyone to press a button, the one
 * place every tier question passes through turns a waiting reservation into a
 * running membership the first time the account is read once the launch is
 * live — the customer who paid opens the site and has what they paid for. The
 * dedupe is the admin sweep's own (`convertLaunchReservations`), so the two
 * paths can never disagree about which row wins.
 *
 * Only when a reservation exists, which is a SELECT this function already
 * made; an account without one pays nothing extra. A failure here never fails
 * the read it rides on — the tier is then answered from the rows as they
 * stand, which is exactly the answer before this existed.
 */
async function convertReservationOnRead(
  db: D1Database,
  userId: string,
  rows: MembershipRow[],
  nowIso: string
): Promise<MembershipRow[]> {
  try {
    const launch = await getLaunchConfig(db);
    if (!launch.activated) return rows;
    // Lazily, because launchActivation needs addMonths from membershipOps,
    // and membershipOps imports this module.
    const { convertLaunchReservations } = await import('./launchActivation');
    const res = await convertLaunchReservations(db, { actorId: null, nowIso, userId, auditDeferred: false });
    if (res.converted === 0) return rows;
    const { results } = await db
      .prepare(
        `SELECT * FROM memberships
          WHERE user_id = ? AND state IN ('active','prepaid_pending_launch')
          ORDER BY CASE tier WHEN 'pro' THEN 0 WHEN 'prime' THEN 1 ELSE 2 END, expires_at DESC`
      )
      .bind(userId)
      .all<MembershipRow>();
    return results;
  } catch (e) {
    console.error('reservation conversion on read failed', userId, e instanceof Error ? e.message : String(e));
    return rows;
  }
}

/** Convenience for routes that already loaded the session user. */
export async function effectiveTier(env: Env, user: SessionUser): Promise<{ tier: Tier; active: boolean }> {
  const s = await getTierStatus(env.DB, user.id);
  return { tier: s.tier, active: s.active };
}

// ------------------------------------------------- the PRO purchase context

const collapse = (s: unknown) => String(s ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

function phoneKey(raw: unknown): string {
  const s = String(raw ?? '');
  return normalizePhone(s) ?? s.replace(/\D+/g, '');
}

/**
 * Is this address the customer's current APPROVED default PRO address
 * (approved_addresses, 0003)? Read-only: approval/change flows live in the
 * PRO administration module. Matching normalizes harmless whitespace/case and
 * phone formats — it never mutates anything. No approved row (non-PRO users,
 * or PRO before approval) → false.
 */
export async function isApprovedDefaultAddress(
  db: D1Database,
  userId: string,
  address: Record<string, unknown>
): Promise<boolean> {
  const approved = await db
    .prepare(
      `SELECT name, phone_e164, address, landmark FROM approved_addresses
        WHERE user_id = ? AND state = 'approved'
        ORDER BY version DESC LIMIT 1`
    )
    .bind(userId)
    .first<{ name: string; phone_e164: string; address: string; landmark: string }>();
  if (!approved) return false;
  return (
    collapse(address.name) === collapse(approved.name) &&
    collapse(address.address) === collapse(approved.address) &&
    phoneKey(address.phone) === phoneKey(approved.phone_e164)
  );
}

/** The customer's default address (the first one when none is marked). */
export async function defaultAddressOf(db: D1Database, userId: string): Promise<Record<string, unknown> | null> {
  return db
    .prepare('SELECT * FROM addresses WHERE user_id = ? ORDER BY is_default DESC, created_at ASC LIMIT 1')
    .bind(userId)
    .first<Record<string, unknown>>();
}

/**
 * THE ONE PRO PURCHASE CONTEXT — computed the same way on every surface that
 * prices a line: the product page, the product quote, the cart and the
 * checkout. CONFIRMED §6.3: PRO purchase benefits (PRO product prices, the
 * pre-order commission waiver, the direct-sale premium waiver, the shipping
 * waiver, priority) exist only at the single approved default PRO address;
 * anywhere else the whole pricing context is ordinary. Active restriction
 * cases (§10) pause the pricing benefits without touching the membership —
 * the resolver applies PRO prices and both availability waivers through one
 * flag, so gating either 'proPricing' or 'noPreorderCommission' pauses that
 * whole context.
 *
 * `address` is the address the money is being quoted FOR: the checkout passes
 * the one the customer selected; the product page and the cart, which have no
 * selection yet, pass nothing and are judged at the customer's DEFAULT
 * address — the address a checkout would open on. So a PRO whose default
 * address is not (yet) approved sees the surcharge on the product page, in
 * the cart and at the checkout alike, instead of a price the door will not
 * honour. Recomputed per request, never stored.
 */
export interface PricingTierContext {
  tierStatus: TierStatus;
  /** The judged address matches the approved default PRO address. */
  atApprovedDefault: boolean;
  /** PRO purchase benefits apply to THIS quote. */
  proContext: boolean;
  /** What the resolver is told as `tierActive`: PRO only inside proContext. */
  pricingTierActive: boolean;
}

export async function pricingTierContext(
  db: D1Database,
  userId: string,
  address?: Record<string, unknown> | null
): Promise<PricingTierContext> {
  const tierStatus = await getTierStatus(db, userId);
  let atApprovedDefault = false;
  if (tierStatus.tier === 'pro' && tierStatus.active) {
    const judged = address === undefined ? await defaultAddressOf(db, userId) : address;
    atApprovedDefault = judged ? await isApprovedDefaultAddress(db, userId, judged) : false;
  }
  const proContext =
    atApprovedDefault &&
    benefits.proPricing(tierStatus) &&
    benefits.noPreorderCommission(tierStatus);
  return {
    tierStatus,
    atApprovedDefault,
    proContext,
    pricingTierActive:
      tierStatus.tier === 'pro'
        ? proContext
        : tierStatus.tier === 'prime'
          ? benefits.premiumPricing(tierStatus)
          : tierStatus.active,
  };
}

// Backward-compatible named helpers. All of them delegate to the matrix above;
// routes do not own tier comparisons.
export const benefits = {
  merchantProfile: (t: TierStatus) => hasEntitlement(t, 'merchantProfile'),
  merchantStore: (t: TierStatus) => hasEntitlement(t, 'merchantStore'),
  merchantProducts: (t: TierStatus) => hasEntitlement(t, 'merchantProducts'),
  merchantOrders: (t: TierStatus) => hasEntitlement(t, 'merchantOrders'),
  communityOffers: (t: TierStatus) => hasEntitlement(t, 'communityOffers'),
  merchantAnalytics: (t: TierStatus) => hasEntitlement(t, 'merchantAnalytics'),
  merchantSubdomain: (t: TierStatus) => hasEntitlement(t, 'merchantSubdomain'),
  exclusiveCoupons: (t: TierStatus) => hasEntitlement(t, 'exclusiveCoupons'),
  exclusiveSections: (t: TierStatus) => hasEntitlement(t, 'exclusiveSections'),
  memberOffers: (t: TierStatus) => hasEntitlement(t, 'memberOffers'),
  premiumPricing: (t: TierStatus) => hasEntitlement(t, 'premiumPricing'),
  premiumDelivery: (t: TierStatus) => hasEntitlement(t, 'premiumDelivery'),
  premiumBadge: (t: TierStatus) => hasEntitlement(t, 'premiumBadge'),
  premiumRewards: (t: TierStatus) => hasEntitlement(t, 'premiumRewards'),
  proPricing: (t: TierStatus) => hasEntitlement(t, 'proPricing'),
  freeDelivery: (t: TierStatus) => hasEntitlement(t, 'freeDelivery'),
  noPreorderCommission: (t: TierStatus) => hasEntitlement(t, 'noPreorderCommission'),
  /** Compatibility name; this is a PRO status badge, never KYC verification. */
  verifiedMerchant: (t: TierStatus) => hasEntitlement(t, 'proMerchantBadge'),
  proMerchantBadge: (t: TierStatus) => hasEntitlement(t, 'proMerchantBadge'),
  priorityService: (t: TierStatus) => hasEntitlement(t, 'priorityService'),
  priorityDelivery12h: (t: TierStatus) => hasEntitlement(t, 'priorityDelivery12h'),
  bnpl: (t: TierStatus) => hasEntitlement(t, 'bnpl'),
  proExclusive: (t: TierStatus) => hasEntitlement(t, 'proExclusive'),
  proServicesDiscount: (t: TierStatus) => hasEntitlement(t, 'proServicesDiscount'),
  proFreeReturn14: (t: TierStatus) => hasEntitlement(t, 'proFreeReturn14'),
  primeDeliveryEligible: (t: TierStatus) => hasEntitlement(t, 'premiumDelivery'),
};

/** PRO shipping rules supersede the inherited PREMIUM rule for a PRO order. */
export function shippingEntitlementContext(t: TierStatus): {
  proShippingEntitled: boolean;
  premiumShippingEntitled: boolean;
} {
  const pro = benefits.freeDelivery(t);
  return {
    proShippingEntitled: pro,
    premiumShippingEntitled: !pro && benefits.primeDeliveryEligible(t),
  };
}

/**
 * «PRO + طلب مسبق مدفوع مقدمًا = فلمنت هدية» — the whole rule, in one
 * testable place.
 *
 * It lives here rather than inline in the checkout because it is a membership
 * rule, and every other one is here; the checkout supplies the facts and takes
 * the answer. The gift is worth 0 IQD on every total — the customer pays the
 * same price and a spool ships in the box — so nothing about it belongs in the
 * price resolver, the shipping quote or the wallet ledger.
 *
 * All four conditions are necessary:
 *   proContext        active PRO at the single approved default address, the
 *                     same gate every other PRO purchase benefit passes. An
 *                     order priced as ordinary does not earn a PRO gift.
 *   isPreorder        the order is on a pre-order journey; a direct sale earns
 *                     nothing, because the promise is about waiting.
 *   dueOnDeliveryIqd  exactly 0 — «مدفوع مقدمًا» means nothing is left to
 *                     collect at the door.
 *   a configured gift the owner has both enabled AND named a product for.
 *     An enabled switch with no product grants nothing; the admin endpoint
 *     refuses to store that combination, and this refuses to honour it if it
 *     somehow exists.
 */
export interface PreorderGiftConfig {
  enabled?: boolean;
  product_id?: string;
  label_ar?: string;
  qty?: number;
}

export interface PreorderGiftSnapshot {
  kind: 'preorder_filament';
  reason: 'pro_prepaid_preorder';
  product_id: string;
  label_ar: string;
  qty: number;
  /** Always 0: it is stock the store gives, not a discount on the total. */
  value_iqd: 0;
  granted_at: string;
}

export function preorderGiftFor(input: {
  config: PreorderGiftConfig | null | undefined;
  proContext: boolean;
  isPreorder: boolean;
  dueOnDeliveryIqd: number;
  now: string;
}): PreorderGiftSnapshot | null {
  const cfg = input.config;
  if (!cfg?.enabled || !cfg.product_id) return null;
  if (!input.proContext || !input.isPreorder) return null;
  if (input.dueOnDeliveryIqd !== 0) return null;
  const qty = Number.isInteger(cfg.qty) && (cfg.qty as number) > 0 ? (cfg.qty as number) : 1;
  return {
    kind: 'preorder_filament',
    reason: 'pro_prepaid_preorder',
    product_id: cfg.product_id,
    label_ar: cfg.label_ar ?? '',
    qty,
    value_iqd: 0,
    granted_at: input.now,
  };
}
