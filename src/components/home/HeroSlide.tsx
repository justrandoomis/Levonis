/**
 * ONE SLIDE OF THE HOME HERO (Hero.tsx is the carousel): a photograph with the owner's words, or
 *
 * A SLIDE MADE PER SCREEN — an animation, as a rule — drawn WHOLE (owner: «need all animation appear»;
 * DECISIONS rows 361, 386): contained in the part of the hero below the site header, whose controls end at
 * 125 px at every width, over a ground that fills the rest, so no edge of the art is ever cut off.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { pickText, type HomeBanner } from '../../lib/api';
import { afterCriticalPaint } from '../../lib/afterCriticalPaint';
import { HERO_STILL_SIZES, variantSrcSet } from '../../../packages/contracts/src/imageSizing';
import SafeImage from '../ui/SafeImage';

/**
 * The winter slides' ground: THE ART'S OWN FABRIC carried on to the edges of the hero (owner, 2026-12-07: «there
 * are space on winter banner»). public/winter/ground-*.webp is one 144 px repeat of the banner's sky, bands and
 * wool, with `up` px more sky above and `down` px more wool below, cut so its middle is the banner's middle.
 * Drawn inside the art's own box in percent of it, so the rows of stitches meet at every width. It is still, and
 * a few KB, so it is there before the animation is.
 */
const WINTER_ART = {
  s: { w: 1200, h: 750, up: 560, down: 240 },
  m: { w: 1500, h: 500, up: 360, down: 160 },
  l: { w: 2400, h: 500, up: 360, down: 160 },
};

/**
 * An MP4 slide: 25 frames a second in half the bytes of an animated WebP. It starts over each time it comes on screen.
 *
 * WITH ITS FIRST FRAME AS A STILL (`poster`, PageSpeed round 2026-12-13), THE STILL IS THE FIRST VIEW AND THE
 * ANIMATION WAITS FOR THE PAGE. The file was the page's largest paint: a ~1.8 MB download stood between the
 * customer and the banner on a phone line (LCP 3.2 s on PageSpeed, the whole of it this request), and it shared the
 * line with the page's own pictures. The still is ~20 KB of exactly the frame the animation opens on, so the slide
 * is drawn as soon as it is on screen; the file is asked for once the page has loaded and painted
 * (`afterCriticalPaint`), and plays from that same frame — nothing visibly changes but the wait. Until then it is
 * `preload="none"` with no `src`, so the browser fetches nothing. No still: the file loads at once, as before.
 * A slide that is not on screen yet (the next one, drawn ahead so its still is ready) waits for its turn too:
 * only the slide being shown downloads its file, so a visitor who watches one slide pays for one.
 *
 * The still is an <img> UNDER the video, not its `poster`: an <img> can be asked for at the size it is drawn
 * (`srcset`, the server's copies) and first (`fetchpriority`), which a poster cannot. The video covers it with the
 * very same frame once it has one; until then a video with no frame paints nothing, so the still shows through.
 */
function SlideVideo({ src, poster, active, className, stillClassName, onReady }: {
  src: string;
  poster?: string;
  active: boolean;
  className: string;
  stillClassName: string;
  onReady: () => void;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  const [settled, setSettled] = useState(!poster);
  // A slide waiting its turn keeps its still and fetches nothing: the file is asked for when the slide is shown.
  useEffect(() => (settled || !active ? undefined : afterCriticalPaint(() => setSettled(true))), [settled, active]);
  useEffect(() => {
    const v = ref.current;
    if (!v || !settled) return;
    if (!active || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      v.pause();
      return;
    }
    v.currentTime = 0;
    // Refused (a phone saving power): its first frame stays, which is the whole message.
    v.play().catch(() => {});
  }, [active, src, settled]);
  return (
    <>
      {poster && (
        <img src={poster} srcSet={variantSrcSet(poster)} sizes={HERO_STILL_SIZES} alt="" aria-hidden="true"
          fetchPriority={active ? 'high' : 'low'} className={stillClassName} />
      )}
      <video ref={ref} src={settled ? src : undefined} muted loop playsInline preload={settled ? 'auto' : 'none'}
        aria-hidden="true" className={className} onLoadedData={onReady} onError={onReady} />
    </>
  );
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
  const phone = innerWidth < 640 && banner.imageMobile;
  const tablet = innerWidth < 1280 && banner.imageTablet;
  const image = phone || tablet || banner.image;
  // The still of exactly that file (worker/lib/homeContent.ts): a phone cut's still for the phone cut, and so on.
  const poster = phone ? banner.posterMobile : tablet ? banner.posterTablet : banner.poster;
  const winter = !!banner.event && !banner.imageBackground;
  const size = phone ? 's' : tablet ? 'm' : 'l';
  const { w, h, up, down } = WINTER_ART[size];
  const art = winter ? 'relative block size-full' : 'relative size-full object-contain pt-[132px] pb-12';
  // The still in the very box the video fills, under it.
  const still = winter ? 'absolute inset-0 block size-full object-contain' : 'absolute inset-0 size-full object-contain pt-[132px] pb-12';
  const arrived = () => onReady((ids) => (ids.includes(banner.id) ? ids : `${ids} ${banner.id}`));
  const picture = /\.mp4$/i.test(image) ? (
    <SlideVideo src={image} poster={poster} active={active} className={art} stillClassName={still} onReady={arrived} />
  ) : (
    <img src={image} alt={title} className={art} onLoad={arrived} onError={arrived} />
  );
  if (winter) {
    return (
      <div
        style={{
          position: 'absolute',
          left: '50%',
          top: 'calc(50% + 42px)', // the middle of what the header (132) and the controls (48) leave
          width: `min(100%, (var(--hero) - 180px) * ${w / h})`,
          aspectRatio: `${w} / ${h}`,
          transform: 'translate(-50%, -50%)',
        }}
      >
        <div
          aria-hidden="true"
          style={{
            position: 'absolute',
            insetInline: '-100vw',
            top: `${(-up / h) * 100}%`,
            bottom: `${(-down / h) * 100}%`,
            background: `url(/winter/ground-${size}-${banner.theme ?? 'light'}.webp) 50% 0 / auto 100% repeat-x`,
            // The English art is the mirrored scene.
            transform: banner.lang === 'en' ? 'scaleX(-1)' : undefined,
          }}
        />
        {picture}
      </div>
    );
  }
  return (
    <>
      {/* The slide's own still, else a blurred copy of the picture: two plain <img> of ONE address (one
          download) — an animated WebP's sized copies are the original anyway (worker/routes/uploads.ts). */}
      <img src={banner.imageBackground || image} alt="" className={`absolute inset-0 size-full object-cover ${banner.imageBackground ? '' : 'blur-2xl'}`} />
      {picture}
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
  label,
}: {
  banner: HomeBanner;
  lang: string;
  dir: string;
  active: boolean;
  /** This slide's animation may download now. */
  load: boolean;
  /** Its animation has arrived (or failed): the ids that have, in one string. */
  onReady: React.Dispatch<React.SetStateAction<string>>;
  /** The link's name when the slide carries no words of its own («إعلان 1 من 3»). */
  label?: string;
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
  // A slide with words is named by them; a slide whose words are in its art has nothing a screen reader can
  // read, so it is named by its place in the carousel (Lighthouse link-name; the art's own text is not data).
  const name = hasText || cta ? undefined : label;

  const className = `relative w-full h-full flex-shrink-0 overflow-hidden ${banner.event ? '' : 'bg-olive-dark'}`;
  if (banner.link && banner.link.startsWith('/')) {
    return (
      <Link to={banner.link} data-hero-slide className={className} tabIndex={inert} aria-hidden={!active} aria-label={name}>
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
        aria-label={name}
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
