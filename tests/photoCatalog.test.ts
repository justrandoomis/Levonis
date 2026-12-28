import { test } from 'node:test';
import assert from 'node:assert/strict';
import Color from 'colorjs.io';
import { asD1, json, post, stubApp } from './fixtures/app';
import { writeV2 } from './fixtures/pricingV2';
import { seedCatalogue } from './lib/bundles';
import { imageDayUsed, searchImageRoutes } from '../worker/routes/searchImage';
import { difference, paletteSql } from '../worker/lib/visual/colour';
import { visualMissing } from '../worker/lib/visual/choices';
import type { Env } from '../worker/lib/types';

const prefix='/api/search/visual/';
function shop(enabled=true) {
  const raw=seedCatalogue();
  raw.exec(`
    INSERT INTO brands(id,slug,name_en,name_ar) VALUES ('bm_test','test-brand','Bambu Lab','بامبو');
    UPDATE products SET brand_id='bm_test',name='Bambu Lab PLA Matte Spool',template_family='materials',inventory_mode='VARIANT_COMBINATION' WHERE id='p_pla';
    INSERT INTO product_colors(id,product_id,name_en,hex,sku_part) VALUES
      ('red','p_pla','Red','#FF0000','10200'),('blue','p_pla','Blue','#0000FF','10300');
    INSERT INTO product_variants(id,product_id,combo_key,sku,stock) VALUES
      ('v1','p_pla','c:red','036000291452',4),('v2','p_pla','c:blue','0036000291452',0);
    INSERT INTO product_external_ids(product_id,scope_kind,scope_id,id_type,value) VALUES
      ('p_pla','variant','v1','part_code','shared-123'),('p_pla','variant','v2','part_code','shared-123');
    UPDATE products SET sku='HIDDEN-998', status='draft' WHERE id='p_nozzle';
  `);
  const db=asD1(raw);
  const app=stubApp(db,null,a=>a.route('/api/search',searchImageRoutes),{env:{VISUAL_ENABLED:enabled?'1':'0'}});
  const barcode=(code:string,format='manual')=>post(app,prefix+'barcode',{code,format});
  const colour=(hex:string,filters={})=>post(app,prefix+'colour',{hex,filters});
  return {app,barcode,colour,raw,db};
}

test('UPC and EAN leading zeros, sharing, current availability and private scopes',async()=>{
  const {barcode,raw,db}=shop();
  const response=await barcode('036000291452','UPC_A');
  assert.match(response.headers.get('cache-control') ?? '',/no-store/);
  const primary=await json(response);
  assert.equal(primary.status,'match', JSON.stringify(primary).slice(0,200));
  const item=primary.items[0];
  assert.equal(item.product.id,'p_pla');
  assert.equal(item.selection.variant_id,'v1');
  assert.equal(item.selection.color_id,'red');
  assert.equal(item.available,true);
  assert.equal(item.preorder,false);
  const other=await json(await barcode('0036000291452','EAN_13'));
  assert.equal(other.items[0].selection.variant_id,'v2');
  assert.equal(other.items[0].available,false);
  const shared=await json(await barcode('shared-123','CODE_128'));
  assert.equal(shared.status,'choose');
  assert.equal(shared.items.length,2);
  for (const code of ['missing-000','HIDDEN-998']) assert.equal((await json(await barcode(code))).status,'none');
  for (const code of ['https://levonis-iq.com/product/a1','SN-100000012','0036000291453']) assert.equal((await barcode(code,'QR_CODE')).status,400);
  await writeV2(db,'p_pla',{method:'usd',points:[{scope:'product',scope_id:'',kind:'fixed',usd:'47'}]});
  raw.exec("UPDATE product_variants SET stock=0 WHERE id='v1'");
  const changed=(await json(await barcode('036000291452'))).items[0];
  assert.notEqual(changed.product.display_price_iqd,item.product.display_price_iqd);
  assert.ok(changed.product.display_price_iqd>0);
  assert.equal(changed.product.direct_stock_available,0);
  assert.equal(changed.available,false);
  assert.equal(changed.preorder,false);
  raw.exec("UPDATE product_variants SET active=0 WHERE id='v1'");
  assert.equal((await json(await barcode('036000291452'))).status,'none');
});

test('the visual code path uses indexed option codes, preserves suffixes and separates serials',async()=>{
  const {barcode,raw}=shop();
  raw.exec(`INSERT INTO search_identifiers(key,product_id,scope_kind,scope_id,kind,source) VALUES
    ('ZS024','p_pla','color','red','part_code','colour_name'),
    ('ZS0241','p_pla','color','blue','part_code','colour_name'),
    ('ZH019','p_pla','variant','v1','part_code','variant_key'),
    ('KS020','p_pla','variant','v2','part_code','variant_key')`);
  for(const [input,colour] of [['zs024','red'],['B-ZS024','red'],['zs ٠٢٤','red'],['ZS024 - 1','blue'],
    ['zs024/1','blue'],['zh019','red'],['ks020','blue']]) {
    const result=await json(await barcode(input));
    assert.equal(result.status,'match',input);
    assert.equal(result.items[0]?.selection.color_id,colour,input);
  }
  assert.equal((await json(await barcode('zs024-2'))).status,'none');
  assert.equal((await barcode('zs 024','QR_CODE')).status,400);
  assert.equal((await barcode('https://example.org/ZS024')).status,400);
  raw.close();
});

test('D50 Lab, Sharma reference pair, exact matches, real palette filters, no non-filament entries',async()=>{
  const a=new Color('lab',[50,2.6772,-79.7751]), b=new Color('lab',[50,0,-82.7485]);
  assert.ok(Math.abs(a.deltaE(b,'2000')-2.0425)<0.0001);
  assert.ok(difference(new Color('#0182bc').to('lab'),'#0182BC')<1e-7);
  const {db,raw,colour}=shop();
  const plan=JSON.stringify(raw.prepare('EXPLAIN QUERY PLAN '+paletteSql).all());
  assert.ok(plan.includes('visual_color_hex')&&plan.includes('visual_published_hex'));
  const result=await json(await colour('#0000FF'));
  assert.equal(result.items?.length,2,JSON.stringify(result).slice(0,160));
  assert.equal(result.items[0].delta,0);
  assert.equal(result.items[0].selection.color_id,'blue');
  assert.deepEqual(result.facets,{brand:['Bambu Lab'],material:['PLA'],finish:['Matte']});
  const filtered=await json(await colour('#0000FF',{available:true,brand:'Bambu Lab'}));
  assert.equal(filtered.items.length,1);
  assert.equal(filtered.items[0].selection.color_id,'red');
  assert.equal((await json(await colour('#FF00FF',{material:'PETG'}))).status,'none');
  assert.equal((await colour('url(https://example.org)')).status,400);
  const report=await visualMissing({DB:db} as Env);
  assert.equal(report.without_colour,0);
});

test('feature switch, caps and engine outage stay distinct from an empty result',async()=>{
  const disabled=shop(false);
  assert.equal((await disabled.colour('#FFFFFF')).status,404);
  const {app,db,raw}=shop();
  const image='data:image/jpeg;base64,'+btoa(String.fromCharCode(255,216,255,224,0,0));
  const endpoint='/api/search/image';
  assert.equal((await post(app,endpoint,{image:'https://evil.invalid/photo.jpg'})).status,400);
  assert.equal((await post(app,endpoint,{image,mode:'translate'})).status,400);
  assert.equal((await post(app,endpoint,{image:'x'.repeat(2_010_000)})).status,413);
  assert.equal((await json(await post(app,endpoint,{image}))).code,'INDEX_NOT_READY');
  assert.equal(await imageDayUsed(db),1);
  raw.exec(`INSERT OR REPLACE INTO admin_settings(key,value) VALUES ('searchImageAi','{"enabled":false}')`);
  assert.equal((await post(app,endpoint,{image})).status,403);
  assert.equal(await imageDayUsed(db),1);
});
