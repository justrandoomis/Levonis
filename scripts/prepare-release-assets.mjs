import { createHash } from 'node:crypto';
import { copyFileSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

// The raw Vite output remains available to the bundle tests. Only dist/release
// is uploaded. Cloudflare sends /api/* to the Worker before serving any file.
const ENTRY = 'index.html';
const MANIFEST = '.vite/manifest.json';
const PRIVATE = 'api/admin/ui/';
const CHUNK = /^assets\/[\w.-]+-[\w-]{8}\.(?:js|css)$/;
const STATIC = /^(?:visual-licenses\.txt|favicon\.ico|sw\.js|icons\/[\w.-]+\.png|winter\/[\w.-]+\.webp|fonts\/(?:[\w-]+\/)?(?:[\w.-]+\.woff2|LICENSE))$/;

function filesIn(dir, prefix = '') {
  const stat = lstatSync(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Expected a real asset directory');
  const files = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const item = lstatSync(path);
    const file = prefix + name;
    if (item.isSymbolicLink()) throw new Error('Asset links are forbidden: ' + file);
    if (item.isDirectory()) files.push(...filesIn(path, file + '/'));
    else if (item.isFile()) files.push(file);
    else throw new Error('Invalid asset: ' + file);
  }
  return files;
}

function closure(manifest, start, blocked = new Set()) {
  const seen = new Set();
  const files = new Set();
  const stack = [...start];
  while (stack.length) {
    const key = stack.pop();
    if (seen.has(key)) continue;
    seen.add(key);
    const chunk = manifest[key];
    if (!chunk?.file) throw new Error('Missing module in Vite manifest: ' + key);
    for (const file of [chunk.file, ...(chunk.css ?? [])]) {
      if (!CHUNK.test(file)) throw new Error('Unexpected generated asset: ' + file);
      files.add(file);
    }
    stack.push(...(chunk.imports ?? []));
    for (const dep of chunk.dynamicImports ?? []) {
      // Only the two lazy transitions behind AdminRoute in App.tsx are gated.
      // Every other route (including merchant and investor) remains public.
      if (key !== ENTRY || !blocked.has(dep)) stack.push(dep);
    }
  }
  return files;
}

function assetPlan(manifest) {
  const entries = Object.keys(manifest).filter(k => manifest[k].isEntry);
  if (entries.length !== 1 || entries[0] !== ENTRY) throw new Error('Unexpected Vite entry points');
  const roots = ['Admin', 'CreativeStudio'].map(name => {
    const matches = (manifest[ENTRY].dynamicImports ?? []).filter(k => manifest[k]?.name === name);
    if (matches.length !== 1) throw new Error('Missing or ambiguous admin entry: ' + name);
    return matches[0];
  });
  const shared = closure(manifest, entries, new Set(roots));
  const restricted = closure(manifest, roots);
  for (const file of shared) restricted.delete(file);
  for (const key of roots) {
    if (!restricted.has(manifest[key].file)) throw new Error('Admin entry imported by a public page');
  }

  const paths = new Map();
  for (const file of restricted) {
    const id = createHash('sha256').update(file).digest('hex').slice(0, 24);
    paths.set(file, PRIVATE + id + (file.endsWith('.css') ? '.css' : '.js'));
  }
  if (new Set(paths.values()).size !== paths.size) throw new Error('Duplicate private asset name');

  // Keep the Worker's public document preloads. Omit internal routes and
  // source metadata from the copy of the manifest served by Static Assets.
  const visible = {};
  for (const [key, chunk] of Object.entries(manifest)) {
    if (!shared.has(chunk.file)) continue;
    const { file, css, imports } = chunk;
    // chunkPreloads resolves a route with no src under its Rollup alias.
    // Keep just the metadata needed for that lookup on visible entries.
    const alias = key.startsWith('_') && !chunk.src && chunk.isDynamicEntry === true
      ? { name: chunk.name, isDynamicEntry: true }
      : {};
    visible[key] = { file, css, imports, ...alias, dynamicImports: chunk.dynamicImports?.filter(k => shared.has(manifest[k].file)) };
  }
  return { shared, paths, visible };
}

function relocate(file, source, paths, entry) {
  if (/\/\/[#@]\s*sourceMappingURL=|\/\*[#@]\s*sourceMappingURL=/.test(source)) {
    throw new Error('Unexpected source map in ' + file);
  }
  const gated = paths.has(file);
  if (gated && file.endsWith('.css') && /(?:url\(\s*["']?\.|@import\s)/i.test(source)) {
    throw new Error('Relative CSS dependency in ' + file);
  }
  // Vite emits "./chunk.js" for ESM and "assets/chunk.js" in the preload
  // table (the preload helper adds the leading slash). Update both forms.
  return source.replace(/(["'])(\.\/|\/?assets\/)([\w.-]+-[\w-]{8}\.(?:js|css))\1/g, (match, quote, prefix, name) => {
    const target = paths.get('assets/' + name);
    if (!target && (!gated || prefix !== './')) return match;
    if (target && !gated && file !== entry) throw new Error('Unexpected admin import in ' + file);
    const absolute = prefix === 'assets/' ? '' : '/';
    return quote + absolute + (target ?? 'assets/' + name) + quote;
  });
}

export function prepareReleaseAssets(dist = 'dist', publicDir = 'public') {
  // No arbitrary publicDir copies, secrets, backup archives, source maps,
  // hidden files or links. New public file types require an explicit decision.
  for (const file of filesIn(publicDir)) {
    if (!STATIC.test(file)) throw new Error('Unexpected public asset: ' + file);
  }
  const files = filesIn(dist);
  const manifest = JSON.parse(readFileSync(join(dist, MANIFEST), 'utf8'));
  const { shared, paths, visible } = assetPlan(manifest);
  const present = new Set(files);
  for (const file of [...shared, ...paths.keys(), ENTRY, 'sw.js', '_headers']) {
    if (!present.has(file)) throw new Error('Missing release asset: ' + file);
  }
  const stage = join(dist, '.staging');
  mkdirSync(stage);
  for (const file of files) {
    // Worker entry points and the imported pixel kernel sit outside the manifest.
    if (!shared.has(file) && !paths.has(file) && !STATIC.test(file) &&
        ![MANIFEST, ENTRY, '_headers'].includes(file) && !/^assets\/(?:(?:sha256|visualPixels)\.worker-[\w-]{8}\.js|visualPixels-[\w-]{8}\.wasm)$/.test(file)) {
      throw new Error('Unexpected release asset: ' + file);
    }
    const input = join(dist, file);
    const target = join(stage, paths.get(file) ?? file);
    mkdirSync(dirname(target), { recursive: true });
    if (file === MANIFEST) writeFileSync(target, JSON.stringify(visible));
    else if (/\.(js|css)$/.test(file)) writeFileSync(target, relocate(file, readFileSync(input, 'utf8'), paths, manifest[ENTRY].file));
    else copyFileSync(input, target);
  }
  renameSync(stage, join(dist, 'release'));
  return paths.size;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log('Admin-only JS and CSS files routed through the Worker:', prepareReleaseAssets());
}
