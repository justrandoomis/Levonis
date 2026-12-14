/**
 * The shapes the member/authority screens read, mirrored from the handlers
 * that produce them in worker/routes/admin.ts and worker/routes/telegram.ts.
 *
 * `financial` IS OPTIONAL HERE BECAUSE IT IS OPTIONAL ON THE WIRE — that is the
 * whole mandate, expressed as a type.
 *
 *   «cost وجميع تفاصيل الربح متاحة فقط للمالك/الدور المالي. مساعد الأدمن
 *    العادي لا يراها في API ولا في HTML ولا في export»
 *
 * The server does not send an empty object, a zero or a null for a restricted
 * admin: it never runs the queries, so the KEY IS ABSENT. Typing it as `?`
 * rather than `| null` means TypeScript refuses to let this screen read a
 * lifetime value without first proving it was given one, and every financial
 * figure below is therefore unreachable in a build where the account may not
 * see money. A `| null` would have let `financial!.lifetime_value_iqd` compile.
 */

export type AdminScope = 'full' | 'assistant' | null;

/** The identity-only answer of GET /api/admin/users/lookup. */
export interface UserLookupResult {
  id: string;
  email: string;
  username: string | null;
  name: string;
  role: 'customer' | 'merchant' | 'admin';
  admin_scope: AdminScope;
  membership_tier: string;
  created_at: string;
  /** INITIAL_ADMIN_EMAIL — can never be demoted or restricted. */
  is_owner: boolean;
  /** The acting admin's own row — nobody removes their own administrator role. */
  is_self: boolean;
}

export interface MemberRestriction {
  id: string;
  kind: string;
  case_type: string;
  state: string;
  reason: string;
  benefit_flags: string[];
  opened_at: string;
  resolved_at: string | null;
}

export interface MemberChannel {
  channel: string;
  enabled: boolean;
  is_primary: boolean;
  updated_at: string;
}

export interface MemberDetail {
  identity: {
    id: string;
    email: string;
    username: string | null;
    name: string;
    role: 'customer' | 'merchant' | 'admin';
    admin_scope: AdminScope;
    is_owner: boolean;
    is_self: boolean;
    phone_e164: string | null;
    country: string | null;
    locale: string;
    email_verified_at: string | null;
    onboarding_state: string | null;
    created_at: string;
    updated_at: string;
  };
  membership: {
    tier: string;
    legacy_plan: string;
    /** Epoch ms; 0 = no term. */
    expiry: number;
    term_days: number;
    is_investor: boolean;
    checkin_streak: number;
  };
  activity: {
    orders_total: number;
    orders_delivered: number;
    orders_cancelled: number;
    orders_open: number;
    last_order_at: string | null;
    /** A FLOOR, not a fact: expired and signed-out sessions are deleted. */
    newest_session_at: string | null;
    live_sessions: number;
  };
  /** Absent for an admin outside the KYC desk (DECISIONS row 261); null when the member has no case. */
  kyc?: { state: string; reason: string; submitted_at: string | null; decided_at: string | null } | null;
  restrictions: MemberRestriction[];
  active_restrictions: number;
  channels: MemberChannel[];
  approved_address: { version: number; state: string; requested_at: string | null; approved_at: string | null } | null;
  bnpl_state: string;
}

/** Present ONLY for an account the server judged financial. */
export interface MemberFinancial {
  lifetime_value_iqd: number;
  delivered_value_iqd: number;
  /** SPENDABLE cents (settled minus holds) — what the member can use. */
  wallet_usd_cents: number;
  /** The same balance in the member's dinars (migration 0108), as their own
   *  wallet page shows it; absent from a server older than the field. */
  wallet_iqd?: number;
  wallet_points: number;
  bnpl_credit_limit_iqd: number;
  bnpl_outstanding_iqd: number;
}

export interface MemberDetailResponse {
  /** In THIS response an alias of money scope (lifetime value, wallet, BNPL
   *  limit are money, not cost — owner decision 2); see `can_move_money`. */
  can_view_financials: boolean;
  /** Owner or full-scope admin; absent from a server older than S1. */
  can_move_money?: boolean;
  member: MemberDetail;
  financial?: MemberFinancial;
}

/** A row of GET /api/telegram/admin/tg-identities. */
export interface TelegramIdentity {
  telegram_user_id: number;
  user_id: string;
  name: string;
  username: string | null;
  /** Live AND the site account is still an admin — the server decides this. */
  active: boolean;
  site_role: string;
  label: string;
  created_at: string;
  created_by: string | null;
  revoked_at: string | null;
  revoke_reason: string;
}

// ------------------------------------------------ the redesigned screen (2026-12-14)

/** A row of GET /api/admin/users (worker/routes/admin.ts). */
export interface AdminUserRow {
  id: string;
  email: string;
  username: string | null;
  name: string;
  role: 'customer' | 'merchant' | 'admin';
  is_investor: number;
  /** The `users` cache — NOT the membership (audit R2); `membership` is. */
  membership_tier: 'free' | 'plus' | 'pro' | 'prime';
  subscription_expiry: number;
  created_at: string;
  /**
   * NULL/'full' = money actions, 'assistant' = catalogue and operations
   * (worker/lib/adminScope.ts). NEITHER sees a cost: cost is the main admin's
   * alone (owner decision 2).
   */
  admin_scope?: AdminScope;
  /** The main admin (INITIAL_ADMIN_EMAIL), the one account that sees cost. */
  is_owner?: boolean;
  /** Absent from a server older than the redesign. */
  phone_e164?: string | null;
  email_verified?: boolean;
  membership?: { tier: string; state: string; expires_at: string | null } | null;
  active_restrictions?: number;
  last_seen_at?: string | null;
}

export interface AdminUsersPage {
  users: AdminUserRow[];
  total: number;
  total_all?: number;
  has_more?: boolean;
  can_filter_balance?: boolean;
}

/** GET /api/support/admin/members/:id — the parts this screen reads. */
export interface SupportMemberView {
  can_move_money?: boolean;
  member: {
    tier_status?: { tier: string; active: boolean; expires_at?: string | null; state?: string | null } | null;
    memberships: Array<{
      id: string;
      plan_id: string;
      tier: string;
      state: string;
      duration_months: number;
      /** Money: present only for an admin with money scope. */
      price_paid_iqd?: number;
      purchased_at: string | null;
      starts_at: string | null;
      expires_at: string | null;
      source: string;
    }>;
    debt?: { bnpl_enabled?: boolean; eligible?: boolean; eligibility_reason?: string | null; account_state?: string };
    restriction_cases: Array<{
      id: string;
      case_type: string;
      kind: string;
      state: string;
      reason: string;
      benefit_flags: string[];
      decision: string | null;
      decision_reason: string;
      opened_at: string;
      resolved_at: string | null;
    }>;
    support_ticket_count: number;
  };
}

/** One row of GET /api/admin/users/:id/activity. */
export interface MemberActivityEvent {
  id: number;
  action: string;
  at: string;
  actor: { name: string; is_member: boolean } | null;
  detail: Record<string, unknown>;
}

/** The parts of GET /api/devices/admin/units this screen reads. */
export interface MemberDevice {
  unit_id: string;
  product: { name: string; name_ar: string; name_ckb: string };
  serial: string | null;
  delivered_at: string | null;
  warranty: { state: string; end_at: string | null; cover_end_at?: string | null };
}

/** The parts of a trade-in queue row this screen reads. */
export interface MemberTradeIn {
  id: string;
  chip?: string;
  status: string;
  name: string;
  created_at: string;
}

/** GET /api/memberships/plans — a plan. */
export interface MembershipPlan {
  id: string;
  tier: string;
  duration_months: number;
  purchasable?: boolean;
}
