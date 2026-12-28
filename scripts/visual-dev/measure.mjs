// Read-only tests against the disposable local fixture. Keep the normal production limits.
import {readFileSync} from 'node:fs';
import {setTimeout as wait} from 'node:timers/promises';
import assert from 'node:assert/strict';
const port=Number(process.env.VISUAL_LOCAL_PORT ?? 8787);
if(!Number.isInteger(port)||port < 1024||port>65533) throw Error('Invalid preview port');
const root='http://127.0.0.1:'+port;
const image=readFileSync('visual-engine/.measurements/sample/08.webp');
const payloads={
  barcode: {code:'036000291452',format:'UPC_A'},
  colour: {hex:'#FF0000',filters:{available:true}},
  product: image,
  assistant: {text:'', locale:'ar', photo:'data:image/webp;base64,'+image.toString('base64')},
};
const results={};
for(const key of Object.keys(payloads)) {
  const api=key==='assistant'?'/api/support/assistant':'/api/search/visual/'+key;
  const times=[];
  let retried=false;
  const n=key==='assistant'?1:key==='product'?5:12;
  for(let i=0;i<n;i++) {
    const t=performance.now();
    const response=await fetch(root+api,{method:'POST',redirect:'error',headers:{
      'Content-Type':key==='product'?'image/webp':'application/json',Origin:root,
    },body:key==='product'?image:JSON.stringify(payloads[key]),signal:AbortSignal.timeout(30000)});
    const answer=await response.json();
    if (response.status===429 || answer.code==='RATE_LIMIT') {
      if (i>0) break;
      if (retried) throw new Error('Local fixture rate limit');
      retried=true;
      await wait(61000);
      i--; continue;
    }
    assert.equal(response.status,200, key+' '+answer.code);
    assert.match(response.headers.get('cache-control')||'',/no-store/);
    if (key==='assistant') {
      assert.equal(answer.reply?.cards?.[0]?.link?.to,'/product/local-a1');
      assert.equal(answer.reply?.intent,'product_search');
    } else {
      const first=answer.items[0];
      assert.equal(first.product.id,key==='product'?'local-a1':'local-pla');
      if(key!=='product') assert.equal(first.selection.color_id,'local-red');
      assert.ok(first.product.display_price_iqd>0);
      assert.ok(first.available);
    }
    times.push(+(performance.now()-t).toFixed(1));
  }
  const warm=times.slice(1).sort((a,b)=>a-b);
  const pct=p=>warm[Math.ceil(warm.length*p)-1];
  results[key]={first:times[0],warm:warm.length,p50:pct(.5),p95:pct(.95)};
  console.log(key,results[key]);
}
