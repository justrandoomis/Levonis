/**
 * THE CUSTOM-REQUEST LIFECYCLE, WHERE MORE THAN ONE ROUTE NEEDS THE SAME RULE.
 *
 * worker/routes/marketplace.ts, worker/routes/printRequests.ts,
 * worker/routes/adminCommunity.ts and the scheduled sweeps below all move the
 * same three rows — a request, its offers, its order — and each of them used
 * to carry its own copy of "what else has to change when this does". The
 * copies drifted, and wave 1's audit (docs/merchant-platform/audit/03 §10)
 * found the drift: an offer count nobody decremented, viewer links that
 * outlived the request, a completion counted twice, a request left
 * `disputed` after its dispute was decided. The statements that keep those
 * rows consistent now live here, ONCE, and every caller appends them to its
 * own batch so they commit with the change that needs them or not at all.
 *
 * NOTHING HERE READS A CLIENT FIGURE, and every statement is conditional on
 * the state it expects: replaying any of them is a no-op, which is what makes
 * a retried request, an overlapping cron run and a double tap all safe.
 */

import type { Env, SessionUser } from './types';
import { newId } from './crypto';
import { communityMayEnter, readCommunityGate } from './communityGate';
import { storeForUser } from './merchantAuth';
import { merchantApproved } from './merchantApproval';
import { benefits, getTierStatus } from './entitlements';
import { escrowForOrder, releaseEscrow, releaseEscrowReservation } from './escrowOps';
import { merchantSuspendedSql } from './merchantLedger';
import { notifyStatement } from './notifications';
import { merchantNotificationStatement, offerAcceptedNotice } from './merchantNotify';
import { merchantHref } from '@levonis/contracts/merchantRoutes';
import { audit } from './audit';
import { isSchemaMissing } from './membershipBenefits';
import { announceCustomOrder } from './chatCards';

const nowIso = () => new Date().toISOString();

/** Request states a merchant may still bid on. */
export const BOARD_STATES = ['open', 'receiving_offers'] as const;

/** Request states the CUSTOMER may cancel from — nothing is committed yet. */
export const CUSTOMER_CANCELLABLE_STATES = ['draft', 'open', 'receiving_offers'] as const;

// ------------------------------------------------------------------- reads

/** The columns every access decision needs. */
export interface RequestForAccess {
  id: string;
  customer_id: string;
  state: string;
  visibility: string;
  expires_at: string | null;
}

/** An ISO instant that has already passed. Empty and unparseable are "never". */
export function isPast(at: string | null | undefined, now: string = nowIso()): boolean {
  return typeof at === 'string' && /^\d{4}-\d{2}-\d{2}/.test(at) && at <= now;
}

/**
 * ON THE PUBLIC BOARD RIGHT NOW: public, taking offers, and not past its
 * expiry. The board query, the request page, the print facts, the file route
 * and the viewer all ask this ONE question — audit 03 §10 I found the board
 * hiding expired requests while every other door still served them.
 */
export function onPublicBoard(r: RequestForAccess, now: string = nowIso()): boolean {
  return (
    r.visibility === 'public' &&
    (BOARD_STATES as readonly string[]).includes(r.state) &&
    !isPast(r.expires_at, now)
  );
}

/**
 * MAY THIS WORKSHOP KNOW WHAT THE REQUEST IS? (security round 2026-12-02) — as SQL over a request
 * alias `r`, with the merchant id bound at `?<merchantParam>` and now at `?<nowParam>`. The request is on
 * the public board (onPublicBoard, in SQL), or it is a direct request sent to this workshop, or the
 * workshop has made an offer on it. A matcher verdict or an eligibility check about any other request
 * says yes/no and why — never its title, state, revision or parts.
 */
export function merchantMaySeeRequestSql(merchantParam: number, nowParam: number): string {
  return `(r.state <> 'draft' AND (
      (r.visibility = 'public' AND r.state IN (${BOARD_STATES.map((s) => `'${s}'`).join(',')})
        AND (r.expires_at IS NULL OR r.expires_at = '' OR r.expires_at > ?${nowParam}))
      OR (r.visibility = 'direct' AND r.target_merchant_id = ?${merchantParam})
      OR EXISTS (SELECT 1 FROM community_offers o WHERE o.request_id = r.id AND o.merchant_id = ?${merchantParam})))`;
}

/**
 * Is this user the merchant whose offer on this request was accepted — AND is
 * the job it became still live or completed (review F3)? A customer who
 * cancels, or an order refunded in full, takes the original file back: the
 * merchant is no longer doing the job, so they no longer hold its design. A
 * COMPLETED job keeps the access (docs/DECISIONS.md: the merchant may need
 * the file for a warranty remake or a question after delivery).
 */
export async function isEngagedMerchant(db: D1Database, requestId: string, userId: string): Promise<boolean> {
  const row = await db
    .prepare(
      `SELECT 1 AS x FROM community_offers o
         JOIN community_merchants m ON m.id = o.merchant_id
        WHERE o.request_id = ? AND m.user_id = ? AND o.state = 'accepted'
          AND (EXISTS (SELECT 1 FROM community_orders co
                        WHERE co.offer_id = o.id AND co.state NOT IN ('cancelled','refunded'))
               -- An accepted offer from before orders existed has no order row
               -- to ask: it keeps the access it always had.
               OR NOT EXISTS (SELECT 1 FROM community_orders co WHERE co.offer_id = o.id))`
    )
    .bind(requestId, userId)
    .first();
  return !!row;
}

/**
 * MAY THIS ACCOUNT QUOTE ON THE BOARD RIGHT NOW? The same bar the offer route
 * sets (`requireSellingPrivileges` + the `communityOffers` benefit), asked as a
 * question rather than thrown: a store that is not suspended or paused, a
 * merchant who is not suspended, and a plan that includes community offers.
 * It is what "merchants the file policy allows" means for the 3D preview — a
 * preview exists so a merchant can decide what to offer, so an account that
 * cannot offer has no reason to mint one.
 */
export async function mayQuoteOnBoard(db: D1Database, userId: string): Promise<boolean> {
  const ctx = await storeForUser(db, userId);
  if (!ctx) return false;
  return merchantTakesNewWork(db, {
    merchantStatus: ctx.merchant.status,
    storeStatus: ctx.store.status,
    merchantApproved: merchantApproved(ctx.merchant),
    ownerUserId: userId,
  });
}

/**
 * MAY THIS MERCHANT TAKE ON NEW WORK — the ONE allow-list behind making an
 * offer (`requireOfferPrivileges` + the `communityOffers` benefit), minting a
 * preview link on the board (`mayQuoteOnBoard`) and a customer ACCEPTING a
 * standing offer (worker/routes/marketplace.ts). Review S2: acceptance asked
 * only "not suspended", so an offer from a PAUSED store or an owner whose plan
 * had lapsed was accepted and its escrow funded while the same merchant was
 * refused a new offer; and a RESTRICTED merchant, refused every offer, could
 * still mint a viewer link.
 *
 * An allow-list, like the buy path: the merchant exactly `active`, the store
 * exactly `active` (a missing store is not one), the merchant APPROVED by a
 * reviewer (Community V3 push 1.4, E6 — a REQUIRED field, so no caller can
 * forget to ask it), and the owner's plan carries both the store and the
 * community-offers benefit.
 */
export async function merchantTakesNewWork(
  db: D1Database,
  p: { merchantStatus: unknown; storeStatus: unknown; merchantApproved: boolean; ownerUserId: string }
): Promise<boolean> {
  if (p.merchantStatus !== 'active' || p.storeStatus !== 'active') return false;
  if (p.merchantApproved !== true) return false;
  const tier = await getTierStatus(db, p.ownerUserId);
  return benefits.merchantStore(tier) && benefits.communityOffers(tier);
}

/**
 * IS THIS ACCOUNT THE STORE A DIRECT REQUEST IS ADDRESSED TO (migration 0151,
 * worker/lib/directRequests.ts)? The question every door onto a request asks
 * after «the customer» and «the engaged merchant» — the request page, its
 * files, its revisions. False for a board request, and on a database behind
 * 0151 (no direct request exists there).
 *
 * And false while the request is still a DRAFT (P1-06, row 268): a draft is
 * its customer's alone until it is sent — the store learns of it, its title,
 * its budget and its customer's name when the send writes its card into
 * their conversation, not before.
 */
export async function isDirectMerchant(db: D1Database, requestId: string, userId: string): Promise<boolean> {
  try {
    const row = await db
      .prepare(
        `SELECT 1 AS x FROM community_requests r JOIN community_merchants m ON m.id = r.target_merchant_id
          WHERE r.id = ? AND r.visibility = 'direct' AND r.state <> 'draft' AND m.user_id = ?`
      )
      .bind(requestId, userId)
      .first();
    return !!row;
  } catch (e) {
    if (isSchemaMissing(e)) return false;
    throw e;
  }
}

export type FileAccess = 'owner' | 'admin' | 'engaged' | 'board' | 'direct';

/**
 * WHO MAY READ A REQUEST'S ATTACHMENTS, derived from the request on every read.
 *
 *   owner   — the customer, always: it is their file.
 *   admin   — moderation of a reported request.
 *   engaged — the merchant whose offer was accepted, for the life of the job.
 *   board   — anyone signed in while the request is ON THE BOARD (public,
 *             taking offers, not expired) AND Levo Community lets them in.
 *
 * `gateClosed` is true when the ONLY way in would have been the board and the
 * community gate refused it: the caller gets the maintenance refusal the board
 * itself gives (audit 03 §10 G — the file used to answer 200 while the board
 * answered 503), not a 404 that would pretend the file does not exist.
 */
export async function requestFileAccess(
  env: Env,
  r: RequestForAccess,
  user: SessionUser | null | undefined,
  opts: { allowAdmin: boolean }
): Promise<{ access: FileAccess | null; gateClosed: boolean }> {
  if (!user) return { access: null, gateClosed: false };
  if (user.id === r.customer_id) return { access: 'owner', gateClosed: false };
  if (opts.allowAdmin && user.role === 'admin') return { access: 'admin', gateClosed: false };
  if (await isEngagedMerchant(env.DB, r.id, user.id)) return { access: 'engaged', gateClosed: false };
  // A DIRECT request (0151) is its store's to read while it takes offers — the
  // way a board request is an eligible workshop's — and nobody else's. It was
  // never on the board, so the board's gate does not decide it.
  if (r.visibility === 'direct') {
    const open = (BOARD_STATES as readonly string[]).includes(r.state) && !isPast(r.expires_at);
    return { access: open && (await isDirectMerchant(env.DB, r.id, user.id)) ? 'direct' : null, gateClosed: false };
  }
  if (!onPublicBoard(r)) return { access: null, gateClosed: false };
  if (!communityMayEnter(await readCommunityGate(env.DB), user)) return { access: null, gateClosed: true };
  return { access: 'board', gateClosed: false };
}

// -------------------------------------------------------------- statements

/**
 * THE ADVERTISED OFFER COUNT, RECOMPUTED FROM THE OFFERS IT COUNTS (audit 03
 * §10 H). "Live" is the definition the admin reject route already used:
 * pending or accepted. Append it to every batch that moves an offer and the
 * number on the board can no longer disagree with the offers behind it.
 */
export function offerCountStatement(db: D1Database, requestId: string): D1PreparedStatement {
  return db
    .prepare(
      `UPDATE community_requests
          SET offer_count = (SELECT COUNT(*) FROM community_offers o
                              WHERE o.request_id = ?1 AND o.state IN ('pending','accepted'))
        WHERE id = ?1`
    )
    .bind(requestId);
}

/**
 * EVERY 3D VIEWER LINK ON THIS REQUEST STOPS WORKING (audit 03 §10 F).
 *
 * Called when the request closes — cancelled, removed, expired, completed —
 * and at acceptance for everyone except the customer and the winning
 * merchant (`keepUserIds`): a merchant who lost the job loses the preview
 * with it. `revoked_at` existed since 0045 and nothing ever wrote it.
 */
export function revokeViewerTokensStatement(
  db: D1Database,
  requestId: string,
  ts: string,
  keepUserIds: string[] = []
): D1PreparedStatement {
  return db
    .prepare(
      `UPDATE model_view_tokens SET revoked_at = ?2
        WHERE request_id = ?1 AND revoked_at IS NULL
          AND created_by NOT IN (SELECT value FROM json_each(?3))`
    )
    .bind(requestId, ts, JSON.stringify(keepUserIds));
}

/**
 * A FENCE: aborts the whole batch unless the request now carries `state`
 * stamped with THIS batch's `ts` — i.e. unless the conditional UPDATE before it
 * really moved the request. The NOT NULL `updated_at` is what refuses: the same
 * idiom as walletOps' `assertHoldStateStatement`. Without it, the statements
 * after a guard that matched nothing (a request somebody else already moved)
 * would still run.
 */
export function requestMovedFence(db: D1Database, requestId: string, state: string, ts: string): D1PreparedStatement {
  return db
    .prepare(
      `UPDATE community_requests
          SET updated_at = CASE WHEN state = ?2 AND updated_at = ?3 THEN updated_at ELSE NULL END
        WHERE id = ?1`
    )
    .bind(requestId, state, ts);
}

/**
 * THE ORDER IS FINISHED, AND THE MERCHANT EARNS IT EXACTLY ONCE (audit 04 B9).
 *
 * Two «تأكيد الاستلام» taps racing each other both got `ok` from
 * `releaseEscrow` (the second as a replay), and both then ran an
 * unconditional `completed_orders + 1` and a +10 reputation event. Here the
 * order flips only from `merchant_marked_delivered`, and the counter and the
 * event are written only when (a) THIS batch is the one that completed the
 * order — `completed_at` carries this batch's stamp — and (b) no
 * `order_completed` event exists for the order yet. The customer's
 * confirmation and the auto-confirm sweep both finish an order through here.
 */
export function completionStatements(
  db: D1Database,
  order: { id: string; request_id: string; merchant_id: string },
  ts: string,
  opts: { confirmedByCustomer: boolean }
): D1PreparedStatement[] {
  const noCompletionYet = `NOT EXISTS (SELECT 1 FROM merchant_reputation_events
                              WHERE community_order_id = ?2 AND kind = 'order_completed')`;
  const completedHere = `EXISTS (SELECT 1 FROM community_orders
                           WHERE id = ?2 AND state = 'completed' AND completed_at = ?3)`;
  return [
    db
      .prepare(
        `UPDATE community_orders
            SET state = 'completed',
                confirmed_at = CASE WHEN ?2 = 1 THEN ?3 ELSE confirmed_at END,
                completed_at = ?3, updated_at = ?3
          WHERE id = ?1 AND state IN ('merchant_marked_delivered','customer_confirmed')`
      )
      .bind(order.id, opts.confirmedByCustomer ? 1 : 0, ts),
    db
      .prepare(
        `UPDATE community_requests SET state = 'completed', status = 'closed', updated_at = ?2
          WHERE id = ?1 AND state IN ('offer_selected','in_progress','delivered')`
      )
      .bind(order.request_id, ts),
    // The counter BEFORE the event: both ask "no completion event yet", so the
    // counter must look before the event it is paired with exists.
    db
      .prepare(
        `UPDATE community_merchants SET completed_orders = completed_orders + 1
          WHERE id = ?1 AND ${completedHere} AND ${noCompletionYet}`
      )
      .bind(order.merchant_id, order.id, ts),
    // Reputation is a raw EVENT, never a number someone edits (§41).
    db
      .prepare(
        `INSERT INTO merchant_reputation_events (id, merchant_id, kind, points, community_order_id)
         SELECT ?4, ?1, 'order_completed', 10, ?2
          WHERE ${completedHere} AND ${noCompletionYet}`
      )
      .bind(order.merchant_id, order.id, ts, newId('rep')),
    revokeViewerTokensStatement(db, order.request_id, ts),
  ];
}

// ----------------------------------------------------------- notifications

/**
 * «قُبل عرضك» — the merchant hears that the customer chose them (audit 03 §10
 * N: `'offer_accepted'` was declared and never sent, so a merchant learned
 * they had a paid job by opening the dashboard). The link opens the request,
 * which the engaged merchant may read for the life of the job. The customer's
 * title is not in it: it is free text in the customer's language, and the
 * bell stores ar/en only (see printMatchNotification for why a title is never
 * copied into the `_en` slot).
 */
export function offerAcceptedNotification(
  db: D1Database,
  p: { merchantUserId: string; requestId: string; offerId: string; orderId: string; priceIqd: number }
): D1PreparedStatement {
  // The one copy and the workspace address of the job (worker/lib/merchantNotify.ts, W2-E).
  return merchantNotificationStatement(db, p.merchantUserId, offerAcceptedNotice(p));
}

/**
 * «تغيّر الطلب» — one notification per merchant whose offer priced an older
 * revision of the job (audit 03 §10 K). Since print requests v2 (W5-A) such an
 * offer is `superseded` in the same batch as the change; an offer still
 * `pending` behind the revision is a row written before 0130 and is told the
 * same thing. Keyed per offer AND revision, so a second change is a second
 * message and a replay of the same change is not.
 */
export async function staleOfferNotifications(
  db: D1Database,
  requestId: string,
  revision: number
): Promise<D1PreparedStatement[]> {
  const { results } = await db
    .prepare(
      `SELECT o.id, m.user_id FROM community_offers o
         JOIN community_merchants m ON m.id = o.merchant_id
        WHERE o.request_id = ? AND o.state IN ('pending','superseded') AND o.request_revision < ?`
    )
    .bind(requestId, revision)
    .all<{ id: string; user_id: string }>();
  return (results ?? []).map(
    (o) =>
      notifyStatement(db, {
        userId: o.user_id,
        kind: 'offer_stale',
        title_ar: 'تغيّر طلب قدّمت عليه عرضًا',
        title_en: 'A request you offered on has changed',
        body_ar: `عدّل العميل تفاصيل الطلب ${requestId} بعد عرضك، فلم يعد عرضك قابلًا للقبول. راجع التغيير ثم أكّد عرضك أو عدّله أو اسحبه.`,
        body_en: `The customer changed request ${requestId} after your offer, so it can no longer be accepted. Review the change, then re-confirm, edit or withdraw your offer.`,
        link: merchantHref.request(requestId),
        entity_type: 'offer',
        entity_id: o.id,
        meta: {
          request_id: requestId,
          revision,
          title_ckb: 'ئەو داواکارییەی ئۆفەرت لەسەر پێشکەش کردبوو گۆڕا',
          body_ckb: `کڕیارەکە دوای ئۆفەرەکەت وردەکارییەکانی داواکاریی ${requestId}ی گۆڕی، بۆیە ئۆفەرەکەت چیتر قبوڵ ناکرێت. گۆڕانکارییەکە ببینە، پاشان ئۆفەرەکەت پشتڕاست بکەرەوە، دەستکاری بکە یان بیکشێنەرەوە.`,
        },
        eventKey: `offer_stale:${o.id}:${revision}`,
      }).stmt
  );
}

/**
 * «لم يُختر عرضك» — every merchant whose offer on this request was closed as
 * `rejected` by the write stamped `ts`: a rival accepted, the customer
 * declined it, or the customer cancelled the request (W5-A: merchants are
 * told on accept, reject and supersede — they used to learn nothing). A
 * merchant kind (`offer_rejected`), linking to the request at its workspace
 * address; keyed per offer, so a replay is silent.
 */
export async function offerRejectedNotifications(
  db: D1Database,
  requestId: string,
  ts: string,
  why: 'other_accepted' | 'declined' | 'request_cancelled'
): Promise<D1PreparedStatement[]> {
  const { results } = await db
    .prepare(
      `SELECT o.id, m.user_id FROM community_offers o
         JOIN community_merchants m ON m.id = o.merchant_id
        WHERE o.request_id = ? AND o.state = 'rejected' AND o.updated_at = ?`
    )
    .bind(requestId, ts)
    .all<{ id: string; user_id: string }>();
  const body =
    why === 'other_accepted'
      ? {
          ar: `اختار العميل عرضًا آخر على الطلب ${requestId}. شكرًا على عرضك.`,
          en: `The customer chose another offer on request ${requestId}. Thank you for your offer.`,
        }
      : why === 'declined'
        ? {
            ar: `اعتذر العميل عن عرضك على الطلب ${requestId}. يمكنك متابعة طلبات أخرى تناسب ورشتك.`,
            en: `The customer declined your offer on request ${requestId}. Other requests that fit your workshop are waiting.`,
          }
        : {
            ar: `ألغى العميل الطلب ${requestId}، فأُغلق عرضك عليه.`,
            en: `The customer cancelled request ${requestId}, so your offer on it is closed.`,
          };
  return (results ?? []).map((o) =>
    merchantNotificationStatement(db, o.user_id, {
      kind: 'offer_rejected',
      title_ar: why === 'request_cancelled' ? 'أُلغي طلب قدّمت عليه عرضًا' : 'لم يُختر عرضك',
      title_en: why === 'request_cancelled' ? 'A request you offered on was cancelled' : 'Your offer was not chosen',
      body_ar: body.ar,
      body_en: body.en,
      link: merchantHref.request(requestId),
      entity_type: 'offer',
      entity_id: o.id,
      meta: { request_id: requestId, why },
      eventKey: `offer_rejected:${o.id}`,
    })
  );
}

/** Write the notices above; never throws (a notice must not undo the business write). */
export async function notifyOffersRejected(
  db: D1Database,
  requestId: string,
  ts: string,
  why: 'other_accepted' | 'declined' | 'request_cancelled'
): Promise<void> {
  try {
    const stmts = await offerRejectedNotifications(db, requestId, ts, why);
    if (stmts.length) await db.batch(stmts);
  } catch (e) {
    console.error('offer-rejected notices not written for', requestId, e instanceof Error ? e.message : String(e));
  }
}

// ------------------------------------------------------------------ sweeps

export interface CommunitySweepReport {
  /** Delivered orders confirmed by the clock (`auto_complete_at` passed, no dispute). */
  auto_completed: number;
  /** Due orders left alone: no escrow, a disputed escrow, or a refusal from it. */
  auto_complete_skipped: number;
  /** Requests past `expires_at` moved to `expired`, with their pending offers. */
  expired_requests: number;
  /** Pending offers past their own `expires_at`. */
  expired_offers: number;
  /** Drafts nobody touched for `DRAFT_TTL_DAYS` (W5-A), moved to `expired`. */
  expired_drafts: number;
  /** Requests found stranded in `offer_selected` with no live order, reopened. */
  reopened_requests: number;
  /** Orders stranded in `accepted` by the pre-0116 acceptance, healed. */
  healed_orders: number;
  /** `community_order` wallet holds no escrow points at, given back. */
  released_holds: number;
  errors: string[];
}

export const emptyCommunitySweepReport = (): CommunitySweepReport => ({
  auto_completed: 0,
  auto_complete_skipped: 0,
  expired_requests: 0,
  expired_offers: 0,
  expired_drafts: 0,
  reopened_requests: 0,
  healed_orders: 0,
  released_holds: 0,
  errors: [],
});

/** How long a half-finished acceptance may sit before a sweep calls it abandoned. */
export const STRANDED_AFTER_MINUTES = 15;

/**
 * THE «يتأكد تلقائيًا في» DATE, MADE TRUE (audit 03 §10 M, audit 04 #13).
 *
 * `auto_complete_at` is stamped when the merchant marks the work delivered
 * (`communityAutoCompleteDays` after it; 0 disables it and stamps nothing),
 * and both parties have been shown that date — but nothing ever read it, so
 * the merchant's money waited for the customer indefinitely. This is the
 * reader. It releases through the SAME `releaseEscrow` the customer's button
 * uses, under the SAME idempotency key (`confirm:<order>`), so a customer
 * confirming at the same moment and this sweep settle the escrow once
 * between them; the completion is `completionStatements`, gated the same way.
 *
 * NOT WHEN DISPUTED. A disputed order has left `merchant_marked_delivered`,
 * and an escrow frozen by a dispute is skipped even if an older bug left its
 * order behind (the dispute route used to flip the two separately). And not
 * on a READ of either (review F1): the release itself is conditional on the
 * escrow still being `held` (`releaseEscrow`, as the system — only an admin
 * settles a disputed escrow) AND on the order still being
 * `merchant_marked_delivered`, inside the settlement batch, so a dispute filed
 * between this SELECT and the release wins.
 *
 * ONLY ROWS IT CAN SETTLE ARE READ (review F3). Due orders whose escrow is
 * missing or frozen used to be selected, skipped in code and counted — and
 * `ORDER BY auto_complete_at LIMIT n` served the same n of them to every run,
 * so a hundred stuck rows at the head of the queue starved every later due
 * order for ever. They are filtered in the SELECT and counted by a query of
 * their own.
 */
export async function sweepCommunityAutoComplete(
  env: Env,
  now: string,
  limit: number,
  report: CommunitySweepReport
): Promise<void> {
  // A SUSPENDED merchant is not paid by the clock (DECISIONS row 137); its
  // due orders wait, counted as skipped. A customer who confirmed while it
  // was suspended left the order `customer_confirmed` over a held escrow:
  // the first run after the suspension lifts releases it here.
  const settleable = `EXISTS (SELECT 1 FROM community_escrows e
                              WHERE e.community_order_id = o.id AND e.state IN ('held','released'))
                      AND NOT ${merchantSuspendedSql('o.merchant_id')}`;
  const due = `((o.state = 'merchant_marked_delivered' AND o.auto_complete_at IS NOT NULL AND o.auto_complete_at <= ?1)
                OR o.state = 'customer_confirmed')`;
  const { results } = await env.DB.prepare(
    `SELECT o.id, o.request_id, o.merchant_id, o.customer_id, o.auto_complete_at, o.state FROM community_orders o
      WHERE ${due}
        AND ${settleable}
      ORDER BY COALESCE(o.confirmed_at, o.auto_complete_at) LIMIT ?2`
  )
    .bind(now, limit)
    .all<{ id: string; request_id: string; merchant_id: string; customer_id: string; auto_complete_at: string | null; state: string }>();
  const stuck = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM community_orders o
      WHERE ${due}
        AND NOT (${settleable})`
  )
    .bind(now)
    .first<{ n: number }>();
  report.auto_complete_skipped += Number(stuck?.n ?? 0);

  for (const o of results ?? []) {
    try {
      const esc = await escrowForOrder(env.DB, o.id);
      if (!esc || (esc.state !== 'held' && esc.state !== 'released')) {
        report.auto_complete_skipped += 1;
        continue;
      }
      const released = await releaseEscrow(env.DB, {
        escrowId: esc.id,
        actorId: null,
        actorRole: 'system',
        reason:
          o.state === 'customer_confirmed'
            ? 'confirmed by the customer while the merchant was suspended; released after it lifted'
            : `auto-confirmed: no confirmation or dispute by ${o.auto_complete_at}`,
        idempotencyKey: `confirm:${o.id}`,
        orderStates: [o.state === 'customer_confirmed' ? 'customer_confirmed' : 'merchant_marked_delivered'],
      });
      if (!released.ok) {
        report.auto_complete_skipped += 1;
        report.errors.push(`auto_complete ${o.id}: ${released.reason}`);
        continue;
      }
      const ts = nowIso();
      const res = await env.DB.batch(completionStatements(env.DB, o, ts, { confirmedByCustomer: false }));
      if (res[0]?.meta.changes) {
        report.auto_completed += 1;
        await audit(env.DB, null, 'community.order_auto_completed', o.id, {
          escrow: esc.id,
          auto_complete_at: o.auto_complete_at,
        });
        // The conversation the deal came from hears it — «recorded» by the store,
        // so it reads as news to the customer (D8).
        const owner = await env.DB.prepare('SELECT user_id FROM community_merchants WHERE id = ?')
          .bind(o.merchant_id)
          .first<{ user_id: string }>()
          .catch(() => null);
        if (owner) await announceCustomOrder(env, o.id, 'completed', owner.user_id);
      } else {
        report.auto_complete_skipped += 1;
      }
    } catch (e) {
      report.errors.push(`auto_complete ${o.id}: ${(e instanceof Error ? e.message : String(e)).slice(0, 160)}`);
    }
  }
}

/**
 * EXPIRY IS A STATE, NOT A FILTER (audit 03 §10 I).
 *
 * The board hid a request past `expires_at`, and it stayed `open` — still
 * offerable, still acceptable, still counted. Here it becomes `expired` (a
 * declared transition from open and receiving_offers), its pending offers
 * `expired` with it, its count zero and its viewer links revoked, in ONE batch
 * per chunk. Every statement re-checks the state, so a request accepted a
 * moment before the sweep reached it is not touched. Offers carry their own
 * optional `expires_at`; a pending offer past it expires on its own.
 */
export async function sweepCommunityExpiry(
  env: Env,
  now: string,
  limit: number,
  report: CommunitySweepReport
): Promise<void> {
  const { results } = await env.DB.prepare(
    `SELECT id FROM community_requests
      WHERE state IN ('open','receiving_offers') AND expires_at IS NOT NULL AND expires_at <> ''
        AND expires_at <= ?
      ORDER BY expires_at LIMIT ?`
  )
    .bind(now, limit)
    .all<{ id: string }>();
  const ids = (results ?? []).map((r) => r.id);
  if (ids.length) {
    const due = `SELECT id FROM community_requests
                  WHERE id IN (SELECT value FROM json_each(?1))
                    AND state IN ('open','receiving_offers') AND expires_at <= ?2`;
    const res = await env.DB.batch([
      env.DB.prepare(
        `UPDATE community_offers SET state = 'expired', updated_at = ?2
          WHERE state = 'pending' AND request_id IN (${due})`
      ).bind(JSON.stringify(ids), now),
      env.DB.prepare(
        `UPDATE model_view_tokens SET revoked_at = ?2
          WHERE revoked_at IS NULL AND request_id IN (${due})`
      ).bind(JSON.stringify(ids), now),
      env.DB.prepare(
        `UPDATE community_requests
            SET state = 'expired', status = 'closed', offer_count = 0, updated_at = ?2
          WHERE id IN (${due})`
      ).bind(JSON.stringify(ids), now),
    ]);
    report.expired_requests += Number(res[2]?.meta.changes ?? 0);
  }

  /**
   * ABANDONED DRAFTS EXPIRE (W5-A). A draft is invisible to everyone but its
   * customer, so nothing leaks while it waits — but a wizard left half-done
   * must not wait for ever. Every save of a draft pushes its `expires_at`
   * `DRAFT_TTL_DAYS` ahead (worker/routes/printRequests.ts), so this reads
   * «untouched that long». The move is conditional on the row still being a
   * draft past its expiry: a publish a moment earlier (which moves it to
   * `open` with a fresh clock) is never undone. Its preview links go with it.
   */
  const { results: drafts } = await env.DB.prepare(
    `SELECT id FROM community_requests
      WHERE state = 'draft' AND expires_at IS NOT NULL AND expires_at <> '' AND expires_at <= ?
      ORDER BY expires_at LIMIT ?`
  )
    .bind(now, limit)
    .all<{ id: string }>();
  const draftIds = (drafts ?? []).map((r) => r.id);
  if (draftIds.length) {
    const dueDraft = `SELECT id FROM community_requests
                       WHERE id IN (SELECT value FROM json_each(?1)) AND state = 'draft' AND expires_at <= ?2`;
    const res = await env.DB.batch([
      env.DB.prepare(
        `UPDATE model_view_tokens SET revoked_at = ?2 WHERE revoked_at IS NULL AND request_id IN (${dueDraft})`
      ).bind(JSON.stringify(draftIds), now),
      env.DB.prepare(
        `UPDATE community_requests SET state = 'expired', status = 'closed', updated_at = ?2 WHERE id IN (${dueDraft})`
      ).bind(JSON.stringify(draftIds), now),
    ]);
    report.expired_drafts += Number(res[1]?.meta.changes ?? 0);
  }

  // Offers with their own validity. Only a well-formed ISO date is read as
  // one: the column took 40 characters of free text before it was validated.
  const { results: offers } = await env.DB.prepare(
    `SELECT id, request_id FROM community_offers
      WHERE state = 'pending' AND expires_at IS NOT NULL
        AND expires_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*' AND expires_at <= ?
      LIMIT ?`
  )
    .bind(now, limit)
    .all<{ id: string; request_id: string }>();
  for (const o of offers ?? []) {
    const res = await env.DB.batch([
      env.DB.prepare(
        `UPDATE community_offers SET state = 'expired', updated_at = ? WHERE id = ? AND state = 'pending'`
      ).bind(now, o.id),
      offerCountStatement(env.DB, o.request_id),
    ]);
    report.expired_offers += Number(res[0]?.meta.changes ?? 0);
  }
}

/**
 * NO ACCEPTANCE STAYS HALF-DONE.
 *
 * The acceptance before 0116 moved the request to `offer_selected`, then
 * wrote the order, then asked for the money — three commits. A failure or a
 * crash between them left a request no offer could be accepted on (audit 03
 * §10 A, audit 04 B12), and the live database still holds rows it left. The
 * acceptance now reserves first and commits in one batch, which leaves one
 * crash window: a wallet hold reserved for an order that was never written.
 * This step closes every one of those, and each rule is conditional on the
 * exact stranded shape, so a healthy row is never touched:
 *
 *   1. an ORDER still `accepted` (pre-0116): funded by a held escrow → carried
 *      forward to `funded`/`in_progress`; with no escrow → cancelled, its offer
 *      and the rivals it rejected put back to `pending`.
 *   2. a REQUEST in `offer_selected` with no live order → reopened (receiving
 *      offers if any are pending, else open), acceptance fields cleared.
 *   3. an ACTIVE `community_order` wallet hold no escrow row points at → released.
 *
 * `STRANDED_AFTER_MINUTES` keeps it off anything a request is still working on.
 */
export async function reconcileCommunityAcceptances(
  env: Env,
  now: string,
  limit: number,
  report: CommunitySweepReport
): Promise<void> {
  const cutoff = new Date(Date.parse(now) - STRANDED_AFTER_MINUTES * 60_000).toISOString();

  // 1. Orders the pre-0116 acceptance left in `accepted`.
  const { results: orders } = await env.DB.prepare(
    `SELECT o.id, o.request_id, o.offer_id, o.created_at,
            (SELECT e.state FROM community_escrows e WHERE e.community_order_id = o.id) AS escrow_state
       FROM community_orders o
      WHERE o.state = 'accepted' AND o.created_at < ?
        AND CASE WHEN json_valid(o.offer_snapshot) THEN COALESCE(json_extract(o.offer_snapshot, '$.payment_plan'),'full') ELSE 'full' END <> 'direct'
      LIMIT ?`
  )
    .bind(cutoff, limit)
    .all<{ id: string; request_id: string; offer_id: string; created_at: string; escrow_state: string | null }>();
  for (const o of orders ?? []) {
    try {
      const ts = nowIso();
      if (o.escrow_state === 'held') {
        const res = await env.DB.batch([
          env.DB.prepare(
            `UPDATE community_orders SET state = 'funded', updated_at = ? WHERE id = ? AND state = 'accepted'`
          ).bind(ts, o.id),
          env.DB.prepare(
            `UPDATE community_requests SET state = 'in_progress', status = 'closed', updated_at = ?
              WHERE id = ? AND state = 'offer_selected' AND community_order_id = ?`
          ).bind(ts, o.request_id, o.id),
        ]);
        report.healed_orders += Number(res[0]?.meta.changes ?? 0);
      } else if (o.escrow_state === null) {
        const res = await env.DB.batch([
          env.DB.prepare(
            `UPDATE community_orders SET state = 'cancelled', cancelled_at = ?1, updated_at = ?1
              WHERE id = ?2 AND state = 'accepted'
                AND NOT EXISTS (SELECT 1 FROM community_escrows WHERE community_order_id = ?2)`
          ).bind(ts, o.id),
          env.DB.prepare(
            `UPDATE community_offers SET state = 'pending', updated_at = ?1
              WHERE id = ?2 AND state = 'accepted'
                AND EXISTS (SELECT 1 FROM community_orders WHERE id = ?3 AND state = 'cancelled')`
          ).bind(ts, o.offer_id, o.id),
          // The rivals that acceptance rejected carry its instant as their
          // `updated_at` — the same key the old in-route rollback used.
          env.DB.prepare(
            `UPDATE community_offers SET state = 'pending', updated_at = ?1
              WHERE request_id = ?2 AND id <> ?3 AND state = 'rejected' AND updated_at = ?4
                AND EXISTS (SELECT 1 FROM community_orders WHERE id = ?5 AND state = 'cancelled')`
          ).bind(ts, o.request_id, o.offer_id, o.created_at, o.id),
        ]);
        report.healed_orders += Number(res[0]?.meta.changes ?? 0);
      }
      // An `accepted` order over a disputed/settled escrow is not a shape
      // this sweep knows how to finish — it is left for a human.
    } catch (e) {
      report.errors.push(`reconcile order ${o.id}: ${(e instanceof Error ? e.message : String(e)).slice(0, 160)}`);
    }
  }

  // 2. Requests left in `offer_selected` with no live order behind them.
  const { results: stranded } = await env.DB.prepare(
    `SELECT r.id FROM community_requests r
      WHERE r.state = 'offer_selected' AND r.updated_at < ?
        AND NOT EXISTS (SELECT 1 FROM community_orders o WHERE o.request_id = r.id AND o.state <> 'cancelled')
      LIMIT ?`
  )
    .bind(cutoff, limit)
    .all<{ id: string }>();
  for (const r of stranded ?? []) {
    try {
      const ts = nowIso();
      const res = await env.DB.batch([
        env.DB.prepare(
          `UPDATE community_requests
              SET state = CASE WHEN EXISTS (SELECT 1 FROM community_offers
                                             WHERE request_id = ?2 AND state = 'pending')
                               THEN 'receiving_offers' ELSE 'open' END,
                  status = 'open', accepted_offer_id = NULL, community_order_id = NULL, updated_at = ?1
            WHERE id = ?2 AND state = 'offer_selected'
              AND NOT EXISTS (SELECT 1 FROM community_orders o WHERE o.request_id = ?2 AND o.state <> 'cancelled')`
        ).bind(ts, r.id),
        offerCountStatement(env.DB, r.id),
      ]);
      report.reopened_requests += Number(res[0]?.meta.changes ?? 0);
    } catch (e) {
      report.errors.push(`reconcile request ${r.id}: ${(e instanceof Error ? e.message : String(e)).slice(0, 160)}`);
    }
  }

  // 3. Reservations no escrow was ever recorded over.
  const { results: holds } = await env.DB.prepare(
    `SELECT h.id FROM wallet_holds h
      WHERE h.kind = 'purchase' AND h.state = 'active' AND h.ref_type = 'community_order'
        AND h.created_at < ?
        AND NOT EXISTS (SELECT 1 FROM community_escrows e
                         WHERE e.community_order_id = h.ref_id AND e.hold_id = h.id)
      LIMIT ?`
  )
    .bind(cutoff, limit)
    .all<{ id: string }>();
  for (const h of holds ?? []) {
    try {
      const r = await releaseEscrowReservation(env.DB, h.id, 'Community acceptance never completed');
      if (r.ok && !r.replayed) report.released_holds += 1;
    } catch (e) {
      report.errors.push(`reconcile hold ${h.id}: ${(e instanceof Error ? e.message : String(e)).slice(0, 160)}`);
    }
  }
}

/**
 * THE COMMUNITY'S SCHEDULED WORK, as ONE step of `runDurableJobs`
 * (worker/lib/jobs.ts). Reconciliation first — a request it reopens may then
 * expire in the same run — then expiry, then the auto-confirm clock. Each part
 * reports into the same object and a failure in one does not stop the others.
 */
export async function runCommunitySweeps(env: Env, now: string = nowIso(), limit = 100): Promise<CommunitySweepReport> {
  const report = emptyCommunitySweepReport();
  const part = async (name: string, fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (e) {
      report.errors.push(`${name}: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}`);
    }
  };
  await part('reconcile', () => reconcileCommunityAcceptances(env, now, limit, report));
  await part('expiry', () => sweepCommunityExpiry(env, now, limit, report));
  await part('auto_complete', () => sweepCommunityAutoComplete(env, now, limit, report));
  return report;
}
