import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { blankInputs, MAX_HOURS, parseOperatingHours } from '../packages/pricing/src/tradeIn';
import { LanguageProvider } from '../src/LanguageContext';
import ConditionScreen, { missingFor, overallOf, type Answered } from '../src/components/tradeIn/ConditionScreen';
import type { ComponentInputs, ComponentView, RequestView } from '../src/components/tradeIn/model';

const part: ComponentView = {
  role: 'device', family: 'fdm', label_ar: '', label_en: '', inputs: {}, photos: [], required_angles: [],
};
const answered = { hours: true, overall: true, accessories: true };
const asked = ['cleanliness', 'exterior', 'scratches', 'accessory_condition', 'repairs', 'faults'];

function screen(patch: Partial<ComponentInputs>, answers: Answered, factors = asked) {
  const req: Pick<RequestView, 'id' | 'components' | 'questions' | 'valuation_version'> = {
    id: 'test-device', valuation_version: 2,
    components: [part],
    questions: { fdm: {
      family: 'fdm', version: 1, asked: factors,
      faults: [{ id: 'wifi', label_ar: 'اتصال', label_en: 'Wi-Fi' }],
      replaced_parts: [],
    } },
  };
  const noop = () => undefined;
  const children = createElement(ConditionScreen, {
    req, role: 'device', onRole: noop, inputs: { device: { ...blankInputs('fdm'), ...patch } }, setInputs: noop,
    damage: { device: !!patch.faults?.length }, setDamage: noop, answered: { device: answers }, setAnswered: noop,
    onPhoto: noop, onPhotoRemoved: noop,
  });
  return renderToStaticMarkup(createElement(LanguageProvider, { children }));
}

test('the meter accepts intentional zero in all three scripts, but never reinterprets an invalid edit', () => {
  const pending = (hours: number | null, a: Answered) =>
    missingFor(part, { ...blankInputs('fdm'), hours }, false, 2, (key) => key, (_, en) => en, (id) => id, a).includes('missing.hours');
  for (const raw of ['0', '٠', '۰']) {
    const hours = parseOperatingHours(raw);
    assert.equal(hours, 0);
    assert.equal(pending(hours, answered), false);
  }
  for (const raw of [' ٢٤٠ ', '240', '۲۴۰']) assert.equal(parseOperatingHours(raw), 240);
  for (const raw of ['', ' ', '-3', '١٢٫٥', '12.5', '1e3', '100001', '۲۴۰h']) assert.equal(parseOperatingHours(raw), null);
  for (const n of [null, -1, 1.2, MAX_HOURS + 1]) assert.equal(pending(n, answered), true);
  assert.equal(pending(MAX_HOURS, answered), false);
  assert.equal(pending(0, { ...answered, hours: false }), true);
  const invalid = { ...answered, hours: false, invalidHours: '١٢٫٥' };
  assert.equal(pending(125, invalid), true);
  const markup = screen({ hours: 125 }, invalid);
  assert.match(markup, /value="١٢٫٥"/);
  assert.match(markup, /aria-invalid="true"/);
  assert.match(markup, /id="hours-error-device"/);
});

test('a mixed condition keeps its individual grades and exposes only relevant details', () => {
  const mixed: ComponentInputs = { ...blankInputs('fdm'), cleanliness: 5, exterior: 3, scratches: 4, accessory_condition: 2, repairs_count: 1, faults: ['wifi'] };
  assert.equal(overallOf(mixed), null);
  const markup = screen(mixed, answered);
  for (const key of ['cleanliness', 'exterior', 'scratches', 'accessory_condition'] as const) {
    const select = markup.split(`data-grade="${key}"`)[1]?.split('</select>')[0] ?? '';
    assert.equal(select.match(/<option/g)?.length, 5);
    assert.ok(select.includes(`value="${mixed[key]}" selected=""`), key);
  }
  assert.match(markup, /ta-repair-notes-device/);
  assert.match(markup, /ta-fault-notes-device/);
  assert.doesNotMatch(screen({}, {}), /data-grade=/);
  assert.doesNotMatch(screen({ original_accessories: 'none' }, answered), /data-grade="accessory_condition"/);
  assert.doesNotMatch(screen({}, answered, ['cleanliness']), /data-repairs|data-grade="exterior"|data-grade="scratches"/);
});
