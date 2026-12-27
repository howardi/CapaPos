import type { CustomerType, PriceTier, StoreSettings } from './types';

export interface CustomerTypeBehavior {
  /** POS pre-fills/ suggests the wholesale price and tags the line with a tier badge. */
  wholesale_price: boolean;
  /** POS exposes the credit / installment toggle for this buyer. */
  credit_allowed: boolean;
  /** Checkout forces the A4 invoice template with company + tax details. */
  invoice_required: boolean;
  /** POS reveals the delivery address block and dispatch-fee line. */
  delivery_required: boolean;
  /** POS skips the customer capture form entirely. */
  fast_checkout: boolean;
}

export interface CustomerTypeDef {
  value: CustomerType;
  label: string;
  /** Who the cashier is selling to, spelled out for the POS picker. */
  pos_label: string;
  /** Text + subtle background tones that stay legible in both themes. */
  badge: string;
  hint: string;
  price_tier: PriceTier;
  behavior: CustomerTypeBehavior;
}

const NO_BEHAVIOR: CustomerTypeBehavior = {
  wholesale_price: false,
  credit_allowed: false,
  invoice_required: false,
  delivery_required: false,
  fast_checkout: false,
};

export const CUSTOMER_TYPES: CustomerTypeDef[] = [
  {
    value: 'walk_in',
    label: 'Walk-in',
    pos_label: 'Walk-in Customer',
    badge: 'text-slate-300 bg-slate-500/15',
    hint: 'Counter sale, no customer capture needed',
    price_tier: 'retail',
    behavior: { ...NO_BEHAVIOR, fast_checkout: true },
  },
  {
    value: 'regular',
    label: 'Regular',
    pos_label: 'Regular Customer',
    badge: 'text-sky-300 bg-sky-500/15',
    hint: 'Repeat retail customer on shop price',
    price_tier: 'retail',
    behavior: { ...NO_BEHAVIOR, credit_allowed: true },
  },
  {
    value: 'dealer',
    label: 'Dealer',
    pos_label: 'Dealer / Reseller',
    badge: 'text-emerald-300 bg-emerald-500/15',
    hint: 'Buys at wholesale — price suggestion on',
    price_tier: 'wholesale',
    behavior: { ...NO_BEHAVIOR, wholesale_price: true },
  },
  {
    value: 'sub_dealer',
    label: 'Sub-dealer',
    pos_label: 'Sub-dealer / Runner',
    badge: 'text-emerald-300 bg-emerald-500/15',
    hint: 'Wholesale plus running-account payments',
    price_tier: 'wholesale',
    behavior: { ...NO_BEHAVIOR, wholesale_price: true, credit_allowed: true },
  },
  {
    value: 'corporate',
    label: 'Corporate',
    pos_label: 'Corporate / B2B',
    badge: 'text-violet-300 bg-violet-500/15',
    hint: 'Auto A4 invoice with company and tax details',
    price_tier: 'retail',
    behavior: { ...NO_BEHAVIOR, invoice_required: true, credit_allowed: true },
  },
  {
    value: 'credit',
    label: 'Credit',
    pos_label: 'Credit / Installment',
    badge: 'text-amber-300 bg-amber-500/15',
    hint: 'Layaway / installments against a credit limit',
    price_tier: 'retail',
    behavior: { ...NO_BEHAVIOR, credit_allowed: true },
  },
  {
    value: 'repair_tech',
    label: 'Repair Tech',
    pos_label: 'Repair Shop / Tech',
    badge: 'text-purple-300 bg-purple-500/15',
    hint: 'Buys spare parts at trade price',
    price_tier: 'wholesale',
    behavior: { ...NO_BEHAVIOR, wholesale_price: true },
  },
  {
    value: 'online_order',
    label: 'Online Order',
    pos_label: 'Online / Waybill Order',
    badge: 'text-sky-300 bg-sky-500/15',
    hint: 'Shows delivery address and dispatch fee',
    price_tier: 'retail',
    behavior: { ...NO_BEHAVIOR, delivery_required: true },
  },
  {
    value: 'vip',
    label: 'VIP',
    pos_label: 'VIP Customer',
    badge: 'text-amber-300 bg-amber-500/15',
    hint: 'Priority service with wider discount leeway',
    price_tier: 'retail',
    behavior: { ...NO_BEHAVIOR, credit_allowed: true },
  },
  {
    value: 'staff',
    label: 'Staff',
    pos_label: 'Staff / Internal',
    badge: 'text-slate-300 bg-slate-500/15',
    hint: 'Internal purchase on staff terms',
    price_tier: 'wholesale',
    behavior: { ...NO_BEHAVIOR, wholesale_price: true, fast_checkout: true },
  },
];

const TYPE_MAP = new Map(CUSTOMER_TYPES.map((t) => [t.value, t]));

export const ALL_CUSTOMER_TYPE_VALUES = CUSTOMER_TYPES.map((t) => t.value);

export function customerTypeDef(type: CustomerType | undefined | null): CustomerTypeDef | undefined {
  return type ? TYPE_MAP.get(type) : undefined;
}

export function customerTypeLabel(type: CustomerType | undefined | null): string {
  return customerTypeDef(type)?.label ?? 'Walk-in';
}

export function customerTypeBadge(type: CustomerType | undefined | null): string {
  return customerTypeDef(type)?.badge ?? CUSTOMER_TYPES[0].badge;
}

export function isCustomerType(value: unknown): value is CustomerType {
  return typeof value === 'string' && TYPE_MAP.has(value as CustomerType);
}

/** Every type ships enabled in POS until the owner switches it off in Settings. */
export function defaultPosCustomerTypes(): Record<CustomerType, boolean> {
  return Object.fromEntries(ALL_CUSTOMER_TYPE_VALUES.map((v) => [v, true])) as Record<CustomerType, boolean>;
}

export function posVisibleCustomerTypes(settings: StoreSettings): CustomerType[] {
  const configured = settings.customer_types;
  return CUSTOMER_TYPES.filter((t) => configured?.[t.value] !== false).map((t) => t.value);
}

export function behaviorFor(type: CustomerType | undefined | null): CustomerTypeBehavior {
  return customerTypeDef(type)?.behavior ?? NO_BEHAVIOR;
}
