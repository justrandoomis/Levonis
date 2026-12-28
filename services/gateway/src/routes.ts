/**
 * THE ROUTING TABLE (`01-TARGET.md` §3.3).
 *
 * One row per public prefix: which host classes it is served on, who will own
 * it, in which phase ownership flips, what the caller must prove, which rate
 * class it belongs to, and whether an anonymous GET of it may be cached.
 *
 * THREE PROPERTIES MAKE THIS SAFE TO PUT IN FRONT OF A LIVE SITE.
 *
 *  1. **Every row starts at CORE.** `targetFor()` returns the row's `owner`
 *     only once `GATEWAY_PHASE` has reached its `flipPhase`; at phase 1 every
 *     legacy prefix resolves to `CORE`, so the gateway is a transparent hop.
 *     Flipping a prefix is a var change (`GATEWAY_PHASE`), and flipping it
 *     BACK is `ROUTE_OVERRIDES` — seconds, no deploy (`02-MIGRATION-PLAN.md`
 *     rollback level (b)).
 *  2. **Nothing falls off the table.** The last row is `/api` → CORE, the
 *     strangler default: a prefix nobody has claimed keeps being served by the
 *     Worker that serves it today. `test/routing.test.ts` reads every
 *     `app.route(...)` mount out of `worker/index.ts` and fails if one does
 *     not resolve to exactly the owner recorded here — which is what stops a
 *     new mount in the core from silently becoming a 404 at the edge.
 *  3. **Longest prefix wins, and a `pattern` row wins over a prefix row.**
 *     Matching is plain `startsWith`, because the design's rows are written as
 *     `/api/admin/wallet*` and `/api/admin/orders*` and must cover
 *     `/api/admin/wallet-requests` and `/api/admin/orders/:id/stage` alike.
 *     The two places where one prefix has two owners (`GET
 *     /api/orders/:id/tracking` → Fulfilment, `GET /api/orders/:id/units` →
 *     Devices) are `pattern` rows.
 *
 * Host rules mirror `docs/SUBDOMAIN_ARCHITECTURE.md` §5: `main` is apex-only
 * (platform administration and anything that changes credentials), `root` is
 * the apex plus every merchant storefront (a customer shopping on a store host
 * still needs cart, wallet and orders), `all` adds hosts outside the root —
 * which in practice means a workers.dev or localhost deployment, exactly as
 * `adminAllowedOn` already treats them.
 */
import type { RouteHosts, RouteRequires, RouteTarget, RouteOverride } from '@levonis/contracts/http/gateway';
import type { RateClass } from '@levonis/platform-kit/edge/capabilities';

export type { RouteHosts, RouteRequires, RouteTarget, RouteOverride };

export interface RouteRule {
  /** matched with `startsWith` — the design writes these as `<prefix>*` */
  prefix: string;
  hosts: RouteHosts;
  /** who serves it at the end state */
  owner: RouteTarget;
  /** the phase in which `owner` takes over from CORE; null = never (CORE keeps it, or the gateway answers) */
  flipPhase: number | null;
  requires: RouteRequires;
  rateClass: RateClass;
  /** anonymous GETs of this prefix may enter the Cache API allowlist (src/cache.ts narrows it further) */
  cacheable?: boolean;
  /** the row applies only to these methods */
  methods?: readonly string[];
  /** the row applies only when the path also matches (more specific than any prefix row) */
  pattern?: RegExp;
  /** a legacy alias: responses carry `x-levonis-legacy-path: 1` so the 410 decision has usage data */
  legacy?: boolean;
  note?: string;
}

/** `/api/health` is forwarded to CORE unchanged; the gateway answers only `?gw=1` and `?deep=1`. */
export const HEALTH_PATH = '/api/health';

/**
 * The four endpoints `worker/index.ts:193-196` answers with 410. The gateway
 * answers them itself with the same bodies, so a stale client sees no change
 * when the surrounding prefix flips to a service that never knew them.
 */
export const GONE_ROUTES: Readonly<Record<string, string>> = {
  '/api/d1/query': 'This endpoint has been removed.',
  '/api/d1/init': 'This endpoint has been removed.',
  '/api/make-all-investors': 'This endpoint has been removed.',
  '/api/upload': 'Use POST /api/uploads.',
};

export const ROUTES: readonly RouteRule[] = [
  // ---------------------------------------------------------------- health
  { prefix: HEALTH_PATH, hosts: 'all', owner: 'CORE', flipPhase: null, requires: 'none', rateClass: 'public-read', note: 'forwarded unchanged: workflow 7 must keep proving the core' },

  // -------------------------------------------------------------- identity
  { prefix: '/api/auth', hosts: 'root', owner: 'IDENTITY', flipPhase: 9, requires: 'none', rateClass: 'auth', note: 'shared login across the apex and every storefront' },
  { prefix: '/api/profile', hosts: 'root', owner: 'IDENTITY', flipPhase: 9, requires: 'auth', rateClass: 'user' },
  { prefix: '/api/addresses', hosts: 'root', owner: 'IDENTITY', flipPhase: 9, requires: 'auth', rateClass: 'user' },
  { prefix: '/api/community-favorites', hosts: 'root', owner: 'IDENTITY', flipPhase: 9, requires: 'auth', rateClass: 'user' },
  { prefix: '/api/studio', hosts: 'main', owner: 'IDENTITY', flipPhase: 9, requires: 'none', rateClass: 'auth', note: 'Studio handoff/introspect: bearer server-to-server, exempt from the ip class' },

  // -------------------------------------------------------------- telegram
  { prefix: '/api/telegram/webhook', hosts: 'main', owner: 'NOTIFICATIONS', flipPhase: 4, requires: 'none', rateClass: 'webhook', note: 'secret-header check moves with it' },
  // 0080 — the ADMIN bot's webhook. Machine ingress authenticated by
  // X-Telegram-Bot-Api-Secret-Token, exactly like the customer webhook above,
  // so it carries no session and cannot be admin-gated. It is deliberately
  // NOT under /api/telegram/admin: that prefix declares a session capability.
  { prefix: '/api/telegram/ops/webhook', hosts: 'main', owner: 'NOTIFICATIONS', flipPhase: 4, requires: 'none', rateClass: 'webhook', note: 'secret-header check moves with it' },
  { prefix: '/api/telegram/admin', hosts: 'main', owner: 'NOTIFICATIONS', flipPhase: 4, requires: 'admin:full', rateClass: 'admin-write' },
  { prefix: '/api/telegram', hosts: 'root', owner: 'IDENTITY', flipPhase: 9, requires: 'none', rateClass: 'auth', note: 'link/OTP status poll — 240/min per ip, see limiter.ts' },

  // ------------------------------------------------------- catalog (public)
  { prefix: '/api/products', hosts: 'root', owner: 'CATALOG', flipPhase: 5, requires: 'none', rateClass: 'public-read', cacheable: true },
  { prefix: '/api/home', hosts: 'root', owner: 'CATALOG', flipPhase: 5, requires: 'none', rateClass: 'public-read', cacheable: true },
  // Product selections and their public daily ranks belong to catalogue search.
  // POST keeps the core's own write limiter; this prefix is not edge-cacheable.
  { prefix: '/api/search', hosts: 'root', owner: 'CATALOG', flipPhase: 5, requires: 'none', rateClass: 'public-read' },
  { prefix: '/api/bundles', hosts: 'root', owner: 'CATALOG', flipPhase: 5, requires: 'none', rateClass: 'public-read', cacheable: true, note: 'members-only body; an anonymous miss is success:false and is never stored' },
  { prefix: '/api/settings/public', hosts: 'root', owner: 'CONFIG', flipPhase: 4, requires: 'none', rateClass: 'public-read', cacheable: true },
  // «المقارنة». Reads products, their spec sheets and the power advice derived
  // from those sheets — catalogue data end to end, and nothing behind
  // requireAuth (worker/routes/compare.ts). NOT marked cacheable: the response
  // is keyed by an arbitrary set of ids, so an edge entry would be a near-miss
  // for every visitor and earn nothing for the risk of getting the key wrong.
  { prefix: '/api/compare', hosts: 'root', owner: 'CATALOG', flipPhase: 5, requires: 'none', rateClass: 'public-read' },
  // Catalog discovery (docs/ux/CATALOG_DISCOVERY.md §11). The category map and
  // one category as a page: catalogue data end to end, public. NOT marked
  // cacheable here: the Worker caches the viewer-independent tree itself (and
  // purges it on a taxonomy write), and a category page is tier-priced.
  { prefix: '/api/catalog', hosts: 'root', owner: 'CATALOG', flipPhase: 5, requires: 'none', rateClass: 'public-read' },
  // «مرشد الطابعات»: printers scored on the shop's own spec sheets. Keyed by six
  // answers, so an edge entry is a near-miss like /api/compare's.
  { prefix: '/api/printer-finder', hosts: 'root', owner: 'CATALOG', flipPhase: 5, requires: 'none', rateClass: 'public-read' },
  // The public read-only API (worker/routes/publicApi.ts, docs/PUBLIC_API.md):
  // anonymous by construction, GET/HEAD only, the main host only, served by
  // the core. The Worker caches it at the edge under canonical URLs itself, so
  // it is not marked cacheable here — a second copy under another key would
  // only be something else to purge.
  { prefix: '/api/public/v1', hosts: 'main', owner: 'CORE', flipPhase: null, requires: 'none', rateClass: 'public-read' },
  // The one-time Bambu Lab import's door (DECISIONS row 241, worker/routes/catalogImportOps.ts):
  // a machine caller with a run's own bearer token, checked by the core, which answers
  // one uniform 404 to anything else. No session, so nothing for the edge to require;
  // the main host only, and it stays with the core (the import writes core tables
  // under the 0195 guard triggers and is retired when its run closes).
  { prefix: '/api/ops/catalog-import', hosts: 'main', owner: 'CORE', flipPhase: null, requires: 'none', rateClass: 'webhook', note: 'import token checked by the core; a uniform 404 otherwise' },
  { prefix: '/api/meta-events', hosts: 'main', owner: 'CORE', flipPhase: null, requires: 'none', rateClass: 'public-read', methods: ['POST'], note: 'POST only, anonymous per-network beacon (core bucket 120/min) — the Meta Conversions API PageView/ViewContent relay (DECISIONS row 277)' },
  // «خبرني لما يرجع». A standing request against ONE product's stock, armed
  // and refused by what the catalogue knows about that product
  // (worker/lib/stockAlertResolve.ts). It is delivered through Notifications
  // like every other feature, which is a transport and not an owner.
  { prefix: '/api/stock-alerts', hosts: 'root', owner: 'CATALOG', flipPhase: 5, requires: 'auth', rateClass: 'write' },
  // «لكيتها بمكان أرخص». Filed against a product and frozen against
  // `products.price_iqd` at the instant it is filed; what it drives is a
  // reprice. It is deliberately NOT with /api/price-protection, which is
  // order-linked money owed to someone who already bought.
  { prefix: '/api/price-reports', hosts: 'root', owner: 'CATALOG', flipPhase: 5, requires: 'auth', rateClass: 'write' },
  // «طلب السعر» (DECISIONS row 240, migration 0193): a signed-in customer asks for a catalog-only
  // product's price. Like «لكيتها بمكان أرخص» it exists to answer "which product is priced next", a
  // catalogue decision; the customer's notice is delivered through Notifications, a transport.
  { prefix: '/api/price-requests', hosts: 'root', owner: 'CATALOG', flipPhase: 5, requires: 'auth', rateClass: 'write' },

  // -------------------------------------------------------- catalog (admin)
  { prefix: '/api/admin/visual-index', hosts: 'main', owner: 'CATALOG', flipPhase: 5, requires: 'admin', rateClass: 'admin-write' },
  { prefix: '/api/admin/bundles', hosts: 'main', owner: 'CATALOG', flipPhase: 5, requires: 'admin', rateClass: 'admin-write' },
  // The mystery pools, their weights and the eligible-stock preview: catalogue
  // configuration, and its own mount because its own router carries its own
  // requireAdmin (docs/BUNDLES_MYSTERY.md §10).
  { prefix: '/api/admin/mystery', hosts: 'main', owner: 'CATALOG', flipPhase: 5, requires: 'admin', rateClass: 'admin-write' },
  // Windows, tiers, limits and the offer price for ANY subject — one promotion
  // model, so it sits with the coupons/offers owner rather than with the
  // catalogue (docs/BUNDLES_MYSTERY.md §9, §10).
  { prefix: '/api/admin/offers', hosts: 'main', owner: 'COMMERCE', flipPhase: 5, requires: 'admin', rateClass: 'admin-write' },
  // The composition and mystery read models: aggregates only, no order id and
  // no user id, so they belong to Analytics (§12).
  { prefix: '/api/admin/analytics', hosts: 'main', owner: 'ANALYTICS', flipPhase: 5, requires: 'admin', rateClass: 'admin-write' },
  // Profit, cost and operating expenses: an aggregate read model over orders
  // that already carry their cost basis, plus the expense ledger the owner
  // types in. It sits with Analytics for the same reason the row above does.
  //
  // `admin:owner`, NOT `admin` OR `admin:full`, AND THAT IS THE POINT OF THE
  // ROW. Owner decision 2 (2026-10-07) puts every cost figure with the owner
  // alone — full-scope admins included — and every one of these routers
  // enforces it itself with `requireCostRead` at its door. Declaring it here as
  // well means the edge refuses a non-owner's session before the request is
  // ever forwarded — the gate stops being one service's discipline and becomes
  // the door's. The longer prefix is listed first so it cannot be shadowed.
  { prefix: '/api/admin/finance/report', hosts: 'main', owner: 'ANALYTICS', flipPhase: 5, requires: 'admin:owner', rateClass: 'admin-write' },
  { prefix: '/api/admin/finance-workspace', hosts: 'main', owner: 'ANALYTICS', flipPhase: 5, requires: 'admin:owner', rateClass: 'admin-write' },
  { prefix: '/api/admin/finance-people', hosts: 'main', owner: 'LEDGER', flipPhase: 8, requires: 'admin:owner', rateClass: 'money' },
  // «اقتراح تصحيح» (0269; DECISIONS row 402): a financial admin proposes a correction of the books; only the owner decides (in finance-workspace).
  { prefix: '/api/admin/finance-corrections', hosts: 'main', owner: 'LEDGER', flipPhase: 8, requires: 'admin', rateClass: 'money' },
  // «صناديق الخدمات» (0246; DECISIONS row 372): the service funds sub-ledger beside the finance workspace.
  { prefix: '/api/admin/service-funds', hosts: 'main', owner: 'ANALYTICS', flipPhase: 5, requires: 'admin:owner', rateClass: 'admin-write' },
  // The lot list and one lot stay open to a `receive` holder — the core
  // answers them a cost-free allowlist (adminInvestmentFinance.ts) — so the
  // owner-only prefix below must not shut the stock screens at the edge.
  { prefix: '/api/admin/investment-finance/lots', pattern: /^\/api\/admin\/investment-finance\/lots(\/[^/]+)?$/, methods: ['GET', 'HEAD'], hosts: 'main', owner: 'LEDGER', flipPhase: 8, requires: 'admin', rateClass: 'money' },
  { prefix: '/api/admin/investment-finance', hosts: 'main', owner: 'LEDGER', flipPhase: 8, requires: 'admin:owner', rateClass: 'money' },
  { prefix: '/api/finance-earnings', hosts: 'main', owner: 'LEDGER', flipPhase: 8, requires: 'auth', rateClass: 'money' },
  { prefix: '/api/admin/finance', hosts: 'main', owner: 'ANALYTICS', flipPhase: 5, requires: 'admin:owner', rateClass: 'admin-write' },
  // The owner's security console (S2: security events, private grants). Owner
  // only, like the cost rows above; listed ahead of its router so the edge
  // never forwards a non-owner's session to it.
  { prefix: '/api/admin/security', hosts: 'main', owner: 'ADMIN', flipPhase: 9, requires: 'admin:owner', rateClass: 'admin-write' },
  { prefix: '/api/admin/products-v2', hosts: 'main', owner: 'CATALOG', flipPhase: 5, requires: 'admin', rateClass: 'admin-write' },
  { prefix: '/api/admin/products', hosts: 'main', owner: 'CATALOG', flipPhase: 5, requires: 'admin', rateClass: 'admin-write' },
  { prefix: '/api/admin/taxonomy', hosts: 'main', owner: 'CATALOG', flipPhase: 5, requires: 'admin', rateClass: 'admin-write' },
  // «إدارة المخزون»: cost layers, incoming purchases, receipts, adjustments
  // and suppliers. CATALOG, because every counter it moves is a catalogue
  // counter — `products.stock`, `product_option_values.stock`,
  // `product_colors.stock`, `product_variants.stock`.
  //
  // `admin`, NOT `admin:full`, AND THE DIFFERENCE FROM THE FINANCE ROWS IS
  // DELIBERATE. Finance is financial end to end, so the edge can shut the
  // whole door. Inventory is not: §52 wants the assistant admin counting
  // units and receiving shipments while never seeing what any of it cost.
  // A door that is open or shut cannot express that, so the gate moves one
  // level in — `projectForAdmin` strips FINANCIAL_FIELDS from every payload
  // before it is serialised (worker/routes/adminInventory.ts).
  { prefix: '/api/admin/inventory', hosts: 'main', owner: 'CATALOG', flipPhase: 5, requires: 'admin', rateClass: 'admin-write' },
  // Stock counting shares the exact-selection picker with procurement. Its
  // read response is projected for assistants by the core; all purchasing
  // documents and writes keep the financial gate below.
  { prefix: '/api/admin/procurement/selections', pattern: /^\/api\/admin\/procurement\/selections\/[^/]+$/, methods: ['GET', 'HEAD'], hosts: 'main', owner: 'CATALOG', flipPhase: 5, requires: 'admin', rateClass: 'admin-write' },
  // Receiving a shipment stays an operations act (security spec §1.2: the
  // receive POST is OP): a `receive` holder finds it through the core's
  // cost-free receiving view and posts the receive. Everything else under the
  // prefix — register, document, config, payments — is the owner's.
  { prefix: '/api/admin/procurement/receiving', pattern: /^\/api\/admin\/procurement\/receiving(\/[^/]+)?$/, methods: ['GET', 'HEAD'], hosts: 'main', owner: 'CATALOG', flipPhase: 5, requires: 'admin', rateClass: 'admin-write' },
  { prefix: '/api/admin/procurement/documents', pattern: /^\/api\/admin\/procurement\/documents\/[^/]+\/receive$/, methods: ['POST'], hosts: 'main', owner: 'CATALOG', flipPhase: 5, requires: 'admin', rateClass: 'admin-write' },
  { prefix: '/api/admin/procurement', hosts: 'main', owner: 'CATALOG', flipPhase: 5, requires: 'admin:owner', rateClass: 'admin-write' },
  // «التسعير والشحن» (pricing engine MVP): costs, the minimum profit and the
  // rates are the owner's alone (decision 2), so the edge shuts the whole door
  // to everyone else, as the core does with requireCostRead.
  { prefix: '/api/admin/pricing', hosts: 'main', owner: 'CATALOG', flipPhase: 5, requires: 'admin:owner', rateClass: 'admin-write' },
  { prefix: '/api/admin/stock-operations', hosts: 'main', owner: 'CATALOG', flipPhase: 5, requires: 'admin', rateClass: 'admin-write' },
  { prefix: '/api/admin/template', hosts: 'main', owner: 'CATALOG', flipPhase: 5, requires: 'admin', rateClass: 'upload' },
  { prefix: '/api/admin/import', hosts: 'main', owner: 'CATALOG', flipPhase: 5, requires: 'admin', rateClass: 'upload' },
  // The owner's read-only view of the one-time Bambu Lab import (DECISIONS row 241,
  // worker/routes/adminCatalogImport.ts): runs, items and their reports, requireOwner
  // on every route, so the edge shuts it to every other admin too.
  { prefix: '/api/admin/catalog-import', hosts: 'main', owner: 'CATALOG', flipPhase: 5, requires: 'admin:owner', rateClass: 'admin-write' },
  { prefix: '/api/admin/media/ingest', hosts: 'main', owner: 'FILES', flipPhase: 4, requires: 'admin', rateClass: 'upload' },
  { prefix: '/api/admin/media', hosts: 'main', owner: 'CATALOG', flipPhase: 5, requires: 'admin', rateClass: 'admin-write' },
  { prefix: '/api/admin/price-reports', hosts: 'main', owner: 'CATALOG', flipPhase: 5, requires: 'admin', rateClass: 'admin-write' },

  // -------------------------------------------------------------- commerce
  { prefix: '/api/cart', hosts: 'root', owner: 'COMMERCE', flipPhase: 7, requires: 'auth', rateClass: 'write' },
  { prefix: '/api/orders', hosts: 'root', owner: 'COMMERCE', flipPhase: 7, requires: 'auth', rateClass: 'money', note: 'GET /api/orders/:id is read on merchant hosts for store orders' },
  { prefix: '/api/orders', pattern: /^\/api\/orders\/[^/]+\/tracking$/, methods: ['GET', 'HEAD'], hosts: 'root', owner: 'FULFILMENT', flipPhase: 7, requires: 'auth', rateClass: 'user' },
  { prefix: '/api/orders', pattern: /^\/api\/orders\/[^/]+\/units$/, methods: ['GET', 'HEAD'], hosts: 'root', owner: 'DEVICES', flipPhase: 7, requires: 'auth', rateClass: 'user' },
  { prefix: '/api/orders', pattern: /^\/api\/orders\/[^/]+\/settlement$/, methods: ['POST'], hosts: 'main', owner: 'LEDGER', flipPhase: 8, requires: 'auth', rateClass: 'money' },
  { prefix: '/api/returns/admin', hosts: 'main', owner: 'COMMERCE', flipPhase: 7, requires: 'admin', rateClass: 'admin-write' },
  { prefix: '/api/returns', hosts: 'main', owner: 'COMMERCE', flipPhase: 7, requires: 'auth', rateClass: 'write' },
  { prefix: '/api/price-protection/admin', hosts: 'main', owner: 'COMMERCE', flipPhase: 7, requires: 'admin', rateClass: 'admin-write' },
  { prefix: '/api/price-protection', hosts: 'main', owner: 'COMMERCE', flipPhase: 7, requires: 'auth', rateClass: 'write' },
  { prefix: '/api/admin/orders', hosts: 'main', owner: 'COMMERCE', flipPhase: 7, requires: 'admin', rateClass: 'admin-write' },
  { prefix: '/api/admin/orders', pattern: /^\/api\/admin\/orders\/[^/]+\/(stage|delivery)/, hosts: 'main', owner: 'FULFILMENT', flipPhase: 7, requires: 'admin', rateClass: 'admin-write' },
  // 0178: a serial bound to an order unit at preparation — the device's own record (serial_assignments is Devices').
  { prefix: '/api/admin/orders', pattern: /^\/api\/admin\/orders\/[^/]+\/serials/, hosts: 'main', owner: 'DEVICES', flipPhase: 7, requires: 'admin', rateClass: 'admin-write' },
  // 0180 (owner decision 2): the owner's serial FORMAT rules per brand and product — Devices' records.
  { prefix: '/api/admin/serial-rules', hosts: 'main', owner: 'DEVICES', flipPhase: 7, requires: 'admin', rateClass: 'admin-write' },
  { prefix: '/api/admin/delivery', hosts: 'main', owner: 'FULFILMENT', flipPhase: 7, requires: 'admin', rateClass: 'admin-write' },
  { prefix: '/api/admin/labels', hosts: 'main', owner: 'FULFILMENT', flipPhase: 7, requires: 'admin', rateClass: 'admin-write' },
  { prefix: '/api/admin/coupons', hosts: 'main', owner: 'COMMERCE', flipPhase: 7, requires: 'admin', rateClass: 'admin-write' },
  // 0143 «الاستبدال» — a delivered LEVONIS device traded against a new one. The
  // customer's door carries the photographs too (multipart), hence `upload`;
  // its money is a credit spent at this deployable's own checkout.
  { prefix: '/api/trade-in', hosts: 'main', owner: 'COMMERCE', flipPhase: 7, requires: 'auth', rateClass: 'user' },
  { prefix: '/api/admin/trade-in', hosts: 'main', owner: 'COMMERCE', flipPhase: 7, requires: 'admin', rateClass: 'admin-write' },
  // 0176 Quick Buy: a 30-minute wallet-held order that ends through the cart's own checkout (docs/GIFTS_QUICK_BUY.md §3).
  // Customer only — it has no admin surface (DECISIONS row 188).
  { prefix: '/api/quick-buy', hosts: 'main', owner: 'COMMERCE', flipPhase: 7, requires: 'auth', rateClass: 'money' },

  // ------------------------------------------------------------------ money
  { prefix: '/api/wallet/admin', hosts: 'main', owner: 'LEDGER', flipPhase: 8, requires: 'admin:full', rateClass: 'admin-write' },
  { prefix: '/api/wallet', hosts: 'root', owner: 'LEDGER', flipPhase: 8, requires: 'auth', rateClass: 'money', note: 'wallet read on storefront checkout' },
  { prefix: '/api/rewards', hosts: 'root', owner: 'LEDGER', flipPhase: 8, requires: 'auth', rateClass: 'user' },
  { prefix: '/api/admin/wallet', hosts: 'main', owner: 'LEDGER', flipPhase: 8, requires: 'admin:full', rateClass: 'admin-write', note: 'covers /api/admin/wallet-requests, /api/admin/wallet/credit and /api/admin/wallet-adjust' },
  { prefix: '/api/admin/rewards', hosts: 'main', owner: 'LEDGER', flipPhase: 8, requires: 'admin', rateClass: 'admin-write', note: 'the rewards programme (0220): its terms, the reward coupons issued and the competitions — Loyalty owns the tables' },

  // -------------------------------------------- subscriptions and referrals
  { prefix: '/api/memberships/referral', hosts: 'root', owner: 'REFERRALS', flipPhase: 6, requires: 'auth', rateClass: 'user' },
  { prefix: '/api/memberships/admin/referrals', hosts: 'main', owner: 'REFERRALS', flipPhase: 6, requires: 'admin:full', rateClass: 'admin-write' },
  // What a membership is WORTH: the configured PRO/PREMIUM shopping benefit
  // rules (migration 0074). Subscriptions owns the tables, so it owns the door.
  { prefix: '/api/admin/membership-benefits', hosts: 'main', owner: 'SUBSCRIPTIONS', flipPhase: 6, requires: 'admin:full', rateClass: 'admin-write' },
  { prefix: '/api/memberships/admin', hosts: 'main', owner: 'SUBSCRIPTIONS', flipPhase: 6, requires: 'admin:full', rateClass: 'admin-write' },
  { prefix: '/api/memberships', hosts: 'root', owner: 'SUBSCRIPTIONS', flipPhase: 6, requires: 'none', rateClass: 'user' },
  { prefix: '/api/subscription', hosts: 'root', owner: 'SUBSCRIPTIONS', flipPhase: 6, requires: 'auth', rateClass: 'user' },
  { prefix: '/api/referrals/admin', hosts: 'main', owner: 'REFERRALS', flipPhase: 6, requires: 'admin', rateClass: 'admin-write' },
  { prefix: '/api/referrals', hosts: 'main', owner: 'REFERRALS', flipPhase: 6, requires: 'auth', rateClass: 'user' },

  // ---------------------------------------------------------------- reviews
  { prefix: '/api/reviews/admin', hosts: 'main', owner: 'REVIEWS', flipPhase: 6, requires: 'admin:full', rateClass: 'admin-write', note: 'moderation mints points' },
  { prefix: '/api/reviews', hosts: 'main', owner: 'REVIEWS', flipPhase: 6, requires: 'none', rateClass: 'write' },
  // 0175 gifts: levels, grants, redeem and the gift cart line; the tables are Reviews' (docs/GIFTS_QUICK_BUY.md §1).
  { prefix: '/api/gifts/admin', hosts: 'main', owner: 'REVIEWS', flipPhase: 6, requires: 'admin', rateClass: 'admin-write', note: 'grants, levels and the audit timeline (requireAdmin)' },
  { prefix: '/api/gifts', hosts: 'main', owner: 'REVIEWS', flipPhase: 6, requires: 'auth', rateClass: 'write' },

  // ----------------------------------------------- marketplace / merchants
  { prefix: '/api/merchant', hosts: 'root', owner: 'MARKETPLACE', flipPhase: 6, requires: 'auth', rateClass: 'user', note: 'covers /api/merchant/store/layout — the store page draft, publish, history and restore (merchant platform W2-C) — and /api/merchant/notifications/*, /api/merchant/inbox, /api/merchant/analytics/report (the store notification centre, inbox and range analytics, W2-E); /api/merchant/finance and /api/merchant/payouts (the merchant ledger, finance summary and payout requests, W2-B); /api/merchant/products* and /api/merchant/collections* (worker/routes/merchantCatalog.ts — the catalogue, variants, bulk, import/export, collections, W2-F); /api/merchant/attention and /api/merchant/search (worker/routes/merchantWorkspace.ts — the workspace Command Center counts and the command-palette search, owner-scoped, W3-A); /api/merchant/customers (worker/routes/merchantCustomers.ts — the paged, searchable customer list and one customer with their orders here) and /api/merchant/orders/:id/timeline (worker/routes/merchantOrders.ts — one order\'s events, ledger lines and delivery snapshot), owner-scoped, W3-B; /api/merchant/workshop/* (worker/routes/merchantWorkshop.ts — the «مناسب لي» board, live eligibility verdicts and private request costing) and /api/merchant/material-stock (the workshop stock), owner-scoped, W5-B' },
  // The storefront's first-party analytics beacon (W2-E): a POST from every
  // store host, never cached, limited per account or network inside the core.
  { prefix: '/api/storefront/events', hosts: 'root', owner: 'MARKETPLACE', flipPhase: 6, requires: 'none', rateClass: 'public-read', methods: ['POST'], note: 'POST only, anonymous per-network beacon (core bucket 240/min) — store_view, product_view, add_to_cart, checkout_started (merchant platform W2-E)' },
  { prefix: '/api/storefront', hosts: 'root', owner: 'MARKETPLACE', flipPhase: 6, requires: 'none', rateClass: 'public-read', cacheable: true, note: '/api/storefront/resolve must answer on every hostname' },
  // 0157 — the storefront's files on products (§4d): list by role (per viewer — `downloadable`/`granted` differ by session, so NOT cacheable here), viewer token, grant-checked download streamed as an attachment.
  { prefix: '/api/product-files', hosts: 'root', owner: 'MARKETPLACE', flipPhase: 6, requires: 'none', rateClass: 'public-read', note: 'worker/routes/productFiles.ts — never carries a key; the download is 404 for a guest and 403 without a grant' },
  { prefix: '/api/community-reviews', hosts: 'root', owner: 'MARKETPLACE', flipPhase: 6, requires: 'none', rateClass: 'write' },
  { prefix: '/api/community', hosts: 'root', owner: 'MARKETPLACE', flipPhase: 6, requires: 'none', rateClass: 'user', legacy: true, note: 'legacy shims' },
  { prefix: '/api/store-orders', hosts: 'root', owner: 'MARKETPLACE', flipPhase: 6, requires: 'auth', rateClass: 'money' },
  { prefix: '/api/marketplace', hosts: 'root', owner: 'MARKETPLACE', flipPhase: 6, requires: 'none', rateClass: 'write', note: '/api/marketplace/print extends the same requests' },
  { prefix: '/api/admin/community', hosts: 'main', owner: 'MARKETPLACE', flipPhase: 6, requires: 'admin', rateClass: 'admin-write' },
  { prefix: '/api/admin/merchant-applications', hosts: 'main', owner: 'MARKETPLACE', flipPhase: 6, requires: 'admin', rateClass: 'admin-write', note: 'the merchant approval queue (Community V3, DECISIONS rows 256-257): worker/routes/adminMerchantApplications.ts; the service re-checks the reviewer scope (owner, full admins, assistants with an owner grant) on every call' },
  { prefix: '/api/merchant-application', hosts: 'root', owner: 'MARKETPLACE', flipPhase: 6, requires: 'auth', rateClass: 'upload', note: 'the applicant\'s own merchant application and its private review photo (Community V3, DECISIONS row 256): worker/routes/merchantApplication.ts' },
  // The printer-model economics editor (worker/routes/printQuote.ts `adminPrintQuoteRoutes`) —
  // the admin half of the print quote engine, so it moves with /api/print-quote.
  { prefix: '/api/admin/print-quote', hosts: 'main', owner: 'MARKETPLACE', flipPhase: 6, requires: 'admin', rateClass: 'admin-write' },
  // The print quote engine (migration 0078). It answers «احسب سعر طباعتك» for a
  // GUEST — the calculator is how somebody finds out the shop exists, so
  // `requires: 'none'` is the point of it, and the route's own per-bucket rate
  // limits do the work an auth gate would otherwise do.
  { prefix: '/api/print-quote', hosts: 'root', owner: 'MARKETPLACE', flipPhase: 6, requires: 'none', rateClass: 'upload', note: 'guest uploads a model and is quoted for it' },
  // Levonis Print Cloud (0215, docs/PRINT_CLOUD.md, DECISIONS row 271): the
  // workshop's own printers rented by the hour, owned beside the print engine
  // (packages/contracts/src/ownership.ts). The core answers on the apex, the
  // `cloud` system subdomain and hosts outside the root, and refuses every
  // merchant storefront itself (worker/lib/printCloud/http.ts), so `root` here
  // only lets a request reach that check.
  { prefix: '/api/admin/print-cloud', hosts: 'main', owner: 'MARKETPLACE', flipPhase: 6, requires: 'admin', rateClass: 'admin-write', note: 'worker/routes/printCloudAdmin.ts — operator (assistant), money (full) and cost (owner) doors, judged per route in the core' },
  { prefix: '/api/print-cloud/v1/agent', hosts: 'root', owner: 'MARKETPLACE', flipPhase: 6, requires: 'none', rateClass: 'write', note: 'the workshop agent: a bearer token the core checks against a stored hash; no session' },
  { prefix: '/api/print-cloud/v1', hosts: 'root', owner: 'MARKETPLACE', flipPhase: 6, requires: 'none', rateClass: 'upload', note: 'catalogue, quotes and the signed payment webhook answer without a session; /me, orders, files, projects and jobs need one (the core\'s requireAuth)' },

  // ------------------------------------------------------- leaves (phase 4)
  { prefix: '/api/chats', hosts: 'root', owner: 'CHAT', flipPhase: 4, requires: 'auth', rateClass: 'write' },
  // 0158 — link previews (docs/COMMUNITY_ECOSYSTEM.md §4d): the chat writes them, comments and posts read them; a guest GET answers stored rows only and never fetches, POST /resolve needs a session.
  { prefix: '/api/link-cards', hosts: 'root', owner: 'CHAT', flipPhase: 4, requires: 'none', rateClass: 'user', note: 'worker/routes/linkCards.ts — GET ?url= (guest, edge-cached by url) and POST /resolve (auth, link-card 60/h)' },
  { prefix: '/api/notifications', hosts: 'root', owner: 'NOTIFICATIONS', flipPhase: 4, requires: 'auth', rateClass: 'user' },
  { prefix: '/api/uploads', hosts: 'root', owner: 'FILES', flipPhase: 4, requires: 'auth', rateClass: 'upload' },
  // 0156 — resumable multipart sessions (§4d): create / PUT raw parts / resume point / complete / abort, owner-only; same owner and class as the whole-body door above, written out so the mount has its own row.
  { prefix: '/api/uploads/sessions', hosts: 'root', owner: 'FILES', flipPhase: 4, requires: 'auth', rateClass: 'upload', note: 'worker/routes/uploadSessions.ts — PUT /:id/parts/:n carries a raw body up to SESSION_PART_MAX_BYTES (src/uploadClasses.ts)' },
  { prefix: '/files', hosts: 'root', owner: 'FILES', flipPhase: 4, requires: 'none', rateClass: 'public-read', cacheable: true, note: 'the /files/<key> path contract is permanent' },
  { prefix: '/api/invoices', hosts: 'main', owner: 'INVOICES', flipPhase: 4, requires: 'auth', rateClass: 'user' },
  { prefix: '/api/kyc/admin', hosts: 'main', owner: 'KYC', flipPhase: 4, requires: 'admin:full', rateClass: 'admin-write' },
  { prefix: '/api/kyc', hosts: 'main', owner: 'KYC', flipPhase: 4, requires: 'auth', rateClass: 'upload' },
  { prefix: '/api/policies/admin', hosts: 'main', owner: 'POLICIES', flipPhase: 4, requires: 'admin', rateClass: 'admin-write' },
  { prefix: '/api/policies', hosts: 'root', owner: 'POLICIES', flipPhase: 4, requires: 'none', rateClass: 'public-read', cacheable: true },
  { prefix: '/api/support/admin/restrictions', hosts: 'main', owner: 'RISK', flipPhase: 4, requires: 'admin', rateClass: 'admin-write' },
  { prefix: '/api/support/admin', hosts: 'main', owner: 'SUPPORT', flipPhase: 4, requires: 'admin', rateClass: 'admin-write' },
  // «ملاحظات الفريق» (0270; DECISIONS row 403): staff notes on a customer, ticket, chat, trade-in, price report or review — any admin, assistants included.
  { prefix: '/api/admin/notes', hosts: 'main', owner: 'SUPPORT', flipPhase: 4, requires: 'admin', rateClass: 'admin-write' },
  { prefix: '/api/support/assistant', hosts: 'main', owner: 'SUPPORT', flipPhase: 4, requires: 'none', rateClass: 'write', note: 'the support assistant answers guests too: product questions and the printer-problem triage' },
  { prefix: '/api/support', hosts: 'main', owner: 'SUPPORT', flipPhase: 4, requires: 'auth', rateClass: 'write' },
  { prefix: '/api/invest', hosts: 'main', owner: 'INVEST', flipPhase: 4, requires: 'investor', rateClass: 'user' },
  { prefix: '/api/admin/invest', hosts: 'main', owner: 'INVEST', flipPhase: 4, requires: 'admin:owner', rateClass: 'admin-write' },
  { prefix: '/api/farm', hosts: 'main', owner: 'FARM', flipPhase: 4, requires: 'none', rateClass: 'user', note: 'the leaderboard is the one public route' },
  { prefix: '/api/admin/farm', hosts: 'main', owner: 'FARM', flipPhase: 4, requires: 'admin:full', rateClass: 'admin-write', note: 'grants coins' },
  { prefix: '/api/admin/settings', hosts: 'main', owner: 'CONFIG', flipPhase: 4, requires: 'admin', rateClass: 'admin-write' },

  // ---------------------------------------------- devices and warranty (7)
  { prefix: '/api/devices/admin', hosts: 'main', owner: 'DEVICES', flipPhase: 7, requires: 'admin', rateClass: 'admin-write' },
  { prefix: '/api/devices', hosts: 'main', owner: 'DEVICES', flipPhase: 7, requires: 'auth', rateClass: 'user' },
  { prefix: '/api/warranty/verify', hosts: 'root', owner: 'DEVICES', flipPhase: 7, requires: 'none', rateClass: 'public-read', note: 'a customer verifies a document on a store host too' },
  { prefix: '/api/warranty', hosts: 'main', owner: 'DEVICES', flipPhase: 7, requires: 'none', rateClass: 'user' },
  { prefix: '/api/admin/warranties', hosts: 'main', owner: 'DEVICES', flipPhase: 7, requires: 'admin', rateClass: 'admin-write' },

  // ------------------------------------------------------- the Admin BFF (9)
  { prefix: '/api/admin/overview', hosts: 'main', owner: 'ADMIN', flipPhase: 9, requires: 'admin', rateClass: 'admin-write' },
  { prefix: '/api/admin/users', hosts: 'main', owner: 'ADMIN', flipPhase: 9, requires: 'admin', rateClass: 'admin-write' },
  { prefix: '/api/admin/users', methods: ['PATCH', 'PUT', 'DELETE'], hosts: 'main', owner: 'ADMIN', flipPhase: 9, requires: 'admin:full', rateClass: 'admin-write', note: 'role and tier are financial/PII writes' },
  { prefix: '/api/admin/providers', hosts: 'main', owner: 'ADMIN', flipPhase: 9, requires: 'admin', rateClass: 'admin-write' },

  // ------------------------------------------------- the versioned surface
  { prefix: '/api/v1/audit', hosts: 'main', owner: 'AUDIT', flipPhase: 2, requires: 'admin:full', rateClass: 'admin-write' },
  { prefix: '/api/v1/analytics', hosts: 'main', owner: 'ANALYTICS', flipPhase: 2, requires: 'admin', rateClass: 'admin-write' },
  { prefix: '/api/v1/ads', hosts: 'main', owner: 'ADS', flipPhase: 2, requires: 'admin:full', rateClass: 'admin-write' },
  { prefix: '/api/v1/search', hosts: 'root', owner: 'SEARCH', flipPhase: 4, requires: 'none', rateClass: 'public-read', cacheable: true },
  { prefix: '/api/v1/risk', hosts: 'main', owner: 'RISK', flipPhase: 4, requires: 'admin', rateClass: 'admin-write' },

  // ---------------------------------------------------------------- legacy
  { prefix: '/api/translate', hosts: 'main', owner: 'CORE', flipPhase: null, requires: 'admin', rateClass: 'admin-write', legacy: true, note: '410 after the owner decides D8' },

  // ----------------------------------------------- the strangler defaults
  // Admin before the bare /api default so an unclaimed admin prefix is still
  // apex-only and admin-gated. Both keep answering from the core.
  { prefix: '/api/admin', hosts: 'main', owner: 'CORE', flipPhase: null, requires: 'admin', rateClass: 'admin-write', note: 'whatever routes/admin.ts still mounts' },
  { prefix: '/api', hosts: 'root', owner: 'CORE', flipPhase: null, requires: 'none', rateClass: 'ip', note: 'the strangler default: an unclaimed prefix keeps being served by the core' },
];

/** Rows are ordered by specificity: a `pattern` row beats a prefix row, then the longest prefix wins. */
export function applies(rule: RouteRule, path: string, method: string): boolean {
  if (!path.startsWith(rule.prefix)) return false;
  if (rule.pattern && !rule.pattern.test(path)) return false;
  if (rule.methods && !rule.methods.includes(method.toUpperCase())) return false;
  return true;
}

function moreSpecific(a: RouteRule, b: RouteRule): boolean {
  if (!!a.pattern !== !!b.pattern) return !!a.pattern;
  if (!!a.methods !== !!b.methods) return !!a.methods;
  return a.prefix.length > b.prefix.length;
}

export function matchRoute(path: string, method: string, rules: readonly RouteRule[] = ROUTES): RouteRule | null {
  let best: RouteRule | null = null;
  for (const r of rules) {
    if (!applies(r, path, method)) continue;
    if (!best || moreSpecific(r, best)) best = r;
  }
  return best;
}

/** `"<prefix>=<TARGET>,…"` — the kill switch. An unparsable entry is dropped, never guessed. */
export function parseOverrides(value: string | undefined, targets: readonly string[]): RouteOverride[] {
  const out: RouteOverride[] = [];
  for (const entry of (value ?? '').split(',').map((s) => s.trim()).filter(Boolean)) {
    const eq = entry.indexOf('=');
    if (eq <= 0) continue;
    const prefix = entry.slice(0, eq).trim();
    const target = entry.slice(eq + 1).trim().toUpperCase();
    if (!prefix.startsWith('/') || !targets.includes(target)) continue;
    out.push({ prefix, target: target as RouteTarget });
  }
  return out;
}

/**
 * Every target name the overrides parser accepts (also the binding names the
 * pipeline looks up). Typed as `RouteTarget[]`, so a target added to the
 * contract without a home here — or a typo — is a compile error.
 */
export const ROUTE_TARGETS: readonly RouteTarget[] = [
  'CORE', 'IDENTITY', 'CATALOG', 'COMMERCE', 'LEDGER', 'SUBSCRIPTIONS', 'REFERRALS', 'REVIEWS', 'MARKETPLACE',
  'CHAT', 'NOTIFICATIONS', 'FILES', 'INVOICES', 'DEVICES', 'KYC', 'POLICIES', 'SUPPORT', 'RISK', 'INVEST',
  'FARM', 'CONFIG', 'ADMIN', 'FULFILMENT', 'AUDIT', 'ANALYTICS', 'ADS', 'SEARCH', 'GATEWAY',
];

/**
 * The target a rule resolves to at a given phase, with the kill switch applied
 * LAST — an override wins over the phase, which is what makes it a rollback.
 * The longest matching override prefix wins, like the table itself.
 */
export function targetFor(rule: RouteRule, phase: number, overrides: readonly RouteOverride[] = [], path?: string): RouteTarget {
  let target: RouteTarget = rule.flipPhase !== null && phase >= rule.flipPhase ? rule.owner : 'CORE';
  let bestLen = -1;
  for (const o of overrides) {
    const subject = path ?? rule.prefix;
    if (!subject.startsWith(o.prefix)) continue;
    if (o.prefix.length > bestLen) {
      bestLen = o.prefix.length;
      target = o.target;
    }
  }
  return target;
}

export interface Resolution {
  rule: RouteRule;
  target: RouteTarget;
}

/** The one entry point: path + method + phase + overrides → the rule and the Worker that serves it. */
export function resolve(path: string, method: string, phase: number, overrides: readonly RouteOverride[] = [], rules: readonly RouteRule[] = ROUTES): Resolution | null {
  const rule = matchRoute(path, method, rules);
  if (!rule) return null;
  return { rule, target: targetFor(rule, phase, overrides, path) };
}

export const phaseOf = (v: string | undefined): number => {
  const n = Number.parseInt((v ?? '').trim(), 10);
  return Number.isFinite(n) && n >= 0 ? n : 1;
};
