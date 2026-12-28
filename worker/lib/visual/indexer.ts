import { Hono } from 'hono';
import { audit } from '../audit';
import { requireAdmin } from '../http';
import type { AppContext } from '../types';
import { visualMissing } from './choices';
import { configured, IndexError, readiness } from './indexing/engine';
import { activate, control, dryRun, inspect, start, step, stepReport } from './indexing/jobs';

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
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(k => k !== 'version') ||
      (body.version !== undefined && (typeof body.version !== 'string' || !/^[0-9a-f]{32}$/.test(body.version)))) {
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
    // Only a deliberate admin health check wakes a sleeping private CPU.
    // Routine status and dry runs never send an image or make a CPU call.
    if (action === 'health') {
      const before = Date.now();
      const [index, cpu] = await Promise.all([control(env.DB), readiness(env)]);
      return c.json({
        success: true,
        transport: env.VISUAL_CPU ? 'cloudflare_service' : 'origin',
        processing: cpu.processing,
        images_binding: !!env.IMAGES,
        large_images: env.VISUAL_LARGE_IMAGES === '1',
        periodic_probe: !env.VISUAL_CPU || env.VISUAL_KEEP_WARM === '1',
        active_count: index.active_total,
        resident: !!index.active && cpu.versions.some(v => v.version === index.active && v.count === index.active_total),
        current_recipe: index.active_namespace === cpu.namespace,
        elapsed_ms: Date.now() - before,
      });
    }
    if (action === 'build') version = await start(env);
    else if (action === 'step' && version) {
      await step(env, version);
      return c.json({ success: true, ...(await stepReport(env.DB, version)) });
    }
    else if (action === 'activate' && version) await activate(env, version);
    else if (action === 'rollback' && version) await activate(env, version, true);
    else return c.json({ success: false, error: 'invalid_action_or_version' }, 400);
    await audit(env.DB, c.get('user')!.id, 'visual_index.' + action, version);
    return c.json({ success: true, ...(await inspect(env.DB, version)) });
  } catch (error) {
    const code = error instanceof IndexError ? error.code : 'index_unavailable';
    return c.json({ success: false, error: code }, error instanceof IndexError && error.status === 409 ? 409 : 503);
  }
});
