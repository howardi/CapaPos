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
import { Modal } from '../components/Modal';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { LabelModal, type LabelData } from '../components/LabelModal';
import { ACCESSORY_CATEGORIES } from '../lib/categories';
import { unitModelKey, useLowStockAlerts, type LowStockAlert } from '../lib/lowStock';
import type { CarrierLock, Product, SerializedUnit, UnitCondition } from '../lib/types';
import { formatDateTime, formatMoney } from '../lib/utils';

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

  const tabButton = (id: typeof tab, label: string, Icon: typeof Smartphone) => (
    <button
      onClick={() => setTab(id)}
      className={`flex flex-1 items-center justify-center gap-2 rounded-md px-3 py-2 text-sm font-medium transition-colors ${
        tab === id ? 'bg-navy-700 text-emerald-300' : 'text-slate-400 hover:text-slate-200'
      }`}
    >
      <Icon className="h-4 w-4" /> {label}
    </button>
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-1 rounded-lg bg-navy-800 p-1 sm:w-[46rem]">
        {tabButton('serialized', 'Serialized Devices', Smartphone)}
        {tabButton('accessories', 'Accessories', Boxes)}
        <button
          onClick={() => setTab('lowstock')}
          className={`flex flex-1 items-center justify-center gap-2 rounded-md px-3 py-2 text-sm font-medium transition-colors ${
            tab === 'lowstock' ? 'bg-navy-700 text-emerald-300' : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <AlertTriangle className="h-4 w-4" /> Low Stock & Restock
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
  const alerts = useLowStockAlerts();
  const [searchParams, setSearchParams] = useSearchParams();
  const [branch, setBranch] = useState('');
  const [restocking, setRestocking] = useState<LowStockAlert | null>(null);
  const [intake, setIntake] = useState<LowStockAlert | null>(null);
  const [thresholdEdit, setThresholdEdit] = useState<LowStockAlert | null>(null);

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
      '*CapaPOS Reorder List*',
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
      className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
        stockParam === value
          ? value === 'out'
            ? 'bg-red-500/15 text-red-300'
            : 'bg-amber-500/15 text-amber-300'
          : 'bg-navy-800 text-slate-400 hover:text-slate-200'
      }`}
    >
      {label}
    </button>
  );

  return (
    <div className="card">
      <div className="flex flex-wrap items-center gap-2 border-b border-navy-700 p-3">
        <div className="flex gap-1 rounded-lg bg-navy-800 p-1">
          {stockPill('out', 'Out of stock')}
          {stockPill('low', 'Low stock')}
        </div>
        <select
          className="input !w-44"
          value={kindParam ?? 'all'}
          onChange={(e) => setFilter('kind', e.target.value === 'all' ? '' : e.target.value)}
        >
          <option value="all">All types</option>
          <option value="accessory">Accessories</option>
          <option value="model">Serialized models</option>
        </select>
        <select className="input !w-40" value={branch} onChange={(e) => setBranch(e.target.value)}>
          <option value="">All branches</option>
          {branches.map((b) => (
            <option key={b} value={b}>
              {b}
            </option>
          ))}
        </select>
        <div className="flex-1" />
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
        <div className="overflow-x-auto">
          <table className="w-full min-w-[860px]">
            <thead>
              <tr>
                <th className="th">Item</th>
                <th className="th">Type</th>
                <th className="th">Branch</th>
                <th className="th">Status</th>
                <th className="th text-right">On hand</th>
                <th className="th text-right">Threshold</th>
                <th className="th text-right">Suggested order</th>
                <th className="th" />
              </tr>
            </thead>
            <tbody>
              {filtered.map((alert) => (
                <tr key={alert.key} className="hover:bg-navy-800/50">
                  <td className="td">
                    <div className="font-medium text-slate-200">{alert.name}</div>
                    {alert.kind === 'accessory' && <div className="font-mono text-[10px] text-slate-500">{alert.detail}</div>}
                  </td>
                  <td className="td">{alert.kind === 'accessory' ? 'Accessory' : 'Serialized'}</td>
                  <td className="td">{alert.branch_id}</td>
                  <td className="td">
                    <span
                      className={`badge ${alert.status === 'out' ? 'bg-red-500/15 text-red-300' : 'bg-amber-500/15 text-amber-300'}`}
                    >
                      {alert.status === 'out' ? 'Out of stock' : 'Low stock'}
                    </span>
                  </td>
                  <td className="td text-right font-semibold text-slate-200">{alert.qty_on_hand}</td>
                  <td className="td text-right text-slate-500">{alert.threshold}</td>
                  <td className="td text-right font-semibold text-emerald-300">{alert.suggested_qty}</td>
                  <td className="td">
                    <div className="flex justify-end gap-1">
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
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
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
    <Modal open onClose={onClose} title={`Restock — ${alert.name}`}>
      <form onSubmit={submit} className="space-y-3">
        <div>
          <label className="label">Quantity to add</label>
          <input type="number" min={1} className="input" value={qty} onChange={(e) => setQty(e.target.value)} autoFocus />
        </div>
        <p className="text-xs text-slate-500">
          Current on hand: <span className="font-semibold text-slate-300">{alert.qty_on_hand}</span> · Suggested order:{' '}
          <span className="font-semibold text-emerald-300">{alert.suggested_qty}</span>
        </p>
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn-primary" disabled={busy}>
            {busy ? 'Restocking…' : 'Restock'}
          </button>
        </div>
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
    <Modal open onClose={onClose} title={`IMEI intake — ${alert.name}`} wide>
      <form onSubmit={submit} className="space-y-3">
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
            {formatMoney(template.cost_price, settings.currency_symbol)} cost / {formatMoney(template.selling_price, settings.currency_symbol)} price.
          </p>
        )}
        {error && <p className="text-xs text-red-300">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn-primary" disabled={busy}>
            <ScanBarcode className="h-4 w-4" /> {busy ? 'Adding…' : `Add ${parsed.length || ''} Unit${parsed.length === 1 ? '' : 's'}`}
          </button>
        </div>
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
    <Modal open onClose={onClose} title={`Stock threshold — ${alert.name}`}>
      <form onSubmit={submit} className="space-y-3">
        <div>
          <label className="label">Minimum units to keep in stock</label>
          <input type="number" min={0} className="input" value={value} onChange={(e) => setValue(e.target.value)} autoFocus />
        </div>
        <p className="text-xs text-slate-500">
          An alert appears when saleable units of this model reach this number. Default is{' '}
          <span className="font-semibold text-slate-300">{settings.min_model_stock ?? 2}</span> — this overrides it per model.
        </p>
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn-primary" disabled={busy}>
            Save threshold
          </button>
        </div>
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
  const symbol = settings.currency_symbol;

  const [search, setSearch] = useState('');
  const [brand, setBrand] = useState('');
  const [condition, setCondition] = useState('');
  const [status, setStatus] = useState('');
  const [lowBattery, setLowBattery] = useState(false);
  const [showAdd, setShowAdd] = useState(false);
  const [editing, setEditing] = useState<SerializedUnit | null>(null);
  const [removing, setRemoving] = useState<SerializedUnit | null>(null);
  const [label, setLabel] = useState<LabelData | null>(null);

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

  if (units.length === 0) {
    return (
      <>
        <EmptyState
          icon={Smartphone}
          title="No devices yet"
          description="Add your first serialized device — phone, tablet, laptop or desktop — by IMEI or serial number."
          action={
            <button className="btn-primary" onClick={() => setShowAdd(true)}>
              <PackagePlus className="h-4 w-4" /> Add First Device
            </button>
          }
        />
        <AddStockModal open={showAdd} onClose={() => setShowAdd(false)} />
      </>
    );
  }

  return (
    <div className="card">
      <div className="flex flex-wrap items-center gap-2 border-b border-navy-700 p-3">
        <input
          className="input w-64"
          placeholder="Search IMEI / serial / model…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <select className="input w-40" value={brand} onChange={(e) => setBrand(e.target.value)}>
          <option value="">All brands</option>
          {brands.map((b) => (
            <option key={b} value={b}>
              {b}
            </option>
          ))}
        </select>
        <select className="input w-40" value={condition} onChange={(e) => setCondition(e.target.value)}>
          <option value="">All conditions</option>
          {CONDITION_OPTIONS.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
        <select className="input w-40" value={status} onChange={(e) => setStatus(e.target.value)}>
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
        <div className="flex-1" />
        <button className="btn-primary !py-1.5 text-xs" onClick={() => setShowAdd(true)}>
          <PackagePlus className="h-4 w-4" /> Add Stock
        </button>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full min-w-[900px]">
          <thead>
            <tr>
              <th className="th">IMEI / Serial</th>
              <th className="th">Device</th>
              <th className="th">Condition</th>
              <th className="th">Battery</th>
              <th className="th">Carrier</th>
              {canViewCosts && <th className="th text-right">Cost</th>}
              <th className="th text-right">Price</th>
              <th className="th">Status</th>
              <th className="th">Updated</th>
              {canManage && <th className="th" />}
            </tr>
          </thead>
          <tbody>
            {filtered.map((unit) => (
              <tr key={unit.id} className="hover:bg-navy-800/50">
                <td className="td">
                  <div className="font-mono text-xs text-emerald-300">{unit.imei_1 || unit.serial_number || '—'}</div>
                  {unit.imei_2 && <div className="font-mono text-[10px] text-slate-500">2nd: {unit.imei_2}</div>}
                </td>
                <td className="td">
                  <div className="font-medium text-slate-200">
                    {unit.brand} {unit.model}
                  </div>
                  <div className="text-[10px] text-slate-500">
                    {[unit.storage, unit.ram, unit.color].filter(Boolean).join(' • ')}
                  </div>
                  {unit.trade_in_customer && (
                    <div className="text-[10px] text-fuchsia-300">Trade-in from {unit.trade_in_customer}</div>
                  )}
                </td>
                <td className="td">{unit.condition}</td>
                <td className="td">
                  {unit.battery_health_pct != null ? (
                    <span className={unit.battery_health_pct < 80 ? 'text-amber-300' : 'text-slate-300'}>
                      {unit.battery_health_pct}%
                    </span>
                  ) : (
                    '—'
                  )}
                </td>
                <td className="td">{unit.carrier_lock_status}</td>
                {canViewCosts && <td className="td text-right">{formatMoney(unit.cost_price, symbol)}</td>}
                <td className="td text-right font-semibold text-emerald-300">
                  {formatMoney(unit.selling_price, symbol)}
                </td>
                <td className="td">{statusBadge(unit.status)}</td>
                <td className="td text-xs">{formatDateTime(unit.updated_at)}</td>
                {canManage && (
                  <td className="td text-right">
                    <div className="flex justify-end gap-1">
                      <button
                        className="btn-ghost !p-1"
                        title="Print label"
                        onClick={() =>
                          setLabel({
                            title: `${unit.brand} ${unit.model}`,
                            subtitle: [unit.storage, unit.color].filter(Boolean).join(' • ') || unit.condition,
                            barcode: unit.imei_1 || unit.serial_number || unit.id,
                            price: unit.selling_price,
                          })
                        }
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
                      <button
                        className="btn-ghost !p-1"
                        title="Edit"
                        onClick={() => setEditing(unit)}
                      >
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
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
        {filtered.length === 0 && (
          <p className="px-3 py-8 text-center text-xs text-slate-500">No devices match the current filters.</p>
        )}
      </div>

      <AddStockModal open={showAdd} onClose={() => setShowAdd(false)} />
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
        message={`Remove ${removing?.brand} ${removing?.model} (${removing?.imei_1 || removing?.serial_number}) from inventory?`}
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
      {label && <LabelModal open onClose={() => setLabel(null)} data={label} />}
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
    <Modal open={open} onClose={onClose} title="Add Stock — Serialized Devices" wide>
      <form onSubmit={submit} className="grid gap-4 sm:grid-cols-3">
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
        {error && <p className="text-xs text-red-300 sm:col-span-3">{error}</p>}
        <div className="flex justify-end gap-2 sm:col-span-3">
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn-primary" disabled={busy}>
            <ScanBarcode className="h-4 w-4" /> {busy ? 'Adding…' : `Add ${parsed.length || ''} Device${parsed.length === 1 ? '' : 's'}`}
          </button>
        </div>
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
        battery_health_pct: battery.trim() ? Number(battery) : null,
      });
      onClose();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open onClose={onClose} title={`Edit ${unit.brand} ${unit.model}`}>
      <form onSubmit={submit} className="grid gap-3 sm:grid-cols-2">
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
        <div className="flex items-end justify-end gap-2 sm:col-span-2">
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn-primary" disabled={busy}>
            Save
          </button>
        </div>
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
  const symbol = settings.currency_symbol;

  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [showAdd, setShowAdd] = useState(false);
  const [editing, setEditing] = useState<Product | null>(null);
  const [adjusting, setAdjusting] = useState<{ product: Product; mode: 'restock' | 'adjust' } | null>(null);
  const [label, setLabel] = useState<LabelData | null>(null);

  const products = useLiveQuery(() => db.products.orderBy('name').toArray(), [], []);

  const categoryOptions = useMemo(() => {
    const existing = new Set((products ?? []).map((p) => p.category).filter(Boolean));
    return Array.from(new Set([...ACCESSORY_CATEGORIES, ...existing])).sort();
  }, [products]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (products ?? []).filter((p) => {
      if (categoryFilter && p.category !== categoryFilter) return false;
      if (!q) return true;
      return `${p.name} ${p.sku} ${p.barcode ?? ''} ${p.category}`.toLowerCase().includes(q);
    });
  }, [products, search, categoryFilter]);

  if (products.length === 0) {
    return (
      <>
        <EmptyState
          icon={Boxes}
          title="No accessories yet"
          description="Add your first bulk accessory — chargers, cases, cables, screen guards — tracked by SKU and quantity."
          action={
            <button className="btn-primary" onClick={() => setShowAdd(true)}>
              <Plus className="h-4 w-4" /> Add Accessory
            </button>
          }
        />
        <AddAccessoryModal open={showAdd} onClose={() => setShowAdd(false)} />
      </>
    );
  }

  return (
    <div className="card">
      <div className="flex flex-wrap items-center gap-2 border-b border-navy-700 p-3">
        <input
          className="input w-72"
          placeholder="Search name / SKU / barcode…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <select className="input !w-56" value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)}>
          <option value="">All categories</option>
          {categoryOptions.map((category) => (
            <option key={category} value={category}>
              {category}
            </option>
          ))}
        </select>
        <div className="flex-1" />
        <button className="btn-primary !py-1.5 text-xs" onClick={() => setShowAdd(true)}>
          <Plus className="h-4 w-4" /> Add Accessory
        </button>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full min-w-[820px]">
          <thead>
            <tr>
              <th className="th">SKU / Barcode</th>
              <th className="th">Name</th>
              <th className="th">Compatible with</th>
              {canViewCosts && <th className="th text-right">Cost</th>}
              <th className="th text-right">Price</th>
              <th className="th text-right">Qty</th>
              <th className="th text-right">Reorder at</th>
              <th className="th" />
            </tr>
          </thead>
          <tbody>
            {filtered.map((product) => {
              const low = product.quantity_on_hand <= product.reorder_level;
              return (
                <tr key={product.id} className="hover:bg-navy-800/50">
                  <td className="td">
                    <div className="font-mono text-xs text-sky-300">{product.sku}</div>
                    {product.barcode && <div className="font-mono text-[10px] text-slate-500">{product.barcode}</div>}
                  </td>
                  <td className="td">
                    <div className="font-medium text-slate-200">{product.name}</div>
                    <div className="text-[10px] text-slate-500">{product.category}</div>
                  </td>
                  <td className="td">
                    <div className="flex max-w-64 flex-wrap gap-1">
                      {(product.compatible_models ?? []).slice(0, 3).map((model) => (
                        <span key={model} className="badge bg-navy-700 text-slate-300">
                          {model}
                        </span>
                      ))}
                      {(product.compatible_models ?? []).length > 3 && (
                        <span className="badge bg-navy-700 text-slate-400">+{(product.compatible_models ?? []).length - 3}</span>
                      )}
                    </div>
                  </td>
                  {canViewCosts && <td className="td text-right">{formatMoney(product.cost_price, symbol)}</td>}
                  <td className="td text-right font-semibold text-emerald-300">{formatMoney(product.selling_price, symbol)}</td>
                  <td className="td text-right">
                    <span className={`font-bold ${low ? 'text-red-300' : 'text-slate-200'}`}>{product.quantity_on_hand}</span>
                    {low && <span className="badge ml-1 bg-red-500/15 text-red-300">low</span>}
                  </td>
                  <td className="td text-right text-slate-500">{product.reorder_level}</td>
                  <td className="td">
                    <div className="flex justify-end gap-1">
                      <button
                        className="btn-ghost !p-1"
                        title="Print label"
                        onClick={() =>
                          setLabel({
                            title: product.name,
                            subtitle: product.category,
                            barcode: product.barcode || product.sku,
                            price: product.selling_price,
                          })
                        }
                      >
                        <Printer className="h-3.5 w-3.5" />
                      </button>
                      <button
                        className="btn-ghost !p-1 text-emerald-400"
                        title="Quick restock (+1)"
                        onClick={() =>
                          void adjustStock(product.id, 1, 'restock', settings.branch_id).then(() =>
                            toast('success', `+1 ${product.name}`),
                          )
                        }
                      >
                        <Plus className="h-4 w-4" />
                      </button>
                      {canManage && (
                        <button
                          className="btn-ghost !p-1"
                          title="Stock adjustment"
                          onClick={() => setAdjusting({ product, mode: 'adjust' })}
                        >
                          <Wrench className="h-3.5 w-3.5" />
                        </button>
                      )}
                      {canManage && (
                        <button className="btn-ghost !p-1" title="Edit" onClick={() => setEditing(product)}>
                          <Edit3 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {filtered.length === 0 && (
          <p className="px-3 py-8 text-center text-xs text-slate-500">No accessories match the current search.</p>
        )}
      </div>

      <AddAccessoryModal open={showAdd} onClose={() => setShowAdd(false)} />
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
      {label && <LabelModal open onClose={() => setLabel(null)} data={label} />}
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
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add accessory');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open={open} onClose={onClose} title="Add Accessory">
      <form onSubmit={submit} className="grid gap-3 sm:grid-cols-2">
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
            list="accessory-categories-add"
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            placeholder="Chargers"
          />
          <datalist id="accessory-categories-add">
            {ACCESSORY_CATEGORIES.map((option) => (
              <option key={option} value={option} />
            ))}
          </datalist>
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
        {error && <p className="text-xs text-red-300 sm:col-span-2">{error}</p>}
        <div className="flex justify-end gap-2 sm:col-span-2">
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn-primary" disabled={busy}>
            {busy ? 'Adding…' : 'Add Accessory'}
          </button>
        </div>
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
      });
      onClose();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open onClose={onClose} title={`Edit ${product.sku}`}>
      <form onSubmit={submit} className="grid gap-3 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <label className="label">Name</label>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div>
          <label className="label">Category</label>
          <input className="input" list="accessory-categories-edit" value={category} onChange={(e) => setCategory(e.target.value)} />
          <datalist id="accessory-categories-edit">
            {ACCESSORY_CATEGORIES.map((option) => (
              <option key={option} value={option} />
            ))}
          </datalist>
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
        <div className="flex justify-end gap-2 sm:col-span-2">
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn-primary" disabled={busy}>
            Save
          </button>
        </div>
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
    <Modal open onClose={onClose} title={`${mode === 'restock' ? 'Restock' : 'Adjust stock'} — ${product.name}`}>
      <form onSubmit={submit} className="space-y-3">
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
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn-primary" disabled={busy}>
            Apply
          </button>
        </div>
      </form>
    </Modal>
  );
}
