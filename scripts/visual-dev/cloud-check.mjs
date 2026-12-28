/** No account calls. Exercise workerd service bindings and a real Durable
 * Object. Only the VM/port is substituted with a loopback Uvicorn process. */
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions, Response as LocalResponse } from 'miniflare';
import { randomBytes, createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

const token = randomBytes(32).toString('hex');
const loopback = 'http://127.0.0.1:8198';
const picture = readFileSync('visual-engine/.measurements/sample/08.webp');
const expected = createHash('sha256').update(picture).digest('hex');

async function bundle(contents) {
  const result = await build({
    stdin: {contents, resolveDir:process.cwd(),loader:'ts'},
    alias:{crypto:'node:crypto'},external:['cloudflare:workers','node:*'], bundle:true,format:'esm',platform:'neutral',write:false,target:'es2022',
  });
  return result.outputFiles[0].text;
}

const gateway = await bundle(`
import {Buffer} from 'node:buffer';
import {engine,readiness} from './worker/lib/visual/indexing/engine.ts';
import {visualCatalogSource} from './worker/lib/imageConvert.ts';
export default {async fetch(request, env) {
  const data = new Uint8Array(await request.arrayBuffer());
  const info = await env.IMAGES.info(new Blob([data]).stream());
  const checked = await visualCatalogSource(env, data);
  if (checked !== data) throw Error('Unexpected gallery transform');
  const status = await readiness(env);
  const feature = await engine(env,'/v1/features',data,'image/webp');
  const id = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data)), b => b.toString(16).padStart(2,'0')).join('');
  const payload = JSON.stringify({entries:[{id,data:Buffer.from(feature).toString('base64')}],total:1,final:true,reset:true});
  const decode = bytes => JSON.parse(new TextDecoder().decode(bytes));
  const published = decode(await engine(env,'/v1/index/check',payload));
  const answer = decode(await engine(env,'/v1/search/check',data,'image/webp'));
  return Response.json({width:info.width,height:info.height,processing:status.processing,
    published:published.ready, match:answer.candidates[0]?.id === id, verified:id === env.EXPECTED, status:answer.status});
}};
`);
const cpu = await bundle(`
import {DurableObject} from 'cloudflare:workers';
import {CpuBridge,routeCpu} from './worker/visual-cloud/bridge.ts';
export class LocalMatcher extends DurableObject {
  constructor(ctx,env) {
    super(ctx,env);
    this.bridge = new CpuBridge({
      running:false,
      start(options) {
        if(options.enableInternet !== false || options.env.VISUAL_TOKEN !== env.VISUAL_TOKEN) throw Error('unexpected runtime');
        this.running = true;
      },
      setInactivityTimeout:async()=>{},
      getTcpPort(port) { if (port!==8099) throw Error('unexpected port'); return env.LOOPBACK; },
    }, env.VISUAL_TOKEN, false);
  }
  fetch(request){ return this.bridge.fetch(request); }
}
export default {fetch:routeCpu};
`);

const py = resolve('visual-engine/.venv',process.platform==='win32'?'Scripts/python.exe':'bin/python');
const native=spawn(py,['service.py'],{
  cwd:resolve('visual-engine'), windowsHide:true,
  env:{...process.env,VISUAL_PORT:'8198',VISUAL_TOKEN:token,VISUAL_HOST:'127.0.0.1'},
  stdio:['ignore','ignore','inherit'],
});
let mf;
try {
  for(let i=0;i<100;i++){
    if(native.exitCode !== null) throw Error('Loopback engine failed');
    const r=await fetch(loopback+'/ready',{headers:{Authorization:'Bearer '+token},redirect:'error'}).catch(()=>null);
    await r?.body?.cancel();
    if(r?.ok)break;
    if(i===99)throw Error('Engine did not start');
    await wait(250);
  }
  const calls=[];
  const common={modules:true,compatibilityDate:'2026-08-01',compatibilityFlags:['nodejs_compat']};
  mf=new Miniflare(convertV4MiniflareOptions({host:'127.0.0.1',workers:[
    {...common,name:'shop',script:gateway,bindings:{VISUAL_ENABLED:'1',VISUAL_TOKEN:token,EXPECTED:expected},images:{binding:'IMAGES'},
      r2Buckets:['R2_PRIVATE'],serviceBindings:{VISUAL_CPU:'levonis-visual-cpu'}},
    {...common,name:'levonis-visual-cpu',script:cpu,bindings:{VISUAL_TOKEN:token},durableObjects:{MATCHERS:'LocalMatcher'},
      serviceBindings:{LOOPBACK:async req=>{
        const url=new URL(req.url);
        assert.equal(url.hostname,'container');
        assert.ok(['/ready','/v1/features','/v1/index/check','/v1/search/check'].includes(url.pathname));
        assert.equal(req.headers.get('authorization'),'Bearer '+token);
        assert.equal(req.headers.has('cookie'),false);
        assert.equal(req.headers.has('X-Customer'),false);
        calls.push(url.pathname);
        const res=await fetch(loopback+url.pathname,{headers:{Authorization:'Bearer '+token,'Content-Type':req.headers.get('content-type')||'application/json'},
          method:req.method,redirect:'error',body:req.method==='POST'?await req.arrayBuffer():undefined});
        return new LocalResponse(await res.arrayBuffer(),{status:res.status,headers:{'Content-Type':res.headers.get('content-type')}});
      }}},
  ]}));
  const response = await mf.dispatchFetch('http://shop/check',{method:'POST',body:picture,headers:{Cookie:'private','X-Customer':'test'}});
  if(!response.ok) throw Error((await response.text()).slice(0,400));
  const result=await response.json();
  assert.equal(result.processing,'cv2');
  assert.ok(result.width>16&&result.height>16);
  assert.ok(result.match && result.published);
  assert.equal(result.status,'match');
  assert.equal(result.verified,true);
  assert.deepEqual(calls,['/ready','/ready','/v1/features','/v1/index/check','/v1/search/check']);
  console.log('workerd local service binding, DO, Images, native HTTP',result,calls);
} finally {
  native.kill();
  await mf?.dispose();
}
