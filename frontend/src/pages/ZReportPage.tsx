import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { FileBarChart2, Printer } from 'lucide-react';
import { db } from '../db/dexie';
import { useAuth } from '../context/AuthContext';
import { EmptyState } from '../components/EmptyState';
import { endOfDayIso, formatDate, formatDateTime, formatMoney, startOfDayIso } from '../lib/utils';
import type { PaymentMethod } from '../lib/types';

export function ZReportPage() {
  const { user, settings } = useAuth();
  const symbol = settings.currency_symbol;
  const canViewProfit = user!.role !== 'cashier';
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));

  const range = useMemo(() => {
    const day = new Date(`${date}T12:00:00`);
    if (Number.isNaN(day.getTime())) return null;
    return { from: startOfDayIso(day), to: endOfDayIso(day) };
  }, [date]);

  const daySales = useLiveQuery(async () => {
    if (!range) return [];
    return db.sales
      .where('created_at')
      .between(range.from, range.to)
      .toArray();
  }, [range?.from, range?.to]);

  const report = useMemo(() => {
    const completed = (daySales ?? []).filter((s) => s.status === 'completed');
    const returned = (daySales ?? []).filter((s) => s.status === 'returned');
    const byMethod = new Map<PaymentMethod, number>();
    for (const sale of completed) {
      for (const payment of sale.payments) {
        byMethod.set(payment.method, (byMethod.get(payment.method) ?? 0) + payment.amount);
      }
    }
    const refunds = returned.reduce(
      (sum, s) => sum + (s.returned_items?.reduce((acc, i) => acc + i.refund_amount, 0) ?? s.total),
      0,
    );
    const gross = completed.reduce((sum, s) => sum + s.total, 0);
    const profit = completed.reduce(
      (sum, s) =>
        sum + s.items.reduce((acc, i) => acc + (i.unit_price - i.cost_price) * i.qty, 0) - s.discount_amount,
      0,
    );
    return {
      completed,
      returned,
      byMethod,
      refunds,
      gross,
      profit,
      itemCount: completed.reduce((n, s) => n + s.items.reduce((m, i) => m + i.qty, 0), 0),
    };
  }, [daySales]);

  if (!range || !daySales) return null;

  const methodList: PaymentMethod[] = ['Cash', 'Bank Transfer', 'POS Card'];

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <div className="card flex flex-wrap items-end gap-3 p-4">
        <div>
          <label className="label">Report date</label>
          <input type="date" className="input w-44" value={date} onChange={(e) => setDate(e.target.value)} />
        </div>
        <div className="flex-1" />
        <button className="btn-primary" onClick={() => window.print()} disabled={report.completed.length === 0 && report.returned.length === 0}>
          <Printer className="h-4 w-4" /> Print Z-Report
        </button>
      </div>

      {daySales.length === 0 ? (
        <EmptyState icon={FileBarChart2} title="No activity on this day" description="Pick a date with sales to generate the end-of-day Z-report." />
      ) : (
        <div className="card bg-white p-6 text-slate-900">
          <div id="zreport-print-area" className="bg-white text-slate-900">
            <div className="border-b-2 border-slate-900 pb-3 text-center">
              <h2 className="text-lg font-bold">{settings.store_name}</h2>
              <p className="text-xs">{settings.branch_name}</p>
              {settings.address && <p className="text-xs">{settings.address}</p>}
              {settings.phone && <p className="text-xs">Tel: {settings.phone}</p>}
              <p className="mt-2 text-sm font-bold uppercase tracking-widest">End-of-Day Z-Report</p>
              <p className="text-xs">{formatDate(range.from)}</p>
              <p className="text-[10px] text-slate-500">Generated {formatDateTime(new Date().toISOString())}</p>
            </div>

            <div className="mt-4 grid grid-cols-3 gap-2 text-center text-xs">
              <div className="rounded border border-slate-300 p-2">
                <div className="text-slate-500">Sales</div>
                <div className="text-sm font-bold">{report.completed.length}</div>
              </div>
              <div className="rounded border border-slate-300 p-2">
                <div className="text-slate-500">Items sold</div>
                <div className="text-sm font-bold">{report.itemCount}</div>
              </div>
              <div className="rounded border border-slate-300 p-2">
                <div className="text-slate-500">Returns</div>
                <div className="text-sm font-bold">{report.returned.length}</div>
              </div>
            </div>

            <div className="mt-4">
              <h3 className="mb-1 border-b border-slate-300 pb-1 text-xs font-bold uppercase">Payments Received</h3>
              <table className="w-full text-xs">
                <tbody>
                  {methodList
                    .filter((method) => report.byMethod.has(method))
                    .map((method) => (
                      <tr key={method}>
                        <td className="py-1">{method}</td>
                        <td className="py-1 text-right font-semibold">
                          {formatMoney(report.byMethod.get(method) ?? 0, symbol)}
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>

            <div className="mt-3 space-y-1 border-t border-slate-300 pt-2 text-sm">
              <div className="flex justify-between">
                <span>Gross sales</span>
                <span className="font-bold">{formatMoney(report.gross, symbol)}</span>
              </div>
              {canViewProfit && (
                <div className="flex justify-between">
                  <span>Gross profit</span>
                  <span className="font-semibold">{formatMoney(report.profit, symbol)}</span>
                </div>
              )}
              <div className="flex justify-between text-red-700">
                <span>Refunds issued</span>
                <span className="font-semibold">-{formatMoney(report.refunds, symbol)}</span>
              </div>
              <div className="mt-1 flex justify-between border-t-2 border-slate-900 pt-1 text-base font-bold">
                <span>Net Total</span>
                <span>{formatMoney(report.gross - report.refunds, symbol)}</span>
              </div>
            </div>

            <p className="mt-6 border-t border-slate-300 pt-2 text-center text-[10px] text-slate-500">
              {settings.receipt_footer}
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
