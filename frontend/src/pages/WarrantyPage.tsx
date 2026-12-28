import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { RotateCcw, Search, ShieldCheck, CreditCard, Truck } from 'lucide-react';
import { claimsForUnit, db } from '../db/dexie';
import { useAuth } from '../context/AuthContext';
import { formatDate, formatDateTime, warrantyExpiry, warrantyStatus } from '../lib/utils';
import { formatCurrency } from '../utils/currency';
import type { Sale, SerializedUnit, StockLedgerEntry, WarrantyClaim } from '../lib/types';
import { WARRANTY_CLAIM_STATUS_LABEL, WARRANTY_CLAIM_TYPE_LABEL } from '../lib/types';

interface UnitHistory {
  unit: SerializedUnit;
  purchases: Array<{ sale: Sale; returned: boolean }>;
}

interface TimelineEvent {
  at: string;
  title: string;
  detail?: string;
  kind: 'intake' | 'trade_in' | 'sale' | 'return' | 'transfer' | 'warranty';
}

const TIMELINE_DOT: Record<TimelineEvent['kind'], string> = {
  intake: 'bg-emerald-400',
  trade_in: 'bg-fuchsia-400',
  sale: 'bg-sky-400',
  return: 'bg-amber-400',
  transfer: 'bg-violet-400',
  warranty: 'bg-teal-400',
};

function buildTimeline(
  unit: SerializedUnit,
  sales: Sale[],
  ledger: StockLedgerEntry[],
  claims: WarrantyClaim[] = [],
): TimelineEvent[] {
  const events: TimelineEvent[] = [
    {
      at: unit.created_at,
      title: unit.trade_in_at ? 'Trade-in received' : 'Intake — added to inventory',
      detail: unit.trade_in_at
        ? [unit.trade_in_customer ? `from ${unit.trade_in_customer}` : null, unit.condition].filter(Boolean).join(' • ')
        : `${unit.condition}${unit.cost_price ? ` • cost ${unit.cost_price}` : ''}`,
      kind: unit.trade_in_at ? 'trade_in' : 'intake',
    },
  ];
  if (unit.trade_in_at && unit.created_at !== unit.trade_in_at) {
    events.push({
      at: unit.trade_in_at,
      title: 'Trade-in pending check',
      detail: 'Awaiting manager approval',
      kind: 'trade_in',
    });
  }
  for (const entry of ledger) {
    if (entry.serialized_unit_id === unit.id) {
      events.push({
        at: entry.created_at,
        title: 'Branch transfer',
        detail: entry.reference,
        kind: 'transfer',
      });
    }
  }
  const unitSales = sales
    .filter((sale) => sale.items.some((item) => item.entity_id === unit.id))
    .sort((a, b) => a.created_at.localeCompare(b.created_at));
  let soldBefore = false;
  for (const sale of unitSales) {
    events.push({
      at: sale.created_at,
      title: soldBefore ? 'Resold' : 'Sold',
      detail: `${sale.receipt_no}${sale.customer_name ? ` • ${sale.customer_name}` : ''}`,
      kind: 'sale',
    });
    soldBefore = true;
    if (sale.status === 'returned' && sale.returned_at) {
      events.push({
        at: sale.returned_at,
        title: 'Returned / refunded',
        detail: sale.receipt_no,
        kind: 'return',
      });
    }
  }
  for (const claim of claims) {
    claim.status_history.forEach((change, index) => {
      events.push({
        at: change.at,
        title:
          index === 0
            ? `${WARRANTY_CLAIM_TYPE_LABEL[claim.claim_type]} claim ${claim.claim_number} opened`
            : `Claim ${claim.claim_number} → ${WARRANTY_CLAIM_STATUS_LABEL[change.status]}`,
        detail: [index === 0 ? claim.issue_description : change.note, change.by_name]
          .filter(Boolean)
          .join(' • '),
        kind: 'warranty',
      });
    });
  }
  events.sort((a, b) => a.at.localeCompare(b.at));
  return events;
}

export function WarrantyPage() {
  const { settings } = useAuth();
    const [query, setQuery] = useState('');
  const [result, setResult] = useState<UnitHistory | null>(null);
  const [searched, setSearched] = useState(false);
  const [notFound, setNotFound] = useState(false);

  const allUnits = useLiveQuery(() => db.serialized_units.toArray(), [], []);
  const allSales = useLiveQuery(() => db.sales.toArray(), [], []);
  const allLedger = useLiveQuery(() => db.stock_ledger.toArray(), [], []);
  const allCreditAccounts = useLiveQuery(() => db.credit_accounts.toArray(), [], []);
  const allClaims = useLiveQuery(() => db.warranty_claims.toArray(), [], []);

  const unitClaims = useMemo(
    () => (result ? claimsForUnit(allClaims, result.unit) : []),
    [allClaims, result],
  );

  const allHistories = useMemo<UnitHistory[]>(() => {
    return allUnits.map((unit) => ({
      unit,
      purchases: allSales
        .filter((sale) => sale.items.some((item) => item.entity_id === unit.id))
        .map((sale) => ({ sale, returned: sale.status === 'returned' })),
    }));
  }, [allUnits, allSales]);

  function search(event: React.FormEvent) {
    event.preventDefault();
    const q = query.trim().toLowerCase();
    if (!q) return;
    setSearched(true);
    const match = allHistories.find((history) => {
      const unit = history.unit;
      return [unit.imei_1, unit.imei_2, unit.serial_number].some(
        (value) => value && value.toLowerCase() === q,
      );
    });
    setResult(match ?? null);
    setNotFound(!match);
  }

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <form onSubmit={search} className="card flex gap-2 p-4">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-slate-500" />
          <input
            className="input py-2.5 pl-9"
            placeholder="Enter IMEI or serial number…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            autoFocus
          />
        </div>
        <button type="submit" className="btn-primary">
          Lookup
        </button>
      </form>

      {!searched && (
        <div className="card flex flex-col items-center px-6 py-12 text-center">
          <ShieldCheck className="mb-3 h-8 w-8 text-emerald-400" />
          <p className="text-sm text-slate-400">
            Look up any device by IMEI or serial number to see purchase date, customer, receipt number,
            warranty status and return history.
          </p>
        </div>
      )}

      {searched && notFound && (
        <div className="card px-6 py-10 text-center">
          <p className="text-sm text-slate-400">
            No device found matching <span className="font-mono text-slate-200">{query}</span>.
          </p>
        </div>
      )}

      {result && (
        <>
          <div className="card p-5">
            <h2 className="mb-4 text-sm font-semibold text-slate-200">Device Timeline</h2>
            <div>
              {buildTimeline(result.unit, allSales, allLedger, unitClaims).map((event, index, events) => (
                <div key={index} className="relative flex gap-3">
                  <div className="flex flex-col items-center">
                    <span className={`mt-1 h-2.5 w-2.5 shrink-0 rounded-full ${TIMELINE_DOT[event.kind]}`} />
                    {index < events.length - 1 && <span className="w-px flex-1 bg-navy-700" />}
                  </div>
                  <div className={`min-w-0 flex-1 ${index < events.length - 1 ? 'pb-5' : ''}`}>
                    <div className="text-xs font-semibold text-slate-200">{event.title}</div>
                    {event.detail && <div className="text-[11px] text-slate-500">{event.detail}</div>}
                    <div className="text-[10px] text-slate-600">{formatDateTime(event.at)}</div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="card p-5">
            <h2 className="mb-4 text-sm font-semibold text-slate-200">Device</h2>
            <dl className="grid gap-x-8 gap-y-2 text-sm sm:grid-cols-2">
              <Row label="Brand / Model" value={`${result.unit.brand} ${result.unit.model}`} />
              <Row label="IMEI 1" value={result.unit.imei_1} mono />
              {result.unit.imei_2 && <Row label="IMEI 2" value={result.unit.imei_2} mono />}
              {result.unit.serial_number && <Row label="Serial number" value={result.unit.serial_number} mono />}
              <Row label="Condition" value={result.unit.condition} />
              <Row label="Carrier lock" value={result.unit.carrier_lock_status} />
              <Row label="Current status" value={result.unit.status.replace('_', ' ')} />
              <Row label="Warranty period" value={`${result.unit.warranty_months} months`} />
              {result.unit.battery_health_pct != null && (
                <Row label="Battery health" value={`${result.unit.battery_health_pct}%`} />
              )}
            </dl>
          </div>

          <div className="card p-5">
            <h2 className="mb-4 text-sm font-semibold text-slate-200">Purchase & Warranty History</h2>
            {result.purchases.length === 0 ? (
              <p className="text-sm text-slate-500">This device has not been sold yet.</p>
            ) : (
              <div className="space-y-3">
                {result.purchases.map(({ sale, returned }, index) => {
                  const status = returned
                    ? 'none'
                    : warrantyStatus(sale.created_at, result.unit.warranty_months);
                  const saleItem = sale.items.find((i) => i.type === 'serialized' && i.entity_id === result.unit.id);
                  const unitPrice = saleItem ? saleItem.unit_price * saleItem.qty : sale.total;
                  const credit = !returned
                    ? allCreditAccounts.find((a) => a.sale_id === sale.id && a.remaining_balance > 0)
                    : undefined;
                  return (
                    <div
                      key={sale.id}
                      className="rounded-lg border border-navy-700 bg-navy-800/50 p-4"
                    >
                      <div className="mb-2 flex flex-wrap items-center gap-2">
                        <span className="badge bg-navy-700 text-slate-300">
                          {returned ? 'Returned' : `Sale ${index + 1}`}
                        </span>
                        {returned ? (
                          <span className="badge bg-red-500/15 text-red-300">
                            <RotateCcw className="h-3 w-3" /> Refunded
                          </span>
                        ) : (
                          <span
                            className={`badge ${
                              status === 'active'
                                ? 'bg-emerald-500/15 text-emerald-300'
                                : 'bg-amber-500/15 text-amber-300'
                            }`}
                          >
                            {status === 'active' ? 'Warranty active' : 'Warranty expired'}
                          </span>
                        )}
                        {credit && (
                          <span className="badge bg-purple-500/15 text-purple-300">
                            <CreditCard className="h-3 w-3" /> Installment active — {formatCurrency(credit.remaining_balance, settings)} left
                          </span>
                        )}
                      </div>
                      <dl className="grid gap-x-8 gap-y-1 text-xs sm:grid-cols-2">
                        <Row label="Receipt" value={sale.receipt_no} mono />
                        <Row label="Purchase date" value={formatDateTime(sale.created_at)} />
                        <Row label="Customer" value={sale.customer_name ?? 'Walk-in'} />
                        <Row label="Sold by" value={sale.sold_by_name ?? '—'} />
                        {!returned && (
                          <>
                            <Row
                              label="Warranty expires"
                              value={formatDate(warrantyExpiry(sale.created_at, result.unit.warranty_months))}
                            />
                            <Row label="Sale price" value={formatCurrency(unitPrice, settings)} />
                          </>
                        )}
                      </dl>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="card p-5">
            <div className="mb-4 flex items-center justify-between gap-3">
              <h2 className="text-sm font-semibold text-slate-200">Warranty &amp; RMA Claims</h2>
              <Link to="/repairs?section=claims" className="text-[11px] font-semibold text-emerald-400 hover:underline">
                Open the tracker
              </Link>
            </div>
            {unitClaims.length === 0 ? (
              <p className="text-sm text-slate-500">
                No claims logged against this device yet. Open one from Repairs → Warranty &amp; RMA.
              </p>
            ) : (
              <div className="space-y-3">
                {unitClaims.map((claim) => (
                  <div key={claim.id} className="rounded-lg border border-navy-700 bg-navy-800/50 p-4">
                    <div className="mb-2 flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-semibold text-emerald-300">{claim.claim_number}</span>
                      <span className="badge bg-navy-700 text-slate-300">
                        {WARRANTY_CLAIM_TYPE_LABEL[claim.claim_type]}
                      </span>
                      <span
                        className={`badge ${
                          claim.status === 'rejected'
                            ? 'bg-red-500/15 text-red-300'
                            : claim.status === 'replaced' || claim.status === 'repaired' || claim.status === 'closed'
                              ? 'bg-emerald-500/15 text-emerald-300'
                              : 'bg-sky-500/15 text-sky-300'
                        }`}
                      >
                        {claim.status === 'sent_to_supplier' && <Truck className="h-3 w-3" />}
                        {WARRANTY_CLAIM_STATUS_LABEL[claim.status]}
                      </span>
                    </div>
                    <dl className="grid gap-x-8 gap-y-1 text-xs sm:grid-cols-2">
                      <Row label="Opened" value={formatDate(claim.date_opened)} />
                      <Row label="Issue" value={claim.issue_description} />
                      <Row label="Customer" value={claim.customer_name ?? '—'} />
                      <Row label="Supplier" value={claim.supplier_name ?? '—'} />
                      {claim.expected_return_date && (
                        <Row label="Expected back" value={formatDate(`${claim.expected_return_date}T12:00:00`)} />
                      )}
                      {claim.resolved_at && <Row label="Resolved" value={formatDate(claim.resolved_at)} />}
                    </dl>
                    {claim.resolution_notes && (
                      <p className="mt-2 text-[11px] text-slate-400">{claim.resolution_notes}</p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}

function Row({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-navy-800 pb-1.5">
      <dt className="shrink-0 text-xs text-slate-500">{label}</dt>
      <dd className={`text-right text-xs text-slate-200 ${mono ? 'font-mono' : ''}`}>{value}</dd>
    </div>
  );
}
