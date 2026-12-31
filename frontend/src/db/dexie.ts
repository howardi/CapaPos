import Dexie, { type Table } from 'dexie';
import type {
  AuditLogEntry,
  AuthCacheEntry,
  BillingTransaction,
  CashDrawerShift,
  CreditAccount,
  CreditPayment,
  CreditorPayment,
  Customer,
  CustomerType,
  DeliveryStatus,
  DispatchFeePayer,
  Expense,
  ExpensePaymentMethod,
  InstallmentPlan,
  ManagerApproval,
  OfflineUser,
  Payment,
  PriceTier,
  Product,
  PullPayload,
  PurchaseOrder,
  PurchaseOrderItem,
  PushResponse,
  RepairPartUsed,
  RepairPayment,
  RepairStatus,
  RepairTicket,
  ReturnedItem,
  Rider,
  Sale,
  SaleItem,
  SerializedUnit,
  ShiftTally,
  StockLedgerEntry,
  StoreSettings,
  Subscription,
  Supplier,
  SyncAction,
  SyncEntityType,
  SyncEvent,
  TradeInDetail,
  Transfer,
  TransferItem,
  TransferStatus,
  VendorCollectedItem,
  VendorCredit,
  VendorCreditPayment,
  WarrantyClaim,
  WarrantyClaimStatus,
  WarrantyClaimType,
} from '../lib/types';
import { DEFAULT_PRINT_SETTINGS } from '../lib/types';
import { amountDue, computeTotals, round2, sumMoney } from '../lib/money';
import { podAmountDue } from '../lib/deliveryPod';
import { builtInTemplates } from '../lib/receiptTemplates';
import { returnRefund } from '../lib/profitLoss';
import { defaultPosCustomerTypes } from '../lib/customerTypes';
import {
  diffRecords,
  docUpdatedAt,
  isIdenticalToServer,
  recordIdFor,
  SYNC_COLLECTIONS as SYNC_TABLE_NAMES,
} from '../lib/syncConflicts';
import {
  type ImportKind,
  type ImportedCustomer,
  type ImportedProduct,
  type ImportedSupplier,
  type ImportedUnit,
  type ImportRow,
} from '../lib/dataImport';
import { isPinStale, isRosterVisible } from '../lib/staffRoster';
import {
  buildManualCreditor,
  buildManualReceivable,
  vendorCreditReference,
  IMPORT_OPENING_NOTE,
  type ManualCreditorInput,
  type ManualDebtorInput,
} from '../lib/manualLedger';
import { localDateKey, nowIso, phoneKey, receiptNo, startOfDayIso, uuid } from '../lib/utils';

export const DEFAULT_BRANCH_ID = 'MAIN';

/** meta key holding the tenant whose rows this device currently caches. */
export const DEVICE_TENANT_KEY = 'device_tenant_id';

export type NewSerializedUnit = Omit<
  SerializedUnit,
  'id' | 'status' | 'sale_id' | 'sold_at' | 'branch_id' | 'created_at' | 'updated_at'
>;
export type NewProduct = Omit<Product, 'id' | 'branch_id' | 'created_at' | 'updated_at'>;
export type NewCustomer = Omit<Customer, 'id' | 'created_at' | 'updated_at'>;

export interface CreditCheckoutInput {
  installmentPlan: InstallmentPlan;
  dueDate: string;
}

export interface CheckoutInput {
  items: SaleItem[];
  discountType: 'none' | 'fixed' | 'percent';
  discountValue: number;
  payments: Payment[];
  tradeIns?: TradeInDetail[];
  customerId?: string;
  customerName?: string;
  customerPhone?: string;
  soldBy: string;
  soldByName: string;
  branchId: string;
  credit?: CreditCheckoutInput;
  dispatchFee?: number;
  customerType?: CustomerType;
  priceTier?: PriceTier;
  delivery?: CheckoutDeliveryInput;
  /** The drawer this receipt was rung up on, resolved by the caller from the cashier's open shift. */
  shiftId?: string;
  /** Who cleared an override the cashier could not, if any. Written onto the receipt and the audit row. */
  approval?: ManagerApproval;
  overrideReason?: string;
}

/**
 * Everything here is optional: a walk-in sale must still check out in two taps. The rider's
 * name and phone are copied onto the receipt instead of joined, so a reprint months later
 * still shows who actually carried the box even after the rider row is deactivated.
 */
export interface CheckoutDeliveryInput {
  riderId?: string;
  riderName?: string;
  riderPhone?: string;
  deliveryAddress?: string;
  paymentOnDelivery?: boolean;
  podAmountDue?: number;
  /** Only meaningful next to a dispatch fee: who settles the rider at the end of the trip. */
  dispatchFeePayer?: DispatchFeePayer;
}

export class UchPosError extends Error {}

export class UchPosDB extends Dexie {
  products!: Table<Product, string>;
  serialized_units!: Table<SerializedUnit, string>;
  sales!: Table<Sale, string>;
  customers!: Table<Customer, string>;
  stock_ledger!: Table<StockLedgerEntry, string>;
  transfers!: Table<Transfer, string>;
  users_offline!: Table<OfflineUser, string>;
  auth_cache!: Table<AuthCacheEntry, string>;
  sync_queue!: Table<SyncEvent, string>;
  settings!: Table<StoreSettings, string>;
  meta!: Table<{ key: string; value: string }, string>;
  credit_accounts!: Table<CreditAccount, string>;
  credit_payments!: Table<CreditPayment, string>;
  vendor_credits!: Table<VendorCredit, string>;
  vendor_credit_payments!: Table<VendorCreditPayment, string>;
  creditor_payments!: Table<CreditorPayment, string>;
  audit_logs!: Table<AuditLogEntry, string>;
  repair_tickets!: Table<RepairTicket, string>;
  suppliers!: Table<Supplier, string>;
  purchase_orders!: Table<PurchaseOrder, string>;
  subscriptions!: Table<Subscription, string>;
  billing_transactions!: Table<BillingTransaction, string>;
  expenses!: Table<Expense, string>;
  cash_drawer_shifts!: Table<CashDrawerShift, string>;
  warranty_claims!: Table<WarrantyClaim, string>;
  riders!: Table<Rider, string>;

  constructor() {
    // Renaming this database would orphan every device's offline stock, sales and unsynced outbox.
    super('capapos');
    this.version(1).stores({
      products: 'id, sku, barcode, name, category, updated_at',
      serialized_units: 'id, imei_1, imei_2, serial_number, brand, model, status, condition, updated_at',
      sales: 'id, receipt_no, status, created_at, updated_at',
      customers: 'id, name, phone, created_at, updated_at',
      stock_ledger: 'id, product_id, serialized_unit_id, reason, created_at',
      users_offline: 'id, username, role, updated_at',
      sync_queue: 'client_event_id, entity_type, status, created_at',
      settings: 'id, updated_at',
      meta: 'key',
    });
    this.version(2)
      .stores({
        products: 'id, sku, barcode, name, category, updated_at',
        serialized_units: 'id, imei_1, imei_2, serial_number, brand, model, status, condition, updated_at',
        sales: 'id, receipt_no, status, created_at, updated_at',
        customers: 'id, name, phone, created_at, updated_at',
        stock_ledger: 'id, product_id, serialized_unit_id, reason, created_at',
        users_offline: 'id, username, display_name, role, updated_at',
        sync_queue: 'client_event_id, entity_type, status, created_at',
        settings: 'id, updated_at',
        meta: 'key',
      })
      .upgrade((tx) => tx.table('users_offline').clear());
    this.version(3).stores({
      products: 'id, sku, barcode, name, category, updated_at',
      serialized_units: 'id, imei_1, imei_2, serial_number, brand, model, status, condition, updated_at',
      sales: 'id, receipt_no, status, created_at, updated_at',
      customers: 'id, name, phone, created_at, updated_at',
      stock_ledger: 'id, product_id, serialized_unit_id, reason, created_at',
      transfers: 'id, status, from_branch_id, to_branch_id, created_at, updated_at',
      users_offline: 'id, username, display_name, role, updated_at',
      sync_queue: 'client_event_id, entity_type, status, created_at',
      settings: 'id, updated_at',
      meta: 'key',
    });
    this.version(4).stores({
      products: 'id, sku, barcode, name, category, updated_at',
      serialized_units: 'id, imei_1, imei_2, serial_number, brand, model, status, condition, updated_at',
      sales: 'id, receipt_no, status, created_at, updated_at',
      customers: 'id, name, phone, created_at, updated_at',
      stock_ledger: 'id, product_id, serialized_unit_id, reason, created_at',
      transfers: 'id, status, from_branch_id, to_branch_id, created_at, updated_at',
      users_offline: 'id, username, display_name, role, updated_at',
      sync_queue: 'client_event_id, entity_type, status, created_at',
      settings: 'id, updated_at',
      meta: 'key',
      credit_accounts: 'id, sale_id, customer_phone, payment_status, due_date, updated_at',
      credit_payments: 'id, account_id, created_at',
      audit_logs: 'id, action, entity_type, created_at',
    });

    // v5: credit_accounts gains a created_at index (Credit page sorts by it).
    this.version(5).stores({
      credit_accounts: 'id, sale_id, customer_phone, payment_status, due_date, created_at, updated_at',
    });

    // v6: two-way vendor credit & items collected.
    this.version(6).stores({
      vendor_credits: 'id, vendor_phone, direction, status, date_collected, due_date, created_at, updated_at',
      vendor_credit_payments: 'id, vendor_credit_id, created_at',
    });

    // v7: vendor_credits also sorts by created_at.
    this.version(7).stores({
      vendor_credits: 'id, vendor_phone, direction, status, date_collected, due_date, created_at, updated_at',
      vendor_credit_payments: 'id, vendor_credit_id, created_at',
    });

    // v8: repairs & job tickets, suppliers, purchase orders.
    this.version(8).stores({
      repair_tickets: 'id, ticket_number, status, customer_phone, date_received, updated_at',
      suppliers: 'id, name, phone, updated_at',
      purchase_orders: 'id, po_number, status, supplier_id, created_at, updated_at',
    });

    // v9: SaaS subscriptions (server-authoritative, read-only cache) & billing transactions.
    this.version(9).stores({
      subscriptions: 'tenant_id, status, plan_id, updated_at',
      billing_transactions: 'id, reference, tenant_id, created_at',
    });

    // v10: expenses & cash drawer shifts.
    this.version(10).stores({
      expenses: 'id, branch_id, date, created_at, updated_at',
      cash_drawer_shifts: 'id, branch_id, staff_id, status, opened_at, updated_at',
    });

    // v11: customers gain a structured type (walk_in / dealer / corporate / ...).
    this.version(11).stores({
      customers: 'id, name, phone, customer_type, created_at, updated_at',
    });

    // v12: offline sign-in cache. One row per profile this device can unlock without
    // a network: hashed PIN material, a PBKDF2 password verifier and a refresh token.
    this.version(12).stores({
      auth_cache: 'user_id, username, email, tenant_id, cached_at',
    });

    // v13: payables. Settlements recorded against a purchase order's outstanding cost.
    this.version(13).stores({
      creditor_payments: 'id, purchase_order_id, supplier_id, branch_id, paid_on, created_at',
    });

    // v14: warranty & supplier RMA claims, keyed by the identifier staff already scan.
    this.version(14).stores({
      warranty_claims:
        'id, claim_number, branch_id, unit_id, imei_or_serial, supplier_id, claim_type, status, date_opened, updated_at',
    });

    // v15: dispatch riders. Name and phone are indexed because the Deliveries tab filters by rider
    // and an inactive rider must be findable without scanning every row.
    this.version(15).stores({
      riders: 'id, name, phone, active, updated_at',
    });

    // v16: shift reconciliation. Every receipt carries the drawer it was rung up on, so a closed
    // shift can be counted without assuming the cashier only ever worked one till that day.
    this.version(16).stores({
      sales: 'id, receipt_no, status, created_at, updated_at, shift_id',
      cash_drawer_shifts: 'id, branch_id, staff_id, status, opened_at, updated_at',
    });
  }
}

export const db = new UchPosDB();

/**
 * Trade price for a customer tier. The owner's own trade figure wins when the product
 * carries one; otherwise it is derived from cost plus the shop's wholesale margin. Both
 * are capped at the retail price, so a dealer line can never exceed list.
 */
export function wholesalePrice(
  costPrice: number,
  sellingPrice: number,
  marginPct: number,
  explicit?: number,
): number {
  if (explicit && explicit > 0) return round2(Math.min(explicit, sellingPrice));
  if (costPrice <= 0) return round2(sellingPrice * 0.9);
  const margin = Math.max(Math.min(marginPct, 100), 0);
  return round2(Math.min(costPrice * (1 + margin / 100), sellingPrice));
}

/**
 * The defaults a device carries before the store's own document exists. A separate function, not a
 * copy: the signed-out shell needs one to paint with and these values must stay the ones
 * `ensureSettings` would have written.
 */
export function scaffoldSettings(): StoreSettings {
  const ts = nowIso();
  return {
    id: DEFAULT_BRANCH_ID,
    branch_id: DEFAULT_BRANCH_ID,
    branch_name: 'Main Branch',
    store_name: 'My Store',
    store_logo_url: '',
    tagline: '',
    address: '',
    phone: '',
    phone_secondary: '',
    email: '',
    website: '',
    tax_reg_no: '',
    currency_symbol: '₦',
    currency_code: 'NGN',
    currency_decimal_places: 2,
    bank_accounts: [],
    receipt_templates: builtInTemplates(),
    vendor_credit_cashier_visible: true,
    vendor_credit_hide_financials: true,
    repair_default_warranty_days: 30,
    receipt_footer: 'Thank you for shopping with us!',
    warranty_terms: 'Warranty covers manufacturer defects only.',
    google_sheet_id: '',
    print: { ...DEFAULT_PRINT_SETTINGS },
    theme: 'dark',
    auto_lock_minutes: 15,
    allow_negative_stock: false,
    // 5 is a starting point an owner is expected to confirm, not a rule to impose on a store that
    // has already answered: existing tenants keep whatever value their settings document carries.
    max_cashier_discount_pct: 5,
    // Null means a variance only needs a written note; owners set an amount to also demand a PIN.
    shift_variance_pin_threshold: null,
    min_model_stock: 2,
    model_stock_thresholds: {},
    customer_types: defaultPosCustomerTypes(),
    wholesale_margin_pct: 15,
    dispatch_fee_default: 0,
    // Defaults only. The tenant and the setup answer belong to the server, and a scaffold that
    // invents either one can never be told apart from the store's real document later.
    local_draft: true,
    created_at: ts,
    updated_at: ts,
  };
}

export async function ensureSettings(): Promise<StoreSettings> {
  let settings = await db.settings.get(DEFAULT_BRANCH_ID);
  if (!settings) {
    settings = scaffoldSettings();
    await db.settings.put(settings);
  } else {
    const current: StoreSettings = settings;
    // One read-modify-write, because a document pulled from the store can land between these steps
    // and rewriting a row read before it arrived is exactly how device defaults end up beating the
    // store's own settings forever.
    settings = await db.transaction('rw', db.settings, db.meta, async () => {
      const row = (await db.settings.get(DEFAULT_BRANCH_ID)) ?? current;
      // Scaffolds written before `local_draft` existed invented their own tenant and answered
      // `onboarding_completed: false`. The tenant the server gave this device at sign-in is the
      // store's own word, so a row disagreeing with it is not the store's document.
      const recorded = await db.meta.get(DEVICE_TENANT_KEY);
      const legacyScaffold =
        !row.local_draft &&
        row.onboarding_completed === false &&
        !!recorded?.value &&
        row.tenant_id !== recorded.value;
      const missing: Partial<StoreSettings> = {};
      if (legacyScaffold) missing.local_draft = true;
      if (!row.receipt_templates) missing.receipt_templates = builtInTemplates();
      if (!row.bank_accounts) missing.bank_accounts = [];
      if (!row.currency_code) missing.currency_code = 'NGN';
      if (row.currency_decimal_places == null) missing.currency_decimal_places = 2;
      if (row.vendor_credit_cashier_visible == null) missing.vendor_credit_cashier_visible = true;
      if (row.vendor_credit_hide_financials == null) missing.vendor_credit_hide_financials = true;
      if (row.repair_default_warranty_days == null) missing.repair_default_warranty_days = 30;
      if (!row.customer_types) missing.customer_types = defaultPosCustomerTypes();
      if (row.wholesale_margin_pct == null) missing.wholesale_margin_pct = 15;
      if (row.dispatch_fee_default == null) missing.dispatch_fee_default = 0;
      // Documents written before the onboarding step existed are stores that were already running,
      // so absence of the flag means complete. A scaffold stays unanswered: only the server decides.
      if (!row.local_draft && !legacyScaffold && row.onboarding_completed == null) {
        missing.onboarding_completed = true;
      }
      if (Object.keys(missing).length === 0) return row;
      // Re-stamping a scaffold's `updated_at` would let it outrank the store's real document on
      // every later pull, which is how a fresh till ended up locked on defaults forever.
      const draft = row.local_draft || legacyScaffold;
      const next: StoreSettings = { ...row, ...missing };
      next.updated_at = draft ? row.updated_at : nowIso();
      await db.settings.put(next);
      return next;
    });
  }
  return settings;
}

async function enqueue(entityType: SyncEntityType, action: SyncAction, payload: Record<string, unknown>): Promise<SyncEvent> {
  // A queued-but-unsent update carrying the same values as this one already expresses the
  // same intent, so adding a second event only risks a second conflict over nothing.
  const recordId = recordIdFor(entityType, payload);
  if (recordId) {
    const queued = await db.sync_queue
      .where('entity_type')
      .equals(entityType)
      .filter((event) => event.status !== 'synced' && event.action === action)
      .toArray();
    for (const event of queued) {
      if (recordIdFor(event.entity_type, event.payload) !== recordId) continue;
      if (diffRecords(payload, event.payload).length === 0) return event;
    }
  }
  const event: SyncEvent = {
    client_event_id: uuid(),
    entity_type: entityType,
    action,
    payload,
    created_at: nowIso(),
    status: 'pending',
    attempts: 0,
  };
  await db.sync_queue.put(event);
  return event;
}

/* ---------------------------------- serialized units ---------------------------------- */

export async function addSerializedUnits(inputs: NewSerializedUnit[], branchId: string): Promise<SerializedUnit[]> {
  await assertNoDuplicateIdentifiers(inputs.map((input) => ({
    imei_1: input.imei_1,
    imei_2: input.imei_2,
    serial_number: input.serial_number,
  })));
  const units: SerializedUnit[] = inputs.map((input) => ({
    ...input,
    id: uuid(),
    status: 'in_stock',
    branch_id: branchId,
    created_at: nowIso(),
    updated_at: nowIso(),
  }));
  await db.transaction('rw', [db.serialized_units, db.sync_queue], async () => {
    await db.serialized_units.bulkPut(units);
    for (const unit of units) {
      await enqueue('serialized_unit', 'create', { ...unit });
    }
  });
  return units;
}

interface UnitIdentifiers {
  imei_1: string;
  imei_2?: string;
  serial_number?: string;
}

// Rejects any identifier already used by another unit in this tenant's local DB,
// and any duplicate within the same batch.
export async function assertNoDuplicateIdentifiers(batch: UnitIdentifiers[]): Promise<void> {
  const norm = (value: string | undefined): string => (value ?? '').trim().toLowerCase();
  const imei1s = batch.map((u) => norm(u.imei_1)).filter(Boolean);
  const imei2s = batch.map((u) => norm(u.imei_2)).filter(Boolean);
  const serials = batch.map((u) => norm(u.serial_number)).filter(Boolean);

  const seen = new Set<string>();
  for (const identifier of [...imei1s, ...imei2s, ...serials]) {
    if (seen.has(identifier)) throw new UchPosError(`Duplicate identifier in this batch: ${identifier}`);
    seen.add(identifier);
  }

  const existing = new Set<string>();
  if (imei1s.length > 0) {
    for (const unit of await db.serialized_units.where('imei_1').anyOf(imei1s).toArray()) {
      existing.add(norm(unit.imei_1));
    }
  }
  if (imei2s.length > 0) {
    for (const unit of await db.serialized_units.where('imei_2').anyOf(imei2s).toArray()) {
      existing.add(norm(unit.imei_2));
    }
  }
  if (serials.length > 0) {
    for (const unit of await db.serialized_units.where('serial_number').anyOf(serials).toArray()) {
      existing.add(norm(unit.serial_number));
    }
  }
  const clash = [...imei1s, ...imei2s, ...serials].find((identifier) => existing.has(identifier));
  if (clash) throw new UchPosError(`Duplicate IMEI/serial: ${clash} is already in inventory`);
}

export async function updateSerializedUnit(id: string, patch: Partial<SerializedUnit>): Promise<void> {
  await db.transaction('rw', [db.serialized_units, db.sync_queue], async () => {
    const unit = await db.serialized_units.get(id);
    if (!unit) throw new UchPosError('Device not found');
    const updated = { ...unit, ...patch, id, updated_at: nowIso() };
    await db.serialized_units.put(updated);
    await enqueue('serialized_unit', 'update', { ...updated });
  });
}

export async function deleteSerializedUnit(id: string): Promise<void> {
  // Only allowed for units that were never sold and never synced out as stock.
  await db.transaction('rw', [db.serialized_units, db.sync_queue], async () => {
    const unit = await db.serialized_units.get(id);
    if (!unit) return;
    if (unit.status !== 'in_stock') throw new UchPosError('Only in-stock devices can be removed');
    const pending = await db.sync_queue
      .where('entity_type')
      .equals('serialized_unit')
      .and((e) => (e.payload as { id?: string }).id === id && e.status !== 'synced')
      .count();
    if (pending > 0) throw new UchPosError('This device has unsynced changes; sync first');
    await db.serialized_units.delete(id);
  });
}

/* ---------------------------------- accessories (products) ---------------------------------- */

export async function createProduct(input: NewProduct, branchId: string): Promise<Product> {
  const ts = nowIso();
  const product: Product = { ...input, id: uuid(), branch_id: branchId, created_at: ts, updated_at: ts };
  await db.transaction('rw', [db.products, db.sync_queue], async () => {
    await db.products.put(product);
    await enqueue('product', 'create', { ...product });
  });
  return product;
}

export async function updateProduct(id: string, patch: Partial<Product>): Promise<void> {
  await db.transaction('rw', [db.products, db.sync_queue], async () => {
    const product = await db.products.get(id);
    if (!product) throw new UchPosError('Product not found');
    const updated = { ...product, ...patch, id, updated_at: nowIso() };
    await db.products.put(updated);
    // The server ignores quantity_on_hand on updates: quantities only change via ledger deltas.
    await enqueue('product', 'update', { ...updated });
  });
}

export async function adjustStock(
  productId: string,
  change: number,
  reason: StockLedgerEntry['reason'],
  branchId: string,
  reference?: string,
): Promise<void> {
  await db.transaction('rw', [db.products, db.stock_ledger, db.sync_queue], async () => {
    const product = await db.products.get(productId);
    if (!product) throw new UchPosError('Product not found');
    const next = round2(product.quantity_on_hand + change);
    if (next < 0) throw new UchPosError('Adjustment would make stock negative');
    await db.products.put({ ...product, quantity_on_hand: next, updated_at: nowIso() });
    const entry: StockLedgerEntry = {
      id: uuid(),
      product_id: productId,
      change,
      reason,
      reference,
      branch_id: branchId,
      created_at: nowIso(),
    };
    await db.stock_ledger.put(entry);
    await enqueue('stock_ledger', 'adjust', { ...entry });
  });
}

/* ---------------------------------- stock transfers ---------------------------------- */

export interface NewTransferInput {
  from_branch_id: string;
  from_branch_name: string;
  to_branch_id: string;
  to_branch_name: string;
  items: TransferItem[];
  notes?: string;
  createdBy: string;
  createdByName: string;
}

function transferReference(): string {
  const stamp = localDateKey().replace(/-/g, '');
  const rand = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `TRF-${stamp}-${rand}`;
}

export async function createTransfer(input: NewTransferInput): Promise<Transfer> {
  if (input.items.length === 0) throw new UchPosError('Transfer has no items');
  const ts = nowIso();
  const transfer: Transfer = {
    id: uuid(),
    reference: transferReference(),
    from_branch_id: input.from_branch_id,
    from_branch_name: input.from_branch_name,
    to_branch_id: input.to_branch_id,
    to_branch_name: input.to_branch_name,
    items: input.items,
    status: 'pending',
    notes: input.notes,
    created_by: input.createdBy,
    created_by_name: input.createdByName,
    created_at: ts,
    updated_at: ts,
  };
  await db.transaction(
    'rw',
    [db.transfers, db.serialized_units, db.products, db.stock_ledger, db.sync_queue],
    async () => {
      const ledgerEntries: StockLedgerEntry[] = [];
      for (const item of input.items) {
        if (item.type === 'serialized') {
          const unit = await db.serialized_units.get(item.entity_id);
          if (!unit) throw new UchPosError(`Device not found: ${item.serial_or_sku}`);
          if (unit.status !== 'in_stock') {
            throw new UchPosError(`Device ${item.serial_or_sku} is not in stock (status: ${unit.status})`);
          }
          const updated = { ...unit, status: 'reserved' as const, updated_at: ts };
          await db.serialized_units.put(updated);
          await enqueue('serialized_unit', 'update', { ...updated });
        } else {
          const product = await db.products.get(item.entity_id);
          if (!product) throw new UchPosError(`Product not found: ${item.name}`);
          if (product.quantity_on_hand < item.qty) {
            throw new UchPosError(`Not enough stock for ${item.name} (have ${product.quantity_on_hand})`);
          }
          await db.products.put({
            ...product,
            quantity_on_hand: round2(product.quantity_on_hand - item.qty),
            updated_at: ts,
          });
          ledgerEntries.push({
            id: uuid(),
            product_id: item.entity_id,
            change: -item.qty,
            reason: 'transfer',
            reference: transfer.reference,
            transfer_id: transfer.id,
            branch_id: input.from_branch_id,
            created_at: ts,
          });
        }
      }
      for (const entry of ledgerEntries) {
        await db.stock_ledger.put(entry);
        await enqueue('stock_ledger', 'adjust', { ...entry });
      }
      await db.transfers.put(transfer);
      await enqueue('transfer', 'create', { ...transfer });
    },
  );
  return transfer;
}

export async function markTransferInTransit(transferId: string): Promise<void> {
  await db.transaction('rw', [db.transfers, db.sync_queue], async () => {
    const transfer = await db.transfers.get(transferId);
    if (!transfer) throw new UchPosError('Transfer not found');
    if (transfer.status !== 'pending') {
      throw new UchPosError(`Only pending transfers can be marked in transit (status: ${transfer.status})`);
    }
    const next = { ...transfer, status: 'in_transit' as TransferStatus, updated_at: nowIso() };
    await db.transfers.put(next);
    await enqueue('transfer', 'update', { ...next });
  });
}

export async function cancelTransfer(transferId: string): Promise<void> {
  await db.transaction(
    'rw',
    [db.transfers, db.serialized_units, db.products, db.stock_ledger, db.sync_queue],
    async () => {
      const transfer = await db.transfers.get(transferId);
      if (!transfer) throw new UchPosError('Transfer not found');
      if (transfer.status !== 'pending' && transfer.status !== 'in_transit') {
        throw new UchPosError(`Transfer cannot be cancelled (status: ${transfer.status})`);
      }
      const ts = nowIso();
      // Release reserved devices and return accessory stock to the source branch.
      for (const item of transfer.items) {
        if (item.type === 'serialized') {
          const unit = await db.serialized_units.get(item.entity_id);
          if (unit && unit.status === 'reserved') {
            const updated = { ...unit, status: 'in_stock' as const, updated_at: ts };
            await db.serialized_units.put(updated);
            await enqueue('serialized_unit', 'update', { ...updated });
          }
        } else {
          const product = await db.products.get(item.entity_id);
          if (product) {
            await db.products.put({
              ...product,
              quantity_on_hand: round2(product.quantity_on_hand + item.qty),
              updated_at: ts,
            });
            const entry: StockLedgerEntry = {
              id: uuid(),
              product_id: item.entity_id,
              change: item.qty,
              reason: 'transfer',
              reference: `${transfer.reference} (cancelled)`,
              transfer_id: transfer.id,
              branch_id: transfer.from_branch_id,
              created_at: ts,
            };
            await db.stock_ledger.put(entry);
            await enqueue('stock_ledger', 'adjust', { ...entry });
          }
        }
      }
      const updated = { ...transfer, status: 'cancelled' as TransferStatus, updated_at: ts };
      await db.transfers.put(updated);
      await enqueue('transfer', 'update', { ...updated });
    },
  );
}

export async function receiveTransfer(transferId: string, actorId: string, toBranchId: string): Promise<void> {
  await db.transaction(
    'rw',
    [db.transfers, db.serialized_units, db.products, db.stock_ledger, db.sync_queue],
    async () => {
      const transfer = await db.transfers.get(transferId);
      if (!transfer) throw new UchPosError('Transfer not found');
      if (transfer.status !== 'in_transit') {
        throw new UchPosError(`Only in-transit transfers can be received (status: ${transfer.status})`);
      }
      const ts = nowIso();
      for (const item of transfer.items) {
        if (item.type === 'serialized') {
          const unit = await db.serialized_units.get(item.entity_id);
          if (!unit) {
            throw new UchPosError(`Device ${item.serial_or_sku} not found locally — sync first, then receive`);
          }
          const updated = { ...unit, status: 'in_stock' as const, branch_id: toBranchId, updated_at: ts };
          await db.serialized_units.put(updated);
          await enqueue('serialized_unit', 'update', { ...updated });
        } else {
          const product = await db.products.get(item.entity_id);
          if (!product) throw new UchPosError(`Product not found locally — sync first, then receive`);
          await db.products.put({
            ...product,
            quantity_on_hand: round2(product.quantity_on_hand + item.qty),
            updated_at: ts,
          });
          const entry: StockLedgerEntry = {
            id: uuid(),
            product_id: item.entity_id,
            change: item.qty,
            reason: 'transfer',
            reference: transfer.reference,
            transfer_id: transfer.id,
            branch_id: toBranchId,
            created_at: ts,
          };
          await db.stock_ledger.put(entry);
          await enqueue('stock_ledger', 'adjust', { ...entry });
        }
      }
      const updated = {
        ...transfer,
        status: 'received' as TransferStatus,
        received_by: actorId,
        received_at: ts,
        updated_at: ts,
      };
      await db.transfers.put(updated);
      await enqueue('transfer', 'update', { ...updated });
    },
  );
}

/* ---------------------------------- customers ---------------------------------- */

export async function createCustomer(input: NewCustomer): Promise<Customer> {
  const ts = nowIso();
  const customer: Customer = {
    ...input,
    customer_type: input.customer_type ?? 'walk_in',
    credit_limit: round2(input.credit_limit ?? 0),
    id: uuid(),
    created_at: ts,
    updated_at: ts,
  };
  await db.transaction('rw', [db.customers, db.sync_queue], async () => {
    await db.customers.put(customer);
    await enqueue('customer', 'create', { ...customer });
  });
  return customer;
}

export async function updateCustomer(id: string, patch: Partial<Customer>): Promise<void> {
  await db.transaction('rw', [db.customers, db.sync_queue], async () => {
    const customer = await db.customers.get(id);
    if (!customer) throw new UchPosError('Customer not found');
    const updated = { ...customer, ...patch, id, updated_at: nowIso() };
    await db.customers.put(updated);
    await enqueue('customer', 'update', { ...updated });
  });
}

/* ---------------------------------- sales ---------------------------------- */

export async function checkoutSale(input: CheckoutInput): Promise<Sale> {
  if (input.items.length === 0) throw new UchPosError('Cart is empty');
  const customer = input.customerId ? await db.customers.get(input.customerId) : undefined;
  const { subtotal, discountAmount, dispatchFee, total } = computeTotals(
    input.items,
    input.discountType,
    input.discountValue,
    input.dispatchFee,
  );
  const tradeIns = input.tradeIns ?? [];
  const tradeInValue = sumMoney(tradeIns.map((t) => t.agreed_value));
  const paid = sumMoney(input.payments.map((p) => p.amount));
  const outstanding = amountDue(total, paid, tradeInValue);
  const credit = input.credit;
  if (credit) {
    if (!input.customerName?.trim() || !input.customerPhone?.trim()) {
      throw new UchPosError('Credit sales require the customer name and phone number');
    }
    if (outstanding <= 0) {
      throw new UchPosError('Payments already cover the total; no credit is needed');
    }
  } else if (outstanding > 0) {
    throw new UchPosError(`Payment is short: ${outstanding} remaining`);
  }

  const ts = nowIso();
  const settings = await ensureSettings();
  if (tradeIns.length > 0) {
    await assertNoDuplicateIdentifiers(
      tradeIns.map((t) => ({ imei_1: t.imei_1, serial_number: t.serial_number })),
    );
  }
  const tradeInUnits: SerializedUnit[] = tradeIns.map((t) => ({
    id: t.unit_id,
    imei_1: t.imei_1,
    serial_number: t.serial_number,
    brand: t.brand,
    model: t.model,
    storage: t.storage,
    color: t.color,
    condition: t.condition,
    battery_health_pct: t.battery_health_pct ?? null,
    carrier_lock_status: 'Unlocked',
    cost_price: round2(t.agreed_value),
    selling_price: 0,
    warranty_months: 0,
    inspection_notes: t.inspection_notes,
    status: 'trade_in_pending_check',
    trade_in_at: ts,
    trade_in_customer: t.customer_name,
    branch_id: input.branchId,
    created_at: ts,
    updated_at: ts,
  }));

  const creditAccountId = credit ? uuid() : undefined;
  // The receipt belongs to whichever drawer was open when it was rung up. Resolved here instead of
  // at the call sites so no checkout path can produce an unreconcilable sale; an explicit id lets a
  // caller pin the row to a shift that has since been reopened.
  const shiftId = input.shiftId ?? (await currentOpenShift(input.soldBy))?.id;
  // A delivery is only stamped when the cashier actually picked a rider or typed an address —
  // otherwise every counter sale would grow a "pending dispatch" row nobody meant to create.
  const delivery = input.delivery;
  const hasDelivery = Boolean(delivery && (delivery.riderId || delivery.riderName || delivery.deliveryAddress));
  const podOn = Boolean(hasDelivery && delivery?.paymentOnDelivery);
  const deliveryFields: Partial<Sale> = hasDelivery
    ? {
        delivery_status: 'pending_dispatch',
        ...(delivery!.riderId ? { rider_id: delivery!.riderId } : {}),
        ...(delivery!.riderName?.trim() ? { rider_name: delivery!.riderName.trim() } : {}),
        ...(delivery!.riderPhone?.trim() ? { rider_phone: delivery!.riderPhone.trim() } : {}),
        ...(delivery!.deliveryAddress?.trim()
          ? { delivery_address: delivery!.deliveryAddress.trim() }
          : customer?.delivery_address
            ? { delivery_address: customer.delivery_address }
            : {}),
        ...(podOn
          ? {
              payment_on_delivery: true,
              pod_amount_due: podAmountDue({
                subtotal,
                discountAmount,
                paid: round2(paid + tradeInValue),
                override: delivery!.podAmountDue,
              }),
              pod_settled: false,
            }
          : {}),
      }
    : {};
  const sale: Sale = {
    id: uuid(),
    receipt_no: receiptNo(input.branchId),
    items: input.items,
    subtotal,
    discount_type: input.discountType,
    discount_value: input.discountValue,
    discount_amount: discountAmount,
    total,
    payments: [
      ...(tradeInValue > 0 ? [{ method: 'Trade-In Credit' as const, amount: tradeInValue }] : []),
      ...input.payments.map((p) => ({ ...p, amount: round2(p.amount) })),
    ],
    customer_id: input.customerId,
    customer_name: input.customerName,
    ...(input.customerType || customer?.customer_type
      ? { customer_type: input.customerType ?? customer?.customer_type }
      : {}),
    ...(input.priceTier || customer?.default_price_tier
      ? { price_tier: input.priceTier ?? customer?.default_price_tier }
      : {}),
    ...(customer?.company_name ? { company_name: customer.company_name } : {}),
    ...(customer?.tax_reg_no ? { customer_tax_reg_no: customer.tax_reg_no } : {}),
    ...(customer?.delivery_address ? { delivery_address: customer.delivery_address } : {}),
    ...(dispatchFee > 0 ? { dispatch_fee: dispatchFee } : {}),
    ...(dispatchFee > 0 && delivery?.dispatchFeePayer
      ? { dispatch_fee_payer: delivery.dispatchFeePayer }
      : {}),
    ...deliveryFields,
    sold_by: input.soldBy,
    sold_by_name: input.soldByName,
    branch_id: input.branchId,
    status: 'completed',
    ...(shiftId ? { shift_id: shiftId } : {}),
    ...(input.approval
      ? {
          approved_by: input.approval.managerId,
          approved_by_name: input.approval.managerName,
          ...(input.overrideReason?.trim() ? { override_reason: input.overrideReason.trim() } : {}),
        }
      : {}),
    trade_ins: tradeIns.length > 0 ? tradeIns : undefined,
    ...(creditAccountId ? { credit_account_id: creditAccountId } : {}),
    currency_code: settings.currency_code ?? 'NGN',
    currency_symbol: settings.currency_symbol || '₦',
    currency_decimal_places: settings.currency_decimal_places ?? 2,
    created_at: ts,
    updated_at: ts,
  };

  const creditAccount: CreditAccount | undefined = credit
    ? {
        id: creditAccountId as string,
        sale_id: sale.id,
        customer_id: input.customerId,
        customer_name: (input.customerName ?? '').trim(),
        customer_phone: (input.customerPhone ?? '').trim(),
        total_amount: total,
        down_payment_amount: round2(total - outstanding),
        waived_amount: 0,
        remaining_balance: outstanding,
        installment_plan: credit.installmentPlan,
        due_date: credit.dueDate,
        payment_status: 'partial',
        created_by: input.soldBy,
        created_by_name: input.soldByName,
        branch_id: input.branchId,
        currency_code: settings.currency_code ?? 'NGN',
        currency_symbol: settings.currency_symbol || '₦',
        created_at: ts,
        updated_at: ts,
      }
    : undefined;

  await db.transaction(
    'rw',
    [db.sales, db.serialized_units, db.products, db.stock_ledger, db.credit_accounts, db.sync_queue],
    async () => {
      for (const unit of tradeInUnits) {
        await db.serialized_units.put(unit);
      }
      const ledgerEntries: StockLedgerEntry[] = [];
      for (const item of input.items) {
        if (item.type === 'serialized') {
          const unit = await db.serialized_units.get(item.entity_id);
          if (!unit) throw new UchPosError(`Device not found: ${item.serial_or_sku}`);
          if (unit.status !== 'in_stock') {
            throw new UchPosError(`Device ${item.serial_or_sku} is not in stock (status: ${unit.status})`);
          }
          await db.serialized_units.put({
            ...unit,
            status: 'sold',
            sale_id: sale.id,
            sold_at: ts,
            updated_at: ts,
          });
        } else {
          const product = await db.products.get(item.entity_id);
          if (!product) throw new UchPosError(`Product not found: ${item.name}`);
          if (product.quantity_on_hand < item.qty && !(settings.allow_negative_stock ?? false)) {
            throw new UchPosError(
              `Not enough stock for ${item.name} (have ${product.quantity_on_hand}). Negative stock is disabled in Settings → Retail & Safety.`,
            );
          }
          await db.products.put({
            ...product,
            quantity_on_hand: round2(product.quantity_on_hand - item.qty),
            updated_at: ts,
          });
          ledgerEntries.push({
            id: uuid(),
            product_id: item.entity_id,
            change: -item.qty,
            reason: 'sale',
            reference: sale.receipt_no,
            sale_id: sale.id,
            branch_id: input.branchId,
            created_at: ts,
          });
        }
      }
      for (const entry of ledgerEntries) {
        await db.stock_ledger.put(entry);
      }
      await db.sales.put(sale);
      if (creditAccount) {
        await db.credit_accounts.put(creditAccount);
      }
      await enqueue('sale', 'create', {
        sale: { ...sale },
        ledger_entries: ledgerEntries,
        trade_in_units: tradeInUnits,
        ...(creditAccount ? { credit_account: { ...creditAccount } } : {}),
      });
    },
  );
  return sale;
}

export interface SaleSignatureInput {
  /** PNG/WebP data URL from the pad, or empty when the customer typed their name instead. */
  customer_signature?: string;
  customer_signed_at?: string;
  customer_signed_name?: string;
}

/**
 * Stamps an acceptance mark onto a finished sale. This rides its own `sale_signature` entity rather
 * than `sale`/`update` because that path is built for returns: the server handler zeroes a credit
 * balance and flips the account to `returned`, so a signature sent through it would silently write off
 * a debt. The handler below only ever sets the three acceptance fields.
 */
export async function updateSaleSignature(saleId: string, input: SaleSignatureInput): Promise<Sale> {
  const sale = await db.sales.get(saleId);
  if (!sale) throw new UchPosError('Sale not found');
  const ts = nowIso();
  const updated: Sale = {
    ...sale,
    customer_signature: input.customer_signature ?? '',
    customer_signed_at: input.customer_signed_at ?? ts,
    customer_signed_name: input.customer_signed_name ?? '',
    updated_at: ts,
  };
  await db.transaction('rw', [db.sales, db.sync_queue], async () => {
    await db.sales.put(updated);
    await enqueue('sale_signature', 'update', {
      sale_id: updated.id,
      receipt_no: updated.receipt_no,
      customer_signature: updated.customer_signature,
      customer_signed_at: updated.customer_signed_at,
      customer_signed_name: updated.customer_signed_name,
    });
  });
  return updated;
}

export interface SaleDeliveryPatch {
  rider_id?: string;
  rider_name?: string;
  rider_phone?: string;
  delivery_status?: DeliveryStatus;
  delivery_address?: string;
  payment_on_delivery?: boolean;
  pod_amount_due?: number;
  pod_settled?: boolean;
  pod_recipient?: string;
  pod_signature?: string;
  pod_note?: string;
  pod_photo?: string;
  pod_by?: string;
  pod_by_name?: string;
  delivery_archived?: boolean;
}

/**
 * Walks a sale down the dispatch chain. This is its own `sale_delivery` entity rather than
 * `sale`/`update` because that path is the returns handler — it replaces the whole document, so a
 * status change pushed from one till would erase a proof-of-delivery signature captured on another.
 */
export async function updateSaleDelivery(
  saleId: string,
  patch: SaleDeliveryPatch,
): Promise<Sale> {
  const sale = await db.sales.get(saleId);
  if (!sale) throw new UchPosError('Sale not found');
  const ts = nowIso();
  const status = patch.delivery_status ?? sale.delivery_status ?? 'pending_dispatch';
  const updated: Sale = {
    ...sale,
    ...patch,
    delivery_status: status,
    ...(status === 'pending_dispatch' || sale.dispatched_at ? {} : { dispatched_at: ts }),
    ...(status === 'delivered' && !sale.delivered_at ? { delivered_at: ts } : {}),
    updated_at: ts,
  };
  await db.transaction('rw', [db.sales, db.sync_queue], async () => {
    await db.sales.put(updated);
    await enqueue('sale_delivery', 'update', {
      sale_id: updated.id,
      receipt_no: updated.receipt_no,
      rider_id: updated.rider_id,
      rider_name: updated.rider_name,
      rider_phone: updated.rider_phone,
      delivery_status: updated.delivery_status,
      delivery_address: updated.delivery_address,
      payment_on_delivery: updated.payment_on_delivery ?? false,
      pod_amount_due: updated.pod_amount_due,
      pod_settled: updated.pod_settled ?? false,
      pod_recipient: updated.pod_recipient,
      pod_signature: updated.pod_signature,
      pod_note: updated.pod_note,
      pod_photo: updated.pod_photo,
      pod_by: updated.pod_by,
      pod_by_name: updated.pod_by_name,
      dispatched_at: updated.dispatched_at,
      delivered_at: updated.delivered_at,
      // Deliberately not `?? false`: a parcel nobody ever archived must send no key at all, or every
      // unrelated status tap from a second till would write false over an archive that till has not
      // pulled yet and quietly un-hide what the owner just cleared away.
      delivery_archived: updated.delivery_archived,
      updated_at: ts,
    });
  });
  return updated;
}

export interface RestockSpec {
  unit_id: string;
  new_status: 'in_stock' | 'returned' | 'damaged';
}

export interface ReturnContext {
  /** Who keyed the PIN when the actor could not authorise a refund alone. */
  approval?: ManagerApproval;
  reason?: string;
  actorName?: string;
  /** Set by `voidSale`: marks the receipt cancelled, not merely partly returned. */
  voidReceipt?: boolean;
}

export async function returnSale(
  saleId: string,
  returnedItems: ReturnedItem[],
  restockTargets: RestockSpec[],
  actorId: string,
  branchId: string,
  context: ReturnContext = {},
): Promise<void> {
  const ts = nowIso();
  await db.transaction(
    'rw',
    [db.sales, db.serialized_units, db.products, db.stock_ledger, db.credit_accounts, db.sync_queue],
    async () => {
      const sale = await db.sales.get(saleId);
      if (!sale) throw new UchPosError('Sale not found');
      if (sale.status === 'returned') throw new UchPosError('Sale was already returned');

      const ledgerEntries: StockLedgerEntry[] = [];
      const restockUnits: RestockSpec[] = [];
      const targetByUnit = new Map(restockTargets.map((t) => [t.unit_id, t.new_status]));

      for (const item of returnedItems) {
        if (item.type === 'serialized') {
          const unit = await db.serialized_units.get(item.entity_id);
          if (!unit) throw new UchPosError(`Device not found: ${item.serial_or_sku}`);
          const newStatus = targetByUnit.get(item.entity_id);
          if (newStatus) {
            await db.serialized_units.put({ ...unit, status: newStatus, updated_at: ts });
            restockUnits.push({ unit_id: item.entity_id, new_status: newStatus });
          }
        } else {
          const product = await db.products.get(item.entity_id);
          if (!product) throw new UchPosError(`Product not found: ${item.name}`);
          await db.products.put({
            ...product,
            quantity_on_hand: round2(product.quantity_on_hand + item.qty),
            updated_at: ts,
          });
          ledgerEntries.push({
            id: uuid(),
            product_id: item.entity_id,
            change: item.qty,
            reason: 'return',
            reference: sale.receipt_no,
            sale_id: sale.id,
            branch_id: branchId,
            created_at: ts,
          });
        }
      }

      for (const entry of ledgerEntries) {
        await db.stock_ledger.put(entry);
      }
      const updatedSale: Sale = {
        ...sale,
        status: 'returned',
        returned_items: returnedItems,
        returned_at: ts,
        returned_by: actorId,
        ...(context.approval
          ? {
              approved_by: context.approval.managerId,
              approved_by_name: context.approval.managerName,
            }
          : {}),
        ...(context.reason?.trim() ? { override_reason: context.reason.trim() } : {}),
        ...(context.voidReceipt
          ? {
              voided: true,
              voided_at: ts,
              voided_by: actorId,
              voided_by_name: context.actorName ?? '',
              void_reason: context.reason?.trim() ?? '',
            }
          : {}),
        updated_at: ts,
      };
      await db.sales.put(updatedSale);
      if (sale.credit_account_id) {
        const account = await db.credit_accounts.get(sale.credit_account_id);
        if (account && account.payment_status !== 'returned') {
          await db.credit_accounts.put({
            ...account,
            remaining_balance: 0,
            payment_status: 'returned',
            updated_at: ts,
          });
        }
      }
      await enqueue('sale', 'update', {
        sale: { ...updatedSale },
        restock_units: restockUnits,
        ledger_entries: ledgerEntries,
      });
    },
  );
}

/**
 * Cancels a receipt outright: every line comes back at full quantity and the goods restock.
 *
 * This deliberately reuses the returns path instead of adding a `voided` value to `Sale['status']`.
 * Every revenue query in the app deducts only `status === 'returned'`, so a fifth status would keep
 * a cancelled sale inside takings while the drawer still shows the refund.
 */
export async function voidSale(
  saleId: string,
  input: {
    actorId: string;
    actorName?: string;
    branchId: string;
    reason?: string;
    approval?: ManagerApproval;
  },
): Promise<number> {
  const sale = await db.sales.get(saleId);
  if (!sale) throw new UchPosError('Sale not found');
  if (sale.status === 'returned') throw new UchPosError('Sale was already returned or voided');
  const lines = sale.items.map((item) => ({ entity_id: item.entity_id, qty: item.qty, restocked: true }));
  const { refund } = returnRefund(sale, lines);
  const returnedItems: ReturnedItem[] = sale.items.map((item) => ({
    entity_id: item.entity_id,
    type: item.type,
    name: item.name,
    serial_or_sku: item.serial_or_sku,
    qty: item.qty,
    refund_amount: refund,
    restocked: true,
  }));
  const restockTargets: RestockSpec[] = sale.items
    .filter((item) => item.type === 'serialized')
    .map((item) => ({ unit_id: item.entity_id, new_status: 'in_stock' as const }));
  await returnSale(saleId, returnedItems, restockTargets, input.actorId, input.branchId, {
    approval: input.approval,
    reason: input.reason,
    actorName: input.actorName,
    voidReceipt: true,
  });
  return refund;
}

/* ---------------------------------- credit / installments ---------------------------------- */

export interface RecordPaymentInput {
  accountId: string;
  amount: number;
  method: string;
  receivedBy: string;
  receivedByName?: string;
  branchId: string;
}

export async function recordCreditPayment(input: RecordPaymentInput): Promise<CreditPayment> {
  const ts = nowIso();
  const payment: CreditPayment = {
    id: uuid(),
    account_id: input.accountId,
    amount: round2(input.amount),
    method: input.method,
    received_by: input.receivedBy,
    received_by_name: input.receivedByName,
    branch_id: input.branchId,
    created_at: ts,
  };
  await db.transaction('rw', [db.credit_accounts, db.credit_payments, db.sync_queue], async () => {
    const account = await db.credit_accounts.get(input.accountId);
    if (!account) throw new UchPosError('Credit account not found');
    if (account.payment_status === 'paid_off') throw new UchPosError('This credit is already paid off');
    if (account.payment_status === 'returned') throw new UchPosError('This credit was closed by a return');
    if (payment.amount <= 0) throw new UchPosError('Payment amount must be greater than zero');
    // Mirror the server-side recompute: remaining = total - down - waived - sum(payments).
    const existing = await db.credit_payments.where('account_id').equals(input.accountId).toArray();
    const paid = round2(existing.reduce((sum, p) => sum + p.amount, 0) + payment.amount);
    const remaining = Math.max(0, round2(account.total_amount - account.down_payment_amount - (account.waived_amount ?? 0) - paid));
    await db.credit_payments.put(payment);
    await db.credit_accounts.put({
      ...account,
      remaining_balance: remaining,
      payment_status: remaining <= 0 ? 'paid_off' : 'partial',
      updated_at: ts,
    });
    await enqueue('credit_payment', 'create', { ...payment });
  });
  return payment;
}

export interface UpdateCreditTermsInput {
  installment_plan?: InstallmentPlan;
  due_date?: string;
  waived_amount?: number;
  waive_reason?: string;
}

export async function updateCreditAccount(id: string, patch: UpdateCreditTermsInput): Promise<void> {
  await db.transaction('rw', [db.credit_accounts, db.sync_queue], async () => {
    const account = await db.credit_accounts.get(id);
    if (!account) throw new UchPosError('Credit account not found');
    const waived = patch.waived_amount !== undefined ? round2(patch.waived_amount) : (account.waived_amount ?? 0);
    const existing = await db.credit_payments.where('account_id').equals(id).toArray();
    const paid = round2(existing.reduce((sum, p) => sum + p.amount, 0));
    const remaining = Math.max(0, round2(account.total_amount - account.down_payment_amount - waived - paid));
    const updated: CreditAccount = {
      ...account,
      ...(patch.installment_plan ? { installment_plan: patch.installment_plan } : {}),
      ...(patch.due_date ? { due_date: patch.due_date } : {}),
      waived_amount: waived,
      remaining_balance: remaining,
      payment_status: remaining <= 0 ? 'paid_off' : 'partial',
      updated_at: nowIso(),
    };
    await db.credit_accounts.put(updated);
    await enqueue('credit_account', 'update', { ...updated, waive_reason: patch.waive_reason ?? '' });
  });
}

/* ---------------------------------- hand-keyed debtors & creditors ---------------------------------- */

export type { ManualCreditorInput, ManualDebtorInput } from '../lib/manualLedger';

export async function addManualDebtor(input: ManualDebtorInput): Promise<CreditAccount> {
  // Read the currency stamps before opening the transaction: db.settings is not part of it.
  const settings = await ensureSettings();
  const account = buildManualReceivable(input, {
    id: uuid(),
    now: nowIso(),
    defaultDueDate: dueInDays(30),
    currencyCode: settings.currency_code ?? 'NGN',
    currencySymbol: settings.currency_symbol || '₦',
  });
  await db.transaction('rw', [db.credit_accounts, db.sync_queue, db.audit_logs], async () => {
    await db.credit_accounts.put(account);
    await enqueue('credit_account', 'create', { ...account });
    await logAudit({
      action: 'manual_debtor_added',
      entity_type: 'credit_account',
      entity_id: account.id,
      after: { customer_name: account.customer_name, amount: account.total_amount, notes: account.notes ?? '' },
      actorId: account.created_by,
      actorName: account.created_by_name ?? '',
    });
  });
  return account;
}

export async function addManualCreditor(input: ManualCreditorInput): Promise<VendorCredit> {
  const record = buildManualCreditor(input, { id: uuid(), now: nowIso() });
  await db.transaction('rw', [db.vendor_credits, db.sync_queue, db.audit_logs], async () => {
    await db.vendor_credits.put(record);
    await enqueue('vendor_credit', 'create', { ...record });
    await logAudit({
      action: 'manual_creditor_added',
      entity_type: 'vendor_credit',
      entity_id: record.id,
      after: { vendor_name: record.vendor_name, amount: Math.abs(record.net_balance), notes: record.notes ?? '' },
      actorId: record.recorded_by,
      actorName: record.recorded_by_name ?? '',
    });
  });
  return record;
}

export function creditAccountDisplayStatus(account: CreditAccount, now: Date = new Date()): 'paid_off' | 'overdue' | 'partial' {
  if (account.payment_status === 'paid_off') return 'paid_off';
  if (account.remaining_balance <= 0) return 'paid_off';
  const due = account.due_date ? new Date(`${account.due_date.slice(0, 10)}T23:59:59`) : null;
  if (due && !Number.isNaN(due.getTime()) && now.getTime() > due.getTime()) return 'overdue';
  return 'partial';
}

/* ---------------------------------- vendor credit & items collected ---------------------------------- */

export interface NewVendorCreditInput {
  vendorName: string;
  vendorPhone: string;
  direction: 'collected_by_us' | 'collected_by_them' | 'swap_both';
  itemWeCollected?: Omit<VendorCollectedItem, 'total_value'>;
  itemTheyCollected?: Omit<VendorCollectedItem, 'total_value'>;
  depositPaid: number;
  dateCollected: string;
  dueDate?: string;
  notes?: string;
  recordedBy: string;
  recordedByName?: string;
  branchId: string;
  addWeCollectedToInventory?: boolean;
  deductTheyCollectedFromInventory?: boolean;
}

export function vendorNetBalance(
  record: Pick<VendorCredit, 'item_we_collected' | 'item_they_collected' | 'amount_paid'>,
): number {
  const they = record.item_they_collected?.total_value ?? 0;
  const we = record.item_we_collected?.total_value ?? 0;
  return round2(they - we - record.amount_paid);
}

export function vendorCreditDisplayStatus(
  record: VendorCredit,
  now: Date = new Date(),
): 'paid' | 'overdue' | 'partial' | 'unpaid' | 'returned' {
  if (record.status === 'returned') return 'returned';
  if (Math.abs(record.net_balance) < 0.005) return 'paid';
  const due = record.due_date ? new Date(`${record.due_date.slice(0, 10)}T23:59:59`) : null;
  if (due && !Number.isNaN(due.getTime()) && now.getTime() > due.getTime()) return 'overdue';
  if (record.amount_paid > 0) return 'partial';
  return 'unpaid';
}

function normalizeCollectedItem(input: Omit<VendorCollectedItem, 'total_value'>): VendorCollectedItem {
  const quantity = input.item_type === 'serialized' ? 1 : Math.max(1, input.quantity);
  const unitValue = input.unit_cost ?? input.unit_price ?? 0;
  return { ...input, quantity, total_value: round2(unitValue * quantity) };
}

async function findProductBySku(sku: string): Promise<Product | undefined> {
  const norm = sku.trim().toLowerCase();
  if (!norm) return undefined;
  const products = await db.products.where('sku').equals(norm).toArray();
  if (products.length > 0) return products[0];
  const all = await db.products.toArray();
  return all.find((p) => p.sku.trim().toLowerCase() === norm);
}

export async function createVendorCredit(input: NewVendorCreditInput): Promise<VendorCredit> {
  const vendorName = input.vendorName.trim();
  const vendorPhone = input.vendorPhone.trim();
  if (!vendorName) throw new UchPosError('Vendor name is required');
  if (!vendorPhone) throw new UchPosError('Vendor phone number is required');

  const itemWe = input.itemWeCollected ? normalizeCollectedItem(input.itemWeCollected) : undefined;
  const itemThey = input.itemTheyCollected ? normalizeCollectedItem(input.itemTheyCollected) : undefined;

  if (input.direction === 'collected_by_us' && !itemWe) {
    throw new UchPosError('"We Collected" requires the item details');
  }
  if (input.direction === 'collected_by_them' && !itemThey) {
    throw new UchPosError('"They Collected" requires the item details');
  }
  if (input.direction === 'swap_both' && (!itemWe || !itemThey)) {
    throw new UchPosError('A swap requires both item sections');
  }
  if (itemWe?.item_type === 'serialized' && !itemWe.imei_1?.trim() && !itemWe.serial_number?.trim()) {
    throw new UchPosError('"We Collected" serialized items need an IMEI or serial number');
  }
  if (itemThey?.item_type === 'accessory' && !itemThey.sku?.trim()) {
    throw new UchPosError('"They Collected" accessories need a SKU to find the product in inventory');
  }

  const ts = nowIso();
  const deposit = round2(Math.max(0, input.depositPaid || 0));
  const record: VendorCredit = {
    id: uuid(),
    branch_id: input.branchId,
    vendor_name: vendorName,
    vendor_phone: vendorPhone,
    direction: input.direction,
    ...(itemWe ? { item_we_collected: itemWe } : {}),
    ...(itemThey ? { item_they_collected: itemThey } : {}),
    deposit_amount: deposit,
    amount_paid: deposit,
    net_balance: 0,
    date_collected: input.dateCollected || ts,
    ...(input.dueDate ? { due_date: input.dueDate } : {}),
    status: 'unpaid',
    ...(input.notes?.trim() ? { notes: input.notes.trim() } : {}),
    recorded_by: input.recordedBy,
    recorded_by_name: input.recordedByName,
    created_at: ts,
    updated_at: ts,
  };
  record.net_balance = vendorNetBalance(record);
  record.status = Math.abs(record.net_balance) < 0.005 ? 'paid' : deposit > 0 ? 'partial' : 'unpaid';

  await db.transaction(
    'rw',
    [db.vendor_credits, db.serialized_units, db.products, db.stock_ledger, db.audit_logs, db.sync_queue],
    async () => {
      // Optional inventory sync: "We Collected" stock enters inventory, "They Collected" stock leaves it.
      if (input.addWeCollectedToInventory && itemWe) {
        if (itemWe.item_type === 'serialized') {
          await assertNoDuplicateIdentifiers([
            {
              imei_1: itemWe.imei_1?.trim() ?? '',
              serial_number: itemWe.serial_number?.trim() ?? '',
            },
          ]);
          const unit: SerializedUnit = {
            id: uuid(),
            imei_1: itemWe.imei_1?.trim() ?? '',
            serial_number: itemWe.serial_number?.trim() ?? '',
            brand: itemWe.brand ?? '',
            model: itemWe.model ?? itemWe.item_name,
            storage: itemWe.storage,
            color: itemWe.color,
            condition: (itemWe.condition || 'Used') as SerializedUnit['condition'],
            battery_health_pct: null,
            carrier_lock_status: 'Unlocked',
            cost_price: round2(itemWe.unit_cost ?? 0),
            selling_price: round2(itemWe.unit_price ?? 0),
            warranty_months: 0,
            inspection_notes: `Vendor credit: ${vendorName}`,
            status: 'in_stock',
            branch_id: input.branchId,
            created_at: ts,
            updated_at: ts,
          };
          await db.serialized_units.put(unit);
          await enqueue('serialized_unit', 'create', { ...unit });
          record.inventory_we = { kind: 'serialized', unit_ids: [unit.id] };
        } else {
          const product = await findProductBySku(itemWe.sku ?? '');
          if (product) {
            await db.products.put({
              ...product,
              quantity_on_hand: round2(product.quantity_on_hand + itemWe.quantity),
              updated_at: ts,
            });
            record.inventory_we = { kind: 'accessory', product_id: product.id, qty: itemWe.quantity };
          } else {
            const product = await createProduct(
              {
                sku: itemWe.sku?.trim() ?? `VC-${record.id.slice(0, 6).toUpperCase()}`,
                name: itemWe.item_name,
                category: 'Accessories',
                compatible_models: [],
                cost_price: round2(itemWe.unit_cost ?? 0),
                selling_price: round2(itemWe.unit_price ?? itemWe.unit_cost ?? 0),
                quantity_on_hand: 0,
                reorder_level: 1,
              },
              input.branchId,
            );
            await db.products.put({
              ...product,
              quantity_on_hand: round2(itemWe.quantity),
              updated_at: ts,
            });
            record.inventory_we = { kind: 'accessory', product_id: product.id, qty: itemWe.quantity };
          }
          const entry: StockLedgerEntry = {
            id: uuid(),
            product_id: record.inventory_we.product_id,
            change: itemWe.quantity,
            reason: 'vendor_credit',
            reference: `Vendor credit: ${vendorName}`,
            branch_id: input.branchId,
            created_at: ts,
          };
          await db.stock_ledger.put(entry);
          await enqueue('stock_ledger', 'adjust', { ...entry });
        }
      }

      if (input.deductTheyCollectedFromInventory && itemThey) {
        if (itemThey.item_type === 'serialized') {
          const query = (itemThey.imei_1?.trim() || itemThey.serial_number?.trim() || '').toLowerCase();
          const unit = await db.serialized_units
            .filter((u) =>
              u.imei_1.toLowerCase() === query ||
              (u.serial_number ?? '').toLowerCase() === query,
            )
            .first();
          if (!unit) throw new UchPosError('Device not found in inventory — sync first, or leave inventory sync off');
          if (unit.status !== 'in_stock') {
            throw new UchPosError(`Device is not in stock (status: ${unit.status})`);
          }
          await db.serialized_units.put({ ...unit, status: 'vendor_credit', updated_at: ts });
          await enqueue('serialized_unit', 'update', { ...unit, status: 'vendor_credit', updated_at: ts });
          record.inventory_they = { kind: 'serialized', unit_ids: [unit.id] };
        } else {
          const product = await findProductBySku(itemThey.sku ?? '');
          if (!product) {
            throw new UchPosError(`Accessory with SKU "${itemThey.sku}" not found in inventory — create it first, or leave inventory sync off`);
          }
          if (product.quantity_on_hand < itemThey.quantity) {
            throw new UchPosError(`Not enough stock for ${itemThey.item_name} (have ${product.quantity_on_hand})`);
          }
          await db.products.put({
            ...product,
            quantity_on_hand: round2(product.quantity_on_hand - itemThey.quantity),
            updated_at: ts,
          });
          const entry: StockLedgerEntry = {
            id: uuid(),
            product_id: product.id,
            change: -itemThey.quantity,
            reason: 'vendor_credit',
            reference: `Vendor credit: ${vendorName}`,
            branch_id: input.branchId,
            created_at: ts,
          };
          await db.stock_ledger.put(entry);
          await enqueue('stock_ledger', 'adjust', { ...entry });
          record.inventory_they = { kind: 'accessory', product_id: product.id, qty: itemThey.quantity };
        }
      }

      await db.vendor_credits.put(record);
      await enqueue('vendor_credit', 'create', { ...record });
      await logAudit({
        action: 'vendor_credit_created',
        entity_type: 'vendor_credit',
        entity_id: record.id,
        after: {
          vendor_name: record.vendor_name,
          direction: record.direction,
          net_balance: record.net_balance,
        },
        actorId: input.recordedBy,
        actorName: input.recordedByName ?? '',
      });
    },
  );
  return record;
}

export interface RecordVendorCreditPaymentInput {
  vendorCreditId: string;
  amount: number;
  direction: 'we_paid_them' | 'they_paid_us';
  method: string;
  reference?: string;
  recordedBy: string;
  recordedByName?: string;
  branchId: string;
}

export async function recordVendorCreditPayment(input: RecordVendorCreditPaymentInput): Promise<VendorCreditPayment> {
  if (!(input.amount > 0)) throw new UchPosError('Payment amount must be greater than zero');
  const ts = nowIso();
  const payment: VendorCreditPayment = {
    id: uuid(),
    vendor_credit_id: input.vendorCreditId,
    amount: round2(input.amount),
    direction: input.direction,
    method: input.method,
    reference: input.reference?.trim() || undefined,
    recorded_by: input.recordedBy,
    recorded_by_name: input.recordedByName,
    branch_id: input.branchId,
    created_at: ts,
  };
  await db.transaction(
    'rw',
    [db.vendor_credits, db.vendor_credit_payments, db.audit_logs, db.sync_queue],
    async () => {
      const record = await db.vendor_credits.get(input.vendorCreditId);
      if (!record) throw new UchPosError('Vendor credit record not found');
      if (record.status === 'returned') throw new UchPosError('This record was closed by a return');
      const existing = await db.vendor_credit_payments.where('vendor_credit_id').equals(input.vendorCreditId).toArray();
      const paid = round2(record.deposit_amount + existing.reduce((sum, p) => sum + p.amount, 0) + payment.amount);
      const updated: VendorCredit = {
        ...record,
        amount_paid: paid,
        net_balance: vendorNetBalance({ ...record, amount_paid: paid }),
        status: Math.abs(vendorNetBalance({ ...record, amount_paid: paid })) < 0.005 ? 'paid' : 'partial',
        updated_at: ts,
      };
      await db.vendor_credit_payments.put(payment);
      await db.vendor_credits.put(updated);
      await enqueue('vendor_credit_payment', 'create', { ...payment });
      await logAudit({
        action: 'vendor_credit_payment',
        entity_type: 'vendor_credit',
        entity_id: record.id,
        after: {
          amount: payment.amount,
          direction: payment.direction,
          method: payment.method,
          net_balance: updated.net_balance,
        },
        actorId: input.recordedBy,
        actorName: input.recordedByName ?? '',
      });
    },
  );
  return payment;
}

export async function markVendorCreditReturned(recordId: string, actorId: string, actorName: string): Promise<void> {
  const ts = nowIso();
  await db.transaction(
    'rw',
    [db.vendor_credits, db.serialized_units, db.products, db.stock_ledger, db.audit_logs, db.sync_queue],
    async () => {
      const record = await db.vendor_credits.get(recordId);
      if (!record) throw new UchPosError('Vendor credit record not found');
      if (record.status === 'returned') throw new UchPosError('Record is already marked returned');

      // Reverse any inventory actions so stock levels match reality again.
      if (record.inventory_we) {
        if (record.inventory_we.kind === 'serialized') {
          for (const unitId of record.inventory_we.unit_ids ?? []) {
            const unit = await db.serialized_units.get(unitId);
            if (unit && unit.status === 'in_stock') {
              await db.serialized_units.delete(unitId);
              await db.sync_queue.where('entity_type').equals('serialized_unit').and(
                (e) => (e.payload as { id?: string }).id === unitId,
              ).delete();
            }
          }
        } else if (record.inventory_we.product_id) {
          const product = await db.products.get(record.inventory_we.product_id);
          if (product) {
            const qty = Math.min(record.inventory_we.qty ?? 0, product.quantity_on_hand);
            if (qty > 0) {
              await db.products.put({
                ...product,
                quantity_on_hand: round2(product.quantity_on_hand - qty),
                updated_at: ts,
              });
              const entry: StockLedgerEntry = {
                id: uuid(),
                product_id: product.id,
                change: -qty,
                reason: 'vendor_credit',
                reference: `Vendor credit ${record.id.slice(0, 8)} returned`,
                branch_id: record.branch_id,
                created_at: ts,
              };
              await db.stock_ledger.put(entry);
              await enqueue('stock_ledger', 'adjust', { ...entry });
            }
          }
        }
      }
      if (record.inventory_they) {
        if (record.inventory_they.kind === 'serialized') {
          for (const unitId of record.inventory_they.unit_ids ?? []) {
            const unit = await db.serialized_units.get(unitId);
            if (unit && unit.status === 'vendor_credit') {
              await db.serialized_units.put({ ...unit, status: 'in_stock', updated_at: ts });
              await enqueue('serialized_unit', 'update', { ...unit, status: 'in_stock', updated_at: ts });
            }
          }
        } else if (record.inventory_they.product_id) {
          const product = await db.products.get(record.inventory_they.product_id);
          if (product) {
            await db.products.put({
              ...product,
              quantity_on_hand: round2(product.quantity_on_hand + (record.inventory_they.qty ?? 0)),
              updated_at: ts,
            });
            const entry: StockLedgerEntry = {
              id: uuid(),
              product_id: product.id,
              change: record.inventory_they.qty ?? 0,
              reason: 'vendor_credit',
              reference: `Vendor credit ${record.id.slice(0, 8)} returned`,
              branch_id: record.branch_id,
              created_at: ts,
            };
            await db.stock_ledger.put(entry);
            await enqueue('stock_ledger', 'adjust', { ...entry });
          }
        }
      }

      const updated: VendorCredit = { ...record, status: 'returned', updated_at: ts };
      await db.vendor_credits.put(updated);
      await enqueue('vendor_credit', 'update', { ...updated });
      await logAudit({
        action: 'vendor_credit_returned',
        entity_type: 'vendor_credit',
        entity_id: record.id,
        before: { status: record.status, net_balance: record.net_balance },
        after: { status: 'returned' },
        actorId,
        actorName,
      });
    },
  );
}

/* ---------------------------------- repairs & job tickets ---------------------------------- */

export function repairTicketBalance(
  ticket: Pick<RepairTicket, 'estimated_total' | 'deposit_paid' | 'payments'>,
): number {
  const finalPaid = (ticket.payments ?? [])
    .filter((p) => p.kind === 'final')
    .reduce((sum, p) => sum + p.amount, 0);
  return round2(Math.max(0, round2(ticket.estimated_total) - round2(ticket.deposit_paid) - finalPaid));
}

export async function nextRepairTicketNumber(): Promise<string> {
  const tickets = await db.repair_tickets.toArray();
  let max = 1000;
  for (const ticket of tickets) {
    const match = /REP-(\d+)/.exec(ticket.ticket_number ?? '');
    if (match) max = Math.max(max, parseInt(match[1], 10));
  }
  return `REP-${max + 1}`;
}

async function deductRepairPart(
  ticketNumber: string,
  part: RepairPartUsed,
  branchId: string,
  ts: string,
): Promise<void> {
  if (!part.product_id) return;
  const product = await db.products.get(part.product_id);
  if (!product) throw new UchPosError(`Part "${part.name}" not found in inventory`);
  if (product.quantity_on_hand < part.quantity) {
    throw new UchPosError(
      `Not enough stock for part "${part.name}" (have ${product.quantity_on_hand}, need ${part.quantity})`,
    );
  }
  await db.products.put({
    ...product,
    quantity_on_hand: round2(product.quantity_on_hand - part.quantity),
    updated_at: ts,
  });
  const entry: StockLedgerEntry = {
    id: uuid(),
    product_id: product.id,
    change: -part.quantity,
    reason: 'repair',
    reference: `Repair ${ticketNumber}`,
    branch_id: branchId,
    created_at: ts,
  };
  await db.stock_ledger.put(entry);
  await enqueue('stock_ledger', 'adjust', { ...entry });
}

async function restoreRepairPart(
  ticketNumber: string,
  part: RepairPartUsed,
  branchId: string,
  ts: string,
): Promise<void> {
  if (!part.product_id) return;
  const product = await db.products.get(part.product_id);
  if (!product) return;
  await db.products.put({
    ...product,
    quantity_on_hand: round2(product.quantity_on_hand + part.quantity),
    updated_at: ts,
  });
  const entry: StockLedgerEntry = {
    id: uuid(),
    product_id: product.id,
    change: part.quantity,
    reason: 'repair',
    reference: `Repair ${ticketNumber} — part returned`,
    branch_id: branchId,
    created_at: ts,
  };
  await db.stock_ledger.put(entry);
  await enqueue('stock_ledger', 'adjust', { ...entry });
}

export interface NewRepairTicketInput {
  customerId?: string;
  customerName: string;
  customerPhone: string;
  deviceType: RepairTicket['device_type'];
  brand: string;
  model: string;
  color?: string;
  imeiOrSerial?: string;
  devicePasscodeNote?: string;
  faultDescription: string;
  accessoriesLeft?: string;
  preExistingConditions?: string;
  assignedTechnician?: string;
  parts: RepairPartUsed[];
  laborCost: number;
  estimatedTotal: number;
  depositPayments: Payment[];
  warrantyDays: number;
  estimatedReadyDate?: string;
  receivedBy: string;
  receivedByName?: string;
  branchId: string;
}

export async function createRepairTicket(input: NewRepairTicketInput): Promise<RepairTicket> {
  const customerName = input.customerName.trim();
  const customerPhone = input.customerPhone.trim();
  if (!customerName) throw new UchPosError('Customer name is required');
  if (!customerPhone) throw new UchPosError('Customer phone number is required');
  if (!input.faultDescription.trim()) throw new UchPosError('Fault description is required');
  if (!input.brand.trim() || !input.model.trim()) throw new UchPosError('Brand and model are required');

  const ts = nowIso();
  const depositPayments: RepairPayment[] = input.depositPayments
    .filter((p) => p.amount > 0)
    .map((p) => ({
      id: uuid(),
      kind: 'deposit' as const,
      method: p.method,
      amount: round2(p.amount),
      recorded_by: input.receivedBy,
      recorded_by_name: input.receivedByName,
      created_at: ts,
    }));
  const depositPaid = round2(depositPayments.reduce((sum, p) => sum + p.amount, 0));

  let ticket!: RepairTicket;
  await db.transaction(
    'rw',
    [db.repair_tickets, db.products, db.stock_ledger, db.audit_logs, db.sync_queue],
    async () => {
      const ticketNumber = await nextRepairTicketNumber();
      ticket = {
        id: uuid(),
        ticket_number: ticketNumber,
        branch_id: input.branchId,
        ...(input.customerId ? { customer_id: input.customerId } : {}),
        customer_name: customerName,
        customer_phone: customerPhone,
        device_type: input.deviceType,
        brand: input.brand.trim(),
        model: input.model.trim(),
        ...(input.color?.trim() ? { color: input.color.trim() } : {}),
        ...(input.imeiOrSerial?.trim() ? { imei_or_serial: input.imeiOrSerial.trim() } : {}),
        ...(input.devicePasscodeNote?.trim()
          ? { device_passcode_note: input.devicePasscodeNote.trim() }
          : {}),
        fault_description: input.faultDescription.trim(),
        ...(input.accessoriesLeft?.trim() ? { accessories_left: input.accessoriesLeft.trim() } : {}),
        ...(input.preExistingConditions?.trim()
          ? { pre_existing_conditions: input.preExistingConditions.trim() }
          : {}),
        ...(input.assignedTechnician?.trim()
          ? { assigned_technician: input.assignedTechnician.trim() }
          : {}),
        parts_used: input.parts,
        labor_cost: round2(input.laborCost || 0),
        estimated_total: round2(input.estimatedTotal || 0),
        deposit_paid: depositPaid,
        payments: depositPayments,
        balance_due: 0,
        status: 'received',
        warranty_days: input.warrantyDays ?? 30,
        date_received: ts,
        ...(input.estimatedReadyDate ? { estimated_ready_date: input.estimatedReadyDate } : {}),
        received_by: input.receivedBy,
        received_by_name: input.receivedByName,
        created_at: ts,
        updated_at: ts,
      };
      ticket.balance_due = repairTicketBalance(ticket);

      for (const part of input.parts) {
        await deductRepairPart(ticketNumber, part, input.branchId, ts);
      }

      await db.repair_tickets.put(ticket);
      await enqueue('repair_ticket', 'create', { ...ticket });
      await logAudit({
        action: 'repair_ticket_created',
        entity_type: 'repair_ticket',
        entity_id: ticket.id,
        after: {
          ticket_number: ticket.ticket_number,
          customer_name: ticket.customer_name,
          device: `${ticket.brand} ${ticket.model}`,
          estimated_total: ticket.estimated_total,
          deposit_paid: ticket.deposit_paid,
        },
        actorId: input.receivedBy,
        actorName: input.receivedByName ?? '',
      });
    },
  );
  return ticket;
}

export async function assignRepairParts(
  ticketId: string,
  parts: RepairPartUsed[],
  actorId: string,
  actorName: string,
): Promise<RepairTicket> {
  let ticket!: RepairTicket;
  await db.transaction(
    'rw',
    [db.repair_tickets, db.products, db.stock_ledger, db.audit_logs, db.sync_queue],
    async () => {
      const current = await db.repair_tickets.get(ticketId);
      if (!current) throw new UchPosError('Repair ticket not found');
      if (current.status === 'cancelled' || current.status === 'picked_up') {
        throw new UchPosError('Cannot add parts to a closed ticket');
      }
      const ts = nowIso();
      for (const part of parts) {
        await deductRepairPart(current.ticket_number, part, current.branch_id, ts);
      }
      ticket = { ...current, parts_used: [...current.parts_used, ...parts], updated_at: ts };
      await db.repair_tickets.put(ticket);
      await enqueue('repair_ticket', 'update', { ...ticket });
      await logAudit({
        action: 'repair_parts_assigned',
        entity_type: 'repair_ticket',
        entity_id: ticketId,
        after: { parts: parts.map((p) => `${p.name} x${p.quantity}`) },
        actorId,
        actorName,
      });
    },
  );
  return ticket;
}

export async function removeRepairPart(
  ticketId: string,
  partIndex: number,
  actorId: string,
  actorName: string,
): Promise<RepairTicket> {
  let ticket!: RepairTicket;
  await db.transaction(
    'rw',
    [db.repair_tickets, db.products, db.stock_ledger, db.audit_logs, db.sync_queue],
    async () => {
      const current = await db.repair_tickets.get(ticketId);
      if (!current) throw new UchPosError('Repair ticket not found');
      if (current.status === 'cancelled' || current.status === 'picked_up') {
        throw new UchPosError('Cannot remove parts from a closed ticket');
      }
      const removed = current.parts_used[partIndex];
      if (!removed) throw new UchPosError('Part not found on this ticket');
      const ts = nowIso();
      await restoreRepairPart(current.ticket_number, removed, current.branch_id, ts);
      const parts_used = current.parts_used.filter((_, index) => index !== partIndex);
      ticket = { ...current, parts_used, updated_at: ts };
      await db.repair_tickets.put(ticket);
      await enqueue('repair_ticket', 'update', { ...ticket });
      await logAudit({
        action: 'repair_part_removed',
        entity_type: 'repair_ticket',
        entity_id: ticketId,
        before: { part: `${removed.name} x${removed.quantity}` },
        actorId,
        actorName,
      });
    },
  );
  return ticket;
}

export interface RepairTicketDetailPatch {
  assigned_technician?: string;
  estimated_total?: number;
  labor_cost?: number;
  estimated_ready_date?: string;
  warranty_days?: number;
  fault_description?: string;
  accessories_left?: string;
  pre_existing_conditions?: string;
}

export async function updateRepairTicketDetails(
  ticketId: string,
  patch: RepairTicketDetailPatch,
  actorId: string,
  actorName: string,
): Promise<RepairTicket> {
  let ticket!: RepairTicket;
  await db.transaction('rw', [db.repair_tickets, db.audit_logs, db.sync_queue], async () => {
    const current = await db.repair_tickets.get(ticketId);
    if (!current) throw new UchPosError('Repair ticket not found');
    if (current.status === 'cancelled' || current.status === 'picked_up') {
      throw new UchPosError('Cannot edit a closed ticket');
    }
    const ts = nowIso();
    ticket = {
      ...current,
      ...patch,
      estimated_total: round2(patch.estimated_total ?? current.estimated_total),
      labor_cost: round2(patch.labor_cost ?? current.labor_cost),
      updated_at: ts,
    };
    ticket.balance_due = repairTicketBalance(ticket);
    await db.repair_tickets.put(ticket);
    await enqueue('repair_ticket', 'update', { ...ticket });
    const priceChanged =
      patch.estimated_total != null || patch.labor_cost != null;
    await logAudit({
      action: priceChanged ? 'repair_price_changed' : 'repair_details_updated',
      entity_type: 'repair_ticket',
      entity_id: ticketId,
      ...(priceChanged
        ? {
            before: {
              estimated_total: current.estimated_total,
              labor_cost: current.labor_cost,
            },
            after: { estimated_total: ticket.estimated_total, labor_cost: ticket.labor_cost },
          }
        : { after: patch }),
      actorId,
      actorName,
    });
  });
  return ticket;
}

export async function updateRepairTicketStatus(
  ticketId: string,
  status: RepairStatus,
  actorId: string,
  actorName: string,
  cancelReason?: string,
): Promise<RepairTicket> {
  let ticket!: RepairTicket;
  await db.transaction(
    'rw',
    [db.repair_tickets, db.products, db.stock_ledger, db.audit_logs, db.sync_queue],
    async () => {
      const current = await db.repair_tickets.get(ticketId);
      if (!current) throw new UchPosError('Repair ticket not found');
      if (current.status === 'picked_up') throw new UchPosError('Ticket is already picked up');
      if (current.status === 'cancelled' && status !== 'cancelled') {
        throw new UchPosError('Cancelled tickets cannot be reopened');
      }
      const ts = nowIso();
      ticket = { ...current, status, updated_at: ts };
      if (status === 'cancelled') {
        for (const part of current.parts_used) {
          await restoreRepairPart(current.ticket_number, part, current.branch_id, ts);
        }
        ticket.cancelled_by = actorId;
        ticket.cancelled_at = ts;
        if (cancelReason?.trim()) ticket.cancel_reason = cancelReason.trim();
        ticket.parts_used = [];
        ticket.balance_due = repairTicketBalance(ticket);
      }
      if (status === 'picked_up' && !ticket.date_picked_up) {
        ticket.date_picked_up = ts;
      }
      await db.repair_tickets.put(ticket);
      await enqueue('repair_ticket', 'update', { ...ticket });
      await logAudit({
        action: status === 'cancelled' ? 'repair_cancelled' : 'repair_status_changed',
        entity_type: 'repair_ticket',
        entity_id: ticketId,
        before: { status: current.status },
        after: { status, ticket_number: current.ticket_number },
        reason: cancelReason ?? '',
        actorId,
        actorName,
      });
    },
  );
  return ticket;
}

export async function collectRepairPayment(
  ticketId: string,
  payments: Payment[],
  actorId: string,
  actorName: string,
): Promise<RepairTicket> {
  const finalPayments = payments.filter((p) => p.amount > 0);
  if (finalPayments.length === 0) throw new UchPosError('Enter at least one payment');
  let ticket!: RepairTicket;
  await db.transaction('rw', [db.repair_tickets, db.audit_logs, db.sync_queue], async () => {
    const current = await db.repair_tickets.get(ticketId);
    if (!current) throw new UchPosError('Repair ticket not found');
    if (current.status === 'picked_up') throw new UchPosError('Ticket is already picked up');
    if (current.status === 'cancelled') throw new UchPosError('Ticket is cancelled');
    const ts = nowIso();
    const newPayments: RepairPayment[] = finalPayments.map((p) => ({
      id: uuid(),
      kind: 'final' as const,
      method: p.method,
      amount: round2(p.amount),
      recorded_by: actorId,
      recorded_by_name: actorName,
      created_at: ts,
    }));
    ticket = {
      ...current,
      payments: [...current.payments, ...newPayments],
      status: 'picked_up',
      date_picked_up: ts,
      updated_at: ts,
    };
    ticket.balance_due = repairTicketBalance(ticket);
    await db.repair_tickets.put(ticket);
    await enqueue('repair_ticket', 'update', { ...ticket });
    await logAudit({
      action: 'repair_payment_collected',
      entity_type: 'repair_ticket',
      entity_id: ticketId,
      before: { balance_due: current.balance_due, status: current.status },
      after: {
        collected: round2(finalPayments.reduce((sum, p) => sum + p.amount, 0)),
        balance_due: ticket.balance_due,
        status: ticket.status,
      },
      actorId,
      actorName,
    });
  });
  return ticket;
}

/* ---------------------------------- warranty & supplier RMA claims ---------------------------------- */

/**
 * Case-insensitive exact match on any of a device's three identifiers — the same rule
 * the warranty lookup uses, so a scanned IMEI resolves identically everywhere.
 */
export async function findUnitByIdentifier(identifier: string): Promise<SerializedUnit | undefined> {
  const q = identifier.trim().toLowerCase();
  if (!q) return undefined;
  const units = await db.serialized_units.toArray();
  return units.find((unit) =>
    [unit.imei_1, unit.imei_2, unit.serial_number].some((value) => value && value.toLowerCase() === q),
  );
}

const CLAIM_RESOLUTION_STATUSES: WarrantyClaimStatus[] = ['replaced', 'repaired', 'rejected', 'closed'];

export function claimsForUnit(claims: WarrantyClaim[], unit: SerializedUnit): WarrantyClaim[] {
  const keys = [unit.imei_1, unit.imei_2, unit.serial_number]
    .filter(Boolean)
    .map((value) => value!.trim().toLowerCase());
  return claims
    .filter(
      (claim) => claim.unit_id === unit.id || keys.includes(claim.imei_or_serial.trim().toLowerCase()),
    )
    .sort((a, b) => a.date_opened.localeCompare(b.date_opened));
}

export async function nextWarrantyClaimNumber(): Promise<string> {
  const claims = await db.warranty_claims.toArray();
  let max = 1000;
  for (const claim of claims) {
    const match = /WAR-(\d+)/.exec(claim.claim_number ?? '');
    if (match) max = Math.max(max, parseInt(match[1], 10));
  }
  return `WAR-${max + 1}`;
}

export interface NewWarrantyClaimInput {
  claimType: WarrantyClaimType;
  imeiOrSerial: string;
  productName: string;
  issueDescription: string;
  unitId?: string;
  customerId?: string;
  customerName?: string;
  customerPhone?: string;
  supplierId?: string;
  supplierName?: string;
  repairTicketId?: string;
  /** Date-only string; omitted means the claim was opened right now. */
  dateOpened?: string;
  expectedReturnDate?: string;
  status?: WarrantyClaimStatus;
  branchId: string;
  actorId: string;
  actorName?: string;
}

export async function createWarrantyClaim(input: NewWarrantyClaimInput): Promise<WarrantyClaim> {
  const identifier = input.imeiOrSerial.trim();
  const productName = input.productName.trim();
  const issue = input.issueDescription.trim();
  if (!identifier) throw new UchPosError('IMEI or serial number is required');
  if (!productName) throw new UchPosError('Product name is required');
  if (!issue) throw new UchPosError('Issue description is required');
  const status = input.status ?? 'pending_inspection';
  if (status === 'sent_to_supplier' && !input.supplierId) {
    throw new UchPosError('Choose the supplier the device was sent to');
  }
  const ts = nowIso();
  const openedAt = input.dateOpened
    ? startOfDayIso(new Date(`${input.dateOpened}T12:00:00`))
    : ts;

  let claim!: WarrantyClaim;
  await db.transaction('rw', [db.warranty_claims, db.audit_logs, db.sync_queue], async () => {
    claim = {
      id: uuid(),
      claim_number: await nextWarrantyClaimNumber(),
      branch_id: input.branchId,
      claim_type: input.claimType,
      status,
      ...(input.unitId ? { unit_id: input.unitId } : {}),
      imei_or_serial: identifier,
      product_name: productName,
      issue_description: issue,
      ...(input.customerId ? { customer_id: input.customerId } : {}),
      ...(input.customerName?.trim() ? { customer_name: input.customerName.trim() } : {}),
      ...(input.customerPhone?.trim() ? { customer_phone: input.customerPhone.trim() } : {}),
      ...(input.supplierId ? { supplier_id: input.supplierId } : {}),
      ...(input.supplierName?.trim() ? { supplier_name: input.supplierName.trim() } : {}),
      ...(input.repairTicketId ? { repair_ticket_id: input.repairTicketId } : {}),
      date_opened: openedAt,
      ...(input.expectedReturnDate ? { expected_return_date: input.expectedReturnDate } : {}),
      ...(CLAIM_RESOLUTION_STATUSES.includes(status) ? { resolved_at: ts } : {}),
      status_history: [
        {
          status,
          at: openedAt,
          by: input.actorId,
          ...(input.actorName?.trim() ? { by_name: input.actorName.trim() } : {}),
        },
      ],
      opened_by: input.actorId,
      ...(input.actorName?.trim() ? { opened_by_name: input.actorName.trim() } : {}),
      created_at: ts,
      updated_at: ts,
    };
    await db.warranty_claims.put(claim);
    await enqueue('warranty_claim', 'create', { ...claim });
    await logAudit({
      action: 'warranty_claim_created',
      entity_type: 'warranty_claim',
      entity_id: claim.id,
      after: {
        claim_number: claim.claim_number,
        claim_type: claim.claim_type,
        imei_or_serial: claim.imei_or_serial,
        product_name: claim.product_name,
        status: claim.status,
        supplier_name: claim.supplier_name,
      },
      actorId: input.actorId,
      actorName: input.actorName ?? '',
    });
  });
  return claim;
}

export async function updateWarrantyClaimDetails(
  claimId: string,
  patch: Partial<Pick<WarrantyClaim, 'supplier_id' | 'supplier_name' | 'expected_return_date' | 'resolution_notes'>>,
  actorId: string,
  actorName: string,
): Promise<WarrantyClaim> {
  let claim!: WarrantyClaim;
  await db.transaction('rw', [db.warranty_claims, db.suppliers, db.audit_logs, db.sync_queue], async () => {
    const current = await db.warranty_claims.get(claimId);
    if (!current) throw new UchPosError('Warranty claim not found');
    const ts = nowIso();
    const clean: Partial<WarrantyClaim> = {};
    for (const [key, value] of Object.entries(patch)) {
      if (typeof value === 'string' && !value.trim()) continue;
      (clean as Record<string, unknown>)[key] = typeof value === 'string' ? value.trim() : value;
    }
    if (!clean.supplier_name && patch.supplier_id && patch.supplier_id !== current.supplier_id) {
      const supplier = await db.suppliers.get(patch.supplier_id);
      if (supplier) clean.supplier_name = supplier.name;
    }
    claim = { ...current, ...clean, updated_at: ts };
    await db.warranty_claims.put(claim);
    await enqueue('warranty_claim', 'update', { ...claim });
    await logAudit({
      action: 'warranty_claim_updated',
      entity_type: 'warranty_claim',
      entity_id: claimId,
      before: {
        supplier_name: current.supplier_name,
        expected_return_date: current.expected_return_date,
      },
      after: clean,
      actorId,
      actorName,
    });
  });
  return claim;
}

export async function setWarrantyClaimStatus(
  claimId: string,
  status: WarrantyClaimStatus,
  actorId: string,
  actorName: string,
  note?: string,
): Promise<WarrantyClaim> {
  let claim!: WarrantyClaim;
  await db.transaction('rw', [db.warranty_claims, db.audit_logs, db.sync_queue], async () => {
    const current = await db.warranty_claims.get(claimId);
    if (!current) throw new UchPosError('Warranty claim not found');
    if (current.status === status) throw new UchPosError(`Claim is already ${status.replace('_', ' ')}`);
    if (status === 'sent_to_supplier' && !current.supplier_id) {
      throw new UchPosError('Choose the supplier the device was sent to first');
    }
    const ts = nowIso();
    claim = {
      ...current,
      status,
      status_history: [
        ...current.status_history,
        {
          status,
          at: ts,
          by: actorId,
          ...(actorName.trim() ? { by_name: actorName.trim() } : {}),
          ...(note?.trim() ? { note: note.trim() } : {}),
        },
      ],
      ...(CLAIM_RESOLUTION_STATUSES.includes(status) ? { resolved_at: ts } : {}),
      updated_at: ts,
    };
    if (note?.trim()) {
      claim.resolution_notes = claim.resolution_notes
        ? `${claim.resolution_notes}\n${note.trim()}`
        : note.trim();
    }
    await db.warranty_claims.put(claim);
    await enqueue('warranty_claim', 'update', { ...claim });
    await logAudit({
      action: 'warranty_claim_status_changed',
      entity_type: 'warranty_claim',
      entity_id: claimId,
      before: { status: current.status },
      after: { status, claim_number: current.claim_number, imei_or_serial: current.imei_or_serial },
      reason: note?.trim() ?? '',
      actorId,
      actorName,
    });
  });
  return claim;
}

/* ---------------------------------- suppliers & purchase orders ---------------------------------- */

export interface NewSupplierInput {
  name: string;
  phone: string;
  email?: string;
  address?: string;
  specialty?: string;
  notes?: string;
  branchId: string;
  actorId: string;
  actorName?: string;
}

export async function createSupplier(input: NewSupplierInput): Promise<Supplier> {
  const name = input.name.trim();
  const phone = input.phone.trim();
  if (!name) throw new UchPosError('Supplier name is required');
  if (!phone) throw new UchPosError('Supplier phone number is required');
  const ts = nowIso();
  const supplier: Supplier = {
    id: uuid(),
    branch_id: input.branchId,
    name,
    phone,
    ...(input.email?.trim() ? { email: input.email.trim() } : {}),
    ...(input.address?.trim() ? { address: input.address.trim() } : {}),
    ...(input.specialty?.trim() ? { specialty: input.specialty.trim() } : {}),
    ...(input.notes?.trim() ? { notes: input.notes.trim() } : {}),
    created_at: ts,
    updated_at: ts,
  };
  await db.transaction('rw', [db.suppliers, db.audit_logs, db.sync_queue], async () => {
    await db.suppliers.put(supplier);
    await enqueue('supplier', 'create', { ...supplier });
    await logAudit({
      action: 'supplier_created',
      entity_type: 'supplier',
      entity_id: supplier.id,
      after: { name: supplier.name, phone: supplier.phone },
      actorId: input.actorId,
      actorName: input.actorName ?? '',
    });
  });
  return supplier;
}

export type SupplierPatch = Partial<
  Pick<Supplier, 'name' | 'phone' | 'email' | 'address' | 'specialty' | 'notes'>
>;

export async function updateSupplier(
  supplierId: string,
  patch: SupplierPatch,
  actorId: string,
  actorName: string,
): Promise<Supplier> {
  let supplier!: Supplier;
  await db.transaction('rw', [db.suppliers, db.audit_logs, db.sync_queue], async () => {
    const current = await db.suppliers.get(supplierId);
    if (!current) throw new UchPosError('Supplier not found');
    supplier = { ...current, ...patch, updated_at: nowIso() };
    if (!supplier.name.trim()) throw new UchPosError('Supplier name is required');
    if (!supplier.phone.trim()) throw new UchPosError('Supplier phone number is required');
    await db.suppliers.put(supplier);
    await enqueue('supplier', 'update', { ...supplier });
    await logAudit({
      action: 'supplier_updated',
      entity_type: 'supplier',
      entity_id: supplierId,
      before: { name: current.name, phone: current.phone },
      after: { name: supplier.name, phone: supplier.phone },
      actorId,
      actorName,
    });
  });
  return supplier;
}

/* ---------------------------------- dispatch riders ---------------------------------- */

export interface NewRiderInput {
  name: string;
  phone: string;
  company_or_plate?: string;
  default_fee?: number | string;
  notes?: string;
  active?: boolean;
  actorId: string;
  actorName?: string;
}

export async function createRider(input: NewRiderInput): Promise<Rider> {
  const name = input.name.trim();
  const phone = input.phone.trim();
  if (!name) throw new UchPosError('Rider name is required');
  if (!phone) throw new UchPosError('Rider phone number is required');
  const ts = nowIso();
  const rider: Rider = {
    id: uuid(),
    name,
    phone,
    ...(input.company_or_plate?.trim() ? { company_or_plate: input.company_or_plate.trim() } : {}),
    ...(input.default_fee === undefined || input.default_fee === ''
      ? {}
      : { default_fee: round2(Number(input.default_fee) || 0) }),
    ...(input.notes?.trim() ? { notes: input.notes.trim() } : {}),
    active: input.active ?? true,
    created_at: ts,
    updated_at: ts,
  };
  await db.transaction('rw', [db.riders, db.audit_logs, db.sync_queue], async () => {
    await db.riders.put(rider);
    await enqueue('rider', 'create', { ...rider });
    await logAudit({
      action: 'rider_created',
      entity_type: 'rider',
      entity_id: rider.id,
      after: { name: rider.name, phone: rider.phone },
      actorId: input.actorId,
      actorName: input.actorName ?? '',
    });
  });
  return rider;
}

/** `default_fee: ''` is the form's way of saying "ask him each time" — the key goes away entirely. */
export type RiderPatch = Partial<
  Pick<Rider, 'name' | 'phone' | 'company_or_plate' | 'notes' | 'active'>
> & { default_fee?: number | '' };

/**
 * Retiring a rider is the everyday switch: a delivery already out with a bike boy is proof of who
 * was holding the stock, and the Deliveries tab reads that snapshot off the sale. A rider who has
 * never carried anything may be removed outright — see `deleteRider`.
 */
export async function updateRider(
  riderId: string,
  patch: RiderPatch,
  actorId: string,
  actorName: string,
): Promise<Rider> {
  let rider!: Rider;
  await db.transaction('rw', [db.riders, db.audit_logs, db.sync_queue], async () => {
    const current = await db.riders.get(riderId);
    if (!current) throw new UchPosError('Rider not found');
    const { default_fee: feePatch, ...fields } = patch;
    rider = { ...current, ...fields, id: current.id, updated_at: nowIso() };
    if (!rider.name.trim()) throw new UchPosError('Rider name is required');
    if (!rider.phone.trim()) throw new UchPosError('Rider phone number is required');
    if (feePatch === '') delete rider.default_fee;
    else if (feePatch !== undefined) rider.default_fee = round2(Number(feePatch) || 0);
    await db.riders.put(rider);
    await enqueue('rider', 'update', { ...rider });
    await logAudit({
      action: rider.active === current.active ? 'rider_updated' : rider.active ? 'rider_reactivated' : 'rider_deactivated',
      entity_type: 'rider',
      entity_id: riderId,
      before: { name: current.name, phone: current.phone, active: current.active },
      after: { name: rider.name, phone: rider.phone, active: rider.active },
      actorId,
      actorName,
    });
  });
  return rider;
}

/**
 * Removes a rider who has never carried a parcel. One still holding store cash is refused: the
 * till has to be able to show who owes what until that money is settled.
 */
export async function deleteRider(
  riderId: string,
  actorId: string,
  actorName: string,
  unsettledHolds = 0,
): Promise<void> {
  await db.transaction('rw', [db.riders, db.audit_logs, db.sync_queue], async () => {
    const current = await db.riders.get(riderId);
    if (!current) throw new UchPosError('Rider not found');
    if (unsettledHolds > 0) {
      throw new UchPosError(
        `${current.name} is still holding ${unsettledHolds} unsettled delivery payment${
          unsettledHolds === 1 ? '' : 's'
        }. Settle it first, or retire him instead.`,
      );
    }
    const tombstone: Rider = { ...current, deleted: true, active: false, updated_at: nowIso() };
    await db.riders.put(tombstone);
    await enqueue('rider', 'update', { ...tombstone });
    await logAudit({
      action: 'rider_deleted',
      entity_type: 'rider',
      entity_id: riderId,
      before: { name: current.name, phone: current.phone, active: current.active },
      after: { name: tombstone.name, phone: tombstone.phone, active: false, deleted: true },
      actorId,
      actorName,
    });
  });
}

export function poTotalCost(items: PurchaseOrderItem[], shippingOtherCost: number): number {
  return round2(
    items.reduce((sum, item) => sum + item.unit_cost * item.ordered_qty, 0) +
      (shippingOtherCost || 0),
  );
}

export async function nextPurchaseOrderNumber(): Promise<string> {
  const orders = await db.purchase_orders.toArray();
  let max = 1000;
  for (const order of orders) {
    const match = /PO-(\d+)/.exec(order.po_number ?? '');
    if (match) max = Math.max(max, parseInt(match[1], 10));
  }
  return `PO-${max + 1}`;
}

export interface NewPurchaseOrderInput {
  supplierId: string;
  supplierName: string;
  items: PurchaseOrderItem[];
  shippingOtherCost: number;
  status?: 'draft' | 'ordered';
  notes?: string;
  createdBy: string;
  createdByName?: string;
  branchId: string;
}

export async function createPurchaseOrder(input: NewPurchaseOrderInput): Promise<PurchaseOrder> {
  if (!input.supplierId) throw new UchPosError('Supplier is required');
  if (input.items.length === 0) throw new UchPosError('Add at least one item to the order');
  for (const item of input.items) {
    if (!(item.ordered_qty > 0)) throw new UchPosError(`Quantity for "${item.name}" must be greater than zero`);
  }
  const ts = nowIso();
  const items = input.items.map((item) => ({
    ...item,
    ordered_qty: Math.round(item.ordered_qty),
    received_qty: 0,
    unit_cost: round2(item.unit_cost || 0),
  }));
  const status = input.status === 'ordered' ? 'ordered' : 'draft';
  let order!: PurchaseOrder;
  await db.transaction('rw', [db.purchase_orders, db.audit_logs, db.sync_queue], async () => {
    const poNumber = await nextPurchaseOrderNumber();
    order = {
      id: uuid(),
      po_number: poNumber,
      branch_id: input.branchId,
      supplier_id: input.supplierId,
      supplier_name: input.supplierName.trim(),
      items,
      shipping_other_cost: round2(input.shippingOtherCost || 0),
      total_cost: poTotalCost(items, input.shippingOtherCost || 0),
      status,
      ...(input.notes?.trim() ? { notes: input.notes.trim() } : {}),
      created_by: input.createdBy,
      created_by_name: input.createdByName,
      created_at: ts,
      updated_at: ts,
    };
    await db.purchase_orders.put(order);
    await enqueue('purchase_order', 'create', { ...order });
    await logAudit({
      action: 'purchase_order_created',
      entity_type: 'purchase_order',
      entity_id: order.id,
      after: {
        po_number: order.po_number,
        supplier_name: order.supplier_name,
        items: order.items.length,
        total_cost: order.total_cost,
        status: order.status,
      },
      actorId: input.createdBy,
      actorName: input.createdByName ?? '',
    });
  });
  return order;
}

export interface UpdatePurchaseOrderInput {
  status?: PurchaseOrder['status'];
  notes?: string;
  shipping_other_cost?: number;
  supplier_id?: string;
  supplier_name?: string;
  items?: PurchaseOrderItem[];
}

export async function updatePurchaseOrder(
  poId: string,
  patch: UpdatePurchaseOrderInput,
  actorId: string,
  actorName: string,
): Promise<PurchaseOrder> {
  let order!: PurchaseOrder;
  await db.transaction('rw', [db.purchase_orders, db.audit_logs, db.sync_queue], async () => {
    const current = await db.purchase_orders.get(poId);
    if (!current) throw new UchPosError('Purchase order not found');
    if (current.status === 'received' && patch.status && patch.status !== 'received') {
      throw new UchPosError('A fully received order cannot change status');
    }
    if (current.status === 'cancelled' && patch.status && patch.status !== 'cancelled') {
      throw new UchPosError('Cancelled orders cannot be reopened');
    }
    const ts = nowIso();
    const items = patch.items ?? current.items;
    for (const item of items) {
      if (!(item.ordered_qty > 0)) throw new UchPosError(`Quantity for "${item.name}" must be greater than zero`);
      if (item.received_qty > item.ordered_qty) {
        throw new UchPosError(`Received qty for "${item.name}" cannot exceed ordered qty`);
      }
    }
    const shipping = round2(patch.shipping_other_cost ?? current.shipping_other_cost);
    order = {
      ...current,
      ...patch,
      items,
      shipping_other_cost: shipping,
      total_cost: poTotalCost(items, shipping),
      updated_at: ts,
    };
    await db.purchase_orders.put(order);
    await enqueue('purchase_order', 'update', { ...order });
    await logAudit({
      action: 'purchase_order_updated',
      entity_type: 'purchase_order',
      entity_id: poId,
      before: { status: current.status, total_cost: current.total_cost },
      after: { status: order.status, total_cost: order.total_cost },
      actorId,
      actorName,
    });
  });
  return order;
}

export interface ReceivePOUnit {
  imei_1: string;
  imei_2?: string;
  serial_number?: string;
  brand: string;
  model: string;
  storage?: string;
  ram?: string;
  color?: string;
  condition: 'Brand New' | 'Open Box' | 'Used' | 'Refurbished' | 'Damaged';
  selling_price: number;
  warranty_months: number;
}

export interface ReceivePOItemLine {
  itemIndex: number;
  qty: number;
  units?: ReceivePOUnit[];
}

export async function receivePurchaseOrderItems(
  poId: string,
  lines: ReceivePOItemLine[],
  actorId: string,
  actorName: string,
): Promise<PurchaseOrder> {
  let order!: PurchaseOrder;
  await db.transaction(
    'rw',
    [db.purchase_orders, db.products, db.serialized_units, db.stock_ledger, db.audit_logs, db.sync_queue],
    async () => {
      const current = await db.purchase_orders.get(poId);
      if (!current) throw new UchPosError('Purchase order not found');
      if (current.status === 'cancelled') throw new UchPosError('Cancelled orders cannot receive items');
      if (current.status === 'draft') {
        throw new UchPosError('Mark the order as "Ordered" before receiving items');
      }
      const ts = nowIso();
      const items = current.items.map((item) => ({ ...item }));
      const unitBatch: SerializedUnit[] = [];
      for (const line of lines) {
        const item = items[line.itemIndex];
        if (!item) throw new UchPosError('Order line not found');
        const qty = Math.round(line.qty);
        if (!(qty > 0)) continue;
        if (item.received_qty + qty > item.ordered_qty) {
          throw new UchPosError(
            `Cannot receive ${qty} of "${item.name}": only ${item.ordered_qty - item.received_qty} remaining`,
          );
        }
        if (item.is_serialized) {
          if (!line.units || line.units.length < qty) {
            throw new UchPosError(`Enter IMEI/serial for all ${qty} "${item.name}" units`);
          }
          for (const input of line.units.slice(0, qty)) {
            if (!input.imei_1.trim() && !(input.serial_number ?? '').trim()) {
              throw new UchPosError('Each serialized unit needs an IMEI or serial number');
            }
            unitBatch.push({
              ...input,
              imei_1: input.imei_1.trim(),
              serial_number: input.serial_number?.trim(),
              id: uuid(),
              status: 'in_stock',
              cost_price: item.unit_cost,
              carrier_lock_status: 'Unlocked',
              battery_health_pct: null,
              branch_id: current.branch_id,
              created_at: ts,
              updated_at: ts,
            });
          }
        } else {
          const product = item.product_id ? await db.products.get(item.product_id) : undefined;
          if (!product) {
            throw new UchPosError(`Product "${item.name}" not found in inventory — create it first`);
          }
          await db.products.put({
            ...product,
            quantity_on_hand: round2(product.quantity_on_hand + qty),
            updated_at: ts,
          });
          const entry: StockLedgerEntry = {
            id: uuid(),
            product_id: product.id,
            change: qty,
            reason: 'purchase_order',
            reference: `PO ${current.po_number}`,
            branch_id: current.branch_id,
            created_at: ts,
          };
          await db.stock_ledger.put(entry);
          await enqueue('stock_ledger', 'adjust', { ...entry });
        }
        item.received_qty += qty;
      }

      if (unitBatch.length > 0) {
        await assertNoDuplicateIdentifiers(
          unitBatch.map((u) => ({
            imei_1: u.imei_1,
            imei_2: u.imei_2,
            serial_number: u.serial_number,
          })),
        );
        await db.serialized_units.bulkPut(unitBatch);
        for (const unit of unitBatch) {
          await enqueue('serialized_unit', 'create', { ...unit });
        }
      }

      const allReceived = items.every((item) => item.received_qty >= item.ordered_qty);
      order = {
        ...current,
        items,
        status: allReceived ? 'received' : 'partially_received',
        updated_at: ts,
      };
      await db.purchase_orders.put(order);
      await enqueue('purchase_order', 'update', { ...order });
      await logAudit({
        action: 'purchase_order_received',
        entity_type: 'purchase_order',
        entity_id: poId,
        before: { status: current.status },
        after: {
          status: order.status,
          po_number: current.po_number,
          received_lines: lines.map((line) => ({
            item: items[line.itemIndex]?.name,
            qty: line.qty,
          })),
        },
        actorId,
        actorName,
      });
    },
  );
  return order;
}

/* ---------------------------------- payables & two-way balances ---------------------------------- */

export interface PartyBalance {
  id: string;
  source: 'purchase_order' | 'vendor_credit';
  direction: 'payable' | 'receivable';
  party_name: string;
  party_phone: string;
  reference: string;
  branch_id: string;
  bill_total: number;
  paid_so_far: number;
  amount: number;
  due_date?: string;
  created_at: string;
}

/**
 * Identity key for a supplier/dealer across the two modules: purchase orders carry a
 * supplier_id, vendor credits only carry a name and phone, so the phone wins and the
 * name is the fallback.
 */
export function partyKey(name: string, phone: string): string {
  let digits = (phone ?? '').replace(/\D/g, '');
  if (digits.startsWith('234')) digits = digits.slice(3);
  else if (digits.startsWith('0')) digits = digits.slice(1);
  return digits.length >= 7 ? `p:${digits}` : `n:${(name ?? '').trim().toLowerCase()}`;
}

/**
 * Every open bill between the shop and its creditors: unpaid purchase orders plus the
 * two-way vendor records, in whichever direction the net balance actually falls.
 * Vendor rows already have their own settlements baked into net_balance, which is why
 * they settle through recordVendorCreditPayment rather than a creditor payment.
 */
export async function listPartyBalances(): Promise<PartyBalance[]> {
  const [orders, payments, credits, suppliers] = await Promise.all([
    db.purchase_orders.toArray(),
    db.creditor_payments.toArray(),
    db.vendor_credits.toArray(),
    db.suppliers.toArray(),
  ]);
  const phoneById = new Map(suppliers.map((supplier) => [supplier.id, supplier.phone]));
  const paidByOrder = new Map<string, number>();
  for (const payment of payments) {
    paidByOrder.set(
      payment.purchase_order_id,
      round2((paidByOrder.get(payment.purchase_order_id) ?? 0) + payment.amount),
    );
  }

  const rows: PartyBalance[] = [];
  for (const order of orders) {
    if (order.status === 'draft' || order.status === 'cancelled') continue;
    const settled = paidByOrder.get(order.id) ?? 0;
    const owed = round2(order.total_cost - settled);
    if (owed <= 0.004) continue;
    rows.push({
      id: order.id,
      source: 'purchase_order',
      direction: 'payable',
      party_name: order.supplier_name,
      party_phone: phoneById.get(order.supplier_id) ?? '',
      reference: order.po_number,
      branch_id: order.branch_id,
      bill_total: round2(order.total_cost),
      paid_so_far: settled,
      amount: owed,
      created_at: order.created_at,
    });
  }
  for (const credit of credits) {
    if (credit.status === 'returned' || Math.abs(credit.net_balance) <= 0.004) continue;
    const payable = credit.net_balance < 0;
    const amount = round2(Math.abs(credit.net_balance));
    rows.push({
      id: credit.id,
      source: 'vendor_credit',
      direction: payable ? 'payable' : 'receivable',
      party_name: credit.vendor_name,
      party_phone: credit.vendor_phone,
      reference: vendorCreditReference(credit),
      branch_id: credit.branch_id,
      bill_total: round2(amount + credit.amount_paid),
      paid_so_far: round2(credit.amount_paid),
      amount,
      due_date: credit.due_date,
      created_at: credit.created_at,
    });
  }
  return rows.sort((a, b) => b.amount - a.amount);
}

export interface RecordCreditorPaymentInput {
  purchaseOrderId: string;
  amount: number;
  method: string;
  reference?: string;
  paidOn: string;
  note?: string;
  recordedBy: string;
  recordedByName?: string;
  branchId: string;
}

export async function recordCreditorPayment(input: RecordCreditorPaymentInput): Promise<CreditorPayment> {
  if (!(input.amount > 0)) throw new UchPosError('Payment amount must be greater than zero');
  const ts = nowIso();
  let payment!: CreditorPayment;
  await db.transaction(
    'rw',
    [db.purchase_orders, db.creditor_payments, db.audit_logs, db.sync_queue],
    async () => {
      const order = await db.purchase_orders.get(input.purchaseOrderId);
      if (!order) throw new UchPosError('Purchase order not found');
      if (order.status === 'cancelled') throw new UchPosError('This purchase order was cancelled');
      const existing = await db.creditor_payments
        .where('purchase_order_id')
        .equals(order.id)
        .toArray();
      const settled = round2(existing.reduce((sum, p) => sum + p.amount, 0));
      const outstanding = round2(order.total_cost - settled);
      if (input.amount > outstanding + 0.004) {
        throw new UchPosError(
          `Payment exceeds the outstanding balance of ${outstanding.toFixed(2)} on PO ${order.po_number}`,
        );
      }
      payment = {
        id: uuid(),
        purchase_order_id: order.id,
        po_number: order.po_number,
        supplier_id: order.supplier_id,
        supplier_name: order.supplier_name,
        amount: round2(input.amount),
        method: input.method,
        reference: input.reference?.trim() || undefined,
        paid_on: input.paidOn,
        note: input.note?.trim() || undefined,
        recorded_by: input.recordedBy,
        recorded_by_name: input.recordedByName,
        branch_id: input.branchId,
        created_at: ts,
      };
      await db.creditor_payments.put(payment);
      await enqueue('creditor_payment', 'create', { ...payment });
      await logAudit({
        action: 'creditor_payment',
        entity_type: 'purchase_order',
        entity_id: order.id,
        after: {
          po_number: order.po_number,
          amount: payment.amount,
          method: payment.method,
          reference: payment.reference,
          paid_on: payment.paid_on,
          balance_after: round2(outstanding - payment.amount),
        },
        actorId: input.recordedBy,
        actorName: input.recordedByName ?? '',
      });
    },
  );
  return payment;
}

export async function listCreditorPayments(orderId: string): Promise<CreditorPayment[]> {
  const rows = await db.creditor_payments.where('purchase_order_id').equals(orderId).toArray();
  return rows.sort((a, b) => a.created_at.localeCompare(b.created_at));
}

/* ---------------------------------- audit trail (append-only) ---------------------------------- */

export interface OverrideAudit {
  /** Who needed permission they could not grant themselves. */
  requestedBy: string;
  requestedByName?: string;
  /** Whose PIN cleared it. Recorded even when the approval came from the offline cache. */
  approvedBy: string;
  approvedByName?: string;
  /** Sale, line item or shift the decision was about. */
  referenceId?: string;
  /** Signed money the override moved, so an audit reader never has to re-derive it. */
  amountDelta?: number;
}

export interface AuditInput {
  action: string;
  entity_type: string;
  entity_id?: string;
  before?: unknown;
  after?: unknown;
  reason?: string;
  actorId: string;
  actorName: string;
  override?: OverrideAudit;
}

export async function logAudit(entry: AuditInput): Promise<void> {
  const override = entry.override;
  const doc: AuditLogEntry = {
    id: uuid(),
    actor_id: entry.actorId,
    actor_name: entry.actorName,
    action: entry.action,
    entity_type: entry.entity_type,
    entity_id: entry.entity_id ?? '',
    before: entry.before,
    after: entry.after,
    reason: entry.reason ?? '',
    created_at: nowIso(),
    requested_by: override?.requestedBy,
    requested_by_name: override?.requestedByName ?? '',
    approved_by: override?.approvedBy,
    approved_by_name: override?.approvedByName ?? '',
    reference_id: override?.referenceId ?? entry.entity_id ?? '',
    amount_delta: override?.amountDelta,
  };
  await db.transaction('rw', [db.audit_logs, db.sync_queue], async () => {
    await db.audit_logs.put(doc);
    await enqueue('audit_log', 'create', { ...doc });
  });
}

/* ---------------------------------- settings ---------------------------------- */

export async function updateSettings(patch: Partial<StoreSettings>): Promise<StoreSettings> {
  let updated!: StoreSettings;
  // db.meta belongs in the scope because ensureSettings reads the recorded tenant to spot a legacy
  // scaffold, and Dexie aborts the whole parent transaction over any table it does not list.
  await db.transaction('rw', [db.settings, db.sync_queue, db.meta], async () => {
    const current = await ensureSettings();
    // An edit is the owner speaking, so the row stops being a scaffold from this point on.
    updated = { ...current, ...patch, id: current.id, local_draft: false, updated_at: nowIso() };
    await db.settings.put(updated);
    await enqueue('settings', 'update', { ...updated });
  });
  return updated;
}

/* ---------------------------------- expenses ---------------------------------- */

export async function createExpense(input: {
  category: string;
  amount: number;
  note?: string;
  date?: string;
  paymentMethod?: ExpensePaymentMethod;
  branchId: string;
  actorId?: string;
  actorName?: string;
}): Promise<Expense> {
  const ts = nowIso();
  const expense: Expense = {
    id: uuid(),
    branch_id: input.branchId,
    category: input.category.trim(),
    amount: round2(input.amount),
    // New entries always carry a tender, so only records made before this field existed read as Unspecified.
    payment_method: input.paymentMethod ?? 'cash',
    note: input.note?.trim() ?? '',
    date: input.date ?? ts,
    created_by: input.actorId,
    created_by_name: input.actorName,
    created_at: ts,
    updated_at: ts,
  };
  await db.transaction('rw', [db.expenses, db.sync_queue], async () => {
    await db.expenses.put(expense);
    await enqueue('expense', 'create', { ...expense });
  });
  return expense;
}

export async function updateExpense(id: string, patch: Partial<Expense>): Promise<void> {
  await db.transaction('rw', [db.expenses, db.sync_queue], async () => {
    const existing = await db.expenses.get(id);
    if (!existing) throw new UchPosError('Expense not found');
    const updated: Expense = {
      ...existing,
      ...patch,
      id,
      amount: round2(patch.amount ?? existing.amount),
      updated_at: nowIso(),
    };
    await db.expenses.put(updated);
    await enqueue('expense', 'update', { ...updated });
  });
}

export async function deleteExpense(id: string): Promise<void> {
  // Tombstone delete: zero the amount and mark deleted so every device and
  // the server's reports converge on the same numbers.
  await db.transaction('rw', [db.expenses, db.sync_queue], async () => {
    const existing = await db.expenses.get(id);
    if (!existing) throw new UchPosError('Expense not found');
    const tombstone: Expense = { ...existing, amount: 0, deleted: true, updated_at: nowIso() };
    await db.expenses.put(tombstone);
    await enqueue('expense', 'update', { ...tombstone });
  });
}

/* ------------------------------ cash drawer shifts ------------------------------ */

export async function openCashDrawerShift(input: {
  branchId: string;
  staffId: string;
  staffName: string;
  openingFloat: number;
  tillLabel?: string;
}): Promise<CashDrawerShift> {
  const ts = nowIso();
  const till = input.tillLabel?.trim();
  const shift: CashDrawerShift = {
    id: uuid(),
    branch_id: input.branchId,
    staff_id: input.staffId,
    staff_name: input.staffName,
    opened_at: ts,
    opening_float: round2(input.openingFloat),
    expected_cash: round2(input.openingFloat),
    counted_cash: round2(input.openingFloat),
    variance: 0,
    status: 'open',
    ...(till ? { till_label: till } : {}),
    created_at: ts,
    updated_at: ts,
  };
  await db.transaction('rw', [db.cash_drawer_shifts, db.sync_queue], async () => {
    await db.cash_drawer_shifts.put(shift);
    await enqueue('cash_drawer_shift', 'create', { ...shift });
  });
  return shift;
}

/**
 * Signs off a cash count. The result is frozen: `expected_cash`, the recomputed `variance` and the
 * `tally` snapshot are what the Z-report will always print for this shift, even if the underlying
 * receipts are edited later. Re-closing is refused here and on the server, so a closed drawer
 * cannot be re-counted into a different figure.
 */
export async function closeCashDrawerShift(
  shiftId: string,
  input: {
    expectedCash: number;
    countedCash: number;
    countedPos?: number;
    notes?: string;
    approval?: ManagerApproval;
    tally?: ShiftTally;
  },
): Promise<CashDrawerShift> {
  let closed!: CashDrawerShift;
  await db.transaction('rw', [db.cash_drawer_shifts, db.sync_queue], async () => {
    const existing = await db.cash_drawer_shifts.get(shiftId);
    if (!existing) throw new UchPosError('Shift not found');
    if (existing.status === 'closed') throw new UchPosError('Shift is already closed');
    const ts = nowIso();
    const expected = round2(input.expectedCash);
    const counted = round2(input.countedCash);
    closed = {
      ...existing,
      expected_cash: expected,
      counted_cash: counted,
      variance: round2(counted - expected),
      status: 'closed',
      closed_at: ts,
      notes: input.notes?.trim() ?? '',
      ...(input.countedPos !== undefined ? { counted_pos: round2(input.countedPos) } : {}),
      ...(input.approval
        ? { approved_by: input.approval.managerId, approved_by_name: input.approval.managerName }
        : {}),
      ...(input.tally ? { tally: input.tally } : {}),
      updated_at: ts,
    };
    await db.cash_drawer_shifts.put(closed);
    await enqueue('cash_drawer_shift', 'update', { ...closed });
  });
  return closed;
}

export async function currentOpenShift(staffId: string): Promise<CashDrawerShift | undefined> {
  return db.cash_drawer_shifts
    .where('staff_id')
    .equals(staffId)
    .filter((shift) => shift.status === 'open')
    .first();
}

/* ---------------------------------- offline users ---------------------------------- */

/**
 * Leaves a suspended or deleted staff member in the directory but strips every way back in.
 *
 * The roster row stays on purpose: Z-reports, profit and loss and the shift lists resolve an author's
 * name from it, and a tombstone that erased the name would rewrite history. What goes is the PIN hash
 * on the roster row plus the whole cached credential, which is where the password verifier lived.
 */
async function revokeRosterAccess(userId: string, deleted: boolean): Promise<void> {
  await Promise.all([
    db.users_offline.update(userId, {
      active: false,
      deleted,
      pin_salt: '',
      pin_hash: '',
      pin_updated_at: '',
    }),
    db.auth_cache.delete(userId),
  ]);
}

export async function saveOfflineUsers(users: OfflineUser[]): Promise<void> {
  await db.transaction('rw', [db.users_offline, db.auth_cache], async () => {
    for (const user of users) {
      if (!user.id) continue;
      // The login payload is the server's live view of who may walk up to this till, so a row it marks
      // suspended or deleted loses its credentials here — otherwise a fired operator keeps unlocking
      // the tablet they were already signed in on.
      if (!isRosterVisible(user)) {
        await revokeRosterAccess(user.id, Boolean(user.deleted));
        continue;
      }
      if (!user.pin_hash) continue;
      const existing = await db.users_offline.get(user.id);
      if (!existing || (existing.updated_at || '') <= (user.updated_at || '')) {
        await db.users_offline.put(user);
      }
    }
  });
}

/* ---------------------------------- offline auth cache ---------------------------------- */

export async function cacheAuthProfile(entry: AuthCacheEntry): Promise<void> {
  await db.auth_cache.put(entry);
}

/**
 * Mirrors a profile picture into the two rows this device unlocks from, so the face survives a
 * refresh and an offline sign-in. The server holds the copy that matters; this only stops the
 * local cache from showing a stale default until the next online login.
 */
export async function cacheUserAvatar(userId: string, avatarUrl: string): Promise<void> {
  await db.transaction('rw', [db.users_offline, db.auth_cache], async () => {
    const [user, profile] = await Promise.all([db.users_offline.get(userId), db.auth_cache.get(userId)]);
    if (user) await db.users_offline.put({ ...user, avatar_url: avatarUrl });
    if (profile) await db.auth_cache.put({ ...profile, avatar_url: avatarUrl });
  });
}

export async function getCachedAuthProfile(userId: string): Promise<AuthCacheEntry | undefined> {
  return db.auth_cache.get(userId);
}

/** Profiles this device can unlock with no network, most recently cached first. */
export async function listCachedAuthProfiles(): Promise<AuthCacheEntry[]> {
  const rows = await db.auth_cache.toArray();
  return rows.sort((a, b) => (b.cached_at || '').localeCompare(a.cached_at || ''));
}

/** Match by username or email, either capitalisation, for typed instead of tapped ids. */
export async function findCachedAuthProfile(
  identifier: string,
): Promise<AuthCacheEntry | undefined> {
  const needle = identifier.trim().toLowerCase();
  if (!needle) return undefined;
  return db.auth_cache
    .where('username')
    .equalsIgnoreCase(needle)
    .or('email')
    .equalsIgnoreCase(needle)
    .first();
}

export async function saveCachedAuthTokens(
  userId: string,
  tokens: { refresh_token: string; refresh_expires_at: string },
): Promise<void> {
  await db.auth_cache.update(userId, tokens);
}

/** Successful unlock: reset the counter and note when the device was last used. */
export async function touchCachedAuthProfile(userId: string): Promise<void> {
  await db.auth_cache.update(userId, { last_used_at: nowIso(), failed_attempts: 0 });
}

export async function recordCachedAuthFailure(userId: string): Promise<number> {
  const entry = await db.auth_cache.get(userId);
  const attempts = (entry?.failed_attempts ?? 0) + 1;
  if (entry) await db.auth_cache.update(userId, { failed_attempts: attempts });
  return attempts;
}

export async function clearAuthCacheFor(userId: string): Promise<void> {
  await db.auth_cache.delete(userId);
}

/** Drop every cached credential and PIN hash on this device. */
export async function clearAuthCache(): Promise<void> {
  await db.transaction('rw', [db.auth_cache, db.users_offline], async () => {
    await Promise.all([db.auth_cache.clear(), db.users_offline.clear()]);
  });
}

/**
 * Hand this device back empty: credentials, queued changes and all local business data.
 * Anything not yet pushed is lost, so callers must confirm that with the operator first.
 */
export async function wipeDeviceCache(): Promise<void> {
  // Cleared through db.tables rather than a hand-kept list, so an entity added later
  // cannot silently survive a wipe.
  await Promise.all(db.tables.map((table) => table.clear()));
}

// Business data that lives outside IndexedDB. The cart name is frozen — renaming it orphans
// whatever a real till already cached — 'capapos_theme' is deliberately absent because a colour
// preference carries no store data, and the nav stack is listed because a route trail names the
// records of whichever store built it.
const DEVICE_BUSINESS_KEYS = ['capapos_pos_cart', 'uchpos-nav-stack'];

/**
 * Clear the non-IndexedDB business data that a wipe leaves behind.
 *
 * A POS cart survives a tab refresh, so without this the next operator to sign in on the
 * same tab — even into a different store — would resume selling the previous cart.
 */
export function wipeDeviceBusinessStorage(): void {
  for (const key of DEVICE_BUSINESS_KEYS) {
    try {
      sessionStorage.removeItem(key);
    } catch {
      // A private-mode tab that refuses sessionStorage has nothing left to clear.
    }
  }
}

/* ---------------------------------- sync queue helpers ---------------------------------- */

export async function getPendingEvents(limit = 100): Promise<SyncEvent[]> {
  // Conflicts stay out of the auto-push loop; they only re-enter after an
  // admin/manager explicitly retries them in the Sync Center.
  return db.sync_queue.where('status').anyOf('pending', 'syncing').limit(limit).sortBy('created_at');
}

export async function markEventsSyncing(eventIds: string[]): Promise<void> {
  await db.transaction('rw', db.sync_queue, async () => {
    for (const id of eventIds) {
      const event = await db.sync_queue.get(id);
      if (!event) continue;
      await db.sync_queue.put({
        ...event,
        status: 'syncing',
        attempts: event.attempts + 1,
        last_attempt_at: nowIso(),
      });
    }
  });
}

export async function retryPendingEvents(): Promise<void> {
  // Conflicts that timed out mid-flight become pending again for a fresh attempt.
  await db.transaction('rw', db.sync_queue, async () => {
    const stuck = await db.sync_queue.where('status').equals('syncing').toArray();
    for (const event of stuck) {
      await db.sync_queue.put({ ...event, status: 'pending' });
    }
  });
}

export async function applyPushResults(response: PushResponse): Promise<void> {
  const results = Array.isArray(response?.results) ? response.results : [];
  await db.transaction('rw', db.sync_queue, async () => {
    for (const result of results) {
      const event = await db.sync_queue.get(result.client_event_id);
      if (!event) continue;
      if (result.status === 'conflict') {
        const serverDoc = result.server_doc ?? null;
        if (isIdenticalToServer(event, serverDoc)) {
          await db.sync_queue.put({
            ...event,
            status: 'synced',
            server_message: '',
            server_doc: null,
            resolved_note: 'Auto-cleared: this terminal’s values already match the server',
          });
          continue;
        }
        await db.sync_queue.put({
          ...event,
          status: 'conflict',
          server_message: result.message,
          server_doc: serverDoc,
        });
      } else {
        await db.sync_queue.put({ ...event, status: 'synced', server_message: '', server_doc: null });
      }
    }
  });
}

/**
 * Retire a stored conflict once the server copy proves identical to this terminal's values.
 *
 * Events rejected before the no-op rule shipped keep occupying the badge until a human picks
 * a winner, so the modal checks each one as its server copy arrives. The local row already
 * matches MongoDB, so nothing needs writing.
 */
export async function autoClearIdenticalConflict(
  eventId: string,
  serverDoc?: Record<string, unknown> | null
): Promise<boolean> {
  let cleared = false;
  await db.transaction('rw', db.sync_queue, async () => {
    const event = await db.sync_queue.get(eventId);
    if (!event || event.status !== 'conflict') return;
    if (!isIdenticalToServer(event, serverDoc ?? event.server_doc)) return;
    await db.sync_queue.put({
      ...event,
      status: 'synced',
      server_message: '',
      server_doc: null,
      resolved_note: 'Auto-cleared: this terminal’s values already match the server',
    });
    cleared = true;
  });
  return cleared;
}

export async function discardConflict(eventId: string): Promise<void> {
  await db.sync_queue.delete(eventId);
}

/**
 * A stamp the server's staleness check accepts.
 *
 * "Now" is not enough on its own: a till whose clock runs ahead can date its copy past real
 * time, and every honest retry from then on would lose to a stamp no one can reach. Outdating
 * the server copy we were shown is what lets Keep Local mean what the operator clicked.
 */
function stampAheadOfServer(serverDoc: Record<string, unknown> | null | undefined): string {
  const shown = Date.parse(docUpdatedAt(serverDoc));
  const now = Date.now();
  return new Date(Number.isFinite(shown) && shown >= now ? shown + 1000 : now).toISOString();
}

/**
 * Re-send a rejected event under a fresh id.
 *
 * The server claims every client_event_id once and never replays it, so re-pushing the same
 * id after a conflict can only ever answer "previously conflicted". A new id carrying the
 * same payload is what a retry has to mean; `bumpTimestamp` makes this terminal's version the
 * newest one so the server accepts it instead of deferring to the copy that beat it.
 */
async function reissueEvent(
  event: SyncEvent,
  note: string,
  options: { bumpTimestamp: boolean }
): Promise<SyncEvent> {
  const payload = { ...event.payload };
  if (options.bumpTimestamp) {
    const ts = stampAheadOfServer(event.server_doc);
    payload.updated_at = ts;
    const sale = payload.sale;
    if (sale && typeof sale === 'object' && !Array.isArray(sale)) {
      payload.sale = { ...(sale as Record<string, unknown>), updated_at: ts };
    }
  }
  const replacement: SyncEvent = {
    client_event_id: uuid(),
    entity_type: event.entity_type,
    action: event.action,
    payload,
    created_at: nowIso(),
    status: 'pending',
    attempts: 0,
  };
  await db.sync_queue.bulkPut([
    replacement,
    { ...event, status: 'synced' as const, server_message: '', server_doc: null, resolved_note: note },
  ]);
  return replacement;
}

/** Everything still queued for this record, so keeping the server version drops them all. */
async function supersedeQueuedEvents(event: SyncEvent, note: string): Promise<number> {
  const recordId = recordIdFor(event.entity_type, event.payload);
  const siblings = await db.sync_queue
    .where('entity_type')
    .equals(event.entity_type)
    .filter(
      (row) =>
        row.status !== 'synced' &&
        row.client_event_id !== event.client_event_id &&
        (!recordId || recordIdFor(row.entity_type, row.payload) === recordId)
    )
    .toArray();
  if (siblings.length > 0) {
    await db.sync_queue.bulkPut(
      siblings.map((row) => ({
        ...row,
        status: 'synced' as const,
        server_message: '',
        server_doc: null,
        resolved_note: note,
      }))
    );
  }
  return siblings.length;
}

/**
 * Keep this terminal's version: supersede the rejected event with a fresh push of the same
 * payload, dated now so the server stops deferring to whichever copy arrived first.
 */
export async function resolveConflictKeepLocal(eventId: string): Promise<boolean> {
  let reissued = false;
  await db.transaction('rw', db.sync_queue, async () => {
    const event = await db.sync_queue.get(eventId);
    if (!event || event.status !== 'conflict') return;
    await reissueEvent(event, 'Resolved: kept this terminal’s version', { bumpTimestamp: true });
    reissued = true;
  });
  return reissued;
}

/**
 * Keep the server's version: write MongoDB's copy over the local row, then retire the
 * rejected event and anything else still queued for that record so the pull can take over.
 */
export async function resolveConflictKeepServer(
  eventId: string,
  serverDoc: Record<string, unknown> | null
): Promise<'written' | 'dropped'> {
  const event = await db.sync_queue.get(eventId);
  if (!event || event.status !== 'conflict') return 'dropped';
  await db.transaction('rw', db.tables, async () => {
    if (serverDoc) {
      const id = typeof serverDoc.id === 'string' ? serverDoc.id : recordIdFor(event.entity_type, event.payload);
      if (id) await db.table(SYNC_TABLE_NAMES[event.entity_type]).put({ ...serverDoc, id });
    }
    await db.sync_queue.put({
      ...event,
      status: 'synced',
      server_message: '',
      server_doc: null,
      resolved_note: serverDoc
        ? 'Resolved: kept the server version'
        : 'Resolved: this record does not exist on the server',
    });
    await supersedeQueuedEvents(
      event,
      serverDoc ? 'Superseded by the server version' : 'Discarded while resolving a conflict'
    );
  });
  return serverDoc ? 'written' : 'dropped';
}

/** Re-queue a rejected event unchanged — for conflicts caused by something fixed elsewhere. */
export async function retryConflict(eventId: string): Promise<boolean> {
  let queued = false;
  await db.transaction('rw', db.sync_queue, async () => {
    const event = await db.sync_queue.get(eventId);
    if (!event || event.status !== 'conflict') return;
    await reissueEvent(event, 'Retried as a new event', { bumpTimestamp: false });
    queued = true;
  });
  return queued;
}

export async function listConflicts(): Promise<SyncEvent[]> {
  const events = await db.sync_queue.where('status').equals('conflict').toArray();
  return events.sort((a, b) => (a.created_at || '').localeCompare(b.created_at || ''));
}

export async function countsByStatus(): Promise<{ pending: number; conflict: number; synced: number }> {
  const events = await db.sync_queue.toArray();
  return {
    pending: events.filter((e) => e.status === 'pending' || e.status === 'syncing').length,
    conflict: events.filter((e) => e.status === 'conflict').length,
    synced: events.filter((e) => e.status === 'synced').length,
  };
}

/* ---------------------------------- pull application ---------------------------------- */

function entityIdsForEvents(events: SyncEvent[]): Set<string> {
  const ids = new Set<string>();
  for (const event of events) {
    const payload = event.payload as { id?: string; sale?: { id?: string } };
    if (event.entity_type === 'sale') {
      const saleId = payload.sale?.id;
      if (saleId) ids.add(saleId);
    } else if (typeof payload.id === 'string') {
      ids.add(payload.id);
    }
  }
  return ids;
}

export async function getMeta(key: string): Promise<string | undefined> {
  const row = await db.meta.get(key);
  return row?.value;
}

export async function setMeta(key: string, value: string): Promise<void> {
  await db.meta.put({ key, value });
}

export async function applyPull(pull: PullPayload): Promise<void> {
  await db.transaction(
    'rw',
    [
      db.products,
      db.serialized_units,
      db.sales,
      db.customers,
      db.stock_ledger,
      db.transfers,
      db.users_offline,
      // Suspensions and PIN resets have to reach the cached credential too, not just the PIN roster.
      db.auth_cache,
      db.settings,
      db.credit_accounts,
      db.credit_payments,
      db.vendor_credits,
      db.vendor_credit_payments,
      db.creditor_payments,
      db.audit_logs,
      db.repair_tickets,
      db.suppliers,
      db.purchase_orders,
      db.expenses,
      db.cash_drawer_shifts,
      db.warranty_claims,
      db.riders,
      db.sync_queue,
      db.meta,
    ],
    async () => {
      // Never let a pull overwrite entities that have local changes waiting to go out.
      const activeEvents = await db.sync_queue
        .where('status')
        .anyOf('pending', 'syncing', 'conflict')
        .toArray();
      const protectedIds = entityIdsForEvents(activeEvents);

      const upsertIfNewer = async <T extends { id: string; updated_at: string }>(
        table: Table<T, string>,
        incoming: T,
      ) => {
        if (protectedIds.has(incoming.id)) return;
        const existing = await table.get(incoming.id);
        if (!existing || (existing.updated_at || '') <= incoming.updated_at) {
          await table.put(incoming);
        }
      };

      // Older or partial server payloads can omit collections entirely;
      // never let a missing list crash the pull.
      const safe = <T>(value: T[] | null | undefined): T[] => (Array.isArray(value) ? value : []);

      for (const doc of safe(pull.products)) {
        if (protectedIds.has(doc.id)) continue;
        const existing = await db.products.get(doc.id);
        if (!existing || (existing.updated_at || '') <= doc.updated_at) {
          // quantity_on_hand is branch-local: the server only carries ledger deltas,
          // so a pulled product doc must never clobber the local count.
          await db.products.put({
            ...doc,
            quantity_on_hand: existing?.quantity_on_hand ?? doc.quantity_on_hand ?? 0,
            target_stock_level: existing?.target_stock_level ?? doc.target_stock_level,
          });
        }
      }
      for (const doc of safe(pull.serialized_units)) await upsertIfNewer(db.serialized_units, doc);
      for (const doc of safe(pull.sales)) await upsertIfNewer(db.sales, doc);
      for (const doc of safe(pull.customers)) await upsertIfNewer(db.customers, doc);
      for (const doc of safe(pull.transfers)) await upsertIfNewer(db.transfers, doc);
      for (const doc of safe(pull.credit_accounts)) await upsertIfNewer(db.credit_accounts, doc);

      for (const entry of safe(pull.stock_ledger)) {
        if (protectedIds.has(entry.id)) continue;
        const existing = await db.stock_ledger.get(entry.id);
        if (!existing) await db.stock_ledger.put(entry);
      }

      // Payments and audit entries are append-only: never overwrite an existing row.
      for (const payment of safe(pull.credit_payments)) {
        if (protectedIds.has(payment.id)) continue;
        const existing = await db.credit_payments.get(payment.id);
        if (!existing) await db.credit_payments.put(payment);
      }
      for (const record of safe(pull.vendor_credits)) await upsertIfNewer(db.vendor_credits, record);
      for (const payment of safe(pull.vendor_credit_payments)) {
        if (protectedIds.has(payment.id)) continue;
        const existing = await db.vendor_credit_payments.get(payment.id);
        if (!existing) await db.vendor_credit_payments.put(payment);
      }
      for (const payment of safe(pull.creditor_payments)) {
        if (protectedIds.has(payment.id)) continue;
        const existing = await db.creditor_payments.get(payment.id);
        if (!existing) await db.creditor_payments.put(payment);
      }
      for (const ticket of safe(pull.repair_tickets)) await upsertIfNewer(db.repair_tickets, ticket);
      for (const supplier of safe(pull.suppliers)) await upsertIfNewer(db.suppliers, supplier);
      for (const order of safe(pull.purchase_orders)) await upsertIfNewer(db.purchase_orders, order);
      for (const expense of safe(pull.expenses)) await upsertIfNewer(db.expenses, expense);
      for (const shift of safe(pull.cash_drawer_shifts)) await upsertIfNewer(db.cash_drawer_shifts, shift);
      for (const claim of safe(pull.warranty_claims)) await upsertIfNewer(db.warranty_claims, claim);
      for (const rider of safe(pull.riders)) await upsertIfNewer(db.riders, rider);
      for (const entry of safe(pull.audit_logs)) {
        if (protectedIds.has(entry.id)) continue;
        const existing = await db.audit_logs.get(entry.id);
        if (!existing) await db.audit_logs.put(entry);
      }

      for (const user of safe(pull.users)) {
        if (!user.id) continue;
        const existing = await db.users_offline.get(user.id);
        // Suspended or deleted since this device last heard: the credentials go, the name stays so
        // their past receipts, shifts and audit rows keep their author.
        if (!isRosterVisible(user)) {
          await revokeRosterAccess(user.id, Boolean(user.deleted));
          continue;
        }
        // A pull carries no PIN hash by design, so a newer server stamp is the only way this device
        // learns an owner reset the PIN. Left in place, the old code would keep working offline.
        const stalePin = isPinStale(existing?.pin_updated_at, user.pin_updated_at);
        const merged: OfflineUser = {
          id: user.id,
          username: user.username ?? existing?.username ?? '',
          display_name: user.display_name ?? existing?.display_name ?? '',
          role: (user.role as OfflineUser['role']) ?? existing?.role ?? 'cashier',
          // The pull carries no picture on purpose — 40KB per staff member would ride every delta.
          // Without this line a sync would erase the face the device already knows.
          avatar_url: existing?.avatar_url ?? '',
          pin_salt: stalePin ? '' : (existing?.pin_salt ?? ''),
          pin_hash: stalePin ? '' : (existing?.pin_hash ?? ''),
          pin_updated_at: user.pin_updated_at ?? existing?.pin_updated_at ?? '',
          active: true,
          updated_at: user.updated_at ?? existing?.updated_at ?? '',
        };
        if (!existing || (existing.updated_at || '') <= merged.updated_at) {
          await db.users_offline.put(merged);
        }
        if (stalePin) {
          // The cached password stays usable — resetting a PIN says nothing about it.
          await db.auth_cache.update(user.id, { pin_salt: '', pin_hash: '' });
        }
      }

      for (const settings of safe(pull.settings)) {
        if (!settings.id) continue;
        const existing = await db.settings.get(settings.id);
        // The pull is scoped to the signed-in tenant, so a local row carrying a different tenant id
        // is a scaffold this device invented — it loses to the store's document whatever its stamp.
        const foreignTenant = !!existing && existing.tenant_id !== settings.tenant_id;
        if (!existing || existing.local_draft || foreignTenant || (existing.updated_at || '') <= settings.updated_at) {
          await db.settings.put(settings);
        }
      }

      // A partial payload without server_time must not poison the delta cursor.
      if (typeof pull.server_time === 'string' && pull.server_time) {
        await db.meta.put({ key: 'last_synced_at', value: pull.server_time });
      }
    },
  );
}

/* ---------------------------------- backup & restore ---------------------------------- */

export interface BackupFile {
  app: string;
  format_version: number;
  exported_at: string;
  products: Product[];
  serialized_units: SerializedUnit[];
  sales: Sale[];
  customers: Customer[];
  stock_ledger: StockLedgerEntry[];
  transfers: Transfer[];
  users_offline: OfflineUser[];
  sync_queue: SyncEvent[];
  settings: StoreSettings[];
  meta: { key: string; value: string }[];
  credit_accounts: CreditAccount[];
  credit_payments: CreditPayment[];
  vendor_credits: VendorCredit[];
  vendor_credit_payments: VendorCreditPayment[];
  creditor_payments: CreditorPayment[];
  audit_logs: AuditLogEntry[];
  repair_tickets: RepairTicket[];
  suppliers: Supplier[];
  purchase_orders: PurchaseOrder[];
  expenses: Expense[];
  cash_drawer_shifts: CashDrawerShift[];
  warranty_claims: WarrantyClaim[];
  riders: Rider[];
}

export async function exportBackup(): Promise<BackupFile> {
  const [
    products,
    serialized_units,
    sales,
    customers,
    stock_ledger,
    transfers,
    users_offline,
    sync_queue,
    settings,
    meta,
    credit_accounts,
    credit_payments,
    vendor_credits,
    vendor_credit_payments,
    creditor_payments,
    audit_logs,
    repair_tickets,
    suppliers,
    purchase_orders,
    expenses,
    cash_drawer_shifts,
    warranty_claims,
    riders,
  ] = await Promise.all([
    db.products.toArray(),
    db.serialized_units.toArray(),
    db.sales.toArray(),
    db.customers.toArray(),
    db.stock_ledger.toArray(),
    db.transfers.toArray(),
    db.users_offline.toArray(),
    db.sync_queue.toArray(),
    db.settings.toArray(),
    db.meta.toArray(),
    db.credit_accounts.toArray(),
    db.credit_payments.toArray(),
    db.vendor_credits.toArray(),
    db.vendor_credit_payments.toArray(),
    db.creditor_payments.toArray(),
    db.audit_logs.toArray(),
    db.repair_tickets.toArray(),
    db.suppliers.toArray(),
    db.purchase_orders.toArray(),
    db.expenses.toArray(),
    db.cash_drawer_shifts.toArray(),
    db.warranty_claims.toArray(),
    db.riders.toArray(),
  ]);
  return {
    app: 'UchPOS',
    format_version: 9,
    exported_at: new Date().toISOString(),
    products,
    serialized_units,
    sales,
    customers,
    stock_ledger,
    transfers,
    users_offline,
    sync_queue,
    settings,
    meta,
    credit_accounts,
    credit_payments,
    vendor_credits,
    vendor_credit_payments,
    creditor_payments,
    audit_logs,
    repair_tickets,
    suppliers,
    purchase_orders,
    expenses,
    cash_drawer_shifts,
    warranty_claims,
    riders,
  };
}

/**
 * Which store this device is holding data for. AuthContext records it on every online
 * sign-in; the settings document is the fallback for a cache written before that existed.
 */
export async function deviceTenantId(): Promise<string> {
  const recorded = await db.meta.get(DEVICE_TENANT_KEY);
  if (recorded?.value) return recorded.value;
  const [settings] = await db.settings.toArray();
  return settings?.tenant_id ?? '';
}

export async function setDeviceTenantId(tenantId: string): Promise<void> {
  await db.meta.put({ key: DEVICE_TENANT_KEY, value: tenantId });
}

/**
 * A backup is one store's whole database, including its unsynced outbox. Restoring store
 * B's file onto a store A till would therefore queue B's sales for push under A's token,
 * which the server accepts because the tenant comes from the token, not the payload — so
 * the mismatch has to be caught here, before anything is written.
 *
 * The tenant is read from every section that can carry one, because a file that names none
 * is indistinguishable from one whose `settings` were stripped on purpose, and the older
 * single-store files this check used to wave through are exactly the ones an attacker can
 * hand over.
 */
export async function assertBackupBelongsToThisStore(file: Partial<BackupFile>): Promise<void> {
  const markers = new Set<string>();
  const collect = (rows: unknown) => {
    for (const row of Array.isArray(rows) ? rows : []) {
      const tenant = (row as Record<string, unknown> | null)?.tenant_id;
      if (typeof tenant === 'string' && tenant) markers.add(tenant);
    }
  };
  collect(file.settings);
  collect(file.users_offline);
  collect((file.meta ?? []).map((row) => (row?.key === DEVICE_TENANT_KEY ? { tenant_id: row.value } : {})));
  collect((file.sync_queue ?? []).map((event) => ({ tenant_id: event?.payload?.tenant_id })));
  const current = await deviceTenantId();
  if (current && [...markers].some((tenant) => tenant !== current)) {
    throw new UchPosError(
      'That backup belongs to a different store. Sign in to the store it came from first.',
    );
  }
  if (current && !markers.size) {
    throw new UchPosError(
      'This backup does not say which store it came from, so it cannot be restored onto a store '
        + 'that knows its own. Restore it on a device that has not signed in to any store yet.',
    );
  }
}

export async function restoreBackup(raw: unknown): Promise<void> {
  const file = raw as Partial<BackupFile> | null;
  if (!file || (file.app !== 'UchPOS' && file.app !== 'CapaPOS')) {
    throw new UchPosError('Not a UchPOS backup file');
  }
  if (typeof file.format_version !== 'number' || file.format_version < 1 || file.format_version > 9) {
    throw new UchPosError('Unsupported backup format version');
  }
  const tenantId = await deviceTenantId();
  await assertBackupBelongsToThisStore(file);
  const list = (key: keyof BackupFile): never[] =>
    (Array.isArray(file[key]) ? (file[key] as never[]) : []) as never[];

  await db.transaction(
    'rw',
    [
      db.products,
      db.serialized_units,
      db.sales,
      db.customers,
      db.stock_ledger,
      db.transfers,
      db.users_offline,
      db.sync_queue,
      db.settings,
      db.meta,
      db.credit_accounts,
      db.credit_payments,
      db.vendor_credits,
      db.vendor_credit_payments,
      db.creditor_payments,
      db.audit_logs,
      db.repair_tickets,
      db.suppliers,
      db.purchase_orders,
      db.expenses,
      db.cash_drawer_shifts,
      db.warranty_claims,
      db.riders,
    ],
    async () => {
      await Promise.all([
        db.products.clear(),
        db.serialized_units.clear(),
        db.sales.clear(),
        db.customers.clear(),
        db.stock_ledger.clear(),
        db.transfers.clear(),
        db.users_offline.clear(),
        db.sync_queue.clear(),
        db.settings.clear(),
        db.meta.clear(),
        db.credit_accounts.clear(),
        db.credit_payments.clear(),
        db.vendor_credits.clear(),
        db.vendor_credit_payments.clear(),
        db.creditor_payments.clear(),
        db.audit_logs.clear(),
        db.repair_tickets.clear(),
        db.suppliers.clear(),
        db.purchase_orders.clear(),
        db.expenses.clear(),
        db.cash_drawer_shifts.clear(),
        db.warranty_claims.clear(),
        db.riders.clear(),
      ]);
      await Promise.all([
        db.products.bulkAdd(list('products')),
        db.serialized_units.bulkAdd(list('serialized_units')),
        db.sales.bulkAdd(list('sales')),
        db.customers.bulkAdd(list('customers')),
        db.stock_ledger.bulkAdd(list('stock_ledger')),
        db.transfers.bulkAdd(list('transfers')),
        db.users_offline.bulkAdd(list('users_offline')),
        db.sync_queue.bulkAdd(list('sync_queue')),
        db.settings.bulkAdd(list('settings')),
        db.meta.bulkAdd(list('meta')),
        db.credit_accounts.bulkAdd(list('credit_accounts')),
        db.credit_payments.bulkAdd(list('credit_payments')),
        db.vendor_credits.bulkAdd(list('vendor_credits')),
        db.vendor_credit_payments.bulkAdd(list('vendor_credit_payments')),
        db.creditor_payments.bulkAdd(list('creditor_payments')),
        db.audit_logs.bulkAdd(list('audit_logs')),
        db.repair_tickets.bulkAdd(list('repair_tickets')),
        db.suppliers.bulkAdd(list('suppliers')),
        db.purchase_orders.bulkAdd(list('purchase_orders')),
        db.expenses.bulkAdd(list('expenses')),
        db.cash_drawer_shifts.bulkAdd(list('cash_drawer_shifts')),
        db.warranty_claims.bulkAdd(list('warranty_claims')),
        db.riders.bulkAdd(list('riders')),
      ]);
      // The restore replaces meta wholesale, so put back the marker the store-switch
      // guard reads — without it the next sign-in would not know what to clear.
      if (tenantId) await setDeviceTenantId(tenantId);
    },
  );
}

/* ---------------------------------- bulk data import ---------------------------------- */

export type ImportMode = 'skip' | 'update';

export interface ImportOutcome {
  added: number;
  updated: number;
  skipped: number;
  /** Products or devices whose on-hand figure moved through the stock ledger. */
  restocked: number;
  /** Opening balances that became a real receivable or payable. */
  receivables: number;
  payables: number;
}

/** Ledger movements come from a sheet correcting a count, not from an opening balance. */
const IMPORT_LEDGER_NOTE = 'Bulk import stock correction';

function emptyOutcome(): ImportOutcome {
  return { added: 0, updated: 0, skipped: 0, restocked: 0, receivables: 0, payables: 0 };
}

function dueInDays(days: number): string {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return date.toISOString().slice(0, 10);
}

async function importProductRows(
  rows: ImportRow[],
  mode: ImportMode,
  branchId: string,
  out: ImportOutcome,
): Promise<void> {
  await db.transaction('rw', [db.products, db.stock_ledger, db.sync_queue], async () => {
    for (const row of rows) {
      const record = row.record as ImportedProduct;
      const existing = row.existingId ? await db.products.get(row.existingId) : undefined;
      const ts = nowIso();
      if (!existing) {
        const product: Product = { ...record, id: uuid(), branch_id: branchId, created_at: ts, updated_at: ts };
        await db.products.put(product);
        await enqueue('product', 'create', { ...product });
        out.added += 1;
        continue;
      }
      if (mode === 'skip') {
        out.skipped += 1;
        continue;
      }
      // Never let an imported count undo stock that has already been sold.
      const wanted = record.quantity_on_hand;
      const applied = wanted < 0 ? existing.quantity_on_hand : wanted;
      const updated: Product = {
        ...existing,
        ...record,
        quantity_on_hand: applied,
        id: existing.id,
        branch_id: existing.branch_id,
        created_at: existing.created_at,
        updated_at: ts,
      };
      await db.products.put(updated);
      // The server ignores quantity_on_hand on a product update, so the movement is
      // carried by a ledger entry instead — the only path the sync model accepts.
      await enqueue('product', 'update', { ...updated });
      const change = round2(applied - existing.quantity_on_hand);
      if (change !== 0) {
        const entry: StockLedgerEntry = {
          id: uuid(),
          product_id: existing.id,
          change,
          reason: 'adjustment',
          reference: IMPORT_LEDGER_NOTE,
          branch_id: existing.branch_id,
          created_at: ts,
        };
        await db.stock_ledger.put(entry);
        await enqueue('stock_ledger', 'adjust', { ...entry });
        out.restocked += 1;
      }
      out.updated += 1;
    }
  });
}

async function importUnitRows(
  rows: ImportRow[],
  mode: ImportMode,
  branchId: string,
  out: ImportOutcome,
): Promise<void> {
  const created: SerializedUnit[] = [];
  await db.transaction('rw', [db.serialized_units, db.sync_queue], async () => {
    for (const row of rows) {
      const { notes, ...fields } = row.record as ImportedUnit;
      const existing = row.existingId ? await db.serialized_units.get(row.existingId) : undefined;
      const ts = nowIso();
      if (!existing) {
        created.push({
          ...fields,
          ...(notes ? { inspection_notes: notes } : {}),
          id: uuid(),
          status: 'in_stock',
          branch_id: branchId,
          created_at: ts,
          updated_at: ts,
        });
        out.added += 1;
        continue;
      }
      if (mode === 'skip') {
        out.skipped += 1;
        continue;
      }
      // A device that has been sold or transferred keeps its history; only its prices and
      // condition notes are corrected by the sheet.
      const updated: SerializedUnit = {
        ...existing,
        ...fields,
        // IMEI 1 is the device's identity and may have been matched from a serial column;
        // the sheet corrects everything around it, never the key itself.
        imei_1: existing.imei_1,
        ...(notes ? { inspection_notes: notes } : {}),
        id: existing.id,
        status: existing.status,
        branch_id: existing.branch_id,
        created_at: existing.created_at,
        updated_at: ts,
      };
      await db.serialized_units.put(updated);
      await enqueue('serialized_unit', 'update', { ...updated });
      out.updated += 1;
    }
    if (created.length > 0) {
      await db.serialized_units.bulkPut(created);
      for (const unit of created) await enqueue('serialized_unit', 'create', { ...unit });
    }
  });
}

async function openReceivable(
  customer: Customer,
  amount: number,
  dueDate: string | undefined,
  branchId: string,
  actorId: string,
  actorName: string,
  settings: StoreSettings,
): Promise<boolean> {
  const already = await db.credit_accounts
    .filter((account) => account.is_opening_balance === true && account.customer_id === customer.id)
    .count();
  if (already > 0) return false;
  const ts = nowIso();
  const account: CreditAccount = {
    id: uuid(),
    sale_id: '',
    is_opening_balance: true,
    customer_id: customer.id,
    customer_name: customer.name,
    customer_phone: customer.phone ?? '',
    total_amount: round2(amount),
    down_payment_amount: 0,
    waived_amount: 0,
    remaining_balance: round2(amount),
    installment_plan: 'Custom',
    due_date: dueDate || dueInDays(30),
    payment_status: 'partial',
    created_by: actorId,
    created_by_name: actorName,
    branch_id: branchId,
    currency_code: settings.currency_code ?? 'NGN',
    currency_symbol: settings.currency_symbol || '₦',
    created_at: ts,
    updated_at: ts,
  };
  await db.credit_accounts.put(account);
  await enqueue('credit_account', 'create', { ...account });
  return true;
}

async function importCustomerRows(
  rows: ImportRow[],
  mode: ImportMode,
  branchId: string,
  actorId: string,
  actorName: string,
  out: ImportOutcome,
): Promise<void> {
  // Read the currency stamps before opening the transaction: touching db.settings inside
  // a scoped write transaction throws, because that object store is not part of it.
  const settings = await ensureSettings();
  await db.transaction(
    'rw',
    [db.customers, db.credit_accounts, db.sync_queue],
    async () => {
      for (const row of rows) {
        const { opening_balance, due_date, ...fields } = row.record as ImportedCustomer;
        const existing = row.existingId ? await db.customers.get(row.existingId) : undefined;
        const ts = nowIso();
        if (!existing) {
          const customer: Customer = {
            ...fields,
            customer_type: fields.customer_type ?? 'walk_in',
            credit_limit: round2(fields.credit_limit ?? 0),
            id: uuid(),
            created_at: ts,
            updated_at: ts,
          };
          await db.customers.put(customer);
          await enqueue('customer', 'create', { ...customer });
          out.added += 1;
          if (opening_balance && opening_balance > 0) {
            if (await openReceivable(customer, opening_balance, due_date, branchId, actorId, actorName, settings)) {
              out.receivables += 1;
            }
          }
          continue;
        }
        if (mode === 'skip') {
          out.skipped += 1;
          continue;
        }
        // Blank cells in the sheet must not erase what the shop already knows.
        const merged: Customer = {
          ...existing,
          name: fields.name || existing.name,
          ...(fields.phone ? { phone: fields.phone } : {}),
          ...(fields.email ? { email: fields.email } : {}),
          ...(fields.address ? { address: fields.address } : {}),
          ...(fields.company_name ? { company_name: fields.company_name } : {}),
          ...(fields.customer_type ? { customer_type: fields.customer_type } : {}),
          ...(fields.default_price_tier ? { default_price_tier: fields.default_price_tier } : {}),
          ...(fields.notes ? { notes: fields.notes } : {}),
          credit_limit: fields.credit_limit ? round2(fields.credit_limit) : existing.credit_limit ?? 0,
          id: existing.id,
          created_at: existing.created_at,
          updated_at: ts,
        };
        await db.customers.put(merged);
        await enqueue('customer', 'update', { ...merged });
        out.updated += 1;
        if (opening_balance && opening_balance > 0) {
          if (await openReceivable(merged, opening_balance, due_date, branchId, actorId, actorName, settings)) {
            out.receivables += 1;
          }
        }
      }
    },
  );
}

async function openPayable(
  supplier: Supplier,
  amount: number,
  actorId: string,
  actorName: string,
): Promise<boolean> {
  const key = phoneKey(supplier.phone);
  const already = await db.vendor_credits
    .filter(
      (credit) =>
        credit.is_opening_balance === true &&
        (key ? phoneKey(credit.vendor_phone) === key : credit.vendor_name === supplier.name),
    )
    .count();
  if (already > 0) return false;
  const ts = nowIso();
  const value = round2(amount);
  // Goods the shop took and has not paid for is exactly what an opening payable means,
  // so it enters the two-way ledger that way rather than as a second kind of debt.
  const record: VendorCredit = {
    id: uuid(),
    branch_id: supplier.branch_id,
    vendor_name: supplier.name,
    vendor_phone: supplier.phone,
    direction: 'collected_by_us',
    item_we_collected: {
      item_type: 'accessory',
      item_name: IMPORT_OPENING_NOTE,
      condition: 'n/a',
      quantity: 1,
      unit_cost: value,
      total_value: value,
    },
    deposit_amount: 0,
    amount_paid: 0,
    net_balance: round2(0 - value - 0),
    date_collected: ts,
    status: 'unpaid',
    notes: IMPORT_OPENING_NOTE,
    recorded_by: actorId,
    recorded_by_name: actorName,
    is_opening_balance: true,
    created_at: ts,
    updated_at: ts,
  };
  await db.vendor_credits.put(record);
  await enqueue('vendor_credit', 'create', { ...record });
  return true;
}

async function importSupplierRows(
  rows: ImportRow[],
  mode: ImportMode,
  branchId: string,
  actorId: string,
  actorName: string,
  out: ImportOutcome,
): Promise<void> {
  await db.transaction(
    'rw',
    [db.suppliers, db.vendor_credits, db.sync_queue],
    async () => {
      for (const row of rows) {
        const { opening_payable, ...fields } = row.record as ImportedSupplier;
        const existing = row.existingId ? await db.suppliers.get(row.existingId) : undefined;
        const ts = nowIso();
        if (!existing) {
          const supplier: Supplier = {
            id: uuid(),
            branch_id: branchId,
            name: fields.name,
            phone: fields.phone,
            ...(fields.email ? { email: fields.email } : {}),
            ...(fields.address ? { address: fields.address } : {}),
            ...(fields.specialty ? { specialty: fields.specialty } : {}),
            ...(fields.notes ? { notes: fields.notes } : {}),
            created_at: ts,
            updated_at: ts,
          };
          await db.suppliers.put(supplier);
          await enqueue('supplier', 'create', { ...supplier });
          out.added += 1;
          if (opening_payable && opening_payable > 0) {
            if (await openPayable(supplier, opening_payable, actorId, actorName)) out.payables += 1;
          }
          continue;
        }
        if (mode === 'skip') {
          out.skipped += 1;
          continue;
        }
        const merged: Supplier = {
          ...existing,
          name: fields.name || existing.name,
          phone: fields.phone || existing.phone,
          ...(fields.email ? { email: fields.email } : {}),
          ...(fields.address ? { address: fields.address } : {}),
          ...(fields.specialty ? { specialty: fields.specialty } : {}),
          ...(fields.notes ? { notes: fields.notes } : {}),
          id: existing.id,
          created_at: existing.created_at,
          updated_at: ts,
        };
        await db.suppliers.put(merged);
        await enqueue('supplier', 'update', { ...merged });
        out.updated += 1;
        if (opening_payable && opening_payable > 0) {
          if (await openPayable(merged, opening_payable, actorId, actorName)) out.payables += 1;
        }
      }
    },
  );
}

/**
 * Writes a mapped sheet into the local store in one transaction per kind, queueing every
 * row for Atlas. Nothing here needs the network: an offline till imports into IndexedDB
 * and the outbox drains when it reconnects.
 */
export async function runDataImport(opts: {
  kind: ImportKind;
  rows: ImportRow[];
  mode: ImportMode;
  branchId: string;
  actorId: string;
  actorName: string;
  source: string;
}): Promise<ImportOutcome> {
  const rows = opts.rows.filter((row) => row.ok);
  const out = emptyOutcome();
  // Every row carries the table it was typed into, so one mixed inventory sheet writes
  // devices and counted stock in the same run.
  const byKind = (kind: ImportKind) => rows.filter((row) => row.kind === kind);
  await importProductRows(byKind('accessory'), opts.mode, opts.branchId, out);
  await importUnitRows(byKind('serialized'), opts.mode, opts.branchId, out);
  await importCustomerRows(byKind('customer'), opts.mode, opts.branchId, opts.actorId, opts.actorName, out);
  await importSupplierRows(byKind('supplier'), opts.mode, opts.branchId, opts.actorId, opts.actorName, out);
  if (out.added + out.updated + out.receivables + out.payables > 0) {
    await logAudit({
      action: 'data_imported',
      entity_type: opts.kind,
      entity_id: '',
      after: { ...out, mode: opts.mode },
      reason: `Imported ${rows.length} row${rows.length === 1 ? '' : 's'} from ${opts.source}`,
      actorId: opts.actorId,
      actorName: opts.actorName,
    });
  }
  return out;
}
