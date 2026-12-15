# Admin console design (2026-12-14)

The owner's admin (`/admin`, src/pages/Admin.tsx) is a work tool: flat, quiet,
dense on a desk, thumb-sized on a phone. This file is the rulebook for every
admin screen; the API cheat sheet of the kit is in the JSDoc of
src/components/adminKit/*.

## The scope

- `AdminShell` (src/components/adminShell/AdminShell.tsx) puts the class
  `adm` on its root and the attribute `data-adm` on `<html>` while it is
  mounted, so dialogs, sheets and toasts portaled to `<body>` are flat too.
- The tokens are overridden on `html[data-adm]` in
  src/components/adminKit/admin.css: no clay shadows (hairline borders
  instead), radii 6–8 px (10/12 for the two largest), quieter surfaces, light
  theme an off-white cream (never pure white), dark theme a near-black canvas.
- Controls: 36 px buttons and 38 px fields with a precise pointer on a screen
  of 768 px and wider; 44 px and more on touch. Every shell control is 44 px
  on a phone.
- Gold is for ONE thing per screen: the main action (`PageHeader primary`,
  `.adm-primary`) and the active nav item. Status uses the tone colours of
  `StatusPill`; nothing else is gold.
- Every existing tab picks the look up with no code change. A tab that sets
  its own colours (a purple button) keeps them until its page is redesigned.

## The CSS

- ONE admin sheet, `admin.css`, imported by the shell only. Vite emits it
  with the lazy `Admin` route chunk (`Admin-*.css`); no customer or merchant
  page downloads it. tests/bundleBudget.test.ts gates it on its own
  (`ADMIN_CSS_BUDGET`, 16 KB gzip; 5.0 KB at the foundation) and proves it is
  outside every public static closure.
- **No new Tailwind utilities in admin code.** Tailwind scans all of `src`,
  so a new utility class lands in the PUBLIC stylesheet, which has about
  120 B left under its 60 KB gate. Use the existing utilities a screen already
  uses, the kit, or plain `adm-*` classes.
- Page-specific CSS goes in `src/components/adminKit/pages/<page>.css`
  (support, users, trade-in, price-reports, reviews exist, imported by
  admin.css), with `adm-<page>-*` class names. Keep each under ~2 KB gzip.
- Logical properties only (`inline-start`, `block-end`, `margin-inline`);
  the console is RTL first.
- Overrides of ui/* looks live in `@layer components`, so a tab's utilities
  still win.

## The shell

- Desktop (≥ 1024 px): sidebar of sections with badges (collapse to a 60 px
  icon rail, remembered in `levo_dash_sidebar_collapsed`), top bar with the
  breadcrumb, the ⌘K / Ctrl+K jump (ui/CommandPalette), language + theme and
  the account menu (ui/Menu).
- Tablet (768–1023): the icon rail always.
- Phone (< 768): a slim top bar (title, jump, account) and a bottom bar of
  four: Overview, Orders, Support (badge), More. «المزيد» is a sheet of every
  tab by section with a search field.
- `topbarSlot`: a tab may portal its own search into `#dash-topbar-slot`
  (Products, Taxonomy). On a phone it becomes the top bar's second row. When
  the slot holds an input, the shell leaves ⌘K to it.
- Tab ids, `?tab=` addresses, permissions, badges, the lazy Suspense per panel
  and the Toaster are unchanged. Back/forward re-reads `?tab=`.

## Phone back button

`useBackClose(open, onClose)` (adminKit/useBackClose.ts) gives anything that
floats over the screen — a sheet, a drawer, a full-screen detail, the
palette — a history entry, so the phone's back button closes it before it
leaves the page. Closing it from the UI removes the entry again. `DetailPane`
uses it already; use it for any other sheet a page opens.

## The kit (src/components/adminKit, import from `'../adminKit'`)

| Piece | Use |
|---|---|
| `PageHeader` | title, subtitle, one gold `primary`, a few `actions`, the rest in `menu` |
| `Toolbar`, `SearchInput`, `StatusTabs`, `FilterChips`, `SortSelect` | the row above a list |
| `DataView` | a list: table when wide, cards on a phone; selection + bulk bar, row menu, sort, load more or pages, skeleton / empty / error |
| `SplitView` + `DetailPane` | list + detail: docked at ≥ 1280 px (≥ 1024 with `inbox`), a drawer below, full screen on a phone |
| `Panel`, `Section` | a bordered block with a header; a plain titled group |
| `FieldGroup`, `FormRow`, `StickyActionBar` | forms; save / revert stay in reach |
| `KeyValueList`, `Timeline`, `Stat`, `StatusPill`, `Avatar`, `EmptyState`, `Kbd` | display |
| `ConfirmAction` | a press that asks first (ui/ConfirmDialog), keeps the dialog on failure |
| `adminDate`, `adminShortDate` | a date on an admin screen: Latin digits in every language, Sorani month names where the browser has them else the Iraqi Arabic ones (never English), Baghdad's day; `{ time: true }` adds 09:05; short form «23/01/2027» built from parts |

Rules for every screen:

1. Words in Arabic, English and real Sorani (`loc(ar, en, ckb)`); never a raw
   id or English word on the Arabic screen.
2. Numbers, phones, ids and money inside `<bdi dir="ltr">` (`KeyValueList`
   `ltr`, `.adm-num`).
3. A list never scrolls the page sideways: `DataView` turns into cards.
4. One gold action per screen.
5. Reuse ui/* (Button, IconButton, Menu, Sheet, ConfirmDialog, Switch,
   Badge's StatusChip, AsyncStates) before writing a new control.
