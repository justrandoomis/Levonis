/**
 * THE BOOKS' OWN CHECKS — automated consistency checks over the money (the owner's brief, 2026-11-12, part 4:
 * «reconciliation, and automated consistency checks … all financial calculations must remain accurate and traceable»;
 * it carries the checks step 6 B planned for the accounting page, D:/lv-tmp/fin/plan-step6-addendum.md).
 *
 * Each check is one read that should find nothing. What it finds is counted, its money totalled where it is money, and its
 * first rows named, so the owner can open them. Two kinds:
 *   'error'    the books disagree with themselves — a journal entry whose debits are not its credits, a posting that
 *              failed, more cash recorded on an order than was due, a delivered order with no day, a staff payment shared
 *              out beyond its amount. Never right; each one is a fault to fix.
 *   'warning'  something the books do not settle on their own and the owner should look at — a delivered order whose sale
 *              never reached the journal, an order cancelled after delivery whose sale is still in it (DECISIONS row 318
 *              reverses those), an order walked back after delivery, cash recorded on an order since cancelled, a month
 *              that cannot close while costs wait, an expense linked to an order that will never count it, cash the courier has held
 *              for over two weeks, a courier transfer not checked against the courier's statement for a week (DECISIONS row 332).
 *
 * ONE ROUND TRIP. Every check is wrapped the same way (count, total, the first five ids) and the whole set is one D1 batch
 * of reads, so the page and the daily alert (financeChecksAlert.ts) cost the same few hundred milliseconds whatever they
 * find. A check reads only tables migration 0162 or earlier created, so it runs on every database this code runs on —
 * except one that names the newer table it `needs`: it runs once that table exists (one more read to look).
 */

import { COURIER_OVERDUE_DAYS, COURIER_UNCHECKED_DAYS, courierDueSql, courierParcelSql } from './courierCollections';
import { SYSTEM_EXPENSE_CATEGORIES } from './systemExpenses';

/** An expense one of the system's writers made: it is held by its source row (the promotion, an order's cost, a collection,
 *  a courier transfer's fee, a claim's cost). Migration 0264 stamps the same rows `source = 'system'`. */
const systemWrittenSql = (e: string) => `(EXISTS (SELECT 1 FROM finance_monthly_promotions p WHERE p.expense_id = ${e}.id)
  OR EXISTS (SELECT 1 FROM finance_order_costs c WHERE c.expense_id = ${e}.id)
  OR EXISTS (SELECT 1 FROM finance_collections k WHERE k.expense_id = ${e}.id)
  OR EXISTS (SELECT 1 FROM courier_remittance_fees f WHERE f.expense_id = ${e}.id)
  OR EXISTS (SELECT 1 FROM courier_remittance_undone u WHERE u.expense_id = ${e}.id)
  OR EXISTS (SELECT 1 FROM service_claim_costs s WHERE s.expense_id = ${e}.id))`;
const systemCategoriesSql = SYSTEM_EXPENSE_CATEGORIES.map((id) => `'${id}'`).join(',');

/**
 * HOW LONG MONEY MAY WAIT UNRECORDED (money-fix stage F4, finding G47; the owner accepted the recommended days on the
 * money page, 2026-12-13, DECISIONS row 401). A delivered order's cash at the door, or Gini's bank transfer, that no
 * collection has recorded this many days after delivery is listed for a look. The courier's own parcels keep their
 * 14 days (COURIER_OVERDUE_DAYS, DECISIONS row 332).
 */
export const PICKUP_CASH_DAYS = 3;
export const PERSONAL_CASH_DAYS = 7;
export const VIP_CASH_DAYS = 7;
export const GINI_BANK_DAYS = 14;

/**
 * WHERE THE AGE CHECKS START (DECISIONS row 401): the day these checks shipped, a Baghdad day. Orders delivered before it
 * are the opening position — some of their cash was never recorded and, in a month the owner has closed, can no longer be
 * recorded there — so the age checks would list them for ever and the daily word, whose signature holds the counts, would
 * be sent again almost every day. The age checks count only orders delivered from this day on, in a month still open;
 * the older or closed ones are listed once by `unrecorded_cash_opening`, a review-only check the daily word leaves out.
 * `runFinanceChecks` takes another day (`unrecordedSince`) for tests.
 */
export const UNRECORDED_CASH_SINCE = '2026-12-14';
/** In a check's SQL, the first instant the age checks count (Baghdad midnight of UNRECORDED_CASH_SINCE, as an ISO instant). */
const SINCE_TOKEN = '{since}';
const sinceInstant = (day: string) => new Date(`${day}T00:00:00+03:00`).toISOString();
/** The order's delivery is the age checks': on or after the start, in a month not closed (accounting_periods, by Baghdad month). */
const recordableSql = (o: string) => `${o}.delivered_at>='${SINCE_TOKEN}'
        AND NOT EXISTS (SELECT 1 FROM accounting_periods ap WHERE ap.month=strftime('%Y-%m',julianday(${o}.delivered_at)+0.125))`;
/** The door cash of a pickup, personal or VIP delivery not yet recorded (the courier's parcels have their own checks). */
const DOOR_METHODS = "('pickup','personal','vip')";
/** Gini's money not yet recorded at the bank: what Gini paid less its refunds less bank collections. */
const giniUnrecordedSql = (o: string) => `(COALESCE(${o}.gini_paid_iqd,0)
          -COALESCE((SELECT SUM(r.refund_iqd) FROM finance_refund_facts r WHERE r.order_id=${o}.id AND r.channel='gini'),0)
          -COALESCE((SELECT SUM(fc.amount_iqd) FROM finance_collections fc WHERE fc.order_id=${o}.id AND fc.payer='bank'),0))`;

/**
 * AN APPROVED CORRECTION IS EXPLAINED (money-fix F5, DECISIONS row 402): the owner approved it, and its row in
 * finance_corrections names its kind, its person or contract, its accounts and its reason. The people-ledger checks leave
 * its journal lines out of BOTH sides — as if put on the person or contract it names and counted in their ledger too — so
 * a fix the owner approved never rings the daily alarm, and everything else is compared as before. `st`/`sid`: the
 * entry's source (a reversal stands for the entry it reverses). A 'correction' entry with no approved row is not explained.
 */
const approvedCorrectionSql = (st: string, sid: string) => `(${st}='correction' AND EXISTS (SELECT 1 FROM finance_corrections fc WHERE fc.id=${sid} AND fc.state='approved'))`;
/** A journal entry with the source it stands for: a reversal stands for the entry it reverses. */
const entrySourcesSql = `SELECT e.id AS entry_id,COALESCE(o.source_type,e.source_type) AS st,COALESCE(o.source_id,e.source_id) AS sid,
    COALESCE(o.event_key,e.event_key) AS ek FROM accounting_entries e LEFT JOIN accounting_entries o ON o.id=e.reversal_of WHERE e.state='posted'`;
/** An order's door cash not yet recorded by a collection, for one delivery method, older than `days`. */
const doorCashSql = (method: string, days: number) => `SELECT o.id AS id, ${courierDueSql('o')} AS amount FROM orders o
      WHERE o.seller_type='levonis' AND o.status='delivered' AND o.delivery_method_id='${method}' AND ${courierDueSql('o')} > 0
        AND julianday('{now}') - julianday(o.delivered_at) > ${days} AND ${recordableSql('o')}`;
/** The reason class of a 2990 posting, by the field of the order correction it carries (DECISIONS row 401). */
export const SETTLEMENT_2990_CLASSES = {
  net_goods_iqd: 'price', cogs_iqd: 'goods_cost', shipping_iqd: 'delivery_income', cod_tax_iqd: 'delivery_income',
  courier_fee_iqd: 'fees', payment_fee_iqd: 'fees', manual_direct_iqd: 'direct_cost',
} as const;
export type Settlement2990Class = (typeof SETTLEMENT_2990_CLASSES)[keyof typeof SETTLEMENT_2990_CLASSES] | 'correction' | 'unexplained';
const settlementClassSql = (field: string) => `CASE ${field} ${Object.entries(SETTLEMENT_2990_CLASSES).map(([f, c]) => `WHEN '${f}' THEN '${c}'`).join(' ')} END`;
/** A wage row's effective amount (the recorded amount and every adjustment; a cost still waiting counts 0). */
const effectiveCostSql = (c: string) => `COALESCE(${c}.amount_iqd+COALESCE((SELECT SUM(ca.delta_iqd) FROM finance_cost_adjustments ca WHERE ca.cost_id=${c}.id),0),0)`;

export type FinanceCheckKey =
  | 'journal_unbalanced'
  | 'posting_errors'
  | 'collections_over_due'
  | 'undated_delivered'
  | 'staff_payment_overallocated'
  | 'delivered_without_sale'
  | 'cancelled_after_delivery_in_journal'
  | 'walk_backs'
  | 'cash_on_cancelled'
  | 'pending_cost_months'
  | 'expenses_counting_nowhere'
  | 'courier_money_overdue'
  | 'courier_transfers_unchecked'
  | 'promotion_linked_to_order'
  | 'manual_system_category_expenses'
  | 'staff_ledger_vs_journal'
  | 'investor_profit_vs_journal'
  | 'investor_capital_vs_journal'
  | 'withdrawal_payments_mismatch'
  | 'pickup_cash_unrecorded'
  | 'personal_cash_unrecorded'
  | 'vip_cash_unrecorded'
  | 'gini_bank_unrecorded'
  | 'settlement_2990_unexplained'
  | 'costs_on_ended_orders'
  | 'nightly_recompute_mismatch'
  | 'unrecorded_cash_opening';

export type FinanceCheckSeverity = 'error' | 'warning';

/** What each check selects: one row per thing found, its id and, where it is money, its amount. */
interface FinanceCheckSpec {
  key: FinanceCheckKey;
  severity: FinanceCheckSeverity;
  /** Whether `amount` is dinars (a total worth showing) or a plain count. */
  money: boolean;
  sql: string;
  /** The table(s) a newer migration created: the check runs only once they all exist. */
  needs?: string | readonly string[];
  /** For the owner to review on the page only: the daily word leaves it out (money-fix F4, DECISIONS row 401). */
  review?: true;
}
/** In a check's SQL, the moment the run is for (an ISO instant): the page, the morning word and a test agree on what is old. */
const NOW_TOKEN = '{now}';

/** The order of the list on the page: the faults first, then what to look at. */
export const FINANCE_CHECKS: readonly FinanceCheckSpec[] = [
  {
    key: 'journal_unbalanced',
    severity: 'error',
    money: true,
    sql: `SELECT e.id AS id, ABS(SUM(l.debit_iqd) - SUM(l.credit_iqd)) AS amount
      FROM accounting_entries e JOIN accounting_lines l ON l.entry_id = e.id
      WHERE e.state = 'posted' GROUP BY e.id HAVING SUM(l.debit_iqd) <> SUM(l.credit_iqd)`,
  },
  {
    key: 'posting_errors',
    severity: 'error',
    money: false,
    sql: `SELECT COALESCE(p.order_id, p.event_key) AS id, NULL AS amount FROM finance_posting_errors p`,
  },
  {
    // The door's own limits (POST /collections): at the door, what was due on delivery; at the bank, what Gini paid less its refunds.
    key: 'collections_over_due',
    severity: 'error',
    money: true,
    sql: `WITH c AS (SELECT order_id, SUM(CASE WHEN payer = 'bank' THEN amount_iqd ELSE 0 END) AS bank,
          SUM(CASE WHEN payer <> 'bank' THEN amount_iqd ELSE 0 END) AS door FROM finance_collections GROUP BY order_id),
        r AS (SELECT order_id, SUM(refund_iqd) AS gini FROM finance_refund_facts WHERE channel = 'gini' GROUP BY order_id)
      SELECT o.id AS id, MAX(c.door - COALESCE(o.due_on_delivery_iqd, 0), c.bank - (COALESCE(o.gini_paid_iqd, 0) - COALESCE(r.gini, 0)), 0) AS amount
      FROM c JOIN orders o ON o.id = c.order_id LEFT JOIN r ON r.order_id = o.id
      WHERE c.door > COALESCE(o.due_on_delivery_iqd, 0) OR c.bank > COALESCE(o.gini_paid_iqd, 0) - COALESCE(r.gini, 0)`,
  },
  {
    key: 'undated_delivered',
    severity: 'error',
    money: true,
    sql: `SELECT o.id AS id, o.total_iqd AS amount FROM orders o
      WHERE o.seller_type = 'levonis' AND o.status = 'delivered' AND date(o.delivered_at, '+3 hours') IS NULL`,
  },
  {
    key: 'staff_payment_overallocated',
    severity: 'error',
    money: true,
    sql: `SELECT p.id AS id, SUM(a.amount_iqd) - p.amount_iqd AS amount
      FROM finance_staff_payments p JOIN finance_payment_allocations a ON a.payment_id = p.id
      GROUP BY p.id HAVING SUM(a.amount_iqd) > p.amount_iqd`,
  },
  {
    // Since the journal's first sale only: orders delivered before the books existed were never posted, and are not news.
    key: 'delivered_without_sale',
    severity: 'warning',
    money: true,
    sql: `SELECT o.id AS id, o.total_iqd AS amount FROM orders o
      WHERE o.seller_type = 'levonis' AND o.status = 'delivered' AND o.total_iqd > 0
        AND date(o.delivered_at, '+3 hours') >= (SELECT MIN(entry_day) FROM accounting_entries WHERE event_key >= 'sale:' AND event_key < 'sale;')
        AND NOT EXISTS (SELECT 1 FROM accounting_entries s WHERE s.event_key IN ('sale:' || o.id, 'membership-sale:' || o.id) AND s.state = 'posted')
        AND NOT EXISTS (SELECT 1 FROM finance_posting_errors p WHERE p.order_id = o.id)`,
  },
  {
    key: 'cancelled_after_delivery_in_journal',
    severity: 'warning',
    money: true,
    sql: `SELECT o.id AS id, o.total_iqd AS amount FROM orders o
      WHERE o.seller_type = 'levonis' AND o.status = 'cancelled' AND COALESCE(o.delivered_at, '') <> ''
        AND EXISTS (SELECT 1 FROM accounting_entries s WHERE s.event_key IN ('sale:' || o.id, 'membership-sale:' || o.id) AND s.state = 'posted'
          AND NOT EXISTS (SELECT 1 FROM accounting_entries r WHERE r.reversal_of = s.id))`,
  },
  {
    key: 'walk_backs',
    severity: 'warning',
    money: true,
    sql: `SELECT o.id AS id, o.total_iqd AS amount FROM orders o
      WHERE o.seller_type = 'levonis' AND COALESCE(o.delivered_at, '') <> '' AND o.status NOT IN ('delivered', 'cancelled')`,
  },
  {
    key: 'cash_on_cancelled',
    severity: 'warning',
    money: true,
    sql: `SELECT c.order_id AS id, SUM(c.amount_iqd) AS amount FROM finance_collections c JOIN orders o ON o.id = c.order_id
      WHERE o.status = 'cancelled' GROUP BY c.order_id`,
  },
  {
    key: 'pending_cost_months',
    severity: 'warning',
    money: false,
    sql: `SELECT substr(cost_day, 1, 7) AS id, NULL AS amount FROM finance_order_costs WHERE state = 'pending_cost' GROUP BY substr(cost_day, 1, 7)`,
  },
  {
    // Linked to an order its profit never reads: cancelled, a store's own, or delivered with no day (step 5 kept them out of
    // every figure; DECISIONS row 317). Named here so no expense goes missing without the owner seeing it.
    key: 'expenses_counting_nowhere',
    severity: 'warning',
    money: true,
    sql: `SELECT e.id AS id, e.amount_iqd AS amount FROM operating_expenses e
        JOIN finance_expense_links l ON l.expense_id = e.id JOIN orders o ON o.id = l.order_id
      WHERE e.voided_at IS NULL AND (o.status = 'cancelled' OR o.seller_type <> 'levonis'
        OR (o.status = 'delivered' AND date(o.delivered_at, '+3 hours') IS NULL))`,
  },
  {
    // Cash the courier collected at the door over two weeks ago that no transfer has paid yet (DECISIONS row 332): a
    // transfer not recorded, or money Al-Zaeem still owes. Before the one-time opening, every older parcel is here.
    key: 'courier_money_overdue',
    severity: 'warning',
    money: true,
    sql: `SELECT o.id AS id, ${courierDueSql('o')} AS amount FROM orders o
      WHERE ${courierParcelSql('o')} AND ${courierDueSql('o')} > 0
        AND julianday('{now}') - julianday(o.delivered_at) > ${COURIER_OVERDUE_DAYS}`,
  },
  {
    // A transfer recorded over a week ago and never checked against Al-Zaeem's own statement; an undone one waits for
    // nothing (DECISIONS row 338: its table comes with migration 0233, which needs 0232's).
    key: 'courier_transfers_unchecked',
    severity: 'warning',
    money: true,
    needs: 'courier_remittance_voids',
    sql: `SELECT r.id AS id, r.amount_iqd AS amount FROM courier_remittances r
      WHERE r.state = 'received' AND julianday('{now}') - julianday(r.created_at) > ${COURIER_UNCHECKED_DAYS}
        AND NOT EXISTS (SELECT 1 FROM courier_remittance_voids v WHERE v.remittance_id = r.id)`,
  },
  {
    // The month's promotion linked to an order (G51, DECISIONS row 395): the link door has refused it since step 5 (row 317),
    // but a link made before that counts twice — in the month's promotion and again in that order's costs, which its staff
    // and investor shares read too. Listed for the owner's decision per row; nothing is unlinked on its own.
    key: 'promotion_linked_to_order',
    severity: 'error',
    money: true,
    needs: 'finance_monthly_promotions',
    sql: `SELECT e.id AS id, e.amount_iqd AS amount FROM operating_expenses e JOIN finance_expense_links l ON l.expense_id = e.id
      WHERE e.voided_at IS NULL AND l.order_id IS NOT NULL
        AND (EXISTS (SELECT 1 FROM finance_monthly_promotions p WHERE p.expense_id = e.id) OR e.category_id = 'exp_owner_marketing')`,
  },
  {
    // An expense typed by hand under a category only the system writes (G52, owner D44, DECISIONS row 395): the entry doors
    // refuse it since this release, and one entered before reads as ordinary shared overhead, not as what its name says.
    key: 'manual_system_category_expenses',
    severity: 'warning',
    money: true,
    needs: 'service_claim_costs',
    sql: `SELECT e.id AS id, e.amount_iqd AS amount FROM operating_expenses e
      WHERE e.voided_at IS NULL AND e.category_id IN (${systemCategoriesSql}) AND NOT ${systemWrittenSql('e')}`,
  },
  {
    // INV-6 (money-fix F4, findings G58 and G99): per staff record, the journal's 2100 (owed to staff) less its 1400 (staff
    // advances) against the people ledger — effective wages less what was paid against them less the open advance. Each
    // 2100/1400 line is put on its person by the writer that made it (an order cost, a wage adjustment, a payment or
    // advance, an advance set against wages, a wage settlement, a withdrawal payout through its wd: staff payments); a
    // line no writer explains (a hand journal entry, G99) is the 'unattributed' row.
    key: 'staff_ledger_vs_journal',
    severity: 'error',
    money: true,
    needs: ['finance_staff_settlements', 'finance_corrections'],
    sql: `WITH src AS (${entrySourcesSql}),
      jl AS (SELECT s.entry_id,s.st,s.sid,s.ek,
          SUM(CASE WHEN l.account_code='2100' THEN l.credit_iqd-l.debit_iqd ELSE 0 END)-SUM(CASE WHEN l.account_code='1400' THEN l.debit_iqd-l.credit_iqd ELSE 0 END) AS net
        FROM src s JOIN accounting_lines l ON l.entry_id=s.entry_id WHERE l.account_code IN ('2100','1400') AND NOT ${approvedCorrectionSql('s.st', 's.sid')} GROUP BY s.entry_id),
      -- One join, one CASE per writer (live D1 refuses a compound SELECT of more than 5 terms): a line is put on the person of
      -- the row its writer names; a withdrawal payout, on each wd: staff payment it made, a line per person.
      att AS (SELECT staff_id,net FROM (SELECT COALESCE(c.staff_id,ac.staff_id,p.staff_id,s2.staff_id,t.staff_id,wp.staff_id) AS staff_id,
          CASE WHEN wp.id IS NOT NULL THEN (CASE WHEN j.net<0 THEN -wp.amount_iqd ELSE wp.amount_iqd END) ELSE j.net END AS net
        FROM jl j
        LEFT JOIN finance_order_costs c ON j.st IN ('order_cost','cost_reversal') AND c.id=j.sid
        LEFT JOIN finance_cost_adjustments a ON j.st='finance_cost_adjustment' AND a.id=j.sid
        LEFT JOIN finance_order_costs ac ON ac.id=a.cost_id
        LEFT JOIN finance_staff_payments p ON j.st='staff_payment' AND p.id=j.sid
        LEFT JOIN finance_advance_settlements s2 ON j.st='advance_settlement' AND s2.id=j.sid
        LEFT JOIN finance_staff_settlements t ON j.st='finance_staff_settlement' AND t.id=j.sid
        LEFT JOIN finance_staff_payments wp ON j.st='finance_withdrawal' AND j.ek LIKE 'earnings-withdrawal:%' AND wp.id='wd:'||substr(j.ek,21)||':'||wp.staff_id)
        WHERE staff_id IS NOT NULL),
      per AS (SELECT staff_id,SUM(net) AS j FROM att GROUP BY staff_id),
      led AS (SELECT s.id AS staff_id,
          COALESCE((SELECT SUM(${effectiveCostSql('c')}) FROM finance_order_costs c WHERE c.staff_id=s.id AND c.state<>'reversed'),0)
          -COALESCE((SELECT SUM(pa.amount_iqd) FROM finance_payment_allocations pa JOIN finance_order_costs c ON c.id=pa.cost_id WHERE c.staff_id=s.id AND c.state<>'reversed'),0)
          -COALESCE((SELECT SUM(p.amount_iqd-COALESCE((SELECT SUM(a.amount_iqd) FROM finance_payment_allocations a WHERE a.payment_id=p.id),0)) FROM finance_staff_payments p WHERE p.staff_id=s.id AND p.kind='advance'),0) AS net
        FROM finance_staff s)
      SELECT l.staff_id AS id,ABS(COALESCE(p.j,0)-l.net) AS amount FROM led l LEFT JOIN per p ON p.staff_id=l.staff_id WHERE COALESCE(p.j,0)<>l.net
      UNION ALL SELECT 'unattributed' AS id,ABS(t.n-t.a) AS amount FROM (SELECT COALESCE((SELECT SUM(net) FROM jl),0) AS n,COALESCE((SELECT SUM(net) FROM att),0) AS a) t WHERE t.n<>t.a`,
  },
  {
    // INV-6: per investment agreement, the journal's 2450 (investor profit owed) — its profit postings less the payouts of
    // its profit — against the people ledger's profit accrued less paid. A 2450 line no writer explains is 'unattributed'.
    key: 'investor_profit_vs_journal',
    severity: 'error',
    money: true,
    needs: ['finance_withdrawal_payment_lines', 'finance_corrections'],
    sql: `WITH src AS (${entrySourcesSql}),
      jl AS (SELECT s.entry_id,s.st,s.sid,s.ek,SUM(l.credit_iqd-l.debit_iqd) AS net FROM src s JOIN accounting_lines l ON l.entry_id=s.entry_id
        WHERE l.account_code='2450' AND NOT ${approvedCorrectionSql('s.st', 's.sid')} GROUP BY s.entry_id),
      att AS (SELECT j.sid AS contract_id,j.net FROM jl j WHERE j.st='investor' AND j.ek LIKE 'investor-profit:%'
        UNION ALL SELECT substr(pl.source_id,11) AS contract_id,CASE WHEN j.net<0 THEN -pl.amount_iqd ELSE pl.amount_iqd END FROM jl j
          JOIN finance_withdrawal_payment_lines pl ON pl.payment_id=substr(j.ek,21) AND pl.source_kind='investor_profit'
          WHERE j.st='finance_withdrawal' AND j.ek LIKE 'earnings-withdrawal:%'),
      per AS (SELECT contract_id,SUM(net) AS j FROM att GROUP BY contract_id),
      led AS (SELECT e.contract_id,e.accrued_iqd-COALESCE((SELECT SUM(a.paid_iqd) FROM finance_withdrawal_allocations a WHERE a.source_kind='investor_profit' AND a.source_id=e.id),0) AS net
        FROM finance_investor_earnings e WHERE e.kind='investor_profit'),
      ids AS (SELECT contract_id FROM led UNION SELECT contract_id FROM per)
      SELECT i.contract_id AS id,ABS(COALESCE(p.j,0)-COALESCE(l.net,0)) AS amount FROM ids i LEFT JOIN led l ON l.contract_id=i.contract_id LEFT JOIN per p ON p.contract_id=i.contract_id
        WHERE COALESCE(p.j,0)<>COALESCE(l.net,0)
      UNION ALL SELECT 'unattributed' AS id,ABS(t.n-t.a) AS amount FROM (SELECT COALESCE((SELECT SUM(net) FROM jl),0) AS n,COALESCE((SELECT SUM(net) FROM att),0) AS a) t WHERE t.n<>t.a`,
  },
  {
    // INV-6: the journal's 3100 (investor capital) against the capital the investors are owed — funded into agreements,
    // plus a funded purchase's surplus given back to its investor, less the capital losses booked, less what was paid out.
    key: 'investor_capital_vs_journal',
    severity: 'error',
    money: true,
    needs: ['purchase_investor_receipts', 'finance_corrections'],
    sql: `WITH j AS (SELECT COALESCE(SUM(l.credit_iqd-l.debit_iqd),0) AS n FROM accounting_lines l JOIN accounting_entries e ON e.id=l.entry_id
          LEFT JOIN accounting_entries o ON o.id=e.reversal_of
          WHERE e.state='posted' AND l.account_code='3100' AND NOT ${approvedCorrectionSql('COALESCE(o.source_type,e.source_type)', 'COALESCE(o.source_id,e.source_id)')}),
        owed AS (SELECT COALESCE((SELECT SUM(amount_iqd) FROM investor_finance_events WHERE kind='funding'),0)
          +COALESCE((SELECT SUM(amount_iqd-allocated_iqd) FROM purchase_investor_receipts),0)
          -COALESCE((SELECT SUM(amount_iqd) FROM investor_capital_losses),0)
          -COALESCE((SELECT SUM(paid_iqd) FROM finance_withdrawal_allocations WHERE source_kind='investor_capital'),0) AS n)
      SELECT 'capital' AS id,ABS(j.n-owed.n) AS amount FROM j,owed WHERE j.n<>owed.n`,
  },
  {
    // INV-6: a withdrawal's allocations add up to its amount; what they say was paid, what its payments paid and its own
    // paid figure agree; and each payment's lines add up to the payment (payments from before migration 0167 have no lines).
    key: 'withdrawal_payments_mismatch',
    severity: 'error',
    money: true,
    needs: 'finance_withdrawal_payment_lines',
    sql: `WITH a AS (SELECT withdrawal_id,SUM(amount_iqd) AS amount,SUM(paid_iqd) AS paid FROM finance_withdrawal_allocations GROUP BY withdrawal_id),
        p AS (SELECT withdrawal_id,SUM(amount_iqd) AS amount FROM finance_withdrawal_payments GROUP BY withdrawal_id),
        pl AS (SELECT wp.withdrawal_id,SUM(ABS(x.lines-wp.amount_iqd)) AS gap FROM finance_withdrawal_payments wp
          JOIN (SELECT payment_id,SUM(amount_iqd) AS lines FROM finance_withdrawal_payment_lines GROUP BY payment_id) x ON x.payment_id=wp.id GROUP BY wp.withdrawal_id)
      SELECT w.id AS id,MAX(ABS(COALESCE(a.amount,0)-w.amount_iqd),ABS(COALESCE(a.paid,0)-w.paid_iqd),ABS(COALESCE(p.amount,0)-w.paid_iqd),COALESCE(pl.gap,0)) AS amount
      FROM finance_withdrawals w LEFT JOIN a ON a.withdrawal_id=w.id LEFT JOIN p ON p.withdrawal_id=w.id LEFT JOIN pl ON pl.withdrawal_id=w.id
      WHERE COALESCE(a.amount,0)<>w.amount_iqd OR COALESCE(a.paid,0)<>w.paid_iqd OR COALESCE(p.amount,0)<>w.paid_iqd OR COALESCE(pl.gap,0)<>0`,
  },
  {
    // G47 (DECISIONS row 401): cash a customer paid at the store pickup that no collection has recorded after 3 days.
    key: 'pickup_cash_unrecorded',
    severity: 'warning',
    money: true,
    sql: doorCashSql('pickup', PICKUP_CASH_DAYS),
  },
  {
    key: 'personal_cash_unrecorded',
    severity: 'warning',
    money: true,
    sql: doorCashSql('personal', PERSONAL_CASH_DAYS),
  },
  {
    // VIP parcels are outside the courier's controls until money-fix F8 (G13): their own 7 days here.
    key: 'vip_cash_unrecorded',
    severity: 'warning',
    money: true,
    sql: doorCashSql('vip', VIP_CASH_DAYS),
  },
  {
    // Gini's bank transfer (what Gini paid less its refunds) no bank collection has recorded, 14 days after the later of
    // the delivery and Gini's receipt.
    key: 'gini_bank_unrecorded',
    severity: 'warning',
    money: true,
    sql: `SELECT id,amount FROM (SELECT o.id AS id,${giniUnrecordedSql('o')} AS amount,
          julianday('{now}')-MAX(julianday(o.delivered_at),COALESCE(julianday(o.gini_received_at),0)) AS age
        FROM orders o WHERE o.seller_type='levonis' AND o.status='delivered' AND COALESCE(o.gini_paid_iqd,0)>0 AND ${recordableSql('o')})
      WHERE amount>0 AND age>${GINI_BANK_DAYS}`,
  },
  {
    // The opening position of the four checks above (UNRECORDED_CASH_SINCE): door cash or Gini money still unrecorded on
    // an order delivered before the start, or in a closed month — whatever its age. Listed for the owner to review once;
    // `review`: the daily word leaves it out, so an opening that cannot change does not re-send it.
    key: 'unrecorded_cash_opening',
    severity: 'warning',
    review: true,
    money: true,
    sql: `SELECT id,amount FROM (SELECT o.id AS id,
          (CASE WHEN o.delivery_method_id IN ${DOOR_METHODS} THEN MAX(${courierDueSql('o')},0) ELSE 0 END)
          +MAX(${giniUnrecordedSql('o')},0) AS amount
        FROM orders o WHERE o.seller_type='levonis' AND o.status='delivered' AND COALESCE(o.delivered_at,'')<>'' AND NOT (${recordableSql('o')}))
      WHERE amount>0`,
  },
  {
    // G98 (DECISIONS row 401): every 2990 line is the other side of an order correction, and its field is its reason
    // class (settlement2990Statement). A 2990 line no correction explains — a hand entry — is listed by its entry. An
    // approved corrections-desk correction (F5, DECISIONS row 402) is its own class, 'correction'.
    key: 'settlement_2990_unexplained',
    severity: 'warning',
    money: true,
    needs: ['finance_workspace_postings', 'finance_corrections'],
    sql: `SELECT e.id AS id,ABS(SUM(l.credit_iqd-l.debit_iqd)) AS amount FROM accounting_entries e JOIN accounting_lines l ON l.entry_id=e.id
      LEFT JOIN accounting_entries o ON o.id=e.reversal_of
      WHERE e.state='posted' AND l.account_code='2990'
        AND NOT EXISTS (SELECT 1 FROM finance_workspace_postings p WHERE p.journal_id=COALESCE(e.reversal_of,e.id) AND ${settlementClassSql('p.field')} IS NOT NULL)
        AND NOT ${approvedCorrectionSql('COALESCE(o.source_type,e.source_type)', 'COALESCE(o.source_id,e.source_id)')}
      GROUP BY e.id`,
  },
  {
    // DECISIONS row 318 Q6(b), uncertain finding G23: an order cancelled after delivery counts in no period, so the costs
    // left on it — its wages and other order costs still in force, and its collection fees — are named here.
    key: 'costs_on_ended_orders',
    severity: 'warning',
    money: true,
    needs: 'finance_cost_adjustments',
    sql: `SELECT id,amount FROM (SELECT o.id AS id,
          COALESCE((SELECT SUM(${effectiveCostSql('c')}) FROM finance_order_costs c WHERE c.order_id=o.id AND c.state<>'reversed'),0)
          +COALESCE((SELECT SUM(fc.fee_iqd) FROM finance_collections fc WHERE fc.order_id=o.id),0) AS amount
        FROM orders o WHERE o.seller_type='levonis' AND o.status='cancelled' AND COALESCE(o.delivered_at,'')<>'')
      WHERE amount>0`,
  },
  {
    // INV-9 (DECISIONS row 401): the last finished nightly recompute (financeRecompute.ts) found an order whose figure on
    // the screens is not what its raw rows give today. A difference with a known cause a later stage fixes is not news.
    key: 'nightly_recompute_mismatch',
    severity: 'warning',
    money: true,
    needs: 'finance_recompute_diffs',
    sql: `SELECT d.order_id AS id,SUM(ABS(COALESCE(d.recomputed_iqd,0)-COALESCE(d.shown_iqd,0))) AS amount FROM finance_recompute_diffs d
      WHERE d.run_id=(SELECT id FROM finance_recompute_runs WHERE finished_at IS NOT NULL ORDER BY started_at DESC,id DESC LIMIT 1)
        AND d.known_stage IS NULL AND d.figure NOT LIKE 'unchecked%' GROUP BY d.order_id`,
  },
];

export interface FinanceCheckResult {
  key: FinanceCheckKey;
  severity: FinanceCheckSeverity;
  count: number;
  /** The found rows' money in dinars, or null for a check that counts things that are not money. */
  amount_iqd: number | null;
  /** The first five ids found (orders, entries, payments, expenses, months), in id order. */
  sample: string[];
  /** A review-only check: shown on the page, left out of the daily word. */
  review?: boolean;
}

export interface FinanceChecksReport {
  checked_at: string;
  /** No error-kind check found anything. */
  ok: boolean;
  checks: FinanceCheckResult[];
}

export const SAMPLE_SIZE = 5;

const wrapped = (sql: string) => `WITH q AS (${sql})
  SELECT (SELECT COUNT(*) FROM q) AS n, (SELECT SUM(amount) FROM q) AS total,
    (SELECT json_group_array(id) FROM (SELECT CAST(id AS TEXT) AS id FROM q ORDER BY id LIMIT ${SAMPLE_SIZE})) AS sample`;

/** Every check, one batch of reads. */
export async function runFinanceChecks(db: D1Database, now = new Date(), opts: { unrecordedSince?: string } = {}): Promise<FinanceChecksReport> {
  const since = sinceInstant(opts.unrecordedSince ?? UNRECORDED_CASH_SINCE);
  const needsOf = (c: FinanceCheckSpec): readonly string[] => (c.needs === undefined ? [] : typeof c.needs === 'string' ? [c.needs] : c.needs);
  const needed = [...new Set(FINANCE_CHECKS.flatMap(needsOf))];
  const present = new Set(needed.length
    ? ((await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN (SELECT value FROM json_each(?))")
      .bind(JSON.stringify(needed)).all<{ name: string }>()).results ?? []).map((r) => r.name)
    : []);
  const live = FINANCE_CHECKS.filter((c) => needsOf(c).every((t) => present.has(t)));
  const answers = await db.batch(live.map((c) => db.prepare(wrapped(c.sql.replaceAll(NOW_TOKEN, now.toISOString()).replaceAll(SINCE_TOKEN, since)))));
  const checks = live.map((c, i): FinanceCheckResult => {
    const r = (answers[i]?.results?.[0] ?? {}) as { n?: number; total?: number | null; sample?: string };
    let sample: string[] = [];
    try { sample = (JSON.parse(r.sample ?? '[]') as unknown[]).map(String); } catch { sample = []; }
    const count = Number(r.n ?? 0);
    return { key: c.key, severity: c.severity, count, amount_iqd: c.money ? (count ? Number(r.total ?? 0) : 0) : null, sample, ...(c.review ? { review: true } : {}) };
  });
  return { checked_at: now.toISOString(), ok: checks.every((c) => c.severity !== 'error' || c.count === 0), checks };
}

/** One reason class of the order settlement account 2990: its balance (credit less debit), its orders and entries, its first day. */
export interface Settlement2990Line { class: Settlement2990Class; amount_iqd: number; orders: number; entries: number; since: string | null }
export interface Settlement2990Statement { balance_iqd: number; classes: Settlement2990Line[] }

/**
 * THE STATEMENT THAT EXPLAINS 2990 (money-fix F4, finding G98; DECISIONS row 401): the account's balance split by the
 * reason class of the order corrections behind it — a price correction, a goods cost saved or typed on a line sold without
 * a stock batch, a delivery income or fee correction, a direct cost, an approved corrections-desk correction (F5) — and
 * 'unexplained' for the lines no correction
 * carries (the books check `settlement_2990_unexplained` lists those). One read; null before migration 0163.
 */
export async function settlement2990Statement(db: D1Database): Promise<Settlement2990Statement | null> {
  try {
    const rows = (await db.prepare(`SELECT COALESCE(${settlementClassSql('p.field')},
          CASE WHEN ${approvedCorrectionSql('COALESCE(o.source_type,e.source_type)', 'COALESCE(o.source_id,e.source_id)')} THEN 'correction' END,'unexplained') AS class,
        SUM(l.credit_iqd-l.debit_iqd) AS amount,COUNT(DISTINCT p.order_id) AS orders,COUNT(DISTINCT e.id) AS entries,MIN(e.entry_day) AS since
      FROM accounting_entries e JOIN accounting_lines l ON l.entry_id=e.id LEFT JOIN accounting_entries o ON o.id=e.reversal_of
        LEFT JOIN finance_workspace_postings p ON p.journal_id=COALESCE(e.reversal_of,e.id)
      WHERE e.state='posted' AND l.account_code='2990' GROUP BY 1 ORDER BY 1`)
      .all<{ class: Settlement2990Class; amount: number; orders: number; entries: number; since: string | null }>()).results ?? [];
    const classes = rows.map((r) => ({ class: r.class, amount_iqd: Number(r.amount ?? 0), orders: Number(r.orders ?? 0), entries: Number(r.entries ?? 0), since: r.since ?? null }));
    return { balance_iqd: classes.reduce((n, c) => n + c.amount_iqd, 0), classes };
  } catch {
    return null;
  }
}
