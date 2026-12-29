import type { SaleItem } from './types';

/**
 * Single source of truth for currency arithmetic. Receipts, the Z-Report, Profit & Loss and the
 * Accounting hub all read through here so a figure never lands on a different cent per screen.
 */

/** Blank, NaN and Infinity are treated as zero money rather than poisoning a running total. */
export function money(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Round to two decimals, half away from zero.
 *
 * The epsilon term settles binary artefacts the way the decimal the operator typed implies —
 * `1.005 * 100` is really `100.49999999999999`, which would otherwise round down to 1.00.
 * Scaling by the magnitude keeps the nudge meaningful at both ₦0.05 and ₦5,000,000, and the
 * sign branch stops a refund from rounding to a smaller magnitude than the charge it reverses.
 */
export function round2(value: unknown): number {
  const scaled = money(value) * 100;
  const nudged = scaled + Math.sign(scaled) * Number.EPSILON * Math.abs(scaled);
  return Math.round(nudged) / 100;
}

/** Sum then round once, so accumulating float noise cannot drift a column total. */
export function sumMoney(values: Iterable<unknown>): number {
  let sum = 0;
  for (const value of values) sum += money(value);
  return round2(sum);
}

export interface LineTotals {
  lineTotal: number;
  lineCost: number;
  profit: number;
}

/**
 * A single cart line. Every line is money the till can hand back, so it is rounded before it is
 * summed — that way a receipt's subtotal is the literal sum of the amounts printed above it, and
 * the itemized report and the P&L cannot land on a different cent for the same sale.
 */
export function lineTotals(unitPrice: unknown, qty: unknown, unitCost = 0): LineTotals {
  const price = money(unitPrice);
  const units = money(qty);
  const cost = money(unitCost);
  const lineTotal = round2(price * units);
  const lineCost = round2(cost * units);
  return { lineTotal, lineCost, profit: round2((price - cost) * units) };
}

/** Subtotal of a cart: the sum of its already-rounded line totals. */
export function cartSubtotal(items: Pick<SaleItem, 'unit_price' | 'qty'>[]): number {
  return sumMoney(items.map((item) => round2(money(item.unit_price) * money(item.qty))));
}

/** A bounded percentage of a base. Rates outside 0-100 are clamped rather than trusted. */
export function pctOf(base: unknown, ratePct: unknown): number {
  const bounded = Math.min(Math.max(money(ratePct), 0), 100);
  return round2((money(base) * bounded) / 100);
}

/** Guard for any `a / b` that feeds a displayed percentage; a zero denominator yields 0, not NaN. */
export function sharePct(part: unknown, whole: unknown): number {
  const denominator = money(whole);
  if (denominator === 0) return 0;
  return round2((money(part) / denominator) * 100);
}

export interface SaleTotals {
  subtotal: number;
  discountAmount: number;
  dispatchFee: number;
  total: number;
}

/**
 * The one bill calculation: what the POS previews, what checkoutSale persists and what the
 * receipt prints must be this same function, or the three drift apart on percent discounts.
 */
export function computeTotals(
  items: Pick<SaleItem, 'unit_price' | 'qty'>[],
  discountType: 'none' | 'fixed' | 'percent',
  discountValue: number,
  dispatchFee = 0,
): SaleTotals {
  const subtotal = cartSubtotal(items);
  const discountAmount =
    discountType === 'fixed'
      ? Math.min(round2(discountValue), subtotal)
      : discountType === 'percent'
        ? pctOf(subtotal, discountValue)
        : 0;
  const fee = round2(Math.max(money(dispatchFee), 0));
  return { subtotal, discountAmount, dispatchFee: fee, total: round2(subtotal - discountAmount + fee) };
}

/** Still owed after tendered payments and trade-in credit. Never negative — see `changeDue`. */
export function amountDue(total: unknown, paid: unknown, tradeInValue = 0): number {
  return Math.max(0, round2(money(total) - money(paid) - money(tradeInValue)));
}

/** Cash tendered above the bill. Positive means the till owes the customer that change. */
export function changeDue(total: unknown, paid: unknown, tradeInValue = 0): number {
  return Math.max(0, round2(money(paid) + money(tradeInValue) - money(total)));
}
