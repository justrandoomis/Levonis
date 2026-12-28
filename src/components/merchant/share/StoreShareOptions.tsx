import type { ReactNode } from 'react';
import { useLanguage } from '../../../LanguageContext';
import OwnerShareMenuItem from './OwnerShareMenuItem';

export default function StoreShareOptions({ storeId, copied, share, copy, fallback, close }: {
  storeId: string;
  copied: boolean;
  share: () => void;
  copy: () => void;
  fallback: ReactNode;
  close: () => void;
}) {
  const { loc } = useLanguage();
  const row = 'w-full min-h-11 text-start px-3.5 py-2.5 text-[13px] text-text-primary active:bg-[var(--clay-well-bg)]';
  return (
    <div className="absolute top-full right-0 z-30 w-44 rounded-lg border border-white/10 sf-menu shadow-lg overflow-hidden">
      <button onClick={share} className={row}>
        {loc('مشاركة المتجر', 'Share the store', 'هاوبەشکردنی فرۆشگا')}
      </button>
      <button onClick={copy} className={`${row} border-t border-white/5`}>
        {copied ? loc('تم النسخ ✓', 'Copied ✓', 'کۆپی کرا ✓') : loc('نسخ الرابط', 'Copy the link', 'کۆپی بەستەر')}
      </button>
      {fallback}
      <OwnerShareMenuItem
        storeId={storeId}
        onDone={close}
        className={`${row} border-t border-white/5`}
      />
    </div>
  );
}
