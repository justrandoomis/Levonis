/**
 * The orders board's move queue (DECISIONS row 377): moves of one order are
 * sent one after another in tap order; another order's move never waits.
 *
 * Run: node --import tsx --test tests/keyedQueue.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createKeyedQueue } from '../src/lib/keyedQueue';

const later = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('one key runs in order, even when the first job is the slow one', async () => {
  const q = createKeyedQueue();
  const log: string[] = [];
  await Promise.all([
    q.run('o1', async () => { await later(30); log.push('a'); }),
    q.run('o1', async () => { log.push('b'); }),
    q.run('o1', async () => { await later(5); log.push('c'); }),
  ]);
  assert.deepEqual(log, ['a', 'b', 'c']);
  assert.equal(q.size, 0);
});

test('different keys do not wait for each other', async () => {
  const q = createKeyedQueue();
  const log: string[] = [];
  await Promise.all([
    q.run('o1', async () => { await later(30); log.push('slow o1'); }),
    q.run('o2', async () => { log.push('fast o2'); }),
  ]);
  assert.deepEqual(log, ['fast o2', 'slow o1']);
});

test('a failed job does not stop the next job on the same key', async () => {
  const q = createKeyedQueue();
  const first = q.run('o1', async () => { throw new Error('refused'); });
  const second = q.run('o1', async () => 'moved');
  await assert.rejects(first, /refused/);
  assert.equal(await second, 'moved');
});
