import { joinBrandModel } from './deviceName';
import type { Product, SerializedUnit } from './types';

/**
 * The till's product lookup, decided in one place.
 *
 * The grid this replaces loaded up to 120 accessory cards the moment the screen opened, which is the
 * one thing a cashier never needs while the cart is empty. Both lists the cart-first layout opens with
 * — the floating panel under the search box and the "Select Product" picker — are now the same
 * filtered view of the same in-memory catalog, so the category pill and the In Stock Only toggle mean
 * one thing everywhere instead of being re-implemented per panel.
 */

/** The whole cart-first argument, in the sentence a cashier sees before their first scan. */
export const POS_EMPTY_CART_HINT = 'Scan a barcode, search, or select a product above to add to cart.';

/** The pill that switches the category filter off. */
export const ALL_CATEGORIES = 'All';

/** Devices are not a `products.category` — they are the serialized wall, so they get a fixed key. */
export const DEVICE_CATEGORY = 'Devices';

/** A panel a cashier cannot scan in one screenful is not a panel; the rest stays reachable by typing. */
export const SEARCH_HIT_LIMIT = 8;
export const PICKER_ROW_LIMIT = 60;

/** One row of the till catalog, whether it came from the accessory shelf or the device wall. */
export interface PickerEntry {
  kind: 'serialized' | 'accessory';
  entity_id: string;
  name: string;
  /** SKU for an accessory, IMEI (or serial) for a device — the code the cart line prints. */
  identifier: string;
  category: string;
  price: number;
  cost_price: number;
  wholesale_price?: number;
  warranty_months?: number;
  /** Units in stock: 1 or 0 for a device, the shelf count for an accessory. */
  stock: number;
  image_url?: string;
  /** Every code a scanner may hand us for this row, lowercased. */
  codes: string[];
  /** Prebuilt lowercase haystack, so typing costs one `includes` per row rather than a rebuild. */
  haystack: string;
}

/** What `PosPage.addToCart` is handed. Shaped like the sale line so the page adds no fields of its own. */
export interface PosCartItem {
  type: 'serialized' | 'accessory';
  entity_id: string;
  name: string;
  serial_or_sku: string;
  qty: number;
  unit_price: number;
  cost_price: number;
  warranty_months?: number;
  catalog_price: number;
  wholesale_price?: number;
}

export interface PickerFilters {
  query?: string;
  category?: string;
  inStockOnly?: boolean;
  limit?: number;
}

/** `shown` is what the panel lists; `hiddenByFilters` is what the pill or the stock toggle put away. */
export interface PickerResult {
  shown: PickerEntry[];
  hiddenByFilters: number;
}

export interface CategoryTab {
  key: string;
  label: string;
  total: number;
  in_stock: number;
}

function code(...values: Array<string | null | undefined>): string[] {
  return values.map((value) => (value ?? '').trim().toLowerCase()).filter(Boolean);
}

export function pickerEntryFromProduct(product: Product): PickerEntry {
  const name = product.name ?? '';
  return {
    kind: 'accessory',
    entity_id: product.id,
    name,
    identifier: product.sku ?? '',
    category: product.category?.trim() || 'Uncategorised',
    price: product.selling_price,
    cost_price: product.cost_price,
    wholesale_price: product.wholesale_price,
    stock: product.quantity_on_hand ?? 0,
    image_url: product.image_url,
    codes: code(product.sku, product.barcode),
    haystack: `${name} ${product.sku ?? ''} ${product.barcode ?? ''}`.toLowerCase(),
  };
}

export function pickerEntryFromUnit(unit: SerializedUnit): PickerEntry {
  const name = joinBrandModel(unit.brand, unit.model);
  return {
    kind: 'serialized',
    entity_id: unit.id,
    name,
    identifier: unit.imei_1 || unit.serial_number || '',
    category: DEVICE_CATEGORY,
    price: unit.selling_price,
    cost_price: unit.cost_price,
    warranty_months: unit.warranty_months,
    // A device is one physical object: it is either on the wall or it is not.
    stock: unit.status === 'in_stock' ? 1 : 0,
    image_url: unit.image_url,
    codes: code(unit.imei_1, unit.imei_2, unit.serial_number),
    haystack:
      `${name} ${unit.imei_1} ${unit.imei_2 ?? ''} ${unit.serial_number ?? ''} ${unit.model} ${unit.brand}`.toLowerCase(),
  };
}

function inScope(entry: PickerEntry, category: string, inStockOnly: boolean): boolean {
  if (category !== ALL_CATEGORIES && entry.category !== category) return false;
  return inStockOnly ? entry.stock > 0 : true;
}

/**
 * Devices first, then alphabetical: a customer at the counter is usually being sold a phone, and the
 * accessories underneath it should read as the add-on list they are.
 */
function byUsefulness(a: PickerEntry, b: PickerEntry): number {
  if (a.kind !== b.kind) return a.kind === 'serialized' ? -1 : 1;
  return a.name.localeCompare(b.name);
}

export function filterPickerEntries(entries: PickerEntry[], filters: PickerFilters = {}): PickerEntry[] {
  return pickFromCatalog(entries, filters).shown;
}

export function pickFromCatalog(entries: PickerEntry[], filters: PickerFilters = {}): PickerResult {
  const query = (filters.query ?? '').trim().toLowerCase();
  const category = filters.category ?? ALL_CATEGORIES;
  const inStockOnly = filters.inStockOnly ?? true;
  const matching = query ? entries.filter((entry) => entry.haystack.includes(query)) : entries;
  const allowed = matching.filter((entry) => inScope(entry, category, inStockOnly));
  const ordered = [...allowed].sort(byUsefulness);
  return {
    shown: filters.limit === undefined ? ordered : ordered.slice(0, filters.limit),
    hiddenByFilters: matching.length - allowed.length,
  };
}

/**
 * The scan path deliberately ignores the pill and the stock toggle: a barcode is an exact answer, and a
 * cashier holding a charger should not have to notice that the Audio tab was still selected.
 */
export function exactScanMatch(entries: PickerEntry[], raw: string): PickerEntry | undefined {
  const scanned = (raw ?? '').trim().toLowerCase();
  if (!scanned) return undefined;
  const hits = entries.filter((entry) => entry.codes.includes(scanned));
  // An IMEI belongs to one device, so it outranks any product that happens to share the string — but a
  // device already off the wall is refused rather than sold twice. A sold-out SKU still rings up, which
  // is what the till has always done when In Stock Only is off.
  return (
    hits.find((entry) => entry.kind === 'serialized' && entry.stock > 0) ??
    hits.find((entry) => entry.kind === 'accessory')
  );
}

/** The cart line for a catalog row. Prices come from the catalog; the page owns tier re-pricing. */
export function cartItemFromEntry(entry: PickerEntry): PosCartItem {
  return {
    type: entry.kind,
    entity_id: entry.entity_id,
    name: entry.name,
    serial_or_sku: entry.identifier,
    qty: 1,
    unit_price: entry.price,
    cost_price: entry.cost_price,
    ...(entry.warranty_months === undefined ? {} : { warranty_months: entry.warranty_months }),
    catalog_price: entry.price,
    ...(entry.wholesale_price === undefined ? {} : { wholesale_price: entry.wholesale_price }),
  };
}

export function arrowStep(key: string): number {
  return key === 'ArrowDown' ? 1 : key === 'ArrowUp' ? -1 : 0;
}

/**
 * Walking a floating list with the arrow keys. `-1` means nothing is highlighted yet, which is how a
 * scanner's Enter reaches the exact-match path instead of grabbing row nought.
 */
export function nextActiveIndex(current: number, step: number, count: number): number {
  if (!step || count <= 0) return -1;
  if (current < 0) return step > 0 ? 0 : count - 1;
  return (current + step + count) % count;
}

/** The pill strip, built from what this store actually stocks — no hardcoded category list. */
export function categoryTabs(entries: PickerEntry[]): CategoryTab[] {
  const byCategory = new Map<string, { total: number; in_stock: number }>();
  let inStock = 0;
  for (const entry of entries) {
    const cell = byCategory.get(entry.category) ?? { total: 0, in_stock: 0 };
    cell.total += 1;
    if (entry.stock > 0) cell.in_stock += 1;
    byCategory.set(entry.category, cell);
    if (entry.stock > 0) inStock += 1;
  }
  const tabs: CategoryTab[] = [
    { key: ALL_CATEGORIES, label: ALL_CATEGORIES, total: entries.length, in_stock: inStock },
  ];
  const devices = byCategory.get(DEVICE_CATEGORY);
  if (devices) tabs.push({ key: DEVICE_CATEGORY, label: DEVICE_CATEGORY, ...devices });
  for (const [category, cell] of [...byCategory.entries()]
    .filter(([name]) => name !== DEVICE_CATEGORY)
    .sort((a, b) => a[0].localeCompare(b[0]))) {
    tabs.push({ key: category, label: category, ...cell });
  }
  return tabs;
}
