import assert from 'node:assert/strict';
import test from 'node:test';
import { printedSuffix } from '../src/components/search/printedCode';

const last = { x: 2, y: 2, w: 12, h: 20 };
const dash = { x: 17, y: 13, w: 7, h: 3 };
const one = { x: 27, y: 2, w: 9, h: 20 };

// Match the component scanner's visited ink. Short dashes are present in
// the mask but absent from the list of viable character boxes.
function suffix(...ink: (typeof last)[]) {
  const stride = 72;
  const mask = new Uint8Array(stride * 24);
  for (const { x, y, w, h } of ink) {
    for (let i = y; i < y + h; i++) mask.fill(2, i * stride + x, i * stride + x + w);
  }
  return printedSuffix(last, ink.filter(b => b.h >= 12), mask, stride);
}

test('separate ZL039 from ZL039-1 and a spaced ZL023 - 1', () => {
  assert.equal(suffix(), null);
  assert.deepEqual(suffix(dash, one), one);
  const spaced = { ...one, x: 43 };
  assert.deepEqual(suffix({ ...dash, x: 25 }, spaced), spaced);
});

test('never remove an unreadable suffix to obtain a base option', () => {
  assert.equal(suffix(dash), 'ambiguous');
  assert.equal(suffix(dash, { ...one, h: 8 }), 'ambiguous');
  assert.equal(suffix(dash, one, { ...one, x: 39 }), 'ambiguous');
  assert.equal(suffix({ ...dash, y: 2, h: 20 }, one), 'ambiguous');
  assert.equal(suffix(dash, { ...dash, x: 25 }, { ...one, x: 36 }), 'ambiguous');
});
