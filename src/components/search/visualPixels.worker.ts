import { reducePixels, type PixelInput } from './visualPixelCore';
import url from './visualPixels.wasm?url&no-inline';

self.onmessage = async ({data}: MessageEvent<PixelInput>) => {
  let instance: WebAssembly.Instance | undefined;
  try {
    const response = await fetch(url, {mode:'same-origin', signal: AbortSignal.timeout(3500)});
    if (response.ok) instance = (await WebAssembly.instantiate(await response.arrayBuffer())).instance;
  } catch { /* CSP, offline or WebAssembly unavailable. */ }
  const result = reducePixels(data, instance);
  self.postMessage({ ...result, kernel: instance ? 'wasm' : 'js' }, {transfer:[result.data.buffer as ArrayBuffer]});
};
