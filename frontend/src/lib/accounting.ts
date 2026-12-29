import { lineTotals, round2, sharePct, sumMoney } from './money';
import { expensePaymentLabel } from './types';
import type { CreditAccount, CreditPayment, CreditorPayment, Expense, RepairTicket, Sale } from './types';
import { endOfDayIso, localDateKey, startOfDayIso } from './utils';
import { returnMaths } from './profitLoss';
import type { ProfitLossPeriod, ProfitLossReport } from './profitLoss';

/**
 * Pure roll-ups for the Accounting hub. Nothing here touches Dexie or the network: the page loads
 * the tables and hands arrays in, so every figure stays reproducible offline and testable.
 */

export type AccountingPeriod = ProfitLossPeriod;

export type AccountingPreset = 'today' | 'last7' | 'thisMonth' | 'lastMonth' | 'custom';

export const ACCOUNTING_PRESETS: Array<{ id: Exclude<AccountingPreset, 'custom'>; label: string }> = [
  { id: 'today', label: 'Today' },
  { id: 'last7', label: 'Last 7 Days' },
  { id: 'thisMonth', label: 'This Month' },
  { id: 'lastMonth', label: 'Last Month' },
];

/** Tender buckets the POS actually offers; anything unexpected still surfaces, after these. */
export const MONEY_IN_METHODS = ['Cash', 'Bank Transfer', 'POS Card', 'Trade-In Credit'];

/** Same vocabulary on the way out, minus trade-in credit, plus the bucket pre-existing records fall into. */
export const MONEY_OUT_METHODS = ['Cash', 'Bank Transfer', 'POS Card', 'Other', 'Unspecified'];

function dayOffset(days: number): string {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return localDateKey(date);
}

export function presetRange(preset: Exclude<AccountingPreset, 'custom'>): { from: string; to: string } {
  const now = new Date();
  switch (preset) {
    case 'today':
      return { from: localDateKey(now), to: localDateKey(now) };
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

export function buildPeriod(fromDate: string, toDate: string): AccountingPeriod | null {
  const from = new Date(`${fromDate}T12:00:00`);
  const to = new Date(`${toDate}T12:00:00`);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from > to) return null;
  return { fromIso: startOfDayIso(from), toIso: endOfDayIso(to), fromDate, toDate };
}

function inIso(value: string | undefined, period: AccountingPeriod): boolean {
  return Boolean(value) && value! >= period.fromIso && value! <= period.toIso;
}

function inDate(value: string | undefined, period: AccountingPeriod): boolean {
  return Boolean(value) && value! >= period.fromDate && value! <= period.toDate;
}

function saleCogs(sale: Sale): number {
  return sumMoney(sale.items.map((item) => lineTotals(item.cost_price, item.qty).lineTotal));
}

/* --------------------------------- cash flow -------------------------------- */

export interface MoneyInRow {
  method: string;
  sales: number;
  repairs: number;
  repayments: number;
  total: number;
}

export interface MoneyOutRow {
  label: string;
  amount: number;
}

export interface CashFlowReport {
  moneyIn: MoneyInRow[];
  moneyOut: MoneyOutRow[];
  totalIn: number;
  totalOut: number;
  netMovement: number;
  /** Cash handed back for returns taken in the period — also the figure the P&L deducts as returns. */
  refunds: number;
  /** Payments the shop still expects from credit sales billed in the period. */
  financedOnCredit: number;
}

export interface CashFlowInput {
  sales: Sale[];
  repairs: RepairTicket[];
  expenses: Expense[];
  creditPayments: CreditPayment[];
  creditorPayments: CreditorPayment[];
}

export function computeCashFlow(input: CashFlowInput, period: AccountingPeriod): CashFlowReport {
  const buckets = new Map<string, MoneyInRow>();
  const bucketFor = (method: string): MoneyInRow => {
    const key = method?.trim() || 'Other';
    let row = buckets.get(key);
    if (!row) {
      row = { method: key, sales: 0, repairs: 0, repayments: 0, total: 0 };
      buckets.set(key, row);
    }
    return row;
  };

  let refunds = 0;
  let financedOnCredit = 0;

  for (const sale of input.sales) {
    if (inIso(sale.created_at, period)) {
      for (const payment of sale.payments ?? []) bucketFor(payment.method).sales += payment.amount || 0;
      if (sale.credit_account_id) {
        const collected = (sale.payments ?? []).reduce((sum, p) => sum + (p.amount || 0), 0);
        financedOnCredit += (sale.total || 0) - collected;
      }
    }
    if (sale.status === 'returned' && inIso(sale.returned_at, period)) refunds += returnMaths(sale).refund;
  }

  for (const ticket of input.repairs) {
    if (ticket.status === 'cancelled') continue;
    for (const payment of ticket.payments ?? []) {
      if (inIso(payment.created_at, period)) bucketFor(payment.method).repairs += payment.amount || 0;
    }
  }

  for (const repayment of input.creditPayments) {
    if (inIso(repayment.created_at, period)) bucketFor(repayment.method).repayments += repayment.amount || 0;
  }

  const moneyIn = Array.from(buckets.values())
    .map((row) => ({ ...row, sales: round2(row.sales), repairs: round2(row.repairs), repayments: round2(row.repayments) }))
    .map((row) => ({ ...row, total: round2(row.sales + row.repairs + row.repayments) }))
    .filter((row) => row.total !== 0)
    .sort((a, b) => {
      const rankA = MONEY_IN_METHODS.indexOf(a.method);
      const rankB = MONEY_IN_METHODS.indexOf(b.method);
      if (rankA !== -1 || rankB !== -1) {
        if (rankA === -1) return 1;
        if (rankB === -1) return -1;
        return rankA - rankB;
      }
      return b.total - a.total;
    });

  // Money out is a tender ledger too: rent paid in cash and a transfer to a vendor's bank are not the
  // same movement, and a record made before the field existed must read as Unspecified rather than
  // quietly join the cash drawer it was never proven to leave.
  const expenseBuckets = new Map<string, number>();
  for (const expense of input.expenses) {
    if (expense.deleted) continue;
    if (!inDate(expense.date, period)) continue;
    const method = expensePaymentLabel(expense.payment_method);
    expenseBuckets.set(method, (expenseBuckets.get(method) ?? 0) + (expense.amount || 0));
  }

  const expenseOut = Array.from(expenseBuckets, ([method, amount]) => ({ method, amount: round2(amount) }))
    .sort((a, b) => MONEY_OUT_METHODS.indexOf(a.method) - MONEY_OUT_METHODS.indexOf(b.method))
    .map((row) => ({ label: `Operating expenses · ${row.method}`, amount: row.amount }));

  let supplierPayments = 0;
  for (const payment of input.creditorPayments) {
    if (inDate(payment.paid_on, period)) supplierPayments += payment.amount || 0;
  }

  const moneyOut: MoneyOutRow[] = [
    ...expenseOut,
    { label: 'Supplier & creditor payments', amount: round2(supplierPayments) },
    { label: 'Customer refunds', amount: round2(refunds) },
  ].filter((row) => row.amount !== 0);

  const totalIn = sumMoney(moneyIn.map((row) => row.total));
  const totalOut = sumMoney(moneyOut.map((row) => row.amount));

  return {
    moneyIn,
    moneyOut,
    totalIn,
    totalOut,
    netMovement: round2(totalIn - totalOut),
    refunds: round2(refunds),
    financedOnCredit: round2(financedOnCredit),
  };
}

/* ----------------------------- expense breakdown ---------------------------- */

export interface ExpenseRow {
  category: string;
  entries: number;
  amount: number;
  sharePct: number;
}

export function computeExpenseBreakdown(expenses: Expense[], period: AccountingPeriod): ExpenseRow[] {
  const byCategory = new Map<string, { entries: number; amount: number }>();
  for (const expense of expenses) {
    if (expense.deleted) continue;
    if (!inDate(expense.date, period)) continue;
    const category = expense.category || 'Uncategorised';
    const current = byCategory.get(category) ?? { entries: 0, amount: 0 };
    byCategory.set(category, { entries: current.entries + 1, amount: current.amount + (expense.amount || 0) });
  }
  const total = sumMoney(Array.from(byCategory.values()).map((row) => row.amount));
  return Array.from(byCategory, ([category, row]) => ({
    category,
    entries: row.entries,
    amount: round2(row.amount),
    sharePct: sharePct(row.amount, total),
  })).sort((a, b) => b.amount - a.amount || a.category.localeCompare(b.category));
}

/* ---------------------------------- VAT ----------------------------------- */

export interface VatReport {
  ratePct: number;
  taxableSales: number;
  outputVat: number;
  netExclVat: number;
}

/**
 * Prices at a Nigerian retail counter are quoted VAT-inclusive, so the tax is extracted from the
 * collected total rather than added on top. Display-only estimate — receipts may not all carry VAT.
 */
export function computeVatSummary(taxableSales: number, ratePct: number): VatReport {
  const net = taxableSales / (1 + ratePct / 100);
  return {
    ratePct,
    taxableSales: round2(taxableSales),
    outputVat: round2(taxableSales - net),
    netExclVat: round2(net),
  };
}

export const DEFAULT_VAT_RATE_PCT = 7.5;

/* -------------------------- receivables & payables ------------------------ */

export interface PartyBalanceLike {
  direction: 'payable' | 'receivable';
  amount: number;
}

export interface WorkingCapitalReport {
  /** Customers who still owe on instalment plans. */
  debtors: number;
  /** What the shop owes suppliers and creditors. */
  creditors: number;
  /** Goods the shop collected on credit from vendors — a receivable on the supplier side. */
  vendorReceivables: number;
  netPosition: number;
  debtorAccounts: number;
  creditorBills: number;
}

export function computeWorkingCapital(
  accounts: Array<Pick<CreditAccount, 'remaining_balance' | 'payment_status'>>,
  balances: PartyBalanceLike[],
): WorkingCapitalReport {
  const open = accounts.filter((account) => account.payment_status !== 'returned');
  const debtors = round2(open.reduce((sum, account) => sum + Math.max(account.remaining_balance, 0), 0));
  const payableRows = balances.filter((row) => row.direction === 'payable');
  const receivableRows = balances.filter((row) => row.direction === 'receivable');
  const creditors = round2(payableRows.reduce((sum, row) => sum + row.amount, 0));
  const vendorReceivables = round2(receivableRows.reduce((sum, row) => sum + row.amount, 0));
  return {
    debtors,
    creditors,
    vendorReceivables,
    netPosition: round2(debtors + vendorReceivables - creditors),
    debtorAccounts: open.filter((account) => account.remaining_balance > 0).length,
    creditorBills: payableRows.length,
  };
}

/* ----------------------------- workbook rows ------------------------------ */

export type SheetRow = Record<string, string | number>;

export interface SalesSheetOptions {
  includeCosts: boolean;
}

export function salesSheetRows(sales: Sale[], period: AccountingPeriod, options: SalesSheetOptions): SheetRow[] {
  return sales
    .filter((sale) => inIso(sale.created_at, period))
    .sort((a, b) => a.created_at.localeCompare(b.created_at))
    .map((sale) => {
      const stamp = new Date(sale.created_at);
      const known = !Number.isNaN(stamp.getTime());
      const base: SheetRow = {
        Date: known ? localDateKey(stamp) : '',
        Time: known ? stamp.toTimeString().slice(0, 5) : '',
        Receipt: sale.receipt_no,
        Customer: sale.customer_name ?? 'Walk-in',
        Items: sale.items.reduce((sum, item) => sum + (item.qty || 0), 0),
        'Total Billed': round2(sale.total),
        Status: sale.status === 'returned' ? 'Returned' : 'Completed',
      };
      if (!options.includeCosts) return base;
      const cogs = round2(saleCogs(sale));
      return { ...base, COGS: cogs, 'Gross Profit': round2(sale.total - cogs) };
    });
}

export function expenseSheetRows(expenses: Expense[], period: AccountingPeriod): SheetRow[] {
  return expenses
    .filter((expense) => !expense.deleted && inDate(expense.date, period))
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((expense) => ({
      Date: expense.date.slice(0, 10),
      Category: expense.category || 'Uncategorised',
      'Payment method': expensePaymentLabel(expense.payment_method),
      Note: expense.note ?? '',
      'Recorded by': expense.created_by_name ?? '',
      Amount: round2(expense.amount),
    }));
}

export function cashFlowSheetRows(report: CashFlowReport): SheetRow[] {
  const rows: SheetRow[] = report.moneyIn.map((row) => ({
    Direction: 'Money In',
    'Method / Reason': row.method,
    Sales: row.sales,
    Repairs: row.repairs,
    'Credit Repayments': row.repayments,
    Amount: row.total,
  }));
  for (const row of report.moneyOut) {
    rows.push({
      Direction: 'Money Out',
      'Method / Reason': row.label,
      Sales: '',
      Repairs: '',
      'Credit Repayments': '',
      Amount: row.amount,
    });
  }
  rows.push({
    Direction: 'Net',
    'Method / Reason': 'Net cash movement',
    Sales: '',
    Repairs: '',
    'Credit Repayments': '',
    Amount: report.netMovement,
  });
  return rows;
}

export interface DebtSheetInput {
  accounts: CreditAccount[];
  balances: Array<{
    direction: 'payable' | 'receivable';
    party_name: string;
    reference: string;
    amount: number;
    due_date?: string;
  }>;
}

export function debtSheetRows(input: DebtSheetInput): SheetRow[] {
  const rows: SheetRow[] = input.accounts
    .filter((account) => account.payment_status !== 'returned' && account.remaining_balance > 0)
    .sort((a, b) => b.remaining_balance - a.remaining_balance)
    .map((account) => ({
      Side: 'Debtor (customer)',
      Party: account.customer_name || 'Unnamed customer',
      Reference: account.customer_phone || account.id.slice(0, 8),
      'Outstanding': round2(account.remaining_balance),
      'Due date': account.due_date ?? '',
    }));
  for (const balance of input.balances) {
    rows.push({
      Side: balance.direction === 'payable' ? 'Creditor (we owe)' : 'Supplier receivable',
      Party: balance.party_name,
      Reference: balance.reference,
      Outstanding: round2(balance.amount),
      'Due date': balance.due_date ?? '',
    });
  }
  return rows;
}

export interface SummarySheetInput {
  period: AccountingPeriod;
  report: ProfitLossReport;
  cash: CashFlowReport;
  workingCapital: WorkingCapitalReport;
}

export function summarySheetRows(input: SummarySheetInput): SheetRow[] {
  return [
    { Metric: 'Period from', Value: input.period.fromDate },
    { Metric: 'Period to', Value: input.period.toDate },
    { Metric: 'Gross sales billed', Value: input.report.grossSales },
    { Metric: 'Returns & refunds', Value: -input.report.returns },
    { Metric: 'Net sales', Value: input.report.netSales },
    { Metric: 'Cost of goods sold', Value: -input.report.cogs },
    { Metric: 'Gross profit', Value: input.report.grossProfit },
    { Metric: 'Repair revenue', Value: input.report.repairRevenue },
    { Metric: 'Repair parts cost', Value: -input.report.repairPartsCost },
    { Metric: 'Operating expenses', Value: -input.report.expenses },
    { Metric: 'Staff commissions', Value: -input.report.commissions },
    { Metric: 'Net profit', Value: input.report.netProfit },
    { Metric: 'Cash received in period', Value: input.cash.totalIn },
    { Metric: 'Cash paid out in period', Value: -input.cash.totalOut },
    { Metric: 'Net cash movement', Value: input.cash.netMovement },
    { Metric: 'Billed on credit (still to collect)', Value: input.cash.financedOnCredit },
    { Metric: 'Customer receivables (debtors)', Value: input.workingCapital.debtors },
    { Metric: 'Supplier payables (creditors)', Value: input.workingCapital.creditors },
    { Metric: 'Net working position', Value: input.workingCapital.netPosition },
  ];
}
