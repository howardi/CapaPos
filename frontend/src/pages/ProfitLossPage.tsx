import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Download, Printer, TrendingUp } from 'lucide-react';
import { db } from '../db/dexie';
import { useAuth } from '../context/AuthContext';
import { EmptyState } from '../components/EmptyState';
import { StoreHeader } from '../components/StoreHeader';
import { DEFAULT_PRINT_SETTINGS } from '../lib/types';
import { computeProfitLoss, type ProfitLossPeriod } from '../lib/profitLoss';
import { endOfDayIso, formatDate, formatDateTime, localDateKey, startOfDayIso } from '../lib/utils';
import { formatCurrency } from '../utils/currency';

type Preset = 'today' | 'yesterday' | 'last7' | 'thisMonth' | 'lastMonth' | 'custom';

const PRESETS: Array<{ id: Exclude<Preset, 'custom'>; label: string }> = [
  { id: 'today', label: 'Today' },
  { id: 'yesterday', label: 'Yesterday' },
  { id: 'last7', label: 'Last 7 Days' },
  { id: 'thisMonth', label: 'This Month' },
  { id: 'lastMonth', label: 'Last Month' },
];

function dayOffset(days: number): string {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return localDateKey(date);
}

function presetRange(preset: Exclude<Preset, 'custom'>): { from: string; to: string } {
  const now = new Date();
  switch (preset) {
    case 'today':
      return { from: localDateKey(now), to: localDateKey(now) };
    case 'yesterday':
      return { from: dayOffset(-1), to: dayOffset(-1) };
    case 'last7':
      return { from: dayOffset(-6), to: localDateKey(now) };
    case 'thisMonth':
      return { from: localDateKey(new Date(now.getFullYear(), now.getMonth(), 1)), to: localDateKey(now) };
    case 'lastMonth': {
      const last = new Date(now.getFullYear(), now.getMonth(), 0);
      return { from: localDateKey(new Date(last.getFullYear(), last.getMonth(), 1)), to: localDateKey(last) };
    }
  }
}

function Money({ value, bold }: { value: number; bold?: boolean }) {
  const { settings } = useAuth();
  const negative = value < 0;
  return (
    <span className={`tabular-nums ${bold ? 'font-bold' : 'font-semibold'} ${negative ? 'text-red-600' : ''}`}>
      {negative ? `(${formatCurrency(Math.abs(value), settings)})` : formatCurrency(value, settings)}
    </span>
  );
}

interface LineProps {
  label: string;
  value: number;
  hint?: string;
  strong?: boolean;
  rule?: boolean;
}

function Line({ label, value, hint, strong, rule }: LineProps) {
  return (
    <div
      className={`flex items-baseline justify-between gap-4 py-1 text-xs ${
        rule ? 'mt-1 border-t border-slate-300 pt-1.5' : ''
      }`}
    >
      <span className={`${strong ? 'font-bold text-slate-900' : 'text-slate-700'}`}>
        {label}
        {hint && <span className="ml-1 text-[10px] text-slate-500">{hint}</span>}
      </span>
      <Money value={value} bold={strong} />
    </div>
  );
}

function SectionTitle({ children }: { children: React.ReactNode }) {
  return (
    <h3 className="mb-1 mt-4 border-b border-slate-300 pb-1 text-xs font-bold uppercase tracking-wide text-slate-900">
      {children}
    </h3>
  );
}

export function ProfitLossPage() {
  const { settings } = useAuth();
  const print = { ...DEFAULT_PRINT_SETTINGS, ...(settings.print ?? {}) };

  const [preset, setPreset] = useState<Preset>('thisMonth');
  const initial = presetRange('thisMonth');
  const [fromDate, setFromDate] = useState(initial.from);
  const [toDate, setToDate] = useState(initial.to);

  const period = useMemo<ProfitLossPeriod | null>(() => {
    const from = new Date(`${fromDate}T12:00:00`);
    const to = new Date(`${toDate}T12:00:00`);
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from > to) return null;
    return { fromIso: startOfDayIso(from), toIso: endOfDayIso(to), fromDate, toDate };
  }, [fromDate, toDate]);

  const sales = useLiveQuery(() => db.sales.toArray(), [], []);
  const repairs = useLiveQuery(() => db.repair_tickets.toArray(), [], []);
  const expenses = useLiveQuery(() => db.expenses.toArray(), [], []);
  const staff = useLiveQuery(() => db.users_offline.toArray(), [], []);

  const report = useMemo(() => {
    if (!period || !sales || !repairs || !expenses) return null;
    return computeProfitLoss(
      {
        sales,
        repairs,
        expenses,
        commissionRules: settings.commission_rules ?? [],
        staffNames: Object.fromEntries((staff ?? []).map((person) => [person.id, person.display_name])),
      },
      period,
    );
  }, [period, sales, repairs, expenses, staff, settings.commission_rules]);

  function applyPreset(next: Exclude<Preset, 'custom'>) {
    const range = presetRange(next);
    setPreset(next);
    setFromDate(range.from);
    setToDate(range.to);
  }

  function exportCsv() {
    if (!report) return;
    const rows: string[][] = [['Profit & Loss', `${fromDate} to ${toDate}`], []];
    const push = (label: string, value: number) => rows.push([label, value.toFixed(2)]);
    rows.push(['REVENUE']);
    push('Gross sales revenue', report.grossSales);
    push('Less: returns and refunds', -report.returns);
    push('Net sales revenue', report.netSales);
    rows.push([]);
    rows.push(['COST OF GOODS SOLD']);
    push('Cost of goods sold', report.cogs + report.returnedCostRelief);
    push('Less: cost reversed on restocked returns', -report.returnedCostRelief);
    push('Net cost of goods sold', report.cogs);
    push('Gross profit', report.grossProfit);
    rows.push([], ['SERVICE INCOME']);
    push('Repair and service revenue', report.repairRevenue);
    push('Less: repair parts consumed', -report.repairPartsCost);
    push('Service profit', report.repairProfit);
    rows.push([], ['OPERATING COSTS']);
    for (const entry of report.expenseBreakdown) push(`Expense: ${entry.category}`, -entry.amount);
    push('Total operating expenses', -report.expenses);
    for (const row of report.commissionRows) push(`Commission: ${row.staffName}`, -row.amount);
    push('Total staff commissions', -report.commissions);
    rows.push([]);
    push('Net profit for the period', report.netProfit);
    rows.push(['Gross margin %', report.grossMarginPct.toFixed(2)]);
    rows.push(['Net margin %', report.netMarginPct.toFixed(2)]);
    const csv = rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\r\n');
    const blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `profit-loss-${fromDate}-to-${toDate}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  }

  const empty =
    report !== null &&
    report.saleCount === 0 &&
    report.repairTicketCount === 0 &&
    report.expenseCount === 0 &&
    report.returnCount === 0;

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <div className="card space-y-3 p-4">
        <div className="flex flex-wrap items-center gap-2">
          {PRESETS.map((entry) => (
            <button
              key={entry.id}
              onClick={() => applyPreset(entry.id)}
              className={`rounded-lg px-3 py-1.5 text-xs ${
                preset === entry.id ? 'bg-navy-600 font-semibold text-emerald-300' : 'bg-navy-800 text-slate-400'
              }`}
            >
              {entry.label}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label className="label">From</label>
            <input
              type="date"
              className="input w-40"
              value={fromDate}
              onChange={(e) => {
                setPreset('custom');
                setFromDate(e.target.value);
              }}
            />
          </div>
          <div>
            <label className="label">To</label>
            <input
              type="date"
              className="input w-40"
              value={toDate}
              onChange={(e) => {
                setPreset('custom');
                setToDate(e.target.value);
              }}
            />
          </div>
          <div className="hidden flex-1 sm:block" />
          <button className="btn-secondary" onClick={exportCsv} disabled={!report}>
            <Download className="h-4 w-4" /> Export CSV
          </button>
          <button className="btn-primary" onClick={() => window.print()} disabled={!report || empty}>
            <Printer className="h-4 w-4" /> Print / Save PDF
          </button>
        </div>
      </div>

      {!period && (
        <EmptyState
          icon={TrendingUp}
          title="Check the date range"
          description="The start date must be on or before the end date."
        />
      )}

      {period && report && empty && (
        <EmptyState
          icon={TrendingUp}
          title="No trading activity in this period"
          description="Sales, repairs and expenses recorded between these dates will appear in the statement."
        />
      )}

      {period && report && !empty && (
        <div className="card bg-white p-6 text-slate-900">
          <div id="pnl-print-area" className="bg-white text-slate-900">
            <StoreHeader
              store={settings}
              print={print}
              format="invoice_a4"
              fontSize={12.5}
              subheading="Profit & Loss Statement"
              right={
                <>
                  <p className="text-xs">
                    {formatDate(period.fromIso)} — {formatDate(period.toIso)}
                  </p>
                  <p className="text-[10px] text-slate-500">Generated {formatDateTime(new Date().toISOString())}</p>
                </>
              }
            />

            <div className="mt-4 grid grid-cols-3 gap-2 text-center text-xs">
              <div className="rounded border border-slate-300 p-2">
                <div className="text-slate-500">Receipts</div>
                <div className="text-sm font-bold">{report.saleCount}</div>
              </div>
              <div className="rounded border border-slate-300 p-2">
                <div className="text-slate-500">Repairs paid</div>
                <div className="text-sm font-bold">{report.repairTicketCount}</div>
              </div>
              <div className="rounded border border-slate-300 p-2">
                <div className="text-slate-500">Net margin</div>
                <div className="text-sm font-bold">{report.netMarginPct}%</div>
              </div>
            </div>

            <SectionTitle>Revenue</SectionTitle>
            <Line label="Gross sales revenue" hint={`${report.saleCount} receipts`} value={report.grossSales} />
            <Line
              label="Less: returns & refunds"
              hint={report.returnCount ? `${report.returnCount} receipt${report.returnCount === 1 ? '' : 's'}` : undefined}
              value={-report.returns}
            />
            <Line label="Net sales revenue" value={report.netSales} strong rule />

            <SectionTitle>Cost of Goods Sold</SectionTitle>
            <Line label="Cost of goods sold (recorded unit cost)" value={-report.cogs - report.returnedCostRelief} />
            <Line
              label="Add back: cost of goods returned to stock"
              hint={report.returnedCostRelief ? undefined : 'none restocked'}
              value={report.returnedCostRelief}
            />
            <Line label="Net cost of goods sold" value={-report.cogs} strong rule />
            <Line label="Gross profit" value={report.grossProfit} strong />
            <Line label="Gross margin" value={report.grossMarginPct} />

            <SectionTitle>Service Income</SectionTitle>
            <Line label="Repair & service revenue collected" value={report.repairRevenue} />
            <Line label="Less: repair parts consumed" value={-report.repairPartsCost} />
            <Line label="Service profit" value={report.repairProfit} strong rule />

            <SectionTitle>Operating Costs</SectionTitle>
            {report.expenseBreakdown.length === 0 ? (
              <Line label="Operating expenses" hint="none logged" value={0} />
            ) : (
              report.expenseBreakdown.map((entry) => (
                <Line key={entry.category} label={`Expense — ${entry.category}`} value={-entry.amount} />
              ))
            )}
            <Line
              label="Total operating expenses"
              hint={`${report.expenseCount} entr${report.expenseCount === 1 ? 'y' : 'ies'}`}
              value={-report.expenses}
              strong
              rule
            />
            {report.commissionRows.length > 0 && (
              <>
                {report.commissionRows
                  .filter((row) => row.amount > 0)
                  .map((row) => (
                    <Line
                      key={row.staffId}
                      label={`Commission — ${row.staffName}`}
                      hint={`${row.saleRatePct}% sales / ${row.repairRatePct}% repairs`}
                      value={-row.amount}
                    />
                  ))}
                <Line
                  label="Total staff commissions"
                  value={-report.commissions}
                  strong
                  rule
                />
              </>
            )}

            <div className="mt-5 flex items-baseline justify-between gap-4 rounded border-2 border-slate-900 bg-slate-50 px-3 py-2">
              <span className="text-sm font-bold uppercase tracking-wide text-slate-900">Net profit for the period</span>
              <span className="flex items-baseline gap-3">
                <span className="text-[10px] uppercase text-slate-500">{report.netMarginPct}% margin</span>
                <Money value={report.netProfit} bold />
              </span>
            </div>

            <p className="mt-4 text-[10px] leading-relaxed text-slate-500">
              Every figure is derived from stored records for {formatDate(period.fromIso)} to {formatDate(period.toIso)}:
              sale totals and their line-level cost prices, return lines re-priced against the original receipt, repair
              payments actually collected ({report.repairTicketCount} ticket{report.repairTicketCount === 1 ? '' : 's'}),
              logged expenses and active commission rules. Sales revenue includes dispatch fees
              ({formatCurrency(report.dispatchFees, settings)}); cost is only relieved for returned goods that were
              restocked. A repair ticket paid in more than one period bills its collections and parts in each period it
              was paid, so choose a range that covers a whole repair for an exact service margin.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
