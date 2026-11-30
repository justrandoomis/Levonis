import { isConfirmedOrderCost } from './financeLedger';
import { HttpError } from './http';
import { baghdadDay, operationsInstalled, requireCapability } from './operations';
import type { Env, SessionUser } from './types';
import { getOrderProfitBases, type OrderProfitBase, type ProfitLine } from './orderProfit';
import { loadCostCatalogue, savedCostSelection } from './orderCostProjection';
import { isPreorder, keptQty, missingCostCheck, reconcileWorkspace, writeAdjustment } from './financeOrderAdjustment';

/**
 * A COST THE OWNER SAVES ON A PRODUCT CONFIRMS THAT PRODUCT'S UNCONFIRMED DELIVERED LINES
 * (owner 2026-11-30: «i write the cost of products before but they not saved so need deep
 * fix»; DECISIONS row 370). Delivered lines without a stock batch kept their sale-time
 * estimate (or nothing) for ever, so every profit-percent wage, the owner's net and the
 * margin of those orders waited for ever, whatever the owner typed on the product.
 *
 * A line is taken when it is delivered, of the shop, not a pre-order, its goods cost is not
 * confirmed (not FIFO, owner-verified or a recorded snapshot), no piece of it came from a
 * stock batch, and its product has a cost saved TODAY for its exact selection: the option /
 * colour / variant rung, else the product's cost moved by that rung's adjustment, else the
 * product's cost (savedCostSelection — the stock ladder's rule). That unit × the pieces the
 * customer kept is written through the very write of «التكاليف الناقصة»: the same check,
 * writeAdjustment (owner-verified, versioned, audited, posted) and reconcileWorkspace
 * (wages, investor shares). A line with no saved cost stays as it is. Replay-safe: the
 * operation id is the line's, its unit and its pieces, and a confirmed line is never taken
 * again — a later change of the product's cost does not move a confirmed sale.
 */
/** `rotate`: start the queue at a place that moves each minute, so an order that keeps failing never holds the tick's one slot. */
export type SavedCostScope = { productId?: string; from?: string; to?: string; rotate?: boolean };
export type SavedCostProduct = { product_id: string; applied: number; skipped: number; failed: number };
export type SavedCostResult = { applied: number; skipped: number; failed: number; remaining_orders: number; products: SavedCostProduct[]; errors: Array<{ order_id: string; line_id: string; message: string }> };

/** Orders confirmed per call: each one is a correction plus a wage / investor reconciliation, inside one invocation's D1 budget. */
export const SAVED_COST_ORDERS_PER_RUN = 3;

/** One query: the delivered shop orders with a line that may still wait for its cost, took no piece from a batch, and whose product has a cost saved somewhere (so a tick with nothing to do reads nothing more). */
async function candidateOrderIds(db: D1Database, scope: SavedCostScope): Promise<string[]> {
  const rows = await db.prepare(`SELECT DISTINCT o.id,o.delivered_at FROM orders o JOIN order_items i ON i.order_id=o.id
     WHERE o.seller_type='levonis' AND o.status='delivered' AND o.delivered_at IS NOT NULL AND COALESCE(o.shipping_type,'') NOT LIKE 'preorder^_%' ESCAPE '^'
       AND i.product_id IS NOT NULL AND (?1 IS NULL OR i.product_id=?1)
       AND NOT (i.cost_basis IN ('snapshot','composed') AND i.estimated_cost_iqd IS NULL)
       AND EXISTS(SELECT 1 FROM products p WHERE p.id=i.product_id AND (p.product_cost_iqd IS NOT NULL
         OR EXISTS(SELECT 1 FROM product_option_values x WHERE x.product_id=p.id AND (x.cost_iqd IS NOT NULL OR x.cost_adjust_iqd IS NOT NULL))
         OR EXISTS(SELECT 1 FROM product_colors x WHERE x.product_id=p.id AND (x.cost_iqd IS NOT NULL OR x.cost_adjust_iqd IS NOT NULL))
         OR EXISTS(SELECT 1 FROM product_variants x WHERE x.product_id=p.id AND x.cost_iqd IS NOT NULL)))
       AND (?2 IS NULL OR date(o.delivered_at,'+3 hours') BETWEEN ?2 AND ?3)
       AND NOT EXISTS(SELECT 1 FROM order_item_inventory_allocations a WHERE a.order_item_id=i.id)
       AND NOT EXISTS(SELECT 1 FROM finance_order_adjustments f WHERE f.order_item_id=i.id AND f.field='cogs_iqd')
     ORDER BY o.delivered_at,o.id LIMIT 2000`).bind(scope.productId ?? null, scope.from ?? null, scope.to ?? scope.from ?? null).all<{ id: string }>();
  return (rows.results ?? []).map((r) => r.id);
}

/** A line the saved cost may confirm: unconfirmed, no batch piece, not a pre-order, a product. */
export const savedCostCandidate = (base: OrderProfitBase, line: ProfitLine): boolean =>
  !!line.product_id && !isConfirmedOrderCost(line.cost_confidence) && !(line.allocations ?? []).length && !isPreorder(base.order);

/** The unit cost saved today for each line (null: none saved for its selection), by line id. */
export async function savedUnitCosts(db: D1Database, items: ReadonlyArray<{ base: OrderProfitBase; line: ProfitLine }>): Promise<Map<string, number | null>> {
  const out = new Map<string, number | null>();
  const ids = [...new Set(items.map(({ line }) => line.product_id).filter((id): id is string => !!id))];
  if (!ids.length) return out;
  const catalogue = await loadCostCatalogue(db, ids);
  for (const { base, line } of items) {
    const unit = line.product_id ? savedCostSelection(catalogue, line as unknown as Record<string, unknown>, base.order.shipping_type)?.unit_cost_iqd ?? null : null;
    out.set(line.id, unit !== null && Number.isSafeInteger(unit) && unit >= 0 ? unit : null);
  }
  return out;
}

const SKIPPED_CODES = new Set(['MISSING_COST_HAS_STOCK', 'MISSING_COST_PREORDER', 'MISSING_COST_LINE_CHANGED']);
const failureKey = (productId: string) => `saved-costs:${productId}`;

/**
 * Confirms, with the cost saved on each product today, the waiting lines of the scope
 * (one product, or a period of delivery days), at most SAVED_COST_ORDERS_PER_RUN orders a
 * call; `remaining_orders` says how many more have a line to confirm. A failure is counted
 * and kept beside the product as a finance posting error (no order: it holds no wage).
 */
export async function applySavedCosts(db: D1Database, actor: string, scope: SavedCostScope, maxOrders = SAVED_COST_ORDERS_PER_RUN): Promise<SavedCostResult> {
  const result: SavedCostResult = { applied: 0, skipped: 0, failed: 0, remaining_orders: 0, products: [], errors: [] };
  const orderIds = await candidateOrderIds(db, scope);
  if (!orderIds.length) return result;
  const bases: OrderProfitBase[] = [];
  for (let i = 0; i < orderIds.length; i += 250) bases.push(...await getOrderProfitBases(db, orderIds.slice(i, i + 250)));
  const items = bases.flatMap((base) => base.lines.filter((line) => savedCostCandidate(base, line) && (!scope.productId || line.product_id === scope.productId)).map((line) => ({ base, line })));
  const units = await savedUnitCosts(db, items);
  const byProduct = new Map<string, SavedCostProduct>();
  const tally = (productId: string, key: 'applied' | 'skipped' | 'failed') => {
    const row = byProduct.get(productId) ?? { product_id: productId, applied: 0, skipped: 0, failed: 0 };
    row[key]++; result[key]++; byProduct.set(productId, row);
  };
  const ready = new Map<string, Array<{ line: ProfitLine; unit: number }>>();
  for (const { base, line } of items) {
    const unit = units.get(line.id) ?? null;
    if (unit === null) { tally(line.product_id!, 'skipped'); continue; }
    ready.set(base.order_id, [...(ready.get(base.order_id) ?? []), { line, unit }]);
  }
  const queue = [...ready.entries()];
  result.remaining_orders = Math.max(0, queue.length - maxOrders);
  const day = baghdadDay();
  const start = scope.rotate && queue.length ? Math.floor(Date.now() / 60_000) % queue.length : 0;
  for (const [orderId, lines] of [...queue.slice(start), ...queue.slice(0, start)].slice(0, maxOrders)) {
    let wrote = false;
    for (const { line, unit } of lines) {
      const costQty = keptQty(line), value = unit * costQty, lineId = line.id;
      try {
        const done = await writeAdjustment(db, actor, { id: orderId, field: 'cogs_iqd', value, lineId, operationId: `savedcost:${lineId}:${unit}:${costQty}`.slice(0, 100), check: (current) => missingCostCheck(current, lineId, costQty) });
        if (done.skipped) tally(line.product_id!, 'skipped'); else { tally(line.product_id!, 'applied'); wrote = true; }
      } catch (e) {
        if (e instanceof HttpError && e.code && SKIPPED_CODES.has(e.code)) { tally(line.product_id!, 'skipped'); continue; }
        tally(line.product_id!, 'failed');
        result.errors.push({ order_id: orderId, line_id: lineId, message: (e instanceof Error ? e.message : String(e)).slice(0, 300) });
      }
    }
    // A failed reconciliation keeps its own durable retry (reconcileFinanceOrder records it).
    if (wrote) await reconcileWorkspace(db, orderId, actor, day);
  }
  result.products = [...byProduct.values()];
  await recordSavedCostFailures(db, result);
  return result;
}

/** Each product's failures as one finance posting error (no order, so it holds no wage); a clean run clears it. */
async function recordSavedCostFailures(db: D1Database, result: SavedCostResult) {
  if (!result.products.length || !(await operationsInstalled(db))) return;
  const now = new Date().toISOString();
  await db.batch(result.products.map((p) => p.failed
    ? db.prepare(`INSERT INTO finance_posting_errors(event_key,order_id,message,last_attempt_at) VALUES (?,NULL,?,?)
        ON CONFLICT(event_key) DO UPDATE SET message=excluded.message,last_attempt_at=excluded.last_attempt_at`)
      .bind(failureKey(p.product_id), `تعذر تثبيت ${p.failed} من بنود هذا المنتج بتكلفته المحفوظة: ${result.errors[0]?.message ?? ''}`.slice(0, 500), now)
    : db.prepare('DELETE FROM finance_posting_errors WHERE event_key=?').bind(failureKey(p.product_id))));
}

/**
 * After a product save that changed a cost (product, option, colour, variant or an adjustment):
 * its waiting lines, off the request path. Never throws — the product is saved either way;
 * a failure is logged and, when it can be, kept as that product's posting error.
 * GATED like /missing-costs/lines and the minute tick: confirming a goods cost re-plans wages and investor
 * shares, so a saver who may edit a product's cost but holds no 'accounting' capability confirms nothing (skipped quietly).
 */
export async function applySavedCostsAfterSave(env: Pick<Env, 'DB'> & Partial<Env>, saver: SessionUser, productId: string): Promise<SavedCostResult | null> {
  const db = env.DB;
  try {
    await requireCapability(env as Env, saver, 'accounting');
  } catch {
    return null;
  }
  const actor = saver.id;
  try {
    return await applySavedCosts(db, actor, { productId });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    console.error('saved_product_costs_failed', JSON.stringify({ product_id: productId, error: message }));
    try {
      if (await operationsInstalled(db)) await db.prepare(`INSERT INTO finance_posting_errors(event_key,order_id,message,last_attempt_at) VALUES (?,NULL,?,?)
        ON CONFLICT(event_key) DO UPDATE SET message=excluded.message,last_attempt_at=excluded.last_attempt_at`).bind(failureKey(productId), `تعذر تثبيت التكلفة المحفوظة لبنود هذا المنتج: ${message}`.slice(0, 500), new Date().toISOString()).run();
    } catch { /* the log above is the trail */ }
    return null;
  }
}

/** Orders a minute tick confirms: the tick shares its invocation's D1 budget with the order-finance recovery. */
export const SAVED_COST_ORDERS_PER_TICK = 1;
/**
 * «fix them» (owner 2026-11-30: «do not add button in Missing cost, fix them and push»): the minute tick confirms the
 * waiting lines itself, a few orders a tick until none is left — then each tick is one read that finds nothing. Trusted
 * code acting as the owner: the run is the owner's account (INITIAL_ADMIN_EMAIL, an admin row) and passes the same
 * 'accounting' gate as every other caller; with no such account nothing runs. Never throws.
 */
export async function drainSavedCosts(env: Env): Promise<SavedCostResult | null> {
  try {
    const email = String(env.INITIAL_ADMIN_EMAIL ?? '').trim().toLowerCase();
    if (!email || !(await operationsInstalled(env.DB))) return null;
    const owner = await env.DB.prepare("SELECT * FROM users WHERE lower(trim(email))=? AND role='admin' LIMIT 1").bind(email).first<SessionUser>();
    if (!owner) return null;
    try { await requireCapability(env, owner, 'accounting'); } catch { return null; }
    return await applySavedCosts(env.DB, owner.id, { rotate: true }, SAVED_COST_ORDERS_PER_TICK);
  } catch (e) {
    console.error('saved_product_costs_tick_failed', e instanceof Error ? e.message : String(e));
    return null;
  }
}

/** Did this save change a legacy cost cell? The product's own, or an option's / colour's cost or cost adjustment (no D1 read). */
export function savedCostChanged(prev: CostDoc | null, next: CostDoc | null): boolean {
  if (!prev || !next) return false;
  if ((prev.product_cost_iqd ?? null) !== (next.product_cost_iqd ?? null)) return true;
  const rows = (doc: CostDoc) => new Map([...(doc.options ?? []).map((o) => [`o:${o.id}`, o] as const), ...(doc.colors ?? []).map((c) => [`c:${c.id}`, c] as const)]);
  const a = rows(prev), b = rows(next);
  for (const key of new Set([...a.keys(), ...b.keys()])) {
    const x = a.get(key), y = b.get(key);
    if ((x?.cost_iqd ?? null) !== (y?.cost_iqd ?? null) || (x?.cost_adjust_iqd ?? null) !== (y?.cost_adjust_iqd ?? null)) return true;
  }
  return false;
}
type CostRow = { id: string; cost_iqd?: number | null; cost_adjust_iqd?: number | null };
type CostDoc = { product_cost_iqd?: number | null; options?: CostRow[]; colors?: CostRow[] };
