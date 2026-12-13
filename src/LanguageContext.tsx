import React, { createContext, useContext, useState, useEffect, useRef, ReactNode } from 'react';
import { Language, translations } from './translations';
import { useOptionalAuth } from './AuthContext';
import { api } from './lib/api';
import { languageSwapMode, runLanguageSwap, type LangSwapMode } from './lib/langSwap';

interface LanguageContextType {
  lang: Language;
  setLang: (lang: Language) => void;
  t: (key: keyof typeof translations['en']) => string;
  /**
   * Inline trilingual text picked by the CURRENT language. When no Sorani
   * (ckb) text is supplied, ckb falls back to Arabic — the source language —
   * never to a machine translation.
   */
  loc: (ar: string, en: string, ckb?: string) => string;
  dir: 'ltr' | 'rtl';
}

const LanguageContext = createContext<LanguageContextType | undefined>(undefined);

const LANG_KEY = 'levo_lang';

/**
 * THE LANGUAGE, ALSO AS A COOKIE (PageSpeed round, 2026-12-13). The home document preloads its first hero still,
 * and that still is drawn per language (worker/lib/homeOpeningStill.ts `homeLangFromCookie`); the choice above
 * lives in this browser only, so the document could not tell which one. A plain first-party preference — the
 * language and nothing else, no identity — rewritten with every language the page shows. No cookie: a first
 * visit, which reads Arabic (`initialLang`).
 */
export const LANG_COOKIE = 'lv_lang';
export function writeLangCookie(next: Language): void {
  try {
    document.cookie = `${LANG_COOKIE}=${next}; Path=/; Max-Age=31536000; SameSite=Lax${location.protocol === 'https:' ? '; Secure' : ''}`;
  } catch {
    /* cookies unavailable — the document simply preloads nothing for this reader */
  }
}

/**
 * Module-level mirror of the current language, kept in sync by the provider,
 * so the standalone `loc` export also works outside component render.
 */
let currentLang: Language = 'ar';

/**
 * THE LANGUAGE A SIGN-IN LINK CARRIES (review of the sign-in fix, 2026-10-18).
 *
 * A shop hands sign-in to the apex (src/App.tsx `StoreHostAuthHandoff`), and
 * the in-app-browser banner reopens /auth in another browser
 * (src/lib/inAppBrowser.ts `externalAuthUrl`). The language lives in each
 * origin's own storage, so the apex — or the other browser — would greet a
 * Sorani or English reader in Arabic, and send the code e-mail and create
 * the account (`users.locale`) in Arabic too. Both links carry `lang=` — but
 * only a language the reader CHOSE (`chosenLang`): a first visit's default
 * must never overwrite a choice the other origin already holds.
 *
 * Read on /auth ONLY: elsewhere `?lang=` already means something else (a
 * policy document's language, src/pages/Policies.tsx) and must not switch the
 * whole site. Anything but ar/en/ckb is ignored.
 */
export function authLinkLang(href: string): Language | null {
  try {
    const url = new URL(href);
    if (url.pathname !== '/auth' && url.pathname !== '/auth/') return null;
    const v = url.searchParams.get('lang');
    return v === 'ar' || v === 'en' || v === 'ckb' ? v : null;
  } catch {
    return null;
  }
}

/**
 * The language the reader CHOSE on this origin — a switch (`setLang`), or one
 * a sign-in link carried here — or null when nothing was chosen and the page
 * shows the default. What a link to another origin may carry: a default is
 * not a choice, and handing it over would overwrite the other origin's own.
 */
export function chosenLang(): Language | null {
  try {
    const stored = localStorage.getItem(LANG_KEY);
    if (stored === 'ku') return 'ckb';
    return stored === 'ar' || stored === 'en' || stored === 'ckb' ? stored : null;
  } catch {
    return null;
  }
}

/**
 * ADOPTED ONCE, THEN GONE FROM THE ADDRESS. Left in the URL, `?lang=` would be
 * adopted again by a reload — or by a tab the browser discarded during the
 * Telegram round trip — undoing a switch made on the sign-in page itself.
 * Runs before the router reads the address (LanguageProvider sits above
 * NavigationRouter), so the router never sees it; every other parameter stays.
 */
function dropAuthLinkLang(): void {
  try {
    const url = new URL(window.location.href);
    if ((url.pathname !== '/auth' && url.pathname !== '/auth/') || !url.searchParams.has('lang')) return;
    url.searchParams.delete('lang');
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
  } catch {
    /* no history to edit — nothing worse than a second adoption */
  }
}

function initialLang(): Language {
  // Adopted once, at mount, and kept the way `setLang` keeps a choice (this
  // origin's storage). Nobody is signed in yet at this point, so there is no
  // account to write it to; the sign-up and code requests send it themselves.
  const linked = typeof window === 'undefined' ? null : authLinkLang(window.location.href);
  if (typeof window !== 'undefined') dropAuthLinkLang();
  if (linked) {
    try {
      localStorage.setItem(LANG_KEY, linked);
    } catch {
      /* storage unavailable — this page still opens in it */
    }
    return linked;
  }
  try {
    const stored = localStorage.getItem(LANG_KEY);
    if (stored === 'ku') {
      // Legacy Sorani code — migrate the stored value to ISO 639-3 'ckb'.
      try {
        localStorage.setItem(LANG_KEY, 'ckb');
      } catch {
        /* storage unavailable */
      }
      return 'ckb';
    }
    if (stored === 'en' || stored === 'ar' || stored === 'ckb') return stored;
  } catch {
    /* storage unavailable */
  }
  // First visit defaults to Arabic (the store's source language) — never
  // derived from the browser locale.
  return 'ar';
}

/**
 * Standalone `loc` for use outside components (module helpers, callbacks).
 * Inside components prefer the context's `loc` from useLanguage(), which is
 * bound to the rendering language.
 */
export function loc(ar: string, en: string, ckb?: string): string {
  if (currentLang === 'en') return en;
  if (currentLang === 'ckb') return ckb || ar;
  return ar;
}

/**
 * A SIGNED-IN READER'S CHOICE IS THE ACCOUNT'S, NOT ONLY THIS BROWSER'S.
 *
 * «لغة إشعار التليغرام إنجليزية رغم أن لغة المستخدم عربية». The switchers in
 * the header, the dashboard, the auth shell and the welcome page all call
 * `setLang`, and `setLang` wrote localStorage and nothing else — only the
 * Settings page PATCHed the profile. So a customer reading the whole site in
 * Arabic kept whatever `users.locale` said, and every Telegram, WhatsApp and
 * email notice (worker/lib/customerNotify.ts) was written in THAT language.
 *
 * Fire-and-forget and silent: the screen has already changed, a failed save
 * costs nothing but the notification language, and the next switch retries.
 * The server records the press as a stated language (`profile.locale_change`),
 * which is exactly what the notification path waits for. Signed out, there is
 * no account to write to and nothing is sent.
 */
export function persistLocale(next: Language): Promise<void> {
  return api
    .patch('/api/profile', { locale: next }, { mascot: 'silent' })
    .then(() => undefined)
    .catch(() => undefined);
}

export function LanguageProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Language>(() => {
    const initial = initialLang();
    currentLang = initial;
    return initial;
  });
  // Optional, never `useAuth`: the browser fixtures render this provider with
  // no AuthProvider above it, and a language switch must not need one.
  const signedIn = !!useOptionalAuth()?.user;
  const signedInRef = useRef(signedIn);
  signedInRef.current = signedIn;

  /**
   * How the change being committed is played: 'vt' (a View Transition, run by
   * src/lib/langSwap.ts), 'css' (the `data-lang-swap` fallback below) or
   * 'instant'. Read once by the effect below, then reset.
   */
  const swapModeRef = useRef<LangSwapMode>('instant');

  const setLang = (next: Language) => {
    const fromDir = lang === 'ar' || lang === 'ckb' ? 'rtl' : 'ltr';
    const toDir = next === 'ar' || next === 'ckb' ? 'rtl' : 'ltr';
    const mode: LangSwapMode = next === lang ? 'instant' : languageSwapMode();
    swapModeRef.current = mode;
    runLanguageSwap(mode, fromDir, toDir, () => {
      currentLang = next;
      setLangState(next);
      // Inside a View Transition the new snapshot is taken right after this:
      // the attribute that picks the font (`lang`) must already be the new one.
      if (mode === 'vt') document.documentElement.lang = next;
    });
    try {
      localStorage.setItem(LANG_KEY, next);
    } catch {
      /* storage unavailable */
    }
    if (signedInRef.current) void persistLocale(next);
  };

  const t = (key: keyof typeof translations['en']) => {
    return translations[lang][key] || translations['en'][key];
  };

  const locBound = (ar: string, en: string, ckb?: string) =>
    lang === 'en' ? en : lang === 'ckb' ? ckb || ar : ar;

  // Arabic and Sorani Kurdish (Arabic script) are both right-to-left.
  const dir = lang === 'ar' || lang === 'ckb' ? 'rtl' : 'ltr';

  useEffect(() => {
    currentLang = lang;
    document.documentElement.dir = dir;
    document.documentElement.lang = lang;
    writeLangCookie(lang);
  }, [dir, lang]);

  /**
   * THE NEW LANGUAGE ARRIVES INSTEAD OF APPEARING.
   *
   * «عند تغيّر اللغة من العربي للانقليزي … تخلي حركة خفيفة سلسلة انميشن ناعم
   *  عند تنقل الكلام من اليمنة لليسرة (حسب اللغة المراد اختيارها) بدل الوضع
   *  الحالي (انتقال لحظي وبدون تأثيرات).»
   *
   * This is deliberately ONE line of state and no render of its own. The
   * language still commits exactly as it did — the tree re-renders, the new
   * strings paint — and this marks the document so CSS can play that paint in.
   * There is no fade-out to wait behind, no second commit, and no component
   * anywhere needs to know it happened, which matters because there are six
   * language switchers in the shop and the animation must not belong to any
   * one of them.
   *
   * It runs AFTER the effect above by declaration order, so
   * `document.documentElement.dir` already holds the NEW direction and the
   * content settles toward the side the new language reads from.
   *
   * THE FIRST RUN IS SKIPPED. A page load is not a language change, and
   * animating it would put a flicker on every cold start.
   *
   * WHERE VIEW TRANSITIONS EXIST THIS IS NOT THE ANIMATION. `setLang` hands
   * the commit to src/lib/langSwap.ts, which plays the whole page out and the
   * new language in (index.css, THE LANGUAGE ARRIVING); this attribute is the
   * fallback for browsers without them, and is skipped under reduced motion.
   * Arabic ↔ Sorani share a direction, so there it is `fade`: nothing travels.
   *
   * THE ATTRIBUTE ALWAYS COMES OFF. `animationend` is the normal path; the
   * timer is the one that matters — a hidden tab does not run animations, so
   * without it a language changed in the background would leave the marker on
   * and the next paint would replay it.
   */
  const firstLangRun = useRef(true);
  const prevDirRef = useRef(dir);
  useEffect(() => {
    if (firstLangRun.current) {
      firstLangRun.current = false;
      return;
    }
    const wasDir = prevDirRef.current;
    prevDirRef.current = dir;
    // Only the fallback path plays `main` in: a View Transition already
    // animated this change, and reduced motion wants none.
    const mode = swapModeRef.current;
    swapModeRef.current = 'instant';
    if (mode !== 'css') return;
    const root = document.documentElement;
    const sameDir = wasDir === dir;
    // Arabic ↔ Sorani read the same way: nothing travels, the page only fades.
    root.setAttribute('data-lang-swap', sameDir ? 'fade' : dir);
    const clear = () => root.removeAttribute('data-lang-swap');
    const timer = window.setTimeout(clear, 400);
    const main = document.querySelector('main');
    main?.addEventListener('animationend', clear, { once: true });
    return () => {
      window.clearTimeout(timer);
      main?.removeEventListener('animationend', clear);
      clear();
    };
  }, [lang, dir]);

  return (
    <LanguageContext.Provider value={{ lang, setLang, t, loc: locBound, dir }}>
      {children}
    </LanguageContext.Provider>
  );
}

export function useLanguage() {
  const context = useContext(LanguageContext);
  if (context === undefined) {
    throw new Error('useLanguage must be used within a LanguageProvider');
  }
  return context;
}

/**
 * The reader's language where a shared input may be drawn outside the provider
 * (a test's static render, a widget mounted on its own): Arabic then, as the
 * site's default — never a throw.
 */
export function useOptionalLanguage(): Language {
  return useContext(LanguageContext)?.lang ?? 'ar';
}
