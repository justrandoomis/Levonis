/**
 * What a cancelled order gives back — built as statements so BOTH cancel
 * routes (the customer's POST /api/orders/:id/cancel and the admin's PATCH
 * /api/admin/orders/:id → cancelled) run them in the SAME `db.batch` as the
 * conditional status flip.
 *
 * WHY. The customer route used to flip the status with a `.run()` of its own
 * and post the refund from a later batch. A failure between the two left an
 * order that was cancelled and unrefunded, and the route's own "only pending
 * orders can be cancelled" guard then refused every retry: the customer's
 * money was gone for good, from a transient error. The admin route had the
 * same shape and, on top of that, never returned the points reservation or
 * cancelled the pending accrual the way the customer route did.
 *
 * THE SHAPE (§11.4: every guard lives inside the writing statement):
 *  - each refund INSERT is idempotent on its deterministic id
 *    (`wtx_refund_<order>_usd` / `_pts`), so a cancel that runs again — an
 *    order re-opened and cancelled a second time — replays instead of
 *    throwing, and never credits twice;
 *  - each dependent statement repeats the flip's outcome (`status =
 *    'cancelled'`), and a refund whose order is NOT cancelled computes its
 *    amount as -1, violating CHECK (amount > 0) and aborting the batch;
 *  - the fence at the end aborts the batch whenever the flip matched zero rows
 *    — including for a cash order with nothing to refund — so a lost race
 *    (a concurrent cancel, an admin transition) writes nothing at all.
 */
import type { Env } from './types';
import { HttpError } from './http';
import { releaseOrderRedemptionsStatement } from './offers';
import { walletLedgerDinarsReady, walletSpendCents } from './walletOps';
import { refundCentsAcrossRebase } from './fx/officialRate';
import { baghdadDay, journalPlan, operationsInstalled } from './operations';

/** The order row as both routes hold it (a raw `SELECT *`). */
export type CancellableOrderMoney = Record<string, unknown>;

/** 0280 terms are frozen at checkout. Older and official orders retain their original agreement. */
export function storeCancellationTerms(order: CancellableOrderMoney) {
  if (order.seller_type !== 'merchant' || order.store_refund_fee_iqd == null) return null;
  const paid = Number(order.wallet_applied_iqd);
  const cents = Number(order.wallet_applied_usd_cents);
  const fee = Number(order.store_refund_fee_iqd);
  if (![paid, cents, fee].every(Number.isSafeInteger) || fee < 0 || fee > paid || cents < 0 || (paid > 0) !== (cents > 0)) {
    throw new Error('Invalid store payment snapshot');
  }
  const net = paid - fee;
  return {
    refundFeeIqd: fee,
    refundableIqd: net,
    // The wallet stores integer cents plus exact dinars. Keep the debit as a
    // ceiling even if its funding included a large dinar remainder.
    refundCents: !net ? 0 : !fee ? cents : Math.max(1, walletSpendCents(net, cents, Number(order.exchange_rate))),
  };
}

/** `?2` is the order id in every statement below. */
const ORDER_IS_CANCELLED = `EXISTS (SELECT 1 FROM orders o WHERE o.id = ?2 AND o.status = 'cancelled')`;

/**
 * «أُرجع، لا يُلغى» — AN ORDER ONE OF WHOSE RETURNS GAVE MONEY OR STOCK BACK IS NOT CANCELLED
 * (owner 2026-11-11, Q7; DECISIONS row 319).
 *
 * A delivered order can be walked back and cancelled through four doors: the status dropdown, the
 * stage panel, a courier status mapped to «cancelled», and the customer's own cancel after a
 * walk-back to pending. The cancel gives back the WHOLE order — the wallet advance
 * (`wtx_refund_<order>_usd`, below) and every unit it took (`planOrderReturn`) — and never asked
 * whether a return had already given part of it back. Measured through the real return route: a
 * 20,000 wallet order whose 15,000 line was refunded (`wtx_ret_<case>`) got 20,000 more, its unit
 * went back on the shelf a second time (the counter read 4 over a batch of 3), and the journal
 * reversed its sale twice.
 *
 * WHICH RETURNS: a case resolved as `refund` — returns.ts's one transition that credits the wallet
 * and restores the stock in the same batch, and only after it records `finance_refund_facts` — or a
 * case whose `wtx_ret_<case>` credit stands whatever its state. An open case, a rejected one and one
 * resolved as repair, replacement or declined moved nothing and do not block. Both tables predate
 * every cancel door's schema (0003, 0001), so the predicate reads on any database those doors run on.
 * `order` is the SQL naming the order's id (`?1`, `o.id`…).
 */
export const returnMovedSql = (order: string): string => `EXISTS (SELECT 1 FROM return_cases rc WHERE rc.order_id = ${order}
    AND ((rc.state = 'resolved' AND rc.resolution = 'refund')
      OR EXISTS (SELECT 1 FROM wallet_transactions w WHERE w.id = 'wtx_ret_' || rc.id AND w.status = 'approved')))`;

/** The one read every cancel door asks before it cancels, and again after a batch the fence below aborted. */
export async function orderReturnMoved(db: D1Database, orderId: string): Promise<boolean> {
  return !!(await db.prepare(`SELECT 1 AS x WHERE ${returnMovedSql('?1')}`).bind(orderId).first());
}

export const ORDER_CANCEL_RETURNED = 'ORDER_CANCEL_RETURNED';

/** 409 for every door that would cancel such an order; the screens word the code (src/lib/refusalStrings.ts). */
export function returnedOrderCancelRefusal(): HttpError {
  return new HttpError(409,
    'أُرجع، لا يُلغى: رُدّ مبلغ مرتجعٍ من هذا الطلب من قبل، فلا يُلغى ولا يُردّ شيء منه مرتين. / Returned, not cancelled: a return on this order was already refunded, so it is not cancelled and nothing is refunded twice.',
    ORDER_CANCEL_RETURNED);
}

/**
 * «أُلغي، لا يُرجع» — THE SAME HOLE FROM THE OTHER SIDE (DECISIONS row 319). A return still open
 * when its order is cancelled does not block the cancel (it moved nothing), but the cancel then
 * gives everything back; refunding that return afterwards paid it a second time and put its unit
 * on the shelf twice. The returns desk refuses a refund on a cancelled order: decline the case.
 */
export const RETURN_ORDER_CANCELLED = 'RETURN_ORDER_CANCELLED';
export const orderCancelledSql = (order: string): string => `EXISTS (SELECT 1 FROM orders oc WHERE oc.id = ${order} AND oc.status = 'cancelled')`;
export async function orderCancelled(db: D1Database, orderId: string): Promise<boolean> {
  return !!(await db.prepare(`SELECT 1 AS x WHERE ${orderCancelledSql('?1')}`).bind(orderId).first());
}
export function cancelledOrderReturnRefusal(): HttpError {
  return new HttpError(409,
    'أُلغي، لا يُرجع: أُلغي هذا الطلب ورُدّ ماله وقطعه عند الإلغاء، فلا يُردّ مرتجعه مرة ثانية. ارفض المرتجع مع ذكر السبب. / Cancelled, not returned: this order was cancelled and its money and units were given back then, so its return is not refunded again. Decline the return with a reason.',
    RETURN_ORDER_CANCELLED);
}

/**
 * ASYNC SINCE MIGRATION 0108, AND THIS IS WHY.
 *
 * The wallet refund below now has to carry the DINARS the debit carried, and
 * whether `wallet_transactions` can hold them is a question about the
 * DATABASE, not about the order. A Worker can be live ahead of its migration
 * (worker/lib/schemaVersion.ts reports drift, it does not prevent it), and an
 * INSERT that names a column which is not there does not degrade — it aborts
 * the very batch that is cancelling the order and returning the money. So the
 * shape is chosen from `walletLedgerDinarsReady`, which memoises a `true` for
 * the life of the isolate: a sweep holding hundreds of orders probes once.
 */
export async function cancelledOrderRefundStatements(
  env: Env,
  order: CancellableOrderMoney,
  createdBy: 'system' | 'admin',
  nowIso: string
): Promise<D1PreparedStatement[]> {
  const id = String(order.id);
  const userId = String(order.user_id);
  const walletCents = Number(order.wallet_applied_usd_cents) || 0;
  const terms = storeCancellationTerms(order);
  const refundCents = terms?.refundCents ?? walletCents;
  const points = Number(order.points_discount_iqd) || 0;
  const out: D1PreparedStatement[] = [];
  const ledgerDinars = walletCents > 0 ? await walletLedgerDinarsReady(env.DB) : false;

  // A customer can approve a lower price after the cancel route reads the
  // order. That already returned part of the advance without changing stage
  // or status. Abort the entire cancellation if its money snapshot is stale.
  // The batch that cancels the order (it was not cancelled when the door read it)
  // also aborts when a return gave money or stock back meanwhile (Q7, row 319:
  // the doors ask `orderReturnMoved` first; this closes the race). A replay on an
  // order already cancelled is not fenced, and an order with no such return
  // reads exactly as before: the clause is true, the CASE unchanged.
  const cancelling = String(order.status ?? '') !== 'cancelled';
  out.push(env.DB.prepare(`UPDATE orders SET status=CASE WHEN status='cancelled'
    AND user_id=?2 AND wallet_applied_usd_cents=?3 AND points_discount_iqd=?4
    AND wallet_applied_iqd IS ?5 AND exchange_rate IS ?6
    ${terms ? `AND store_refund_fee_iqd IS ?7 AND (?3 = 0 OR EXISTS (
      SELECT 1 FROM wallet_transactions debit
       WHERE debit.user_id = ?2 AND debit.ref = ?1 AND debit.currency = 'USD'
         AND debit.type = 'withdrawal' AND debit.status = 'approved' AND debit.amount = ?3
         AND debit.amount_iqd = ?5 AND debit.exchange_rate_snapshot = ?6))` : ''}
    ${cancelling ? ` AND NOT ${returnMovedSql('?1')}` : ''}
    THEN status ELSE NULL END WHERE id=?1`)
    .bind(id, userId, walletCents, points, order.wallet_applied_iqd ?? null, order.exchange_rate ?? null, ...(terms ? [terms.refundFeeIqd] : [])));

  /**
   * Wallet money comes back by its own channel, as an approved credit that
   * reverses the debit posted at checkout (usdSpendStatement / the store
   * order's hold settlement).
   *
   * AND IT COMES BACK IN BOTH UNITS, WHICH IT DID NOT USED TO.
   *
   * THE BUG THIS CLOSES, measured end to end: a customer typed 50,000 د.ع and
   * read 50,000. They placed the printer order, whose debit records
   * `amount_iqd = 50,000` (migration 0108) — and recording it is what cancels
   * the six-dinar remainder of their own deposit, correctly, because that
   * remainder was spent. They cancelled the order. Every CENT came back and no
   * dinar did, so the balance read 49,994: six dinars LOWER than before they
   * shopped, permanently, and the same printer order was then refused for
   * being six dinars short. A cancel that leaves a customer poorer than not
   * ordering at all is the forbidden shape, and it was live.
   *
   * THE DINARS ARE COPIED FROM THE DEBITS, NOT RECOMPUTED. The subquery sums
   * `amount_iqd` over the USD debits filed against THIS order and takes the
   * rate recorded beside them, so:
   *   * a debit that recorded dinars is reversed by a credit recording the
   *     same dinars — the remainder it cancelled comes back, exactly;
   *   * a debit that recorded none (a store order settled from a hold, an
   *     escrow path) is reversed by a credit recording none — symmetric, and
   *     the remainder sum is untouched by either side;
   *   * NO RATE IS EVER INVENTED. `exchange_rate_snapshot` is read off the
   *     debit; a debit with no rate yields NULL and the pair is dropped
   *     together, because a dinar figure with no rate beside it is a claim no
   *     later reader could convert.
   * `MAX(...)` over the snapshot rather than an arbitrary pick: an order has
   * at most one USD wallet debit, and if a repair ever produced two, taking
   * the larger rate cannot make the refund claim more dinars than the debits
   * recorded (the dinars themselves are SUMmed, not derived from the rate).
   */
  if (refundCents > 0) {
    // MINUS what a customer-approved price cut already handed back (0140,
    // worker/lib/orderPriceAdjust.ts): those rows carry their own ref
    // (`order-price:<id>`) and `wallet_applied_usd_cents` already fell by
    // their cents, so the cancel returns the REST in both units — never the
    // same dinars twice.
    const refundDinarsSql = `((SELECT SUM(d.amount_iqd) FROM wallet_transactions d
            WHERE d.ref = ?2 AND d.user_id = ?3 AND d.currency = 'USD' AND d.type = 'withdrawal' AND d.status = 'approved'
              AND d.amount_iqd > 0 AND d.exchange_rate_snapshot > 0)
          - (SELECT COALESCE(SUM(CASE WHEN p.type = 'deposit' THEN p.amount_iqd ELSE -p.amount_iqd END), 0)
               FROM wallet_transactions p
              WHERE p.ref = 'order-price:' || ?2 AND p.user_id = ?3 AND p.currency = 'USD'
                AND p.status = 'approved' AND p.amount_iqd > 0))`;
    const refundRateSql = `(SELECT MAX(d.exchange_rate_snapshot) FROM wallet_transactions d
            WHERE d.ref = ?2 AND d.user_id = ?3 AND d.currency = 'USD' AND d.type = 'withdrawal' AND d.status = 'approved'
              AND d.amount_iqd > 0 AND d.exchange_rate_snapshot > 0)`;
    /**
     * PAID BEFORE THE ONE-TIME WALLET REBASE, REFUNDED AFTER IT: the order's
     * cents were counted at the legacy rate, the wallet now counts at U, so
     * they come back rescaled by legacy / U and recorded at U, with the dinars
     * the same cancel showed just before the rebase (`dinarsBeforeRebase`,
     * worker/lib/fx/officialRate.ts): the remaining cents (?9) read at L (?10)
     * plus the remainder the dinars carried at the debit's rate, never more
     * than the dinars still paid — the ledger's, and the order's own
     * `wallet_applied_iqd` (?11), which a price cut after the rebase lowers by
     * the dinars it cut while its row records fewer. Copying the dinars
     * overpaid D × (1 − L / R) for a debit taken at a rate R above L.
     * The payment's time is its wallet debit's (the order's when none is found).
     */
    const back = await refundCentsAcrossRebase(env.DB, refundCents, async () => {
      const debit = await env.DB.prepare(
        `SELECT MIN(created_at) AS at FROM wallet_transactions
          WHERE ref = ? AND user_id = ? AND currency = 'USD' AND type = 'withdrawal' AND status = 'approved'`
      ).bind(id, userId).first<{ at: string | null }>();
      return debit?.at ?? order.created_at;
    }, null);
    const rateSql = back.rescaled ? `CASE WHEN ${refundRateSql} IS NULL THEN NULL ELSE ?8 END` : refundRateSql;
    const dinarsSql = back.rescaled
      ? `(SELECT CASE WHEN x.d IS NULL OR x.r IS NULL THEN NULL
                 ELSE MIN(x.d, (?9 * ?10) / 100 + MAX(0, x.d - CAST((?9 * x.r) / 100 AS INTEGER))) END
            FROM (SELECT MIN(${refundDinarsSql}, COALESCE(?11, ${refundDinarsSql})) AS d, ${refundRateSql} AS r) x)`
      : refundDinarsSql;
    const paidIqd = Math.trunc(Number(order.wallet_applied_iqd) || 0);
    // The gross debit is fenced above. Only new community orders retain the
    // fee, in both wallet units. Direct payment has no approved debit here.
    const payoutSql = terms ? `MIN(${dinarsSql}, ${back.rescaled ? '?12' : '?8'})` : dinarsSql;
    out.push(
      env.DB.prepare(
        ledgerDinars
          ? `INSERT INTO wallet_transactions (id, user_id, type, currency, amount, status, note, ref, created_by, decided_at, amount_iqd, exchange_rate_snapshot)
         SELECT ?1, ?3, 'deposit', 'USD', CASE WHEN ${ORDER_IS_CANCELLED} THEN ?4 ELSE -1 END, 'approved', ?5, ?2, ?6, ?7,
                ${payoutSql}, ${rateSql}
          WHERE NOT EXISTS (SELECT 1 FROM wallet_transactions t WHERE t.id = ?1)`
          : `INSERT INTO wallet_transactions (id, user_id, type, currency, amount, status, note, ref, created_by, decided_at)
         SELECT ?1, ?3, 'deposit', 'USD', CASE WHEN ${ORDER_IS_CANCELLED} THEN ?4 ELSE -1 END, 'approved', ?5, ?2, ?6, ?7
          WHERE NOT EXISTS (SELECT 1 FROM wallet_transactions t WHERE t.id = ?1)`
      ).bind(
        `wtx_refund_${id}_usd`, id, userId, back.cents, `Refund for cancelled order ${id}`, createdBy, nowIso,
        ...(ledgerDinars && back.rescaled ? [back.rate, walletCents, back.legacyRate, paidIqd > 0 ? paidIqd : null] : []),
        ...(ledgerDinars && terms ? [terms.refundableIqd] : [])
      )
    );
    if (ledgerDinars) {
      // A previous partial price refund can leave the remaining cents worth
      // MORE than its remaining dinars (e.g. 2,143 cents vs 30,000 IQD).
      // walletDustIqdSql clamps each row's remainder at zero, so returning
      // those cents alone overcredits by two dinars. A zero-net-cent pair
      // records the missing negative remainder while returning every cent.
      // Both legs are deterministic and share the cancellation transaction.
      const extra = `CAST(r.amount*r.exchange_rate_snapshot/100 AS INTEGER)-r.amount_iqd`;
      const one = `CAST(r.exchange_rate_snapshot/100 AS INTEGER)`;
      for (const [suffix, type, dinars] of [
        ['rounding_in', 'deposit', one],
        ['rounding_out', 'withdrawal', `${one}+(${extra})`],
      ] as const) {
        out.push(env.DB.prepare(`INSERT INTO wallet_transactions
          (id,user_id,type,currency,amount,status,note,ref,created_by,decided_at,amount_iqd,exchange_rate_snapshot)
          SELECT ?1,?2,?3,'USD',1,'approved',?4,?5,?6,?7,${dinars},r.exchange_rate_snapshot
            FROM wallet_transactions r WHERE r.id=?8 AND r.status='approved'
              AND r.user_id=?2 AND r.amount_iqd>0 AND r.exchange_rate_snapshot>=100 AND (${extra})>0
              AND NOT EXISTS(SELECT 1 FROM wallet_transactions t WHERE t.id=?1)`)
          .bind(`wtx_refund_${id}_${suffix}`, userId, type, `Exact dinar cancellation rounding for order ${id}`,
            `order-cancel-rounding:${id}`, createdBy, nowIso, `wtx_refund_${id}_usd`));
      }
    }
  }
  // §4.4: points come back AS POINTS, never as cash, and the reservation
  // records that the redemption was given back.
  if (points > 0) {
    out.push(
      env.DB.prepare(
        `INSERT INTO wallet_transactions (id, user_id, type, currency, amount, status, note, ref, created_by, decided_at)
         SELECT ?1, ?3, 'deposit', 'POINT', CASE WHEN ${ORDER_IS_CANCELLED} THEN ?4 ELSE -1 END, 'approved', ?5, ?2, ?6, ?7
          WHERE NOT EXISTS (SELECT 1 FROM wallet_transactions t WHERE t.id = ?1)`
      ).bind(`wtx_refund_${id}_pts`, id, userId, points, `Points refund for cancelled order ${id}`, createdBy, nowIso),
      env.DB.prepare(
        `UPDATE points_reservations
            SET state = 'refunded', refunded_at = ?1
          WHERE order_id = ?2 AND state = 'committed' AND ${ORDER_IS_CANCELLED}`
      ).bind(nowIso, id)
    );
  }
  // §4.3: the pending accrual of a cancelled order is cancelled, never
  // released. Conditional on state='pending', so an accrual that somehow
  // already released is left to the reversal path instead of vanishing.
  out.push(
    env.DB.prepare(
      `UPDATE points_accruals
          SET state = 'cancelled', cancelled_at = ?1, reason = 'order_cancelled'
        WHERE order_id = ?2 AND state = 'pending' AND ${ORDER_IS_CANCELLED}`
    ).bind(nowIso, id)
  );
  // §17 decision 4: a genuinely cancelled order gives its offer slot back —
  // unless it carries a mystery allocation, in which case it never does. The
  // statement is fenced on `status = 'cancelled'` exactly like the refunds
  // above, so a flip that did not land releases nothing.
  out.push(releaseOrderRedemptionsStatement(env.DB, id, nowIso));

  // THE FENCE. `status` is NOT NULL: when the flip did not land, this writes
  // NULL into it and the constraint aborts the whole batch; when it did, the
  // column is rewritten to its own value and nothing changes.
  if (await operationsInstalled(env.DB)) {
    const advance = await env.DB.prepare(`SELECT SUM(l.debit_iqd) AS amount FROM accounting_lines l JOIN accounting_entries e ON e.id=l.entry_id WHERE e.event_key=? AND l.account_code='2200'`).bind(`wallet-advance:${id}`).first<{amount:number|null}>();
    if (advance?.amount && !await env.DB.prepare('SELECT id FROM accounting_entries WHERE event_key=?').bind(`cancel-wallet:${id}`).first()) {
      out.push(...journalPlan(env.DB,{key:`cancel-wallet:${id}`,day:baghdadDay(new Date(nowIso)),title:'إرجاع دفعة المحفظة لطلب ملغى',source:'order_cancel',sourceId:id},[{account:'2300',debit:advance.amount},{account:'2200',credit:advance.amount}]).statements);
    }
  }
  out.push(
    env.DB.prepare(
      `UPDATE orders SET status = CASE WHEN status = 'cancelled' THEN status ELSE NULL END WHERE id = ?1`
    ).bind(id)
  );
  return out;
}
