import { describe, expect, it } from 'vitest';
import {
  ACCESSORY_COLUMNS,
  DEVICE_COLUMNS,
  catalogBrandOptions,
  catalogCategoryOptions,
  catalogCounts,
  catalogSheets,
} from '../src/lib/dataExport';
import { FIELDS, autoMap, buildRows, detectHeaderRow, retab, type ImportCorpus, type ParsedTab } from '../src/lib/dataImport';
import type { Product, SerializedUnit } from '../src/lib/types';

/* --------------------------------- fixtures --------------------------------- */

const emptyCorpus: ImportCorpus = { products: [], units: [], customers: [], suppliers: [] };

function product(overrides: Partial<Product> = {}): Product {
  return {
    id: 'p1',
    sku: 'ACC-1',
    name: 'Anker PowerCore',
    category: 'Power Banks',
    compatible_models: [],
    cost_price: 15000,
    selling_price: 22000,
    quantity_on_hand: 4,
    reorder_level: 2,
    branch_id: 'b1',
    created_at: '2026-12-01T00:00:00.000Z',
    updated_at: '2026-12-01T00:00:00.000Z',
    ...overrides,
  };
}

function unit(overrides: Partial<SerializedUnit> = {}): SerializedUnit {
  return {
    id: 'u1',
    imei_1: '356789012345678',
    brand: 'Samsung',
    model: 'Galaxy A55',
    condition: 'Brand New',
    carrier_lock_status: 'Unlocked',
    cost_price: 380000,
    selling_price: 445000,
    warranty_months: 12,
    status: 'in_stock',
    branch_id: 'b1',
    created_at: '2026-12-01T00:00:00.000Z',
    updated_at: '2026-12-01T00:00:00.000Z',
    ...overrides,
  };
}

function tab(headers: string[], rows: string[][], banner: string[][] = []): ParsedTab {
  return { name: 'Sheet1', headers, rows, headerRow: banner.length ? banner.length - 1 : 0, banner };
}

function mapAccessory(headers: string[]): Record<string, number> {
  return autoMap(headers, FIELDS.accessory);
}

/* ------------------------------ header row detection ------------------------------ */

describe('header row auto-detect', () => {
  it('walks past a title row and blank rows to the real header', () => {
    const matrix = [
      ['Uche Electronics — December stock count'],
      [],
      ['S/N', 'Item', 'Category', 'Qty', 'Cost', 'Price'],
      ['ACC-1', 'Anker PowerCore', 'Power Banks', '12', '15000', '22000'],
    ];
    expect(detectHeaderRow(matrix)).toBe(2);
  });

  it('ignores a banner that spreads across columns', () => {
    const matrix = [
      ['Acme Traders', 'Port Harcourt', 'December 2026'],
      ['Item', 'Qty', 'Price'],
      ['Anker', '12', '22000'],
    ];
    expect(detectHeaderRow(matrix)).toBe(1);
  });

  it('keeps row 0 when the sheet already starts with headers', () => {
    expect(detectHeaderRow([['sku', 'name', 'quantity_on_hand'], ['A1', 'Cable', '5']])).toBe(0);
  });

  it('falls back to the first usable row when nothing looks like a header', () => {
    expect(detectHeaderRow([['totally', 'unrelated', 'words'], ['x', 'y', 'z']])).toBe(0);
  });
});

/* -------------------------------- fuzzy mapping -------------------------------- */

describe('fuzzy column mapping', () => {
  it.each([
    ['Product', 'name'],
    ['Item', 'name'],
    ['Description', 'name'],
    ['Buy Price', 'cost_price'],
    ['Purchase', 'cost_price'],
    ['Cost', 'cost_price'],
    ['Sell', 'selling_price'],
    ['Retail', 'selling_price'],
    ['Amount', 'selling_price'],
    ['Price', 'selling_price'],
    ['Qty', 'quantity_on_hand'],
    ['Stock', 'quantity_on_hand'],
    ['Count', 'quantity_on_hand'],
  ])('reads a dealer header "%s" as %s', (header, key) => {
    const mapping = mapAccessory([header, 'SKU']);
    expect(mapping[key]).toBe(0);
  });

  it('separates cost from retail even when both say price', () => {
    const mapping = mapAccessory(['Cost Price', 'Selling Price', 'Stock Count']);
    expect(mapping.cost_price).toBe(0);
    expect(mapping.selling_price).toBe(1);
    expect(mapping.quantity_on_hand).toBe(2);
  });

  it('follows a sheet that keys accessories by S/N', () => {
    const mapping = mapAccessory(['S/N', 'Item', 'Category', 'Buy Price', 'Sell', 'Stock']);
    expect(mapping.sku).toBe(0);
    expect(mapping.name).toBe(1);
    expect(mapping.category).toBe(2);
    expect(mapping.cost_price).toBe(3);
    expect(mapping.selling_price).toBe(4);
    expect(mapping.quantity_on_hand).toBe(5);
  });

  it('gives a bare serial column to IMEI 1, the way the spec asks', () => {
    const mapping = autoMap(['S/N', 'Item', 'Price'], FIELDS.serialized);
    expect(mapping.imei_1).toBe(0);
  });

  it('keeps a real serial number as the serial when an IMEI column exists', () => {
    const mapping = autoMap(['IMEI', 'Serial', 'Brand', 'Model'], FIELDS.serialized);
    expect(mapping.imei_1).toBe(0);
    expect(mapping.serial_number).toBe(1);
  });

  it('never hands one column to two fields', () => {
    const mapping = mapAccessory(['SKU', 'Name', 'Price', 'Category']);
    const used = Object.values(mapping).filter((i) => i >= 0);
    expect(new Set(used).size).toBe(used.length);
  });

  it('leaves a field unmapped rather than guessing at a distant column', () => {
    const mapping = mapAccessory(['SKU', 'Name', 'Colour of packaging']);
    expect(mapping.cost_price).toBe(-1);
    expect(mapping.selling_price).toBe(-1);
  });
});

/* --------------------------------- header override --------------------------------- */

describe('retab', () => {
  it('re-slices the same rows when the operator points at another header row', () => {
    const banner = [
      ['Store report'],
      ['Item', 'Qty', 'Price'],
      ['Name', 'Stock', 'Retail'],
    ];
    const source = tab(['Name', 'Stock', 'Retail'], [['Cable', '5', '2000']], banner);
    const moved = retab(source, 1);
    expect(moved.headers).toEqual(['Item', 'Qty', 'Price']);
    expect(moved.headerRow).toBe(1);
    // the row that used to be the header is data again, so nothing above it is lost
    expect(moved.rows[0]).toEqual(['Name', 'Stock', 'Retail']);
    expect(moved.rows[moved.rows.length - 1]).toEqual(['Cable', '5', '2000']);
  });
});

/* -------------------------- target category + zero hallucination -------------------------- */

describe('category-scoped import', () => {
  const headers = ['SKU', 'Item', 'Category', 'Qty', 'Cost', 'Price'];
  const mapping = mapAccessory(headers);

  it('stamps the chosen category on rows the sheet leaves uncategorised', () => {
    const rows = buildRows(
      'accessory',
      tab(headers, [['ACC-9', 'USB-C Cable', '', '10', '800', '1800']]),
      mapping,
      emptyCorpus,
      { category: 'Cables & Adapters' },
    );
    expect(rows[0].ok).toBe(true);
    expect(rows[0].record?.category).toBe('Cables & Adapters');
  });

  it('keeps a row that names its own category', () => {
    const rows = buildRows(
      'accessory',
      tab(headers, [['ACC-9', 'USB-C Cable', 'Chargers', '10', '800', '1800']]),
      mapping,
      emptyCorpus,
      { category: 'Cables & Adapters' },
    );
    expect(rows[0].record?.category).toBe('Chargers');
  });

  it('rejects a row with no name instead of inventing one', () => {
    const rows = buildRows('accessory', tab(headers, [['ACC-9', '', '', '10', '800', '1800']]), mapping, emptyCorpus);
    expect(rows[0].ok).toBe(false);
    expect(rows[0].error).toMatch(/name is required/i);
    expect(rows[0].record).toBeUndefined();
  });

  it('leaves an absent price at zero rather than filling one in', () => {
    const rows = buildRows('accessory', tab(headers, [['ACC-9', 'Cable', '', '10', '', '']]), mapping, emptyCorpus);
    expect(rows[0].ok).toBe(true);
    expect(rows[0].record?.cost_price).toBe(0);
    expect(rows[0].record?.selling_price).toBe(0);
    // ... and says so in the preview, so nobody commits a shop full of free stock by accident
    expect(rows[0].warning).toMatch(/No retail price/i);
  });

  it('warns the same way when a device row has no retail price', () => {
    const unitHeaders = ['Brand', 'Model', 'IMEI', 'Retail'];
    const rows = buildRows(
      'serialized',
      tab(unitHeaders, [['Samsung', 'A55', '356000000000009', '']]),
      autoMap(unitHeaders, FIELDS.serialized),
      emptyCorpus,
    );
    expect(rows[0].ok).toBe(true);
    expect(rows[0].record?.selling_price).toBe(0);
    expect(rows[0].warning).toMatch(/No retail price/i);
  });

  it('flags a value that only looks like money', () => {
    const rows = buildRows('accessory', tab(headers, [['ACC-9', 'Cable', '', '10', 'freebie', '1800']]), mapping, emptyCorpus);
    expect(rows[0].ok).toBe(false);
    expect(rows[0].error).toMatch(/Cost price is not a number/);
  });

  it('rejects a duplicate IMEI inside the same file', () => {
    const unitHeaders = ['Brand', 'Model', 'IMEI', 'Retail'];
    const rows = buildRows(
      'serialized',
      tab(unitHeaders, [
        ['Samsung', 'A55', '356000000000001', '445000'],
        ['Samsung', 'A55', '356000000000001', '445000'],
      ]),
      autoMap(unitHeaders, FIELDS.serialized),
      emptyCorpus,
    );
    expect(rows[0].ok).toBe(true);
    expect(rows[1].ok).toBe(false);
    expect(rows[1].error).toMatch(/Duplicate IMEI/);
  });
});

/* ---------------------------------- catalog export ---------------------------------- */

describe('category-scoped export', () => {
  const source = {
    products: [product(), product({ id: 'p2', sku: 'ACC-2', name: 'GaN Charger', category: 'Chargers' })],
    units: [unit(), unit({ id: 'u2', brand: 'Apple', model: 'iPhone 15', imei_1: '356999012345678' })],
    storeName: 'Uche Electronics',
    branchName: 'Main',
    includeCosts: true,
  };

  it('offers the categories and brands actually on the device', () => {
    expect(catalogCategoryOptions(source.products)).toEqual(['Chargers', 'Power Banks']);
    expect(catalogBrandOptions(source.units)).toEqual(['Apple', 'Samsung']);
  });

  it('exports both sheets for All items', () => {
    const sheets = catalogSheets(source, { scope: 'all' });
    expect(sheets.map((s) => s.name)).toEqual(['Serialized Units', 'Accessories']);
    expect(sheets[0].rows.length).toBe(3);
    expect(sheets[1].rows.length).toBe(3);
  });

  it('narrows accessories to one category', () => {
    const sheets = catalogSheets(source, { scope: 'accessories', category: 'Chargers' });
    expect(sheets).toHaveLength(1);
    expect(sheets[0].rows).toHaveLength(2);
    expect(sheets[0].rows[1][0]).toBe('ACC-2');
  });

  it('narrows devices to one brand', () => {
    const counts = catalogCounts(source, { scope: 'devices', brand: 'Apple' });
    expect(counts).toEqual({ devices: 1, accessories: 0 });
    expect(catalogSheets(source, { scope: 'devices', brand: 'Apple' })[0].rows[1][0]).toBe('Apple');
  });

  it('writes import-ready headers and nothing else', () => {
    const sheets = catalogSheets(source, { scope: 'all' });
    expect(sheets[0].rows[0]).toEqual(DEVICE_COLUMNS);
    expect(sheets[1].rows[0]).toEqual(ACCESSORY_COLUMNS);
  });

  it('strips cost prices for a role that may not see them', () => {
    const sheets = catalogSheets({ ...source, includeCosts: false }, { scope: 'all' });
    expect(sheets[0].rows[0]).not.toContain('cost_price');
    expect(sheets[1].rows[0]).not.toContain('cost_price');
    expect(sheets[1].rows[1]).toHaveLength(ACCESSORY_COLUMNS.length - 1);
  });
});
