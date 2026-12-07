/**
 * ONE SLIDE OF THE HOME HERO (Hero.tsx is the carousel): a photograph with the owner's words, or
 *
 * A SLIDE MADE PER SCREEN — an animation, as a rule — drawn WHOLE (owner: «need all animation appear»;
 * DECISIONS rows 361, 386): contained in the part of the hero below the site header, whose controls end at
 * 125 px at every width, over a ground that fills the rest, so no edge of the art is ever cut off.
 */
import React, { useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { pickText, type HomeBanner } from '../../lib/api';
import SafeImage from '../ui/SafeImage';

/**
 * The winter slides' ground: the art's own sky and knit, meeting where they meet in the picture. Painted at
 * once (the hero used to be black until the file arrived) and still (a blurred copy of an ANIMATION is
 * blurred again on every frame, which phones could not keep up with).
 */
const WINTER_GROUND = {
  light: 'linear-gradient(#90bedf 42%, #9d233a 52%)',
  dark: 'linear-gradient(#1b254c 42%, #3a234f 52%)',
};

/** An MP4 slide: 25 frames a second in half the bytes of an animated WebP. It starts over each time it comes on screen. */
function SlideVideo({ src, active, className, onReady }: { src: string; active: boolean; className: string; onReady: () => void }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    if (!active || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      v.pause();
      return;
    }
    v.currentTime = 0;
    // Refused (a phone saving power): its first frame stays, which is the whole message.
    v.play().catch(() => {});
  }, [active, src]);
  return <video ref={ref} src={src} muted loop playsInline preload="auto" aria-hidden="true" className={className} onLoadedData={onReady} onError={onReady} />;
}

function HeroMotion({ banner, title, active, onReady }: {
  banner: HomeBanner;
  title: string;
  active: boolean;
  /** The animation has arrived (or failed): its id joins the hero's list. */
  onReady: React.Dispatch<React.SetStateAction<string>>;
}) {
  // The file drawn for THIS screen (worker/lib/homeContent.ts): the hero is one fixed height at every width, so a
  // banner may carry a phone and a tablet cut. Read during render: only that one is downloaded.
  const image = (innerWidth < 640 && banner.imageMobile) || (innerWidth < 1280 && banner.imageTablet) || banner.image;
  const art = 'relative size-full object-contain pt-[132px] pb-12';
  const arrived = () => onReady((ids) => (ids.includes(banner.id) ? ids : `${ids} ${banner.id}`));
  return (
    <>
      {/* The slide's own still, else the winter ground, else a blurred copy of the picture: two plain <img> of ONE
          address (one download) — an animated WebP's sized copies are the original anyway (worker/routes/uploads.ts). */}
      {banner.event && !banner.imageBackground ? (
        <div aria-hidden="true" className="absolute inset-0" style={{ background: WINTER_GROUND[banner.theme ?? 'light'] }} />
      ) : (
        <img src={banner.imageBackground || image} alt="" className={`absolute inset-0 size-full object-cover ${banner.imageBackground ? '' : 'blur-2xl'}`} />
      )}
      {/\.mp4$/i.test(image) ? (
        <SlideVideo src={image} active={active} className={art} onReady={arrived} />
      ) : (
        <img src={image} alt={title} className={art} onLoad={arrived} onError={arrived} />
      )}
    </>
  );
}

/** One slide: the picture, a scrim, and whatever copy the owner wrote. */
export default function HeroSlide({
  banner,
  lang,
  dir,
  active,
  load,
  onReady,
}: {
  banner: HomeBanner;
  lang: string;
  dir: string;
  active: boolean;
  /** This slide's animation may download now. */
  load: boolean;
  /** Its animation has arrived (or failed): the ids that have, in one string. */
  onReady: React.Dispatch<React.SetStateAction<string>>;
}) {
  const title = pickText(banner.title, lang);
  const subtitle = pickText(banner.subtitle, lang);
  const cta = pickText(banner.cta, lang);
  const hasText = !!title || !!subtitle;
  const body = (
    <>
      {banner.imageMobile || banner.imageTablet ? (
        // Made per screen: drawn whole.
        load && <HeroMotion banner={banner} title={title} active={active} onReady={onReady} />
      ) : banner.image ? (
        <SafeImage sizes="100vw" src={banner.image} alt={title} aspect="auto" eager className="w-full h-full" />
      ) : (
        // Text-only banner: the owner wrote a headline but uploaded no
        // picture. Rendering the brand gradient beats rendering a grey box.
        <div className="w-full h-full bg-gradient-to-br from-olive-dark via-olive to-olive-light" />
      )}
      {/* The scrim exists so light photography cannot swallow the headline.
          Only drawn when there IS a headline. */}
      {hasText && (
        <div
          aria-hidden="true"
          className={`absolute inset-0 bg-gradient-to-t from-black/85 via-black/40 to-transparent ${
            dir === 'rtl' ? 'sm:bg-gradient-to-l' : 'sm:bg-gradient-to-r'
          } sm:from-black/85 sm:via-black/40 sm:to-transparent`}
        />
      )}
      {hasText && (
        <div className="absolute inset-0 flex items-end sm:items-center">
          <div
            // Same clearance as the default hero. On a phone the copy is
            // bottom-aligned and already well clear of the fixed header; from
            // `sm` up it centres, so the padding shifts the centring box down.
            className="w-full max-w-[1920px] mx-auto px-5 sm:px-6 lg:px-8 pb-16 sm:pb-0 sm:pt-[130px]"
          >
            <div className="max-w-xl min-w-0">
              {title && (
                <h2 data-hero-title className="text-white font-black tracking-tight text-2xl sm:text-4xl md:text-5xl leading-tight mb-2 sm:mb-3">
                  {title}
                </h2>
              )}
              {subtitle && (
                <p className="text-zinc-200 text-sm sm:text-base md:text-lg leading-relaxed line-clamp-3 mb-4">
                  {subtitle}
                </p>
              )}
              {cta && (
                <span
                  data-hero-cta
                  className="inline-flex items-center gap-2 min-h-[44px] px-5 rounded-full bg-white text-black text-sm font-bold shadow-lg"
                >
                  {cta}
                  {dir === 'rtl' ? <ChevronLeft className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                </span>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );

  // An inactive slide is off-screen; keeping its link out of the tab order
  // stops a keyboard user from tabbing into something they cannot see.
  const inert = active ? undefined : -1;

  const className = 'relative w-full h-full flex-shrink-0 bg-olive-dark';
  if (banner.link && banner.link.startsWith('/')) {
    return (
      <Link to={banner.link} data-hero-slide className={className} tabIndex={inert} aria-hidden={!active}>
        {body}
      </Link>
    );
  }
  if (banner.link) {
    return (
      <a
        href={banner.link}
        target="_blank"
        rel="noopener noreferrer"
        data-hero-slide
        className={className}
        tabIndex={inert}
        aria-hidden={!active}
      >
        {body}
      </a>
    );
  }
  return (
    <div data-hero-slide className={className} aria-hidden={!active}>
      {body}
    </div>
  );
}
