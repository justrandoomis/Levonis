import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Hono } from 'hono';
import type { AppContext } from '../worker/lib/types';
import { errorKind, requestLogContext } from '../worker/lib/logPrivacy';

test('the shop and Studio keep application logs without automatic invocation URLs', async () => {
  const { readJsonc } = await import(new URL('../scripts/lib/jsonc.mjs', import.meta.url).href);
  for (const path of ['../wrangler.jsonc', '../studio/wrangler.jsonc']) {
    const config = readJsonc(new URL(path, import.meta.url));
    for (const block of [config, ...Object.values(config.env)]) {
      assert.equal(block.observability.enabled, true, path);
      assert.equal(block.observability.logs.enabled, true, path);
      assert.equal(block.observability.logs.invocation_logs, false, path);
    }
  }
});

test('error diagnostics carry a fixed category even for a custom error name or arbitrary thrown value', () => {
  const err = new TypeError('private details');
  err.name = 'private name';
  assert.equal(errorKind(err), 'TypeError');
  assert.equal(errorKind(new Error('private details')), 'Error');
  assert.equal(errorKind({ name: 'private name', message: 'private details' }), 'unknown');
  assert.equal(errorKind('private details'), 'unknown');
});

test('error and document diagnostics use the registered route without parameters or the query string', async () => {
  const app = new Hono<AppContext>();
  app.get('/report/:ref', (c) => c.json(requestLogContext(c)));
  app.get('*', (c) => c.json(requestLogContext(c)));
  const report = await app.request('/report/private-value?email=private');
  assert.deepEqual(await report.json(), { method: 'GET', path: '/report/:ref' });
  const other = await app.request('/other/private-value?email=private');
  assert.deepEqual(await other.json(), { method: 'GET', path: '/*' });
});
