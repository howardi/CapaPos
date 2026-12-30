import { computeTotals } from '../src/lib/money';
import type {
  CashDrawerShift,
  CreditPayment,
  Expense,
  Payment,
  RepairTicket,
  ReturnedItem,
  Sale,
  SaleItem,
  TradeInDetail,
} from '../src/lib/types';
import type { ShiftRows } from '../src/lib/shiftReport';

/**
 * Builders for the money specs. A sale is assembled the way checkoutSale assembles it — the line
 * snapshot first, then `computeTotals` — so a test that hand-writes a wrong total fails loudly
 * instead of quietly agreeing with itself.
 */

let seq = 0;

export function item(
  overrides: Partial<SaleItem> & Pick<SaleItem, 'unit_price' | 'cost_price' | 'qty'>,
): SaleItem {
  seq += 1;
  return {
    type: 'accessory',
    entity_id: `entity-${seq}`,
    name: `Item ${seq}`,
    serial_or_sku: `SKU-${seq}`,
    warranty_months: 0,
    ...overrides,
  };
}

export function sale(overrides: Partial<Sale> = {}): Sale {
  seq += 1;
  const { dispatch_fee: rawFee, ...rest } = overrides;
  const items = rest.items ?? [item({ unit_price: 1000, cost_price: 800, qty: 1 })];
  const discountType = rest.discount_type ?? 'none';
  const discountValue = rest.discount_value ?? 0;
  const billed = computeTotals(items, discountType, discountValue, rawFee ?? 0);
  return {
    id: `sale-${seq}`,
    receipt_no: `R-${seq}`,
    items,
    subtotal: billed.subtotal,
    discount_type: discountType,
    discount_value: discountValue,
    discount_amount: billed.discountAmount,
    dispatch_fee: billed.dispatchFee,
    total: billed.total,
    payments: [],
    sold_by: 'staff-1',
    sold_by_name: 'Ada',
    branch_id: 'branch-1',
    status: 'completed',
    created_at: '2026-01-15T09:30:00.000Z',
    updated_at: '2026-01-15T09:30:00.000Z',
    ...rest,
  };
}

export function payment(method: string, amount: number, extra: Record<string, unknown> = {}): Payment {
  return { method: method as Payment['method'], amount, ...extra };
}

export function returnedLine(
  source: SaleItem,
  overrides: Partial<ReturnedItem> & { qty?: number } = {},
): ReturnedItem {
  return {
    entity_id: source.entity_id,
    type: source.type,
    name: source.name,
    serial_or_sku: source.serial_or_sku,
    qty: source.qty,
    refund_amount: 0,
    restocked: true,
    ...overrides,
  };
}

export function tradeIn(agreed_value: number): TradeInDetail {
  return {
    unit_id: `unit-${agreed_value}`,
    customer_name: 'Trader',
    imei_1: '',
    brand: 'Generic',
    model: 'Old',
    agreed_value,
  } as unknown as TradeInDetail;
}

export function expense(date: string, amount: number, category = 'Rent', overrides: Partial<Expense> = {}): Expense {
  return {
    id: `exp-${date}-${amount}`,
    date,
    category,
    amount,
    note: '',
    created_at: `${date}T10:00:00.000Z`,
    updated_at: `${date}T10:00:00.000Z`,
    ...overrides,
  } as Expense;
}

export function creditPayment(
  created_at: string,
  amount: number,
  method = 'Cash',
  overrides: Partial<CreditPayment> = {},
): CreditPayment {
  return {
    id: `cp-${created_at}-${amount}`,
    account_id: 'acct-1',
    amount,
    method,
    received_by: 'staff-1',
    branch_id: 'branch-1',
    created_at,
    updated_at: created_at,
    ...overrides,
  } as CreditPayment;
}

export function repair(overrides: Partial<RepairTicket> = {}): RepairTicket {
  seq += 1;
  return {
    id: `repair-${seq}`,
    ticket_number: `RP-${seq}`,
    status: 'completed',
    date_received: '2026-01-15T09:00:00.000Z',
    payments: [],
    ...overrides,
  } as RepairTicket;
}

export function repairPayment(
  method: string,
  amount: number,
  created_at: string,
  recorded_by = 'staff-1',
): RepairTicket['payments'][number] {
  return { method, amount, recorded_by, created_at } as RepairTicket['payments'][number];
}

/** A drawer, open by default, with the float the till started the day on. */
export function shift(overrides: Partial<CashDrawerShift> = {}): CashDrawerShift {
  seq += 1;
  const opened_at = overrides.opened_at ?? '2026-01-15T08:00:00.000Z';
  return {
    id: `shift-${seq}`,
    branch_id: 'branch-1',
    staff_id: 'staff-1',
    staff_name: 'Ada',
    opened_at,
    opening_float: 0,
    expected_cash: 0,
    counted_cash: 0,
    variance: 0,
    status: 'open',
    created_at: opened_at,
    updated_at: opened_at,
    ...overrides,
  };
}

/** The four tables a drawer answers for, so a test only lists what it means to count. */
export function shiftRows(overrides: Partial<ShiftRows> = {}): ShiftRows {
  return { sales: [], repairs: [], creditPayments: [], expenses: [], ...overrides };
}
