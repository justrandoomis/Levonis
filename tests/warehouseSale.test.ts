import test from 'node:test';
import assert from 'node:assert/strict';
import { get, json, patch, post, row, stubApp } from './fixtures/app';
import { sweepAutomaticReviews } from '../worker/lib/reviewAutoSweep';
import { setup } from './fixtures/printerOffers';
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

async function world() {
  const { raw, db } = setup();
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
  return { raw, db, app, printer };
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
