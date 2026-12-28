import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { reducePixels } from '../src/components/search/visualPixelCore';

test('Emscripten kernel and JS agree for transparent samples, gradients, uneven boxes and memory growth', async () => {
  const module = new WebAssembly.Module(new Uint8Array(readFileSync('src/components/search/visualPixels.wasm')));
  const instance = new WebAssembly.Instance(module);
  assert.deepEqual(WebAssembly.Module.imports(module), []);
  for (const [width,height,maxSide] of [[1,1,1],[9,9,9],[173,257,21],[1920,1080,1280],[511,120,1]]) {
    const data = Uint8ClampedArray.from({length:width*height*4},(_,i)=> (i*97+(i>>>2))%256);
    data.fill(0,0,4);
    const input = {data,width,height,maxSide};
    assert.deepEqual(reducePixels(input,instance),reducePixels(input));
  }
  const patch=reducePixels({data:new Uint8ClampedArray([12,7,3,0,82,0,8,255]),width:2,height:1,maxSide:1},instance);
  assert.deepEqual(patch.median,[82,0,8]);
  assert.deepEqual([...patch.data],[82,0,8,128]);
  assert.equal(patch.spread,0);
});
