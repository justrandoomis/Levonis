// Verify the deployed decoder in workerd with disposable D1 and R2.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { strict as assert } from 'node:assert';
import { config, localPort, persist, sample, usingLocalStore } from './local-db.mjs';
import { compactTick } from '../../worker/lib/visual/compactIndex.ts';

process.env.WRANGLER_SEND_METRICS='false';
process.env.CLOUDFLARE_CF_FETCH_ENABLED='false';
const vars={VISUAL_ENABLED:'1',VISUAL_COMPACT:'1'};
mkdirSync(persist,{recursive:true});
await usingLocalStore(async env=>{
  await compactTick({...env,...vars});
});
const runtime=resolve(persist,'wrangler-compact.json');
writeFileSync(runtime,JSON.stringify({
  ...JSON.parse(readFileSync(config,'utf8')),main:'../../worker/index.ts',
  rules:[{type:'Text',globs:['**/data/bambu-import/*.json'],fallthrough:true}],
}));
const {unstable_dev}=await import('wrangler');
const server=await unstable_dev('worker/index.ts',{
  config:runtime,vars,envFiles:[],ip:'127.0.0.1',port:localPort,
  persist:true,persistTo:persist,local:true,logLevel:'warn',
  experimental:{disableExperimentalWarning:true,forceLocal:true,watch:false,disableDevRegistry:true},
});
try{
  const origin='http://127.0.0.1:'+server.port;
  for(const [mode,payload,expected] of [
    ['product',sample(8).body,'local-a1'],
    ['barcode',{code:'036000291452',format:'UPC_A'},'local-pla'],
    ['colour',{hex:'#FF0000'},'local-pla'],
  ]){
    const image=mode==='product';
    const r=await fetch(origin+'/api/search/visual/'+mode,{
      method:'POST',headers:{'Content-Type':image?'image/webp':'application/json',Origin:origin},
      body:image?payload:JSON.stringify(payload),redirect:'error',signal:AbortSignal.timeout(90000),
    });
    const result=await r.json();
    const product=result.items?.[0]?.product;
    console.log(mode,r.status,result.status??result.code,product?.id);
    assert.equal(r.status,200);
    assert.match(r.headers.get('cache-control'),/no-store/);
    assert.equal(product?.id,expected);
  }
} finally {
  await server.stop();
}
