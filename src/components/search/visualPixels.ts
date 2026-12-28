import { reducePixels, type PixelInput, type PixelResult } from './visualPixelCore';

export async function processPixels(image: ImageData, maxSide: number, signal?: AbortSignal) {
  const input: PixelInput = {data:image.data, width:image.width, height:image.height, maxSide};
  signal?.throwIfAborted();
  const result = await new Promise<PixelResult>((resolve, reject) => {
    let worker: Worker | undefined;
    function release() {
      worker?.terminate();
      signal?.removeEventListener('abort', abort);
    }
    function abort() {
      release();
      reject(new DOMException('Cancelled','AbortError'));
    }
    function fallback() {
      release();
      try { resolve(reducePixels(input)); } catch (error) { reject(error); }
    }
    try {
      worker = new Worker(new URL('./visualPixels.worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = event => { release(); resolve(event.data); };
      worker.onerror = fallback;
      worker.onmessageerror = fallback;
      signal?.addEventListener('abort', abort, {once:true});
      worker.postMessage(input);
    } catch { fallback(); }
  });
  const { data, width, height, ...sample } = result;
  return { ...sample, image:new ImageData(data as Uint8ClampedArray<ArrayBuffer>,width,height) };
}
