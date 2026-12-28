import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import BarcodeFormat from '@zxing/library/esm/core/BarcodeFormat';
import QRCodeWriter from '@zxing/library/esm/core/qrcode/QRCodeWriter';
import { blank, drawModules, code128Modules, ean13Modules, type Luma } from './fixtures/barcodeImages';
import { productCode } from '../src/components/search/visualCode';
import { readRegion, readCodes } from '../src/components/search/visualBarcode';
import { readPhoto, stillType } from '../src/components/search/visualImage';
import { neighbourhood, pixelAt, rotateBox, selection, viewport } from '../src/components/search/visualGeometry';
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
