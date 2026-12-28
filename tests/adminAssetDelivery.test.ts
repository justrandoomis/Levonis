import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { prepareReleaseAssets } from '../scripts/prepare-release-assets.mjs';
import { serveAdminAsset } from '../worker/lib/adminAssets';
import { requireAdmin } from '../worker/lib/http';
import { chunkPreloads, type ViteManifest } from '../worker/lib/socialPreview';
import { stubApp, OWNER, MERCHANT_HOST, type StubUser } from './fixtures/app';

const prefix = '/api/admin/ui/';
const entry = 'assets/index-00000001.js';
const admin = 'assets/Admin-00000002.js';
const studio = 'assets/CreativeStudio-00000003.js';
const shared = 'assets/Shared-00000004.js';
const help = 'assets/Help-00000005.js';
const nested = 'assets/Details-00000006.js';
const sheet = 'assets/Details-00000007.css';

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'levonis-assets-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dist = join(dir, 'dist');
  const publicDir = join(dir, 'public');
  mkdirSync(publicDir);
  const put = (name: string, value: string) => {
    const file = join(dist, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, value);
  };
  put('sw.js', '// test');
  put('_headers', '/*');
  put('index.html', '<!doctype html>');
  put('.vite/manifest.json', JSON.stringify({
    'index.html': { file: entry, isEntry: true, dynamicImports: ['_Admin-00000002.js', 'studio', '_Help-00000005.js'] },
    '_Admin-00000002.js': { file: admin, name: 'Admin', isDynamicEntry: true, imports: ['shared'], dynamicImports: ['details'], css: [sheet] },
    studio: { file: studio, name: 'CreativeStudio', imports: ['shared'] },
    '_Help-00000005.js': { file: help, name: 'Help', isDynamicEntry: true, dynamicImports: ['shared'] },
    shared: { file: shared },
    details: { file: nested, imports: ['_Admin-00000002.js', 'shared'] },
  }));
  put(entry, 'const deps=["assets/Admin-00000002.js","assets/Details-00000007.css"];import("./Admin-00000002.js");import("./CreativeStudio-00000003.js")');
  put(admin, 'import "./Shared-00000004.js";import("./Details-00000006.js");const adminPanel=true');
  put(studio, 'import "./Shared-00000004.js"');
  put(help, 'import("./Shared-00000004.js")');
  put(nested, 'import "./Admin-00000002.js"; const detailPanel=true');
  put(sheet, '.panel{}');
  put(shared, 'const shared=true');
  return { dist, publicDir, put, release: join(dist, 'release'), run: () => prepareReleaseAssets(dist, publicDir) };
}

test('only the hashed visual kernel and its dedicated worker bypass the Vite manifest', t => {
  const { put, run, release } = fixture(t);
  for (const name of ['assets/visualPixels-abcDEF12.wasm','assets/visualPixels.worker-abcDEF12.js']) put(name, 'safe');
  run();
  assert.ok(existsSync(join(release,'assets/visualPixels-abcDEF12.wasm')));
  const other = fixture(t);
  other.put('assets/arbitrary-abcDEF12.wasm','must be rejected');
  assert.throws(other.run,/Unexpected release asset/);
});

test('the upload tree gates only admin modules and styles, including nested cycles and Vite preload entries', t => {
  const { run, release } = fixture(t);
  assert.equal(run(), 4);
  const contents = (key: string) => readFileSync(join(release, key), 'utf8');
  const assets = readdirSync(join(release, 'assets'));
  assert.deepEqual(assets.sort(), [entry, shared, help].map(x => x.slice(7)).sort());
  assert.equal(contents(help), 'import("./Shared-00000004.js")');
  assert.doesNotMatch(contents('.vite/manifest.json'), /Admin|CreativeStudio|Details/);
  assert.match(contents('.vite/manifest.json'), /Shared-00000004/);
  assert.match(contents(entry), /"api\/admin\/ui\/[a-f0-9]{24}\.css"/);
  assert.doesNotMatch(contents(entry), /Admin-|CreativeStudio-|Details-/);
  const gated = readdirSync(join(release, prefix));
  assert.equal(gated.length, 4);
  for (const file of gated) assert.match(file, /^[a-f0-9]{24}\.(js|css)$/);
  const code = gated.map(name => contents(prefix + name)).join('\n');
  assert.match(code, /import "\/assets\/Shared-00000004.js"/);
  assert.match(code, /adminPanel=true/);
  assert.match(code, /detailPanel=true/);
  for (const ref of (contents(entry) + code).matchAll(/api\/admin\/ui\/([a-f0-9]{24}\.(?:js|css))/g)) {
    assert.ok(gated.includes(ref[1]));
  }
});

test('the release preserves aliased public route preloads without exposing the admin alias', t => {
  const { dist, release, run } = fixture(t);
  run();
  const manifest = (dir: string): ViteManifest => JSON.parse(readFileSync(join(dir, '.vite/manifest.json'), 'utf8'));
  const before = manifest(dist);
  const after = manifest(release);
  const route = 'src/pages/Help.tsx';
  assert.deepEqual(chunkPreloads(before, route).scripts, ['/' + help]);
  assert.deepEqual(chunkPreloads(after, route), chunkPreloads(before, route));
  assert.deepEqual(chunkPreloads(before, 'src/pages/Admin.tsx').scripts, ['/' + admin, '/' + shared]);
  assert.deepEqual(chunkPreloads(after, 'src/pages/Admin.tsx'), { scripts: [], styles: [] });
});

test('the release rejects unplanned files, source maps and untracked public assets', t => {
  for (const file of ['.env', 'assets/source.js.map', 'assets/unlisted-00000001.js', 'dump.sql']) {
    const { put, run, release } = fixture(t);
    put(file, 'fixture');
    assert.throws(run, /Unexpected release asset/);
    assert.equal(existsSync(release), false);
  }
  const { publicDir, run } = fixture(t);
  writeFileSync(join(publicDir, 'private.json'), '{}');
  assert.throws(run, /Unexpected public asset/);
});

test('only an authenticated administrator on the platform can load a module, without cache or SPA fallback', async () => {
  const path = prefix + 'abcd'.repeat(6);
  let calls = 0;
  let html = false;
  const ASSETS = {
    fetch: async (req: Request) => {
      calls++;
      const url = new URL(req.url);
      assert.equal(url.search, '');
      assert.equal(req.headers.has('Cookie'), false);
      return new Response(html ? '<html>' : 'fixture', { headers: {
        'Content-Type': html ? 'text/html' : url.pathname.endsWith('.css') ? 'text/css' : 'application/javascript',
        'Cache-Control': 'public, immutable',
        'CDN-Cache-Control': 'public',
      } });
    },
  };
  const request = (user: StubUser | null, host?: string, suffix = '.js') =>
    stubApp({}, user, a => a.get('/api/admin/ui/:file', requireAdmin, serveAdminAsset), { host, env: { ASSETS } })
      .request(path + suffix + '?ignore=1', { headers: { Cookie: 'test=fixture' } });
  assert.equal((await request(null)).status, 401);
  assert.equal((await request({ ...OWNER, role: 'customer' })).status, 403);
  assert.equal((await request(OWNER, MERCHANT_HOST)).status, 404);
  assert.equal((await request(OWNER, undefined, '.map')).status, 404);
  assert.equal(calls, 0);
  for (const suffix of ['.js', '.css']) {
    const response = await request(OWNER, undefined, suffix);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), 'fixture');
    assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
    assert.equal(response.headers.get('CDN-Cache-Control'), null);
    assert.equal(response.headers.get('Cross-Origin-Resource-Policy'), 'same-origin');
  }
  html = true;
  assert.equal((await request(OWNER)).status, 404);
});
