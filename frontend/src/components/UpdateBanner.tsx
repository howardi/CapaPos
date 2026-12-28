import { useEffect, useState } from 'react';
import { Download, RefreshCw } from 'lucide-react';
import { onPwaUpdate, reloadForUpdate } from '../lib/pwaUpdate';

export function UpdateBanner() {
  const [ready, setReady] = useState(false);

  useEffect(() => onPwaUpdate(() => setReady(true)), []);

  if (!ready) return null;

  return (
    <div
      className="mb-4 flex flex-wrap items-center gap-3 rounded-lg border border-sky-500/40 bg-sky-500/10 px-4 py-3 text-sm text-sky-200"
      role="status"
    >
      <Download className="h-4 w-4 shrink-0" />
      <span className="min-w-0 flex-1 text-xs leading-relaxed">
        A newer UchPOS build is ready. Reload when the counter is free — unsynced sales and stock stay queued on this
        device.
      </span>
      <button className="btn-primary !px-3 !py-1.5 !text-xs" onClick={reloadForUpdate}>
        <RefreshCw className="h-3.5 w-3.5" /> Reload now
      </button>
    </div>
  );
}
