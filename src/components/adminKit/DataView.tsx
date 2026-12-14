/**
 * DATAVIEW — ONE list component: a table where the CONTAINER is wide enough,
 * a card list where it is not, both from the same column definitions.
 *
 * Built on the house list rules (ui/DataList, src/lib/listView.ts): only one
 * of the two structures is ever mounted (a screen reader never hears a row
 * twice); not-loaded is a skeleton of the right shape, a failure is the shared
 * ErrorState with retry (never «empty»), a failed refresh keeps its rows, and
 * only a successful, empty answer shows the empty state.
 *
 * What it adds for the admin:
 *   ROW CLICK (`onRowClick`): the whole row / card opens the record — but a
 *     press on a control inside it (checkbox, a button, a link, the actions
 *     menu, anything marked `data-no-row`) or a drag that selected text does
 *     not. The title cell is a real button, so the keyboard has the same way
 *     in. `activeKey` marks the row whose detail is open (gold start bar).
 *   SELECTION + BULK BAR: a checkbox per row, select-all with «some» shown
 *     as mixed, and while anything is picked a bar with the count and the
 *     caller's bulk actions. It sticks to the bottom of the screen while the
 *     list is longer than it.
 *   STICKY HEADER: the table's header row stays on top while the page scrolls.
 *   SORT: a sortable column's header is a button (aria-sort on the column).
 *   MORE: `loadMore` (a «عرض المزيد» button) or `pagination` (prev / next).
 */
import React, { useLayoutEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, MoreHorizontal } from 'lucide-react';
import { useLanguage } from '../../LanguageContext';
import { isWideLayout, listView } from '../../lib/listView';
import { ErrorState } from '../ui/AsyncStates';
import { Button, IconButton } from '../ui/Button';
import { Menu, type MenuEntry } from '../ui/Menu';
import { Checkbox } from '../ui/Switch';
import { EmptyState } from './display';
import { K, say } from './strings';

export interface DataColumn<T> {
  id: string;
  /** Column header on the table; the field's label on a card. */
  header: React.ReactNode;
  cell: (row: T) => React.ReactNode;
  /**
   * Its part on a card: `title` (the row's name — one column; default the
   * first), `badge` (a status at the card's top end), `meta` (a quiet line
   * under the title), `field` (label/value pair — the default) or `hidden`.
   */
  card?: 'title' | 'badge' | 'meta' | 'field' | 'hidden';
  /** Money, counts: end-aligned and tabular. */
  numeric?: boolean;
  /** Table column width: '9rem', '30%'. */
  width?: string;
  /** The header becomes a sort button (needs `sort` on the DataView). */
  sortable?: boolean;
  /** Hide this column from the TABLE (card still shows it per `card`). */
  tableHidden?: boolean;
}

export interface DataViewSelection {
  selected: ReadonlySet<string>;
  onChange: (next: Set<string>) => void;
  /** The bulk actions (Buttons), shown while anything is selected. */
  actions?: React.ReactNode;
}

export interface DataViewSort {
  by: string;
  dir: 'asc' | 'desc';
  onChange: (by: string, dir: 'asc' | 'desc') => void;
}

export interface DataViewProps<T> {
  /** What the list is: the table's caption, the card list's name. */
  label: string;
  columns: DataColumn<T>[];
  /** undefined/null until the first answer — never `[]` for «not loaded». */
  rows: readonly T[] | null | undefined;
  rowKey: (row: T) => string;
  loading?: boolean;
  error?: unknown;
  onRetry?: () => void;
  empty?: { title?: string; description?: string; action?: React.ReactNode; icon?: React.ReactNode };
  onRowClick?: (row: T) => void;
  /** The row whose detail is open. */
  activeKey?: string | null;
  rowActions?: (row: T) => MenuEntry[];
  /** The row's name, for its checkbox, its actions button and its open button. */
  rowLabel?: (row: T) => string;
  selection?: DataViewSelection;
  sort?: DataViewSort;
  loadMore?: { hasMore: boolean; loading?: boolean; onLoadMore: () => void; label?: string };
  pagination?: { page: number; pageCount: number; onPage: (page: number) => void; summary?: React.ReactNode };
  /** Container width (px) from which the table replaces the cards. Default 640. */
  wideAt?: number;
  /** Force one shape. */
  mode?: 'auto' | 'table' | 'cards';
  skeletonRows?: number;
  className?: string;
}

/** Presses that belong to a control inside the row, not to the row. */
const NOT_ROW = 'button:not([data-row-open]),a,input,select,textarea,label,[role="menuitem"],[role="checkbox"],[data-no-row]';

function useWide(wideAt: number, mode: DataViewProps<unknown>['mode']): [React.RefObject<HTMLDivElement | null>, boolean | null] {
  const ref = useRef<HTMLDivElement | null>(null);
  const [wide, setWide] = useState<boolean | null>(mode === 'table' ? true : mode === 'cards' ? false : null);
  useLayoutEffect(() => {
    if (mode === 'table' || mode === 'cards') {
      setWide(mode === 'table');
      return;
    }
    const el = ref.current;
    if (!el) return;
    const measure = () => setWide((was) => isWideLayout(el.clientWidth, wideAt, was));
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [wideAt, mode]);
  return [ref, wide];
}

export function DataView<T>({
  label,
  columns,
  rows,
  rowKey,
  loading = false,
  error,
  onRetry,
  empty,
  onRowClick,
  activeKey,
  rowActions,
  rowLabel,
  selection,
  sort,
  loadMore,
  pagination,
  wideAt = 640,
  mode = 'auto',
  skeletonRows = 6,
  className = '',
}: DataViewProps<T>) {
  const { loc, dir } = useLanguage();
  const [ref, wide] = useWide(wideAt, mode);
  const view = listView(rows, loading, error);
  const list = rows ?? [];
  const keys = list.map(rowKey);
  const chosen = selection ? keys.filter((k) => selection.selected.has(k)) : [];
  const allChosen = keys.length > 0 && chosen.length === keys.length;
  const nameOf = (row: T) => rowLabel?.(row) ?? rowKey(row);
  const titleCol = columns.find((c) => c.card === 'title') ?? columns[0];
  const tableCols = columns.filter((c) => !c.tableHidden);
  const selectedCount = loc(`${chosen.length} محدد`, `${chosen.length} selected`, `${chosen.length} هەڵبژێردراو`);

  const toggle = (key: string, on: boolean) => {
    if (!selection) return;
    const next = new Set(selection.selected);
    if (on) next.add(key);
    else next.delete(key);
    selection.onChange(next);
  };
  const toggleAll = (on: boolean) => {
    if (!selection) return;
    const next = new Set(selection.selected);
    for (const k of keys) {
      if (on) next.add(k);
      else next.delete(k);
    }
    selection.onChange(next);
  };

  const rowPress = (row: T, key: string) => (e: React.MouseEvent<HTMLElement>) => {
    const target = e.target as Element;
    const own = target.closest(NOT_ROW);
    if (own && e.currentTarget.contains(own)) return;
    if ((window.getSelection?.()?.toString() ?? '') !== '') return;
    // While rows are being picked, a press picks (a mail app's rule).
    if (selection && chosen.length > 0) toggle(key, !selection.selected.has(key));
    else onRowClick?.(row);
  };

  const title = (row: T) => {
    const content = titleCol.cell(row);
    return onRowClick ? (
      <button type="button" data-row-open className="adm-dv-open" onClick={() => onRowClick(row)}>
        {content}
      </button>
    ) : (
      content
    );
  };

  const actionsMenu = (row: T) => {
    const entries = rowActions?.(row) ?? [];
    if (entries.length === 0) return null;
    const name = `${say(loc, K.actions)}: ${nameOf(row)}`;
    return <Menu label={name} items={entries} trigger={(p) => <IconButton {...p} label={name} icon={<MoreHorizontal aria-hidden="true" />} />} />;
  };

  const header = (c: DataColumn<T>) => {
    if (!c.sortable || !sort) return c.header;
    const on = sort.by === c.id;
    const nextDir = on && sort.dir === 'asc' ? 'desc' : 'asc';
    return (
      <button type="button" className="adm-dv-sort" data-on={on || undefined} onClick={() => sort.onChange(c.id, on ? nextDir : 'asc')}>
        {c.header}
        {on && (sort.dir === 'asc' ? <ArrowUp aria-hidden="true" /> : <ArrowDown aria-hidden="true" />)}
      </button>
    );
  };

  const skeleton = () =>
    wide ? (
      <table>
        <caption className="sr-only">{label}</caption>
        <tbody>
          {Array.from({ length: skeletonRows }, (_, i) => (
            <tr key={i}>
              {tableCols.map((c, j) => (
                <td key={c.id}>
                  <span className="adm-sk" style={{ inlineSize: j === 0 ? '70%' : '45%' }} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    ) : (
      <ul>
        {Array.from({ length: skeletonRows }, (_, i) => (
          <li key={i} className="adm-dv-card">
            <div className="adm-dv-card-main">
              <span className="adm-sk" style={{ inlineSize: '60%', blockSize: 14 }} />
              <span className="adm-sk" style={{ inlineSize: '40%', marginBlockStart: 8 }} />
            </div>
          </li>
        ))}
      </ul>
    );

  const table = () => (
    <div className="adm-dv-scroll">
      <table>
        <caption className="sr-only">{label}</caption>
        <thead>
          <tr>
            {selection && (
              <th scope="col" className="adm-dv-check">
                <Checkbox checked={allChosen} indeterminate={chosen.length > 0 && !allChosen} onChange={toggleAll} aria-label={say(loc, K.selectAll)} />
              </th>
            )}
            {tableCols.map((c) => (
              <th
                key={c.id}
                scope="col"
                style={c.width ? { inlineSize: c.width } : undefined}
                data-num={c.numeric || undefined}
                aria-sort={sort && c.sortable && sort.by === c.id ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}
              >
                {header(c)}
              </th>
            ))}
            {rowActions && (
              <th scope="col" className="adm-dv-act">
                <span className="sr-only">{say(loc, K.actions)}</span>
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {list.map((row) => {
            const key = rowKey(row);
            const on = !!selection?.selected.has(key);
            return (
              <tr
                key={key}
                data-row={key}
                aria-selected={selection ? on : undefined}
                data-active={activeKey === key || undefined}
                data-click={onRowClick ? '' : undefined}
                onClick={onRowClick || selection ? rowPress(row, key) : undefined}
              >
                {selection && (
                  <td className="adm-dv-check">
                    <Checkbox checked={on} onChange={(v) => toggle(key, v)} aria-label={loc(`تحديد ${nameOf(row)}`, `Select ${nameOf(row)}`, `هەڵبژاردنی ${nameOf(row)}`)} />
                  </td>
                )}
                {tableCols.map((c) => (
                  <td key={c.id} data-num={c.numeric || undefined} data-title={c === titleCol || undefined}>
                    {c === titleCol ? title(row) : c.cell(row)}
                  </td>
                ))}
                {rowActions && <td className="adm-dv-act">{actionsMenu(row)}</td>}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );

  const cards = () => {
    const meta = columns.filter((c) => c.card === 'meta');
    const badges = columns.filter((c) => c.card === 'badge');
    const fields = columns.filter((c) => c !== titleCol && (c.card ?? 'field') === 'field');
    return (
      <ul aria-label={label}>
        {list.map((row) => {
          const key = rowKey(row);
          const on = !!selection?.selected.has(key);
          return (
            <li
              key={key}
              data-row={key}
              className="adm-dv-card"
              aria-selected={selection ? on : undefined}
              data-active={activeKey === key || undefined}
              data-click={onRowClick ? '' : undefined}
              onClick={onRowClick || selection ? rowPress(row, key) : undefined}
            >
              {selection && <Checkbox checked={on} onChange={(v) => toggle(key, v)} aria-label={loc(`تحديد ${nameOf(row)}`, `Select ${nameOf(row)}`, `هەڵبژاردنی ${nameOf(row)}`)} />}
              <div className="adm-dv-card-main">
                <div className="adm-dv-card-top">
                  <div className="adm-dv-card-title">{title(row)}</div>
                  {badges.map((c) => (
                    <div key={c.id}>{c.cell(row)}</div>
                  ))}
                </div>
                {meta.length > 0 && (
                  <div className="adm-dv-card-meta">
                    {meta.map((c) => (
                      <span key={c.id}>{c.cell(row)}</span>
                    ))}
                  </div>
                )}
                {fields.length > 0 && (
                  <dl>
                    {fields.map((c) => (
                      <div key={c.id}>
                        <dt>{c.header}</dt>
                        <dd className={c.numeric ? 'adm-num' : undefined}>{c.cell(row)}</dd>
                      </div>
                    ))}
                  </dl>
                )}
              </div>
              {rowActions && <div data-no-row>{actionsMenu(row)}</div>}
            </li>
          );
        })}
      </ul>
    );
  };

  const PrevIcon = dir === 'rtl' ? ChevronRight : ChevronLeft;
  const NextIcon = dir === 'rtl' ? ChevronLeft : ChevronRight;

  const footer = () => (
    <>
      {loadMore?.hasMore && (
        <div className="adm-dv-more">
          <Button variant="ghost" size="sm" loading={loadMore.loading} onClick={loadMore.onLoadMore}>
            {loadMore.label ?? say(loc, K.loadMore)}
          </Button>
        </div>
      )}
      {pagination && pagination.pageCount > 1 && (
        <nav className="adm-dv-pages" aria-label={label}>
          <span className="adm-num">{pagination.summary ?? `${pagination.page} / ${pagination.pageCount}`}</span>
          <span className="adm-row">
            <IconButton label={say(loc, K.prev)} icon={<PrevIcon aria-hidden="true" />} disabled={pagination.page <= 1} onClick={() => pagination.onPage(pagination.page - 1)} />
            <IconButton label={say(loc, K.next)} icon={<NextIcon aria-hidden="true" />} disabled={pagination.page >= pagination.pageCount} onClick={() => pagination.onPage(pagination.page + 1)} />
          </span>
        </nav>
      )}
    </>
  );

  const content = () => {
    if (wide === null) return null;
    if (view === 'error') return <ErrorState error={error} onRetry={onRetry} compact />;
    if (view === 'empty') return <div className="adm-dv-box"><EmptyState {...empty} /></div>;
    return (
      <>
        {view === 'stale' && <ErrorState error={error} onRetry={onRetry} compact />}
        <div className="adm-dv-box" data-density="compact" aria-busy={view === 'skeleton' || view === 'refreshing' || undefined}>
          {view === 'skeleton' ? skeleton() : wide ? table() : cards()}
          {view !== 'skeleton' && footer()}
        </div>
      </>
    );
  };

  return (
    <div ref={ref} className={`adm-dv ${className}`} data-dataview={wide === null ? 'measuring' : wide ? 'table' : 'cards'} data-view={view}>
      <p className="sr-only" aria-live="polite">
        {chosen.length > 0 ? selectedCount : ''}
      </p>
      {content()}
      {selection && chosen.length > 0 && (
        <div className="adm-dv-bulk" data-dataview-bulk>
          <b>{selectedCount}</b>
          {selection.actions}
          <Button variant="ghost" size="sm" onClick={() => selection.onChange(new Set())}>
            {say(loc, K.clearSelection)}
          </Button>
        </div>
      )}
    </div>
  );
}
