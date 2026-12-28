import type { HostInfo } from './hosts';
import { computeCompletion } from './profileCompletion';
import { maskPhone } from './phone';
import { DISPUTES_GRANT, KYC_REVIEW_GRANT, canMoveMoney, canReviewMerchantsHint, canViewCost, canWriteCost, capabilityHint, isOwner, isUnverifiedOwner, normalizeAdminScope } from './adminScope';

export interface Env {
  DB: D1Database;
  /** Local edge counters used by the live storefront before D1/session access. */
  SHOP_BURST?: RateLimit;
  SHOP_SUSTAINED?: RateLimit;
  SHOP_PRESSURE?: RateLimit;
  /** Legacy mixed bucket. Kept during migration and as a local fallback. */
  BUCKET: R2Bucket;
  /** New public-safe media bucket. Optional during rolling/local setup. */
  R2_PUBLIC?: R2Bucket;
  /** New authenticated/sensitive media bucket. Optional during rolling/local setup. */
  R2_PRIVATE?: R2Bucket;
  VISUAL_ENABLED?: string;
  VISUAL_COMPACT?: string;
  /** Authenticated private Cloudflare service. Takes precedence over the optional origin. */
  VISUAL_CPU?: Fetcher;
  VISUAL_KEEP_WARM?: string;
  VISUAL_URL?: string;
  /** Explicit opt-in to billable scale-down of oversized *catalogue* originals. */
  VISUAL_LARGE_IMAGES?: string;
  VISUAL_TOKEN?: string;
  /**
   * Cloudflare Workers Images — server-side format conversion.
   *
   * OPTIONAL, and that is not hedging: `wrangler dev` without the entitlement,
   * a unit test, and an account whose Images subscription lapses all present
   * the same way — `undefined`. `worker/lib/imageConvert.ts` is the only place
   * allowed to read it, so there is exactly one answer to "what happens when it
   * is not there" instead of one per call site.
   */
  IMAGES?: ImagesBinding;
  /**
   * Workers AI (wrangler.jsonc `ai`, declared on env.staging only). Undefined in unit tests, in local dev and on
   * env.dark, and the support assistant then stays in basic mode. Defined is not the same as working: under
   * `wrangler dev --local` every call fails, so a failed call is basic mode too.
   */
  AI?: Ai;
  /**
   * The chat's live connection (wrangler.jsonc `durable_objects`, worker/lib/chatHub.ts). Optional: in a unit test, on
   * env.dark and after a rollback by configuration it is undefined, nothing is published and every screen polls.
   */
  CHAT_HUB?: DurableObjectNamespace;
  ASSETS: Fetcher;
  /**
   * DEV ONLY (the Bambu import's local dry run, scripts/e2e-bambu-import.mjs): a loopback origin that serves the
   * store.bblcdn.com paths under `wrangler dev --local --var CATALOG_IMPORT_MEDIA_ORIGIN:http://127.0.0.1:<port>`.
   * Never declared in wrangler.jsonc, and honoured only for a request addressed to a loopback host with a
   * loopback http origin (worker/lib/catalogImport/media.ts `standInFetcher`), so production cannot take it.
   */
  CATALOG_IMPORT_MEDIA_ORIGIN?: string;
  GOOGLE_CLIENT_ID: string;
  INITIAL_ADMIN_EMAIL: string;
  EXTRA_ALLOWED_ORIGINS: string;
  // Optional secrets — features stay honestly disabled until configured.
  GEMINI_API_KEY?: string;
  /**
   * IQWealth's keyed API — the Iraqi parallel-market USD/IQD (FX programme plan
   * §3, §6). A Worker SECRET set in the dashboard; workflow 7 never puts or
   * deletes it (tests/workflowSecrets.test.ts). Read by ONE function,
   * `iqwealthRequest` (worker/lib/fx/providers/iqwealth.ts), which checks its
   * shape, sends it in the X-API-Key header to one fixed host and never logs or
   * stores it. Without it the USD/IQD pair stays honestly NOT_CONFIGURED.
   */
  IRAQ_PARALLEL_FX_API_KEY?: string;
  /**
   * The provider API key (Anthropic) of the support assistant AI layer (DECISIONS row 262). A Worker SECRET the owner set in the
   * dashboard; workflow 7 reports its binding type only and never puts, reads or deletes it
   * (tests/workflowSecrets.test.ts). Sent only in the x-api-key header to the provider host, never logged, stored
   * or returned. Without it every assistant task stays in basic mode.
   */
  ANTHROPIC_API_KEY?: string;
  /**
   * The Creative Studio's vault key (docs/CREATIVE_STUDIO.md §4, DECISIONS row 270): "v1:<base64 of 32 random
   * bytes>", a comma-separated ring for rotation (the last key encrypts, older ones still decrypt) — the same
   * format as KYC_ENC_KEY, never the same value. A Worker SECRET the owner sets in the dashboard; no workflow puts,
   * reads or deletes it (tests/workflowSecrets.test.ts). Its ONE reader is worker/lib/creative/keyVault.ts, which
   * seals a provider key the owner typed in the studio settings with it. Without it typing a key is refused
   * (ENCRYPTION_NOT_CONFIGURED) and the studio uses ANTHROPIC_API_KEY when that is set.
   */
  CREATIVE_STUDIO_ENC_KEY?: string;
  EMAIL_API_KEY?: string; // e.g. a Resend API key, enables password-reset email
  EMAIL_FROM?: string;
  TELEGRAM_BOT_TOKEN?: string; // the CUSTOMER bot: linking, OTP, account messages
  /**
   * WasenderAPI bearer token — the WhatsApp channel (OTP sign-in and customer
   * notifications). It authenticates ONE linked WhatsApp session, so unlike
   * every other secret here its presence does not mean the channel works: the
   * shop's phone can be logged out while the token stays valid. Ask
   * `wasenderStatus()` when it matters.
   */
  WASENDER_API_KEY?: string;
  /**
   * Meta Conversions API (worker/lib/metaCapi.ts): the access token generated in
   * Events Manager for dataset 906446185408755. A dashboard SECRET on the live
   * Worker (`wrangler secret put META_CAPI_ACCESS_TOKEN --env staging`); sent only
   * in the POST body to graph.facebook.com, never logged, stored or returned.
   * Without it no server event leaves.
   */
  META_CAPI_ACCESS_TOKEN?: string;
  /**
   * Optional: an Events Manager "Test events" code. While set, Meta shows the
   * server events in its Test events tab and keeps them out of the dataset's
   * reporting — set it to check the integration, then delete it.
   */
  META_CAPI_TEST_EVENT_CODE?: string;
  /**
   * LEGACY FALLBACK (0080). The single chat the customer bot posted admin
   * notifications into before the admin bot existed. It is still honoured when
   * no admin group has been bound, so nothing goes dark mid-migration — but the
   * group discovered by `/topic_here` (`telegram_admin_config`) OUTRANKS it the
   * moment it exists. Nobody has to edit this secret again.
   */
  TELEGRAM_ADMIN_CHAT_ID?: string;
  /**
   * THE SECOND BOT — @alilevobot (0080). Completely separate from the customer
   * bot: its own token, its own webhook secret, its own webhook path, its own
   * update-dedup table. It talks ONLY to the admin group and to admins in a
   * private chat, and never DMs a customer.
   */
  TELEGRAM_ADMIN_BOT_TOKEN?: string;
  /** Compared against X-Telegram-Bot-Api-Secret-Token on the ADMIN webhook.
   *  Unset = the admin webhook is honestly 503, exactly like the customer one. */
  TELEGRAM_ADMIN_WEBHOOK_SECRET?: string;
  /**
   * Comma-separated NUMERIC Telegram user ids allowed to command the admin bot,
   * e.g. "6404042791,123456789". Numeric ids only — a @username is not an
   * identity (it is re-assignable and spoofable in display), so it grants
   * nothing. This is the BOT-level door; money still needs the site role, which
   * `resolveAdminActor` reads from `admin_tg_identities` + `users.role` at
   * click time.
   */
  TELEGRAM_ADMIN_USER_IDS?: string;
  /**
   * Comma-separated USER ids of the probe accounts the owner registered
   * (push 1s, S7): a refusal heard by a request SIGNED IN as one of them is
   * not written to `security_events` (worker/lib/securityEvents.ts). Never the
   * owner's own id, never a guest, never matched by user agent or any other
   * header — an anonymous probe is recorded like anyone. Unset = no exemption.
   */
  SECURITY_PROBE_USER_IDS?: string;
  /**
   * The deception layer's HMAC key (worker/lib/deception/canary.ts): canary
   * tokens in decoy answers and the signed device tag. OPTIONAL — without it a
   * built-in pepper is used, and a forged canary or tag can only get its own
   * sender blocked. A Worker SECRET when set; never logged, never stored,
   * never sent anywhere.
   */
  SECURITY_CANARY_KEY?: string;
  /** Trusted absolute origin for links in emails (per environment). Never
   *  derive email links from the request Host header. */
  APP_ORIGIN?: string;
  INDEXNOW_KEY?: string;
  /** The registrable domain merchant storefronts live under, e.g.
   *  "levonis-iq.com". Drives subdomain resolution and the shared session
   *  cookie. Derived from APP_ORIGIN when unset; when NEITHER is set no host
   *  is ever treated as a merchant, which is the safe direction — the
   *  platform refuses to guess which domain it is rather than believing the
   *  Host header. */
  STORE_ROOT_DOMAIN?: string;
  /** Staging safety: comma-separated allowlist; when set, outbound email is
   *  only sent to these addresses (other requests behave normally but skip
   *  the send). Leave unset in production. */
  EMAIL_ALLOWED_RECIPIENTS?: string;
  /** `on` makes an EMPTY `EMAIL_ALLOWED_RECIPIENTS` mean "nobody" — the dark core's setting */
  EMAIL_ALLOWLIST_REQUIRED?: string;
  /** `on`: a new password is also looked up in Have I Been Pwned (k-anonymity,
   *  fails open) — worker/lib/passwordPolicy.ts. Anything else: built-in list only. */
  PASSWORD_BREACH_CHECK?: string;
  /** Cloudflare Turnstile's PUBLIC site key (a var) — worker/lib/turnstile.ts. */
  TURNSTILE_SITE_KEY?: string;
  /** Cloudflare Turnstile's secret (a Worker secret). Absent: the human check is off. */
  TURNSTILE_SECRET_KEY?: string;
  /** Secret compared against Telegram's X-Telegram-Bot-Api-Secret-Token
   *  webhook header; the webhook stays honestly disabled until set. */
  TELEGRAM_WEBHOOK_SECRET?: string;
  /** KYC evidence encryption key, format "v1:<base64 32 bytes>" (see
   *  lib/sealbox.ts). KYC submission stays disabled until set. */
  KYC_ENC_KEY?: string;
  /** LEVO Studio sign-in handoff (routes/studio.ts). Shared secret the Studio
   *  worker presents on the server-to-server code exchange; handoff endpoints
   *  answer honest 503s until it is set per environment. Never logged. */
  STUDIO_HANDOFF_SECRET?: string;
  /** Comma-separated exact origins allowed as Studio handoff destinations,
   *  e.g. "https://studio.levonis-iq.com". Empty = handoff disabled. */
  STUDIO_ALLOWED_DESTINATIONS?: string;
  /** Al-Waseet Merchant API credentials. SECRETS, never settings rows and
   *  never serialized: the owner's rule is "لا تكشف بيانات الدخول أو الـtoken
   *  في Frontend", and a settings row is readable by every admin screen.
   *  Delivery integration stays honestly disabled until all three are set. */
  ALWASEET_BASE_URL?: string;
  ALWASEET_USERNAME?: string;
  ALWASEET_PASSWORD?: string;
  /**
   * LEVONIS PRINT CLOUD (docs/PRINT_CLOUD.md §13). All three optional; each
   * feature they open stays honestly off without them.
   *  - PRINT_CLOUD_DEV_PAYMENTS: exactly 'on' enables the DEVELOPMENT payment
   *    adapter (a customer «pays» their own order). Never set it in a deployed
   *    environment; workflow 7 carries vars forward and none names it.
   *  - PRINT_CLOUD_PAYMENT_WEBHOOK_SECRET: a SECRET (≥ 32 chars) a payment
   *    processor signs its webhook with; unset = the gateway adapter is off.
   *  - PRINT_CLOUD_FILE_URL_SECRET: a SECRET (≥ 32 chars) for short-lived
   *    signed model-file download links; unset = links refused (503), the
   *    owner's authenticated download still works.
   */
  PRINT_CLOUD_DEV_PAYMENTS?: string;
  PRINT_CLOUD_PAYMENT_WEBHOOK_SECRET?: string;
  PRINT_CLOUD_FILE_URL_SECRET?: string;

  // ------------------------------------------------------------------ Phase 1
  // The event bus and the named entrypoints (02-MIGRATION-PLAN.md 1.6). EVERY
  // one of these is optional and absent on the live Worker today, and the code
  // behind them is a no-op while they are: the monolith with none of them set
  // behaves exactly as it did before they existed. They are bound in `env.dark`
  // first (1.4/1.7) and on the live Worker only at G2 (2.2).
  /** Consumer Workers this Worker fans events out to. Absent = outbox rows accumulate, nothing is delivered. */
  AUDIT?: EventConsumerBinding;
  ANALYTICS?: EventConsumerBinding;
  ADS?: EventConsumerBinding;
  NOTIFICATIONS?: EventConsumerBinding;
  /** Queue producers for `EVENT_BUS_MODE=queue`; the same dispatcher drives both. */
  Q_AUDIT?: EventQueueBinding;
  Q_ANALYTICS?: EventQueueBinding;
  Q_ADS?: EventQueueBinding;
  Q_NOTIFICATIONS?: EventQueueBinding;
  /** `on` publishes; anything else (the default) appends no statement anywhere. */
  EVENT_BUS_ENABLED?: string;
  /** `rpc` (default) | `queue`. */
  EVENT_BUS_MODE?: string;
  /** base64url PKCS#8 / raw public half of the core's event + hop signing key. Never logged. */
  CORE_SIGNING_KEY?: string;
  CORE_SIGNING_PUBLIC_KEY?: string;
  /** `service:kid:publicKey,…` — the callers whose hop envelopes the entrypoints accept. */
  ALLOWED_CALLER_KIDS?: string;
  /** `off` (today) | `log` | `on` — the inbound gateway assertion on HTTP. */
  GATEWAY_ONLY?: string;
  /** Constant-time-compared token that lets a health probe past the gateway assertion. */
  HEALTH_PROBE_TOKEN?: string;
  /** Deployed commit, echoed by health as `ver`. */
  LEVONIS_VERSION?: string;
}

/** What a bound consumer Worker exposes (`packages/contracts` `rpc/consumer.ts`). */
export interface EventConsumerBinding {
  deliver(batch: unknown[], hop?: unknown): Promise<{ results: Array<{ event_id: string; result: string; error?: string }> }>;
  health?(): Promise<unknown>;
}

/** What a queue producer binding exposes. */
export interface EventQueueBinding {
  sendBatch(messages: Array<{ body: unknown }>): Promise<void>;
}

export interface SessionUser {
  id: string;
  email: string;
  username: string | null;
  name: string;
  role: 'customer' | 'merchant' | 'admin';
  is_investor: number;
  /** LEGACY cache (pre-0018). Its CHECK admits only free/plus/pro, so a PRIME
   *  member reads 'free' here. Never branch on it — use membership_tier. */
  subscription_plan: 'free' | 'plus' | 'pro';
  /** Effective tier cache written by getTierStatus from the memberships
   *  ledger. Unconstrained column, so it can carry 'prime'. */
  membership_tier: 'free' | 'plus' | 'pro' | 'prime';
  /** NULL/'full' = money actions only; 'assistant' = catalogue and
   *  operations (migration 0021). NEITHER sees a cost: cost is the owner's
   *  alone (owner decision 2, worker/lib/adminScope.ts). */
  admin_scope: string | null;
  /** When the account's address was proven (0003). The owner is honoured for
   *  cost only once it is set (`canViewCost`, critique A10); until then the
   *  owner is told how to set it (OWNER_EMAIL_UNVERIFIED). Read fresh from
   *  `users` on every request by the session loader (`u.*`). */
  email_verified_at?: string | null;
  /** 0177 private grants, set ONLY by the session loader and always [] while
   *  PRIVATE_DELEGATION_ENABLED is false. Never read off a row. */
  private_grants?: readonly string[];
  /** 0204 capability grants (MERCHANT_REVIEW, KYC_REVIEW, DISPUTES), set ONLY by the session loader
   *  and only for an assistant admin. A hint's input, never a gate's. */
  capability_grants?: readonly string[];
  subscription_expiry: number;
  subscription_cost_iqd: number;
  subscription_days: number;
  locale: 'en' | 'ar' | 'ku';
  avatar_key: string | null;
  bio: string;
  website: string;
  profile_json: string;
  /** 0153 — the creator page switch; absent on rows the migration has not reached in a test double. */
  creator_public?: number | null;
  /** Google account subject when this account has Google sign-in linked.
   *  NEVER leaves the server — publicUser exposes only whether it is set. */
  google_sub?: string | null;
  /** ISO 3166-1 alpha-2, or null when the person has not said (0033). */
  country: string | null;
  /** The account's own verified phone, E.164. NULL until Telegram proves it. */
  phone_e164: string | null;
  /** 1 = order updates may go out on WhatsApp, 0 = the customer said no
   *  (migration 0101, default 1). Null on a database that predates it, which
   *  reads as the old behaviour: everyone opted in. */
  notify_whatsapp?: number | null;
  /** 'new' | 'existing' | 'skipped' | 'done' — the signup wizard, not the
   *  profile. A finished wizard with every optional step skipped is 'done'
   *  AND an incomplete profile; they are separate questions (0033). */
  onboarding_state: string | null;
  /** Earliest moment the completion prompt may appear again. Server-side on
   *  purpose: a dismissal in one browser is a dismissal everywhere (0033). */
  profile_prompt_at: string | null;
  profile_prompt_count: number;
  checkin_streak: number;
  last_checkin_day: string | null;
  created_at: string;
}

export type AppContext = {
  Bindings: Env;
  Variables: {
    user: SessionUser | null;
    sessionId: string | null;
    /** When the current session was created (ISO 8601), or null when signed out. */
    sessionCreatedAt: string | null;
    /** Set once per request by the host middleware in worker/index.ts.
     *  Every merchant-scoped route reads it instead of re-parsing the Host,
     *  so there is exactly one place where a hostname becomes a decision. */
    host: HostInfo;
    /**
     * The store the signed-in merchant owns, recorded by `requireStoreOwner`
     * (worker/lib/merchantAuth.ts) so the merchant routers' purge middleware
     * (worker/lib/edgePolicy.ts `purgeStorefrontAfterWrite`) can drop the
     * cached shopfront after any successful write without a second lookup.
     */
    merchantStore?: { id: string; slug: string };
    /** A product slug an admin catalogue write names, for `purgeCatalogueAfterWrite`. */
    catalogueSlug?: string;
    /**
     * The slug a product save moved away from (an opt-in slug change), for
     * `purgeCatalogueAfterWrite`: the old address's answer and share card are
     * dropped with the new one's.
     */
    catalogueRenamedFrom?: string;
    /**
     * Products a catalogue write changed, for the completeness recompute
     * (worker/lib/completenessHooks.ts `completenessAfterWrite`), when the
     * path does not name the product (a create, an import, a bulk save).
     */
    completenessIds?: string[];
  };
};

/** DB stores Iraqi Kurdish as 'ku'; the API speaks 'ckb' (Sorani). */
export function localeToApi(dbLocale: string): 'ar' | 'en' | 'ckb' {
  if (dbLocale === 'ku' || dbLocale === 'ckb') return 'ckb';
  return dbLocale === 'ar' ? 'ar' : 'en';
}
export function localeToDb(apiLocale: string): 'ar' | 'en' | 'ku' {
  if (apiLocale === 'ckb' || apiLocale === 'ku') return 'ku';
  return apiLocale === 'ar' ? 'ar' : 'en';
}

function completionSummary(u: SessionUser) {
  const c = computeCompletion(u as never);
  return { percent: c.percent, complete: c.complete, missing: c.missing };
}

/** Shape sent to the frontend — never includes password_hash or google_sub. */
export function publicUser(u: SessionUser, env: Pick<Env, 'INITIAL_ADMIN_EMAIL'>) {
  const ownerEnv = env as Env;
  return {
    id: u.id,
    email: u.email,
    username: u.username,
    name: u.name,
    role: u.role,
    isAdmin: u.role === 'admin',
    is_investor: !!u.is_investor,
    // Both are sent during the rollout: subscription_plan for any client build
    // still in the wild, membership_tier as the value every current surface
    // reads. A PRIME member is 'free' in the legacy field and 'prime' here.
    subscription_plan: u.subscription_plan,
    membership_tier: u.membership_tier ?? u.subscription_plan ?? 'free',
    // HINTS ONLY (owner decision 2): the admin UI hides panels it would not
    // be allowed to fill anyway. The SERVER refuses regardless. Each flag is
    // the very predicate the routes use, owner folded in first, so a hint can
    // never disagree with the rule; the client compares with `=== true`, so
    // a flag an older server does not send hides the screen.
    admin_scope: u.role === 'admin' ? (normalizeAdminScope(u.admin_scope) ?? 'full') : null,
    is_owner: u.role === 'admin' && isOwner(ownerEnv, u),
    can_view_cost: canViewCost(ownerEnv, u),
    can_write_cost: canWriteCost(ownerEnv, u),
    can_move_money: canMoveMoney(ownerEnv, u),
    // «طلبات اعتماد التجار» (Community V3 push 1.2): the owner, full admins,
    // and an assistant holding a live MERCHANT_REVIEW grant (owner decision
    // C5). Hides the tab only; every reviewer route re-checks the grant table.
    can_review_merchants: canReviewMerchantsHint(ownerEnv, u),
    // «التحقق والعناوين» and «الشكاوى والنزاعات» (P1-02, DECISIONS row 261):
    // the same C5 rule over KYC_REVIEW and DISPUTES. Hide the tab and the desk
    // only; /api/kyc/admin/* and the complaint routes re-read the grant table.
    can_review_kyc: capabilityHint(ownerEnv, u, KYC_REVIEW_GRANT),
    can_handle_disputes: capabilityHint(ownerEnv, u, DISPUTES_GRANT),
    // LEGACY ALIAS OF COST, not of money: a client build from before S1 reads
    // this to show the finance tab, and must hide it from a full admin now.
    can_view_financials: canViewCost(ownerEnv, u),
    // THE WAY OUT, ON THE OWNER'S OWN SESSION ONLY (DECISIONS row 185,
    // amendment of 2026-10-08): true for the INITIAL_ADMIN_EMAIL admin row
    // whose address is not verified yet — the one account that would see
    // cost once it is. The admin screens then offer the verification email
    // instead of hiding cost without a word. publicUser only ever serializes
    // the caller's own account, so it says nothing about anybody else; it is
    // false for every other caller and turns false (and can_view_cost true)
    // on the first request after the stamp.
    owner_email_unverified: isUnverifiedOwner(ownerEnv, u),
    subscription_expiry: u.subscription_expiry,
    locale: localeToApi(u.locale),
    avatar_key: u.avatar_key,
    bio: u.bio,
    website: u.website,
    profile: safeParse(u.profile_json, {}),
    country: u.country ?? null,
    // Whether /u/<username> exists for this account (0153). Only an explicit
    // 1 is on: a row from before the column reads as off.
    creator_public: u.creator_public === 1,
    // WHETHER, never WHICH. The account page needs to show "Google —
    // connected"; the Google subject itself is an identifier for that person
    // at Google and has no business in a JSON response.
    has_google: !!u.google_sub,
    // The phone is the account's own verified identity — MASKED here, because
    // the frontend only ever needs to show "we have a number for you", and a
    // full number sitting in a JSON response is a number that ends up in a
    // log, a screenshot or a support ticket.
    phone: u.phone_e164 ? maskPhone(u.phone_e164) : null,
    has_phone: !!u.phone_e164,
    // The customer's own WhatsApp switch, so Settings can draw its state
    // rather than guessing it. Only an explicit 0 is off — see 0101.
    notify_whatsapp: u.notify_whatsapp !== 0,
    // Signup-wizard state and profile completion travel with the user object
    // so every surface reads the same answer. `completion` is derived from
    // the fields on every read, never stored (see lib/profileCompletion.ts).
    onboarding: (u.onboarding_state ?? 'new') as string,
    completion: completionSummary(u),
    checkin_streak: u.checkin_streak,
    last_checkin_day: u.last_checkin_day,
    created_at: u.created_at,
  };
}

export function safeParse<T>(s: unknown, fallback: T): T {
  if (typeof s !== 'string' || s === '') return fallback;
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
}
