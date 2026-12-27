#!/usr/bin/env node
/**
 * Run after npm run build:
 *   node --import tsx scripts/e2e-print-assistant.mjs
 * Playwright (or PLAYWRIGHT_MODULE) must be available. No server,
 * deployed store, credentials or network needed. All browser traffic for the reserved example.org hosts
 * goes to the built app and original Worker in this process. The only local
 * services are SQLite and the R2 test buckets.
 */
import './test-no-network.mjs';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, readFile, stat } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import worker from '../worker/index.ts';
import { hashPassword } from '../worker/lib/crypto.ts';
import { COMMUNITY_GATE_SETTING_KEY } from '../worker/lib/communityGate.ts';
import { asD1, memoryBucket, providerFetch } from '../tests/fixtures/app.ts';
import { seedW2E } from '../tests/fixtures/merchantW2E.ts';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
const dist = fileURLToPath(new URL('../dist/', import.meta.url));
const index = await readFile(resolve(dist, 'index.html'));
const out = process.env.OUT_DIR || resolve(tmpdir(), 'community-chat');
await mkdir(out, { recursive: true });
// *.test deliberately bypasses the app's cross-host authentication handoff.
const root = 'https://levonis.example.org';
const shop = 'https://ali3d.levonis.example.org';
const db = seedW2E();
const password = crypto.randomUUID();
// A new buyer can start a conversation before completing their profile.
db.prepare("UPDATE users SET password_hash=?, email_verified_at=datetime('now')").run(await hashPassword(password));
db.prepare('INSERT OR REPLACE INTO admin_settings (key,value) VALUES (?,?)')
  .run(COMMUNITY_GATE_SETTING_KEY, JSON.stringify({ open: true }));
const env = {
  DB: asD1(db), APP_ORIGIN: root, STORE_ROOT_DOMAIN: new URL(root).hostname,
  BUCKET: memoryBucket(), R2_PUBLIC: memoryBucket(), R2_PRIVATE: memoryBucket(),
};
const failures = [];
const tasks = new Set();
const execution = {
  waitUntil(promise) {
    const job = Promise.resolve(promise).catch(e => failures.push(e.message)).finally(() => tasks.delete(job));
    tasks.add(job);
  },
  passThroughOnException() {},
};
const settle = async () => { while (tasks.size) await Promise.all([...tasks]); };
const browser = await chromium.launch();
async function handle(route) {
  const request = route.request();
  const url = new URL(request.url());
  if (![root, shop].includes(url.origin)) return route.abort();
  if (!/^\/(api|files)\//.test(url.pathname)) {
    const file = resolve(dist, '.' + decodeURIComponent(url.pathname));
    if (file.startsWith(dist.endsWith(sep) ? dist : dist + sep) && (await stat(file).catch(() => null))?.isFile()) {
      return route.fulfill({ path: file });
    }
    if (request.isNavigationRequest()) return route.fulfill({ body: index, contentType: 'text/html' });
    return route.fulfill({ status: 404 });
  }
  const headers = new Headers(await request.allHeaders());
  headers.set('host', url.host);
  headers.set('cf-connecting-ip', '192.0.2.23');
  const response = await worker.fetch(new Request(url, {
    method: request.method(), headers, body: request.postDataBuffer() ?? undefined,
  }), env, execution);
  const result = Object.fromEntries(response.headers);
  if (response.headers.has('set-cookie')) result['set-cookie'] = response.headers.getSetCookie().join('\n');
  delete result['content-length'];
  const body = Buffer.from(await response.arrayBuffer());
  if (response.status >= 400) {
    const msg = [request.method(), url.pathname, response.status, body.toString().slice(0, 135)].join(' ');
    console.log(msg);
    if (response.status >= 500) failures.push(msg);
  }
  return route.fulfill({ status: response.status, headers: result, body });
}
const open = (page, url) => page.goto(url, { waitUntil: 'domcontentloaded' });
const chats = (page) => open(page, root + '/chats');
const pass = label => console.log('ok', ++passes, label);
let passes = 0;
let current;
const records = db.prepare('SELECT sender_id FROM chat_messages WHERE chat_id = ? ORDER BY rowid');
const senders = id => records.all(id).map(x => x.sender_id);

async function mobile(identifier) {
  const context = await browser.newContext({
    serviceWorkers: 'block', reducedMotion: 'reduce', viewport: { width: 390, height: 844 },
  });
  // Exercise the HTTP catch-up path. Never connect to a real Durable Object.
  await context.addInitScript(() => {
    Object.defineProperty(window, 'WebSocket', { value: undefined });
    localStorage.setItem('levonis.themeIntro.v1', JSON.stringify({ buyer: 'seen', owner: 'seen' }));
  });
  await context.route('**/*', async route => {
    try { await handle(route); }
    catch (e) {
      if (!/closed|aborted/i.test(e.message)) failures.push(e.message);
      await route.abort().catch(() => {});
    }
  });
  const page = await context.newPage();
  page.setDefaultTimeout(55000);
  page.on('pageerror', e => failures.push(e.message));
  if (identifier) {
    await open(page, root + '/auth');
    const status = await page.evaluate(async body => (await fetch('/api/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    })).status, { identifier, password });
    assert.equal(status, 200);
  }
  current = page;
  return page;
}

async function shot(page, id) {
  current = page;
  const overflow = await page.evaluate(async () => {
    await document.fonts.ready;
    return document.documentElement.scrollWidth - innerWidth;
  });
  assert.ok(overflow <= 1, id + ': horizontal overflow ' + overflow);
  // Open sheets hide the mascot and can pause its intro until they close.
  // Wait for it to settle only when it is part of the captured page.
  if (!(await page.locator('[data-sheet-body]:visible').count())) {
    await page.locator('.lv-app-intro[data-phase="loading"], .lv-app-intro[data-phase="travelling"]').waitFor({ state: 'hidden' });
  }
  await page.screenshot({ path: resolve(out, id + '.png'), animations: 'disabled' });
}

const submitted = (page, path) => page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === path);
async function compactActions(page, width) {
  const rects = await page.evaluate(() =>
    ['sellers', 'contact', 'assistant'].map(name => {
      const button = document.querySelector('[data-testid="chats-' + name + '"]');
      const { top, bottom, left, right, width, height } = button.getBoundingClientRect();
      return { name, top, bottom, left, right, width, height, clipped: button.scrollWidth > button.clientWidth + 1 };
    })
  );
  for (const r of rects) {
    const detail = width + 'px ' + JSON.stringify(r);
    assert.ok(r.width >= 44 && r.height >= 44 && r.height <= 60, detail);
    assert.ok(r.left >= 0 && r.right <= width && r.top >= 0 && !r.clipped, detail);
    assert.ok(Math.abs(r.top - rects[0].top) <= 1 && Math.abs(r.bottom - rects[0].bottom) <= 1, detail);
  }
  rects.sort((a, b) => a.left - b.left);
  assert.ok(rects[0].right <= rects[1].left && rects[1].right <= rects[2].left);
  pass('three compact, non-overlapping chat actions at ' + width + 'px');
}

// The scroll anchor precedes the container's padding. Check that the last
// answer, including its links, is actually visible above the composer.
async function lastReplyInView(page) {
  await page.waitForFunction(() => {
    const box = document.querySelector('[data-support-conversation]');
    const answer = box?.querySelector('[role="log"] > div:last-child');
    return answer && answer.getBoundingClientRect().bottom <= box.getBoundingClientRect().bottom + 1;
  });
}

async function askAssistant(page, question) {
  const field = page.locator('[data-support-composer] input');
  await field.fill(question);
  const answered = submitted(page, '/api/support/assistant');
  await field.press('Enter');
  const response = await answered;
  assert.ok(response.ok());
  assert.equal(response.request().postDataJSON().text, question);
  const { reply } = await response.json();
  assert.ok(reply.text?.trim());
  const latest = page.locator('[data-support-conversation] [role="log"] > div').last();
  await latest.getByText(reply.text, { exact: true }).first().waitFor();
  return latest;
}

try {
  const buyer = await mobile('sara');
  await chats(buyer);
  const sellers = buyer.locator('[data-testid="chats-sellers"]');
  await sellers.waitFor();
  await buyer.locator('[data-support-history]').waitFor();
  await shot(buyer, 'chat-center');
  await compactActions(buyer, 390);
  await sellers.click();
  const result = buyer.locator('[data-seller-id="m1"]');
  await buyer.locator('[data-seller-search]').fill('Ali');
  await result.waitFor();
  assert.equal(await buyer.locator('[data-seller-id="m2"]').count(), 0);
  await shot(buyer, 'chat-sellers');
  await result.click();
  await buyer.locator('[data-chat-input]').waitFor();
  const url = new URL(buyer.url());
  assert.equal(url.origin, root);
  assert.match(url.pathname, /^\/chat\/[^/]+$/);
  const id = decodeURIComponent(url.pathname.slice('/chat/'.length));
  assert.equal(db.prepare('SELECT store_id FROM chats WHERE id = ?').get(id).store_id, 's1');
  assert.deepEqual(senders(id), []);
  pass('buyer finds the store and opens an empty seller conversation without sending');

  await chats(buyer);
  const assistant = buyer.locator('[data-testid="chats-assistant"]');
  await assistant.click();
  const search = buyer.locator('[data-support-intent="product_search"]');
  const contact = buyer.locator('[data-support-seller]');
  await search.waitFor();
  await contact.waitFor();
  await shot(buyer, 'chat-bot');
  await contact.click();
  await buyer.locator('[data-seller-search]').waitFor();
  pass('assistant can hand off to the seller directory');
  await chats(buyer);
  await assistant.click();
  const answer = submitted(buyer, '/api/support/assistant');
  await search.click();
  const response = await answer;
  assert.ok(response.ok());
  const { reply: bot } = await response.json();
  assert.ok(bot.text?.trim());
  assert.deepEqual(senders(id), []);
  pass('assistant answers a product-search request without posting in the private thread');

  const counts = () => db.prepare(`
    SELECT (SELECT count(*) FROM chat_messages) AS messages,
           (SELECT count(*) FROM support_tickets) AS tickets,
           (SELECT count(*) FROM support_ticket_messages) AS replies,
           (SELECT count(*) FROM community_requests) AS jobs
  `).get();
  const beforeHelper = counts();
  await askAssistant(buyer, 'أريد أحچي ويا البائع @ali3d');
  await buyer.locator('[data-community-results]').filter({ hasText: 'Ali 3D' }).waitFor();
  await shot(buyer, 'helper-merchant');
  pass('an Iraqi Arabic question finds the public merchant by handle inside the assistant');
  const print = await askAssistant(buyer, 'أريد أطلب طباعة مجسم');
  await print.locator('[data-assist-print-preview]').waitFor();
  const follow = await askAssistant(buyer, 'ما عندي ملف');
  await follow.filter({ hasText: 'وصف' }).waitFor();
  await lastReplyInView(buyer);
  await shot(buyer, 'helper-request');
  const detailed = await askAssistant(buyer, 'أحتاج ٣ قطع بحجم ١٥ سم بمادة PLA');
  await detailed.filter({ hasText: 'العدد 3 · 15 سم · PLA' }).waitFor();
  await lastReplyInView(buyer);
  await shot(buyer, 'helper-details');
  await settle();
  assert.deepEqual(counts(), beforeHelper);
  assert.deepEqual(senders(id), []);
  pass('the assistant follows a print request without a file and creates no ticket, job or message');

  // The order page is also tested for an existing account.
  db.prepare("UPDATE users SET onboarding_state='done', profile_prompt_count=1, profile_prompt_at=datetime('now') WHERE id='buyer'").run();
  const preview = buyer.locator('[data-assist-print-preview]');
  await askAssistant(buyer, 'أريد أطبع حامل هاتف، ٣ قطع بلون أسود');
  await askAssistant(buyer, 'القياسات ١٥ × ٨ × ٤ سم PLA');
  await askAssistant(buyer, 'بغداد، توصيل، ميزانيتي ٢٥ ألف دينار');
  await askAssistant(buyer, 'غير العدد إلى ٥ قطع');
  await askAssistant(buyer, 'جهز الطلب للمراجعة');
  await preview.filter({ hasText: 'حامل هاتف' }).waitFor();
  await lastReplyInView(buyer);
  await shot(buyer, 'print-brief');
  await buyer.reload({ waitUntil: 'domcontentloaded' });
  await preview.filter({ hasText: '25,000' }).waitFor();
  await askAssistant(buyer, 'انشر الطلب');
  await preview.filter({ hasText: '150 × 80 × 40 mm' }).waitFor();
  assert.deepEqual(counts(), beforeHelper);
  pass('the private preview survives reload and a spoken request cannot publish');

  const base = '/api/marketplace/print/requests';
  const creating = submitted(buyer, base);
  await buyer.locator('[data-assist-print-review]').click();
  const created = await creating;
  const { request_id: rid, draft: job } = await created.json();
  assert.equal(created.status(), 201);
  assert.equal(job.assistant, true);
  assert.equal(job.state, 'draft');
  assert.equal(job.quantity, 5);
  assert.ok(!job.description.includes('تصميم'), 'the previous object needed a design, this one does not');
  assert.equal(job.budget_iqd, 25000);
  assert.equal(job.budget_visible, false);
  assert.equal(job.governorate, 'baghdad');
  assert.equal(job.delivery_pref, 'delivery');
  assert.ok(!job.description.includes('ميزانيتي') && !job.description.includes('ali3d'));
  const savedJob = () => db.prepare('SELECT state, title, description, updated_at FROM community_requests WHERE id=?').get(rid);
  assert.equal(counts().jobs, beforeHelper.jobs + 1);
  const stage = n => buyer.locator('[data-editor-step="' + n + '"]').waitFor();
  await stage(4);
  await buyer.locator('[data-review-private]').waitFor();
  await buyer.locator('[data-review-description]').filter({ hasText: 'حامل هاتف' }).waitFor();
  await buyer.locator('[data-editor-review-budget="hidden"]').waitFor();
  await buyer.locator('[data-review-card="specs"]').filter({ hasText: 'PLA' }).waitFor();
  await shot(buyer, 'print-review');
  await buyer.locator('[data-editor-review-budget="hidden"]').scrollIntoViewIfNeeded();
  await buyer.waitForTimeout(350);
  await shot(buyer, 'print-budget');
  assert.equal(savedJob().state, 'draft');
  pass('one private job opens directly in review, corrected quantity and hidden budget intact');

  const publish = buyer.locator('[data-editor="publish"]');
  const approve = buyer.locator('[data-confirm-action]');
  const approvals = [];
  buyer.on('request', req => {
    if (new URL(req.url()).pathname === base + '/' + rid + '/publish') approvals.push(req.postDataJSON());
  });
  await publish.click();
  await approve.waitFor();
  await buyer.getByRole('button', { name: 'الرجوع للمراجعة', exact: true }).click();
  await approve.waitFor({ state: 'hidden' });
  assert.equal(approvals.length, 0);
  assert.equal(savedJob().state, 'draft');
  pass('cancel keeps the request private and sends no publish request');

  await buyer.locator('[data-review-hero]').click();
  await stage(1);
  const title = 'طباعة حامل هاتف للمكتب';
  await buyer.locator('#editor-title').fill(title);
  await buyer.locator('[data-editor="primary"]').click();
  await stage(2);
  assert.equal(await buyer.locator('[data-editor-card="quantity"] input').inputValue(), '5');
  await shot(buyer, 'print-edit');
  await buyer.locator('[data-editor="primary"]').click();
  await stage(3);
  await buyer.locator('[data-editor="primary"]').click();
  await stage(4);
  await buyer.locator('[data-review-hero]').filter({ hasText: title }).waitFor();
  assert.equal(savedJob().title, title);
  assert.equal(approvals.length, 0);
  const stamp = savedJob().updated_at;
  await publish.click();
  await approve.waitFor();
  await buyer.waitForTimeout(600); // Let the confirmation sheet finish opening for the screenshot.
  await buyer.screenshot({ path: resolve(out, 'print-consent.png') });
  assert.equal(savedJob().state, 'draft');
  const publishing = submitted(buyer, base + '/' + rid + '/publish');
  await approve.click();
  const published = await publishing;
  assert.equal(published.status(), 200);
  assert.deepEqual(approvals, [{ approved_updated_at: stamp }]);
  await buyer.waitForURL(url => url.pathname === '/requests/' + rid);
  await settle();
  assert.equal(savedJob().state, 'open');
  assert.equal(savedJob().title, title);
  assert.equal(counts().jobs, beforeHelper.jobs + 1);
  pass('only explicit approval publishes once, with the edited title and latest reviewed stamp');

  await chats(buyer);
  await sellers.waitFor();
  await buyer.setViewportSize({ width: 320, height: 820 });
  await shot(buyer, 'chat-small');
  await compactActions(buyer, 320);
  await buyer.setViewportSize({ width: 1280, height: 900 });
  await shot(buyer, 'chat-desktop');
  await settle();
  assert.deepEqual(failures, []);
  assert.equal(providerFetch.attempts.length, 0);
  pass('no external providers, page errors or background failures');
} catch (error) {
  console.error(current?.url(), failures.slice(0, 4));
  if (current) await current.screenshot({ path: resolve(out, 'chat-diagnostic.png') }).catch(() => {});
  throw error;
} finally {
  await browser.close();
  await settle();
  db.close();
}
