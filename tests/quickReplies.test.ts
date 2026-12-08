/**
 * THE DESK'S SAVED REPLIES (DECISIONS row 390): the facts are the guide's, the
 * three languages are three languages, and choosing one only fills the box.
 *
 * Run: node --import tsx --test tests/quickReplies.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './fixtures/d1';
import { findReplies, insertReply, QUICK_REPLIES, replyLangOf, slashQuery } from '../src/components/adminSupport/quickReplies';

const guide = readFileSync(join(ROOT, 'docs/CUSTOMER_REPLY_GUIDE.md'), 'utf8');
const every = QUICK_REPLIES.flatMap((r) => Object.values(r.text));

test('FACTS — every phone, address and link a reply carries is in the guide', () => {
  const links = new Set(every.flatMap((t) => t.match(/https?:\/\/[^\s)،]+/g) ?? []));
  assert.ok(links.size > 0);
  for (const l of links) assert.ok(guide.includes(l.replace(/[.]$/, '')), `${l} is not in the guide`);
  const phones = new Set(every.flatMap((t) => t.match(/\b07\d{9}\b/g) ?? []));
  assert.deepEqual([...phones], ['07838455220']);
  assert.ok(guide.includes('07838455220'));
  const address = QUICK_REPLIES.find((r) => r.id === 'address')!;
  assert.ok(address.text.ar.includes('بابل - الحلة - حي الامير') && guide.includes('بابل - الحلة - حي الامير'));
});

test('FACTS — no product price and no fee: the one amount is the printer deposit, the owner’s confirmed rule', () => {
  const money = /\d{1,3}[,٬]\d{3}|\d+\s*(?:ألف|الف|دينار|IQD|هەزار)/;
  const naming = QUICK_REPLIES.filter((r) => Object.values(r.text).some((t) => money.test(t)));
  assert.deepEqual(naming.map((r) => r.id), ['deposit']);
  assert.match(guide, /لازم عربون 50,000 د\.ع لكل طابعة/);
  assert.match(naming[0].text.en, /50,000 IQD per printer/);
  assert.ok(naming[0].note, 'and staff are told when it does not apply');
});

test('LANGUAGES — each reply and title is written in all three, and the Sorani is not the Arabic', () => {
  const ids = new Set<string>();
  for (const r of QUICK_REPLIES) {
    assert.ok(!ids.has(r.id), `${r.id} twice`);
    ids.add(r.id);
    for (const part of [r.title, r.text, ...(r.note ? [r.note] : [])]) {
      for (const l of ['ar', 'en', 'ckb'] as const) assert.ok(part[l].trim(), `${r.id} ${l}`);
      assert.notEqual(part.ckb, part.ar, `${r.id}: the Sorani is a copy of the Arabic`);
      assert.doesNotMatch(part.en, /[\u0600-\u06ff]/, `${r.id}: Arabic letters in the English`);
    }
  }
});

test('THE CUSTOMER’S LANGUAGE is read from what they wrote', () => {
  assert.equal(replyLangOf('شكد سعر الطابعة؟'), 'ar');
  assert.equal(replyLangOf('Is it in stock?'), 'en');
  assert.equal(replyLangOf('کەی داواکارییەکەم دەگات؟'), 'ckb');
  assert.equal(replyLangOf(''), null);
});

test('SLASH — only at the start of a word, and never inside a link or a date', () => {
  assert.deepEqual(slashQuery('/', 1), { from: 0, query: '' });
  assert.deepEqual(slashQuery('/ضما', 4), { from: 0, query: 'ضما' });
  assert.deepEqual(slashQuery('تفضل /عن', 8), { from: 5, query: 'عن' });
  assert.equal(slashQuery('https://levonis-iq.com', 22), null);
  assert.equal(slashQuery('12/5', 4), null);
});

test('SEARCH — by title, by other words, in any of the three languages', () => {
  assert.equal(findReplies('').length, QUICK_REPLIES.length);
  assert.ok(findReplies('warranty').some((r) => r.id === 'warranty'));
  assert.ok(findReplies('ضمان').some((r) => r.id === 'warranty'));
  assert.deepEqual(findReplies('zzzz'), []);
});

test('INSERT — the slash word is replaced, what was written stays, and the first gap is selected', () => {
  const typed = insertReply('أهلاً /سعر', 10, 'السعر بالموقع: [رابط]', 6);
  assert.equal(typed.value, 'أهلاً السعر بالموقع: [رابط]');
  assert.equal(typed.value.slice(typed.selectionStart, typed.selectionEnd), '[رابط]');
  const button = insertReply('أهلاً', 5, 'تفضل', null);
  assert.match(button.value, /^أهلاً\s+تفضل$/);
  assert.equal(button.selectionStart, button.selectionEnd, 'no gap: a caret, not a selection');
});

test('NEVER SENT BY ITSELF — the picker has no way to send', () => {
  const ui = readFileSync(join(ROOT, 'src/components/adminSupport/useQuickReplies.tsx'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(ui, /\bapi\b|requestSubmit|\.submit\(|onSend|fetch\(/);
  assert.doesNotMatch(readFileSync(join(ROOT, 'src/components/adminSupport/quickReplies.ts'), 'utf8'), /from '\.\.\/\.\.\/lib\/api'/);
});
