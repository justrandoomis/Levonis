import { Hono } from 'hono';
import type { Context } from 'hono';
import type { PosLineInput, PosSaved, PosSubmit } from '../../packages/contracts/src/pos';
import { canMoveMoney } from '../lib/adminScope';
import { auditStatements } from '../lib/audit';
import { planCollection } from '../lib/courierCollections';
import { newId, newOrderId, sha256Hex } from '../lib/crypto';
import { auditDeliveryMark, deliveryMarkStatements } from '../lib/deliveryMarks';
import { cleanStartInstalled } from '../lib/engineInstalled';
import { pumpAfter, waitUntilFrom } from '../lib/eventBus';
import { getOfficialUsdRate } from '../lib/fx/officialRate';
import { badRequest, conflict, forbidden, HttpError, int, jsonObject, str, unavailable } from '../lib/http';
import { planInventory, reservationFenceStatement, stockRowKey, type StockMove } from '../lib/inventory';
import { planLotConsumption } from '../lib/inventoryLots';
import { baghdadDay, fence, requireSerialWrite } from '../lib/operations';
import { planOrderFinanceSnapshot, recordFinancialFailure, runOrderFinancialEffects } from '../lib/orderFinance';
import { orderItemInsertStatement, warehouseOrderStatement } from '../lib/orderRows';
import { EMPTY_DIMENSIONS } from '../lib/physicalDimensions';
import { buildSettlementStatements } from '../lib/pointsOps';
import { parsePosServices, resolvePosLines, searchPosCatalog, type ResolvedPosLine } from '../lib/posCatalog';
import { planPosSerials } from '../lib/posSerials';
import { serviceTaskStatements } from '../lib/printerServices';
import { engineBasisOf, v2EstimateOf } from '../lib/pricingEngine/orderBasis';
import type { AppContext, Env } from '../lib/types';

type Line = ResolvedPosLine & { id: string };
type Desk = Context<AppContext>;
/** Purchase-time serials survive reprints after a device replacement. */
export async function posSerialsByItem(db: D1Database, id: string) {
  const rows = await db.prepare(`SELECT i.id, s.serial_raw FROM order_items i
    LEFT JOIN serial_assignments s ON s.order_item_id=i.id AND s.order_id=i.order_id
      AND s.idempotency_key = 'scan:pos:' || i.order_id || ':' || i.id || ':' || s.unit_index
    WHERE i.order_id=? ORDER BY i.rowid,s.unit_index,s.part_index`).bind(id)
    .all<{id:string;serial_raw:string|null}>();
  const values = new Map<string,string[]>();
  for (const r of rows.results) {
    if (!values.has(r.id)) values.set(r.id,[]);
    if (r.serial_raw) values.get(r.id)!.push(r.serial_raw);
  }
  return values;
}
const changed = () => conflict('تغيّرت بيانات البيع. راجع السعر والكمية والسيريالات.', 'POS_CHANGED');

export async function posAvailable(c: Desk) {
  if (!canMoveMoney(c.env, c.get('user'))) return false;
  return !!(await c.env.DB.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='warehouse_sales'").first());
}

export const posRoutes = new Hono<AppContext>();
// Mounted behind adminRoutes' requireAdmin. A sales clerk cannot choose the
// staff actor, a non-cash settlement, a buyer account or any inventory id.
posRoutes.use('*', async (c, next) => {
  if (!canMoveMoney(c.env, c.get('user'))) throw forbidden();
  c.header('Cache-Control', 'private, no-store');
  // The board hides the launcher while migrations catch up. A previously
  // opened tab must not offer stale stock, and a write must always fail closed.
  if (!await posAvailable(c)) {
    if (c.req.method === 'GET') return c.json({ products: [], available: false });
    throw unavailable('Warehouse sales unavailable', 'POS_UNAVAILABLE');
  }
  await next();
});
posRoutes.get('/products', async c => {
  const q = str(c.req.query('q'), 'q', { max: 100, required: false });
  const lang = c.req.query('lang');
  return c.json({ products: await searchPosCatalog(c.env, q, lang === 'ckb' || lang === 'en' ? lang : 'ar') });
});

function parseLines(input: unknown): PosLineInput[] {
  if (!Array.isArray(input) || !input.length || input.length > 25) throw badRequest('Invalid sale lines');
  let units = 0, scans = 0;
  return input.map(value => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw badRequest('Invalid sale item');
    const v = value as Record<string, unknown>;
    if (Object.keys(v).some(key => !['product_id', 'option_value_ids', 'color_id', 'qty', 'unit_price_iqd',
        'serials', 'services', 'services_revision'].includes(key)) ||
        !Array.isArray(v.option_value_ids) || v.option_value_ids.length > 30 || !Array.isArray(v.serials) ||
        typeof v.qty !== 'number' || typeof v.unit_price_iqd !== 'number') throw badRequest('Invalid sale item');
    const qty = int(v.qty, 'qty', { min: 1, max: 1000 });
    units += qty;
    scans += v.serials.length;
    if (units > 1000 || scans > 50) throw badRequest('Sale exceeds counter limits');
    const options = v.option_value_ids.map(id => str(id, 'option', { min: 1, max: 128 }));
    if (new Set(options).size !== options.length) throw badRequest('Duplicate product option');
    return {
      product_id: str(v.product_id, 'product_id', { min: 1, max: 128 }), qty,
      unit_price_iqd: int(v.unit_price_iqd, 'unit_price_iqd', { min: 1, max: 1_000_000_000 }),
      option_value_ids: options, color_id: str(v.color_id, 'color_id', { max: 128, required: false }) || null,
      serials: v.serials.map(code => str(code, 'serial', { min: 1, max: 512 })),
      ...parsePosServices(v.services, v.services_revision),
    };
  });
}

function parseSale(raw: Record<string, unknown>): PosSubmit {
  if (raw.payment_method_id !== 'cash' || raw.user_id !== undefined || raw.actor_id !== undefined) {
    throw badRequest('Invalid warehouse handover');
  }
  const key = str(raw.idempotency_key, 'idempotency_key', { min: 12, max: 120 });
  if (!/^[A-Za-z0-9_:-]+$/.test(key)) throw badRequest('Invalid request key');
  return {
    idempotency_key: key, payment_method_id: 'cash', lines: parseLines(raw.lines),
    customer_name: str(raw.customer_name, 'customer_name', { max: 70, required: false })
      .replace(/[\r\n\t\u202a-\u202e\u2066-\u2069]+/gu, ' ').trim(),
  };
}

async function planItems(db: D1Database, orderId: string, lines: Line[]) {
  const keys = lines.map(l => ({
    key: l.id, product_id: l.product_id, option_id: l.option_value_ids[0] ?? '',
    option_value_ids: l.option_value_ids, color_id: l.color_id, pricing_basis: 'direct' as const,
    route: null, regular_iqd: l.regular_iqd,
  }));
  const basis = await engineBasisOf(db, keys);
  const estimates = await v2EstimateOf(db, keys, await cleanStartInstalled(db));
  return lines.map(l => orderItemInsertStatement(db, orderId, {
    ...l, image: l.image ?? '', variant: [l.option_label, l.color_label].filter(Boolean).join(' • '),
    option_id: l.option_value_ids[0] ?? '', color_id: l.color_id ?? '', shipping_method_id: '',
    unit: l.unit_price_iqd, line: l.unit_price_iqd * l.qty, transport_snapshot: null,
    membership_discount_iqd: 0, membership_rule_id: null,
    cost_basis: l.cost_iqd === null ? 'unpriced' : 'snapshot', physical_dimensions: EMPTY_DIMENSIONS(),
  }, { ...basis.get(l.id), ...estimates.get(l.id), services_snapshot: l.services_snapshot }));
}

async function counterStock(db: D1Database, orderId: string, actor: string, lines: Line[]) {
  const moves: StockMove[] = lines.map(l => ({ line_id:l.id, product_id:l.product_id, qty:l.qty, targets:l.targets }));
  const holds = new Map<string, number>();
  for (const move of moves) {
    if (!move.targets.length) throw changed();
    for (const target of move.targets) {
      const key = stockRowKey(move.product_id, target);
      holds.set(key, (holds.get(key) ?? 0) + move.qty);
    }
  }
  const op = { operationId:orderId, orderId, actorUserId:actor, reason:'Warehouse sale' };
  const reserve = await planInventory(db, moves, { ...op, kind:'reserve' });
  if (reserve.rejected.length || !reserve.plannedLedgerRows) throw changed();
  const deduct = await planInventory(db, moves, { ...op, kind:'deduct', precedingReserve:holds });
  if (deduct.rejected.length || deduct.plannedLedgerRows !== reserve.plannedLedgerRows) throw changed();
  const lots = await planLotConsumption(db, orderId, moves);
  return {
    events:[...reserve.eventIds, ...deduct.eventIds],
    statements:[
      ...reserve.statements, reservationFenceStatement(db, orderId, 'reserve', reserve.plannedLedgerRows),
      ...deduct.statements, reservationFenceStatement(db, orderId, 'deduct', deduct.plannedLedgerRows),
      ...lots.statements,
    ],
  };
}

// Run the same idempotent posting/recovery path used at delivery. Inventory,
// serial coverage, receipt of cash, the accounting advance and the snapshot
// for wages/costs are already durable together, even if the worker restarts.
async function postDelivery(env: Env, orderId: string) {
  for (const stage of ['prepared','delivered'] as const) {
    try {
      await runOrderFinancialEffects(env, orderId, stage);
    } catch (e) {
      console.error('Warehouse financial posting pending', orderId, stage, e instanceof Error ? e.message : String(e));
      await recordFinancialFailure(env.DB, orderId, stage, e).catch(() => undefined);
    }
  }
}

async function save(c: Desk, sale: PosSubmit): Promise<PosSaved> {
  const { DB: db } = c.env;
  const user = c.get('user')!;
  const digest = await sha256Hex(JSON.stringify(sale));
  const replay = async (): Promise<PosSaved | null> => {
    const found = await db.prepare(`SELECT s.order_id, s.created_at, o.total_iqd, s.actor_id, s.request_digest
      FROM warehouse_sales s JOIN orders o ON o.id=s.order_id WHERE s.request_key=?`)
      .bind(sale.idempotency_key).first<PosSaved & { actor_id:string; request_digest:string }>();
    if (!found) return null;
    if (found.actor_id !== user.id || found.request_digest !== digest) {
      throw conflict('هذا الطلب مسجّل ببيانات أخرى.', 'POS_REQUEST_REUSED');
    }
    return { order_id:found.order_id, created_at:found.created_at, total_iqd:found.total_iqd,
      serials:[...(await posSerialsByItem(db,found.order_id)).values()] };
  };
  if (sale.lines.some(l => l.serials.length)) await requireSerialWrite(c.env, user);
  const previous = await replay();
  if (previous) return previous;

  const orderId = newOrderId();
  const at = new Date().toISOString();
  const day = baghdadDay(new Date(at));
  let amount = 0;
  let events:string[] = [];
  let serials:string[][] = [];
  try {
    const lines: Line[] = (await resolvePosLines(c.env, sale.lines)).map(l => ({...l, id:newId('oi')}));
    if (lines.length !== sale.lines.length) throw changed();
    amount = lines.reduce((s, l) => s + l.unit_price_iqd * l.qty, 0);
    if (!Number.isSafeInteger(amount) || amount <= 0 || amount > 1_000_000_000) throw badRequest('Invalid amount');
    const stock = await counterStock(db, orderId, user.id, lines);
    events = stock.events;
    const mark = await deliveryMarkStatements(c.env, { orderId, actor:user, at });
    const ref = 'pickup:' + mark.id;
    const collection = await planCollection(db, {
      id:ref, orderId, payer:'customer', amount, fee:0, day, reference:ref, categoryId:'', actor:user.id,
    }, true);
    if (collection.already || !mark.statements.length) throw changed();
    const statements = [
      ...lines.flatMap(l => l.guards),
      ...fence(db, 'NOT EXISTS(SELECT 1 FROM accounting_periods WHERE month=?)', [day.slice(0,7)]),
      warehouseOrderStatement(db, { id:orderId, name:sale.customer_name, amount, at,
        exchangeRate:(await getOfficialUsdRate(db)) ?? 1400 }),
      ...await planItems(db, orderId, lines),
      ...lines.flatMap(l => serviceTaskStatements(db, orderId, l.id, l.services_snapshot, at, l.qty)),
      ...stock.statements,
      // The mark's changes() test sees this single hard insert. FIFO allocations
      // must already exist for the investor/employee self-benefit test.
      db.prepare(`INSERT INTO warehouse_sales(order_id,actor_id,request_key,request_digest,created_at)
        VALUES(?,?,?,?,?)`).bind(orderId,user.id,sale.idempotency_key,digest,at),
      ...mark.statements,
      ...fence(db, 'EXISTS(SELECT 1 FROM order_delivery_marks WHERE id=? AND order_id=?)', [mark.id,orderId]),
      ...await planPosSerials(c.env,orderId,lines,user.id,at),
      ...await planOrderFinanceSnapshot(db,orderId,lines,at),
      ...collection.statements,
      ...buildSettlementStatements(c.env,orderId,{
        kind:'cod_collection', amountIqd:amount, eventKey:ref, reference:ref,
        recordedBy:'system', actorId:user.id, settledAt:at,
      }),
      ...(await auditStatements(db,user.id,'order.warehouse_sale',orderId,{
        source:'pos', payment_method:'cash', total_iqd:amount, items:lines.length, delivery_mark:mark.id,
      })).statements,
      ...(await auditStatements(db,user.id,'order.settlement',orderId,{
        kind:'cod_collection', event_key:ref, reference:ref, amount_iqd:amount, fully_settled:true,
      })).statements,
    ];
    await db.batch(statements);
    await auditDeliveryMark(db, user.id, orderId, mark.id, 'pos')
      .catch(e => console.error('Warehouse delivery audit failed', orderId, String(e)));
    serials = lines.map(l => l.serials);
  } catch (e) {
    // Concurrent replay can lose at any guard, even at the last serial.
    const committed = await replay();
    if (committed) return committed;
    if (e instanceof HttpError) throw e;
    if (/constraint failed|SERIAL_|POS_|inventory_lots/i.test(String(e))) throw changed();
    throw e;
  }
  pumpAfter(db, events, waitUntilFrom(c));
  await postDelivery(c.env, orderId);
  return { order_id:orderId, created_at:at, total_iqd:amount, serials };
}

posRoutes.post('/sales', async c => {
  const saved = await save(c, parseSale(await jsonObject(c)));
  return c.json({success:true,...saved});
});
