export type Role = 'cashier' | 'store_manager' | 'owner_admin';

export interface CurrencyDef {
  code: string;
  symbol: string;
  name: string;
  decimal_places: number;
}

export const CURRENCIES: CurrencyDef[] = [
  { code: 'NGN', symbol: '₦', name: 'Nigerian Naira', decimal_places: 2 },
  { code: 'USD', symbol: '$', name: 'US Dollar', decimal_places: 2 },
  { code: 'GBP', symbol: '£', name: 'British Pound', decimal_places: 2 },
  { code: 'EUR', symbol: '€', name: 'Euro', decimal_places: 2 },
  // No single glyph for the dirham survives every thermal print face, so it carries its ISO code,
  // which is how UAE receipts and invoices write it anyway.
  { code: 'AED', symbol: 'AED', name: 'UAE Dirham', decimal_places: 2 },
  { code: 'GHS', symbol: 'GH₵', name: 'Ghanaian Cedi', decimal_places: 2 },
  { code: 'KES', symbol: 'KSh', name: 'Kenyan Shilling', decimal_places: 2 },
  { code: 'ZAR', symbol: 'R', name: 'South African Rand', decimal_places: 2 },
  { code: 'CAD', symbol: 'C$', name: 'Canadian Dollar', decimal_places: 2 },
];

export type UnitStatus = 'in_stock' | 'sold' | 'reserved' | 'returned' | 'damaged' | 'trade_in_pending_check' | 'vendor_credit';

export type UnitCondition = 'Brand New' | 'Open Box' | 'Used' | 'Refurbished' | 'Damaged';

export type CarrierLock = 'Unlocked' | 'Locked';

export type PaymentMethod = 'Cash' | 'Bank Transfer' | 'POS Card' | 'Trade-In Credit';

/**
 * How money left the business. Deliberately its own vocabulary rather than `PaymentMethod`, which
 * describes money coming in and carries `Trade-In Credit`, a thing no expense can be paid with.
 */
export type ExpensePaymentMethod = 'cash' | 'bank_transfer' | 'pos_card' | 'other';

export const EXPENSE_PAYMENT_METHODS: { value: ExpensePaymentMethod; label: string }[] = [
  { value: 'cash', label: 'Cash' },
  { value: 'bank_transfer', label: 'Bank Transfer' },
  { value: 'pos_card', label: 'POS Card' },
  { value: 'other', label: 'Other' },
];

/** Expenses recorded before this field existed have no payment method, which is not the same lie as "cash". */
export function expensePaymentLabel(method?: string | null): string {
  if (!method) return 'Unspecified';
  return EXPENSE_PAYMENT_METHODS.find((m) => m.value === method)?.label ?? 'Other';
}

export type LedgerReason =
  | 'sale'
  | 'intake'
  | 'adjustment'
  | 'return'
  | 'restock'
  | 'transfer'
  | 'vendor_credit'
  | 'repair'
  | 'purchase_order';

export interface SerializedUnit {
  id: string;
  product_id?: string;
  /** Compressed device photo, capped at 320px and 50KB by the uploader, so a till can hold the whole wall offline. */
  image_url?: string;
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
  trade_in_at?: string;
  trade_in_customer?: string;
  inspection_notes?: string;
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
  /** Dealer/trade price from the owner's price list; when absent POS derives one from the wholesale margin. */
  wholesale_price?: number;
  quantity_on_hand: number;
  reorder_level: number;
  target_stock_level?: number;
  /** Compressed product photo, capped at 320px and 50KB by the uploader so a till can hold thousands offline. */
  image_url?: string;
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

export interface TradeInDetail {
  unit_id: string;
  brand: string;
  model: string;
  storage?: string;
  color?: string;
  imei_1: string;
  serial_number?: string;
  condition: 'Used' | 'Damaged' | 'Open Box';
  battery_health_pct?: number | null;
  inspection_notes?: string;
  agreed_value: number;
  customer_name: string;
  customer_phone: string;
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
  /**
   * A void is a full return the shop is declaring was never meant to stand. It reuses the return
   * machinery — and therefore its money maths — and keeps these extra fields so the receipt reads
   * VOID, with the manager who cleared it, instead of looking like a customer walk-in refund.
   */
  voided?: boolean;
  voided_at?: string;
  voided_by?: string;
  voided_by_name?: string;
  void_reason?: string;
  /** Manager PIN that cleared the override, when the operator's own role could not. */
  approved_by?: string;
  approved_by_name?: string;
  override_reason?: string;
  /** Drawer this receipt was rung up on, so a Z-report can tie money back to one person's shift. */
  shift_id?: string;
  trade_ins?: TradeInDetail[];
  credit_account_id?: string;
  customer_type?: CustomerType;
  price_tier?: PriceTier;
  company_name?: string;
  customer_tax_reg_no?: string;
  delivery_address?: string;
  dispatch_fee?: number;
  /**
   * Who settles the rider's fee: the buyer hands it over at the door, or it was already paid at the
   * counter and the store settles the rider. Missing on receipts rung up before the toggle existed, and
   * those stay silent about who pays rather than guessing a store's practice backwards.
   */
  dispatch_fee_payer?: DispatchFeePayer;
  /**
   * Dispatch tracking. Every field is optional so a counter sale still checks out in two taps;
   * the rider name and phone are copied onto the sale rather than joined, so a receipt printed
   * months later still says who actually carried the box.
   */
  rider_id?: string;
  rider_name?: string;
  rider_phone?: string;
  delivery_status?: DeliveryStatus;
  payment_on_delivery?: boolean;
  /**
   * The unpaid price of the goods that the rider carries back — never his own fee, which stays in
   * `dispatch_fee`. Receipts rung up before that rule had the fee folded in; `dispatchSplit` reads both.
   */
  pod_amount_due?: number;
  pod_settled?: boolean;
  /**
   * Proof of delivery, captured by whoever is standing at the door: who took the parcel, their mark,
   * an optional note or photo of the drop-off, and the staff account that tapped confirm. The
   * timestamp is `delivered_at`, so a parcel marked delivered by the office has no proof attached.
   */
  pod_recipient?: string;
  pod_signature?: string;
  pod_note?: string;
  pod_photo?: string;
  pod_by?: string;
  pod_by_name?: string;
  dispatched_at?: string;
  delivered_at?: string;
  /**
   * Soft-hides a settled parcel from the default Deliveries queue. Nothing is removed: the sale, its
   * totals, the printed receipt and the public verify link all stay exactly where they were.
   */
  delivery_archived?: boolean;
  currency_code?: string;
  currency_symbol?: string;
  currency_decimal_places?: number;
  /**
   * Hand-drawn acceptance, captured either at the till or by the buyer on the public verification
   * page: a PNG/WebP data URL, capped at 40KB by the pad. A mark from the street arrives with the
   * next sync pull, which is how a receipt signed at 9pm reaches the shop.
   */
  customer_signature?: string;
  customer_signed_at?: string;
  /** Typed stand-in for a customer who will not sign a screen; printed under the signature block. */
  customer_signed_name?: string;
  /**
   * The buyer taking their own copy of the receipt, days after the counter closed. Only the server
   * writes these two, so a till re-pushing its older cached copy cannot blank the proof.
   */
  receipt_downloaded_at?: string;
  receipt_download_count?: number;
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
  transfer_id?: string;
  branch_id: string;
  created_at: string;
}

export type TransferStatus = 'pending' | 'in_transit' | 'received' | 'cancelled';

export interface TransferItem {
  type: 'serialized' | 'accessory';
  entity_id: string;
  name: string;
  serial_or_sku: string;
  qty: number;
}

export interface Transfer {
  id: string;
  reference: string;
  from_branch_id: string;
  from_branch_name: string;
  to_branch_id: string;
  to_branch_name: string;
  items: TransferItem[];
  status: TransferStatus;
  notes?: string;
  created_by: string;
  created_by_name?: string;
  received_by?: string;
  received_at?: string;
  created_at: string;
  updated_at: string;
}

export type CustomerType =
  | 'walk_in'
  | 'regular'
  | 'dealer'
  | 'sub_dealer'
  | 'corporate'
  | 'credit'
  | 'repair_tech'
  | 'online_order'
  | 'vip'
  | 'staff';

export type PriceTier = 'retail' | 'wholesale';

export interface Customer {
  id: string;
  name: string;
  phone?: string;
  email?: string;
  address?: string;
  customer_type?: CustomerType;
  company_name?: string;
  tax_reg_no?: string;
  delivery_address?: string;
  default_price_tier?: PriceTier;
  credit_limit?: number;
  notes?: string;
  created_at: string;
  updated_at: string;
}

/** Bank account currencies we tag on receipts. Anything older than this field is Naira. */
export type BankCurrency = 'NGN' | 'USD';

export interface BankAccount {
  id: string;
  bank_name: string;
  account_name: string;
  account_number: string;
  is_default: boolean;
  show_on_receipt: boolean;
  /** Absent on accounts saved before currency tagging — read it with `bankCurrencyOf`. */
  currency?: BankCurrency;
  /** SWIFT / sort / routing code, only meaningful for domiciliary accounts. */
  swift_code?: string;
}

export type InstallmentPlan = 'Custom' | 'Weekly' | 'Bi-Weekly' | 'Monthly';

export type CreditStatus = 'partial' | 'paid_off' | 'returned';

export interface CreditAccount {
  id: string;
  sale_id: string;
  /** A debt carried in from the owner's old records, so it has no sale behind it. */
  is_opening_balance?: boolean;
  customer_id?: string;
  customer_name: string;
  customer_phone: string;
  total_amount: number;
  down_payment_amount: number;
  waived_amount: number;
  remaining_balance: number;
  installment_plan: InstallmentPlan;
  due_date: string;
  payment_status: CreditStatus;
  /** What the debt was for — a bill ref or "Opening balance" on a hand-keyed debtor. */
  notes?: string;
  created_by: string;
  created_by_name?: string;
  branch_id: string;
  currency_code?: string;
  currency_symbol?: string;
  created_at: string;
  updated_at: string;
}

export interface CreditPayment {
  id: string;
  account_id: string;
  amount: number;
  method: string;
  received_by: string;
  received_by_name?: string;
  branch_id: string;
  created_at: string;
}

export type VendorCreditDirection = 'collected_by_us' | 'collected_by_them' | 'swap_both';

export type VendorCreditStatus = 'unpaid' | 'partial' | 'paid' | 'returned';

export interface VendorCollectedItem {
  item_type: 'serialized' | 'accessory';
  item_name: string;
  brand?: string;
  model?: string;
  storage?: string;
  color?: string;
  condition: string;
  imei_1?: string;
  serial_number?: string;
  sku?: string;
  quantity: number;
  unit_cost?: number;
  unit_price?: number;
  total_value: number;
}

export interface VendorCreditInventoryAction {
  kind: 'serialized' | 'accessory';
  unit_ids?: string[];
  product_id?: string;
  qty?: number;
}

export interface VendorCredit {
  id: string;
  branch_id: string;
  vendor_name: string;
  vendor_phone: string;
  direction: VendorCreditDirection;
  /** A balance carried in from the owner's old records, so it has no item movement behind it. */
  is_opening_balance?: boolean;
  item_we_collected?: VendorCollectedItem;
  item_they_collected?: VendorCollectedItem;
  deposit_amount: number;
  amount_paid: number;
  net_balance: number;
  date_collected: string;
  due_date?: string;
  status: VendorCreditStatus;
  notes?: string;
  recorded_by: string;
  recorded_by_name?: string;
  inventory_we?: VendorCreditInventoryAction;
  inventory_they?: VendorCreditInventoryAction;
  created_at: string;
  updated_at: string;
}

export interface VendorCreditPayment {
  id: string;
  vendor_credit_id: string;
  amount: number;
  direction: 'we_paid_them' | 'they_paid_us';
  method: string;
  reference?: string;
  recorded_by: string;
  recorded_by_name?: string;
  branch_id: string;
  created_at: string;
}

export interface CreditorPayment {
  id: string;
  purchase_order_id: string;
  po_number: string;
  supplier_id: string;
  supplier_name: string;
  amount: number;
  method: string;
  reference?: string;
  paid_on: string;
  note?: string;
  recorded_by: string;
  recorded_by_name?: string;
  branch_id: string;
  created_at: string;
}

export type RepairDeviceType = 'Phone' | 'iPhone' | 'Tablet' | 'Laptop' | 'MacBook' | 'Desktop' | 'Other';

export type RepairStatus =
  | 'received'
  | 'diagnosing'
  | 'waiting_parts'
  | 'in_repair'
  | 'ready'
  | 'picked_up'
  | 'cancelled';

export const REPAIR_STATUS_FLOW: RepairStatus[] = [
  'received',
  'diagnosing',
  'waiting_parts',
  'in_repair',
  'ready',
  'picked_up',
];

export interface RepairPartUsed {
  product_id?: string;
  sku: string;
  name: string;
  quantity: number;
  unit_cost: number;
  unit_price: number;
}

export interface RepairPayment {
  id: string;
  kind: 'deposit' | 'final';
  method: PaymentMethod;
  amount: number;
  recorded_by: string;
  recorded_by_name?: string;
  created_at: string;
}

export interface RepairTicket {
  id: string;
  ticket_number: string;
  branch_id: string;
  customer_id?: string;
  customer_name: string;
  customer_phone: string;
  device_type: RepairDeviceType;
  brand: string;
  model: string;
  color?: string;
  imei_or_serial?: string;
  device_passcode_note?: string;
  fault_description: string;
  accessories_left?: string;
  pre_existing_conditions?: string;
  assigned_technician?: string;
  parts_used: RepairPartUsed[];
  labor_cost: number;
  estimated_total: number;
  deposit_paid: number;
  payments: RepairPayment[];
  balance_due: number;
  status: RepairStatus;
  warranty_days: number;
  date_received: string;
  estimated_ready_date?: string;
  date_picked_up?: string;
  received_by: string;
  received_by_name?: string;
  cancelled_by?: string;
  cancelled_at?: string;
  cancel_reason?: string;
  currency_code?: string;
  currency_symbol?: string;
  currency_decimal_places?: number;
  created_at: string;
  updated_at: string;
}

export interface Supplier {
  id: string;
  branch_id: string;
  name: string;
  phone: string;
  email?: string;
  address?: string;
  specialty?: string;
  notes?: string;
  created_at: string;
  updated_at: string;
}

/**
 * A dispatch rider the store sends parcels with. Deliberately store-wide rather than
 * branch-scoped: one bike boy carries for every counter, and a rider the shop has never
 * paid must not be able to reach another store's order list.
 */
export interface Rider {
  id: string;
  /** Server-derived on every write; a pulled doc carries it, a locally queued one may not. */
  tenant_id?: string;
  name: string;
  phone: string;
  /** Either the dispatch company ("Gokada", "Fez") or the bike plate ("PHC-412-QA"). */
  company_or_plate?: string;
  /** What this bike boy usually charges, pre-filled at the till. Absent means "ask each time". */
  default_fee?: number;
  notes?: string;
  active: boolean;
  /** Tombstone: a rider with deliveries on record is deactivated, never erased. */
  deleted?: boolean;
  synced_at?: string;
  created_at: string;
  updated_at: string;
}

export type DeliveryStatus = 'pending_dispatch' | 'out_for_delivery' | 'delivered' | 'failed';

/** The two ways a shop settles its bike boy, spelled out so a rider never has to ask at the gate. */
export type DispatchFeePayer = 'customer_on_delivery' | 'store_prepaid';

export type POStatus = 'draft' | 'ordered' | 'partially_received' | 'received' | 'cancelled';

export interface PurchaseOrderItem {
  product_id?: string;
  name: string;
  sku_or_model: string;
  is_serialized: boolean;
  ordered_qty: number;
  received_qty: number;
  unit_cost: number;
}

export interface PurchaseOrder {
  id: string;
  po_number: string;
  branch_id: string;
  supplier_id: string;
  supplier_name: string;
  items: PurchaseOrderItem[];
  shipping_other_cost: number;
  total_cost: number;
  status: POStatus;
  notes?: string;
  created_by: string;
  created_by_name?: string;
  created_at: string;
  updated_at: string;
}

export type WarrantyClaimType = 'customer_warranty' | 'supplier_rma';

export type WarrantyClaimStatus =
  | 'pending_inspection'
  | 'sent_to_supplier'
  | 'replaced'
  | 'repaired'
  | 'rejected'
  | 'closed';

/** The normal path through the tracker; `replaced`/`rejected` branch off `sent_to_supplier`. */
export const WARRANTY_CLAIM_STATUS_FLOW: WarrantyClaimStatus[] = [
  'pending_inspection',
  'sent_to_supplier',
  'repaired',
  'closed',
];

export const WARRANTY_CLAIM_STATUS_LABEL: Record<WarrantyClaimStatus, string> = {
  pending_inspection: 'Pending Inspection',
  sent_to_supplier: 'Sent to Supplier',
  replaced: 'Replaced',
  repaired: 'Repaired',
  rejected: 'Rejected',
  closed: 'Closed',
};

export const WARRANTY_CLAIM_TYPE_LABEL: Record<WarrantyClaimType, string> = {
  customer_warranty: 'Customer Warranty',
  supplier_rma: 'Supplier RMA',
};

export interface WarrantyClaimStatusChange {
  status: WarrantyClaimStatus;
  at: string;
  by: string;
  by_name?: string;
  note?: string;
}

export interface WarrantyClaim {
  id: string;
  claim_number: string;
  branch_id: string;
  claim_type: WarrantyClaimType;
  status: WarrantyClaimStatus;
  /** Set when the claim was raised from a known serialized device, so the timeline can join either way. */
  unit_id?: string;
  imei_or_serial: string;
  product_name: string;
  issue_description: string;
  customer_id?: string;
  customer_name?: string;
  customer_phone?: string;
  supplier_id?: string;
  supplier_name?: string;
  repair_ticket_id?: string;
  date_opened: string;
  /** Date-only string (`YYYY-MM-DD`) — never used as a pull watermark. */
  expected_return_date?: string;
  resolved_at?: string;
  resolution_notes?: string;
  status_history: WarrantyClaimStatusChange[];
  opened_by: string;
  opened_by_name?: string;
  created_at: string;
  updated_at: string;
}

export interface Expense {
  id: string;
  branch_id: string;
  category: string;
  amount: number;
  /** Absent on records made before the field existed, which reads as Unspecified, never as Cash. */
  payment_method?: ExpensePaymentMethod;
  note: string;
  date: string;
  deleted?: boolean;
  created_by?: string;
  created_by_name?: string;
  created_at: string;
  updated_at: string;
}

/**
 * A manager or owner who keyed their PIN to clear an override on someone else's till.
 * `source` records which way the PIN was checked, so an audit read can tell a server-confirmed
 * approval from one accepted offline against the cached hash.
 */
export interface ManagerApproval {
  managerId: string;
  managerName: string;
  managerRole?: Role;
  source?: 'online' | 'offline';
}

/** Everything a closed drawer is signed off on, frozen at close so the printed Z never drifts. */
export interface ShiftTally {
  sales_count: number;
  items_sold: number;
  gross_sales: number;
  discounts: number;
  refunds: number;
  repair_count: number;
  repair_revenue: number;
  credit_collected: number;
  expenses_paid: number;
  cash_in: number;
  cash_out: number;
  opening_float: number;
  expected_cash: number;
  tender: Record<PaymentMethod, number>;
}

export interface CashDrawerShift {
  id: string;
  branch_id: string;
  staff_id: string;
  staff_name: string;
  opened_at: string;
  opening_float: number;
  expected_cash: number;
  counted_cash: number;
  variance: number;
  status: 'open' | 'closed';
  closed_at?: string;
  notes?: string;
  /** Optional till identifier typed at open, so two counters in one shop stay tellable apart. */
  till_label?: string;
  /** Card slips counted at close, kept separate from cash because they bank on their own cycle. */
  counted_pos?: number;
  /** Manager who cleared an over-threshold variance, when the shop requires one. */
  approved_by?: string;
  approved_by_name?: string;
  /** The figures the drawer was reconciled against, captured the moment it closed. */
  tally?: ShiftTally;
  created_at: string;
  updated_at: string;
}

export interface CommissionRule {
  id: string;
  staff_id: string;
  staff_name: string;
  repair_rate_pct: number;
  sale_rate_pct: number;
  active: boolean;
}

export interface VerifiedReceiptItem {
  name: string;
  qty: number;
  identifier: string;
  unit: { brand?: string; model?: string; storage?: string; color?: string; condition?: string } | null;
  warranty: { status: 'active' | 'expired' | 'none'; expires_at: string | null };
}

export interface VerifiedReceipt {
  store: {
    name: string;
    branch_name?: string;
    logo_url: string;
    phone: string;
    dial_code?: string;
    currency_code?: string;
    warranty_terms?: string;
  };
  receipt_no: string;
  /**
   * Whether the sale still stands. A returned or voided slip used to arrive looking like a live
   * purchase, which is how a buyer ends up claiming cover on a phone that went back on the shelf.
   * Optional because a till running an older bundle never saw it sent.
   */
  status?: 'valid' | 'returned' | 'voided';
  purchased_at: string;
  currency_symbol: string;
  total: number | null;
  /**
   * The buyer's own acceptance, as the public page is allowed to see it: the name they typed and
   * the moment it landed. The mark itself never leaves the server on this route — a customer page
   * has no reason to show someone else their signature.
   */
  signed_name?: string;
  signed_at?: string;
  items: VerifiedReceiptItem[];
}

/** What the download-tracking call answers with, so the page can report the count back. */
export interface ReceiptDownloadTrail {
  receipt_no: string;
  downloaded_at: string;
  download_count: number;
}

/** The link a store sends out so a customer can sign a receipt from anywhere. */
export interface SignatureLink {
  url: string;
  expires_at: string;
}

/** What a signing link shows its holder: the receipt, minus everything the shop keeps to itself. */
export interface SigningInvoice {
  store: { name: string; logo_url: string; phone: string; address: string };
  receipt_no: string;
  date: string;
  customer_name: string;
  currency_symbol: string;
  currency_decimal_places: number;
  items: Array<{ name: string; qty: number; unit_price: number; amount: number }>;
  subtotal: number;
  discount: number;
  dispatch_fee: number;
  total: number;
  amount_paid: number;
  balance_due: number;
  already_signed: boolean;
  signed_at: string;
  signed_name: string;
}

export interface AuditLogEntry {
  id: string;
  actor_id: string;
  actor_name: string;
  action: string;
  entity_type: string;
  entity_id: string;
  before?: unknown;
  after?: unknown;
  reason: string;
  /**
   * Who asked for the override and who cleared it. The two are almost never the same person,
   * so an approval trail that only names the actor cannot answer the question a manager asks
   * when reading it back: whose sale was this, and who let it through?
   */
  requested_by?: string;
  requested_by_name?: string;
  approved_by?: string;
  approved_by_name?: string;
  /** The record the override touched — a sale id, a line id — so the entry points at real goods. */
  reference_id?: string;
  /** What the approval moved, in the store's currency. Negative for a refund or a markdown. */
  amount_delta?: number;
  created_at: string;
}

export type SyncEntityType =
  | 'sale'
  | 'sale_signature'
  | 'sale_delivery'
  | 'serialized_unit'
  | 'stock_ledger'
  | 'product'
  | 'customer'
  | 'settings'
  | 'transfer'
  | 'credit_account'
  | 'credit_payment'
  | 'vendor_credit'
  | 'vendor_credit_payment'
  | 'creditor_payment'
  | 'audit_log'
  | 'repair_ticket'
  | 'supplier'
  | 'purchase_order'
  | 'expense'
  | 'cash_drawer_shift'
  | 'warranty_claim'
  | 'rider';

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
  server_doc?: Record<string, unknown> | null;
  resolved_note?: string;
}

export interface OfflineUser {
  id: string;
  username: string;
  display_name: string;
  email?: string;
  role: Role;
  tenant_id?: string;
  branch_id?: string;
  is_super_admin?: boolean;
  avatar_url?: string;
  pin_salt: string;
  pin_hash: string;
  /** When the staff member's PIN was last reset server-side, so a till can spot its own copy is stale. */
  pin_updated_at?: string;
  /** False once an owner suspends the account; a suspended row must leave the unlock roster. */
  active?: boolean;
  /** True once an owner deletes the account. Historical records keep the name, the till forgets the person. */
  deleted?: boolean;
  updated_at: string;
}

export interface StoreSettings {
  id: string;
  branch_id: string;
  branch_name: string;
  store_name: string;
  store_logo_url: string;
  tagline: string;
  address: string;
  phone: string;
  phone_secondary: string;
  email: string;
  website: string;
  tax_reg_no: string;
  currency_symbol: string;
  receipt_footer: string;
  warranty_terms: string;
  google_sheet_id: string;
  /**
   * Where to ping when a buyer signs or downloads on the public receipt page. The server re-checks
   * this before every call and dials only a public https host, so an internal address here is inert.
   */
  webhook_url?: string;
  print: PrintSettings;
  theme?: ThemePreference;
  auto_lock_minutes?: number;
  allow_negative_stock?: boolean;
  max_cashier_discount_pct?: number | null;
  /**
   * Cash variance above which closing a drawer needs a manager PIN rather than a typed note.
   * Left unset, the shop keeps the lighter rule: any variance just needs a reason.
   */
  shift_variance_pin_threshold?: number | null;
  min_model_stock?: number;
  model_stock_thresholds?: Record<string, number>;
  currency_code: string;
  currency_decimal_places?: number;
  dial_code?: string;
  vendor_credit_cashier_visible?: boolean;
  vendor_credit_hide_financials?: boolean;
  repair_default_warranty_days?: number;
  bank_accounts: BankAccount[];
  receipt_templates: ReceiptTemplate[];
  commission_rules?: CommissionRule[];
  customer_types?: Partial<Record<CustomerType, boolean>>;
  wholesale_margin_pct?: number;
  dispatch_fee_default?: number;
  tenant_id?: string;
  onboarding_completed?: boolean;
  /**
   * True only on the defaults row a device writes for itself before the server has answered.
   * The sync watermark trusts `updated_at`, and a scaffold stamped "now" would outrank the store's
   * real document forever, so every merge has to be able to tell the two apart.
   */
  local_draft?: boolean;
  created_at: string;
  updated_at: string;
}

export type ThemePreference = 'dark' | 'light' | 'system';

/** The slice of settings needed to turn a typed-in phone number into an international one. */
export type PhoneContext = Pick<StoreSettings, 'currency_code'> & Partial<Pick<StoreSettings, 'dial_code'>>;

export type ReceiptFormat = 'thermal_58mm' | 'thermal_80mm' | 'invoice_a4';
export type FontScale = 'Compact' | 'Normal' | 'Large';

export interface PrintSettings {
  format: ReceiptFormat;
  auto_print: boolean;
  copies: number;
  show_logo: boolean;
  show_tagline: boolean;
  show_address: boolean;
  show_phone: boolean;
  show_email: boolean;
  show_website_or_social: boolean;
  show_tax_reg_no: boolean;
  show_cashier_name: boolean;
  show_customer_info: boolean;
  show_imei_and_serial: boolean;
  show_warranty_terms: boolean;
  show_qr_code: boolean;
  show_trade_in_details: boolean;
  show_signature_line: boolean;
  show_bank_details_58: boolean;
  show_bank_details_80: boolean;
  show_bank_details_a4: boolean;
  show_bank_only_for_transfer_or_credit: boolean;
  margin_mm: number;
  font_scale: FontScale;
}

export type ReceiptPaperSize = '58mm' | '80mm' | 'A4';
export type HeaderAlignment = 'left' | 'center' | 'split';
export type ReceiptFontStyle = 'sans' | 'mono' | 'serif';

export interface ReceiptTemplate {
  id: string;
  name: string;
  paper_size: ReceiptPaperSize;
  header_alignment: HeaderAlignment;
  font_style: ReceiptFontStyle;
  font_scale: FontScale;
  margin_mm: number;
  accent_color: string;
  show_logo: boolean;
  show_tagline: boolean;
  show_address: boolean;
  show_phone: boolean;
  show_email: boolean;
  show_website_or_social: boolean;
  show_tax_reg_no: boolean;
  show_cashier_name: boolean;
  show_customer_info: boolean;
  show_imei_and_serial: boolean;
  show_trade_in_details: boolean;
  show_warranty_terms: boolean;
  show_bank_details: boolean;
  show_qr_code: boolean;
  show_signature_line: boolean;
  show_powered_by: boolean;
  top_notice: string;
  warranty_box: string;
  footer_note: string;
  is_default: boolean;
  built_in?: boolean;
  created_at: string;
  updated_at: string;
}

export const DEFAULT_PRINT_SETTINGS: PrintSettings = {
  format: 'thermal_58mm',
  auto_print: false,
  copies: 1,
  show_logo: true,
  show_tagline: true,
  show_address: true,
  show_phone: true,
  show_email: true,
  show_website_or_social: true,
  show_tax_reg_no: true,
  show_cashier_name: true,
  show_customer_info: true,
  show_imei_and_serial: true,
  show_warranty_terms: true,
  show_qr_code: true,
  show_trade_in_details: true,
  show_signature_line: true,
  show_bank_details_58: false,
  show_bank_details_80: false,
  show_bank_details_a4: true,
  show_bank_only_for_transfer_or_credit: false,
  margin_mm: 4,
  font_scale: 'Normal',
};

export interface AuthUser {
  id: string;
  username: string;
  display_name: string;
  email?: string;
  role: Role;
  tenant_id?: string;
  branch_id?: string;
  is_super_admin?: boolean;
  avatar_url?: string;
}

/**
 * What one device keeps after an online sign-in so the same operator can unlock it
 * later with no network at all. `verifier_hash` is a PBKDF2 derivation of the
 * password, never the password itself.
 */
export interface AuthCacheEntry {
  user_id: string;
  username: string;
  display_name: string;
  email: string;
  role: Role;
  is_super_admin: boolean;
  tenant_id: string;
  branch_id: string;
  pin_salt: string;
  pin_hash: string;
  /** Mirrors the roster stamp: older than the server's copy means this PIN hash is spent. */
  pin_updated_at?: string;
  verifier_salt: string;
  verifier_hash: string;
  pbkdf2_iterations: number;
  refresh_token: string;
  refresh_expires_at: string;
  cached_at: string;
  last_used_at: string;
  failed_attempts: number;
  /** Optional because every cache row written before avatars existed simply has no key. */
  avatar_url?: string;
}

export interface LoginResponse {
  access_token: string;
  refresh_token?: string;
  refresh_expires_at?: string;
  token_type: string;
  user: AuthUser;
  offline_users: OfflineUser[];
  settings: StoreSettings | null;
  server_time: string;
}

export interface RegisterRequest {
  business_name: string;
  owner_name: string;
  email: string;
  phone: string;
  username: string;
  password: string;
  pin: string;
  currency_code: string;
}

export interface RegisterResponse extends LoginResponse {
  trial_days: number;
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
  transfers: Transfer[];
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

export interface PushResultItem {
  client_event_id: string;
  status: 'applied' | 'duplicate' | 'conflict';
  message: string;
  /** The server's copy of the record, sent with a conflict so the diff can be shown. */
  server_doc?: Record<string, unknown> | null;
}

export interface SyncRecordResponse {
  found: boolean;
  entity_type: SyncEntityType;
  collection: string;
  record_id: string;
  doc: Record<string, unknown> | null;
  reason?: string;
  server_time: string;
}

export interface PushResponse {
  results: PushResultItem[];
  server_time: string;
}

/* ---------------------------------- billing ---------------------------------- */

export type PlanId = 'trial' | 'starter' | 'pro' | 'enterprise';
export type SubscriptionStatus = 'trialing' | 'active' | 'past_due' | 'suspended' | 'cancelled';
export type BillingCycle = 'monthly' | 'annual';
export type BillingProvider = 'paystack' | 'flutterwave' | 'manual';

export interface SubscriptionLimits {
  max_branches: number;
  max_users: number;
  enable_repairs: boolean;
  enable_suppliers_po: boolean;
  enable_whatsapp_alerts: boolean;
}

export interface PlanInfo {
  plan_id: PlanId;
  name: string;
  description: string;
  price_monthly: number;
  price_annual: number;
  trial_days?: number;
  limits: SubscriptionLimits;
  features: string[];
}

export interface Subscription {
  tenant_id: string;
  plan_id: PlanId;
  status: SubscriptionStatus;
  billing_cycle: BillingCycle;
  trial_ends_at?: string | null;
  current_period_start?: string | null;
  current_period_end?: string | null;
  grace_period_ends_at?: string | null;
  limits: SubscriptionLimits;
  provider: BillingProvider;
  last_payment_reference?: string | null;
  amount_paid: number;
  currency: string;
  created_at: string;
  updated_at: string;
}

export interface BillingTransaction {
  id: string;
  reference: string;
  tenant_id: string;
  provider: BillingProvider;
  status: 'pending' | 'success' | 'failed';
  amount: number;
  currency: string;
  plan_id: PlanId;
  billing_cycle: BillingCycle;
  created_at: string;
  updated_at: string;
}

export interface SubscriptionUsage {
  branches: number;
  users: number;
}

export interface SubscriptionSnapshot {
  subscription: Subscription;
  plans: PlanInfo[];
  usage: SubscriptionUsage;
  server_time: string;
}

export interface CheckoutInit {
  authorization_url: string;
  reference: string;
  public_key: string;
}

export interface SuperAdminTenant {
  tenant_id: string;
  store_name: string;
  store_phone: string;
  store_email: string;
  owner_name: string;
  owner_username: string;
  branches_count: number;
  users_count: number;
  plan_id: PlanId;
  status: SubscriptionStatus;
  billing_cycle: BillingCycle;
  trial_ends_at?: string | null;
  current_period_end?: string | null;
  provider: BillingProvider;
  amount_paid: number;
  last_synced_at: string;
  updated_at: string;
}

export interface SuperAdminKpis {
  total_tenants: number;
  active_paying: number;
  trialing: number;
  suspended: number;
  past_due: number;
  mrr: number;
  sync_error_stores: number;
  sync_errors: number;
  pending_sync_events: number;
  server_time: string;
}

export interface SuperAdminUserRow {
  id: string;
  username: string;
  display_name: string;
  role: Role;
  active: boolean;
  created_at: string;
}

export interface SuperAdminTenantDetail {
  tenant_id: string;
  subscription: Subscription;
  profile: {
    store_name: string;
    store_phone: string;
    store_email: string;
    owner_name: string;
    owner_username: string;
    branches_count: number;
    users_count: number;
    last_synced_at: string;
  };
  users: SuperAdminUserRow[];
  sync_health: { conflicts: number; processing: number };
  transactions: BillingTransaction[];
}
