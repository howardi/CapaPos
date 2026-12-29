import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Download, FileBarChart2, Printer } from 'lucide-react';
import { db } from '../db/dexie';
import { useAuth } from '../context/AuthContext';
import { EmptyState } from '../components/EmptyState';
import { endOfDayIso, formatDate, formatDateTime, localDateKey, startOfDayIso } from '../lib/utils';
import { formatCurrency } from '../utils/currency';
import { DEFAULT_PRINT_SETTINGS } from '../lib/types';
import { lineTotals, money, round2, sumMoney } from '../lib/money';
import { computeProfitLoss, returnMaths, type ProfitLossPeriod } from '../lib/profitLoss';
import type { PaymentMethod, Sale } from '../lib/types';
import { StoreHeader } from '../components/StoreHeader';

export function ZReportPage() {
  const { user, settings } = useAuth();
    const print = { ...DEFAULT_PRINT_SETTINGS, ...(settings.print ?? {}) };
  const canViewProfit = user!.role !== 'cashier';
  const today = localDateKey();
  const [fromDate, setFromDate] = useState(today);
  const [toDate, setToDate] = useState(today);
  const [width80, setWidth80] = useState(true);

  const range = useMemo(() => {
    const from = new Date(`${fromDate}T12:00:00`);
    const to = new Date(`${toDate}T12:00:00`);
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) return null;
    return { from: startOfDayIso(from), to: endOfDayIso(to) };
  }, [fromDate, toDate]);

  // Unfiltered tables: the P&L engine applies the window itself, and a sale refunded today but
  // billed last month has to stay visible for today's refund line to net off correctly.
  const allSales = useLiveQuery(() => db.sales.toArray(), []);
  const allRepairs = useLiveQuery(() => db.repair_tickets.toArray(), []);
  const allExpenses = useLiveQuery(() => db.expenses.toArray(), []);
  const staff = useLiveQuery(() => db.users_offline.toArray(), [], []);

  const period = useMemo<ProfitLossPeriod>(
    () => ({ fromIso: range?.from ?? '', toIso: range?.to ?? '', fromDate, toDate }),
    [range?.from, range?.to, fromDate, toDate],
  );

  const report = useMemo(() => {
    const from = range?.from ?? '';
    const to = range?.to ?? '';
    const rangeSales = (allSales ?? []).filter((s) => s.created_at >= from && s.created_at <= to);
    const completed = rangeSales.filter((s) => s.status === 'completed');
    const returned = rangeSales.filter((s) => s.status === 'returned');
    const byMethod = new Map<PaymentMethod, number>();
    for (const sale of completed) {
      for (const payment of sale.payments) {
        byMethod.set(payment.method, (byMethod.get(payment.method) ?? 0) + money(payment.amount));
      }
    }
    const repairs = (allRepairs ?? []).filter((t) =>
      t.payments.some((p) => p.created_at >= from && p.created_at <= to),
    );
    const repairPayments = repairs.flatMap((t) => t.payments.filter((p) => p.created_at >= from && p.created_at <= to));
    for (const payment of repairPayments) {
      byMethod.set(payment.method, (byMethod.get(payment.method) ?? 0) + money(payment.amount));
    }
    const repairRevenue = sumMoney(repairPayments.map((p) => p.amount));
    const repairDeposits = sumMoney(repairPayments.filter((p) => p.kind === 'deposit').map((p) => p.amount));
    const repairFinals = sumMoney(repairPayments.filter((p) => p.kind === 'final').map((p) => p.amount));
    const repairPickedUp = repairs.filter(
      (t) => t.date_picked_up && t.date_picked_up >= from && t.date_picked_up <= to,
    ).length;
    // Money the till can tie back to a receipt; refunds come from the P&L helper so the two agree.
    const refunds = sumMoney(returned.map((s) => returnMaths(s).refund));
    const tradeIns = completed.flatMap((s) => s.trade_ins ?? []);
    const categoryOf = (type: 'serialized' | 'accessory') =>
      sumMoney(
        completed.flatMap((s) =>
          s.items.filter((i) => i.type === type).map((i) => lineTotals(i.unit_price, i.qty).lineTotal),
        ),
      );
    // Every profit figure is lifted straight from the P&L engine over the same window, so the Z-Report
    // can never show a gross or net number the /reports/pnl page disagrees with.
    const pnl = computeProfitLoss(
      {
        sales: allSales ?? [],
        repairs: allRepairs ?? [],
        expenses: allExpenses ?? [],
        commissionRules: settings.commission_rules ?? [],
        staffNames: Object.fromEntries((staff ?? []).map((person) => [person.id, person.display_name])),
      },
      period,
    );
    const expensesTotal = pnl.expenses;
    const trueNetProfit = pnl.netProfit;
    for (const [method, amount] of byMethod) byMethod.set(method, round2(amount));
    return {
      completed,
      returned,
      byMethod,
      refunds,
      gross: pnl.grossSales,
      netSales: pnl.netSales,
      cogs: pnl.cogs,
      profit: pnl.grossProfit,
      margin: pnl.grossMarginPct,
      serializedTotal: categoryOf('serialized'),
      accessoryTotal: categoryOf('accessory'),
      tradeInValue: sumMoney(tradeIns.map((t) => t.agreed_value)),
      tradeInCount: tradeIns.length,
      itemCount: completed.reduce((n, s) => n + s.items.reduce((m, i) => m + i.qty, 0), 0),
      repairs,
      repairPayments,
      repairRevenue,
      repairDeposits,
      repairFinals,
      repairPickedUp,
      repairPartsCogs: pnl.repairPartsCost,
      expensesTotal,
      commissions: pnl.commissions,
      trueNetProfit,
      net: pnl.totalRevenue,
    };
  }, [range?.from, range?.to, allSales, allRepairs, allExpenses, staff, period, settings.commission_rules]);

  if (!range || !allSales || !allRepairs || !allExpenses) return null;

  const methodList: PaymentMethod[] = ['Cash', 'Bank Transfer', 'POS Card', 'Trade-In Credit'];
  const hasActivity =
    report.completed.length > 0 || report.returned.length > 0 || report.repairPayments.length > 0;

  function exportCsv() {
    const rows: string[][] = [
      [
        'Receipt',
        'Date',
        'Cashier',
        'Customer',
        'Serialized',
        'Accessories',
        'Discount',
        'Cash',
        'Bank Transfer',
        'POS Card',
        'Trade-In Credit',
        'Total',
        'Status',
      ],
    ];
    const amount = (sale: Sale, method: PaymentMethod) =>
      sale.payments.filter((p) => p.method === method).reduce((sum, p) => sum + p.amount, 0);
    const all = [...report.completed, ...report.returned].sort((a, b) => a.created_at.localeCompare(b.created_at));
    for (const sale of all) {
      rows.push([
        sale.receipt_no,
        formatDateTime(sale.created_at),
        sale.sold_by_name ?? '',
        sale.customer_name ?? '',
        sale.items.filter((i) => i.type === 'serialized').reduce((a, i) => a + (i.unit_price ?? 0) * (i.qty ?? 0), 0).toFixed(2),
        sale.items.filter((i) => i.type === 'accessory').reduce((a, i) => a + (i.unit_price ?? 0) * (i.qty ?? 0), 0).toFixed(2),
        (sale.discount_amount ?? 0).toFixed(2),
        amount(sale, 'Cash').toFixed(2),
        amount(sale, 'Bank Transfer').toFixed(2),
        amount(sale, 'POS Card').toFixed(2),
        amount(sale, 'Trade-In Credit').toFixed(2),
        sale.total.toFixed(2),
        sale.status,
      ]);
    }
    const repairAmount = (payments: { method: PaymentMethod; amount: number }[], method: PaymentMethod) =>
      payments.filter((p) => p.method === method).reduce((sum, p) => sum + p.amount, 0);
    for (const ticket of report.repairs) {
      const payments = ticket.payments.filter((p) => p.created_at >= (range?.from ?? '') && p.created_at <= (range?.to ?? ''));
      rows.push([
        ticket.ticket_number,
        formatDateTime(ticket.date_received),
        '',
        ticket.customer_name,
        '',
        '',
        '',
        repairAmount(payments, 'Cash').toFixed(2),
        repairAmount(payments, 'Bank Transfer').toFixed(2),
        repairAmount(payments, 'POS Card').toFixed(2),
        '0.00',
        payments.reduce((a, p) => a + p.amount, 0).toFixed(2),
        ticket.status,
      ]);
    }
    rows.push([]);
    rows.push([
      'TOTALS',
      '',
      '',
      '',
      report.serializedTotal.toFixed(2),
      report.accessoryTotal.toFixed(2),
      '',
      '',
      '',
      '',
      report.tradeInValue.toFixed(2),
      report.gross.toFixed(2),
      '',
    ]);
    rows.push([
      'REPAIR REVENUE',
      '',
      '',
      '',
      '',
      '',
      '',
      repairAmount(report.repairPayments, 'Cash').toFixed(2),
      repairAmount(report.repairPayments, 'Bank Transfer').toFixed(2),
      repairAmount(report.repairPayments, 'POS Card').toFixed(2),
      '0.00',
      report.repairRevenue.toFixed(2),
      '',
    ]);
    if (canViewProfit) {
      rows.push([
        'REPAIR PARTS COST',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        (-report.repairPartsCogs).toFixed(2),
        '',
      ]);
      rows.push([
        'TOTAL EXPENSES',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        (-report.expensesTotal).toFixed(2),
        '',
      ]);
      rows.push([
        'TRUE NET PROFIT',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        report.trueNetProfit.toFixed(2),
        '',
      ]);
    }
    const csv = rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\r\n');
    const blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `zreport-${fromDate}-to-${toDate}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <div className="card flex flex-wrap items-end gap-3 p-4">
        <div>
          <label className="label">From</label>
          <input type="date" className="input w-40" value={fromDate} onChange={(e) => setFromDate(e.target.value)} />
        </div>
        <div>
          <label className="label">To</label>
          <input type="date" className="input w-40" value={toDate} onChange={(e) => setToDate(e.target.value)} />
        </div>
        <div className="hidden flex-1 sm:block" />
        <div className="flex rounded-lg bg-navy-800 p-0.5">
          <button
            onClick={() => setWidth80(true)}
            className={`rounded-md px-2.5 py-1 text-xs ${width80 ? 'bg-navy-600 font-semibold text-emerald-300' : 'text-slate-400'}`}
          >
            80mm
          </button>
          <button
            onClick={() => setWidth80(false)}
            className={`rounded-md px-2.5 py-1 text-xs ${!width80 ? 'bg-navy-600 font-semibold text-emerald-300' : 'text-slate-400'}`}
          >
            A4
          </button>
        </div>
        <button className="btn-secondary" onClick={exportCsv} disabled={!hasActivity}>
          <Download className="h-4 w-4" /> Export CSV
        </button>
        <button className="btn-primary" onClick={() => window.print()} disabled={!hasActivity}>
          <Printer className="h-4 w-4" /> Print Z-Report
        </button>
      </div>

      {!hasActivity ? (
        <EmptyState
          icon={FileBarChart2}
          title="No activity in this period"
          description="Pick a date range with sales to generate the end-of-day Z-report."
        />
      ) : (
        <div className="card bg-white p-6 text-slate-900">
          <div id="zreport-print-area" className={`bg-white text-slate-900 ${width80 ? 'zreport-80 mx-auto' : ''}`}>
            {width80 ? (
              <div className="border-b-2 border-slate-900 pb-3 text-center">
                <StoreHeader store={settings} print={print} format="thermal_80mm" fontSize={12} />
                <p className="mt-2 text-sm font-bold uppercase tracking-widest">End-of-Day Z-Report</p>
                <p className="text-xs">
                  {formatDate(range.from)}
                  {fromDate !== toDate ? ` — ${formatDate(range.to)}` : ''}
                </p>
                <p className="text-[10px] text-slate-500">Generated {formatDateTime(new Date().toISOString())}</p>
              </div>
            ) : (
              <StoreHeader
                store={settings}
                print={print}
                format="invoice_a4"
                fontSize={12.5}
                subheading="End-of-Day Z-Report"
                right={
                  <>
                    <p className="text-xs">
                      {formatDate(range.from)}
                      {fromDate !== toDate ? ` — ${formatDate(range.to)}` : ''}
                    </p>
                    <p className="text-[10px] text-slate-500">Generated {formatDateTime(new Date().toISOString())}</p>
                  </>
                }
              />
            )}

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
              <h3 className="mb-1 border-b border-slate-300 pb-1 text-xs font-bold uppercase">Sales Breakdown</h3>
              <table className="w-full text-xs">
                <tbody>
                  <tr>
                    <td className="py-1">Serialized devices</td>
                    <td className="py-1 text-right font-semibold">{formatCurrency(report.serializedTotal, settings)}</td>
                  </tr>
                  <tr>
                    <td className="py-1">Accessories</td>
                    <td className="py-1 text-right font-semibold">{formatCurrency(report.accessoryTotal, settings)}</td>
                  </tr>
                  {report.tradeInCount > 0 && (
                    <tr>
                      <td className="py-1">
                        Trade-ins accepted ({report.tradeInCount} device{report.tradeInCount === 1 ? '' : 's'})
                      </td>
                      <td className="py-1 text-right font-semibold">{formatCurrency(report.tradeInValue, settings)}</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {report.repairPayments.length > 0 && (
              <div className="mt-4">
                <h3 className="mb-1 border-b border-slate-300 pb-1 text-xs font-bold uppercase">
                  Repairs &amp; Service Revenue
                </h3>
                <table className="w-full text-xs">
                  <tbody>
                    <tr>
                      <td className="py-1">
                        Repair tickets paid ({report.repairs.length} ticket{report.repairs.length === 1 ? '' : 's'})
                      </td>
                      <td className="py-1 text-right font-semibold">{formatCurrency(report.repairRevenue, settings)}</td>
                    </tr>
                    {report.repairDeposits > 0 && (
                      <tr>
                        <td className="py-1 pl-3 text-slate-500">Deposits collected</td>
                        <td className="py-1 text-right">{formatCurrency(report.repairDeposits, settings)}</td>
                      </tr>
                    )}
                    {report.repairFinals > 0 && (
                      <tr>
                        <td className="py-1 pl-3 text-slate-500">Final payments</td>
                        <td className="py-1 text-right">{formatCurrency(report.repairFinals, settings)}</td>
                      </tr>
                    )}
                    {report.repairPickedUp > 0 && (
                      <tr>
                        <td className="py-1 pl-3 text-slate-500">Picked up in period</td>
                        <td className="py-1 text-right">{report.repairPickedUp}</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            )}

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
                          {formatCurrency(report.byMethod.get(method) ?? 0, settings)}
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>

            <div className="mt-3 space-y-1 border-t border-slate-300 pt-2 text-sm">
              <div className="flex justify-between">
                <span>Gross sales</span>
                <span className="font-bold">{formatCurrency(report.gross, settings)}</span>
              </div>
              {canViewProfit && (
                <>
                  <div className="flex justify-between">
                    <span>Gross profit</span>
                    <span className="font-semibold">{formatCurrency(report.profit, settings)}</span>
                  </div>
                  <div className="flex justify-between text-xs text-slate-500">
                    <span>Margin</span>
                    <span>{report.margin.toFixed(1)}%</span>
                  </div>
                  <div className="flex justify-between text-xs text-slate-500">
                    <span>Cost of goods sold</span>
                    <span>-{formatCurrency(report.cogs, settings)}</span>
                  </div>
                  <div className="flex justify-between text-xs text-slate-500">
                    <span>Repair parts cost</span>
                    <span>-{formatCurrency(report.repairPartsCogs, settings)}</span>
                  </div>
                  <div className="flex justify-between text-xs text-slate-500">
                    <span>Total expenses</span>
                    <span>-{formatCurrency(report.expensesTotal, settings)}</span>
                  </div>
                  <div className="flex justify-between text-xs text-slate-500">
                    <span>Staff commissions</span>
                    <span>-{formatCurrency(report.commissions, settings)}</span>
                  </div>
                  <div className="flex justify-between font-bold text-emerald-700">
                    <span>True Net Profit</span>
                    <span>{formatCurrency(report.trueNetProfit, settings)}</span>
                  </div>
                </>
              )}
              <div className="flex justify-between text-red-700">
                <span>Refunds issued</span>
                <span className="font-semibold">-{formatCurrency(report.refunds, settings)}</span>
              </div>
              <div className="mt-1 flex justify-between border-t-2 border-slate-900 pt-1 text-base font-bold">
                <span>Net Total</span>
                <span>{formatCurrency(report.net, settings)}</span>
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
