/**
 * The admin's navigation model: what Admin.tsx passes (one entry per tab,
 * each with its section) and the helpers the shell draws from it. Tab ids,
 * their order, their sections and which of them a role sees are decided in
 * src/pages/Admin.tsx — the shell only lays them out.
 */
import type React from 'react';

export interface SidebarItem {
  id: string;
  icon: React.ElementType;
  label: string;
  /** A visual section. It organises the menu without changing routes, permissions or the data-tab hooks. */
  section?: string;
  sectionLabel?: string;
  /** How many things behind this entry wait on the reader (the support queues). Zero or absent draws nothing. */
  badge?: number;
}

export interface NavSection {
  id: string;
  label: string;
  items: SidebarItem[];
}

export function sidebarSections(items: readonly SidebarItem[]): NavSection[] {
  const sections: NavSection[] = [];
  for (const item of items) {
    const id = item.section ?? 'main';
    const last = sections[sections.length - 1];
    if (last?.id === id) last.items.push(item);
    else sections.push({ id, label: item.sectionLabel ?? '', items: [item] });
  }
  return sections;
}

/** The phone's bottom bar: three fixed tabs, then «More». A tab a role does not have is skipped. */
export const PHONE_TABS = ['overview', 'orders', 'support'] as const;

/** «99+» past 99. */
export function countText(n: number): string {
  return n > 99 ? '99+' : String(n);
}

export const COLLAPSE_KEY = 'levo_dash_sidebar_collapsed';

export function readCollapsed(): boolean {
  try {
    return localStorage.getItem(COLLAPSE_KEY) === '1';
  } catch {
    return false;
  }
}

export function writeCollapsed(on: boolean): void {
  try {
    localStorage.setItem(COLLAPSE_KEY, on ? '1' : '0');
  } catch {
    /* storage unavailable: the choice just does not persist */
  }
}

/** The shell's own words: [ar, en, ckb] (DECISIONS row 183: real Sorani). */
export const W = {
  admin: ['الإدارة', 'Admin', 'بەڕێوەبەرایەتی'],
  mainMenu: ['القائمة الرئيسية', 'Main menu', 'لیستی سەرەکی'],
  jump: ['ابحث أو انتقل إلى…', 'Search or jump to…', 'بگەڕێ یان بڕۆ بۆ…'],
  jumpLabel: ['الانتقال إلى صفحة', 'Jump to a page', 'چوون بۆ پەڕەیەک'],
  jumpPlaceholder: ['اكتب اسم الصفحة…', 'Type a page name…', 'ناوی پەڕەکە بنووسە…'],
  more: ['المزيد', 'More', 'زیاتر'],
  findTab: ['ابحث في الأقسام', 'Find a section', 'گەڕان لە بەشەکان'],
  account: ['الحساب', 'Account', 'هەژمار'],
  myStore: ['متجري', 'My store', 'فرۆشگاکەم'],
  viewPage: ['عرض صفحتي في ليفو', 'View my Levo page', 'بینینی پەڕەکەم لە لێڤۆ'],
  setupPage: ['إعداد صفحتي في ليفو', 'Set up my Levo page', 'ڕێکخستنی پەڕەکەم لە لێڤۆ'],
  settings: ['الإعدادات', 'Settings', 'ڕێکخستنەکان'],
  logout: ['تسجيل الخروج', 'Log out', 'دەرچوون'],
  home: ['المتجر', 'Store home', 'سەرەکیی فرۆشگا'],
  collapse: ['طيّ الشريط الجانبي', 'Collapse sidebar', 'نوقاندنی لای لیست'],
  expand: ['توسيع الشريط الجانبي', 'Expand sidebar', 'فراوانکردنی لای لیست'],
  waiting: ['بانتظارك', 'waiting', 'چاوەڕێن'],
} as const;
