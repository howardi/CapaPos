import { describe, expect, it, vi } from 'vitest';
import * as XLSX from 'xlsx';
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
  fetchGoogleSheetTabs,
  googleSheetId,
  planSheets,
  readFileTabs,
  readPastedTabs,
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

/* --------------------------------- pasted cells --------------------------------- */

describe('paste from Google Sheets or Excel', () => {
  it('turns a tab-separated clipboard block into a usable sheet', () => {
    const tabs = readPastedTabs(
      'Item name\tIMEI 1\tStorage\tColour\tBuy price\tSell price\n' +
        'iPhone 15\t356789012345678\t128GB\tBlack\t450000\t520000\n' +
        'Galaxy A55\t356789012345679\t256GB\tBlue\t380000\t445000\n',
    );
    expect(tabs).toHaveLength(1);
    expect(tabs[0].name).toBe('Pasted table');
    expect(tabs[0].headers.slice(0, 3)).toEqual(['Item name', 'IMEI 1', 'Storage']);
    expect(tabs[0].rows).toHaveLength(2);
  });

  it('skips the title line a pasted table usually carries', () => {
    const [sheet] = readPastedTabs(
      'Uche Electronics — 3rd December count\n\nDevice\tSerial No\tPrice\nHP EliteBook 840\t5CD9123456\t350000\n',
    );
    expect(sheet.headerRow).toBe(2);
    expect(sheet.headers[0]).toBe('Device');
    expect(sheet.rows.map((row) => row[0])).toEqual(['HP EliteBook 840']);
  });

  it('reads a comma-separated paste and still splits devices from bulk', () => {
    const plans = planSheets(readPastedTabs('name,imei,quantity_on_hand\niPhone 15,356789012345678,\nCable,,120\n'), emptyCorpus);
    expect(plans).toHaveLength(1);
    expect(plans[0].kind).toBe('inventory');
    expect(plans[0].rows.map((row) => row.rowType)).toEqual(['device', 'bulk']);
    expect(plans[0].rows.every((row) => row.sheet === 'Pasted table')).toBe(true);
  });

  it('returns nothing for an empty box instead of a phantom sheet', () => {
    expect(readPastedTabs('   \n\n  ')).toEqual([]);
  });
});

/* ------------------------------- google sheet links ------------------------------- */

const SHEET_ID = '1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms';

describe('google sheet link validation', () => {
  it('reads the document id out of every address shape Google hands out', () => {
    const forms = [
      `https://docs.google.com/spreadsheets/d/${SHEET_ID}/edit?usp=sharing`,
      `https://docs.google.com/spreadsheets/d/${SHEET_ID}`,
      `https://docs.google.com/spreadsheets/d/${SHEET_ID}/edit#gid=1234567890`,
      `https://docs.google.com/spreadsheets/d/${SHEET_ID}/export?format=csv`,
      `https://docs.google.com/spreadsheets/d/${SHEET_ID}/htmlview`,
      `https://docs.google.com/spreadsheets/u/1/d/${SHEET_ID}/edit?usp=drivesdk`,
      '  https://docs.google.com/spreadsheets/d/' + SHEET_ID + '/edit?usp=drivesdk\n',
    ];
    for (const form of forms) expect(googleSheetId(form)).toBe(SHEET_ID);
  });

  it('refuses every address that is not a Google spreadsheet', () => {
    const refused = [
      'http://169.254.169.254/latest/meta-data',
      `http://docs.google.com/spreadsheets/d/${SHEET_ID}/edit`,
      `https://docs.google.com.evil.com/spreadsheets/d/${SHEET_ID}/edit`,
      `https://notdocs.google.com/spreadsheets/d/${SHEET_ID}/edit`,
      `https://evil.com/spreadsheets/d/${SHEET_ID}/edit`,
      'https://127.0.0.1:8000/spreadsheets/d/' + SHEET_ID,
      `https://[::1]/spreadsheets/d/${SHEET_ID}`,
      `https://docs.google.com/document/d/${SHEET_ID}/edit`,
      `https://docs.google.com/spreadsheets/u/1/view/${SHEET_ID}`,
      'https://docs.google.com/spreadsheets/d/shortid/edit',
      `https://docs.google.com/spreadsheets/d/${SHEET_ID}../../etc/passwd`,
      'not a link at all',
      '',
      '   ',
    ];
    for (const address of refused) expect(googleSheetId(address), address).toBeNull();
  });

  it('never sends a refused address to the network', async () => {
    const proxy = vi.fn(async () => workbookBuffer());
    await expect(fetchGoogleSheetTabs('http://169.254.169.254/latest/meta-data', proxy)).rejects.toThrow(
      /not a Google Sheets link/i,
    );
    expect(proxy).not.toHaveBeenCalled();
  });

  it('arrives as the whole workbook, so every tab is importable in one run', async () => {
    const proxy = vi.fn(async (url: string) => {
      expect(url).toBe(`https://docs.google.com/spreadsheets/d/${SHEET_ID}/edit`);
      return workbookBuffer();
    });
    const tabs = await fetchGoogleSheetTabs(`https://docs.google.com/spreadsheets/d/${SHEET_ID}/edit`, proxy);
    expect(tabs.map((t) => t.name)).toEqual(['Phones', 'Accessories']);
    const plans = planSheets(tabs, emptyCorpus);
    expect(plans.map((p) => [p.kind, p.tab.rows.length])).toEqual([
      ['inventory', 1],
      ['accessory', 1],
    ]);
    expect(plans[0].rows[0].rowType).toBe('device');
    expect(plans[0].rows[0].sheet).toBe('Phones');
    expect(plans[1].rows[0].sheet).toBe('Accessories');
  });

  it('passes the server reason for a private sheet straight through', async () => {
    const proxy = vi.fn(async () => {
      throw new Error("Google would not open that sheet. Make sure the Google Sheet is set to 'Anyone with the link can view', then try again.");
    });
    await expect(fetchGoogleSheetTabs(`https://docs.google.com/spreadsheets/d/${SHEET_ID}/edit`, proxy)).rejects.toThrow(
      /Anyone with the link can view/,
    );
  });

  it('says so when the workbook has no rows under the headers', async () => {
    const empty = XLSX.write(
      (() => {
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Item name', 'Buy price']]), 'Blank');
        return wb;
      })(),
      { type: 'array', bookType: 'xlsx' },
    ) as ArrayBuffer;
    await expect(fetchGoogleSheetTabs(`https://docs.google.com/spreadsheets/d/${SHEET_ID}/edit`, async () => empty)).rejects.toThrow(
      /no rows under the header/i,
    );
  });
});

function workbookBuffer(): ArrayBuffer {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.aoa_to_sheet([
      ['Item name', 'IMEI 1', 'Buy price', 'Sell price'],
      ['iPhone 15', '356789012345678', 450000, 520000],
    ]),
    'Phones',
  );
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.aoa_to_sheet([
      ['Item name', 'SKU', 'Buy price', 'Quantity'],
      ['USB-C cable', 'ACC-0002', 800, 120],
    ]),
    'Accessories',
  );
  return XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
}

/* -------------------------------- import all sheets -------------------------------- */

function namedTab(name: string, headers: string[], rows: string[][], banner: string[][] = []): ParsedTab {
  return { ...tab(headers, rows, banner), name };
}

const phoneSheet = namedTab(
  'iPhones',
  ['Item name', 'IMEI 1', 'IMEI 2', 'Storage', 'Colour', 'Condition', 'Buy price', 'Sell price'],
  [
    ['iPhone 15', '356789012345678', '356789012345679', '128GB', 'Black', 'New', '450000', '520000'],
    ['Galaxy A55', '356789012345680', '', '256GB', 'Blue', 'UK Used', '380000', '445000'],
  ],
);

const laptopSheet = namedTab(
  'Laptops',
  ['Device', 'Serial No', 'Condition', 'Cost', 'Price', 'Shelf'],
  [
    ['HP EliteBook 840 G6', '5CD9123456', 'UK Used', '285000', '350000', 'A3'],
    ['MacBook Air M2', 'C02XK1JKLM', 'Brand New', '780000', '950000', 'B1'],
  ],
);

const cableSheet = namedTab(
  'Accessories',
  ['Product', 'SKU', 'Qty on hand', 'Unit cost', 'Price', 'Supplier Note'],
  [
    ['USB-C cable 1m', 'ACC-CBL-1M', '120', '800', '1800', 'Order by Sunday'],
    ['Anker PowerCore 20000', 'ACC-PBK-20K', '50', '15000', '22000', ''],
    ['Grand Total', '', '170', '', '', ''],
  ],
);

describe('import all sheets', () => {
  it('reads each tab of a mixed workbook on its own terms', () => {
    const plans = planSheets([phoneSheet, laptopSheet, cableSheet], emptyCorpus);
    expect(plans.map((plan) => plan.tab.name)).toEqual(['iPhones', 'Laptops', 'Accessories']);
    expect(plans.every((plan) => plan.rows.every((row) => row.ok || row.ignored))).toBe(true);

    const [phones, laptops, cables] = plans;
    expect(phones.rows.map((row) => row.rowType)).toEqual(['device', 'device']);
    expect(phones.rows[0].record?.imei_1).toBe('356789012345678');
    expect(phones.rows[1].record?.condition).toBe('Used');

    expect(laptops.rows.map((row) => row.rowType)).toEqual(['device', 'device']);
    expect(laptops.rows[0].record?.serial_number).toBe('5CD9123456');
    expect(laptops.rows[0].record?.selling_price).toBe(350000);

    expect(cables.kind).toBe('accessory');
    expect(cables.rows.map((row) => row.ok)).toEqual([true, true, false]);
    expect(cables.rows[2].ignoreReason).toContain('Totals row');
    expect(cables.rows[0].record?.quantity_on_hand).toBe(120);
  });

  it('carries the sheet name onto every row so the preview can say where it came from', () => {
    const plans = planSheets([phoneSheet, cableSheet], emptyCorpus);
    expect(plans.flatMap((plan) => plan.rows).map((row) => row.sheet)).toEqual([
      'iPhones',
      'iPhones',
      'Accessories',
      'Accessories',
      'Accessories',
    ]);
  });

  it('gives every sheet its own preview columns, so one header set can never mislabel another', () => {
    const people = namedTab(
      'Customers',
      ['Customer Name', 'Phone', 'Credit limit', 'Balance'],
      [['Mama Ngozi', '08031234567', '500000', '45000']],
    );
    const plans = planSheets([phoneSheet, people], emptyCorpus);
    expect(plans.map((plan) => plan.kind)).toEqual(['inventory', 'customer']);

    // cells are positional against PREVIEW_FIELDS[that sheet's kind], so index 1 is an IMEI on one
    // tab and a phone number on the next — the mixed table reads label/identifier instead.
    expect(plans[0].rows[0].cells[1]).toBe('356789012345678');
    expect(plans[1].rows[0].cells[1]).toBe('08031234567');
    expect(plans.flatMap((plan) => plan.rows).map((row) => [row.label, row.identifier])).toEqual([
      ['iPhone 15', '356789012345678'],
      ['Galaxy A55', '356789012345680'],
      ['Mama Ngozi', '08031234567'],
    ]);
  });

  it('rejects the same IMEI on a second tab instead of stocking one device twice', () => {
    const returns = namedTab('Returns', ['Device', 'Serial No'], [['iPhone 15 (returned)', '356789012345678']]);
    const [phones, dupes] = planSheets([phoneSheet, returns], emptyCorpus);
    expect(phones.rows[0].ok).toBe(true);
    expect(dupes.rows[0].ok).toBe(false);
    expect(dupes.rows[0].error).toContain('iPhones');
  });

  it('drops an empty tab and keeps going with the rest of the book', () => {
    const plans = planSheets([namedTab('Notes', ['Meeting notes'], []), cableSheet], emptyCorpus);
    expect(plans.map((plan) => plan.tab.name)).toEqual(['Accessories']);
  });

  it('applies the forced row mode and category fallback across every tab', () => {
    const plans = planSheets([phoneSheet, cableSheet], emptyCorpus, { rowMode: 'accessory', category: 'Imported' });
    expect(plans[0].rows.map((row) => row.rowType)).toEqual(['bulk', 'bulk']);
    expect(plans[0].rows[0].record?.category).toBe('Imported');
    expect(plans[1].rows[0].record?.category).toBe('Imported');
  });

  it('imports every tab of a real multi-sheet .xlsx without an error', async () => {
    const { utils, write } = await import('xlsx');
    const wb = utils.book_new();
    utils.book_append_sheet(
      wb,
      utils.aoa_to_sheet([
        ['Uche Electronics — iPhone list'],
        [],
        ['Item name', 'IMEI 1', 'Buy price', 'Sell price'],
        ['iPhone 15', '356789012345678', '450000', '520000'],
      ]),
      'iPhones',
    );
    utils.book_append_sheet(wb, utils.aoa_to_sheet([]), 'Scratch');
    utils.book_append_sheet(
      wb,
      utils.aoa_to_sheet([
        ['Product', 'SKU', 'Qty', 'Cost', 'Price'],
        ['USB-C cable 1m', 'ACC-CBL-1M', '120', '800', '1800'],
        ['Total', '', '120', '', ''],
      ]),
      'Accessories',
    );
    const buffer: ArrayBuffer = write(wb, { type: 'array', bookType: 'xlsx' });
    const tabs = await readFileTabs(new File([buffer], 'dealer-stock.xlsx'));
    expect(tabs.map((t) => t.name)).toEqual(['iPhones', 'Scratch', 'Accessories']);

    const plans = planSheets(tabs, emptyCorpus);
    expect(plans.map((plan) => plan.tab.name)).toEqual(['iPhones', 'Accessories']);
    expect(plans[0].rows.map((row) => row.rowType)).toEqual(['device']);
    expect(plans[0].rows[0].identifier).toBe('356789012345678');
    expect(plans[1].rows.map((row) => row.ok)).toEqual([true, false]);
    expect(plans[1].rows[1].ignoreReason).toContain('Totals row');
  });
});

/* ------------------------------ branch mismatch ------------------------------ */

const branchHeaders = ['Item Name', 'Brand', 'Model', 'IMEI', 'Qty', 'Price', 'Branch'];
const branchMapping = autoMap(branchHeaders, FIELDS.inventory);
const mainBranch: ImportCorpus = { ...emptyCorpus, branchName: 'Main' };

function branchSheet(rows: string[][], options: ImportOptions = {}) {
  return buildRows('inventory', tab(branchHeaders, rows), branchMapping, mainBranch, options);
}

const OFF_BRANCH_ROWS = [
  ['iPhone 15 128GB', 'Apple', 'iPhone 15', '353988001234567', '', '780000', 'Port Harcourt Main'],
  ['Anker PowerCore 26800', 'Anker', 'PB-26800', '', '50', '22000', 'Port Harcourt Main'],
];

describe('branch mismatch handling', () => {
  it('reads a Branch column into the branch field', () => {
    expect(branchMapping.branch_name).toBe(6);
  });

  it('accepts the sheet that names this till, whatever the case or an absent cell', () => {
    const rows = branchSheet([
      ['Anker PowerCore 26800', 'Anker', 'PB-26800', '', '50', '22000', 'Main'],
      ['USB-C Cable 1m', 'Generic', '', '', '120', '1800', 'MAIN'],
      ['Mystery Box', 'Generic', '', '', '10', '1200', ''],
    ]);
    expect(rows.every((r) => r.ok)).toBe(true);
    expect(rows.some((r) => r.branchRedirect)).toBe(false);
  });

  it('rejects every row naming another branch only when strict is picked', () => {
    const rows = branchSheet(OFF_BRANCH_ROWS, { branchMode: 'strict' });
    expect(rows.map((r) => r.ok)).toEqual([false, false]);
    expect(rows[0].error).toBe('Branch mismatch: Port Harcourt Main');
    expect(rows[1].error).toBe('Branch mismatch: Port Harcourt Main');
    expect(rows[0].record).toBeUndefined();
  });

  it('stocks an unmatched branch here without anyone picking a mode', () => {
    const rows = branchSheet(OFF_BRANCH_ROWS);
    expect(rows.map((r) => r.ok)).toEqual([true, true]);
    expect(rows.map((r) => r.branchRedirect)).toEqual([true, true]);
    for (const row of rows) {
      expect(row.warning).toContain('Sheet branch "Port Harcourt Main" — saved to Main');
      expect(row.error).toBeUndefined();
    }
  });

  it('stocks an unmatched branch here under a fallback, flagged not failed', () => {
    const rows = branchSheet(OFF_BRANCH_ROWS, { branchMode: 'current' });
    expect(rows.map((r) => r.ok)).toEqual([true, true]);
    expect(rows.map((r) => r.branchRedirect)).toEqual([true, true]);
    for (const row of rows) {
      expect(row.warning).toContain('Sheet branch "Port Harcourt Main" — saved to Main');
      expect(row.error).toBeUndefined();
    }
    expect(rows[0].rowType).toBe('device');
    expect(rows[0].record).toMatchObject({ imei_1: '353988001234567' });
    expect(rows[1].record).toMatchObject({ quantity_on_hand: 50 });
  });

  it('leaves rows that name this till unflagged even in fallback mode', () => {
    const rows = branchSheet([['Anker PowerCore 26800', 'Anker', 'PB-26800', '', '50', '22000', 'Main']], {
      branchMode: 'current',
    });
    expect(rows[0].ok).toBe(true);
    expect(rows[0].branchRedirect).toBeUndefined();
    expect(rows[0].warning ?? '').not.toContain('Sheet branch');
  });

  it('carries the fallback through the whole-workbook plan', () => {
    const plans = planSheets([tab(branchHeaders, OFF_BRANCH_ROWS)], mainBranch, {
      fallbackKind: 'inventory',
      branchMode: 'current',
    });
    expect(plans[0].rows.every((r) => r.ok && r.branchRedirect)).toBe(true);

    const strict = planSheets([tab(branchHeaders, OFF_BRANCH_ROWS)], mainBranch, {
      fallbackKind: 'inventory',
      branchMode: 'strict',
    });
    expect(strict[0].rows.every((r) => !r.ok)).toBe(true);
  });

  it('imports everything once the branch column is left unmapped', () => {
    const unmapped = { ...branchMapping, branch_name: -1 };
    const rows = buildRows('inventory', tab(branchHeaders, OFF_BRANCH_ROWS), unmapped, mainBranch);
    expect(rows.every((r) => r.ok)).toBe(true);
    expect(rows.some((r) => r.branchRedirect || r.warning?.includes('Sheet branch'))).toBe(false);
  });

  it('still refuses a row broken for some reason other than its branch', () => {
    const rows = branchSheet(
      [
        ['iPhone 15', 'Apple', 'iPhone 15', '353988001234567', '', '780000', 'Port Harcourt'],
        ['Cable', 'Generic', '', '', '120', 'freebie', 'Port Harcourt'],
      ],
      { branchMode: 'current' },
    );
    expect(rows[0].ok).toBe(true);
    expect(rows[1].ok).toBe(false);
    expect(rows[1].error).toMatch(/price/i);
  });
});

describe('branch mismatch across the paste path', () => {
  const pasted = readPastedTabs(
    'Item name\tIMEI\tQty\tSell price\tBranch\n' +
      'iPhone 15 128GB\t353988001234567\t\t780000\tPort Harcourt Main\n' +
      'Anker PowerCore 26800\t\t50\t22000\tPort Harcourt Main\n',
  );

  it('blocks the whole sheet while strict', () => {
    const plan = planSheets(pasted, mainBranch, { branchMode: 'strict' })[0];
    expect(plan.kind).toBe('inventory');
    expect(plan.rows.map((r) => r.ok)).toEqual([false, false]);
    expect(plan.rows[0].error).toBe('Branch mismatch: Port Harcourt Main');
  });

  it('delivers every row under the default branch mode', () => {
    const plan = planSheets(pasted, mainBranch)[0];
    expect(plan.rows.every((r) => r.ok && r.branchRedirect)).toBe(true);
    expect(plan.rows.map((r) => r.rowType)).toEqual(['device', 'bulk']);
    for (const row of plan.rows) {
      expect(row.warning).toContain('Sheet branch "Port Harcourt Main" — saved to Main');
    }
  });
});
