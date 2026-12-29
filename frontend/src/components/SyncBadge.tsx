import { useState } from 'react';
import { AlertTriangle, CheckCircle2, CloudOff, Loader2, RefreshCw } from 'lucide-react';
import { useSyncCounts, useSyncState } from '../context/SyncContext';
import { syncEngine } from '../services/syncEngine';
import { SyncConflictsModal } from './SyncConflictsModal';
import { formatDateTime } from '../lib/utils';

export function SyncBadge() {
  const state = useSyncState();
  const counts = useSyncCounts();
  const [reviewing, setReviewing] = useState(false);
  const hasConflicts = counts.conflicts > 0;

  // A conflict never clears itself, so the badge that reports one has to be the way in.
  function onClick(): void {
    if (hasConflicts) {
      setReviewing(true);
      return;
    }
    void syncEngine.syncNow();
  }

  const label = !state.online
    ? `Offline • ${counts.pending} pending`
    : hasConflicts
      ? `Conflict Alert (${counts.conflicts})`
      : state.phase !== 'idle'
        ? 'Syncing…'
        : counts.pending > 0
          ? `Online • ${counts.pending} pending`
          : 'Online • Synced';

  const Icon = !state.online
    ? CloudOff
    : hasConflicts
      ? AlertTriangle
      : state.phase !== 'idle'
        ? Loader2
        : counts.pending > 0
          ? RefreshCw
          : CheckCircle2;

  const compact = !state.online
    ? 'Offline'
    : hasConflicts
      ? `Conflicts ${counts.conflicts}`
      : state.phase !== 'idle'
        ? 'Syncing'
        : counts.pending > 0
          ? `${counts.pending} pending`
          : 'Synced';

  const tone = !state.online
    ? 'bg-slate-500/15 text-slate-400 border-slate-500/40'
    : hasConflicts
      ? 'bg-red-500/15 text-red-300 border-red-500/40'
      : counts.pending > 0 || state.phase !== 'idle'
        ? 'bg-amber-500/15 text-amber-300 border-amber-500/40'
        : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40';

  return (
    <>
      <button
        onClick={onClick}
        title={
          hasConflicts
            ? 'Click to review and resolve these conflicts'
            : state.lastSyncAt
              ? `Last synced: ${formatDateTime(state.lastSyncAt)} — click to sync now`
              : 'Not synced yet — click to sync now'
        }
        aria-label={hasConflicts ? `${counts.conflicts} sync conflicts need review` : 'Sync status'}
        className={`badge cursor-pointer border px-2.5 py-1 text-xs ${tone}`}
      >
        <Icon className={`h-3.5 w-3.5 shrink-0 ${state.phase !== 'idle' ? 'animate-spin' : ''}`} />
        <span className="hidden sm:inline">{label}</span>
        {/* Below 400px the badge is the icon alone — a 375px till has no room for "Synced" next to
            the page title, and the colour already says it. */}
        <span className="hidden min-[400px]:inline sm:hidden">{compact}</span>
      </button>
      <SyncConflictsModal open={reviewing} onClose={() => setReviewing(false)} />
    </>
  );
}
