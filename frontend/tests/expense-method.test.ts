import { describe, expect, it } from 'vitest';
import {
  MONEY_OUT_METHODS,
  buildPeriod,
  cashFlowSheetRows,
  computeCashFlow,
  expenseSheetRows,
  type CashFlowReport,
} from '../src/lib/accounting';
import { sumMoney } from '../src/lib/money';
import { EXPENSE_PAYMENT_METHODS, expensePaymentLabel } from '../src/lib/types';
import type { Expense } from '../src/lib/types';
import { expense } from './factories';

/**
 * Mode of payment on an expense is what turns Money Out from one opaque lump into a tender ledger,
 * so these specs hold the two things that matter: each bucket is only its own method, and the buckets
 * together still equal the money that left the shop.
 */

const period = buildPeriod('2026-01-01', '2026-01-31')!;

function flow(expenses: Expense[]): CashFlowReport {
  return computeCashFlow({ sales: [], repairs: [], expenses, creditPayments: [], creditorPayments: [] }, period);
}

function outByLabel(report: CashFlowReport): Map<string, number> {
  return new Map(report.moneyOut.map((row) => [row.label, row.amount]));
}

describe('expense payment method vocabulary', () => {
  it('names every method the form can store', () => {
    expect(EXPENSE_PAYMENT_METHODS.map((m) => m.value)).toEqual(['cash', 'bank_transfer', 'pos_card', 'other']);
    expect(EXPENSE_PAYMENT_METHODS.map((m) => m.label)).toEqual([
      'Cash',
      'Bank Transfer',
      'POS Card',
      'Other',
    ]);
  });

  it('separates an unrecorded tender from a method it cannot prove', () => {
    expect(expensePaymentLabel(undefined)).toBe('Unspecified');
    expect(expensePaymentLabel('')).toBe('Unspecified');
    expect(expensePaymentLabel(null)).toBe('Unspecified');
  });

  it('falls back to Other rather than dropping an unexpected value out of the ledger', () => {
    expect(expensePaymentLabel('gold_coins')).toBe('Other');
  });
});

describe('Money Out split by tender', () => {
  const paid = [
    expense('2026-01-05', 1_000, 'Rent', { payment_method: 'cash' }),
    expense('2026-01-06', 500.5, 'Supplies', { payment_method: 'cash' }),
    expense('2026-01-09', 2_500.45, 'Salaries', { payment_method: 'bank_transfer' }),
    expense('2026-01-12', 900, 'Repairs & Maintenance', { payment_method: 'pos_card' }),
    expense('2026-01-15', 120.33, 'Bank Charges', { payment_method: 'other' }),
  ];

  it('books one row per tender and nothing in another method row', () => {
    const rows = outByLabel(flow(paid));
    expect(rows.get('Operating expenses · Cash')).toBe(1_500.5);
    expect(rows.get('Operating expenses · Bank Transfer')).toBe(2_500.45);
    expect(rows.get('Operating expenses · POS Card')).toBe(900);
    expect(rows.get('Operating expenses · Other')).toBe(120.33);
  });

  it('orders the ledger by the tender an owner reads it in', () => {
    const methods = flow(paid).moneyOut.map((row) => row.label.split(' · ')[1]);
    expect(methods).toEqual(MONEY_OUT_METHODS.filter((m) => m !== 'Unspecified'));
  });

  it('totals the split to the same money the lump total carried', () => {
    const report = flow(paid);
    expect(report.totalOut).toBe(sumMoney(paid.map((e) => e.amount)));
    expect(sumMoney(report.moneyOut.map((row) => row.amount))).toBe(report.totalOut);
    expect(report.netMovement).toBe(-report.totalOut);
  });

  it('keeps a legacy record out of the cash drawer and in its own row', () => {
    const legacy = expense('2026-01-04', 4_000, 'Rent');
    const report = flow([legacy, expense('2026-01-05', 1_000, 'Fuel', { payment_method: 'cash' })]);
    const rows = outByLabel(report);
    expect(rows.get('Operating expenses · Unspecified')).toBe(4_000);
    expect(rows.get('Operating expenses · Cash')).toBe(1_000);
    expect(report.totalOut).toBe(5_000);
  });

  it('drops deleted entries and days outside the window from every bucket', () => {
    const report = flow([
      expense('2026-01-05', 1_000, 'Rent', { payment_method: 'cash' }),
      expense('2026-01-06', 999, 'Rent', { payment_method: 'cash', deleted: true }),
      expense('2025-12-31', 750, 'Rent', { payment_method: 'cash' }),
    ]);
    expect(outByLabel(report).get('Operating expenses · Cash')).toBe(1_000);
    expect(report.totalOut).toBe(1_000);
  });

  it('sits alongside supplier payments and refunds without merging into them', () => {
    const report = computeCashFlow(
      {
        sales: [],
        repairs: [],
        expenses: [expense('2026-01-05', 1_000, 'Rent', { payment_method: 'cash' })],
        creditPayments: [],
        creditorPayments: [{ id: 'cp-1', paid_on: '2026-01-07', amount: 3_200 } as never],
      },
      period,
    );
    expect(report.moneyOut.map((row) => row.label)).toEqual([
      'Operating expenses · Cash',
      'Supplier & creditor payments',
    ]);
    expect(report.totalOut).toBe(4_200);
  });
});

describe('expense exports carry the tender', () => {
  it('writes the method into the accountant pack, naming the gap honestly', () => {
    const rows = expenseSheetRows(
      [
        expense('2026-01-05', 1_000, 'Rent', { payment_method: 'bank_transfer' }),
        expense('2026-01-06', 500, 'Fuel'),
      ],
      period,
    );
    expect(rows.map((row) => row['Payment method'])).toEqual(['Bank Transfer', 'Unspecified']);
  });

  it('gives the cash flow sheet one money-out line per tender', () => {
    const rows = cashFlowSheetRows(flow([
      expense('2026-01-05', 1_000, 'Rent', { payment_method: 'cash' }),
      expense('2026-01-06', 500, 'Fuel', { payment_method: 'pos_card' }),
    ]));
    const out = rows.filter((row) => row.Direction === 'Money Out');
    expect(out.map((row) => row['Method / Reason'])).toEqual([
      'Operating expenses · Cash',
      'Operating expenses · POS Card',
    ]);
    expect(out.map((row) => row.Amount)).toEqual([1_000, 500]);
  });
});
