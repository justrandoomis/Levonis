import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { LanguageProvider } from '../src/LanguageContext';
import { DeviceHoursEstimate, EstimateResult, HoursEstimate, meterScopes, validEstimate } from '../src/components/tradeIn/HoursEstimate';
import type { EligibleUnit, ScopeOption } from '../src/components/tradeIn/model';

const device = { role: 'device', family: 'fdm' } as const;
const ams = { role: 'ams', family: 'ams' } as const;
const printer: ScopeOption = { scope: 'printer_only', available: true, reason: null, components: [device] };
const whole: ScopeOption = { scope: 'whole', available: true, reason: null, components: [device, ams] };
const feeder: ScopeOption = { scope: 'ams_only', available: true, reason: null, components: [ams] };
const unit = {
  key: 'a1:1', family: 'fdm', order_item_id: 'a1', unit_index: 1, name: 'A1', available: true,
  is_combo: true, scopes: [feeder, printer, whole],
} as EligibleUnit;
const render = (children: ReactElement) => renderToStaticMarkup(createElement(LanguageProvider, { children }));

test('estimates are offered for metered scopes only, preferring the whole combo', () => {
  assert.deepEqual(meterScopes(unit), ['whole', 'printer_only']);
  assert.deepEqual(meterScopes({ ...unit, scopes: [feeder, printer, { ...whole, available: false }] }), ['printer_only']);
  for (const patch of [{ available: false }, { can_estimate_hours: false }, { in_shop: true }, { scopes: [feeder] }, { family: 'accessory' as const }]) {
    assert.equal(render(createElement(DeviceHoursEstimate, { unit: { ...unit, ...patch } })), '');
  }
  const html = render(createElement(DeviceHoursEstimate, { unit }));
  assert.match(html, /data-estimate-hours/);
  assert.match(html, /data-estimate-scope/);
  assert.match(html, /value="whole" selected/);
  assert.doesNotMatch(html, /ams_only|data-estimate-iqd/);
  assert.match(html, /<button[^>]*disabled/);
});

test('the draft button accepts a confirmed zero without requiring other answers', () => {
  const draft = (hours: number | null) => render(createElement(HoursEstimate, { source: { request_id: 'draft' }, hours }));
  assert.match(draft(null), /<button[^>]*disabled/);
  assert.doesNotMatch(draft(0), /disabled/);
  assert.match(draft(0), /data-estimate-submit/);
});

test('stale meter replies and amounts requiring rounding cannot be displayed', () => {
  const estimate = { hours: 85, offer_iqd: 248_731, now_price_iqd: 610_000, no_offer_reason: null };
  assert.equal(validEstimate(estimate, 85), true);
  assert.equal(validEstimate(estimate, 86), false);
  assert.equal(validEstimate(undefined, 85), false);
  for (const v of [-1, 123.4, Number.NaN, Infinity]) {
    assert.equal(validEstimate({ ...estimate, offer_iqd: v }, 85), false);
    assert.equal(validEstimate({ ...estimate, basis_iqd: v }, 85), false);
  }
});

test('the offered credit and public reference are separate, optional, whole-dinar figures', () => {
  const estimate = { hours: 347, offer_iqd: 342_781, now_price_iqd: 660_000, no_offer_reason: null };
  const quoted = render(createElement(EstimateResult, { estimate }));
  assert.match(quoted, /data-estimate-iqd="342781"/);
  assert.match(quoted, /data-estimate-reference="660000"/);
  assert.equal(quoted.match(/data-money/g)?.length, 2);
  const lowerBasis = render(createElement(EstimateResult, { estimate: { ...estimate, basis_iqd: 633_101 } }));
  assert.match(lowerBasis, /data-estimate-reference="660000"/);
  assert.match(lowerBasis, /data-estimate-basis="633101"/);
  assert.doesNotMatch(quoted, /data-estimate-basis/);
  const privateRef = render(createElement(EstimateResult, { estimate: { ...estimate, now_price_iqd: null } }));
  assert.doesNotMatch(privateRef, /data-estimate-reference/);
  const none = render(createElement(EstimateResult, { estimate: { hours: 347, offer_iqd: null, now_price_iqd: null, no_offer_reason: 'no_price_today' } }));
  assert.match(none, /data-estimate-none/);
  assert.doesNotMatch(none, /data-money|no_price_today/);
});
