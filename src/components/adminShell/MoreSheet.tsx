/**
 * «المزيد» — on a phone, every admin tab by section, with a search field on
 * top, and the language / theme globe in its header. A sheet that drags from
 * its handle only (ui/Sheet v2), so the list scrolls freely. Its own chunk:
 * only a phone opens it.
 */
import { useState } from 'react';
import LangThemeButton from '../LangThemeSheet';
import { useLanguage } from '../../LanguageContext';
import { normalizeSearchText } from '../../lib/localeNumber';
import { Sheet } from '../ui/Sheet';
import { SearchInput } from '../adminKit/Toolbar';
import { countText, sidebarSections, W, type SidebarItem } from './nav';

export default function MoreSheet({ open, onClose, items, activeTab, onSelect }: {
  open: boolean;
  onClose: () => void;
  items: SidebarItem[];
  activeTab: string;
  onSelect: (id: string) => void;
}) {
  const { loc } = useLanguage();
  const [query, setQuery] = useState('');
  const title = loc(...W.more);
  // A plain «contains» over the name, the section and the tab id. Not
  // lib/listNav's ranked search: importing it here split listNav out of the
  // Menu chunk and cost the merchant workspace frame ~125 B gzip.
  const needle = normalizeSearchText(query);
  const found = needle
    ? items.filter((i) => [i.label, i.sectionLabel, i.id.replace(/_/g, ' ')].some((t) => normalizeSearchText(t).includes(needle)))
    : items;
  const sections = query ? [{ id: 'found', label: '', items: found }] : sidebarSections(items);
  return (
    <Sheet
      open={open}
      onClose={onClose}
      label={title}
      detents={['large']}
      defaultDetent="large"
      onExited={() => setQuery('')}
      header={
        <>
          <div className="adm-more-head">
            <h2>{title}</h2>
            <LangThemeButton variant="dash" />
          </div>
          <div className="adm-more-search">
            <SearchInput value={query} onChange={setQuery} debounceMs={0} placeholder={loc(...W.findTab)} />
          </div>
        </>
      }
      testId="admin-more-sheet"
    >
      <nav aria-label={title} className="adm-more-list">
        {sections.map((s) => (
          <div key={s.id}>
            {s.label && <p className="adm-nav-sec">{s.label}</p>}
            {s.items.map((item) => (
              <button
                key={item.id}
                type="button"
                data-tab={item.id}
                className="adm-nav-item"
                aria-current={activeTab === item.id ? 'page' : undefined}
                onClick={() => onSelect(item.id)}
              >
                <item.icon aria-hidden="true" />
                <span className="adm-nav-label">{item.label}</span>
                {!!item.badge && (
                  <span className="adm-count" dir="ltr">
                    {countText(item.badge)}
                  </span>
                )}
              </button>
            ))}
          </div>
        ))}
        {query && found.length === 0 && <p className="adm-nav-sec">{loc('لا نتائج', 'No results', 'هیچ ئەنجامێک نییە')}</p>}
      </nav>
    </Sheet>
  );
}
