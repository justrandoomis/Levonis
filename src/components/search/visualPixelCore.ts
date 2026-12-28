export type PixelInput = { data: Uint8ClampedArray; width: number; height: number; maxSide: number };
export type PixelResult = Omit<PixelInput, 'maxSide'> & { median: [number, number, number]; spread: number; count: number };
type Kernel = { memory: WebAssembly.Memory; __heap_base: WebAssembly.Global; pixels: (...args: number[]) => void };

export function reducePixels({data, width: w, height: h, maxSide}: PixelInput, wasm?: WebAssembly.Instance): PixelResult {
  if (!Number.isSafeInteger(maxSide) || maxSide < 1 || !w || !h || w > 32768 || h > 32768 ||
      w * h > 25_000_000 || data.length !== w*h*4) throw new Error('BAD_IMAGE');
  const scale = Math.min(1, maxSide / Math.max(w,h));
  const width = Math.max(1, Math.round(w * scale));
  const height = Math.max(1, Math.round(h * scale));
  const out = new Uint8ClampedArray(width * height * 4);
  const stats = new Uint32Array(772);
  if (wasm) {
    const {memory, __heap_base, pixels} = wasm.exports as unknown as Kernel;
    const start = Number(__heap_base.value);
    const dest = start + data.length;
    const end = dest + out.length;
    const extra = end + stats.byteLength - memory.buffer.byteLength;
    if (extra > 0) memory.grow(Math.ceil(extra / 65536));
    new Uint8Array(memory.buffer, start, data.length).set(data);
    pixels(start,w,h,dest,width,height,end);
    out.set(new Uint8Array(memory.buffer,dest,out.length));
    stats.set(new Uint32Array(memory.buffer,end,stats.length));
  } else {
    const sum = [0,0,0];
    for (let y=0; y<height; y++) for (let x=0; x<width; x++) {
      const top=Math.floor(y*h/height), bottom=Math.floor((y+1)*h/height);
      const left=Math.floor(x*w/width), right=Math.floor((x+1)*w/width);
      let a=0;
      sum.fill(0);
      for (let j=top;j<bottom;j++) for (let i=left;i<right;i++) {
        const p=(j*w+i)*4;
        const alpha=data[p+3];
        if (!alpha) continue;
        stats[3]++;
        a+=alpha;
        for (let c=0;c<3;c++) {
          sum[c]+=data[p+c]*alpha;
          stats[4+c*256+data[p+c]]++;
        }
      }
      const q=4*(y*width+x);
      if (a) for (let c=0;c<3;c++) out[q+c]=Math.round(sum[c]/a);
      out[q+3]=Math.round(a/((bottom-top)*(right-left)));
    }
    for (let c=0;c<3 && stats[3];c++) {
      let n=0;
      for (let k=0;k<256;k++) if ((n+=stats[4+c*256+k])*2>=stats[3]) { stats[c]=k; break; }
    }
  }
  let variance=0;
  for (let c=0;c<3;c++) for (let k=0;k<256;k++) variance+=(stats[c]-k)**2*stats[4+c*256+k];
  const count=stats[3];
  return {data:out,width,height,median:[stats[0],stats[1],stats[2]],count,spread:count ? Math.sqrt(variance/(3*count)) : 0};
}
