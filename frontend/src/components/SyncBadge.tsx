import { AlertTriangle, CheckCircle2, CloudOff, Loader2, RefreshCw } from 'lucide-react';
import { useSyncCounts, useSyncState } from '../context/SyncContext';
import { syncEngine } from '../services/syncEngine';
import { formatDateTime } from '../lib/utils';

export function SyncBadge() {
  const state = useSyncState();
  const counts = useSyncCounts();

  const label = !state.online
    ? `Offline • ${counts.pending} pending`
    : counts.conflicts > 0
      ? `Conflict Alert (${counts.conflicts})`
      : state.phase !== 'idle'
        ? 'Syncing…'
        : counts.pending > 0
          ? `Online • ${counts.pending} pending`
          : 'Online • Synced';

  const Icon = !state.online
    ? CloudOff
    : counts.conflicts > 0
      ? AlertTriangle
      : state.phase !== 'idle'
        ? Loader2
        : counts.pending > 0
          ? RefreshCw
          : CheckCircle2;

  const compact = !state.online
    ? 'Offline'
    : counts.conflicts > 0
      ? `Conflicts ${counts.conflicts}`
      : state.phase !== 'idle'
        ? 'Syncing'
        : counts.pending > 0
          ? `${counts.pending} pending`
          : 'Synced';

  const tone = !state.online
    ? 'bg-slate-500/15 text-slate-400 border-slate-500/40'
    : counts.conflicts > 0
      ? 'bg-red-500/15 text-red-300 border-red-500/40'
      : counts.pending > 0 || state.phase !== 'idle'
        ? 'bg-amber-500/15 text-amber-300 border-amber-500/40'
        : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40';

  return (
    <button
      onClick={() => void syncEngine.syncNow()}
      title={state.lastSyncAt ? `Last synced: ${formatDateTime(state.lastSyncAt)}` : 'Not synced yet'}
      className={`badge cursor-pointer border px-2.5 py-1 text-xs ${tone}`}
    >
      <Icon className={`h-3.5 w-3.5 shrink-0 ${state.phase !== 'idle' ? 'animate-spin' : ''}`} />
      <span className="hidden sm:inline">{label}</span>
      <span className="sm:hidden">{compact}</span>
    </button>
  );
}
