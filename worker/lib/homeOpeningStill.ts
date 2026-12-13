/**
 * THE HOME'S FIRST STILL, PRELOADED BY THE DOCUMENT WHEN IT IS CERTAIN (PageSpeed round, 2026-12-13).
 *
 * The home's largest paint is the first hero slide's still (src/components/home/HeroSlide.tsx: the first frame
 * of an MP4 slide, shown while the animation waits for the page). Its address lives in `/api/home`, so the
 * browser met it only after the entry, the read and the slide's chunk. The product page already reads what its
 * page will read from this colo's guest copy (worker/lib/edgePolicy.ts `peekAnonymousCopy`: no build, no D1);
 * the home does the same with `/api/home` and preloads that still exactly as the <img> asks for it — the same
 * `srcset` and `sizes` (packages/contracts/src/imageSizing.ts `HERO_STILL_SIZES`), or it is a second download.
 *
 * WHICH SLIDE IS FIRST is decided in the browser (src/pages/Home.tsx): the slide groups the owner switched on,
 * then each slide's language, theme and event. The document knows only some of that:
 *   - the event: judged here at this instant by the server's own rule (`activeEventFrom`, which
 *     tests/winterEventClientHook.test.ts holds to the page's `judgeWinterEvent`);
 *   - the screen: each cut under its own `media` (`HERO_CUT_MEDIA`, the same widths the slide reads);
 *   - the theme: under `prefers-color-scheme`, as the product page's lead already is (socialPreview.ts
 *     `THEME_MEDIA`) — what the page shows to everyone who has not picked a theme by hand;
 *   - the language: from the `lv_lang` cookie the app writes with every language it shows
 *     (src/LanguageContext.tsx `writeLangCookie`); no cookie is a first visit, which reads Arabic
 *     (`initialLang`: never the browser's locale). A value that is not a language → unknown, and when the
 *     first slide's still differs by language nothing is preloaded: a wrong file at high priority would compete
 *     with the right one. The document that reads the cookie says `Vary: Cookie` (worker/index.ts).
 * No guest copy in this colo → no preload, as before.
 */
import { activeEventFrom } from '@levonis/pricing/winterEvent';
import { HERO_CUT_MEDIA, HERO_STILL_SIZES, variantSrcSet } from '../../packages/contracts/src/imageSizing';
import { preloadImagePath, type LeadImagePreload } from './socialPreview';

export const HOME_LANGS = ['ar', 'en', 'ckb'] as const;
export type HomeLang = (typeof HOME_LANGS)[number];
type Theme = 'light' | 'dark';
type Cut = keyof typeof HERO_CUT_MEDIA;
type Slide = Record<string, unknown>;

/** src/LanguageContext.tsx `LANG_COOKIE` (tests/homeOpeningStill.test.ts holds the two). */
export const HOME_LANG_COOKIE = 'lv_lang';

/**
 * The language this request's page will read: the cookie's, Arabic with no cookie (a first visit), undefined
 * for anything else (then nothing language-dependent is preloaded).
 */
export function homeLangFromCookie(header: string | null | undefined): HomeLang | undefined {
  const values = String(header ?? '')
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.startsWith(`${HOME_LANG_COOKIE}=`))
    .map((part) => part.slice(HOME_LANG_COOKIE.length + 1));
  if (!values.length) return 'ar';
  return values.length === 1 && (HOME_LANGS as readonly string[]).includes(values[0]) ? (values[0] as HomeLang) : undefined;
}

/** The colour-scheme half of a cut's `media`. `light` and not `not all and (dark)`: that cannot be joined with `and`. */
const THEME_QUERY: Record<Theme, string> = { dark: '(prefers-color-scheme: dark)', light: '(prefers-color-scheme: light)' };

const text = (v: unknown): string => (typeof v === 'string' ? v : '');
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** src/lib/homeSections.ts `slideGroupVisible`, read the same way (tests/homeOpeningStill.test.ts holds the two). */
function groupOn(sections: unknown, group: string): boolean {
  const row = Array.isArray(sections) ? sections.find((s) => isObject(s) && s.id === group) : undefined;
  return isObject(row) ? row.isVisible !== false : true;
}

/** The hero's first slide for one reader — src/pages/Home.tsx `heroBanners[0]`. */
function firstSlide(settings: Record<string, unknown>, lang: HomeLang, theme: Theme, winter: boolean): Slide | null {
  const banners = isObject(settings.homeBanners) ? settings.homeBanners : {};
  for (const group of ['first_banner', 'second_banner']) {
    if (!groupOn(settings.homeSections, group)) continue;
    const list = Array.isArray(banners[group]) ? (banners[group] as unknown[]) : [];
    for (const b of list) {
      if (!isObject(b)) continue;
      if ((!b.lang || b.lang === lang) && (!b.theme || b.theme === theme) && (b.event !== 'winter' || winter)) return b;
    }
  }
  return null;
}

/**
 * The still a slide shows first on one cut — HeroSlide.tsx `HeroMotion`: a per-screen slide (a phone or tablet
 * cut) whose file for that screen is an MP4 and which carries that file's still — or null.
 */
function stillOn(b: Slide | null, cut: Cut): string | null {
  if (!b || !(text(b.imageMobile) || text(b.imageTablet))) return null;
  const [file, still] =
    cut === 'phone' && text(b.imageMobile) ? [b.imageMobile, b.posterMobile]
      : cut !== 'wide' && text(b.imageTablet) ? [b.imageTablet, b.posterTablet]
        : [b.image, b.poster];
  if (!/\.mp4$/i.test(text(file))) return null;
  // Only a public picture of ours, and as the page names it: the line must be the <img>'s own address.
  const path = preloadImagePath(still);
  return path && path === text(still) ? path : null;
}

/**
 * The preload lines for the home's first still: one per cut × theme where it is certain, merged when both themes
 * show the same file. Empty when there is no copy, no still, or the first slide depends on the language.
 */
export function homeStillPreloads(home: unknown, now: number, known: { lang?: HomeLang } = {}): LeadImagePreload[] {
  const settings = isObject(home) && isObject(home.settings) ? home.settings : null;
  if (!settings) return [];
  const winter = activeEventFrom(settings.winterEvent, now) !== null;
  const langs = known.lang ? [known.lang] : HOME_LANGS;
  const out: LeadImagePreload[] = [];
  for (const cut of Object.keys(HERO_CUT_MEDIA) as Cut[]) {
    const byTheme = {} as Record<Theme, string | null>;
    for (const theme of ['dark', 'light'] as const) {
      const stills = new Set(langs.map((lang) => stillOn(firstSlide(settings, lang, theme, winter), cut)));
      // Different languages, different first stills: the document cannot know which one this visitor reads.
      if (stills.size !== 1) return [];
      byTheme[theme] = [...stills][0];
    }
    const line = (href: string, media: string): LeadImagePreload => {
      const imageSrcSet = variantSrcSet(href);
      return { href, ...(imageSrcSet ? { imageSrcSet, imageSizes: HERO_STILL_SIZES } : {}), media };
    };
    if (byTheme.dark && byTheme.dark === byTheme.light) out.push(line(byTheme.dark, HERO_CUT_MEDIA[cut]));
    else {
      for (const theme of ['dark', 'light'] as const) {
        const href = byTheme[theme];
        if (href) out.push(line(href, `${THEME_QUERY[theme]} and ${HERO_CUT_MEDIA[cut]}`));
      }
    }
  }
  return out;
}
