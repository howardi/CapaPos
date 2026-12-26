import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import * as XLSX from 'xlsx';
import { FileDown, Lock, Search } from 'lucide-react';
import { db } from '../db/dexie';
import { formatDateTime } from '../lib/utils';

const ACTION_STYLES: Record<string, string> = {
  price_override: 'bg-amber-500/15 text-amber-300',
  manual_discount: 'bg-amber-500/15 text-amber-300',
  credit_waived: 'bg-red-500/15 text-red-300',
  sale_returned: 'bg-sky-500/15 text-sky-300',
  stock_adjusted: 'bg-purple-500/15 text-purple-300',
  user_created: 'bg-emerald-500/15 text-emerald-300',
  user_updated: 'bg-emerald-500/15 text-emerald-300',
  settings_updated: 'bg-purple-500/15 text-purple-300',
  sync_conflict: 'bg-red-500/15 text-red-300',
  sync_conflict_retried: 'bg-red-500/15 text-red-300',
  sync_conflict_discarded: 'bg-red-500/15 text-red-300',
};

export function AuditPage() {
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
        const haystack = `${entry.actor_name} ${entry.action} ${entry.entity_type} ${entry.entity_id} ${entry.reason}`.toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      if (entityType && entry.entity_type !== entityType) return false;
      if (fromDate && entry.created_at.slice(0, 10) < fromDate) return false;
      if (toDate && entry.created_at.slice(0, 10) > toDate) return false;
      return true;
    });
  }, [entries, query, entityType, fromDate, toDate]);

  function exportXlsx() {
    const rows = filtered.map((entry) => ({
      'Date / Time': formatDateTime(entry.created_at),
      Actor: entry.actor_name,
      Action: entry.action,
      Entity: entry.entity_type,
      'Entity ID': entry.entity_id,
      Reason: entry.reason,
      Before: entry.before === undefined ? '' : JSON.stringify(entry.before),
      After: entry.after === undefined ? '' : JSON.stringify(entry.after),
    }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'Audit Trail');
    XLSX.writeFile(wb, `capapos-audit-${new Date().toISOString().slice(0, 10)}.xlsx`);
  }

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
        <div className="overflow-x-auto">
          <table className="w-full min-w-[860px]">
            <thead>
              <tr>
                <th className="th">Date / Time</th>
                <th className="th">Actor</th>
                <th className="th">Action</th>
                <th className="th">Entity</th>
                <th className="th">Entity ID</th>
                <th className="th">Reason</th>
                <th className="th">Details</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((entry) => (
                <tr key={entry.id} className="hover:bg-navy-800/40">
                  <td className="td whitespace-nowrap text-xs">{formatDateTime(entry.created_at)}</td>
                  <td className="td text-xs font-medium text-slate-200">{entry.actor_name}</td>
                  <td className="td">
                    <span className={`badge ${ACTION_STYLES[entry.action] ?? 'bg-navy-700 text-slate-300'}`}>
                      {entry.action}
                    </span>
                  </td>
                  <td className="td text-xs text-slate-400">{entry.entity_type}</td>
                  <td className="td max-w-48 truncate font-mono text-[11px] text-slate-500" title={entry.entity_id}>
                    {entry.entity_id || '—'}
                  </td>
                  <td className="td max-w-56 truncate text-xs text-slate-400" title={entry.reason}>
                    {entry.reason || '—'}
                  </td>
                  <td className="td max-w-64 truncate font-mono text-[11px] text-slate-500" title={details(entry)}>
                    {details(entry)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {filtered.length === 0 && (
            <p className="px-3 py-10 text-center text-xs text-slate-500">No audit entries match the current filters.</p>
          )}
        </div>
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
