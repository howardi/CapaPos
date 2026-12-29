import { describe, expect, it } from 'vitest';
import { computeCashFlow } from '../src/lib/accounting';
import { buildItemizedRows, filterItemizedRows, summarizeItemizedRows } from '../src/lib/itemizedSales';
import { lineTotals, round2, sumMoney } from '../src/lib/money';
import { computeProfitLoss, returnMaths, returnRefund, type ProfitLossPeriod } from '../src/lib/profitLoss';
import { formatCurrency } from '../src/utils/currency';
import { endOfDayIso, localDateKey, startOfDayIso } from '../src/lib/utils';
import type { Sale } from '../src/lib/types';
import { expense, item, sale } from './factories';

/** A window that covers exactly the local calendar day an ISO timestamp falls on. */
function dayPeriod(iso: string): ProfitLossPeriod {
  const day = new Date(iso);
  const key = localDateKey(day);
  return { fromIso: startOfDayIso(day), toIso: endOfDayIso(day), fromDate: key, toDate: key };
}

function emptyFilters(period: ProfitLossPeriod) {
  return {
    fromIso: period.fromIso,
    toIso: period.toIso,
    type: 'all' as const,
    status: 'all' as const,
    cashier: 'all' as const,
    customerType: 'all' as const,
    search: '',
  };
}

const period = dayPeriod('2026-01-15T09:30:00.000Z');

/** A shop day with awkward decimals everywhere: percent + flat discounts, dispatch, zero-cost lines. */
function shopDay(): Sale[] {
  return [
    sale({
      id: 's1',
      receipt_no: 'R-1',
      items: [
        item({ entity_id: 'u1', unit_price: 199_999.99, cost_price: 150_000.5, qty: 1 }),
        item({ entity_id: 'a1', unit_price: 0.005, cost_price: 0.002, qty: 3 }),
      ],
      discount_type: 'percent',
      discount_value: 12.5,
      dispatch_fee: 750.45,
      payments: [{ method: 'Cash', amount: 100_000 }, { method: 'POS Card', amount: 75_000.44 }],
    }),
    sale({
      id: 's2',
      receipt_no: 'R-2',
      items: [
        item({ entity_id: 'u2', unit_price: 45_500, cost_price: 0, qty: 2 }),
        item({ entity_id: 'a2', unit_price: 1_234.567, cost_price: 800.005, qty: 7 }),
      ],
      discount_type: 'fixed',
      discount_value: 500,
      payments: [{ method: 'Bank Transfer', amount: 100_400 }],
    }),
    sale({
      id: 's3',
      receipt_no: 'R-3',
      items: [item({ entity_id: 'u3', unit_price: 8_985, cost_price: 6_000, qty: 1 })],
      discount_type: 'percent',
      discount_value: 33.333,
      dispatch_fee: 0,
      payments: [{ method: 'Cash', amount: 5_990 }],
    }),
  ];
}

describe('receipt ↔ itemized sales reconciliation', () => {
  it('totals each receipt as the sum of its printed lines', () => {
    for (const s of shopDay()) {
      const printed = sumMoney(s.items.map((i) => lineTotals(i.unit_price, i.qty).lineTotal));
      expect(printed).toBe(s.subtotal);
      expect(round2(s.subtotal - s.discount_amount + (s.dispatch_fee ?? 0))).toBe(s.total);
    }
  });

  it('makes the itemized revenue column equal the receipts it covers', () => {
    const sales = shopDay();
    const rows = filterItemizedRows(buildItemizedRows(sales), emptyFilters(period));
    const summary = summarizeItemizedRows(rows);
    expect(rows).toHaveLength(5);
    expect(summary.receipts).toBe(3);
    expect(summary.revenue).toBe(sumMoney(sales.map((s) => s.subtotal)));
    expect(summary.cost).toBe(
      sumMoney(sales.flatMap((s) => s.items.map((i) => lineTotals(i.cost_price, i.qty).lineTotal))),
    );
    expect(summary.discounts).toBe(sumMoney(sales.map((s) => s.discount_amount)));
    expect(summary.dispatchFees).toBe(sumMoney(sales.map((s) => s.dispatch_fee ?? 0)));
  });

  it('reports the same gross profit as the P&L for a day with no refunds', () => {
    const sales = shopDay();
    const summary = summarizeItemizedRows(filterItemizedRows(buildItemizedRows(sales), emptyFilters(period)));
    const pnl = computeProfitLoss({ sales, repairs: [], expenses: [], commissionRules: [] }, period);
    expect(summary.pnlGrossProfit).toBe(pnl.grossProfit);
    expect(pnl.netSales).toBe(pnl.grossSales);
    expect(pnl.saleCount).toBe(3);
  });
});

describe('profit & loss internals', () => {
  it('adds COGS, discounts and dispatch back into a bill the till can check', () => {
    const sales = shopDay();
    const pnl = computeProfitLoss({ sales, repairs: [], expenses: [], commissionRules: [] }, period);
    expect(pnl.grossSales).toBe(sumMoney(sales.map((s) => s.total)));
    expect(pnl.dispatchFees).toBe(sumMoney(sales.map((s) => s.dispatch_fee ?? 0)));
    expect(pnl.cogs).toBe(
      sumMoney(sales.flatMap((s) => s.items.map((i) => lineTotals(i.cost_price, i.qty).lineTotal))),
    );
    expect(pnl.grossProfit).toBe(round2(pnl.netSales - pnl.cogs));
    expect(Number.isFinite(pnl.grossMarginPct)).toBe(true);
  });

  it('never divides by a zero revenue base when reporting margin', () => {
    const pnl = computeProfitLoss({ sales: [], repairs: [], expenses: [], commissionRules: [] }, period);
    expect(pnl.netSales).toBe(0);
    expect(pnl.grossMarginPct).toBe(0);
    expect(pnl.netMarginPct).toBe(0);
  });

  it('prices zero-cost items as pure margin instead of NaN', () => {
    const s = sale({ items: [item({ entity_id: 'gift', unit_price: 5_000, cost_price: 0, qty: 2 })] });
    const pnl = computeProfitLoss({ sales: [s], repairs: [], expenses: [], commissionRules: [] }, period);
    expect(pnl.cogs).toBe(0);
    expect(pnl.grossProfit).toBe(10_000);
  });
});

describe('returns', () => {
  it('shows the operator the same refund the books will book', () => {
    const lines = [
      item({ entity_id: 'u1', unit_price: 250_000, cost_price: 200_000, qty: 1 }),
      item({ entity_id: 'a1', unit_price: 12_345.6, cost_price: 9_000, qty: 3 }),
      item({ entity_id: 'a2', unit_price: 999.99, cost_price: 500, qty: 2 }),
    ];
    const original = sale({ items: lines, discount_type: 'percent', discount_value: 10 });
    const preview = returnRefund(original, [
      { entity_id: 'u1', qty: 1, restocked: true },
      { entity_id: 'a1', qty: 2, restocked: false },
    ]);

    expect(preview.gross).toBe(274_691.2);
    expect(preview.discountShare).toBe(27_469.12);
    expect(preview.refund).toBe(247_222.08);
    // Only the physically restocked device relieves cost; the two accessories that stay out do not.
    expect(preview.restockedCost).toBe(200_000);

    const stored: Sale = {
      ...original,
      status: 'returned',
      returned_at: original.created_at,
      // The legacy writer stamped the whole net refund on every line, exactly as returns do today.
      returned_items: [
        { entity_id: 'u1', type: 'serialized', name: 'x', serial_or_sku: 'x', qty: 1, refund_amount: preview.refund, restocked: true },
        { entity_id: 'a1', type: 'accessory', name: 'y', serial_or_sku: 'y', qty: 2, refund_amount: preview.refund, restocked: false },
      ],
    };
    expect(returnMaths(stored).refund).toBe(preview.refund);
    expect(returnMaths(stored).restockedCost).toBe(preview.restockedCost);
    // Guard against the old bug: summing the stamped per-line figures over-refunds by line count.
    const naive = sumMoney(stored.returned_items!.map((r) => r.refund_amount));
    expect(naive).toBe(round2(preview.refund * 2));
    expect(naive).not.toBe(preview.refund);
  });

  it('nets a full-sale legacy return with no line detail against the whole receipt', () => {
    const s = sale({
      items: [item({ entity_id: 'u9', unit_price: 1_000.005, cost_price: 400, qty: 4 })],
      dispatch_fee: 100,
    });
    const returned: Sale = { ...s, status: 'returned', returned_at: s.created_at };
    const maths = returnMaths(returned);
    expect(maths.refund).toBe(s.total);
    expect(maths.restockedCost).toBe(round2(400 * 4));

    const pnl = computeProfitLoss({ sales: [returned], repairs: [], expenses: [], commissionRules: [] }, period);
    expect(pnl.returns).toBe(maths.refund);
    expect(pnl.netSales).toBe(round2(pnl.grossSales - pnl.returns));
  });

  it('clamps a returned quantity that exceeds what was sold', () => {
    const only = item({ entity_id: 'u5', unit_price: 10_000, cost_price: 6_000, qty: 1 });
    const s = sale({ items: [only] });
    const over = returnRefund(s, [{ entity_id: 'u5', qty: 9, restocked: true }]);
    expect(over.gross).toBe(10_000);
    expect(over.refund).toBe(10_000);
    expect(over.restockedCost).toBe(6_000);
  });

  it('ignores a returned line whose item is not on the receipt', () => {
    const s = sale({ items: [item({ entity_id: 'u6', unit_price: 3_000, cost_price: 1_000, qty: 1 })] });
    expect(returnRefund(s, [{ entity_id: 'ghost', qty: 1, restocked: true }]).refund).toBe(0);
  });
});

describe('accounting cash flow vs profit & loss', () => {
  it('books the identical refund figure the P&L deducts', () => {
    const lines = [
      item({ entity_id: 'r1', unit_price: 50_000, cost_price: 40_000, qty: 1 }),
      item({ entity_id: 'r2', unit_price: 5_000, cost_price: 2_500, qty: 2 }),
    ];
    const base = sale({ items: lines, discount_type: 'fixed', discount_value: 2_500 });
    const maths = returnRefund(base, lines.map((l) => ({ entity_id: l.entity_id, qty: l.qty, restocked: true })));
    const returned: Sale = {
      ...base,
      status: 'returned',
      returned_at: base.created_at,
      returned_items: lines.map((l) => ({
        entity_id: l.entity_id,
        type: l.type,
        name: l.name,
        serial_or_sku: l.serial_or_sku,
        qty: l.qty,
        refund_amount: maths.refund,
        restocked: true,
      })),
    };
    const cash = computeCashFlow(
      { sales: [returned], repairs: [], expenses: [], creditPayments: [], creditorPayments: [] },
      period,
    );
    const pnl = computeProfitLoss({ sales: [returned], repairs: [], expenses: [], commissionRules: [] }, period);
    expect(cash.refunds).toBe(pnl.returns);
    expect(cash.refunds).toBe(maths.refund);
  });

  it('splits money in by tender method and totals to the cash actually taken', () => {
    const sales = shopDay();
    const cash = computeCashFlow(
      { sales, repairs: [], expenses: [expense('2026-01-15', 12_345.678)], creditPayments: [], creditorPayments: [] },
      period,
    );
    const byMethod = new Map<string, number>();
    for (const s of sales) for (const p of s.payments) byMethod.set(p.method, (byMethod.get(p.method) ?? 0) + p.amount);
    for (const row of cash.moneyIn) expect(row.total).toBe(round2(byMethod.get(row.method) ?? 0));
    expect(cash.totalIn).toBe(sumMoney(sales.flatMap((s) => s.payments.map((p) => p.amount))));
    expect(cash.moneyOut.some((row) => row.label.startsWith('Operating expenses'))).toBe(true);
    expect(cash.netMovement).toBe(round2(cash.totalIn - cash.totalOut));
  });

  it('reports the financed remainder of a credit sale as money still expected, not money in', () => {
    const s = sale({
      items: [item({ entity_id: 'c1', unit_price: 300_000, cost_price: 220_000, qty: 1 })],
      credit_account_id: 'acct-1',
      payments: [{ method: 'Cash', amount: 120_000 }],
    });
    const cash = computeCashFlow(
      { sales: [s], repairs: [], expenses: [], creditPayments: [], creditorPayments: [] },
      period,
    );
    expect(cash.totalIn).toBe(120_000);
    expect(cash.financedOnCredit).toBe(round2(s.total - 120_000));
  });
});

describe('multi-currency formatting', () => {
  it('honours the symbol and decimal places captured on the sale', () => {
    expect(formatCurrency(1234.5, { currency_symbol: '₦', currency_decimal_places: 2 })).toBe('₦1,234.50');
    expect(formatCurrency(1234.5, { currency_symbol: 'GH₵', currency_decimal_places: 2 })).toBe('GH₵1,234.50');
    expect(formatCurrency(1234.567, { currency_symbol: '$', currency_decimal_places: 3 })).toBe('$1,234.567');
    expect(formatCurrency(1234.567, { currency_symbol: '¥', currency_decimal_places: 0 })).toBe('¥1,235');
  });

  it('renders blank and non-finite money as zero rather than NaN', () => {
    expect(formatCurrency(Number.NaN, {})).toBe('₦0.00');
    expect(formatCurrency(undefined as unknown as number, {})).toBe('₦0.00');
    expect(formatCurrency(-0, {})).toBe('₦0.00');
  });

  it('never prints a negative sign on an amount that rounds to zero', () => {
    expect(formatCurrency(-0.001, { currency_decimal_places: 2 })).toBe('₦0.00');
    expect(formatCurrency(-0.006, { currency_decimal_places: 2 })).toBe('-₦0.01');
    expect(formatCurrency(-1234.5, { currency_decimal_places: 0 })).toBe('-₦1,235');
  });
});
