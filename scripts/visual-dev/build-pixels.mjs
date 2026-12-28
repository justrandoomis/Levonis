// emsdk 7.0.5. No libc, WASI, file system, threads or generated JS.
import { spawnSync } from 'node:child_process';
const args = ['scripts/visual-dev/pixels.c', '-Oz', '-fno-builtin', '-nostdlib', '-sALLOW_MEMORY_GROWTH=1', '-sERROR_ON_UNDEFINED_SYMBOLS=0',
  '-Wl,--no-entry', '-Wl,--export=pixels', '-Wl,--export=__heap_base',
  '-Wl,--export-memory', '-sINITIAL_MEMORY=131072', '-sMAXIMUM_MEMORY=268435456',
  '-o', 'src/components/search/visualPixels.wasm'];
const r = process.env.EMCC_PY
  ? spawnSync('python', [process.env.EMCC_PY, ...args], { stdio: 'inherit' })
  : spawnSync('emcc', args, { stdio: 'inherit', shell: process.platform === 'win32' });
if (r.error) throw r.error;
process.exitCode = r.status ?? 1;
