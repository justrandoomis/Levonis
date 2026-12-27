import assert from 'node:assert/strict';
import test from 'node:test';
import type { Catalog } from '../src/components/community/requests/api';
import { printColor, printCopy, readPrintFields, seedPrintDraft } from '../src/components/support/printBrief';

const catalog: Catalog = {
  materials: [
    { id: 'pla', process: 'fdm', name_en: 'PLA', name_ar: 'PLA', abrasive: false, needs_enclosure: false },
    { id: 'resin-standard', process: 'resin', name_en: 'Standard resin', name_ar: 'ريزن', abrasive: false, needs_enclosure: false },
  ],
  qualities: [],
  min_job_iqd: 0,
};

test('a print brief produces one private v3 job, without chat data or a direct recipient', () => {
  const fields = readPrintFields({
    topic: 'print', item: 'حامل هاتف', qty: '3', x: '150', y: '80', z: '40', color: 'black',
    material: 'PLA', gov: 'baghdad', budget: '25000', delivery: 'delivery', missing: '1',
    budget_visible: true, merchant_id: 'm1', customer_id: 'another', visibility: 'direct', files: ['private'],
    request_id: 'existing', publish: true, notes: 'private conversation',
  });
  const copy = printCopy(fields, 'ar');
  assert.match(copy.title, /حامل هاتف/);
  assert.match(copy.description, /تصميم/);
  assert.doesNotMatch(copy.description, /25000|private/);
  const body = seedPrintDraft(fields, copy, catalog);
  assert.equal(body.schema_version, 3);
  assert.equal(body.quantity, 3);
  assert.equal(body.parts.length, 1);
  const part = body.parts[0];
  assert.equal(part.quantity, 1);
  assert.equal(part.process, 'fdm');
  assert.equal(part.materials[0].material_id, 'pla');
  assert.deepEqual(part.stated_dimensions_mm, { x: 150, y: 80, z: 40 });
  assert.deepEqual(part.materials[0].colors, [{ mode: 'catalogue', hex: '#1a1a1a', label: 'Black' }]);
  assert.deepEqual(body.sources, []);
  assert.equal(body.governorate, 'baghdad');
  assert.equal(body.delivery_pref, 'delivery');
  assert.equal(body.budget_iqd, 25000);
  assert.equal(body.budget_visible, false);
  assert.doesNotMatch(JSON.stringify(body), /existing|another|private|merchant_id|visibility|customer_id|publish/);
});

test('one edge is prose only and an edited description is never silently overwritten', () => {
  const fields = { item: 'Vase', x: '100', dimension: '15 cm' };
  const copy = printCopy(fields, 'en');
  assert.match(copy.description, /15 cm/);
  const body = seedPrintDraft(fields, { ...copy, description: 'Matte surface, 17 cm please.' }, catalog);
  assert.equal(body.description, 'Matte surface, 17 cm please.');
  assert.equal(body.parts[0].stated_dimensions_mm, null);
  assert.deepEqual(readPrintFields({ ...fields, y: '10.5', z: '400' }), { item: 'Vase', x: '100', y: '10.5', z: '400' });
});

test('unspecified resin is not a named grade, and inactive materials are never selected', () => {
  const copy = printCopy({}, 'ckb');
  const resin = seedPrintDraft({ material: 'RESIN', color: 'orange' }, copy, catalog).parts[0];
  assert.equal(resin.process, 'resin');
  assert.equal(resin.materials[0].material_id, 'unsure');
  assert.equal(resin.materials[0].colors[0].mode, 'custom');
  const inactive = seedPrintDraft({ material: 'TPU' }, copy, catalog).parts[0].materials[0];
  assert.equal(inactive.material_id, 'unsure');
  assert.equal(inactive.requirements, 'TPU');
  assert.equal(printColor('black', 'ar'), 'أسود');
  assert.equal(printColor('black', 'ckb'), 'ڕەش');
  assert.equal(printColor('constructor', 'en'), '');
});

test('restored fields cannot inject contacts, unsupported settings or partial dimensions', () => {
  for (const item of ['name@site.org', '٠٧٧٠١٢٣٤٥٦٧', '٢٥ ألف دينار', 'private\nphone', 'USD 24000', 'http://test.com', '2026-12-27', 'my address', 'رقمي الخاص', 'my phone number', 'اسمي علي']) {
    assert.deepEqual(readPrintFields({ item }), {}, item);
  }
  assert.deepEqual(readPrintFields({
    item: 3, qty: '10001', x: '40', y: '2', z: '5001', material: 'xyz', color: '__proto__',
    dimension: '1e2 cm', missing: true, gov: 'somewhere', deadline: '2025-02-30', budget: '1000000001',
    delivery: 'express', process: ['resin'],
  }), {});
  assert.deepEqual(readPrintFields(Object.create({ item: 'inherited' })), {});
  const day = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  assert.equal(readPrintFields({ deadline: day }).deadline, day);
  for (const lang of ['ar', 'en', 'ckb'] as const) {
    const copy = printCopy({}, lang);
    assert.ok(copy.title.length >= 4 && copy.title.length <= 140 && copy.description.length >= 10);
  }
});
