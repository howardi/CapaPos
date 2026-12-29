import { describe, expect, it } from 'vitest';
import { amountDue, cartSubtotal, changeDue, computeTotals, lineTotals, money, pctOf, round2, sharePct, sumMoney } from '../src/lib/money';
import { item, payment, sale } from './factories';

describe('round2', () => {
  it('settles binary artefacts the way the typed decimal implies', () => {
    // 1.005 * 100 is really 100.49999999999999; naive Math.round gives 100 and loses a kobo.
    expect(round2(1.005)).toBe(1.01);
    expect(round2(8.985)).toBe(8.99);
    expect(round2(0.1 + 0.2)).toBe(0.3);
    expect(round2(1.004999)).toBe(1);
  });

  it('rounds half away from zero on both signs', () => {
    expect(round2(2.345)).toBe(2.35);
    expect(round2(-2.345)).toBe(-2.35);
    // A refund must never be a smaller magnitude than the charge it reverses.
    expect(Math.abs(round2(-1.005))).toBe(Math.abs(round2(1.005)));
  });

  it('keeps its promise at kobo and seven-figure magnitudes', () => {
    expect(round2(0.005)).toBe(0.01);
    expect(round2(5_000_000.005)).toBe(5_000_000.01);
    expect(round2(1_234_567.894)).toBe(1_234_567.89);
  });

  it('treats junk input as zero money instead of poisoning a total', () => {
    expect(round2(Number.NaN)).toBe(0);
    expect(round2(undefined)).toBe(0);
    expect(round2(null)).toBe(0);
    expect(round2('abc')).toBe(0);
    expect(round2('1234.567')).toBe(1234.57);
  });
});

describe('money guards', () => {
  it('coerces blank, non-numeric and infinite values to zero', () => {
    expect(money(undefined)).toBe(0);
    expect(money(null)).toBe(0);
    expect(money('')).toBe(0);
    expect(money(Number.POSITIVE_INFINITY)).toBe(0);
    expect(money(Number.NaN)).toBe(0);
    expect(money(-3.5)).toBe(-3.5);
  });

  it('sums then rounds once so accumulating noise cannot drift a column', () => {
    expect(sumMoney([0.1, 0.2, 0.3])).toBe(0.6);
    expect(sumMoney([])).toBe(0);
    expect(sumMoney([undefined, 10, null, Number.NaN, 5.555])).toBe(15.56);
  });

  it('clamps percentage rates rather than trusting them', () => {
    expect(pctOf(1000, 10)).toBe(100);
    expect(pctOf(1000, 150)).toBe(1000);
    expect(pctOf(1000, -20)).toBe(0);
    expect(pctOf(1000, undefined)).toBe(0);
    expect(pctOf(0, 50)).toBe(0);
  });

  it('never divides by zero when reporting a share', () => {
    expect(sharePct(50, 0)).toBe(0);
    expect(sharePct(50, 200)).toBe(25);
    expect(sharePct(undefined, 200)).toBe(0);
  });
});

describe('lineTotals', () => {
  it('prices a line and its margin from the same rounding pass', () => {
    expect(lineTotals(199.99, 3, 120.5)).toEqual({ lineTotal: 599.97, lineCost: 361.5, profit: 238.47 });
  });

  it('is safe on zero-cost and blank lines', () => {
    expect(lineTotals(500, 2, undefined)).toEqual({ lineTotal: 1000, lineCost: 0, profit: 1000 });
    expect(lineTotals(undefined, undefined)).toEqual({ lineTotal: 0, lineCost: 0, profit: 0 });
    expect(lineTotals(1.005, 1, 0.005)).toEqual({ lineTotal: 1.01, lineCost: 0.01, profit: 1 });
  });
});

describe('computeTotals', () => {
  it('sums already-rounded line money so a receipt adds up on paper', () => {
    // Three lines the till can only hand back as ₦0.01 each: 3 x 0.01 is what the customer totals
    // up, whereas rounding once at the end of 0.015 would bill them ₦0.02 and lose a kobo.
    const cart = [
      item({ unit_price: 0.005, cost_price: 0.002, qty: 1 }),
      item({ unit_price: 0.005, cost_price: 0.002, qty: 1 }),
      item({ unit_price: 0.005, cost_price: 0.002, qty: 1 }),
    ];
    expect(cartSubtotal(cart)).toBe(0.03);
    expect(computeTotals(cart, 'none', 0).subtotal).toBe(0.03);
    expect(round2(0.005 * 3)).toBe(0.02);
  });

  it('applies a flat discount but never below zero', () => {
    const cart = [item({ unit_price: 250, cost_price: 100, qty: 2 })];
    expect(computeTotals(cart, 'fixed', 100)).toMatchObject({ subtotal: 500, discountAmount: 100, total: 400 });
    expect(computeTotals(cart, 'fixed', 900).discountAmount).toBe(500);
    expect(computeTotals(cart, 'fixed', 900).total).toBe(0);
  });

  it('applies a percentage discount and clamps an over-100 rate', () => {
    const cart = [item({ unit_price: 1999.99, cost_price: 1500, qty: 3 })];
    expect(computeTotals(cart, 'percent', 15).discountAmount).toBe(900);
    expect(computeTotals(cart, 'percent', 120).discountAmount).toBe(5999.97);
    expect(computeTotals(cart, 'percent', 33.333).discountAmount).toBe(1999.97);
  });

  it('adds a dispatch fee that is never a discount and never negative', () => {
    const cart = [item({ unit_price: 5000, cost_price: 4000, qty: 1 })];
    expect(computeTotals(cart, 'fixed', 500, 750)).toMatchObject({
      subtotal: 5000,
      discountAmount: 500,
      dispatchFee: 750,
      total: 5250,
    });
    expect(computeTotals(cart, 'none', 0, -100).dispatchFee).toBe(0);
  });

  it('handles an empty cart without producing NaN', () => {
    expect(computeTotals([], 'percent', 10, 50)).toEqual({
      subtotal: 0,
      discountAmount: 0,
      dispatchFee: 50,
      total: 50,
    });
    expect(computeTotals([], 'none', 0).total).toBe(0);
  });

  it('survives negative and non-numeric quantities without going whole-Sale NaN', () => {
    const weird = [item({ unit_price: 1000, cost_price: 0, qty: -2 }), item({ unit_price: 1000, cost_price: 0, qty: 5 })];
    const totals = computeTotals(weird, 'none', 0);
    expect(totals.subtotal).toBe(3000);
    expect(Number.isFinite(totals.total)).toBe(true);
  });
});

describe('amountDue and changeDue', () => {
  it('splits a bill into what is owed and what is change, never both', () => {
    const cart = [item({ unit_price: 1200, cost_price: 900, qty: 2 })];
    const { total } = computeTotals(cart, 'none', 0);
    expect(amountDue(total, 2000)).toBe(400);
    expect(changeDue(total, 2000)).toBe(0);
    expect(amountDue(total, 2500)).toBe(0);
    expect(changeDue(total, 2500)).toBe(100);
  });

  it('nets trade-in credit against the bill before deciding', () => {
    expect(amountDue(1000, 600, 400)).toBe(0);
    expect(changeDue(1000, 600, 500)).toBe(100);
    expect(amountDue(1000, 600, 100)).toBe(300);
  });

  it('keeps split payments plus trade-in exact to the kobo', () => {
    const cart = [item({ unit_price: 333.33, cost_price: 200, qty: 3 })];
    const { total } = computeTotals(cart, 'percent', 10, 250);
    expect(total).toBe(1149.99);
    const tendered = round2(sumMoney([600.5, 300.25, 250.05]) + 50);
    expect(tendered).toBe(1200.8);
    expect(amountDue(total, tendered)).toBe(0);
    expect(changeDue(total, tendered)).toBe(50.81);
    // Whichever side the till lands on, the two helpers must not both report money.
    expect(amountDue(total, tendered) * changeDue(total, tendered)).toBe(0);
    expect(amountDue(total, 1000)).toBe(149.99);
    expect(changeDue(total, 1000)).toBe(0);
  });

  it('is unfazed by blank payments and blank credit', () => {
    expect(amountDue(undefined, undefined, undefined)).toBe(0);
    expect(changeDue(undefined, undefined, undefined)).toBe(0);
    expect(amountDue(500, undefined)).toBe(500);
  });
});

describe('credit balance', () => {
  it('finances exactly the shortfall between bill and tender', () => {
    const s = sale({
      items: [item({ unit_price: 250_000, cost_price: 200_000, qty: 1 })],
      payments: [payment('Bank Transfer', 100_000.5)],
    });
    const financed = amountDue(s.total, sumMoney(s.payments.map((p) => p.amount)));
    expect(s.total).toBe(250_000);
    expect(financed).toBe(149_999.5);
    // The stored down payment plus the stored balance must reconstruct the bill.
    expect(round2(financed + round2(s.total - financed))).toBe(s.total);
  });
});
