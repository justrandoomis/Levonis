/**
 * SEARCH UPGRADE (owner, 2026-11-18): search by photo answers only with the
 * shop's own products and their own colours/options; the scan puts any code in
 * the field; the placeholder types popular products; recent searches stay on
 * the device; section shortcuts come from the rows themselves.
 *
 * Run: node --import tsx --test tests/searchImage.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  imageSearchFromSetting, photoOf,
  IMAGE_SEARCH_DEFAULT,
} from '../worker/lib/search/imageSearch';
import { popularLabel } from '../src/components/search/popularLabel';

const JPEG_HEAD = btoa(String.fromCharCode(0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1, 1, 0, 0, 1, 0, 1)) + 'AAAA';
const PNG_HEAD = btoa(String.fromCharCode(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0));

test('the switch: on by default, off only for a literal false, bad values keep the default', () => {
  assert.deepEqual(imageSearchFromSetting(null), IMAGE_SEARCH_DEFAULT);
  assert.deepEqual(imageSearchFromSetting('not json'), IMAGE_SEARCH_DEFAULT);
  assert.equal(imageSearchFromSetting('{"enabled":false}').enabled, false);
  assert.equal(imageSearchFromSetting('{"enabled":"false"}').enabled, true);
  assert.equal(imageSearchFromSetting('{"daily":50}').daily, 50);
  assert.equal(imageSearchFromSetting('{"daily":-3}').daily, IMAGE_SEARCH_DEFAULT.daily);
  assert.equal(imageSearchFromSetting('{"daily":999999}').daily, IMAGE_SEARCH_DEFAULT.daily);
});

test('the photo: the declared type must be the sniffed one', () => {
  assert.deepEqual(photoOf(`data:image/jpeg;base64,${JPEG_HEAD}`)?.mime, 'image/jpeg');
  assert.equal(photoOf(`data:image/png;base64,${JPEG_HEAD}`), null, 'a JPEG declared as PNG');
  assert.equal(photoOf(`data:image/png;base64,${PNG_HEAD}`)?.mime, 'image/png');
  assert.equal(photoOf('data:image/svg+xml;base64,PHN2Zz4='), null, 'SVG is never a photo');
  assert.equal(photoOf('https://example.com/a.jpg'), null);
  assert.equal(photoOf(`data:image/jpeg;base64,${'A'.repeat(2_100_000)}`), null, 'too large');
});

test('the placeholder types a short name', () => {
  assert.equal(popularLabel('B7000 Clear Jewelry & Mobile Phone Repair Adhesive — 110 mL with Built-in Needle Tip'), 'B7000 Clear Jewelry & Mobile');
  assert.equal(popularLabel('Bambu Lab A1 mini Combo'), 'Bambu Lab A1 mini Combo');
  assert.equal(popularLabel('PLA Basic (10101) Black'), 'PLA Basic');
  assert.equal(popularLabel('Hardened Steel Nozzle, 0.4 mm'), 'Hardened Steel Nozzle');
});

test('the field: camera button, animated placeholder and recent searches are wired; the photo route is mounted', () => {
  const field = readFileSync(new URL('../src/components/search/LiveSearch.tsx', import.meta.url), 'utf8');
  assert.match(field, /import\('\.\/FieldExtras'\)/, 'placeholder, camera and photo search are one lazy chunk');
  assert.doesNotMatch(field, /^import [^;]*from '\.\/(FieldExtras|AnimatedPlaceholder|VisualSearch)'/m, 'never a static import into the header');
  assert.doesNotMatch(field, /recentTerms/, 'recent searches live in the after-paint chunk, not the field');
  const extras = readFileSync(new URL('../src/components/search/FieldExtras.tsx', import.meta.url), 'utf8');
  assert.match(extras, /data-testid="search-camera"/);
  assert.match(extras, /import\('\.\/VisualSearch'\)/, 'the scan / photo window is fetched on press');
  assert.match(extras, /addEventListener\('submit', onSubmit\)/, 'a submitted search is remembered');
  assert.match(extras, /data-search-recent/);
  const index = readFileSync(new URL('../worker/index.ts', import.meta.url), 'utf8');
  assert.match(index, /app\.route\('\/api\/search', searchImageRoutes\)/);
  const visual = readFileSync(new URL('../src/components/search/VisualSearch.tsx', import.meta.url), 'utf8');
  assert.match(visual, /searchBarcode/);
  assert.match(visual, /searchProduct/);
  assert.match(visual, /searchColour/);
  // Sorani is never a copy of the Arabic (DECISIONS row 183).
  for (const m of visual.matchAll(/loc\('([^']+)', '[^']+', '([^']+)'\)/g)) assert.notEqual(m[1], m[2]);
});

test('camera crop follows the visible guide and the submitted photo contains just the resized pixels', async () => {
  const { capturePhoto, chatFile } = await import('../src/components/search/searchPhoto');
  const view = {
    readyState: 2, videoWidth: 1920, videoHeight: 1080,
    getBoundingClientRect: () => ({ left: 10, top: 20, width: 360, height: 720 }),
  } as unknown as HTMLVideoElement;
  const frame = {
    getBoundingClientRect: () => ({ left: 30, top: 120, right: 350, bottom: 520, width: 320, height: 400 }),
  } as unknown as HTMLElement;
  const drawn: number[][] = [];
  const surface = {
    width: 0, height: 0,
    getContext: () => ({ fillRect() {}, drawImage(_source: unknown, ...args: number[]) { drawn.push(args); } }),
    toDataURL: (mime: string) => `data:${mime};base64,${JPEG_HEAD}`,
  };
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => surface } });
  try {
    const url = capturePhoto(view, frame);
    assert.deepEqual(drawn, [[720, 150, 480, 600, 0, 0, 480, 600]]);
    const file = chatFile(url);
    assert.equal(file.type, 'image/jpeg');
    assert.equal(Buffer.from(await file.arrayBuffer()).toString('base64'), JPEG_HEAD);
    Object.assign(view, { readyState: 0 });
    assert.throws(() => capturePhoto(view, frame));
    assert.equal(drawn.length, 1);
  } finally {
    if (previous) Object.defineProperty(globalThis, 'document', previous);
    else Reflect.deleteProperty(globalThis, 'document');
  }
});

test('photo routes enforce the stream cap and never call a provider', () => {
  const route = readFileSync(new URL('../worker/routes/searchImage.ts', import.meta.url), 'utf8');
  assert.match(route, /countedBody\(/);
  assert.doesNotMatch(route, /c\.req\.json|translateLabel|anthropic|openai/i);
  const service = readFileSync(new URL('../worker/lib/search/photoCatalog.ts', import.meta.url), 'utf8');
  assert.match(service,/indexSearch\(/);
  assert.doesNotMatch(service,/createMessage|provider|anthropic|openai|loadPhoto/i);
});
