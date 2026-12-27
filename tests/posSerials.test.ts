import test from 'node:test';
import assert from 'node:assert/strict';
import { all, get, json, post, row } from './fixtures/app';
import { BOX, op, order, SN, SN2, SN3, world } from './fixtures/serialPrep';
import { planLotConsumption } from '../worker/lib/inventoryLots';
import { posSerialsByItem } from '../worker/routes/adminPos';
import { planPosSerials } from '../worker/lib/posSerials';

type World = ReturnType<typeof world>;
type Line = Parameters<typeof planPosSerials>[2][number];
const at = '2026-05-14T12:00:00.000Z';
const line = (serials: string[] = [SN]): Line => ({
  id: 'oi-pos', product_id: 'pA1', name: 'Bambu Lab A1 Combo', qty: serials.length, serials,
  option_value_ids: [], option_label: null, color_id: null, color_label: null, color_hex: null, image: null,
  unit_price_iqd: 899000, targets: [], serial_labels: ['Product SN'], ops_policy: '{}', cost_iqd: null,
  is_printer: true, regular_iqd: 899000, guards: [], pricing_snapshot: '{}', warranty_snapshot: null, services_snapshot: null,
});

async function plan(w: World, item: Line, name = 'علي') {
  const steps = await planPosSerials(w.env, 'ORD-POS', [item], 'adm', at);
  const lots = await planLotConsumption(w.db, 'ORD-POS', [{
    product_id: item.product_id, line_id: item.id, qty: item.qty,
    targets: [{ scope: 'base', scope_id: '', stock: item.qty, reserved: item.qty, low_stock_threshold: null, label: item.name }],
  }]);
  // The sale, inventory allocations, new serials and activation are committed
  // in one batch. No order, order item or unit exists when the planner runs.
  return [
    w.db.prepare(`INSERT INTO orders (id,user_id,status,address_snapshot,delivery_method_id,
      delivery_method_snapshot,payment_method_id,subtotal_iqd,exchange_rate,total_iqd,due_on_delivery_iqd,
      shipping_type,stage,created_at,updated_at,delivered_at,seller_type,origin)
      VALUES ('ORD-POS',NULL,'delivered',?,'pickup','{}','cash',899000,1400,899000,0,
        'direct','delivered',?,?,?,'levonis','pos')`).bind(JSON.stringify({ name }), at, at, at),
    w.db.prepare(`INSERT INTO order_items (id,order_id,product_id,name_snapshot,qty,unit_price_iqd,line_total_iqd,option_value_ids)
      VALUES (?,'ORD-POS',?,?,?,899000,?,'[]')`).bind(item.id, item.product_id, item.name, item.qty, item.qty * 899000),
    ...lots.statements,
    ...steps,
  ];
}

test('a guest sale resolves box labels, matches the actual FIFO lots and creates one activated device per serial', async () => {
  const w = world();
  w.raw.exec(`
    INSERT INTO inventory_lots (id,product_id,scope,scope_id,qty_received,qty_remaining,cost_basis,received_at)
      VALUES ('lot1','pA1','base','',1,1,'opening','${at}'), ('lot2','pA1','base','',1,1,'opening','${at}');
    INSERT INTO serial_inventory (serial_norm,serial_raw,box_sn,product_id,created_by)
      VALUES ('${SN2}','${SN2}','${BOX}','pA1','boss');
    INSERT INTO stock_serial_links (serial_norm,lot_id,linked_by,linked_at)
      VALUES ('${SN2}','lot1','boss','${at}');
  `);
  const stale = await plan(w, line([SN, BOX]));
  w.raw.exec("UPDATE serial_inventory SET box_sn='' WHERE serial_norm='" + SN2 + "'");
  await assert.rejects(w.db.batch(stale));
  assert.equal(row(w.raw, 'SELECT * FROM orders'), undefined);
  w.raw.prepare('UPDATE serial_inventory SET box_sn=? WHERE serial_norm=?').run(BOX, SN2);
  const item = line([SN, BOX]);
  const statements = await plan(w, item);
  assert.equal(row(w.raw, 'SELECT id FROM orders'), undefined);
  assert.equal(row(w.raw, 'SELECT * FROM serial_inventory WHERE serial_norm=?', SN), undefined);
  assert.deepEqual(item.serials, [SN, SN2]);
  await w.db.batch(statements);
  const units = all(w.raw, `SELECT s.serial_norm, a.lot_id, u.unit_index, u.owner_user_id, u.warranty_start_at
    FROM order_item_units u JOIN device_serials s ON s.unit_id=u.id
    JOIN serial_assignments a ON a.unit_id=u.id AND a.serial_norm=s.serial_norm AND a.activated_at IS NOT NULL
    JOIN order_item_inventory_allocations p ON p.id=a.allocation_id AND p.lot_id=a.lot_id
    WHERE u.order_id='ORD-POS' ORDER BY u.unit_index`);
  assert.deepEqual(units, [
    { serial_norm: SN, lot_id: 'lot2', unit_index: 1, owner_user_id: null, warranty_start_at: at },
    { serial_norm: SN2, lot_id: 'lot1', unit_index: 2, owner_user_id: null, warranty_start_at: at },
  ]);
});

test('a walk-in warranty can be issued later, printed, reissued and replaced, never claimed by guessing a serial', async () => {
  const w = world();
  await w.db.batch(await plan(w, line(), ''));
  const admin = w.as('boss');
  const path = '/api/admin/warranties';
  const desk = await json(await get(admin, path + '/orders/ORD-POS'));
  assert.equal(desk.order.invoice_no, 'ORD-POS');
  const unitId = row(w.raw, 'SELECT id FROM order_item_units')!.id;
  assert.equal((await json(await post(admin, path, { unit_id: unitId }))).code, 'CUSTOMER_INCOMPLETE');
  const issued = await post(admin, path, { unit_id: unitId, customer_name: 'علي', order_receipt_no: 'wrong' });
  assert.ok(issued.ok, await issued.text());
  const receipt = row(w.raw, "SELECT * FROM warranty_receipts WHERE status='active'")!;
  assert.equal(receipt.order_receipt_no, 'ORD-POS');
  assert.equal(receipt.user_id, null);
  assert.equal(receipt.customer_name, 'علي');
  const customer = w.as('u1');
  for (const serial of [SN, receipt.receipt_no]) {
    assert.equal((await json(await post(customer, '/api/devices/register', { serial }))).code, 'SERIAL_NOT_FOUND_OR_IN_USE');
  }
  const doc = await get(admin, path + '/' + receipt.id + '/document');
  assert.ok(doc.ok);
  assert.match(await doc.text(), /ORD-POS/);
  const reissued = await post(admin, path + '/' + receipt.id + '/reissue', { reason: 'replacement copy' });
  assert.ok(reissued.ok, await reissued.text());
  assert.equal(row(w.raw, "SELECT * FROM warranty_receipts WHERE status='active'")!.order_receipt_no, 'ORD-POS');
  const replaced = await post(admin, '/api/devices/admin/units/' + unitId + '/replace', { new_serial: SN2, reason: 'damaged part' });
  assert.ok(replaced.ok, await replaced.text());
  const replacement = row(w.raw, `SELECT u.owner_user_id, u.order_id, s.serial_norm, u.warranty_end_at
    FROM order_item_units u JOIN device_serials s ON s.unit_id=u.id WHERE u.replacement_of_unit_id=?`, unitId);
  assert.deepEqual(replacement, { owner_user_id: null, order_id: 'ORD-POS', serial_norm: SN2, warranty_end_at: receipt.warranty_end_at });
  assert.equal(row(w.raw, 'SELECT * FROM device_registrations'), undefined);
  assert.deepEqual((await posSerialsByItem(w.db, 'ORD-POS')).get('oi-pos'), [SN]);
});

test('invalid serial counts and concurrent online scans cannot leave a half-created POS order', async () => {
  const w = world();
  await assert.rejects(plan(w, { ...line(), qty: 2 }), { code: 'SERIALS_REQUIRED' });
  await assert.rejects(plan(w, { ...line(), product_id: 'pPLA' }), { code: 'SERIAL_NOT_REQUIRED' });
  await assert.rejects(plan(w, line([SN, SN])), { code: 'SERIAL_IN_USE_THIS_ORDER' });
  const oldRule = await plan(w, line());
  w.raw.exec("UPDATE serial_brand_rules SET version=version+1 WHERE id='sbr_bambu_lab'");
  await assert.rejects(w.db.batch(oldRule));
  assert.equal(row(w.raw, 'SELECT * FROM orders'), undefined);
  const pending = await plan(w, line([SN3, SN]));
  order(w.raw, 'ORD-OTHER', [{ id: 'other', product: 'pA1' }]);
  const scan = await post(w.as('adm'), '/api/admin/orders/ORD-OTHER/serials/scan', {
    order_item_id: 'other', unit_index: 1, code: SN, source: 'camera', op_id: op(),
  });
  assert.ok(scan.ok, await scan.text());
  await assert.rejects(w.db.batch(pending));
  assert.equal(row(w.raw, "SELECT id FROM orders WHERE id='ORD-POS'"), undefined);
  assert.equal(row(w.raw, 'SELECT * FROM order_item_units'), undefined);
  assert.equal(row(w.raw, 'SELECT * FROM serial_inventory WHERE serial_norm=?', SN3), undefined);
  assert.equal(row(w.raw, 'SELECT * FROM serial_assignments WHERE serial_norm=?', SN)!.order_id, 'ORD-OTHER');
});

test('a carton known to another FIFO slot cannot consume the wrong device or leave a partial sale', async () => {
  const w = world();
  w.raw.exec(`
    INSERT INTO inventory_lots (id,product_id,scope,scope_id,qty_received,qty_remaining,cost_basis,received_at)
      VALUES ('tracked','pA1','base','',1,1,'opening','${at}');
    INSERT INTO serial_inventory (serial_norm,serial_raw,product_id,created_by)
      VALUES ('${SN}','${SN}','pA1','boss');
    INSERT INTO stock_serial_links (serial_norm,lot_id,linked_by,linked_at)
      VALUES ('${SN}','tracked','boss','${at}');
    INSERT INTO inventory_unit_origins(id,incoming_id,purchase_line_id,purchase_id,unit_index,supplier_order_no,
        tracking_no,received_lot_id,current_lot_id,received_at,serial_norm)
      VALUES ('carton','incoming','line','purchase',1,'SUP-123','TRACK-123','tracked','tracked','${at}','${SN}');
  `);
  await assert.rejects(w.db.batch(await plan(w, line([SN2]))));
  assert.equal(row(w.raw, 'SELECT id FROM orders'), undefined);
  assert.equal(row(w.raw, 'SELECT qty_remaining FROM inventory_lots')!.qty_remaining, 1);
  await w.db.batch(await plan(w, line()));
  assert.equal(row(w.raw, 'SELECT qty_remaining FROM inventory_lots')!.qty_remaining, 0);
  assert.deepEqual(row(w.raw, `SELECT a.serial_norm, t.origin_id FROM serial_assignments a
    JOIN order_item_inventory_unit_assignments t ON t.allocation_id=a.allocation_id AND t.unit_index=a.unit_index`),
    { serial_norm: SN, origin_id: 'carton' });
});

test('a changed catalog policy invalidates the pending handover, plain filament gets no device', async () => {
  const w = world();
  const filament = { ...line(), product_id: 'pPLA', qty: 10, is_printer: false, name: 'PLA', serials: [], serial_labels: [] };
  const pending = await plan(w, filament);
  w.raw.exec(`UPDATE products SET ops_policy='{"serialized":true}' WHERE id='pPLA'`);
  await assert.rejects(w.db.batch(pending));
  assert.equal(row(w.raw, 'SELECT id FROM orders'), undefined);
  w.raw.exec(`UPDATE products SET ops_policy='{}' WHERE id='pPLA'`);
  await w.db.batch(await plan(w, filament));
  assert.equal(row(w.raw, 'SELECT * FROM order_item_units'), undefined);
  assert.equal(row(w.raw, 'SELECT * FROM serial_assignments'), undefined);
});
