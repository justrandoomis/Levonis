/**
 * Platform administration of the community — /api/admin/community/*.
 *
 * Mounted under /api/admin, which worker/index.ts serves ONLY on the apex
 * host. A merchant storefront cannot reach these routes at all, whatever it
 * puts in a request — that host guard is what makes wildcard subdomains and a
 * shared session cookie safe together (§53).
 *
 * TWO PRINCIPLES RUN THROUGH EVERY HANDLER:
 *
 *   Suspending is not deleting (§46). An abusive merchant loses the ability
 *   to trade, and keeps every order, payout row, review and dispute they are
 *   party to. Their customers keep their history too — punishing a merchant
 *   must not erase what someone else bought.
 *
 *   A settlement decision is a RECORD, not an edit. Releasing or refunding a
 *   disputed escrow appends events and ledger rows; it never rewrites the
 *   amounts. An admin can be asked, months later, exactly what they decided
 *   and on what day, and the answer comes from the data (§45).
 */

import { likePattern, sqlLikeClause } from '../lib/sqlLike';
import { Hono } from 'hono';
import { sameAccount } from '../lib/chatAccount';
import { notifyPayoutFailed, notifyPayoutPaidById, notifyStoreStatusChanged } from '../lib/merchantNotify';
import { notifyEscrowResolved } from '../lib/customOrderNotify';
import type { AppContext } from '../lib/types';
import { safeParse } from '../lib/types';
import { requireAdmin, badRequest, conflict, notFound, str, int, oneOf, HttpError } from '../lib/http';
import { newId } from '../lib/crypto';
import { audit } from '../lib/audit';
import { afterResponse, publishTicket } from '../lib/chatPublish';
import { onceByClientId, ownClientId } from '../lib/onceByClientId';
import { clientIdFrom } from '../lib/chatCards';
import { getSetting, setSetting } from '../lib/settings';
import { afterCommunityGateWrite, afterStorefrontWrite } from '../lib/edgePolicy';
import { releaseEscrow, refundEscrow, escrowForOrder, getEscrow } from '../lib/escrowOps';
import { announceCustomOrder } from '../lib/chatCards';
import {
  adjustMerchantBalance,
  adminPayoutQueue,
  approvePayout,
  failPayout,
  financeSummary,
  legacyParity,
  ledgerPage,
  markPayoutPaid,
  merchantBalance,
  merchantBuckets,
  payoutPublic,
  payoutsPage,
  recordAdminPayout,
  type PayoutResult,
} from '../lib/merchantLedger';
import { badgeFor } from '../lib/merchantOps';
import {
  COMMUNITY_GATE_SETTING_KEY,
  readCommunityGate,
} from '../lib/communityGate';
import { canMoveOffer, type OfferState } from '../lib/communityStates';
import { offerCountStatement, requestMovedFence, revokeViewerTokensStatement } from '../lib/communityRequests';
import { isConstraintAbort } from '../lib/walletOps';
import { chunk } from '../lib/inventory';
import { notifyComplaintReply } from '../lib/engagementNotify';
import { headMediaObject, isSafeMediaKey } from '../lib/mediaStorage';
import { maskPhone, normalizePhone } from '../lib/phone';
import { refreshMerchantRating } from './merchantReviews';
import { COMPLAINT_AWAITS_DESK_SQL } from './adminChats';
import { requireFinancialScope } from '../lib/walletAdjust';
import { canHandleDisputes, requireDisputeHandler } from '../lib/staffCapabilities';
import { canMoveMoney } from '../lib/adminScope';
import { rootDomainFrom, storeUrl } from '../lib/hosts';
import { reconcileRefundUnrefunded, reconcileReverseCredit, storeOrderMoneyDrift } from '../lib/storeOrderOps';
import { merchantUnsanctionedSql } from '../lib/merchantApproval';
import { enqueueMatchStatement, rematchAfterResponse } from '../lib/printMatchingStore';
import { catchUpRequestModels, requestModelBudget } from '../lib/requestModelBackfill';
import {
  effectiveV3Sql,
  projectModel,
  readRequestModel,
  requestSummarySql,
  reviewReasonsOf,
  reviewStateSql,
  summarize,
  withoutV1Review,
} from '../lib/requestModel';
import { offerCoverageShape } from '../lib/offerCoverage';
import { publicEstimate } from '../lib/requestRevisions';
import { isMissingSchema } from '../lib/merchantApproval';
import {
  DEMO_PRESENT_SQL,
  demoCounts,
  demoPresent,
  demoRemovalBlockers,
  demoRemovalStatements,
  buildDemoPlan,
  demoImagePool,
  demoSeedStatements,
  demoTotal,
  realRequestsWithDemoOffers,
} from '../lib/communityDemo';

export const adminCommunityRoutes = new Hono<AppContext>();
adminCommunityRoutes.use('/complaints/*', sameAccount);
adminCommunityRoutes.use('*', requireAdmin);

const nowIso = () => new Date().toISOString();

// ---------------------------------------------------------------- overview

/**
 * The marketplace at a glance.
 *
 * THE MONEY TILES COUNT MONEY THAT MOVED AND STAYED (audit 04 #22). «عمولة
 * المنصة» and «إجمالي المبيعات» summed every custom order ever created —
 * cancelled and refunded ones included, an accepted-but-never-funded one too —
 * and left out the commission on store sales altogether. Custom work is now
 * counted from funding onwards and never once cancelled or refunded, and store
 * sales are their own line (a cancelled store order is refunded in full).
 *
 * The platform's COMMISSION is its profit, which §11 reserves for the owner
 * and the financial role: an assistant-scope admin gets the counts and the
 * volume, and `fees` as null (the panel hides the tile).
 */
adminCommunityRoutes.get('/overview', async (c) => {
  const financial = canMoveMoney(c.env, c.get('user'));
  // The complaints counter is part of the disputes desk (DECISIONS row 261),
  // like the support badge: an admin outside it gets null, and the count is
  // never read for them.
  const disputesDesk = await canHandleDisputes(c.env, c.get('user'));
  const [merchants, stores, products, requests, offers, orders, escrows, complaints, storeSales] = await Promise.all([
    c.env.DB.prepare(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN verified = 1 THEN 1 ELSE 0 END) AS verified,
              SUM(CASE WHEN status = 'suspended' THEN 1 ELSE 0 END) AS suspended
         FROM community_merchants`
    ).first<Record<string, number>>(),
    // «active» is open for business: the store's own status AND a merchant who
    // is not suspended — a merchant sanction no longer rewrites the store row.
    c.env.DB.prepare(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN s.status = 'active' AND ${merchantUnsanctionedSql('m')} THEN 1 ELSE 0 END) AS active
         FROM merchant_stores s JOIN community_merchants m ON m.id = s.merchant_id`
    ).first<Record<string, number>>(),
    c.env.DB.prepare(
      `SELECT COUNT(*) AS total, SUM(CASE WHEN lifecycle = 'active' THEN 1 ELSE 0 END) AS active
         FROM community_products`
    ).first<Record<string, number>>(),
    c.env.DB.prepare(
      `SELECT COUNT(*) AS total, SUM(CASE WHEN state IN ('open','receiving_offers') THEN 1 ELSE 0 END) AS open
         FROM community_requests`
    ).first<Record<string, number>>(),
    c.env.DB.prepare('SELECT COUNT(*) AS total FROM community_offers').first<{ total: number }>(),
    c.env.DB.prepare(
      `SELECT COUNT(*) AS total,
              COALESCE(SUM(CASE WHEN state NOT IN ('accepted','cancelled','refunded') THEN price_iqd ELSE 0 END), 0) AS gross,
              COALESCE(SUM(CASE WHEN state NOT IN ('accepted','cancelled','refunded') THEN platform_fee_iqd ELSE 0 END), 0) AS fees,
              SUM(CASE WHEN state = 'completed' THEN 1 ELSE 0 END) AS completed
         FROM community_orders`
    ).first<Record<string, number>>(),
    c.env.DB.prepare(
      `SELECT state, COUNT(*) AS n, COALESCE(SUM(gross_iqd), 0) AS total
         FROM community_escrows GROUP BY state`
    ).all<{ state: string; n: number; total: number }>(),
    disputesDesk
      ? c.env.DB.prepare(
          `SELECT COUNT(*) AS total,
                  SUM(CASE WHEN status IN ('submitted','under_review') THEN 1 ELSE 0 END) AS open
             FROM community_complaints`
        ).first<Record<string, number>>()
      : Promise.resolve(null),
    c.env.DB.prepare(
      `SELECT COUNT(*) AS total,
              COALESCE(SUM(total_iqd), 0) AS gross,
              COALESCE(SUM(platform_fee_iqd), 0) AS fees
         FROM orders WHERE merchant_id IS NOT NULL AND status <> 'cancelled'`
    ).first<Record<string, number>>(),
  ]);

  return c.json({
    success: true,
    financial,
    merchants,
    stores,
    products,
    requests,
    offers,
    orders: { ...orders, fees: financial ? Number(orders?.fees ?? 0) : null },
    store_sales: {
      total: Number(storeSales?.total ?? 0),
      gross: Number(storeSales?.gross ?? 0),
      fees: financial ? Number(storeSales?.fees ?? 0) : null,
    },
    escrows: escrows.results,
    complaints: disputesDesk ? complaints : null,
  });
});

// ---------------------------------------------------------------- settings

const FEE_KEYS = [
  'communityFeeRequestPercentX100',
  'communityFeeStorePercentX100',
  'communityFeeMinIqd',
  'communityAutoCompleteDays',
  'communityRequestExpiryDays',
  // The platform's maximum merchant delivery fee (owner decision 2026-09-25):
  // financial scope + audit like the rest; bounded 0..1,000,000 below.
  'merchantDeliveryFeeMaxIqd',
] as const;

adminCommunityRoutes.get('/settings', async (c) => {
  const out: Record<string, string> = {};
  for (const k of FEE_KEYS) out[k] = String((await getSetting(c.env.DB, k)) ?? '');
  return c.json({ success: true, settings: out });
});

// ------------------------------------------------- the upload ceilings (§9.4)

/**
 * `uploadLimits` (megabytes per kind of file, the part size, the session
 * life) and `uploadQuotas` (GiB per owner per purpose), with the bounds an
 * admin form is not trusted to keep: a part under 5 MiB is one R2 refuses, a
 * session that lives a week is a week of parts nobody will finish.
 */
const UPLOAD_LIMIT_BOUNDS: Record<string, [number, number]> = {
  image_mb: [1, 1024],
  video_mb: [1, 4096],
  model_mb: [1, 4096],
  archive_mb: [1, 4096],
  document_mb: [1, 1024],
  chunk_mb: [5, 40], // the platform accepts no body over 40 MiB anywhere (SESSION_PART_MAX_BYTES, the gateway class)
  session_hours: [1, 168],
};
const UPLOAD_QUOTA_BOUNDS: Record<string, [number, number]> = {
  post_gb: [0, 1024],
  product_file_gb: [0, 1024],
  request_gb: [0, 1024],
};

/**
 * THE UPLOAD KEYS ON THE SAME PATCH, WITHOUT THE FINANCIAL SCOPE. (Reading
 * them needs no route of its own: the generic GET /api/admin/settings serves
 * every SETTING_DEFAULTS key, these two included.) A file
 * ceiling moves no money, so any admin may set it; the commission keys below
 * keep their `requireFinancialScope` (money scope: owner or full admin; no
 * cost is shown there). Registered AHEAD of that handler: a
 * body carrying `uploadLimits` / `uploadQuotas` is handled here, audited as
 * `admin.upload_limits`, and the fee keys — if the same body carries any —
 * are handed on to the financial handler with `next()`. A body with neither
 * upload key passes straight through untouched.
 */
adminCommunityRoutes.patch('/settings', async (c, next) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
  const limitsPatch = isObject(body.uploadLimits) ? body.uploadLimits : null;
  const quotasPatch = isObject(body.uploadQuotas) ? body.uploadQuotas : null;
  if (!limitsPatch && !quotasPatch) return next();

  const admin = c.get('user')!;
  const before: Record<string, unknown> = {};
  const after: Record<string, unknown> = {};
  if (limitsPatch) {
    const current = await getSetting(c.env.DB, 'uploadLimits');
    const merged: Record<string, number> = { ...current };
    for (const [field, [min, max]] of Object.entries(UPLOAD_LIMIT_BOUNDS)) {
      if (limitsPatch[field] === undefined) continue;
      merged[field] = int(limitsPatch[field], `uploadLimits.${field}`, { min, max });
    }
    await setSetting(c.env.DB, 'uploadLimits', merged);
    before.uploadLimits = current;
    after.uploadLimits = merged;
  }
  if (quotasPatch) {
    const current = await getSetting(c.env.DB, 'uploadQuotas');
    const merged: Record<string, number> = { ...current };
    for (const [field, [min, max]] of Object.entries(UPLOAD_QUOTA_BOUNDS)) {
      if (quotasPatch[field] === undefined) continue;
      merged[field] = int(quotasPatch[field], `uploadQuotas.${field}`, { min, max });
    }
    await setSetting(c.env.DB, 'uploadQuotas', merged);
    before.uploadQuotas = current;
    after.uploadQuotas = merged;
  }
  await audit(c.env.DB, admin.id, 'admin.upload_limits', 'uploads', { before, after });

  if (FEE_KEYS.some((k) => body[k] !== undefined)) return next();
  return c.json({ success: true, settings: after, applies_to: 'the next upload' });
});

/**
 * Change the platform's commission and lifecycle timings.
 *
 * A change applies to FUTURE transactions only. Every order and escrow
 * already created carries its own snapshot, and nothing here touches them —
 * retroactively recalculating what a merchant was owed for a sale that
 * already happened would be indefensible (§30, §75).
 */
adminCommunityRoutes.patch('/settings', requireFinancialScope, async (c) => {
  const admin = c.get('user')!;
  const body = await c.req.json().catch(() => ({}));
  const changed: Record<string, number> = {};

  for (const k of FEE_KEYS) {
    if (body[k] === undefined) continue;
    // A percentage over 100% would mean the platform takes more than the
    // customer paid. Bounded here, not just trusted from an admin form.
    const max = k.endsWith('PercentX100') ? 10_000 : 1_000_000;
    changed[k] = int(body[k], k, { min: 0, max });
  }
  if (!Object.keys(changed).length) throw badRequest('Nothing to update');

  await c.env.DB.batch(
    Object.entries(changed).map(([k, v]) =>
      c.env.DB.prepare(
        `INSERT INTO admin_settings (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`
      ).bind(k, String(v))
    )
  );

  await audit(c.env.DB, admin.id, 'admin.community_settings', 'community', changed);
  return c.json({ success: true, settings: changed, applies_to: 'future transactions only' });
});

// ------------------------------------------------------------ the gate

/**
 * «ليفو كوميونيتي تحت الصيانة، واسمح بالأعضاء من قائمة في الادارة» — the one
 * switch that decides whether customers may enter the community, and the list
 * of people who may enter anyway.
 *
 * Read and written HERE and nowhere else, so every flip carries an audit row
 * naming who did it and which way it went. It is deliberately NOT one of the
 * FEE_KEYS above and not reachable through the generic settings PATCH: those
 * are numbers with bounds, this is a door, and a door that can be opened by a
 * handler that does not audit is a door nobody can account for afterwards.
 *
 * The allow-list is USER IDS (see worker/lib/communityGate.ts for why it can
 * never be usernames or emails), and every id is checked against `users`
 * before it is stored — a typo saved silently is an owner believing they let
 * somebody in who is still locked out.
 */
/**
 * D1 refuses more than 100 bound parameters in one statement, and this
 * codebase chunks id lists at 90 so a caller can add a bound value of its own
 * without discovering the ceiling in production (worker/lib/customerNotify.ts
 * states the rule; worker/lib/stockAlerts.ts and four other call sites obey
 * it). The allow-list is capped at 200 entries below, which is TWICE the
 * ceiling — so both the read and the write of it are chunked, not trusted to
 * stay small.
 *
 * The unit tests cannot see this: they run node:sqlite, whose variable limit
 * is 999. Only D1 refuses, and only in production.
 */
const GATE_ID_CHUNK = 90;

adminCommunityRoutes.get('/gate', async (c) => {
  const gate = await readCommunityGate(c.env.DB);
  // The names beside the ids, so the panel can show people rather than
  // opaque strings. An id whose user has since been deleted still comes back
  // — it is in the stored list and the owner should be able to see and remove
  // it — with nulls where the row used to be.
  const members: Array<Record<string, unknown>> = [];
  if (gate.allowed.length) {
    const byId = new Map<string, Record<string, unknown>>();
    // CHUNKED, because the list this reads back is the list the PUT below
    // allows: up to 200 ids, and D1 refuses more than 100 bound parameters in
    // one statement (worker/lib/customerNotify.ts states the rule; five call
    // sites already chunk for it). Unchunked, the one thing that would break
    // is RENDERING a large allow-list — the panel would 500 on exactly the
    // list the owner needs to see in order to shorten it.
    for (const part of chunk(gate.allowed, GATE_ID_CHUNK)) {
      const marks = part.map(() => '?').join(',');
      const { results } = await c.env.DB.prepare(
        `SELECT id, username, name, email FROM users WHERE id IN (${marks})`
      ).bind(...part).all<Record<string, unknown>>();
      for (const u of results) byId.set(String(u.id), u);
    }
    for (const id of gate.allowed) members.push(byId.get(id) ?? { id, username: null, name: null, email: null });
  }
  return c.json({
    success: true,
    open: gate.open,
    closed: !gate.open,
    allowed_user_ids: gate.allowed,
    members,
    key: COMMUNITY_GATE_SETTING_KEY,
  });
});

/**
 * FIND THE TESTER — by name, username, email, PHONE or the exact user id.
 *
 * The panel used GET /api/admin/users?search=, which matches email, username
 * and name only. A phone-registered account carries a placeholder email and
 * keeps its number solely in `users.phone_e164`, so the one tester the owner
 * knows by phone number could not be found, and a pasted `usr_…` id matched
 * nothing either. This answers all of those in one bounded query: the typed
 * phone goes through the same normaliser sign-in uses (07xx…, +964…, 964…,
 * Arabic-Indic digits), and the number comes back MASKED — enough for the
 * owner to recognise the person, not a directory of phone numbers.
 */
adminCommunityRoutes.get('/gate/lookup', async (c) => {
  const q = (c.req.query('q') ?? '').trim().slice(0, 120);
  if (q.length < 2) return c.json({ success: true, users: [] });
  const phone = normalizePhone(q);
  const { results } = await c.env.DB.prepare(
    `SELECT id, username, name, email, phone_e164 FROM users
      WHERE id = ?1
         OR lower(email) = lower(?1)
         OR (?2 <> '' AND phone_e164 = ?2)
         OR ${sqlLikeClause(['email', 'username', 'name'], '?3')}
      ORDER BY (id = ?1) DESC, (?2 <> '' AND phone_e164 = ?2) DESC, created_at DESC
      LIMIT 20`
  )
    .bind(q, phone ?? '', likePattern(q))
    .all<{ id: string; username: string | null; name: string | null; email: string | null; phone_e164: string | null }>();
  return c.json({
    success: true,
    users: results.map((u) => ({
      id: u.id,
      username: u.username,
      name: u.name,
      email: u.email,
      phone_masked: u.phone_e164 ? maskPhone(u.phone_e164) : null,
    })),
  });
});

/**
 * One upsert, one audit row. `open` and `allowed_user_ids` are written
 * together because they are one decision — "shut, except these people" — and
 * writing them apart would leave a window where the community is closed with
 * yesterday's list, or open with tomorrow's.
 */
adminCommunityRoutes.put('/gate', async (c) => {
  const admin = c.get('user')!;
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  if (typeof body.open !== 'boolean') throw badRequest('open must be true or false', 'COMMUNITY_OPEN_REQUIRED');
  const open = body.open;

  const raw = body.allowed_user_ids;
  if (raw !== undefined && !Array.isArray(raw)) throw badRequest('allowed_user_ids must be an array of user ids');
  const asked = Array.isArray(raw) ? raw : [];
  // A list is a list of people, not a payload: 200 is far past any plausible
  // testing cohort and keeps the existence check to one bounded statement.
  if (asked.length > 200) throw badRequest('allowed_user_ids may not exceed 200 entries');
  const ids: string[] = [];
  for (const [i, v] of asked.entries()) {
    const id = str(v, `allowed_user_ids[${i}]`, { min: 1, max: 80 });
    if (!ids.includes(id)) ids.push(id);
  }

  if (ids.length) {
    const known = new Set<string>();
    // The same chunking, for the same ceiling: 200 ids is TWO HUNDRED bound
    // parameters in one `IN (…)`, and D1 stops at 100. Unchunked, an owner
    // allow-listing 101 beta members gets a 500, the gate is never written,
    // and the members stay locked out of a community the owner believes he
    // just let them into.
    for (const part of chunk(ids, GATE_ID_CHUNK)) {
      const marks = part.map(() => '?').join(',');
      const { results } = await c.env.DB.prepare(`SELECT id FROM users WHERE id IN (${marks})`)
        .bind(...part)
        .all<{ id: string }>();
      for (const r of results) known.add(String(r.id));
    }
    const missing = ids.filter((id) => !known.has(id));
    if (missing.length) {
      throw badRequest(
        `لا يوجد مستخدم بهذا المعرف / No such user: ${missing.slice(0, 5).join(', ')}`,
        'COMMUNITY_ALLOW_UNKNOWN_USER'
      );
    }
  }

  const before = await readCommunityGate(c.env.DB);
  // DEMO DATA NEVER MEETS THE PUBLIC (worker/lib/communityDemo.ts): the
  // community opens only once «حذف كل البيانات التجريبية» has run.
  if (open && !before.open && (await demoPresent(c.env.DB))) {
    throw conflict(
      'احذف البيانات التجريبية قبل فتح المجتمع / Remove the community demo data before opening the community',
      'COMMUNITY_DEMO_PRESENT'
    );
  }
  const nowIso = new Date().toISOString();
  // The same upsert `setSetting` uses; the key is not a typed SETTING_DEFAULTS
  // entry because the generic settings PUT must not be able to open the
  // community without an audit row naming who opened it.
  // …and in the write itself: an «open» that lands after a demo seed writes
  // nothing (a seed racing this PUT is fenced the same way, in its own batch).
  const wrote = await c.env.DB.prepare(
    `INSERT INTO admin_settings (key, value) SELECT ?1, ?2 WHERE NOT (?3 = 1 AND ${DEMO_PRESENT_SQL})
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  )
    .bind(
      COMMUNITY_GATE_SETTING_KEY,
      JSON.stringify({ open, allowed_user_ids: ids, updated_at: nowIso, by: admin.id }),
      open ? 1 : 0
    )
    .run();
  if (Number(wrote.meta?.changes ?? 0) === 0) {
    throw conflict(
      'احذف البيانات التجريبية قبل فتح المجتمع / Remove the community demo data before opening the community',
      'COMMUNITY_DEMO_PRESENT'
    );
  }
  await audit(c.env.DB, admin.id, 'community.gate_update', COMMUNITY_GATE_SETTING_KEY, {
    before_open: before.open,
    after_open: open,
    before_allowed: before.allowed.length,
    after_allowed: ids.length,
  });
  // P2a: the guests' cached /api/community/access answer follows the switch.
  await afterCommunityGateWrite(c);
  return c.json({ success: true, open, closed: !open, allowed_user_ids: ids, changed: before.open !== open });
});

// ------------------------------------------------------------ demo data

/**
 * «بيانات تجريبية» — the owner's demo content for testing the closed
 * community, added and removed in one action each (worker/lib/communityDemo.ts
 * says what is written, how a demo row is known and what never is).
 *
 * The owner or a full admin only (`requireFinancialScope`, the scope the
 * money and settings writes of this router use): an assistant admin is
 * refused all three, the counts included.
 */
adminCommunityRoutes.get('/demo', requireFinancialScope, async (c) => {
  const [counts, gate] = await Promise.all([demoCounts(c.env.DB), readCommunityGate(c.env.DB)]);
  const total = demoTotal(counts);
  return c.json({ success: true, present: counts.users > 0, total, counts, community_open: gate.open });
});

/**
 * Seed the set. Refused while the community is open to the public
 * (COMMUNITY_OPEN): fake shops and requests must never reach a real
 * customer. IDEMPOTENT BY REFUSING TO TOP UP: when a demo account already
 * exists, nothing is written and the answer says `already_present` with the
 * current counts — the set is fixed ids, so a press racing another lands on
 * the primary keys and reports the same.
 */
adminCommunityRoutes.post('/demo/seed', requireFinancialScope, async (c) => {
  const admin = c.get('user')!;
  const gate = await readCommunityGate(c.env.DB);
  if (gate.open) {
    throw conflict(
      'المجتمع مفتوح للجميع، لا تُضاف بيانات تجريبية / The community is open to the public; demo data is not added',
      'COMMUNITY_OPEN'
    );
  }
  if (await demoPresent(c.env.DB)) {
    return c.json({ success: true, created: false, already_present: true, counts: await demoCounts(c.env.DB) });
  }
  try {
    // The pictures are the catalogue's own published product photos, by reference (worker/lib/communityDemo.ts).
    const plan = buildDemoPlan({ nowMs: Date.now(), images: await demoImagePool(c.env.DB), adminId: admin.id });
    await c.env.DB.batch(demoSeedStatements(c.env.DB, plan));
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    // The batch's own guard: the gate opened between the read above and the write.
    if (/NOT NULL/i.test(msg) && (await readCommunityGate(c.env.DB)).open) {
      throw conflict(
        'المجتمع مفتوح للجميع، لا تُضاف بيانات تجريبية / The community is open to the public; demo data is not added',
        'COMMUNITY_OPEN'
      );
    }
    if (/UNIQUE|PRIMARY KEY|constraint/i.test(msg) && (await demoPresent(c.env.DB))) {
      return c.json({ success: true, created: false, already_present: true, counts: await demoCounts(c.env.DB) });
    }
    if (/UNIQUE/i.test(msg)) {
      // A real account or store already holds one of the demo usernames or slugs.
      throw conflict('اسم مستخدم أو رابط متجر تجريبي محجوز / A demo username or store slug is already taken', 'DEMO_SEED_CONFLICT');
    }
    throw e;
  }
  const counts = await demoCounts(c.env.DB);
  await audit(c.env.DB, admin.id, 'community.demo_seeded', 'community_demo', { counts });
  return c.json({ success: true, created: true, already_present: false, counts }, 201);
});

/**
 * Remove every demo row, and only demo rows and the interactions real
 * accounts made with them — always allowed, open or closed. One batch, one
 * transaction. A trade record naming a demo row (expected never) stops it
 * with DEMO_REMOVE_BLOCKED and the tables that hold one.
 */
adminCommunityRoutes.post('/demo/remove', requireFinancialScope, async (c) => {
  const admin = c.get('user')!;
  const blockers = await demoRemovalBlockers(c.env.DB);
  if (Object.keys(blockers).length) {
    throw new HttpError(
      409,
      'سجلات بيع أو مال تشير إلى بيانات تجريبية / Trade or money records name demo rows; nothing was removed',
      'DEMO_REMOVE_BLOCKED',
      { blockers }
    );
  }
  const recount = await realRequestsWithDemoOffers(c.env.DB);
  const steps = demoRemovalStatements(c.env.DB, recount);
  let results: D1Result[];
  try {
    results = await c.env.DB.batch(steps.map((s) => s.stmt));
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (/FOREIGN KEY/i.test(msg)) {
      throw new HttpError(409, 'سجل آخر يشير إلى بيانات تجريبية / Another record names a demo row; nothing was removed', 'DEMO_REMOVE_BLOCKED', { error: msg.slice(0, 200) });
    }
    throw e;
  }
  const removed: Record<string, number> = {};
  steps.forEach((s, i) => {
    if (s.label === 'recount') return;
    const n = Number(results[i]?.meta?.changes ?? 0);
    if (n > 0) removed[s.label] = (removed[s.label] ?? 0) + n;
  });
  const total = Object.values(removed).reduce((a, b) => a + b, 0);
  await audit(c.env.DB, admin.id, 'community.demo_removed', 'community_demo', { removed, total, recounted: recount.length });
  return c.json({ success: true, removed, total });
});

// --------------------------------------------------------------- merchants

adminCommunityRoutes.get('/merchants', async (c) => {
  const limit = int(c.req.query('limit'), 'limit', { min: 1, max: 100, def: 50 });
  const q = c.req.query('q') || '';
  const { results } = await c.env.DB.prepare(
    `SELECT m.*, s.id AS store_id, s.slug AS store_slug, s.status AS store_status,
            s.name AS store_name, s.status_reason AS store_status_reason,
            u.email AS owner_email, u.name AS owner_name
       FROM community_merchants m
       LEFT JOIN merchant_stores s ON s.merchant_id = m.id
       JOIN users u ON u.id = m.user_id
      WHERE (?1 = '' OR ${sqlLikeClause(['m.name', 's.slug'], '?2')})
      ORDER BY m.created_at DESC LIMIT ?3`
  ).bind(q, likePattern(q), limit).all<Record<string, unknown>>();
  // The store's real address, from configuration — the panel used to print
  // `<slug>.levonis-iq.com` whatever domain it was running on (audit 04 #25).
  const root = rootDomainFrom(c.env);
  return c.json({
    success: true,
    merchants: results.map((m) => ({
      ...m,
      store_url: m.store_slug ? storeUrl(String(m.store_slug), root, String(m.store_id)) : null,
    })),
  });
});

/** Levonis verification — distinct from PLUS eligibility (§43). */
adminCommunityRoutes.post('/merchants/:id/verify', async (c) => {
  const admin = c.get('user')!;
  const id = str(c.req.param('id'), 'id', { min: 1, max: 60 });
  const body = await c.req.json().catch(() => ({}));
  const verified = body.verified !== false;

  const res = await c.env.DB.prepare('UPDATE community_merchants SET verified = ? WHERE id = ?')
    .bind(verified ? 1 : 0, id)
    .run();
  if (!res.meta.changes) throw notFound('Merchant not found');

  // Verification is an input to the badge, so recompute it now rather than
  // waiting for the next review to arrive.
  await refreshMerchantRating(c.env.DB, id);
  await audit(c.env.DB, admin.id, 'admin.merchant_verified', id, { verified });
  return c.json({ success: true, verified });
});

/**
 * Suspend, restrict or restore a merchant.
 *
 * NOTHING IS DELETED. Products come off the storefront and the store stops
 * taking orders; every order, payout row, review and dispute stays exactly
 * where it is, and both the merchant and their customers keep access to their
 * own history (§46, §47).
 *
 * ONE ROW, AND IT IS THE MERCHANT'S (audit 04 B2 / audit 01 B8). This used to
 * write the STORE too — `suspended` for a suspended merchant and `active` for
 * anything else — so restricting a merchant lifted a store suspension the
 * admin had set for a bad banner, and restoring a merchant re-opened a shop
 * the merchant had paused themselves. The two sanctions are two rows now, and
 * neither decision writes the other's:
 *
 *   - the shop of a suspended merchant is shut by the MERCHANT row — every
 *     reader asks both (`storeIsOpen`, `storeSanctioned` in
 *     worker/lib/merchantAuth.ts; the cart and checkout read `m.status`);
 *   - lifting the merchant sanction leaves the store exactly as it was: still
 *     suspended if an admin suspended it, still paused if its merchant paused
 *     it. Stores the old code had suspended ALONG WITH their merchant were
 *     handed back to their merchant as `paused` by migration 0118.
 *
 * The store's own state comes back in the answer so the panel can say so
 * («المتجر ما زال موقوفًا») rather than leave the admin believing the restore
 * re-opened it.
 */
adminCommunityRoutes.post('/merchants/:id/status', async (c) => {
  const admin = c.get('user')!;
  const id = str(c.req.param('id'), 'id', { min: 1, max: 60 });
  const body = await c.req.json().catch(() => ({}));
  const status = oneOf(body.status, 'status', ['active', 'restricted', 'suspended'] as const);
  const reason = str(body.reason, 'reason', { min: 0, max: 500, required: false });

  const m = await c.env.DB.prepare('SELECT id, status FROM community_merchants WHERE id = ?')
    .bind(id)
    .first<{ id: string; status: string }>();
  if (!m) throw notFound('Merchant not found');

  // The sanction is a dimension of request eligibility: a change re-matches
  // the workshop, as the merchant's own store switch does (merchant.ts). The
  // publish-time match reads ACTIVE workshops only, so without it a lifted
  // sanction left every request published meanwhile off the board, «for me»
  // and the count for good (old verdicts mean the board never re-matches on
  // its own). Queued in the same batch; run after the response.
  const at = nowIso();
  const changed = status !== m.status;
  const update = c.env.DB.prepare(
    'UPDATE community_merchants SET status = ?, status_reason = ?, status_changed_at = ? WHERE id = ?'
  ).bind(status, reason, at, id);
  await c.env.DB.batch(changed ? [update, enqueueMatchStatement(c.env.DB, 'merchant', id, 'sanction', at)] : [update]);
  if (changed) rematchAfterResponse(c, 'merchant', id, 'sanction');

  await audit(c.env.DB, admin.id, 'admin.merchant_status', id, { status, reason, from: m.status });
  // The merchant is told of the sanction and its reason (W2-E; forced on, §61).
  if (status !== m.status) await notifyStoreStatusChanged(c.env, { scope: 'merchant', id, status, reason, at: nowIso() });
  const store = await c.env.DB.prepare('SELECT id, slug, status FROM merchant_stores WHERE merchant_id = ?')
    .bind(id)
    .first<{ id: string; slug: string; status: string }>();
  // The shop of a suspended merchant is shut by THIS row (`storeSanctioned`),
  // so its cached shopfront — name, logo, products, the inline resolve — is
  // dropped from this colo now, not served for another two minutes (P2 review).
  if (store) await afterStorefrontWrite(c, store);
  return c.json({ success: true, status, store_status: store?.status ?? null });
});

/** Pin or clear a badge. A merchant can never set their own (§42). */
adminCommunityRoutes.post('/merchants/:id/badge', async (c) => {
  const admin = c.get('user')!;
  const id = str(c.req.param('id'), 'id', { min: 1, max: 60 });
  const body = await c.req.json().catch(() => ({}));
  const badge = str(body.badge, 'badge', { min: 0, max: 30, required: false });

  await c.env.DB.prepare('UPDATE community_merchants SET badge_override = ? WHERE id = ?')
    .bind(badge, id)
    .run();
  // Clearing the override returns the merchant to the earned badge.
  await refreshMerchantRating(c.env.DB, id);
  await audit(c.env.DB, admin.id, 'admin.merchant_badge', id, { badge: badge || '(earned)' });
  return c.json({ success: true });
});

/**
 * Suspend or restore a STORE, without touching the merchant.
 *
 * The two are different sanctions and the mandate names them separately.
 * A storefront can be the problem on its own — a banner, a description, a
 * product listing — while the merchant is still fulfilling accepted work and
 * bidding honestly on the request board. Shutting the whole merchant for a
 * bad banner would cancel the work they owe other customers.
 *
 * `paused` is the merchant's own switch and is NOT reachable from here: an
 * admin decision must be distinguishable from a shopkeeper closing for the
 * afternoon, or "only an admin can lift an admin suspension" (§50) becomes
 * unenforceable the moment the merchant re-opens.
 */
adminCommunityRoutes.post('/stores/:id/status', async (c) => {
  const admin = c.get('user')!;
  const id = str(c.req.param('id'), 'id', { min: 1, max: 60 });
  const body = await c.req.json().catch(() => ({}));
  const status = oneOf(body.status, 'status', ['active', 'suspended'] as const);
  const reason = str(body.reason, 'reason', { min: 0, max: 500, required: false });

  const store = await c.env.DB.prepare(
    'SELECT s.id, s.slug, s.status, s.merchant_id, m.status AS merchant_status FROM merchant_stores s ' +
    'JOIN community_merchants m ON m.id = s.merchant_id WHERE s.id = ?'
  ).bind(id).first<{ id: string; slug: string; status: string; merchant_id: string; merchant_status: string }>();
  if (!store) throw notFound('Store not found');

  // Re-opening a shop whose OWNER is suspended would contradict the merchant
  // sanction that is still in force, and the storefront would then have to
  // decide which of two admin decisions wins. Lift the merchant suspension
  // first, deliberately.
  if (status === 'active' && store.merchant_status === 'suspended') {
    throw conflict('That merchant is suspended — restore the merchant first');
  }

  // A store suspension writes ineligible verdicts (STORE_UNAVAILABLE) that its
  // restore would otherwise leave standing: the change re-matches the
  // workshop, queued in the same batch and run after the response (as the
  // merchant's own open/pause switch does in merchant.ts).
  const at = nowIso();
  const changed = status !== store.status;
  const update = c.env.DB.prepare(
    'UPDATE merchant_stores SET status = ?, status_reason = ?, updated_at = ? WHERE id = ?'
  ).bind(status, reason, at, id);
  await c.env.DB.batch(changed ? [update, enqueueMatchStatement(c.env.DB, 'merchant', store.merchant_id, 'store_sanction', at)] : [update]);
  if (changed) rematchAfterResponse(c, 'merchant', store.merchant_id, 'store_sanction');

  await audit(c.env.DB, admin.id, 'admin.store_status', id, {
    status, reason, merchant: store.merchant_id,
  });
  await notifyStoreStatusChanged(c.env, { scope: 'store', id, status, reason, at: nowIso() }); // W2-E: the merchant is told (forced on, §61)
  // «Not one merchant-controlled field» (storefront.ts) holds from this
  // moment in this colo too: the cached shopfront is dropped (P2 review).
  await afterStorefrontWrite(c, { id: store.id, slug: store.slug });
  return c.json({ success: true, status });
});

// -------------------------------------------------------------- moderation

/**
 * A merchant's products as moderation sees them — every lifecycle, with the
 * admin hide beside the merchant's own state, so the panel can offer «إخفاء»
 * and «إظهار» on the product in question (the hide had no control at all).
 */
adminCommunityRoutes.get('/merchants/:id/products', async (c) => {
  const id = str(c.req.param('id'), 'id', { min: 1, max: 60 });
  const { results } = await c.env.DB.prepare(
    `SELECT id, slug, name, name_ar, price_iqd, images, lifecycle, status,
            admin_hidden_at, admin_hidden_reason, created_at, updated_at
       FROM community_products WHERE merchant_id = ?
      ORDER BY created_at DESC, id DESC LIMIT 200`
  ).bind(id).all<Record<string, unknown>>();
  return c.json({
    success: true,
    products: results.map((p) => ({
      id: p.id,
      slug: p.slug,
      name: p.name,
      name_ar: p.name_ar,
      price_iqd: p.price_iqd,
      image: (() => {
        try {
          const list = JSON.parse(String(p.images ?? '[]'));
          return Array.isArray(list) && typeof list[0] === 'string' ? list[0] : null;
        } catch {
          return null;
        }
      })(),
      lifecycle: p.lifecycle,
      live: p.status === 'active',
      admin_hidden: !!p.admin_hidden_at,
      admin_hidden_at: p.admin_hidden_at ?? null,
      admin_hidden_reason: p.admin_hidden_reason ?? '',
    })),
  });
});

/**
 * Hide a product — or lift the hide — as LEVONIS, not as its merchant.
 *
 * STICKY (audit 01 B9). The hide used to write `lifecycle`/`status`, the same
 * two columns the merchant's editor writes, so one «نشر» from the merchant put
 * the product straight back on the storefront. The decision now lives in its
 * own column (`admin_hidden_at`, migration 0118): the merchant route refuses
 * to publish while it is set and computes `status` as 'hidden' in SQL whatever
 * the merchant sends (worker/routes/merchant.ts). `lifecycle` is left as the
 * merchant chose it, so lifting the hide puts back exactly what they had.
 *
 * A REASON IS REQUIRED to hide: it is what the merchant is shown, and a hide
 * nobody can explain is one the merchant can only guess at.
 */
adminCommunityRoutes.post('/products/:id/hide', async (c) => {
  const admin = c.get('user')!;
  const id = str(c.req.param('id'), 'id', { min: 1, max: 60 });
  const body = await c.req.json().catch(() => ({}));
  const hidden = body.hidden !== false;
  const reason = hidden
    ? str(body.reason, 'reason', { min: 3, max: 300 })
    : '';
  const ts = nowIso();

  const res = hidden
    ? await c.env.DB.prepare(
        `UPDATE community_products
            SET admin_hidden_at = ?, admin_hidden_reason = ?, status = 'hidden', updated_at = ?
          WHERE id = ?`
      ).bind(ts, reason, ts, id).run()
    : await c.env.DB.prepare(
        `UPDATE community_products
            SET admin_hidden_at = NULL, admin_hidden_reason = '',
                status = CASE WHEN lifecycle = 'active' THEN 'active' ELSE 'hidden' END,
                updated_at = ?
          WHERE id = ?`
      ).bind(ts, id).run();
  if (!res.meta.changes) throw notFound('Product not found');
  await audit(c.env.DB, admin.id, hidden ? 'admin.product_hidden' : 'admin.product_unhidden', id, { reason });
  return c.json({ success: true, hidden });
});

adminCommunityRoutes.post('/reviews/:id/hide', async (c) => {
  const admin = c.get('user')!;
  const id = str(c.req.param('id'), 'id', { min: 1, max: 60 });
  const body = await c.req.json().catch(() => ({}));
  const hidden = body.hidden !== false;

  const r = await c.env.DB.prepare('SELECT merchant_id FROM merchant_reviews WHERE id = ?')
    .bind(id).first<{ merchant_id: string }>();
  if (!r) throw notFound('Review not found');

  await c.env.DB.prepare('UPDATE merchant_reviews SET hidden = ? WHERE id = ?').bind(hidden ? 1 : 0, id).run();
  // The rating must move with the moderation decision, or a hidden review
  // keeps counting toward a score nobody can see the basis for.
  await refreshMerchantRating(c.env.DB, r.merchant_id);
  await audit(c.env.DB, admin.id, 'admin.review_hidden', id, { hidden });
  return c.json({ success: true, hidden });
});

/**
 * Take a request off the board — moderation, not settlement.
 *
 * NOT WHILE MONEY IS IN IT (audit 04 B4, audit 03 §10 S). The guard used to
 * list only `completed`, `in_progress` and `delivered`, so a DISPUTED request —
 * or one whose acceptance was mid-flight — could be "removed": the request
 * read `cancelled` while its order stayed `disputed` and the customer's money
 * stayed frozen in escrow with nothing pointing at it. A request with a live
 * order or a held/disputed escrow is refused with `REQUEST_HAS_ESCROW`: decide
 * the dispute (or cancel the order) first, and the request closes with it.
 * Removal also rejects the pending offers, zeroes the count and kills every
 * preview link, in the same batch; removing an already-cancelled request is a
 * no-op, not an error.
 */
const ADMIN_REMOVABLE_STATES = ['draft', 'open', 'receiving_offers', 'offer_selected', 'expired'];
const LIVE_ORDER_OR_ESCROW = `EXISTS (SELECT 1 FROM community_orders o
                                LEFT JOIN community_escrows e ON e.community_order_id = o.id
                               WHERE o.request_id = ?1
                                 AND (o.state IN ('accepted','funded','in_progress','merchant_marked_delivered','disputed')
                                      OR e.state IN ('held','disputed')))`;

adminCommunityRoutes.post('/requests/:id/remove', async (c) => {
  const admin = c.get('user')!;
  const id = str(c.req.param('id'), 'id', { min: 1, max: 60 });
  const reason = str((await c.req.json().catch(() => ({}))).reason, 'reason', { min: 0, max: 300, required: false });

  const r = await c.env.DB.prepare('SELECT state FROM community_requests WHERE id = ?').bind(id).first<{ state: string }>();
  if (!r) throw notFound('Request not found');
  if (r.state === 'cancelled') return c.json({ success: true, replayed: true });
  if (await c.env.DB.prepare(`SELECT ${LIVE_ORDER_OR_ESCROW} AS live`).bind(id).first<{ live: number }>().then((x) => !!x?.live)) {
    throw conflict(
      'This request has an order or money in escrow — resolve the dispute or cancel the order first',
      'REQUEST_HAS_ESCROW'
    );
  }
  if (!ADMIN_REMOVABLE_STATES.includes(r.state)) {
    throw conflict('That request is already settled or has work under way — resolve it as a dispute instead', 'REQUEST_NOT_REMOVABLE');
  }

  const ts = nowIso();
  try {
    await c.env.DB.batch([
      c.env.DB.prepare(
        // The same list as the check above, bound as ONE JSON value — no
        // list templated into the SQL (tests/d1ParameterCeilings.test.ts).
        `UPDATE community_requests SET state = 'cancelled', status = 'closed', updated_at = ?2
          WHERE id = ?1 AND state IN (SELECT value FROM json_each(?3))
            AND NOT ${LIVE_ORDER_OR_ESCROW}`
      ).bind(id, ts, JSON.stringify(ADMIN_REMOVABLE_STATES)),
      requestMovedFence(c.env.DB, id, 'cancelled', ts),
      c.env.DB.prepare(
        `UPDATE community_offers SET state = 'rejected', updated_at = ? WHERE request_id = ? AND state = 'pending'`
      ).bind(ts, id),
      offerCountStatement(c.env.DB, id),
      revokeViewerTokensStatement(c.env.DB, id, ts),
    ]);
  } catch (e) {
    if (!isConstraintAbort(e)) throw e;
    throw conflict('That request changed while you were deciding — reload it', 'REQUEST_CHANGED');
  }
  await audit(c.env.DB, admin.id, 'admin.request_removed', id, { reason, from: r.state });
  return c.json({ success: true });
});

// ------------------------------------------------------ requests & offers

/**
 * The request board as an admin sees it.
 *
 * The PUBLIC board deliberately withholds who is asking (§24) — a merchant
 * learns how to reach a customer when their offer is accepted, and not
 * before. That rule protects a customer from merchants; it was never a rule
 * against Levonis itself, which has to answer "who posted this and what
 * became of it" when a dispute lands on the desk. So the customer is named
 * here, in a route the host guard keeps on the apex, and nowhere else.
 */
adminCommunityRoutes.get('/requests', async (c) => {
  const state = c.req.query('state') || '';
  const q = c.req.query('q') || '';
  const limit = int(c.req.query('limit'), 'limit', { min: 1, max: 100, def: 50 });
  // «تحتاج مراجعة فنية» (P1-05, D9): the published version-3 requests whose
  // summary asks for a technical review — read off the review index, and only
  // while the row is still the mirror of its parts (a v1 row has no parts a
  // reviewer could confirm, critique 6).
  const review = c.req.query('review') === 'needs_technical_review';

  const listSql = (schema: boolean) =>
    `SELECT r.id, r.title, r.state, r.status, r.category, r.quantity, r.budget_iqd,
            r.governorate, r.visibility, r.deadline, r.expires_at,
            r.accepted_offer_id, r.community_order_id, r.created_at,
            r.customer_id, u.name AS customer_name, u.email AS customer_email,
            (SELECT COUNT(*) FROM community_offers o WHERE o.request_id = r.id) AS offers_total,
            (SELECT COUNT(*) FROM community_offers o
              WHERE o.request_id = r.id AND o.state = 'pending') AS offers_pending,
            ${requestSummarySql('p', schema).parts_count} AS parts_count,
            ${reviewStateSql('p', schema)} AS review_state,
            ${schema ? `CASE WHEN ${effectiveV3Sql('p')} THEN p.processes_json ELSE '[]' END` : "'[]'"} AS review_processes,
            ${schema
              ? `CASE WHEN ${effectiveV3Sql('p')} THEN (SELECT json_group_array(rr.value) FROM community_request_parts pt, json_each(pt.review_reasons) rr WHERE pt.request_id = r.id) ELSE '[]' END`
              : "'[]'"} AS review_reasons,
            p.updated_at AS print_updated_at
       FROM community_requests r
       JOIN users u ON u.id = r.customer_id
       LEFT JOIN community_print_requests p ON p.request_id = r.id
      WHERE (?1 = '' OR r.state = ?2)
        AND (?3 = '' OR r.title LIKE ?4 ESCAPE '\\' OR r.id = ?3)
        ${review ? `AND p.review_state = 'needs_technical_review' AND ${effectiveV3Sql('p')} AND r.state NOT IN ('draft','cancelled','expired')` : ''}
      ORDER BY r.created_at DESC
      LIMIT ?5`;
  const read = (schema: boolean) => c.env.DB.prepare(listSql(schema)).bind(state, state, q, likePattern(q), limit).all<Record<string, unknown>>();
  let results: Record<string, unknown>[];
  let schema = true;
  try {
    results = (await read(true)).results ?? [];
  } catch (e) {
    if (!isMissingSchema(e)) throw e;
    schema = false;
    // Before 0208 there is no review to list.
    results = review ? [] : (await read(false)).results ?? [];
  }

  return c.json({
    success: true,
    schema,
    requests: results.map(({ review_processes, review_reasons, ...r }) => {
      const reasons = new Set((safeParse<unknown[]>(review_reasons, []) ?? []).map(String));
      if ((safeParse<unknown[]>(review_processes, []) ?? []).length > 1) reasons.add('mixed_process');
      return { ...r, parts_count: Number(r.parts_count ?? 1) || 1, review_state: String(r.review_state ?? ''), review_reasons: [...reasons] };
    }),
  });
});

/**
 * THE REQUEST-MODEL CACHE, BY HAND (P1-04, DECISIONS row 266). The quarter-
 * hour job builds version-1 rows whose model was never materialised
 * (`unbuilt`); `drift` rebuilds v1 caches an older build left stale after a
 * rollback, and the rows the job marked `error`. Stateless and paged by
 * `request_id` (`after`, at most 100 a call); `dry_run` reads and synthesises
 * without writing — the live half of the compatibility check, counting the
 * v1 rows whose mirror would not reproduce their own string. Counts only, no
 * request content. It never touches a version-3 row, a v1 column, a
 * revision, an offer or an order (worker/lib/requestModelBackfill.ts).
 */
adminCommunityRoutes.post('/request-models/backfill', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const mode = body.mode === undefined ? 'unbuilt' : oneOf(body.mode, 'mode', ['unbuilt', 'drift'] as const);
  const limit = int(body.limit, 'limit', { min: 1, max: 100, def: 100 });
  const after = body.after === undefined || body.after === null ? '' : str(body.after, 'after', { max: 80, required: false });
  const report = await catchUpRequestModels(c.env, {
    budget: requestModelBudget(200),
    mode,
    after,
    limit,
    dryRun: body.dry_run === true,
  });
  await audit(c.env.DB, c.get('user')!.id, 'admin.request_models_backfill', mode, { ...report });
  return c.json({ success: true, report });
});

/**
 * One request with every offer on it.
 *
 * A merchant cannot read a rival's price (§25). An admin moderating the board
 * must be able to, or "this offer is abusive" is a claim they have no way to
 * check. Same table, different question, different caller.
 *
 * Attachments are listed WITHOUT their R2 keys (§22, §67). An admin sees that
 * three files exist and what they are; the key stays server-side so no
 * response anywhere in the platform teaches a reader how to address the
 * bucket directly.
 */
adminCommunityRoutes.get('/requests/:id', async (c) => {
  const id = str(c.req.param('id'), 'id', { min: 1, max: 60 });

  const request = await c.env.DB.prepare(
    `SELECT r.*, u.name AS customer_name, u.email AS customer_email
       FROM community_requests r
       JOIN users u ON u.id = r.customer_id
      WHERE r.id = ?`
  ).bind(id).first<Record<string, unknown>>();
  if (!request) throw notFound('Request not found');

  const [offers, files, order] = await Promise.all([
    c.env.DB.prepare(
      `SELECT o.*, m.name AS merchant_name, m.status AS merchant_status,
              m.badge, m.verified, s.slug AS store_slug
         FROM community_offers o
         JOIN community_merchants m ON m.id = o.merchant_id
         LEFT JOIN merchant_stores s ON s.id = o.store_id
        WHERE o.request_id = ?
        ORDER BY o.created_at`
    ).bind(id).all(),
    c.env.DB.prepare(
      `SELECT id, file_name, content_type, size_bytes, kind, created_at
         FROM community_request_files WHERE request_id = ? ORDER BY created_at`
    ).bind(id).all<Record<string, unknown>>(),
    c.env.DB.prepare(
      `SELECT o.*, m.name AS merchant_name
         FROM community_orders o
         JOIN community_merchants m ON m.id = o.merchant_id
        WHERE o.request_id = ? ORDER BY o.created_at DESC LIMIT 1`
    ).bind(id).first<Record<string, unknown>>(),
  ]);

  // The money for this request, if it got that far — so the admin reading a
  // reported request sees immediately whether anything is at stake.
  const escrow = order ? await escrowForOrder(c.env.DB, String(order.id)) : null;

  // P1-05: the model as a reviewer reads it — every part with its materials,
  // colours, size and review — the estimate with what it covers, and each
  // part's `updated_at`, which a review decision sends back as its fence.
  const read = await readRequestModel(c.env.DB, id);
  const v3 = read?.schema_version === 3;
  const print = await c.env.DB.prepare('SELECT estimate FROM community_print_requests WHERE request_id = ?').bind(id).first<{ estimate: string }>();

  return c.json({
    success: true,
    request,
    model: read ? withoutV1Review(projectModel(read, 'admin'), v3) : null,
    review: read && v3
      ? {
          state: read.summary.review_state,
          reasons: reviewReasonsOf(read),
          parts: read.parts.map((p) => ({ id: p.id, updated_at: p.updated_at, review_state: p.review_state, review_reasons: p.review_reasons, reviewed_at: p.reviewed_at })),
        }
      : null,
    estimate: print ? publicEstimate(print.estimate) : null,
    offers: (offers.results as Array<Record<string, unknown>>).map((o) => ({ ...o, ...offerCoverageShape(o) })),
    // A route, not a key. The marketplace download handler already grants
    // an admin access and re-checks it on every read, so moderation reuses
    // that one authorisation instead of adding a second way in.
    files: files.results.map((f) => ({
      ...f,
      url: `/api/marketplace/requests/${id}/files/${f.id}`,
    })),
    order: order ?? null,
    escrow,
  });
});

/**
 * A TECHNICAL REVIEW, DECIDED (P1-05, D9). `confirmed` clears the parts a
 * reviewer looked at; `reopen` puts them back under review. The body names
 * each part with the `updated_at` the reviewer's own read gave (critique 5):
 * the batch is fenced on EVERY part of the request being exactly as read —
 * the named ones as the reviewer saw them, the others as this handler reads
 * them — so a customer edit in between aborts it (REQUEST_CHANGED), and the
 * summary written beside it is the summary of what was really reviewed. No
 * revision moves, no offer is superseded (a review is not hashed), the
 * mirror stamp is not touched. A customer save that read before this review
 * cannot undo it (`reviewFenceStatement`).
 */
adminCommunityRoutes.post('/requests/:id/review', async (c) => {
  const admin = c.get('user')!;
  const id = str(c.req.param('id'), 'id', { min: 1, max: 60 });
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const decision = oneOf(body.decision, 'decision', ['confirmed', 'reopen'] as const);
  if (!Array.isArray(body.parts) || !body.parts.length || body.parts.length > 64) throw badRequest('Name the parts you reviewed', 'REVIEW_PARTS_REQUIRED');
  const named = new Map<string, string>();
  for (const x of body.parts) {
    const o = x && typeof x === 'object' ? (x as Record<string, unknown>) : {};
    named.set(str(o.id, 'parts.id', { min: 1, max: 80 }), str(o.updated_at, 'parts.updated_at', { min: 1, max: 40 }));
  }

  const r = await c.env.DB.prepare('SELECT state FROM community_requests WHERE id = ?').bind(id).first<{ state: string }>();
  if (!r) throw notFound('Request not found');
  const read = await readRequestModel(c.env.DB, id, { restamp: false });
  if (!read || read.schema_version !== 3 || !read.schema) {
    throw conflict('Only a request made of parts can be reviewed', 'REQUEST_NOT_REVIEWABLE');
  }
  if ([...named.keys()].some((pid) => !read.parts.some((p) => p.id === pid))) {
    throw conflict('That request changed while you were reviewing it — reload it', 'REQUEST_CHANGED');
  }
  const ts = nowIso();
  const state = decision === 'confirmed' ? 'confirmed' : 'needs_technical_review';
  const next = { ...read, parts: read.parts.map((p) => (named.has(p.id) ? { ...p, review_state: state as typeof p.review_state } : p)) };
  const summary = summarize(next).review_state;
  const expected = read.parts.map((p) => ({ id: p.id, updated_at: named.get(p.id) ?? p.updated_at }));
  try {
    await c.env.DB.batch([
      // Every part as read (the named ones as the reviewer read them), and the
      // row still the mirror of its parts — else nothing below is written.
      c.env.DB.prepare(
        `UPDATE community_requests
            SET updated_at = CASE
                  WHEN (SELECT COUNT(*) FROM community_request_parts WHERE request_id = ?1) = ?2
                   AND NOT EXISTS (SELECT 1 FROM json_each(?3) j
                                    WHERE NOT EXISTS (SELECT 1 FROM community_request_parts pt
                                                       WHERE pt.request_id = ?1 AND pt.id = json_extract(j.value, '$.id')
                                                         AND pt.updated_at = json_extract(j.value, '$.updated_at')))
                   AND EXISTS (SELECT 1 FROM community_print_requests p WHERE p.request_id = ?1 AND ${effectiveV3Sql('p')})
                  THEN updated_at ELSE NULL END
          WHERE id = ?1`
      ).bind(id, read.parts.length, JSON.stringify(expected)),
      c.env.DB.prepare(
        `UPDATE community_request_parts SET review_state = ?2, reviewed_by = ?3, reviewed_at = ?4
          WHERE request_id = ?1 AND id IN (SELECT value FROM json_each(?5))`
      ).bind(id, state, admin.id, ts, JSON.stringify([...named.keys()])),
      c.env.DB.prepare(`UPDATE community_print_requests SET review_state = ?2 WHERE request_id = ?1 AND schema_version = 3`).bind(id, summary),
    ]);
  } catch (e) {
    if (!isConstraintAbort(e)) throw e;
    throw conflict('That request changed while you were reviewing it — reload it', 'REQUEST_CHANGED');
  }
  await audit(c.env.DB, admin.id, 'admin.request_reviewed', id, { decision, parts: [...named.keys()], review_state: summary });
  return c.json({ success: true, review_state: summary, decision, parts: [...named.keys()] });
});

/**
 * Reject one abusive offer without touching the request.
 *
 * Only while it is PENDING. An accepted offer is the contract behind a
 * community order and an escrow (§26) — pulling it out from underneath them
 * would leave money held against a promise that no longer exists. Once work
 * is under way the answer is a dispute resolution, which moves the money
 * deliberately and leaves a record; `canMoveOffer` is what says so here
 * rather than a hand-written condition that could drift from the table.
 */
adminCommunityRoutes.post('/offers/:id/reject', async (c) => {
  const admin = c.get('user')!;
  const id = str(c.req.param('id'), 'id', { min: 1, max: 60 });
  const reason = str((await c.req.json().catch(() => ({}))).reason, 'reason', { min: 3, max: 300 });

  const offer = await c.env.DB.prepare(
    'SELECT id, request_id, merchant_id, state FROM community_offers WHERE id = ?'
  ).bind(id).first<{ id: string; request_id: string; merchant_id: string; state: OfferState }>();
  if (!offer) throw notFound('Offer not found');

  if (!canMoveOffer(offer.state, 'rejected')) {
    throw conflict(
      offer.state === 'accepted'
        ? 'That offer has been accepted — settle it as a dispute instead of removing it'
        : `An offer that is ${offer.state} cannot be rejected`
    );
  }

  const res = await c.env.DB.prepare(
    `UPDATE community_offers SET state = 'rejected', updated_at = ? WHERE id = ? AND state = 'pending'`
  ).bind(nowIso(), id).run();
  if (!res.meta.changes) throw conflict('That offer changed while you were deciding — reload it');

  // offer_count is what the board shows; leaving it stale advertises offers
  // that are no longer there.
  await c.env.DB.prepare(
    `UPDATE community_requests
        SET offer_count = (SELECT COUNT(*) FROM community_offers
                            WHERE request_id = ? AND state IN ('pending','accepted')),
            updated_at = ?
      WHERE id = ?`
  ).bind(offer.request_id, nowIso(), offer.request_id).run();

  await audit(c.env.DB, admin.id, 'admin.offer_rejected', id, { reason, merchant: offer.merchant_id });
  return c.json({ success: true, state: 'rejected' });
});

// --------------------------------------------------- reviews & reputation

/**
 * Every review, for moderation.
 *
 * Hidden ones are included by default and marked, not filtered away: an admin
 * reviewing a moderation decision needs to see what was hidden as readily as
 * what is live, and a merchant appealing "you hid my review" cannot be
 * answered from a list that no longer contains it.
 */
adminCommunityRoutes.get('/reviews', async (c) => {
  const merchantId = c.req.query('merchant') || '';
  const hidden = c.req.query('hidden') || '';        // '' | '0' | '1'
  const maxRating = int(c.req.query('maxRating'), 'maxRating', { min: 1, max: 5, def: 5 });
  const limit = int(c.req.query('limit'), 'limit', { min: 1, max: 100, def: 50 });

  const { results } = await c.env.DB.prepare(
    `SELECT rv.id, rv.merchant_id, rv.rating, rv.body, rv.hidden, rv.merchant_reply,
            rv.merchant_replied_at, rv.edited_count, rv.order_id, rv.community_order_id,
            rv.created_at, rv.updated_at,
            m.name AS merchant_name, m.rating_avg_x100, m.rating_count,
            u.name AS customer_name, u.email AS customer_email
       FROM merchant_reviews rv
       JOIN community_merchants m ON m.id = rv.merchant_id
       JOIN users u ON u.id = rv.customer_id
      WHERE (? = '' OR rv.merchant_id = ?)
        AND (? = '' OR rv.hidden = CAST(? AS INTEGER))
        AND rv.rating <= ?
      ORDER BY rv.created_at DESC
      LIMIT ?`
  ).bind(merchantId, merchantId, hidden, hidden, maxRating, limit).all();

  return c.json({ success: true, reviews: results });
});

/**
 * Why this merchant has the standing they have.
 *
 * The score and the badge are DERIVED (§41, §42), so this returns the inputs
 * rather than a number to be trusted: the raw events, the rating breakdown by
 * star, and — importantly — the badge the criteria actually earn alongside
 * any admin override. An admin about to pin a badge can see what they are
 * overriding, and an admin clearing an override can see what the merchant
 * will fall back to.
 */
adminCommunityRoutes.get('/merchants/:id/reputation', async (c) => {
  const id = str(c.req.param('id'), 'id', { min: 1, max: 60 });

  const merchant = await c.env.DB.prepare(
    `SELECT id, name, verified, status, status_reason, badge, badge_override,
            rating_avg_x100, rating_count, completed_orders, reputation_score, created_at
       FROM community_merchants WHERE id = ?`
  ).bind(id).first<Record<string, number | string>>();
  if (!merchant) throw notFound('Merchant not found');

  const [events, breakdown, points] = await Promise.all([
    c.env.DB.prepare(
      `SELECT id, kind, points, note, order_id, community_order_id, review_id, created_at
         FROM merchant_reputation_events WHERE merchant_id = ?
        ORDER BY created_at DESC LIMIT 200`
    ).bind(id).all(),
    c.env.DB.prepare(
      `SELECT rating, COUNT(*) AS n FROM merchant_reviews
        WHERE merchant_id = ? AND hidden = 0 GROUP BY rating ORDER BY rating DESC`
    ).bind(id).all<{ rating: number; n: number }>(),
    c.env.DB.prepare(
      'SELECT COALESCE(SUM(points), 0) AS total FROM merchant_reputation_events WHERE merchant_id = ?'
    ).bind(id).first<{ total: number }>(),
  ]);

  const earned = badgeFor({
    completed_orders: Number(merchant.completed_orders ?? 0),
    rating_avg_x100: Number(merchant.rating_avg_x100 ?? 0),
    rating_count: Number(merchant.rating_count ?? 0),
    verified: Number(merchant.verified ?? 0),
  });

  return c.json({
    success: true,
    merchant,
    earned_badge: earned,
    badge_override: String(merchant.badge_override || ''),
    reputation_points: Number(points?.total ?? 0),
    breakdown: breakdown.results,
    events: events.results,
  });
});

/**
 * Correct the record by adding to it.
 *
 * A mistaken reputation event is answered by another event, never by editing
 * or deleting the first (§41). That is why this route only inserts: a
 * merchant can always be shown the full sequence of what happened to their
 * standing, including the correction and who made it.
 */
adminCommunityRoutes.post('/merchants/:id/reputation', async (c) => {
  const admin = c.get('user')!;
  const id = str(c.req.param('id'), 'id', { min: 1, max: 60 });
  const body = await c.req.json().catch(() => ({}));
  const points = int(body.points, 'points', { min: -500, max: 500 });
  const note = str(body.note, 'note', { min: 3, max: 300 });

  const m = await c.env.DB.prepare('SELECT id FROM community_merchants WHERE id = ?').bind(id).first();
  if (!m) throw notFound('Merchant not found');

  await c.env.DB.prepare(
    `INSERT INTO merchant_reputation_events (id, merchant_id, kind, points, note)
     VALUES (?,?,'admin_adjustment',?,?)`
  ).bind(newId('rep'), id, points, note).run();

  await audit(c.env.DB, admin.id, 'admin.merchant_reputation', id, { points, note });
  return c.json({ success: true });
});

// -------------------------------------------------------------- complaints
//
// THE DESK'S OWN DOOR (P1-02, DECISIONS row 261): every complaint route asks
// `requireDisputeHandler` — the owner and full admins by default, an assistant
// only with the owner's live DISPUTES grant — before it reads a row, so a
// refused assistant hears 403 DISPUTES_FORBIDDEN and learns nothing about any
// complaint. Settling the escrow below stays money (`requireFinancialScope`).

/**
 * The address and the element a complaint attachment renders as, beside the
 * raw row. Staff may read every `complaints/` key (worker/routes/uploads.ts),
 * so the key itself stays on the admin payload; `file_url` and `kind` spare
 * the console from re-deriving what the reporter's thread is already told.
 */
function withComplaintFile(m: Record<string, unknown>, viewerId: string): Record<string, unknown> {
  const key = typeof m.file_key === 'string' && m.file_key ? m.file_key : null;
  return {
    ...m,
    file_url: key ? `/files/${key}` : null,
    kind: !key ? 'text' : key.split('/')[2] === 'video' ? 'video' : 'image',
    client_id: ownClientId(m, viewerId),
  };
}

adminCommunityRoutes.get('/complaints', requireDisputeHandler, async (c) => {
  const status = c.req.query('status') || '';
  const limit = int(c.req.query('limit'), 'limit', { min: 1, max: 100, def: 50 });
  const { results } = await c.env.DB.prepare(
    `SELECT ct.*, r.name AS reporter_name, m.name AS merchant_name,
            CASE WHEN ${COMPLAINT_AWAITS_DESK_SQL} THEN 1 ELSE 0 END AS awaiting_reply
       FROM community_complaints ct
       JOIN users r ON r.id = ct.reporter_id
       LEFT JOIN community_merchants m ON m.id = ct.merchant_id
      WHERE (? = '' OR ct.status = ?)
      ORDER BY CASE ct.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END,
               ct.created_at DESC
      LIMIT ?`
  ).bind(status, status, limit).all();
  return c.json({ success: true, complaints: results });
});

adminCommunityRoutes.get('/complaints/:id', requireDisputeHandler, async (c) => {
  const id = str(c.req.param('id'), 'id', { min: 1, max: 60 });
  const complaint = await c.env.DB.prepare(
    `SELECT ct.*, r.name AS reporter_name, r.email AS reporter_email, m.name AS merchant_name
       FROM community_complaints ct
       JOIN users r ON r.id = ct.reporter_id
       LEFT JOIN community_merchants m ON m.id = ct.merchant_id
      WHERE ct.id = ?`
  ).bind(id).first<Record<string, unknown>>();
  if (!complaint) throw notFound('Complaint not found');

  const messages = await c.env.DB.prepare(
    `SELECT cm.*, u.name AS sender_name FROM community_complaint_messages cm
       JOIN users u ON u.id = cm.sender_id
      WHERE cm.complaint_id = ? ORDER BY cm.created_at`
  ).bind(id).all();

  // The whole financial picture for the transaction under dispute, so a
  // decision is made against the record rather than against a summary.
  const escrow = complaint.community_order_id
    ? await escrowForOrder(c.env.DB, String(complaint.community_order_id))
    : null;
  const events = escrow
    ? await c.env.DB.prepare(
        'SELECT * FROM community_escrow_events WHERE escrow_id = ? ORDER BY created_at'
      ).bind(escrow.id).all()
    : { results: [] };

  return c.json({
    success: true,
    complaint,
    messages: messages.results.map((m) => withComplaintFile(m, c.get('user')!.id)),
    escrow,
    escrow_events: events.results,
  });
});

adminCommunityRoutes.post('/complaints/:id/status', requireDisputeHandler, async (c) => {
  const admin = c.get('user')!;
  const id = str(c.req.param('id'), 'id', { min: 1, max: 60 });
  const body = await c.req.json().catch(() => ({}));
  const status = oneOf(body.status, 'status', [
    'submitted', 'under_review', 'waiting_customer', 'waiting_merchant', 'resolved', 'rejected', 'closed',
  ] as const);
  const resolution = str(body.resolution, 'resolution', { min: 0, max: 2000, required: false });

  const res = await c.env.DB.prepare(
    `UPDATE community_complaints
        SET status = ?, resolution = ?, assigned_admin_id = ?,
            resolved_at = CASE WHEN ? IN ('resolved','rejected','closed') THEN ? ELSE resolved_at END,
            updated_at = ?
      WHERE id = ?`
  ).bind(status, resolution, admin.id, status, nowIso(), nowIso(), id).run();
  if (!res.meta.changes) throw notFound('Complaint not found');

  await audit(c.env.DB, admin.id, 'admin.complaint_status', id, { status });
  return c.json({ success: true, status });
});

/**
 * ANSWER THE PERSON. «الشكاوى» — the owner's own word for what was missing.
 *
 * WHAT WAS BROKEN. `GET /complaints/:id` has selected the thread from
 * `community_complaint_messages` since migration 0031, and the admin panel
 * could set a STATUS on a complaint — but there was no INSERT anywhere in the
 * repository, in any route, for that table. An admin could read a customer's
 * complaint, move it to «waiting_customer», and the customer would be waiting
 * on a reply the product had no way to send. A status is not an answer.
 *
 * `internal` IS THE HALF THAT MAKES THIS SAFE. The column has been on the
 * table since 0031 with the comment "admin-only note, never shown to parties",
 * and a dispute desk that cannot write a note to itself writes the note in the
 * reply instead — to the person it is about. Both kinds go in the same ordered
 * thread so the sequence of the case is one list, and the flag is what decides
 * who may read a row. It is explicit on every write: a note that becomes a
 * reply by omission is the failure mode worth designing against, so an absent
 * or unparseable `internal` means a PUBLIC reply, which is the thing the admin
 * meant to type, and a note has to say so.
 *
 * IT DOES NOT MOVE THE STATUS. Replying and deciding are two acts by two
 * different rules — `/status` writes `resolved_at` and the resolution text —
 * and fusing them would make every typed sentence a state transition. The
 * panel calls both when it means both.
 *
 * THE COMPLAINT MUST EXIST, checked before the insert rather than left to the
 * foreign key: a 404 naming the complaint is an answer an admin can act on,
 * and a raw FK violation is a 500.
 */
adminCommunityRoutes.post('/complaints/:id/messages', requireDisputeHandler, async (c) => {
  const admin = c.get('user')!;
  const id = str(c.req.param('id'), 'id', { min: 1, max: 60 });
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  /**
   * A PHOTOGRAPH IS AN ANSWER TOO. `file_key` has been on this table since
   * migration 0031 and nothing ever wrote it, so the desk could not send back
   * the picture of the replacement part or the courier's receipt — the thing
   * that settles most disputes faster than a paragraph. The key must be THIS
   * complaint's (`complaints/<id>/…`, filed there by the upload route after
   * it checked the complaint exists) and actually stored; with a file the text
   * becomes optional, without one it is required as before.
   */
  const rawKey = body.fileKey;
  const hasFile = rawKey !== undefined && rawKey !== null && rawKey !== '';
  const text = str(body.body, 'body', { min: hasFile ? 0 : 1, max: 4000, required: !hasFile });
  const internal = body.internal === true;

  const complaint = await c.env.DB.prepare('SELECT id, status, reporter_id FROM community_complaints WHERE id = ?')
    .bind(id)
    .first<{ id: string; status: string; reporter_id: string | null }>();
  if (!complaint) throw notFound('Complaint not found');

  let fileKey: string | null = null;
  if (hasFile) {
    if (!isSafeMediaKey(rawKey) || !rawKey.startsWith(`complaints/${id}/`)) {
      throw badRequest('That file does not belong to this complaint');
    }
    const folder = rawKey.split('/')[2] ?? '';
    if (folder !== 'attachments' && folder !== 'video') throw badRequest('Invalid file reference');
    if (!(await headMediaObject(c.env, 'private', rawKey))) {
      throw badRequest('That attachment was not uploaded — attach it again', 'ATTACHMENT_NOT_FOUND');
    }
    fileKey = rawKey;
  }

  const messageId = newId('cmsg');
  const clientId = clientIdFrom(body.client_id);
  const repeat = await onceByClientId(
    clientId,
    (withId) =>
      c.env.DB.batch([
        c.env.DB.prepare(
          `INSERT INTO community_complaint_messages (id, complaint_id, sender_id, sender_role, body, file_key, internal${withId ? ', client_id' : ''})
           VALUES (?,?,?,'admin',?,?,?${withId ? ',?' : ''})`
        ).bind(messageId, id, admin.id, text, fileKey, internal ? 1 : 0, ...(withId ? [clientId] : [])),
        // The complaint itself moved in the sense that matters to a queue sorted by
        // activity: somebody worked it. `status` is deliberately untouched.
        c.env.DB.prepare('UPDATE community_complaints SET updated_at = ? WHERE id = ?').bind(nowIso(), id),
      ]),
    () =>
      c.env.DB.prepare(
        `SELECT cm.*, u.name AS sender_name FROM community_complaint_messages cm
           JOIN users u ON u.id = cm.sender_id
          WHERE cm.complaint_id = ? AND cm.sender_id = ? AND cm.client_id = ?`
      )
        .bind(id, admin.id, clientId)
        .first<Record<string, unknown>>()
  );
  // A repeated send is answered and nothing else: no event, no notice to the reporter, no audit row.
  if (repeat) return c.json({ success: true, message: withComplaintFile(repeat, admin.id), replayed: true });

  // An internal note is the desk's alone: the person it is about does not even hear that the thread moved.
  await afterResponse(c, 'complaint event', () => publishTicket(c.env, 'complaint', id, internal ? null : complaint.reporter_id));
  await audit(c.env.DB, admin.id, 'admin.complaint_message', id, { internal, length: text.length, file: !!fileKey });

  /**
   * AND THE PERSON IS TOLD — WHICH IS THE HALF THAT MAKES THIS A REPLY.
   *
   * Nothing in `src/` reads `community_complaint_messages` on the customer
   * side; the only customer touch on a complaint is the POST that files one
   * (worker/routes/marketplace.ts). So a row in this table, on its own, is a
   * sentence typed into a room with no door — an admin believing they have
   * answered while the reporter is still waiting. `notifyComplaintReply`
   * writes the answer into `user_notifications`, which the reporter reads
   * behind their own login, and sends a short "an answer arrived" line to
   * whatever outbound channel can reach them.
   *
   * ONLY FOR A PUBLIC REPLY. An internal note exists so this desk can write to
   * ITSELF; mailing it to the person it is about is the worst thing this
   * feature could do, so the guard is here as well as in the function's own
   * contract.
   *
   * `waitUntil` through the guarded accessor, and the function cannot throw:
   * the reply is recorded whether or not anything can be delivered.
   * `c.executionCtx` throws in Hono when there is no context, which is every
   * test in this suite, so it is reached inside the try.
   */
  if (!internal) {
    try {
      c.executionCtx.waitUntil(notifyComplaintReply(c.env, id, messageId, text));
    } catch {
      void notifyComplaintReply(c.env, id, messageId, text);
    }
  }

  const message = await c.env.DB.prepare(
    `SELECT cm.*, u.name AS sender_name FROM community_complaint_messages cm
       JOIN users u ON u.id = cm.sender_id
      WHERE cm.id = ?`
  )
    .bind(messageId)
    .first<Record<string, unknown>>();

  return c.json({ success: true, message: message ? withComplaintFile(message, admin.id) : message });
});

// ------------------------------------------------------------- settlement

/**
 * Decide a disputed escrow.
 *
 * The four outcomes the mandate names (§45): pay the merchant in full, refund
 * the customer in full, or split it either way. All four go through the same
 * append-only escrow operations, so the decision, its amount, its reason and
 * the admin who made it are all on the record.
 *
 * The idempotency key is derived from the escrow and the decision, so a
 * double-submitted resolution settles once.
 */
adminCommunityRoutes.post('/escrows/:id/resolve', requireFinancialScope, async (c) => {
  const admin = c.get('user')!;
  const escrowId = str(c.req.param('id'), 'id', { min: 1, max: 60 });
  const body = await c.req.json().catch(() => ({}));
  const decision = oneOf(body.decision, 'decision', ['release', 'refund', 'partial_refund'] as const);
  const reason = str(body.reason, 'reason', { min: 3, max: 1000 });

  const esc = await getEscrow(c.env.DB, escrowId);
  if (!esc) throw notFound('Escrow not found');
  const order = await c.env.DB.prepare('SELECT request_id, state FROM community_orders WHERE id = ?')
    .bind(esc.community_order_id)
    .first<{ request_id: string; state: string }>();

  const key = `admin:${decision}:${escrowId}`;
  /**
   * ONLY A DISPUTE IS DECIDED HERE — unless this exact decision is already on
   * the record, in which case it is replayed (below) rather than refused. Any
   * `held` escrow used to be settleable, so an admin could pay a merchant for
   * work the customer never confirmed and nobody disputed (audit 03 §10 C).
   * An escrow a dispute left `held` while its order reads `disputed` (the old
   * dispute route flipped the two separately) still counts as disputed.
   */
  const recorded = await c.env.DB.prepare('SELECT 1 AS x FROM community_escrow_events WHERE idempotency_key = ?')
    .bind(key)
    .first();
  if (!recorded) {
    const disputed = esc.state === 'disputed' || (esc.state === 'held' && order?.state === 'disputed');
    if (!disputed) {
      throw conflict(
        esc.state === 'held'
          ? 'This escrow is not in dispute — it settles by the customer\'s confirmation'
          : 'This escrow is already settled',
        esc.state === 'held' ? 'ESCROW_NOT_DISPUTED' : 'ESCROW_SETTLED'
      );
    }
  }

  let result;
  if (decision === 'release') {
    result = await releaseEscrow(c.env.DB, {
      escrowId, actorId: admin.id, actorRole: 'admin', reason, idempotencyKey: key,
    });
  } else {
    const amount = decision === 'partial_refund'
      ? int(body.amount_iqd, 'amount_iqd', { min: 1, max: esc.gross_iqd - 1 })
      : undefined;
    result = await refundEscrow(c.env.DB, {
      escrowId, actorId: admin.id, actorRole: 'admin', reason, amountIqd: amount, idempotencyKey: key,
    });
  }
  if (!result.ok) {
    const why = (result as { reason: string }).reason;
    throw new HttpError(409, `Could not settle (${why})`, 'ESCROW_SETTLE_FAILED', { reason: why });
  }
  const replayed = (result as { replayed: boolean }).replayed;

  /**
   * THE DECISION'S CONSEQUENCES, EACH ONE ONCE (audit 04 B3, audit 03 §10 C).
   *
   * A replayed decision used to write another −20 reputation event and
   * rewrite the order, and the request stayed `disputed` for ever. Every
   * statement here is conditional, so running it again — a double submit, a
   * replay after a crash between the money and this batch — changes nothing
   * that already happened and finishes anything that did not:
   *   - the order leaves an ACTIVE state only (never rewrites a settled one);
   *   - the request leaves `disputed`: `completed` when the merchant was paid
   *     (in full or in part), `cancelled` on a full refund;
   *   - ONE dispute outcome per order on the merchant's reputation;
   *   - the complaint is resolved with the decision as its resolution;
   *   - the request's preview links stop working.
   */
  const ts = nowIso();
  /**
   * A PARTIAL REFUND IS A COMPLETED JOB (review F9). It used to leave the
   * order `refunded`, which every «finished work» figure excludes — the
   * merchant's analytics showed 0 for a job they were paid part of, and
   * `isEngagedMerchant` took their file away as if the job had been undone.
   * The order is now `completed`; the escrow's own `partially_refunded` state
   * is the flag that says part went back (no new column), and the analytics
   * count the part the merchant kept (CUSTOM_ORDER_KEPT_RECEIVABLE_SQL).
   */
  const orderState = decision === 'refund' ? 'refunded' : 'completed';
  const requestState = decision === 'refund' ? 'cancelled' : 'completed';
  const outcome = decision === 'release' ? 'dispute_won' : 'dispute_lost';
  await c.env.DB.batch([
    c.env.DB.prepare(
      `UPDATE community_orders
          SET state = ?1, completed_at = CASE WHEN ?1 = 'completed' THEN ?2 ELSE completed_at END, updated_at = ?2
        WHERE id = ?3 AND state IN ('funded','in_progress','merchant_marked_delivered','disputed')`
    ).bind(orderState, ts, esc.community_order_id),
    c.env.DB.prepare(
      `UPDATE community_requests SET state = ?1, status = 'closed', updated_at = ?2
        WHERE id = ?3 AND state IN ('offer_selected','in_progress','delivered','disputed')`
    ).bind(requestState, ts, order?.request_id ?? ''),
    c.env.DB.prepare(
      `INSERT INTO merchant_reputation_events (id, merchant_id, kind, points, community_order_id, note)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6
        WHERE NOT EXISTS (SELECT 1 FROM merchant_reputation_events
                           WHERE community_order_id = ?5 AND kind IN ('dispute_won','dispute_lost'))`
    ).bind(newId('rep'), esc.merchant_id, outcome, outcome === 'dispute_lost' ? -20 : 0, esc.community_order_id, reason.slice(0, 200)),
    c.env.DB.prepare(
      `UPDATE community_complaints
          SET status = 'resolved', resolution = ?1, resolved_at = ?2, updated_at = ?2,
              assigned_admin_id = COALESCE(assigned_admin_id, ?3)
        WHERE community_order_id = ?4 AND status NOT IN ('resolved','rejected','closed')`
    ).bind(`${decision}: ${reason}`.slice(0, 2000), ts, admin.id, esc.community_order_id),
    revokeViewerTokensStatement(c.env.DB, order?.request_id ?? '', ts),
  ]);

  // The conversation the deal came from records the decision (D8).
  await announceCustomOrder(c.env, esc.community_order_id, orderState, admin.id);
  const settled = await getEscrow(c.env.DB, escrowId);
  if (!replayed) {
    await audit(c.env.DB, admin.id, 'admin.escrow_resolved', escrowId, {
      decision,
      reason,
      amount: decision === 'partial_refund' ? Number(body.amount_iqd) : esc.gross_iqd,
      refunded_iqd: settled?.refunded_iqd ?? 0,
    });
  }
  // Both parties are told, and the merchant hears when money reached their
  // balance (review F4). Keyed on the order and the decision: a replay is silent.
  await notifyEscrowResolved(c.env, {
    orderId: esc.community_order_id,
    escrowId,
    decision,
    refundedIqd: Number(settled?.refunded_iqd ?? 0),
  });
  return c.json({ success: true, decision, replayed });
});

/**
 * A merchant's full financial picture, for an admin answering a question —
 * the same ledger figures the merchant's own finance page shows
 * (worker/lib/merchantLedger.ts), the newest lines, their payouts and escrows.
 */
adminCommunityRoutes.get('/merchants/:id/finance', requireFinancialScope, async (c) => {
  const id = str(c.req.param('id'), 'id', { min: 1, max: 60 });
  const [balance, buckets, summary, page, payouts, escrows] = await Promise.all([
    merchantBalance(c.env.DB, id),
    merchantBuckets(c.env.DB, id),
    financeSummary(c.env.DB, id),
    ledgerPage(c.env.DB, id, { limit: 100 }),
    payoutsPage(c.env.DB, id, { limit: 20 }),
    c.env.DB.prepare(`SELECT * FROM community_escrows WHERE merchant_id = ? ORDER BY created_at DESC LIMIT 100`).bind(id).all(),
  ]);
  return c.json({
    success: true,
    balance,
    buckets,
    summary,
    ledger: page.entries,
    payouts: payouts.payouts,
    escrows: escrows.results,
  });
});

// --------------------------------------------------------- reconciliation

/**
 * STORE-ORDER MONEY THE OLD CODE LEFT WRONG (review F4) — READ-ONLY.
 *
 * Two shapes no route can reach any more: an order refunded and then
 * re-opened (the merchant still stands to be paid for goods the customer has
 * the price of), and a cancelled, paid order the merchant's old cancel never
 * refunded (the customer is out of pocket). Listed here for the owner or a
 * financial admin; nothing is changed by looking. Each row is put right by one
 * of the two decisions below — never by a migration.
 */
adminCommunityRoutes.get('/reconciliation/store-orders', requireFinancialScope, async (c) => {
  return c.json({ success: true, ...(await storeOrderMoneyDrift(c.env.DB)) });
});

/** The refusals the two decisions below share, as stable codes. */
function reconcileRefusal(res: { reason: 'NOT_FOUND' | 'NOT_APPLICABLE'; detail: string }): HttpError {
  if (res.reason === 'NOT_FOUND') return notFound('Order not found');
  return new HttpError(
    409,
    'This order is not in the state this reconciliation fixes — reload the list',
    'RECONCILE_NOT_APPLICABLE',
    { detail: res.detail }
  );
}

/**
 * B · Refund a cancelled, paid store order that was never refunded — the
 * cancel operation's own refund statements, once (worker/lib/storeOrderOps.ts
 * `reconcileRefundUnrefunded`). A reason is required; the decision is an audit
 * row in the same batch as the money.
 */
adminCommunityRoutes.post('/reconciliation/store-orders/:id/refund', requireFinancialScope, async (c) => {
  const admin = c.get('user')!;
  const id = str(c.req.param('id'), 'id', { min: 1, max: 60 });
  const body = await c.req.json().catch(() => ({}));
  const reason = str(body.reason, 'reason', { min: 3, max: 500 });
  const res = await reconcileRefundUnrefunded(c.env, { orderId: id, adminId: admin.id, reason });
  if (!res.ok) throw reconcileRefusal(res);
  return c.json({ success: true, order_id: res.orderId, replayed: res.replayed });
});

/**
 * A · Take back the merchant's credit on an order whose customer was already
 * refunded before it was re-opened (`reconcileReverseCredit`). The order
 * itself is left as it is.
 */
adminCommunityRoutes.post('/reconciliation/store-orders/:id/reverse-credit', requireFinancialScope, async (c) => {
  const admin = c.get('user')!;
  const id = str(c.req.param('id'), 'id', { min: 1, max: 60 });
  const body = await c.req.json().catch(() => ({}));
  const reason = str(body.reason, 'reason', { min: 3, max: 500 });
  const res = await reconcileReverseCredit(c.env, { orderId: id, adminId: admin.id, reason });
  if (!res.ok) throw reconcileRefusal(res);
  return c.json({ success: true, order_id: res.orderId, replayed: res.replayed });
});

/**
 * RECORD A TRANSFER THE ADMIN ALREADY MADE (the wave-1 «تسجيل تحويل» sheet).
 *
 * Now a payout on the merchant's behalf through the SAME statements as the
 * queue below (worker/lib/merchantLedger.ts `recordAdminPayout`): requested,
 * approved and paid in one batch, reserved only if «available» covers it, the
 * note as its reference, audited once. The wave-1 guarantees stand: a payout
 * lowers «available» and can never exceed it (audit 02 B3, 04 B1); only this
 * key, for this merchant and this amount, is a replay, the same key for
 * anything else is 409, and any other failure is a failure (B14).
 */
adminCommunityRoutes.post('/merchants/:id/payout', requireFinancialScope, async (c) => {
  const admin = c.get('user')!;
  const id = str(c.req.param('id'), 'id', { min: 1, max: 60 });
  const body = await c.req.json().catch(() => ({}));
  const amount = int(body.amount_iqd, 'amount_iqd', { min: 1, max: 1_000_000_000 });
  const note = str(body.note, 'note', { min: 0, max: 300, required: false });
  const idempotencyKey = str(body.idempotencyKey, 'idempotencyKey', { min: 8, max: 80 });

  const merchant = await c.env.DB.prepare('SELECT id FROM community_merchants WHERE id = ?').bind(id).first<{ id: string }>();
  if (!merchant) throw notFound('Merchant not found');

  const res = await recordAdminPayout(c.env.DB, { merchantId: id, amountIqd: amount, reference: note, adminId: admin.id, key: idempotencyKey });
  if (!res.ok) {
    if (res.reason === 'IDEMPOTENCY_KEY_REUSED') {
      throw conflict('This payout key was already used for a different payout. Start again.', 'IDEMPOTENCY_KEY_REUSED');
    }
    throw badRequest('That is more than the merchant has available', 'INSUFFICIENT_BALANCE', {
      available_iqd: res.availableIqd ?? (await merchantBalance(c.env.DB, id)).available_iqd,
    });
  }
  // A payout the admin recorded directly is paid on the spot (W2-E; once per payout).
  await notifyPayoutPaidById(c.env, res.payout.id);
  return c.json({ success: true, replayed: res.replayed, payout: payoutPublic(res.payout), balance: await merchantBalance(c.env.DB, id) });
});

// ----------------------------------------------------------- payout queue

/** A payout decision's refusals, as stable codes. */
function payoutRefusal(res: Extract<PayoutResult, { ok: false }>): HttpError {
  if (res.reason === 'NOT_FOUND') return notFound('Payout request not found');
  if (res.reason === 'MERCHANT_IN_DEBT') {
    // A claw-back left the merchant owing the platform: nothing leaves until it is covered (review W2-5 p4).
    return new HttpError(409, 'The merchant owes the platform — this payout cannot be approved or paid until the debt is covered', 'MERCHANT_IN_DEBT', {
      debt_iqd: res.debtIqd ?? 0,
      state: res.state ?? null,
    });
  }
  return new HttpError(409, 'This request is not in a state that allows that — reload the queue', 'PAYOUT_STATE_CONFLICT', {
    state: res.state ?? null,
  });
}

/**
 * THE PAYOUT QUEUE — merchants' requests, oldest open first, each with its
 * channel, account and the merchant's buckets (worker/lib/merchantLedger.ts
 * `adminPayoutQueue`). `?state=open` (requested + approved, the default),
 * or one state; keyset-paged by `?cursor=`.
 */
adminCommunityRoutes.get('/payouts', requireFinancialScope, async (c) => {
  const raw = c.req.query('state') || 'open';
  const state = oneOf(raw, 'state', ['open', 'requested', 'approved', 'paid', 'failed', 'cancelled'] as const);
  const limit = int(c.req.query('limit'), 'limit', { min: 1, max: 100, def: 50 });
  return c.json({ success: true, ...(await adminPayoutQueue(c.env.DB, { state, cursor: c.req.query('cursor'), limit })) });
});

/** requested → approved: accepted for transfer. The money stays reserved. */
adminCommunityRoutes.post('/payouts/:id/approve', requireFinancialScope, async (c) => {
  const admin = c.get('user')!;
  const id = str(c.req.param('id'), 'id', { min: 1, max: 60 });
  const res = await approvePayout(c.env.DB, { payoutId: id, actorId: admin.id });
  if (!res.ok) throw payoutRefusal(res);
  return c.json({ success: true, replayed: res.replayed, payout: payoutPublic(res.payout) });
});

/** approved → paid, with the transfer's reference: reserved → paid. */
adminCommunityRoutes.post('/payouts/:id/paid', requireFinancialScope, async (c) => {
  const admin = c.get('user')!;
  const id = str(c.req.param('id'), 'id', { min: 1, max: 60 });
  const body = await c.req.json().catch(() => ({} as Record<string, unknown>));
  const reference = typeof body.reference === 'string' ? body.reference.trim() : '';
  if (reference.length < 3 || reference.length > 120) {
    throw badRequest('Write the transfer reference', 'PAYOUT_REFERENCE_REQUIRED');
  }
  const res = await markPayoutPaid(c.env.DB, { payoutId: id, actorId: admin.id, reference });
  if (!res.ok) throw payoutRefusal(res);
  // «حوّلت Levonis إليك» — the merchant hears their payout was paid (W2-E; once per payout).
  await notifyPayoutPaidById(c.env, res.payout.id);
  return c.json({ success: true, replayed: res.replayed, payout: payoutPublic(res.payout) });
});

/** requested | approved → failed, with the reason: reserved → available. */
adminCommunityRoutes.post('/payouts/:id/fail', requireFinancialScope, async (c) => {
  const admin = c.get('user')!;
  const id = str(c.req.param('id'), 'id', { min: 1, max: 60 });
  const body = await c.req.json().catch(() => ({} as Record<string, unknown>));
  const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
  if (reason.length < 3 || reason.length > 300) throw badRequest('Say why the payout failed', 'REASON_REQUIRED');
  const res = await failPayout(c.env.DB, { payoutId: id, actorId: admin.id, reason });
  if (!res.ok) throw payoutRefusal(res);
  // The merchant is told, with the admin's reason in-app (review F11; once per payout).
  await notifyPayoutFailed(c.env, { merchantId: res.payout.merchant_id, payoutId: id, amountIqd: res.payout.amount_iqd, reason });
  return c.json({ success: true, replayed: res.replayed, payout: payoutPublic(res.payout) });
});

/**
 * A MANUAL ADJUSTMENT of a merchant's «available» — a reason required, a line
 * of its own and an audit row in the same batch; never below zero.
 */
adminCommunityRoutes.post('/merchants/:id/adjustment', requireFinancialScope, async (c) => {
  const admin = c.get('user')!;
  const id = str(c.req.param('id'), 'id', { min: 1, max: 60 });
  const body = await c.req.json().catch(() => ({} as Record<string, unknown>));
  const amount = Number(body.amount_iqd);
  if (!(Number.isSafeInteger(amount) && amount !== 0 && Math.abs(amount) <= 1_000_000_000)) {
    throw badRequest('Enter a whole number of dinars, not zero', 'INVALID_AMOUNT');
  }
  const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
  if (reason.length < 3 || reason.length > 300) throw badRequest('A reason is required', 'REASON_REQUIRED');
  const key = typeof body.idempotencyKey === 'string' ? body.idempotencyKey : '';
  if (!/^[\w:.-]{8,80}$/.test(key)) throw badRequest('Missing request key', 'INVALID_IDEMPOTENCY_KEY');
  const merchant = await c.env.DB.prepare('SELECT id FROM community_merchants WHERE id = ?').bind(id).first<{ id: string }>();
  if (!merchant) throw notFound('Merchant not found');
  const res = await adjustMerchantBalance(c.env.DB, { merchantId: id, amountIqd: amount, reason, adminId: admin.id, key });
  if (!res.ok) {
    if (res.reason === 'IDEMPOTENCY_KEY_REUSED') throw conflict('This key was already used for a different adjustment', 'IDEMPOTENCY_KEY_REUSED');
    if (res.reason === 'INSUFFICIENT_BALANCE') {
      throw badRequest('That would take the merchant below zero', 'INSUFFICIENT_BALANCE', { available_iqd: res.availableIqd ?? 0 });
    }
    throw badRequest('Enter a whole number of dinars, not zero', 'INVALID_AMOUNT');
  }
  return c.json({ success: true, replayed: res.replayed, balance: await merchantBalance(c.env.DB, id) });
});

/**
 * THE LEDGER BACKFILL, RE-PROVED ON THE LIVE DATA (migration 0121): per
 * merchant, the wave-1 balance of the old table beside the lines carried from
 * it. `mismatches` is empty when the switch-over was exact. Read-only.
 */
adminCommunityRoutes.get('/ledger/parity', requireFinancialScope, async (c) => {
  return c.json({ success: true, ...(await legacyParity(c.env.DB)) });
});

// ------------------------------------------------------------ content reports

/**
 * THE CONTENT REPORTS QUEUE — `community_reports` (0154) with the row a report
 * REALLY names (0160 `community_report_targets`; docs/COMMUNITY_ECOSYSTEM.md
 * §9.5). A report of a request comment is filed under target_type 'comment'
 * and one of an order update under 'request' (the 0154 CHECK is kept), and
 * the side table says which row is meant; this listing resolves it, so the
 * desk reads the comment or the update itself — its request or order, its
 * kind, its state and the first 200 characters — instead of an id that opens
 * nothing. A report without a side row is what it always was: its own
 * target_type and target_id. `?state=open|reviewed|actioned|dismissed|all`
 * (open by default). Read-only; the decision routes arrive with moderation V2.
 */
adminCommunityRoutes.get('/reports', async (c) => {
  const stateRaw = (c.req.query('state') || 'open').trim();
  const state = ['open', 'reviewed', 'actioned', 'dismissed'].includes(stateRaw) ? stateRaw : '';
  const limit = int(c.req.query('limit'), 'limit', { min: 1, max: 100, def: 50 });
  const { results } = await c.env.DB.prepare(
    `SELECT rp.id, rp.reporter_id, rp.target_type, rp.target_id, rp.reason, rp.details, rp.state,
            rp.reviewed_by, rp.reviewed_at, rp.resolution, rp.created_at,
            u.name AS reporter_name,
            t.kind AS real_kind, t.target_id AS real_target_id,
            CASE t.kind
              WHEN 'request_comment' THEN (
                SELECT json_object('request_id', rc.request_id, 'comment_kind', rc.kind, 'state', rc.state,
                                   'author_id', rc.author_id, 'body', substr(rc.body, 1, 200), 'created_at', rc.created_at)
                  FROM community_request_comments rc WHERE rc.id = t.target_id)
              WHEN 'order_update' THEN (
                SELECT json_object('order_id', ou.community_order_id, 'update_kind', ou.kind, 'actor_id', ou.actor_id,
                                   'body', substr(ou.body, 1, 200), 'has_file', ou.file_key IS NOT NULL, 'created_at', ou.created_at)
                  FROM community_order_updates ou WHERE ou.id = t.target_id)
            END AS real_target
       FROM community_reports rp
       JOIN users u ON u.id = rp.reporter_id
       LEFT JOIN community_report_targets t ON t.report_id = rp.id
      WHERE (?1 = '' OR rp.state = ?1)
      ORDER BY rp.created_at DESC
      LIMIT ?2`
  )
    .bind(state, limit)
    .all<Record<string, unknown>>();
  const reports = (results ?? []).map(({ real_kind, real_target_id, real_target, ...r }) => ({
    ...r,
    /** The thing to open: the side table's row when there is one, else the report's own target. */
    target: real_kind
      ? { ...(safeParse<Record<string, unknown>>(real_target, {}) ?? {}), kind: String(real_kind), id: String(real_target_id ?? '') }
      : { kind: String(r.target_type), id: String(r.target_id) },
  }));
  c.header('Cache-Control', 'private, no-store');
  return c.json({ success: true, reports });
});
