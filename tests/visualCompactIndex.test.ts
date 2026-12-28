import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PhotonImage } from '@cf-wasm/photon';
import { freshDb } from './fixtures/app';
import { SqliteD1 } from './fixtures/d1';
import type { Env } from '../worker/lib/types';
import { compactTick, compactSearch } from '../worker/lib/visual/compactIndex';
import { runIndexTick } from '../worker/lib/visual/indexing/jobs';

test('local Worker searches shared gallery pixels without inference, never persists a query and revalidates each reference', async t => {
  const raw=freshDb();
  t.after(()=>raw.close());
  raw.exec("INSERT INTO products(id,slug,name) VALUES ('p','slug-p','A'),('q','slug-q','B')");
  const key='products/import/gallery/'+'a'.repeat(64)+'.webp';
  for (const id of ['p','q']) raw.prepare('INSERT INTO product_images(id,product_id,url,r2_key) VALUES(?,?,?,?)')
    .run('cover-'+id,id,'/files/'+key,key);
  const pixels=new Uint8Array(64*64*4);
  for (let i=0;i<4096;i++) pixels.set([Math.floor(i/64)*4,(i%64)*4,i%64>30?50:225,255],i*4);
  const image=new PhotonImage(pixels,64,64);
  const webp=image.get_bytes_webp();
  const jpeg=image.get_bytes_jpeg(80);
  image.free();
  let stored='', reads=0, writes=0;
  const env={
    VISUAL_ENABLED:'1',VISUAL_COMPACT:'1',DB:new SqliteD1(raw),
    R2_PRIVATE:{
      get:async()=>stored ? {size:stored.length,json:async()=>JSON.parse(stored),etag:'cached'}:null,
      put:async (path:string,body:string,opts:{onlyIf:object})=>{
        assert.equal(path,'visual/compact-v1/gal.json');
        assert.deepEqual(opts.onlyIf,stored ? {etagMatches:'cached'} : {etagDoesNotMatch:'*'});
        stored=body;
        writes++;
      },
    },
    R2_PUBLIC:{get:async (path:string)=>{
      assert.equal(path,key);
      reads++;
      return {size:webp.length,arrayBuffer:async()=>webp.buffer};
    }},
  } as unknown as Env;
  await runIndexTick(env);
  assert.equal(writes,1);
  assert.equal(reads,1);
  const find=()=>compactSearch(env,jpeg,'image/jpeg',new AbortController().signal);
  assert.deepEqual(await find(),{status:'similar',hits:[{product_id:'p'},{product_id:'q'}]});
  raw.exec("UPDATE product_images SET quarantined=1,source_url='https://example.org/img.webp',url='',r2_key='' WHERE product_id='q'");
  assert.deepEqual((await find()).hits,[{product_id:'p'}]);
  raw.exec("UPDATE products SET status='draft' WHERE id='p'");
  assert.deepEqual((await find()).hits,[]);
  raw.exec("UPDATE products SET status='active' WHERE id='p'");
  await compactTick(env,Date.now()+25*3600_000);
  assert.equal(reads,1);
  assert.equal(writes,2);
  raw.exec("DELETE FROM product_images");
  assert.deepEqual((await find()).hits,[]);
  await assert.rejects(compactSearch(env,webp,'image/jpeg',new AbortController().signal),/invalid_image/);
  await assert.rejects(compactSearch(env,webp,'image/webp',AbortSignal.abort()),/aborted/);
  assert.equal(writes,2);
});
