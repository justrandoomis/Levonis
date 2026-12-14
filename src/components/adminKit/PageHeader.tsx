/**
 * PAGEHEADER — the top of a screen: its title, one line under it, the ONE
 * main action (gold: the only gold on the screen besides the active nav item)
 * and the rest of the screen's actions — as buttons (`actions`) or folded
 * into a «⋯» menu (`menu`), which is what a phone gets anyway.
 *
 * The shell's top bar already carries the page's name as the document's h1,
 * so the header's title is an h2 by default.
 */
import React from 'react';
import { MoreHorizontal } from 'lucide-react';
import { useLanguage } from '../../LanguageContext';
import { Button, IconButton } from '../ui/Button';
import { Menu, type MenuEntry } from '../ui/Menu';
import { K, say } from './strings';

export interface PrimaryAction {
  label: string;
  onClick: () => unknown;
  icon?: React.ReactNode;
  disabled?: boolean;
  loading?: boolean;
}

export interface PageHeaderProps {
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  /** The screen's main action — drawn gold. At most one per screen. */
  primary?: PrimaryAction;
  /** Secondary actions as buttons, before the primary one (keep them few). */
  actions?: React.ReactNode;
  /** Everything else, in a «⋯» menu. */
  menu?: MenuEntry[];
  /** The menu's name (default «إجراءات أخرى»). */
  menuLabel?: string;
  as?: 'h1' | 'h2';
  /** Under the title row: Stat tiles, a note. */
  children?: React.ReactNode;
  className?: string;
}

export function PageHeader({ title, subtitle, primary, actions, menu, menuLabel, as: Heading = 'h2', children, className = '' }: PageHeaderProps) {
  const { loc } = useLanguage();
  const moreLabel = menuLabel ?? say(loc, K.moreActions);
  return (
    <header className={`adm-ph ${className}`}>
      <div className="adm-ph-text">
        <Heading>{title}</Heading>
        {subtitle != null && <p>{subtitle}</p>}
      </div>
      {(primary || actions || (menu && menu.length > 0)) && (
        <div className="adm-ph-actions">
          {actions}
          {primary && (
            <Button variant="primary" className="adm-primary" icon={primary.icon} onClick={primary.onClick} disabled={primary.disabled} loading={primary.loading}>
              {primary.label}
            </Button>
          )}
          {menu && menu.length > 0 && (
            <Menu
              label={moreLabel}
              items={menu}
              trigger={(props) => <IconButton {...props} variant="secondary" label={moreLabel} icon={<MoreHorizontal aria-hidden="true" />} />}
            />
          )}
        </div>
      )}
      {children != null && <div style={{ flexBasis: '100%' }}>{children}</div>}
    </header>
  );
}
