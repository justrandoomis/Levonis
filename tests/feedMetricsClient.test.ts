import { test } from 'node:test';
import assert from 'node:assert/strict';
import { forgetFeedMetrics, trackFeedLoad } from '../src/components/community/feed/feedMetrics';
import { clearApiSessionRequests } from '../src/lib/api';

test('client never batches across sessions, without consent or for guests; deduplicates within a bounded queue', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const privacy = { globalPrivacyControl: false, doNotTrack: '0' };
  const page = new EventTarget();
  const requests: Array<{ events: Array<{ token: string; loadMs: number }> }> = [];
  for (const [key, value] of [['window',page],['navigator',privacy]] as const) {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (prior) Object.defineProperty(globalThis, key, prior);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    assert.equal(url, '/api/community/feed/events');
    assert.equal(options.referrerPolicy, 'no-referrer');
    assert.equal(options.credentials, 'same-origin');
    requests.push(JSON.parse(String(options.body)));
    return new Response();
  });
  const token = crypto.randomUUID();
  trackFeedLoad('guest', token, 500);
  trackFeedLoad('first', undefined, 500);
  privacy.doNotTrack = '1';
  trackFeedLoad('first', token, 500);
  privacy.doNotTrack = '0';
  privacy.globalPrivacyControl = true;
  trackFeedLoad('first', token, 500);
  privacy.globalPrivacyControl = false;
  t.mock.timers.tick(3100);
  assert.equal(requests.length, 0);

  trackFeedLoad('first', token, 500);
  clearApiSessionRequests();
  t.mock.timers.tick(3100);
  assert.equal(requests.length, 0, 'the former account cannot be sent under the new cookie');
  trackFeedLoad('second', token, 100);
  forgetFeedMetrics();
  t.mock.timers.tick(3100);
  assert.equal(requests.length, 0, 'opting out discards pending receipts');

  const other = crypto.randomUUID();
  trackFeedLoad('second', other, 300);
  trackFeedLoad('second', other, 300);
  t.mock.timers.tick(2999);
  assert.equal(requests.length, 0);
  t.mock.timers.tick(1);
  assert.deepEqual(requests[0], { events: [{ token: other, loadMs: 300 }] });
  for (let i = 0; i < 12; i++) trackFeedLoad('second', crypto.randomUUID(), 50);
  assert.equal(requests[1].events.length, 12);
  trackFeedLoad('second', token, 123);
  page.dispatchEvent(new Event('pagehide'));
  assert.deepEqual(requests[2], { events: [{ token, loadMs: 123 }] });
  forgetFeedMetrics();
});
