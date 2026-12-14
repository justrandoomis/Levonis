/**
 * THE ADMIN SHELL — the frame around every admin tab (docs/ADMIN_DESIGN.md).
 *
 * It replaced DashboardLayout, which only the admin used. Same contract:
 * Admin.tsx passes the tabs (ids, labels, icons, sections, badges — and so
 * the permissions, because a tab a role may not see is simply not passed),
 * the active tab and the change handler; the shell lays them out.
 *
 *   ≥ 1024 px  a compact sidebar by section, collapsible to an icon rail
 *              (remembered), and a top bar: breadcrumb + page title, the
 *              page's own slot (#dash-topbar-slot), «search or jump» (⌘K /
 *              Ctrl+K), language + theme, the account menu.
 *   768–1023   the icon rail, the same top bar.
 *   < 768      a slim top bar (title, search, account) and a bottom bar with
 *              four fixed slots — Overview, Orders, Support (its badge),
 *              More — where «More» is a sheet with every tab by section and
 *              a search field. The back button closes a sheet first.
 *
 * WHAT STAYS PUT ACROSS A WIDTH CHANGE. The column, the top bar, the slot and
 * the page are the same elements at every width (only CSS moves them), so
 * rotating an iPad across 768 px never remounts the open tab or detaches the
 * slot a tab portalled into.
 *
 * THE FLAT LOOK. `html[data-adm]` is set while the shell is mounted: the
 * admin sheet (../adminKit/admin.css, a lazy admin-only chunk) re-points the
 * design tokens under it, so every existing tab — and every dialog it portals
 * to <body> — is flat without a change inside it.
 *
 * STACKING. The content column has no z-index (a z-index would open a
 * stacking context and trap every dialog rendered inside a page); dialogs
 * portal to <body>.
 */
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ChevronsLeft, ChevronsRight, LogOut, Menu as MenuIcon, Search, Settings as SettingsIcon, Store, User } from 'lucide-react';
import '../adminKit/admin.css';
import { useLanguage } from '../../LanguageContext';
import { useAuth } from '../../AuthContext';
import { api } from '../../lib/api';
import { mayLeave } from '../../lib/leaveGuard';
import { useMediaQuery } from '../../lib/useMediaQuery';
import { useCommunityAccess } from '../../pages/community/access';
import LangThemeButton from '../LangThemeSheet';
import { CommandPalette, isPaletteShortcut, type CommandGroup } from '../ui/CommandPalette';
import { Avatar, Kbd } from '../adminKit/display';
import { useBackClose } from '../adminKit/useBackClose';
import { countText, PHONE_TABS, readCollapsed, sidebarSections, W, writeCollapsed, type SidebarItem } from './nav';

export type { SidebarItem } from './nav';

const MoreSheet = React.lazy(() => import('./MoreSheet'));

interface AdminShellProps {
  /** The brand's second word, beside the mark («ADMIN»). */
  title?: string;
  sidebarItems: SidebarItem[];
  activeTab: string;
  onTabChange: (id: string) => void;
  children: React.ReactNode;
  /**
   * Keep the empty #dash-topbar-slot in the top bar: the products, taxonomy,
   * trade-in, warranties, benefits and price-protection tabs portal their own
   * breadcrumb and quick-find into it (the shell's breadcrumb steps aside).
   */
  topbarSlot?: boolean;
}

const TAB_BAR_PX = 56;

export default function AdminShell({ title = 'ADMIN', sidebarItems, activeTab, onTabChange: changeTab, children, topbarSlot }: AdminShellProps) {
  const { dir, loc } = useLanguage();
  const navigate = useNavigate();
  const { user, isAuthenticated, logout } = useAuth();
  const isPhone = !useMediaQuery('(min-width: 768px)');
  const isDesktop = useMediaQuery('(min-width: 1024px)');
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const [moreOpen, setMoreOpen] = useState(false);
  const [moreMounted, setMoreMounted] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [myStoreId, setMyStoreId] = useState<string | null>(null);
  const slotRef = useRef<HTMLDivElement>(null);
  const accountRef = useRef<HTMLDivElement>(null);
  const say = (w: readonly [string, string, string]) => loc(w[0], w[1], w[2]);

  // Every way to another tab asks the open screen first when it holds unsaved
  // work (lib/leaveGuard.ts): the sidebar, the bottom bar, «More», the palette.
  const onTabChange = useCallback(
    (id: string) => {
      if (id !== activeTab && !mayLeave()) return;
      changeTab(id);
    },
    [activeTab, changeTab]
  );
  const go = (to: string) => {
    if (mayLeave()) navigate(to);
  };

  // ---- the flat scope on <html>, for the page and everything it portals
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.setAttribute('data-adm', '');
    return () => root.removeAttribute('data-adm');
  }, []);

  // ---- the phone's tab bar owns the bottom edge: toasts sit above it
  useEffect(() => {
    if (!isPhone) return;
    const root = document.documentElement;
    const before = root.style.getPropertyValue('--shell-bottom-inset');
    root.style.setProperty('--shell-bottom-inset', `${TAB_BAR_PX}px`);
    return () => {
      if (before) root.style.setProperty('--shell-bottom-inset', before);
      else root.style.removeProperty('--shell-bottom-inset');
    };
  }, [isPhone]);

  const current = sidebarItems.find((i) => i.id === activeTab);
  const pageTitle = current?.label ?? say(W.admin);

  // ---- the browser tab says where the owner is
  useEffect(() => {
    const previous = document.title;
    document.title = `${pageTitle} · ${say(W.admin)} · Levonis`;
    return () => {
      document.title = previous;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageTitle, loc]);

  // ---- ⌘K / Ctrl+K: the jump palette — unless the open tab put its own
  // quick-find in the top bar slot (the products tab): then it is that one's.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !isPaletteShortcut(e)) return;
      if (slotRef.current?.querySelector('input')) return;
      if (document.querySelector('[aria-modal="true"]')) return;
      e.preventDefault();
      setPaletteOpen(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // ---- the account menu closes on a press outside it and on Escape
  useEffect(() => {
    if (!accountOpen) return;
    const onDown = (e: MouseEvent) => {
      if (accountRef.current && !accountRef.current.contains(e.target as Node)) setAccountOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setAccountOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [accountOpen]);

  // ---- the phone's back button closes what is open first
  useBackClose(moreOpen, () => setMoreOpen(false));
  useBackClose(paletteOpen, () => setPaletteOpen(false));
  useBackClose(accountOpen && isPhone, () => setAccountOpen(false));

  // A wider screen has no «More»: a sheet left open across 768 px closes.
  useEffect(() => {
    if (!isPhone) setMoreOpen(false);
  }, [isPhone]);

  /**
   * «متجري». While Levo Community is shut for this viewer
   * (`may_enter === false`, worker/lib/communityGate.ts) the store's public
   * page is behind that wall, so this opens the console the store is run
   * from instead. An unknown or failed answer keeps the link.
   */
  const { access: communityAccess } = useCommunityAccess();
  const communityShut = communityAccess?.may_enter === false;
  useEffect(() => {
    if (!isAuthenticated) return;
    let cancelled = false;
    api
      .get<{ merchant: { id: string } | null }>('/api/community/my-store')
      .then((data) => {
        if (!cancelled && data.merchant) setMyStoreId(data.merchant.id);
      })
      .catch(() => {
        /* no store or a transient error — the fallback below */
      });
    return () => {
      cancelled = true;
    };
  }, [isAuthenticated]);
  const goToMyStore = () => {
    if (communityShut) go('/merchant');
    else if (myStoreId) go(`/community/store/${myStoreId}`);
    else go('/edit-profile');
  };
  const handleLogout = async () => {
    if (!mayLeave()) return;
    try {
      await logout();
    } finally {
      navigate('/auth');
    }
  };
  const settingsTabId = sidebarItems.find((i) => i.id === 'store_settings')?.id ?? null;

  const sections = useMemo(() => sidebarSections(sidebarItems), [sidebarItems]);
  const paletteGroups: CommandGroup[] = useMemo(
    () =>
      sections.map((s) => ({
        id: s.id,
        label: s.label,
        items: s.items.map((i) => ({
          id: i.id,
          label: i.label,
          hint: s.label,
          keywords: [i.id.replace(/_/g, ' ')],
          icon: <i.icon aria-hidden="true" className="adm-palette-icon" />,
          onSelect: () => onTabChange(i.id),
        })),
      })),
    [sections, onTabChange]
  );

  const rail = !isDesktop || collapsed;
  const CollapseIcon = collapsed ? (dir === 'rtl' ? ChevronsLeft : ChevronsRight) : dir === 'rtl' ? ChevronsRight : ChevronsLeft;
  const userName = user?.name || user?.username || user?.email || say(W.account);
  const phoneTabs = PHONE_TABS.map((id) => sidebarItems.find((i) => i.id === id)).filter((i): i is SidebarItem => !!i);
  const onMore = !phoneTabs.some((t) => t.id === activeTab);

  const navButton = (item: SidebarItem) => (
    <button
      key={item.id}
      type="button"
      data-tab={item.id}
      className="adm-nav-item"
      onClick={() => onTabChange(item.id)}
      title={rail ? item.label : undefined}
      aria-label={rail ? (item.badge ? `${item.label} (${item.badge})` : item.label) : undefined}
      aria-current={activeTab === item.id ? 'page' : undefined}
    >
      <item.icon aria-hidden="true" />
      {!rail && <span className="adm-nav-label">{item.label}</span>}
      {!!item.badge &&
        (rail ? (
          <span className="adm-dot" aria-hidden="true" />
        ) : (
          <span className="adm-count" dir="ltr">
            {countText(item.badge)}
          </span>
        ))}
    </button>
  );

  return (
    <div className="adm" dir={dir} data-layout={isPhone ? 'phone' : isDesktop ? 'desktop' : 'tablet'}>
      {!isPhone && (
        <aside className="adm-side" data-rail={rail || undefined} aria-label={say(W.mainMenu)}>
          <div className="adm-brand">
            <button type="button" className="adm-logo" onClick={() => go('/')} title={say(W.home)} aria-label={say(W.home)}>
              <span className="adm-logo-mark" aria-hidden="true">
                L
              </span>
              {!rail && <span>{title}</span>}
            </button>
            {isDesktop && !collapsed && (
              <button
                type="button"
                className="adm-icon-btn adm-collapse"
                onClick={() => {
                  setCollapsed(true);
                  writeCollapsed(true);
                }}
                title={say(W.collapse)}
                aria-label={say(W.collapse)}
              >
                <CollapseIcon aria-hidden="true" />
              </button>
            )}
          </div>
          <nav className="adm-nav">
            {sections.map((s) => (
              <div key={s.id} className="adm-nav-group">
                {rail ? <div className="adm-nav-sep" aria-hidden="true" /> : s.label && <p className="adm-nav-sec">{s.label}</p>}
                {s.items.map(navButton)}
              </div>
            ))}
          </nav>
          {isDesktop && collapsed && (
            <div className="adm-side-foot">
              <button
                type="button"
                className="adm-nav-item"
                onClick={() => {
                  setCollapsed(false);
                  writeCollapsed(false);
                }}
                title={say(W.expand)}
                aria-label={say(W.expand)}
              >
                <CollapseIcon aria-hidden="true" />
              </button>
            </div>
          )}
        </aside>
      )}

      {/* `relative` with NO z-index (see STACKING above). */}
      <div className="adm-col">
        <header className="adm-top">
          <nav className="adm-crumbs" aria-label={loc('مسار الصفحة', 'Breadcrumb', 'ڕێڕەوی پەڕە')}>
            <ol>
              {current?.sectionLabel && <li className="adm-crumb-x">{current.sectionLabel}</li>}
              <li aria-current="page" className="adm-trunc">
                <h1 className="adm-title">{pageTitle}</h1>
              </li>
            </ol>
          </nav>
          {topbarSlot && <div id="dash-topbar-slot" ref={slotRef} className="adm-slot" />}
          <div className="adm-top-end">
            {isDesktop ? (
              <button type="button" className="adm-jump" onClick={() => setPaletteOpen(true)} aria-label={say(W.jumpLabel)} aria-haspopup="dialog">
                <Search aria-hidden="true" />
                <span>{say(W.jump)}</span>
                <Kbd>{/Mac|iPhone|iPad/.test(typeof navigator === 'undefined' ? '' : navigator.platform) ? '⌘K' : 'Ctrl K'}</Kbd>
              </button>
            ) : (
              <button type="button" className="adm-icon-btn" onClick={() => setPaletteOpen(true)} aria-label={say(W.jumpLabel)} title={say(W.jumpLabel)} aria-haspopup="dialog">
                <Search aria-hidden="true" />
              </button>
            )}
            {!isPhone && <LangThemeButton variant="dash" />}
            <div ref={accountRef} style={{ position: 'relative' }}>
              <button
                type="button"
                className="adm-icon-btn adm-avatar-btn"
                onClick={() => setAccountOpen((v) => !v)}
                aria-label={say(W.account)}
                aria-expanded={accountOpen}
                aria-haspopup="menu"
                data-action="account"
              >
                <Avatar name={userName} size={30} />
              </button>
              {accountOpen && (
                <div className="adm-menu" role="menu" aria-label={say(W.account)}>
                  <div className="adm-menu-who" role="presentation">
                    <b>{userName}</b>
                    {user?.email && <span dir="ltr">{user.email}</span>}
                  </div>
                  <button type="button" role="menuitem" className="adm-menu-item" onClick={() => { setAccountOpen(false); goToMyStore(); }}>
                    <Store aria-hidden="true" /> {myStoreId ? say(W.viewPage) : say(W.setupPage)}
                  </button>
                  {settingsTabId && (
                    <button type="button" role="menuitem" className="adm-menu-item" onClick={() => { setAccountOpen(false); onTabChange(settingsTabId); }}>
                      <SettingsIcon aria-hidden="true" /> {say(W.settings)}
                    </button>
                  )}
                  <button type="button" role="menuitem" className="adm-menu-item" onClick={() => { setAccountOpen(false); go('/'); }}>
                    <User aria-hidden="true" /> {say(W.home)}
                  </button>
                  <button type="button" role="menuitem" className="adm-menu-item" data-danger onClick={() => { setAccountOpen(false); void handleLogout(); }}>
                    <LogOut aria-hidden="true" /> {say(W.logout)}
                  </button>
                </div>
              )}
            </div>
          </div>
        </header>

        {/* THE BOTTOM PADDING IS PUBLISHED as --admin-main-pb (admin.css): a
            sticky footer inside a screen (the product form's save bar) cancels
            exactly this much to reach the bottom edge. */}
        <main className="adm-main custom-scrollbar" data-scroll-owner>
          <div className="adm-page">{children}</div>
        </main>
      </div>

      {isPhone && (
        <nav className="adm-tabbar" aria-label={say(W.mainMenu)} data-admin-tabbar>
          {phoneTabs.map((item) => (
            <button
              key={item.id}
              type="button"
              data-tab={item.id}
              className="adm-tab"
              aria-current={activeTab === item.id ? 'page' : undefined}
              aria-label={item.badge ? `${item.label} (${item.badge})` : undefined}
              onClick={() => onTabChange(item.id)}
            >
              <item.icon aria-hidden="true" />
              <span>{item.label}</span>
              {!!item.badge && (
                <span className="adm-count" dir="ltr" aria-hidden="true">
                  {countText(item.badge)}
                </span>
              )}
            </button>
          ))}
          <button
            type="button"
            className="adm-tab"
            data-on={onMore || undefined}
            aria-expanded={moreOpen}
            aria-haspopup="dialog"
            onClick={() => {
              setMoreMounted(true);
              setMoreOpen(true);
            }}
          >
            <MenuIcon aria-hidden="true" />
            <span>{say(W.more)}</span>
          </button>
        </nav>
      )}

      {moreMounted && (
        <React.Suspense fallback={null}>
          <MoreSheet
            open={moreOpen}
            onClose={() => setMoreOpen(false)}
            items={sidebarItems}
            activeTab={activeTab}
            onSelect={(id) => {
              setMoreOpen(false);
              onTabChange(id);
            }}
          />
        </React.Suspense>
      )}

      <CommandPalette
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        groups={paletteGroups}
        recentKey="levo_admin_jump_recent"
        placeholder={say(W.jumpPlaceholder)}
        label={say(W.jumpLabel)}
      />
    </div>
  );
}
