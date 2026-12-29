import { api } from '../services/api';
import type { SyncEntityType, SyncEvent } from './types';

/** Mongo collection behind each sync entity — the label a conflict is filed against. */
export const SYNC_COLLECTIONS: Record<SyncEntityType, string> = {
  sale: 'sales',
  sale_signature: 'sales',
  sale_delivery: 'sales',
  serialized_unit: 'serialized_units',
  stock_ledger: 'stock_ledger',
  product: 'products',
  customer: 'customers',
  settings: 'settings',
  transfer: 'transfers',
  credit_account: 'credit_accounts',
  credit_payment: 'credit_payments',
  vendor_credit: 'vendor_credits',
  vendor_credit_payment: 'vendor_credit_payments',
  creditor_payment: 'creditor_payments',
  audit_log: 'audit_logs',
  repair_ticket: 'repair_tickets',
  supplier: 'suppliers',
  purchase_order: 'purchase_orders',
  expense: 'expenses',
  cash_drawer_shift: 'cash_drawer_shifts',
  warranty_claim: 'warranty_claims',
  rider: 'riders',
};

/** Keys the server or the transport stamps on its own — never a real difference between two docs. */
export const VOLATILE_FIELDS = new Set(['updated_at', 'created_at', 'synced_at', '_id', 'tenant_id', 'device_id']);

export type Payload = Record<string, unknown>;

function asPayload(value: unknown): Payload {
  return value && typeof value === 'object' ? (value as Payload) : {};
}

/** The record a queued event fights over — a sale nests its doc, everything else is flat. */
export function recordIdFor(entityType: SyncEntityType, raw: unknown): string {
  const payload = asPayload(raw);
  if (entityType === 'sale') {
    const saleId = asPayload(payload.sale).id;
    if (typeof saleId === 'string' && saleId) return saleId;
  }
  for (const key of ['id', 'account_id', 'product_id', 'unit_id', 'po_id', 'order_id', 'ticket_id', 'sale_id']) {
    const value = payload[key];
    if (typeof value === 'string' && value) return value;
  }
  return '';
}

export function recordIdOf(event: SyncEvent): string {
  return recordIdFor(event.entity_type, event.payload);
}

/** The record this terminal wants to store: a sale event carries its doc under `sale`. */
export function localDocFor(event: SyncEvent): Payload {
  const payload = asPayload(event.payload);
  if (event.entity_type === 'sale') {
    const sale = asPayload(payload.sale);
    if (Object.keys(sale).length > 0) return sale;
  }
  if (event.entity_type === 'sale_signature' || event.entity_type === 'sale_delivery') {
    // `sale_id` names the record rather than being a field of it, so leaving it in the doc would
    // show a phantom difference in the conflict table.
    const { sale_id: _saleId, ...fields } = payload;
    return fields;
  }
  return payload;
}

/**
 * Entities that patch a handful of fields onto a record instead of carrying the whole document.
 * Comparing one against a full server row would report every untouched column as a difference,
 * so the server copy is narrowed to the fields this event actually speaks for.
 */
const PARTIAL_RECORD_ENTITIES = new Set<SyncEntityType>(['sale_signature', 'sale_delivery']);

export function serverDocFor(event: SyncEvent, serverDoc: Payload | null | undefined): Payload | null {
  if (!serverDoc || !PARTIAL_RECORD_ENTITIES.has(event.entity_type)) return serverDoc ?? null;
  const local = localDocFor(event);
  return Object.fromEntries(Object.keys(local).map((field) => [field, serverDoc[field]]));
}

/** Newest timestamp the terminal itself recorded for the changed record. */
export function localUpdatedAtOf(event: SyncEvent): string {
  const payload = asPayload(event.payload);
  const nested = asPayload(payload.sale);
  for (const value of [payload.updated_at, nested.updated_at, event.created_at]) {
    if (typeof value === 'string' && value) return value;
  }
  return '';
}

export function docUpdatedAt(doc: Payload | null | undefined): string {
  const value = doc?.updated_at ?? doc?.created_at;
  return typeof value === 'string' ? value : '';
}

export interface FieldDiff {
  field: string;
  local: string;
  server: string;
}

export function formatDiffValue(value: unknown): string {
  if (value === undefined) return '—';
  if (value === null) return 'null';
  if (typeof value === 'string') return value === '' ? '(empty)' : value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) {
    return value.length ? `${value.length} item${value.length === 1 ? '' : 's'}` : '(none)';
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value as Payload);
    return keys.length ? `{${keys.slice(0, 3).join(', ')}${keys.length > 3 ? ', …' : ''}}` : '(empty)';
  }
  return String(value);
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a === 'number' || typeof b === 'number') {
    const left = typeof a === 'number' ? a : Number(a);
    const right = typeof b === 'number' ? b : Number(b);
    if (Number.isFinite(left) && Number.isFinite(right)) return Math.abs(left - right) < 0.005;
  }
  if (a === null || b === null || a === undefined || b === undefined) {
    // An absent field and an explicit empty value are the same state on both ends.
    const blank = (v: unknown) => v === undefined || v === null || v === '';
    if (blank(a) && blank(b)) return true;
  }
  try {
    return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  } catch {
    return false;
  }
}

/**
 * Field-by-field difference between what this terminal wants and what the server holds.
 * Amounts compare with a kobo-wide tolerance because the server rounds money independently.
 */
export function diffRecords(local: Payload | null, server: Payload | null): FieldDiff[] {
  if (!local || !server) return [];
  const fields = new Set([...Object.keys(local), ...Object.keys(server)]);
  const diffs: FieldDiff[] = [];
  for (const field of [...fields].sort()) {
    if (VOLATILE_FIELDS.has(field) || field === 'id') continue;
    const left = local[field];
    const right = server[field];
    if (left === undefined && right === undefined) continue;
    if (sameValue(left, right)) continue;
    diffs.push({ field, local: formatDiffValue(left), server: formatDiffValue(right) });
  }
  return diffs;
}

/**
 * A rejected write that changes nothing is not a conflict — the terminal replayed a value the
 * server already holds and only the timestamps moved. Uses the same comparison the diff table
 * shows, so a row can never read "no field differences" while staying stuck as a conflict.
 * Both copies must exist: an empty local doc or a missing server doc means real work at stake.
 */
export function isIdenticalToServer(event: SyncEvent, serverDoc: Payload | null | undefined): boolean {
  if (!serverDoc) return false;
  const local = localDocFor(event);
  if (Object.keys(local).length === 0) return false;
  return diffRecords(local, serverDocFor(event, serverDoc)).length === 0;
}

export interface ServerDocLookup {
  /** The server copy, or null when MongoDB genuinely holds no such record. */
  doc: Payload | null;
  /** Set when the copy could not be read — never treat that as licence to discard local work. */
  unavailable?: string;
}

export async function lookupServerDoc(event: SyncEvent): Promise<ServerDocLookup> {
  if (event.server_doc) return { doc: event.server_doc };
  const recordId = recordIdOf(event);
  if (!recordId) {
    return { doc: null, unavailable: 'This event does not name a record id, so the server copy cannot be looked up.' };
  }
  try {
    const response = await api.syncRecord(event.entity_type, recordId);
    return {
      doc: response.found && response.doc ? response.doc : null,
      unavailable: response.found ? undefined : response.reason,
    };
  } catch (error) {
    return {
      doc: null,
      unavailable: `Server copy unavailable: ${error instanceof Error ? error.message : 'the request failed'}`,
    };
  }
}

/** `undefined` means it could not be read, which is not the same answer as "no copy". */
export async function fetchServerDoc(event: SyncEvent): Promise<Payload | null | undefined> {
  const result = await lookupServerDoc(event);
  return result.unavailable ? undefined : result.doc;
}

export function describeSyncEvent(event: SyncEvent): string {
  const payload = asPayload(event.payload);
  const sale = asPayload(payload.sale);
  const str = (value: unknown) => (typeof value === 'string' ? value : '');
  const num = (value: unknown) => (typeof value === 'number' ? value : undefined);
  switch (event.entity_type) {
    case 'sale':
      return event.action === 'create'
        ? `Sale ${str(sale.receipt_no) || str(sale.id)}`
        : `Return on ${str(sale.receipt_no) || str(sale.id)}`;
    case 'serialized_unit': {
      const label = str(payload.imei_1) || recordIdOf(event);
      return `Device ${str(payload.brand)} ${str(payload.model)} (${label})`.trim();
    }
    case 'product':
      return `Product ${str(payload.name) || str(payload.sku) || recordIdOf(event)}`;
    case 'stock_ledger': {
      const change = num(payload.change) ?? 0;
      return `Stock ${change >= 0 ? '+' : ''}${change}`;
    }
    case 'customer':
      return `Customer ${str(payload.name) || recordIdOf(event)}`;
    case 'settings':
      return 'Store settings';
    case 'transfer':
      return `Transfer ${str(payload.reference) || recordIdOf(event)}`;
    case 'credit_account':
      return `Credit terms ${recordIdOf(event)}`;
    case 'credit_payment':
      return `Credit payment ${num(payload.amount) ?? ''} (${str(payload.account_id)})`;
    case 'vendor_credit':
      return `Vendor credit ${str(payload.vendor_name) || recordIdOf(event)}`;
    case 'vendor_credit_payment':
      return `Vendor payment ${num(payload.amount) ?? ''} (${str(payload.vendor_credit_id)})`;
    case 'creditor_payment':
      return `Paid creditor ${num(payload.amount) ?? ''} (${str(payload.po_number)})`;
    case 'audit_log':
      return `Audit entry ${str(payload.action) || recordIdOf(event)}`;
    case 'repair_ticket':
      return `Repair ${str(payload.ticket_number) || recordIdOf(event)}`;
    case 'supplier':
      return `Supplier ${str(payload.name) || recordIdOf(event)}`;
    case 'purchase_order':
      return `Purchase order ${str(payload.po_number) || recordIdOf(event)}`;
    case 'expense':
      return `Expense ${str(payload.category)} ${num(payload.amount) ?? ''}`.trim();
    case 'cash_drawer_shift':
      return `Cash drawer ${recordIdOf(event)}`;
    case 'sale_signature':
      return `Signature on ${str(payload.receipt_no) || recordIdOf(event)}`;
    case 'sale_delivery':
      return `Dispatch on ${str(payload.receipt_no) || recordIdOf(event)} (${str(payload.delivery_status)})`;
    case 'warranty_claim':
      return `Warranty claim ${str(payload.claim_number) || recordIdOf(event)} (${str(payload.imei_or_serial)})`;
    case 'rider':
      return `Rider ${str(payload.name) || recordIdOf(event)} (${str(payload.phone)})`;
  }
}
