import assert from 'node:assert/strict';
import test from 'node:test';
import { communityAnswer } from '../worker/lib/assist/community';

function conversation(locale: 'ar' | 'en' | 'ckb' = 'ar') {
  let expects: unknown;
  return (text: string) => {
    const result = communityAnswer({ text, expects }, locale);
    expects = result?.expects;
    assert.equal(result?.expects?.params.topic, 'print', text);
    assert.equal(result?.links?.[0].to, '/requests/new');
    return result!.expects!.params;
  };
}

test('Iraqi Arabic print suggestions retain only structured details, including through corrections and review', () => {
  const ask = conversation();
  assert.equal(ask('جهزلي طلب طباعة حامل موبايل').item, 'حامل موبايل');
  assert.deepEqual(ask('أريد أطبع حامل هاتف، ٣ قطع بلون أسود'), {
    topic: 'print', item: 'حامل هاتف', qty: '3', color: 'black',
  });
  ask('القياسات ١٥ × ٨ × ٤ سم PLA');
  ask('بغداد، توصيل، ميزانيتي ٢٥ ألف دينار');
  ask('غير العدد إلى ٥ قطع');
  const brief = {
    topic: 'print', item: 'حامل هاتف', qty: '5', color: 'black',
    x: '150', y: '80', z: '40', material: 'PLA',
    gov: 'baghdad', delivery: 'delivery', budget: '25000',
  };
  assert.deepEqual(ask('جهز الطلب للمراجعة'), brief);
  assert.deepEqual(ask('انشر الطلب'), brief);
  assert.deepEqual(ask('طلب طباعة جديد'), { topic: 'print' });
});

test('a fresh object or restart drops the previous file, quantity, city and budget', () => {
  const ask = conversation();
  ask('أريد أطبع مجسم، ٣ قطع، بغداد، توصيل، ميزانيتي ٢٥ ألف دينار');
  assert.equal(ask('ما عندي ملف').budget, '25000');
  assert.deepEqual(ask('أريد أطبع حامل هاتف، ٥ قطع'), { topic: 'print', item: 'حامل هاتف', qty: '5' });
  assert.deepEqual(ask('طلب جديد'), { topic: 'print' });
  assert.deepEqual(ask('ميدالية'), { topic: 'print', item: 'ميدالية' });
  assert.deepEqual(ask('من البداية'), { topic: 'print' });
});

test('a bare governorate or object name can follow the print shortcut without losing its fields', () => {
  const pick = communityAnswer({ intent: 'community_help', params: { topic: 'print' } }, 'ar');
  const item = communityAnswer({ text: 'حامل موبايل', expects: pick?.expects }, 'ar');
  const city = communityAnswer({ text: 'دهوك', expects: item?.expects }, 'ar');
  assert.equal(city?.discovery?.governorate, 'duhok');
  assert.deepEqual(city?.expects?.params, { topic: 'print', item: 'حامل موبايل', gov: 'duhok' });
});

test('axes, single lengths, and correction of a missing file stay independent', () => {
  const ask = conversation();
  const initial = ask('أريد أطبع مجسم، ١٠٠x٥٠x٢٠ ملم');
  assert.equal(initial.z, '20');
  assert.equal(initial.dimension, undefined);
  const single = ask('القياس ٣٠ سم فقط');
  assert.equal(single.x, undefined);
  assert.equal(single.dimension, '30 سم');
  assert.equal(ask('ما عندي ملف').missing, '1');
  assert.equal(ask('صار عندي ملف').missing, undefined);
  assert.equal(ask('بالبصرة استلام').delivery, 'pickup');
  assert.equal(ask('الموعد ٢٠٢٧-٠٦-٠١').deadline, '2027-06-01');
});

test('an untrusted browser token cannot choose a private recipient, file, budget visibility, or arbitrary title', () => {
  const params = {
    topic: 'print', qty: '0', item: 'رقمي 07701234567', x: '-20', y: '15', z: '99',
    budget: '-1', deadline: '2027-02-29', color: 'unknown', material: 'untested',
    recipient: 'store', audience: 'all', direct: 'true', budgetVisible: '1', publish: '1',
    url: 'https://invalid.example', file_id: 'not-mine', gov: 'invalid',
  };
  const r = communityAnswer({ text: 'جهز الطلب للمراجعة', expects: { intent: 'community_help', slot: 'q', params } }, 'ar');
  assert.deepEqual(r?.expects?.params, { topic: 'print' });
  assert.ok(!JSON.stringify(r).includes('07701234567'));
  assert.equal(communityAnswer({ text: 'وين طلبي؟', expects: r?.expects }, 'ar'), null);
});

test('private data and ambiguous measurements cannot become a title or an invented dimension', () => {
  for (const text of ['أريد أطبع اسمي علي ورقمي ٠٧٧٠١٢٣٤٥٦٧', 'أريد أطبع name@example.org', 'أريد أطبع https://example.org/data']) {
    assert.equal(conversation()(text).item, undefined);
  }
  for (const size of ['٣ × ٦ سم', '١.٥ سم', '١٥–٢٠ سم', '10 x 20 x 30', '20x30x999 cm']) {
    const fields = conversation()('اريد اطبع مجسم ' + size);
    assert.equal(fields.x, undefined, size);
    assert.equal(fields.dimension, undefined, size);
  }
});

test('English and Sorani follow the same print contract', () => {
  const ask = conversation('en');
  assert.equal(ask('Print a phone case, 2 copies in blue').item, 'phone case');
  assert.equal(ask('FDM PETG').material, 'PETG');
  assert.equal(ask('Erbil, pickup, budget 30,000 IQD').budget, '30000');
  const ckb = conversation('ckb')('داوای چاپ ٣ دانە، هەولێر');
  assert.equal(ckb.qty, '3');
  assert.equal(ckb.gov, 'erbil');
});
