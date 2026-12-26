import { useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Download, KeyRound, Monitor, Moon, Palette, Printer, Save, ShieldAlert, Store, Sun, Upload, UserPlus, Users } from 'lucide-react';
import { db, exportBackup, logAudit, restoreBackup, updateSettings } from '../db/dexie';
import { api } from '../services/api';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { useSyncState } from '../context/SyncContext';
import { useTheme } from '../context/ThemeContext';
import { Modal } from '../components/Modal';
import { ReceiptView } from '../components/ReceiptView';
import { RECEIPT_WIDTH_PX, ScaledPreview } from '../components/ScaledPreview';
import { ResponsiveTable } from '../components/ResponsiveTable';
import { DEFAULT_PRINT_SETTINGS } from '../lib/types';
import type { PrintSettings, Role, Sale, StoreSettings, ThemePreference } from '../lib/types';

export function SettingsPage() {
  const [tab, setTab] = useState<'store' | 'printing' | 'users' | 'appearance' | 'retail'>('store');
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-1 rounded-lg bg-navy-800 p-1 sm:w-[44rem]">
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
          onClick={() => setTab('appearance')}
          className={`flex flex-1 items-center justify-center gap-2 rounded-md px-3 py-2 text-sm font-medium transition-colors ${
            tab === 'appearance' ? 'bg-navy-700 text-emerald-300' : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <Palette className="h-4 w-4" /> Appearance
        </button>
        <button
          onClick={() => setTab('retail')}
          className={`flex flex-1 items-center justify-center gap-2 rounded-md px-3 py-2 text-sm font-medium transition-colors ${
            tab === 'retail' ? 'bg-navy-700 text-emerald-300' : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <ShieldAlert className="h-4 w-4" /> Retail &amp; Safety
        </button>
        <button
          onClick={() => setTab('users')}
          className={`flex flex-1 items-center justify-center gap-2 rounded-md px-3 py-2 text-sm font-medium transition-colors ${
            tab === 'users' ? 'bg-navy-700 text-emerald-300' : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <Users className="h-4 w-4" /> Users &amp; PINs
        </button>
      </div>
      {tab === 'store' ? (
        <div className="space-y-4">
          <StoreSettingsForm />
          <BackupCard />
        </div>
      ) : tab === 'printing' ? (
        <PrintingSettingsForm />
      ) : tab === 'appearance' ? (
        <AppearanceForm />
      ) : tab === 'retail' ? (
        <RetailSafetyForm />
      ) : (
        <UsersManagement />
      )}
    </div>
  );
}

async function resizeToDataUrl(file: File, maxSide: number): Promise<string> {
  const dataUrl: string = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(new Error('read failed'));
    reader.readAsDataURL(file);
  });
  const image = new Image();
  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error('decode failed'));
    image.src = dataUrl;
  });
  if (Math.max(image.width, image.height) <= maxSide) return dataUrl;
  const scale = maxSide / Math.max(image.width, image.height);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(image.width * scale));
  canvas.height = Math.max(1, Math.round(image.height * scale));
  const context = canvas.getContext('2d');
  if (!context) return dataUrl;
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/png');
}

function StoreSettingsForm() {
  const { settings, refreshSettings, user } = useAuth();
  const { toast } = useToast();
  const editable = user!.role !== 'cashier';
  const [form, setForm] = useState({
    store_name: settings.store_name,
    branch_name: settings.branch_name,
    store_logo_url: settings.store_logo_url ?? '',
    tagline: settings.tagline ?? '',
    address: settings.address,
    phone: settings.phone,
    phone_secondary: settings.phone_secondary ?? '',
    email: settings.email ?? '',
    website: settings.website ?? '',
    tax_reg_no: settings.tax_reg_no ?? '',
    currency_symbol: settings.currency_symbol,
    receipt_footer: settings.receipt_footer,
    warranty_terms: settings.warranty_terms,
    google_sheet_id: settings.google_sheet_id,
  });
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);

  function set<K extends keyof typeof form>(key: K, value: string) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  async function onLogoFile(file: File | undefined) {
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'].includes(file.type)) {
      toast('error', 'Logo must be a PNG, JPG, WebP or SVG image');
      return;
    }
    try {
      if (file.type === 'image/svg+xml') {
        if (file.size > 500 * 1024) {
          toast('error', 'SVG logo must be under 500 KB');
          return;
        }
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result ?? ''));
          reader.onerror = () => reject(new Error('Could not read the file'));
          reader.readAsDataURL(file);
        });
        set('store_logo_url', dataUrl);
        return;
      }
      set('store_logo_url', await resizeToDataUrl(file, 400));
    } catch {
      toast('error', 'Could not process that image');
    }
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

  if (!editable) {
    return (
      <div className="card border-amber-500/30 bg-amber-950/40 p-5 text-sm text-amber-200">
        Store profile and branding can only be edited by the store manager or owner. Ask them to sign in to update
        these details.
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="card grid gap-4 p-5 sm:grid-cols-2">
      <div>
        <label className="label">Store name *</label>
        <input className="input" value={form.store_name} onChange={(e) => set('store_name', e.target.value)} />
      </div>
      <div>
        <label className="label">Branch name</label>
        <input className="input" value={form.branch_name} onChange={(e) => set('branch_name', e.target.value)} />
      </div>
      <div className="sm:col-span-2">
        <label className="label">Tagline / subtitle</label>
        <input
          className="input"
          value={form.tagline}
          onChange={(e) => set('tagline', e.target.value)}
          placeholder="Phones, Apple Devices & Computers"
        />
      </div>
      <div className="sm:col-span-2">
        <label className="label">Store address</label>
        <textarea
          className="input min-h-16"
          value={form.address}
          onChange={(e) => set('address', e.target.value)}
          placeholder={'Shop 12, Garrison Market,\nPort Harcourt'}
        />
      </div>
      <div>
        <label className="label">Phone number</label>
        <input className="input" value={form.phone} onChange={(e) => set('phone', e.target.value)} />
      </div>
      <div>
        <label className="label">Secondary / WhatsApp number</label>
        <input className="input" value={form.phone_secondary} onChange={(e) => set('phone_secondary', e.target.value)} />
      </div>
      <div>
        <label className="label">Email address</label>
        <input type="email" className="input" value={form.email} onChange={(e) => set('email', e.target.value)} />
      </div>
      <div>
        <label className="label">Website / social handle</label>
        <input
          className="input"
          value={form.website}
          onChange={(e) => set('website', e.target.value)}
          placeholder="@my_store or https://…"
        />
      </div>
      <div>
        <label className="label">Tax / business reg. no. (CAC, TIN)</label>
        <input className="input" value={form.tax_reg_no} onChange={(e) => set('tax_reg_no', e.target.value)} />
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
      <div className="sm:col-span-2">
        <div className="label">Store logo (PNG, JPG, WebP or SVG — resized to 400px)</div>
        <div
          className={`flex flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed p-4 sm:flex-row ${
            dragging ? 'border-emerald-400 bg-emerald-500/10' : 'border-navy-600 bg-navy-900/30'
          }`}
          onDragOver={(event) => {
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(event) => {
            event.preventDefault();
            setDragging(false);
            void onLogoFile(event.dataTransfer.files?.[0]);
          }}
        >
          {form.store_logo_url ? (
            <>
              <div className="flex flex-wrap items-center justify-center gap-2">
                <span className="text-[10px] uppercase tracking-wide text-slate-500">Dark UI</span>
                <span className="rounded-md border border-navy-600 bg-navy-900 p-1">
                  <img src={form.store_logo_url} alt="" className="h-10 object-contain" />
                </span>
                <span className="text-[10px] uppercase tracking-wide text-slate-500">Light UI</span>
                <span className="rounded-md border border-navy-600 bg-white p-1">
                  <img src={form.store_logo_url} alt="" className="h-10 object-contain" />
                </span>
                <span className="text-[10px] uppercase tracking-wide text-slate-500">Receipt</span>
                <span className="rounded-md border border-navy-600 bg-white p-1">
                  <img
                    src={form.store_logo_url}
                    alt=""
                    className="h-10 object-contain"
                    style={{ filter: 'grayscale(100%) contrast(1.4)' }}
                  />
                </span>
              </div>
              <div className="flex gap-2">
                <label className="btn-secondary cursor-pointer !py-1.5 text-xs">
                  <Upload className="h-3.5 w-3.5" /> Replace
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/svg+xml"
                    className="hidden"
                    onChange={(e) => void onLogoFile(e.target.files?.[0])}
                  />
                </label>
                <button
                  type="button"
                  className="btn-ghost !py-1.5 text-xs text-red-400"
                  onClick={() => set('store_logo_url', '')}
                >
                  Remove
                </button>
              </div>
            </>
          ) : (
            <>
              <Upload className="h-6 w-6 text-slate-500" />
              <p className="text-center text-xs text-slate-500">Drag &amp; drop a logo here, or</p>
              <label className="btn-secondary cursor-pointer !py-1.5 text-xs">
                Choose file
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/svg+xml"
                  className="hidden"
                  onChange={(e) => void onLogoFile(e.target.files?.[0])}
                />
              </label>
            </>
          )}
        </div>
        <p className="mt-1 text-xs text-slate-500">Without a logo, receipts show the store name only.</p>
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

function AppearanceForm() {
  const { preference, setPreference } = useTheme();
  const { refreshSettings } = useAuth();
  const { toast } = useToast();
  const [busy, setBusy] = useState<ThemePreference | null>(null);

  const OPTIONS: Array<{ value: ThemePreference; label: string; hint: string; icon: typeof Moon }> = [
    { value: 'dark', label: 'Dark', hint: 'Deep navy with emerald accents', icon: Moon },
    { value: 'light', label: 'Light', hint: 'Slate-white surfaces, darker emerald', icon: Sun },
    { value: 'system', label: 'System', hint: 'Follows the device theme', icon: Monitor },
  ];

  async function choose(value: ThemePreference) {
    setPreference(value);
    setBusy(value);
    try {
      await updateSettings({ theme: value });
      await refreshSettings();
      toast('success', 'Theme saved — applies on every device after sync');
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not save theme');
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="card space-y-5 p-5">
      <div>
        <h3 className="text-sm font-semibold text-slate-200">Appearance</h3>
        <p className="mt-1 text-xs text-slate-400">
          Applied instantly on this device and stored in tenant settings so every terminal follows. Printed
          receipts and barcode labels always stay black-on-white.
        </p>
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        {OPTIONS.map((option) => {
          const Icon = option.icon;
          const active = preference === option.value;
          return (
            <button
              key={option.value}
              type="button"
              onClick={() => void choose(option.value)}
              disabled={busy === option.value}
              className={`flex flex-col items-start gap-2 rounded-lg border p-4 text-left transition-colors ${
                active
                  ? 'border-emerald-500 bg-emerald-500/10'
                  : 'border-navy-600 bg-navy-800 hover:border-navy-500'
              }`}
            >
              <div className="flex w-full items-center justify-between">
                <Icon className={`h-5 w-5 ${active ? 'text-emerald-300' : 'text-slate-400'}`} />
                {active && <span className="badge bg-emerald-500/15 text-emerald-300">active</span>}
              </div>
              <span className={`text-sm font-semibold ${active ? 'text-slate-100' : 'text-slate-200'}`}>
                {option.label}
              </span>
              <span className="text-xs text-slate-400">{option.hint}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function RetailSafetyForm() {
  const { settings, refreshSettings } = useAuth();
  const { toast } = useToast();
  const [form, setForm] = useState({
    auto_lock_minutes: settings.auto_lock_minutes ?? 15,
    allow_negative_stock: settings.allow_negative_stock ?? false,
    max_cashier_discount_pct: settings.max_cashier_discount_pct ?? '',
    min_model_stock: settings.min_model_stock ?? 2,
  });
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      await updateSettings({
        auto_lock_minutes: form.auto_lock_minutes,
        allow_negative_stock: form.allow_negative_stock,
        max_cashier_discount_pct:
          form.max_cashier_discount_pct === '' ? null : Number(form.max_cashier_discount_pct),
        min_model_stock: form.min_model_stock,
      });
      await refreshSettings();
      toast('success', 'Retail & safety settings saved — will sync to the server');
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not save settings');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="card space-y-5 p-5">
      <div>
        <h3 className="text-sm font-semibold text-slate-200">Retail &amp; Safety</h3>
        <p className="mt-1 text-xs text-slate-400">
          Safeguards that protect stock accuracy and cashier accountability on every terminal in this tenant.
        </p>
      </div>

      <div className="grid gap-5 sm:grid-cols-2">
        <div>
          <label className="label">Idle auto-lock (minutes)</label>
          <input
            type="number"
            min={1}
            max={120}
            className="input"
            value={form.auto_lock_minutes}
            onChange={(e) =>
              setForm({ ...form, auto_lock_minutes: Math.min(120, Math.max(1, Number(e.target.value) || 1)) })
            }
          />
          <p className="mt-1 text-xs text-slate-500">
            Locks the POS screen after inactivity. The current cart is kept and restored after the PIN unlock.
          </p>
        </div>
        <div>
          <label className="label">Minimum serialized stock per model</label>
          <input
            type="number"
            min={0}
            max={50}
            className="input"
            value={form.min_model_stock}
            onChange={(e) =>
              setForm({ ...form, min_model_stock: Math.min(50, Math.max(0, Number(e.target.value) || 0)) })
            }
          />
          <p className="mt-1 text-xs text-slate-500">
            Default low-stock threshold for serialized devices (grouped by model + storage + branch). Can be
            overridden per model from the Low Stock &amp; Restock tab.
          </p>
        </div>
        <div>
          <label className="label">Max cashier discount (%) — blank = no limit</label>
          <input
            type="number"
            min={0}
            max={100}
            step="0.5"
            className="input"
            placeholder="e.g. 5"
            value={form.max_cashier_discount_pct}
            onChange={(e) => setForm({ ...form, max_cashier_discount_pct: e.target.value })}
          />
          <p className="mt-1 text-xs text-slate-500">
            Discounts above this (or below the item cost price) require a manager/admin PIN override and are
            recorded in the audit trail.
          </p>
        </div>
        <div className="flex items-start gap-3 sm:pt-6">
          <input
            id="allow-negative"
            type="checkbox"
            className="mt-0.5 h-4 w-4 accent-emerald-500"
            checked={form.allow_negative_stock}
            onChange={(e) => setForm({ ...form, allow_negative_stock: e.target.checked })}
          />
          <div>
            <label htmlFor="allow-negative" className="text-sm font-medium text-slate-300">
              Allow negative stock
            </label>
            <p className="mt-1 text-xs text-slate-500">
              Off by default: checkout is blocked when accessories would drop below zero. Serialized units that
              are not in stock can never be sold, regardless of this setting.
            </p>
          </div>
        </div>
      </div>

      <div className="flex justify-end border-t border-navy-700 pt-4">
        <button type="submit" className="btn-primary" disabled={busy}>
          <Save className="h-4 w-4" /> {busy ? 'Saving…' : 'Save Safety Settings'}
        </button>
      </div>
    </form>
  );
}

function BackupCard() {
  const { user, refreshSettings } = useAuth();
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [pendingRestore, setPendingRestore] = useState<File | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  async function downloadBackup() {
    setBusy(true);
    try {
      const backup = await exportBackup();
      const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `uchpos-backup-${new Date().toISOString().slice(0, 10)}.json`;
      anchor.click();
      URL.revokeObjectURL(url);
      toast('success', 'Local backup downloaded — keep it somewhere safe');
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Backup failed');
    } finally {
      setBusy(false);
    }
  }

  async function confirmRestore() {
    if (!pendingRestore) return;
    setRestoring(true);
    try {
      let parsed: unknown;
      try {
        parsed = JSON.parse(await pendingRestore.text());
      } catch {
        throw new Error('The selected file is not valid JSON');
      }
      await restoreBackup(parsed);
      await refreshSettings();
      await logAudit({
        action: 'backup_restored',
        entity_type: 'settings',
        after: { exported_at: (parsed as { exported_at?: string }).exported_at ?? '' },
        reason: 'Local data replaced from a UchPOS backup file',
        actorId: user?.id ?? 'unknown',
        actorName: user?.display_name ?? 'Unknown',
      });
      toast('success', 'Backup restored — local data replaced. Pending events will sync automatically.');
      setPendingRestore(null);
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Restore failed');
    } finally {
      setRestoring(false);
    }
  }

  return (
    <>
      <div className="card flex flex-wrap items-center gap-4 p-5">
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-semibold text-slate-200">Backup &amp; Restore</h3>
          <p className="text-xs text-slate-400">
            Downloads this device&apos;s full offline database — products, devices, sales, customers, credit accounts,
            payments, audit trail, stock movements, transfers, offline PIN profiles and the sync queue — as a JSON file.
            Restoring replaces everything on this device with the backup contents.
          </p>
        </div>
        <div className="flex gap-2">
          <button className="btn-secondary" onClick={() => void downloadBackup()} disabled={busy || restoring}>
            <Download className="h-4 w-4" /> {busy ? 'Preparing…' : 'Backup'}
          </button>
          <button
            className="btn-secondary"
            onClick={() => fileInputRef.current?.click()}
            disabled={busy || restoring}
          >
            <Upload className="h-4 w-4" /> {restoring ? 'Restoring…' : 'Restore'}
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="application/json,.json"
            className="hidden"
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) setPendingRestore(file);
              event.target.value = '';
            }}
          />
        </div>
      </div>

      <Modal
        open={pendingRestore !== null}
        onClose={() => setPendingRestore(null)}
        title="Restore backup?"
        footer={
          <div className="flex justify-end gap-2">
            <button className="btn-ghost" onClick={() => setPendingRestore(null)} disabled={restoring}>
              Cancel
            </button>
            <button className="btn-danger" onClick={() => void confirmRestore()} disabled={restoring}>
              {restoring ? 'Restoring…' : 'Replace local data'}
            </button>
          </div>
        }
      >
        <p className="text-sm text-slate-300">
          Restoring <span className="font-mono text-slate-100">{pendingRestore?.name}</span> will{' '}
          <strong className="text-amber-300">replace all local data</strong> on this device — products, sales, credit,
          audit history and the sync queue — with the contents of the backup. Your current sign-in session is kept.
        </p>
        <p className="mt-2 text-xs text-slate-500">
          Pending (unsynced) events in the backup will sync to the server on the next sync. This cannot be undone.
        </p>
      </Modal>
    </>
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
  { key: 'show_tagline', label: 'Tagline' },
  { key: 'show_address', label: 'Address' },
  { key: 'show_phone', label: 'Phone numbers' },
  { key: 'show_email', label: 'Email' },
  { key: 'show_website_or_social', label: 'Website / social handle' },
  { key: 'show_tax_reg_no', label: 'Tax / business reg. no (A4 only)' },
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
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-4">
      <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" onClick={onClose} />
      <div className="animate-sheet-up relative flex max-h-[92dvh] w-full max-w-2xl flex-col overflow-hidden rounded-t-2xl border border-navy-600 bg-navy-850 shadow-2xl sm:max-h-[92vh] sm:rounded-xl">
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
              <ScaledPreview key={index} width={RECEIPT_WIDTH_PX[format]}>
                <ReceiptView sale={TEST_SALE} format={format} settingsOverride={settingsOverride} />
              </ScaledPreview>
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

        <ResponsiveTable
          data={merged}
          columns={[
            {
              key: 'name',
              header: 'Name',
              render: (u) => (
                <span className="text-slate-200">
                  {u.display_name}
                  {u.id === user!.id && <span className="badge ml-2 bg-navy-700 text-slate-400">you</span>}
                </span>
              ),
            },
            { key: 'username', header: 'Username', nowrap: true, render: (u) => <span className="font-mono text-xs">{u.username}</span> },
            {
              key: 'role',
              header: 'Role',
              render: (u) => <span className="badge bg-navy-700 text-slate-300">{u.role.replace('_', ' ')}</span>,
            },
            {
              key: 'status',
              header: 'Status',
              nowrap: true,
              render: (u) => (
                <span className={`badge ${u.active ? 'bg-emerald-500/15 text-emerald-300' : 'bg-red-500/15 text-red-300'}`}>
                  {u.active ? 'active' : 'disabled'}
                </span>
              ),
            },
            {
              key: 'actions',
              header: '',
              align: 'right' as const,
              nowrap: true,
              render: (u) => (
                <button
                  className="btn-ghost !py-0.5 text-xs"
                  onClick={() => {
                    setEditUser(u);
                    setEditForm({ display_name: u.display_name, role: u.role, pin: '', password: '', active: u.active });
                  }}
                >
                  <KeyRound className="h-3.5 w-3.5" /> Edit / Reset PIN
                </button>
              ),
            },
          ]}
          rowKey={(u) => u.id}
          minWidth="640px"
          emptyState={<p className="py-6 text-center text-xs text-slate-500">No staff accounts cached on this terminal yet.</p>}
          mobileCard={(u) => (
            <div className="space-y-2">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <span className="text-sm font-medium text-slate-200">{u.display_name}</span>
                  {u.id === user!.id && <span className="badge ml-2 bg-navy-700 text-slate-400">you</span>}
                  <div className="mt-0.5 font-mono text-[11px] text-slate-500">{u.username}</div>
                </div>
                <span className={`badge shrink-0 ${u.active ? 'bg-emerald-500/15 text-emerald-300' : 'bg-red-500/15 text-red-300'}`}>
                  {u.active ? 'active' : 'disabled'}
                </span>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="badge bg-navy-700 text-slate-300">{u.role.replace('_', ' ')}</span>
                <button
                  className="btn-secondary !px-3 !py-1.5 text-xs"
                  onClick={() => {
                    setEditUser(u);
                    setEditForm({ display_name: u.display_name, role: u.role, pin: '', password: '', active: u.active });
                  }}
                >
                  <KeyRound className="h-3.5 w-3.5" /> Edit / Reset PIN
                </button>
              </div>
            </div>
          )}
        />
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
