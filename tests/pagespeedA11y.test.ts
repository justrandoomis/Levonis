/**
 * WHAT LIGHTHOUSE'S ACCESSIBILITY SECTION FAILED, AND WHAT KEEPS IT FIXED
 * (PageSpeed round 2026-12-13). Each one was a real reader's problem, not a
 * score: a nameless link, an 8 px tap target, a heading outline that jumps
 * levels, a file input with no name, a name that leaves out what is printed.
 * Read from the source, the way tests/winterAnimations.test.ts reads the hero.
 *
 * Run: node --import tsx --test tests/pagespeedA11y.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('a hero slide whose words are in its art is still a NAMED link, in the reader\'s language', () => {
  const slide = read('src/components/home/HeroSlide.tsx');
  assert.match(slide, /const name = hasText \|\| cta \? undefined : label;/, 'words on the slide name it; otherwise its place');
  assert.equal((slide.match(/aria-label=\{name\}/g) ?? []).length, 2, 'both link kinds (in-app and outside) carry it');
  const hero = read('src/components/home/Hero.tsx');
  assert.match(hero, /label=\{loc\(`إعلان \$\{i \+ 1\} من \$\{count\}`, `Banner \$\{i \+ 1\} of \$\{count\}`, `ڕیکلامی \$\{i \+ 1\} لە \$\{count\}`\)\}/);
});

test('the hero dots are 24 px targets with the 8 px dot drawn inside, and pause/play speak the page\'s language', () => {
  const hero = read('src/components/home/Hero.tsx');
  const dot = hero.match(/data-hero-dot=\{i\}\s*className="([^"]+)"/)?.[1] ?? '';
  assert.match(dot, /\bsize-6\b/, 'the button is the 24×24 hit area');
  assert.match(hero, /<span\s+aria-hidden="true"\s+className=\{`rounded-full transition-all \$\{\s*i === index \? 'w-6 h-2 bg-white' : 'w-2 h-2/);
  assert.doesNotMatch(hero, /aria-label=\{playing \? 'Pause' : 'Play'\}/);
});

test('every heading outline steps one level at a time where the cards are <h3>', () => {
  for (const page of ['src/pages/Products.tsx', 'src/pages/Offers.tsx']) {
    assert.match(read(page), /<h2 className="sr-only">\{loc\('قائمة المنتجات', 'Product list', 'لیستی بەرهەمەکان'\)\}<\/h2>/, page);
  }
  assert.match(read('src/components/catalog/CategoryRowBanners.tsx'), /<h2 id=\{id\} className="sr-only">\s*\{label\}\s*<\/h2>/);
  assert.match(read('src/components/product/Section.tsx'), /<h2>\s*<button/, 'the accordion pattern: its button inside a heading');
  assert.doesNotMatch(read('src/pages/Product.tsx'), /<h4/, 'no h4 straight under a section');
  assert.doesNotMatch(read('src/components/product/ProductKnowledgeTabs.tsx'), /<h4/, 'nor in the knowledge blocks (desktop)');
});

test('the calculator\'s file input has a name and is not an invisible tab stop', () => {
  const tools = read('src/pages/Tools.tsx');
  assert.match(tools, /type="file"\s*accept=\{ACCEPT\}\s*aria-label=\{s\.pick\}\s*tabIndex=\{-1\}/);
});

test('a control\'s name contains what it prints (label-content-name-mismatch)', () => {
  assert.match(read('src/components/auth/AuthBrand.tsx'), /<Link to="\/" className="lv-brand__link">/, 'named by its printed words');
  assert.match(read('src/components/auth/AuthShell.tsx'), /aria-label=\{`\$\{short\} \$\{name\}`\}/);
  assert.doesNotMatch(read('src/pages/Offers.tsx'), /aria-label=\{`\$\{nameOf/);
});

test('small text on the sale chip and the games hub meets 4.5:1', () => {
  assert.match(read('src/components/ui/OfferBadge.tsx'), /sale: 'bg-rose-600 text-chalk'/);
  assert.match(read('src/index.css'), /--color-chalk: #fff;/, 'chalk is pure white: snow (#f2f3f5) reads 4.07:1 on rose-600');
  const games = read('src/pages/Games.tsx');
  assert.doesNotMatch(games, /text-zinc-500/);
  assert.doesNotMatch(games, /min-h-\[56px\] opacity-60/, 'no row faded below contrast by opacity');
});
