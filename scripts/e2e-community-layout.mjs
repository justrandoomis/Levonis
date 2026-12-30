/** Local layout and interaction checks. All network reads stay on a Vite fixture server. */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
const base = new URL(process.env.REQUEST_URL || 'http://127.0.0.1:4191/tests/browser/request.html');
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
const out = process.env.OUT_DIR;
const failures = [];
try {
  if (out) await mkdir(out, { recursive: true });
  const sizes = (process.env.WIDTHS || '390,1200,360,768').split(',').map(Number);
  for (const width of sizes) {
    const lang = width === 360 ? 'ckb' : width === 768 ? 'en' : 'ar';
    const theme = width === 360 || width === 1200 ? 'light' : 'dark';
    const page = await browser.newPage({ viewport: { width, height: 882 }, reducedMotion: 'reduce' });
    page.setDefaultTimeout(120000);
    page.setDefaultNavigationTimeout(120000);
    page.on('pageerror', err => failures.push(err.message));
    page.on('requestfailed', request => {
      if (request.resourceType() === 'script' && new URL(request.url()).origin === base.origin && request.failure()?.errorText !== 'net::ERR_ABORTED') {
        failures.push('Script failed to load ' + request.url());
      }
    });
    let editing = false;
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== base.origin) return route.abort();
      // Auth may be primed before the editor fixture installs its fetch stub.
      if (editing && url.pathname === '/api/auth/me') {
        return route.fulfill({ json: { success: true, user: { id: 'print-buyer', name: 'Sara', role: 'customer' } } });
      }
      if (url.pathname.startsWith('/api/')) return route.fulfill({ status: 200, json: {} });
      return route.continue();
    });
    async function snap(name) {
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(640);
      const required = { offers: '[data-offer-accept="off_1"]', pay: '[data-payment-choice="quarter"]:checked' }[name];
      if (required) {
        await page.waitForFunction(selector => {
          const target = document.querySelector(selector);
          if (!target?.getBoundingClientRect().width) return false;
          for (let parent = target.parentElement; parent; parent = parent.parentElement) {
            if (Number(getComputedStyle(parent).opacity) < 0.95) return false;
          }
          return true;
        }, required);
      }
      if (out) await page.screenshot({ path: out + '/' + name + '-' + width + '.png' });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      if (overflow > 1) failures.push(name + ' at ' + width + ' overflows by ' + overflow + 'px');
    }
    const goto = async (file, extra) => page.goto(new URL(file+'.html?lang='+lang+'&theme='+theme+'&'+extra,base).href, {waitUntil:'commit'});
    await goto('community-home','viewer=customer');
    await page.locator('[data-community-featured]').first().waitFor();
    await snap('home');
    await page.locator('[data-community-search]').first().focus();
    await page.locator('[data-community-search]').first().fill('dragon');
    await page.locator('[data-search-panel]').first().waitFor();
    await snap('search');
    const bar = await page.locator('[data-community-search]').first().boundingBox();
    const results = await page.locator('[data-search-panel]').first().boundingBox();
    assert.ok(results && bar && results.y >= bar.y + bar.height - 1, 'Keep the search box above the results at ' + width);
    await page.keyboard.press('Escape');
    await page.locator('[data-search-panel]').first().waitFor({ state: 'hidden' });
    await goto('request','viewer=customer&choices=all');
    await page.locator('[data-offer-accept="off_1"]').waitFor();
    await snap('offers');
    await page.locator('[data-offer-accept="off_1"]').click();
    await page.locator('[data-offer-continue="off_1"]').click();
    await page.locator('[data-payment-choice="quarter"]').check();
    await page.locator('[data-accept-address]').waitFor();
    await snap('pay');
    await goto('request','viewer=guest&awarded=1');
    await page.locator('[data-public-decision]').waitFor();
    await snap('awarded');
    editing = true;
    await goto('print-requests-v2','view=new&customer=1&step=1');
    await page.locator('[data-editor-step="1"]').first().waitFor();
    await page.locator('#editor-title').waitFor();
    await snap('editor');
    console.log('Checked', width,lang,theme);
    await page.close();
  }
  assert.deepEqual(failures,[]);
} finally {
  await browser.close();
}
