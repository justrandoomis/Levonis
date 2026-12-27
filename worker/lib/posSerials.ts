/**
 * A counter sale confirms, deducts and hands over the order in one db.batch.
 * The order and the FIFO picks therefore do not exist at planning time. The
 * caller appends these statements AFTER the item and deduction statements.
 */
import type { Env } from './types';
import type { ResolvedPosLine } from './posCatalog';
import { newId } from './crypto';
import { ownUnitWindow, servicesSaleMonths } from './deviceOps';
import { fence } from './operations';
import { planCounterSerial, refuse, type LineFacts, type OrderFacts, type SerialSlot } from './serialAssignments';
import { serializationContext, lineDevicePolicy, printerProductSql, serializedProductSql } from './serialPolicy';
import { rulesForProducts, serialRuleRevisionSql } from './serialRules';

type SaleLine = ResolvedPosLine & { id: string };
type ProductFacts = { id: string; name: string; name_ar: string; ops_policy: string | null; condition_doc: string | null };
type Binding = Awaited<ReturnType<typeof planCounterSerial>>;

/**
 * Tracked cartons are picked by planUnitOriginConsumption at commit time.
 * Assign tracked slots and known serial lots before anonymous slots, so a
 * serial without a verified lot cannot consume a known device's only slot.
 * No lot at all is allowed for legacy stock with unknown cost. A recorded
 * serial lot or purchase origin, however, MUST agree with a real allocation.
 */
function allocationStatements(db: D1Database, orderId: string, bindings: Binding[]): D1PreparedStatement[] {
  const statements: D1PreparedStatement[] = [];
  const allocate = (id: string, fixed: boolean) => db.prepare(`
    UPDATE serial_assignments AS s
       SET (lot_id, allocation_id, lot_source) = (
         SELECT a.lot_id, a.id, COALESCE(s.lot_source, 'allocation')
         FROM order_item_inventory_allocations a
         LEFT JOIN order_item_inventory_unit_assignments t
           ON t.order_item_id=s.order_item_id AND t.unit_index=s.unit_index AND t.released_at IS NULL
         WHERE a.order_item_id=s.order_item_id AND a.order_id=s.order_id AND a.released_at IS NULL
           AND (s.lot_id IS NULL OR s.lot_id=a.lot_id)
           AND (t.id IS NULL OR (t.lot_id=a.lot_id AND t.allocation_id=a.id))
           AND a.qty > (SELECT COUNT(*) FROM serial_assignments x
                       WHERE x.order_item_id=s.order_item_id AND x.allocation_id=a.id AND x.released_at IS NULL)
         ORDER BY a.rowid LIMIT 1
       )
     WHERE s.id=? AND s.allocation_id IS NULL
       ${fixed ? `AND (s.lot_id IS NOT NULL OR EXISTS (
           SELECT 1 FROM order_item_inventory_unit_assignments t
           WHERE t.order_item_id=s.order_item_id AND t.unit_index=s.unit_index AND t.released_at IS NULL))` : ''}`).bind(id);
  for (const b of bindings) statements.push(allocate(b.id, true));

  // A serial assigned by the warehouse while this order was being built
  // invalidates the plan. A returned device's original intake link is history.
  const expected = JSON.stringify(bindings.map((b) => ({ id: b.id, lot: b.linkedLotId, resale: b.resale })));
  statements.push(...fence(db, `NOT EXISTS (
    SELECT 1 FROM json_each(?) j
    JOIN serial_assignments s ON s.id=json_extract(j.value,'$.id')
    LEFT JOIN stock_serial_links sl ON sl.serial_norm=s.serial_norm
    LEFT JOIN order_item_inventory_unit_assignments t
      ON t.order_item_id=s.order_item_id AND t.unit_index=s.unit_index AND t.released_at IS NULL
    LEFT JOIN inventory_unit_origins u ON u.id=t.origin_id
    LEFT JOIN inventory_unit_origins known ON known.serial_norm=s.serial_norm
    WHERE s.order_id=? AND (
      (json_extract(j.value,'$.resale')=0 AND (
        sl.lot_id IS NOT json_extract(j.value,'$.lot')
        OR EXISTS (SELECT 1 FROM order_items oi JOIN orders o ON o.id=oi.order_id
                   WHERE oi.id=sl.order_item_id AND oi.id<>s.order_item_id AND o.status<>'cancelled')
        OR (sl.lot_id IS NOT NULL AND sl.lot_id IS NOT s.lot_id)))
      OR (known.id IS NOT NULL AND known.id IS NOT t.origin_id)
      OR (t.id IS NOT NULL AND (
        u.id IS NULL OR u.unavailable_reason IS NOT NULL OR u.current_lot_id IS NOT t.lot_id
        OR t.lot_id IS NOT s.lot_id OR t.allocation_id IS NOT s.allocation_id
        OR (u.serial_norm IS NOT NULL AND u.serial_norm<>s.serial_norm)
      ))
    )
  )`, [expected, orderId]));
  for (const b of bindings) statements.push(allocate(b.id, false));
  return statements;
}

export async function planPosSerials(
  env: Env, orderId: string, lines: SaleLine[], actorId: string, at: string
): Promise<D1PreparedStatement[]> {
  const db = env.DB;
  const ids = [...new Set(lines.map((line) => line.product_id))];
  const [ctx, rows] = await Promise.all([
    serializationContext(db, ids),
    db.prepare('SELECT id,name,name_ar,ops_policy,condition_doc FROM products WHERE id IN (SELECT value FROM json_each(?))')
      .bind(JSON.stringify(ids)).all<ProductFacts>(),
  ]);
  const products = new Map(rows.results.map((p) => [p.id, p]));
  const physical = lines.map((line) => {
    const product = products.get(line.product_id);
    if (!product) throw refuse(409, 'SERIAL_FILING_CHANGED');
    const policy = lineDevicePolicy(product.ops_policy, product.id, ctx);
    if (!policy.serialized && line.serials.length) throw refuse(400, 'SERIAL_NOT_REQUIRED');
    if (policy.serialized && (line.serials.length !== line.qty || line.qty < 1 || line.qty > 500)) {
      throw refuse(400, 'SERIALS_REQUIRED');
    }
    if (line.is_printer !== ctx.printers.has(product.id)) throw refuse(409, 'SERIAL_FILING_CHANGED');
    return { line, product, policy };
  });
  // Never let a refile, a printer flag flip or a change to the base months
  // turn a preview into an unprotected sale.
  const policySnapshot = JSON.stringify(physical.map(({ product, policy }) => ({
    id: product.id, ops: product.ops_policy, printer: Number(ctx.printers.has(product.id)), serialized: Number(policy.serialized),
  })));
  const statements = fence(db, `NOT EXISTS (
    SELECT 1 FROM json_each(?) j LEFT JOIN products p ON p.id=json_extract(j.value,'$.id')
    WHERE p.id IS NULL OR p.ops_policy IS NOT json_extract(j.value,'$.ops')
       OR ${printerProductSql('p.id')} <> json_extract(j.value,'$.printer')
       OR COALESCE(${serializedProductSql('p.id', 'p.ops_policy', true)},0) <> json_extract(j.value,'$.serialized')
  )`, [policySnapshot]);
  const devices = physical.filter(({ policy }) => policy.serialized);
  if (!devices.length) return statements;

  const order: OrderFacts = {
    id: orderId, user_id: null, status: 'delivered', stage: 'delivered', shipping_type: 'direct',
    seller_type: 'levonis', delivery_remote_id: '', created_at: at, delivered_at: at,
  };
  const rules = await rulesForProducts(db, devices.map(({ product }) => product.id));
  const revisions = devices.map(({ product }) => {
    const rule = rules.get(product.id);
    if (!rule || rule.scope === 'legacy') throw refuse(409, 'SERIAL_RULE_CHANGED');
    const revision = rule.scope === 'product' || rule.scope === 'brand' ? rule.id + ':' + rule.version : null;
    return { id: product.id, revision };
  });
  statements.push(...fence(db, `NOT EXISTS (
    SELECT 1 FROM json_each(?) j JOIN products p ON p.id=json_extract(j.value,'$.id')
    WHERE ${serialRuleRevisionSql} IS NOT json_extract(j.value,'$.revision')
  )`, [JSON.stringify(revisions)]));
  const seen = new Set<string>();
  const bindings: Binding[] = [];
  for (const { line, product, policy } of devices) {
    const facts: LineFacts = {
      id: line.id, product_id: product.id, qty: line.qty, name_snapshot: line.name,
      option_snapshot: line.option_label ?? '', option_value_ids: JSON.stringify(line.option_value_ids),
      color_id: line.color_id ?? '', warranty_snapshot: line.warranty_snapshot,
      ops_policy: product.ops_policy, p_name: product.name, p_name_ar: product.name_ar,
      condition_doc: product.condition_doc, bundle_parent_item_id: null, is_bundle_parent: 0,
    };
    const { cov, policyVersion } = ownUnitWindow(policy.warranty_base_months, line.warranty_snapshot, at, line.services_snapshot);
    const coverage = {
      warranty_ext_months: cov.ext_months, delivered_at: at, policy_version: policyVersion,
      condition_doc: product.condition_doc, soldByServices: servicesSaleMonths(line.services_snapshot) !== null,
    };
    const rule = rules.get(product.id)!;
    // Combos use one Product SN per physical device, as in serialRequiredSlots.
    for (let n = 1; n <= line.qty; n++) {
      const slot: SerialSlot = {
        order_item_id: line.id, unit_index: n, part: 'device', part_index: 1,
        product_id: product.id, product_name: line.name, variant_label: line.option_label,
      };
      const unitId = newId('unit');
      const binding = await planCounterSerial(db, actorId, order, facts, slot, line.serials[n - 1], rule, unitId, coverage);
      if (seen.has(binding.norm)) throw refuse(409, 'SERIAL_IN_USE_THIS_ORDER');
      seen.add(binding.norm);
      line.serials[n - 1] = binding.raw; // Canonical Product SN (possibly resolved from a box barcode).
      bindings.push(binding);
      statements.push(...binding.stmts,
        db.prepare(`INSERT INTO order_item_units
          (id,order_id,order_item_id,product_id,owner_user_id,unit_index,delivered_at,
           warranty_base_months,warranty_ext_months,warranty_start_at,warranty_end_at,policy_version)
          VALUES (?,?,?,?,NULL,?,?,?,?,?,?,?)`)
          .bind(unitId, orderId, line.id, product.id, n, at, cov.base_months, cov.ext_months, at, cov.end_at, policyVersion)
      );
    }
  }
  statements.push(...allocationStatements(db, orderId, bindings));
  for (const binding of bindings) statements.push(...binding.activation);
  return statements;
}
