import assert from 'node:assert/strict';
import { test } from 'node:test';
import { distance, fingerprint, MAX_DISTANCE, RELATIVE_MARGIN } from '../worker/lib/visual/compactMatch';

function fixture(size:number, scale=1, blue=false, alpha=255) {
  const data=new Uint8ClampedArray(size*size*4);
  for (let y=0; y<size; y++) for (let x=0; x<size; x++) {
    const u=((x+0.5)/size-0.5)*scale, v=((y+0.5)/size-0.5)*scale;
    const shape=u*u+v*v<0.1 && (v<0.05 || u<0.03);
    const value=shape ? (blue ? [11,42,218,alpha] : [218,42,11,alpha]) : [255,255,255,alpha];
    data.set(value,(y*size+x)*4);
  }
  return {width:size,height:size,data};
}

test('compact catalogue signatures survive resizing, centre crops and modest noise', () => {
  const original=fingerprint(fixture(288));
  assert.ok(original.length>0 && original.length<=350);
  assert.equal(distance(original,original),0);
  const smaller=fixture(144);
  smaller.data.forEach((v,i,a)=>{ if (i%4!==3) a[i]=v+i%9-4; });
  for (const image of [smaller,fixture(192,2/3)]) {
    const query=fingerprint(image);
    assert.ok(distance(query,original)<=MAX_DISTANCE);
    assert.equal(distance(query,original),distance(original,query));
  }
  assert.ok(distance(original,fingerprint(fixture(288,1,true)))>MAX_DISTANCE+RELATIVE_MARGIN);
});

test('blank, transparent and malformed pixels and broken signatures do not match', () => {
  const blank=fixture(64);
  blank.data.fill(255);
  assert.equal(fingerprint(blank),'');
  assert.equal(fingerprint(fixture(64,1,false,0)),'');
  assert.equal(fingerprint({...blank,width:9}),'');
  const good=fingerprint(fixture(64));
  for (const bad of ['',good.slice(2),'2'+good.slice(1),'1!'+good.slice(2)]) {
    assert.equal(distance(bad,good),Infinity);
    assert.equal(distance(good,bad),Infinity);
  }
});
