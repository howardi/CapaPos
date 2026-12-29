import * as XLSX from 'xlsx';
import { ALL_CUSTOMER_TYPE_VALUES } from './customerTypes';
import type {
  CarrierLock,
  Customer,
  CustomerType,
  PriceTier,
  Product,
  SerializedUnit,
  Supplier,
  UnitCondition,
} from './types';

/* ------------------------------- shapes ------------------------------- */

export interface ParsedTab {
  name: string;
  headers: string[];
  rows: string[][];
  /** Zero-based row the headers were read from, once banner rows are skipped. */
  headerRow?: number;
  /** Everything above and including the header row, kept so the operator can point at another one. */
  banner?: string[][];
}

export interface FieldDef {
  key: string;
  label: string;
  required?: boolean;
  aliases: string[];
  /** Words that hint at this field but lose to a real alias when both are present. */
  weak?: string[];
}

export type ImportKind = 'serialized' | 'accessory' | 'customer' | 'supplier';

export interface ImportKindMeta {
  value: ImportKind;
  label: string;
  sheetName: string;
  blurb: string;
}

export const IMPORT_KINDS: ImportKindMeta[] = [
  {
    value: 'serialized',
    label: 'Devices',
    sheetName: 'Serialized Units',
    blurb: 'One row per phone or gadget, keyed by IMEI — cost, retail and warranty included.',
  },
  {
    value: 'accessory',
    label: 'Products',
    sheetName: 'Accessories',
    blurb: 'Bulk accessories keyed by SKU, with cost, retail, wholesale and opening stock.',
  },
  {
    value: 'customer',
    label: 'Customers',
    sheetName: 'Customers',
    blurb: 'Customer book with type, credit limit and the debt they already carry.',
  },
  {
    value: 'supplier',
    label: 'Suppliers & Creditors',
    sheetName: 'Suppliers',
    blurb: 'Dealers and vendors, plus what the shop already owes each of them.',
  },
];

const CONDITIONS: UnitCondition[] = ['Brand New', 'Open Box', 'Used', 'Refurbished', 'Damaged'];

/**
 * `aliases` are the words a dealer's sheet really uses for this field; `weak` words only claim a
 * column when nothing better showed up, which is how a bare "Serial" becomes IMEI 1 while
 * "Serial No" stays the serial number.
 */
export const FIELDS: Record<ImportKind, FieldDef[]> = {
  serialized: [
    { key: 'brand', label: 'Brand', required: true, aliases: ['brand', 'make', 'manufacturer'] },
    {
      key: 'model',
      label: 'Model',
      required: true,
      aliases: ['model', 'device', 'device name', 'model name', 'item', 'item name', 'product', 'product name'],
      weak: ['name', 'description'],
    },
    { key: 'storage', label: 'Storage', aliases: ['storage', 'memory', 'capacity', 'rom'], weak: ['internal'] },
    { key: 'ram', label: 'RAM', aliases: ['ram', 'memory ram'] },
    { key: 'color', label: 'Color', aliases: ['color', 'colour', 'finish'] },
    {
      key: 'imei_1',
      label: 'IMEI 1',
      required: true,
      aliases: ['imei1', 'imei', 'imei_1', 'imei no', 'first imei'],
      weak: ['serial', 'sn', 'serial number', 'device id'],
    },
    { key: 'imei_2', label: 'IMEI 2', aliases: ['imei2', 'imei_2', 'second imei'] },
    {
      key: 'serial_number',
      label: 'Serial number',
      aliases: ['serialnumber', 'serialno', 'serial no', 'serial #', 'chassis'],
      weak: ['s/n'],
    },
    { key: 'condition', label: 'Condition', aliases: ['condition', 'state', 'grade'] },
    { key: 'battery_health_pct', label: 'Battery health %', aliases: ['batteryhealthpct', 'batteryhealth', 'battery', 'battery %'] },
    { key: 'carrier_lock_status', label: 'Carrier lock', aliases: ['carrierlockstatus', 'carrierlock', 'carrier', 'network lock'] },
    {
      key: 'cost_price',
      label: 'Cost price',
      aliases: ['costprice', 'cost', 'costing price', 'buyprice', 'buying price', 'purchaseprice', 'purchase', 'landed cost'],
      weak: ['price'],
    },
    {
      key: 'selling_price',
      label: 'Retail price',
      aliases: ['sellingprice', 'retailprice', 'saleprice', 'price', 'sell', 'sell price', 'retail', 'amount', 'mrp'],
    },
    { key: 'warranty_months', label: 'Warranty months', aliases: ['warrantymonths', 'warranty', 'months warranty', 'warranty period'] },
    { key: 'branch_name', label: 'Branch name', aliases: ['branchname', 'branch', 'location', 'shop'] },
  ],
  accessory: [
    {
      key: 'sku',
      label: 'SKU',
      required: true,
      aliases: ['sku', 'code', 'itemcode', 'productcode', 'product code', 'item code', 'part number'],
      weak: ['id', 'sn', 'serial', 'ref'],
    },
    { key: 'barcode', label: 'Barcode', aliases: ['barcode', 'ean', 'upc', 'ean13', 'gtin'] },
    {
      key: 'name',
      label: 'Name',
      required: true,
      aliases: ['name', 'productname', 'product', 'item', 'description', 'item name', 'title'],
      weak: ['model'],
    },
    { key: 'category', label: 'Category', aliases: ['category', 'type', 'group', 'line'] },
    { key: 'compatible_models', label: 'Compatible models', aliases: ['compatiblemodels', 'compatibility', 'fits', 'fits models'] },
    {
      key: 'cost_price',
      label: 'Cost price',
      aliases: ['costprice', 'cost', 'buyprice', 'buying price', 'purchaseprice', 'purchase', 'landed cost', 'cogs'],
      weak: ['price'],
    },
    {
      key: 'selling_price',
      label: 'Retail price',
      aliases: ['sellingprice', 'retailprice', 'price', 'selling', 'retail', 'sell', 'saleprice', 'amount', 'mrp', 'shelf price'],
    },
    { key: 'wholesale_price', label: 'Wholesale price', aliases: ['wholesaleprice', 'wholesale', 'tradeprice', 'dealerprice', 'bulkprice', 'trade'] },
    {
      key: 'quantity_on_hand',
      label: 'Quantity',
      aliases: ['quantityonhand', 'quantity', 'qty', 'stock', 'onhand', 'openingstock', 'count', 'units', 'pieces'],
      weak: ['balance'],
    },
    { key: 'reorder_level', label: 'Reorder level', aliases: ['reorderlevel', 'reorder', 'minstock', 'minimum stock', 'alert level'] },
    { key: 'branch_name', label: 'Branch name', aliases: ['branchname', 'branch', 'location', 'shop'] },
  ],
  customer: [
    {
      key: 'name',
      label: 'Name',
      required: true,
      aliases: ['name', 'customername', 'customer', 'fullname', 'full name', 'contact', 'client'],
      weak: ['company', 'companyname'],
    },
    { key: 'phone', label: 'Phone', aliases: ['phone', 'mobile', 'telephone', 'phonenumber', 'msisdn', 'whatsapp', 'tel', 'phone number'] },
    { key: 'email', label: 'Email', aliases: ['email', 'emailaddress', 'mail', 'e-mail'] },
    { key: 'company_name', label: 'Company', aliases: ['companyname', 'company', 'business', 'firm', 'organisation', 'organization'] },
    { key: 'customer_type', label: 'Customer type', aliases: ['customertype', 'type', 'tier', 'category', 'segment'] },
    { key: 'default_price_tier', label: 'Price tier', aliases: ['defaultpricetier', 'pricetier', 'pricing', 'price list'] },
    { key: 'credit_limit', label: 'Credit limit', aliases: ['creditlimit', 'limit', 'maxcredit', 'credit line'] },
    { key: 'opening_balance', label: 'Opening debt', aliases: ['openingbalance', 'balance', 'owing', 'debt', 'outstanding', 'openingdebt', 'balance due', 'due'] },
    { key: 'due_date', label: 'Balance due date', aliases: ['duedate', 'dues', 'nextdue', 'due on'] },
    { key: 'address', label: 'Address', aliases: ['address', 'deliveryaddress', 'location', 'home address'] },
    { key: 'notes', label: 'Notes', aliases: ['notes', 'note', 'remark', 'remarks', 'comment'] },
  ],
  supplier: [
    {
      key: 'name',
      label: 'Supplier name',
      required: true,
      aliases: ['name', 'suppliername', 'supplier', 'vendorname', 'vendor', 'dealer', 'company', 'business name'],
    },
    { key: 'phone', label: 'Phone', required: true, aliases: ['phone', 'mobile', 'telephone', 'phonenumber', 'msisdn', 'contactnumber', 'whatsapp', 'tel'] },
    { key: 'email', label: 'Email', aliases: ['email', 'emailaddress', 'mail', 'e-mail'] },
    { key: 'contact_person', label: 'Contact person', aliases: ['contactperson', 'att', 'contact', 'name of contact'] },
    { key: 'address', label: 'Address', aliases: ['address', 'location', 'workshop', 'office'] },
    { key: 'specialty', label: 'Specialty', aliases: ['specialty', 'speciality', 'dealsin', 'category', 'line', 'products'] },
    { key: 'opening_payable', label: 'Opening payable', aliases: ['openingpayable', 'weowe', 'owe', 'payable', 'openingbalance', 'balance', 'outstanding'] },
    { key: 'notes', label: 'Notes', aliases: ['notes', 'note', 'remark', 'remarks', 'comment'] },
  ],
};

/* --------------------------- what lands in the DB --------------------------- */

export interface ImportedProduct {
  sku: string;
  barcode?: string;
  name: string;
  category: string;
  compatible_models: string[];
  cost_price: number;
  selling_price: number;
  wholesale_price?: number;
  quantity_on_hand: number;
  reorder_level: number;
}

export interface ImportedUnit {
  brand: string;
  model: string;
  storage?: string;
  ram?: string;
  color?: string;
  imei_1: string;
  imei_2?: string;
  serial_number?: string;
  condition: UnitCondition;
  battery_health_pct: number | null;
  carrier_lock_status: CarrierLock;
  cost_price: number;
  selling_price: number;
  warranty_months: number;
}

export interface ImportedCustomer {
  name: string;
  phone?: string;
  email?: string;
  address?: string;
  company_name?: string;
  customer_type?: CustomerType;
  default_price_tier?: PriceTier;
  credit_limit?: number;
  notes?: string;
  opening_balance?: number;
  due_date?: string;
}

export interface ImportedSupplier {
  name: string;
  phone: string;
  email?: string;
  address?: string;
  specialty?: string;
  notes?: string;
  opening_payable?: number;
}

export type ImportRecord = ImportedProduct | ImportedUnit | ImportedCustomer | ImportedSupplier;

export interface ImportRow {
  ok: boolean;
  error?: string;
  warning?: string;
  existingId?: string;
  kind: ImportKind;
  label: string;
  identifier: string;
  /** Display values for PREVIEW_FIELDS, in that order. */
  cells: string[];
  /** Absent on a rejected row: there is nothing to write. */
  record?: ImportRecord;
}

/** Columns the preview table shows per kind — the ones an operator actually checks. */
export const PREVIEW_FIELDS: Record<ImportKind, string[]> = {
  serialized: ['brand', 'model', 'imei_1', 'cost_price', 'selling_price'],
  accessory: ['sku', 'name', 'quantity_on_hand', 'selling_price', 'wholesale_price'],
  customer: ['name', 'phone', 'customer_type', 'credit_limit', 'opening_balance'],
  supplier: ['name', 'phone', 'specialty', 'opening_payable'],
};

export interface ImportCorpus {
  products: Product[];
  units: SerializedUnit[];
  customers: Customer[];
  suppliers: Supplier[];
  branchName?: string;
}

/* ------------------------------- header matching ------------------------------- */

function normalizeHeader(value: string): string {
  return (value ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function headerTokens(value: string): string[] {
  return (value ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
}

/** Below this a header is too distant to be worth pre-selecting, so the field stays unmapped. */
const MAP_THRESHOLD = 45;

/**
 * How much a column heading sounds like one field. The label beats a listed alias, which beats a
 * weak hint, so "Cost Price" claims cost_price even though "Price" alone is retail.
 */
function scoreHeader(header: string, field: FieldDef): number {
  const h = normalizeHeader(header);
  if (!h) return 0;
  const hTokens = headerTokens(header);
  let best = 0;

  const weigh = (needle: string, exact: number, inside: number, reverse: number) => {
    const a = normalizeHeader(needle);
    if (!a) return;
    if (h === a) best = Math.max(best, exact);
    else if (h.includes(a)) best = Math.max(best, inside);
    else if (a.includes(h) && h.length >= 4) best = Math.max(best, reverse);
  };

  weigh(field.label, 120, 70, 62);
  for (const alias of field.aliases) weigh(alias, 100, 66, 58);
  for (const weak of field.weak ?? []) weigh(weak, 76, 50, 46);

  if (best < MAP_THRESHOLD && hTokens.length && field.aliases.length) {
    const vocabulary = new Set(
      [...field.aliases, field.label].flatMap((phrase) => headerTokens(phrase)).filter((t) => t.length > 2),
    );
    const shared = hTokens.filter((t) => vocabulary.has(t)).length;
    if (shared) best = Math.max(best, 52);
  }
  return best;
}

/**
 * Fuzzy column mapping: score every field against every header, then hand each column to whoever
 * wants it most. Two fields can never fight over one column, which is what kept "Price" from being
 * mapped as both cost and retail.
 */
export function autoMap(headers: string[], fields: FieldDef[]): Record<string, number> {
  const pairs: { score: number; field: string; column: number }[] = [];
  fields.forEach((field) => {
    headers.forEach((header, column) => {
      const score = scoreHeader(header, field);
      if (score >= MAP_THRESHOLD) pairs.push({ score, field: field.key, column });
    });
  });
  pairs.sort((a, b) => b.score - a.score || a.column - b.column);

  const mapping: Record<string, number> = {};
  for (const field of fields) mapping[field.key] = -1;
  const taken = new Set<number>();
  for (const pair of pairs) {
    if (mapping[pair.field] >= 0 || taken.has(pair.column)) continue;
    mapping[pair.field] = pair.column;
    taken.add(pair.column);
  }
  return mapping;
}

/** Field keys, labels and aliases — the words a real header row is made of. */
const HEADER_VOCAB = new Set(
  Object.values(FIELDS)
    .flat()
    .flatMap((field) => [field.key, field.label, ...field.aliases, ...(field.weak ?? [])])
    .map(normalizeHeader)
    .filter(Boolean),
);

const NUMBERISH = /^-?[\d.,]+\s*%?$/;

/**
 * Dealer sheets open with a title, a logo row and a couple of blanks before the actual header.
 * Scanning finds the first row whose cells name our fields, so nobody has to trim the file first.
 */
export function detectHeaderRow(matrix: unknown[][]): number {
  let fallback = -1;
  const limit = Math.min(matrix.length, 30);
  for (let i = 0; i < limit; i += 1) {
    const cells = (matrix[i] ?? []).map((value) => (value === null || value === undefined ? '' : String(value).trim()));
    const filled = cells.filter(Boolean);
    if (filled.length < 2) continue;
    if (fallback < 0) fallback = i;
    const texty = filled.filter((value) => !NUMBERISH.test(value));
    if (texty.length < Math.ceil(filled.length * 0.6)) continue;
    const hits = texty.filter((value) => HEADER_VOCAB.has(normalizeHeader(value))).length;
    if (hits >= 1 && (hits >= 2 || filled.length <= 3)) return i;
  }
  return Math.max(fallback, 0);
}

/**
 * Re-read a tab as if a different row held the headers. The skipped rows are kept on the tab for
 * exactly this correction, so a wrong guess never means re-uploading the file.
 */
export function retab(tab: ParsedTab, headerIndex: number): ParsedTab {
  const banner = tab.banner ?? [];
  const chosen = banner[headerIndex];
  if (!chosen) return tab;
  const width = Math.max(chosen.length, ...tab.rows.map((r) => r.length), 1);
  const pad = (row: string[]) => Array.from({ length: width }, (_, i) => (row[i] ?? '').trim());
  return {
    ...tab,
    headers: pad(chosen),
    rows: [...banner.slice(headerIndex + 1).map(pad), ...tab.rows].filter((row) => row.some((c) => c !== '')),
    headerRow: headerIndex,
  };
}

/**
 * Best guess at what a sheet holds. Column names alone are ambiguous — a dealer list and a
 * customer list look identical — so the tab name breaks ties before the operator has to.
 */
export function detectKind(headers: string[], sheetName = ''): ImportKind | null {
  const norm = headers.map(normalizeHeader).filter(Boolean);
  const tokens = new Set(norm);
  const joined = norm.join('|');
  const sheet = normalizeHeader(sheetName);
  const has = (...needles: string[]) => needles.some((n) => tokens.has(n));
  const mentions = (...needles: string[]) => needles.some((n) => joined.includes(n) || sheet.includes(n));

  if ((mentions('imei') || (has('serialnumber') && has('brand'))) && has('brand') && has('model')) return 'serialized';
  if (mentions('supplier', 'vendor', 'dealer', 'openingpayable', 'weowe')) return 'supplier';
  if (mentions('customer', 'client') && !has('sku', 'barcode')) return 'customer';
  if (has('sku', 'barcode', 'ean', 'upc')) return 'accessory';
  if ((has('qty', 'quantity') || mentions('stock')) && has('name')) return 'accessory';
  if (has('phone', 'mobile', 'email') && has('name')) return 'customer';
  if (has('creditlimit', 'openingbalance', 'debt', 'owing')) return 'customer';
  return null;
}

/* --------------------------------- cell reads --------------------------------- */

function cell(row: string[], mapping: Record<string, number>, key: string): string {
  const idx = mapping[key];
  if (idx === undefined || idx < 0 || idx >= row.length) return '';
  return (row[idx] ?? '').toString().trim();
}

export function parseNum(value: string): number {
  const cleaned = (value ?? '').replace(/[^0-9.-]/g, '');
  const parsed = Number.parseFloat(cleaned);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** Blank reads as 0; text that looked like money but was not must reach the operator. */
function readNumber(raw: string, label: string): { value: number; error?: string } {
  if (!raw) return { value: 0 };
  const cleaned = raw.replace(/[^0-9.-]/g, '');
  const parsed = Number.parseFloat(cleaned);
  if (!Number.isFinite(parsed) || cleaned === '.' || cleaned === '-') {
    return { value: 0, error: `${label} is not a number: "${raw}"` };
  }
  return { value: parsed };
}

/** Accepts yyyy-mm-dd, dd/mm/yyyy and dd-mm-yyyy, returning the ISO date the app stores. */
function readDate(raw: string, label: string): { value?: string; error?: string } {
  if (!raw) return {};
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(raw);
  if (iso) return { value: `${iso[1]}-${iso[2].padStart(2, '0')}-${iso[3].padStart(2, '0')}` };
  const dmy = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})/.exec(raw);
  if (dmy) {
    let year = Number(dmy[3]);
    if (year < 100) year += year > 50 ? 1900 : 2000;
    return { value: `${year}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}` };
  }
  const parsed = Date.parse(raw);
  if (!Number.isNaN(parsed)) return { value: new Date(parsed).toISOString().slice(0, 10) };
  return { error: `${label} is not a date: "${raw}"` };
}

/** Same phone-folding rule the payables ledger uses, so 0803… and +234803… are one person. */
export function phoneKey(phone?: string): string {
  const digits = (phone ?? '').replace(/\D/g, '');
  if (digits.startsWith('234')) return digits.slice(3);
  if (digits.startsWith('0')) return digits.slice(1);
  return digits;
}

function normaliseType(raw: string): { value?: CustomerType; warning?: string } {
  if (!raw) return {};
  const needle = normalizeHeader(raw);
  const exact = ALL_CUSTOMER_TYPE_VALUES.find((value) => normalizeHeader(value) === needle);
  if (exact) return { value: exact };
  const partial = ALL_CUSTOMER_TYPE_VALUES.find(
    (value) => needle.includes(normalizeHeader(value)) || normalizeHeader(value).includes(needle),
  );
  if (partial) return { value: partial };
  return { warning: `Unknown customer type "${raw}" — filed as walk-in` };
}

function listFrom(raw: string): string[] {
  return raw
    .split(/[,;|]/)
    .map((part) => part.trim())
    .filter(Boolean);
}

/* --------------------------------- row building --------------------------------- */

export interface ImportOptions {
  /**
   * Category for rows the sheet does not classify itself. A row that carries its own category keeps
   * it: the operator's target is a fallback, never an override of what the file actually says.
   */
  category?: string;
}

export function buildRows(
  kind: ImportKind,
  tab: ParsedTab,
  mapping: Record<string, number>,
  corpus: ImportCorpus,
  options: ImportOptions = {},
): ImportRow[] {
  const inFile = new Set<string>();
  const branchName = corpus.branchName ?? '';
  const branchOk = (name: string) => !name || !branchName || name.toLowerCase() === branchName.toLowerCase();

  const blank = (error: string, label: string, identifier: string, cells: string[]): ImportRow => ({
    ok: false,
    error,
    kind,
    label,
    identifier,
    cells,
  });

  const cellsFor = (row: string[]): string[] =>
    PREVIEW_FIELDS[kind].map((key) => cell(row, mapping, key));

  const builders: Record<ImportKind, (row: string[]) => ImportRow> = {
    serialized: buildUnit,
    accessory: buildProduct,
    customer: buildCustomer,
    supplier: buildSupplier,
  };

  return tab.rows.map((row) => builders[kind](row));

  function buildProduct(row: string[]): ImportRow {
    const sku = cell(row, mapping, 'sku');
    const barcode = cell(row, mapping, 'barcode');
    const name = cell(row, mapping, 'name');
    const cells = cellsFor(row);
    if (!sku && !name) return blank('Row is empty', '—', '', cells);
    if (!sku) return blank('SKU is required to import a product', name, '', cells);
    if (!name) return blank('Product name is required', sku, sku, cells);

    const qty = readNumber(cell(row, mapping, 'quantity_on_hand'), 'Quantity');
    const cost = readNumber(cell(row, mapping, 'cost_price'), 'Cost price');
    const retail = readNumber(cell(row, mapping, 'selling_price'), 'Retail price');
    const wholesale = readNumber(cell(row, mapping, 'wholesale_price'), 'Wholesale price');
    const reorder = readNumber(cell(row, mapping, 'reorder_level'), 'Reorder level');
    const numericError = qty.error ?? cost.error ?? retail.error ?? wholesale.error ?? reorder.error;
    if (numericError) return blank(numericError, name, sku, cells);
    if (qty.value < 0) return blank('Negative quantity', name, sku, cells);
    if (!branchOk(cell(row, mapping, 'branch_name'))) {
      return blank(`Branch mismatch: ${cell(row, mapping, 'branch_name')}`, name, sku, cells);
    }

    const skuKey = `sku:${sku.toLowerCase()}`;
    const barcodeKey = barcode ? `barcode:${barcode.toLowerCase()}` : '';
    if (inFile.has(skuKey)) return blank(`Duplicate SKU in file: ${sku}`, name, sku, cells);
    if (barcodeKey && inFile.has(barcodeKey)) return blank(`Duplicate barcode in file: ${barcode}`, name, sku, cells);
    inFile.add(skuKey);
    if (barcodeKey) inFile.add(barcodeKey);

    const rowCategory = cell(row, mapping, 'category');
    const record: ImportedProduct = {
      sku,
      ...(barcode ? { barcode } : {}),
      name,
      category: rowCategory || options.category || 'Accessories',
      compatible_models: listFrom(cell(row, mapping, 'compatible_models')),
      cost_price: cost.value,
      selling_price: retail.value,
      ...(wholesale.value > 0 ? { wholesale_price: wholesale.value } : {}),
      quantity_on_hand: qty.value,
      reorder_level: reorder.value,
    };
    const existing =
      corpus.products.find((p) => p.sku.trim().toLowerCase() === sku.toLowerCase()) ??
      (barcode
        ? corpus.products.find((p) => (p.barcode ?? '').trim().toLowerCase() === barcode.toLowerCase())
        : undefined);

    let warning: string | undefined;
    if (wholesale.value > 0 && retail.value > 0 && wholesale.value > retail.value) {
      warning = 'Wholesale price is above retail';
    } else if (existing) {
      warning = `Already stocked as ${existing.sku} — ${qty.value - existing.quantity_on_hand >= 0 ? '+' : ''}${qty.value - existing.quantity_on_hand} units in update mode`;
    }
    // A missing price is not invented: it lands as 0, and the operator is told before the commit.
    if (retail.value <= 0) warning = [warning, 'No retail price in the sheet — it saves at 0'].filter(Boolean).join(' · ');
    return {
      ok: true,
      kind,
      label: name,
      identifier: sku,
      cells,
      record,
      ...(existing ? { existingId: existing.id } : {}),
      ...(warning ? { warning } : {}),
    };
  }

  function buildUnit(row: string[]): ImportRow {
    const brand = cell(row, mapping, 'brand');
    const model = cell(row, mapping, 'model');
    const imei = cell(row, mapping, 'imei_1');
    const serial = cell(row, mapping, 'serial_number');
    const cells = cellsFor(row);
    const label = [brand, model].filter(Boolean).join(' ') || imei;
    if (!brand || !model) return blank('Missing brand or model', label, imei, cells);
    if (!imei) return blank('IMEI 1 required', label, '', cells);
    if (!branchOk(cell(row, mapping, 'branch_name'))) {
      return blank(`Branch mismatch: ${cell(row, mapping, 'branch_name')}`, label, imei, cells);
    }

    const battery = readNumber(cell(row, mapping, 'battery_health_pct'), 'Battery health');
    const cost = readNumber(cell(row, mapping, 'cost_price'), 'Cost price');
    const retail = readNumber(cell(row, mapping, 'selling_price'), 'Retail price');
    const warranty = readNumber(cell(row, mapping, 'warranty_months'), 'Warranty months');
    const numericError = battery.error ?? cost.error ?? retail.error ?? warranty.error;
    if (numericError) return blank(numericError, label, imei, cells);

    const imeiKey = `imei:${imei.toLowerCase()}`;
    const serialKey = serial ? `serial:${serial.toLowerCase()}` : '';
    if (inFile.has(imeiKey)) return blank(`Duplicate IMEI in file: ${imei}`, label, imei, cells);
    if (serialKey && inFile.has(serialKey)) return blank(`Duplicate serial in file: ${serial}`, label, imei, cells);
    inFile.add(imeiKey);
    if (serialKey) inFile.add(serialKey);

    const conditionText = cell(row, mapping, 'condition');
    const record: ImportedUnit = {
      brand,
      model,
      ...(cell(row, mapping, 'storage') ? { storage: cell(row, mapping, 'storage') } : {}),
      ...(cell(row, mapping, 'ram') ? { ram: cell(row, mapping, 'ram') } : {}),
      ...(cell(row, mapping, 'color') ? { color: cell(row, mapping, 'color') } : {}),
      imei_1: imei,
      ...(cell(row, mapping, 'imei_2') ? { imei_2: cell(row, mapping, 'imei_2') } : {}),
      ...(serial ? { serial_number: serial } : {}),
      condition: (CONDITIONS.find((c) => c.toLowerCase() === conditionText.toLowerCase()) ?? 'Brand New') as UnitCondition,
      battery_health_pct: cell(row, mapping, 'battery_health_pct') ? battery.value : null,
      carrier_lock_status: (cell(row, mapping, 'carrier_lock_status').toLowerCase().includes('lock')
        ? 'Locked'
        : 'Unlocked') as CarrierLock,
      cost_price: cost.value,
      selling_price: retail.value,
      warranty_months: warranty.value,
    };
    const existing = corpus.units.find(
      (u) =>
        u.imei_1.toLowerCase() === imei.toLowerCase() ||
        (!!serial && (u.serial_number ?? '').toLowerCase() === serial.toLowerCase()),
    );
    const unpriced = retail.value <= 0 ? 'No retail price in the sheet — it saves at 0' : '';
    const unitWarning = [existing ? 'IMEI already on the system — reprices it in update mode' : '', unpriced]
      .filter(Boolean)
      .join(' · ');
    return {
      ok: true,
      kind,
      label,
      identifier: imei,
      cells,
      record,
      ...(existing ? { existingId: existing.id } : {}),
      ...(unitWarning ? { warning: unitWarning } : {}),
    };
  }

  function buildCustomer(row: string[]): ImportRow {
    const name = cell(row, mapping, 'name');
    const phone = cell(row, mapping, 'phone');
    const email = cell(row, mapping, 'email');
    const cells = cellsFor(row);
    if (!name && !phone) return blank('A customer needs at least a name or a phone', email || '—', '', cells);
    const label = name || phone || email;
    if (phone && phoneKey(phone).length < 7) return blank(`Phone looks too short: ${phone}`, label, phone, cells);

    const limit = readNumber(cell(row, mapping, 'credit_limit'), 'Credit limit');
    const balance = readNumber(cell(row, mapping, 'opening_balance'), 'Opening debt');
    const due = readDate(cell(row, mapping, 'due_date'), 'Balance due date');
    const numericError = limit.error ?? balance.error ?? due.error;
    if (numericError) return blank(numericError, label, phone, cells);
    if (limit.value < 0) return blank('Credit limit cannot be negative', label, phone, cells);

    const type = normaliseType(cell(row, mapping, 'customer_type'));
    const tierText = cell(row, mapping, 'default_price_tier');
    const tier = normalizeHeader(tierText).includes('wholesale') || normalizeHeader(tierText).includes('trade')
      ? 'wholesale'
      : normalizeHeader(tierText).includes('retail')
        ? 'retail'
        : undefined;
    const digits = phoneKey(phone);
    const nameKey = `name:${label.toLowerCase()}`;
    const phoneKeyValue = digits ? `phone:${digits}` : '';
    if (inFile.has(nameKey) || (phoneKeyValue && inFile.has(phoneKeyValue))) {
      return blank(`Duplicate customer in file: ${label}`, label, phone, cells);
    }
    inFile.add(nameKey);
    if (phoneKeyValue) inFile.add(phoneKeyValue);

    const record: ImportedCustomer = {
      name: label,
      ...(phone ? { phone } : {}),
      ...(email ? { email } : {}),
      ...(cell(row, mapping, 'company_name') ? { company_name: cell(row, mapping, 'company_name') } : {}),
      ...(cell(row, mapping, 'address') ? { address: cell(row, mapping, 'address') } : {}),
      ...(cell(row, mapping, 'notes') ? { notes: cell(row, mapping, 'notes') } : {}),
      ...(type.value ? { customer_type: type.value } : {}),
      ...(tier ? { default_price_tier: tier } : {}),
      credit_limit: limit.value,
      ...(balance.value > 0 ? { opening_balance: balance.value } : {}),
      ...(due.value ? { due_date: due.value } : {}),
    };
    const existing =
      (digits ? corpus.customers.find((c) => phoneKey(c.phone) === digits) : undefined) ??
      (email ? corpus.customers.find((c) => (c.email ?? '').toLowerCase() === email.toLowerCase()) : undefined) ??
      corpus.customers.find((c) => c.name.toLowerCase() === record.name.toLowerCase());

    const warning =
      type.warning ??
      (balance.value > 0 ? `Opens a receivable of ${balance.value.toLocaleString()} against this customer` : undefined);
    return {
      ok: true,
      kind,
      label: record.name,
      identifier: phone || email,
      cells,
      record,
      ...(existing ? { existingId: existing.id } : {}),
      ...(warning ? { warning } : {}),
    };
  }

  function buildSupplier(row: string[]): ImportRow {
    const name = cell(row, mapping, 'name');
    const phone = cell(row, mapping, 'phone');
    const cells = cellsFor(row);
    if (!name) return blank('Supplier name is required', phone || '—', phone, cells);
    if (!phone) return blank('Supplier phone is required', name, '', cells);
    if (phoneKey(phone).length < 7) return blank(`Phone looks too short: ${phone}`, name, phone, cells);

    const payable = readNumber(cell(row, mapping, 'opening_payable'), 'Opening payable');
    if (payable.error) return blank(payable.error, name, phone, cells);
    if (payable.value < 0) return blank('Opening payable cannot be negative', name, phone, cells);

    const digits = phoneKey(phone);
    const phoneKeyValue = `phone:${digits}`;
    const nameKey = `name:${name.toLowerCase()}`;
    if (inFile.has(phoneKeyValue) || inFile.has(nameKey)) {
      return blank(`Duplicate supplier in file: ${name}`, name, phone, cells);
    }
    inFile.add(phoneKeyValue);
    inFile.add(nameKey);

    const contact = cell(row, mapping, 'contact_person');
    const specialty = cell(row, mapping, 'specialty');
    const record: ImportedSupplier = {
      name,
      phone,
      ...(cell(row, mapping, 'email') ? { email: cell(row, mapping, 'email') } : {}),
      ...(cell(row, mapping, 'address') ? { address: cell(row, mapping, 'address') } : {}),
      ...(contact || specialty ? { specialty: [contact, specialty].filter(Boolean).join(' · ') } : {}),
      ...(cell(row, mapping, 'notes') ? { notes: cell(row, mapping, 'notes') } : {}),
      ...(payable.value > 0 ? { opening_payable: payable.value } : {}),
    };
    const existing =
      corpus.suppliers.find((s) => phoneKey(s.phone) === digits) ??
      corpus.suppliers.find((s) => s.name.toLowerCase() === name.toLowerCase());
    return {
      ok: true,
      kind,
      label: name,
      identifier: phone,
      cells,
      record,
      ...(existing ? { existingId: existing.id } : {}),
      ...(payable.value > 0
        ? { warning: `Adds ${payable.value.toLocaleString()} to what the shop owes` }
        : {}),
    };
  }
}

/* --------------------------------- file reading --------------------------------- */

function sheetToTab(name: string, ws: XLSX.WorkSheet): ParsedTab {
  const matrix = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, raw: false, defval: '' });
  if (matrix.length === 0) return { name, headers: [], rows: [], headerRow: 0, banner: [] };
  const asText = (row: unknown[]) => row.map((c) => (c === null || c === undefined ? '' : String(c).trim()));
  const headerIndex = detectHeaderRow(matrix);
  const headers = asText(matrix[headerIndex] ?? []);
  const width = headers.reduce((widest, h, i) => (h !== '' ? i + 1 : widest), 0) || headers.length;
  const shape = (row: string[]) => Array.from({ length: width }, (_, i) => row[i] ?? '');
  const rows = matrix
    .slice(headerIndex + 1)
    .map((r) => shape(asText(r)))
    .filter((r) => r.some((c) => c !== ''));
  // Rows above the header are kept only so the operator can point at a different one later.
  const banner = matrix.slice(0, headerIndex + 1).map((r) => shape(asText(r)));
  return { name, headers: shape(headers), rows, headerRow: headerIndex, banner };
}

function tabsFromWorkbook(wb: XLSX.WorkBook): ParsedTab[] {
  return wb.SheetNames.map((name) => sheetToTab(name, wb.Sheets[name]));
}

/** .xlsx / .xls / .csv — parsed in the browser, so it also works with zero internet. */
export async function readFileTabs(file: File): Promise<ParsedTab[]> {
  const buffer = await file.arrayBuffer();
  if (/\.csv$/i.test(file.name)) {
    // Handed raw bytes, SheetJS decodes CSV with a legacy codepage and turns every accented
    // name or currency sign into mojibake. UTF-8 first; garbage means an Excel CP-1252 file,
    // which is better served by SheetJS's own codepage table.
    const text = new TextDecoder('utf-8').decode(new Uint8Array(buffer));
    if (!text.includes('\uFFFD')) {
      return readCsvTabs(text, file.name.replace(/\.[^.]+$/, '') || 'Sheet 1');
    }
  }
  return tabsFromWorkbook(XLSX.read(buffer, { type: 'array' }));
}

function readCsvTabs(text: string, sheetName = 'Google Sheet'): ParsedTab[] {
  return tabsFromWorkbook(XLSX.read(text, { type: 'string' })).map((tab) => ({ ...tab, name: sheetName }));
}

export function usableTabs(tabs: ParsedTab[]): ParsedTab[] {
  return tabs.filter((tab) => tab.headers.some((h) => h !== '') && tab.rows.length > 0);
}

/* ------------------------------- google sheet links ------------------------------- */

/**
 * A share link becomes the CSV endpoints Google serves for sheets the owner has shared.
 * Both are tried: /export answers a restricted sheet with a sign-in page, /gviz differs.
 */
function googleCsvUrls(rawUrl: string): string[] | null {
  const value = rawUrl.trim();
  if (!/^https?:\/\//i.test(value)) return null;
  if (/output=csv|format=csv|tqx=out:csv/i.test(value)) return [value];
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  const id = /spreadsheets\/d\/([a-zA-Z0-9-_]+)/.exec(url.pathname)?.[1];
  if (!id) return null;
  const gid = url.searchParams.get('gid') ?? /[#&?]gid=([0-9]+)/.exec(`${url.hash}${url.search}`)?.[1] ?? '0';
  return [
    `https://docs.google.com/spreadsheets/d/${id}/export?format=csv&gid=${gid}`,
    `https://docs.google.com/spreadsheets/d/${id}/gviz/tq?tqx=out:csv&gid=${gid}`,
  ];
}

/**
 * Browser fetch first, then the server proxy: Google does not send CORS headers on
 * /export, so from a PWA the direct read usually fails and only the proxy can finish.
 */
export async function fetchGoogleSheetTabs(
  rawUrl: string,
  proxy: (url: string) => Promise<ParsedTab[]>,
): Promise<ParsedTab[]> {
  const candidates = googleCsvUrls(rawUrl);
  if (!candidates) {
    throw new Error('That is not a Google Sheets link. Copy the address from the browser bar of the sheet.');
  }
  const signInMessage =
    'Google returned a sign-in page instead of data. On the sheet click Share → Anyone with the link → Viewer, then try again.';
  let lastError = '';
  for (const candidate of candidates) {
    try {
      const response = await fetch(candidate, { redirect: 'follow' });
      if (!response.ok) {
        lastError = `Google answered ${response.status}`;
        continue;
      }
      const text = await response.text();
      if (/^\s*<(!doctype|html)/i.test(text)) throw new Error(signInMessage);
      const tabs = usableTabs(readCsvTabs(text));
      if (tabs.length === 0) throw new Error('That sheet has no rows under the header.');
      return tabs;
    } catch (error) {
      if (error instanceof Error && error.message === signInMessage) throw error;
      lastError = error instanceof Error ? error.message : 'Could not read the sheet';
    }
  }
  try {
    const tabs = usableTabs(await proxy(candidates[0]));
    if (tabs.length === 0) throw new Error('That sheet has no rows under the header.');
    return tabs;
  } catch (error) {
    const detail = error instanceof Error ? error.message : '';
    throw new Error(detail || `Could not fetch that sheet (${lastError || 'no rows returned'}).`);
  }
}

/* ---------------------------------- templates ---------------------------------- */

const TEMPLATE_ROWS: Record<ImportKind, (string | number)[][]> = {
  serialized: [
    ['Apple', 'iPhone 15', '128GB', '6GB', 'Black', '356789012345678', '', 'F2LK9EXAMPLE', 'Brand New', 100, 'Unlocked', 450000, 520000, 12, 'Main Branch'],
    ['Samsung', 'Galaxy A55', '256GB', '8GB', 'Blue', '356789012345679', '', 'G7XY2EXAMPLE', 'Brand New', 100, 'Unlocked', 380000, 445000, 12, 'Main Branch'],
  ],
  accessory: [
    ['ACC-0001', '6291041500213', 'Bluetooth Speaker X10', 'Speakers — Bluetooth', 'Universal', 15000, 22000, 19000, 50, 10, 'Main Branch'],
    ['ACC-0002', '6942097401556', 'TWS Earbuds Pro', 'TWS Earbuds', 'iPhone, Android', 18000, 28000, 24500, 30, 8, 'Main Branch'],
  ],
  customer: [
    ['Musa Ibrahim', '08031234567', 'musa@example.com', 'Ibrahim Electronics', 'dealer', 'wholesale', 500000, 75000, '2026-02-28', '14 Adeola Odeku St, Victoria Island', 'Pays weekly'],
    ['Chidinma Okafor', '07059876543', '', '', 'walk_in', 'retail', 0, 0, '', '', 'Repeat buyer'],
  ],
  supplier: [
    ['Slot Hub Ikeja', '08091122334', 'sales@example.com', 'Mr Bello', 'Ikeja Computer Village', 'Phones & accessories', 1250000, 'Settled monthly'],
    ['Pointek Nigeria', '07035556677', '', 'Mrs Ada', 'Lekki Phase 1', 'Power banks, cables', 0, 'New dealer'],
  ],
};

const TEMPLATE_FILENAMES: Record<ImportKind, string> = {
  serialized: 'uchpos-devices-import-template',
  accessory: 'uchpos-products-import-template',
  customer: 'uchpos-customers-import-template',
  supplier: 'uchpos-suppliers-import-template',
};

/** Header row is the machine-readable field key, so a template never needs re-mapping. */
export function downloadTemplate(kind: ImportKind, format: 'xlsx' | 'csv' = 'xlsx'): void {
  const meta = IMPORT_KINDS.find((k) => k.value === kind)!;
  const aoa: (string | number)[][] = [FIELDS[kind].map((field) => field.key), ...TEMPLATE_ROWS[kind]];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), meta.sheetName.slice(0, 31));
  XLSX.writeFile(wb, `${TEMPLATE_FILENAMES[kind]}.${format}`, {
    bookType: format === 'csv' ? 'csv' : 'xlsx',
  });
}

