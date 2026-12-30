/** Run against the local Vite request fixture. No live account or payments. */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
const base = process.env.REQUEST_URL || 'http://127.0.0.1:4191/tests/browser/request.html';
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
const out = process.env.OUT_DIR;
const errors = [];
async function capture(page, tag) {
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(550); // allow sheet and page transitions to settle before capture
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true, tag);
  if (out) await page.screenshot({ path: out + '/' + tag + '.png' });
}
try {
  if (out) await mkdir(out, { recursive: true });
  for (const width of [390, 1120]) {
    const page = await browser.newPage({ viewport: { width, height: 850 }, reducedMotion: 'reduce' });
    page.on('pageerror', (e) => errors.push(e.message));
    page.setDefaultTimeout(60000);
    page.setDefaultNavigationTimeout(100000);
    await page.route('**/*', (route) => new URL(route.request().url()).origin === new URL(base).origin ? route.continue() : route.abort());
    await page.goto(base + '?lang=ar&viewer=guest&awarded=1', { timeout: 100000 });
    const publicCard = page.locator('[data-public-decision]');
    await publicCard.waitFor();
    assert.match(await publicCard.innerText(), /Ali 3D/);
    assert.equal(await publicCard.locator('button').count(), 2);
    assert.equal(await page.locator('[data-offer-make], [data-offer-accept], [data-order-contact]').count(), 0);
    await capture(page, 'decision-' + width);
    await page.goto(base + '?lang=ar&viewer=customer&choices=all', { waitUntil: 'domcontentloaded' });
    await page.locator('[data-offer-accept="off_1"]').click();
    await page.locator('[data-offer-continue="off_1"]').click();
    const sheet = page.locator('[data-accept-sheet]');
    await sheet.locator('[data-payment-choice="full"]:checked').waitFor();
    assert.equal(await sheet.locator('[data-payment-choice]').count(), 6);
    for (const [plan, amount] of [['fixed', 6000], ['quarter', 5000], ['direct', 0], ['delivery', 2000], ['full', 20000], ['half', 10000]]) {
      await sheet.locator(`[data-payment-choice="${plan}"]`).check();
      const payment = sheet.locator(`[data-payment-plan="${plan}"]`);
      const paid = await payment.locator('[data-money]').first().innerText();
      assert.equal(Number(paid.replace(/[^0-9]/g, '')), amount);
    }
    const refundText = await page.locator('[data-accept-sheet] [data-payment-plan="half"]').innerText();
    assert.match(refundText, /١٫٧٪/);
    assert.match(refundText.replace(/[^0-9]/g, ''), /9830170/);
    await page.locator('[data-accept-address]').waitFor();
    await capture(page, 'payment-' + width);
    await page.locator('[data-accept-confirm]').click();
    await page.locator('[data-accept="changed"]').waitFor();
    assert.equal(await page.locator('[data-accept-total]').getAttribute('data-accept-total'), '20500');
    await page.locator('[data-accept-confirm]').click();
    await page.waitForFunction(() => window.__lab.acceptBodies.length === 2);
    const sent = await page.evaluate(() => window.__lab.acceptBodies);
    assert.deepEqual(sent.map((b) => b.expected_refund_iqd), [9830, 10076]);
    assert.deepEqual(sent.map((b) => [b.expected_total_iqd,b.payment_plan,b.address_id]), [[20000,'half','a1'],[20500,'half','a1']]);
    await page.goto(base + '?lang=ar&viewer=merchant', { waitUntil: 'domcontentloaded' });
    await page.locator('[data-offer-make]').click();
    await page.locator('[data-offer-price]').fill('18000');
    await page.locator('[data-offer-days]').fill('3');
    await page.locator('[data-offer-fee]').fill('2000');
    const composer = page.locator('[data-offer-composer]');
    assert.equal(await composer.locator('[data-payment-option="full"]').isDisabled(), true);
    for (const option of ['quarter', 'delivery', 'direct', 'fixed']) await composer.locator(`[data-payment-option="${option}"]`).check();
    await composer.locator('[data-payment-fixed]').fill('6000');
    await composer.locator('[data-payment-fixed]').blur();
    await capture(page, 'composer-' + width);
    await page.locator('[data-offer-save-draft]').click();
    await page.waitForFunction(() => window.__lab.offerBodies.length > 0);
    assert.deepEqual(await page.evaluate(() => window.__lab.offerBodies[0].payment_options), {
      plans: ['full', 'quarter', 'fixed', 'direct', 'delivery'], fixed_iqd: 6000,
    });
    console.log('PASS public decision, all six payment methods, changed price, saved address and merchant choices at', width);
    await page.close();
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
