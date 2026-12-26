export type Role = 'cashier' | 'store_manager' | 'owner_admin';

export type UnitStatus = 'in_stock' | 'sold' | 'reserved' | 'returned' | 'damaged';

export type UnitCondition = 'Brand New' | 'Open Box' | 'Used' | 'Refurbished';

export type CarrierLock = 'Unlocked' | 'Locked';

export type PaymentMethod = 'Cash' | 'Bank Transfer' | 'POS Card';

export type LedgerReason = 'sale' | 'intake' | 'adjustment' | 'return' | 'restock';

export interface SerializedUnit {
  id: string;
  product_id?: string;
  imei_1: string;
  imei_2?: string;
  serial_number?: string;
  brand: string;
  model: string;
  storage?: string;
  ram?: string;
  color?: string;
  condition: UnitCondition;
  battery_health_pct?: number | null;
  carrier_lock_status: CarrierLock;
  cost_price: number;
  selling_price: number;
  warranty_months: number;
  status: UnitStatus;
  sale_id?: string;
  sold_at?: string;
  branch_id: string;
  created_at: string;
  updated_at: string;
}

export interface Product {
  id: string;
  sku: string;
  barcode?: string;
  name: string;
  category: string;
  compatible_models: string[];
  cost_price: number;
  selling_price: number;
  quantity_on_hand: number;
  reorder_level: number;
  branch_id: string;
  created_at: string;
  updated_at: string;
}

export interface SaleItem {
  type: 'serialized' | 'accessory';
  entity_id: string;
  name: string;
  serial_or_sku: string;
  qty: number;
  unit_price: number;
  cost_price: number;
  warranty_months?: number;
}

export interface Payment {
  method: PaymentMethod;
  amount: number;
}

export interface ReturnedItem {
  entity_id: string;
  type: 'serialized' | 'accessory';
  name: string;
  serial_or_sku: string;
  qty: number;
  refund_amount: number;
  restocked: boolean;
}

export interface Sale {
  id: string;
  receipt_no: string;
  items: SaleItem[];
  subtotal: number;
  discount_type: 'none' | 'fixed' | 'percent';
  discount_value: number;
  discount_amount: number;
  total: number;
  payments: Payment[];
  customer_id?: string;
  customer_name?: string;
  sold_by: string;
  sold_by_name?: string;
  branch_id: string;
  status: 'completed' | 'returned';
  returned_items?: ReturnedItem[];
  returned_at?: string;
  returned_by?: string;
  created_at: string;
  updated_at: string;
}

export interface StockLedgerEntry {
  id: string;
  product_id?: string;
  serialized_unit_id?: string;
  change: number;
  reason: LedgerReason;
  reference?: string;
  sale_id?: string;
  branch_id: string;
  created_at: string;
}

export interface Customer {
  id: string;
  name: string;
  phone?: string;
  email?: string;
  address?: string;
  created_at: string;
  updated_at: string;
}

export type SyncEntityType =
  | 'sale'
  | 'serialized_unit'
  | 'stock_ledger'
  | 'product'
  | 'customer'
  | 'settings';

export type SyncAction = 'create' | 'update' | 'adjust';

export type SyncEventStatus = 'pending' | 'syncing' | 'synced' | 'conflict';

export interface SyncEvent {
  client_event_id: string;
  entity_type: SyncEntityType;
  action: SyncAction;
  payload: Record<string, unknown>;
  created_at: string;
  status: SyncEventStatus;
  attempts: number;
  last_attempt_at?: string;
  server_message?: string;
}

export interface OfflineUser {
  id: string;
  username: string;
  display_name: string;
  role: Role;
  pin_salt: string;
  pin_hash: string;
  updated_at: string;
}

export interface StoreSettings {
  id: string;
  branch_id: string;
  branch_name: string;
  store_name: string;
  logo: string;
  address: string;
  phone: string;
  currency_symbol: string;
  receipt_footer: string;
  warranty_terms: string;
  created_at: string;
  updated_at: string;
}

export interface AuthUser {
  id: string;
  username: string;
  display_name: string;
  role: Role;
}

export interface LoginResponse {
  access_token: string;
  token_type: string;
  user: AuthUser;
  offline_users: OfflineUser[];
  settings: StoreSettings | null;
  server_time: string;
}

export interface PullPayload {
  server_time: string;
  products: Product[];
  serialized_units: SerializedUnit[];
  sales: Sale[];
  customers: Customer[];
  stock_ledger: StockLedgerEntry[];
  users: Partial<OfflineUser>[];
  settings: StoreSettings[];
}

export interface PushResultItem {
  client_event_id: string;
  status: 'applied' | 'duplicate' | 'conflict';
  message: string;
}

export interface PushResponse {
  results: PushResultItem[];
  server_time: string;
}
