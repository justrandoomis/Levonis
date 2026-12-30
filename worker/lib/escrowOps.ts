/**
 * Escrow: money held by Levonis between accepting an offer and finishing the work.
 *
 * THE ONE RULE THAT SHAPES EVERYTHING HERE: money is never a mutable number.
 * Amounts are written once, at creation, and never updated. A correction is a
 * new EVENT — a release, a refund, a reversal — appended to
 * `community_escrow_events`. There is no merchant balance column for a retry
 * to double, and no way to "fix" a settlement by editing history (§29, §76).
 *
 * WHY A WALLET HOLD, NOT A DEBIT. Accepting an offer must not spend the
 * customer's money — the merchant has not done anything yet. It must also not
 * leave the money spendable, or the customer can accept three offers with one
 * balance. `wallet_holds` already solves exactly this for checkout, atomically:
 * the availability check lives inside the INSERT, so two racing acceptances on
 * one balance cannot both succeed. Reusing it rather than inventing a second
 * reservation mechanism is the whole point (§89).
 *
 * CURRENCY. Escrow is denominated in IQD, because that is what the customer
 * agreed and what the merchant is owed. The wallet holds USD cents, so the
 * hold is taken in USD at the authoritative rate and that rate is SNAPSHOT on
 * the escrow. A later rate change must not alter what either party owes for a
 * deal already struck (§31). Since «الدينار هو الأساس» the customer is asked
 * whether their DINAR balance covers the offer, the cents are floored and
 * capped exactly as a checkout's are (`walletSpendCents`), and the settlement
 * debit records the dinars it spent (migration 0108) — so a wallet that read
 * 50,000 د.ع accepts a 50,000 د.ع offer and then reads zero, not six.
 *
 * IDEMPOTENCY. Every money-moving function takes an idempotency key and
 * writes it to a UNIQUE column. A retried request — a double tap, a network
 * retry, a client that gave up and re-sent — finds the key already present
 * and returns the ORIGINAL outcome rather than moving money twice (§65).
 */

import { communityRefund } from '@levonis/contracts/communityPayment';
import { newId } from './crypto';
import { escrowCreditStatements, merchantSuspendedSql } from './merchantLedger';
import { dinarsBeforeRebase, getOfficialUsdRate } from './fx/officialRate';
import {
  assertHoldStateStatement,
  availableUsdSql,
  commitHoldStatements,
  createPurchaseHold,
  holdDebitTxId,
  holdSettledEventStatements,
  isConstraintAbort,
  readWalletDust,
  releaseHoldStatement,
  walletIqdAvailable,
  walletLedgerDinarsReady,
  walletSpendCents,
  type HoldResult,
  type HoldState,
} from './walletOps';

export type EscrowState =
  | 'pending'
  | 'held'
  | 'released'
  | 'partially_refunded'
  | 'refunded'
  | 'disputed'
  | 'cancelled';

export interface EscrowRow {
  /** Null for orders accepted under the earlier full-return terms. */
  refund_fee_iqd?: number | null;
  id: string;
  community_order_id: string;
  customer_id: string;
  merchant_id: string;
  gross_iqd: number;
  platform_fee_iqd: number;
  merchant_receivable_iqd: number;
  released_iqd: number;
  refunded_iqd: number;
  state: EscrowState;
  hold_id: string | null;
  held_at: string | null;
  released_at: string | null;
  refunded_at: string | null;
  disputed_at: string | null;
}

export type EscrowFailure =
  | 'INSUFFICIENT_FUNDS'
  | 'ALREADY_EXISTS'
  | 'NOT_FOUND'
  | 'STATE_CONFLICT'
  /** The community order left the state(s) the settlement required (`SettleInput.orderStates`). */
  | 'ORDER_CHANGED'
  | 'AMOUNT_EXCEEDS_HELD'
  | 'INVALID_AMOUNT'
  | 'WALLET_ERROR'
  /** The merchant or its store is suspended: only an admin moves the money (DECISIONS row 137). */
  | 'MERCHANT_SUSPENDED';

export type EscrowResult<T = { escrowId: string }> =
  | ({ ok: true; replayed: boolean } & T)
  | { ok: false; reason: EscrowFailure; detail?: string };

const NOW = () => new Date().toISOString();

/**
 * USD cents → IQD, rounding DOWN — what a row that recorded no dinars reads as.
 *
 * ITS PARTNER IS GONE, AND WHY. `iqdToUsdCents` stood above this and rounded
 * UP «so a hold never under-reserves». It was the last ceil on a wallet path,
 * and it refused the owner's rule on the community board: a wallet showing
 * 50,000 د.ع — 3,571 cents plus the remainder its deposit recorded (0108) —
 * accepting a 50,000 د.ع offer was asked for ceil(5,000,000 / 1,400) = 3,572
 * cents and told «Your wallet balance does not cover this offer». The hold now
 * asks the dinar question and pays with `walletSpendCents` (floored, capped at
 * the cents on hand), exactly as checkout does — see `holdEscrow`.
 */
export function usdCentsToIqd(cents: number, rate: number): number {
  return Math.floor((cents * Math.max(1, rate)) / 100);
}

/**
 * The dinar pair a settlement debit records (see `commitHoldStatements`), or
 * nothing at all: only on a database that carries 0108's columns, and only
 * beside the rate the hold was actually taken at.
 */
async function settlementDinars(
  db: D1Database,
  esc: EscrowRow,
  iqd: number
): Promise<{ amountIqd: number | null; exchangeRateSnapshot: number | null }> {
  const none = { amountIqd: null, exchangeRateSnapshot: null };
  if (!(Number.isInteger(iqd) && iqd > 0) || !(await walletLedgerDinarsReady(db))) return none;
  const held = await heldEscrowRate(db, esc.id);
  if (!held) return none;
  // Held before the one-time wallet rebase: the dinars its whole hold showed then, not its gross.
  const prior = held.beforeRebase;
  return { amountIqd: prior ? dinarsBeforeRebase(iqd, prior.cents, prior.rate, prior.legacyRate) : iqd, exchangeRateSnapshot: held.rate };
}

/**
 * The rate an escrow's hold was taken at, read back off its own `held` event.
 *
 * `holdEscrow` has written `rate=<n>;cents=<n>` into that event's reason since
 * the first escrow, and it is the only place the hold-time rate is recorded —
 * `community_escrows` has no rate column. The settlement debit needs it to
 * record its dinars against the SAME rate its cents were computed at (0108's
 * remainder is `amount_iqd − floor(cents × rate / 100)`; today's rate would be
 * the wrong rate the day the owner moves it). No recognisable rate → null, and
 * the debit is written without dinars, exactly as before.
 */
async function heldEscrowRate(
  db: D1Database,
  escrowId: string
): Promise<{ rate: number; beforeRebase: { rate: number; cents: number; legacyRate: number } | null } | null> {
  const ev = await db
    .prepare("SELECT reason FROM community_escrow_events WHERE escrow_id = ? AND kind = 'held' ORDER BY created_at LIMIT 1")
    .bind(escrowId)
    .first<{ reason: string | null }>();
  const field = (k: string) => {
    const m = new RegExp(`(?:^|;)${k}=(\\d+)(?:;|$)`).exec(ev?.reason ?? '');
    const n = m ? Number(m[1]) : NaN;
    return Number.isInteger(n) && n > 0 ? n : null;
  };
  const rate = field('rate');
  if (!rate) return null;
  // Written by the one-time wallet rebase (walletRateRebase.ts, step 3b) beside the rescaled pair.
  const [heldRate, heldCents, legacyRate] = [field('held_rate'), field('held_cents'), field('legacy_rate')];
  return { rate, beforeRebase: heldRate && heldCents && legacyRate ? { rate: heldRate, cents: heldCents, legacyRate } : null };
}

/** The authoritative rate: the shop's ONE official USD/IQD, the one checkout reads (DECISIONS row 252). */
export async function exchangeRate(db: D1Database): Promise<number> {
  return getOfficialUsdRate(db);
}

/**
 * Has this exact business event already been recorded?
 * Returns the event row when it has, so the caller replays the original
 * outcome instead of performing a second one.
 */
async function findEvent(db: D1Database, key: string) {
  return db
    .prepare('SELECT id, escrow_id, kind, amount_iqd FROM community_escrow_events WHERE idempotency_key = ?')
    .bind(key)
    .first<{ id: string; escrow_id: string; kind: string; amount_iqd: number }>();
}

const escrowProjection = `SELECT e.*,
  CASE WHEN json_valid(o.offer_snapshot) THEN json_extract(o.offer_snapshot, '$.refund_fee_iqd') END AS refund_fee_iqd
  FROM community_escrows e JOIN community_orders o ON o.id = e.community_order_id`;

export function getEscrow(db: D1Database, id: string): Promise<EscrowRow | null> {
  return db.prepare(escrowProjection + ' WHERE e.id = ?').bind(id).first<EscrowRow>();
}

export function escrowForOrder(db: D1Database, communityOrderId: string): Promise<EscrowRow | null> {
  return db
    .prepare(escrowProjection + ' WHERE e.community_order_id = ?')
    .bind(communityOrderId)
    .first<EscrowRow>();
}

// ---------------------------------------------------------------- create

export interface HoldEscrowInput {
  communityOrderId: string;
  customerId: string;
  merchantId: string;
  grossIqd: number;
  platformFeeIqd: number;
  merchantReceivableIqd: number;
  idempotencyKey: string;
}

/**
 * The amounts every hold path checks before it touches the database. The
 * CHECK constraints would refuse a bad split anyway; failing here names the
 * real problem instead of surfacing a constraint error.
 */
function invalidHoldInput(p: HoldEscrowInput): EscrowResult | null {
  if (!(Number.isSafeInteger(p.grossIqd) && p.grossIqd > 0)) return { ok: false, reason: 'INVALID_AMOUNT' };
  if (p.platformFeeIqd + p.merchantReceivableIqd !== p.grossIqd) {
    return { ok: false, reason: 'INVALID_AMOUNT', detail: 'fee + receivable must equal gross' };
  }
  return null;
}

/** A wallet reservation taken for an escrow that has not been recorded yet. */
export interface EscrowReservation {
  holdId: string;
  cents: number;
  rate: number;
}

export type EscrowReservationResult =
  | { ok: true; reservation: EscrowReservation }
  | { ok: false; reason: EscrowFailure; detail?: string };

/**
 * STEP ONE OF A HOLD: reserve the customer's money, and write nothing else.
 *
 * WHY IT IS ITS OWN STEP. The acceptance (worker/routes/marketplace.ts) used to
 * move the request, freeze the offer and create the order FIRST, and only then
 * ask whether the customer could pay — so a customer who could not left a
 * cancelled order behind that locked the offer for ever (audit 03 §10 A), and a
 * crash between the writes left the request in `offer_selected` with nobody to
 * move it back. Reserving first means a refusal has nothing to undo, and the
 * offer, the order and the escrow are then written together in ONE batch
 * (`escrowRecordStatements`) or not at all. A reservation whose batch never
 * commits is given back by `releaseEscrowReservation`, and one orphaned by a
 * crash is found by the community reconciliation sweep, which releases any
 * active `community_order` hold that no escrow row points at.
 */
export async function reserveEscrowFunds(db: D1Database, p: HoldEscrowInput): Promise<EscrowReservationResult> {
  const invalid = invalidHoldInput(p);
  if (invalid && !invalid.ok) return invalid;

  const rate = Math.trunc(await exchangeRate(db));
  /**
   * THE DINAR QUESTION FIRST, THEN THE CENTS — the order checkout, the store
   * cart and the membership purchase already ask it in.
   *
   * «الدينار هو الأساس»: a wallet that reads 50,000 د.ع must be able to accept a
   * 50,000 د.ع offer. The affordability test is therefore made in dinars,
   * against `walletIqdAvailable` — the one function every balance screen
   * reads — and the reservation is `walletSpendCents`: floored, and capped at
   * the cents on hand, so the hold can never ask for the cent the dinar
   * balance holds as a recorded remainder rather than as money. At least one
   * cent, because `wallet_holds` refuses a zero reservation and an escrow
   * with nothing held behind it is not an escrow.
   *
   * WHO CARRIES THE DIFFERENCE is what 0108 says for every spend: the shop, at
   * most one cent per order, out of remainders it was transferred and floored
   * away. The merchant is unaffected — they are paid `merchant_receivable_iqd`
   * in dinars from the merchant ledger, never from these cents.
   */
  //
  // A RETRY AFTER THE HOLD BUT BEFORE THE ESCROW ROW (a crash between the two
  // writes) finds its own reservation already subtracted from the balance, so
  // it must not be re-asked the dinar question — it re-asks for the SAME cents
  // and `createPurchaseHold` replays the hold it placed.
  const holdKey = `escrow:${p.idempotencyKey}`;
  const priorHold = await db
    .prepare("SELECT amount_cents FROM wallet_holds WHERE user_id = ? AND kind = 'purchase' AND event_key = ?")
    .bind(p.customerId, holdKey)
    .first<{ amount_cents: number }>();
  let cents: number;
  if (priorHold) {
    cents = priorHold.amount_cents;
  } else {
    const [availableRow, dust] = await Promise.all([
      db.prepare(`SELECT ${availableUsdSql('?1')} AS cents`).bind(p.customerId).first<{ cents: number }>(),
      readWalletDust(db, p.customerId),
    ]);
    const availableCents = Number(availableRow?.cents) || 0;
    if (walletIqdAvailable(availableCents, dust.dust_iqd, rate) < p.grossIqd) {
      return { ok: false, reason: 'INSUFFICIENT_FUNDS', detail: 'INSUFFICIENT_AVAILABLE' };
    }
    cents = Math.max(1, walletSpendCents(p.grossIqd, availableCents, rate));
  }

  // The hold's own event key is derived from the escrow's, so a retry of this
  // whole function re-finds the same hold instead of reserving twice.
  const hold = await createPurchaseHold(db, {
    userId: p.customerId,
    amountCents: cents,
    eventKey: holdKey,
    refType: 'community_order',
    refId: p.communityOrderId,
    note: 'Community order escrow',
  });
  if (!hold.ok) {
    return {
      ok: false,
      reason: hold.reason === 'INSUFFICIENT_AVAILABLE' ? 'INSUFFICIENT_FUNDS' : 'WALLET_ERROR',
      detail: hold.reason,
    };
  }
  return { ok: true, reservation: { holdId: hold.holdId, cents, rate } };
}

/**
 * STEP TWO: the rows that turn a reservation into an escrow — returned, not
 * run, so a caller commits them in the SAME batch as the community order they
 * belong to (`community_escrows.community_order_id` references it, so they go
 * AFTER the order's INSERT). The `held` event carries the hold-time rate and
 * cents (`rate=…;cents=…`), which is the only place that rate is recorded and
 * what every settlement reads back (`heldEscrowRate`).
 */
export function escrowRecordStatements(
  db: D1Database,
  p: HoldEscrowInput,
  r: EscrowReservation,
  escrowId: string,
  ts: string
): D1PreparedStatement[] {
  return [
    db
      .prepare(
        `INSERT INTO community_escrows
           (id, community_order_id, customer_id, merchant_id, gross_iqd, platform_fee_iqd,
            merchant_receivable_iqd, state, hold_id, held_at, created_at)
         VALUES (?,?,?,?,?,?,?,'held',?,?,?)`
      )
      .bind(
        escrowId, p.communityOrderId, p.customerId, p.merchantId,
        p.grossIqd, p.platformFeeIqd, p.merchantReceivableIqd, r.holdId, ts, ts
      ),
    db
      .prepare(
        `INSERT INTO community_escrow_events
           (id, escrow_id, kind, amount_iqd, actor_id, actor_role, reason, idempotency_key, created_at)
         VALUES (?,?,'held',?,?, 'customer', ?, ?, ?)`
      )
      .bind(newId('ese'), escrowId, p.grossIqd, p.customerId, `rate=${r.rate};cents=${r.cents}`, p.idempotencyKey, ts),
  ];
}

/**
 * Give back a reservation whose escrow was never recorded — a lost acceptance
 * race, an offer that changed, a batch that refused. Only an ACTIVE hold is
 * flipped, so a second call (or the reconciliation sweep reaching the same
 * hold) changes nothing.
 *
 * NEVER A HOLD AN ESCROW STANDS ON (review F8). "The acceptance batch failed"
 * is what the Worker was TOLD, not what happened: a batch can commit and its
 * response be lost ("Network connection lost"), and the old catch then
 * released the hold under a live `held` escrow — the customer's money back in
 * their spendable balance, the merchant working for an escrow that reserved
 * nothing, and every later release refused WALLET_ERROR. The question "does an
 * escrow point at this hold?" is asked INSIDE the releasing statement, so it
 * is answered against the committed rows, not against a read taken before them.
 * Refused that way it reports STATE_CONFLICT and changes nothing.
 */
export async function releaseEscrowReservation(db: D1Database, holdId: string, reason: string): Promise<HoldResult> {
  const res = await db
    .prepare(
      `UPDATE wallet_holds
          SET state = 'released', released_at = ?3, updated_at = ?3, release_reason = ?2
        WHERE id = ?1 AND state = 'active'
          AND NOT EXISTS (SELECT 1 FROM community_escrows e WHERE e.hold_id = wallet_holds.id)`
    )
    .bind(holdId, reason.slice(0, 300), NOW())
    .run();
  if ((res.meta.changes ?? 0) > 0) return { ok: true, holdId, replayed: false };
  const row = await db
    .prepare(
      `SELECT h.state, EXISTS (SELECT 1 FROM community_escrows e WHERE e.hold_id = h.id) AS claimed
         FROM wallet_holds h WHERE h.id = ?`
    )
    .bind(holdId)
    .first<{ state: HoldState; claimed: number }>();
  if (!row) return { ok: false, reason: 'NOT_FOUND' };
  if (Number(row.claimed) === 1) return { ok: false, reason: 'STATE_CONFLICT', holdId };
  if (row.state === 'released') return { ok: true, holdId, replayed: true };
  return { ok: false, reason: 'STATE_CONFLICT', holdId };
}

/**
 * Reserve the customer's money against a community order, and record the
 * escrow over it.
 *
 * The wallet hold is taken FIRST. If the customer cannot cover it, nothing
 * is written at all — no escrow row in a half-funded state for someone to
 * find later and wonder about.
 */
export async function holdEscrow(db: D1Database, p: HoldEscrowInput): Promise<EscrowResult> {
  const invalid = invalidHoldInput(p);
  if (invalid) return invalid;

  const replay = await findEvent(db, p.idempotencyKey);
  if (replay) return { ok: true, replayed: true, escrowId: replay.escrow_id };

  const existing = await escrowForOrder(db, p.communityOrderId);
  if (existing) return { ok: false, reason: 'ALREADY_EXISTS', detail: existing.id };

  const reserved = await reserveEscrowFunds(db, p);
  if (!reserved.ok) return reserved;

  const escrowId = newId('esc');
  await db.batch(escrowRecordStatements(db, p, reserved.reservation, escrowId, NOW()));
  return { ok: true, replayed: false, escrowId };
}

// ---------------------------------------------------------------- release

export interface SettleInput {
  escrowId: string;
  actorId: string | null;
  actorRole: 'customer' | 'merchant' | 'admin' | 'system';
  reason?: string;
  idempotencyKey: string;
  /**
   * THE ORDER'S STATE, ASKED WHERE THE MONEY MOVES (review F1/F2). When set,
   * the escrow's own conditional UPDATE also requires its community order to
   * be in one of these states — inside the settlement batch, not in a read
   * taken before it. The customer's confirmation and the auto-confirm sweep
   * pass `merchant_marked_delivered` (a dispute that moved the order first
   * wins); the customer's cancel passes `accepted`/`funded` (a merchant who
   * started the work first wins). Refused that way the answer is ORDER_CHANGED.
   */
  orderStates?: readonly string[];
  /**
   * Statements that commit WITH the settlement or not at all — appended after
   * the money in the same batch (the customer's cancel flips its order and
   * request here). They run only when the settlement itself does.
   */
  alsoWrite?: D1PreparedStatement[];
}

/**
 * WHO MAY SETTLE AN ESCROW FROM WHICH STATE (review F1).
 *
 * A dispute FREEZES the money until an admin decides (§45) — that is the
 * whole point of holding it. Settlement used to accept `disputed` from any
 * actor, so the auto-confirm sweep that had read the order a moment before the
 * customer's dispute paid the merchant over it, and the admin could no longer
 * decide the complaint. Only an admin settles a disputed escrow; everyone else
 * settles a `held` one, and the UPDATE that moves it says so.
 */
function settleableFrom(role: SettleInput['actorRole']): EscrowState[] {
  return role === 'admin' ? ['held', 'disputed'] : ['held'];
}

/** `AND` the order's state into an escrow UPDATE; `n` is the placeholder of the JSON list. */
function orderStateGuardSql(n: number): string {
  return ` AND EXISTS (SELECT 1 FROM community_orders co
                      WHERE co.id = community_escrows.community_order_id
                        AND co.state IN (SELECT value FROM json_each(?${n})))`;
}

/**
 * THE FENCE AFTER THE ESCROW'S OWN FLIP — the batch aborts unless the escrow
 * now reads `state` stamped with THIS batch's `ts` (state is NOT NULL: writing
 * NULL into it is the abort, the same idiom as `assertHoldStateStatement`).
 *
 * Without it the rest of a settlement batch does not depend on the flip at
 * all: the debit and the merchant's credit are fenced on the HOLD, and a
 * dispute changes the escrow without touching the hold — so a flip that
 * matched nothing (an escrow a dispute had just frozen) would still have paid.
 */
function escrowMovedFence(
  db: D1Database,
  escrowId: string,
  state: EscrowState,
  stampColumn: 'released_at' | 'refunded_at',
  ts: string
): D1PreparedStatement {
  return db
    .prepare(
      `UPDATE community_escrows
          SET state = CASE WHEN state = ?2 AND ${stampColumn} = ?3 THEN state ELSE NULL END
        WHERE id = ?1`
    )
    .bind(escrowId, state, ts);
}

/**
 * "The customer's debit is posted and linked to this hold" — the predicate
 * every merchant credit below is conditional on. Money enters the merchant's
 * ledger ONLY in a batch where the customer's money left theirs.
 */
const FUNDED_BY_HOLD = `EXISTS (SELECT 1 FROM wallet_holds fh
   JOIN wallet_transactions ft ON ft.id = fh.tx_id
  WHERE fh.id = ?1 AND fh.state = 'committed' AND fh.tx_id = ?2
    AND ft.type = 'withdrawal' AND ft.status = 'approved')`;

/**
 * Why did a settlement batch write nothing? Read-only: the escrow that was
 * read before the batch, re-read now, its order when the settlement required
 * one of its states, and its hold.
 */
async function classifySettleFailure(
  db: D1Database,
  esc: EscrowRow,
  intended: EscrowState,
  orderStates?: readonly string[]
): Promise<EscrowResult> {
  const again = await getEscrow(db, esc.id);
  if (!again) return { ok: false, reason: 'NOT_FOUND' };
  if (again.state === intended) return { ok: true, replayed: true, escrowId: esc.id };
  if (again.state !== esc.state) return { ok: false, reason: 'STATE_CONFLICT', detail: again.state };
  if (orderStates?.length) {
    const order = await db
      .prepare('SELECT state FROM community_orders WHERE id = ?')
      .bind(esc.community_order_id)
      .first<{ state: string }>();
    if (!order || !orderStates.includes(order.state)) {
      return { ok: false, reason: 'ORDER_CHANGED', detail: order?.state ?? 'missing' };
    }
  }
  // The escrow did not move, so the hold refused: it is no longer active, or
  // the reservation is no longer covered by the customer's settled money.
  const hold = esc.hold_id
    ? await db.prepare('SELECT state FROM wallet_holds WHERE id = ?').bind(esc.hold_id).first<{ state: HoldState }>()
    : null;
  if (!hold) return { ok: false, reason: 'WALLET_ERROR', detail: 'escrow has no wallet hold' };
  if (hold.state !== 'active') return { ok: false, reason: 'WALLET_ERROR', detail: `hold is ${hold.state}` };
  return { ok: false, reason: 'INSUFFICIENT_FUNDS', detail: 'the reserved money is no longer covered' };
}

/**
 * Pay the merchant.
 *
 * Three things happen together, or none of them do: the customer's held money
 * is committed AND its ledger debit posts (it leaves their balance — see
 * `commitHoldStatements`), the merchant is credited in the payout ledger, and
 * the escrow is marked released. Splitting these across requests is how a
 * merchant ends up credited for money the customer still has — which is what
 * the first version of this function did: it committed the hold in a call of
 * its own, posted no debit, and credited the merchant from a batch that ran
 * afterwards.
 *
 * Everything is ONE `db.batch`. The escrow flip is conditional on the state
 * that was read; the debit aborts the batch unless the hold is still active;
 * and every merchant credit repeats "the debit is posted and linked", so a
 * lost race writes nothing on either side.
 *
 * A released escrow can NEVER return to held (§29).
 */
export async function releaseEscrow(db: D1Database, p: SettleInput): Promise<EscrowResult> {
  const replay = await findEvent(db, p.idempotencyKey);
  if (replay) return { ok: true, replayed: true, escrowId: replay.escrow_id };

  const esc = await getEscrow(db, p.escrowId);
  if (!esc) return { ok: false, reason: 'NOT_FOUND' };
  if (esc.state === 'released') return { ok: true, replayed: true, escrowId: esc.id };
  const from = settleableFrom(p.actorRole);
  if (!from.includes(esc.state)) {
    return { ok: false, reason: 'STATE_CONFLICT', detail: esc.state };
  }
  // No hold means no customer money to settle, so nothing may be paid out.
  if (!esc.hold_id) return { ok: false, reason: 'WALLET_ERROR', detail: 'escrow has no wallet hold' };

  const ts = NOW();
  const debitTx = holdDebitTxId(esc.hold_id);
  const debitDinars = await settlementDinars(db, esc, esc.gross_iqd);
  const orderStates = p.orderStates?.length ? p.orderStates : null;
  // A SUSPENDED merchant is paid by nobody's click but an admin's (owner
  // decision, DECISIONS row 137): the customer's confirmation and the
  // auto-confirm keep the money in escrow, asked inside the flip itself.
  const unlessSuspended = p.actorRole === 'admin' ? '' : ` AND NOT ${merchantSuspendedSql('community_escrows.merchant_id')}`;
  const statements = [
    // Conditional on the state THIS actor may settle from (a dispute froze it
    // for everyone but an admin) and, when asked, on the order's state.
    db
      .prepare(
        `UPDATE community_escrows
            SET state = 'released', released_iqd = gross_iqd, released_at = ?1
          WHERE id = ?2 AND state IN (SELECT value FROM json_each(?3))${orderStates ? orderStateGuardSql(4) : ''}${unlessSuspended}`
      )
      .bind(ts, esc.id, JSON.stringify(from), ...(orderStates ? [JSON.stringify(orderStates)] : [])),
    escrowMovedFence(db, esc.id, 'released', 'released_at', ts),
    ...commitHoldStatements(db, {
      holdId: esc.hold_id,
      note: 'Community order payment',
      ref: esc.community_order_id,
      ...debitDinars,
    }),
    // §3.9's settlement event, guarded by the debit this batch posts. Nothing
    // at all while the bus is off.
    ...(await holdSettledEventStatements(db, esc.hold_id)),
    // The merchant's credit, in the merchant ledger (worker/lib/merchantLedger.ts):
    // the escrow's gross released and the platform's commission as its own
    // line — straight into «available» (the escrow was the waiting period),
    // and only in a batch where the customer's debit posted.
    ...escrowCreditStatements(
      db,
      { sql: FUNDED_BY_HOLD, binds: [esc.hold_id, debitTx] },
      {
        escrowId: esc.id,
        merchantId: esc.merchant_id,
        communityOrderId: esc.community_order_id,
        grossIqd: esc.gross_iqd,
        commissionIqd: esc.platform_fee_iqd,
        stage: 'release',
        note: p.reason || 'custom order released',
        actorId: p.actorRole === 'system' ? null : p.actorId,
        ts,
      }
    ),
    db
      .prepare(
        `INSERT INTO community_escrow_events
           (id, escrow_id, kind, amount_iqd, actor_id, actor_role, reason, idempotency_key, created_at)
         SELECT ?3, ?4, 'release', ?5, ?6, ?7, ?8, ?9, ?10
          WHERE ${FUNDED_BY_HOLD}`
      )
      .bind(
        esc.hold_id, debitTx,
        newId('ese'), esc.id, esc.merchant_receivable_iqd, p.actorId, p.actorRole,
        p.reason ?? '', p.idempotencyKey, ts
      ),
    ...(p.alsoWrite ?? []),
  ];

  try {
    const res = await db.batch(statements);
    if (res[0]?.meta.changes) return { ok: true, replayed: false, escrowId: esc.id };
  } catch (e) {
    // A guard fired — the escrow fence, or the debit's CHECK — and the batch
    // rolled back whole; the re-read below says why. A failure that is not a
    // guard propagates.
    if (!isConstraintAbort(e)) throw e;
  }
  const failed = await classifySettleFailure(db, esc, 'released', orderStates ?? undefined);
  // The flip matched nothing although the escrow and the order are as read:
  // for anyone but an admin that is the suspension fence (DECISIONS row 137).
  if (!failed.ok && p.actorRole !== 'admin' && (failed.reason === 'INSUFFICIENT_FUNDS' || failed.reason === 'WALLET_ERROR')) {
    const suspended = await db.prepare(`SELECT 1 AS x WHERE ${merchantSuspendedSql('?1')}`).bind(esc.merchant_id).first();
    if (suspended) return { ok: false, reason: 'MERCHANT_SUSPENDED' };
  }
  return failed;
}

// ----------------------------------------------------------------- refund

/**
 * The platform's commission on the gross a merchant KEEPS after a partial
 * refund (owner decision F5): `round(keptGross × percentX100 / 10000)`,
 * or — for an order with no stored rate — the order's fee in proportion.
 * Never below 0 nor above the kept gross.
 */
export function partialRefundCommission(keptGross: number, percentX100: number, orderFeeIqd: number, orderGrossIqd: number): number {
  const kept = Math.max(0, Math.floor(keptGross));
  const raw =
    percentX100 > 0
      ? Math.round((kept * percentX100) / 10_000)
      : orderGrossIqd > 0
        ? Math.round((kept * Math.max(0, orderFeeIqd)) / orderGrossIqd)
        : 0;
  return Math.min(kept, Math.max(0, raw));
}

export interface RefundInput extends SettleInput {
  /** Omit for a full refund. */
  amountIqd?: number;
}

/**
 * Give money back to the customer.
 *
 * An order with a retained fee commits the hold and credits the net refund.
 * Older orders without that agreement still release their full hold.
 *
 * A PARTIAL refund cannot work that way — part is kept and part returned — so
 * the hold is committed in full (its debit posts, see `commitHoldStatements`)
 * and the refunded part is credited back to the customer's wallet as a real
 * transaction. That leaves a visible pair of movements rather than a quietly
 * reduced hold, which is what an auditor needs to see, and the NET equals
 * exactly what the merchant is credited for. Before the settlement rule the
 * "commit" posted no debit, so the pair was a credit for money never taken.
 *
 * Either way it is ONE `db.batch`: the state flip, the hold's release or
 * settlement, the customer's credit and the merchant's credit commit
 * together or not at all, and a hold statement that matched zero rows aborts
 * the batch instead of leaving a refunded escrow over a still-active hold.
 */
export async function refundEscrow(db: D1Database, p: RefundInput): Promise<EscrowResult> {
  const replay = await findEvent(db, p.idempotencyKey);
  if (replay) return { ok: true, replayed: true, escrowId: replay.escrow_id };

  const esc = await getEscrow(db, p.escrowId);
  if (!esc) return { ok: false, reason: 'NOT_FOUND' };
  if (esc.state === 'refunded') return { ok: true, replayed: true, escrowId: esc.id };
  const from = settleableFrom(p.actorRole);
  if (!from.includes(esc.state)) {
    return { ok: false, reason: 'STATE_CONFLICT', detail: esc.state };
  }
  if (!esc.hold_id) return { ok: false, reason: 'WALLET_ERROR', detail: 'escrow has no wallet hold' };

  const award = p.amountIqd ?? esc.gross_iqd;
  if (!Number.isSafeInteger(award) || award <= 0) return { ok: false, reason: 'INVALID_AMOUNT' };
  if (award > esc.gross_iqd - esc.released_iqd - esc.refunded_iqd) {
    return { ok: false, reason: 'AMOUNT_EXCEEDS_HELD' };
  }

  // The disposition is determined by the gross award, not the wallet
  // credit. Never treat the fee withheld from a full refund as merchant work.
  const full = award === esc.gross_iqd;
  const split = esc.refund_fee_iqd == null ? null : communityRefund(esc.gross_iqd, esc.platform_fee_iqd, award);
  const amount = split?.customerIqd ?? award;
  if (amount <= 0) return { ok: false, reason: 'INVALID_AMOUNT' };
  const ts = NOW();
  const nextState: EscrowState = full ? 'refunded' : 'partially_refunded';
  const orderStates = p.orderStates?.length ? p.orderStates : null;

  const statements: D1PreparedStatement[] = [
    // The same two conditions as a release: the state this actor may settle
    // from, and — when asked — the order's state (the customer's cancel may
    // not refund work the merchant has already started).
    db
      .prepare(
        `UPDATE community_escrows
            SET state = ?1, refunded_iqd = refunded_iqd + ?2, refunded_at = ?3
          WHERE id = ?4 AND state IN (SELECT value FROM json_each(?5))
            AND released_iqd + refunded_iqd + ?2 <= gross_iqd${orderStates ? orderStateGuardSql(6) : ''}`
      )
      .bind(nextState, amount, ts, esc.id, JSON.stringify(from), ...(orderStates ? [JSON.stringify(orderStates)] : [])),
    // Neither the release of a hold nor its settlement below depends on the
    // flip above; this makes them.
    escrowMovedFence(db, esc.id, nextState, 'refunded_at', ts),
  ];

  if (full && amount === esc.gross_iqd) {
    // Nothing was ever spent: releasing the hold returns it to available.
    // The fence aborts the batch if the release matched no row (the hold was
    // no longer active), so a refunded escrow never sits over kept money.
    statements.push(
      releaseHoldStatement(db, { holdId: esc.hold_id, reason: 'Community order refunded' }),
      assertHoldStateStatement(db, esc.hold_id, 'released'),
      db
        .prepare(
          `INSERT INTO community_escrow_events
             (id, escrow_id, kind, amount_iqd, actor_id, actor_role, reason, idempotency_key, created_at)
           VALUES (?,?,'refund',?,?,?,?,?,?)`
        )
        .bind(newId('ese'), esc.id, amount, p.actorId, p.actorRole, p.reason ?? '', p.idempotencyKey, ts)
    );
  } else {
    const debitTx = holdDebitTxId(esc.hold_id);
    const keptGross = esc.gross_iqd - award;
    /**
     * THE COMMISSION ON THE PART THE MERCHANT KEEPS (owner decision F5,
     * DECISIONS row 137): the order's own rate on the kept gross, rounded to
     * the dinar — `round(keptGross × commission_percent_x100 / 10000)` — and
     * the merchant keeps the rest. It used to be `min(receivable, keptGross)`,
     * which took no commission at all whenever the refund was large enough.
     * An order with no stored rate (before 0031's column was filled) is
     * charged at its own fee's proportion of the gross, the same rate.
     */
    const pctRow = split ? null : await db
      .prepare('SELECT commission_percent_x100 AS pct FROM community_orders WHERE id = ?')
      .bind(esc.community_order_id)
      .first<{ pct: number | null }>();
    const keptCommission = split?.sellerFee ?? partialRefundCommission(keptGross, Number(pctRow?.pct) || 0, esc.platform_fee_iqd, esc.gross_iqd);
    const keptReceivable = keptGross - keptCommission;
    const debitDinars = await settlementDinars(db, esc, esc.gross_iqd);
    /**
     * THE RETURNED PART, IN THE DINARS THAT WERE RETURNED.
     *
     * It used to be `iqdToUsdCents(amount, today's rate)` — a CEIL, at a rate
     * the hold was not taken at, recording no dinars — so a customer refunded
     * 20,000 د.ع read the credit as its cents converted back (20,006 at 1,400).
     * Now the cents are floored at the HOLD's rate and the dinars ride beside
     * them (0108), so the credit reads exactly `amount`. Two bounds: at least
     * one cent (`CHECK (amount > 0)` would abort the whole refund batch on a
     * zero), and never more than the hold itself — a PARTIAL refund can never
     * give back more cents than were taken.
     */
    const rate = debitDinars.exchangeRateSnapshot ?? Math.trunc(await exchangeRate(db));
    const holdRow = await db
      .prepare('SELECT amount_cents FROM wallet_holds WHERE id = ?')
      .bind(esc.hold_id)
      .first<{ amount_cents: number }>();
    const holdCents = Number(holdRow?.amount_cents) || 0;
    const refundDinars = debitDinars.exchangeRateSnapshot !== null;
    // Held before the one-time wallet rebase: the dinars this partial refund showed just before it
    // (its cents at the hold-time rate, read at L, plus their remainder), as the debit above does.
    const prior = refundDinars ? (await heldEscrowRate(db, esc.id))?.beforeRebase : null;
    const refundIqd = prior
      ? dinarsBeforeRebase(amount, Math.max(1, Math.min(Math.floor((amount * 100) / prior.rate), prior.cents)), prior.rate, prior.legacyRate)
      : amount;
    const refundCents = Math.max(1, Math.min(Math.floor((refundIqd * 100) / Math.max(1, rate)), holdCents || Number.MAX_SAFE_INTEGER));
    statements.push(
      ...commitHoldStatements(db, {
        holdId: esc.hold_id,
        note: 'Community order payment',
        ref: esc.community_order_id,
        ...debitDinars,
      }),
      ...(await holdSettledEventStatements(db, esc.hold_id)),
      // The returned part comes back as its own approved credit — only once
      // the full debit is posted, so the two movements always appear together.
      db
        .prepare(
          `INSERT INTO wallet_transactions (id, user_id, type, currency, amount, status, note, ref, created_by, decided_at${
            refundDinars ? ', amount_iqd, exchange_rate_snapshot' : ''
          })
           SELECT ?3, ?4, 'deposit', 'USD', ?5, 'approved', '${full ? 'Community order refund net of commission' : 'Community order partial refund'}', ?6, 'system', ?7${
             refundDinars ? ', ?8, ?9' : ''
           }
            WHERE ${FUNDED_BY_HOLD}`
        )
        .bind(
          ...[
            esc.hold_id, debitTx,
            `wtx_escrow_refund_${esc.id}`, esc.customer_id, refundCents, esc.community_order_id, ts,
            ...(refundDinars ? [refundIqd, rate] : []),
          ]
        ),
      db
        .prepare(
          `INSERT INTO community_escrow_events
             (id, escrow_id, kind, amount_iqd, actor_id, actor_role, reason, idempotency_key, created_at)
           SELECT ?3, ?4, 'refund', ?5, ?6, ?7, ?8, ?9, ?10
            WHERE ${FUNDED_BY_HOLD}`
        )
        .bind(
          esc.hold_id, debitTx,
          newId('ese'), esc.id, amount, p.actorId, p.actorRole,
          split ? `${p.reason ?? ''} (gross=${award}, fee=${split.refundFee}, net=${amount} IQD)` : p.reason ?? '', p.idempotencyKey, ts
        ),
      // The merchant still earns on the part that was kept — funded by the
      // same debit, in the same batch: the kept gross, and the platform's
      // part of it as its own commission line.
      ...escrowCreditStatements(
        db,
        { sql: FUNDED_BY_HOLD, binds: [esc.hold_id, debitTx] },
        {
          escrowId: esc.id,
          merchantId: esc.merchant_id,
          communityOrderId: esc.community_order_id,
          grossIqd: keptGross,
          commissionIqd: keptGross - keptReceivable,
          stage: 'partial',
          note: 'partial settlement',
          actorId: p.actorRole === 'system' ? null : p.actorId,
          ts,
        }
      )
    );
  }
  statements.push(...(p.alsoWrite ?? []));

  try {
    const res = await db.batch(statements);
    if (res[0]?.meta.changes) return { ok: true, replayed: false, escrowId: esc.id };
  } catch (e) {
    // A guard refused (the escrow fence, a hold fence or the debit guard) —
    // the whole batch rolled back and the re-read below says why. Anything
    // else propagates.
    if (!isConstraintAbort(e)) throw e;
  }
  return classifySettleFailure(db, esc, nextState, orderStates ?? undefined);
}

// ---------------------------------------------------------------- dispute

/**
 * Freeze settlement while a complaint is open (§45).
 * Neither party can be paid and nothing can be refunded until an admin
 * decides — which is the entire purpose of holding the money in the first
 * place.
 */
export async function disputeEscrow(db: D1Database, p: SettleInput): Promise<EscrowResult> {
  const replay = await findEvent(db, p.idempotencyKey);
  if (replay) return { ok: true, replayed: true, escrowId: replay.escrow_id };

  const esc = await getEscrow(db, p.escrowId);
  if (!esc) return { ok: false, reason: 'NOT_FOUND' };
  if (esc.state === 'disputed') return { ok: true, replayed: true, escrowId: esc.id };
  // A settled escrow is finished. Opening a dispute cannot claw money back
  // out of a merchant's ledger — that is a reversal, an admin decision with
  // its own record, not a state flip.
  if (esc.state !== 'held') return { ok: false, reason: 'STATE_CONFLICT', detail: esc.state };

  const ts = NOW();
  const guard = await db
    .prepare(`UPDATE community_escrows SET state = 'disputed', disputed_at = ? WHERE id = ? AND state = 'held'`)
    .bind(ts, esc.id)
    .run();
  if (!guard.meta.changes) return { ok: false, reason: 'STATE_CONFLICT' };

  await db
    .prepare(
      `INSERT INTO community_escrow_events
         (id, escrow_id, kind, amount_iqd, actor_id, actor_role, reason, idempotency_key, created_at)
       VALUES (?,?,'dispute_open',0,?,?,?,?,?)`
    )
    .bind(newId('ese'), esc.id, p.actorId, p.actorRole, p.reason ?? '', p.idempotencyKey, ts)
    .run();

  return { ok: true, replayed: false, escrowId: esc.id };
}

/**
 * A merchant's balance and the SQL of «available» now live with the ledger
 * they sum (worker/lib/merchantLedger.ts, migration 0121). Re-exported so
 * the callers that imported them from here keep one definition.
 */
export { merchantAvailableSql, merchantBalance } from './merchantLedger';
