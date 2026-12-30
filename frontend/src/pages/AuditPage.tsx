import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import * as XLSX from 'xlsx';
import { FileDown, Lock, Search } from 'lucide-react';
import { db } from '../db/dexie';
import { useAuth } from '../context/AuthContext';
import { ResponsiveTable, type Column } from '../components/ResponsiveTable';
import type { AuditLogEntry } from '../lib/types';
import { formatDateTime, localDateKey } from '../lib/utils';
import { formatCurrency } from '../utils/currency';

const ACTION_STYLES: Record<string, string> = {
  price_override: 'bg-amber-500/15 text-amber-300',
  manual_discount: 'bg-amber-500/15 text-amber-300',
  refund_override: 'bg-amber-500/15 text-amber-300',
  void_override: 'bg-red-500/15 text-red-300',
  manager_override_approved: 'bg-amber-500/15 text-amber-300',
  shift_opened: 'bg-emerald-500/15 text-emerald-300',
  shift_closed: 'bg-sky-500/15 text-sky-300',
  credit_waived: 'bg-red-500/15 text-red-300',
  sale_returned: 'bg-sky-500/15 text-sky-300',
  sale_voided: 'bg-red-500/15 text-red-300',
  stock_adjusted: 'bg-purple-500/15 text-purple-300',
  user_created: 'bg-emerald-500/15 text-emerald-300',
  user_updated: 'bg-emerald-500/15 text-emerald-300',
  settings_updated: 'bg-purple-500/15 text-purple-300',
  sync_conflict: 'bg-red-500/15 text-red-300',
  sync_conflict_retried: 'bg-red-500/15 text-red-300',
  sync_conflict_discarded: 'bg-red-500/15 text-red-300',
};

export function AuditPage() {
  const { settings } = useAuth();
  const [query, setQuery] = useState('');
  const [entityType, setEntityType] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');

  const entries = useLiveQuery(() => db.audit_logs.orderBy('created_at').reverse().limit(1000).toArray(), [], []);

  const entityTypes = useMemo(() => {
    const set = new Set<string>();
    for (const entry of entries ?? []) set.add(entry.entity_type);
    return Array.from(set).sort();
  }, [entries]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (entries ?? []).filter((entry) => {
      if (q) {
        const haystack = `${entry.actor_name} ${entry.action} ${entry.entity_type} ${entry.entity_id} ${entry.reason} ${entry.requested_by_name ?? ''} ${entry.approved_by_name ?? ''}`.toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      if (entityType && entry.entity_type !== entityType) return false;
      if (fromDate || toDate) {
        const day = localDateKey(new Date(entry.created_at));
        if (fromDate && day < fromDate) return false;
        if (toDate && day > toDate) return false;
      }
      return true;
    });
  }, [entries, query, entityType, fromDate, toDate]);

  function exportXlsx() {
    const rows = filtered.map((entry) => ({
      'Date / Time': formatDateTime(entry.created_at),
      Actor: entry.actor_name,
      Action: entry.action,
      'Requested By': entry.requested_by_name ?? '',
      'Approved By': entry.approved_by_name ?? '',
      'Amount Delta': entry.amount_delta ?? '',
      Entity: entry.entity_type,
      'Entity ID': entry.entity_id,
      Reason: entry.reason,
      Before: entry.before === undefined ? '' : JSON.stringify(entry.before),
      After: entry.after === undefined ? '' : JSON.stringify(entry.after),
    }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'Audit Trail');
    XLSX.writeFile(wb, `uchpos-audit-${new Date().toISOString().slice(0, 10)}.xlsx`);
  }

  const columns: Column<AuditLogEntry>[] = [
    { key: 'date', header: 'Date / Time', nowrap: true, render: (entry) => <span className="text-xs">{formatDateTime(entry.created_at)}</span> },
    { key: 'actor', header: 'Actor', nowrap: true, render: (entry) => <span className="text-xs font-medium text-slate-200">{entry.actor_name}</span> },
    {
      key: 'override',
      header: 'Override',
      nowrap: true,
      render: (entry) =>
        entry.approved_by ? (
          <div className="text-xs">
            <div className="text-amber-300">{entry.approved_by_name || 'Manager'}</div>
            {typeof entry.amount_delta === 'number' && entry.amount_delta !== 0 && (
              <div className="font-mono text-[10px] text-slate-500">
                {formatCurrency(entry.amount_delta, settings)}
              </div>
            )}
          </div>
        ) : (
          <span className="text-xs text-slate-600">—</span>
        ),
    },
    {
      key: 'action',
      header: 'Action',
      nowrap: true,
      render: (entry) => (
        <span className={`badge ${ACTION_STYLES[entry.action] ?? 'bg-navy-700 text-slate-300'}`}>{entry.action}</span>
      ),
    },
    { key: 'entity', header: 'Entity', render: (entry) => <span className="text-xs text-slate-400">{entry.entity_type}</span> },
    {
      key: 'entity_id',
      header: 'Entity ID',
      render: (entry) => (
        <span className="block max-w-48 truncate font-mono text-[11px] text-slate-500" title={entry.entity_id}>
          {entry.entity_id || '—'}
        </span>
      ),
    },
    {
      key: 'reason',
      header: 'Reason',
      render: (entry) => (
        <span className="block max-w-56 truncate text-xs text-slate-400" title={entry.reason}>
          {entry.reason || '—'}
        </span>
      ),
    },
    {
      key: 'details',
      header: 'Details',
      render: (entry) => (
        <span className="block max-w-64 truncate font-mono text-[11px] text-slate-500" title={details(entry)}>
          {details(entry)}
        </span>
      ),
    },
  ];

  return (
    <div className="space-y-5">
      <div className="card flex items-center gap-3 border-navy-600 p-4">
        <Lock className="h-5 w-5 text-emerald-400" />
        <div>
          <div className="text-sm font-semibold text-slate-200">Immutable audit trail</div>
          <div className="text-xs text-slate-500">
            Every entry below is append-only: it cannot be edited or deleted, locally or on the server.
          </div>
        </div>
      </div>

      <div className="card p-4">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <div className="lg:col-span-1">
            <label className="label">Search</label>
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-500" />
              <input
                className="input pl-9"
                placeholder="Actor, action, id…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
          </div>
          <div>
            <label className="label">Entity type</label>
            <select className="input" value={entityType} onChange={(e) => setEntityType(e.target.value)}>
              <option value="">All</option>
              {entityTypes.map((type) => (
                <option key={type} value={type}>
                  {type}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="label">From date</label>
            <input type="date" className="input" value={fromDate} onChange={(e) => setFromDate(e.target.value)} />
          </div>
          <div>
            <label className="label">To date</label>
            <input type="date" className="input" value={toDate} onChange={(e) => setToDate(e.target.value)} />
          </div>
          <div className="flex items-end">
            <button className="btn-secondary w-full" onClick={exportXlsx} disabled={filtered.length === 0}>
              <FileDown className="h-4 w-4" /> Export xlsx ({filtered.length})
            </button>
          </div>
        </div>
      </div>

      <div className="card">
        <ResponsiveTable
          data={filtered}
          columns={columns}
          rowKey={(entry) => entry.id}
          minWidth="980px"
          emptyState={<p className="px-3 py-10 text-center text-xs text-slate-500">No audit entries match the current filters.</p>}
          mobileCard={(entry) => (
            <div className="space-y-3">
              <div className="flex items-start justify-between gap-2">
                <span className={`badge ${ACTION_STYLES[entry.action] ?? 'bg-navy-700 text-slate-300'}`}>{entry.action}</span>
                <span className="text-[10px] text-slate-500">{formatDateTime(entry.created_at)}</span>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <div className="text-[10px] text-slate-500">Actor</div>
                  <div className="text-xs font-medium text-slate-200">{entry.actor_name}</div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-500">Entity</div>
                  <div className="text-xs text-slate-400">{entry.entity_type}</div>
                </div>
                {entry.approved_by && (
                  <div>
                    <div className="text-[10px] text-slate-500">Approved By</div>
                    <div className="text-xs text-amber-300">
                      {entry.approved_by_name || 'Manager'}
                      {typeof entry.amount_delta === 'number' && entry.amount_delta !== 0 && (
                        <span className="ml-1 font-mono text-[10px] text-slate-500">
                          {formatCurrency(entry.amount_delta, settings)}
                        </span>
                      )}
                    </div>
                  </div>
                )}
                <div className="col-span-2">
                  <div className="text-[10px] text-slate-500">Entity ID</div>
                  <div className="break-all font-mono text-[11px] text-slate-500">{entry.entity_id || '—'}</div>
                </div>
                {entry.reason && (
                  <div className="col-span-2">
                    <div className="text-[10px] text-slate-500">Reason</div>
                    <div className="text-xs text-slate-400">{entry.reason}</div>
                  </div>
                )}
                {details(entry) && (
                  <div className="col-span-2">
                    <div className="text-[10px] text-slate-500">Details</div>
                    <div className="break-all font-mono text-[10px] text-slate-500">{details(entry)}</div>
                  </div>
                )}
              </div>
            </div>
          )}
        />
      </div>
    </div>
  );
}

function details(entry: { before?: unknown; after?: unknown }): string {
  const parts: string[] = [];
  if (entry.before !== undefined) parts.push(`before: ${JSON.stringify(entry.before)}`);
  if (entry.after !== undefined) parts.push(`after: ${JSON.stringify(entry.after)}`);
  return parts.join(' | ');
}
