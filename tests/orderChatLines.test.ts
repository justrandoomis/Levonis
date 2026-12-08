/** Whose side a line stands on in an order's thread, for staff (DECISIONS row 390, src/components/adminOrders/orderChatLines.ts). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { teamLines } from '../src/components/adminOrders/orderChatLines';
import type { ChatLine } from '../src/lib/chatThread';

const line = (id: string, sender: string, p: Partial<ChatLine> = {}): ChatLine => ({ id, sender_id: sender, mine: sender === 'me', kind: 'text', body: id, fileUrl: null, created_at: '2026-12-08T10:00:00.000Z', ...p });
const can = { edit: false, unsend: false, react: true, reply: true };

test('a colleague stands with me, and keeps what the server allowed', () => {
  const [a, b, c] = teamLines([line('a', 'sara'), line('b', 'omar', { can }), line('c', 'me')], 'sara');
  assert.deepEqual([a.mine, b.mine, c.mine], [false, true, true]);
  assert.deepEqual(b.can, can, 'a colleague’s line can be answered, not edited');
});

test('a quote of a colleague is the team’s too', () => {
  // The quoted line is older than what is loaded: its writer comes with the quote.
  const q = (sender_id: string, mine = false) => ({ id: 'old', sender_id, mine, kind: 'text', body: 'b', deleted: false });
  const out = teamLines([line('d', 'sara', { reply_to: q('omar') }), line('e', 'me', { reply_to: q('sara') }), line('f', 'omar', { reply_to: q('me', true) })], 'sara');
  assert.deepEqual(out.map((m) => m.reply_to?.mine), [true, false, true]);
  assert.equal(out[0].mine, false);
});

test('a line that did not change is the same object, so its row is not drawn again', () => {
  const lines = [line('a', 'sara'), line('b', 'omar')];
  const one = teamLines(lines, 'sara');
  const two = teamLines([...lines, line('c', 'me')], 'sara');
  assert.equal(one[0], lines[0]);
  assert.equal(one[1], two[1]);
});

test('with no customer known, the server’s own word stands', () => {
  const lines = [line('a', 'sara'), line('b', 'omar')];
  assert.equal(teamLines(lines, undefined), lines);
});
