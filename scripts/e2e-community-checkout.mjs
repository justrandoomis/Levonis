#!/usr/bin/env node
/** Local Vite fixture only. No live API, wallet or external navigation. */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
const origin = process.env.VITE_ORIGIN || 'http://127.0.0.1:4191';
const out = process.env.OUT_DIR;
if (out) await mkdir(out, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined });
try {
  for (const [lang, width] of [['ar', 360], ['en', 390], ['ar', 1280]]) {
    const page = await browser.newPage({ viewport: { width, height: width < 640 ? 800 : 900 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.setDefaultTimeout(90000);
    const checkLayout = async (screen) => {
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      assert.ok(overflow <= 0, `${screen} overflows by ${overflow}px`);
      assert.deepEqual(errors, []);
      if (out) await page.screenshot({ path: `${out}/${screen}-${lang}-${width}.png`, fullPage: true });
    };
    await page.goto(`${origin}/tests/browser/delivery.html?lang=${lang}&view=cart&state=shared`, { waitUntil: 'domcontentloaded', timeout: 120000 });
    const selectors = page.locator('[data-cart-store] input[type=checkbox]');
    await selectors.first().waitFor();
    assert.equal(await selectors.count(), 2);
    await checkLayout('cart');
    await selectors.first().uncheck();
    await selectors.last().uncheck();
    const checkout = page.locator('button.lv-button-primary');
    assert.ok(await checkout.isDisabled());
    await selectors.first().check();
    await selectors.last().check();
    await checkout.click();
    await page.locator('[data-store-delivery]').waitFor();
    assert.equal(await page.locator('[data-delivery-state]').count(), 2);
    await page.locator('[data-checkout-refund]').waitFor();
    assert.ok((await page.locator('[data-checkout-refund]').innerText()).includes(lang === 'ar' ? 'عمولة' : 'fee'));
    await checkLayout('checkout-start');
    const coupon = page.locator('[data-store-coupon] summary');
    const code = page.locator('#store-coupon-code');
    assert.ok(await code.isHidden());
    await coupon.click();
    assert.ok(await code.isVisible());
    await coupon.click();
    assert.ok(await code.isHidden());
    const choice = (key, plan) => page.locator(`[data-store-payment="${key}"] input[data-payment-choice="${plan}"]`);
    assert.equal(await choice('store:s1', 'direct').count(), 0);
    assert.equal(await choice('product:p2', 'delivery').count(), 0);
    assert.ok(await choice('store:s1', 'full').isChecked());
    assert.ok(await choice('product:p2', 'full').isChecked());
    const choose = async (key, plan) => {
      await choice(key, plan).click();
      await page.locator(`[data-store-payment="${key}"] input[data-payment-choice="${plan}"]:checked:enabled`).waitFor();
    };
    await choose('store:s1', 'quarter');
    await choose('product:p2', 'half');
    await choose('product:p2', 'direct');
    await choose('store:s1', 'full');
    await choose('store:s1', 'delivery');
    await choose('product:p2', 'fixed');
    assert.ok(await choice('store:s1', 'delivery').isChecked());
    await checkLayout('checkout');
    await page.locator('button.lv-button-primary:enabled').click();
    const orders = page.locator('[data-store-checkout-order]');
    await orders.first().waitFor();
    assert.equal(await orders.count(), 2);
    assert.deepEqual(await page.evaluate(() => window.finalStorePayment), { 'store:s1': 'delivery', 'product:p2': 'fixed' });
    assert.equal(await page.evaluate(() => window.finalStoreDebit), 5250);
    assert.equal(await orders.last().getAttribute('href'), '/orders/ORD-s2');
    await checkLayout('orders');
    console.log(`OK ${lang} at ${width}px: cart, checkout, order tracking`);
    await page.close();
  }
} finally {
  await browser.close();
}
