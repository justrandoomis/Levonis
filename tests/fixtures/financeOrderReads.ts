/**
 * EVERY FIELD THE FINANCE SCREENS READ FROM AN ORDER ROW (money-fix F3, DECISIONS row 400; finding G68).
 *
 * The screens read a finance order row through one type, `FinanceOrder` (src/components/financeWorkspace/types.ts), with
 * no casts (checked by grep when the whitelist was drawn: no `as Record`, no `as any`, no indexing by a free string in the
 * finance components). This list names every key of that type, and the compiler holds it to the type both ways: a key
 * the list names that the type lacks does not compile (`satisfies`), and a key the type gains that the list lacks does not
 * compile either (`EVERY_KEY_LISTED`). tests/financeSpeedParity.test.ts then proves every listed key the server ever sent
 * is still sent, with the same value.
 */
import type { FinanceOrder } from '../../src/components/financeWorkspace/types';

export const FINANCE_ORDER_READS = [
  // ProfitTotals: the order's figures.
  'net_goods_iqd', 'retained_revenue_iqd', 'cogs_iqd', 'gross_profit_iqd', 'shipping_income_iqd', 'shipping_iqd', 'cod_tax_iqd', 'courier_fee_iqd',
  'payment_fee_iqd', 'direct_cost_iqd', 'wages_iqd', 'materials_iqd', 'manual_direct_iqd', 'contribution_profit_iqd', 'profit_basis_iqd',
  'promotion_iqd', 'unallocated_promotion_iqd', 'investor_iqd', 'investor_loss_iqd', 'owner_net_iqd', 'owner_period_net_iqd', 'general_expenses_iqd',
  'service_income_iqd', 'services_profit_iqd', 'allocated_overhead_iqd', 'refunded_iqd', 'refund_iqd', 'collected_iqd', 'collection_difference_iqd',
  'coupon_iqd', 'price_protection_iqd', 'trade_in_credit_returned_iqd', 'net_after_report_adjustments_iqd', 'owner_period_net_after_report_adjustments_iqd',
  'general_waiting_iqd', 'pending_costs', 'unknown_lines', 'orders_count', 'units',
  // FinanceOrder's own.
  'has_financial_activity', 'projected_finance', 'review_reasons', 'id', 'order_id', 'status', 'created_at', 'delivered_at', 'customer_name',
  'version', 'cost_confidence', 'order_kind', 'revenue_iqd', 'finance_state', 'wait_reason', 'cash_state', 'unknown_refunds',
] as const satisfies ReadonlyArray<keyof FinanceOrder>;

type Unlisted = Exclude<keyof FinanceOrder, (typeof FINANCE_ORDER_READS)[number]>;
/** Compiles only while every key of `FinanceOrder` is listed above (an unlisted key turns `true` into a type error naming it). */
export const EVERY_KEY_LISTED: [Unlisted] extends [never] ? true : Unlisted = true;
