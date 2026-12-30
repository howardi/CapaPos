import { describe, expect, it } from 'vitest';
import {
  eventsForShift,
  expectedCashFor,
  moneyEventsOf,
  needsManagerApproval,
  shiftTally,
  varianceOf,
  zReportTally,
} from '../src/lib/shiftReport';
import type { CashDrawerShift } from '../src/lib/types';
import {
  creditPayment,
  expense,
  item,
  payment,
  repair,
  repairPayment,
  returnedLine,
  sale,
  shift,
  shiftRows,
} from './factories';

/**
 * A drawer is a cash-counting contract: the float, plus every note that came in, minus every note
 * that left. These cover the ways that arithmetic goes wrong in retail — a refund repeated per
 * returned line, a void double-counted, takings attributed to the wrong till, and a closed drawer
 * quietly reopening when someone edits a receipt a week later.
 */

/** The till that opened at 08:00, on the day the factories stamp their rows. */
function morning(overrides: Partial<CashDrawerShift> = {}): CashDrawerShift {
  return shift({ id: 'am', ...overrides });
}

/** The same operator's afternoon handover, open from 13:00. */
function afternoon(overrides: Partial<CashDrawerShift> = {}): CashDrawerShift {
  return shift({ id: 'pm', opened_at: '2026-01-15T13:00:00.000Z', ...overrides });
}

/** A two-line, ₦6,000 cash receipt with nothing else in the drawer. */
function cashReceipt(overrides: Parameters<typeof sale>[0] = {}) {
  const lines = [
    item({ entity_id: 'u1', unit_price: 4000, cost_price: 3000, qty: 1 }),
    item({ entity_id: 'u2', unit_price: 2000, cost_price: 1500, qty: 1 }),
  ];
  return sale({ items: lines, payments: [payment('Cash', 6000)], receipt_no: 'R-test', shift_id: 'am', ...overrides });
}

describe('expected cash', () => {
  it('is the float plus notes and coins, and nothing else', () => {
    const rows = shiftRows({
      sales: [
        cashReceipt({ id: 's1', payments: [payment('Cash', 15000), payment('Bank Transfer', 5000)] }),
        cashReceipt({ id: 's2', payments: [payment('POS Card', 8000)] }),
        cashReceipt({ id: 's3', shift_id: 'pm', payments: [payment('Cash', 9999)] }),
      ],
      creditPayments: [creditPayment('2026-01-15T10:00:00.000Z', 3000)],
      expenses: [expense('2026-01-15', 2500, 'Fuel', { created_by: 'staff-1', payment_method: 'cash' })],
    });
    // 20,000 float + 15,000 cash + 3,000 cash repayment - 2,500 paid out in cash.
    expect(expectedCashFor(morning({ opening_float: 20000 }), moneyEventsOf(rows))).toBe(35500);
  });

  it('leaves an expense paid by transfer in the bank, not the till', () => {
    const rows = shiftRows({
      expenses: [
        expense('2026-01-15', 2500, 'Fuel', { created_by: 'staff-1', payment_method: 'bank_transfer' }),
        expense('2026-01-15', 1000, 'Airtime', { created_by: 'staff-1', payment_method: 'cash' }),
      ],
    });
    expect(expectedCashFor(morning({ opening_float: 5000 }), moneyEventsOf(rows))).toBe(4000);
  });

  it('skips a zero-value payment instead of padding the drawer with an empty line', () => {
    const rows = shiftRows({ sales: [cashReceipt({ payments: [payment('Cash', 0), payment('Cash', 6000)] })] });
    expect(moneyEventsOf(rows)).toHaveLength(1);
    expect(expectedCashFor(morning(), moneyEventsOf(rows))).toBe(6000);
  });

  it('ignores an expense that was deleted or never attributed to a person', () => {
    const rows = shiftRows({
      expenses: [
        expense('2026-01-15', 900, 'Rent', { created_by: 'staff-1', payment_method: 'cash', deleted: true }),
        expense('2026-01-15', 700, 'Lost receipt', { payment_method: 'cash' }),
        expense('2026-01-15', 500, 'Generator fuel', { created_by: 'staff-1', payment_method: 'cash' }),
      ],
    });
    expect(moneyEventsOf(rows)).toHaveLength(1);
    expect(expectedCashFor(morning({ opening_float: 2000 }), moneyEventsOf(rows))).toBe(1500);
  });
});

describe('refunds', () => {
  it('deducts one refund per receipt however many lines came back', () => {
    const lines = [
      item({ entity_id: 'u1', unit_price: 4000, cost_price: 3000, qty: 1 }),
      item({ entity_id: 'u2', unit_price: 2000, cost_price: 1500, qty: 1 }),
    ];
    const returned = cashReceipt({ returned_items: [returnedLine(lines[0]), returnedLine(lines[1])] });
    const events = moneyEventsOf(shiftRows({ sales: [returned] }));
    const refunds = events.filter((event) => event.kind === 'refund');
    expect(refunds).toHaveLength(1);
    expect(refunds[0]).toMatchObject({ amount: -6000, tender: 'Cash', label: 'Refund R-test' });
    expect(expectedCashFor(morning(), events)).toBe(0);
  });

  it('prorates the discount across a part return', () => {
    const lines = [
      item({ entity_id: 'u1', unit_price: 4000, cost_price: 3000, qty: 1 }),
      item({ entity_id: 'u2', unit_price: 2000, cost_price: 1500, qty: 1 }),
    ];
    const discounted = sale({
      items: lines,
      discount_type: 'percent',
      discount_value: 10,
      payments: [payment('Cash', 5400)],
      shift_id: 'am',
      returned_items: [returnedLine(lines[0])],
    });
    expect(discounted.total).toBe(5400);
    // ₦4,000 of a ₦6,000 receipt at 10% off → ₦4,000 less its ₦400 share of the discount.
    expect(expectedCashFor(morning(), moneyEventsOf(shiftRows({ sales: [discounted] })))).toBe(1800);
  });

  it('charges a card refund to the card, not to the notes in the till', () => {
    const lines = [
      item({ entity_id: 'u1', unit_price: 4000, cost_price: 3000, qty: 1 }),
      item({ entity_id: 'u2', unit_price: 2000, cost_price: 1500, qty: 1 }),
    ];
    const events = moneyEventsOf(
      shiftRows({ sales: [cashReceipt({ payments: [payment('POS Card', 6000)], returned_items: [returnedLine(lines[0])] })] }),
    );
    expect(events.filter((event) => event.kind === 'refund')).toEqual([]);
    expect(expectedCashFor(morning(), events)).toBe(0);
  });

  it('leaves a refund with the drawer that was open when the customer walked back in', () => {
    const lines = [
      item({ entity_id: 'u1', unit_price: 4000, cost_price: 3000, qty: 1 }),
      item({ entity_id: 'u2', unit_price: 2000, cost_price: 1500, qty: 1 }),
    ];
    const returned = cashReceipt({
      status: 'returned',
      returned_at: '2026-01-15T14:00:00.000Z',
      returned_by: 'staff-1',
      returned_items: [returnedLine(lines[0]), returnedLine(lines[1])],
    });
    const rows = shiftRows({ sales: [returned] });
    const closed = morning({ status: 'closed', closed_at: '2026-01-15T12:30:00.000Z' });
    // Morning took the ₦6,000 and never gave it back; afternoon handed the notes over the counter.
    expect(expectedCashFor(closed, moneyEventsOf(rows))).toBe(6000);
    expect(expectedCashFor(afternoon(), moneyEventsOf(rows))).toBe(-6000);
  });
});

describe('attribution', () => {
  it('answers a stamped receipt to its own drawer whoever rang it up', () => {
    const sold = cashReceipt({ sold_by: 'staff-9' });
    expect(expectedCashFor(morning(), moneyEventsOf(shiftRows({ sales: [sold] })))).toBe(6000);
    const otherHand = shift({ id: 'other', staff_id: 'staff-9', opened_at: '2026-01-15T07:00:00.000Z' });
    expect(expectedCashFor(otherHand, moneyEventsOf(shiftRows({ sales: [sold] })))).toBe(0);
  });

  it('falls back to staff and the open window for rows written before the stamp existed', () => {
    const mine = cashReceipt({ shift_id: undefined });
    const theirs = cashReceipt({ id: 's2', shift_id: undefined, sold_by: 'staff-2' });
    const rows = shiftRows({ sales: [mine, theirs] });
    expect(expectedCashFor(morning(), moneyEventsOf(rows))).toBe(6000);
  });

  it('stops a closed drawer at its close time', () => {
    const closed = morning({ status: 'closed', closed_at: '2026-01-15T12:00:00.000Z' });
    const rows = shiftRows({
      creditPayments: [
        creditPayment('2026-01-15T11:00:00.000Z', 1500),
        creditPayment('2026-01-15T12:00:01.000Z', 900),
      ],
    });
    expect(eventsForShift(closed, moneyEventsOf(rows)).map((event) => event.amount)).toEqual([1500]);
    expect(expectedCashFor(closed, moneyEventsOf(rows))).toBe(1500);
  });

  it('lists the drawer movements newest first so the running total reads downwards', () => {
    const rows = shiftRows({
      sales: [cashReceipt({ receipt_no: 'R-9', created_at: '2026-01-15T09:00:00.000Z' })],
      repairs: [repair({ ticket_number: 'RP-3', payments: [repairPayment('Cash', 500, '2026-01-15T11:00:00.000Z')] })],
      creditPayments: [creditPayment('2026-01-15T10:00:00.000Z', 250)],
    });
    const own = eventsForShift(morning(), moneyEventsOf(rows));
    expect(own.map((event) => event.label)).toEqual(['Repair RP-3', 'Credit repayment', 'Sale R-9']);
    expect(own.map((event) => event.amount)).toEqual([500, 250, 6000]);
  });
});

describe('variance', () => {
  it('reads over, short and balanced off the counted drawer', () => {
    expect(varianceOf(35500, 35500)).toBe(0);
    expect(varianceOf(36000.5, 35500)).toBe(500.5);
    expect(varianceOf(35000, 35500)).toBe(-500);
  });

  it('treats a sub-kobo difference as balanced rather than inventing a variance', () => {
    expect(varianceOf(1000.004, 1000)).toBe(0);
  });

  it('asks for a manager PIN at or beyond the threshold, in either direction', () => {
    expect(needsManagerApproval(0, 500)).toBe(false);
    expect(needsManagerApproval(500, 500)).toBe(true);
    expect(needsManagerApproval(-500, 500)).toBe(true);
    expect(needsManagerApproval(-499.99, 500)).toBe(false);
    expect(needsManagerApproval(49999, 500)).toBe(true);
  });

  it('settles for a note when the shop has set no threshold', () => {
    expect(needsManagerApproval(50000, null)).toBe(false);
    expect(needsManagerApproval(50000, undefined)).toBe(false);
    expect(needsManagerApproval(50000, 0)).toBe(false);
  });
});

describe('the Z-report tally', () => {
  it('splits takings by tender and keeps an unnamed method out of the columns', () => {
    const rows = shiftRows({
      sales: [
        sale({
          items: [item({ unit_price: 1800, cost_price: 900, qty: 1 })],
          payments: [
            payment('Cash', 1000),
            payment('Bank Transfer', 500),
            payment('POS Card', 250),
            payment('Trade-In Credit', 50),
          ],
          shift_id: 'am',
        }),
      ],
      creditPayments: [creditPayment('2026-01-15T10:00:00.000Z', 800, 'Cheque')],
    });
    const tally = shiftTally(morning({ opening_float: 200 }), rows);
    expect(tally.tender).toEqual({ Cash: 1000, 'Bank Transfer': 500, 'POS Card': 250, 'Trade-In Credit': 50 });
    expect(tally.credit_collected).toBe(800);
    expect(tally.cash_in).toBe(1000);
    expect(tally.gross_sales).toBe(1800);
    expect(tally.items_sold).toBe(1);
    expect(tally.expected_cash).toBe(1200);
  });

  it('counts one repair ticket however many payments crossed the counter', () => {
    const rows = shiftRows({
      repairs: [
        repair({
          ticket_number: 'RP-7',
          payments: [
            repairPayment('Cash', 3000, '2026-01-15T09:00:00.000Z'),
            repairPayment('Bank Transfer', 2000, '2026-01-15T11:00:00.000Z'),
          ],
        }),
      ],
    });
    const tally = shiftTally(morning(), rows);
    expect(tally.repair_count).toBe(1);
    expect(tally.repair_revenue).toBe(5000);
    expect(tally.cash_in).toBe(3000);
  });

  it('keeps a void out of gross sales while showing both sides of the drawer', () => {
    const lines = [
      item({ entity_id: 'u1', unit_price: 4000, cost_price: 3000, qty: 1 }),
      item({ entity_id: 'u2', unit_price: 2000, cost_price: 1500, qty: 1 }),
    ];
    const voided = cashReceipt({
      status: 'returned',
      voided: true,
      returned_items: [returnedLine(lines[0]), returnedLine(lines[1])],
    });
    const tally = shiftTally(morning({ opening_float: 5000 }), shiftRows({ sales: [voided] }));
    expect(tally.gross_sales).toBe(0);
    expect(tally.items_sold).toBe(0);
    expect(tally.cash_in).toBe(6000);
    expect(tally.cash_out).toBe(6000);
    expect(tally.expected_cash).toBe(5000);
    expect(tally.sales_count).toBe(1);
  });

  it('prints the figures the drawer was shut with, not whatever the rows say today', () => {
    const rows = shiftRows({ sales: [cashReceipt()] });
    const snapshot = shiftTally(morning({ opening_float: 1000 }), rows);
    const closed = morning({
      opening_float: 1000,
      status: 'closed',
      closed_at: '2026-01-15T18:00:00.000Z',
      expected_cash: snapshot.expected_cash,
      counted_cash: snapshot.expected_cash,
      variance: 0,
      tally: snapshot,
    });
    // A receipt edited after the handover must not move a Z-report that has already been printed.
    const drifted = shiftRows({ sales: [...rows.sales, cashReceipt({ id: 'late-entry' })] });
    expect(zReportTally(closed, drifted).expected_cash).toBe(7000);
    expect(shiftTally(closed, drifted).expected_cash).toBe(13000);
  });
});
