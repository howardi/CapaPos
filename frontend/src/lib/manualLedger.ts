import type { CreditAccount, VendorCredit } from './types';
import { round2 } from './money';

/**
 * Hand-keyed debts — the ones a manager types in because the shop inherited them, agreed them away
 * from the till, or simply never raised a purchase order for them.
 *
 * Kept free of Dexie so the exact figures the credit KPI cards read are testable, and so a record
 * written here cannot disagree with what the server recomputes when the outbox finally lands.
 */

/** Marks the ledger rows an import creates, so a re-import cannot double them up. */
export const IMPORT_OPENING_NOTE = 'Imported opening balance';

/** Labels the synthetic line a hand-keyed payable leaves in the vendor records table. */
export const MANUAL_PAYABLE_ITEM = 'Manually added payable';

export interface ManualDebtorInput {
  customerName: string;
  customerPhone?: string;
  /** Set when the name was picked from the customers directory, so the debt joins that profile. */
  customerId?: string;
  amount: number;
  dueDate?: string;
  notes?: string;
  actorId: string;
  actorName?: string;
  branchId: string;
}

export interface ManualCreditorInput {
  vendorName: string;
  vendorPhone?: string;
  amount: number;
  dueDate?: string;
  notes?: string;
  actorId: string;
  actorName?: string;
  branchId: string;
}

export function buildManualReceivable(
  input: ManualDebtorInput,
  stamp: { id: string; now: string; defaultDueDate: string; currencyCode: string; currencySymbol: string },
): CreditAccount {
  const name = input.customerName.trim();
  const amount = round2(input.amount);
  if (!name) throw new Error('Customer name is required');
  if (!(amount > 0)) throw new Error('Amount owed must be greater than zero');
  const notes = (input.notes ?? '').trim();
  return {
    id: stamp.id,
    // An empty sale_id is what separates a hand-keyed debt from a POS credit sale everywhere else
    // in the app: the receipt, return and reminder paths all resolve a sale behind the account.
    sale_id: '',
    is_opening_balance: true,
    customer_id: input.customerId,
    customer_name: name,
    customer_phone: (input.customerPhone ?? '').trim(),
    total_amount: amount,
    down_payment_amount: 0,
    waived_amount: 0,
    remaining_balance: amount,
    installment_plan: 'Custom',
    due_date: (input.dueDate ?? '').trim() || stamp.defaultDueDate,
    payment_status: 'partial',
    notes: notes || undefined,
    created_by: input.actorId,
    created_by_name: input.actorName,
    branch_id: input.branchId,
    currency_code: stamp.currencyCode,
    currency_symbol: stamp.currencySymbol,
    created_at: stamp.now,
    updated_at: stamp.now,
  };
}

export function buildManualCreditor(input: ManualCreditorInput, stamp: { id: string; now: string }): VendorCredit {
  const name = input.vendorName.trim();
  const amount = round2(input.amount);
  if (!name) throw new Error('Supplier or person name is required');
  if (!(amount > 0)) throw new Error('Amount owed must be greater than zero');
  const notes = (input.notes ?? '').trim();
  const dueDate = (input.dueDate ?? '').trim();
  return {
    id: stamp.id,
    branch_id: input.branchId,
    vendor_name: name,
    vendor_phone: (input.vendorPhone ?? '').trim(),
    direction: 'collected_by_us',
    is_opening_balance: true,
    item_we_collected: {
      item_type: 'accessory',
      item_name: MANUAL_PAYABLE_ITEM,
      condition: 'n/a',
      quantity: 1,
      unit_cost: amount,
      total_value: amount,
    },
    deposit_amount: 0,
    amount_paid: 0,
    // Goods the shop took and has not paid for is the only shape whose sign the server's own
    // recompute (they − we − paid) reproduces, so a payable has to be entered that way.
    net_balance: round2(0 - amount - 0),
    date_collected: stamp.now,
    ...(dueDate ? { due_date: dueDate } : {}),
    status: 'unpaid',
    notes: notes || undefined,
    recorded_by: input.actorId,
    recorded_by_name: input.actorName,
    created_at: stamp.now,
    updated_at: stamp.now,
  };
}

/**
 * The bill label for a vendor record in the payables and two-way lists. A reference the shop typed
 * beats the generic wording; the import marker is not a reference, so an imported opening balance
 * still reads "Opening balance".
 */
export function vendorCreditReference(credit: Pick<VendorCredit, 'notes' | 'is_opening_balance'>): string {
  const note = (credit.notes ?? '').trim();
  if (note && note !== IMPORT_OPENING_NOTE) return note;
  return credit.is_opening_balance ? 'Opening balance' : 'Items collected';
}
