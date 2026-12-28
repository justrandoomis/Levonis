/** Profile discovery is read-only and scoped to this session. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { merchantRoutes } from '../worker/routes/merchant';
import { get, json } from './fixtures/app';
import { BUYER, OWNER, OWNER2, appOf, seedW2E } from './fixtures/merchantW2E';

test('only the signed-in owner sees workspace shortcuts, regardless of role or another user’s slug', async (t) => {
  const raw = seedW2E();
  t.after(() => raw.close());
  const status = (user: typeof OWNER | null) => get(
    appOf(raw, user, a => { a.route('/api/merchant', merchantRoutes); }),
    '/api/merchant/workspace-status?user_id=owner&slug=ali3d',
  );
  assert.equal((await status(null)).status, 401);
  for (const actor of [OWNER, OWNER2, { ...OWNER, role: BUYER.role }]) {
    const response = await status(actor);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('Cache-Control') ?? '', /private, no-store/);
    assert.deepEqual(await json(response), { success: true, has_store: true });
  }
  assert.deepEqual(await json(await status({ ...BUYER, role: OWNER.role })), { success: true, has_store: false });
});

test('storefront shortcuts require ownership of the exact store in the session', async () => {
  const raw = seedW2E();
  try {
    for (const [actor, id, owns] of [
      [OWNER, 's1', true], [OWNER, 's2', false], [OWNER2, 's1', false], [BUYER, 's1', false], [OWNER, '', false],
    ] as const) {
      const response = await get(appOf(raw, actor, a => { a.route('/api/merchant', merchantRoutes); }),
        '/api/merchant/workspace-status?store_id=' + id);
      assert.deepEqual(await json(response), { success: true, has_store: actor !== BUYER, owns_store: owns });
      assert.match(response.headers.get('cache-control') ?? '', /private, no-store/);
    }
  } finally {
    raw.close();
  }
});
