import { describe, expect, it } from 'vitest';
import {
  buildManualCreditor,
  buildManualReceivable,
  vendorCreditReference,
  IMPORT_OPENING_NOTE,
  MANUAL_PAYABLE_ITEM,
  type ManualCreditorInput,
  type ManualDebtorInput,
} from '../src/lib/manualLedger';
import { round2 } from '../src/lib/money';
import { addDaysIso, localDateKey } from '../src/lib/utils';

/**
 * A hand-keyed debt has to be indistinguishable from one the app already produces — the KPI cards,
 * the two-way ledger and the server's own recompute on sync all read the same fields. These builders
 * are the only place those shapes are decided, so they are tested without IndexedDB.
 */

const STAMP = {
  id: 'acct-1',
  now: '2026-02-03T10:15:30.000Z',
  defaultDueDate: '2026-03-05',
  currencyCode: 'NGN',
  currencySymbol: '₦',
};

const BASE: ManualDebtorInput = {
  customerName: '  Musa Bello  ',
  customerPhone: ' 08031234567 ',
  amount: 250000.555,
  actorId: 'user-1',
  actorName: 'Ngozi',
  branchId: 'MAIN',
};

describe('hand-keyed debtor', () => {
  it('opens the balance the same way a POS credit sale does, minus the sale', () => {
    const account = buildManualReceivable(BASE, STAMP);
    expect(account).toMatchObject({
      id: 'acct-1',
      sale_id: '',
      is_opening_balance: true,
      customer_name: 'Musa Bello',
      customer_phone: '08031234567',
      total_amount: 250000.56,
      down_payment_amount: 0,
      waived_amount: 0,
      remaining_balance: 250000.56,
      installment_plan: 'Custom',
      payment_status: 'partial',
      created_by: 'user-1',
      created_by_name: 'Ngozi',
      branch_id: 'MAIN',
      currency_code: 'NGN',
      currency_symbol: '₦',
    });
    expect(account.created_at).toBe(account.updated_at);
  });

  it('leaves nothing between the typed amount and what the KPI cards sum', () => {
    const account = buildManualReceivable(BASE, STAMP);
    expect(account.remaining_balance).toBe(round2(account.total_amount));
  });

  it('links the customer profile only when one was picked', () => {
    expect(buildManualReceivable(BASE, STAMP).customer_id).toBeUndefined();
    expect(buildManualReceivable({ ...BASE, customerId: 'cust-9' }, STAMP).customer_id).toBe('cust-9');
  });

  it('falls back to the shop default due date when the field is left blank', () => {
    expect(buildManualReceivable(BASE, STAMP).due_date).toBe('2026-03-05');
    expect(buildManualReceivable({ ...BASE, dueDate: ' 2026-02-20 ' }, STAMP).due_date).toBe('2026-02-20');
  });

  it('keeps a reference but drops a blank one instead of storing empty text', () => {
    expect(buildManualReceivable({ ...BASE, notes: '  Old ledger, page 4 ' }, STAMP).notes).toBe('Old ledger, page 4');
    expect(buildManualReceivable({ ...BASE, notes: '   ' }, STAMP).notes).toBeUndefined();
  });

  it('refuses a row that would move the totals by nothing', () => {
    expect(() => buildManualReceivable({ ...BASE, customerName: '   ' }, STAMP)).toThrow('Customer name is required');
    for (const amount of [0, -5000, Number('abc')]) {
      expect(() => buildManualReceivable({ ...BASE, amount }, STAMP)).toThrow(
        'Amount owed must be greater than zero',
      );
    }
  });
});

describe('hand-keyed creditor', () => {
  const STAMP_ONLY = { id: 'vc-1', now: '2026-02-03T10:15:30.000Z' };
  const CREDITOR: ManualCreditorInput = {
    vendorName: 'Dealer Alpha',
    vendorPhone: '+2348031234567',
    amount: 180000,
    notes: 'Invoice INV-221',
    actorId: 'user-1',
    actorName: 'Ngozi',
    branchId: 'MAIN',
  };

  it('enters the debt as goods the shop took, which is the shape the server reproduces', () => {
    const record = buildManualCreditor(CREDITOR, STAMP_ONLY);
    expect(record).toMatchObject({
      id: 'vc-1',
      direction: 'collected_by_us',
      is_opening_balance: true,
      vendor_name: 'Dealer Alpha',
      vendor_phone: '+2348031234567',
      deposit_amount: 0,
      amount_paid: 0,
      net_balance: -180000,
      status: 'unpaid',
      notes: 'Invoice INV-221',
      branch_id: 'MAIN',
    });
    expect(record.item_we_collected).toEqual({
      item_type: 'accessory',
      item_name: MANUAL_PAYABLE_ITEM,
      condition: 'n/a',
      quantity: 1,
      unit_cost: 180000,
      total_value: 180000,
    });
  });

  it('agrees with the two-way recompute the backend runs on sync', () => {
    const record = buildManualCreditor(CREDITOR, STAMP_ONLY);
    const they = record.item_they_collected?.total_value ?? 0;
    const we = record.item_we_collected?.total_value ?? 0;
    expect(record.net_balance).toBe(round2(they - we - record.amount_paid));
  });

  it('reads as a payable the ledger can net, not a receivable', () => {
    const record = buildManualCreditor(CREDITOR, STAMP_ONLY);
    expect(record.net_balance).toBeLessThan(0);
    expect(vendorCreditReference(record)).toBe('Invoice INV-221');
  });

  it('carries a due date only when one was given', () => {
    expect(buildManualCreditor(CREDITOR, STAMP_ONLY).due_date).toBeUndefined();
    expect(buildManualCreditor({ ...CREDITOR, dueDate: '2026-02-28' }, STAMP_ONLY).due_date).toBe('2026-02-28');
  });

  it('refuses an empty name or a zero debt', () => {
    expect(() => buildManualCreditor({ ...CREDITOR, vendorName: '' }, STAMP_ONLY)).toThrow(
      'Supplier or person name is required',
    );
    expect(() => buildManualCreditor({ ...CREDITOR, amount: 0 }, STAMP_ONLY)).toThrow(
      'Amount owed must be greater than zero',
    );
  });
});

describe('bill reference shown to the shop', () => {
  it('prefers the reference typed by the manager', () => {
    expect(vendorCreditReference({ notes: 'PO 4471', is_opening_balance: true })).toBe('PO 4471');
    expect(vendorCreditReference({ notes: '  PO 4471  ', is_opening_balance: false })).toBe('PO 4471');
  });

  it('treats the import marker and blank notes as no reference at all', () => {
    expect(vendorCreditReference({ notes: IMPORT_OPENING_NOTE, is_opening_balance: true })).toBe('Opening balance');
    expect(vendorCreditReference({ notes: '   ', is_opening_balance: false })).toBe('Items collected');
    expect(vendorCreditReference({ is_opening_balance: true })).toBe('Opening balance');
  });
});

describe('due date the modals prefill', () => {
  // addDaysIso answers with a full timestamp, but a date input and every due-date comparison in the
  // credit pages expect the bare YYYY-MM-DD key, so the prefill has to be cut down to the day.
  it('is a date key, not a timestamp', () => {
    const prefilled = addDaysIso(localDateKey(), 30).slice(0, 10);
    expect(prefilled).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(buildManualReceivable({ ...BASE, dueDate: prefilled }, STAMP).due_date).toBe(prefilled);
  });
});
