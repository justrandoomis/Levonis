/**
 * «مهرجان الشتاء» — the story and the hero MOVE (owner, 2026-12-07; DECISIONS row 386).
 *
 * The store scrolls inside <main id="main-scroll-container">. A scroll event on an element does not bubble, so a
 * plain window listener never hears it: the story was live for a day with every offer buried under its snow.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

test('the story hears the store’s own scroller: capture on, capture off', () => {
  assert.match(read('src/App.tsx'), /<main id="main-scroll-container"[^>]*overflow-y-auto/);
  const story = read('src/components/home/WinterStory.tsx');
  assert.match(story, /addEventListener\('scroll', onScroll, \{ passive: true, capture: true \}\)/);
  const removed = story.match(/removeEventListener\('scroll', onScroll[^)]*\)/g) ?? [];
  assert.equal(removed.length, 2);
  for (const r of removed) assert.match(r, /, true\)$/, 'a capture listener is only removed with capture');
});

test('the snow is the end of the page: no fade to the canvas, the clearance and the scrim follow', () => {
  const story = read('src/components/home/WinterStory.tsx');
  assert.match(story, /#main-scroll-container:has\(\.ws-root\)>\[data-nav-clearance\]\{background:/);
  assert.match(story, /:root:has\(\.ws-end\) \[data-nav-scrim\]\{opacity:0\}/);
  assert.doesNotMatch(story, /WHITE\}, \$\{canvas\}\)/);
  assert.match(read('src/App.tsx'), /data-nav-clearance/);
  assert.match(read('src/components/BottomNav.tsx'), /data-nav-scrim/);
});

test('the hero: one animation downloads at a time, an event slide keeps its 8 s loop on a still ground', () => {
  const hero = read('src/components/home/Hero.tsx');
  assert.match(hero, /load=\{i === index \|\| seen\.includes\(banner\.id\) \|\| \(ready && i === \(index \+ 1\) % count\)\}/);
  assert.match(hero, /ready && !current\?\.event \? 5000 : 8000/);
  const motion = read('src/components/home/HeroSlide.tsx');
  assert.match(motion, /banner\.event && !banner\.imageBackground \?/);
  assert.match(motion, /<video ref=\{ref\} src=\{src\} muted loop playsInline/);
  // Known from the first answer, so the hero never opens on another slide.
  assert.match(read('src/pages/Home.tsx'), /\?\.settings\?\.winterEvent \?\? settings\?\.winterEvent/);
});
