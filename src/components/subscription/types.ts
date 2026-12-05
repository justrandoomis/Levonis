/**
 * The membership API as this page reads it. Kept local to the page on
 * purpose — src/lib/api.ts belongs to another change; these mirror
 * worker/routes/memberships.ts field for field.
 */
import type { AnyTier, PaidTier } from './tierMeta';

export interface ApiPlan {
  id: string;
  tier: PaidTier;
  duration_months: number;
  /** null = unpriced — an honest "not purchasable yet", never a zero. */
  price_iqd: number | null;
  purchasable: boolean;
  /** Math.round(price / months), computed by the server; null while unpriced. */
  per_month_iqd: number | null;
  sort: number;
  /**
   * The tier is PAUSED (PRO, migration 0145): «قريبًا — يتم العمل على تطوير
   * النظام». No price is sent and nothing can be bought — not the same thing
   * as an unpriced plan, and the page says which.
   */
  paused?: boolean;
}

export interface LaunchInfo {
  launch_at: string | null;
  activated: boolean;
}

/** Conditional perks, as the server reports them switched on right now. */
export interface PlanFeatures {
  /** Always false since the printer gift became a manual grant; kept for the wire shape. */
  printer_gift: boolean;
  preorder_gift: boolean;
}

/** Free-delivery thresholds from the same shipping policy the quote engine applies. */
export interface DeliveryThresholds {
  pro_threshold_iqd: number;
  prime_threshold_iqd: number;
}

export interface PlansResponse {
  plans: ApiPlan[];
  /** PRO paused (0145). Absent on an older server = not paused. */
  pro_pause?: { paused: boolean; since: string | null };
  launch: LaunchInfo;
  features?: PlanFeatures;
  delivery?: DeliveryThresholds;
  /**
   * The canonical capability matrix (ENTITLEMENT_MINIMUM_TIER), resolved per
   * tier on the server. The comparison reads its ticks from here, so an
   * inherited benefit is a tick in every higher column by construction.
   */
  entitlement_contract?: {
    minimum_tier: Record<string, PaidTier>;
    tiers: Record<PaidTier, Record<string, boolean>>;
  };
  /** Daily check-in points multiplier per tier, in hundredths (150 = ×1.5). */
  points_multiplier_x100?: Record<PaidTier, number>;
  /** PRO's services discount and the return windows (owner, 2026-11-19); null while PRO is paused, absent on an older server. */
  pro_extras?: ProExtras | null;
  /** The filament purchase limit per plan, as the checkout enforces it (absent on an older server). */
  filament_limits?: FilamentLimits;
  /**
   * «مهرجان الشتاء» (DECISIONS row 386), as the server judges it now: whether
   * it runs, and which perks. While `memberships_paused` nothing is sold.
   * Absent on an older server = no event.
   */
  winter_event?: { active: boolean; memberships_paused: boolean; membership_free_for_all: boolean; no_filament_limit: boolean };
}

/** Pieces of ONE filament product per `window_days`, per plan; null = unlimited. */
export interface FilamentLimits {
  enabled: boolean;
  window_days: number;
  per_tier: { none: number | null; plus: number | null; prime: number | null; pro: number | null };
}

/** The figures behind PRO's `proServicesDiscount` and `proFreeReturn14` entitlements, from the server. */
export interface ProExtras {
  services_discount_pct: number;
  /** false only while the owner's printer list has Personal delivery disabled (absent = offered): no line names it then. */
  personal_delivery?: false;
  return_window_days: { default: number; pro: number };
}

export interface ApiMembership {
  id: string;
  plan_id: string;
  tier: PaidTier;
  state: 'pending_payment' | 'prepaid_pending_launch' | 'active' | 'expired' | 'cancelled' | string;
  duration_months: number;
  price_paid_iqd: number;
  purchased_at: string;
  starts_at: string | null;
  expires_at: string | null;
  source: string;
  /** Set while this PRO membership is frozen by the pause. */
  paused_at?: string | null;
}

/**
 * A card whose clock is stopped. 'pro_pause' (0145): a PRO card, its PRO
 * benefits waiting. 'winter_event' («مهرجان الشتاء», DECISIONS row 386): any
 * tier, every benefit kept — only the days stop. Absent `reason` (an older
 * server) = 'pro_pause'.
 */
export interface PausedMembership {
  tier: PaidTier;
  reason?: 'pro_pause' | 'winter_event';
  since: string;
  remaining_days: number | null;
}

export interface TierStatus {
  tier: AnyTier;
  active: boolean;
  expires_at: string | null;
  pending_launch: { tier: PaidTier; duration_months: number } | null;
  /** Benefits paused by an active restriction case — shown to the member. */
  gated_benefits?: string[];
  /**
   * The member's PRO card while PRO is paused; `tier` above is then what it
   * acts as (PREMIUM) and `expires_at` is null — a frozen clock has no end.
   */
  paused?: PausedMembership | null;
}

export interface MineResponse {
  status: TierStatus;
  /** The authenticated user's server-derived capability snapshot. */
  entitlements?: Record<string, boolean>;
  memberships: ApiMembership[];
  referral?: { code: string; rewards: unknown[] };
  launch: LaunchInfo;
}

/** GET /api/memberships/quote — what buying the plan would do for THIS account. */
export type PurchaseQuote =
  | {
      ok: true;
      plan: ApiPlan;
      price_iqd: number;
      credit_iqd: number;
      charge_iqd: number;
      exchange_rate: number;
      charge_usd_cents: number;
      balance_usd_cents: number;
      shortfall_usd_cents: number;
      /**
       * THE WALLET IN DINARS — what /wallet prints, and what the purchase's
       * affordability is decided in (quotePayload, migration 0108). Absent
       * only from a server older than that.
       */
      balance_iqd?: number;
      shortfall_iqd?: number;
      activate_now: boolean;
      launch_at: string | null;
      expires_at: string | null;
      /** The lower tier this purchase ends (active, or a prepaid reservation) and credits. */
      upgrade_from_tier: PaidTier | null;
    }
  | { ok: false; code: string; message: string; plan: ApiPlan };

/** What the page sends back with the confirmation: the very figures it displayed. */
export interface ConfirmedFigures {
  charge_iqd: number;
  charge_usd_cents: number;
}

export interface SubscribeResponse {
  replay: boolean;
  membership: ApiMembership;
  charged_iqd: number;
  charged_usd_cents: number;
  credit_iqd: number;
  upgraded_from?: PaidTier | null;
}

export type PurchaseResult =
  | { kind: 'ok'; res: SubscribeResponse }
  | { kind: 'err'; code?: string; message: string };
