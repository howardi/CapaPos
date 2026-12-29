import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import * as XLSX from 'xlsx';
import {
  Download,
  FileDown,
  FileSpreadsheet,
  FileUp,
  Link2,
  RefreshCw,
  ShieldAlert,
  Upload,
} from 'lucide-react';
import { db, updateSettings } from '../db/dexie';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { api, ApiError } from '../services/api';
import { DataImportModal } from '../components/DataImportModal';
import { EmptyState } from '../components/EmptyState';
import { IMPORT_KINDS, downloadTemplate, type ImportKind, type ParsedTab } from '../lib/dataImport';
import {
  catalogBrandOptions,
  catalogCategoryOptions,
  catalogCounts,
  exportCatalog,
  type CatalogFormat,
  type CatalogScope,
} from '../lib/dataExport';
import type { Product, Sale, SerializedUnit } from '../lib/types';

/* ------------------------------ xlsx export ------------------------------ */

interface GoogleSheetsStatus {
  configured: boolean;
  authorized: boolean;
  linked_sheet_id: string;
  message: string;
}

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
    'sku', 'barcode', 'name', 'category', 'compatible_models', 'cost_price', 'wholesale_price',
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

/* ------------------------------ page ------------------------------ */

export function ImportExportPage() {
  const { user, settings } = useAuth();
  const { toast } = useToast();
  const [importOpen, setImportOpen] = useState(false);
  const [importKind, setImportKind] = useState<ImportKind>('accessory');
  const [importSeed, setImportSeed] = useState<{ tabs: ParsedTab[]; label: string } | null>(null);
  const [gsStatus, setGsStatus] = useState<GoogleSheetsStatus | null>(null);
  const [gsBusy, setGsBusy] = useState<'status' | 'connect' | 'export' | 'import' | null>(null);
  const [gsError, setGsError] = useState('');
  const [scope, setScope] = useState<CatalogScope>('all');
  const [category, setCategory] = useState('');
  const [brand, setBrand] = useState('');
  const [catalogFormat, setCatalogFormat] = useState<CatalogFormat>('xlsx');

  const products = useLiveQuery(() => db.products.toArray(), []);
  const units = useLiveQuery(() => db.serialized_units.toArray(), []);
  const sales = useLiveQuery(() => db.sales.toArray(), []);
  const customers = useLiveQuery(() => db.customers.toArray(), []);

  const canViewCosts = user!.role !== 'cashier';

  const openImport = (kind: ImportKind) => {
    setImportKind(kind);
    setImportSeed(null);
    setImportOpen(true);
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
      setImportSeed({
        tabs: result.tabs,
        label: `Google Sheets (${result.tabs.length} tab${result.tabs.length === 1 ? '' : 's'})`,
      });
      setImportOpen(true);
      toast('info', 'Fetched the linked sheet. Review the mapping, then commit in the wizard.');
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

  const catalogSource = {
    products: products ?? [],
    units: units ?? [],
    storeName: settings?.store_name ?? '',
    branchName: settings?.branch_name ?? '',
    includeCosts: canViewCosts,
  };
  const catalogFilters = {
    scope,
    category: scope === 'devices' ? '' : category,
    brand: scope === 'accessories' ? '' : brand,
  };
  const catalog = catalogCounts(catalogSource, catalogFilters);

  const runCatalogExport = () => {
    try {
      const written = exportCatalog(catalogSource, catalogFilters, catalogFormat);
      toast(
        'success',
        `Exported ${written.devices} device${written.devices === 1 ? '' : 's'} and ${written.accessories} item${
          written.accessories === 1 ? '' : 's'
        } as .${catalogFormat}`,
      );
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Export failed');
    }
  };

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

      {/* ---------- Import wizard ---------- */}
      <div className="card space-y-4 p-4">
        <h3 className="text-sm font-semibold uppercase tracking-wide text-slate-400">Import data</h3>
        <p className="text-xs text-slate-400">
          Drop a spreadsheet or paste a shared Google Sheet link, map the columns, then choose whether repeat rows
          are skipped or updated. Column names, order and the row the headers sit on are all read from the file —
          a dealer sheet goes in as it is. Rows save on this device straight away and queue for the cloud.
        </p>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {IMPORT_KINDS.map((kind) => (
            <button
              key={kind.value}
              className="rounded-lg border border-navy-600 bg-navy-800 p-3 text-left transition-colors hover:border-emerald-400/50"
              onClick={() => openImport(kind.value)}
            >
              <FileUp className="mb-1.5 h-4 w-4 text-emerald-400" />
              <span className="block text-sm font-medium text-slate-200">{kind.label}</span>
              <span className="mt-0.5 block text-[11px] text-slate-500">{kind.blurb}</span>
            </button>
          ))}
        </div>
        <div
          className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-navy-600 p-6 text-center transition-colors hover:border-navy-500"
          onClick={() => openImport('inventory')}
        >
          <Upload className="h-6 w-6 text-slate-400" />
          <p className="text-sm font-medium">Open the import wizard</p>
          <p className="text-xs text-slate-500">
            Duplicate IMEIs, bad numbers and branch mismatches are flagged before anything is written.
          </p>
        </div>
      </div>

      {/* ---------- Excel export & templates ---------- */}
      <div className="card space-y-4 p-4">
        <h3 className="text-sm font-semibold uppercase tracking-wide text-slate-400">Export stock by category</h3>
        <p className="text-xs text-slate-400">
          Take the whole catalog or one slice of it. The column names match the import templates, so the file reads
          straight back in.
        </p>

        <div className="grid gap-3 lg:grid-cols-3">
          <div>
            <label className="label">What to export</label>
            <div className="flex flex-wrap gap-2">
              {(
                [
                  { value: 'all', label: 'All items' },
                  { value: 'devices', label: 'Devices' },
                  { value: 'accessories', label: 'Accessories' },
                ] as { value: CatalogScope; label: string }[]
              ).map((option) => (
                <button
                  key={option.value}
                  className={`badge cursor-pointer ${
                    scope === option.value ? 'bg-emerald-500/20 text-emerald-300' : 'bg-navy-700 text-slate-300 hover:bg-navy-600'
                  }`}
                  onClick={() => setScope(option.value)}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>
          <div>
            <label className="label">{scope === 'devices' ? 'Brand' : 'Category'}</label>
            <select
              className="input"
              value={scope === 'devices' ? brand : category}
              onChange={(e) => (scope === 'devices' ? setBrand(e.target.value) : setCategory(e.target.value))}
            >
              <option value="">{scope === 'devices' ? 'All brands' : 'All categories'}</option>
              {(scope === 'devices' ? catalogBrandOptions(units ?? []) : catalogCategoryOptions(products ?? [])).map(
                (option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ),
              )}
            </select>
            {scope === 'all' && (
              <p className="mt-1 text-[11px] text-slate-500">
                The category filter narrows the accessories sheet; devices export in full.
              </p>
            )}
          </div>
          <div>
            <label className="label">Format</label>
            <div className="flex items-center gap-2">
              {(['xlsx', 'csv'] as CatalogFormat[]).map((option) => (
                <button
                  key={option}
                  className={`badge cursor-pointer ${
                    catalogFormat === option ? 'bg-emerald-500/20 text-emerald-300' : 'bg-navy-700 text-slate-300 hover:bg-navy-600'
                  }`}
                  onClick={() => setCatalogFormat(option)}
                >
                  .{option}
                </button>
              ))}
            </div>
            {catalogFormat === 'csv' && scope === 'all' && (
              <p className="mt-1 text-[11px] text-amber-300">
                A CSV holds one table — pick Devices or Accessories, or the accessories sheet is written.
              </p>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            className="btn-primary"
            onClick={runCatalogExport}
            disabled={catalog.devices + catalog.accessories === 0}
          >
            <FileDown className="h-4 w-4" /> Export {catalog.devices + catalog.accessories} row
            {catalog.devices + catalog.accessories === 1 ? '' : 's'} (.
            {catalogFormat})
          </button>
          <span className="text-xs text-slate-400">
            {catalog.devices} device{catalog.devices === 1 ? '' : 's'} · {catalog.accessories} accessor
            {catalog.accessories === 1 ? 'y' : 'ies'}
          </span>
          <button
            className="btn-ghost !py-1.5 text-xs"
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
            <Download className="h-3.5 w-3.5" /> Whole-workbook backup (adds Summary &amp; Payments)
          </button>
        </div>

        <div className="space-y-2">
          <label className="label">Blank import templates</label>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {IMPORT_KINDS.map((kind) => (
              <div key={kind.value} className="rounded-lg border border-navy-700 bg-navy-800/60 p-3">
                <div className="text-xs font-medium text-slate-200">{kind.label}</div>
                <div className="mt-2 flex gap-2">
                  <button className="btn-secondary !py-1 text-[11px]" onClick={() => downloadTemplate(kind.value, 'xlsx')}>
                    <Download className="h-3.5 w-3.5" /> .xlsx
                  </button>
                  <button className="btn-ghost !py-1 text-[11px]" onClick={() => downloadTemplate(kind.value, 'csv')}>
                    <Download className="h-3.5 w-3.5" /> .csv
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
        <p className="text-xs text-slate-400">
          The Universal Inventory template carries four sample rows — two devices keyed by IMEI and serial, two
          counted accessories — and one sheet of that shape imports into both tables at once. Headers are the machine
          field keys (imei_1, cost_price, quantity_on_hand) so a template needs no re-mapping, and a dealer's own
          wording is matched by synonym anyway; columns the app has no field for are ignored, not an error.
          {!canViewCosts && ' Cost columns are stripped for your role.'}
        </p>
      </div>

      {/* ---------- Linked Google Sheets ---------- */}
      <div className="card space-y-4 p-4">
        <div className="flex flex-wrap items-center gap-3">
          <h3 className="text-sm font-semibold uppercase tracking-wide text-slate-400">Linked Google Sheets</h3>
          <div className="flex-1" />
          <button className="btn-ghost" onClick={() => void refreshGsStatus()} disabled={gsBusy !== null || offline}>
            <RefreshCw className={`h-4 w-4 ${gsBusy === 'status' ? 'animate-spin' : ''}`} /> Refresh
          </button>
        </div>

        {offline ? (
          <p className="rounded-lg border border-navy-600 bg-navy-800 p-3 text-xs text-slate-400">
            You are offline. The linked sheet needs the server and internet — local Excel import/export still works,
            and so does pasting a share link once you reconnect.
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
                (plus GOOGLE_REDIRECT_URI) and restart the backend to enable the linked sheet. Pasting a share link in
                the import wizard needs none of that.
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

      <DataImportModal
        open={importOpen}
        seed={importSeed}
        defaultKind={importKind}
        onClose={() => {
          setImportOpen(false);
          setImportSeed(null);
        }}
      />
    </div>
  );
}
