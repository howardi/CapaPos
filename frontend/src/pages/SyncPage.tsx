import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { AlertTriangle, CheckCircle2, CloudOff, RefreshCw, RotateCcw, Trash2, Wifi } from 'lucide-react';
import { db, discardConflict, logAudit, retryConflict } from '../db/dexie';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { useSyncCounts, useSyncState } from '../context/SyncContext';
import { syncEngine } from '../services/syncEngine';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { ResponsiveTable, type Column } from '../components/ResponsiveTable';
import { formatDateTime } from '../lib/utils';
import type { SyncEvent } from '../lib/types';

const STATUS_STYLES: Record<SyncEvent['status'], string> = {
  pending: 'bg-amber-500/15 text-amber-300',
  syncing: 'bg-sky-500/15 text-sky-300',
  synced: 'bg-emerald-500/15 text-emerald-300',
  conflict: 'bg-red-500/15 text-red-300',
};

function eventSummary(event: SyncEvent): string {
  const payload = event.payload as {
    sale?: { receipt_no?: string; id?: string };
    name?: string;
    id?: string;
    sku?: string;
    brand?: string;
    model?: string;
    imei_1?: string;
    reference?: string;
    customer_name?: string;
    account_id?: string;
    amount?: number;
    action?: string;
  };
  switch (event.entity_type) {
    case 'sale':
      return event.action === 'create' ? `Sale ${payload.sale?.receipt_no ?? payload.sale?.id ?? ''}` : `Return on ${payload.sale?.receipt_no ?? payload.sale?.id ?? ''}`;
    case 'serialized_unit': {
      const label = payload.imei_1 ?? payload.id ?? '';
      return `Device ${payload.brand ?? ''} ${payload.model ?? ''} (${label})`;
    }
    case 'product':
      return `Product ${payload.name ?? payload.sku ?? payload.id ?? ''}`;
    case 'stock_ledger':
      return `Stock ${Number((payload as { change?: number }).change) >= 0 ? '+' : ''}${(payload as { change?: number }).change ?? 0}`;
    case 'customer':
      return `Customer ${payload.name ?? payload.id ?? ''}`;
    case 'settings':
      return 'Store settings';
    case 'transfer':
      return `Transfer ${payload.reference ?? payload.id ?? ''}`;
    case 'credit_account':
      return `Credit terms ${payload.id ?? ''}`;
    case 'credit_payment':
      return `Credit payment ${payload.amount ?? ''} (${payload.account_id ?? ''})`;
    case 'vendor_credit':
      return `Vendor credit ${(payload as { vendor_name?: string }).vendor_name ?? payload.id ?? ''}`;
    case 'vendor_credit_payment':
      return `Vendor payment ${payload.amount ?? ''} (${(payload as { vendor_credit_id?: string }).vendor_credit_id ?? ''})`;
    case 'creditor_payment':
      return `Paid creditor ${payload.amount ?? ''} (${(payload as { po_number?: string }).po_number ?? ''})`;
    case 'audit_log':
      return `Audit entry ${payload.action ?? payload.id ?? ''}`;
    case 'repair_ticket':
      return `Repair ${(payload as { ticket_number?: string }).ticket_number ?? payload.id ?? ''}`;
    case 'supplier':
      return `Supplier ${payload.name ?? payload.id ?? ''}`;
    case 'purchase_order':
      return `Purchase order ${(payload as { po_number?: string }).po_number ?? payload.id ?? ''}`;
    case 'expense':
      return `Expense ${(payload as { category?: string }).category ?? ''} ${payload.amount ?? ''}`;
    case 'cash_drawer_shift':
      return `Cash drawer ${payload.id ?? ''}`;
  }
}

export function SyncPage() {
  const { user } = useAuth();
  const { toast } = useToast();
  const syncState = useSyncState();
  const counts = useSyncCounts();
  const canResolve = user!.role !== 'cashier';
  const [discarding, setDiscarding] = useState<SyncEvent | null>(null);

  async function handleRetry(event: SyncEvent) {
    await retryConflict(event.client_event_id);
    await logAudit({
      action: 'sync_conflict_retried',
      entity_type: event.entity_type,
      entity_id: event.client_event_id,
      reason: event.server_message ?? '',
      actorId: user!.id,
      actorName: user!.display_name,
    });
    toast('info', 'Event re-queued — will retry on next sync');
    void syncEngine.syncNow();
  }

  async function handleDiscard(event: SyncEvent) {
    await discardConflict(event.client_event_id);
    await logAudit({
      action: 'sync_conflict_discarded',
      entity_type: event.entity_type,
      entity_id: event.client_event_id,
      reason: event.server_message ?? '',
      actorId: user!.id,
      actorName: user!.display_name,
    });
    toast('success', 'Event discarded');
  }

  const events = useLiveQuery(() => db.sync_queue.orderBy('created_at').reverse().limit(200).toArray(), [], []);

  const conflicts = useMemo(() => (events ?? []).filter((e) => e.status === 'conflict'), [events]);

  const queueColumns: Column<SyncEvent>[] = [
    { key: 'event', header: 'Event', render: (event) => <span className="text-xs text-slate-200">{eventSummary(event)}</span> },
    {
      key: 'entity',
      header: 'Entity',
      nowrap: true,
      render: (event) => (
        <span className="badge bg-navy-700 text-slate-300">
          {event.entity_type}/{event.action}
        </span>
      ),
    },
    { key: 'created', header: 'Created', nowrap: true, render: (event) => <span className="text-xs text-slate-400">{formatDateTime(event.created_at)}</span> },
    {
      key: 'status',
      header: 'Status',
      nowrap: true,
      render: (event) => <span className={`badge ${STATUS_STYLES[event.status]}`}>{event.status}</span>,
    },
    {
      key: 'message',
      header: 'Server message',
      render: (event) => (
        <span className="block max-w-72 truncate text-xs text-slate-500" title={event.server_message}>
          {event.server_message ?? '—'}
        </span>
      ),
    },
  ];

  return (
    <div className="space-y-5">
      <div className="grid gap-4 sm:grid-cols-3">
        <div className="card flex items-center gap-3 p-4">
          {syncState.online ? (
            <Wifi className="h-5 w-5 text-emerald-400" />
          ) : (
            <CloudOff className="h-5 w-5 text-amber-400" />
          )}
          <div>
            <div className="text-[11px] uppercase tracking-wide text-slate-500">Connection</div>
            <div className="text-sm font-semibold text-slate-200">{syncState.online ? 'Online' : 'Offline'}</div>
          </div>
        </div>
        <div className="card flex items-center gap-3 p-4">
          <RefreshCw className="h-5 w-5 text-sky-400" />
          <div>
            <div className="text-[11px] uppercase tracking-wide text-slate-500">Pending events</div>
            <div className="text-sm font-semibold text-slate-200">{counts.pending}</div>
          </div>
        </div>
        <div className="card flex items-center gap-3 p-4">
          {counts.conflicts > 0 ? (
            <AlertTriangle className="h-5 w-5 text-red-400" />
          ) : (
            <CheckCircle2 className="h-5 w-5 text-emerald-400" />
          )}
          <div>
            <div className="text-[11px] uppercase tracking-wide text-slate-500">Conflicts</div>
            <div className="text-sm font-semibold text-slate-200">{counts.conflicts}</div>
          </div>
        </div>
      </div>

      <div className="card flex flex-wrap items-center gap-3 p-4">
        <div className="text-xs text-slate-400">
          Last sync:{' '}
          <span className="text-slate-200">{syncState.lastSyncAt ? formatDateTime(syncState.lastSyncAt) : 'never'}</span>
        </div>
        {syncState.lastError && <div className="text-xs text-red-300">{syncState.lastError}</div>}
        <div className="hidden flex-1 sm:block" />
        <button
          className="btn-primary"
          onClick={() => void syncEngine.syncNow().then(() => toast('success', 'Sync finished'))}
          disabled={!syncState.online || syncState.phase !== 'idle'}
        >
          <RefreshCw className={`h-4 w-4 ${syncState.phase !== 'idle' ? 'animate-spin' : ''}`} />
          {syncState.phase !== 'idle' ? 'Syncing…' : 'Sync Now'}
        </button>
      </div>

      {conflicts.length > 0 && (
        <div className="card border-red-500/30 p-5">
          <h2 className="mb-1 flex items-center gap-2 text-sm font-semibold text-red-300">
            <AlertTriangle className="h-4 w-4" /> Conflicts need review ({conflicts.length})
          </h2>
          <p className="mb-4 text-xs text-slate-400">
            {canResolve
              ? 'A conflict means the server rejected this event — usually an IMEI already sold by another terminal, a stale write, or insufficient stock. Resolve each one below.'
              : 'Ask a manager or admin to resolve these conflicts.'}
          </p>
          <div className="space-y-2">
            {conflicts.map((event) => (
              <div key={event.client_event_id} className="rounded-lg border border-red-500/20 bg-red-950/30 p-3">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="font-semibold text-red-300">{eventSummary(event)}</span>
                  <span className="badge bg-navy-700 text-slate-300">
                    {event.entity_type}/{event.action}
                  </span>
                  <span className="text-slate-500">{formatDateTime(event.created_at)}</span>
                  {canResolve && (
                    <span className="ml-auto flex gap-2">
                      <button
                        className="btn-ghost !py-0.5 text-xs text-sky-400"
                        onClick={() => void handleRetry(event)}
                      >
                        <RotateCcw className="h-3 w-3" /> Retry
                      </button>
                      <button
                        className="btn-ghost !py-0.5 text-xs text-red-400"
                        onClick={() => setDiscarding(event)}
                      >
                        <Trash2 className="h-3 w-3" /> Discard
                      </button>
                    </span>
                  )}
                </div>
                <p className="mt-1.5 text-xs text-red-300/90">{event.server_message || 'Server rejected this event'}</p>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="card">
        <div className="border-b border-navy-700 p-4">
          <h2 className="text-sm font-semibold text-slate-200">Sync Queue</h2>
          <p className="mt-0.5 text-xs text-slate-500">
            Every local change is recorded here first (outbox pattern) and pushed to the server when online.
          </p>
        </div>
        <ResponsiveTable
          data={events ?? []}
          columns={queueColumns}
          rowKey={(event) => event.client_event_id}
          minWidth="720px"
          emptyState={<p className="px-3 py-8 text-center text-xs text-slate-500">The sync queue is empty.</p>}
          mobileCard={(event) => (
            <div className="space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div className="text-sm font-medium text-slate-200">{eventSummary(event)}</div>
                <span className={`badge shrink-0 ${STATUS_STYLES[event.status]}`}>{event.status}</span>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="badge bg-navy-700 text-slate-300">
                  {event.entity_type}/{event.action}
                </span>
                <span className="text-slate-500">{formatDateTime(event.created_at)}</span>
              </div>
              {event.server_message && <p className="break-words text-xs text-slate-500">{event.server_message}</p>}
            </div>
          )}
        />
      </div>

      <ConfirmDialog
        open={discarding !== null}
        onClose={() => setDiscarding(null)}
        onConfirm={() => {
          if (discarding) {
            void handleDiscard(discarding);
          }
        }}
        title="Discard conflicting event?"
        message={
          discarding
            ? `"${eventSummary(discarding)}" will be dropped permanently. Make sure the item state on the server is what you want — for example, mark the device as returned or damaged locally if it was double-sold.`
            : ''
        }
        confirmLabel="Discard"
        danger
      />
    </div>
  );
}
