import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import BarcodeFormat from '@zxing/library/esm/core/BarcodeFormat';
import QRCodeWriter from '@zxing/library/esm/core/qrcode/QRCodeWriter';
import { blank, drawModules, code128Modules, ean13Modules, type Luma } from './fixtures/barcodeImages';
import { normaliseHex } from '../src/components/search/visualHex';
import { searchColour } from '../src/components/search/visualClient';
import { productCode } from '../src/components/search/visualCode';
import { readRegion, readCodes } from '../src/components/search/visualBarcode';
import { readPhoto, stillType } from '../src/components/search/visualImage';
import { cameraFrame } from '../src/components/search/useSearchCamera';
import { suggestSubject } from '../src/components/search/visualSubject';
import { fittedSize, moveCrop, neighbourhood, pixelAt, rotateBox, selection, viewport, visibleSelection } from '../src/components/search/visualGeometry';
import { LanguageProvider } from '../src/LanguageContext';
import VisualEditor from '../src/components/search/VisualEditor';
import VisualResults, { itemHref } from '../src/components/search/VisualResults';
import type { ApiProduct } from '../src/lib/api';

/** Supply a plain raster to the real ZXing Browser canvas entry point in Node. */
function canvas(image: Luma): HTMLCanvasElement {
  const data = new Uint8ClampedArray(image.data.length * 4).fill(255);
  image.data.forEach((v, i) => data.fill(v, 4 * i, 4 * i + 3));
  return {
    width: image.width, height: image.height,
    getContext: () => ({ getImageData: () => ({ data }) }),
  } as unknown as HTMLCanvasElement;
}

function bars(modules: boolean[]) {
  const image = blank(modules.length * 3 + 80, 120);
  drawModules(image, modules, 40, 20, 3, 80);
  return readRegion(canvas(image));
}

test('ZXing Browser + JS keep EAN, UPC and Code 128 strings exact, with two choices for ambiguous bars', () => {
  assert.deepEqual(bars(ean13Modules('0036000291452')), [
    { text: '0036000291452', format: 'EAN_13' },
    { text: '036000291452', format: 'UPC_A' },
  ]);
  assert.deepEqual(bars(ean13Modules('4006381333931')), [{ text: '4006381333931', format: 'EAN_13' }]);
  assert.deepEqual(bars(ean13Modules('4006381333930')), []);
  assert.deepEqual(bars(code128Modules('001-A-4')), [{ text: '001-A-4', format: 'CODE_128' }]);
  // EAN-8 uses the same bars as EAN-13 with leading zero, four digits on each side.
  const full = ean13Modules('0963800005074');
  const ean8 = [...full.slice(0, 31), ...full.slice(45, 50), ...full.slice(64)];
  assert.deepEqual(bars(ean8), [{ text: '96385074', format: 'EAN_8' }]);
  assert.deepEqual(readRegion(canvas(blank(160, 56))), []);
});

test('QR codes are decoded on-device and a link, receipt or serial never becomes a product query', () => {
  const url = 'https://levonis-iq.com/product/a1';
  const matrix = new QRCodeWriter().encode(url, BarcodeFormat.QR_CODE, 180, 180, new Map());
  const image = blank(180, 180);
  for (let y = 0; y < 180; ++y) for (let x = 0; x < 180; ++x) {
    if (matrix.get(x, y)) image.data[y * 180 + x] = 0;
  }
  const codes = readRegion(canvas(image));
  assert.deepEqual(codes, [{ text: url, format: 'QR_CODE' }]);
  assert.equal(productCode(codes[0]), null);
  for (const text of ['//example.invalid', 'WR-2026-1234-456', 'SN-123456', 'B07119G5811000AB', '03919D580607841', '4006381333930']) {
    assert.equal(productCode({ format: 'QR_CODE', text }), null);
  }
  assert.equal(productCode({ format: 'manual', text: '٠٠٣٦٠٠٠٢٩١٤٥٢' })?.text, '0036000291452');
  assert.equal(productCode({ format: 'EAN_8', text: '0036000291452' }), null);
  assert.equal(productCode({ format: 'QR_CODE', text: 'FK-390' })?.text, 'FK-390');
});

test('a photo with two stacked labels offers both codes once', async () => {
  const raster = blank(480, 300);
  drawModules(raster, ean13Modules('4006381333931'), 70, 38, 3, 85);
  drawModules(raster, code128Modules('AA-019'), 70, 168, 3, 95);
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  // readCodes only needs same-scale canvas crops. Keep all eight decoder passes real.
  const document = { createElement() {
    const tile = { width: 0, height: 0, getContext: (): unknown => context };
    let data: Uint8ClampedArray;
    const context = {
      canvas: tile,
      drawImage(source: HTMLCanvasElement, x: number, y: number, w: number, h: number) {
        const rgba = source.getContext('2d')!.getImageData(0, 0, source.width, source.height).data;
        data = new Uint8ClampedArray(w * h * 4);
        for (let row = 0; row < h; ++row) {
          const at = 4 * ((y + row) * source.width + x);
          data.set(rgba.subarray(at, at + 4 * w), row * w * 4);
        }
      },
      getImageData: () => ({ data }),
    };
    return tile;
  } };
  Object.defineProperty(globalThis, 'document', { configurable: true, value: document });
  try {
    const { codes, excluded } = await readCodes(canvas(raster), new AbortController().signal);
    assert.deepEqual(codes.map(code => code.text).sort(), ['4006381333931', 'AA-019']);
    assert.equal(excluded, false);
  } finally {
    if (previous) Object.defineProperty(globalThis, 'document', previous);
    else Reflect.deleteProperty(globalThis, 'document');
  }
});

test('a cancelled scanner never reads the next frame', async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(readCodes({} as HTMLCanvasElement, controller.signal), { name: 'AbortError' });
});

test('touch coordinates follow zoom, pan and rotation while a colour sample stays inside the crop', () => {
  const source = { width: 1200, height: 900 };
  const view = viewport(source, { x: 810, y: 360 }, 3);
  assert.deepEqual(view, { x: 610, y: 210, width: 400, height: 300 });
  const point = pixelAt({ x: 178, y: 74 }, { left: 28, top: 44, width: 200, height: 150 }, view);
  assert.deepEqual(point, { x: 910, y: 270 });
  const crop = selection({ x: 1199, y: 499 }, point, source);
  assert.deepEqual(neighbourhood(point, crop), { x: 910, y: 270, width: 5, height: 5 });
  assert.deepEqual(rotateBox(crop, source), { x: 400, y: 910, width: 230, height: 290 });
  assert.deepEqual(rotateBox({ ...point, width: 1, height: 1 }, source), { x: 629, y: 910, width: 1, height: 1 });
  assert.deepEqual(viewport(source, { x: -30, y: 2000 }, 2), { x: 0, y: 450, width: 600, height: 450 });
});

function photoScene(width = 100, height = 180, background = 248, alpha = 255) {
  const data = new Uint8ClampedArray(width * height * 4);
  const rectangle = (x: number, y: number, w: number, h: number, value: number, opacity = 255) => {
    for (let row = y; row < y + h; row++) for (let col = x; col < x + w; col++) {
      data.set([value, value, value, opacity], (row * width + col) * 4);
    }
  };
  rectangle(0, 0, width, height, background, alpha);
  return { data, width, height, rectangle };
}

test('photo suggestion finds the isolated subject between screen controls, at original resolution', () => {
  const scene = photoScene();
  scene.rectangle(0, 0, 100, 16, 32);
  scene.rectangle(0, 149, 100, 31, 15);
  scene.rectangle(16, 132, 64, 6, 45);
  scene.rectangle(23, 44, 54, 64, 50);
  scene.rectangle(30, 50, 40, 48, 248); // hollow printer frame
  const source = { width: 1000, height: 1800 };
  const crop = suggestSubject(scene, source);
  assert.deepEqual(crop, { x: 150, y: 360, width: 700, height: 800 });
  assert.deepEqual(suggestSubject(scene, source), crop);
});

test('light and transparent subjects are distinguished by contrast and alpha, not a fixed background colour', () => {
  const dark = photoScene(160, 110, 14);
  dark.rectangle(31, 15, 61, 73, 241);
  const clear = photoScene(160, 110, 241, 0);
  clear.rectangle(31, 15, 61, 73, 241);
  clear.rectangle(0, 5, 160, 5, 27, 0);
  const rect = suggestSubject(dark, dark);
  assert.ok(rect);
  assert.deepEqual(suggestSubject(clear, clear), rect);
  assert.equal(rect.x, 22);
  assert.equal(rect.height, 91);
});

test('uncertain foreground, tiny logos, multiple objects and cut-off subjects offer no automatic crop', () => {
  const flat = photoScene();
  assert.equal(suggestSubject(flat, flat), null);
  flat.rectangle(43, 64, 12, 12, 0);
  assert.equal(suggestSubject(flat, flat), null);
  const objects = photoScene();
  objects.rectangle(5, 50, 39, 60, 40);
  objects.rectangle(54, 50, 39, 60, 70);
  assert.equal(suggestSubject(objects, objects), null);
  const clipped = photoScene();
  clipped.rectangle(0, 40, 62, 60, 12);
  assert.equal(suggestSubject(clipped, clipped), null);
  const noisy = photoScene();
  noisy.rectangle(0, 0, 18, 180, 0);
  noisy.rectangle(35, 50, 35, 54, 0);
  assert.equal(suggestSubject(noisy, noisy), null);
  const tooLarge = photoScene(193, 190);
  assert.equal(suggestSubject(tooLarge, tooLarge), null);
});

test('fitting a horizontal selection on a tall screen preserves touch coordinates and crop boundaries', () => {
  const image = { width: 600, height: 1600 };
  const box = { x: 120, y: 300, width: 360, height: 200 };
  const frame = fittedSize(image, box);
  const view = viewport(image, { x: 300, y: 400 }, 1, frame);
  assert.deepEqual(view, { x: 98, y: 278, width: 404, height: 244 });
  assert.deepEqual(pixelAt({ x: 111, y: 81 }, { left: 10, top: 20, width: 202, height: 122 }, view), { x: 300, y: 400 });
  assert.deepEqual(moveCrop(box, 1000, -500, image), { x: 240, y: 0, width: 360, height: 200 });
  assert.deepEqual(visibleSelection({ x: 5.25, y: 11.75, width: 40.5, height: 70.5 }), { x: 6, y: 12, width: 39, height: 70 });
  assert.equal(visibleSelection({ x: 12.9, y: 0, width: 0.1, height: 10 }), null);
});

test('a 2× live preview crops the exact pixels under the guide before sampling or barcode decoding', () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const draws: number[][] = [];
  const surface = {
    width: 0, height: 0,
    getContext: (): unknown => ({ canvas: surface, drawImage(_video: unknown, ...args: number[]) { draws.push(args); } }),
  };
  const video = {
    readyState: 2, videoWidth: 1200, videoHeight: 900,
    getBoundingClientRect: () => ({ left: -100, top: -75, width: 400, height: 300 }),
  } as unknown as HTMLVideoElement;
  const guide = {
    getBoundingClientRect: () => ({ left: 20, top: 15, width: 160, height: 120, right: 180, bottom: 135 }),
  } as unknown as HTMLElement;
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => surface } });
  try {
    cameraFrame(video, guide, 240);
    assert.deepEqual(draws, [[360, 270, 480, 360, 0, 0, 240, 180]]);
  } finally {
    if (previous) Object.defineProperty(globalThis, 'document', previous);
    else Reflect.deleteProperty(globalThis, 'document');
  }
});

test('upload preflight refuses external content, animations, unsafe dimensions and excessive bytes before decoding', async () => {
  const png = Uint8Array.from(Buffer.from('89504e470d0a1a0a0000000d494844520000018000000100080600000000000000', 'hex'));
  assert.equal(stillType(png), 'image/png');
  assert.throws(() => stillType(Uint8Array.from([...png, 0, 0, 0, 8, 97, 99, 84, 76])), /BAD_IMAGE/);
  new DataView(png.buffer).setUint32(16, 12345);
  assert.throws(() => stillType(png), /TOO_LARGE/);
  assert.throws(() => stillType(new TextEncoder().encode('<svg/>')), /BAD_IMAGE/);
  assert.throws(() => stillType(new TextEncoder().encode('https://example.invalid/x.jpg')), /BAD_IMAGE/);
  assert.throws(() => stillType(new TextEncoder().encode('    ftypheic')), /HEIC/);
  await assert.rejects(readPhoto({ size: 21 * 1024 * 1024 } as File, new AbortController().signal), /TOO_LARGE/);
});

test('shop links preserve the matched colour and options, while bundles use the usual product link', () => {
  const selection = { color_id: 'red', variant_id: 'sku', option_value_ids: ['spool', '1kg'] };
  assert.equal(itemHref({ product: { slug: 'pla' } as ApiProduct, selection }), '/product/pla?v=o%3A1kg%7Co%3Aspool%7Cc%3Ared');
  assert.equal(itemHref({ product: { product_slug: 'kit' } as ApiProduct, selection }), '/bundles/kit');
});

test('rendered editor has an accessible canvas and requires a colour sample, and empty matches retain catalogue filters', () => {
  const editor = renderToStaticMarkup(h(LanguageProvider, { children: h(VisualEditor, {
    initial: canvas(blank(12, 12)), mode: 'colour', session: new AbortController().signal,
    onSubmit: () => {}, onError: () => {},
  }) }));
  assert.match(editor, /tab[Ii]ndex="0"/);
  assert.match(editor, /aria-describedby=/);
  assert.match(editor, /data-testid="visual-search-submit"[^>]*disabled/);
  const results = renderToStaticMarkup(h(LanguageProvider, { children: h(VisualResults, {
    mode: 'colour', sample: '#006655', filters: { brand: 'Bambu Lab' },
    answer: { status: 'none', items: [], facets: { brand: ['Bambu Lab', 'eSUN'], material: ['PLA', 'PETG'], finish: ['Matte'] } },
    change: () => {}, close: () => {},
  }) }));
  for (const option of ['Bambu Lab', 'eSUN', 'PLA', 'PETG', 'Matte', '#006655']) assert.ok(results.includes(option));
  assert.match(results, /type="checkbox"/);
  assert.match(results, /data-visual-verdict="none"/);
});

test('HEX entry expands shorthand, preserves zeroes and rejects malformed, alpha and CSS inputs', () => {
  for (const [raw, hex] of [[' #0fa ', '#00FFAA'], ['f00', '#FF0000'], ['00aa9B', '#00AA9B'],
    ['＃ｆ００', '#FF0000'], ['#ffffff', '#FFFFFF'], ['#000000', '#000000']]) {
    assert.equal(normaliseHex(raw), hex);
  }
  for (const value of ['', '#', 'red', '##abc', '#GGG', '#aaaa', '#112233ff', '#ab cd', 'rgb(0,0,0)', 'url(https://example.invalid)']) {
    assert.equal(normaliseHex(value), null);
  }
});

test('colour requests contain only the swatch, selected filters and optional continuation', async () => {
  const original = globalThis.fetch;
  const requests: RequestInit[] = [];
  globalThis.fetch = async (uri, init) => {
    assert.equal(uri, '/api/search/visual/colour');
    requests.push(init!);
    return Response.json({ status: 'similar', items: [], next_cursor: 'opaque' });
  };
  try {
    const signal = new AbortController().signal;
    const filters = { brand: 'eSUN', available: true };
    const first = await searchColour('#AB12FF', filters, signal);
    await searchColour('#AB12FF', filters, signal, first.next_cursor!);
    assert.deepEqual(requests.map(r => JSON.parse(String(r.body))), [
      { hex: '#AB12FF', filters }, { hex: '#AB12FF', filters, cursor: 'opaque' },
    ]);
    assert.ok(requests.every(r => r.cache === 'no-store' && r.method === 'POST' && r.mode === 'same-origin'));
  } finally { globalThis.fetch = original; }
});
