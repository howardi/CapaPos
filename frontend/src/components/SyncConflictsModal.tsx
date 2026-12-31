import { useCallback, useEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  CheckCheck,
  ChevronDown,
  ChevronUp,
  CloudOff,
  Database,
  GitCompareArrows,
  Loader2,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react';
import {
  autoClearIdenticalConflict,
  listConflicts,
  logAudit,
  resolveConflictKeepLocal,
  resolveConflictKeepServer,
} from '../db/dexie';
import { useAuth } from '../context/AuthContext';
import { useSyncState, useSyncCounts } from '../context/SyncContext';
import { useToast } from '../context/ToastContext';
import { syncEngine } from '../services/syncEngine';
import { ConfirmDialog } from './ConfirmDialog';
import { Modal } from './Modal';
import {
  describeSyncEvent,
  diffRecords,
  docUpdatedAt,
  localDocFor,
  localUpdatedAtOf,
  lookupServerDoc,
  recordIdOf,
  serverDocFor,
  SYNC_COLLECTIONS,
} from '../lib/syncConflicts';
import { formatDateTime } from '../lib/utils';
import type { SyncEvent } from '../lib/types';

type Doc = Record<string, unknown>;

interface SyncConflictsModalProps {
  open: boolean;
  onClose: () => void;
}

interface RowState {
  doc?: Doc | null;
  error?: string;
}

function TimeCompare({ label, value, tone }: { label: string; value: string; tone: string }) {
  return (
    <div className="min-w-0">
      <div className="text-[10px] uppercase tracking-wide text-slate-500">{label}</div>
      <div className={`truncate text-xs ${tone}`} title={value}>
        {value}
      </div>
    </div>
  );
}

function DiffRows({ local, server }: { local: Doc; server: Doc }) {
  const diffs = diffRecords(local, server);
  if (diffs.length === 0) {
    return (
      <p className="text-xs text-emerald-300">
        No field differences — only the timestamps moved. This one was never a real conflict.
      </p>
    );
  }
  return (
    <div className="overflow-hidden rounded-lg border border-navy-700">
      <div className="grid grid-cols-[1.1fr_1fr_1fr] bg-navy-800 px-3 py-1.5 text-[10px] uppercase tracking-wide text-slate-500">
        <span>Field</span>
        <span>This terminal</span>
        <span>Server</span>
      </div>
      {diffs.map((diff) => (
        <div
          key={diff.field}
          className="grid grid-cols-[1.1fr_1fr_1fr] gap-1 border-t border-navy-700 px-3 py-1.5 text-xs"
        >
          <span className="break-words font-mono text-[11px] text-slate-400">{diff.field}</span>
          <span className="break-words text-amber-300" title={diff.local}>
            {diff.local}
          </span>
          <span className="break-words text-sky-300" title={diff.server}>
            {diff.server}
          </span>
        </div>
      ))}
    </div>
  );
}

function ConflictRow({
  event,
  row,
  canResolve,
  canFetch,
  busy,
  expanded,
  onToggle,
  onKeepLocal,
  onKeepServer,
}: {
  event: SyncEvent;
  row: RowState;
  canResolve: boolean;
  canFetch: boolean;
  busy: boolean;
  expanded: boolean;
  onToggle: () => void;
  onKeepLocal: () => void;
  onKeepServer: () => void;
}) {
  const local = localDocFor(event);
  const server = serverDocFor(event, row.doc);
  const recordId = recordIdOf(event) || '—';
  const diffCount = server ? diffRecords(local, server).length : 0;
  const serverStamp = docUpdatedAt(server);

  return (
    <div className="rounded-lg border border-red-500/20 bg-red-950/20 p-3">
      <div className="flex flex-wrap items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-semibold text-slate-100">{describeSyncEvent(event)}</div>
          <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px]">
            <span className="badge bg-navy-700 text-slate-300">
              <Database className="mr-1 h-3 w-3" />
              {SYNC_COLLECTIONS[event.entity_type]}
            </span>
            <span className="badge bg-navy-700 text-slate-300">
              {event.entity_type}/{event.action}
            </span>
            <span className="font-mono text-slate-500" title={recordId}>
              {recordId.length > 18 ? `${recordId.slice(0, 18)}…` : recordId}
            </span>
          </div>
        </div>
        {busy && <Loader2 className="h-4 w-4 shrink-0 animate-spin text-slate-400" />}
      </div>

      <p className="mt-2 break-words text-xs text-red-300/90">{event.server_message || 'Server rejected this event'}</p>

      <div className="mt-2 grid grid-cols-2 gap-3 rounded-lg bg-navy-800/60 px-3 py-2">
        <TimeCompare label="Local updated" value={formatDateTime(localUpdatedAtOf(event))} tone="text-amber-300" />
        <TimeCompare
          label="Server updated"
          value={row.error ? 'unavailable' : server ? formatDateTime(serverStamp) : 'no copy'}
          tone={server ? 'text-sky-300' : 'text-slate-500'}
        />
      </div>

      {row.error && <p className="mt-2 text-[11px] text-slate-500">{row.error}</p>}

      <button
        onClick={onToggle}
        disabled={!server}
        className="mt-2 flex w-full items-center justify-between gap-2 text-xs text-slate-400 enabled:hover:text-slate-200 disabled:opacity-50"
      >
        <span className="flex items-center gap-1.5">
          <GitCompareArrows className="h-3.5 w-3.5" />
          {server ? `${diffCount} changed field${diffCount === 1 ? '' : 's'}` : 'Server copy not loaded'}
        </span>
        {expanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
      </button>
      {expanded && server && (
        <div className="mt-2">
          <DiffRows local={local} server={server} />
        </div>
      )}

      <div className="mt-3 flex flex-wrap gap-2">
        <button
          className="btn-secondary !py-1.5 text-xs"
          onClick={onKeepLocal}
          disabled={!canResolve || busy}
          title={canResolve ? 'Push this terminal’s version to MongoDB' : 'Ask a manager or admin to resolve conflicts'}
        >
          <ArrowUpFromLine className="h-3.5 w-3.5" /> Keep Local
        </button>
        <button
          className="btn-secondary !py-1.5 text-xs"
          onClick={onKeepServer}
          disabled={!canResolve || busy || (!canFetch && !server)}
          title={
            !canResolve
              ? 'Ask a manager or admin to resolve conflicts'
              : !canFetch && !server
                ? 'Go online to read the server copy'
                : 'Replace this terminal’s copy with MongoDB’s'
          }
        >
          <ArrowDownToLine className="h-3.5 w-3.5" /> Keep Server
        </button>
      </div>
    </div>
  );
}

export function SyncConflictsModal({ open, onClose }: SyncConflictsModalProps) {
  const { user } = useAuth();
  const { toast } = useToast();
  const syncState = useSyncState();
  const counts = useSyncCounts();
  const conflicts = useLiveQuery(() => listConflicts(), [], []);
  // Kept in a ref so loadServerDoc stays identity-stable: a state-valued map would re-fire
  // the loading effect on every response and retry a failing fetch forever.
  const rowsRef = useRef<Record<string, RowState>>({});
  const [, bump] = useState(0);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [bulk, setBulk] = useState<'local' | 'server' | null>(null);
  const [falseConflicts, setFalseConflicts] = useState(0);
  const settled = useRef<Set<string>>(new Set());
  const sawConflicts = useRef(false);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const canResolve = user!.role !== 'cashier';
  const total = conflicts?.length ?? 0;
  const rows = rowsRef.current;

  // The sheet exists to answer one question per conflict, so an answered sheet has nothing left to
  // show. It must not stay open on "No conflicts waiting" — but a bulk resolve can surface a
  // replacement event a beat after the last row retires, so the close waits long enough to see it.
  // Opening it with nothing in it is a look, not a resolution, so that case keeps the sheet up.
  useEffect(() => {
    if (!open) {
      sawConflicts.current = false;
      return;
    }
    if (total > 0) {
      sawConflicts.current = true;
      return;
    }
    if (!sawConflicts.current || busy !== null || bulk !== null) return;
    const timer = setTimeout(() => {
      toast('success', 'All conflicts resolved');
      closeRef.current();
    }, 400);
    return () => clearTimeout(timer);
  }, [open, total, busy, bulk, toast]);

  const setRow = useCallback((id: string, patch: RowState) => {
    rowsRef.current = { ...rowsRef.current, [id]: patch };
    bump((value) => value + 1);
  }, []);

  const loadServerDoc = useCallback(
    async (event: SyncEvent, refresh = false): Promise<Doc | null | undefined> => {
      const id = event.client_event_id;
      const cached = rowsRef.current[id];
      if (!refresh && cached?.doc !== undefined) return cached.doc;
      if (!refresh && cached?.error) return undefined;
      const lookup = await lookupServerDoc(event);
      if (lookup.unavailable) {
        setRow(id, { error: lookup.unavailable });
        return undefined;
      }
      setRow(id, { doc: lookup.doc });
      return lookup.doc;
    },
    [setRow]
  );

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void (async () => {
      let autoCleared = 0;
      for (const event of conflicts ?? []) {
        if (cancelled || settled.current.has(event.client_event_id)) continue;
        let doc = event.server_doc;
        if (!doc) {
          if (!syncState.online) continue;
          doc = await loadServerDoc(event);
          if (cancelled) return;
          // `undefined` is "could not be read", which must not retire a row that may hold work.
          if (doc === undefined) continue;
        } else {
          setRow(event.client_event_id, { doc });
        }
        settled.current.add(event.client_event_id);
        if (await autoClearIdenticalConflict(event.client_event_id, doc)) autoCleared += 1;
      }
      if (cancelled || autoCleared === 0) return;
      setFalseConflicts((count) => count + autoCleared);
      toast(
        'info',
        `${autoCleared} conflict${autoCleared === 1 ? '' : 's'} auto-cleared — the values already match the server`
      );
    })();
    return () => {
      cancelled = true;
    };
    // `conflicts` belongs here: a bulk resolve surfaces replacement events that need their own
    // server copy. syncState.online too — reconnecting must let an open modal finish loading.
  }, [open, conflicts, loadServerDoc, setRow, syncState.online, toast]);

  async function audit(event: SyncEvent, action: string) {
    await logAudit({
      action,
      entity_type: event.entity_type,
      entity_id: event.client_event_id,
      reason: event.server_message ?? '',
      actorId: user!.id,
      actorName: user!.display_name,
    });
  }

  async function keepLocal(event: SyncEvent) {
    setBusy(event.client_event_id);
    try {
      await resolveConflictKeepLocal(event.client_event_id);
      await audit(event, 'sync_conflict_keep_local');
      toast('info', 'Kept this terminal’s version — pushing it to the server');
      void syncEngine.syncNow();
    } finally {
      setBusy(null);
    }
  }

  async function keepServer(event: SyncEvent) {
    setBusy(event.client_event_id);
    try {
      // Refresh on click: an earlier auto-load may have failed while the server was asleep.
      const doc = event.server_doc ?? (await loadServerDoc(event, true));
      if (doc === undefined) {
        toast('error', 'Could not read the server copy — check the connection and try again');
        return;
      }
      await resolveConflictKeepServer(event.client_event_id, doc);
      await audit(event, 'sync_conflict_keep_server');
      toast(
        doc ? 'success' : 'info',
        doc ? 'Local copy replaced with the server version' : 'Conflict cleared — the server has no copy of this record'
      );
      void syncEngine.syncNow();
    } finally {
      setBusy(null);
    }
  }

  async function runBulk(strategy: 'local' | 'server') {
    setBulk(null);
    setBusy(`all-${strategy}`);
    let resolved = 0;
    let deferred = 0;
    for (const event of conflicts ?? []) {
      if (strategy === 'local') {
        await resolveConflictKeepLocal(event.client_event_id);
        await audit(event, 'sync_conflict_keep_local');
        resolved += 1;
        continue;
      }
      const doc = event.server_doc ?? (await loadServerDoc(event, true));
      if (doc === undefined) {
        deferred += 1;
        continue;
      }
      await resolveConflictKeepServer(event.client_event_id, doc);
      await audit(event, 'sync_conflict_keep_server');
      resolved += 1;
    }
    setBusy(null);
    toast(
      deferred > 0 ? 'info' : 'success',
      deferred > 0
        ? `Resolved ${resolved} of ${resolved + deferred} — ${deferred} need the server, retry while online`
        : `Resolved ${resolved} conflict${resolved === 1 ? '' : 's'}`
    );
    void syncEngine.syncNow();
  }

  return (
    <>
      <Modal
        open={open}
        onClose={onClose}
        title={`Sync conflicts${total > 0 ? ` (${total})` : ''}`}
        wide
        footer={
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div className="text-[11px] text-slate-500">
              {counts.pending > 0 ? `${counts.pending} change${counts.pending === 1 ? '' : 's'} still queued` : 'Nothing else queued'}
              {!syncState.online && ' • offline: keeping the server version needs a connection'}
            </div>
            {total > 0 && (
              <div className="flex flex-wrap gap-2">
                <button
                  className="btn-secondary !py-1.5 text-xs"
                  onClick={() => setBulk('local')}
                  disabled={!canResolve || busy !== null}
                >
                  <ArrowUpFromLine className="h-3.5 w-3.5" /> Resolve All: Keep Local
                </button>
                <button
                  className="btn-primary !py-1.5 text-xs"
                  onClick={() => setBulk('server')}
                  disabled={!canResolve || busy !== null}
                >
                  {busy === 'all-server' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ArrowDownToLine className="h-3.5 w-3.5" />}
                  Resolve All: Keep Server
                </button>
              </div>
            )}
          </div>
        }
      >
        {!canResolve && (
          <p className="mb-3 flex items-start gap-2 rounded-lg bg-amber-500/10 p-3 text-xs text-amber-300">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
            Cashiers can read conflicts but only a manager or admin can resolve them.
          </p>
        )}

        {total === 0 ? (
          <div className="flex flex-col items-center gap-2 py-10 text-center">
            <CheckCheck className="h-7 w-7 text-emerald-400" />
            <p className="text-sm font-medium text-slate-200">No conflicts waiting</p>
            <p className="max-w-sm text-xs text-slate-500">
              Every change this terminal made is either on the server or still queued.
            </p>
            {falseConflicts > 0 && (
              <p className="max-w-sm text-xs text-emerald-300/80">
                {falseConflicts} cleared without asking — the rejected write changed no field values, only the
                timestamp, so there was never a real choice to make.
              </p>
            )}
            <button className="btn-secondary mt-2 !py-1.5 text-xs" onClick={() => void syncEngine.syncNow()}>
              <RefreshCw className={`h-3.5 w-3.5 ${syncState.phase !== 'idle' ? 'animate-spin' : ''}`} />
              Sync Now
            </button>
          </div>
        ) : (
          <>
            <p className="mb-3 text-xs text-slate-400">
              Each conflict below was rejected by the server — usually a newer copy from another terminal, an IMEI sold
              twice, or not enough stock. Compare the two versions, then pick which one wins.
            </p>
            {falseConflicts > 0 && (
              <p className="mb-3 text-xs text-emerald-300/80">
                {falseConflicts} rejected write{falseConflicts === 1 ? '' : 's'} cleared without asking because it
                matched the server field for field. Everything below differs by more than a timestamp.
              </p>
            )}
            <div className="space-y-3">
              {(conflicts ?? []).map((event) => (
                <ConflictRow
                  key={event.client_event_id}
                  event={event}
                  row={rows[event.client_event_id] ?? {}}
                  canResolve={canResolve}
                  canFetch={syncState.online}
                  busy={busy !== null && busy === event.client_event_id}
                  expanded={Boolean(expanded[event.client_event_id])}
                  onToggle={() => setExpanded((prev) => ({ ...prev, [event.client_event_id]: !prev[event.client_event_id] }))}
                  onKeepLocal={() => void keepLocal(event)}
                  onKeepServer={() => void keepServer(event)}
                />
              ))}
            </div>
            {!syncState.online && (
              <p className="mt-3 flex items-center gap-2 text-[11px] text-slate-500">
                <CloudOff className="h-3.5 w-3.5" />
                Showing {Object.values(rows).filter((r) => r.doc !== undefined).length} of {total} server copies — reconnect to load the rest.
              </p>
            )}
          </>
        )}
      </Modal>

      <ConfirmDialog
        open={bulk !== null}
        onClose={() => setBulk(null)}
        onConfirm={() => void runBulk(bulk ?? 'server')}
        title={bulk === 'local' ? 'Keep this terminal’s version for all conflicts?' : 'Take the server’s version for all conflicts?'}
        message={
          bulk === 'local'
            ? `All ${total} rejected change${total === 1 ? '' : 's'} will be re-pushed with this terminal’s values, stamped newer than the server’s copy, so the server adopts them wherever that is allowed. A sale that is genuinely impossible — a device already sold elsewhere — stays conflicted.`
            : `All ${total} rejected change${total === 1 ? '' : 's'} will be dropped and the server’s copy written into this terminal. Anything in those events that was only ever recorded locally is lost.`
        }
        confirmLabel={bulk === 'local' ? 'Keep Local for all' : 'Keep Server for all'}
        danger={bulk === 'server'}
      />
    </>
  );
}
