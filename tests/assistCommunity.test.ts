import test from 'node:test';
import assert from 'node:assert/strict';
import { communityAnswer } from '../worker/lib/assist/community';
import { COMMUNITY_GATE_SETTING_KEY } from '../worker/lib/communityGate';
import { supportRoutes } from '../worker/routes/support';
import { asD1, freshDb, json, post, stubApp } from './fixtures/app';

const say = (text: string, expects?: unknown) => communityAnswer({ text, expects }, 'ar');
const start = (topic: string) => communityAnswer({ intent: 'community_help', params: { topic } }, 'ar');

test('maker names in a product search are not community creator requests', () => {
  assert.equal(say('do you have a snapmaker nozzle?'), null);
  assert.equal(say('اكو نوزل Snapmaker؟'), null);
  assert.equal(say('find makers')?.expects?.params.topic, 'creators');
});

test('a handle and a free-form store name are searched without carrying the whole question', () => {
  for (const [text, term] of [['أريد أحچي ويا البائع @ali3d', 'ali3d'], ['دورلي متجر Ali 3D', 'Ali 3D']]) {
    const r = say(text)!;
    assert.deepEqual(r.discovery, { type: 'stores', term });
    assert.ok(r.links?.some(l => l.to.startsWith('/chats?start=seller&q=')));
    assert.ok(!JSON.stringify(r.expects).includes(term));
  }
});

test('a follow-up refines the process and location and a change of subject breaks out', () => {
  const first = say('منو يطبع ريزن ببغداد؟')!;
  assert.deepEqual(first.discovery, { type: 'stores', term: '', governorate: 'baghdad', tech: 'resin' });
  const change = say('بالبصرة', first.expects)!;
  assert.equal(change.discovery?.tech, 'resin');
  assert.equal(change.discovery?.governorate, 'basra');
  assert.equal(say('FDM', change.expects)?.discovery?.governorate, 'basra');
  assert.equal(say('وين طلبي؟', change.expects), null);
  assert.equal(say('أريد أكلم الدعم', change.expects), null);
  assert.equal(say('أريد مصمم', change.expects)?.expects?.params.topic, 'creators');
  assert.equal(say('ورش تصميم وطباعة بالموصل')?.discovery?.design, true);
  assert.equal(say('ورش تصميم وطباعة بالموصل')?.discovery?.governorate, 'nineveh');
});

test('a print request stays a conversation, including when the customer has no file', () => {
  const request = say('أريد أطلب طباعة مجسم')!;
  const follow = say('ما عندي ملف', request.expects)!;
  assert.match(follow.text, /وصف/);
  assert.equal(follow.links?.[0].to, '/requests/new');
  assert.match(say('شكد يكلف؟', follow.expects)!.text, /السعر/);
  assert.equal(say('أربيل', request.expects)?.discovery?.governorate, 'erbil');
  assert.equal(say('ما عندي ملف'), null);
  assert.equal(say('سعر A1', request.expects), null);
});

test('print details carry forward only bounded fields and ignore spoofed measurements', () => {
  const initial = say('اريد اطبع ٣ قطع ببغداد')!;
  assert.equal(initial.expects?.params.qty, '3');
  const size = say('حجم ١٥ سم بمادة PLA', initial.expects)!;
  assert.match(size.text, /العدد 3 · 15 سم · PLA · بغداد/);
  const idea = say('ما عندي ملف', size.expects)!;
  assert.match(idea.text, /تصميم/);
  assert.match(idea.text, /PLA/);
  const partial = say('٣ قطع بحجم ١٥ سم', start('print')?.expects)!;
  assert.match(partial.text, /محافظة/);
  const complete = say('بابل', partial.expects)!;
  assert.match(complete.text, /العدد 3 · 15 سم · بابل/);
  assert.match(complete.text, /موعد التسليم/);
  assert.equal(say('اريد اطبع 1.5 سم')?.expects?.params.dimension, undefined);
  assert.equal(say('شلون اقدم عرض على طلب طباعة')?.links?.[0].to, '/requests');
  assert.equal(say('منو يبيع مزهريات')?.discovery?.term, 'مزهريات');
});

test('public discovery uses the right section and a bounded next question', () => {
  for (const [topic, term] of [['creators', 'زينب'], ['products', 'مزهرية'], ['projects', 'ديكور'], ['requests', 'خوذة']]) {
    assert.deepEqual(say(term, start(topic)?.expects)?.discovery, { type: topic, term });
  }
  assert.deepEqual(say('أريد منتجات المجتمع مزهرية')?.discovery, { type: 'products', term: 'مزهرية' });
  assert.deepEqual(say('مشاريع ديكور')?.discovery, { type: 'projects', term: 'ديكور' });
  assert.equal(say('شلون أقدم عرض؟')?.links?.[0].to, '/requests');
  assert.equal(say('وين عروض طلباتي؟')?.links?.[0].to, '/requests?view=mine');
});

test('merchant, posting, community feedback and personal links stay distinct', () => {
  for (const [question, url] of [
    ['أريد أفتح متجر', '/merchant/start'], ['شلون أتابع مبيعاتي', '/merchant/orders'],
    ['أريد أنشر مشروعي', '/community/projects/new'], ['عندي اقتراح للمجتمع', '/support?tab=team'],
    ['محفوظاتي', '/community/saved'], ['ملفات للطباعة', '/community/projects?has_files=1'],
  ]) assert.equal(say(question)?.links?.[0].to, url, question);
});

test('ordinary site support, order issues and explicit legacy taps keep their handlers', () => {
  for (const text of ['طابعتي ما تشتغل', 'تطبعولي مجسم', 'وين طلبي من المتجر؟', 'كم سعر A1؟', 'كلمة المرور', 'أريد استرجاع من المتجر', 'شكراً', 'order status']) {
    assert.equal(say(text), null, text);
  }
  assert.equal(communityAnswer({ intent: 'product_search', text: 'مجتمع', expects: start('stores')?.expects }, 'ar'), null);
});

test('no private URL, phone or client-supplied target can enter a search link', () => {
  for (const secret of ['٠٧٧٠ ١٢٣٤٥٦٧', 'name@example.com', 'https://example.org/secret']) {
    const a = say('تواصل مع البائع ' + secret)!;
    assert.ok(!a.discovery);
    assert.ok(!JSON.stringify(a).includes(secret));
  }
  assert.equal(start('../private'), null);
  assert.equal(say('hello', { intent: 'community_help', slot: 'q', params: { topic: '//evil', ask: 'name' } }), null);
  assert.equal(say('ريزن', { intent: 'community_help', slot: 'q', params: { topic: 'stores', gov: 'invalid', tech: 'unsafe' } })?.discovery?.governorate, undefined);
});

test('English and Sorani keep localised choices, locations and community links', () => {
  const en = communityAnswer({ text: 'Resin shops in Baghdad' }, 'en');
  assert.equal(en?.discovery?.governorate, 'baghdad');
  assert.equal(en?.links?.[0].label, 'Sellers');
  const ku = communityAnswer({ text: 'فرۆشگا لە هەولێر' }, 'ckb');
  assert.equal(ku?.discovery?.governorate, 'erbil');
  assert.equal(ku?.links?.[0].label, 'فرۆشیاران');
});

test('community access is rechecked for every turn, including a forged or stale follow-up', async () => {
  const db = freshDb();
  const app = stubApp(asD1(db), null, a => a.route('/api/support', supportRoutes));
  const ask = async (body: Record<string, unknown>) =>
    (await json(await post(app, '/api/support/assistant', { locale: 'ar', ...body }))).reply;
  const closed = await ask({ text: 'متجر ببغداد' });
  assert.ok(!closed.discovery && !closed.links && !closed.expects);
  assert.equal(closed.choices[0].intent, 'human_handoff');
  const set = (open: boolean) => db.prepare('INSERT OR REPLACE INTO admin_settings (key,value) VALUES (?,?)').run(COMMUNITY_GATE_SETTING_KEY, JSON.stringify({ open }));
  set(true);
  const prompt = await ask({ intent: 'community_help', params: { topic: 'stores' } });
  assert.equal((await ask({ text: 'ببغداد', expects: prompt.expects })).discovery.governorate, 'baghdad');
  set(false);
  const restricted = await ask({ text: 'ببغداد', expects: prompt.expects });
  assert.ok(!restricted.discovery && !restricted.links && !restricted.expects);
  db.close();
});
