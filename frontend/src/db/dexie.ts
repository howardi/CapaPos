import Dexie, { type Table } from 'dexie';
import type {
  Customer,
  OfflineUser,
  Payment,
  Product,
  PullPayload,
  PushResponse,
  ReturnedItem,
  Sale,
  SaleItem,
  SerializedUnit,
  StockLedgerEntry,
  StoreSettings,
  SyncAction,
  SyncEntityType,
  SyncEvent,
  TradeInDetail,
  Transfer,
  TransferItem,
  TransferStatus,
} from '../lib/types';
import { DEFAULT_PRINT_SETTINGS } from '../lib/types';
import { nowIso, receiptNo, uuid } from '../lib/utils';

export const DEFAULT_BRANCH_ID = 'MAIN';

export type NewSerializedUnit = Omit<
  SerializedUnit,
  'id' | 'status' | 'sale_id' | 'sold_at' | 'branch_id' | 'created_at' | 'updated_at'
>;
export type NewProduct = Omit<Product, 'id' | 'branch_id' | 'created_at' | 'updated_at'>;
export type NewCustomer = Omit<Customer, 'id' | 'created_at' | 'updated_at'>;

export interface CheckoutInput {
  items: SaleItem[];
  discountType: 'none' | 'fixed' | 'percent';
  discountValue: number;
  payments: Payment[];
  tradeIns?: TradeInDetail[];
  customerId?: string;
  customerName?: string;
  soldBy: string;
  soldByName: string;
  branchId: string;
}

export class CapaPosError extends Error {}

export class CapaPosDB extends Dexie {
  products!: Table<Product, string>;
  serialized_units!: Table<SerializedUnit, string>;
  sales!: Table<Sale, string>;
  customers!: Table<Customer, string>;
  stock_ledger!: Table<StockLedgerEntry, string>;
  transfers!: Table<Transfer, string>;
  users_offline!: Table<OfflineUser, string>;
  sync_queue!: Table<SyncEvent, string>;
  settings!: Table<StoreSettings, string>;
  meta!: Table<{ key: string; value: string }, string>;

  constructor(name: string) {
    super(name);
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
  }
}

/* ---------------------------------------------------------------------------
 * Per-tenant database namespacing.
 *
 * Each store gets its own IndexedDB database ("CapaPOS_<tenant_id>"). A
 * logout/login by a different store on the same device opens a different
 * database, so cached data, pending sync events and PIN hashes can never
 * bleed across tenants.
 *
 * `db` is a stable proxy: every property access is forwarded to the currently
 * active tenant database, so all existing call sites keep working while the
 * underlying Dexie instance can be swapped during login.
 * ------------------------------------------------------------------------- */
let activeDb = new CapaPosDB('CapaPOS_guest');
let activeTenantId = '';

export const db = new Proxy({} as CapaPosDB, {
  get(_target, prop) {
    const value = (activeDb as unknown as Record<string | symbol, unknown>)[prop];
    return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(activeDb) : value;
  },
});

export function switchTenantDb(tenantId: string): void {
  const safe = /^[a-zA-Z0-9_-]{1,64}$/.test(tenantId) ? tenantId : 'guest';
  if (safe === activeTenantId) return;
  activeDb.close();
  activeTenantId = safe;
  activeDb = new CapaPosDB(`CapaPOS_${safe}`);
}

export function currentTenantId(): string {
  return activeTenantId;
}

export function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export function computeTotals(items: SaleItem[], discountType: 'none' | 'fixed' | 'percent', discountValue: number) {
  const subtotal = round2(items.reduce((sum, item) => sum + item.unit_price * item.qty, 0));
  const discountAmount =
    discountType === 'fixed'
      ? Math.min(round2(discountValue), subtotal)
      : discountType === 'percent'
        ? round2((subtotal * Math.min(discountValue, 100)) / 100)
        : 0;
  const total = round2(subtotal - discountAmount);
  return { subtotal, discountAmount, total };
}

export async function ensureSettings(): Promise<StoreSettings> {
  let settings = await db.settings.get(DEFAULT_BRANCH_ID);
  if (!settings) {
    const ts = nowIso();
    settings = {
      id: DEFAULT_BRANCH_ID,
      branch_id: DEFAULT_BRANCH_ID,
      branch_name: 'Main Branch',
      store_name: 'My Store',
      logo: '',
      address: '',
      phone: '',
      currency_symbol: '₦',
      receipt_footer: 'Thank you for shopping with us!',
      warranty_terms: 'Warranty covers manufacturer defects only.',
      google_sheet_id: '',
      print: { ...DEFAULT_PRINT_SETTINGS },
      created_at: ts,
      updated_at: ts,
    };
    await db.settings.put(settings);
  }
  return settings;
}

async function enqueue(entityType: SyncEntityType, action: SyncAction, payload: Record<string, unknown>): Promise<SyncEvent> {
  const event: SyncEvent = {
    client_event_id: uuid(),
    tenant_id: activeTenantId,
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

export async function updateSerializedUnit(id: string, patch: Partial<SerializedUnit>): Promise<void> {
  await db.transaction('rw', [db.serialized_units, db.sync_queue], async () => {
    const unit = await db.serialized_units.get(id);
    if (!unit) throw new CapaPosError('Device not found');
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
    if (unit.status !== 'in_stock') throw new CapaPosError('Only in-stock devices can be removed');
    const pending = await db.sync_queue
      .where('entity_type')
      .equals('serialized_unit')
      .and((e) => (e.payload as { id?: string }).id === id && e.status !== 'synced')
      .count();
    if (pending > 0) throw new CapaPosError('This device has unsynced changes; sync first');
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
    if (!product) throw new CapaPosError('Product not found');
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
    if (!product) throw new CapaPosError('Product not found');
    const next = round2(product.quantity_on_hand + change);
    if (next < 0) throw new CapaPosError('Adjustment would make stock negative');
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
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const rand = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `TRF-${stamp}-${rand}`;
}

export async function createTransfer(input: NewTransferInput): Promise<Transfer> {
  if (input.items.length === 0) throw new CapaPosError('Transfer has no items');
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
          if (!unit) throw new CapaPosError(`Device not found: ${item.serial_or_sku}`);
          if (unit.status !== 'in_stock') {
            throw new CapaPosError(`Device ${item.serial_or_sku} is not in stock (status: ${unit.status})`);
          }
          const updated = { ...unit, status: 'reserved' as const, updated_at: ts };
          await db.serialized_units.put(updated);
          await enqueue('serialized_unit', 'update', { ...updated });
        } else {
          const product = await db.products.get(item.entity_id);
          if (!product) throw new CapaPosError(`Product not found: ${item.name}`);
          if (product.quantity_on_hand < item.qty) {
            throw new CapaPosError(`Not enough stock for ${item.name} (have ${product.quantity_on_hand})`);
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
    if (!transfer) throw new CapaPosError('Transfer not found');
    if (transfer.status !== 'pending') {
      throw new CapaPosError(`Only pending transfers can be marked in transit (status: ${transfer.status})`);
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
      if (!transfer) throw new CapaPosError('Transfer not found');
      if (transfer.status !== 'pending' && transfer.status !== 'in_transit') {
        throw new CapaPosError(`Transfer cannot be cancelled (status: ${transfer.status})`);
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
      if (!transfer) throw new CapaPosError('Transfer not found');
      if (transfer.status !== 'in_transit') {
        throw new CapaPosError(`Only in-transit transfers can be received (status: ${transfer.status})`);
      }
      const ts = nowIso();
      for (const item of transfer.items) {
        if (item.type === 'serialized') {
          const unit = await db.serialized_units.get(item.entity_id);
          if (!unit) {
            throw new CapaPosError(`Device ${item.serial_or_sku} not found locally — sync first, then receive`);
          }
          const updated = { ...unit, status: 'in_stock' as const, branch_id: toBranchId, updated_at: ts };
          await db.serialized_units.put(updated);
          await enqueue('serialized_unit', 'update', { ...updated });
        } else {
          const product = await db.products.get(item.entity_id);
          if (!product) throw new CapaPosError(`Product not found locally — sync first, then receive`);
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
  const customer: Customer = { ...input, id: uuid(), created_at: ts, updated_at: ts };
  await db.transaction('rw', [db.customers, db.sync_queue], async () => {
    await db.customers.put(customer);
    await enqueue('customer', 'create', { ...customer });
  });
  return customer;
}

export async function updateCustomer(id: string, patch: Partial<Customer>): Promise<void> {
  await db.transaction('rw', [db.customers, db.sync_queue], async () => {
    const customer = await db.customers.get(id);
    if (!customer) throw new CapaPosError('Customer not found');
    const updated = { ...customer, ...patch, id, updated_at: nowIso() };
    await db.customers.put(updated);
    await enqueue('customer', 'update', { ...updated });
  });
}

/* ---------------------------------- sales ---------------------------------- */

export async function checkoutSale(input: CheckoutInput): Promise<Sale> {
  if (input.items.length === 0) throw new CapaPosError('Cart is empty');
  const { subtotal, discountAmount, total } = computeTotals(input.items, input.discountType, input.discountValue);
  const tradeIns = input.tradeIns ?? [];
  const tradeInValue = round2(tradeIns.reduce((sum, t) => sum + t.agreed_value, 0));
  const paid = round2(input.payments.reduce((sum, p) => sum + p.amount, 0));
  if (paid + tradeInValue < total) {
    throw new CapaPosError(`Payment is short: ${round2(total - paid - tradeInValue)} remaining`);
  }

  const ts = nowIso();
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
    sold_by: input.soldBy,
    sold_by_name: input.soldByName,
    branch_id: input.branchId,
    status: 'completed',
    trade_ins: tradeIns.length > 0 ? tradeIns : undefined,
    created_at: ts,
    updated_at: ts,
  };

  await db.transaction(
    'rw',
    [db.sales, db.serialized_units, db.products, db.stock_ledger, db.sync_queue],
    async () => {
      for (const unit of tradeInUnits) {
        await db.serialized_units.put(unit);
      }
      const ledgerEntries: StockLedgerEntry[] = [];
      for (const item of input.items) {
        if (item.type === 'serialized') {
          const unit = await db.serialized_units.get(item.entity_id);
          if (!unit) throw new CapaPosError(`Device not found: ${item.serial_or_sku}`);
          if (unit.status !== 'in_stock') {
            throw new CapaPosError(`Device ${item.serial_or_sku} is not in stock (status: ${unit.status})`);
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
          if (!product) throw new CapaPosError(`Product not found: ${item.name}`);
          if (product.quantity_on_hand < item.qty) {
            throw new CapaPosError(`Not enough stock for ${item.name} (have ${product.quantity_on_hand})`);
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
      await enqueue('sale', 'create', {
        sale: { ...sale },
        ledger_entries: ledgerEntries,
        trade_in_units: tradeInUnits,
      });
    },
  );
  return sale;
}

export interface RestockSpec {
  unit_id: string;
  new_status: 'in_stock' | 'returned';
}

export async function returnSale(
  saleId: string,
  returnedItems: ReturnedItem[],
  restockTargets: RestockSpec[],
  actorId: string,
  branchId: string,
): Promise<void> {
  const ts = nowIso();
  await db.transaction(
    'rw',
    [db.sales, db.serialized_units, db.products, db.stock_ledger, db.sync_queue],
    async () => {
      const sale = await db.sales.get(saleId);
      if (!sale) throw new CapaPosError('Sale not found');
      if (sale.status === 'returned') throw new CapaPosError('Sale was already returned');

      const ledgerEntries: StockLedgerEntry[] = [];
      const restockUnits: RestockSpec[] = [];
      const targetByUnit = new Map(restockTargets.map((t) => [t.unit_id, t.new_status]));

      for (const item of returnedItems) {
        if (item.type === 'serialized') {
          const unit = await db.serialized_units.get(item.entity_id);
          if (!unit) throw new CapaPosError(`Device not found: ${item.serial_or_sku}`);
          const newStatus = targetByUnit.get(item.entity_id);
          if (newStatus) {
            await db.serialized_units.put({ ...unit, status: newStatus, updated_at: ts });
            restockUnits.push({ unit_id: item.entity_id, new_status: newStatus });
          }
        } else {
          const product = await db.products.get(item.entity_id);
          if (!product) throw new CapaPosError(`Product not found: ${item.name}`);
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
        updated_at: ts,
      };
      await db.sales.put(updatedSale);
      await enqueue('sale', 'update', {
        sale: { ...updatedSale },
        restock_units: restockUnits,
        ledger_entries: ledgerEntries,
      });
    },
  );
}

/* ---------------------------------- settings ---------------------------------- */

export async function updateSettings(patch: Partial<StoreSettings>): Promise<StoreSettings> {
  let updated!: StoreSettings;
  await db.transaction('rw', [db.settings, db.sync_queue], async () => {
    const current = await ensureSettings();
    updated = { ...current, ...patch, id: current.id, updated_at: nowIso() };
    await db.settings.put(updated);
    await enqueue('settings', 'update', { ...updated });
  });
  return updated;
}

/* ---------------------------------- offline users ---------------------------------- */

export async function saveOfflineUsers(users: OfflineUser[]): Promise<void> {
  await db.transaction('rw', db.users_offline, async () => {
    for (const user of users) {
      if (!user.pin_hash) continue;
      const existing = await db.users_offline.get(user.id);
      if (!existing || (existing.updated_at || '') <= (user.updated_at || '')) {
        await db.users_offline.put(user);
      }
    }
  });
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
  await db.transaction('rw', db.sync_queue, async () => {
    for (const result of response.results) {
      const event = await db.sync_queue.get(result.client_event_id);
      if (!event) continue;
      if (result.status === 'conflict') {
        await db.sync_queue.put({ ...event, status: 'conflict', server_message: result.message });
      } else {
        await db.sync_queue.put({ ...event, status: 'synced', server_message: '' });
      }
    }
  });
}

export async function discardConflict(eventId: string): Promise<void> {
  await db.sync_queue.delete(eventId);
}

export async function retryConflict(eventId: string): Promise<void> {
  await db.transaction('rw', db.sync_queue, async () => {
    const event = await db.sync_queue.get(eventId);
    if (!event || event.status !== 'conflict') return;
    await db.sync_queue.put({ ...event, status: 'pending', server_message: '' });
  });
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
      db.settings,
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

      for (const doc of pull.products) await upsertIfNewer(db.products, doc);
      for (const doc of pull.serialized_units) await upsertIfNewer(db.serialized_units, doc);
      for (const doc of pull.sales) await upsertIfNewer(db.sales, doc);
      for (const doc of pull.customers) await upsertIfNewer(db.customers, doc);
      for (const doc of pull.transfers) await upsertIfNewer(db.transfers, doc);

      for (const entry of pull.stock_ledger) {
        if (protectedIds.has(entry.id)) continue;
        const existing = await db.stock_ledger.get(entry.id);
        if (!existing) await db.stock_ledger.put(entry);
      }

      for (const user of pull.users) {
        if (!user.id) continue;
        const existing = await db.users_offline.get(user.id);
        const merged: OfflineUser = {
          id: user.id,
          username: user.username ?? existing?.username ?? '',
          display_name: user.display_name ?? existing?.display_name ?? '',
          role: (user.role as OfflineUser['role']) ?? existing?.role ?? 'cashier',
          pin_salt: existing?.pin_salt ?? '',
          pin_hash: existing?.pin_hash ?? '',
          updated_at: user.updated_at ?? existing?.updated_at ?? '',
        };
        if (!existing || (existing.updated_at || '') <= merged.updated_at) {
          await db.users_offline.put(merged);
        }
      }

      for (const settings of pull.settings) {
        if (!settings.id) continue;
        const existing = await db.settings.get(settings.id);
        if (!existing || (existing.updated_at || '') <= settings.updated_at) {
          await db.settings.put(settings);
        }
      }

      await db.meta.put({ key: 'last_synced_at', value: pull.server_time });
    },
  );
}
