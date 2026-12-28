import assert from 'node:assert/strict';
import { test } from 'node:test';
import { asD1, freshDb, json, post, stubApp } from './fixtures/app';
import { supportRoutes } from '../worker/routes/support';
import { ASSIST_AI_SETTING_KEY } from '../worker/lib/assist/ai/settings';
import { supportAiTransport } from '../worker/lib/assist/ai/claude';

const lines = '/api/support/tickets/tkt_main/messages';
const invisible = '\u200b\u200c\u200d\u2060\u200e\ufe0f';

function world() {
  const raw = freshDb();
  raw.exec(`
    INSERT INTO users (id, name, email, password_hash, role) VALUES ('u_1', 'Test', 'customer@example.test', 'h', 'customer');
    INSERT INTO support_tickets (id, user_id, subject, source) VALUES
      ('tkt_main', 'u_1', 'Printer help', 'manual'), ('tkt_other', 'u_1', 'Another printer', 'manual');
  `);
  const app = stubApp(asD1(raw), { id: 'u_1', role: 'customer', email: 'customer@example.test' },
    (a) => a.route('/api/support', supportRoutes),
    { publishV2: false, env: { ANTHROPIC_API_KEY: 'test-worker-secret-key-0000000000-ABCDEFGHIJ-xx' } });
  return { raw, app };
}

test('three identical replies are enough for 30s, while an outbox retry returns its original line', async () => {
  const { app, raw } = world();
  const body = 'هل يوجد تحديث؟';
  const first = await json(await post(app, lines, { body, client_id: 'line_001' }));
  assert.equal(first.success, true);
  for (const client_id of ['line_002', 'line_003']) assert.equal((await post(app, lines, { body, client_id })).status, 200);
  raw.exec("UPDATE support_tickets SET state='resolved' WHERE id='tkt_main'");
  const refused = await post(app, lines, { body, client_id: 'line_004' });
  assert.equal(refused.status, 429);
  assert.equal((await json(refused)).code, 'RATE_LIMITED');
  assert.equal((await post(app, lines, { body })).status, 429, 'legacy clients have the same limit');
  const replay = await json(await post(app, lines, { body, client_id: 'line_001' }));
  assert.equal(replay.replayed, true);
  assert.equal(replay.message.id, first.message.id);
  assert.equal(replay.ticket_state, 'resolved', 'a refused duplicate or a replay cannot reopen the ticket');
  assert.equal(raw.prepare('SELECT COUNT(*) AS n FROM support_ticket_messages').get()?.n, 3);
  assert.equal((await post(app, lines, { body: 'شكراً' })).status, 200, 'a different message is welcome');
  assert.equal((await post(app, lines.replace('main', 'other'), { body })).status, 200, 'separate ticket');
  raw.exec("UPDATE support_ticket_messages SET created_at='2020-01-01T00:00:00.000Z' WHERE ticket_id='tkt_main'");
  assert.equal((await post(app, lines, { body, client_id: 'line_004' })).status, 200);
});

test('invisible formatting alone cannot create a ticket or a message, and valid text keeps its marks', async () => {
  const { app } = world();
  for (const [subject, body] of [['Printer', invisible], [invisible, 'Printer nozzle']]) {
    assert.equal((await post(app, '/api/support/tickets', { subject, body, confirm: true })).status, 400);
  }
  assert.equal((await post(app, lines, { body: invisible })).status, 400);
  for (const body of ['شُكْراً', 'تکایە\u200c', '👩‍🔧']) {
    const result = await json(await post(app, lines, { body }));
    assert.equal(result.message.body, body);
  }
});

test('invisible prompts spend no model quota and a failed code lookup cannot start a second paid turn', async () => {
  const { app, raw } = world();
  raw.prepare('INSERT INTO admin_settings (key, value) VALUES (?, ?)').run(ASSIST_AI_SETTING_KEY, JSON.stringify({
    enabled: true, model: 'test-model-1', wiki: true,
  }));
  let calls = 0;
  supportAiTransport.fetchImpl = async () => {
    calls++;
    return new Response('{}', { status: 500 });
  };
  try {
    assert.equal((await post(app, '/api/support/assistant', { text: invisible })).status, 200);
    assert.equal(calls, 0);
    const fallback = await post(app, '/api/support/assistant', { text: 'E0011' });
    assert.equal(fallback.status, 200);
    assert.equal(calls, 1);
    assert.equal(raw.prepare("SELECT count FROM rate_limits WHERE key='assist-ai-day:all'").get()?.count, 1);
  } finally {
    supportAiTransport.fetchImpl = undefined;
  }
});
