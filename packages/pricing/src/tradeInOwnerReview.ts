/**
 * «بانتظار مراجعة المالك» — WAITING FOR THE OWNER'S REVIEW (owner decision 2026-12-15; admin redesign
 * round 2, DECISIONS row 403 addendum). ONE definition of the trade-in requests whose NEXT step only the
 * verified owner may take: the owner reviews and decides before the request can move. The owner reads it
 * as a to-do list; staff see the same list read-only («the owner decides»).
 *
 * A request waits for the owner when (worker/lib/moneyAuthority.ts, worker/routes/tradeIn.ts):
 *
 *   serial     the device is in the shop (intake recorded), its value is still to be decided
 *              (`submitted` / `under_review`), and its serial did not match the unit sold or the shop
 *              has none on record — approving or counter-offering its money is the owner's alone, with a
 *              recorded reason (§16 D-5: `conflictOfInterest` on `trade_in_approve` / `trade_in_value`)
 *   complete   the credit was spent on an order that is now DELIVERED but the trade-in did not complete
 *              (`awaiting_payment`): the manual completion is an owner-only act (`trade_in_complete`)
 *
 * Deliberately NOT on the list (each has a next step a financial admin may take):
 *   - a ceiling below the customer's offer: the desk's «approve» proposes the ceiling to the customer;
 *     honouring the offer above it is the owner's OPTION (reason + margin acknowledgement), not a wait
 *   - a value proposed above the ceiling (`above_ceiling`): the owner already decided; the customer answers
 *   - a request whose customer is one admin: a colleague decides (only that admin is conflicted)
 *   - a device at the counter whose scanned serial does not match: the desk records nothing until the
 *     owner receives it, so no row says it waits (see the round-2 result, open question)
 *
 * The queue's SQL (worker/lib/tradeInAdminQueue.ts `OWNER_REVIEW_SQL`) says the same thing for the
 * filter chip, its count and the row flag; tests/tradeInOwnerReview.test.ts pins the two together over
 * every combination of these facts. The detail pane (src/components/adminTradeIn) calls this function.
 */

export const OWNER_REVIEW_REASONS = ['serial', 'complete'] as const;
export type OwnerReviewReason = (typeof OWNER_REVIEW_REASONS)[number];

/** The statuses in which a received device's value is still to be decided by the desk. */
export const OWNER_REVIEW_DECIDING: readonly string[] = ['submitted', 'under_review'];
/** The serial results that leave the approval to the owner. */
export const OWNER_REVIEW_SERIALS: readonly string[] = ['mismatch', 'unrecorded'];

export interface OwnerReviewFacts {
  status: string;
  /** When the device reached the shop; null/absent before intake. */
  intake_at: string | null | undefined;
  /** The intake's serial result: match / mismatch / unrecorded / not_applicable. */
  serial_match: string | null | undefined;
  /** The status of the order the credit is spent on (an active redemption), or null. */
  credit_order_status: string | null | undefined;
}

/** Why the request waits for the owner, or null when someone else may take its next step. */
export function ownerReviewOf(f: OwnerReviewFacts): OwnerReviewReason | null {
  if (f.intake_at && OWNER_REVIEW_DECIDING.includes(f.status) && OWNER_REVIEW_SERIALS.includes(f.serial_match ?? '')) return 'serial';
  if (f.status === 'awaiting_payment' && f.credit_order_status === 'delivered') return 'complete';
  return null;
}
