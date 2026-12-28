import { useEffect, useState } from 'react';
import { visualEnabled } from './visualClient';

let status: Promise<boolean> | undefined;

/** Both camera entry points use the same cached status. A failed probe leaves text search alone. */
export function useVisualEnabled() {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    let mounted = true;
    function refresh() {
      void (status ??= visualEnabled()).then(value => { if (mounted) setEnabled(value); }).catch(() => {});
    }
    function online() { status = undefined; refresh(); }
    refresh();
    window.addEventListener('online', online);
    return () => { mounted = false; window.removeEventListener('online', online); };
  }, []);
  return enabled;
}
