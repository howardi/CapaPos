import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import * as XLSX from 'xlsx';
import {
  AlertTriangle,
  Battery,
  Boxes,
  CheckCircle2,
  ClipboardCopy,
  Download,
  Edit3,
  FileSpreadsheet,
  FileUp,
  PackagePlus,
  Pencil,
  Plus,
  Printer,
  ScanBarcode,
  Smartphone,
  Trash2,
  Wrench,
} from 'lucide-react';
import type { NewProduct, NewSerializedUnit } from '../db/dexie';
import {
  adjustStock,
  addSerializedUnits,
  createProduct,
  db,
  deleteSerializedUnit,
  updateProduct,
  updateSerializedUnit,
  updateSettings,
} from '../db/dexie';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { EmptyState } from '../components/EmptyState';
import { DataImportModal } from '../components/DataImportModal';
import { Modal } from '../components/Modal';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { ItemImage, ItemImagePicker } from '../components/ItemImage';
import { LabelModal, type LabelData } from '../components/LabelModal';
import { ResponsiveTable, type Column } from '../components/ResponsiveTable';
import { CORE_PRODUCT_CATEGORIES, PRODUCT_CATEGORY_SUGGESTIONS } from '../lib/categories';
import { unitModelKey, useLowStockAlerts, type LowStockAlert } from '../lib/lowStock';
import type { CarrierLock, Product, SerializedUnit, UnitCondition } from '../lib/types';
import { formatDateTime } from '../lib/utils';
import { formatCurrency } from '../utils/currency';
import { joinBrandModel } from '../lib/deviceName';

const CONDITION_OPTIONS: UnitCondition[] = ['Brand New', 'Open Box', 'Used', 'Refurbished', 'Damaged'];
const STATUS_OPTIONS = ['in_stock', 'sold', 'reserved', 'returned', 'damaged', 'trade_in_pending_check'] as const;

function statusBadge(status: string) {
  const map: Record<string, string> = {
    in_stock: 'bg-emerald-500/15 text-emerald-300',
    sold: 'bg-sky-500/15 text-sky-300',
    reserved: 'bg-violet-500/15 text-violet-300',
    returned: 'bg-amber-500/15 text-amber-300',
    damaged: 'bg-red-500/15 text-red-300',
    trade_in_pending_check: 'bg-fuchsia-500/15 text-fuchsia-300',
  };
  return <span className={`badge ${map[status] ?? 'bg-navy-700 text-slate-300'}`}>{status.replace('_', ' ')}</span>;
}

interface LabelSelection {
  picked: Set<string>;
  toggle: (id: string) => void;
  toggleAll: (ids: string[]) => void;
  clear: () => void;
}

/** Row ticking shared by both inventory tabs so bulk label printing needs no per-tab plumbing. */
function useLabelSelection(): LabelSelection {
  const [picked, setPicked] = useState<Set<string>>(() => new Set());

  function toggle(id: string) {
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleAll(ids: string[]) {
    setPicked((prev) => (ids.every((id) => prev.has(id)) ? new Set() : new Set(ids)));
  }

  return { picked, toggle, toggleAll, clear: () => setPicked(new Set()) };
}

function pickColumn<T extends { id: string }>(selection: LabelSelection, rows: T[]): Column<T> {
  return {
    key: 'pick',
    header: (
      <input
        type="checkbox"
        aria-label="Select all rows for labels"
        checked={rows.length > 0 && rows.every((row) => selection.picked.has(row.id))}
        onChange={() => selection.toggleAll(rows.map((row) => row.id))}
      />
    ),
    align: 'center',
    nowrap: true,
    render: (row) => (
      <input
        type="checkbox"
        aria-label="Select row for label"
        checked={selection.picked.has(row.id)}
        onChange={() => selection.toggle(row.id)}
      />
    ),
  };
}

function BulkLabelButton({ count, onPrint }: { count: number; onPrint: () => void }) {
  if (count === 0) return null;
  return (
    <button className="btn-secondary !py-1.5 text-xs" onClick={onPrint}>
      <Printer className="h-4 w-4" /> Print Selected Labels ({count})
    </button>
  );
}

function unitLabel(unit: SerializedUnit): LabelData {
  return {
    title: joinBrandModel(unit.brand, unit.model),
    subtitle: [unit.storage, unit.color].filter(Boolean).join(' • ') || unit.condition,
    barcode: unit.imei_1 || unit.serial_number || unit.id,
    price: unit.selling_price,
  };
}

function accessoryLabel(product: Product): LabelData {
  return {
    title: product.name,
    subtitle: product.category,
    barcode: product.barcode || product.sku,
    price: product.selling_price,
  };
}

export function InventoryPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const urlTab = searchParams.get('tab');
  const tab: 'serialized' | 'accessories' | 'lowstock' =
    urlTab === 'lowstock' ? 'lowstock' : urlTab === 'accessories' ? 'accessories' : 'serialized';
  const alerts = useLowStockAlerts();

  function setTab(next: 'serialized' | 'accessories' | 'lowstock') {
    const params = new URLSearchParams(searchParams);
    if (next === 'serialized') params.delete('tab');
    else params.set('tab', next);
    setSearchParams(params, { replace: true });
  }

  const tabButton = (id: typeof tab, label: string, Icon: typeof Smartphone, short?: string) => (
    <button
      onClick={() => setTab(id)}
      className={`flex min-w-0 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-2 py-2 text-xs font-medium transition-colors sm:gap-2 sm:px-3 sm:text-sm ${
        tab === id ? 'bg-navy-700 text-emerald-300' : 'text-slate-400 hover:text-slate-200'
      }`}
    >
      <Icon className="h-4 w-4 shrink-0" />
      {short ? (
        <>
          <span className="sm:hidden">{short}</span>
          <span className="hidden sm:inline">{label}</span>
        </>
      ) : (
        label
      )}
    </button>
  );

  return (
    <div className="space-y-4">
      <div className="no-scrollbar flex flex-nowrap gap-1 overflow-x-auto rounded-lg bg-navy-800 p-1 sm:w-[46rem]">
        {tabButton('serialized', 'Serialized Devices', Smartphone, 'Devices')}
        {tabButton('accessories', 'Accessories', Boxes)}
        <button
          onClick={() => setTab('lowstock')}
          className={`flex min-w-0 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-2 py-2 text-xs font-medium transition-colors sm:gap-2 sm:px-3 sm:text-sm ${
            tab === 'lowstock' ? 'bg-navy-700 text-emerald-300' : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span className="sm:hidden">Low Stock</span>
          <span className="hidden sm:inline">Low Stock & Restock</span>
          {alerts.length > 0 && (
            <span className={`badge ${alerts.some((a) => a.status === 'out') ? 'bg-red-500/15 text-red-300' : 'bg-amber-500/15 text-amber-300'}`}>
              {alerts.length}
            </span>
          )}
        </button>
      </div>
      {tab === 'serialized' ? <SerializedTab /> : tab === 'accessories' ? <AccessoriesTab /> : <LowStockTab />}
    </div>
  );
}

/* ================================ Low stock & restock ================================ */

function LowStockTab() {
  const { toast } = useToast();
  const { user } = useAuth();
  const alerts = useLowStockAlerts();
  const [searchParams, setSearchParams] = useSearchParams();
  const [branch, setBranch] = useState('');
  const [restocking, setRestocking] = useState<LowStockAlert | null>(null);
  const [intake, setIntake] = useState<LowStockAlert | null>(null);
  const [thresholdEdit, setThresholdEdit] = useState<LowStockAlert | null>(null);
  const isManager = user?.role !== 'cashier';

  function poHref(alert: LowStockAlert) {
    const poLine = {
      name: alert.name,
      sku_or_model: alert.kind === 'accessory' ? alert.detail : alert.name,
      is_serialized: alert.kind === 'model',
      ordered_qty: alert.suggested_qty,
    };
    return `#/suppliers?po_line=${encodeURIComponent(JSON.stringify(poLine))}`;
  }

  const stockParam = searchParams.get('stock');
  const kindParam = searchParams.get('kind');

  const branches = useMemo(() => {
    const set = new Set<string>();
    for (const alert of alerts) set.add(alert.branch_id);
    return Array.from(set).sort();
  }, [alerts]);

  const filtered = useMemo(
    () =>
      alerts.filter((alert) => {
        if (stockParam === 'out' && alert.status !== 'out') return false;
        if (stockParam === 'low' && alert.status !== 'low') return false;
        if (kindParam === 'accessory' && alert.kind !== 'accessory') return false;
        if (kindParam === 'model' && alert.kind !== 'model') return false;
        if (branch && alert.branch_id !== branch) return false;
        return true;
      }),
    [alerts, stockParam, kindParam, branch],
  );

  function setFilter(key: 'stock' | 'kind', value: string) {
    const params = new URLSearchParams(searchParams);
    if (value) params.set(key, value);
    else params.delete(key);
    setSearchParams(params, { replace: true });
  }

  const exportRows = (): Record<string, string | number>[] =>
    filtered.map((alert) => ({
      Type: alert.kind === 'accessory' ? 'Accessory' : 'Serialized model',
      Item: alert.name,
      SKU: alert.kind === 'accessory' ? alert.detail : '',
      Branch: alert.branch_id,
      Status: alert.status === 'out' ? 'Out of stock' : 'Low stock',
      'On hand': alert.qty_on_hand,
      'Reorder at': alert.threshold,
      'Suggested order': alert.suggested_qty,
    }));

  function exportXlsx() {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(exportRows()), 'Reorder');
    XLSX.writeFile(wb, `reorder-list-${new Date().toISOString().slice(0, 10)}.xlsx`);
    toast('success', 'Reorder list exported as .xlsx');
  }

  function exportCsv() {
    const rows = exportRows();
    const headers = Object.keys(rows[0] ?? {});
    const lines = [
      headers.join(','),
      ...rows.map((row) =>
        headers.map((h) => `"${String(row[h] ?? '').replaceAll('"', '""')}"`).join(','),
      ),
    ];
    const blob = new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `reorder-list-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    toast('success', 'Reorder list exported as .csv');
  }

  function copyWhatsApp() {
    const text = [
      '*UchPOS Reorder List*',
      ...filtered.map(
        (alert) =>
          `• ${alert.kind === 'accessory' ? '' : 'Model: '}${alert.name} (${alert.branch_id}) — ${
            alert.qty_on_hand
          } left, order ${alert.suggested_qty}`,
      ),
    ].join('\n');
    void navigator.clipboard
      .writeText(text)
      .then(
        () => toast('success', 'Reorder list copied — paste into WhatsApp'),
        () => toast('error', 'Clipboard unavailable'),
      );
  }

  const stockPill = (value: string, label: string) => (
    <button
      onClick={() => setFilter('stock', stockParam === value ? '' : value)}
      className={`rounded-full px-3 py-1.5 text-xs font-medium transition-colors ${
        stockParam === value
          ? value === 'out'
            ? 'border border-red-500/40 bg-red-500/15 text-red-300'
            : 'border border-amber-500/40 bg-amber-500/15 text-amber-300'
          : 'border border-navy-600 bg-navy-800 text-slate-400 hover:border-navy-500 hover:text-slate-200'
      }`}
    >
      {label}
    </button>
  );

  return (
    <div className="card">
      <div className="flex flex-col gap-3 border-b border-navy-700 p-3 lg:flex-row lg:flex-wrap lg:items-center">
        <div className="flex gap-1 self-start rounded-lg bg-navy-800 p-1 lg:self-auto">
          {stockPill('out', 'Out of stock')}
          {stockPill('low', 'Low stock')}
        </div>
        <select
          className="input w-full lg:w-44"
          value={kindParam ?? 'all'}
          onChange={(e) => setFilter('kind', e.target.value === 'all' ? '' : e.target.value)}
        >
          <option value="all">All types</option>
          <option value="accessory">Accessories</option>
          <option value="model">Serialized models</option>
        </select>
        <select className="input w-full lg:w-40" value={branch} onChange={(e) => setBranch(e.target.value)}>
          <option value="">All branches</option>
          {branches.map((b) => (
            <option key={b} value={b}>
              {b}
            </option>
          ))}
        </select>
        <div className="hidden flex-1 lg:block" />
        <div className="flex flex-wrap gap-2">
          <button className="btn-secondary !py-1.5 text-xs" onClick={copyWhatsApp} disabled={filtered.length === 0}>
            <ClipboardCopy className="h-3.5 w-3.5" /> WhatsApp
          </button>
          <button className="btn-secondary !py-1.5 text-xs" onClick={exportCsv} disabled={filtered.length === 0}>
            <Download className="h-3.5 w-3.5" /> .csv
          </button>
          <button className="btn-primary !py-1.5 text-xs" onClick={exportXlsx} disabled={filtered.length === 0}>
            <FileSpreadsheet className="h-3.5 w-3.5" /> .xlsx
          </button>
        </div>
      </div>

      {filtered.length === 0 ? (
        <EmptyState
          icon={CheckCircle2}
          title={alerts.length === 0 ? 'All stocked up' : 'No alerts match the filters'}
          description={
            alerts.length === 0
              ? 'No accessories are below reorder level and every serialized model meets its minimum stock threshold.'
              : 'Adjust the stock, type or branch filters to see other alerts.'
          }
        />
      ) : (
        <ResponsiveTable
          data={filtered}
          rowKey={(alert) => alert.key}
          minWidth="860px"
          columns={[
            {
              key: 'item',
              header: 'Item',
              render: (alert) => (
                <div>
                  <div className="font-medium text-slate-200">{alert.name}</div>
                  {alert.kind === 'accessory' && <div className="font-mono text-[10px] text-slate-500">{alert.detail}</div>}
                </div>
              ),
            },
            { key: 'type', header: 'Type', nowrap: true, render: (alert) => (alert.kind === 'accessory' ? 'Accessory' : 'Serialized') },
            { key: 'branch', header: 'Branch', nowrap: true, render: (alert) => alert.branch_id },
            {
              key: 'status',
              header: 'Status',
              nowrap: true,
              render: (alert) => (
                <span
                  className={`badge ${alert.status === 'out' ? 'bg-red-500/15 text-red-300' : 'bg-amber-500/15 text-amber-300'}`}
                >
                  {alert.status === 'out' ? 'Out of stock' : 'Low stock'}
                </span>
              ),
            },
            {
              key: 'onhand',
              header: 'On hand',
              align: 'right',
              nowrap: true,
              render: (alert) => <span className="font-semibold text-slate-200">{alert.qty_on_hand}</span>,
            },
            { key: 'threshold', header: 'Threshold', align: 'right', nowrap: true, render: (alert) => <span className="text-slate-500">{alert.threshold}</span> },
            {
              key: 'suggested',
              header: 'Suggested order',
              align: 'right',
              nowrap: true,
              render: (alert) => <span className="font-semibold text-emerald-300">{alert.suggested_qty}</span>,
            },
            {
              key: 'actions',
              header: '',
              align: 'right',
              nowrap: true,
              render: (alert) => (
                <div className="flex justify-end gap-1">
                  {isManager && (
                    <a
                      className="btn-secondary !px-2 !py-1 text-xs"
                      href={poHref(alert)}
                      title="Create a purchase order with the suggested reorder quantity"
                    >
                      <PackagePlus className="h-3.5 w-3.5" /> Create PO
                    </a>
                  )}
                  {alert.kind === 'accessory' && (
                    <button className="btn-primary !px-2 !py-1 text-xs" onClick={() => setRestocking(alert)}>
                      <Plus className="h-3.5 w-3.5" /> Restock
                    </button>
                  )}
                  {alert.kind === 'model' && (
                    <>
                      <button
                        className="btn-secondary !px-2 !py-1 text-xs"
                        title="Set the minimum stock threshold for this model"
                        onClick={() => setThresholdEdit(alert)}
                      >
                        Threshold
                      </button>
                      <button className="btn-primary !px-2 !py-1 text-xs" onClick={() => setIntake(alert)}>
                        <ScanBarcode className="h-3.5 w-3.5" /> IMEI intake
                      </button>
                    </>
                  )}
                </div>
              ),
            },
          ]}
          mobileCard={(alert) => (
            <div>
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="truncate text-sm font-semibold text-slate-100">{alert.name}</div>
                  {alert.kind === 'accessory' && (
                    <div className="truncate font-mono text-[10px] text-slate-500">{alert.detail}</div>
                  )}
                </div>
                <span
                  className={`badge shrink-0 ${alert.status === 'out' ? 'bg-red-500/15 text-red-300' : 'bg-amber-500/15 text-amber-300'}`}
                >
                  {alert.status === 'out' ? 'Out of stock' : 'Low stock'}
                </span>
              </div>
              <div className="mt-2 grid grid-cols-2 gap-x-2 gap-y-1 text-xs">
                <span className="text-slate-500">Type</span>
                <span className="text-slate-500">Branch</span>
                <span className="font-medium text-slate-300">{alert.kind === 'accessory' ? 'Accessory' : 'Serialized'}</span>
                <span className="font-medium text-slate-300">{alert.branch_id}</span>
                <span className="text-slate-500">On hand</span>
                <span className="text-slate-500">Threshold</span>
                <span className="font-semibold text-slate-200">{alert.qty_on_hand}</span>
                <span className="text-slate-400">{alert.threshold}</span>
                <span className="text-slate-500">Suggested order</span>
                <span className="font-semibold text-emerald-300">{alert.suggested_qty}</span>
              </div>
              <div className="mt-3 flex flex-wrap gap-2 border-t border-navy-700 pt-2">
                {isManager && (
                  <a
                    className="btn-secondary !px-2.5 !py-1.5 text-xs"
                    href={poHref(alert)}
                    title="Create a purchase order with the suggested reorder quantity"
                  >
                    <PackagePlus className="h-3.5 w-3.5" /> Create PO
                  </a>
                )}
                {alert.kind === 'accessory' && (
                  <button className="btn-primary !px-2.5 !py-1.5 text-xs" onClick={() => setRestocking(alert)}>
                    <Plus className="h-3.5 w-3.5" /> Restock
                  </button>
                )}
                {alert.kind === 'model' && (
                  <>
                    <button className="btn-secondary !px-2.5 !py-1.5 text-xs" onClick={() => setThresholdEdit(alert)}>
                      Threshold
                    </button>
                    <button className="btn-primary !px-2.5 !py-1.5 text-xs" onClick={() => setIntake(alert)}>
                      <ScanBarcode className="h-3.5 w-3.5" /> IMEI intake
                    </button>
                  </>
                )}
              </div>
            </div>
          )}
        />
      )}

      {restocking && <RestockAccessoryModal alert={restocking} onClose={() => setRestocking(null)} />}
      {intake && <ModelIntakeModal alert={intake} onClose={() => setIntake(null)} />}
      {thresholdEdit && <ThresholdModal alert={thresholdEdit} onClose={() => setThresholdEdit(null)} />}
    </div>
  );
}

function RestockAccessoryModal({ alert, onClose }: { alert: LowStockAlert; onClose: () => void }) {
  const { settings } = useAuth();
  const { toast } = useToast();
  const [qty, setQty] = useState(String(alert.suggested_qty || 1));
  const [busy, setBusy] = useState(false);
  const product = useLiveQuery(() => db.products.get(alert.product_id!), [alert.product_id]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const change = Number(qty);
    if (!Number.isFinite(change) || change <= 0 || !product) return;
    setBusy(true);
    try {
      await adjustStock(product.id, change, 'restock', settings.branch_id);
      toast('success', `+${change} ${product.name}`);
      onClose();
    } catch (err) {
      toast('error', err instanceof Error ? err.message : 'Restock failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={`Restock — ${alert.name}`}
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form="restock-form" className="btn-primary" disabled={busy}>
            {busy ? 'Restocking…' : 'Restock'}
          </button>
        </div>
      }
    >
      <form id="restock-form" onSubmit={submit} className="space-y-3">
        <div>
          <label className="label">Quantity to add</label>
          <input type="number" min={1} className="input" value={qty} onChange={(e) => setQty(e.target.value)} autoFocus />
        </div>
        <p className="text-xs text-slate-500">
          Current on hand: <span className="font-semibold text-slate-300">{alert.qty_on_hand}</span> · Suggested order:{' '}
          <span className="font-semibold text-emerald-300">{alert.suggested_qty}</span>
        </p>
      </form>
    </Modal>
  );
}

function ModelIntakeModal({ alert, onClose }: { alert: LowStockAlert; onClose: () => void }) {
  const { settings } = useAuth();
  const { toast } = useToast();
  const [lines, setLines] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const template = useLiveQuery(async () => {
    if (alert.kind !== 'model' || !alert.model_key) return undefined;
    const units = await db.serialized_units.toArray();
    return units.find((u) => unitModelKey(u) === alert.model_key);
  }, [alert]);

  const parsed = parseUnitLines(lines);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError('');
    if (!template) return setError('Could not resolve model details for intake — add one unit manually first');
    if (parsed.length === 0) return setError('Enter at least one IMEI or serial number line');
    setBusy(true);
    try {
      const inputs: NewSerializedUnit[] = parsed.map((line) => ({
        imei_1: line.imei_1,
        imei_2: line.imei_2,
        serial_number: line.serial_number,
        brand: template.brand,
        model: template.model,
        storage: template.storage,
        ram: template.ram,
        color: template.color,
        condition: template.condition,
        battery_health_pct: null,
        carrier_lock_status: template.carrier_lock_status,
        cost_price: template.cost_price,
        selling_price: template.selling_price,
        warranty_months: template.warranty_months ?? 12,
      }));
      const created = await addSerializedUnits(inputs, settings.branch_id);
      toast('success', `${created.length} unit${created.length === 1 ? '' : 's'} added to ${alert.name}`);
      setLines('');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Intake failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={`IMEI intake — ${alert.name}`}
      wide
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form="model-intake-form" className="btn-primary" disabled={busy}>
            <ScanBarcode className="h-4 w-4" /> {busy ? 'Adding…' : `Add ${parsed.length || ''} Unit${parsed.length === 1 ? '' : 's'}`}
          </button>
        </div>
      }
    >
      <form id="model-intake-form" onSubmit={submit} className="space-y-3">
        <div>
          <label className="label">IMEI / serial numbers — one per line *</label>
          <textarea
            className="input min-h-28 font-mono text-xs"
            placeholder={'356789012345678\n356789012345679'}
            value={lines}
            onChange={(e) => setLines(e.target.value)}
          />
          <p className="mt-1 text-[11px] text-slate-500">{parsed.length} line{parsed.length === 1 ? '' : 's'} detected</p>
        </div>
        {template && (
          <p className="text-xs text-slate-500">
            New units inherit <span className="font-semibold text-slate-300">{template.condition.toLowerCase()}</span> condition,{' '}
            {formatCurrency(template.cost_price, settings)} cost / {formatCurrency(template.selling_price, settings)} price.
          </p>
        )}
        {error && <p className="text-xs text-red-300">{error}</p>}
      </form>
    </Modal>
  );
}

function ThresholdModal({ alert, onClose }: { alert: LowStockAlert; onClose: () => void }) {
  const { settings, refreshSettings } = useAuth();
  const { toast } = useToast();
  const [value, setValue] = useState(String(alert.threshold));
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0 || !alert.model_key) return;
    setBusy(true);
    try {
      await updateSettings({ model_stock_thresholds: { ...(settings.model_stock_thresholds ?? {}), [alert.model_key]: n } });
      refreshSettings();
      toast('success', `Minimum stock for ${alert.name} set to ${n}`);
      onClose();
    } catch (err) {
      toast('error', err instanceof Error ? err.message : 'Could not save threshold');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={`Stock threshold — ${alert.name}`}
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form="threshold-form" className="btn-primary" disabled={busy}>
            Save threshold
          </button>
        </div>
      }
    >
      <form id="threshold-form" onSubmit={submit} className="space-y-3">
        <div>
          <label className="label">Minimum units to keep in stock</label>
          <input type="number" min={0} className="input" value={value} onChange={(e) => setValue(e.target.value)} autoFocus />
        </div>
        <p className="text-xs text-slate-500">
          An alert appears when saleable units of this model reach this number. Default is{' '}
          <span className="font-semibold text-slate-300">{settings.min_model_stock ?? 2}</span> — this overrides it per model.
        </p>
      </form>
    </Modal>
  );
}

/* ================================ Serialized devices ================================ */

function SerializedTab() {
  const { user, settings } = useAuth();
  const { toast } = useToast();
  const canViewCosts = user!.role !== 'cashier';
  const canManage = user!.role !== 'cashier';
  
  const [search, setSearch] = useState('');
  const [brand, setBrand] = useState('');
  const [condition, setCondition] = useState('');
  const [status, setStatus] = useState('');
  const [lowBattery, setLowBattery] = useState(false);
  const [showAdd, setShowAdd] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [editing, setEditing] = useState<SerializedUnit | null>(null);
  const [removing, setRemoving] = useState<SerializedUnit | null>(null);
  const [label, setLabel] = useState<LabelData[] | null>(null);
  const selection = useLabelSelection();

  const units = useLiveQuery(() => db.serialized_units.orderBy('updated_at').reverse().toArray(), [], []);

  const brands = useMemo(() => {
    const set = new Set<string>();
    for (const unit of units) if (unit.brand) set.add(unit.brand);
    return Array.from(set).sort();
  }, [units]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return units.filter((unit) => {
      if (q) {
        const hay = `${unit.imei_1} ${unit.imei_2 ?? ''} ${unit.serial_number ?? ''} ${unit.brand} ${unit.model}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      if (brand && unit.brand !== brand) return false;
      if (condition && unit.condition !== condition) return false;
      if (status && unit.status !== status) return false;
      if (lowBattery && (unit.battery_health_pct ?? 100) >= 80) return false;
      return true;
    });
  }, [units, search, brand, condition, status, lowBattery]);

  // While the wizard is open the table view keeps rendering behind it: swapping to the
  // empty state the moment the first imported row lands would unmount the summary screen.
  if (units.length === 0 && !showImport) {
    return (
      <>
        <EmptyState
          icon={Smartphone}
          title="No devices yet"
          description="Add your first serialized device — phone, tablet, laptop or desktop — by IMEI or serial number."
          action={
            <div className="flex flex-wrap justify-center gap-2">
              <button className="btn-primary" onClick={() => setShowAdd(true)}>
                <PackagePlus className="h-4 w-4" /> Add First Device
              </button>
              {canManage && (
                <button className="btn-secondary" onClick={() => setShowImport(true)}>
                  <FileUp className="h-4 w-4" /> Import Excel / Sheet
                </button>
              )}
            </div>
          }
        />
        <AddStockModal open={showAdd} onClose={() => setShowAdd(false)} />
      </>
    );
  }

  return (
    <div className="card">
      <div className="flex flex-col gap-3 border-b border-navy-700 p-3 lg:flex-row lg:flex-wrap lg:items-center">
        <input
          className="input w-full lg:w-64"
          placeholder="Search IMEI / serial / model…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <select className="input w-full lg:w-40" value={brand} onChange={(e) => setBrand(e.target.value)}>
          <option value="">All brands</option>
          {brands.map((b) => (
            <option key={b} value={b}>
              {b}
            </option>
          ))}
        </select>
        <select className="input w-full lg:w-40" value={condition} onChange={(e) => setCondition(e.target.value)}>
          <option value="">All conditions</option>
          {CONDITION_OPTIONS.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
        <select className="input w-full lg:w-40" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">All statuses</option>
          {STATUS_OPTIONS.map((s) => (
            <option key={s} value={s}>
              {s.replace('_', ' ')}
            </option>
          ))}
        </select>
        <label className="flex cursor-pointer items-center gap-1.5 text-xs text-slate-400">
          <input type="checkbox" checked={lowBattery} onChange={(e) => setLowBattery(e.target.checked)} />
          <Battery className="h-3.5 w-3.5 text-amber-400" /> Battery &lt; 80%
        </label>
        <div className="hidden flex-1 lg:block" />
        <BulkLabelButton
          count={filtered.filter((unit) => selection.picked.has(unit.id)).length}
          onPrint={() =>
            setLabel(filtered.filter((unit) => selection.picked.has(unit.id)).map(unitLabel))
          }
        />
        {canManage && (
          <button className="btn-secondary !py-1.5 text-xs" onClick={() => setShowImport(true)}>
            <FileUp className="h-4 w-4" /> Import Excel / Sheet
          </button>
        )}
        <button className="btn-primary !py-1.5 text-xs" onClick={() => setShowAdd(true)}>
          <PackagePlus className="h-4 w-4" /> Add Stock
        </button>
      </div>

      <ResponsiveTable
        data={filtered}
        rowKey={(unit) => unit.id}
        minWidth="900px"
        emptyState={<p className="px-3 py-8 text-center text-xs text-slate-500">No devices match the current filters.</p>}
        columns={[
          pickColumn(selection, filtered),
          {
            key: 'imei',
            header: 'IMEI / Serial',
            nowrap: true,
            render: (unit) => (
              <div>
                <div className="font-mono text-xs text-emerald-300">{unit.imei_1 || unit.serial_number || '—'}</div>
                {unit.imei_2 && <div className="font-mono text-[10px] text-slate-500">2nd: {unit.imei_2}</div>}
              </div>
            ),
          },
          {
            key: 'device',
            header: 'Device',
            render: (unit) => (
              <div className="flex items-center gap-2.5">
                <ItemImage
                  name={joinBrandModel(unit.brand, unit.model)}
                  category={joinBrandModel(unit.brand, unit.model)}
                  imageUrl={unit.image_url}
                />
                <div className="min-w-0">
                  <div className="font-medium text-slate-200">
                    {joinBrandModel(unit.brand, unit.model)}
                  </div>
                  <div className="text-[10px] text-slate-500">
                    {[unit.storage, unit.ram, unit.color].filter(Boolean).join(' • ')}
                  </div>
                  {unit.trade_in_customer && (
                    <div className="text-[10px] text-fuchsia-300">Trade-in from {unit.trade_in_customer}</div>
                  )}
                </div>
              </div>
            ),
          },
          { key: 'condition', header: 'Condition', render: (unit) => unit.condition },
          {
            key: 'battery',
            header: 'Battery',
            render: (unit) =>
              unit.battery_health_pct != null ? (
                <span className={unit.battery_health_pct < 80 ? 'text-amber-300' : 'text-slate-300'}>
                  {unit.battery_health_pct}%
                </span>
              ) : (
                '—'
              ),
          },
          { key: 'carrier', header: 'Carrier', render: (unit) => unit.carrier_lock_status },
          ...(canViewCosts
            ? ([
                {
                  key: 'cost',
                  header: 'Cost',
                  align: 'right' as const,
                  render: (unit: SerializedUnit) => formatCurrency(unit.cost_price, settings),
                },
              ] as Column<SerializedUnit>[])
            : []),
          {
            key: 'price',
            header: 'Price',
            align: 'right',
            render: (unit) => <span className="font-semibold text-emerald-300">{formatCurrency(unit.selling_price, settings)}</span>,
          },
          { key: 'status', header: 'Status', render: (unit) => statusBadge(unit.status) },
          {
            key: 'updated',
            header: 'Updated',
            nowrap: true,
            render: (unit) => <span className="text-xs">{formatDateTime(unit.updated_at)}</span>,
          },
          ...(canManage
            ? ([
                {
                  key: 'actions',
                  header: '',
                  align: 'right' as const,
                  nowrap: true,
                  render: (unit: SerializedUnit) => (
                    <div className="flex justify-end gap-1">
                      <button
                        className="btn-ghost !p-1"
                        title="Print label"
                        onClick={() => setLabel([unitLabel(unit)])}
                      >
                        <Printer className="h-3.5 w-3.5" />
                      </button>
                      {unit.status === 'trade_in_pending_check' && (
                        <button
                          className="btn-ghost !px-2 !py-1 text-xs text-emerald-400 hover:text-emerald-300"
                          title="Approve trade-in — makes the device sellable"
                          onClick={() => {
                            updateSerializedUnit(unit.id, { status: 'in_stock' })
                              .then(() => toast('success', 'Trade-in approved — device is now in stock'))
                              .catch((error: Error) => toast('error', error.message));
                          }}
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" /> Approve
                        </button>
                      )}
                      <button className="btn-ghost !p-1" title="Edit" onClick={() => setEditing(unit)}>
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      {unit.status === 'in_stock' && (
                        <button
                          className="btn-ghost !p-1 text-red-400 hover:text-red-300"
                          title="Remove"
                          onClick={() => setRemoving(unit)}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  ),
                },
              ] as Column<SerializedUnit>[])
            : []),
        ]}
        mobileCard={(unit) => (
          <div>
            <div className="flex items-start justify-between gap-2">
              <input
                type="checkbox"
                aria-label="Select device for label"
                className="mt-1"
                checked={selection.picked.has(unit.id)}
                onChange={() => selection.toggle(unit.id)}
              />
              <div className="flex min-w-0 flex-1 items-start gap-2.5">
                <ItemImage
                  name={joinBrandModel(unit.brand, unit.model)}
                  category={joinBrandModel(unit.brand, unit.model)}
                  imageUrl={unit.image_url}
                  className="h-10 w-10"
                />
                <div className="min-w-0">
                  <div className="truncate text-sm font-semibold text-slate-100">
                    {joinBrandModel(unit.brand, unit.model)}
                  </div>
                  <div className="truncate font-mono text-[11px] text-emerald-300">
                    {unit.imei_1 || unit.serial_number || '—'}
                  </div>
                </div>
              </div>
              {statusBadge(unit.status)}
            </div>
            <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
              <span className="text-slate-500">Condition</span>
              <span className="text-right text-slate-300">{unit.condition}</span>
              <span className="text-slate-500">Battery</span>
              <span className="text-right text-slate-300">
                {unit.battery_health_pct != null ? `${unit.battery_health_pct}%` : '—'}
              </span>
              <span className="text-slate-500">Carrier</span>
              <span className="text-right text-slate-300">{unit.carrier_lock_status}</span>
              {canViewCosts && (
                <>
                  <span className="text-slate-500">Cost</span>
                  <span className="text-right text-slate-300">{formatCurrency(unit.cost_price, settings)}</span>
                </>
              )}
              <span className="text-slate-500">Price</span>
              <span className="text-right font-semibold text-emerald-300">{formatCurrency(unit.selling_price, settings)}</span>
              {unit.imei_2 && (
                <>
                  <span className="text-slate-500">IMEI 2</span>
                  <span className="truncate text-right font-mono text-[10px] text-slate-400">{unit.imei_2}</span>
                </>
              )}
            </div>
            {unit.trade_in_customer && (
              <p className="mt-1 text-[10px] text-fuchsia-300">Trade-in from {unit.trade_in_customer}</p>
            )}
            {canManage && (
              <div className="mt-3 flex flex-wrap justify-end gap-2 border-t border-navy-700 pt-2">
                <button
                  className="btn-secondary !px-2.5 !py-1.5 text-xs"
                  onClick={() => setLabel([unitLabel(unit)])}
                >
                  <Printer className="h-3.5 w-3.5" /> Label
                </button>
                {unit.status === 'trade_in_pending_check' && (
                  <button
                    className="btn-primary !px-2.5 !py-1.5 text-xs"
                    onClick={() => {
                      updateSerializedUnit(unit.id, { status: 'in_stock' })
                        .then(() => toast('success', 'Trade-in approved — device is now in stock'))
                        .catch((error: Error) => toast('error', error.message));
                    }}
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" /> Approve
                  </button>
                )}
                <button className="btn-secondary !px-2.5 !py-1.5 text-xs" onClick={() => setEditing(unit)}>
                  <Pencil className="h-3.5 w-3.5" /> Edit
                </button>
                {unit.status === 'in_stock' && (
                  <button className="btn-danger !px-2.5 !py-1.5 text-xs" onClick={() => setRemoving(unit)}>
                    <Trash2 className="h-3.5 w-3.5" /> Remove
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      />

      <AddStockModal open={showAdd} onClose={() => setShowAdd(false)} />
      {showImport && <DataImportModal open onClose={() => setShowImport(false)} defaultKind="serialized" />}
      {editing && (
        <EditUnitModal
          unit={editing}
          onClose={() => setEditing(null)}
          onSave={async (patch) => {
            await updateSerializedUnit(editing.id, patch);
            toast('success', 'Device updated');
          }}
        />
      )}
      <ConfirmDialog
        open={removing !== null}
        onClose={() => setRemoving(null)}
        title="Remove device"
        message={`Remove ${joinBrandModel(removing?.brand, removing?.model)} (${removing?.imei_1 || removing?.serial_number}) from inventory?`}
        confirmLabel="Remove"
        danger
        onConfirm={() => {
          if (removing) {
            deleteSerializedUnit(removing.id)
              .then(() => toast('success', 'Device removed'))
              .catch((error: Error) => toast('error', error.message));
          }
        }}
      />
      {label && <LabelModal open onClose={() => setLabel(null)} items={label} />}
    </div>
  );
}

interface ParsedUnitLine {
  imei_1: string;
  imei_2?: string;
  serial_number?: string;
}

function parseUnitLines(text: string): ParsedUnitLine[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const parts = line.split(/[\t,;]+/).map((p) => p.trim()).filter(Boolean);
      return {
        imei_1: parts[0] ?? '',
        imei_2: parts.length > 2 ? parts[1] : undefined,
        serial_number: parts.length > 2 ? parts[2] : parts[1] || undefined,
      };
    });
}

function AddStockModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { settings } = useAuth();
  const { toast } = useToast();
  const [brand, setBrand] = useState('');
  const [model, setModel] = useState('');
  const [storage, setStorage] = useState('');
  const [ram, setRam] = useState('');
  const [color, setColor] = useState('');
  const [condition, setCondition] = useState<UnitCondition>('Brand New');
  const [carrier, setCarrier] = useState<CarrierLock>('Unlocked');
  const [battery, setBattery] = useState('');
  const [cost, setCost] = useState('');
  const [price, setPrice] = useState('');
  const [warranty, setWarranty] = useState('12');
  const [lines, setLines] = useState('');
  const [image, setImage] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const parsed = parseUnitLines(lines);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError('');
    if (!brand.trim() || !model.trim()) return setError('Brand and model are required');
    if (parsed.length === 0) return setError('Enter at least one IMEI or serial number line');
    const costPrice = Number(cost);
    const sellingPrice = Number(price);
    if (!Number.isFinite(costPrice) || costPrice < 0) return setError('Enter a valid cost price');
    if (!Number.isFinite(sellingPrice) || sellingPrice <= 0) return setError('Enter a valid selling price');

    setBusy(true);
    try {
      const inputs: NewSerializedUnit[] = parsed.map((line) => ({
        imei_1: line.imei_1,
        imei_2: line.imei_2,
        serial_number: line.serial_number,
        brand: brand.trim(),
        model: model.trim(),
        storage: storage.trim() || undefined,
        ram: ram.trim() || undefined,
        color: color.trim() || undefined,
        condition,
        battery_health_pct: battery.trim() ? Number(battery) : null,
        carrier_lock_status: carrier,
        cost_price: costPrice,
        selling_price: sellingPrice,
        warranty_months: Number(warranty) || 12,
        image_url: image || undefined,
      }));
      const created = await addSerializedUnits(inputs, settings.branch_id);
      toast('success', `${created.length} device${created.length > 1 ? 's' : ''} added to stock`);
      setLines('');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add stock');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Add Stock — Serialized Devices"
      wide
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form="add-stock-form" className="btn-primary" disabled={busy}>
            <ScanBarcode className="h-4 w-4" /> {busy ? 'Adding…' : `Add ${parsed.length || ''} Device${parsed.length === 1 ? '' : 's'}`}
          </button>
        </div>
      }
    >
      <form id="add-stock-form" onSubmit={submit} className="grid gap-4 sm:grid-cols-3">
        <div>
          <label className="label">Brand *</label>
          <input className="input" value={brand} onChange={(e) => setBrand(e.target.value)} placeholder="Apple, Samsung, HP…" />
        </div>
        <div>
          <label className="label">Model *</label>
          <input className="input" value={model} onChange={(e) => setModel(e.target.value)} placeholder="iPhone 15 Pro" />
        </div>
        <div>
          <label className="label">Condition</label>
          <select className="input" value={condition} onChange={(e) => setCondition(e.target.value as UnitCondition)}>
            {CONDITION_OPTIONS.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="label">Storage</label>
          <input className="input" value={storage} onChange={(e) => setStorage(e.target.value)} placeholder="256GB" />
        </div>
        <div>
          <label className="label">RAM</label>
          <input className="input" value={ram} onChange={(e) => setRam(e.target.value)} placeholder="8GB" />
        </div>
        <div>
          <label className="label">Color</label>
          <input className="input" value={color} onChange={(e) => setColor(e.target.value)} placeholder="Titanium Blue" />
        </div>
        <div>
          <label className="label">Carrier lock</label>
          <select className="input" value={carrier} onChange={(e) => setCarrier(e.target.value as CarrierLock)}>
            <option value="Unlocked">Unlocked</option>
            <option value="Locked">Locked</option>
          </select>
        </div>
        <div>
          <label className="label">Battery health % (optional)</label>
          <input type="number" min={1} max={100} className="input" value={battery} onChange={(e) => setBattery(e.target.value)} placeholder="98" />
        </div>
        <div>
          <label className="label">Warranty (months)</label>
          <input type="number" min={0} className="input" value={warranty} onChange={(e) => setWarranty(e.target.value)} />
        </div>
        <div>
          <label className="label">Cost price *</label>
          <input type="number" min={0} step={0.01} className="input" value={cost} onChange={(e) => setCost(e.target.value)} placeholder="450000" />
        </div>
        <div>
          <label className="label">Selling price *</label>
          <input type="number" min={0} step={0.01} className="input" value={price} onChange={(e) => setPrice(e.target.value)} placeholder="520000" />
        </div>
        <div className="sm:col-span-3">
          <label className="label">IMEI / serial numbers — one per line *</label>
          <textarea
            className="input min-h-28 font-mono text-xs"
            placeholder={'356789012345678\n356789012345679,356789012345680,SN12345\nF2LZK1234ABCDE'}
            value={lines}
            onChange={(e) => setLines(e.target.value)}
          />
          <p className="mt-1 text-[11px] text-slate-500">
            {parsed.length} line{parsed.length === 1 ? '' : 's'} detected. Format: <span className="font-mono">imei_1</span> or{' '}
            <span className="font-mono">imei_1, imei_2, serial</span>
          </p>
        </div>
        <div className="sm:col-span-3">
          <ItemImagePicker
            value={image}
            name={joinBrandModel(brand, model) || 'New device'}
            category={joinBrandModel(brand, model)}
            onChange={setImage}
            hint="One photo for every device in this batch — change it per unit later."
          />
        </div>
        {error && <p className="text-xs text-red-300 sm:col-span-3">{error}</p>}
      </form>
    </Modal>
  );
}

function EditUnitModal({
  unit,
  onClose,
  onSave,
}: {
  unit: SerializedUnit;
  onClose: () => void;
  onSave: (patch: Partial<SerializedUnit>) => Promise<void>;
}) {
  const [sellingPrice, setSellingPrice] = useState(String(unit.selling_price));
  const [costPrice, setCostPrice] = useState(String(unit.cost_price));
  const [status, setStatus] = useState<string>(unit.status);
  const [battery, setBattery] = useState(unit.battery_health_pct != null ? String(unit.battery_health_pct) : '');
  const [condition, setCondition] = useState<UnitCondition>(unit.condition);
  const [image, setImage] = useState(unit.image_url ?? '');
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      await onSave({
        selling_price: Number(sellingPrice),
        cost_price: Number(costPrice),
        status: status as SerializedUnit['status'],
        condition,
        image_url: image,
        battery_health_pct: battery.trim() ? Number(battery) : null,
      });
      onClose();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={`Edit ${joinBrandModel(unit.brand, unit.model)}`}
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form="edit-unit-form" className="btn-primary" disabled={busy}>
            Save
          </button>
        </div>
      }
    >
      <form id="edit-unit-form" onSubmit={submit} className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className="label">Selling price</label>
          <input type="number" min={0} step={0.01} className="input" value={sellingPrice} onChange={(e) => setSellingPrice(e.target.value)} />
        </div>
        <div>
          <label className="label">Cost price</label>
          <input type="number" min={0} step={0.01} className="input" value={costPrice} onChange={(e) => setCostPrice(e.target.value)} />
        </div>
        <div>
          <label className="label">Status</label>
          <select className="input" value={status} onChange={(e) => setStatus(e.target.value)}>
            {STATUS_OPTIONS.map((s) => (
              <option key={s} value={s}>
                {s.replace('_', ' ')}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="label">Condition</label>
          <select className="input" value={condition} onChange={(e) => setCondition(e.target.value as UnitCondition)}>
            {CONDITION_OPTIONS.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="label">Battery health %</label>
          <input type="number" min={1} max={100} className="input" value={battery} onChange={(e) => setBattery(e.target.value)} />
        </div>
        <ItemImagePicker
          value={image}
          name={joinBrandModel(unit.brand, unit.model)}
          category={joinBrandModel(unit.brand, unit.model)}
          onChange={setImage}
        />
      </form>
    </Modal>
  );
}

/* ================================ Accessories ================================ */

function AccessoriesTab() {
  const { user, settings } = useAuth();
  const { toast } = useToast();
  const canViewCosts = user!.role !== 'cashier';
  const canManage = user!.role !== 'cashier';
  
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [showAdd, setShowAdd] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [editing, setEditing] = useState<Product | null>(null);
  const [adjusting, setAdjusting] = useState<{ product: Product; mode: 'restock' | 'adjust' } | null>(null);
  const [label, setLabel] = useState<LabelData[] | null>(null);
  const selection = useLabelSelection();

  const products = useLiveQuery(() => db.products.orderBy('name').toArray(), [], []);

  const categoryOptions = useMemo(() => {
    const existing = new Set((products ?? []).map((p) => p.category).filter(Boolean));
    return Array.from(new Set([...PRODUCT_CATEGORY_SUGGESTIONS, ...existing])).sort();
  }, [products]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (products ?? []).filter((p) => {
      if (categoryFilter && p.category !== categoryFilter) return false;
      if (!q) return true;
      return `${p.name} ${p.sku} ${p.barcode ?? ''} ${p.category}`.toLowerCase().includes(q);
    });
  }, [products, search, categoryFilter]);

  if (products.length === 0 && !showImport) {
    return (
      <>
        <EmptyState
          icon={Boxes}
          title="No accessories yet"
          description="Add your first bulk accessory — chargers, cases, cables, screen guards — tracked by SKU and quantity."
          action={
            <div className="flex flex-wrap justify-center gap-2">
              <button className="btn-primary" onClick={() => setShowAdd(true)}>
                <Plus className="h-4 w-4" /> Add Accessory
              </button>
              {canManage && (
                <button className="btn-secondary" onClick={() => setShowImport(true)}>
                  <FileUp className="h-4 w-4" /> Import Excel / Sheet
                </button>
              )}
            </div>
          }
        />
        <AddAccessoryModal open={showAdd} onClose={() => setShowAdd(false)} />
      </>
    );
  }

  const accessoryActions = (product: Product) => (
    <div className="flex items-center justify-end gap-1">
      <button
        className="btn-secondary !px-2 !py-1 text-xs"
        title="Print label"
        onClick={() => setLabel([accessoryLabel(product)])}
      >
        <Printer className="h-3.5 w-3.5" /> Label
      </button>
      <button
        className="btn-secondary !px-2 !py-1 text-xs text-emerald-400"
        title="Quick restock (+1)"
        onClick={() =>
          void adjustStock(product.id, 1, 'restock', settings.branch_id).then(() => toast('success', `+1 ${product.name}`))
        }
      >
        <Plus className="h-4 w-4" /> +1
      </button>
      {canManage && (
        <>
          <button
            className="btn-secondary !px-2 !py-1 text-xs"
            title="Stock adjustment"
            onClick={() => setAdjusting({ product, mode: 'adjust' })}
          >
            <Wrench className="h-3.5 w-3.5" /> Adjust
          </button>
          <button className="btn-secondary !px-2 !py-1 text-xs" title="Edit" onClick={() => setEditing(product)}>
            <Edit3 className="h-3.5 w-3.5" /> Edit
          </button>
        </>
      )}
    </div>
  );

  const accessoryColumns: Column<Product>[] = [
    pickColumn(selection, filtered),
    {
      key: 'sku',
      header: 'SKU / Barcode',
      nowrap: true,
      render: (product) => (
        <div>
          <div className="font-mono text-xs text-sky-300">{product.sku}</div>
          {product.barcode && <div className="font-mono text-[10px] text-slate-500">{product.barcode}</div>}
        </div>
      ),
    },
    {
      key: 'name',
      header: 'Name',
      render: (product) => (
        <div className="flex items-center gap-2.5">
          <ItemImage name={product.name} category={product.category} imageUrl={product.image_url} />
          <div className="min-w-0">
            <div className="font-medium text-slate-200">{product.name}</div>
            <div className="text-[10px] text-slate-500">{product.category}</div>
          </div>
        </div>
      ),
    },
    {
      key: 'compatible',
      header: 'Compatible with',
      render: (product) => (
        <div className="flex max-w-64 flex-wrap gap-1">
          {(product.compatible_models ?? []).slice(0, 3).map((model) => (
            <span key={model} className="badge bg-navy-700 text-slate-300">
              {model}
            </span>
          ))}
          {(product.compatible_models ?? []).length > 3 && (
            <span className="badge bg-navy-700 text-slate-400">+{(product.compatible_models ?? []).length - 3}</span>
          )}
          {(product.compatible_models ?? []).length === 0 && <span className="text-xs text-slate-600">—</span>}
        </div>
      ),
    },
    ...(canViewCosts
      ? ([
          {
            key: 'cost',
            header: 'Cost',
            align: 'right' as const,
            render: (product: Product) => formatCurrency(product.cost_price, settings),
          },
        ] as Column<Product>[])
      : []),
    {
      key: 'price',
      header: 'Price',
      align: 'right' as const,
      nowrap: true,
      render: (product) => <span className="font-semibold text-emerald-300">{formatCurrency(product.selling_price, settings)}</span>,
    },
    {
      key: 'qty',
      header: 'Qty',
      align: 'right' as const,
      nowrap: true,
      render: (product) => {
        const low = product.quantity_on_hand <= product.reorder_level;
        return (
          <>
            <span className={`font-bold ${low ? 'text-red-300' : 'text-slate-200'}`}>{product.quantity_on_hand}</span>
            {low && <span className="badge ml-1 bg-red-500/15 text-red-300">low</span>}
          </>
        );
      },
    },
    { key: 'reorder', header: 'Reorder at', align: 'right' as const, render: (product) => <span className="text-slate-500">{product.reorder_level}</span> },
    { key: 'actions', header: '', align: 'right' as const, nowrap: true, render: (product) => accessoryActions(product) },
  ];

  return (
    <div className="card">
      <div className="flex flex-col gap-3 border-b border-navy-700 p-3 lg:flex-row lg:flex-wrap lg:items-center">
        <input
          className="input w-full lg:w-72"
          placeholder="Search name / SKU / barcode…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <select className="input w-full lg:w-56" value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)}>
          <option value="">All categories</option>
          {categoryOptions.map((category) => (
            <option key={category} value={category}>
              {category}
            </option>
          ))}
        </select>
        <div className="hidden flex-1 lg:block" />
        <BulkLabelButton
          count={filtered.filter((product) => selection.picked.has(product.id)).length}
          onPrint={() =>
            setLabel(filtered.filter((product) => selection.picked.has(product.id)).map(accessoryLabel))
          }
        />
        {canManage && (
          <button className="btn-secondary !py-1.5 text-xs" onClick={() => setShowImport(true)}>
            <FileUp className="h-4 w-4" /> Import Excel / Sheet
          </button>
        )}
        <button className="btn-primary !py-1.5 text-xs" onClick={() => setShowAdd(true)}>
          <Plus className="h-4 w-4" /> Add Accessory
        </button>
      </div>

      <ResponsiveTable
        data={filtered}
        columns={accessoryColumns}
        rowKey={(product) => product.id}
        minWidth="820px"
        emptyState={<p className="px-3 py-8 text-center text-xs text-slate-500">No accessories match the current search.</p>}
        mobileCard={(product) => {
          const low = product.quantity_on_hand <= product.reorder_level;
          return (
            <div className="space-y-3">
              <div className="flex items-start justify-between gap-2">
                <input
                  type="checkbox"
                  aria-label="Select accessory for label"
                  className="mt-1"
                  checked={selection.picked.has(product.id)}
                  onChange={() => selection.toggle(product.id)}
                />
                <div className="flex min-w-0 flex-1 items-start gap-2.5">
                  <ItemImage name={product.name} category={product.category} imageUrl={product.image_url} className="h-10 w-10" />
                  <div className="min-w-0">
                    <div className="font-mono text-xs text-sky-300">{product.sku}</div>
                    <div className="font-medium text-slate-200">{product.name}</div>
                    <div className="text-[10px] text-slate-500">{product.category}</div>
                  </div>
                </div>
                {low && <span className="badge shrink-0 bg-red-500/15 text-red-300">low</span>}
              </div>
              {(product.compatible_models ?? []).length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {(product.compatible_models ?? []).slice(0, 4).map((model) => (
                    <span key={model} className="badge bg-navy-700 text-slate-300">
                      {model}
                    </span>
                  ))}
                  {(product.compatible_models ?? []).length > 4 && (
                    <span className="badge bg-navy-700 text-slate-400">+{(product.compatible_models ?? []).length - 4}</span>
                  )}
                </div>
              )}
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <div className="text-[10px] text-slate-500">Price</div>
                  <div className="text-xs font-semibold text-emerald-300">{formatCurrency(product.selling_price, settings)}</div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-500">Qty</div>
                  <div className={`text-xs font-bold ${low ? 'text-red-300' : 'text-slate-200'}`}>{product.quantity_on_hand}</div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-500">Reorder at</div>
                  <div className="text-xs text-slate-400">{product.reorder_level}</div>
                </div>
                {canViewCosts && (
                  <div className="col-span-3">
                    <div className="text-[10px] text-slate-500">Cost</div>
                    <div className="text-xs text-slate-400">{formatCurrency(product.cost_price, settings)}</div>
                  </div>
                )}
              </div>
              <div className="border-t border-navy-700 pt-2">{accessoryActions(product)}</div>
            </div>
          );
        }}
      />

      <AddAccessoryModal open={showAdd} onClose={() => setShowAdd(false)} />
      {showImport && <DataImportModal open onClose={() => setShowImport(false)} defaultKind="inventory" />}
      {editing && (
        <EditAccessoryModal
          product={editing}
          onClose={() => setEditing(null)}
          onSave={async (patch) => {
            await updateProduct(editing.id, patch);
            toast('success', 'Accessory updated');
          }}
        />
      )}
      {adjusting && (
        <AdjustStockModal
          product={adjusting.product}
          mode={adjusting.mode}
          onClose={() => setAdjusting(null)}
          onApply={async (change, reason) => {
            await adjustStock(adjusting.product.id, change, reason, settings.branch_id);
            toast('success', `Stock updated for ${adjusting.product.name}`);
          }}
        />
      )}
      {label && <LabelModal open onClose={() => setLabel(null)} items={label} />}
    </div>
  );
}

function CategoryChips({ value, onPick }: { value: string; onPick: (category: string) => void }) {
  return (
    <div className="mt-2 flex flex-wrap gap-1.5">
      {CORE_PRODUCT_CATEGORIES.map((option) => (
        <button
          key={option}
          type="button"
          onClick={() => onPick(option)}
          className={`badge min-h-[40px] shrink-0 border px-2.5 text-[11px] ${
            value === option
              ? 'border-emerald-500 bg-emerald-500/15 text-emerald-300'
              : 'border-navy-600 bg-navy-800 text-slate-400'
          }`}
        >
          {option}
        </button>
      ))}
    </div>
  );
}

function AddAccessoryModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { settings } = useAuth();
  const { toast } = useToast();
  const [sku, setSku] = useState('');
  const [barcode, setBarcode] = useState('');
  const [name, setName] = useState('');
  const [category, setCategory] = useState('');
  const [compatible, setCompatible] = useState('');
  const [cost, setCost] = useState('');
  const [price, setPrice] = useState('');
  const [qty, setQty] = useState('0');
  const [reorder, setReorder] = useState('5');
  const [target, setTarget] = useState('');
  const [image, setImage] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError('');
    if (!sku.trim() || !name.trim()) return setError('SKU and name are required');
    const sellingPrice = Number(price);
    if (!Number.isFinite(sellingPrice) || sellingPrice <= 0) return setError('Enter a valid selling price');
    setBusy(true);
    try {
      const input: NewProduct = {
        sku: sku.trim().toUpperCase(),
        barcode: barcode.trim() || undefined,
        name: name.trim(),
        category: category.trim() || 'Accessories',
        compatible_models: compatible.split(',').map((m) => m.trim()).filter(Boolean),
        cost_price: Number(cost) || 0,
        selling_price: sellingPrice,
        quantity_on_hand: Number(qty) || 0,
        reorder_level: Number(reorder) || 0,
        target_stock_level: target.trim() ? Number(target) : undefined,
        image_url: image || undefined,
      };
      await createProduct(input, settings.branch_id);
      toast('success', 'Accessory added');
      setSku('');
      setBarcode('');
      setName('');
      setCategory('');
      setCompatible('');
      setCost('');
      setPrice('');
      setQty('0');
      setReorder('5');
      setTarget('');
      setImage('');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add accessory');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Add Accessory"
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form="add-accessory-form" className="btn-primary" disabled={busy}>
            {busy ? 'Adding…' : 'Add Accessory'}
          </button>
        </div>
      }
    >
      <form id="add-accessory-form" onSubmit={submit} className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className="label">SKU *</label>
          <input className="input" value={sku} onChange={(e) => setSku(e.target.value)} placeholder="CHG-USB-C-20W" />
        </div>
        <div>
          <label className="label">Barcode</label>
          <input className="input" value={barcode} onChange={(e) => setBarcode(e.target.value)} placeholder="Scan or type" />
        </div>
        <div className="sm:col-span-2">
          <label className="label">Name *</label>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="20W USB-C Charger" />
        </div>
        <div>
          <label className="label">Category</label>
          <input
            className="input"
            list="product-categories-add"
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            placeholder="Chargers"
          />
          <datalist id="product-categories-add">
            {PRODUCT_CATEGORY_SUGGESTIONS.map((option) => (
              <option key={option} value={option} />
            ))}
          </datalist>
          <CategoryChips value={category} onPick={setCategory} />
        </div>
        <div>
          <label className="label">Compatible models (comma-separated)</label>
          <input className="input" value={compatible} onChange={(e) => setCompatible(e.target.value)} placeholder="iPhone 15 Pro, iPhone 16 Pro" />
        </div>
        <div>
          <label className="label">Cost price</label>
          <input type="number" min={0} step={0.01} className="input" value={cost} onChange={(e) => setCost(e.target.value)} />
        </div>
        <div>
          <label className="label">Selling price *</label>
          <input type="number" min={0} step={0.01} className="input" value={price} onChange={(e) => setPrice(e.target.value)} />
        </div>
        <div>
          <label className="label">Initial quantity</label>
          <input type="number" min={0} className="input" value={qty} onChange={(e) => setQty(e.target.value)} />
        </div>
        <div>
          <label className="label">Reorder level</label>
          <input type="number" min={0} className="input" value={reorder} onChange={(e) => setReorder(e.target.value)} />
        </div>
        <div>
          <label className="label">Target stock level</label>
          <input
            type="number"
            min={0}
            className="input"
            value={target}
            onChange={(e) => setTarget(e.target.value)}
            placeholder={`${Number(reorder) * 2 || 10} (default: reorder × 2)`}
          />
        </div>
        <ItemImagePicker value={image} name={name} category={category} onChange={setImage} />
        {error && <p className="text-xs text-red-300 sm:col-span-2">{error}</p>}
      </form>
    </Modal>
  );
}

function EditAccessoryModal({
  product,
  onClose,
  onSave,
}: {
  product: Product;
  onClose: () => void;
  onSave: (patch: Partial<Product>) => Promise<void>;
}) {
  const [name, setName] = useState(product.name);
  const [category, setCategory] = useState(product.category);
  const [compatible, setCompatible] = useState((product.compatible_models ?? []).join(', '));
  const [cost, setCost] = useState(String(product.cost_price));
  const [price, setPrice] = useState(String(product.selling_price));
  const [reorder, setReorder] = useState(String(product.reorder_level));
  const [target, setTarget] = useState(product.target_stock_level != null ? String(product.target_stock_level) : '');
  const [image, setImage] = useState(product.image_url ?? '');
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      await onSave({
        name: name.trim(),
        category: category.trim(),
        compatible_models: compatible.split(',').map((m) => m.trim()).filter(Boolean),
        cost_price: Number(cost) || 0,
        selling_price: Number(price) || 0,
        reorder_level: Number(reorder) || 0,
        target_stock_level: target.trim() ? Number(target) : undefined,
        image_url: image,
      });
      onClose();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={`Edit ${product.sku}`}
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form="edit-accessory-form" className="btn-primary" disabled={busy}>
            Save
          </button>
        </div>
      }
    >
      <form id="edit-accessory-form" onSubmit={submit} className="grid gap-3 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <label className="label">Name</label>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div>
          <label className="label">Category</label>
          <input className="input" list="product-categories-edit" value={category} onChange={(e) => setCategory(e.target.value)} />
          <datalist id="product-categories-edit">
            {PRODUCT_CATEGORY_SUGGESTIONS.map((option) => (
              <option key={option} value={option} />
            ))}
          </datalist>
          <CategoryChips value={category} onPick={setCategory} />
        </div>
        <div>
          <label className="label">Compatible models</label>
          <input className="input" value={compatible} onChange={(e) => setCompatible(e.target.value)} />
        </div>
        <div>
          <label className="label">Cost price</label>
          <input type="number" min={0} step={0.01} className="input" value={cost} onChange={(e) => setCost(e.target.value)} />
        </div>
        <div>
          <label className="label">Selling price</label>
          <input type="number" min={0} step={0.01} className="input" value={price} onChange={(e) => setPrice(e.target.value)} />
        </div>
        <div>
          <label className="label">Reorder level</label>
          <input type="number" min={0} className="input" value={reorder} onChange={(e) => setReorder(e.target.value)} />
        </div>
        <div>
          <label className="label">Target stock level</label>
          <input
            type="number"
            min={0}
            className="input"
            value={target}
            onChange={(e) => setTarget(e.target.value)}
            placeholder={`${Number(reorder) * 2 || 10} (default: reorder × 2)`}
          />
        </div>
        <ItemImagePicker value={image} name={name} category={category} onChange={setImage} />
      </form>
    </Modal>
  );
}

function AdjustStockModal({
  product,
  mode,
  onClose,
  onApply,
}: {
  product: Product;
  mode: 'restock' | 'adjust';
  onClose: () => void;
  onApply: (change: number, reason: 'restock' | 'adjustment' | 'intake') => Promise<void>;
}) {
  const [qty, setQty] = useState(mode === 'restock' ? '1' : '0');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const change = Number(qty);
    if (!Number.isFinite(change) || change === 0) return;
    setBusy(true);
    try {
      await onApply(change, mode === 'restock' ? 'restock' : change > 0 ? 'intake' : 'adjustment');
      onClose();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={`${mode === 'restock' ? 'Restock' : 'Adjust stock'} — ${product.name}`}
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form="adjust-stock-form" className="btn-primary" disabled={busy}>
            Apply
          </button>
        </div>
      }
    >
      <form id="adjust-stock-form" onSubmit={submit} className="space-y-3">
        <div>
          <label className="label">{mode === 'restock' ? 'Quantity to add' : 'Change (+intake / −adjustment)'}</label>
          <input type="number" step={1} className="input" value={qty} onChange={(e) => setQty(e.target.value)} autoFocus />
        </div>
        <div>
          <label className="label">Note (optional)</label>
          <input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Supplier delivery, damaged unit…" />
        </div>
        <p className="text-xs text-slate-500">
          Current on hand: <span className="font-semibold text-slate-300">{product.quantity_on_hand}</span> →{' '}
          <span className="font-semibold text-emerald-300">{product.quantity_on_hand + (Number(qty) || 0)}</span>
        </p>
      </form>
    </Modal>
  );
}
