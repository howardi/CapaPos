import { lineTotals, money, round2, sharePct, sumMoney } from './money';
import type { CommissionRule, Expense, RepairTicket, Sale } from './types';

/** Half-open bounds expressed once as timestamps (for `created_at`) and once as date keys (for `date`). */
export interface ProfitLossPeriod {
  fromIso: string;
  toIso: string;
  fromDate: string;
  toDate: string;
}

export interface CommissionAccrual {
  staffId: string;
  staffName: string;
  salesBase: number;
  repairBase: number;
  saleRatePct: number;
  repairRatePct: number;
  amount: number;
}

export interface ProfitLossReport {
  /** Billed value of every sale taken in the period (`sale.total`, discounts and dispatch already inside it). */
  grossSales: number;
  dispatchFees: number;
  /** Refunds due in the period, recomputed from the returned lines rather than the stored per-line figure. */
  returns: number;
  netSales: number;
  cogs: number;
  returnedCostRelief: number;
  grossProfit: number;
  grossMarginPct: number;
  repairRevenue: number;
  repairPartsCost: number;
  repairProfit: number;
  expenses: number;
  expenseBreakdown: Array<{ category: string; amount: number }>;
  commissions: number;
  commissionRows: CommissionAccrual[];
  totalRevenue: number;
  netProfit: number;
  netMarginPct: number;
  saleCount: number;
  returnCount: number;
  repairTicketCount: number;
  expenseCount: number;
}

function inIsoRange(value: string | undefined, period: ProfitLossPeriod): boolean {
  return Boolean(value) && value! >= period.fromIso && value! <= period.toIso;
}

function inDateRange(dateKey: string | undefined, period: ProfitLossPeriod): boolean {
  return Boolean(dateKey) && dateKey! >= period.fromDate && dateKey! <= period.toDate;
}

/** One line of money, rounded the way the receipt prints it so P&L and Itemized Sales agree to the cent. */
function lineGross(unitPrice: number, qty: number): number {
  return lineTotals(unitPrice, qty).lineTotal;
}

export interface ReturnMaths {
  /** Gross billed value of the returned lines, before the prorated discount is taken out. */
  gross: number;
  discountShare: number;
  refund: number;
  restockedCost: number;
}

export interface ReturnLine {
  entity_id: string;
  qty?: number;
  restocked?: boolean;
}

/**
 * Shared by the live preview in the returns modal and every report that later reads
 * `returned_items`, so a refund shown before saving is the same figure booked after it.
 * Discount is prorated on gross value because that is how the original bill was built.
 */
export function returnRefund(sale: Sale, lines: ReturnLine[]): ReturnMaths {
  let returnedGross = 0;
  let restockedCost = 0;
  for (const returned of lines) {
    const source = sale.items.find((item) => item.entity_id === returned.entity_id);
    if (!source) continue;
    const qty = Math.max(0, Math.min(money(returned.qty), money(source.qty)));
    returnedGross += lineGross(source.unit_price, qty);
    if (returned.restocked) restockedCost += lineGross(source.cost_price, qty);
  }
  const discountShare = sale.subtotal > 0 ? (returnedGross * money(sale.discount_amount)) / sale.subtotal : 0;
  return {
    gross: round2(returnedGross),
    discountShare: round2(discountShare),
    refund: round2(returnedGross - discountShare),
    restockedCost: round2(restockedCost),
  };
}

/**
 * `returned_items[].refund_amount` stores the whole-sale net refund on every line, so summing it
 * over-refunds by the number of returned lines. The refund is recomputed from the original sale
 * lines instead. Exported so the cash-flow ledger books the identical refund figure the P&L deducts.
 */
export function returnMaths(sale: Sale): ReturnMaths {
  const lines = sale.returned_items ?? [];
  if (lines.length === 0) {
    // Legacy full-sale return with no line detail: the whole receipt came back.
    const gross = sumMoney(sale.items.map((i) => lineGross(i.unit_price, i.qty)));
    return {
      gross,
      discountShare: round2(gross + money(sale.dispatch_fee) - money(sale.total)),
      refund: round2(sale.total),
      restockedCost: sumMoney(sale.items.map((i) => lineGross(i.cost_price, i.qty))),
    };
  }
  return returnRefund(sale, lines);
}

export interface ProfitLossInput {
  sales: Sale[];
  repairs: RepairTicket[];
  expenses: Expense[];
  commissionRules: CommissionRule[];
  staffNames?: Record<string, string>;
}

export function computeProfitLoss(input: ProfitLossInput, period: ProfitLossPeriod): ProfitLossReport {
  let grossSales = 0;
  let dispatchFees = 0;
  let cogs = 0;
  let returns = 0;
  let returnedCostRelief = 0;
  let saleCount = 0;
  let returnCount = 0;
  const completedSales: Sale[] = [];

  for (const sale of input.sales) {
    const billed = inIsoRange(sale.created_at, period);
    const refunded = sale.status === 'returned' && inIsoRange(sale.returned_at, period);
    if (!billed && !refunded) continue;

    if (billed) {
      saleCount += 1;
      grossSales += sale.total;
      dispatchFees += sale.dispatch_fee ?? 0;
      cogs += sale.items.reduce((sum, item) => sum + lineGross(item.cost_price, item.qty), 0);
      if (sale.status !== 'returned') completedSales.push(sale);
    }
    if (refunded) {
      returnCount += 1;
      const maths = returnMaths(sale);
      returns += maths.refund;
      // Only goods that physically came back relieve cost; a non-restocked return is a written-off unit.
      returnedCostRelief += maths.restockedCost;
    }
  }

  const netSales = grossSales - returns;
  cogs -= returnedCostRelief;
  const grossProfit = netSales - cogs;

  let repairRevenue = 0;
  let repairPartsCost = 0;
  let repairTicketCount = 0;
  const repairBase = new Map<string, number>();
  for (const ticket of input.repairs) {
    if (ticket.status === 'cancelled') continue;
    const payments = (ticket.payments ?? []).filter((p) => inIsoRange(p.created_at, period));
    if (payments.length === 0) continue;
    repairTicketCount += 1;
    const collected = payments.reduce((sum, p) => sum + p.amount, 0);
    repairRevenue += collected;
    repairPartsCost += (ticket.parts_used ?? []).reduce(
      (sum, part) => sum + lineGross(part.unit_cost, part.quantity),
      0,
    );
    const owner = ticket.assigned_technician || ticket.received_by;
    if (owner) repairBase.set(owner, (repairBase.get(owner) ?? 0) + collected);
  }
  const repairProfit = repairRevenue - repairPartsCost;

  let expenses = 0;
  let expenseCount = 0;
  const byCategory = new Map<string, number>();
  for (const expense of input.expenses) {
    if (expense.deleted) continue;
    if (!inDateRange(expense.date, period)) continue;
    expenses += expense.amount;
    expenseCount += 1;
    const category = expense.category || 'Uncategorised';
    byCategory.set(category, (byCategory.get(category) ?? 0) + expense.amount);
  }

  const salesBase = new Map<string, number>();
  for (const sale of completedSales) {
    salesBase.set(sale.sold_by, (salesBase.get(sale.sold_by) ?? 0) + sale.total);
  }
  const activeRules = (input.commissionRules ?? []).filter((rule) => rule.active);
  const staffIds = new Set([...salesBase.keys(), ...repairBase.keys(), ...activeRules.map((r) => r.staff_id)]);
  const commissionRows: CommissionAccrual[] = [];
  for (const staffId of staffIds) {
    const rule = activeRules.find((r) => r.staff_id === staffId);
    const salesForStaff = round2(salesBase.get(staffId) ?? 0);
    const repairsForStaff = round2(repairBase.get(staffId) ?? 0);
    commissionRows.push({
      staffId,
      staffName: input.staffNames?.[staffId] ?? rule?.staff_name ?? 'Former staff',
      salesBase: salesForStaff,
      repairBase: repairsForStaff,
      saleRatePct: rule?.sale_rate_pct ?? 0,
      repairRatePct: rule?.repair_rate_pct ?? 0,
      amount: round2((salesForStaff * (rule?.sale_rate_pct ?? 0)) / 100) + round2((repairsForStaff * (rule?.repair_rate_pct ?? 0)) / 100),
    });
  }
  commissionRows.sort((a, b) => b.amount - a.amount || b.salesBase - a.salesBase);
  const commissions = sumMoney(commissionRows.map((row) => row.amount));

  const totalRevenue = netSales + repairRevenue;
  const netProfit = grossProfit + repairProfit - expenses - commissions;

  return {
    grossSales: round2(grossSales),
    dispatchFees: round2(dispatchFees),
    returns: round2(returns),
    netSales: round2(netSales),
    cogs: round2(cogs),
    returnedCostRelief: round2(returnedCostRelief),
    grossProfit: round2(grossProfit),
    grossMarginPct: sharePct(grossProfit, netSales),
    repairRevenue: round2(repairRevenue),
    repairPartsCost: round2(repairPartsCost),
    repairProfit: round2(repairProfit),
    expenses: round2(expenses),
    expenseBreakdown: Array.from(byCategory, ([category, amount]) => ({ category, amount: round2(amount) })).sort(
      (a, b) => b.amount - a.amount,
    ),
    commissions,
    commissionRows,
    totalRevenue: round2(totalRevenue),
    netProfit: round2(netProfit),
    netMarginPct: sharePct(netProfit, totalRevenue),
    saleCount,
    returnCount,
    repairTicketCount,
    expenseCount,
  };
}
