/**
 * LIGHTER MONEY PAGES (money-fix F3, DECISIONS row 400; findings G68, G73).
 *
 *   - An order row of GET /summary and GET /orders carries, of the order itself, only the fields the screens and the
 *     files read (worker/lib/financeOrderFields.ts), not the 88 columns of `orders` with the address and snapshots. The
 *     compiler holds the whitelist to the screens' type, and every figure stays as it was (tests/financeSpeedParity.test.ts
 *     compares each row with the golden recorded before F2).
 *   - /orders stays paged (100 a page with the period's total), and is not refused for a wide period.
 *   - A whole-period read of more than 5,000 delivered orders — the summary, the missing costs, every export — answers
 *     400 RANGE_TOO_WIDE with «اختر فترة أضيق», whose three languages the contract carries; the screen says it in the
 *     reader's language.
 *   - The overview reads its comparison period only after the period's own figures have arrived.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { freshDb, asD1, stubApp, get, json } from './fixtures/app';
import { ROOT } from './fixtures/d1';
import { build, pinned, OWNER, mount, RANGE } from './fixtures/financeParityWorld';
import { FINANCE_ORDER_READS } from './fixtures/financeOrderReads';
import { FINANCE_ORDER_FIELDS, financeOrderFields } from '../worker/lib/financeOrderFields';
import { MAX_PERIOD_ORDERS } from '../worker/routes/adminFinanceWorkspace';
import { COST_REFUSALS, serverMessage } from '../packages/contracts/src/costRefusals';
import { refusalText } from '../src/lib/refusalStrings';
import type { FinanceOrder } from '../src/components/financeWorkspace/types';

// TYPE CHECKS (npm run check typechecks this file): every whitelisted field is one the screens' row type declares, and
// every field of that type a server row can only take from the order itself is whitelisted.
const WHITELIST_IS_READ: ReadonlyArray<keyof FinanceOrder> = FINANCE_ORDER_FIELDS;
/** The `FinanceOrder` keys the server fills from the order's own columns (the rest are figures and states it computes). */
type FromTheOrder = Extract<keyof FinanceOrder, 'status' | 'created_at' | 'delivered_at' | 'customer_name' | 'order_kind' | 'shipping_iqd' | 'cod_tax_iqd'>;
type NotWhitelisted = Exclude<FromTheOrder, (typeof FINANCE_ORDER_FIELDS)[number]>;
const FROM_ORDER_WHITELISTED: [NotWhitelisted] extends [never] ? true : NotWhitelisted = true;

const ordersColumns = () => new Set((freshDb().prepare("SELECT name FROM pragma_table_info('orders')").all() as Array<{ name: string }>).map((c) => c.name));

test('the whitelist is the screens\' type: every whitelisted field is read, every order field read is whitelisted', () => {
  assert.ok(WHITELIST_IS_READ.length > 0 && FROM_ORDER_WHITELISTED);
  const columns = ordersColumns();
  // Every key the screens read that is a column of `orders` is either whitelisted or computed by the row itself (id).
  const readColumns = FINANCE_ORDER_READS.filter((k) => columns.has(k));
  assert.deepEqual(readColumns.filter((k) => !(FINANCE_ORDER_FIELDS as readonly string[]).includes(k) && k !== 'id'), [], 'an order column the screens read is whitelisted');
  assert.deepEqual(financeOrderFields({ status: 'delivered', address_snapshot: '{"phone":"x"}', customer_name: 'A', delivery_phone_key: 'k' }), { status: 'delivered', customer_name: 'A' });
});

test('summary and /orders rows carry no order column beyond the whitelist, and are a fraction of the size', async () => {
  await pinned(async () => {
    const raw = await build(), app = stubApp(asD1(raw), OWNER, mount), columns = ordersColumns();
    const allowed = new Set<string>([...FINANCE_ORDER_FIELDS, ...FINANCE_ORDER_READS]);
    for (const path of [`/f/summary?${RANGE}`, `/f/orders?${RANGE}`, `/f/summary?${RANGE}&display=USD`]) {
      const body = await json(await get(app, path));
      assert.equal(body.success, true, path);
      const rows = body.orders as Array<Record<string, unknown>>;
      assert.ok(rows.length >= 9, `${path}: the world's orders`);
      for (const row of rows) {
        const extra = Object.keys(row).filter((k) => columns.has(k) && !allowed.has(k));
        assert.deepEqual(extra, [], `${path} ${row.order_id}: no other order column`);
        for (const k of ['address_snapshot', 'delivery_phone_key', 'coupon_snapshot', 'benefit_snapshot', 'user_id', 'original_shipping_iqd']) assert.ok(!(k in row), `${path}: ${k} is not sent`);
        for (const k of ['status', 'created_at', 'delivered_at', 'customer_name', 'order_kind']) assert.ok(k in row, `${path}: ${k} is still sent`);
      }
    }
    // Against the golden recorded before F2 (whole rows): the orders' part of the summary shrinks by more than half.
    const golden = JSON.parse(readFileSync(join(ROOT, 'tests', 'fixtures', 'financeSpeedParity.golden.json'), 'utf8')) as { answers: { summary: { orders: unknown[] } } };
    const now = (await json(await get(app, `/f/summary?${RANGE}`))).orders as unknown[];
    const before = JSON.stringify(golden.answers.summary.orders).length, after = JSON.stringify(now).length;
    assert.ok(after < before * 0.5, `the summary's order rows: ${before} → ${after} bytes`);
  });
});

/** `count` delivered Levonis orders on 2026-10-15 (no lines: the count is what is judged). */
function manyOrders(count: number) {
  const raw = freshDb();
  raw.exec("INSERT INTO users(id,email,role,name) VALUES ('buyer','b@x.co','customer','Buyer')");
  raw.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<?)
    INSERT INTO orders(id,user_id,status,address_snapshot,delivery_method_id,delivery_method_snapshot,payment_method_id,subtotal_iqd,exchange_rate,total_iqd,due_on_delivery_iqd,shipping_iqd,created_at,delivered_at,updated_at)
    SELECT printf('o%05d',i),'buyer','delivered','{}','standard','{}','cash',100,1500,100,0,0,'2026-10-15T10:00:00.000Z','2026-10-15T10:00:00.000Z','2026-10-15T10:00:00.000Z' FROM n`).run(count);
  return stubApp(asD1(raw), OWNER, mount);
}

test('a period of 5,001 orders is refused for the summary, the missing costs and every export: 400 RANGE_TOO_WIDE «اختر فترة أضيق», in ar, en and ckb', async () => {
  assert.equal(MAX_PERIOD_ORDERS, 5000);
  const app = manyOrders(MAX_PERIOD_ORDERS + 1), period = 'from=2026-10-01&to=2026-10-31';
  for (const path of [`/f/summary?${period}`, `/f/summary?${period}&display=USD`, `/f/missing-costs?${period}`, `/f/export.csv?${period}`, `/f/export.csv?${period}&view=orders`,
    `/f/export.csv?${period}&view=products`, `/f/export.csv?${period}&view=days`, `/f/export.xlsx?${period}`, `/f/print?${period}`]) {
    const res = await get(app, path), body = await json(res);
    assert.equal(res.status, 400, `${path}: ${JSON.stringify(body).slice(0, 200)}`);
    assert.equal(body.code, 'RANGE_TOO_WIDE', path);
    assert.equal(body.error, serverMessage('RANGE_TOO_WIDE'), path);
  }
  const entry = COST_REFUSALS.RANGE_TOO_WIDE;
  assert.match(entry.ar, /اختر فترة أضيق/);
  assert.match(entry.en, /shorter period/);
  assert.match(entry.ckb, /ماوەیەکی کورتتر هەڵبژێرە/);
  assert.notEqual(entry.ckb, entry.ar);
  // The screen says it in the reader's language, by code (FinanceWorkspace.tsx).
  for (const lang of ['ar', 'en', 'ckb'] as const) assert.equal(refusalText('RANGE_TOO_WIDE', lang), entry[lang]);
  // The orders list is paged and keeps answering a wide period: its first hundred and the period's total.
  const page = await json(await get(app, `/f/orders?${period}`));
  assert.equal(page.success, true);
  assert.equal(page.total, MAX_PERIOD_ORDERS + 1);
  assert.equal((page.orders as unknown[]).length, 100);
  const last = await json(await get(app, `/f/orders?${period}&offset=5000`));
  assert.deepEqual([(last.orders as unknown[]).length, last.offset], [1, 5000]);
});

test('exactly 5,000 orders are still answered', async () => {
  const app = manyOrders(MAX_PERIOD_ORDERS);
  const res = await get(app, '/f/summary?from=2026-10-01&to=2026-10-31'), body = await json(res);
  assert.equal(res.status, 200, JSON.stringify(body).slice(0, 200));
  assert.equal((body.totals as { orders_count: number }).orders_count, MAX_PERIOD_ORDERS);
});

test('the overview asks for the comparison period only after the period\'s own figures arrived; a failed read is said in the reader\'s language', () => {
  const code = readFileSync(join(ROOT, 'src', 'components', 'financeWorkspace', 'FinanceWorkspace.tsx'), 'utf8');
  assert.match(code, /const wantsComparison = main === 'overview' && comparison\.wanted && shown\.current && !busy;/);
  assert.match(code, /refusalText\(e\.code, langNow\.current, e\.message\)/);
});
