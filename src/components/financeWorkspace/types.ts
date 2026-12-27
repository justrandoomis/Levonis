/** Every page of «المال والأرباح»; each belongs to one of the five sections (redesign step 2: overview, reports, costs, people, accounting; step 4 adds sections and days). */
export type FinanceSection = 'overview' | 'orders' | 'products' | 'sections' | 'days' | 'missing' | 'monthly' | 'expenses' | 'staff' | 'investors' | 'settlements' | 'statements' | 'accounting' | 'courier'
  | 'funds' | 'fundTxns' | 'fundCommissions' | 'fundSettings';
/** Where an order, a product or a section stands (the server's orderState / groupState, DECISIONS row 316). */
export type FinanceState = 'confirmed' | 'estimated' | 'waiting';
/** An order's cash: nothing due on delivery, all of it recorded as received, part of it, or none yet. */
export type CashState = 'prepaid' | 'recorded' | 'part' | 'not_recorded';

export interface ProfitTotals {
  net_goods_iqd?: number | null;
  retained_revenue_iqd?: number | null;
  cogs_iqd?: number | null;
  gross_profit_iqd?: number | null;
  shipping_income_iqd?: number | null;
  shipping_iqd?: number | null;
  cod_tax_iqd?: number | null;
  courier_fee_iqd?: number | null;
  payment_fee_iqd?: number | null;
  direct_cost_iqd?: number | null;
  wages_iqd?: number | null;
  materials_iqd?: number | null;
  manual_direct_iqd?: number | null;
  contribution_profit_iqd?: number | null;
  /** What the goods, delivery and fees left before promotion and investors: null while a goods cost or a cost that waits on it is unknown. */
  profit_basis_iqd?: number | null;
  promotion_iqd?: number | null;
  unallocated_promotion_iqd?: number | null;
  investor_iqd?: number | null;
  investor_loss_iqd?: number | null;
  owner_net_iqd?: number | null;
  owner_period_net_iqd?: number | null;
  general_expenses_iqd?: number | null;
  /** Printer phase 3: co-pays collected in the period (account 4300), added to the period net (summary totals only). */
  service_income_iqd?: number | null;
  /** Phase 8 (DECISIONS row 364) «ربح الخدمات»: the printer services' part of the retained sales — the shop's alone; already inside the sales and the profit. */
  services_profit_iqd?: number | null;
  allocated_overhead_iqd?: number | null;
  refunded_iqd?: number | null;
  refund_iqd?: number | null;
  collected_iqd?: number | null;
  collection_difference_iqd?: number | null;
  /** P-A F4: the order-level coupon, deducted in this report only (never in investor shares, wages or journals). */
  coupon_iqd?: number | null;
  /** P-A F5: price-protection credits paid back, deducted in this report only. */
  price_protection_iqd?: number | null;
  /** A returned in-stock trade-in credit, deducted with the two above (S-P2, DECISIONS row 313 for the period). */
  trade_in_credit_returned_iqd?: number | null;
  /** `owner_net − coupon − price protection − returned trade-in credit` — «الصافي بعد خصومات التقرير». */
  net_after_report_adjustments_iqd?: number | null;
  /** The period figure, the overview's «صافي حصتك»: the orders after their deductions, minus the period overheads (summary totals only). */
  owner_period_net_after_report_adjustments_iqd?: number | null;
  /** Costs entered in the period for orders still on their way: not in this net, counted on delivery (summary totals only). */
  general_waiting_iqd?: number;
  pending_costs?: number;
  unknown_lines?: number;
  orders_count?: number;
  units?: number;
}

export interface FinanceOrder extends ProfitTotals {
  has_financial_activity?: boolean;
  projected_finance?: ProjectedOrderFinance;
  review_reasons?: ProfitReviewIssue[];
  id: string;
  order_id?: string;
  status: string;
  created_at: string;
  delivered_at?: string;
  customer_name?: string;
  version?: number;
  cost_confidence?: string;
  /** What made the order (0174): the cart, a Quick Buy session, or gifts only. */
  order_kind?: 'normal' | 'quick_buy' | 'gift';
  /** Net sales, delivery and the COD fee: the margin's base (redesign step 4; absent from a server that predates it). */
  revenue_iqd?: number;
  /** Where the order stands and, waiting, for what; its cash (redesign step 4; absent from a server that predates them). */
  finance_state?: FinanceState;
  wait_reason?: FinanceWaitReason | null;
  cash_state?: CashState;
  /** Its lines with a refunded return whose amount nobody recorded: its sales count that refund as 0 (the review of step 4). */
  unknown_refunds?: number;
}

/** §21: the period's delivered orders by what made them; the rows add up to the totals. */
export interface FinanceKindTotals extends ProfitTotals {
  kind: 'normal' | 'quick_buy' | 'gift';
  orders_count: number;
}

export interface FinanceProduct extends ProfitTotals {
  id: string;
  name: string;
  qty: number;
  /** Its lines whose goods cost is the sale-time estimate, not a confirmed price (absent from a server that predates it). */
  estimated_lines?: number;
  level?: 'product' | 'main' | 'sub';
  product_image?: string;
  image_url?: string;
  /** Redesign step 4 (absent from a server that predates it): the pieces the customers kept and those they returned. */
  kept_qty?: number;
  returned_qty?: number;
  /** The orders its lines come from, so a row can open them. */
  order_ids?: string[];
  orders_count?: number;
  finance_state?: FinanceState;
  wait_reason?: FinanceWaitReason | null;
  /** A product's main section (its id; the names come from that section's own row). */
  main_id?: string;
  main_name?: string;
  /** A section's name in each language, from the live section; `name` is the sale's Arabic snapshot. */
  name_ar?: string;
  name_en?: string;
  name_ckb?: string;
  /** Its lines with an unrecorded refund amount (the review of step 4). */
  unknown_refunds?: number;
}
/**
 * What no product and no section carries (the review of step 4): the rest of a coupon larger than the goods, a price
 * protection or a returned trade-in credit no line carries — on the orders, so the products' and sections' tables give it
 * a row of its own and add up to the orders. Null: nothing is left at the order level.
 */
export interface FinanceOrderLevel { coupon_iqd: number; price_protection_iqd: number; trade_in_credit_returned_iqd: number; net_after_report_adjustments_iqd: number | null; order_ids: string[]; orders_count: number }

export interface Promotion {
  id: string;
  month: string;
  title: string;
  currency: string;
  amount: number;
  exchange_rate: number;
  amount_iqd: number;
  enabled: number | boolean;
  version: number;
}

/** Integer US cents keyed `<field>_cents` (design P-A §8); null = incomplete («—»). */
export type UsdCents = Record<string, number | null>;
export interface UsdOrderCents { usd_basis: 'at_time' | 'today'; fx_rate_snapshot: string; cents: UsdCents }
/** `display_usd` of `GET /summary?display=USD` — display only; every IQD field beside it is unchanged. */
export interface DisplayUsdSummary {
  available: boolean;
  today_rate?: string | null;
  at_time_count?: number;
  today_count?: number;
  /** FX-6: lines whose goods cost is at their batches' purchase-time rates. */
  batch_cost_lines?: number;
  approximate?: boolean;
  orders?: Record<string, UsdOrderCents>;
  kinds?: Record<string, UsdCents>;
  products?: Record<string, UsdCents>;
  categories?: { main: Record<string, UsdCents>; sub: Record<string, UsdCents> };
  chart?: { revenue_cents: number; cost_cents: number | null; owner_net_cents: number | null; investor_cents: number | null;
    daily: Record<string, UsdDay>;
    expense_composition: Array<{ key: string; amount_cents: number | null }> };
  totals?: UsdCents;
  /** `known` in cents (null: no complete order); absent from a server that predates it. */
  known?: { revenue_cents: number; cost_cents: number | null; owner_net_cents: number | null; net_after_report_adjustments_cents?: number | null;
    /** Its confirmed and estimated parts, sharing its overhead by revenue as in dinars (absent from a server that predates them). */
    confirmed?: UsdKnownPart; estimated?: UsdKnownPart;
    /** The complete orders' sums in cents and their share of the overheads (the statement's «محسوبة» column in dollars). */
    totals?: UsdCents; general_share_cents?: number; unallocated_share_cents?: number; service_share_cents?: number } | null;
  /** `waiting` in cents: the incomplete orders' sums and the rest of the overheads (null: every order is complete; absent from an older server). */
  waiting?: { orders_count: number; totals: UsdCents; general_share_cents: number; unallocated_share_cents: number; service_share_cents?: number } | null;
  /** The order-level row of the products and the sections in cents (the review of step 4). */
  order_level?: UsdCents | null;
}
export interface UsdKnownPart { orders_count: number; owner_net_cents: number | null; net_after_report_adjustments_cents: number | null }
/** One day in cents; the deductions and the net after them since redesign step 4 (absent from a server that predates them). */
export interface UsdDay { revenue_cents: number; cost_cents: number | null; owner_net_cents: number | null; investor_cents: number | null;
  deductions_cents?: number; net_after_report_adjustments_cents?: number | null;
  /** Phase 8: the day's Levo Care co-pays in cents (already on the day's net); absent on the period's own block and from an older server. */
  service_income_cents?: number }
/** `display_usd` of `GET /orders?display=USD`. */
export interface DisplayUsdOrders { available: boolean; today_rate?: string | null; at_time_count?: number; today_count?: number; batch_cost_lines?: number; orders?: Record<string, UsdOrderCents> }
/** `display_usd` of `GET /orders/:id?display=USD`. */
export interface DisplayUsdOrder { available: boolean; today_rate?: string | null; usd_basis?: 'at_time' | 'today'; fx_rate_snapshot?: string; cents?: UsdCents; lines?: Record<string, UsdCents>; batch_cost_lines?: number }

/** The period over the orders whose every amount is known (owner 2026-11-10), with their share of the period's general expenses by revenue. */
/** The complete orders that rest only on confirmed costs, or on at least one sale-time estimate (DECISIONS row 313). */
export type FinanceKnownPart = { orders_count: number; revenue_iqd: number; owner_net_iqd: number | null; net_after_report_adjustments_iqd?: number | null; order_ids?: string[] };
export type FinanceKnown = { orders_count: number; incomplete_orders: number; revenue_iqd: number | null; cost_iqd: number | null; owner_net_iqd: number | null; overhead_share_iqd?: number;
  /** After the order coupons and credits, as the headline (absent from a server that predates it). */
  net_after_report_adjustments_iqd?: number | null; confirmed?: FinanceKnownPart; estimated?: FinanceKnownPart;
  /** The complete orders' sums, and their revenue share of the period's overheads (the statement's «محسوبة» column). */
  totals?: ProfitTotals; general_share_iqd?: number; unallocated_share_iqd?: number;
  /** Printer phase 3: its revenue share of the period's service income (Levo Care co-pays), ON its net; absent from an older server. */
  service_share_iqd?: number };
/**
 * The one thing an incomplete order waits for, first match in the order the owner fixes them. `return_cost` (the review of
 * step 4): its own price is confirmed, but a piece returned to stock has no known cost — fixed in the order, not on «التكاليف الناقصة».
 */
export type FinanceWaitReason = 'no_price' | 'return_cost' | 'wage_waits_cost' | 'investor_waits' | 'refund_unknown' | 'other';
/** The orders that are not complete: their sums (unknown parts null), what each waits for, and the rest of the overheads. */
export type FinanceWaiting = { orders_count: number; totals: ProfitTotals; reasons: Partial<Record<FinanceWaitReason, string[]>>; general_share_iqd?: number; unallocated_share_iqd?: number; service_share_iqd?: number };
/** What keeps the period from being complete: lines without a confirmed purchase price. */
export type FinanceMissingCosts = { lines: number; orders: number; unknown_lines: number; estimated_lines: number; unknown_products: { product_id: string | null; name: string; qty: number; lines: number }[] };
export interface FinanceSummary {
  /** Phase 8 (DECISIONS row 364): the first day whose new orders are shared on the printer's own part. */
  printer_part_from_day?: string;
  /** Absent from a server that predates them; null when no order of the period is complete. */
  known?: FinanceKnown | null;
  /** Absent from a server that predates it; null when every order of the period is complete. */
  waiting?: FinanceWaiting | null;
  missing_costs?: FinanceMissingCosts;
  /** Present only with `?display=USD`. */
  display_usd?: DisplayUsdSummary;
  range?: FinanceRange;
  totals: ProfitTotals;
  orders: FinanceOrder[];
  /** Absent from a server that predates the order-kind split. */
  kinds?: FinanceKindTotals[];
  products: FinanceProduct[];
  categories: FinanceProduct[];
  /** Absent from a server that predates it; null when nothing is left at the order level. */
  order_level?: FinanceOrderLevel | null;
  exceptions: Array<{ id?: string; order_id?: string; message?: string; type?: string }>;
  promotions: Promotion[];
  truncated: boolean;
  chart_data?: FinanceCharts;
  /** Printer phase 3 (DECISIONS row 347): the serviced printer lines' net split into printer and services; absent from an older server. */
  printer_breakdown?: PrinterBreakdown | null;
  /** Warranty / Levo Care claim money of the period; null without migration 0236, absent from an older server. */
  service_claims?: ServiceClaimsSummary | null;
  /** Co-pays collected in the period (account 4300) — already inside owner_period_net. */
  service_income_iqd?: number | null;
  /** F5 (DECISIONS row 402): present only while the owner's freeze switch is on (worker/lib/closedBooks.ts). */
  closed_books?: ClosedBooksBlock;
}

/** One dated line of a closed month's sale, written once, counting in the open month of its day (a later refund, a cancel after delivery, any other change). */
export interface ClosedBookLine {
  event_key: string; day: string; order_id: string; sale_month: string; kind: 'refund' | 'cancel' | 'change';
  /** The figures it moved (order figure names, e.g. wages_iqd). */
  figures: string[];
  delta: Record<string, number | null>;
}
export interface ClosedBooksBlock {
  on: true;
  /** The closed months whose orders this period counts at their stored figures. */
  frozen_months: string[];
  lines: ClosedBookLine[];
  /** The headline as it would read with the switch off. */
  live_headline: Record<string, number | null>;
}

export interface PrinterBreakdown {
  printer_lines?: number;
  /** Phase 8: the orders that hold a serviced printer (the courier, delivery and membership rows count these only). */
  printer_orders?: number;
  /** The printers' own sales (what the lines retain less their services) — revenue, not a margin. */
  printer_net_iqd?: number;
  /** Phase 8: their goods cost and the real margin; null while a cost is unknown. */
  printer_cogs_iqd?: number | null;
  printer_margin_iqd?: number | null;
  /** Phase 8, information: what the price anchor took off printers bought below the Smart package; the PRO services discount given. */
  anchor_reduction_iqd?: number;
  pro_services_discount_iqd?: number;
  /** Phase 8: kept printer units by the warranty bought, and those with Levo Care. */
  sold?: { units?: number; warranty_0?: number; warranty_12?: number; warranty_24?: number; care?: number };
  /** Phase 8: the delivery income of the orders that hold a serviced printer, beside courier_fee_iqd. */
  delivery_income_iqd?: number;
  services_gross_iqd?: number;
  services_net_iqd?: number;
  services?: Partial<Record<'warranty' | 'care' | 'packaging' | 'inspection' | 'academy', number>>;
  kits_net_iqd?: number;
  /** Phase 4 (DECISIONS row 355): add-on lines sold with printers, net. */
  addons_net_iqd?: number;
  /** Phase 4: the owner's kit / add-on discounts given — already inside the prices, information only. */
  printer_discounts_iqd?: number;
  membership_iqd?: number;
  courier_fee_iqd?: number;
}
export interface ServiceClaimsSummary {
  warranty_cost_iqd?: number;
  care_cost_iqd?: number;
  care_benefit_given_iqd?: number;
  /** The discount of the Levo Care part offers used on the period's delivered orders (inside their figures). */
  care_part_discount_iqd?: number;
  /** Phase 8: serviced printer units whose warranty / Levo Care is in force today. */
  in_force?: { warranty_units?: number; care_units?: number } | null;
  /** Phase 8: the Levo Care draw prizes delivered in the period and their goods cost (null = a cost is unknown). */
  draw_prizes?: { count?: number; cost_iqd?: number | null } | null;
  copay_iqd?: number;
  count?: number;
  inspections_done?: number;
  /** Null = «not configured» in the price list. */
  inspection_labor_iqd?: number | null;
  inspection_labor_total_iqd?: number | null;
  included_in_general_expenses?: boolean;
}

export interface FinanceRange { from: string; to: string }
export interface FinanceChartAmounts {
  revenue_iqd: number;
  cost_iqd: number | null;
  owner_net_iqd: number | null;
  investor_iqd: number | null;
  orders_count: number;
  unknown_lines: number;
  pending_costs: number;
  /** The day's coupons, credited price protection and returned trade-in credits, and its net after them (redesign step 4; absent from a server that predates them). */
  deductions_iqd?: number;
  net_after_report_adjustments_iqd?: number | null;
  /** Phase 8: the Levo Care co-pays collected on the day — already ON the day's net (absent from an older server). */
  service_income_iqd?: number;
}
export interface FinanceCharts extends FinanceChartAmounts {
  /**
   * Each day of the period. Since the second review of step 4 a day also counts its orders whose known goods cost rests on a sale-time
   * estimate and those whose sales count an unrecorded refund as 0 (for its file; Reports → Days counts the same from the orders).
   */
  daily: Array<FinanceChartAmounts & { day: string; estimated_orders?: number; unknown_refund_orders?: number }>;
  expense_composition: Array<{ key: 'goods' | 'wages' | 'materials' | 'other' | 'delivery' | 'promotion' | 'general'; amount_iqd: number | null }>;
  basis: 'delivered_baghdad_day';
}

export interface ProfitReviewIssue {
  code: string;
  field: string;
  source_id: string | null;
  line_ids: string[];
}
export interface ProjectedOrderFinance {
  cogs_iqd: number | null;
  gross_profit_iqd: number | null;
  owner_net_iqd: number | null;
  is_estimate: true;
}
export interface ProjectedLineCost {
  unit_cost_iqd: number | null;
  total_cost_iqd: number | null;
  source: 'confirmed_lot' | 'current_catalogue' | 'estimate';
  source_id: string | null;
  as_of: string | null;
}
export interface ProfitCostReview {
  source: 'fifo' | 'manual_verified' | 'recorded_snapshot' | 'snapshot' | 'unknown';
  source_field: string;
  snapshot_unit_iqd: number | null;
  allocated_qty: number;
  required_qty: number;
  sources: Array<{ allocation_id: string; lot_id: string; incoming_id: string | null; purchase_id: string | null; qty: number; cogs_iqd: number | null; unit_cost_iqd: number | null; returned_qty?: number; returned_cogs_iqd?: number | null; late_cost_iqd?: number; retained_cogs_iqd?: number | null }>;
  issues: ProfitReviewIssue[];
  suggestion: null | { source: 'order_snapshot' | 'current_catalogue' | 'confirmed_lot' | 'estimate'; unit_cost_iqd: number; total_cost_iqd: number; as_of: string | null; requires_confirmation: true };
  can_verify: boolean;
}

export interface ProfitLine extends ProfitTotals {
  id: string;
  /** Phase 8: the line's frozen printer services (JSON), its kit / add-on marks and the owner's discount on it; absent on other lines. */
  services_snapshot?: string | null;
  kit_id?: string | null;
  addon_id?: string | null;
  printer_discount_iqd?: number | null;
  line_kind?: string | null;
  product_id: string | null;
  name_snapshot: string;
  sku_snapshot: string;
  option_snapshot?: string;
  color_id?: string;
  variant_id?: string;
  color_snapshot?: string;
  image_snapshot?: string;
  product_image?: string;
  image_url?: string;
  qty: number;
  returned_qty: number;
  original_net_goods_iqd?: number;
  price_adjustment_iqd?: number;
  fifo_cogs_iqd?: number | null;
  restored_cogs_iqd?: number | null;
  cost_confidence: string;
  profit_basis_iqd?: number | null;
  cost_review?: ProfitCostReview;
  cost_projection?: ProjectedLineCost;
}

export interface ProfitCost {
  id: string;
  /** Phase 8: a staff percentage counted on a serviced printer's own part (its services are the shop's). */
  printer_part?: boolean;
  rule_name: string;
  staff_id: string | null;
  staff_name?: string;
  staff_user_id?: string | null;
  basis?: string | null;
  rate?: number | null;
  qty?: number;
  base_iqd?: number | null;
  line_ids?: string[];
  review_reasons?: ProfitReviewIssue[];
  scope_confidence?: 'line' | 'recorded' | 'all_products' | 'historical_unknown';
  amount_iqd: number | null;
  effective_amount_iqd?: number | null;
  state: string;
  order_item_id: string | null;
  center_id: string | null;
}

export interface FinancialHistory {
  id?: string;
  old_value_iqd: number | null;
  new_value_iqd: number | null;
  field: string;
  line_id?: string;
  actor_id?: string;
  actor_name?: string;
  created_at: string;
  version: number;
}

export interface OrderProfit {
  has_financial_activity?: boolean;
  projected_finance?: ProjectedOrderFinance;
  can_reconcile?: boolean;
  order_id: string;
  version: number;
  order: FinanceOrder & { total_iqd?: number; shipping_iqd?: number; cod_tax_iqd?: number; shipping_benefit_iqd?: number;
    delivery_method_id?: string; due_on_delivery_iqd?: number; shipping_before_benefit_iqd?: number;
    cod_tax_before_exemption_iqd?: number; cod_tax_exemption_iqd?: number };
  lines: ProfitLine[];
  totals: ProfitTotals;
  costs: ProfitCost[];
  warnings: string[];
  history: FinancialHistory[];
  /** Present only with `?display=USD`. */
  display_usd?: DisplayUsdOrder;
  /** Printer phase 3: this order's printer / services / kits / membership split (report-only). */
  printer_breakdown?: PrinterBreakdown | null;
  /** Phase 8 (DECISIONS row 364): do investors and staff count this order's printers on the printer's own part (orders placed from `printer_part_from_day`)? */
  printer_part_rule?: boolean;
  printer_part_from_day?: string;
  /** Phase 8: the Levo Care part-offer discount used on this order — inside its figures, shown only. */
  care_part_discount_iqd?: number;
  /** Only on an order cancelled after its delivery, whose figures read as reversed like a return (DECISIONS row 318). */
  sale_reversal?: SaleReversal;
}
/**
 * What the journal did with the sale of an order cancelled after its delivery: reversed by `entries` (its `order_cancel`
 * reversals in force), the latest posted on `day`; or `pending`, still in the books until the minute scan reverses it; or
 * neither, when nothing of it was ever booked.
 */
export interface SaleReversal { pending: boolean; day: string | null; entries: Array<{ id: string; event_key: string; entry_day: string; reversal_of: string | null }> }

export const WORKSPACE_API = '/api/admin/finance-workspace';

/**
 * THE BOOKS' OWN CHECKS, as GET /accounting-checks answers them (worker/lib/financeChecks.ts; the owner's brief,
 * 2026-11-12). tests/accountingChecksPage.test.ts holds this shape to the server's.
 */
export type FinanceCheckKey =
  | 'journal_unbalanced' | 'posting_errors' | 'collections_over_due' | 'undated_delivered' | 'staff_payment_overallocated'
  | 'delivered_without_sale' | 'cancelled_after_delivery_in_journal' | 'walk_backs' | 'cash_on_cancelled'
  | 'pending_cost_months' | 'expenses_counting_nowhere' | 'courier_money_overdue' | 'courier_transfers_unchecked'
  | 'promotion_linked_to_order' | 'manual_system_category_expenses'
  | 'staff_ledger_vs_journal' | 'investor_profit_vs_journal' | 'investor_capital_vs_journal' | 'withdrawal_payments_mismatch'
  | 'pickup_cash_unrecorded' | 'personal_cash_unrecorded' | 'vip_cash_unrecorded' | 'gini_bank_unrecorded'
  | 'settlement_2990_unexplained' | 'costs_on_ended_orders' | 'nightly_recompute_mismatch' | 'unrecorded_cash_opening';
/** `review`: shown here, left out of the daily word (the opening position of unrecorded cash, DECISIONS row 401). */
export interface FinanceCheck { key: FinanceCheckKey; severity: 'error' | 'warning'; count: number; amount_iqd: number | null; sample: string[]; review?: boolean }
/** The order settlement account 2990 by reason class (worker/lib/financeChecks.ts `settlement2990Statement`). */
export type Settlement2990Class = 'price' | 'goods_cost' | 'delivery_income' | 'fees' | 'direct_cost' | 'correction' | 'unexplained';
export interface Settlement2990Statement { balance_iqd: number; classes: Array<{ class: Settlement2990Class; amount_iqd: number; orders: number; entries: number; since: string | null }> }
/** The nightly recompute's last runs and differences (worker/lib/financeRecompute.ts `readRecomputeSummary`). */
export interface RecomputeRun { id: string; started_at: string; finished_at: string | null; cursor: string; orders_checked: number; differences: number; orders_unchecked: number }
export interface RecomputeDiff { order_id: string; figure: string; shown_iqd: number | null; recomputed_iqd: number | null; known_stage: string | null }
export interface RecomputeSummary { latest: RecomputeRun | null; finished: RecomputeRun | null; diffs: RecomputeDiff[]; known: Array<{ stage: string; count: number }> }
export interface FinanceChecksAnswer {
  checked_at: string; ok: boolean; checks: FinanceCheck[];
  /** Beside the checks (money-fix F4): null on a database without their tables; absent from the daily alert's run. */
  settlement_2990?: Settlement2990Statement | null;
  recompute?: RecomputeSummary | null;
}
export const currentMonth = () => new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 7);
export const financeToday = () => new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 10);
export function validFinanceRange(range: FinanceRange): boolean {
  const valid = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(Date.parse(v)) && new Date(Date.parse(v)).toISOString().slice(0, 10) === v;
  if (!valid(range.from) || !valid(range.to)) return false;
  const days = (Date.parse(range.to) - Date.parse(range.from)) / 86400000;
  return days >= 0 && days <= 365;
}
export function financePreset(preset: 'today' | 'month' | '7days' | '30days' | 'previous' | 'year', today = financeToday()): FinanceRange {
  if (preset === 'today') return { from: today, to: today };
  const shift = (days: number) => new Date(Date.parse(today) - days * 86400000).toISOString().slice(0, 10);
  if (preset === '7days') return { from: shift(6), to: today };
  if (preset === '30days') return { from: shift(29), to: today };
  if (preset === 'year') return { from: `${today.slice(0, 4)}-01-01`, to: today };
  if (preset === 'previous') return monthRange(new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1, 0)).toISOString().slice(0, 7));
  return { from: `${today.slice(0, 7)}-01`, to: today };
}
export function financeRangeFromSearch(search: string): { range: FinanceRange; invalid: boolean } {
  const query = new URLSearchParams(search), from = query.get('from'), to = query.get('to');
  if (from === null && to === null) return { range: financePreset('month'), invalid: false };
  const range = { from: from ?? '', to: to ?? '' };
  return validFinanceRange(range) ? { range, invalid: false } : { range: financePreset('month'), invalid: true };
}
export function financeDay(value?: string) {
  if (!value) return '';
  const normalized = value.replace(' ', 'T');
  const timestamp = Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(normalized) ? normalized : `${normalized}Z`);
  return Number.isFinite(timestamp) ? new Date(timestamp + 3 * 3600000).toISOString().slice(0, 10) : value.slice(0, 10);
}
export function monthRange(month: string) {
  const [year, number] = month.split('-').map(Number);
  const last = new Date(Date.UTC(year, number, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, '0')}` };
}
export function statusName(status: string, loc: (ar: string, en: string) => string) {
  const names: Record<string, [string, string]> = {
    delivered: ['مستلم', 'Delivered'], cancelled: ['ملغى', 'Cancelled'], returned: ['مرتجع', 'Returned'], refunded: ['مسترد', 'Refunded'], pending: ['جديد', 'New'],
    confirmed: ['مؤكد', 'Confirmed'], preparing: ['قيد التجهيز', 'Preparing'], out_for_delivery: ['في الطريق', 'On the way'],
    processing: ['قيد التجهيز', 'Preparing'], shipped: ['في الطريق', 'On the way'],
    completed: ['مكتمل', 'Completed'], paid: ['مدفوع', 'Paid'],
  };
  return names[status] ? loc(...names[status]) : status;
}

/** «أموال لدى شركة التوصيل» (DECISIONS row 332; worker/lib/courierCollections.ts, GET /courier). */
export interface CourierParcel {
  order_id: string; customer_name: string | null; governorate: string | null; tracking_no: string;
  delivered_day: string | null; days: number; due_iqd: number; fee_estimate_iqd: number;
}
export interface CourierRemittanceRow {
  id: string; kind: 'transfer' | 'opening'; reference: string; received_day: string; amount_iqd: number; collected_iqd: number;
  fee_iqd: number; difference_iqd: number; parcels: number; state: 'received' | 'reconciled'; note: string;
  created_by_name: string | null; created_at: string; reconciled_by_name: string | null; reconciled_at: string | null; reconcile_note: string;
  /** Set once the transfer is undone (DECISIONS row 338): when, by whom and why. */
  undone_at: string | null; undone_by_name: string | null; undo_reason: string;
}
export interface CourierOverview {
  pending: { parcels: CourierParcel[]; count: number; due_iqd: number; fee_estimate_iqd: number; net_estimate_iqd: number; oldest_days: number };
  /** Prepaid parcels whose fee no transfer took yet, oldest first (DECISIONS row 338); `more` when the list stops short. */
  prepaid: { parcels: CourierParcel[]; count: number; more: boolean };
  remittances: CourierRemittanceRow[];
  unreconciled: { count: number; amount_iqd: number };
  first_time: boolean;
  fee_category: { id: string } | null;
  /** Prepaid parcels' fees and undo can be recorded (migration 0233 is on the database). */
  undo: boolean;
}
export interface CourierRemittanceDetail {
  remittance: CourierRemittanceRow;
  /** A parcel with cash, or a prepaid one whose fee alone the courier took (`kind` 'fee': no cash, net = −fee). */
  parcels: Array<CourierParcel & { kind: 'cash' | 'fee'; collected_iqd: number; fee_iqd: number; net_iqd: number }>;
}
