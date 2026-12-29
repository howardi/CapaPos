import { describe, expect, it } from 'vitest';
import {
  ACCESSORY_COLUMNS,
  DEVICE_COLUMNS,
  catalogBrandOptions,
  catalogCategoryOptions,
  catalogCounts,
  catalogSheets,
} from '../src/lib/dataExport';
import {
  FIELDS,
  TEMPLATE_ROWS,
  UNIVERSAL_COLUMNS,
  autoMap,
  buildRows,
  detectHeaderRow,
  detectKind,
  retab,
  unmappedColumns,
  type ImportCorpus,
  type ImportOptions,
  type ParsedTab,
} from '../src/lib/dataImport';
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

  it('exports device notes under the key the importer reads back', () => {
    const sheets = catalogSheets(
      { ...source, units: [unit({ inspection_notes: 'Screen hairline scratch' })] },
      { scope: 'devices' },
    );
    expect(sheets[0].rows[0]).toContain('notes');
    expect(sheets[0].rows[1][DEVICE_COLUMNS.indexOf('notes')]).toBe('Screen hairline scratch');
  });
});

/* ------------------------------ universal inventory ------------------------------ */

const anyHeaders = [
  'Item Name', 'Category', 'Brand', 'Model', 'IMEI', 'Serial No', 'Qty', 'Buy Price', 'Price', 'Supplier Note', 'Shelf',
];
const anyMapping = autoMap(anyHeaders, FIELDS.inventory);

function inventorySheet(rows: string[][], options: ImportOptions = {}) {
  return buildRows('inventory', tab(anyHeaders, rows), anyMapping, emptyCorpus, options);
}

const MIXED_ROWS = [
  ['iPhone 15 128GB', 'Phones', 'Apple', 'iPhone 15', '353988001234567', '', '', '650000', '780000', 'iBox sealed', 'A1'],
  ['HP EliteBook 840 G6', 'Laptops', 'HP', 'EliteBook 840', '', '5CG0123XYZ', '', '280000', '350000', 'UK Used', 'B4'],
  ['Anker PowerCore 26800', 'Power Banks', 'Anker', 'PB-26800', '', '', '50', '15000', '22000', '', 'C2'],
  ['USB-C Cable 1m', 'Cables', 'Generic', '', '', '', '120', '500', '1200', 'sold in pairs', 'D9'],
];

describe('universal inventory import', () => {
  it('claims a sheet that carries both device and stock columns', () => {
    expect(detectKind(anyHeaders)).toBe('inventory');
  });

  it('reads the dealer synonyms without being told', () => {
    expect(anyMapping).toMatchObject({
      name: 0,
      category: 1,
      brand: 2,
      model: 3,
      imei_1: 4,
      serial_number: 5,
      quantity_on_hand: 6,
      cost_price: 7,
      selling_price: 8,
      notes: 9,
    });
    expect(anyMapping.sku).toBe(-1);
  });

  it('classifies every row of a mixed sheet by itself', () => {
    const rows = inventorySheet(MIXED_ROWS);
    expect(rows.map((r) => r.ok)).toEqual([true, true, true, true]);
    expect(rows.map((r) => r.rowType)).toEqual(['device', 'device', 'bulk', 'bulk']);
    expect(rows.map((r) => r.kind)).toEqual(['serialized', 'serialized', 'accessory', 'accessory']);
  });

  it('keys a laptop on its serial and counts a cable by its quantity', () => {
    const rows = inventorySheet(MIXED_ROWS);
    expect(rows[0].record?.imei_1).toBe('353988001234567');
    expect(rows[0].record?.selling_price).toBe(780000);
    expect(rows[0].record?.notes).toBe('iBox sealed');
    expect(rows[1].record?.imei_1).toBe('5CG0123XYZ');
    expect(rows[1].record?.serial_number).toBe('5CG0123XYZ');
    expect(rows[1].warning).toMatch(/serial is used as the device code/);
    expect(rows[2].record?.quantity_on_hand).toBe(50);
    expect(rows[3].record?.name).toBe('USB-C Cable 1m');
  });

  it('lets the operator force one side of the sheet', () => {
    const forced = inventorySheet(MIXED_ROWS, { rowMode: 'serialized' });
    expect(forced.map((r) => r.rowType)).toEqual(['device', 'device', 'device', 'device']);
    expect(forced[2].error).toMatch(/needs an IMEI or serial number/);
    expect(forced[2].ok).toBe(false);

    const bulk = inventorySheet(MIXED_ROWS, { rowMode: 'accessory' });
    expect(bulk.every((r) => r.rowType === 'bulk')).toBe(true);
    expect(bulk.every((r) => r.kind === 'accessory')).toBe(true);
    expect(bulk[0].record?.imei_1).toBeUndefined();
  });

  it('writes a blank quantity as zero and says so, never a made-up number', () => {
    const rows = inventorySheet([['Samsung Galaxy A55', '', 'Samsung', 'A55', '', '', '', '380000', '', '', '']]);
    expect(rows[0].ok).toBe(true);
    expect(rows[0].record?.quantity_on_hand).toBe(0);
    expect(rows[0].warning).toMatch(/opening stock 0/);
  });

  it('refuses to invent an IMEI for a row that has no identifier at all', () => {
    const rows = inventorySheet(
      [['iPhone 15', 'Phones', 'Apple', 'iPhone 15', '', '', '', '650000', '780000', '', '']],
      { rowMode: 'serialized' },
    );
    expect(rows[0].ok).toBe(false);
    expect(rows[0].error).toMatch(/needs an IMEI or serial number/);
  });

  it('flags a repeated IMEI across rows instead of writing two devices', () => {
    const rows = inventorySheet([MIXED_ROWS[0], MIXED_ROWS[0]]);
    expect(rows[0].ok).toBe(true);
    expect(rows[1].ok).toBe(false);
    expect(rows[1].error).toMatch(/Duplicate IMEI in file/);
  });

  it('matches a device already on the system by serial, not only by IMEI', () => {
    const corpus: ImportCorpus = {
      ...emptyCorpus,
      units: [unit({ id: 'u9', imei_1: '5CG0123XYZ', brand: 'HP', model: 'EliteBook 840', serial_number: '5CG0123XYZ' })],
    };
    const rows = buildRows(
      'inventory',
      tab(anyHeaders, [MIXED_ROWS[1]]),
      anyMapping,
      corpus,
    );
    expect(rows[0].ok).toBe(true);
    expect(rows[0].existingId).toBe('u9');
    expect(rows[0].warning).toMatch(/already on the system/);
  });

  it('accepts a sheet whose columns arrive in another order', () => {
    const shuffled = ['Price', 'Shelf', 'IMEI', 'Buy Price', 'Item Name', 'Category', 'Qty', 'Brand'];
    const rows = buildRows(
      'inventory',
      tab(shuffled, [
        ['780000', 'A1', '353988001234567', '650000', 'iPhone 15', 'Phones', '', 'Apple'],
        ['1200', 'D9', '', '500', 'USB-C Cable', 'Cables', '120', 'Generic'],
      ]),
      autoMap(shuffled, FIELDS.inventory),
      emptyCorpus,
    );
    expect(rows.map((r) => r.rowType)).toEqual(['device', 'bulk']);
    expect(rows[1].record?.quantity_on_hand).toBe(120);
  });

  it('walks a banner, blank rows and a totals footer without failing the import', () => {
    const matrix = [
      ['Zenith Mobiles — Port Harcourt'],
      ['Stock sheet, 14 December 2026', '', 'Confidential'],
      [],
      anyHeaders,
      [],
      MIXED_ROWS[0],
      ['', '', '', '', '', '', '', '', '', '', ''],
      MIXED_ROWS[2],
      ['Total', '', '', '', '', '', '170', '', '', '', ''],
    ];
    const headerIndex = detectHeaderRow(matrix);
    expect(headerIndex).toBe(3);
    // the shape sheetToTab hands the wizard: header found, everything below it kept as rows
    const parsed: ParsedTab = {
      name: 'Sheet1',
      headers: matrix[headerIndex],
      rows: matrix.slice(headerIndex + 1),
      headerRow: headerIndex,
      banner: matrix.slice(0, headerIndex + 1),
    };
    const rows = buildRows('inventory', parsed, autoMap(parsed.headers, FIELDS.inventory), emptyCorpus);
    expect(rows.map((r) => (r.ignored ? 'ignored' : r.ok ? 'ok' : 'rejected'))).toEqual([
      'ignored', 'ok', 'ignored', 'ok', 'ignored',
    ]);
    expect(rows[4].ignoreReason).toMatch(/Totals row/);
    expect(rows.filter((r) => r.ok).map((r) => r.rowType)).toEqual(['device', 'bulk']);
    expect(unmappedColumns(parsed.headers, autoMap(parsed.headers, FIELDS.inventory))).toContain('Shelf');
  });

  it('reads a dealer grade into a real condition and flags the words it cannot place', () => {
    const headers = ['Item Name', 'Brand', 'IMEI 1', 'Grade'];
    const mapping = autoMap(headers, FIELDS.inventory);
    expect(mapping.condition).toBe(3);
    const row = (grade: string) =>
      buildRows(
        'inventory',
        tab(headers, [['iPhone 14', 'Apple', '353988000000000', grade]]),
        mapping,
        emptyCorpus,
      )[0];
    expect(row('Grade C').record?.condition).toBe('Used');
    expect(row('Open Box').record?.condition).toBe('Open Box');
    const odd = row('check with boss');
    expect(odd.record?.condition).toBe('Brand New');
    expect(odd.warning).toMatch(/Unknown condition "check with boss"/);
  });

  it('ships a template whose four sample rows import as two devices and two accessories', () => {
    const rows = buildRows(
      'inventory',
      {
        name: 'Universal Inventory',
        headers: UNIVERSAL_COLUMNS,
        rows: TEMPLATE_ROWS.inventory.map((row) => row.map((cell) => String(cell))),
        headerRow: 0,
        banner: [],
      },
      autoMap(UNIVERSAL_COLUMNS, FIELDS.inventory),
      emptyCorpus,
    );
    expect(rows.every((r) => r.ok)).toBe(true);
    expect(rows.map((r) => r.rowType)).toEqual(['device', 'device', 'bulk', 'bulk']);
    expect(rows[0].record?.condition).toBe('Brand New');
    expect(rows[0].record?.battery_health_pct).toBe(100);
    expect(rows[1].record?.condition).toBe('Used');
    expect(rows[1].record?.serial_number).toBe('5CD9123456');
    expect(rows[2].record?.sku).toBe('ACC-0001');
    expect(rows[2].record?.quantity_on_hand).toBe(50);
    expect(rows[3].record?.compatible_models).toEqual(['iPhone 15', 'Samsung S24', 'Xiaomi 14']);
  });

  it('maps the headers the app itself publishes back into itself', () => {
    expect(UNIVERSAL_COLUMNS).toEqual([
      'name', 'category', 'sku', 'barcode', 'brand', 'model', 'cost_price', 'selling_price', 'wholesale_price',
      'branch_name', 'notes', 'imei_1', 'imei_2', 'serial_number', 'storage', 'color', 'condition', 'battery_health',
      'warranty_months', 'quantity_on_hand', 'reorder_level', 'compatible_models',
    ]);
    const mapping = autoMap(UNIVERSAL_COLUMNS, FIELDS.inventory);
    expect(
      UNIVERSAL_COLUMNS.filter((c) => c !== 'battery_health').every(
        (column) => mapping[column] === UNIVERSAL_COLUMNS.indexOf(column),
      ),
    ).toBe(true);
    expect(mapping.battery_health_pct).toBe(UNIVERSAL_COLUMNS.indexOf('battery_health'));
    expect(mapping.imei_1).toBe(UNIVERSAL_COLUMNS.indexOf('imei_1'));
    expect(mapping.serial_number).toBe(UNIVERSAL_COLUMNS.indexOf('serial_number'));
    expect(mapping.quantity_on_hand).toBe(UNIVERSAL_COLUMNS.indexOf('quantity_on_hand'));
  });
});
