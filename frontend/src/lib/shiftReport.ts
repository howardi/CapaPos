import type {
  CashDrawerShift,
  CreditPayment,
  Expense,
  ExpensePaymentMethod,
  PaymentMethod,
  RepairTicket,
  Sale,
  ShiftTally,
} from './types';
import { round2 } from './money';
import { returnMaths } from './profitLoss';

export const TENDERS: readonly PaymentMethod[] = ['Cash', 'Bank Transfer', 'POS Card', 'Trade-In Credit'];

/** Every money movement a drawer has to answer for, tagged with the tender it actually moved in. */
export interface MoneyEvent {
  at: string;
  staff_id: string;
  amount: number;
  label: string;
  tender: PaymentMethod | 'Other';
  kind: 'sale' | 'refund' | 'repair' | 'credit' | 'expense';
  /**
   * The drawer a receipt was rung up on. Only takings carry it: a refund leaves whichever till is
   * open when the customer walks back in, which need not be the one that took the money.
   */
  shift_id?: string;
}

export interface ShiftRows {
  sales: Sale[];
  repairs: RepairTicket[];
  creditPayments: CreditPayment[];
  expenses: Expense[];
}

/** Credit repayments store a free-text method, so anything the drawer cannot name is not a tender. */
function asTender(method: string | undefined): PaymentMethod | 'Other' {
  return (TENDERS as readonly string[]).includes(method ?? '') ? (method as PaymentMethod) : 'Other';
}

function expenseTender(method: ExpensePaymentMethod | undefined): PaymentMethod | 'Other' {
  if (method === 'cash') return 'Cash';
  if (method === 'bank_transfer') return 'Bank Transfer';
  if (method === 'pos_card') return 'POS Card';
  return 'Other';
}

/**
 * Every cash movement that lands in (or leaves) a staff member's drawer, across the whole table set.
 *
 * Nothing is windowed here: a drawer answers for its own span, which `belongsTo` applies, and the
 * day count is never the reason a takings line is dropped. One builder means the on-screen expected
 * figure and the printed Z-report can never disagree about what counted.
 */
export function moneyEventsOf(rows: ShiftRows): MoneyEvent[] {
  const events: MoneyEvent[] = [];
  for (const sale of rows.sales) {
    const cashIn = sale.payments
      .filter((payment) => payment.method === 'Cash')
      .reduce((sum, payment) => sum + payment.amount, 0);
    for (const payment of sale.payments) {
      if (payment.amount <= 0) continue;
      events.push({
        at: sale.created_at,
        staff_id: sale.sold_by,
        amount: payment.amount,
        label: `Sale ${sale.receipt_no}`,
        tender: payment.method,
        kind: 'sale',
        shift_id: sale.shift_id,
      });
    }
    // One refund per receipt, from the same proration the P&L deducts — the stored per-line
    // `refund_amount` repeats the whole-sale figure on every line and would over-count.
    const refund = (sale.returned_items ?? []).length > 0 ? returnMaths(sale).refund : 0;
    if (refund > 0 && cashIn > 0) {
      events.push({
        at: sale.returned_at ?? sale.updated_at,
        staff_id: sale.returned_by ?? sale.sold_by,
        amount: -refund,
        label: `Refund ${sale.receipt_no}`,
        tender: 'Cash',
        kind: 'refund',
      });
    }
  }
  for (const ticket of rows.repairs) {
    for (const payment of ticket.payments ?? []) {
      events.push({
        at: payment.created_at,
        staff_id: payment.recorded_by,
        amount: payment.amount,
        label: `Repair ${ticket.ticket_number}`,
        tender: payment.method,
        kind: 'repair',
      });
    }
  }
  for (const payment of rows.creditPayments) {
    events.push({
      at: payment.created_at,
      staff_id: payment.received_by,
      amount: payment.amount,
      label: 'Credit repayment',
      tender: asTender(payment.method),
      kind: 'credit',
    });
  }
  for (const expense of rows.expenses) {
    if (expense.deleted || !expense.created_by) continue;
    events.push({
      at: expense.created_at,
      staff_id: expense.created_by,
      amount: -expense.amount,
      label: `Expense · ${expense.category}`,
      tender: expenseTender(expense.payment_method),
      kind: 'expense',
    });
  }
  return events.sort((a, b) => (a.at < b.at ? 1 : -1));
}

/**
 * Whether a movement belongs to this drawer. A receipt stamped with a `shift_id` answers to that
 * shift alone; rows written before the stamp existed fall back to the staff-and-window rule the
 * drawer has always used, so an old shift still reconciles.
 */
function belongsTo(shift: CashDrawerShift, staffId: string, at: string, shiftId?: string): boolean {
  if (shiftId) return shiftId === shift.id;
  return staffId === shift.staff_id && at >= shift.opened_at && (!shift.closed_at || at <= shift.closed_at);
}

export function eventsForShift(shift: CashDrawerShift, events: MoneyEvent[]): MoneyEvent[] {
  return events.filter((event) => belongsTo(shift, event.staff_id, event.at, event.shift_id));
}

/** Float plus everything that moved through the drawer in notes and coins. */
export function expectedCashFor(shift: CashDrawerShift, events: MoneyEvent[]): number {
  const net = eventsForShift(shift, events)
    .filter((event) => event.tender === 'Cash')
    .reduce((sum, event) => sum + event.amount, 0);
  return round2(shift.opening_float + net);
}

export function shiftTally(shift: CashDrawerShift, rows: ShiftRows): ShiftTally {
  const events = moneyEventsOf(rows);
  const own = eventsForShift(shift, events);
  const tender = { Cash: 0, 'Bank Transfer': 0, 'POS Card': 0, 'Trade-In Credit': 0 } as Record<
    PaymentMethod,
    number
  >;
  let cashIn = 0;
  let cashOut = 0;
  let creditCollected = 0;
  let expensesPaid = 0;
  let refunds = 0;
  let repairRevenue = 0;
  const repairTickets = new Set<string>();
  for (const event of own) {
    if (event.amount >= 0) {
      if (event.tender === 'Cash') cashIn += event.amount;
      if (event.kind === 'credit') creditCollected += event.amount;
      if (event.kind === 'repair') {
        repairRevenue += event.amount;
        repairTickets.add(event.label);
      }
      if (event.tender !== 'Other') tender[event.tender] += event.amount;
    } else {
      const magnitude = Math.abs(event.amount);
      if (event.tender === 'Cash') cashOut += magnitude;
      if (event.kind === 'refund') refunds += magnitude;
      if (event.kind === 'expense') expensesPaid += magnitude;
    }
  }

  const sales = rows.sales.filter((sale) =>
    belongsTo(shift, sale.sold_by, sale.created_at, sale.shift_id),
  );
  const kept = sales.filter((sale) => !sale.voided);

  return {
    sales_count: sales.length,
    items_sold: kept.reduce((sum, sale) => sum + sale.items.reduce((n, item) => n + item.qty, 0), 0),
    gross_sales: round2(kept.reduce((sum, sale) => sum + sale.total, 0)),
    discounts: round2(kept.reduce((sum, sale) => sum + (sale.discount_amount ?? 0), 0)),
    refunds: round2(refunds),
    repair_count: repairTickets.size,
    repair_revenue: round2(repairRevenue),
    credit_collected: round2(creditCollected),
    expenses_paid: round2(expensesPaid),
    cash_in: round2(cashIn),
    cash_out: round2(cashOut),
    opening_float: round2(shift.opening_float),
    expected_cash: expectedCashFor(shift, events),
    tender: Object.fromEntries(
      Object.entries(tender).map(([method, amount]) => [method, round2(amount)]),
    ) as Record<PaymentMethod, number>,
  };
}

/**
 * The figures a Z-report prints. A closed drawer carries the tally it was shut with, so reprinting a
 * month later cannot drift when someone edits a receipt afterwards; only a drawer that predates the
 * snapshot gets recomputed from live rows.
 */
export function zReportTally(shift: CashDrawerShift, rows: ShiftRows): ShiftTally {
  return shift.tally ?? shiftTally(shift, rows);
}

export function varianceOf(countedCash: number, expectedCash: number): number {
  return round2(countedCash - expectedCash);
}

/**
 * Whether a drawer needs a manager's PIN before it can close. No threshold set means the shop is
 * content with a typed note for any difference, which is how it behaved before this rule existed.
 */
export function needsManagerApproval(variance: number, threshold: number | null | undefined): boolean {
  if (variance === 0) return false;
  if (threshold === null || threshold === undefined || !(threshold > 0)) return false;
  return Math.abs(variance) >= threshold;
}
