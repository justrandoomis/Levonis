import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stripFinancials as stripAtGateway } from '../packages/platform-kit/src/scope';
import { FINANCIAL_FIELDS, projectForAdmin, stripFinancials } from '../worker/lib/adminScope';
import { parseProductRow, projectPublic, publicSpecFields } from '../worker/lib/productModel';
import { productDocumentPublic } from '../worker/routes/products';
import type { Env, SessionUser } from '../worker/lib/types';

const privateValue = 8372541;
const paid = { price_iqd: 95000, fee_iqd: 2500, amount_iqd: 101500, shipping_cost: 4000, exchange_rate: 1320 };

test('core and gateway recognize whole private keys with acronyms and legacy import separators', () => {
  const variants = FINANCIAL_FIELDS.flatMap((k) => [k.toUpperCase(), k.replaceAll('_', '-'), k.replaceAll('_', ' ')]);
  const privateFields = Object.fromEntries(variants.map((k) => [k, privateValue]));
  const input = { rows: [{ ...paid, ...privateFields, unitCostIQD: privateValue, supplierCostUSD: privateValue }] };
  for (const filter of [stripFinancials, stripAtGateway]) {
    assert.deepEqual(filter(input), { rows: [paid] });
  }
  const env = { INITIAL_ADMIN_EMAIL: 'owner@example.test' } as Env;
  const owner = { email: env.INITIAL_ADMIN_EMAIL, role: 'admin', email_verified_at: '2026-01-01T00:00:00Z' } as SessionUser;
  assert.equal(projectForAdmin(env, owner, input), input);
  assert.deepEqual(projectForAdmin(env, { ...owner, email_verified_at: null }, input), { rows: [paid] });
  assert.equal(input.rows[0].unitCostIQD, privateValue);
});

test('the storefront spec map publishes declared scalar facts only, including on historical imports', () => {
  const stored = {
    in_the_box: 'Cable', net_weight: 750, material_type: 'PLA', diameter: [privateValue],
    variant_specs: 'internal instructions', admin_field: String(privateValue), supplierCostIQD: String(privateValue),
  };
  const expected = { in_the_box: 'Cable', net_weight: '750', material_type: 'PLA' };
  assert.deepEqual(publicSpecFields(JSON.stringify(stored)), expected);
  const doc = parseProductRow({ id: 'sample', status: 'active', name: 'Sample', price_iqd: paid.price_iqd, spec_fields: JSON.stringify(stored) });
  const storefront = projectPublic(doc);
  assert.deepEqual(storefront.spec_fields, expected);
  assert.ok(storefront.spec_groups.some((g) => g.rows.some((row) => row.value_en === 'PLA')));
  assert.equal(JSON.stringify(storefront).includes(String(privateValue)), false);
  assert.equal(doc.spec_fields.admin_field, String(privateValue));
});

test('catalogue overlays and legacy arrays keep customer charges without copying owner data', () => {
  const doc = parseProductRow({
    id: 'sample', slug: 'sample', status: 'active', name: 'Sample', price_iqd: paid.price_iqd,
    features: JSON.stringify([{ ...paid, nested: [{ purchasePrice: privateValue, discount_usd: privateValue }] }]),
  });
  const key = 'products/test/gallery/test.webp';
  const image = {
    id: 'm', url: '/files/' + key, key, role: 'gallery' as const, order: 0, primary: true,
    width: null, height: null, source_url: 'https://supplier.example.test/', alt_ar: '', alt_en: '', alt_ckb: '',
    option_value_id: '', color_id: '', variant_id: '', audit: { supplier_cost_iqd: privateValue, internal_notes: 'private text' },
  };
  doc.media.push(image);
  Object.assign(doc.usage_guide, { hidden: [{ margin: privateValue, cost: privateValue }] });
  Object.assign(doc.dimensions, { unitCostIQD: privateValue });
  const plan = { id: 'plan', active: true, fee_iqd: paid.fee_iqd, duration_months: 12, cost_iqd: privateValue };
  doc.warranty_plans.push(plan as unknown as typeof doc.warranty_plans[number]);
  const direct = projectPublic(doc);
  const result = productDocumentPublic(doc);
  assert.equal(direct.media[0].url, image.url);
  assert.equal(direct.warranty_plans[0].fee_iqd, paid.fee_iqd);
  assert.equal(result.price_iqd, paid.price_iqd);
  assert.deepEqual(result.features, [{ ...paid, nested: [{}] }]);
  for (const value of [direct, result]) {
    const wire = JSON.stringify(value);
    assert.ok(!wire.includes(String(privateValue)));
    assert.doesNotMatch(wire, /supplier\.example\.test|private text/);
  }
  const admin = productDocumentPublic(doc, { includeInternal: true });
  assert.match(JSON.stringify(admin.features), /purchasePrice/);
  assert.equal(image.audit.supplier_cost_iqd, privateValue);
  assert.equal(plan.cost_iqd, privateValue);
});
