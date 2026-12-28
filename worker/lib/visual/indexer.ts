import { Hono } from 'hono';
import { audit } from '../audit';
import { requireAdmin } from '../http';
import type { AppContext } from '../types';
import { visualMissing } from './choices';
import { configured, IndexError } from './indexing/engine';
import { activate, dryRun, inspect, start, step } from './indexing/jobs';

export { buildIndex, runIndexTick } from './indexing/jobs';
export { IndexError };

export { indexSearch } from './indexing/search';

export const adminVisualRoutes = new Hono<AppContext>();
adminVisualRoutes.use('*', requireAdmin);
adminVisualRoutes.post('/:action', async c => {
  c.header('Cache-Control', 'no-store');
  const env = c.env;
  if (env.VISUAL_ENABLED !== '1') return c.json({ success: false }, 404);
  const action = c.req.param('action');
  const body = await c.req.json<{version?:string}>().catch(() => null);
  if (!body || typeof body !== 'object' || Object.keys(body).some(k => k !== 'version') ||
      (body.version !== undefined && !/^[0-9a-f]{32}$/.test(body.version))) {
    return c.json({ success: false, error: 'invalid_request' }, 400);
  }
  try {
    if (action === 'dry-run') {
      return c.json({ success: true, ...(await dryRun(env.DB)), missing: await visualMissing(env) });
    }
    let version = body.version;
    if (action === 'status') {
      return c.json({ success: true, ...(await inspect(env.DB, version)), missing: await visualMissing(env) });
    }
    configured(env);
    if (action === 'build') version = await start(env);
    else if (action === 'step' && version) await step(env, version);
    else if (action === 'activate' && version) await activate(env, version);
    else if (action === 'rollback' && version) await activate(env, version, true);
    else return c.json({ success: false, error: 'invalid_action_or_version' }, 400);
    if (action !== 'step') await audit(env.DB, c.get('user')!.id, 'visual_index.' + action, version);
    return c.json({ success: true, ...(await inspect(env.DB, version)) });
  } catch (error) {
    const code = error instanceof IndexError ? error.code : 'index_unavailable';
    return c.json({ success: false, error: code }, error instanceof IndexError && error.status === 409 ? 409 : 503);
  }
});
