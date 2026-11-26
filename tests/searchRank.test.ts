/**
 * «the search engine when user write a1 the search option and result does not
 * show first the printer or what available in stock» (owner, 2026-11-26).
 *
 * Live, «a1» listed a hundred-odd spare parts — «Toolhead Board - A1 Series»,
 * «Z Belt - A1», «Accessory Box for A1 mini» — before the A1 printer, which
 * was the 55th answer with 27 units on the shelf: every one of them carries
 * «A1» in its NAME, so the first pass scored them all alike and broke the tie
 * by product id. The second pass (worker/lib/search/rank.ts) is pinned here:
 *
 *   - the printer the query names first, its Combo kit close behind, the
 *     A1 mini high but below the A1 unless the query says mini;
 *   - in stock before on order before not buyable, among equals;
 *   - parts that merely FIT an A1 after everything that IS one;
 *   - «nozzle a1» still lists the A1 nozzle first (coverage is not undone);
 *   - «A1», «a١», «اي 1», «ايه ون», «a1m», «a1 mini», «a1 combo»;
 *   - a hidden product never appears, through the real route.
 *
 * Run: node --import tsx --test tests/searchRank.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { APEX, asD1, ctx, freshDb, json, stubApp } from './fixtures/app';
import { toSearchDoc } from '../worker/lib/search/document';
import { planSearchIndex, searchProducts } from '../worker/lib/search/store';
import { nameHead, rankBoost, RANK_BOOST, type RankFacts, type StockTier } from '../worker/lib/search/rank';
import { productRoutes } from '../worker/routes/products';

type Raw = ReturnType<typeof freshDb>;

interface Item {
  id: string;
  name: string;
  name_ar?: string;
  printer?: boolean;
  stock: StockTier;
  hidden?: boolean;
  hashtags?: string[];
}

/**
 * The live shape of the A1 shelf (2026-11-26). The printers' ids sort AFTER
 * the parts' (`prd_…` > `p_…`), as they do live — the tie-break that buried them.
 */
const SHELF: Item[] = [
  { id: 'p_01', name: 'Toolhead Board - A1 Series', stock: 'orderable' },
  { id: 'p_02', name: 'Z Belt - A1', stock: 'orderable' },
  { id: 'p_03', name: 'PTFE Tube Connector - A1 mini', stock: 'orderable' },
  { id: 'p_04', name: 'Accessory Box for A1 mini', stock: 'orderable' },
  { id: 'p_05', name: 'Touch Screen - A1/A2L', stock: 'orderable' },
  { id: 'p_06', name: 'Spool Holder - A1', stock: 'in_stock' },
  { id: 'p_07', name: 'Hardened Steel Nozzle - A1 Series', stock: 'orderable', hashtags: ['nozzle'] },
  { id: 'p_08', name: 'Hotend Heating Assembly - A1 Series', stock: 'unavailable' },
  { id: 'p_09', name: 'Bambu Lab A1 Combo Starter Kit', printer: true, stock: 'orderable' },
  { id: 'p_10', name: '[Refurbished] Bambu Lab A1 3D Printer', printer: true, stock: 'unavailable' },
  { id: 'p_11', name: 'Hardened Steel Nozzle - X1 Series', stock: 'in_stock' },
  {
    id: 'prd_a1',
    name: 'Bambu Lab A1 / A1 Combo 3D Printer',
    name_ar: 'طابعة Bambu Lab A1 / A1 Combo ثلاثية الأبعاد',
    printer: true,
    stock: 'in_stock',
    hashtags: ['a1', 'a1-combo', 'bambu-lab'],
  },
  {
    id: 'prd_a1mini',
    name: 'Bambu Lab A1 mini / A1 mini Combo 3D Printer',
    name_ar: 'طابعة Bambu Lab A1 mini / A1 mini Combo ثلاثية الأبعاد',
    printer: true,
    stock: 'orderable',
    hashtags: ['a1-mini', 'bambu-lab'],
  },
  { id: 'prd_hidden', name: 'Bambu Lab A1 Prototype 3D Printer', printer: true, stock: 'in_stock', hidden: true },
];

async function shelf(items: Item[] = SHELF): Promise<Raw> {
  const raw = freshDb();
  const db = asD1(raw);
  for (const it of items) {
    raw
      .prepare(`INSERT INTO products (id, slug, name, name_ar, description, price_iqd, status) VALUES (?, ?, ?, ?, '', 1000, 'active')`)
      .run(it.id, it.id, it.name, it.name_ar ?? it.name);
    await db.batch(
      planSearchIndex(
        db,
        toSearchDoc({
          id: it.id,
          name: it.name,
          name_ar: it.name_ar ?? it.name,
          brandName: 'Bambu Lab',
          categoryNames: it.printer ? ['Printers'] : ['A1 Series Parts'],
          hashtags: it.hashtags ?? [],
        })
      )
    );
  }
  return raw;
}

/** The route's `facts` read, played by the fixture: what each listed product is. Hidden ones are not named. */
const factsOf =
  (items: Item[] = SHELF) =>
  async (ids: string[]): Promise<ReadonlyMap<string, RankFacts>> => {
    const out = new Map<string, RankFacts>();
    for (const it of items) {
      if (!ids.includes(it.id) || it.hidden) continue;
      out.set(it.id, { names: [it.name, it.name_ar ?? it.name], printer: it.printer === true, stock: it.stock });
    }
    return out;
  };

const ranked = async (raw: Raw, q: string, items: Item[] = SHELF) =>
  (await searchProducts(asD1(raw), q, { facts: factsOf(items) })).ids;

// ---------------------------------------------------------------- the head

test('a name’s head is what the product IS; a dash, a bracket or a «for» starts what it fits', () => {
  assert.equal(nameHead('Z Belt - A1'), 'Z Belt');
  assert.equal(nameHead('Accessory Box for A1 mini'), 'Accessory Box');
  assert.equal(nameHead('Touch Screen - A1/A2L'), 'Touch Screen');
  assert.equal(nameHead('[Refurbished] Bambu Lab A1 3D Printer'), 'Bambu Lab A1 3D Printer');
  assert.equal(nameHead('Bambu Lab A1 / A1 Combo 3D Printer'), 'Bambu Lab A1 / A1 Combo 3D Printer', 'a slash is not a separator');
  assert.equal(nameHead('حزام Z لطابعة A1'), 'حزام Z');
  assert.equal(nameHead('Hotend (A1 Series)'), 'Hotend');
});

test('the boost: identity × printer × stock, and a variant the query did not say sinks just below', () => {
  const a1 = new Map([['a1', { score: 1, from: 'a1' }]]);
  const printer = (name: string, stock: StockTier = 'orderable'): RankFacts => ({ names: [name], printer: true, stock });
  const base = RANK_BOOST.identity * RANK_BOOST.printer;
  assert.equal(rankBoost(printer('Bambu Lab A1 / A1 Combo 3D Printer'), a1), base);
  assert.equal(rankBoost(printer('Bambu Lab A1 mini / A1 mini Combo 3D Printer'), a1), base * RANK_BOOST.variant);
  const mini = new Map([...a1, ['mini', { score: 1, from: 'mini' }]]);
  assert.equal(rankBoost(printer('Bambu Lab A1 mini / A1 mini Combo 3D Printer'), mini), base, '«a1 mini» says the variant');
  assert.equal(rankBoost({ names: ['Z Belt - A1'], printer: false, stock: 'in_stock' }, a1), RANK_BOOST.in_stock, 'a part that fits an A1');
  assert.equal(rankBoost({ names: ['Z Belt - A1'], printer: false, stock: 'unavailable' }, a1), RANK_BOOST.unavailable);
  assert.ok(RANK_BOOST.in_stock / RANK_BOOST.unavailable < 2.56, 'stock alone never undoes full coverage over half (1.6 / 0.625)');
});

// ----------------------------------------------------------------- «a1»

test('«a1»: the A1 printer first, its Combo kit and the A1 mini next, every part that only fits one after', async () => {
  const raw = await shelf();
  const got = await ranked(raw, 'a1');
  assert.equal(got[0], 'prd_a1', 'the printer the shopper named, in stock');
  assert.deepEqual(got.slice(1, 3), ['p_09', 'prd_a1mini'], 'the Combo kit, then the A1 mini — close, not first');
  assert.ok(got.indexOf('p_10') < got.indexOf('p_06'), 'a refurbished A1 is still an A1, above the parts');
  assert.equal(got[4], 'p_06', 'the part on the shelf leads the parts');
  assert.ok(got.indexOf('p_08') > got.indexOf('p_02'), 'a part nobody can buy sinks below the ones on order');
  assert.ok(!got.includes('prd_hidden'), 'a hidden product never appears');
  // Every spelling of the same query.
  for (const q of ['A1', 'a١', 'a1 ', 'اي 1', 'ايه ون', 'اي ون']) {
    assert.equal((await ranked(raw, q))[0], 'prd_a1', `«${q}» answers like «a1»`);
  }
});

test('«a1 mini», «a1m», «a1 ميني»: the A1 mini first, the A1 still close', async () => {
  const raw = await shelf();
  for (const q of ['a1 mini', 'a1m', 'a1mini', 'a1 ميني', 'A1 Mini']) {
    const got = await ranked(raw, q);
    assert.equal(got[0], 'prd_a1mini', `«${q}»`);
    assert.ok(got.indexOf('prd_a1') <= 3, `«${q}» keeps the A1 near the top (at ${got.indexOf('prd_a1')})`);
    assert.ok(!got.includes('prd_hidden'));
  }
});

test('«a1 combo»: the A1 / A1 Combo printer and the Combo kit lead, the A1 mini Combo after them', async () => {
  const raw = await shelf();
  const got = await ranked(raw, 'a1 combo');
  assert.deepEqual(got.slice(0, 2), ['prd_a1', 'p_09']);
  assert.ok(got.indexOf('prd_a1mini') > 1);
});

test('«nozzle a1»: the A1 nozzle first — the printer named by half the query does not jump a full answer', async () => {
  const raw = await shelf();
  const got = await ranked(raw, 'nozzle a1');
  assert.equal(got[0], 'p_07');
  assert.ok(got.indexOf('p_07') < got.indexOf('prd_a1'));
});

test('in stock before on order before not buyable, among products of the same relevance', async () => {
  const items: Item[] = [
    { id: 'p_a', name: 'Cutting Mat - A1', stock: 'unavailable' },
    { id: 'p_b', name: 'Glue Stick - A1', stock: 'orderable' },
    { id: 'p_c', name: 'Wiper - A1', stock: 'in_stock' },
  ];
  const raw = await shelf(items);
  assert.deepEqual(await ranked(raw, 'a1', items), ['p_c', 'p_b', 'p_a']);
});

test('without the facts read the first pass still answers — a failed read is not an empty search', async () => {
  const raw = await shelf();
  const got = await searchProducts(asD1(raw), 'a1', {
    facts: async () => {
      throw new Error('D1_ERROR: boom');
    },
  });
  assert.ok(got.ids.includes('prd_a1'));
});

// -------------------------------------------------------- through the route

test('THE ROUTE: «a1» puts the stocked A1 printer first, an out-of-stock twin after it, and never a hidden one', async () => {
  const raw = freshDb();
  const db = asD1(raw);
  const add = async (id: string, name: string, o: { cat: string; stock?: number | null; direct?: boolean; status?: string }) => {
    const saleTypes = o.direct ? '["direct_sale","pre_order"]' : '["pre_order"]';
    raw
      .prepare(
        `INSERT INTO products (id, slug, name, description, price_iqd, status, category_id, sub_category_id, selling_type, sale_types, stock)
         VALUES (?, ?, ?, '', 500000, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, id, name, o.status ?? 'active', o.cat, o.cat, o.direct ? 'direct_sale' : 'pre_order', saleTypes, o.stock ?? null);
    await db.batch(planSearchIndex(db, toSearchDoc({ id, name, brandName: 'Bambu Lab' })));
  };
  await add('p_belt', 'Z Belt - A1', { cat: 'cat_pacc' });
  await add('p_box', 'Accessory Box for A1', { cat: 'cat_pacc', stock: 4, direct: true });
  await add('p_twin', 'Bambu Lab A1 Printer (old listing)', { cat: 'cat_printers_fdm', stock: 0, direct: true });
  await add('p_hidden', 'Bambu Lab A1 Prototype', { cat: 'cat_printers_fdm', stock: 9, direct: true, status: 'hidden' });
  await add('prd_a1', 'Bambu Lab A1 3D Printer', { cat: 'cat_printers_fdm', stock: 27, direct: true });

  const a = stubApp(db as never, null, (x) => x.route('/api/products', productRoutes), {
    host: APEX,
    env: { DB: db, INITIAL_ADMIN_EMAIL: 'b@x.co', EXTRA_ALLOWED_ORIGINS: '' },
  });
  const read = async (q: string) => {
    const res = await a.request(`/api/products?search=${encodeURIComponent(q)}&limit=6&nl=1`, { headers: { 'CF-Connecting-IP': '1.2.3.4' } }, undefined, ctx);
    assert.equal(res.status, 200);
    return ((await json(res)).products as { id: string }[]).map((p) => p.id);
  };
  const got = await read('a1');
  assert.equal(got[0], 'prd_a1', `the stocked printer first (got ${got.join(', ')})`);
  assert.ok(got.indexOf('p_twin') < got.indexOf('p_belt'), 'a printer named A1 above a part that fits one');
  assert.ok(got.indexOf('p_box') < got.indexOf('p_belt'), 'a part on the shelf above a part on order');
  assert.ok(!got.includes('p_hidden'), 'hidden never appears');
  assert.equal((await read('A1'))[0], 'prd_a1');
});
