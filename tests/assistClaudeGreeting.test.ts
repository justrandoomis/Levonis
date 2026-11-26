/**
 * THE SUPPORT CHAT'S ANSWER QUALITY (owner, 2026-11-26: «make sure from answer
 * of chatbot»; DECISIONS row 368).
 *
 * Pinned here:
 *   · a greeting only answers a greeting: «وعليكم السلام» only a salam, a
 *     welcome only some greeting — in the prompt, and enforced on the reply;
 *   · the prompt keeps prices and stock to this turn's search, and the reply
 *     to the customer's own language;
 *   · a guest asking how long delivery takes gets the shop's delivery times,
 *     not «this information is private to your account».
 *
 * Run: node --import tsx --test tests/assistClaudeGreeting.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { APEX, asD1, freshDb, json, post, stubApp, type StubUser } from './fixtures/app';
import { supportRoutes } from '../worker/routes/support';
import { ASSIST_AI_SETTING_KEY } from '../worker/lib/assist/ai/settings';
import { dropUnaskedGreeting, GREETING_RULE, readOutcome, supportAiTransport, systemPrompt } from '../worker/lib/assist/ai/claude';
import { SHOP_FACTS } from '../worker/lib/assist/ai/shopFacts';

type Rec = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const KEY = 'test-worker-secret-key-0000000000-ABCDEFGHIJ-xx';
const member: StubUser = { id: 'u_1', role: 'customer', email: 'a@x.co' };
const ON = { enabled: true, model: 'test-model-1', guests: true };
const SALAM_REPLY = 'وعليكم السلام أهلاً استاذ، تفضل. سعر A1 حسب الكرت تحت.';

test('the prompt: greet only a greeting, prices only from this turn, the customer\'s own language', () => {
  for (const loc of ['ar', 'en', 'ckb'] as const) {
    const p = systemPrompt(loc, false, true);
    assert.ok(p.includes(GREETING_RULE), loc);
    assert.match(p, /Greet ONLY if the customer's latest message greets/);
    assert.match(p, /State a price or availability ONLY exactly as a search_products result in THIS turn/);
    assert.match(p, /earlier message of the chat .* is not a source/);
    assert.match(p, /language and dialect of the customer's LATEST message/);
    assert.match(p, /Put the answer itself on the first line/);
  }
  assert.doesNotMatch(SHOP_FACTS, /^- Greeting: «وعليكم السلام/m, 'the shop facts no longer make the salam the default opening');
  assert.match(SHOP_FACTS, /Greeting ONLY when the customer greeted/);
});

test('an unasked greeting is dropped; an asked one is kept', () => {
  assert.equal(dropUnaskedGreeting(SALAM_REPLY, 'كم سعر A1؟'), 'سعر A1 حسب الكرت تحت.');
  assert.equal(dropUnaskedGreeting('وعليكم السلام ورحمة الله وبركاته، التوصيل 5,000 دينار.', 'شكد التوصيل'), 'التوصيل 5,000 دينار.');
  assert.equal(dropUnaskedGreeting('أهلاً استاذ، السعر بالكرت.', 'what is the price'), 'السعر بالكرت.');
  assert.equal(dropUnaskedGreeting(SALAM_REPLY, 'السلام عليكم، كم سعر A1؟'), SALAM_REPLY, 'a salam is answered');
  assert.equal(dropUnaskedGreeting(SALAM_REPLY, 'هلو كم سعر A1'), 'أهلاً استاذ، تفضل. سعر A1 حسب الكرت تحت.', 'a hello gets a welcome, not a salam');
  assert.equal(dropUnaskedGreeting('Hello! The A1 is on the card below.', 'price of A1?'), 'Hello! The A1 is on the card below.', 'only Arabic openings are touched');
  assert.equal(dropUnaskedGreeting('وعليكم السلام', 'كم سعر A1'), 'وعليكم السلام', 'never an empty reply');
  assert.equal(dropUnaskedGreeting('السعر بالكرت، أهلاً بيك بأي وقت.', 'كم السعر'), 'السعر بالكرت، أهلاً بيك بأي وقت.', 'only the opening');
});

test('the reply the chat shows obeys the greeting rule', () => {
  const out = readOutcome({ reply: SALAM_REPLY, product_ids: [], route: 'none' }, new Set(), 'كم سعر A1؟');
  assert.deepEqual(out, { kind: 'reply', text: 'سعر A1 حسب الكرت تحت.', productIds: [] });
});

function provider(script: Rec[]) {
  supportAiTransport.fetchImpl = (async () => {
    const next = script.shift();
    if (!next) return new Response('{}', { status: 500 });
    return new Response(JSON.stringify(next), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
}
const final = (o: Rec) => ({ stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: 'text', text: JSON.stringify(o) }] });

function app(user: StubUser | null, settings: Rec | null) {
  const raw = freshDb();
  raw.exec(`INSERT INTO users (id,name,email,password_hash,role) VALUES ('u_1','Sara','a@x.co','h','customer');`);
  if (settings) raw.prepare('INSERT OR REPLACE INTO admin_settings (key, value) VALUES (?, ?)').run(ASSIST_AI_SETTING_KEY, JSON.stringify(settings));
  const db = asD1(raw);
  return stubApp(db as never, user, (a) => a.route('/api/support', supportRoutes), { host: APEX, env: { DB: db, ANTHROPIC_API_KEY: KEY } });
}

test('through the route: a question without a greeting gets an answer without one', async () => {
  provider([final({ reply: 'وعليكم السلام أهلاً استاذ، تفضل. للمبتدئ بالبيت أنصح بطابعة مغلقة، وهذي نصيحة عامة.', product_ids: [], route: 'none' })]);
  try {
    const res = await post(app(member, ON), '/api/support/assistant', { locale: 'ar', text: 'شنو احسن شي للمبتدئ يطبع بالبيت وما يسوي ريحة' });
    const reply = (await json(res)).reply as Rec;
    assert.equal(reply.mode, 'ai');
    assert.equal(reply.text, 'للمبتدئ بالبيت أنصح بطابعة مغلقة، وهذي نصيحة عامة.');
  } finally {
    supportAiTransport.fetchImpl = undefined;
  }
});

test('a guest asking how long delivery takes gets the shop\'s delivery times, in each language', async () => {
  const words: Record<string, RegExp> = { ar: /المندوب يستلمه الساعة 7/, en: /courier collects it at 7/, ckb: /گەیەنەر کاتژمێر 7/ };
  for (const [locale, text] of [['en', 'how long delivery to Erbil'], ['ar', 'متى يوصل للبصرة'], ['ckb', 'کەی دەگات']] as const) {
    const reply = (await json(await post(app(null, null), '/api/support/assistant', { locale, text }))).reply as Rec;
    assert.equal(reply.intent, 'delivery_estimate', `${locale}: ${JSON.stringify(reply).slice(0, 200)}`);
    assert.notEqual(reply.auth_required, true, 'nothing private was asked');
    assert.match(reply.text, words[locale]);
    assert.ok((reply.links as Rec[]).some((l) => l.to === '/auth'), 'signing in shows their own order');
  }
});

test('a signed-in customer asking about delivery still gets their own orders', async () => {
  const reply = (await json(await post(app(member, null), '/api/support/assistant', { locale: 'en', text: 'when will it arrive' }))).reply as Rec;
  assert.equal(reply.intent, 'delivery_estimate');
  assert.doesNotMatch(String(reply.text), /courier collects it at 7/);
});
