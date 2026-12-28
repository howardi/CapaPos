import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { ArrowRight, Calculator, Landmark, Percent, Receipt, Wallet } from 'lucide-react';
import * as XLSX from 'xlsx';
import { db, listPartyBalances } from '../db/dexie';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { ResponsiveTable, type Column } from '../components/ResponsiveTable';
import { EmptyState } from '../components/EmptyState';
import { computeProfitLoss } from '../lib/profitLoss';
import {
  ACCOUNTING_PRESETS,
  DEFAULT_VAT_RATE_PCT,
  buildPeriod,
  cashFlowSheetRows,
  computeCashFlow,
  computeExpenseBreakdown,
  computeVatSummary,
  computeWorkingCapital,
  debtSheetRows,
  expenseSheetRows,
  presetRange,
  salesSheetRows,
  summarySheetRows,
  type AccountingPreset,
  type ExpenseRow,
  type MoneyInRow,
  type MoneyOutRow,
} from '../lib/accounting';
import { formatCurrency } from '../utils/currency';

type Tab = 'cashflow' | 'expenses' | 'vat' | 'balances';

const TABS: Array<{ id: Tab; label: string; icon: typeof Wallet }> = [
  { id: 'cashflow', label: 'Cash Flow', icon: Wallet },
  { id: 'expenses', label: 'Expenses', icon: Receipt },
  { id: 'vat', label: 'Tax / VAT', icon: Percent },
  { id: 'balances', label: 'Receivables', icon: Landmark },
];

function Figure({ label, value, hint, tone }: { label: string; value: string; hint?: string; tone?: string }) {
  return (
    <div className="card p-4">
      <div className="text-xs font-medium text-slate-400">{label}</div>
      <div className={`mt-1 text-lg font-semibold tabular-nums ${tone ?? 'text-slate-100'}`}>{value}</div>
      {hint && <div className="mt-0.5 text-[11px] text-slate-500">{hint}</div>}
    </div>
  );
}

export function AccountingPage() {
  const { settings } = useAuth();
  const { toast } = useToast();

  const [preset, setPreset] = useState<AccountingPreset>('thisMonth');
  const initial = presetRange('thisMonth');
  const [fromDate, setFromDate] = useState(initial.from);
  const [toDate, setToDate] = useState(initial.to);
  const [tab, setTab] = useState<Tab>('cashflow');
  const [vatRate, setVatRate] = useState(DEFAULT_VAT_RATE_PCT);

  const period = useMemo(() => buildPeriod(fromDate, toDate), [fromDate, toDate]);

  const sales = useLiveQuery(() => db.sales.toArray(), [], []);
  const repairs = useLiveQuery(() => db.repair_tickets.toArray(), [], []);
  const expenses = useLiveQuery(() => db.expenses.toArray(), [], []);
  const creditPayments = useLiveQuery(() => db.credit_payments.toArray(), [], []);
  const creditorPayments = useLiveQuery(() => db.creditor_payments.toArray(), [], []);
  const creditAccounts = useLiveQuery(() => db.credit_accounts.toArray(), [], []);
  const balances = useLiveQuery(() => listPartyBalances(), [], []);

  const pnl = useMemo(() => {
    if (!period || !sales || !repairs || !expenses) return null;
    return computeProfitLoss({ sales, repairs, expenses, commissionRules: settings.commission_rules ?? [] }, period);
  }, [period, sales, repairs, expenses, settings.commission_rules]);

  const cash = useMemo(() => {
    if (!period || !sales || !repairs || !expenses || !creditPayments || !creditorPayments) return null;
    return computeCashFlow({ sales, repairs, expenses, creditPayments, creditorPayments }, period);
  }, [period, sales, repairs, expenses, creditPayments, creditorPayments]);

  const expenseRows = useMemo(
    () => (period && expenses ? computeExpenseBreakdown(expenses, period) : []),
    [period, expenses],
  );

  const vat = useMemo(() => (pnl ? computeVatSummary(pnl.netSales, vatRate) : null), [pnl, vatRate]);

  const workingCapital = useMemo(
    () => (creditAccounts && balances ? computeWorkingCapital(creditAccounts, balances) : null),
    [creditAccounts, balances],
  );

  const totalExpenseAmount = expenseRows.reduce((sum, row) => sum + row.amount, 0);

  function applyPreset(next: Exclude<AccountingPreset, 'custom'>) {
    const range = presetRange(next);
    setPreset(next);
    setFromDate(range.from);
    setToDate(range.to);
  }

  function exportAccountantPack() {
    if (!period || !pnl || !cash || !workingCapital || !sales || !expenses || !creditAccounts || !balances) return;
    const workbook = XLSX.utils.book_new();
    const add = (rows: Array<Record<string, string | number>>, name: string, fallback: string) => {
      const sheet =
        rows.length > 0
          ? XLSX.utils.json_to_sheet(rows)
          : XLSX.utils.aoa_to_sheet([[`No ${fallback} in this period.`]]);
      XLSX.utils.book_append_sheet(workbook, sheet, name.slice(0, 31));
    };
    add(summarySheetRows({ period, report: pnl, cash, workingCapital }), 'Summary', 'transactions');
    add(salesSheetRows(sales, period, { includeCosts: true }), 'Sales', 'sales');
    add(expenseSheetRows(expenses, period), 'Expenses', 'expenses');
    add(cashFlowSheetRows(cash), 'Cash Flow', 'cash movements');
    add(debtSheetRows({ accounts: creditAccounts, balances }), 'Debtors & Creditors', 'open balances');
    XLSX.writeFile(workbook, `uchpos-accountant-pack-${fromDate}-to-${toDate}.xlsx`);
    toast('success', `Accountant pack exported — ${sales.length} receipts and ${expenses.length} expense entries`);
  }

  const moneyInColumns: Column<MoneyInRow>[] = [
    { key: 'method', header: 'Payment method', render: (row) => <span className="text-slate-200">{row.method}</span> },
    {
      key: 'sales',
      header: 'Sales',
      align: 'right',
      render: (row) => formatCurrency(row.sales, settings),
    },
    { key: 'repairs', header: 'Repairs', align: 'right', render: (row) => formatCurrency(row.repairs, settings) },
    {
      key: 'repayments',
      header: 'Credit repayments',
      align: 'right',
      render: (row) => formatCurrency(row.repayments, settings),
    },
    {
      key: 'total',
      header: 'Total in',
      align: 'right',
      nowrap: true,
      render: (row) => <span className="font-semibold text-emerald-300">{formatCurrency(row.total, settings)}</span>,
    },
  ];

  const moneyOutColumns: Column<MoneyOutRow>[] = [
    { key: 'label', header: 'Reason', render: (row) => <span className="text-slate-200">{row.label}</span> },
    {
      key: 'amount',
      header: 'Total out',
      align: 'right',
      nowrap: true,
      render: (row) => <span className="font-semibold text-red-300">{formatCurrency(row.amount, settings)}</span>,
    },
  ];

  const expenseColumns: Column<ExpenseRow>[] = [
    {
      key: 'category',
      header: 'Category',
      render: (row) => (
        <div className="min-w-0">
          <div className="truncate text-slate-200">{row.category}</div>
          <div className="mt-1 h-1 w-full max-w-[8rem] overflow-hidden rounded-full bg-navy-700">
            <div
              className="h-full rounded-full bg-emerald-500"
              style={{ width: `${totalExpenseAmount > 0 ? (row.amount / totalExpenseAmount) * 100 : 0}%` }}
            />
          </div>
        </div>
      ),
    },
    { key: 'entries', header: 'Entries', align: 'right', render: (row) => row.entries },
    {
      key: 'amount',
      header: 'Amount',
      align: 'right',
      nowrap: true,
      render: (row) => <span className="font-semibold text-slate-100">{formatCurrency(row.amount, settings)}</span>,
    },
    {
      key: 'share',
      header: '% of total',
      align: 'right',
      nowrap: true,
      render: (row) => <span className="text-slate-400">{row.sharePct.toFixed(1)}%</span>,
    },
  ];

  return (
    <div className="space-y-5">
      <div className="card space-y-3 p-4">
        <div className="flex flex-wrap items-center gap-2">
          {ACCOUNTING_PRESETS.map((entry) => (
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
          <span className="text-[11px] text-slate-500">or pick your own window</span>
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label className="label" htmlFor="accounting-from">
              From
            </label>
            <input
              id="accounting-from"
              type="date"
              className="input w-40"
              value={fromDate}
              onChange={(event) => {
                setPreset('custom');
                setFromDate(event.target.value);
              }}
            />
          </div>
          <div>
            <label className="label" htmlFor="accounting-to">
              To
            </label>
            <input
              id="accounting-to"
              type="date"
              className="input w-40"
              value={toDate}
              onChange={(event) => {
                setPreset('custom');
                setToDate(event.target.value);
              }}
            />
          </div>
          <div className="hidden flex-1 sm:block" />
          <button className="btn-primary" onClick={exportAccountantPack} disabled={!period || !pnl || !cash}>
            <Calculator className="h-4 w-4" /> Export Accountant Pack (.xlsx)
          </button>
        </div>
      </div>

      {!period ? (
        <EmptyState
          icon={Wallet}
          title="Check the date range"
          description="The start date must be on or before the end date."
        />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Figure
              label="Money In"
              value={formatCurrency(cash?.totalIn ?? 0, settings)}
              hint={`${fromDate} to ${toDate}`}
              tone="text-emerald-300"
            />
            <Figure
              label="Money Out"
              value={formatCurrency(cash?.totalOut ?? 0, settings)}
              hint="Expenses, supplier payments, refunds"
              tone="text-red-300"
            />
            <Figure
              label="Net Cash Movement"
              value={formatCurrency(cash?.netMovement ?? 0, settings)}
              hint="Cash basis — what actually moved"
              tone={(cash?.netMovement ?? 0) < 0 ? 'text-red-300' : 'text-slate-100'}
            />
            <Figure
              label="Net Profit"
              value={formatCurrency(pnl?.netProfit ?? 0, settings)}
              hint="Accrual basis — matches Profit & Loss"
            />
          </div>

          <div className="no-scrollbar flex flex-nowrap gap-1 overflow-x-auto rounded-lg bg-navy-800 p-1 sm:w-[34rem]">
            {TABS.map((entry) => {
              const Icon = entry.icon;
              return (
                <button
                  key={entry.id}
                  onClick={() => setTab(entry.id)}
                  className={`flex min-w-0 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-2 py-2 text-xs font-medium transition-colors sm:gap-2 sm:px-3 sm:text-sm ${
                    tab === entry.id ? 'bg-navy-700 text-emerald-300' : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  {entry.label}
                </button>
              );
            })}
          </div>

          {tab === 'cashflow' && cash && (
            <div className="grid gap-5 lg:grid-cols-2">
              <section className="space-y-3">
                <h2 className="text-sm font-semibold text-slate-200">Money in by payment method</h2>
                <ResponsiveTable
                  data={cash.moneyIn}
                  columns={moneyInColumns}
                  rowKey={(row) => row.method}
                  minWidth="540px"
                  emptyState={
                    <p className="card px-4 py-6 text-center text-xs text-slate-500">
                      No money came in during this window.
                    </p>
                  }
                  mobileCard={(row) => (
                    <div className="space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-medium text-slate-200">{row.method}</span>
                        <span className="text-sm font-semibold text-emerald-300">
                          {formatCurrency(row.total, settings)}
                        </span>
                      </div>
                      <div className="flex flex-wrap gap-x-3 text-[11px] text-slate-500">
                        <span>Sales {formatCurrency(row.sales, settings)}</span>
                        <span>Repairs {formatCurrency(row.repairs, settings)}</span>
                        <span>Repayments {formatCurrency(row.repayments, settings)}</span>
                      </div>
                    </div>
                  )}
                />
              </section>

              <section className="space-y-3">
                <h2 className="text-sm font-semibold text-slate-200">Money out</h2>
                <ResponsiveTable
                  data={cash.moneyOut}
                  columns={moneyOutColumns}
                  rowKey={(row) => row.label}
                  minWidth="360px"
                  emptyState={
                    <p className="card px-4 py-6 text-center text-xs text-slate-500">Nothing was paid out.</p>
                  }
                  mobileCard={(row) => (
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm text-slate-200">{row.label}</span>
                      <span className="text-sm font-semibold text-red-300">
                        {formatCurrency(row.amount, settings)}
                      </span>
                    </div>
                  )}
                />
                <div className="card flex items-center justify-between gap-3 px-4 py-3">
                  <span className="text-xs font-medium text-slate-400">Net cash movement</span>
                  <span
                    className={`text-sm font-semibold tabular-nums ${
                      cash.netMovement < 0 ? 'text-red-300' : 'text-emerald-300'
                    }`}
                  >
                    {formatCurrency(cash.netMovement, settings)}
                  </span>
                </div>
                {cash.financedOnCredit > 0 && (
                  <p className="text-[11px] text-slate-500">
                    {formatCurrency(cash.financedOnCredit, settings)} of sales billed in this window went out on
                    credit, so it is not in Money In yet — it arrives as instalment repayments.
                  </p>
                )}
              </section>
            </div>
          )}

          {tab === 'expenses' && (
            <section className="space-y-3">
              <div className="flex flex-wrap items-end justify-between gap-2">
                <h2 className="text-sm font-semibold text-slate-200">Where the money went</h2>
                <Link to="/expenses" className="inline-flex items-center gap-1 text-xs text-emerald-400 hover:text-emerald-300">
                  Manage expenses <ArrowRight className="h-3.5 w-3.5" />
                </Link>
              </div>
              <ResponsiveTable
                data={expenseRows}
                columns={expenseColumns}
                rowKey={(row) => row.category}
                minWidth="620px"
                emptyState={
                  <p className="card px-4 py-6 text-center text-xs text-slate-500">
                    No expenses logged between {fromDate} and {toDate}.
                  </p>
                }
                mobileCard={(row) => (
                  <div className="space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-medium text-slate-200">{row.category}</span>
                      <span className="text-sm font-semibold text-slate-100">
                        {formatCurrency(row.amount, settings)}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-500">
                      {row.entries} entr{row.entries === 1 ? 'y' : 'ies'} · {row.sharePct.toFixed(1)}% of total
                    </div>
                  </div>
                )}
              />
            </section>
          )}

          {tab === 'vat' && vat && (
            <section className="grid gap-5 lg:grid-cols-[16rem,1fr]">
              <div className="card space-y-3 p-4">
                <label className="label" htmlFor="accounting-vat-rate">
                  VAT rate (%)
                </label>
                <input
                  id="accounting-vat-rate"
                  type="number"
                  min={0}
                  max={40}
                  step={0.1}
                  className="input"
                  value={Number.isFinite(vatRate) ? vatRate : ''}
                  onChange={(event) => setVatRate(Number(event.target.value))}
                />
                <p className="text-[11px] text-slate-500">
                  Display estimate only — the rate is not saved to your store and receipts may or may not have
                  charged VAT.
                </p>
              </div>
              <div className="grid gap-3 sm:grid-cols-3">
                <Figure label="Taxable Sales (VAT inclusive)" value={formatCurrency(vat.taxableSales, settings)} />
                <Figure
                  label={`Estimated Output VAT @ ${vat.ratePct}%`}
                  value={formatCurrency(vat.outputVat, settings)}
                  hint="Extracted from the collected total"
                  tone="text-amber-300"
                />
                <Figure label="Net Sales Excl. VAT" value={formatCurrency(vat.netExclVat, settings)} />
              </div>
            </section>
          )}

          {tab === 'balances' && workingCapital && (
            <section className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-3">
                <Figure
                  label="Customer Receivables (Debtors)"
                  value={formatCurrency(workingCapital.debtors, settings)}
                  hint={`${workingCapital.debtorAccounts} account${workingCapital.debtorAccounts === 1 ? '' : 's'} outstanding`}
                  tone="text-emerald-300"
                />
                <Figure
                  label="Supplier Payables (Creditors)"
                  value={formatCurrency(workingCapital.creditors, settings)}
                  hint={`${workingCapital.creditorBills} bill${workingCapital.creditorBills === 1 ? '' : 's'} due`}
                  tone="text-red-300"
                />
                <Figure
                  label="Net Working Position"
                  value={formatCurrency(workingCapital.netPosition, settings)}
                  hint={
                    workingCapital.vendorReceivables > 0
                      ? `Includes ${formatCurrency(workingCapital.vendorReceivables, settings)} owed to you by vendors`
                      : 'Debtors less creditors'
                  }
                />
              </div>
              <Link to="/credit" className="btn-secondary w-fit">
                Open Credit &amp; Installments <ArrowRight className="h-4 w-4" />
              </Link>
            </section>
          )}
        </>
      )}
    </div>
  );
}
