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
    ('BKA003','p_pla','variant','v1','bambu_sku','variant_key'),
    ('KS020','p_pla','variant','v2','part_code','variant_key')`);
  for(const [input,colour] of [['zs024','red'],['B-ZS024','red'],['zs ٠٢٤','red'],['ZS024 - 1','blue'],
    ['zs024/1','blue'],['zh019','red'],['ks020','blue'],['KA003','red']]) {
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


test('HEX input is canonical, shade metadata follows live catalogue variants and unavailable combinations stay out',async()=>{
  const {app,raw,colour}=shop();
  raw.exec(`UPDATE product_colors SET hex='f00',name_en='Ruby Red (10200)' WHERE id='red';
    UPDATE products SET spec_fields='{"color_hex":"#00FFFF","color_name":"Not a separate shade"}' WHERE id='p_pla';
    UPDATE product_variants SET active=0 WHERE id='v2';`);
  for (const query of ['f00','#f00',' Ff0000 ','#ff0000']) {
    const result=await json(await colour(query));
    assert.equal(result.hex,'#FF0000');
    assert.equal(result.next_cursor,null);
    assert.equal(result.items.length,1);
    const item=result.items[0];
    assert.equal(item.hex,'#FF0000');
    assert.equal(item.source,'catalog');
    assert.equal(item.exact,true);
    assert.equal(item.code,'10200');
    assert.equal(item.colour_name,'Ruby Red');
    assert.equal(item.selection.variant_id,'v1');
    assert.equal(item.available,true);
    assert.ok(item.product.display_price_iqd>0);
  }
  for (const invalid of ['#','##FF0','12','1234','#AABBCC80','0x123456','rgb(10,20,30)','fff#000']) {
    assert.equal((await colour(invalid)).status,400);
  }
  assert.equal((await post(app,prefix+'colour',{hex:'f00',cursor:'invalid!'})).status,400);
  raw.exec("UPDATE products SET status='draft' WHERE id='p_pla'");
  assert.equal((await json(await colour('f00'))).status,'none');
  raw.close();
});

test('official option HEX takes precedence over labels, exposes only valid pack/quantity combinations and no private source data',async()=>{
  const {raw,colour,db}=shop();
  raw.exec(`DELETE FROM product_variants WHERE product_id='p_pla';
    DELETE FROM product_colors WHERE product_id='p_pla';
    INSERT INTO product_option_groups(id,product_id,name_en,kind,sort) VALUES
      ('shades','p_pla','Colour','color',0),('pack','p_pla','Pack','spool',1),('quantity','p_pla','Quantity','units',2);
    INSERT INTO product_option_values(id,group_id,product_id,name_en,active,sort) VALUES
      ('jade','shades','p_pla','Jade (#001100) (10100)',1,0),
      ('lime','shades','p_pla','Lime #0f0',1,1),
      ('inactive','shades','p_pla','Inactive #f00',0,2),
      ('rainbow','shades','p_pla','Gradient #F00 / #0F0',1,3),
      ('spool','pack','p_pla','With Spool',1,1),('refill','pack','p_pla','Refill',1,2),
      ('q','quantity','p_pla','2 × 1 kg',1,0);
    INSERT INTO product_option_value_swatches(option_value_id,product_id,published_hex,hex_source_ref)
      VALUES ('jade','p_pla','#AAFFAA','PRIVATE_REF'),('inactive','p_pla','#FF0000','PRIVATE_REF');
    INSERT INTO product_variants(id,product_id,combo_key,active,stock) VALUES
      ('jade_spool','p_pla','o:jade|o:q|o:spool',1,3),
      ('jade_refill','p_pla','o:jade|o:q|o:refill',1,0),
      ('lime_spool','p_pla','o:lime|o:q|o:spool',0,1),
      ('lime_refill','p_pla','o:lime|o:q|o:refill',1,1),
      ('rainbow_refill','p_pla','o:q|o:rainbow|o:refill',1,1);`);
  const result=await json(await colour('afa'));
  assert.equal(result.items.length,3,JSON.stringify(result).slice(0,220));
  assert.equal(result.items[0].source,'official');
  assert.equal(result.items[0].exact,true);
  assert.equal(result.items[0].colour_name,'Jade');
  assert.equal(result.items[0].code,'10100');
  assert.equal(result.items[0].pack,'With Spool / 2 × 1 kg');
  assert.equal(result.items[0].selection.variant_id,'jade_spool');
  assert.deepEqual(result.items[0].selection.option_value_ids,['jade','spool','q']);
  assert.equal(result.items[1].selection.variant_id,'jade_refill');
  assert.equal(result.items[1].available,false);
  assert.equal(result.items[2].selection.variant_id,'lime_refill');
  assert.equal(result.items[2].source,'label');
  assert.equal(result.items[2].hex,'#00FF00');
  assert.equal(JSON.stringify(result).includes('PRIVATE_REF'),false);
  const filtered=await json(await colour('#001100',{available:true}));
  assert.equal(filtered.items.length,2);
  assert.equal(filtered.items.some((item:{exact:boolean})=>item.exact),false);
  const report=await visualMissing({DB:db} as Env);
  assert.equal(report.without_colour,1);
  raw.close();
});

test('all packs of a single shade remain reachable beyond the old 32-choice and 12-card limits',async()=>{
  const {raw,app}=shop();
  raw.exec(`DELETE FROM product_variants WHERE product_id='p_pla';
    DELETE FROM product_colors WHERE product_id='p_pla';
    UPDATE products SET spec_fields='{"color_hex":"#0ef","color_name":"Icy"}' WHERE id='p_pla';
    INSERT INTO product_option_groups(id,product_id,name_en,kind) VALUES ('units','p_pla','Quantity','units');`);
  for (let i=1;i<=35;i++) {
    raw.prepare("INSERT INTO product_option_values(id,product_id,group_id,name_en,sort) VALUES(?,'p_pla','units',?,?)")
      .run('qty'+i,i+' units',i);
    raw.prepare("INSERT INTO product_variants(id,product_id,combo_key,stock) VALUES(?,'p_pla',?,?)")
      .run('var'+i,'o:qty'+i,i);
  }
  let cursor:string|null=null;
  const packs:string[]=[];
  for (const n of [12,12,11]) {
    const result=await json(await post(app,prefix+'colour',{hex:'00eeff',cursor}));
    assert.equal(result.items.length,n);
    for(const item of result.items) {
      assert.equal(item.colour_name,'Icy');
      assert.equal(item.hex,'#00EEFF');
      assert.equal(item.exact,true);
      assert.equal(item.available,true);
      packs.push(item.pack);
    }
    cursor=result.next_cursor;
  }
  assert.equal(cursor,null);
  assert.deepEqual(packs,Array.from({length:35},(_,i)=>(i+1)+' units'));
  raw.close();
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

test('verified label suggestions work during indexing without bypassing visibility or photo limits', async () => {
  const {app,raw,db}=shop();
  raw.exec(`INSERT INTO search_identifiers(key,product_id,scope_kind,scope_id,kind,source)
    VALUES ('ZS024','p_pla','color','blue','part_code','colour_name')`);
  const image='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const search=async(photoCode:string)=>json(await post(app,'/api/search/image',{image,photoCode}));
  const label=await search('zs024');
  assert.equal(label.status,'similar');
  assert.equal(label.items[0].selection.color_id,'blue');
  const gtin=await search('036000291452');
  assert.equal(gtin.status,'similar');
  assert.equal(gtin.items[0].selection.variant_id,'v1');
  assert.equal((await search('https://example.org/zs024')).code,'INDEX_NOT_READY');
  const invalid=await post(app,'/api/search/image',{image:'data:image/jpeg;base64,/9j/4AAA',photoCode:'zs024'});
  assert.equal(invalid.status,400);
  raw.exec("UPDATE products SET status='draft' WHERE id='p_pla'");
  assert.equal((await search('zs024')).code,'INDEX_NOT_READY');
  assert.equal(await imageDayUsed(db),5);
  raw.exec(`INSERT OR REPLACE INTO admin_settings(key,value) VALUES ('searchImageAi','{"daily":5}')`);
  assert.equal((await search('036000291452')).code,'RATE_LIMIT');
  assert.equal(await imageDayUsed(db),5);
  raw.close();
});

test('an availability filter can continue past a window of unavailable colours', async () => {
  const {raw,app}=shop();
  raw.exec(`DELETE FROM product_variants WHERE product_id='p_pla';
    DELETE FROM product_colors WHERE product_id='p_pla';`);
  for (let i=0;i<37;i++) {
    const hex = i === 36 ? '#FFFFFF' : '#' + i.toString(16).padStart(6,'0');
    raw.prepare("INSERT INTO product_colors(id,product_id,name_en,hex,active) VALUES(?,'p_pla',?,?,1)")
      .run('shade'+i,'Sample '+i,hex);
    raw.prepare("INSERT INTO product_variants(id,product_id,combo_key,active,stock) VALUES(?,'p_pla',?,1,?)")
      .run('stock'+i,'c:shade'+i,i === 36 ? 1 : 0);
  }
  const query = {hex:'#000000',filters:{available:true}};
  const first=await json(await post(app,prefix+'colour',query));
  assert.deepEqual(first.items,[]);
  assert.ok(first.next_cursor);
  const second=await json(await post(app,prefix+'colour',{...query,cursor:first.next_cursor}));
  assert.equal(second.items.length,1);
  assert.equal(second.items[0].hex,'#FFFFFF');
  assert.equal(second.items[0].selection.color_id,'shade36');
  assert.equal(second.next_cursor,null);
  raw.close();
});
