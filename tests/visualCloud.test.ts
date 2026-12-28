import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CpuBridge, routeCpu, type CpuEnv } from '../worker/visual-cloud/bridge';
import { loadChunk, readiness, engine, type Manifest } from '../worker/lib/visual/indexing/engine';
import { visualCatalogSource } from '../worker/lib/imageConvert';
import type { Env } from '../worker/lib/types';

const token = 'dev-only-'.repeat(5);
const mime = 'image/webp';
const path = '/v1/search/active';
const base = 'https://visual-cpu.invalid';
function request(target = path, key = token) {
  return new Request(base + target, {
    method:'POST', body:new Uint8Array([1,2,3]),
    headers: { authorization:'Bearer '+key, 'Content-Type':mime, Cookie:'drop-me', 'X-Forwarded-For':'private' },
  });
}
function setup() {
  const calls: string[] = [];
  const timeouts: number[] = [];
  let bootCount = 0;
  const runtime = {
    running: false,
    start(options: ContainerStartupOptions) {
      assert.equal(options.enableInternet, false);
      assert.equal(options.env?.VISUAL_TOKEN, token);
      assert.equal(options.env?.VISUAL_PORT, '8099');
      this.running = true;
      bootCount++;
    },
    async setInactivityTimeout(ms: number | bigint) { timeouts.push(Number(ms)); },
    getTcpPort(port: number) {
      assert.equal(port, 8099);
      return {async fetch(url: string, init: RequestInit) {
        assert.equal(init.redirect,'manual');
        const headers = new Headers(init.headers);
        assert.equal(headers.get('authorization'),'Bearer '+token);
        assert.equal(headers.has('Cookie'),false);
        assert.equal(headers.has('X-Forwarded-For'),false);
        calls.push(url);
        if (url === 'http://container/ready') return Response.json({
          ready:true, processing:'cv2', settings:{size:480}, compatible:[{processing:'cv1',settings:{size:480}}],
          versions:[],
        });
        if (url.endsWith('/redirect')) return Response.redirect('https://other.invalid/',307);
        assert.equal(url,'http://container'+path);
        assert.deepEqual(new Uint8Array(await new Response(init.body).arrayBuffer()),new Uint8Array([1,2,3]));
        return Response.json({status:'none',candidates:[]});
      }} as unknown as Fetcher;
    },
  };
  const bridge = new CpuBridge(runtime, token, false);
  const cpu = {
    VISUAL_TOKEN: token, MATCHERS: {getByName(name: string) {
      assert.equal(name,'levonis-catalogue');
      return bridge;
    }},
  } as unknown as CpuEnv;
  const env = {
    VISUAL_ENABLED:'1', VISUAL_TOKEN:token, R2_PRIVATE:{},
    VISUAL_URL:'http://must-never-be-used.invalid', VISUAL_CPU:{fetch:(req:Request)=>routeCpu(req,cpu)},
  } as unknown as Env;
  return {cpu, env, runtime, calls, timeouts, starts:()=>bootCount};
}

test('private service binding enforces auth, body, paths and size before starting a VM',async()=>{
  const {cpu, starts} = setup();
  const tooBig = request();
  tooBig.headers.set('content-length','2097153');
  const encoded = request();
  encoded.headers.set('content-encoding','gzip');
  for (const req of [request(path,'invalid'), request('/unknown'), request(path+'?href=x'), request('/ready'),
    request('/v1/index/a'), new Request('https://elsewhere.invalid/ready'), tooBig, encoded]) {
    const res = await routeCpu(req, cpu);
    assert.equal(res.status,404);
    assert.equal(res.headers.get('cache-control'),'no-store');
  }
  assert.equal(starts(),0);
});

test('one private CPU cold start for concurrent searches, no customer headers, no redirection or public fallback', async()=>{
  const {env,cpu,runtime,starts,calls,timeouts} = setup();
  const responses = await Promise.all([routeCpu(request(),cpu),routeCpu(request(),cpu)]);
  for (const r of responses) {
    assert.equal(r.status,200);
    assert.equal(r.headers.get('cache-control'),'no-store');
  }
  assert.equal(starts(),1);
  assert.equal(calls.length,3);
  assert.deepEqual(timeouts,[300000]);
  const ready = await readiness(env);
  assert.equal(ready.compatibleNamespaces.length,1);
  assert.notEqual(ready.compatibleNamespaces[0],ready.namespace);
  runtime.running = false;
  await engine(env,path,new Uint8Array([1,2,3]),mime);
  assert.equal(starts(),2);
  const before = calls.length;
  await assert.rejects(engine(env,'/v1/search/redirect',new Uint8Array([1]),mime),/engine_unavailable/);
  assert.equal(calls.length,before+1);
  await assert.rejects(engine(env,'/v1/search/../other'),/invalid_engine_path/);
  await assert.rejects(engine({...env,VISUAL_TOKEN:'bad'},path,new Uint8Array([1]),mime),/engine_unavailable/);
  await assert.rejects(engine({...env,VISUAL_ENABLED:'0'},path),/index_not_ready/);
});

test('R2 hydration shares four bounded lanes while preserving sorted rows, reuse, progress and the wire budget',async()=>{
  const results = Array.from({length:31},(_,i)=>({digest:i.toString(16).padStart(64,'0'),reuse:Number(i%6===0)}));
  let active=0,peak=0,reads=0,sends=0;
  const env = {
    VISUAL_ENABLED:'1', VISUAL_TOKEN:token,
    DB:{prepare:()=>({bind:()=>({all:async()=>({results})})})},
    R2_PRIVATE:{async get(key:string) {
      reads++;
      peak=Math.max(peak,++active);
      const id = Number.parseInt(key.slice(-6,-4),16);
      await new Promise(resolve=>setTimeout(resolve, id%3));
      active--;
      return {size:1, arrayBuffer:async()=>new Uint8Array([id]).buffer};
    }},
    VISUAL_CPU:{async fetch(req: Request) {
      sends++;
      const data = await req.json() as { entries: {id: string; data?: string}[] };
      assert.equal(data.entries.length,29);
      for(const [i,entry] of data.entries.entries()){
        assert.equal(entry.id,results[i].digest);
        assert.equal(entry.data,i%6===0?undefined:btoa(String.fromCharCode(i)));
      }
      return Response.json({version:'next',ready:false,count:29});
    }},
  } as unknown as Env;
  const manifest = {version:'next',after_digest:'',total:31,loaded:0,namespace:'ns'} as Manifest;
  assert.deepEqual(await loadChunk(env,manifest,'base'),{after:results[28].digest,final:false,loaded:29});
  assert.equal(peak,4);
  assert.equal(reads,24);
  env.R2_PRIVATE = {get:async()=>({size:131251})} as unknown as R2Bucket;
  await assert.rejects(loadChunk(env,manifest,'base'),/features_missing/);
  assert.equal(sends,1);
});

test('public gallery checks keep good original bytes, reject unsafe dimensions and only transform after opt-in',async()=>{
  let width=800, transforms=0;
  const normal = new Uint8Array(32);
  const output = new Uint8Array(32);
  output.set(new TextEncoder().encode('RIFF0000WEBPVP8X'));
  output[24]=output[27]=255;
  const IMAGES = {
    async info(){return {format:'webp',width,height:width};},
    input(){ transforms++; return {transform(options: unknown){
      assert.deepEqual(options,{fit:'scale-down',width:2048,height:2048});
      return {output:async()=>({response:()=>new Response(output)})};
    }}; },
  } as unknown as ImagesBinding;
  assert.equal(await visualCatalogSource({},normal),normal);
  assert.equal(await visualCatalogSource({IMAGES},normal),normal);
  width=5000;
  assert.equal(await visualCatalogSource({IMAGES},normal),'oversize');
  assert.equal(transforms,0);
  assert.deepEqual(await visualCatalogSource({IMAGES,VISUAL_LARGE_IMAGES:'1'},normal),output);
  width=12000;
  assert.equal(await visualCatalogSource({IMAGES,VISUAL_LARGE_IMAGES:'1'},normal),'unsafe');
  assert.equal(transforms,1);
  const broken = {info:async()=>{throw new Error('offline');}} as unknown as ImagesBinding;
  assert.equal(await visualCatalogSource({IMAGES:broken},normal),normal);
});

test('dedicated Cloudflare worker is private, single-instance, isolated from storefront resources and uses the owned Dockerfile',()=>{
  const config=JSON.parse(readFileSync('worker/visual-cloud/wrangler.jsonc','utf8'));
  for (const field of ['routes','route','custom_domains']) assert.equal(field in config,false);
  assert.equal(config.workers_dev || config.preview_urls || config.observability.enabled,false);
  assert.equal(config.containers.length,1);
  assert.equal(config.containers[0].max_instances,1);
  assert.equal(config.containers[0].class_name,config.durable_objects.bindings[0].class_name);
  assert.equal(config.containers[0].image,'../../visual-engine/Dockerfile');
  for(const name of ['ai','vectorize','d1_databases','r2_buckets','services']) assert.equal(name in config,false);
  assert.equal('VISUAL_TOKEN' in config.vars,false);
});
