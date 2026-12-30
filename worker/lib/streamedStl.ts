/**
 * Read large binary STL records while verifying the multipart object. Keep a
 * uniform sample for display and the bounds of ALL vertices for physical scale.
 * No copy of the original, unbounded queue, topology map or second R2 read.
 */
const RECORD_BYTES = 50;
const SAMPLE_LIMIT = 150_000;

export function streamedStl(head: Uint8Array, bytes: number): StreamedStl | null {
  if (head.length < 84) return null;
  const count = new DataView(head.buffer, head.byteOffset, head.byteLength).getUint32(80, true);
  return count > 0 && 84 + count * RECORD_BYTES === bytes ? new StreamedStl(count) : null;
}

class StreamedStl {
  private skip = 84;
  private partial = new Uint8Array(RECORD_BYTES);
  private used = 0;
  private seen = 0;
  private next = 0;
  private stride: number;
  private out: Uint8Array;
  private points: Float32Array;
  private cursor = 0;
  private minX = Infinity;
  private minY = Infinity;
  private minZ = Infinity;
  private maxX = -Infinity;
  private maxY = -Infinity;
  private maxZ = -Infinity;

  constructor(private count: number) {
    this.stride = Math.ceil(count / SAMPLE_LIMIT);
    this.out = new Uint8Array(32 + Math.ceil(count / this.stride) * 36);
    this.points = new Float32Array(this.out.buffer, 32);
  }

  private triangle(dv: DataView, start: number) {
    const keep = this.seen === this.next;
    this.seen++;
    if (keep) this.next += this.stride;
    for (let at = start + 12; at < start + 48; at += 12) {
      const x = dv.getFloat32(at, true);
      const y = dv.getFloat32(at + 4, true);
      const z = dv.getFloat32(at + 8, true);
      this.minX = Math.min(this.minX, x);
      this.minY = Math.min(this.minY, y);
      this.minZ = Math.min(this.minZ, z);
      this.maxX = Math.max(this.maxX, x);
      this.maxY = Math.max(this.maxY, y);
      this.maxZ = Math.max(this.maxZ, z);
      if (keep) {
        this.points[this.cursor++] = x;
        this.points[this.cursor++] = y;
        this.points[this.cursor++] = z;
      }
    }
  }

  update(chunk: Uint8Array) {
    let at = Math.min(this.skip, chunk.byteLength);
    this.skip -= at;
    if (this.used) {
      const n = Math.min(chunk.byteLength - at, RECORD_BYTES - this.used);
      this.partial.set(chunk.subarray(at, at + n), this.used);
      at += n;
      this.used += n;
      if (this.used < RECORD_BYTES) return;
      this.triangle(new DataView(this.partial.buffer), 0);
      this.used = 0;
    }
    const data = new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    while (at + RECORD_BYTES <= chunk.byteLength) {
      this.triangle(data, at);
      at += RECORD_BYTES;
    }
    this.used = chunk.byteLength - at;
    if (this.used) this.partial.set(chunk.subarray(at));
  }

  finish(): Uint8Array | null {
    if (this.seen !== this.count || this.used || this.cursor !== this.points.length) return null;
    const min = [this.minX, this.minY, this.minZ];
    const max = [this.maxX, this.maxY, this.maxZ];
    if (![...min, ...max].every(Number.isFinite)) return null;
    const dv = new DataView(this.out.buffer);
    this.out.set([0x4c, 0x56, 0x4d, 0x31]);
    dv.setUint32(4, this.cursor / 9, true);
    for (let d = 0; d < 3; d++) {
      const mid = (min[d] + max[d]) / 2;
      dv.setFloat32(8 + d * 4, min[d] - mid, true);
      dv.setFloat32(20 + d * 4, max[d] - mid, true);
      for (let i = d; i < this.cursor; i += 3) this.points[i] -= mid;
    }
    return this.out;
  }
}
