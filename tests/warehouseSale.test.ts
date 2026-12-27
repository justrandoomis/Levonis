import test from 'node:test';
import assert from 'node:assert/strict';
import { all, get, json, patch, post, row, stubApp } from './fixtures/app';
import { sweepAutomaticReviews } from '../worker/lib/reviewAutoSweep';
import { liveConfig, setConfig, setup, smart } from './fixtures/printerOffers';
import type { PosPrinterChoice, PosVariant } from '../packages/contracts/src/pos';
import { posPrinterFee } from '../src/components/adminOrders/posCart';
import { publishSeededV2 } from './fixtures/autoPublish';
import { adminRoutes } from '../worker/routes/admin';
import { adminFinancePeopleRoutes } from '../worker/routes/adminFinancePeople';
import { adminFinanceOperationsRoutes } from '../worker/routes/adminFinanceOperations';
import { participantOverview } from '../worker/lib/financeParticipants';
import { getOrderProfitBase } from '../worker/lib/orderProfit';

const url = '/api/admin/pos/sales';
const orders = '/api/admin/orders';
const pla = { product_id:'p_pla', option_value_ids:[], color_id:null, qty:10, unit_price_iqd:25000, serials:[] };
const sale = { lines:[pla], customer_name:'علي', idempotency_key:'sale-test-00001', payment_method_id:'cash' };
const serial = '03919D580607841';

async function world(config = liveConfig()) {
  const { raw, db } = setup({ config });
  raw.exec(`UPDATE products SET stock_reserved=2 WHERE id='p_pla';
    INSERT INTO users(id,email,name,role,admin_scope) VALUES ('worker','worker@x.co','Worker','admin','assistant');
    INSERT INTO inventory_lots(id,product_id,scope,qty_received,qty_remaining,unit_cost_iqd,total_cost_iqd,cost_basis,received_at)
      VALUES ('first','p_pla','base',6,6,14000,84000,'opening','2025-01-01'),
             ('second','p_pla','base',44,44,15000,660000,'opening','2025-01-02');`);
  await publishSeededV2(raw);
  const app = stubApp(db, { id:'owner', email:'boss@x.co', role:'admin', admin_scope:'full' }, a => {
    a.route('/api/admin', adminRoutes);
    a.route('/people', adminFinancePeopleRoutes);
    a.route('/operations', adminFinanceOperationsRoutes);
  });
  const a1 = await json(await get(app,'/api/admin/pos/products?q=A1'));
  const printer = { ...pla, product_id:'p_a1', unit_price_iqd:a1.products[0].variants[0].unit_price_iqd, qty:1, serials:[serial] };
  return { raw, db, app, printer, variant: a1.products[0].variants[0] as PosVariant };
}

test('ten walk-in spools: one order, one cash collection, FIFO, wages, reprint and retry', async () => {
  const { raw, db, app } = await world();
  const staff = await json(await post(app, '/people/staff', { user_id:'worker', start_work_date:'2025-01-01' }));
  assert.ok(staff.id, JSON.stringify(staff));
  const rule = await post(app,'/operations/rules',{ staff_id:staff.id, basis:'unit', amount:1000, milestone:'delivered' });
  assert.equal(rule.status,200,await rule.text());
  for (let i=0; i<10; i++) {
    const result = await json(await post(app, '/people/staff/'+staff.id+'/reconcile', {}));
    if (result.reconciliation.state === 'complete') break;
    assert.notEqual(i,9,JSON.stringify(result));
  }
  const catalog = await json(await get(app, '/api/admin/pos/products?q=PLA'));
  assert.ok(catalog.products?.length, JSON.stringify(catalog));
  const saved = await json(await post(app, url, sale));
  assert.ok(saved.success, JSON.stringify(saved));
  const id = saved.order_id;
  assert.match(id, /^ORD-/);
  assert.equal(saved.total_iqd, 250000);
  assert.deepEqual(await json(await post(app, url, sale)), saved);
  assert.equal((await post(app, url, { ...sale, customer_name:'other' })).status,409);
  assert.deepEqual(row(raw,'SELECT user_id,origin,status,total_iqd FROM orders WHERE id=?',id),
    {user_id:null,origin:'pos',status:'delivered',total_iqd:250000});
  assert.deepEqual(row(raw,'SELECT actor_id,COUNT(*) n FROM warehouse_sales'), {actor_id:'owner',n:1});
  assert.deepEqual(row(raw,"SELECT stock,stock_reserved FROM products WHERE id='p_pla'"),{stock:40,stock_reserved:2});
  assert.equal(row(raw,'SELECT SUM(cogs_iqd) n FROM order_item_inventory_allocations')!.n,144000);
  assert.equal(row(raw,'SELECT COUNT(*) n FROM order_payment_settlements')!.n,1);
  assert.equal(row(raw,'SELECT COUNT(*) n FROM finance_collections')!.n,1);
  assert.equal(row(raw,'SELECT COUNT(*) n FROM users')!.n,3);
  assert.equal(row(raw,"SELECT COUNT(*) n FROM audit_log WHERE action='finance.order_delivered'")!.n,1);
  const later = new Date(Date.parse(saved.created_at)+8*86400000).toISOString();
  assert.equal((await sweepAutomaticReviews(db,later)).scanned,0);
  assert.equal((await json(await patch(app,orders+'/'+id,{status:'shipped'}))).code,'POS_ALREADY_DELIVERED');
  assert.equal((await participantOverview(db,'worker')).summary.staff_iqd,10000);
  const { totals } = await getOrderProfitBase(db,id);
  assert.equal(totals.units,10);
  assert.equal(totals.cogs_iqd,144000);
  assert.equal(totals.collected_iqd,250000);
  assert.equal(totals.collection_difference_iqd,0);
  assert.equal(totals.wages_iqd,10000);
  assert.equal(totals.contribution_profit_iqd,96000);
  const list = await json(await get(app,orders+'?scope=delivered&sales_channel=pos'));
  assert.equal(list.orders?.[0]?.id,id, JSON.stringify(list).slice(0,400));
  const detail = await json(await get(app, orders+'/'+id));
  assert.equal(detail.order?.sold_by?.name,'Owner',JSON.stringify(detail).slice(0,400));
  const receipt = await (await get(app,orders+'/'+id+'/receipt')).text();
  assert.ok(receipt.includes(id) && receipt.includes('علي'));
});

test('guest printer can be found by serial and reprinted by order number',async () => {
  const {raw,app,printer} = await world();
  const body = {...sale,customer_name:'',lines:[printer]};
  const saved = await json(await post(app,url,body));
  assert.ok(saved.success, JSON.stringify(saved));
  assert.deepEqual(saved.serials,[[serial]]);
  assert.deepEqual(await json(await post(app,url,body)),saved);
  assert.deepEqual(row(raw,'SELECT owner_user_id,warranty_start_at FROM order_item_units'),{owner_user_id:null,warranty_start_at:saved.created_at});
  const list = await json(await get(app,orders+'?q='+serial));
  assert.equal(list.orders?.[0]?.id,saved.order_id,JSON.stringify(list).slice(0,400));
  const html = await (await get(app,orders+'/'+saved.order_id+'/receipt')).text();
  assert.ok(html.includes(serial));
  assert.ok(!(await post(app,url,{...body,idempotency_key:'another-sale-key'})).ok);
  assert.equal(row(raw,"SELECT stock FROM products WHERE id='p_a1'")!.stock,4);
});

test('authorization, changed price, held stock, missing serial and late failure leave sales and stock untouched', async () => {
  const {raw,db,app,printer} = await world();
  const assistant = stubApp(db,{id:'worker',email:'worker@x.co',role:'admin',admin_scope:'assistant'},a=>a.route('/api/admin',adminRoutes));
  assert.equal((await post(assistant,url,sale)).status,403);
  for (const line of [{...pla,unit_price_iqd:1},{...pla,qty:49},{...printer,serials:[]}]) {
    const response = await post(app,url,{...sale,lines:[line]});
    assert.ok(response.status >= 400 && response.status < 500, await response.text());
  }
  raw.exec("CREATE TRIGGER fail_late BEFORE INSERT ON order_payment_settlements BEGIN SELECT RAISE(ABORT,'POS_TEST'); END");
  const lost = await json(await post(app,url,{...sale,lines:[pla,printer]}));
  assert.equal(lost.code,'POS_CHANGED', JSON.stringify(lost));
  for (const table of ['orders','order_items','order_item_units','warehouse_sales','finance_collections','order_item_inventory_allocations']) {
    assert.equal(row(raw,'SELECT COUNT(*) n FROM '+table)!.n,0,table);
  }
  assert.deepEqual(row(raw,"SELECT stock,stock_reserved FROM products WHERE id='p_pla'"),{stock:50,stock_reserved:2});
});

test('counter printer uses published Smart Choice and prices each customization against the shared stock', async () => {
  const { raw, app, printer, variant } = await world(liveConfig({ price_anchor: 'smart' }));
  const { services, services_offer: offer, printer_base_iqd: base } = variant;
  assert.ok(services && offer && base != null);
  assert.deepEqual(services, smart(null));
  assert.equal(offer.packages.smart?.price_iqd, 44_000);
  assert.equal(base, 796_000);
  assert.equal(variant.unit_price_iqd, 840_000); // Smart is already in this price.
  const custom: PosPrinterChoice = { ...services, package: 'custom', warranty: 'w24', care: 'none', packaging: 'extra' };
  const bare: PosPrinterChoice = { ...services, package: 'just', warranty: 'none', care: 'none', ack_no_warranty: true };
  const lines = [services, custom, bare].map((choice, i) => {
    const fee = posPrinterFee(offer, choice);
    assert.ok(fee !== null);
    return { ...printer, serials: [serial.slice(0, -1) + (i + 1)], services: choice,
      services_revision: offer.revision, unit_price_iqd: base + fee };
  });
  // Each configuration fits separately, but they draw from the same five printers.
  const tooMany = lines.map((l, i) => ({ ...l, qty: 2, serials: [...l.serials, serial.slice(0, -1) + (i + 4)] }));
  const refused = await json(await post(app, url, { ...sale, lines: tooMany }));
  assert.equal(refused.code, 'POS_STOCK_CHANGED', JSON.stringify(refused));
  assert.equal(row(raw, "SELECT stock FROM products WHERE id='p_a1'")!.stock, 5);
  const saved = await json(await post(app, url, { ...sale, lines }));
  assert.ok(saved.success, JSON.stringify(saved));
  assert.equal(saved.total_iqd, 840_000 + 903_000 + 796_000);
  assert.equal(row(raw, "SELECT stock FROM products WHERE id='p_a1'")!.stock, 2);
  const captured = all(raw, `
    SELECT d.serial_raw AS serial, i.unit_price_iqd AS price, u.warranty_base_months AS months,
      u.warranty_ext_months AS extra, json_extract(i.services_snapshot,'$.selection.package') AS package,
      json_extract(i.services_snapshot,'$.selection.delivery') AS delivery,
      json_extract(i.services_snapshot,'$.fee_iqd') AS fee, json_extract(i.services_snapshot,'$.care_months') AS care
    FROM order_items i JOIN order_item_units u ON u.order_item_id=i.id
    JOIN device_serials d ON d.unit_id=u.id WHERE i.order_id=? ORDER BY d.serial_raw
  `, saved.order_id);
  assert.deepEqual(captured, [
    { serial, price: 840_000, months: 12, extra: 0, package: 'smart', delivery: 'pickup', fee: 44_000, care: 12 },
    { serial: '03919D580607842', price: 903_000, months: 24, extra: 0, package: 'custom', delivery: 'pickup', fee: 107_000, care: 0 },
    { serial: '03919D580607843', price: 796_000, months: 0, extra: 0, package: 'just', delivery: 'pickup', fee: 0, care: 0 },
  ]);
  assert.deepEqual(all(raw, 'SELECT kind, choice, qty FROM order_service_tasks WHERE order_id=? ORDER BY rowid', saved.order_id), [
    { kind: 'packaging', choice: 'standard', qty: 1 },
    { kind: 'packaging', choice: 'extra', qty: 1 },
    { kind: 'packaging', choice: 'standard', qty: 1 },
  ]);
  const receipt = await (await get(app, orders + '/' + saved.order_id + '/receipt')).text();
  for (const label of ['الاختيار الذكي', 'الضمان: 24', 'بلا ضمان', 'تغليف حماية إضافي', ...lines.flatMap(l => l.serials)]) {
    assert.ok(receipt.includes(label), label);
  }
});

test('invalid, stale or repriced counter choices leave the order, serial and stock untouched', async () => {
  const { raw, app, printer, variant } = await world();
  const { services, services_offer: offer } = variant;
  assert.ok(services && offer);
  assert.equal(variant.unit_price_iqd, 884_000); // No anchor, so Smart is added once.
  const line = { ...printer, services, services_revision: offer.revision };
  const refuse = async (overrides: object, status: number, code: string) => {
    const res = await post(app, url, { ...sale, lines: [{ ...line, ...overrides }] });
    const result = await json(res);
    assert.equal(res.status, status, JSON.stringify(result));
    assert.equal(result.code, code);
  };
  for (const patch of [
    { package: 'custom', warranty: 'none', ack_no_warranty: false },
    { delivery: 'personal' }, { inspection: 'full' }, { academy: 'live_whatsapp' },
    { extras: { membershipPlanId: 'pro' } }, { confirmed: false },
  ]) await refuse({ services: { ...services, ...patch } }, 400, 'POS_INVALID_SERVICES');
  await refuse({ services_revision: undefined }, 400, 'POS_INVALID_SERVICES');
  await refuse({ services: { ...services, warranty: 'w24' } }, 409, 'POS_SERVICES_CHANGED');
  await refuse({ unit_price_iqd: 840_000 }, 409, 'POS_PRICE_CHANGED');
  setConfig(raw, liveConfig({ revision: offer.revision + 1 }));
  await refuse({}, 409, 'POS_SERVICES_CHANGED');
  assert.equal(row(raw, "SELECT stock FROM products WHERE id='p_a1'")!.stock, 5);
  for (const table of ['orders', 'order_item_units', 'device_serials', 'serial_assignments', 'finance_collections']) {
    assert.equal(row(raw, 'SELECT COUNT(*) n FROM ' + table)!.n, 0, table);
  }
});
