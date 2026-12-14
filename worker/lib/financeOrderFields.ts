/**
 * THE ORDER'S OWN FIELDS A FINANCE ROW CARRIES (money-fix F3, DECISIONS row 400; finding G68).
 *
 * A finance order row (`orderRow` in worker/routes/adminFinanceWorkspace.ts: GET /summary's `orders`, GET /orders, and
 * the exports built from them) spread the whole `orders` row — 88 columns, the delivery address, the phone key, the
 * coupon and benefit snapshots — into every answer, for every order of the period: about a megabyte for a busy month,
 * none of it read. The row now carries, of the order itself, only these: what the finance screens read
 * (src/components/financeWorkspace/types.ts `FinanceOrder`, enforced by tests/financeLighterPages.test.ts) and what the
 * exports read (the customer's name and the order's kind). Every figure of the row (its profit totals and the states
 * computed from them) is unchanged: those never came from the order's columns.
 *
 * `shipping_iqd` and `cod_tax_iqd` are the order's charged delivery and COD fee as the profit base corrected them
 * (orderProfit.ts `effectiveOrder`); `cod_tax_iqd` is also a profit total, which wins as before.
 */
export const FINANCE_ORDER_FIELDS = ['status', 'created_at', 'delivered_at', 'customer_name', 'order_kind', 'shipping_iqd', 'cod_tax_iqd'] as const;
export type FinanceOrderField = (typeof FINANCE_ORDER_FIELDS)[number];

/** The order's whitelisted fields, in the whitelist's order; a field the order does not have is left out, as before. */
export function financeOrderFields(order: Record<string, unknown>): Partial<Record<FinanceOrderField, unknown>> {
  const out: Partial<Record<FinanceOrderField, unknown>> = {};
  for (const key of FINANCE_ORDER_FIELDS) if (Object.prototype.hasOwnProperty.call(order, key)) out[key] = order[key];
  return out;
}
