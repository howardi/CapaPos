import { useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import * as XLSX from 'xlsx';
import {
  CheckCircle2,
  Download,
  FileDown,
  FileSpreadsheet,
  FileUp,
  Link2,
  RefreshCw,
  ShieldAlert,
  Upload,
  XCircle,
} from 'lucide-react';
import { addSerializedUnits, adjustStock, createProduct, db, updateSettings } from '../db/dexie';
import type { NewSerializedUnit } from '../db/dexie';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { api, ApiError } from '../services/api';
import { EmptyState } from '../components/EmptyState';
import { ResponsiveTable, type Column } from '../components/ResponsiveTable';
import { formatCurrency } from '../utils/currency';
import type { CarrierLock, Product, Sale, SerializedUnit, UnitCondition } from '../lib/types';

/* ------------------------------ shared parsing ------------------------------ */

interface ParsedTab {
  name: string;
  headers: string[];
  rows: string[][];
}

interface GoogleSheetsStatus {
  configured: boolean;
  authorized: boolean;
  linked_sheet_id: string;
  message: string;
}

interface FieldDef {
  key: string;
  label: string;
  required?: boolean;
  aliases: string[];
}

const SERIALIZED_FIELDS: FieldDef[] = [
  { key: 'brand', label: 'Brand', required: true, aliases: ['brand'] },
  { key: 'model', label: 'Model', required: true, aliases: ['model'] },
  { key: 'storage', label: 'Storage', aliases: ['storage', 'memory', 'capacity'] },
  { key: 'ram', label: 'RAM', aliases: ['ram'] },
  { key: 'color', label: 'Color', aliases: ['color', 'colour'] },
  { key: 'imei_1', label: 'IMEI 1', required: true, aliases: ['imei1', 'imei'] },
  { key: 'imei_2', label: 'IMEI 2', aliases: ['imei2'] },
  { key: 'serial_number', label: 'Serial number', aliases: ['serialnumber', 'serialno', 'serial', 'sn'] },
  { key: 'condition', label: 'Condition', aliases: ['condition'] },
  { key: 'battery_health_pct', label: 'Battery health %', aliases: ['batteryhealthpct', 'batteryhealth', 'battery'] },
  { key: 'carrier_lock_status', label: 'Carrier lock', aliases: ['carrierlockstatus', 'carrierlock', 'carrier'] },
  { key: 'cost_price', label: 'Cost price', aliases: ['costprice', 'cost'] },
  { key: 'selling_price', label: 'Selling price', aliases: ['sellingprice', 'saleprice', 'price'] },
  { key: 'warranty_months', label: 'Warranty months', aliases: ['warrantymonths', 'warranty'] },
  { key: 'branch_name', label: 'Branch name', aliases: ['branchname', 'branch'] },
];

const ACCESSORY_FIELDS: FieldDef[] = [
  { key: 'sku', label: 'SKU', required: true, aliases: ['sku'] },
  { key: 'barcode', label: 'Barcode', aliases: ['barcode', 'ean', 'upc'] },
  { key: 'name', label: 'Name', required: true, aliases: ['name', 'productname', 'product'] },
  { key: 'category', label: 'Category', aliases: ['category', 'type'] },
  { key: 'compatible_models', label: 'Compatible models', aliases: ['compatiblemodels', 'compatibility'] },
  { key: 'cost_price', label: 'Cost price', aliases: ['costprice', 'cost'] },
  { key: 'selling_price', label: 'Selling price', aliases: ['sellingprice', 'price'] },
  { key: 'quantity_on_hand', label: 'Quantity on hand', aliases: ['quantityonhand', 'quantity', 'qty', 'stock'] },
  { key: 'reorder_level', label: 'Reorder level', aliases: ['reorderlevel', 'reorder'] },
  { key: 'branch_name', label: 'Branch name', aliases: ['branchname', 'branch'] },
];

const CONDITIONS: UnitCondition[] = ['Brand New', 'Open Box', 'Used', 'Refurbished', 'Damaged'];

function normalizeHeader(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function detectType(headers: string[]): 'serialized' | 'accessory' | null {
  const norm = headers.map(normalizeHeader).join('|');
  if ((norm.includes('imei') || (norm.includes('serialnumber') && norm.includes('brand'))) && norm.includes('brand') && norm.includes('model')) {
    return 'serialized';
  }
  if (norm.includes('sku') || norm.includes('barcode')) return 'accessory';
  return null;
}

function autoMap(headers: string[], fields: FieldDef[]): Record<string, number> {
  const norm = headers.map(normalizeHeader);
  const mapping: Record<string, number> = {};
  for (const field of fields) {
    let found = -1;
    for (const alias of field.aliases) {
      const target = normalizeHeader(alias);
      const exact = norm.findIndex((h) => h === target);
      if (exact >= 0) {
        found = exact;
        break;
      }
    }
    if (found < 0) {
      for (const alias of field.aliases) {
        const target = normalizeHeader(alias);
        if (target.length < 4) continue;
        const partial = norm.findIndex((h) => h.includes(target));
        if (partial >= 0) {
          found = partial;
          break;
        }
      }
    }
    mapping[field.key] = found;
  }
  return mapping;
}

function cell(row: string[], mapping: Record<string, number>, key: string): string {
  const idx = mapping[key];
  if (idx === undefined || idx < 0 || idx >= row.length) return '';
  return (row[idx] ?? '').toString().trim();
}

function parseNum(value: string): number {
  const cleaned = value.replace(/[^0-9.-]/g, '');
  const parsed = Number.parseFloat(cleaned);
  return Number.isFinite(parsed) ? parsed : 0;
}

/* ------------------------------ import preview ------------------------------ */

interface SerializedPreviewRow {
  ok: boolean;
  error?: string;
  brand: string;
  model: string;
  storage: string;
  ram: string;
  color: string;
  imei_1: string;
  imei_2: string;
  serial_number: string;
  condition: UnitCondition;
  battery_health_pct: number | null;
  carrier_lock_status: CarrierLock;
  cost_price: number;
  selling_price: number;
  warranty_months: number;
}

interface AccessoryPreviewRow {
  ok: boolean;
  error?: string;
  sku: string;
  barcode: string;
  name: string;
  category: string;
  compatible_models: string[];
  cost_price: number;
  selling_price: number;
  quantity_on_hand: number;
  reorder_level: number;
}

type PreviewRow = SerializedPreviewRow | AccessoryPreviewRow;

/* ------------------------------ xlsx export ------------------------------ */

function exportWorkbook(
  units: SerializedUnit[],
  products: Product[],
  sales: Sale[],
  customersCount: number,
  settings: { store_name: string; branch_name: string; branch_id: string },
  includeCosts: boolean,
): void {
  const wb = XLSX.utils.book_new();

  const completed = sales.filter((s) => s.status === 'completed');
  const gross = completed.reduce((sum, s) => sum + s.total, 0);
  const summary = [
    ['UchPOS Export'],
    ['Store', settings.store_name],
    ['Branch', settings.branch_name],
    ['Generated', new Date().toISOString()],
    [],
    ['Completed sales', completed.length],
    ['Gross revenue', gross],
    ['Devices in stock', units.filter((u) => u.status === 'in_stock' || u.status === 'reserved').length],
    ['Accessories on hand', products.reduce((n, p) => n + p.quantity_on_hand, 0)],
    ['Customers', customersCount],
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(summary), 'Summary');

  const unitHeaders = [
    'brand', 'model', 'storage', 'ram', 'color', 'imei_1', 'imei_2', 'serial_number',
    'condition', 'battery_health_pct', 'carrier_lock_status', 'cost_price',
    'selling_price', 'warranty_months', 'branch_id', 'status',
  ];
  if (!includeCosts) unitHeaders.splice(unitHeaders.indexOf('cost_price'), 1);
  const unitRows = [
    unitHeaders,
    ...units.map((u) => unitHeaders.map((h) => (u as unknown as Record<string, unknown>)[h] ?? '')),
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(unitRows), 'Serialized Units');

  const productHeaders = [
    'sku', 'barcode', 'name', 'category', 'compatible_models', 'cost_price',
    'selling_price', 'quantity_on_hand', 'reorder_level', 'branch_id',
  ];
  if (!includeCosts) productHeaders.splice(productHeaders.indexOf('cost_price'), 1);
  const productRows = [
    productHeaders,
    ...products.map((p) =>
      productHeaders.map((h) => (h === 'compatible_models' ? (p.compatible_models ?? []).join(', ') : (p as unknown as Record<string, unknown>)[h] ?? '')),
    ),
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(productRows), 'Accessories');

  const paymentRows: (string | number)[][] = [['receipt_no', 'created_at', 'method', 'amount', 'status']];
  for (const sale of completed) {
    for (const payment of sale.payments) {
      paymentRows.push([sale.receipt_no, sale.created_at, payment.method, payment.amount, sale.status]);
    }
  }
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(paymentRows), 'Payments');

  XLSX.writeFile(wb, `uchpos-export-${new Date().toISOString().slice(0, 10)}.xlsx`);
}

function downloadTemplate(kind: 'serialized' | 'accessory'): void {
  if (kind === 'serialized') {
    const rows = [
      ['brand', 'model', 'storage', 'ram', 'color', 'imei_1', 'imei_2', 'serial_number', 'condition', 'battery_health_pct', 'carrier_lock_status', 'cost_price', 'selling_price', 'warranty_months', 'branch_name'],
      ['Apple', 'iPhone 15', '128GB', '6GB', 'Black', '356789012345678', '', 'F2LK9EXAMPLE', 'Brand New', 100, 'Unlocked', 450000, 520000, 12, 'Main Branch'],
    ];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), 'Serialized Units');
    XLSX.writeFile(wb, 'uchpos-serialized-import-template.xlsx');
  } else {
    const rows = [
      ['sku', 'barcode', 'name', 'category', 'compatible_models', 'cost_price', 'selling_price', 'quantity_on_hand', 'reorder_level', 'branch_name'],
      ['ACC-0001', '6291041500213', 'Bluetooth Speaker X10', 'Speakers — Bluetooth', 'Universal', 15000, 22000, 50, 10, 'Main Branch'],
      ['ACC-0002', '6942097401556', 'TWS Earbuds Pro', 'TWS Earbuds', 'iPhone, Android', 18000, 28000, 30, 8, 'Main Branch'],
      ['ACC-0003', '8806090345201', 'Soundbar SB-200', 'Speakers — Soundbar', 'Smart TVs', 95000, 125000, 12, 5, 'Main Branch'],
    ];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), 'Accessories');
    XLSX.writeFile(wb, 'uchpos-accessories-import-template.xlsx');
  }
}

/* ------------------------------ page ------------------------------ */

export function ImportExportPage() {
  const { user, settings } = useAuth();
  const { toast } = useToast();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [tabs, setTabs] = useState<ParsedTab[]>([]);
  const [activeTabName, setActiveTabName] = useState('');
  const [sourceLabel, setSourceLabel] = useState('');
  const [mapping, setMapping] = useState<Record<string, number>>({});
  const [committing, setCommitting] = useState(false);
  const [gsStatus, setGsStatus] = useState<GoogleSheetsStatus | null>(null);
  const [gsBusy, setGsBusy] = useState<'status' | 'connect' | 'export' | 'import' | null>(null);
  const [gsError, setGsError] = useState('');

  const products = useLiveQuery(() => db.products.toArray(), []);
  const units = useLiveQuery(() => db.serialized_units.toArray(), []);
  const sales = useLiveQuery(() => db.sales.toArray(), []);
  const customers = useLiveQuery(() => db.customers.toArray(), []);

  const activeTab = tabs.find((t) => t.name === activeTabName) ?? tabs[0];
  const type = activeTab ? detectType(activeTab.headers) : null;
  const fields = type === 'serialized' ? SERIALIZED_FIELDS : type === 'accessory' ? ACCESSORY_FIELDS : [];

  const canViewCosts = user!.role !== 'cashier';

  const loadTabs = (newTabs: ParsedTab[], label: string) => {
    const clean = newTabs.filter((t) => t.headers.length > 0 && t.rows.length > 0);
    if (clean.length === 0) {
      toast('error', 'No data rows found in that file');
      return;
    }
    setTabs(clean);
    const preferred = clean.find((t) => ['serialized units', 'accessories'].includes(t.name.toLowerCase()));
    const chosen = preferred ?? clean[0];
    setActiveTabName(chosen.name);
    setSourceLabel(label);
    const tabType = detectType(chosen.headers);
    const tabFields = tabType === 'serialized' ? SERIALIZED_FIELDS : ACCESSORY_FIELDS;
    setMapping(autoMap(chosen.headers, tabFields));
  };

  const onFile = async (file: File) => {
    try {
      const buffer = await file.arrayBuffer();
      const wb = XLSX.read(buffer, { type: 'array' });
      const parsed: ParsedTab[] = wb.SheetNames.map((name) => {
        const ws = wb.Sheets[name];
        const matrix = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, raw: false, defval: '' });
        if (matrix.length === 0) return { name, headers: [], rows: [] };
        const headers = matrix[0].map((h) => (h === null || h === undefined ? '' : String(h).trim()));
        const rows = matrix.slice(1).map((r) => headers.map((_, i) => (r[i] === null || r[i] === undefined ? '' : String(r[i]).trim())));
        return { name, headers, rows: rows.filter((r) => r.some((c) => c !== '')) };
      });
      loadTabs(parsed, file.name);
    } catch {
      toast('error', 'Could not read that file. Use .xlsx, .xls or .csv.');
    }
  };

  const preview = useMemo<PreviewRow[]>(() => {
    if (!activeTab || !type) return [];
    const seenImeis = new Set<string>();
    const seenSerials = new Set<string>();
    const seenSkus = new Set<string>();
    const seenBarcodes = new Set<string>();
    const branchOk = (name: string) =>
      !name || name.toLowerCase() === settings?.branch_name.toLowerCase();

    if (type === 'serialized') {
      return activeTab.rows.map((row) => {
        const rec: SerializedPreviewRow = {
          ok: true,
          brand: cell(row, mapping, 'brand'),
          model: cell(row, mapping, 'model'),
          storage: cell(row, mapping, 'storage'),
          ram: cell(row, mapping, 'ram'),
          color: cell(row, mapping, 'color'),
          imei_1: cell(row, mapping, 'imei_1'),
          imei_2: cell(row, mapping, 'imei_2'),
          serial_number: cell(row, mapping, 'serial_number'),
          condition: (CONDITIONS.includes(cell(row, mapping, 'condition') as UnitCondition)
            ? cell(row, mapping, 'condition')
            : 'Brand New') as UnitCondition,
          battery_health_pct: cell(row, mapping, 'battery_health_pct')
            ? parseNum(cell(row, mapping, 'battery_health_pct'))
            : null,
          carrier_lock_status: (cell(row, mapping, 'carrier_lock_status').toLowerCase().includes('lock')
            ? 'Locked'
            : 'Unlocked') as CarrierLock,
          cost_price: parseNum(cell(row, mapping, 'cost_price')),
          selling_price: parseNum(cell(row, mapping, 'selling_price')),
          warranty_months: parseNum(cell(row, mapping, 'warranty_months')),
        };
        const branchName = cell(row, mapping, 'branch_name');
        if (!rec.brand || !rec.model) rec.ok = false, rec.error = 'Missing brand or model';
        else if (!rec.imei_1) rec.ok = false, rec.error = 'IMEI 1 required';
        else if (!branchOk(branchName)) rec.ok = false, rec.error = `Branch mismatch: ${branchName}`;
        else {
          const imeiLower = rec.imei_1.toLowerCase();
          const serialLower = rec.serial_number.toLowerCase();
          const clash = units?.find(
            (u) =>
              u.imei_1.toLowerCase() === imeiLower ||
              (serialLower && (u.serial_number ?? '').toLowerCase() === serialLower),
          );
          if (clash) rec.ok = false, rec.error = `Duplicate on system: ${clash.imei_1 || clash.serial_number}`;
          else if (seenImeis.has(imeiLower)) rec.ok = false, rec.error = `Duplicate IMEI in file: ${rec.imei_1}`;
          else if (serialLower && seenSerials.has(serialLower)) rec.ok = false, rec.error = `Duplicate serial in file: ${rec.serial_number}`;
        }
        seenImeis.add(rec.imei_1.toLowerCase());
        if (rec.serial_number) seenSerials.add(rec.serial_number.toLowerCase());
        return rec;
      });
    }

    return activeTab.rows.map((row) => {
      const rec: AccessoryPreviewRow = {
        ok: true,
        sku: cell(row, mapping, 'sku'),
        barcode: cell(row, mapping, 'barcode'),
        name: cell(row, mapping, 'name'),
        category: cell(row, mapping, 'category') || 'Accessories',
        compatible_models: cell(row, mapping, 'compatible_models')
          .split(/[,;|]/)
          .map((m) => m.trim())
          .filter(Boolean),
        cost_price: parseNum(cell(row, mapping, 'cost_price')),
        selling_price: parseNum(cell(row, mapping, 'selling_price')),
        quantity_on_hand: parseNum(cell(row, mapping, 'quantity_on_hand')),
        reorder_level: parseNum(cell(row, mapping, 'reorder_level')),
      };
      const branchName = cell(row, mapping, 'branch_name');
      const skuLower = rec.sku.toLowerCase();
      const barcodeLower = rec.barcode.toLowerCase();
      if (!rec.sku || !rec.name) rec.ok = false, rec.error = 'Missing SKU or name';
      else if (rec.quantity_on_hand < 0) rec.ok = false, rec.error = 'Negative quantity';
      else if (!branchOk(branchName)) rec.ok = false, rec.error = `Branch mismatch: ${branchName}`;
      else if (seenSkus.has(skuLower)) rec.ok = false, rec.error = `Duplicate SKU in file: ${rec.sku}`;
      else if (barcodeLower && seenBarcodes.has(barcodeLower)) rec.ok = false, rec.error = `Duplicate barcode in file: ${rec.barcode}`;
      else {
        const barcodeClash = barcodeLower
          ? products?.find((p) => (p.barcode ?? '').toLowerCase() === barcodeLower && p.sku.toLowerCase() !== skuLower)
          : undefined;
        if (barcodeClash) rec.ok = false, rec.error = `Barcode already used by ${barcodeClash.sku}`;
      }
      seenSkus.add(skuLower);
      if (barcodeLower) seenBarcodes.add(barcodeLower);
      return rec;
    });
  }, [activeTab, type, mapping, units, products, settings]);

  const okCount = preview.filter((r) => r.ok).length;
  const errorCount = preview.length - okCount;

  interface PreviewRowView {
    row: PreviewRow;
    index: number;
  }
  const previewViews = useMemo<PreviewRowView[]>(() => preview.slice(0, 50).map((row, index) => ({ row, index })), [preview]);

  const previewColumns: Column<PreviewRowView>[] = [
    { key: 'idx', header: '#', nowrap: true, render: (v) => <span className="text-slate-500">{v.index + 1}</span> },
    ...(type === 'serialized'
      ? ([
          { key: 'brand', header: 'Brand', render: (v: PreviewRowView) => (v.row as SerializedPreviewRow).brand },
          { key: 'model', header: 'Model', render: (v: PreviewRowView) => (v.row as SerializedPreviewRow).model },
          {
            key: 'imei',
            header: 'IMEI 1',
            nowrap: true,
            render: (v: PreviewRowView) => <span className="font-mono">{(v.row as SerializedPreviewRow).imei_1}</span>,
          },
          {
            key: 'price',
            header: 'Price',
            align: 'right' as const,
            render: (v: PreviewRowView) => formatCurrency((v.row as SerializedPreviewRow).selling_price, settings ?? undefined),
          },
        ] as Column<PreviewRowView>[])
      : ([
          {
            key: 'sku',
            header: 'SKU',
            nowrap: true,
            render: (v: PreviewRowView) => <span className="font-mono">{(v.row as AccessoryPreviewRow).sku}</span>,
          },
          { key: 'name', header: 'Name', render: (v: PreviewRowView) => (v.row as AccessoryPreviewRow).name },
          { key: 'qty', header: 'Qty', align: 'right' as const, render: (v: PreviewRowView) => String((v.row as AccessoryPreviewRow).quantity_on_hand) },
          {
            key: 'price',
            header: 'Price',
            align: 'right' as const,
            render: (v: PreviewRowView) => formatCurrency((v.row as AccessoryPreviewRow).selling_price, settings ?? undefined),
          },
        ] as Column<PreviewRowView>[])),
    {
      key: 'status',
      header: 'Status',
      nowrap: true,
      render: (v) =>
        v.row.ok ? (
          <span className="badge bg-emerald-500/15 text-emerald-300">
            <CheckCircle2 className="mr-1 inline h-3 w-3" /> OK
          </span>
        ) : (
          <span className="badge bg-red-500/15 text-red-300">
            <XCircle className="mr-1 inline h-3 w-3" /> {v.row.error}
          </span>
        ),
    },
  ];

  const commit = async () => {
    if (!settings || !type || okCount === 0) return;
    setCommitting(true);
    try {
      if (type === 'serialized') {
        const rows = preview.filter((r): r is SerializedPreviewRow => r.ok);
        const inputs: NewSerializedUnit[] = rows.map((r) => ({
          brand: r.brand,
          model: r.model,
          storage: r.storage || undefined,
          ram: r.ram || undefined,
          color: r.color || undefined,
          imei_1: r.imei_1,
          imei_2: r.imei_2 || undefined,
          serial_number: r.serial_number || undefined,
          condition: r.condition,
          battery_health_pct: r.battery_health_pct,
          carrier_lock_status: r.carrier_lock_status,
          cost_price: r.cost_price,
          selling_price: r.selling_price,
          warranty_months: r.warranty_months,
        }));
        await addSerializedUnits(inputs, settings.branch_id);
        toast('success', `${rows.length} device${rows.length === 1 ? '' : 's'} imported`);
      } else {
        const rows = preview.filter((r): r is AccessoryPreviewRow => r.ok);
        let created = 0;
        let adjusted = 0;
        for (const r of rows) {
          const existing = (products ?? []).find((p) => p.sku.trim().toLowerCase() === r.sku.toLowerCase());
          if (existing) {
            const delta = r.quantity_on_hand - existing.quantity_on_hand;
            if (delta > 0) {
              await adjustStock(existing.id, delta, 'adjustment', existing.branch_id, 'Import');
              adjusted += 1;
            }
          } else {
            await createProduct(
              {
                sku: r.sku,
                barcode: r.barcode || undefined,
                name: r.name,
                category: r.category,
                compatible_models: r.compatible_models,
                cost_price: r.cost_price,
                selling_price: r.selling_price,
                quantity_on_hand: r.quantity_on_hand,
                reorder_level: r.reorder_level,
              },
              settings.branch_id,
            );
            created += 1;
          }
        }
        toast('success', `Import done: ${created} new, ${adjusted} restocked`);
      }
      setTabs([]);
      setActiveTabName('');
      setSourceLabel('');
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Import failed');
    } finally {
      setCommitting(false);
    }
  };

  /* ------------------------------ google sheets ------------------------------ */

  const refreshGsStatus = async () => {
    setGsBusy('status');
    setGsError('');
    try {
      setGsStatus(await api.googleSheetsStatus());
    } catch (error) {
      setGsError(error instanceof ApiError ? error.message : 'Could not reach the server');
    } finally {
      setGsBusy(null);
    }
  };

  const connectGoogle = async () => {
    setGsBusy('connect');
    setGsError('');
    try {
      const { auth_url } = await api.googleSheetsAuthorizeUrl();
      window.open(auth_url, '_blank', 'width=600,height=720');
      toast('info', 'Complete the sign-in in the new window, then this page refreshes automatically.');
      for (let attempt = 0; attempt < 30; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 2000));
        const st = await api.googleSheetsStatus();
        if (st.authorized) {
          setGsStatus(st);
          toast('success', 'Google Sheets connected');
          break;
        }
      }
      if (!gsStatus?.authorized) setGsStatus(await api.googleSheetsStatus());
    } catch (error) {
      setGsError(error instanceof ApiError ? error.message : 'Could not start the sign-in flow');
    } finally {
      setGsBusy(null);
    }
  };

  const exportToSheets = async () => {
    setGsBusy('export');
    setGsError('');
    try {
      const result = await api.googleSheetsExport(settings?.google_sheet_id || undefined);
      if (!settings?.google_sheet_id) {
        await updateSettings({ google_sheet_id: result.spreadsheet_id });
      }
      toast('success', `Exported ${result.tabs.join(', ')} to Google Sheets`);
      await refreshGsStatus();
    } catch (error) {
      if (error instanceof ApiError && error.message === 'not_authorized') {
        setGsStatus((s) => (s ? { ...s, authorized: false } : null));
        setGsError('Google account is no longer connected. Connect again.');
      } else {
        setGsError(error instanceof ApiError ? error.message : 'Export failed');
      }
    } finally {
      setGsBusy(null);
    }
  };

  const importFromSheets = async () => {
    setGsBusy('import');
    setGsError('');
    try {
      const result = await api.googleSheetsImport(settings?.google_sheet_id || undefined);
      loadTabs(result.tabs, `Google Sheets (${result.tabs.length} tab${result.tabs.length === 1 ? '' : 's'})`);
      toast('info', 'Fetched data from Google Sheets. Review and commit below.');
    } catch (error) {
      if (error instanceof ApiError && error.message === 'not_authorized') {
        setGsStatus((s) => (s ? { ...s, authorized: false } : null));
        setGsError('Google account is no longer connected. Connect again.');
      } else {
        setGsError(error instanceof ApiError ? error.message : 'Import failed');
      }
    } finally {
      setGsBusy(null);
    }
  };

  const offline = typeof navigator !== 'undefined' && !navigator.onLine;

  if (user!.role === 'cashier') {
    return (
      <EmptyState
        icon={ShieldAlert}
        title="Restricted area"
        description="Import/Export is available to store managers and admins only."
      />
    );
  }

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <div className="card p-4">
        <div className="flex items-center gap-3">
          <FileSpreadsheet className="h-5 w-5 text-emerald-400" />
          <div>
            <h2 className="font-semibold">Import / Export Center</h2>
            <p className="text-xs text-slate-400">
              Excel (xlsx/csv) files work fully offline. Google Sheets needs the server and an internet connection.
            </p>
          </div>
        </div>
      </div>

      {/* ---------- Excel export & templates ---------- */}
      <div className="card space-y-4 p-4">
        <h3 className="text-sm font-semibold uppercase tracking-wide text-slate-400">Excel export</h3>
        <div className="flex flex-wrap gap-3">
          <button
            className="btn-primary"
            disabled={!products || !units || !sales}
            onClick={() =>
              exportWorkbook(
                units ?? [],
                products ?? [],
                sales ?? [],
                customers?.length ?? 0,
                { store_name: settings!.store_name, branch_name: settings!.branch_name, branch_id: settings!.branch_id },
                canViewCosts,
              )
            }
          >
            <FileDown className="h-4 w-4" /> Export workbook (.xlsx)
          </button>
          <button className="btn-secondary" onClick={() => downloadTemplate('serialized')}>
            <Download className="h-4 w-4" /> Serialized template
          </button>
          <button className="btn-secondary" onClick={() => downloadTemplate('accessory')}>
            <Download className="h-4 w-4" /> Accessories template
          </button>
        </div>
        <p className="text-xs text-slate-400">
          The workbook contains Summary, Serialized Units, Accessories and Payments sheets.
          {!canViewCosts && ' Cost columns are stripped for your role.'}
        </p>
      </div>

      {/* ---------- Smart import ---------- */}
      <div className="card space-y-4 p-4">
        <h3 className="text-sm font-semibold uppercase tracking-wide text-slate-400">Smart import</h3>
        <div
          className={`flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed p-8 text-center transition-colors ${
            dragging ? 'border-emerald-400 bg-emerald-500/10' : 'border-navy-600 hover:border-navy-500'
          }`}
          onClick={() => fileInputRef.current?.click()}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            const file = e.dataTransfer.files?.[0];
            if (file) void onFile(file);
          }}
        >
          <Upload className="h-6 w-6 text-slate-400" />
          <p className="text-sm font-medium">Drop an .xlsx, .xls or .csv file here, or click to browse</p>
          <p className="text-xs text-slate-500">
            Duplicate IMEIs, missing fields and branch mismatches are flagged before anything is written.
          </p>
          <input
            ref={fileInputRef}
            type="file"
            accept=".xlsx,.xls,.csv"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void onFile(file);
              e.target.value = '';
            }}
          />
        </div>

        {activeTab && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-slate-400">{sourceLabel}</span>
              {tabs.map((t) => (
                <button
                  key={t.name}
                  className={`badge cursor-pointer ${
                    t.name === activeTab.name ? 'bg-emerald-500/20 text-emerald-300' : 'bg-navy-700 text-slate-300 hover:bg-navy-600'
                  }`}
                  onClick={() => {
                    setActiveTabName(t.name);
                    const tabType = detectType(t.headers);
                    setMapping(autoMap(t.headers, tabType === 'serialized' ? SERIALIZED_FIELDS : ACCESSORY_FIELDS));
                  }}
                >
                  {t.name} ({t.rows.length})
                </button>
              ))}
            </div>

            {type ? (
              <>
                <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                  {fields.map((field) => (
                    <div key={field.key}>
                      <label className="label">
                        {field.label}
                        {field.required ? ' *' : ''}
                      </label>
                      <select
                        className="input"
                        value={mapping[field.key] ?? -1}
                        onChange={(e) => setMapping((m) => ({ ...m, [field.key]: Number(e.target.value) }))}
                      >
                        <option value={-1}>— not mapped —</option>
                        {activeTab.headers.map((h, i) => (
                          <option key={i} value={i}>
                            {h || `Column ${i + 1}`}
                          </option>
                        ))}
                      </select>
                    </div>
                  ))}
                </div>

                <div className="rounded-lg border border-navy-700">
                  <ResponsiveTable
                    data={previewViews}
                    columns={previewColumns}
                    rowKey={(v) => String(v.index)}
                    minWidth="560px"
                    emptyState={<p className="px-3 py-8 text-center text-xs text-slate-500">No rows to preview.</p>}
                    mobileCard={(v) => {
                      const isSerialized = type === 'serialized';
                      const s = v.row as SerializedPreviewRow;
                      const a = v.row as AccessoryPreviewRow;
                      return (
                        <div className="space-y-2">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="truncate text-sm font-medium text-slate-200">
                                #{v.index + 1} {isSerialized ? `${s.brand} ${s.model}` : a.name}
                              </div>
                              <div className="truncate font-mono text-[11px] text-emerald-300">
                                {isSerialized ? s.imei_1 : a.sku}
                              </div>
                            </div>
                            {v.row.ok ? (
                              <span className="badge shrink-0 bg-emerald-500/15 text-emerald-300">
                                <CheckCircle2 className="mr-1 inline h-3 w-3" /> OK
                              </span>
                            ) : (
                              <span className="badge shrink-0 bg-red-500/15 text-red-300">{v.row.error}</span>
                            )}
                          </div>
                          <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-400">
                            <span>Price {formatCurrency(isSerialized ? s.selling_price : a.selling_price, settings ?? undefined)}</span>
                            {!isSerialized && <span>Qty {a.quantity_on_hand}</span>}
                          </div>
                        </div>
                      );
                    }}
                  />
                  {preview.length > 50 && (
                    <p className="border-t border-navy-700 p-2 text-center text-[11px] text-slate-500">
                      Showing first 50 of {preview.length} rows
                    </p>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-3">
                  <button className="btn-primary" disabled={okCount === 0 || committing} onClick={() => void commit()}>
                    <FileUp className="h-4 w-4" />
                    {committing ? 'Committing…' : `Commit ${okCount} row${okCount === 1 ? '' : 's'}`}
                  </button>
                  <span className="text-xs text-slate-400">
                    {errorCount > 0 && (
                      <span className="text-red-300">{errorCount} invalid row{errorCount === 1 ? '' : 's'} will be skipped</span>
                    )}
                    {errorCount === 0 && 'All rows valid'}
                  </span>
                  <div className="hidden flex-1 lg:block" />
                  <button className="btn-ghost" onClick={() => { setTabs([]); setActiveTabName(''); setSourceLabel(''); }}>
                    Discard
                  </button>
                </div>
              </>
            ) : (
              <p className="text-xs text-amber-300">
                Could not recognise this sheet. Headers must include brand/model/imei_1 (devices) or sku/barcode (accessories).
              </p>
            )}
          </div>
        )}
      </div>

      {/* ---------- Google Sheets ---------- */}
      <div className="card space-y-4 p-4">
        <div className="flex flex-wrap items-center gap-3">
          <h3 className="text-sm font-semibold uppercase tracking-wide text-slate-400">Google Sheets</h3>
          <div className="flex-1" />
          <button className="btn-ghost" onClick={() => void refreshGsStatus()} disabled={gsBusy !== null || offline}>
            <RefreshCw className={`h-4 w-4 ${gsBusy === 'status' ? 'animate-spin' : ''}`} /> Refresh
          </button>
        </div>

        {offline ? (
          <p className="rounded-lg border border-navy-600 bg-navy-800 p-3 text-xs text-slate-400">
            You are offline. Google Sheets needs the server and internet — local Excel import/export above still works.
          </p>
        ) : gsStatus ? (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span
                className={`badge ${gsStatus.configured && gsStatus.authorized ? 'bg-emerald-500/15 text-emerald-300' : 'bg-amber-500/15 text-amber-300'}`}
              >
                {gsStatus.configured && gsStatus.authorized ? 'Connected' : gsStatus.configured ? 'Not connected' : 'Not configured'}
              </span>
              {gsStatus.linked_sheet_id ? (
                <span className="inline-flex items-center gap-1 text-slate-400">
                  <Link2 className="h-3 w-3" /> Sheet {gsStatus.linked_sheet_id}
                </span>
              ) : (
                <span className="text-slate-500">No sheet linked yet — the first export creates one.</span>
              )}
              <span className="text-slate-400">{gsStatus.message}</span>
            </div>
            {!gsStatus.configured && (
              <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-300">
                The server has no GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET configured. Add them to backend/.env
                (plus GOOGLE_REDIRECT_URI) and restart the backend to enable Google Sheets. Everything else on this
                page keeps working.
              </p>
            )}
            {gsStatus.configured && !gsStatus.authorized && (
              <button className="btn-primary" disabled={gsBusy !== null} onClick={() => void connectGoogle()}>
                <Link2 className="h-4 w-4" />
                {gsBusy === 'connect' ? 'Waiting for sign-in…' : 'Connect Google account'}
              </button>
            )}
            {gsStatus.configured && gsStatus.authorized && (
              <div className="flex flex-wrap gap-3">
                <button className="btn-primary" disabled={gsBusy !== null} onClick={() => void exportToSheets()}>
                  <FileDown className="h-4 w-4" /> {gsBusy === 'export' ? 'Exporting…' : 'Export to Google Sheets'}
                </button>
                <button className="btn-secondary" disabled={gsBusy !== null} onClick={() => void importFromSheets()}>
                  <FileUp className="h-4 w-4" /> {gsBusy === 'import' ? 'Importing…' : 'Import from Google Sheets'}
                </button>
              </div>
            )}
            {gsError && <p className="text-xs text-red-300">{gsError}</p>}
          </div>
        ) : (
          <div className="flex items-center gap-3">
            <button className="btn-secondary" onClick={() => void refreshGsStatus()} disabled={gsBusy !== null}>
              <RefreshCw className={`h-4 w-4 ${gsBusy === 'status' ? 'animate-spin' : ''}`} /> Check status
            </button>
            {gsError && <p className="text-xs text-red-300">{gsError}</p>}
          </div>
        )}
      </div>
    </div>
  );
}
