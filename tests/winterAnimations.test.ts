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
  assert.match(motion, /const winter = !!banner\.event && !banner\.imageBackground;/);
  assert.match(motion, /<video ref=\{ref\} src=\{settled \? src : undefined\} muted loop playsInline preload=\{settled \? 'auto' : 'none'\}/);
  // Known from the first answer, so the hero never opens on another slide.
  assert.match(read('src/pages/Home.tsx'), /\?\.settings\?\.winterEvent \?\? settings\?\.winterEvent/);
});

test('the hero video: its first frame as a still is the first view, the file waits for the page (PageSpeed round)', () => {
  const motion = read('src/components/home/HeroSlide.tsx');
  // The still of exactly the file this screen draws.
  assert.match(motion, /const poster = phone \? banner\.posterMobile : tablet \? banner\.posterTablet : banner\.poster;/);
  assert.match(motion, /<SlideVideo src=\{image\} poster=\{poster\}/);
  // No still: the file loads at once, as before. A still: nothing is fetched until the page has loaded and painted.
  assert.match(motion, /const \[settled, setSettled\] = useState\(!poster\);/);
  assert.match(motion, /afterCriticalPaint\(\(\) => setSettled\(true\)\)/);
  assert.match(motion, /if \(!v \|\| !settled\) return;/);
  // The still is an <img> under the video, sized by the server's copies and asked for first while on screen.
  assert.match(motion, /<img src=\{poster\} srcSet=\{variantSrcSet\(poster\)\} sizes=\{HERO_STILL_SIZES\}[^>]*fetchPriority=\{active \? 'high' : 'low'\}/);
  assert.ok(motion.indexOf('<img src={poster}') < motion.indexOf('<video ref={ref}'), 'the video comes after the still, so it covers it');
});

test('first load: an empty room of the carousel’s height, never another banner', () => {
  const hero = read('src/components/home/Hero.tsx');
  assert.match(hero, /if \(count === 0\) return loading \? <div data-hero="loading" aria-hidden="true"[^>]*style=\{ROOM\} \/> : <DefaultHero \/>;/);
  assert.match(hero, /style=\{\{ \.\.\.ROOM, background:/, 'the carousel stands in the same room, so nothing below moves');
});

test('the winter banner reaches both edges: its own fabric goes on, one strip per cut and theme', () => {
  const slide = read('src/components/home/HeroSlide.tsx');
  assert.match(slide, /url\(\/winter\/ground-\$\{size\}-\$\{banner\.theme \?\? 'light'\}\.webp\) 50% 0 \/ auto 100% repeat-x/);
  for (const [size, up, h, down] of [['s', 560, 750, 240], ['m', 360, 500, 160], ['l', 360, 500, 160]] as const) {
    assert.ok(slide.includes(`h: ${h}, up: ${up}, down: ${down} }`), size);
    for (const theme of ['light', 'dark']) {
      const b = readFileSync(new URL(`../public/winter/ground-${size}-${theme}.webp`, import.meta.url));
      const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
      assert.equal(v.getUint32(12), 0x5650384c, 'VP8L: lossless, so the colours are the banner’s own');
      const bits = v.getUint32(21, true);
      assert.deepEqual([(bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1], [144, up + h + down], `${size}-${theme}: the box is drawn in percent of these`);
    }
  }
});

test('the Winter Sale names three printers; A1 Combo opens on its own model (owner, 2026-12-07: 888,000)', () => {
  const story = read('src/components/home/WinterStory.tsx');
  assert.match(story, /product\('Bambu Lab A1 Combo', ph\.combo, '1,088,000', '888,000', '-18%'/);
  // A1 alone: 649,000 (owner, 2026-12-08; it opened the event at 599,000)
  assert.match(story, /product\('Bambu Lab A1', ph\.a1, '840,000', '649,000', '-23%'/);
  assert.match(story, /combo: '\/product\/bambu-lab-a1\?v=o%3Aa1-combo'/);
});

test('VIP is worded as an extra on top of the normal delivery, in every language (owner, 2026-12-07)', () => {
  const story = read('src/components/home/WinterStory.tsx');
  for (const line of ['توصيل VIP بإضافة 8,000', 'فوق سعر التوصيل العادي', 'VIP delivery: 8,000 extra', 'On top of normal delivery', 'گەیاندنی VIP بە 8,000 زیادە', 'لەسەر نرخی گەیاندنی ئاسایی']) assert.ok(story.includes(line), line);
  assert.doesNotMatch(story, /VIP بـ 8,000|VIP delivery for 8,000/);
});

test('the scroll ball is snow, grows all the way and stays in front of the cards (owner, 2026-12-07)', () => {
  const story = read('src/components/home/WinterStory.tsx');
  assert.match(story, /<SnowBall size=/);
  assert.doesNotMatch(story, /<Snowball /, 'the wool ball is not used in the scroll story');
  assert.doesNotMatch(story, /lane\.style\.zIndex/, 'the ball never goes behind the cards');
  assert.match(story, /\.ws-lane\{[^}]*z-index:4/);
  const sizes = [...story.matchAll(/(r0|rLane) = isWide \? (\d+) : (\d+);/g)];
  const [wide, phone] = [2, 3].map((k) => sizes.map((m) => Number(m[k])));
  assert.ok(wide[0] < wide[1] && wide[1] < 92 && phone[0] < phone[1] && phone[1] < 70, 'start < end of the lane < rest');
});

test('the admin: each MP4 cut gets a still field and a «first frame» button, in all three languages (PageSpeed round)', () => {
  const admin = read('src/components/AdminHomeSettings.tsx');
  // One still per cut, and only where that cut is a video.
  assert.match(admin, /\[\['image', 'poster'\], \['imageTablet', 'posterTablet'\], \['imageMobile', 'posterMobile'\]\] as const\)\.map\(\(\[video, field\]\) =>\s*\/\\\.mp4\$\/i\.test\(b\[video\] \?\? ''\)/);
  // The frame is drawn from the file itself and stored as an ordinary public picture (so it gets ?w= copies).
  const grab = admin.slice(admin.indexOf('async function firstFrameOf'), admin.indexOf('function FirstFrameButton'));
  assert.match(grab, /drawImage\(video, 0, 0\)/);
  assert.match(grab, /canvas\.toBlob\(resolve, 'image\/webp', 0\.85\)/);
  assert.match(admin, /uploadFile\(await firstFrameOf\(video\), 'product'\)/);
  // ar / en / ckb, and the Sorani is not the Arabic.
  for (const [ar, en, ckb] of [
    ['من أول لقطة في الفيديو', 'From the video’s first frame', 'لە یەکەم وێنەی ڤیدیۆکە'],
    ['تعذّر أخذ اللقطة', 'Could not take the frame', 'نەتوانرا وێنەکە وەربگیرێت'],
    ['أول لقطة من فيديو الهاتف', 'First frame of the phone video', 'یەکەم وێنەی ڤیدیۆی مۆبایل'],
  ]) {
    assert.ok(admin.includes(`loc('${ar}', '${en}', '${ckb}')`), en);
    assert.notEqual(ar, ckb);
  }
});
