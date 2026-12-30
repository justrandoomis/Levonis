import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyAttachmentHead } from '../worker/lib/attachments';
import { STATIC_SECURITY_HEADERS } from '../worker/lib/securityPolicy';
import { streamedStl } from '../worker/lib/streamedStl';
import { viewerMesh } from '../worker/lib/modelGeometry';
import { headsetPosition, METRES_PER_MM, surfacePosition } from '../src/lib/printScale';

function file(triangles: number) {
  const buffer = new Uint8Array(84 + 50 * triangles);
  const dv = new DataView(buffer.buffer);
  dv.setUint32(80, triangles, true);
  for (let n = 0; n < triangles; n++) {
    const offset = 84 + n * 50 + 12;
    dv.setFloat32(offset, -14, true);
    dv.setFloat32(offset + 16, 70, true);
    dv.setFloat32(offset + 32, 3, true);
  }
  return buffer;
}

test('binary STL over 1 GiB is recognized only at the byte size its header declares', () => {
  const head = new Uint8Array(65536);
  const triangles = 30_000_000;
  new DataView(head.buffer).setUint32(80, triangles, true);
  const bytes = 84 + triangles * 50;
  assert.equal(classifyAttachmentHead(head, 'large.stl', bytes)?.kind, 'model');
  assert.equal(classifyAttachmentHead(head, 'large.stl', bytes + 1), null);
  new DataView(head.buffer).setUint32(80, 50_000_000, true);
  assert.equal(classifyAttachmentHead(head, 'large.stl', 84 + 50_000_000 * 50), null);
});

test('streaming preserves the LVM mesh across arbitrary header and facet boundaries', () => {
  const data = file(13);
  const expected = viewerMesh(data, 'part.stl');
  for (const size of [1, 7, 49, 50, 51, 83, 84, 127, 256, 1024]) {
    const sample = streamedStl(data, data.length)!;
    for (let i = 0; i < data.length; i += size) sample.update(data.subarray(i, i + size));
    assert.deepEqual(sample.finish(), expected);
  }
  const truncated = streamedStl(data, data.length)!;
  truncated.update(data.subarray(0, -1));
  assert.equal(truncated.finish(), null);
  new DataView(data.buffer).setFloat32(96, NaN, true);
  const invalid = streamedStl(data, data.length)!;
  invalid.update(data);
  assert.equal(invalid.finish(), null);
});

test('sampling has a fixed ceiling and retains physical extents from omitted triangles', () => {
  const data = file(160_000);
  new DataView(data.buffer).setFloat32(96 + 50, 140, true);
  const sample = streamedStl(data, data.length)!;
  sample.update(data);
  const mesh = sample.finish()!;
  assert.ok(mesh.length <= 32 + 36 * 150_000);
  const view = new DataView(mesh.buffer);
  assert.equal(view.getFloat32(20, true) - view.getFloat32(8, true), 154);
});

test('printed mm stand on a horizontal XR surface, walls rejected, VR follows the headset', () => {
  const pose = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0.5, 1.5, -1, 1];
  assert.match(STATIC_SECURITY_HEADERS['Permissions-Policy'], /camera=\(self\)/);
  assert.match(STATIC_SECURITY_HEADERS['Permissions-Policy'], /xr-spatial-tracking=\(self\)/);
  assert.equal(1000 * METRES_PER_MM, 1);
  assert.deepEqual(surfacePosition(pose, -250), [0.5, 1.75, -1]);
  assert.deepEqual(headsetPosition(pose, 1000), [0.5, 1.38, -3.75]);
  pose[5] = 0;
  assert.equal(surfacePosition(pose, 0), null);
});

test('manual stress: stream an STL larger than 1 GiB without buffering it', { skip: !process.env.LEVO_PRINT_STRESS }, () => {
  const header = file(0);
  const facetsPerChunk = 20_000;
  const chunks = 1100;
  const payload = file(facetsPerChunk).subarray(84);
  const size = 84 + chunks * payload.byteLength;
  new DataView(header.buffer).setUint32(80, chunks * facetsPerChunk, true);
  assert.ok(size > 2 ** 30);
  const sample = streamedStl(header, size)!;
  sample.update(header);
  for (let i = 0; i < chunks; i++) sample.update(payload);
  const mesh = sample.finish()!;
  assert.ok(mesh.length <= 32 + 36 * 150_000);
  assert.equal(new DataView(mesh.buffer).getFloat32(24, true), 35);
});
