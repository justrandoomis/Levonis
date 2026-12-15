/**
 * THE ADMIN KIT — `import { PageHeader, DataView, … } from '../adminKit';`
 *
 * Generic, typed, RTL-first pieces for the admin console's screens, in the
 * flat work-tool look (docs/ADMIN_DESIGN.md). Every string a page shows is
 * passed in by the page (three languages); the kit's own few words live in
 * ./strings.ts. Styles: ./admin.css, loaded by the admin shell (a lazy,
 * admin-only sheet) — use the kit and its `adm-*` classes, never a new
 * Tailwind utility (those land in every customer's first paint).
 */
export { PageHeader, type PageHeaderProps, type PrimaryAction } from './PageHeader';
export { Toolbar, SearchInput, StatusTabs, FilterChips, SortSelect, useDebouncedValue, type SearchInputProps, type FilterOption } from './Toolbar';
export { DataView, type DataColumn, type DataViewProps, type DataViewSelection, type DataViewSort } from './DataView';
export { DetailPane, SplitView, type DetailPaneProps, type SplitViewProps } from './DetailPane';
export { Kbd, StatusPill, Avatar, Stat, EmptyState, Timeline, KeyValueList, initialsOf, type PillTone, type TimelineEvent, type KeyValue } from './display';
export { Panel, Section, FieldGroup, FormRow, StickyActionBar, ConfirmAction } from './layout';
export { useBackClose } from './useBackClose';
export { StaffNotes, type StaffNotesProps, type StaffNoteSubject, type StaffNote } from './StaffNotes';
export { K as KIT_WORDS, say } from './strings';
export { adminDate, adminShortDate, adminDateLocales, type AdminDateLang } from './dates';
