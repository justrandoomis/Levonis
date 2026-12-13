import React, { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronLeft, ChevronRight, Pause, Play, Layers, ShoppingBag } from 'lucide-react';
import { useLanguage } from '../../LanguageContext';
import { STUDIO_URL } from '../../translations';
import type { HomeBanner } from '../../lib/api';

/** The slides are their own chunk (the entry bundle sits at its budget), asked for while /api/home is in flight. */
const slideChunk = () => import('./HeroSlide');
const HeroSlide = React.lazy(slideChunk);

/**
 * The hero's height, named for HeroSlide.tsx: on a phone, what a 1200×750 slide needs to reach both edges
 * between the site header (132 px) and the controls (48 px); 460 px from there up.
 */
const ROOM = { '--hero': 'clamp(380px, 62.5vw + 180px, 460px)', height: 'var(--hero)' } as React.CSSProperties;

/**
 * The home hero.
 *
 * TWO MODES, and the second one is the point. When the owner has configured
 * banners it is their carousel — image, headline, sub-line and a call to
 * action, each authored per language. When they have configured NONE — which
 * is the live state today — the page used to open on a bare Services card
 * with nothing above it, so this falls back to a brand hero that says what
 * LEVONIS is and offers the two things a first-time visitor actually wants:
 * the catalogue and the Studio.
 *
 * The fallback deliberately carries NO search box: the site header already
 * renders one directly above this on the home page, and a second would eat a
 * third of a phone screen to do the same job.
 *
 * The Studio link is a PLAIN full-page navigation to the standalone subdomain
 * — no iframe, no prefetch, no Studio code in this bundle (docs/STUDIO_PLAN.md
 * decision 6, pinned by tests/store-isolation.test.ts).
 */
export default function Hero({ banners, loading }: { banners: HomeBanner[]; loading: boolean }) {
  const { t, dir, lang, loc } = useLanguage();
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(true);
  const touchStartX = useRef(0);
  const touchEndX = useRef(0);

  const count = banners.length;
  useEffect(() => void slideChunk().catch(() => {}), []);

  useEffect(() => {
    setIndex((i) => (count === 0 || i >= count ? 0 : i));
  }, [count]);

  const next = useCallback(() => {
    if (count > 1) setIndex((i) => (i + 1) % count);
  }, [count]);
  const prev = useCallback(() => {
    if (count > 1) setIndex((i) => (i - 1 + count) % count);
  }, [count]);

  // ANIMATED SLIDES TAKE TURNS (owner, 2026-12-07: «the animation have issues»). Each one is megabytes, and
  // all of them used to download at once, so on a phone line the first stood frozen. The slide on screen
  // loads first, then the one after it; the clock starts over when it arrives, and an event slide stays
  // for its whole 8 s loop instead of being cut at 5.
  const [seen, setSeen] = useState('');
  const current = banners[index];
  const ready = !current?.imageMobile || seen.includes(current.id);

  useEffect(() => {
    if (!playing || count < 2) return;
    const id = setTimeout(next, ready && !current?.event ? 5000 : 8000);
    return () => clearTimeout(id);
  }, [playing, next, count, index, ready]);

  const onTouchStart = (e: React.TouchEvent) => {
    touchStartX.current = e.targetTouches[0].clientX;
    touchEndX.current = 0;
  };
  const onTouchMove = (e: React.TouchEvent) => {
    touchEndX.current = e.targetTouches[0].clientX;
  };
  const onTouchEnd = () => {
    if (!touchStartX.current || !touchEndX.current) return;
    const distance = touchStartX.current - touchEndX.current;
    if (Math.abs(distance) < 50) return;
    const forward = distance > 0;
    if (dir === 'rtl' ? !forward : forward) next();
    else prev();
    touchStartX.current = 0;
    touchEndX.current = 0;
  };

  // WHILE /api/home IS IN FLIGHT: the carousel's own room, empty (owner, 2026-12-07: «on first loading appear
  // wrong banner»). The brand hero used to hold it and was read as a banner that changed its mind. The room is
  // the carousel's exact height, so nothing below moves; with no banner at all the brand hero follows.
  if (count === 0) return loading ? <div data-hero="loading" aria-hidden="true" className="lv-hero-ground" style={ROOM} /> : <DefaultHero />;

  return (
    <section
      data-hero="banners"
      data-theme="dark"
      aria-roledescription="carousel"
      aria-label={t('heroTitle')}
      className="relative w-full overflow-hidden bg-olive-dark"
      // The winter sky, never black, while the slide's own file is on its way.
      style={{ ...ROOM, background: current?.event && (current.theme === 'dark' ? '#1b254c' : '#90bedf') }}
      onTouchStart={onTouchStart}
      onTouchMove={onTouchMove}
      onTouchEnd={onTouchEnd}
    >
      <div
        className="flex h-full transition-transform duration-500 ease-out motion-reduce:transition-none"
        style={{ transform: `translateX(${dir === 'rtl' ? index * 100 : -index * 100}%)` }}
      >
        <Suspense>
          {banners.map((banner, i) => (
            <HeroSlide
              key={banner.id}
              banner={banner}
              lang={lang}
              dir={dir}
              active={i === index}
              load={i === index || seen.includes(banner.id) || (ready && i === (index + 1) % count)}
              onReady={setSeen}
              // The link's name when the owner wrote no words for the slide (its words are in the art):
              // without one a screen reader announces a nameless link (Lighthouse link-name).
              label={loc(`إعلان ${i + 1} من ${count}`, `Banner ${i + 1} of ${count}`, `ڕیکلامی ${i + 1} لە ${count}`)}
            />
          ))}
        </Suspense>
      </div>

      {count > 1 && (
        <div className="absolute bottom-4 inset-x-0 flex items-center justify-between px-4 sm:px-6 z-20 gap-3">
          <button
            type="button"
            onClick={dir === 'rtl' ? next : prev}
            aria-label={loc('السابق', 'Previous', 'پێشوو')}
            className="size-11 rounded-full bg-onyx/80 text-snow flex items-center justify-center transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
          >
            {dir === 'rtl' ? <ChevronRight className="w-5 h-5" /> : <ChevronLeft className="w-5 h-5" />}
          </button>

          <div className="flex items-center bg-black/60 px-3 py-2 rounded-full min-h-[44px]">
            {/* Each dot is a 24×24 button with the 8 px dot drawn inside it: the hit area a finger needs
                (WCAG 2.5.8, Lighthouse target-size) — at the old 8 px a tap between two dots hit neither. */}
            {banners.map((b, i) => (
              <button
                key={b.id}
                type="button"
                onClick={() => setIndex(i)}
                aria-label={`${i + 1} / ${count}`}
                aria-current={i === index}
                data-hero-dot={i}
                className="group grid size-6 place-items-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
              >
                <span
                  aria-hidden="true"
                  className={`rounded-full transition-all ${
                    i === index ? 'w-6 h-2 bg-white' : 'w-2 h-2 bg-white/40 group-hover:bg-white/70'
                  }`}
                />
              </button>
            ))}
            <button
              type="button"
              onClick={() => setPlaying((p) => !p)}
              aria-label={playing ? loc('إيقاف مؤقت', 'Pause', 'ڕاگرتن') : loc('تشغيل', 'Play', 'لێدان')}
              className="ms-1.5 w-7 h-7 rounded-full bg-white/15 text-white flex items-center justify-center hover:bg-white/30 transition-colors"
            >
              {playing ? <Pause className="w-3.5 h-3.5 fill-current" /> : <Play className="w-3.5 h-3.5 fill-current" />}
            </button>
          </div>

          <button
            type="button"
            onClick={dir === 'rtl' ? prev : next}
            aria-label={loc('التالي', 'Next', 'دواتر')}
            className="size-11 rounded-full bg-onyx/80 text-snow flex items-center justify-center transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
          >
            {dir === 'rtl' ? <ChevronLeft className="w-5 h-5" /> : <ChevronRight className="w-5 h-5" />}
          </button>
        </div>
      )}
    </section>
  );
}

/**
 * Shown when the owner has configured no banner at all. Not a placeholder and
 * not filler: it states what the store sells and links to the two places a
 * new visitor goes. It disappears the moment a real banner is uploaded.
 *
 * IT FOLLOWS THE THEME (owner, 2026-09-26: «في hero banner … تكون بلون أسود
 * وبأزرار سوداء او ذهبيه بالرغم هو الثيم فاتح»). It is no longer a dark island:
 * its type and buttons are roles (`text-white` is the ink, `bg-white` the
 * primary fill), so on the light theme it is ink on cream with a charcoal
 * primary and an outlined secondary, and on the dark theme exactly what it
 * was. Only the ground and the layer lines need a light version, and those
 * live in src/index.css (`lv-hero-ground`, `lv-hero-lines`, `lv-hero-veil`).
 */
function DefaultHero() {
  const { t, dir } = useLanguage();
  return (
    <section
      data-hero="default"
      data-feature=""
      className="lv-hero-ground relative w-full overflow-hidden bg-gradient-to-br from-olive-dark via-olive to-olive-light"
    >
      {/* A quiet layer grid — a nod to what the machine actually does. No
          image request, so it costs nothing and cannot 404. */}
      <div aria-hidden="true" className="lv-hero-lines absolute inset-0 opacity-[0.18]" />
      <div
        aria-hidden="true"
        className="lv-hero-veil absolute inset-0 bg-gradient-to-t from-black/70 via-transparent to-black/30"
      />
      {/* HEADER_CLEARANCE: the site header is `fixed` and paints over the top
          of every page (Header.tsx). Unscrolled it is roughly 124px tall — two
          rows plus the search field — so hero copy starts below it. The
          background still runs full-bleed to the top; only the text moves. */}
      <div className="relative max-w-[1920px] mx-auto px-5 sm:px-6 lg:px-8 pt-[132px] pb-14 sm:pt-[150px] sm:pb-20 md:pb-24">
        <div className="max-w-2xl min-w-0">
          <span className="inline-block text-sage bg-black/40 border border-white/15 rounded-full px-3 py-1 text-[11px] sm:text-xs font-bold tracking-widest mb-4">
            LEVONIS
          </span>
          <h1
            data-hero-title
            className="text-white font-black tracking-tight text-3xl sm:text-5xl md:text-6xl leading-[1.1] mb-3 sm:mb-4"
          >
            {t('heroTitle')}
          </h1>
          <p className="text-zinc-200 text-sm sm:text-lg leading-relaxed mb-7 max-w-xl">{t('heroSubtitle')}</p>
          <div className="flex flex-wrap items-center gap-3">
            <Link
              to="/products"
              data-hero-cta="shop"
              className="lv-button lv-button-primary min-h-12 px-6 rounded-full text-sm sm:text-base"
            >
              <ShoppingBag aria-hidden="true" className="w-4 h-4" />
              {t('heroShop')}
              {dir === 'rtl' ? <ChevronLeft className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
            </Link>
            {/* A new tab: the Studio is a separate app on a separate
                subdomain, and taking the store's tab costs the visitor their
                place on the page they were reading. */}
            <a
              href={STUDIO_URL}
              target="_blank"
              rel="noopener noreferrer"
              data-hero-cta="studio"
              className="lv-button lv-button-secondary min-h-12 px-6 rounded-full text-sm sm:text-base"
            >
              <Layers aria-hidden="true" className="w-4 h-4" />
              {t('heroStudio')}
            </a>
          </div>
        </div>
      </div>
    </section>
  );
}
