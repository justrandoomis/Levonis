/**
 * Structural regressions for the shared UI architecture.
 *
 * This repository intentionally has no browser DOM runner. These assertions
 * pin the layout contracts that previously failed only on small phones: a
 * portalled layer contract, one viewport owner, in-flow composers and a
 * canonical selected-state primitive. Visual behavior is still verified in
 * the browser before deployment.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('the dark system is semantic and selection uses a small cue rather than a gold flood', () => {
  const css = read('src/index.css');
  assert.match(css, /--color-canvas:\s*#0b0c0f/);
  assert.match(css, /--color-surface-raised:/);
  assert.match(css, /--color-text-secondary:/);
  assert.match(css, /--color-success:/);
  assert.match(css, /--color-warning:/);
  assert.match(css, /--color-danger:/);
  assert.match(css, /\.lv-choice\[aria-pressed='true'\]/);
  assert.doesNotMatch(css, /\.lv-choice\[aria-pressed='true'\][\s\S]{0,300}background-color:\s*var\(--color-gold\)/);
  // Selection is a press (docs/DECISIONS.md row 207, amended by the clay polish):
  // the chosen option sinks in, and ONE secondary cue says which — a straight gold
  // bar on the inline-start edge (logical, so one rule serves RTL and LTR), or the
  // option's own check where it has one. Never all three.
  assert.match(
    css,
    /\.lv-choice\[data-selected='true'\] \{[^}]*box-shadow:\s*var\(--clay-press\);/,
    'the selected lv-choice is pressed in'
  );
  assert.match(
    css,
    /\.lv-choice:is\(\[aria-pressed='true'\], \[aria-checked='true'\], \[data-selected='true'\]\)::before \{[^}]*inset-inline-start:\s*0;[^}]*background-color:\s*var\(--color-gold\);/,
    'the selected lv-choice has its gold start bar, on the logical start edge'
  );
  assert.match(css, /\.lv-choice:has\(\.lv-choice-mark\)::before \{ content: none; \}/, 'an option with a check shows the bar too (three cues)');
  assert.doesNotMatch(css, /\[dir='rtl'\] \.lv-choice\[/, 'a physical RTL copy of the selection is back');
  // No border swap on selection: one cue fewer (the press carries it).
  assert.doesNotMatch(css, /\.lv-choice\[data-selected='true'\] \{[^}]*border-color/);
});

test('product variants and availability modes share the restrained accessible choice primitive', () => {
  const product = read('src/pages/Product.tsx');
  assert.match(product, /className="lv-choice[^\n]+"/);
  /**
   * The two order-type buttons are pinned by their ROLE, not by the exact
   * boolean that drives them. This used to assert `aria-pressed={wantPreorder}`
   * verbatim, which made the accessible state un-improvable: teaching the
   * pressed state to account for a CLOSED mode (a sold-out direct sale is
   * disabled, and must not also read as pressed) failed a test about design
   * primitives. What matters, and what is asserted, is that each one is a
   * `lv-choice` carrying `aria-pressed` and `disabled`.
   */
  for (const type of ['direct_sale', 'pre_order']) {
    const button = new RegExp(
      `data-order-type="${type}"[\\s\\S]{0,400}?className="lv-choice`,
      ''
    );
    assert.match(product, button, `the ${type} button is a lv-choice`);
  }
  assert.match(product, /disabled=\{!directUsable\}[\s\S]{0,200}aria-pressed=\{/);
  assert.match(product, /disabled=\{!preUsable\}[\s\S]{0,200}aria-pressed=\{/);
  assert.match(product, /<SafeImage[\s\S]{0,500}lv-choice-mark/);
  assert.doesNotMatch(product, /border-gold\s+bg-gold\/15\s+text-gold/);
});

test('language sheet and modal layers use portals and one documented stack', () => {
  const overlay = read('src/components/ui/Overlay.tsx');
  const header = read('src/components/Header.tsx');
  assert.match(overlay, /UI_LAYERS/);
  assert.match(overlay, /export \{ UI_LAYERS, overlayLayer \} from '\.\/overlayLayers'/);
  assert.match(read('src/components/ui/overlayLayers.ts'), /export function overlayLayer/);
  assert.match(overlay, /visualViewport/);
  assert.match(overlay, /document\.getElementById\('main-scroll-container'\)/);
  assert.match(overlay, /createPortal\([\s\S]+document\.body/);
  // The globe opens the «المظهر واللغة والعملة» sheet now (tests/langThemeSheet.test.ts);
  // that sheet is the same portal-and-stack primitive.
  assert.match(header, /<LangThemeButton\b/);
  assert.match(read('src/components/LangThemePanel.tsx'), /<Sheet[\s\S]{0,300}testId="lang-theme-sheet"/);
});

test('a modal hides the persistent nav and every legacy sheet is lifted above app chrome', () => {
  const css = read('src/index.css');
  const nav = read('src/components/BottomNav.tsx');
  const overlay = read('src/components/ui/Overlay.tsx');
  assert.match(nav, /data-bottom-nav/);
  assert.match(css, /data-overlay-open='true'[\s\S]{0,100}\[data-bottom-nav\]/);
  assert.match(read('src/components/ui/overlayLayers.ts'), /z < UI_LAYERS\.overlay/);
  assert.match(overlay, /pb-\[env\(safe-area-inset-bottom\)\]/);
});

test('checkout owns a reachable dynamic viewport and centers its meaningful loader', () => {
  const checkout = read('src/pages/Checkout.tsx');
  const app = read('src/App.tsx');
  assert.match(app, /h-\[100dvh\]\s+min-h-0/);
  assert.match(checkout, /data-testid="checkout-loading"/);
  assert.match(checkout, /grid h-full min-h-0 w-full flex-1 place-items-center/);
  assert.match(checkout, /Preparing checkout…/);
  assert.match(checkout, /data-checkout-viewport/);
  assert.match(checkout, /h-full min-h-0 w-full overflow-y-auto/);
});

test('merchant checkout uses the same reachable viewport, choices, and in-flow action bar', () => {
  const checkout = read('src/pages/StoreCheckout.tsx');
  assert.match(checkout, /h-full min-h-0 bg-canvas[^\n]+flex flex-col/);
  assert.match(checkout, /min-h-0 flex-1 overflow-y-auto/);
  assert.match(checkout, /aria-pressed=\{addressId === a\.id\}/);
  // Payment is NOT a choice here and must not be dressed as one: a community
  // order is prepaid from the wallet (tests/merchantCartSeparation.test.ts),
  // so there is no pressed state to render — only a balance and, when it is
  // short, the one action that changes the answer.
  assert.doesNotMatch(checkout, /Cash on delivery/);
  assert.doesNotMatch(checkout, /payWithWallet/);
  assert.match(checkout, /wallet_covers/);
  assert.match(checkout, /htmlFor="store-coupon-code"/);
  assert.doesNotMatch(checkout, /className="[^"]*fixed bottom-0[^"]*"/);
});

test('support and direct chat keep suggestions and the final message above an in-flow composer', () => {
  // The conversation is three files since row 390: the page stacks the lines over the composer, both in flow.
  const conversation = ['src/pages/Chat.tsx', 'src/components/chat/thread/ThreadList.tsx', 'src/components/chat/thread/Composer.tsx'].map(read).join('\n');
  const page = read('src/pages/Chat.tsx');
  assert.ok(page.indexOf('<ThreadList') > 0 && page.indexOf('<ThreadList') < page.search(/<Composer\s/), 'the composer comes after the lines');
  for (const source of [read('src/pages/Support.tsx'), conversation]) {
    assert.match(source, /data-(?:support|chat)-messages|data-support-conversation/);
    assert.match(source, /data-(?:support|chat)-suggestions/);
    assert.match(source, /data-(?:support|chat)-composer/);
    assert.match(source, /min-h-0 flex-1 overflow-y-auto|flex-1 min-h-0 overflow-y-auto/);
    assert.doesNotMatch(source, /className="[^"]*fixed bottom-0[^"]*"/);
  }
});

test('important support fields have visible labels and field-local errors', () => {
  const support = read('src/pages/Support.tsx');
  assert.match(support, /<label htmlFor="support-ticket-subject"/);
  assert.match(support, /aria-describedby=\{fieldErrors\.subject/);
  assert.match(support, /id="support-ticket-subject-error" role="alert"/);
  assert.match(support, /<label htmlFor="support-ticket-message"/);
});

test('addresses and settings group rows with restrained shared surfaces', () => {
  const addresses = read('src/pages/Addresses.tsx');
  const settings = read('src/pages/Settings.tsx');
  assert.match(addresses, /lv-surface divide-y divide-border-subtle[^\n]+data-address-list/);
  assert.match(settings, /<SectionCard title=\{s\.secAccount\}/);
  assert.match(settings, /<SectionCard title=\{s\.secPrefs\}/);
  assert.match(settings, /lv-surface overflow-hidden divide-y/);
  assert.doesNotMatch(settings, /border-gold bg-gold\/15 text-gold/);
});

test('product purchase chrome uses measured header geometry and restrained secondary controls', () => {
  const product = read('src/pages/Product.tsx');
  assert.match(product, /new ResizeObserver\(update\)/);
  assert.match(product, /--app-header-height/);
  assert.match(product, /top:\s*'calc\(var\(--app-header-height, 68px\) \+ 0\.75rem\)'/);
  assert.match(product, /data-extended-warranty/);
  assert.match(product, /aria-expanded=\{warrantyOpen\}/);
  assert.match(product, /<Note tone="zinc" compact animate=\{false\}/);
  assert.match(product, /border-s-2 border-gold\/55/);
  assert.doesNotMatch(product, /data-extended-warranty[^>]*bg-gold/);
});

test('profile shortcuts keep compact artwork inside accessible hit targets', () => {
  const profile = read('src/components/profile/ProfileIconGrid.tsx');
  const page = read('src/pages/Profile.tsx');
  assert.match(profile, /min-h-\[44px\]/);
  assert.match(profile, /<item\.icon className="h-\[18px\] w-\[18px\]" strokeWidth=\{1\.7\}/);
  assert.match(profile, /aria-label=\{item\.label\}/);
  assert.match(page, /data-profile-header/);
  assert.match(page, /data-profile-username/);
  assert.match(page, /dir="auto" title=\{displayName\}/);
  assert.doesNotMatch(page, /displayName\.slice|displayName\.substring/);
});

test('cart keeps compact rows and puts warranty choices in a mobile-safe sheet', () => {
  const cart = read('src/pages/Cart.tsx');
  assert.match(cart, /overflow-x-clip/);
  assert.match(cart, /data-cart-item-image/);
  assert.match(cart, /data-cart-item-title/);
  assert.match(cart, /text-\[13px\][^\n]+font-medium/);
  assert.match(cart, /item\.variantLabel\s*\|\|/);
  assert.match(cart, /testId="cart-warranty-sheet"/);
  assert.match(cart, /max-h-\[min\(82dvh,42rem\)\]/);
  assert.match(cart, /overflow-y-auto overscroll-contain/);
  assert.match(cart, /env\(safe-area-inset-bottom\)/);
  assert.doesNotMatch(cart, /const \[warrantyOpen, setWarrantyOpen\]/);
});
