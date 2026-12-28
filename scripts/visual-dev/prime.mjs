// Optional release seed. Only immutable, digest-verified store catalogue covers.
// No product copy, customer uploads, session headers, prices or stock are read into the index.
import {readFileSync,writeFileSync,existsSync,appendFileSync,mkdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {fingerprint} from '../../worker/lib/visual/compactMatch.ts';
import {decodeCrop} from '../../worker/lib/visual/compactDecode.ts';
const host = 'https://levonis-iq.com';
const sleep = ms=>new Promise(resolve=>setTimeout(resolve,ms));
const get = async path => {
  const r = await fetch(host+path,{signal:AbortSignal.timeout(20000),redirect:'error'});
  if (!r.ok) throw Error('catalogue HTTP '+r.status);
  return r;
};
async function list(){
  const rows=[];
  for(let offset=0;offset<5000;offset+=50){
    const {products}=await (await get('/api/products?limit=50&offset='+offset)).json();
    rows.push(...products);
    if(products.length<50) return rows;
    await sleep(500);
  }
  throw Error('catalogue limit');
}
const products = process.argv[2] ? JSON.parse(readFileSync(process.argv[2],'utf8')) : await list();
const todo = new Map();
for(const {id,media=[]} of products) for (const image of media.slice(0,1)){
  if(!/^\/files\/products\/(?:[a-zA-Z0-9_-]+\/)+[0-9a-f]{64}\.webp$/.test(image.url) || !id || !image.id)continue;
  if(!todo.has(image.url))todo.set(image.url,[]);
  todo.get(image.url).push([id,'gallery',image.id]);
}
mkdirSync('scratchpad',{recursive:true});
const cache='scratchpad/compact-v1.ndjson';
const signatures=new Map(existsSync(cache)?readFileSync(cache,'utf8').trim().split('\n').filter(Boolean).map(line=>JSON.parse(line)):[]);
let count=0,failed=0;
const queue=[...todo.keys()].filter(url=>!signatures.has(url));
async function next(){
  while(queue.length){
    const url=queue.shift();
    try{
      const r=await get(url);
      if(Number(r.headers.get('content-length'))>8388608)throw Error('size');
      const bytes=new Uint8Array(await r.arrayBuffer());
      if(!url.endsWith('/'+createHash('sha256').update(bytes).digest('hex')+'.webp')) throw Error('digest');
      const fp=fingerprint(await decodeCrop(bytes,'image/webp'));
      if(fp){
        signatures.set(url,fp);
        appendFileSync(cache,JSON.stringify([url,fp])+'\n');
      }
    } catch(e) {
      if(++failed<=3)console.warn(e.message);
      if(failed>=12 && !signatures.size)throw Error('cannot read catalogue');
      if(e.message==='catalogue HTTP 429')await sleep(30000);
    }
    if(++count%50===0) console.log(count,signatures.size,failed);
    await sleep(240);
  }
}
await Promise.all([next(),next(),next()]);
const data=[...todo].filter(([url])=>signatures.has(url)).map(([url,refs])=>[url.slice(7),signatures.get(url),refs]);
console.log({images:todo.size,ready:data.length,failed});
if(!todo.size || data.length<todo.size*0.8) throw Error('Insufficient coverage, retaining previous seed');
writeFileSync('worker/lib/visual/compactSeed.json',JSON.stringify(data)+'\n');
