/**
 * THE PREVIEW RUNTIME — the storefront's controls drawn, none of them live.
 *
 * The design panel and the builder (wave 4) render a draft with this: the
 * action row, the ⋯ menu and the service doors look as they will, and do
 * nothing; loaders fetch nothing; links go nowhere. Its own module so the
 * live storefront, which supplies real controls (src/pages/Storefront.tsx),
 * never downloads these.
 */
import { Hammer, Link2, MessageCircle, MessageCircleMore, MoreHorizontal } from 'lucide-react';
import type { ReactNode } from 'react';
import { useLanguage } from '../../LanguageContext';
import { NO_HOST, type StorefrontRuntime } from './runtime';
import type { AccentClasses } from './theme';

function InertBack() {
  return null;
}

/** The ⋯ button, drawn; it opens nothing in a preview. */
function InertMenu() {
  return (
    <span className="w-11 h-11 rounded-full border border-white/20 bg-onyx/55 flex items-center justify-center text-white" aria-hidden="true">
      <MoreHorizontal className="w-4 h-4" strokeWidth={1.75} />
    </span>
  );
}

/** The action row, drawn without a single handler — the preview never acts. */
function InertProfileActions({ accent }: { accent: AccentClasses }) {
  const { loc } = useLanguage();
  return (
    <div dir="rtl" className="flex gap-2 items-start text-center">
      <span className={`flex-1 min-w-0 min-h-11 px-1 rounded-xl font-semibold text-[13px] flex items-center justify-center gap-1.5 ${accent.btn}`}>
        <MessageCircleMore className="w-3.5 h-3.5" strokeWidth={1.75} aria-hidden="true" />
        {loc('تواصل مع المتجر', 'Contact the store', 'پەیوەندی بە فرۆشگا')}
      </span>
      <span className="flex-1 min-w-0 min-h-11 rounded-xl font-medium text-[13px] flex items-center justify-center gap-1.5 px-1 border border-white/15 text-zinc-200">
        {loc('تابع', 'Follow', 'شوێنکەوتن')}
      </span>
      <span className="h-11 w-11 shrink-0 rounded-xl border border-white/15 flex items-center justify-center text-zinc-200" aria-hidden="true">
        <Link2 className="w-3.5 h-3.5" strokeWidth={1.75} />
      </span>
    </div>
  );
}

function InertServiceDoors({ accepts }: { accepts: boolean }) {
  const { loc } = useLanguage();
  return (
    <div className="grid grid-cols-2 gap-2">
      {accepts && (
        <span className="lv-button lv-button-primary gap-1.5 text-[12px]">
          <Hammer className="w-3.5 h-3.5" aria-hidden="true" />
          {loc('اطلب عرض سعر', 'Request a quote', 'داوای نرخ بکە')}
        </span>
      )}
      <span className={`lv-button lv-button-secondary gap-1.5 text-[12px] ${accepts ? '' : 'col-span-2'}`}>
        <MessageCircle className="w-3.5 h-3.5" aria-hidden="true" />
        {loc('مراسلة المتجر', 'Message the store', 'نامە بۆ فرۆشگا')}
      </span>
    </div>
  );
}

function InertChatButton({ className = '', children }: { className?: string; children?: ReactNode }) {
  return <span className={className}>{children}</span>;
}

function InertInstallCard() {
  return null;
}

/** The runtime a preview renders with: every control drawn, none of them live. */
export function previewRuntime(overrides: Partial<StorefrontRuntime> = {}): StorefrontRuntime {
  return {
    ...NO_HOST,
    communityOpen: true,
    Back: InertBack,
    Menu: InertMenu,
    ProfileActions: InertProfileActions,
    ServiceDoors: InertServiceDoors,
    ChatButton: InertChatButton,
    InstallCard: InertInstallCard,
    ...overrides,
  };
}
