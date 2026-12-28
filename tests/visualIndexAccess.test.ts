import assert from 'node:assert/strict';
import { test } from 'node:test';
import { adminVisualRoutes } from '../worker/lib/visual/indexer';
import { asD1, MERCHANT_HOST, stubApp, type StubUser } from './fixtures/app';
import { call, leaks, OWNER, ROLES, seededCopy } from './fixtures/roleMatrix';

// The general write sweep uses the default (disabled) feature flag. Exercise
// real index reports too, on the same catalogue with private costs seeded.
test('enabled visual index reports are for platform admins and disclose no costs', async t => {
  const raw = seededCopy();
  t.after(() => raw.close());
  const prefix = '/api/admin/visual-index';
  const appFor = (user: StubUser | null, host?: string) =>
    stubApp(asD1(raw), user, app => app.route(prefix, adminVisualRoutes), { host, env: { VISUAL_ENABLED: '1' } });
  for (const [role, user] of Object.entries({ ...ROLES, owner: OWNER })) {
    const app = appFor(user);
    for (const action of ['status', 'dry-run', 'health', 'build', 'step', 'activate', 'rollback']) {
      if (user?.role === 'admin' && action !== 'status' && action !== 'dry-run') continue;
      const result = await call(app, 'POST', `${prefix}/${action}?include=cost&role=owner`, {});
      const label = `${role} ${action}`;
      assert.equal(result.status, !user ? 401 : user.role === 'admin' ? 200 : 403, label);
      assert.deepEqual(leaks(result.body), [], label);
      if (user?.role === 'admin') {
        assert.match(result.headers.get('Cache-Control') ?? '', /no-store/, label);
        assert.ok(result.body && typeof result.body === 'object' && 'missing' in result.body, label);
      }
    }
  }
  const storefront = appFor(OWNER, MERCHANT_HOST);
  assert.equal((await call(storefront, 'POST', prefix + '/status', {})).status, 404);
  assert.equal((await call(storefront, 'POST', prefix + '/build', {})).status, 404);
});
