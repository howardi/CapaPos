import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { RotateCcw, Search, ShieldCheck } from 'lucide-react';
import { db } from '../db/dexie';
import { useAuth } from '../context/AuthContext';
import { formatDate, formatDateTime, formatMoney, warrantyExpiry, warrantyStatus } from '../lib/utils';
import type { Sale, SerializedUnit } from '../lib/types';

interface UnitHistory {
  unit: SerializedUnit;
  purchases: Array<{ sale: Sale; returned: boolean }>;
}

export function WarrantyPage() {
  const { settings } = useAuth();
  const symbol = settings.currency_symbol;
  const [query, setQuery] = useState('');
  const [result, setResult] = useState<UnitHistory | null>(null);
  const [searched, setSearched] = useState(false);
  const [notFound, setNotFound] = useState(false);

  const allUnits = useLiveQuery(() => db.serialized_units.toArray(), [], []);
  const allSales = useLiveQuery(() => db.sales.toArray(), [], []);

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
                            <Row label="Sale price" value={formatMoney(unitPrice, symbol)} />
                          </>
                        )}
                      </dl>
                    </div>
                  );
                })}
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
