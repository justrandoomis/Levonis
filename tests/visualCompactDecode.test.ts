import test from 'node:test';
import assert from 'node:assert/strict';
import { PhotonImage } from '@cf-wasm/photon';
import { decodeCrop } from '../worker/lib/visual/compactDecode';

const pixels = Uint8Array.of(255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255);
const image = new PhotonImage(pixels, 2, 2);
const png = image.get_bytes();
const webp = image.get_bytes_webp();
const jpeg = image.get_bytes_jpeg(90);
image.free();

function rejects(bytes: Uint8Array, mime: string) {
  return assert.rejects(decodeCrop(bytes, mime), { code: 'invalid_image', status: 400 });
}

test('compact decoder reads real stills from offset buffers and owns its RGBA after free', async () => {
  const wrapper = new Uint8Array(png.length + 8);
  wrapper.set(png, 4);
  const a = await decodeCrop(wrapper.subarray(4, -4), 'image/png');
  const b = await decodeCrop(webp, 'image/webp');
  const c = await decodeCrop(jpeg, 'image/jpeg');
  for (const img of [a, b, c]) {
    assert.equal(img.width, 2);
    assert.equal(img.height, 2);
    assert.equal(img.data.byteLength, 16);
  }
  assert.deepEqual(a.data, pixels);
  assert.deepEqual(b.data, pixels);
});

test('compact decoder refuses MIME confusion, damaged bodies and excessive dimensions', async () => {
  await rejects(png, 'image/webp');
  await rejects(webp, 'image/png');
  await rejects(jpeg, 'image/gif');
  await rejects(jpeg.subarray(0, -2), 'image/jpeg');
  await rejects(webp.subarray(0, -6), 'image/webp');
  const altered = png.slice();
  altered[45] ^= 1;
  await rejects(altered, 'image/png');
  const large = png.slice();
  new DataView(large.buffer).setUint32(16, 99999);
  await rejects(large, 'image/png');
  await rejects(new Uint8Array(8 * 1024 * 1024 + 1), 'image/jpeg');
  assert.deepEqual((await decodeCrop(png, 'image/png')).data, pixels);
});

test('compact decoder rejects APNG, animated WebP and extended canvases hiding larger frames', async () => {
  const apng = png.slice();
  apng.set(Buffer.from('acTL'), 37);
  await rejects(apng, 'image/png');
  const extended = new Uint8Array(webp.length + 18);
  extended.set(webp.subarray(0, 12));
  new DataView(extended.buffer).setUint32(4, extended.length - 8, true);
  extended.set(Buffer.from('VP8X'), 12);
  extended[16] = 10;
  extended[24] = extended[27] = 1;
  extended.set(webp.subarray(12), 30);
  assert.deepEqual((await decodeCrop(extended, 'image/webp')).data, pixels);
  extended[20] = 2;
  await rejects(extended, 'image/webp');
  extended[20] = 0;
  extended[24] = 0;
  await rejects(extended, 'image/webp');
});
