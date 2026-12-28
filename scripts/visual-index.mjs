#!/usr/bin/env node
// Credentials are accepted only via the environment. Never follow redirects
// carrying the admin session. Building and publishing are separate actions.
const [command, requested] = process.argv.slice(2);
const { VISUAL_ORIGIN = 'http://127.0.0.1:8787', VISUAL_COOKIE } = process.env;
const origin = new URL(VISUAL_ORIGIN);
const local = ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function call(action, version) {
  const resp = await fetch(new URL('/api/admin/visual-index/' + action, origin), {
    method: 'POST', headers: {
      Cookie: VISUAL_COOKIE, Origin: origin.origin, 'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    },
    redirect: 'error', body: JSON.stringify({ version }), signal: AbortSignal.timeout(210000),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok || !data.success) {
    if (data.error === 'index_warming') return { warming: true };
    throw new Error('HTTP ' + resp.status + ' ' + (data.error || 'request_failed'));
  }
  console.log(JSON.stringify(data));
  return data;
}

async function main() {
  if (!['dry-run','status','health','build','resume','activate','rollback'].includes(command) ||
      (requested !== undefined && !/^[a-f0-9]{32}$/.test(requested)) ||
      (['activate','rollback'].includes(command) && !requested)) {
    throw new Error('Usage: visual-index.mjs dry-run | health | status [version] | build | resume [version] | activate <version> | rollback <previous>');
  }
  if (origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash ||
      (origin.protocol !== 'https:' && !(local && origin.protocol === 'http:'))) {
    throw new Error('VISUAL_ORIGIN must be an HTTPS origin or local loopback');
  }
  if (!VISUAL_COOKIE) throw new Error('Set VISUAL_COOKIE to the admin session Cookie header');
  if (command === 'activate' || command === 'rollback') {
    while ((await call(command, requested)).warming) await sleep(300);
    return;
  }
  if (command === 'health' || command === 'status' || command === 'dry-run') return call(command, requested);
  let report = command === 'build' ? await call('build') : await call('status', requested);
  if (!report.version || report.version !== report.pending) throw new Error('No matching pending build');
  while (report.state !== 'ready') {
    // Leave headroom for customer traffic under the engine's default RPM.
    const began = Date.now();
    const wasExtracting = report.remaining > 0;
    report = await call('step', report.version);
    if (report.state !== 'ready') await sleep(Math.max(0, (wasExtracting ? 4000 : 1000) - (Date.now() - began)));
  }
  console.log('Ready. Publish with node scripts/visual-index.mjs activate ' + report.version);
}

main().catch(error => {
  console.error(error.message);
  console.error('Inspect status and retry with resume for a pending build. A stale manifest requires build.');
  process.exitCode = 1;
});
