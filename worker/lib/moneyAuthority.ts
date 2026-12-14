/**
 * ONE ANSWER TO «MAY THIS ADMIN MOVE THIS MONEY?» FOR EVERY SERVICE.
 *
 * Owner decision 3 (docs/DECISIONS.md row 223): «المساعد لا يحرّك مالاً أبداً؛
 * المسؤول المالي حتى ما يحسبه الخادم؛ المالك وحده فوق السقف بسبب مسجّل، وتمديد
 * أي ضمان، واستبدال جهاز كامل».
 *
 * Before this file each service money door answered the question its own way,
 * or not at all: price-protection `decide` and the return refund took any
 * admin (an assistant credited wallets), a trade-in `value` took any figure up
 * to a billion dinars from any financial admin, and an assistant could add
 * months to any warranty or move its delivery date later. Every one of those
 * doors now asks HERE, with the amount the server computed:
 *
 *   tier        who                         may
 *   ─────────── ─────────────────────────── ─────────────────────────────────
 *   none        assistant scope, customers  nothing — 403 FINANCIAL_SCOPE_REQUIRED
 *   financial   NULL / 'full' scope         an act up to `ceilingIqd` (what
 *                                           the server computed); an act with
 *                                           no ceiling (a refund of what was
 *                                           paid) in full
 *   owner       INITIAL_ADMIN_EMAIL,        everything above; above a ceiling
 *               verified                    only with a reason (≥ 5 chars),
 *                                           returned in `audit` for the row
 *
 * OWNER-ONLY ACTS ignore amounts: lengthening a warranty, moving a delivery
 * date later, replacing a whole unit, editing the trade-in valuation rules,
 * issuing or editing a public promo code (decision 3: «الأكواد العامة»).
 *
 * The other doors that give value away ask here too, with no ceiling of
 * their own: a gift grant (and a legacy gift's conversion), a review reward,
 * the member price rules. An assistant is refused at each.
 *
 * A CONFLICT OF INTEREST is treated as above the ceiling: the owner, with a
 * reason. Two kinds: the approver wrote the price (a price row, a member
 * price rule or the PRO pricing policy) that made a price-protection drop
 * (plan §3.5 «four eyes»), and the approver IS the account the money goes to
 * (`beneficiaryUserId` — their own claim, trade-in, refund, gift or reward).
 *
 * The answers carry no amount and no ceiling (`moneyAuthorityMessage`): the
 * same sentence whatever was asked. The amounts go to the audit row only.
 */
import type { Context, MiddlewareHandler } from 'hono';
import type { AppContext, Env } from './types';
import { HttpError } from './http';
import { canMoveMoney, isOwner, isUnverifiedOwner, type CostSubject } from './adminScope';
import { ownerEmailUnverified } from './costAccess';
import { moneyAuthorityMessage, type MoneyAuthorityCode } from '../../packages/contracts/src/moneyAuthority';

export type MoneyAct =
  | 'price_protection_decide'
  | 'return_refund'
  | 'trade_in_approve'
  | 'trade_in_value'
  | 'trade_in_inspect'
  | 'trade_in_complete'
  | 'trade_in_rules'
  /** S-P2: receiving a device whose serial does not match the unit sold (owner, with a recorded reason). */
  | 'trade_in_serial_override'
  | 'warranty_lengthen'
  | 'warranty_delivery_later'
  | 'warranty_replace'
  | 'warranty_claim_decision'
  | 'coupon_issue'
  | 'gift_grant'
  | 'review_reward'
  | 'member_price_rules'
  /** The printer services price list (owner brief 2026-11-17): saving the draft — the owner's (owner ruling). */
  | 'printer_services'
  /** Publishing it to customers, or switching it off: the owner's. */
  | 'printer_services_publish'
  /**
   * Phase 3 (DECISIONS row 347, owner ruling D3): approving or voiding a Levo Care benefit (the
   * shop's discount on a Care repair). A financial admin's, not the owner's alone; an assistant is refused.
   */
  | 'care_claim_decision'
  /** Recording or voiding what a warranty / Care claim cost the shop, and the Care co-pay collected (finance scope). */
  | 'service_claim_cost'
  /** The monthly Levo Care draw (DECISIONS row 359): drawing, redrawing, skipping, confirming or cancelling a prize — the owner's. */
  | 'care_draw'
  /** Opening a return for a printer sold without a warranty («no warranty = no free return», DECISIONS row 365) — the owner's exception. */
  | 'return_owner_exception'
  /**
   * Security round 2026-12-02: granting a membership free of charge, and cancelling a paid one WITH its
   * wallet refund. Both give value to one account, like a gift grant: a financial admin's, never an
   * assistant's; the admin's own account only by the owner, with a reason.
   */
  | 'membership_grant'
  | 'membership_refund'
  /**
   * Owner decision D39 (2026-12-13; DECISIONS row 396; worker/lib/deliveryMarks.ts). Moving a delivered order back:
   * a financial admin's. An assistant may still mark «تم التوصيل»; a mark that pays the clicker is held for the owner.
   */
  | 'order_walk_back_delivered'
  /** A cancel that returns wallet money or points to the customer: a financial admin's. */
  | 'order_cancel_refund'
  /** A cancel of an order that was delivered once (walked back, then cancelled): the owner's. */
  | 'order_cancel_delivered'
  /** Releasing the wage / investor share held on an order its own beneficiary marked delivered: the owner's. */
  | 'delivery_mark_confirm'
  /** Writing stock off («الجرد النازل»: a count or an adjustment that finds fewer units): a financial admin's. */
  | 'stock_write_off'
  /** The courier status → stage mapping: the owner's. */
  | 'courier_status_map'
  /**
   * Money-fix stage F5 (owner, 2026-12-14; DECISIONS row 402; worker/lib/correctionsDesk.ts). Proposing a correction of
   * the books: a financial admin's (the owner's too). An assistant is refused.
   */
  | 'correction_propose'
  /** Approving or declining a proposed correction (its journal pair posts with the approval): the proven owner's alone. */
  | 'correction_decide'
  /** The stored months: the freeze switch, the baseline and the close snapshots: the owner's. */
  | 'books_freeze';

/** The acts only the owner performs, whatever the amount (decision 3). */
export const OWNER_ONLY_ACTS: ReadonlySet<MoneyAct> = new Set<MoneyAct>([
  'trade_in_rules',
  // S-P2 (DECISIONS row 238): completion is automatic on the new order's delivery; the manual
  // door is the owner's, and a device whose serial does not match the unit sold is the owner's to receive.
  'trade_in_complete',
  'trade_in_serial_override',
  'warranty_lengthen',
  'warranty_delivery_later',
  'warranty_replace',
  // A public promo code (the coupon editor makes no other kind): decision 3.
  'coupon_issue',
  // Customer prices for every printer change at once (DECISIONS row 339);
  // the owner also keeps the draft price list (owner ruling: staff only view it).
  'printer_services',
  'printer_services_publish',
  // The monthly Levo Care draw and its prize (DECISIONS row 359).
  'care_draw',
  // A return for a printer sold without a warranty: a legal right or goodwill, with a written reason (row 365).
  'return_owner_exception',
  // D39 (DECISIONS row 396): a cancel after delivery, the confirmation of a self-marked delivery, the courier mapping.
  'order_cancel_delivered',
  'delivery_mark_confirm',
  'courier_status_map',
  // F5 (DECISIONS row 402): a correction is proposed by a financial admin and decided by the owner alone.
  'correction_decide',
  'books_freeze',
]);

/** The shortest reason the owner may record for going above a ceiling. */
export const OWNER_REASON_MIN = 5;

export interface MoneyAsk {
  act: MoneyAct;
  /** What this act moves, as the SERVER computed it (never a client figure). */
  amountIqd?: number | null;
  /**
   * The most a financial admin may move for this act, computed by the server.
   * Absent: the act's amount is the server's own (a refund of what was paid)
   * and a financial admin may perform it in full.
   */
  ceilingIqd?: number | null;
  /** The approver has a stake in the figure (four eyes): the owner decides. */
  conflictOfInterest?: boolean;
  /**
   * The account this act pays or gives to, when it is one person's (the
   * customer of a claim, a trade-in, a refund, a gift, a reward). The
   * approver being that account is a conflict of interest.
   */
  beneficiaryUserId?: string | null;
  /** The owner's reason, required above a ceiling or on a conflict. */
  reason?: string | null;
}

export interface MoneyGrant {
  tier: 'owner' | 'financial';
  above_ceiling: boolean;
  /** For the audit row (staff-only): the act, the tier, the figures, the owner's reason. */
  audit: {
    act: MoneyAct;
    tier: 'owner' | 'financial';
    amount_iqd: number | null;
    ceiling_iqd: number | null;
    above_ceiling: boolean;
    conflict_of_interest: boolean;
    /** The approver is the account the money goes to. */
    self_beneficiary: boolean;
    owner_reason?: string;
  };
}

/** Who asks: the session's user (its id names a self-dealing approver). */
export type MoneySubject = CostSubject & { id?: string | null };

function refusal(status: 400 | 403, code: MoneyAuthorityCode): HttpError {
  return new HttpError(status, moneyAuthorityMessage(code), code);
}

const whole = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? Math.trunc(v) : null);

/**
 * The decision. Throws the refusal (403 FINANCIAL_SCOPE_REQUIRED, 403
 * OWNER_REQUIRED, 403 OWNER_EMAIL_UNVERIFIED, 400 OWNER_REASON_REQUIRED) or
 * returns the grant with what the audit row should carry.
 */
export function moneyAuthority(env: Env, user: MoneySubject | null | undefined, ask: MoneyAsk): MoneyGrant {
  if (!user || user.role !== 'admin' || !canMoveMoney(env, user)) throw refusal(403, 'FINANCIAL_SCOPE_REQUIRED');
  const owner = isOwner(env, user);
  const amount = whole(ask.amountIqd);
  const ceiling = whole(ask.ceilingIqd);
  const selfBeneficiary = typeof ask.beneficiaryUserId === 'string' && ask.beneficiaryUserId !== '' && ask.beneficiaryUserId === user.id;
  const conflict = ask.conflictOfInterest === true || selfBeneficiary;
  const ownerOnly = OWNER_ONLY_ACTS.has(ask.act);
  const above = ceiling !== null && (amount === null || amount > ceiling);
  const needsOwner = ownerOnly || above || conflict;
  if (needsOwner) {
    if (!owner) throw refusal(403, 'OWNER_REQUIRED');
    // The owner's address on an unverified row is not yet the owner (critique A10).
    if (isUnverifiedOwner(env, user)) throw ownerEmailUnverified();
  }
  const reason = typeof ask.reason === 'string' ? ask.reason.trim() : '';
  if ((above || conflict) && reason.length < OWNER_REASON_MIN) throw refusal(400, 'OWNER_REASON_REQUIRED');
  const tier = owner ? 'owner' : 'financial';
  return {
    tier,
    above_ceiling: above,
    audit: {
      act: ask.act,
      tier,
      amount_iqd: amount,
      ceiling_iqd: ceiling,
      above_ceiling: above,
      conflict_of_interest: conflict,
      self_beneficiary: selfBeneficiary,
      ...(above || conflict ? { owner_reason: reason } : {}),
    },
  };
}

/** `moneyAuthority` for the request's own session. */
export function assertMoneyAuthority(c: Context<AppContext>, ask: MoneyAsk): MoneyGrant {
  return moneyAuthority(c.env, c.get('user'), ask);
}

/**
 * THE SAME RULE ON THE ROUTE DECLARATION, before a body is parsed or a row is
 * read: an assistant hears 403 at the door, and an owner-only act refuses
 * everyone else there too. An act with an amount checks it again inside the
 * handler, once the server has computed it.
 */
export function requireMoneyAuthority(act: MoneyAct): MiddlewareHandler<AppContext> {
  return async (c, next) => {
    moneyAuthority(c.env, c.get('user'), { act });
    await next();
  };
}
