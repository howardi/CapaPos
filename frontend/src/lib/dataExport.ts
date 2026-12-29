import * as XLSX from 'xlsx';
import type { Product, SerializedUnit } from './types';

/* ------------------------------------------------------------------ *
 * Category-scoped catalog export. The headers are the same field keys
 * the import templates use, so anything exported here reads straight
 * back in without re-mapping.
 * ------------------------------------------------------------------ */

export type CatalogScope = 'all' | 'devices' | 'accessories';
export type CatalogFormat = 'xlsx' | 'csv';

export interface CatalogFilters {
  scope: CatalogScope;
  /** Product category — accessories carry one, so this only narrows that sheet. */
  category?: string;
  /** Device brand, the nearest equivalent filter for serialized units. */
  brand?: string;
}

export interface CatalogSource {
  products: Product[];
  units: SerializedUnit[];
  storeName: string;
  branchName: string;
  includeCosts: boolean;
}

export interface CatalogSheet {
  name: string;
  rows: (string | number)[][];
}

/**
 * `image_url` is left out on purpose: a base64 photo in a spreadsheet is unreadable and would
 * multiply the file size, and re-importing a sheet must never be able to blank a picture out.
 */
export const DEVICE_COLUMNS = [
  'brand', 'model', 'storage', 'ram', 'color', 'imei_1', 'imei_2', 'serial_number', 'condition',
  'battery_health_pct', 'carrier_lock_status', 'cost_price', 'selling_price', 'warranty_months', 'status', 'notes',
];

export const ACCESSORY_COLUMNS = [
  'sku', 'barcode', 'name', 'category', 'compatible_models', 'cost_price', 'wholesale_price',
  'selling_price', 'quantity_on_hand', 'reorder_level',
];

export function catalogCategoryOptions(products: Product[]): string[] {
  return Array.from(new Set(products.map((p) => p.category).filter(Boolean))).sort((a, b) => a.localeCompare(b));
}

export function catalogBrandOptions(units: SerializedUnit[]): string[] {
  return Array.from(new Set(units.map((u) => u.brand).filter(Boolean))).sort((a, b) => a.localeCompare(b));
}

export function filterDevices(units: SerializedUnit[], filters: CatalogFilters): SerializedUnit[] {
  if (filters.scope === 'accessories') return [];
  const brand = filters.brand?.trim().toLowerCase();
  return units.filter((u) => !brand || u.brand.toLowerCase() === brand);
}

export function filterAccessories(products: Product[], filters: CatalogFilters): Product[] {
  if (filters.scope === 'devices') return [];
  const category = filters.category?.trim().toLowerCase();
  return products.filter((p) => !category || (p.category ?? '').toLowerCase() === category);
}

function cellValue(row: Record<string, unknown>, key: string): string | number {
  const value = row[key];
  if (value === null || value === undefined) return '';
  if (Array.isArray(value)) return value.join(', ');
  if (typeof value === 'number') return Number.isFinite(value) ? value : '';
  return String(value);
}

function sheetFor<T>(name: string, columns: string[], records: T[]): CatalogSheet {
  return {
    name,
    rows: [
      columns,
      ...records.map((record) => columns.map((key) => cellValue(record as unknown as Record<string, unknown>, key))),
    ],
  };
}

export function catalogSheets(source: CatalogSource, filters: CatalogFilters): CatalogSheet[] {
  const devices = filterDevices(source.units, filters);
  const accessories = filterAccessories(source.products, filters);
  const deviceColumns = source.includeCosts ? DEVICE_COLUMNS : DEVICE_COLUMNS.filter((c) => c !== 'cost_price');
  const accessoryColumns = source.includeCosts ? ACCESSORY_COLUMNS : ACCESSORY_COLUMNS.filter((c) => c !== 'cost_price');

  const sheets: CatalogSheet[] = [];
  // inspection_notes is exported under the import's own key so a device sheet round-trips.
  const deviceRows = devices.map((u) => ({ ...u, notes: u.inspection_notes ?? '' }));
  if (filters.scope !== 'accessories') sheets.push(sheetFor('Serialized Units', deviceColumns, deviceRows));
  if (filters.scope !== 'devices') sheets.push(sheetFor('Accessories', accessoryColumns, accessories));
  return sheets;
}

export interface CatalogCounts {
  devices: number;
  accessories: number;
}

export function catalogCounts(source: CatalogSource, filters: CatalogFilters): CatalogCounts {
  return {
    devices: filterDevices(source.units, filters).length,
    accessories: filterAccessories(source.products, filters).length,
  };
}

function safeSegment(value: string): string {
  return (value || 'catalog').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'catalog';
}

/** Writes the file. A CSV sheet holds one table, so the scope must name exactly one. */
export function exportCatalog(source: CatalogSource, filters: CatalogFilters, format: CatalogFormat): CatalogCounts {
  const counts = catalogCounts(source, filters);
  if (counts.devices + counts.accessories === 0) return counts;
  const sheets = catalogSheets(source, filters);
  const stamp = new Date().toISOString().slice(0, 10);
  const scopeTag = filters.scope === 'devices' ? 'devices' : filters.scope === 'accessories' ? 'accessories' : 'all-items';
  const categoryTag = filters.scope === 'devices' ? filters.brand : filters.category;

  if (format === 'csv') {
    const sheet = sheets.find((s) => s.rows.length > 1) ?? sheets[0];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(sheet.rows), sheet.name.slice(0, 31));
    XLSX.writeFile(wb, `uchpos-${scopeTag}${categoryTag ? `-${safeSegment(categoryTag)}` : ''}-${stamp}.csv`, {
      bookType: 'csv',
    });
    return counts;
  }

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.aoa_to_sheet([
      ['UchPOS catalog export'],
      ['Store', source.storeName],
      ['Branch', source.branchName],
      ['Scope', categoryTag ? `${scopeTag} · ${categoryTag}` : scopeTag],
      ['Generated', new Date().toISOString()],
      ['Devices', counts.devices],
      ['Accessories', counts.accessories],
      [],
      ['Tip: these headers match the import templates, so this file reads straight back in.'],
    ]),
    'Summary',
  );
  for (const sheet of sheets) {
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(sheet.rows), sheet.name.slice(0, 31));
  }
  XLSX.writeFile(wb, `uchpos-${scopeTag}${categoryTag ? `-${safeSegment(categoryTag)}` : ''}-${stamp}.xlsx`, {
    bookType: 'xlsx',
  });
  return counts;
}
