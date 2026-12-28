import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb } from './fixtures/app';
import { limitD1, violations } from './fixtures/d1Limits';
import { parseProductRow } from '../worker/lib/productModel';
import { planProductSave } from '../worker/lib/productPersistence';
import { backfillSearchIndex } from '../worker/lib/search/store';
import { resolveIdentifier } from '../worker/lib/search/identifiers';

test('option rows supply missing codes and supersede conflicting mirror fields across backfill and saves', async () => {
  const raw = freshDb();
  const db = limitD1(raw);
  const mirror = [
    { id: 'ov_two', name_en: 'Old (KS111)', name_ar: 'مصباح ZH019', variant_label: 'Old KS112', variant_key: 'bv-777777', sku_part: 'KS113' },
    { id: 'ov_removed', name_en: 'Removed (KS114)' },
    { id: 'ov_renamed', name_en: 'KS115' },
  ];
  raw.prepare(`INSERT INTO products (id, slug, name, price_iqd, status, options)
    VALUES ('p_lamp', 'lamp', 'Lamp', 1000, 'active', ?)`).run(JSON.stringify(mirror));
  raw.exec(`
    INSERT INTO product_option_groups (id, product_id, name_en) VALUES ('g_lamp', 'p_lamp', 'Model');
    INSERT INTO product_option_values (id, product_id, group_id, name_en, name_ckb, variant_label, variant_key, sku_part)
    VALUES ('ov_renamed', 'p_lamp', 'g_lamp', 'Renamed', '', '', '', ''),
           ('ov_one', 'p_lamp', 'g_lamp', 'Spot KS020', 'لامپ ZS024', '', '', ''),
           ('ov_two', 'p_lamp', 'g_lamp', 'Current KS021', '', 'New KS022', 'bv-50f01de7', 'KA001');
  `);
  const verify = async () => {
    for (const code of ['KS020', 'ZS024', 'KS021', 'KS022', 'bv-50f01de7', 'KA001', 'ZH019']) {
      const answer = await resolveIdentifier(db, code);
      assert.deepEqual(answer?.matched.get('p_lamp')?.option_value_ids, [code === 'KS020' || code === 'ZS024' ? 'ov_one' : 'ov_two'], code);
    }
    for (const code of ['KS111', 'KS112', 'BV777777', 'KS113', 'KS114', 'KS115']) {
      assert.equal(raw.prepare('SELECT 1 FROM search_identifiers WHERE key = ?').get(code), undefined, code);
    }
  };
  await backfillSearchIndex(db, { limit: 50 });
  await verify();
  const doc = parseProductRow(raw.prepare("SELECT * FROM products WHERE id = 'p_lamp'").get() as Record<string, unknown>);
  const actor = { adminId: 'admin', money: true };
  const save = await planProductSave(db, { mode: 'update', prev: doc, doc, actor, relations: null });
  raw.exec("DELETE FROM search_identifiers WHERE product_id = 'p_lamp'");
  await db.batch(save.statements);
  await verify();
  const relations = {
    inventory_mode: 'BASE',
    groups: [{ id: 'g_lamp', name_en: 'Model', active: true, values: [
      { id: 'ov_two', name_en: 'Spot', sku_part: 'KA002', active: true },
    ] }],
    colors: [], variants: [], images: [],
  };
  const update = await planProductSave(db, { mode: 'update', prev: doc, doc, actor, relations });
  await db.batch(update.statements);
  assert.deepEqual((await resolveIdentifier(db, 'KA002'))?.matched.get('p_lamp')?.option_value_ids, ['ov_two']);
  assert.deepEqual((await resolveIdentifier(db, 'KA001'))?.exact, []);
  // A relations-only edit changes codes immediately, without a cron tick.
  relations.groups[0].values[0].sku_part = 'KA003';
  const prev = parseProductRow(raw.prepare("SELECT * FROM products WHERE id = 'p_lamp'").get() as Record<string, unknown>);
  const relationsOnly = await planProductSave(db, { mode: 'update', prev, doc: null, actor, relations });
  await db.batch(relationsOnly.statements);
  assert.deepEqual((await resolveIdentifier(db, 'KA003'))?.matched.get('p_lamp')?.option_value_ids, ['ov_two']);
  assert.deepEqual((await resolveIdentifier(db, 'KA002'))?.exact, []);
  assert.equal((await backfillSearchIndex(db, { limit: 50 })).indexed, 0);
  assert.deepEqual(violations, []);
});
