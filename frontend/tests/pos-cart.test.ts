import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  ALL_CATEGORIES,
  DEVICE_CATEGORY,
  PICKER_ROW_LIMIT,
  POS_EMPTY_CART_HINT,
  SEARCH_HIT_LIMIT,
  arrowStep,
  cartItemFromEntry,
  categoryTabs,
  exactScanMatch,
  filterPickerEntries,
  nextActiveIndex,
  pickFromCatalog,
  pickerEntryFromProduct,
  pickerEntryFromUnit,
} from '../src/lib/posCart';
import type { Product, SerializedUnit } from '../src/lib/types';

/**
 * The till used to spend its main column on a 48-card "Browse products" grid that a cashier scanning a
 * charger never looks at. Everything below is the cart-first replacement: one catalog, one filter pass,
 * and the rules that decide what a scan, a keystroke or a click on a dropdown row is allowed to do.
 *
 * The two rules worth dying on are the money-safety one — a device already off the wall is refused, not
 * sold twice — and the privacy one, which is why `PickerRow` gets its own source gate below.
 */

const posSource = readFileSync(new URL('../src/pages/PosPage.tsx', import.meta.url), 'utf8');

let seq = 0;

function product(overrides: Partial<Product> = {}): Product {
  seq += 1;
  return {
    id: `prod-${seq}`,
    sku: `SKU-${seq}`,
    name: `Product ${seq}`,
    category: 'Accessories',
    compatible_models: [],
    cost_price: 800,
    selling_price: 1_500,
    quantity_on_hand: 5,
    reorder_level: 2,
    branch_id: 'branch-1',
    created_at: '2026-01-15T09:00:00.000Z',
    updated_at: '2026-01-15T09:00:00.000Z',
    ...overrides,
  };
}

function unit(overrides: Partial<SerializedUnit> = {}): SerializedUnit {
  seq += 1;
  return {
    id: `unit-${seq}`,
    imei_1: `354900${String(100000 + seq)}`,
    brand: 'Infinix',
    model: `Hot 40 ${seq}`,
    condition: 'Brand New',
    carrier_lock_status: 'Unlocked',
    cost_price: 120_000,
    selling_price: 185_000,
    warranty_months: 12,
    status: 'in_stock',
    branch_id: 'branch-1',
    created_at: '2026-01-15T09:00:00.000Z',
    updated_at: '2026-01-15T09:00:00.000Z',
    ...overrides,
  };
}

const anker = pickerEntryFromProduct(
  product({
    sku: 'ANK-NANO-65',
    barcode: '897234006512',
    name: 'Anker Nano II 65W',
    category: 'Chargers',
    quantity_on_hand: 7,
    wholesale_price: 1_100,
  }),
);
const cable = pickerEntryFromProduct(
  product({ sku: 'CB-USB-C', name: 'USB-C Cable 1m', category: 'Cables', quantity_on_hand: 0 }),
);
const s22 = pickerEntryFromUnit(unit({ brand: 'Samsung', model: 'Galaxy S22 Ultra', imei_1: '990011223344556' }));
const s23Sold = pickerEntryFromUnit(
  unit({ brand: 'Samsung', model: 'Galaxy S23', imei_1: '990055667788990', status: 'sold' }),
);
const catalog = [anker, cable, s22, s23Sold];

describe('empty cart state on load', () => {
  it('says exactly what the cashier can do next', () => {
    expect(POS_EMPTY_CART_HINT).toBe('Scan a barcode, search, or select a product above to add to cart.');
  });

  it('renders the cart as the main area instead of a product grid', () => {
    expect(posSource).not.toContain("'Browse products'");
    expect(posSource).not.toContain('browseCells');
    expect(posSource).toContain('POS_EMPTY_CART_HINT');
    expect(posSource).toContain('{cartCardNode}');
  });

  it('keeps the controls a cashier already relies on', () => {
    for (const marker of ['Scan barcode / IMEI / serial', 'In Stock Only', 'F2', 'F8']) {
      expect(posSource, marker).toContain(marker);
    }
  });
});

describe('product picker dropdown', () => {
  it('is opened by the arrow in the search bar and by nothing else', () => {
    expect(posSource).toContain('aria-label="Browse products"');
    expect(posSource).toContain('aria-expanded={pickerOpen}');
    expect(posSource).toContain('onClick={togglePicker}');
    expect(posSource).toContain('rotate-180');
    // The duplicate pill in the category row is what truncated the category names.
    expect(posSource).not.toContain('Select Product');
  });

  it('still honours the active pill and the stock toggle', () => {
    // One filtered view for both panels — the pill cannot mean one thing to search and another to browse.
    expect(posSource).toContain('pickFromCatalog(catalog, { category: browseCategory, inStockOnly');
    expect(posSource).toContain('PICKER_ROW_LIMIT');
    expect(PICKER_ROW_LIMIT).toBe(60);
  });

  it('floats over the cart rather than shoving it down the page', () => {
    expect(posSource).toContain('top-full z-30');
  });

  it('keeps the F2 hint out of the arrow’s way on a phone', () => {
    expect(posSource).toContain('hidden sm:block');
    expect(posSource).toContain('sm:pr-20');
  });

  it('never puts a cost price or a margin in front of a cashier picking a line', () => {
    const picker = posSource.slice(posSource.indexOf('function PickerRow('));
    const body = picker.slice(0, picker.indexOf('\n}', picker.indexOf('onPick(entry)')));
    expect(body).not.toContain('cost_price');
    expect(body).toContain('entry.price');
    expect(body).toContain('entry.stock');
  });
});

describe('scan-to-add', () => {
  it('matches a device by IMEI and an accessory by SKU or barcode', () => {
    expect(exactScanMatch(catalog, '990011223344556')?.entity_id).toBe(s22.entity_id);
    expect(exactScanMatch(catalog, 'ANK-NANO-65')?.entity_id).toBe(anker.entity_id);
    expect(exactScanMatch(catalog, '897234006512')?.entity_id).toBe(anker.entity_id);
  });

  it('ignores the case and the padding a scanner hands over', () => {
    expect(exactScanMatch(catalog, '  ank-nano-65  ')?.entity_id).toBe(anker.entity_id);
  });

  it('refuses a device that is no longer on the wall', () => {
    expect(exactScanMatch(catalog, '990055667788990')).toBeUndefined();
  });

  it('still rings up a sold-out accessory, which is what the till does today', () => {
    expect(exactScanMatch(catalog, 'CB-USB-C')?.entity_id).toBe(cable.entity_id);
  });

  it('lets the device outrank a product that happens to share its code', () => {
    const squatter = pickerEntryFromProduct(product({ sku: '990011223344556', name: 'Mystery Box' }));
    expect(exactScanMatch([...catalog, squatter], '990011223344556')?.kind).toBe('serialized');
  });

  it('answers nothing for a blank or unknown code so the cart stays untouched', () => {
    expect(exactScanMatch(catalog, '')).toBeUndefined();
    expect(exactScanMatch(catalog, '   ')).toBeUndefined();
    expect(exactScanMatch(catalog, '9999')).toBeUndefined();
  });
});

describe('search dropdown filtering', () => {
  it('searches name, SKU and code rather than only the name', () => {
    expect(filterPickerEntries(catalog, { query: 'nano' })).toHaveLength(1);
    expect(filterPickerEntries(catalog, { query: '897234006512' }).map((e) => e.entity_id)).toContain(
      anker.entity_id,
    );
    // A device's IMEI is searchable, and so is the brand the stock sheet put on it.
    expect(filterPickerEntries(catalog, { query: '990011223344556' })[0].entity_id).toBe(s22.entity_id);
  });

  it('de-doubles the brand the way the rest of the till does', () => {
    expect(s22.name).toBe('Samsung Galaxy S22 Ultra');
    expect(
      pickerEntryFromUnit(unit({ brand: 'Samsung', model: 'Samsung Galaxy S21' })).name,
    ).toBe('Samsung Galaxy S21');
  });

  it('respects the active category pill', () => {
    expect(pickFromCatalog(catalog, { category: 'Chargers', inStockOnly: false }).shown).toEqual([anker]);
    expect(pickFromCatalog(catalog, { category: DEVICE_CATEGORY, inStockOnly: false }).shown.map((e) => e.entity_id)).toEqual([
      s22.entity_id,
      s23Sold.entity_id,
    ]);
  });

  it('respects In Stock Only — and counts what it hid', () => {
    const withSold = pickFromCatalog(catalog, { inStockOnly: false });
    const onWall = pickFromCatalog(catalog, { inStockOnly: true });
    expect(withSold.shown).toHaveLength(4);
    expect(onWall.shown.map((e) => e.entity_id)).toEqual([s22.entity_id, anker.entity_id]);
    expect(onWall.hiddenByFilters).toBe(2);
    expect(withSold.hiddenByFilters).toBe(0);
  });

  it('attributes the hiding to the filter that did it', () => {
    const chargersOnly = pickFromCatalog(catalog, { category: 'Chargers', inStockOnly: false });
    expect(chargersOnly.hiddenByFilters).toBe(3);
  });

  it('defaults to In Stock Only, because that is the answer a cashier wants by default', () => {
    expect(pickFromCatalog(catalog).shown.every((e) => e.stock > 0)).toBe(true);
  });

  it('puts devices before accessories, then alphabetical inside each group', () => {
    const ordered = pickFromCatalog([...catalog], { inStockOnly: false }).shown.map((e) => e.name);
    expect(ordered).toEqual([
      'Samsung Galaxy S22 Ultra',
      'Samsung Galaxy S23',
      'Anker Nano II 65W',
      'USB-C Cable 1m',
    ]);
  });

  it('shortens to the panel height and reports the overflow truthfully', () => {
    const crowded = Array.from({ length: 20 }, (_, index) =>
      pickerEntryFromProduct(product({ name: `Case ${index}`, category: 'Cases' })),
    );
    const result = pickFromCatalog(crowded, { limit: SEARCH_HIT_LIMIT });
    expect(result.shown).toHaveLength(SEARCH_HIT_LIMIT);
    expect(result.hiddenByFilters).toBe(0);
  });
});

describe('picking a row adds the cart line the page needs', () => {
  it('carries the accessory price, cost and wholesale across unchanged', () => {
    expect(cartItemFromEntry(anker)).toEqual({
      type: 'accessory',
      entity_id: anker.entity_id,
      name: 'Anker Nano II 65W',
      serial_or_sku: 'ANK-NANO-65',
      qty: 1,
      unit_price: 1_500,
      cost_price: 800,
      catalog_price: 1_500,
      wholesale_price: 1_100,
    });
  });

  it('prints the IMEI on the line and keeps the warranty for a device', () => {
    const line = cartItemFromEntry(s22);
    expect(line.type).toBe('serialized');
    expect(line.serial_or_sku).toBe('990011223344556');
    expect(line.warranty_months).toBe(12);
    expect(line.unit_price).toBe(185_000);
  });

  it('leaves out the keys a row genuinely does not have', () => {
    expect('wholesale_price' in cartItemFromEntry(cable)).toBe(false);
    expect('warranty_months' in cartItemFromEntry(cable)).toBe(false);
  });

  it('never turns a missing cost price into a free item', () => {
    const zeroCost = pickerEntryFromProduct(product({ cost_price: 0, wholesale_price: undefined }));
    expect(cartItemFromEntry(zeroCost).cost_price).toBe(0);
    expect(cartItemFromEntry(zeroCost).wholesale_price).toBeUndefined();
  });
});

describe('arrow keys and escape', () => {
  it('turns the two arrow keys into a step and everything else into nothing', () => {
    expect(arrowStep('ArrowDown')).toBe(1);
    expect(arrowStep('ArrowUp')).toBe(-1);
    expect(arrowStep('Enter')).toBe(0);
  });

  it('starts at the top and wraps at both ends', () => {
    expect(nextActiveIndex(-1, 1, 4)).toBe(0);
    expect(nextActiveIndex(-1, -1, 4)).toBe(3);
    expect(nextActiveIndex(3, 1, 4)).toBe(0);
    expect(nextActiveIndex(0, -1, 4)).toBe(3);
    expect(nextActiveIndex(2, 1, 0)).toBe(-1);
  });

  it('leaves nothing highlighted while the panel is closed, so Enter falls through to the scan', () => {
    expect(nextActiveIndex(-1, 1, 0)).toBe(-1);
    expect(posSource).toContain('activeIndex >= 0 ? openRows[activeIndex] : undefined');
    expect(posSource).toContain('exactScanMatch(catalog, query)');
  });

  it('swallows Escape inside the search box so the checkout sheet stays open', () => {
    expect(posSource).toContain('event.stopPropagation()');
  });
});

describe('category tabs', () => {
  it('lists what this store actually stocks, All first and Devices second', () => {
    const tabs = categoryTabs(catalog);
    expect(tabs.map((t) => t.key)).toEqual([ALL_CATEGORIES, DEVICE_CATEGORY, 'Cables', 'Chargers']);
    expect(tabs[0]).toEqual({ key: ALL_CATEGORIES, label: ALL_CATEGORIES, total: 4, in_stock: 2 });
    expect(tabs[1].in_stock).toBe(1);
  });

  it('files a product with no category where the owner can still find it', () => {
    expect(pickerEntryFromProduct(product({ category: '   ' })).category).toBe('Uncategorised');
  });

  it('gives a device the fixed device key instead of a product category', () => {
    expect(s22.category).toBe(DEVICE_CATEGORY);
  });
});
