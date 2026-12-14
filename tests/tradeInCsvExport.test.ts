/**
 * The owner's trade-in CSV export never lets customer text run as a spreadsheet formula
 * (security review 2026-12-14, CSV/formula injection). Run: node --import tsx --test tests/tradeInCsvExport.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { csvCell } from '../src/components/adminTradeIn/csv';

test('a cell starting with = + - @ TAB or CR gets a leading quote', () => {
  assert.equal(csvCell('=1+1'), "'=1+1");
  assert.equal(csvCell('+964 770'), "'+964 770");
  assert.equal(csvCell('-5'), "'-5");
  assert.equal(csvCell('@SUM(A1)'), "'@SUM(A1)");
  assert.equal(csvCell('\tx'), "'\tx");
  assert.equal(csvCell('\r=1'), `"'\r=1"`);
});

test('a formula that also needs quoting is defused first, then quoted', () => {
  assert.equal(csvCell('=HYPERLINK("http://x","y")'), `"'=HYPERLINK(""http://x"",""y"")"`);
  assert.equal(csvCell('=1,2'), `"'=1,2"`);
});

test('plain text, numbers and empty values are unchanged; quotes, commas and line breaks still quoted', () => {
  assert.equal(csvCell('علي حسن'), 'علي حسن');
  assert.equal(csvCell('iPhone 13'), 'iPhone 13');
  assert.equal(csvCell(250000), '250000');
  assert.equal(csvCell(null), '');
  assert.equal(csvCell(undefined), '');
  assert.equal(csvCell('a, b'), '"a, b"');
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(csvCell('line1\nline2'), '"line1\nline2"');
  assert.equal(csvCell('a-b=c'), 'a-b=c');
});

test('the queue export uses the guarded helper, not a local copy', () => {
  const src = readFileSync(new URL('../src/components/adminTradeIn/TradeInQueue.tsx', import.meta.url), 'utf8');
  assert.match(src, /import \{ csvCell \} from '\.\/csv';/);
  assert.doesNotMatch(src, /const csvCell\s*=/);
});
