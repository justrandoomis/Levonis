import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chartPaths, chartStep, periods, valueFor } from '../src/components/admin/overviewSeries';

const days = Array.from({ length: 60 }, (_, i) => ({
  day: String(i), orders: i + 1, sales_orders: i, revenue_iqd: i * 1000,
}));

test('the 7 and 30 day windows have contiguous preceding periods and tolerate older workers', () => {
  const recent = days.slice(30);
  const previous = days.slice(0, 30);
  assert.deepEqual(periods(recent, previous, 7), { current: days.slice(53), prior: days.slice(46, 53) });
  assert.deepEqual(periods(recent, previous, 30), { current: recent, prior: previous });
  assert.deepEqual(periods(recent, [], 30).prior, []);
  assert.deepEqual(periods(recent, [], 7).prior, days.slice(46, 53));
});

test('average order value is weighted by non-cancelled orders and missing financials stay absent', () => {
  const rows = [
    { day: 'a', orders: 1, sales_orders: 1, revenue_iqd: 5000 },
    { day: 'b', orders: 4, sales_orders: 3, revenue_iqd: 3000 },
  ];
  assert.equal(valueFor(rows, 'orders'), 5);
  assert.equal(valueFor(rows, 'average'), 2000);
  assert.equal(valueFor(rows, 'sales'), 8000);
  assert.equal(valueFor([days[0]], 'average'), null);
  assert.equal(valueFor([{ day: 'a', orders: 5 }], 'sales'), null);
  assert.equal(valueFor([{ day: 'a', orders: 5, revenue_iqd: 1000 }], 'average'), null);
  assert.equal(valueFor([], 'orders'), null);
});

test('the chart leaves gaps in averages and handles quiet periods without dividing by zero', () => {
  const step = chartStep([0, null, 0]);
  assert.ok(step > 0);
  const plot = chartPaths([0, 100, null, 50, 0], 100);
  assert.deepEqual(plot.ys, [100, 0, null, 50, 100]);
  assert.equal(plot.line.split('M').length, 3);
  assert.doesNotMatch(plot.area, /NaN|Infinity/);
  assert.equal(chartPaths([null, null], 4).line, '');
});
