// Run from repository root. Only disposable loopback resources, with no
// changes to the production entrypoint or privileged bootstrap HTTP routes.
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { config, persist, sample, usingLocalStore, localPort } from './local-db.mjs';
import { buildIndex, inspect } from '../../worker/lib/visual/indexing/jobs.ts';
import { paletteSql } from '../../worker/lib/visual/colour.ts';
import { readPalette } from '../../worker/lib/visual/choices.ts';
import { indexSearch } from '../../worker/lib/visual/indexing/search.ts';

process.env.WRANGLER_SEND_METRICS = 'false';
process.env.CLOUDFLARE_CF_FETCH_ENABLED = 'false';
process.env.WRANGLER_LOG_PATH = resolve(persist, 'logs');
mkdirSync(persist, {recursive:true});

const engineRoot = resolve('visual-engine');
const python = resolve(engineRoot,'.venv',process.platform==='win32' ? 'Scripts/python.exe' : 'bin/python');
const cpuPort = localPort === 8787 ? 8101 : localPort + 1;
const vars = {
  VISUAL_ENABLED: '1', VISUAL_URL: 'http://127.0.0.1:' + cpuPort, VISUAL_TOKEN: randomBytes(32).toString('hex'),
};
const api = process.argv.includes('--api');
const smoke = process.argv.includes('--smoke');
const onlyIndex = process.argv.includes('--index-only');
const site = ['dist/release','dist'].find(d => existsSync(d+'/index.html'));
if (!existsSync(python)) throw new Error('Set up visual-engine/.venv first');
if (!site && !api && !onlyIndex) throw new Error('Build the frontend or use --api for a backend-only test');
const cpu = spawn(python,['service.py'], {
  cwd:engineRoot, windowsHide:true, stdio:['ignore','inherit','inherit'],
  env:{...process.env, VISUAL_TOKEN:vars.VISUAL_TOKEN, VISUAL_PORT:String(cpuPort), VISUAL_HOST:'127.0.0.1'},
});
let server;
let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  cpu.kill();
  await server?.stop();
}
process.once('SIGINT',stop);
process.once('SIGTERM',stop);
process.once('exit',() => cpu.kill());

async function ready() {
  for (let i=0; i<100; i++) {
    if (cpu.exitCode !== null) throw new Error('CPU startup failed. Ensure the preview CPU port is available');
    const response = await fetch(vars.VISUAL_URL+'/ready', {
      headers:{Authorization:'Bearer '+vars.VISUAL_TOKEN}, redirect:'error', signal:AbortSignal.timeout(1000),
    }).catch(() => null);
    if (response?.ok) return;
    await delay(250);
  }
  throw new Error('CPU service did not become ready');
}

async function probe(origin, mode, payload, expected) {
  const photo = mode==='product';
  const response = await fetch(origin+'/api/search/visual/'+mode, {
    method:'POST',headers:{'Content-Type':photo?'image/webp':'application/json',Origin:origin},
    body:photo?payload:JSON.stringify(payload), redirect:'error',signal:AbortSignal.timeout(90000),
  });
  const answer = await response.json().catch(()=>({}));
  const product = answer.items?.[0]?.product;
  console.log(mode, response.status, answer.status, product?.id, product?.price_iqd);
  if (!response.ok || product?.id!==expected || !response.headers.get('cache-control')?.includes('no-store')) {
    throw new Error('Unexpected '+mode+' response '+response.status+' '+(answer.code||''));
  }
}

try {
  await ready();
  await usingLocalStore(async bindings => {
    const env = {...bindings,...vars};
    // The real D1 SQL limits differ from Node SQLite. Validate the same
    // listing predicate and all palette sources before opening the preview.
    const palette = await readPalette(env.DB, paletteSql);
    if (![...palette.values()].some(row => row.id==='local-red' && row.hex==='#FF0000')) {
      throw new Error('Local filament palette is incomplete');
    }
    console.log('Local colour selections', palette.size);
    const version = await buildIndex(env);
    const report = await inspect(env.DB, version);
    const query = await indexSearch(env, new Uint8Array(sample(8).body), 'image/webp');
    if (query.hits[0]?.product_id!=='local-a1') throw new Error('Local A1 retrieval failed');
    console.log('Local visual index', JSON.stringify(report));
  });
  if (!onlyIndex) {
    // Generate an offline-only configuration. Secrets are passed in memory.
    const base = JSON.parse(readFileSync(config,'utf8'));
    const runtime = resolve(persist,'wrangler.json');
    if (site && !api) {
      // Wrangler watches its asset root. Isolate the running server from
      // Vite builds and the release packer's temporary directories.
      cpSync(site,resolve(persist,'assets'),{ recursive:true,
        filter: path => !/[\\/](\.staging|\.vite|release)$/.test(path) || path === site });
    }
    writeFileSync(runtime,JSON.stringify({
      ...base, main:'../../worker/index.ts',
      rules:[{type:'Text',globs:['**/data/bambu-import/*.json'],fallthrough:true}],
      ...(!api && site && {assets:{directory:'./assets',binding:'ASSETS',
        not_found_handling:'single-page-application',run_worker_first:['/api/*','/files/*','/product/*']}}),
    }));
    const { unstable_dev } = await import('wrangler');
    server = await unstable_dev('worker/index.ts',{
      config:runtime, vars, envFiles:[], ip:'127.0.0.1', port:localPort,
      persist:true,persistTo:persist,local:true,logLevel:'warn',
      experimental:{disableExperimentalWarning:true,forceLocal:true,watch:false,disableDevRegistry:true},
    });
    const origin = 'http://127.0.0.1:'+server.port;
    console.log('LEVONIS visual search', origin);
    if (smoke) {
      await probe(origin,'product',sample(8).body,'local-a1');
      await probe(origin,'barcode',{code:'036000291452', format:'UPC_A'},'local-pla');
      await probe(origin,'colour',{hex:'#FF0000'},'local-pla');
    } else {
      await server.waitUntilExit();
    }
  }
} finally {
  await stop();
}
