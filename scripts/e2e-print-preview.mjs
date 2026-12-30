/**
 * Against a local Vite fixture only. Chromium draws the real WebGL scene.
 * The XR shim exercises clicks, reference spaces, placement and stereo, not
 * physical tracking, headset calibration or permissions on an actual device.
 */
import { strict as assert } from 'node:assert';
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH || undefined,
  args: ['--enable-unsafe-swiftshader'],
});
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  await page.addInitScript(() => {
    const stats = window.testXr = { modes: [], frames: [], hits: 0, placed: false };
    window.XRWebGLLayer = class {
      framebuffer = null;
      getViewport(view) {
        stats.frames.push(view.eye);
        return { width: 128, height: 128, x: view.eye === 'right' ? 128 : 0, y: 0 };
      }
    };
    const matrix = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    const transform = { inverse: { matrix }, matrix, position: { x: 0, y: 0, z: 0 } };
    for (const type of [WebGLRenderingContext, WebGL2RenderingContext]) {
      type.prototype.makeXRCompatible = async () => undefined;
    }
    Object.defineProperty(navigator, 'xr', {
      configurable: true,
      value: {
        isSessionSupported: async () => true,
        requestSession: async (mode, options) => {
          stats.modes.push([mode, options.requiredFeatures]);
          const session = new EventTarget();
          stats.session = session;
          let sent = false;
          session.requestReferenceSpace = async type => type;
          session.requestHitTestSource = async ({ space }) => {
            if (space !== 'viewer') throw new Error('camera ray required');
            return { cancel() {} };
          };
          session.updateRenderState = () => {};
          session.requestAnimationFrame = (draw) => {
            if (sent) return;
            sent = true;
            requestAnimationFrame(time => {
              draw(time, {
                getViewerPose: () => ({ views: (mode === 'immersive-ar' ? ['camera'] : ['left', 'right'])
                  .map(eye => ({ eye, transform, projectionMatrix: matrix })) }),
                getHitTestResults: () => {
                  stats.hits++;
                  return [{ getPose: () => ({ transform }) }];
                },
              });
              session.dispatchEvent(new Event('select'));
              stats.placed = true;
            });
          };
          session.end = async () => session.dispatchEvent(new Event('end'));
          return session;
        },
      },
    });
  });
  for (const view of ['viewer-full', 'chat-model']) {
    const prefix = `http://127.0.0.1:${process.env.PORT || '4292'}`;
    await page.goto(`${prefix}/tests/browser/print-requests-v2.html?view=${view}&lang=ar&mesh=1`, { timeout: 120000 });
    if (view === 'chat-model') await page.locator('[aria-haspopup="dialog"]').click();
    await page.locator('[data-viewer="ready"]').waitFor();
    assert.match(await page.locator('[data-viewer-field="dimensions"]').innerText(), /82\.4 × 64\.0 × 41\.2/);
    for (const button of ['grid', 'wireframe', 'reset', 'ar', 'vr']) {
      await page.locator(`[data-viewer="${button}"]`).click();
      if (button === 'ar' || button === 'vr') {
        await page.waitForFunction(() => window.testXr.placed);
        await page.evaluate(() => { window.testXr.placed = false; return window.testXr.session.end(); });
      }
    }
    const result = await page.evaluate(() => {
      const { modes, frames, hits } = window.testXr;
      return { modes, frames, hits };
    });
    assert.deepEqual(result.frames, ['camera', 'left', 'right']);
    assert.deepEqual(result.modes.map(m => m[0]), ['immersive-ar', 'immersive-vr']);
    assert.deepEqual(result.modes[0][1], ['hit-test']);
    assert.equal(result.hits, 1);
    if (view === 'chat-model') {
      await page.keyboard.press('Escape');
      await page.locator('dialog').waitFor({ state: 'detached' });
    }
    console.log(view, 'passed', result);
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
