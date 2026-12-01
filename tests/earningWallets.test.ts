/**
 * THE TWO WALLETS on the one earnings ledger (owner rulings 2026-12-01; DECISIONS row 379; migration 0249;
 * worker/lib/earningWallets.ts, financeParticipants.ts).
 *
 * The hold (printer 7 days after delivery, other goods and services 0, investor profit the same), work earnings
 * waiting for the order's cash, a policy version that never reprices an earlier delivery, the statuses, a return
 * inside the hold that leaves no debt, withdrawals chosen per wallet (no cross-wallet allocation; a legacy mixed
 * request still reads correctly), and every screen — «أرباحي», People, the staff card, Payroll, the order detail —
 * reading the same figures.
 *
 * Every figure is invented. Run: node --import tsx --test tests/earningWallets.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { all, asD1, count, freshDb, get, json, post, row, stubApp } from './fixtures/app';
import { financeEarningsRoutes } from '../worker/routes/financeEarnings';
import { adminFinancePeopleRoutes } from '../worker/routes/adminFinancePeople';
import { adminFinanceOperationsRoutes } from '../worker/routes/adminFinanceOperations';
import { participantAdvanceState, participantEntries, participantSources, participantSummary } from '../worker/lib/financeParticipants';
import { staffPeriodReport } from '../worker/lib/financeParticipantReports';
import { addDays, earningStatus, holdPolicies, releaseOf, withdrawalWallet, type HoldPolicy } from '../worker/lib/earningWallets';
import { baghdadDay } from '../worker/lib/operations';
import { investorFingerprintSql } from '../worker/lib/investorFinance';

const NOW = new Date().toISOString(), TODAY = baghdadDay();

function setup() {
  const raw = freshDb();
  raw.exec(`INSERT INTO users(id,email,name,role,admin_scope,email_verified_at) VALUES
    ('boss','boss@x.co','Owner','admin','full','2026-01-01T00:00:00.000Z'),('staff','staff@x.co','Sajjad','admin','assistant',NULL),('buyer','buyer@x.co','Buyer','customer',NULL,NULL);
    UPDATE finance_staff SET user_id='staff' WHERE id='staff_sajjad';
    INSERT INTO expense_categories(id,slug,name_ar) VALUES ('wages','test-wages','أجور');
    INSERT INTO catalogs(id,slug,name_ar,name_en,is_printer_catalog) VALUES ('cat-printers','w-printers','طابعات','Printers',1),('cat-fil','w-filament','خيوط','Filament',0);
    INSERT INTO products(id,name,slug,price_iqd,stock) VALUES ('p','Printer','w-printer',50000,3),('f','Filament','w-fil',10000,9);
    INSERT INTO product_catalogs(product_id,catalog_id,position) VALUES ('p','cat-printers',1),('f','cat-fil',1);`);
  const db = asD1(raw);
  const make = (id: string, scope = 'assistant') => stubApp(db, { id, email: id === 'boss' ? 'boss@x.co' : `${id}@x.co`, role: 'admin', admin_scope: scope },
    (a) => { a.route('/e', financeEarningsRoutes); a.route('/a', adminFinancePeopleRoutes); a.route('/f', adminFinanceOperationsRoutes); });
  const order = (id: string, product: 'p' | 'f', deliveredAt: string, due: number, status = 'delivered') => {
    raw.prepare(`INSERT INTO orders(id,user_id,status,address_snapshot,delivery_method_id,delivery_method_snapshot,payment_method_id,subtotal_iqd,exchange_rate,total_iqd,due_on_delivery_iqd,created_at,delivered_at)
      VALUES (?,'buyer',?,'{}','standard','{}','cash',?,1500,?,?,?,?)`).run(id, status, due, due, due, deliveredAt, deliveredAt);
    raw.prepare(`INSERT INTO order_items(id,order_id,product_id,name_snapshot,qty,unit_price_iqd,line_total_iqd) VALUES (?,?,?,?,1,?,?)`).run(`${id}:1`, id, product, product, due, due);
  };
  const cost = (id: string, orderId: string, amount: number, opts: { line?: boolean; group?: string; staff?: string } = {}) => raw.prepare(`INSERT INTO finance_order_costs(id,order_id,order_item_id,rule_id,rule_version,rule_name,group_key,staff_id,category_id,milestone,base_iqd,qty,amount_iqd,cost_day,state,snapshot)
    VALUES (?,?,?,?,1,'تجهيز',?,?,'wages','delivered',0,1,?,?,'approved','{}')`).run(id, orderId, opts.line === false ? null : `${orderId}:1`, `rule:${id}`, opts.group ?? 'prep', opts.staff ?? 'staff_sajjad', amount, TODAY);
  const collect = (orderId: string, amount: number, day = TODAY, payer = 'courier') => raw.prepare(`INSERT INTO finance_collections(id,order_id,payer,amount_iqd,fee_iqd,collection_day,actor_id,created_at) VALUES (?,?,?,?,0,?,'boss',?)`).run(`col:${orderId}:${amount}:${day}`, orderId, payer, amount, day, NOW);
  const investor = (amount: number) => raw.exec(`INSERT INTO incoming_inventory(id,product_id,scope,qty_ordered,purchase_unit_iqd) VALUES ('inv-in','p','base',1,20000);
    INSERT INTO investment_contracts(id,incoming_id,user_id,name,principal_iqd,capital_share_bps,profit_share_bps,loss_share_bps,created_by,created_at,request_json)
      VALUES ('k','inv-in','staff','Investment',20000,10000,3500,0,'boss','now','{}');
    INSERT INTO finance_investor_earnings(id,user_id,contract_id,kind,title,amount_iqd,accrued_iqd,state,day,updated_at)
      VALUES ('invprofit:k','staff','k','investor_profit','Investment profit',${amount},${amount},'available','2026-11-20','now')`);
  return { raw, db, boss: make('boss', 'full'), self: make('staff'), order, cost, collect, investor };
}
const ledger = async (db: D1Database, today: string) => {
  const sources = await participantSources(db, 'staff', 'account', { today });
  const advance = await participantAdvanceState(db, 'staff');
  return { sources, summary: participantSummary(sources, advance.balance), entries: participantEntries(sources, true, advance.balance) };
};

// ═══════════════════════════════════════════════ the rules, pure

test('the seeded policies are the owner’s rulings, and a policy version is immutable', async () => {
  const raw = freshDb(), policies = await holdPolicies(asD1(raw));
  const by = (w: string, s: string) => policies.find((p) => p.wallet === w && p.scope === s);
  for (const w of ['work', 'investor']) {
    assert.deepEqual([by(w, 'printer')?.hold_days, by(w, 'goods')?.hold_days, by(w, 'service')?.hold_days], [7, 0, 0], w);
    assert.equal(by(w, 'printer')?.basis, 'collected');
    assert.equal(by(w, 'printer')?.effective_from, '2026-12-01');
  }
  assert.throws(() => raw.exec("UPDATE finance_hold_policies SET hold_days=1 WHERE id='hold:work:printer:v1'"), /immutable/);
  assert.throws(() => raw.exec("DELETE FROM finance_hold_policies WHERE id='hold:work:printer:v1'"), /immutable/);
});

test('release: printer 7 days after delivery, once the cash is collected; goods and services at once; earlier deliveries keep the old rule', async () => {
  const P = await holdPolicies(asD1(freshDb()));
  const printer = { delivered_day: '2026-12-05', collected: false, collected_day: null, scope: 'printer' as const };
  assert.deepEqual(releaseOf(P, 'work', printer, '2026-12-20'), { released: false, wait: 'collection', release_day: '2026-12-12', hold_days: 7, policy_id: 'hold:work:printer:v1' }, 'no cash, no release — however long ago');
  const cash = { ...printer, collected: true, collected_day: '2026-12-05' };
  assert.equal(releaseOf(P, 'work', cash, '2026-12-11').wait, 'hold');
  assert.equal(releaseOf(P, 'work', cash, '2026-12-11').release_day, '2026-12-12');
  assert.equal(releaseOf(P, 'work', cash, '2026-12-12').released, true, 'the seventh day after delivery');
  assert.equal(releaseOf(P, 'work', { ...cash, collected_day: '2026-12-15' }, '2026-12-14').release_day, '2026-12-15', 'cash after the hold: released on the cash');
  assert.equal(releaseOf(P, 'investor', cash, '2026-12-11').release_day, '2026-12-12', 'investor profit: the same hold');
  assert.equal(releaseOf(P, 'work', { ...cash, scope: 'goods' }, '2026-12-05').released, true, 'other goods: 0 days');
  assert.equal(releaseOf(P, 'work', { ...cash, scope: 'service' }, '2026-12-05').released, true, 'services: 0 days');
  assert.equal(releaseOf(P, 'work', { ...printer, scope: 'goods' }, '2026-12-30').wait, 'collection', 'goods still wait for the cash');
  assert.equal(releaseOf(P, 'work', { ...printer, delivered_day: '2026-11-30' }, '2026-11-30').released, true, 'delivered before the policy: the old rule');
  assert.equal(releaseOf(P, 'work', { ...printer, delivered_day: null }, '2026-12-30').released, true, 'not delivered: eligibility decides, not the hold');
  // A later version never reprices an earlier delivery.
  const v2: HoldPolicy[] = [...P, { id: 'v2', wallet: 'work', scope: 'printer', hold_days: 14, basis: 'collected', effective_from: '2026-12-10' }];
  assert.equal(releaseOf(v2, 'work', cash, '2026-12-12').released, true, 'delivered 5 Dec: still 7 days');
  assert.equal(releaseOf(v2, 'work', { ...cash, delivered_day: '2026-12-10', collected_day: '2026-12-10' }, '2026-12-20').release_day, '2026-12-24', 'delivered 10 Dec: the new 14 days');
  assert.equal(addDays('2026-12-28', 7), '2027-01-04');
});

test('statuses: pending (with its reason and day), available, withdrawn, held, cancelled, refunded, adjusted', () => {
  const base = { kind: 'staff', amount_iqd: 5000, accrued_iqd: 5000, paid_iqd: 0, held_iqd: 0, available_iqd: 5000, eligible: true, recorded_iqd: 5000, order_status: 'delivered' };
  assert.equal(earningStatus(base).status, 'available');
  assert.deepEqual(earningStatus({ ...base, available_iqd: 0, release_wait: 'hold', release_day: '2026-12-12' }), { status: 'pending', reason: 'hold', release_day: '2026-12-12', tags: [] });
  assert.equal(earningStatus({ ...base, available_iqd: 0, release_wait: 'collection' }).reason, 'collection');
  assert.equal(earningStatus({ ...base, blocked: 1 }).reason, 'recalculation');
  assert.equal(earningStatus({ ...base, pending_cost: 1 }).reason, 'cost');
  assert.equal(earningStatus({ ...base, held_iqd: 5000, available_iqd: 0 }).status, 'held');
  assert.equal(earningStatus({ ...base, paid_iqd: 5000, available_iqd: 0 }).status, 'withdrawn');
  assert.equal(earningStatus({ ...base, accrued_iqd: 0, amount_iqd: 0, order_status: 'cancelled' }).status, 'cancelled');
  assert.deepEqual(earningStatus({ ...base, accrued_iqd: 0, amount_iqd: 0, refunded: 1 }).status, 'refunded');
  assert.deepEqual(earningStatus({ ...base, accrued_iqd: 3000, amount_iqd: 3000, refunded: 1 }).tags, ['refunded'], 'part refunded: the rest is still available');
  assert.deepEqual(earningStatus({ ...base, adjusted: 1 }), { status: 'available', reason: null, release_day: null, tags: ['adjusted'] });
  assert.equal(earningStatus({ ...base, accrued_iqd: 0, amount_iqd: 0, adjusted: 1 }).status, 'adjusted');
});

test('a withdrawal’s wallet: its own column, else its allocations; a legacy mixed request reads «mixed»', () => {
  assert.equal(withdrawalWallet({ wallet: 'work', balance_type: 'earnings' }, ['staff']), 'work');
  assert.equal(withdrawalWallet({ wallet: null, balance_type: 'earnings' }, ['staff', 'investor_profit']), 'mixed');
  assert.equal(withdrawalWallet({ wallet: null, balance_type: 'earnings' }, ['investor_profit']), 'investor');
  assert.equal(withdrawalWallet({ wallet: null, balance_type: 'capital' }, ['investor_capital']), 'capital');
});

// ═══════════════════════════════════════════════ the ledger

test('a work earning waits for the cash, then the printer’s 7 days; the net never moves; an earlier delivery is untouched', async () => {
  const x = setup();
  x.order('op', 'p', NOW, 55000); x.cost('c1', 'op', 7000);
  x.order('of', 'f', NOW, 10000); x.cost('c2', 'of', 3000); x.collect('of', 10000);
  x.order('old', 'p', '2026-11-20T09:00:00.000Z', 50000); x.cost('c3', 'old', 4000);
  let l = await ledger(x.db, TODAY);
  const c1 = () => l.sources.find((s) => s.id === 'c1')!;
  assert.deepEqual([c1().release_wait, c1().available_iqd], ['collection', 0], 'COD not recorded yet');
  assert.equal(l.sources.find((s) => s.id === 'c2')!.available_iqd, 3000, 'filament, collected: no hold');
  assert.equal(l.sources.find((s) => s.id === 'c3')!.available_iqd, 4000, 'delivered before the policy: available as before, even uncollected');
  const w = l.summary.wallets.work;
  assert.deepEqual([w.net_iqd, w.available_iqd, w.pending_iqd, w.waiting_collection_iqd], [14000, 7000, 7000, 7000]);
  assert.equal(l.summary.staff_net_iqd, 14000);
  assert.equal(l.entries.find((e) => e.id === 'c1')!.status, 'pending');
  assert.equal(l.entries.find((e) => e.id === 'c1')!.status_reason, 'collection');

  x.collect('op', 55000);
  l = await ledger(x.db, TODAY);
  assert.deepEqual([c1().release_wait, c1().release_day], ['hold', addDays(TODAY, 7)]);
  assert.equal(l.summary.wallets.work.next_release_day, addDays(TODAY, 7));
  assert.deepEqual([l.summary.wallets.work.available_iqd, l.summary.wallets.work.waiting_hold_iqd, l.summary.staff_net_iqd], [7000, 7000, 14000]);
  l = await ledger(x.db, addDays(TODAY, 6));
  assert.equal(l.summary.wallets.work.available_iqd, 7000, 'day six: still held');
  l = await ledger(x.db, addDays(TODAY, 7));
  assert.deepEqual([l.summary.wallets.work.available_iqd, l.summary.wallets.work.pending_iqd, l.summary.staff_net_iqd], [14000, 0, 14000], 'released; the net is the same');
  assert.equal(l.entries.find((e) => e.id === 'c1')!.status, 'available');
});

test('a service commission waits for the cash but not the printer’s hold; a printer order-level wage takes the printer’s', async () => {
  const x = setup();
  x.order('op', 'p', NOW, 55000); x.collect('op', 55000);
  x.cost('svc', 'op', 7000, { group: 'service_commission' }); x.cost('ord', 'op', 2500, { line: false, group: 'replies' });
  const l = await ledger(x.db, TODAY);
  assert.equal(l.sources.find((s) => s.id === 'svc')!.available_iqd, 7000);
  assert.equal(l.sources.find((s) => s.id === 'ord')!.release_wait, 'hold');
});

test('a return inside the hold leaves no debt: nothing could be withdrawn, so nothing was overpaid', async () => {
  const x = setup();
  x.order('op', 'p', NOW, 55000); x.cost('c1', 'op', 7000); x.collect('op', 55000);
  const refused = await post(x.self, '/e/withdrawals', { operation_id: 'wd-in-hold', amount_iqd: 7000, wallet: 'work' });
  assert.equal(refused.status, 400, 'inside the hold nothing is withdrawable');
  x.raw.exec(`INSERT INTO return_cases(id,order_id,order_item_id,user_id,qty,reason,state,resolution,decided_at) VALUES ('rc','op','op:1','buyer',1,'defective','resolved','refund','${NOW}');
    INSERT INTO finance_cost_adjustments(id,cost_id,kind,delta_iqd,before_iqd,after_iqd,adjustment_day,created_at) VALUES ('ret','c1','recalculation',-7000,7000,0,'${TODAY}','${NOW}')`);
  const l = await ledger(x.db, TODAY);
  assert.deepEqual([l.summary.staff_net_iqd, l.summary.staff_debt_iqd, l.summary.wallets.work.available_iqd], [0, 0, 0]);
  assert.equal(l.entries.find((e) => e.id === 'c1')!.status, 'refunded');
});

test('an investor’s profit of a printer sale waits the same 7 days', async () => {
  const x = setup();
  x.investor(5000);
  x.order('op', 'p', NOW, 50000); x.collect('op', 50000);
  x.raw.exec(`INSERT INTO inventory_lots(id,product_id,scope,scope_id,qty_received,qty_remaining,unit_cost_iqd,purchase_unit_iqd,shipping_share_iqd,internal_share_iqd,total_cost_iqd,cost_basis,received_at,incoming_id)
    VALUES ('lot','p','base','',1,0,20000,20000,0,0,20000,'received','${NOW}','inv-in')`);
  x.raw.exec(`INSERT INTO order_item_inventory_allocations(id,order_id,order_item_id,lot_id,scope,qty,unit_cost_iqd,cogs_iqd,idempotency_key) VALUES ('al','op','op:1','lot','base',1,20000,20000,'spent:al');
    INSERT INTO investor_allocation_results(allocation_id,contract_id,profit_iqd,capital_iqd,loss_iqd,eligible,pending,snapshot,version) VALUES ('al','k',2000,20000,0,1,0,'{}',1)`);
  // A current sale: its snapshot carries today's source fingerprint (a stale one is held by the older rule, never twice).
  x.raw.exec(`UPDATE investor_allocation_results SET snapshot=json_object('source_fingerprint',(${investorFingerprintSql.replace(/\?1/g, "'op'")}))`);
  let l = await ledger(x.db, TODAY);
  const p = l.sources.find((s) => s.id === 'invprofit:k')!;
  assert.deepEqual([p.release_pending_iqd, p.available_iqd, p.release_day], [2000, 3000, addDays(TODAY, 7)], 'the older 3,000 stays available; this sale’s 2,000 waits');
  assert.equal(l.summary.wallets.investor.available_iqd, 3000);
  l = await ledger(x.db, addDays(TODAY, 7));
  assert.equal(l.summary.wallets.investor.available_iqd, 5000);
});

// ═══════════════════════════════════════════════ withdrawals by wallet

test('withdrawals are chosen per wallet and never cross; a legacy mixed request keeps reading correctly', async () => {
  const x = setup();
  x.investor(5000);
  x.order('of', 'f', NOW, 10000); x.cost('c2', 'of', 3000); x.collect('of', 10000);
  assert.equal((await post(x.self, '/e/withdrawals', { operation_id: 'wd-bad-wallet', amount_iqd: 10, wallet: 'all' })).status, 400);
  assert.equal((await post(x.self, '/e/withdrawals', { operation_id: 'wd-capital-wallet', amount_iqd: 10, wallet: 'work', balance_type: 'capital' })).status, 400);
  assert.equal((await post(x.self, '/e/withdrawals', { operation_id: 'wd-work-too-much', amount_iqd: 3001, wallet: 'work' })).status, 400, 'the investor’s money is not the work wallet’s');
  const work = await post(x.self, '/e/withdrawals', { operation_id: 'wd-work-1', amount_iqd: 3000, wallet: 'work' });
  assert.equal(work.status, 200, JSON.stringify(await json(work.clone())));
  assert.deepEqual(all(x.raw, "SELECT DISTINCT source_kind FROM finance_withdrawal_allocations WHERE withdrawal_id='wd-work-1'").map((r) => r.source_kind), ['staff']);
  assert.equal(row(x.raw, "SELECT wallet FROM finance_withdrawals WHERE id='wd-work-1'")!.wallet, 'work');
  assert.equal((await post(x.self, '/e/withdrawals', { operation_id: 'wd-work-2', amount_iqd: 1, wallet: 'work' })).status, 400, 'work wallet empty; the investor wallet untouched');
  const inv = await post(x.self, '/e/withdrawals', { operation_id: 'wd-inv-1', amount_iqd: 5000, wallet: 'investor' });
  assert.equal(inv.status, 200);
  assert.deepEqual(all(x.raw, "SELECT DISTINCT source_kind FROM finance_withdrawal_allocations WHERE withdrawal_id='wd-inv-1'").map((r) => r.source_kind), ['investor_profit']);
  const replay = await json(await post(x.self, '/e/withdrawals', { operation_id: 'wd-inv-1', amount_iqd: 5000, wallet: 'investor' }));
  assert.equal(replay.already, true);
  assert.equal((await post(x.self, '/e/withdrawals', { operation_id: 'wd-inv-1', amount_iqd: 5000, wallet: 'work' })).status, 409, 'same id, other wallet');

  // A legacy request (no wallet) drawing on both wallets: wallet-less, read «mixed» everywhere; still paid in full.
  const y = setup();
  y.investor(5000);
  y.order('of', 'f', NOW, 10000); y.cost('c2', 'of', 3000); y.collect('of', 10000);
  assert.equal((await post(y.self, '/e/withdrawals', { operation_id: 'wd-legacy-1', amount_iqd: 8000 })).status, 200);
  assert.equal(row(y.raw, "SELECT wallet FROM finance_withdrawals WHERE id='wd-legacy-1'")!.wallet, null);
  assert.equal((await json(await get(y.self, '/e'))).withdrawals[0].wallet, 'mixed');
  assert.equal((await json(await get(y.boss, '/a/withdrawals?state='))).withdrawals[0].wallet, 'mixed');
  assert.equal((await post(y.boss, '/a/withdrawals/wd-legacy-1/approve', {})).status, 200);
  const paid = await post(y.boss, '/a/withdrawals/wd-legacy-1/pay', { operation_id: 'pay-legacy-1', reference: 'R-1' });
  assert.equal(paid.status, 200, JSON.stringify(await json(paid.clone())));
  const after = (await json(await get(y.self, '/e'))).summary;
  assert.deepEqual([after.wallets.work.withdrawn_iqd, after.wallets.investor.withdrawn_iqd, after.wallets.work.net_iqd, after.wallets.investor.net_iqd], [3000, 5000, 0, 0]);
  // A legacy request drawing on one wallet only is stamped with it.
  const z = setup();
  z.order('of', 'f', NOW, 10000); z.cost('c2', 'of', 3000); z.collect('of', 10000);
  assert.equal((await post(z.self, '/e/withdrawals', { operation_id: 'wd-legacy-2', amount_iqd: 1000 })).status, 200);
  assert.equal(row(z.raw, "SELECT wallet FROM finance_withdrawals WHERE id='wd-legacy-2'")!.wallet, 'work');
  assert.throws(() => z.raw.exec("UPDATE finance_withdrawals SET wallet='investor' WHERE id='wd-legacy-2'"), /immutable/);
});

// ═══════════════════════════════════════════════ one ledger, every screen

test('«أرباحي», People, the staff card and Payroll read the same figures; the order detail shows effective amounts', async () => {
  const x = setup();
  x.order('op', 'p', NOW, 55000); x.cost('c1', 'op', 7000); x.collect('op', 55000);
  x.order('of', 'f', NOW, 10000); x.cost('c2', 'of', 3000); x.collect('of', 10000);
  x.order('old', 'p', '2026-11-20T09:00:00.000Z', 50000); x.cost('c3', 'old', 4000);
  x.raw.exec(`INSERT INTO finance_cost_adjustments(id,cost_id,kind,delta_iqd,before_iqd,after_iqd,actor_id,adjustment_day,created_at) VALUES ('fix','c2','manual',-1000,3000,2000,'boss','${TODAY}','${NOW}')`);
  const mine = await json(await get(x.self, '/e'));
  const people = (await json(await get(x.boss, '/a/people'))).people.find((p: { user_id: string }) => p.user_id === 'staff');
  const card = (await json(await get(x.boss, '/a/staff'))).staff.find((s: { id: string }) => s.id === 'staff_sajjad');
  const payroll = (await json(await get(x.boss, '/f/payroll'))).staff.find((s: { id: string }) => s.id === 'staff_sajjad');
  const w = mine.summary.wallets.work;
  assert.deepEqual([w.earned_iqd, w.net_iqd, w.available_iqd, w.pending_iqd], [13000, 13000, 6000, 7000]);
  assert.deepEqual([people.work.earned_iqd, people.work.available_iqd, people.work.balance_iqd], [w.earned_iqd, w.available_iqd, w.net_iqd], 'People');
  assert.deepEqual([card.balance.staff_iqd, card.balance.staff_available_iqd, card.balance.staff_net_iqd], [w.earned_iqd, w.available_iqd, w.net_iqd], 'staff card');
  assert.deepEqual([payroll.due_iqd, payroll.available_iqd, payroll.net_iqd, payroll.pending_iqd], [w.earned_iqd, w.available_iqd, w.net_iqd, w.pending_iqd], 'Payroll');
  assert.ok(people.work.holds.some((h: { reason: string; amount_iqd: number }) => h.reason === 'hold_period' && h.amount_iqd === 7000), JSON.stringify(people.work.holds));
  // The person's rows carry their status and none of the internal inputs.
  const c1 = mine.entries.find((e: { id: string }) => e.id === 'c1');
  assert.deepEqual([c1.status, c1.status_reason, c1.release_day], ['pending', 'hold', addDays(TODAY, 7)]);
  for (const key of ['recorded_iqd', 'order_status', 'contract_id', 'group_key', 'order_item_id', 'settled', 'release_pending_iqd']) assert.equal(key in c1, false, key);
  assert.deepEqual(mine.entries.find((e: { id: string }) => e.id === 'c2').tags, ['adjusted']);
  // The order detail: the effective amount, not the recorded one.
  const detail = await json(await get(x.boss, '/f/orders/of/profit'));
  assert.deepEqual(detail.costs.map((c: { id: string; amount_iqd: number; recorded_iqd: number }) => [c.id, c.amount_iqd, c.recorded_iqd]), [['c2', 2000, 3000]]);
});

test('People hides an empty inactive staff record (the second «سجاد»); one with history stays', async () => {
  const x = setup();
  const listed = async () => (await json(await get(x.boss, '/a/people'))).people.map((p: { staff_id?: string }) => p.staff_id).filter(Boolean);
  assert.deepEqual(await listed(), ['staff_hussein']);
  x.raw.exec("UPDATE finance_staff SET active=0 WHERE id='staff_hussein'");
  assert.deepEqual(await listed(), [], 'inactive, no wage, no payment, no rule: hidden');
  x.order('of', 'f', NOW, 10000); x.cost('h1', 'of', 1000, { staff: 'staff_hussein' });
  assert.deepEqual(await listed(), ['staff_hussein'], 'inactive with history: still shown');
});

test('«of which adjustments» uses earned’s basis: an adjustment on an order no longer delivered is not counted', async () => {
  const x = setup();
  x.order('of', 'f', NOW, 10000); x.cost('c2', 'of', 3000);
  x.order('ox', 'f', NOW, 10000, 'cancelled'); x.cost('cx', 'ox', 3000);
  x.raw.exec(`INSERT INTO finance_cost_adjustments(id,cost_id,kind,delta_iqd,before_iqd,after_iqd,adjustment_day,created_at) VALUES
    ('a1','c2','manual',-500,3000,2500,'${TODAY}','${NOW}'),('a2','cx','recalculation',-3000,3000,0,'${TODAY}','${NOW}')`);
  const r = (await staffPeriodReport(x.db, { from: TODAY, to: TODAY } as never)).get('staff_sajjad')!;
  assert.deepEqual([r.earned_iqd, r.adjustments_iqd], [2500, -500]);
  assert.ok(count(x.raw, 'SELECT COUNT(*) n FROM finance_cost_adjustments') === 2);
});
