import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Download, GitBranch, KeyRound, Printer, Save, Store, Upload, UserPlus, Users } from 'lucide-react';
import { db, updateSettings } from '../db/dexie';
import { api } from '../services/api';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { useSyncState } from '../context/SyncContext';
import { ReceiptView } from '../components/ReceiptView';
import { DEFAULT_PRINT_SETTINGS } from '../lib/types';
import type { Branch, PrintSettings, Role, Sale, StoreSettings } from '../lib/types';

export function SettingsPage() {
  const [tab, setTab] = useState<'store' | 'printing' | 'users' | 'branches'>('store');
  return (
    <div className="space-y-4">
      <div className="flex gap-1 rounded-lg bg-navy-800 p-1 sm:w-[40rem]">
        <button
          onClick={() => setTab('store')}
          className={`flex flex-1 items-center justify-center gap-2 rounded-md px-3 py-2 text-sm font-medium transition-colors ${
            tab === 'store' ? 'bg-navy-700 text-emerald-300' : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <Store className="h-4 w-4" /> Store
        </button>
        <button
          onClick={() => setTab('printing')}
          className={`flex flex-1 items-center justify-center gap-2 rounded-md px-3 py-2 text-sm font-medium transition-colors ${
            tab === 'printing' ? 'bg-navy-700 text-emerald-300' : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <Printer className="h-4 w-4" /> Printing &amp; Receipts
        </button>
        <button
          onClick={() => setTab('users')}
          className={`flex flex-1 items-center justify-center gap-2 rounded-md px-3 py-2 text-sm font-medium transition-colors ${
            tab === 'users' ? 'bg-navy-700 text-emerald-300' : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <Users className="h-4 w-4" /> Users &amp; PINs
        </button>
        <button
          onClick={() => setTab('branches')}
          className={`flex flex-1 items-center justify-center gap-2 rounded-md px-3 py-2 text-sm font-medium transition-colors ${
            tab === 'branches' ? 'bg-navy-700 text-emerald-300' : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <GitBranch className="h-4 w-4" /> Branches
        </button>
      </div>
      {tab === 'store' ? (
        <div className="space-y-4">
          <StoreSettingsForm />
          <BackupCard />
        </div>
      ) : tab === 'printing' ? (
        <PrintingSettingsForm />
      ) : tab === 'branches' ? (
        <BranchesSection />
      ) : (
        <UsersManagement />
      )}
    </div>
  );
}

function BranchesSection() {
  const { toast } = useToast();
  const [branches, setBranches] = useState<Branch[]>([]);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async () => {
    try {
      setBranches(await api.listBranches());
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not load branches');
    } finally {
      setLoaded(true);
    }
  }, [toast]);

  useEffect(() => {
    void load();
  }, [load]);

  const create = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    try {
      await api.createBranch(name.trim());
      setName('');
      await load();
      toast('success', 'Branch created');
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not create branch');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <form onSubmit={create} className="card flex items-end gap-3 p-5">
        <div className="flex-1">
          <label className="label">New branch name</label>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Ikeja Mall Branch" />
        </div>
        <button type="submit" className="btn-primary" disabled={busy}>
          <UserPlus className="h-4 w-4" /> Add Branch
        </button>
      </form>
      <div className="card overflow-x-auto p-0">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-navy-700 text-left text-xs uppercase tracking-wide text-slate-500">
              <th className="px-4 py-3">Branch</th>
              <th className="px-4 py-3">Code</th>
              <th className="px-4 py-3">Role</th>
              <th className="px-4 py-3">Created</th>
            </tr>
          </thead>
          <tbody>
            {loaded &&
              branches.map((branch) => (
                <tr key={branch.id} className="border-b border-navy-800/60">
                  <td className="px-4 py-3 font-medium text-slate-200">{branch.name}</td>
                  <td className="px-4 py-3 font-mono text-xs text-slate-400">{branch.branch_code}</td>
                  <td className="px-4 py-3 text-slate-400">{branch.is_main ? 'Main branch' : 'Branch'}</td>
                  <td className="px-4 py-3 text-xs text-slate-500">{branch.created_at?.slice(0, 10) ?? ''}</td>
                </tr>
              ))}
          </tbody>
        </table>
        {loaded && branches.length === 0 && (
          <p className="px-4 py-8 text-center text-sm text-slate-500">No branches yet.</p>
        )}
      </div>
    </div>
  );
}

function StoreSettingsForm() {
  const { settings, refreshSettings } = useAuth();
  const { toast } = useToast();
  const [form, setForm] = useState({
    store_name: settings.store_name,
    branch_name: settings.branch_name,
    address: settings.address,
    phone: settings.phone,
    currency_symbol: settings.currency_symbol,
    receipt_footer: settings.receipt_footer,
    warranty_terms: settings.warranty_terms,
    google_sheet_id: settings.google_sheet_id,
    logo: settings.logo,
  });
  const [busy, setBusy] = useState(false);

  function set<K extends keyof typeof form>(key: K, value: string) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  async function onLogoFile(file: File | undefined) {
    if (!file) return;
    if (file.size > 300 * 1024) {
      toast('error', 'Logo must be under 300 KB');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => set('logo', String(reader.result ?? ''));
    reader.readAsDataURL(file);
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      await updateSettings(form);
      await refreshSettings();
      toast('success', 'Settings saved — will sync to the server');
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not save settings');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="card grid gap-4 p-5 sm:grid-cols-2">
      <div>
        <label className="label">Store name</label>
        <input className="input" value={form.store_name} onChange={(e) => set('store_name', e.target.value)} />
      </div>
      <div>
        <label className="label">Branch name</label>
        <input className="input" value={form.branch_name} onChange={(e) => set('branch_name', e.target.value)} />
      </div>
      <div>
        <label className="label">Address</label>
        <input className="input" value={form.address} onChange={(e) => set('address', e.target.value)} />
      </div>
      <div>
        <label className="label">Phone</label>
        <input className="input" value={form.phone} onChange={(e) => set('phone', e.target.value)} />
      </div>
      <div>
        <label className="label">Currency symbol</label>
        <select className="input" value={form.currency_symbol} onChange={(e) => set('currency_symbol', e.target.value)}>
          <option value="₦">₦ — Nigerian Naira</option>
          <option value="$">$ — US Dollar</option>
          <option value="€">€ — Euro</option>
          <option value="£">£ — British Pound</option>
          <option value="GH₵">GH₵ — Ghana Cedi</option>
        </select>
      </div>
      <div>
        <label className="label">Store logo (PNG/JPG, max 300 KB)</label>
        <div className="flex items-center gap-3">
          {form.logo && <img src={form.logo} alt="logo" className="h-10 w-10 rounded-lg border border-navy-600 object-contain p-1" />}
          <label className="btn-secondary cursor-pointer">
            <Upload className="h-4 w-4" /> Choose file
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className="hidden"
              onChange={(e) => void onLogoFile(e.target.files?.[0])}
            />
          </label>
          {form.logo && (
            <button type="button" className="btn-ghost text-xs text-red-400" onClick={() => set('logo', '')}>
              Remove
            </button>
          )}
        </div>
      </div>
      <div className="sm:col-span-2">
        <label className="label">Receipt footer</label>
        <input
          className="input"
          value={form.receipt_footer}
          onChange={(e) => set('receipt_footer', e.target.value)}
          placeholder="Thank you for shopping with us!"
        />
      </div>
      <div className="sm:col-span-2">
        <label className="label">Warranty terms</label>
        <textarea
          className="input min-h-20"
          value={form.warranty_terms}
          onChange={(e) => set('warranty_terms', e.target.value)}
          placeholder="Warranty covers manufacturer defects only."
        />
      </div>
      <div className="sm:col-span-2">
        <label className="label">Google Sheet ID (for Google Sheets sync)</label>
        <input
          className="input"
          value={form.google_sheet_id}
          onChange={(e) => set('google_sheet_id', e.target.value)}
          placeholder="Optional — leave empty and the first export creates a sheet automatically"
        />
      </div>
      <div className="flex justify-end gap-2 sm:col-span-2">
        <button type="submit" className="btn-primary" disabled={busy}>
          <Save className="h-4 w-4" /> {busy ? 'Saving…' : 'Save Settings'}
        </button>
      </div>
    </form>
  );
}

function BackupCard() {
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);

  async function downloadBackup() {
    setBusy(true);
    try {
      const [products, serialized_units, sales, customers, stock_ledger, transfers, sync_queue, settings, meta] =
        await Promise.all([
          db.products.toArray(),
          db.serialized_units.toArray(),
          db.sales.toArray(),
          db.customers.toArray(),
          db.stock_ledger.toArray(),
          db.transfers.toArray(),
          db.sync_queue.toArray(),
          db.settings.toArray(),
          db.meta.toArray(),
        ]);
      const payload = {
        app: 'CapaPOS',
        format_version: 2,
        exported_at: new Date().toISOString(),
        products,
        serialized_units,
        sales,
        customers,
        stock_ledger,
        transfers,
        sync_queue,
        settings,
        meta,
      };
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `capapos-backup-${new Date().toISOString().slice(0, 10)}.json`;
      anchor.click();
      URL.revokeObjectURL(url);
      toast('success', 'Local backup downloaded — keep it somewhere safe');
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Backup failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card flex flex-wrap items-center gap-4 p-5">
      <div className="min-w-0 flex-1">
        <h3 className="text-sm font-semibold text-slate-200">Local Backup</h3>
        <p className="text-xs text-slate-400">
          Downloads this device&apos;s full offline database (products, devices, sales, customers, stock movements,
          transfers and the sync queue) as a JSON file. Run this before clearing browser data or replacing this
          machine.
        </p>
      </div>
      <button className="btn-secondary" onClick={() => void downloadBackup()} disabled={busy}>
        <Download className="h-4 w-4" /> {busy ? 'Preparing…' : 'Download Backup'}
      </button>
    </div>
  );
}

interface ServerUser {
  id: string;
  username: string;
  display_name: string;
  role: Role;
  active: boolean;
  created_at?: string;
}

/* ------------------------------ printing & receipts ------------------------------ */

const TEST_SALE: Sale = {
  id: 'test-print',
  receipt_no: 'TEST-0001',
  items: [
    {
      type: 'serialized',
      entity_id: 'u-test',
      name: 'iPhone 15 128GB',
      serial_or_sku: '356789012345678',
      qty: 1,
      unit_price: 520000,
      cost_price: 450000,
      warranty_months: 12,
    },
    {
      type: 'accessory',
      entity_id: 'p-test',
      name: 'Bluetooth Speaker X10',
      serial_or_sku: 'ACC-0001',
      qty: 2,
      unit_price: 22000,
      cost_price: 15000,
    },
  ],
  subtotal: 564000,
  discount_type: 'none',
  discount_value: 0,
  discount_amount: 0,
  total: 564000,
  payments: [{ method: 'Cash', amount: 564000 }],
  sold_by: 'test',
  sold_by_name: 'Test Cashier',
  branch_id: 'MAIN',
  status: 'completed',
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
};

const PRINT_TOGGLES: Array<{ key: keyof PrintSettings; label: string }> = [
  { key: 'show_logo', label: 'Store logo' },
  { key: 'show_cashier_name', label: 'Cashier name' },
  { key: 'show_customer_info', label: 'Customer info' },
  { key: 'show_imei_and_serial', label: 'IMEI / serial numbers' },
  { key: 'show_warranty_terms', label: 'Warranty terms' },
  { key: 'show_qr_code', label: 'QR code' },
  { key: 'show_trade_in_details', label: 'Trade-in / swap details' },
  { key: 'show_signature_line', label: 'Signature line (A4 only)' },
];

function PrintingSettingsForm() {
  const { settings, refreshSettings } = useAuth();
  const { toast } = useToast();
  const [form, setForm] = useState<PrintSettings>({ ...DEFAULT_PRINT_SETTINGS, ...(settings.print ?? {}) });
  const [busy, setBusy] = useState(false);
  const [showTest, setShowTest] = useState(false);

  function set<K extends keyof PrintSettings>(key: K, value: PrintSettings[K]) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      await updateSettings({ print: { ...form } });
      await refreshSettings();
      toast('success', 'Print settings saved — will sync to the server');
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not save print settings');
    } finally {
      setBusy(false);
    }
  }

  const previewSettings = { ...settings, print: { ...form } };

  return (
    <form onSubmit={submit} className="card space-y-5 p-5">
      <div className="grid gap-4 sm:grid-cols-3">
        <div>
          <label className="label">Default receipt format</label>
          <select className="input" value={form.format} onChange={(e) => set('format', e.target.value as PrintSettings['format'])}>
            <option value="thermal_58mm">Thermal 58mm (stacked)</option>
            <option value="thermal_80mm">Thermal 80mm</option>
            <option value="invoice_a4">Invoice A4 (formal)</option>
          </select>
        </div>
        <div>
          <label className="label">Print copies</label>
          <input
            type="number"
            min={1}
            max={5}
            className="input"
            value={form.copies}
            onChange={(e) => set('copies', Math.min(5, Math.max(1, Number(e.target.value) || 1)))}
          />
        </div>
        <div>
          <label className="label">Font scale</label>
          <select className="input" value={form.font_scale} onChange={(e) => set('font_scale', e.target.value as PrintSettings['font_scale'])}>
            <option value="Compact">Compact</option>
            <option value="Normal">Normal</option>
            <option value="Large">Large</option>
          </select>
        </div>
        <div>
          <label className="label">Margin (mm)</label>
          <input
            type="number"
            min={0}
            max={20}
            className="input"
            value={form.margin_mm}
            onChange={(e) => set('margin_mm', Math.min(20, Math.max(0, Number(e.target.value) || 0)))}
          />
        </div>
        <div className="sm:col-span-2">
          <label className="label">Header subtitle</label>
          <input
            className="input"
            value={form.header_subtitle}
            onChange={(e) => set('header_subtitle', e.target.value)}
            placeholder="e.g. Authorized dealer of Apple, Samsung & accessories"
          />
        </div>
      </div>

      <label className="flex cursor-pointer items-center gap-2 text-sm text-slate-300">
        <input
          type="checkbox"
          className="h-4 w-4 accent-emerald-500"
          checked={form.auto_print}
          onChange={(e) => set('auto_print', e.target.checked)}
        />
        Automatically open the print dialog after checkout
      </label>

      <div>
        <div className="label">Receipt content</div>
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {PRINT_TOGGLES.map((toggle) => (
            <label key={toggle.key} className="flex cursor-pointer items-center gap-2 text-sm text-slate-300">
              <input
                type="checkbox"
                className="h-4 w-4 accent-emerald-500"
                checked={form[toggle.key] as boolean}
                onChange={(e) => set(toggle.key, e.target.checked as never)}
              />
              {toggle.label}
            </label>
          ))}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3 border-t border-navy-700 pt-4">
        <button type="submit" className="btn-primary" disabled={busy}>
          <Save className="h-4 w-4" /> {busy ? 'Saving…' : 'Save Print Settings'}
        </button>
        <button type="button" className="btn-secondary" onClick={() => setShowTest(true)}>
          <Printer className="h-4 w-4" /> Print Test Receipt
        </button>
        <span className="text-xs text-slate-500">Test prints use the current form values — no save needed.</span>
      </div>

      {showTest && <TestReceiptModal settingsOverride={previewSettings} onClose={() => setShowTest(false)} />}
    </form>
  );
}

function TestReceiptModal({ settingsOverride, onClose }: { settingsOverride: StoreSettings; onClose: () => void }) {
  const [format, setFormat] = useState<PrintSettings['format']>(settingsOverride.print.format);
  const [copies, setCopies] = useState(1);

  const printNow = () => {
    setCopies(settingsOverride.print.copies);
    setTimeout(() => {
      window.print();
      setCopies(1);
    }, 200);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" onClick={onClose} />
      <div className="relative flex max-h-[92vh] w-full max-w-2xl flex-col rounded-xl border border-navy-600 bg-navy-850 shadow-2xl">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-navy-700 px-5 py-3">
          <h2 className="text-sm font-semibold text-slate-100">Test Receipt</h2>
          <div className="flex items-center gap-2">
            <select className="input !w-auto !py-1 text-xs" value={format} onChange={(e) => setFormat(e.target.value as PrintSettings['format'])}>
              <option value="thermal_58mm">58mm</option>
              <option value="thermal_80mm">80mm</option>
              <option value="invoice_a4">A4</option>
            </select>
            <button className="btn-primary !px-3 !py-1.5 text-xs" onClick={printNow}>
              <Printer className="h-3.5 w-3.5" /> Print{copies > 1 ? ` ×${copies}` : ''}
            </button>
            <button onClick={onClose} className="text-slate-500 hover:text-slate-200" aria-label="Close">
              ×
            </button>
          </div>
        </div>
        <div className="flex-1 overflow-y-auto bg-navy-800/40 p-5">
          <div id="receipt-print-area" className="mx-auto space-y-4">
            {Array.from({ length: copies }).map((_, index) => (
              <ReceiptView key={index} sale={TEST_SALE} format={format} settingsOverride={settingsOverride} />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

function UsersManagement() {
  const { user } = useAuth();
  const { toast } = useToast();
  const syncState = useSyncState();
  const [busy, setBusy] = useState(false);
  const [showAdd, setShowAdd] = useState(false);
  const [addForm, setAddForm] = useState({ username: '', display_name: '', role: 'cashier' as Role, password: '', pin: '' });
  const [editUser, setEditUser] = useState<ServerUser | null>(null);
  const [editForm, setEditForm] = useState({ display_name: '', role: 'cashier' as Role, pin: '', password: '', active: true });

  const localUsers = useLiveQuery(() => db.users_offline.orderBy('display_name').toArray(), [], []);

  const merged = useMemo<ServerUser[]>(() => {
    return (localUsers ?? []).map((u) => ({ id: u.id, username: u.username, display_name: u.display_name, role: u.role, active: true }));
  }, [localUsers]);

  async function createUser(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      await api.createUser(addForm);
      toast('success', `User ${addForm.username} created`);
      setAddForm({ username: '', display_name: '', role: 'cashier', password: '', pin: '' });
      setShowAdd(false);
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not create user');
    } finally {
      setBusy(false);
    }
  }

  async function saveEdit(event: React.FormEvent) {
    event.preventDefault();
    if (!editUser) return;
    setBusy(true);
    try {
      await api.updateUser(editUser.id, {
        display_name: editForm.display_name,
        role: editForm.role,
        pin: editForm.pin || undefined,
        password: editForm.password || undefined,
        active: editForm.active,
      });
      toast('success', 'User updated');
      setEditUser(null);
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not update user');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      {!syncState.online && (
        <p className="rounded-lg border border-amber-500/30 bg-amber-950/50 px-4 py-3 text-xs text-amber-300">
          User management requires an internet connection. New users and PIN changes only take effect offline after
          the affected staff member logs in online once.
        </p>
      )}

      <div className="card p-5">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-200">Staff Accounts</h2>
          <button className="btn-primary !py-1.5 text-xs" onClick={() => setShowAdd(true)} disabled={!syncState.online}>
            <UserPlus className="h-4 w-4" /> Add User
          </button>
        </div>

        <table className="w-full">
          <thead>
            <tr>
              <th className="th">Name</th>
              <th className="th">Username</th>
              <th className="th">Role</th>
              <th className="th">Status</th>
              <th className="th" />
            </tr>
          </thead>
          <tbody>
            {merged.map((u) => (
              <tr key={u.id} className="hover:bg-navy-800/50">
                <td className="td">
                  <span className="text-slate-200">{u.display_name}</span>
                  {u.id === user!.id && <span className="badge ml-2 bg-navy-700 text-slate-400">you</span>}
                </td>
                <td className="td font-mono text-xs">{u.username}</td>
                <td className="td">
                  <span className="badge bg-navy-700 text-slate-300">{u.role.replace('_', ' ')}</span>
                </td>
                <td className="td">
                  <span className={`badge ${u.active ? 'bg-emerald-500/15 text-emerald-300' : 'bg-red-500/15 text-red-300'}`}>
                    {u.active ? 'active' : 'disabled'}
                  </span>
                </td>
                <td className="td text-right">
                  <button
                    className="btn-ghost !py-0.5 text-xs"
                    onClick={() => {
                      setEditUser(u);
                      setEditForm({ display_name: u.display_name, role: u.role, pin: '', password: '', active: u.active });
                    }}
                  >
                    <KeyRound className="h-3.5 w-3.5" /> Edit / Reset PIN
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {merged.length === 0 && <p className="py-6 text-center text-xs text-slate-500">No staff accounts cached on this terminal yet.</p>}
      </div>

      {showAdd && (
        <div className="card p-5">
          <h2 className="mb-4 text-sm font-semibold text-slate-200">New Staff Account</h2>
          <form onSubmit={createUser} className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="label">Username</label>
              <input className="input" value={addForm.username} onChange={(e) => setAddForm({ ...addForm, username: e.target.value })} required />
            </div>
            <div>
              <label className="label">Display name</label>
              <input className="input" value={addForm.display_name} onChange={(e) => setAddForm({ ...addForm, display_name: e.target.value })} required />
            </div>
            <div>
              <label className="label">Role</label>
              <select className="input" value={addForm.role} onChange={(e) => setAddForm({ ...addForm, role: e.target.value as Role })}>
                <option value="cashier">Cashier</option>
                <option value="store_manager">Store Manager</option>
                <option value="owner_admin">Owner Admin</option>
              </select>
            </div>
            <div>
              <label className="label">Password (min 6 chars)</label>
              <input type="password" className="input" value={addForm.password} onChange={(e) => setAddForm({ ...addForm, password: e.target.value })} required minLength={6} />
            </div>
            <div>
              <label className="label">PIN (4–6 digits, for offline unlock)</label>
              <input
                type="password"
                inputMode="numeric"
                maxLength={6}
                className="input font-mono"
                value={addForm.pin}
                onChange={(e) => setAddForm({ ...addForm, pin: e.target.value.replace(/\D/g, '').slice(0, 6) })}
                required
              />
            </div>
            <div className="flex items-end justify-end gap-2">
              <button type="button" className="btn-secondary" onClick={() => setShowAdd(false)}>
                Cancel
              </button>
              <button type="submit" className="btn-primary" disabled={busy}>
                {busy ? 'Creating…' : 'Create User'}
              </button>
            </div>
          </form>
        </div>
      )}

      {editUser && (
        <div className="card p-5">
          <h2 className="mb-4 text-sm font-semibold text-slate-200">
            Edit {editUser.username}
          </h2>
          <form onSubmit={saveEdit} className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="label">Display name</label>
              <input className="input" value={editForm.display_name} onChange={(e) => setEditForm({ ...editForm, display_name: e.target.value })} />
            </div>
            <div>
              <label className="label">Role</label>
              <select className="input" value={editForm.role} onChange={(e) => setEditForm({ ...editForm, role: e.target.value as Role })}>
                <option value="cashier">Cashier</option>
                <option value="store_manager">Store Manager</option>
                <option value="owner_admin">Owner Admin</option>
              </select>
            </div>
            <div>
              <label className="label">Reset PIN (leave blank to keep)</label>
              <input
                type="password"
                inputMode="numeric"
                maxLength={6}
                className="input font-mono"
                value={editForm.pin}
                onChange={(e) => setEditForm({ ...editForm, pin: e.target.value.replace(/\D/g, '').slice(0, 6) })}
              />
            </div>
            <div>
              <label className="label">Reset password (leave blank to keep)</label>
              <input type="password" className="input" value={editForm.password} onChange={(e) => setEditForm({ ...editForm, password: e.target.value })} />
            </div>
            <div className="flex items-center gap-2">
              <input
                id="edit-active"
                type="checkbox"
                checked={editForm.active}
                onChange={(e) => setEditForm({ ...editForm, active: e.target.checked })}
                disabled={editUser.id === user!.id}
              />
              <label htmlFor="edit-active" className="text-sm text-slate-300">
                Account active
              </label>
            </div>
            <div className="flex items-end justify-end gap-2">
              <button type="button" className="btn-secondary" onClick={() => setEditUser(null)}>
                Cancel
              </button>
              <button type="submit" className="btn-primary" disabled={busy}>
                {busy ? 'Saving…' : 'Save Changes'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
