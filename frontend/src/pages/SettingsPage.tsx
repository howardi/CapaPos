import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { Camera, CreditCard, Download, Eraser, FileUp, Hash, KeyRound, LayoutTemplate, LogOut, Monitor, Moon, Palette, Percent, Power, Printer, Save, ShieldAlert, ShieldCheck, Smartphone, Store, Sun, Tags, Trash2, Upload, UserPlus, Users } from 'lucide-react';
import { db, cacheUserAvatar, exportBackup, listCachedAuthProfiles, logAudit, restoreBackup, updateSettings } from '../db/dexie';
import { AVATAR_BUDGET, compressImageToDataUrl } from '../lib/images';
import { CUSTOMER_TYPES, defaultPosCustomerTypes, posVisibleCustomerTypes } from '../lib/customerTypes';
import { DEFAULT_AUTO_LOCK_MINUTES, autoLockOptions } from '../lib/autoLock';
import { BANK_CURRENCIES, BANK_CURRENCY_META, bankCurrencyOf } from '../lib/bankCurrency';
import { IMPORT_KINDS, downloadTemplate, type ImportKind } from '../lib/dataImport';
import { mayWipeDeviceCache, wipeLossWarning } from '../lib/signOutGuard';
import { formatDateTime, uuid } from '../lib/utils';
import { api } from '../services/api';
import { dialCodeForCurrency } from '../lib/whatsapp';
import { useAuth } from '../context/AuthContext';
import { useSubscription } from '../context/SubscriptionContext';
import { useToast } from '../context/ToastContext';
import { useSyncCounts, useSyncState } from '../context/SyncContext';
import { useTheme } from '../context/ThemeContext';
import { Modal } from '../components/Modal';
import { PasswordField } from '../components/PasswordField';
import { UserAvatar } from '../components/UserAvatar';
import { DataImportModal } from '../components/DataImportModal';
import { ReceiptView } from '../components/ReceiptView';
import { RECEIPT_WIDTH_PX, ScaledPreview } from '../components/ScaledPreview';
import { ResponsiveTable } from '../components/ResponsiveTable';
import { SubscriptionPage } from './SubscriptionPage';
import { DEFAULT_PRINT_SETTINGS, CURRENCIES } from '../lib/types';
import type { AuthCacheEntry, BankAccount, CommissionRule, PrintSettings, ReceiptPaperSize, ReceiptTemplate, Role, Sale, StoreSettings, ThemePreference } from '../lib/types';

type SettingsTab = 'store' | 'printing' | 'templates' | 'users' | 'appearance' | 'retail' | 'customers' | 'billing';

const SETTINGS_TABS: Array<{ id: SettingsTab; label: string; Icon: typeof Store }> = [
  { id: 'store', label: 'Store', Icon: Store },
  { id: 'printing', label: 'Printing & Receipts', Icon: Printer },
  { id: 'templates', label: 'Templates', Icon: LayoutTemplate },
  { id: 'appearance', label: 'Appearance', Icon: Palette },
  { id: 'retail', label: 'Retail & Safety', Icon: ShieldAlert },
  { id: 'customers', label: 'Customer Types', Icon: Tags },
  { id: 'users', label: 'Staff & Commissions', Icon: Users },
  { id: 'billing', label: 'Subscription', Icon: CreditCard },
];

export function SettingsPage() {
  const [tab, setTab] = useState<SettingsTab>('store');
  return (
    <div className="space-y-4">
      <div className="no-scrollbar flex w-full items-center gap-1 overflow-x-auto whitespace-nowrap rounded-lg bg-navy-800 p-1 sm:w-max sm:max-w-full">
        {SETTINGS_TABS.map(({ id, label, Icon }) => (
          <button
            key={id}
            onClick={() => setTab(id)}
            aria-current={tab === id ? 'page' : undefined}
            className={`inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
              tab === id ? 'bg-navy-700 text-emerald-300' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Icon className="h-4 w-4 shrink-0" /> {label}
          </button>
        ))}
      </div>
      {tab === 'store' ? (
        <div className="space-y-4">
          <ProfileCard />
          <StoreSettingsForm />
          <DeviceAuthCard />
          <DataImportCard />
          <BackupCard />
        </div>
      ) : tab === 'printing' ? (
        <PrintingSettingsForm />
      ) : tab === 'templates' ? (
        <ReceiptTemplatesForm />
      ) : tab === 'appearance' ? (
        <AppearanceForm />
      ) : tab === 'retail' ? (
        <RetailSafetyForm />
      ) : tab === 'customers' ? (
        <CustomerTypesForm />
      ) : tab === 'billing' ? (
        <SubscriptionPage />
      ) : (
        <div className="space-y-4">
          <UsersManagement />
          <CommissionRulesCard />
        </div>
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

/**
 * The signed-in operator's own picture. It is stored on the user row rather than in the sync
 * outbox, so the server has to be reached to change it — an offline till sees initials and a clear
 * message instead of a photo that would silently disagree with every other device.
 */
function ProfileCard() {
  const { user, applyProfile } = useAuth();
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);

  async function saveAvatar(avatarUrl: string | null) {
    if (!user) return;
    setBusy(true);
    try {
      const next = await api.updateProfile({ avatar_url: avatarUrl });
      await cacheUserAvatar(next.id, next.avatar_url ?? '');
      applyProfile(next);
      toast('success', avatarUrl ? 'Profile photo saved' : 'Profile photo removed');
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not save your photo');
    } finally {
      setBusy(false);
    }
  }

  async function onFile(file?: File) {
    if (!file) return;
    if (!navigator.onLine) {
      toast('warning', 'A profile photo needs a connection — nothing was changed on this till');
      return;
    }
    try {
      await saveAvatar(await compressImageToDataUrl(file, AVATAR_BUDGET));
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not read that image');
    }
  }

  if (!user) return null;

  return (
    <div className="card p-5">
      <h3 className="mb-4 flex items-center gap-2 text-sm font-semibold text-slate-200">
        <Camera className="h-4 w-4" /> Your Profile
      </h3>
      <div className="flex flex-wrap items-center gap-4">
        <UserAvatar name={user.display_name} avatarUrl={user.avatar_url} className="h-14 w-14 text-base" />
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-semibold text-slate-100">{user.display_name}</div>
          <div className="truncate text-xs text-slate-500">
            {user.role.replace(/_/g, ' ')} · @{user.username}
          </div>
        </div>
        <div className="flex gap-2">
          <label className="btn-secondary cursor-pointer !py-1.5 text-xs">
            <Upload className="h-3.5 w-3.5" /> {user.avatar_url ? 'Change photo' : 'Upload photo'}
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className="hidden"
              onChange={(e) => void onFile(e.target.files?.[0])}
            />
          </label>
          {user.avatar_url && (
            <button
              type="button"
              className="btn-ghost !py-1.5 text-xs text-red-400"
              disabled={busy}
              onClick={() => void saveAvatar(null)}
            >
              <Trash2 className="h-3.5 w-3.5" /> Remove
            </button>
          )}
        </div>
      </div>
      <p className="mt-3 text-xs text-slate-500">
        Shown to your staff on this till. Resized to 160px and kept under 40KB so it still syncs.
      </p>
    </div>
  );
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
    currency_code: settings.currency_code ?? 'NGN',
    currency_symbol: settings.currency_symbol,
    currency_decimal_places: settings.currency_decimal_places ?? 2,
    dial_code: settings.dial_code ?? '',
    bank_accounts: settings.bank_accounts ?? [],
    receipt_footer: settings.receipt_footer,
    warranty_terms: settings.warranty_terms,
    google_sheet_id: settings.google_sheet_id,
    webhook_url: settings.webhook_url ?? '',
  });
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);

  function set<K extends keyof typeof form>(key: K, value: string | number) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  function onCurrencySelect(code: string) {
    if (code === 'custom') {
      set('currency_code', 'custom');
      return;
    }
    const def = CURRENCIES.find((c) => c.code === code);
    if (!def) return;
    setForm((current) => ({
      ...current,
      currency_code: def.code,
      currency_symbol: def.symbol,
      currency_decimal_places: def.decimal_places,
      dial_code: dialCodeForCurrency(def.code) || current.dial_code,
    }));
  }

  function updateAccount(id: string, patch: Partial<BankAccount>) {
    setForm((current) => {
      const next = current.bank_accounts.map((account) => (account.id === id ? { ...account, ...patch } : account));
      const target = next.find((account) => account.id === id);
      const touchesDefault = patch.is_default !== undefined || patch.currency !== undefined;
      if (!target || !target.is_default || !touchesDefault) return { ...current, bank_accounts: next };
      // One default per currency, so a dollar account cannot silently outrank the naira one.
      const currency = bankCurrencyOf(target);
      return {
        ...current,
        bank_accounts: next.map((account) =>
          account.id === id || bankCurrencyOf(account) !== currency ? account : { ...account, is_default: false },
        ),
      };
    });
  }

  function addAccount() {
    setForm((current) => ({
      ...current,
      bank_accounts: [
        ...current.bank_accounts,
        {
          id: uuid(),
          bank_name: '',
          account_name: '',
          account_number: '',
          is_default: current.bank_accounts.length === 0,
          show_on_receipt: true,
          currency: 'NGN',
          swift_code: '',
        },
      ],
    }));
  }

  function removeAccount(id: string) {
    setForm((current) => ({ ...current, bank_accounts: current.bank_accounts.filter((account) => account.id !== id) }));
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
        <label className="label">Currency</label>
        <select className="input" value={form.currency_code} onChange={(e) => onCurrencySelect(e.target.value)}>
          {CURRENCIES.map((currency) => (
            <option key={currency.code} value={currency.code}>
              {currency.symbol} {currency.code} — {currency.name}
            </option>
          ))}
          <option value="custom">Custom currency…</option>
        </select>
      </div>
      <div>
        <label className="label">Country dial code</label>
        <input
          className="input"
          value={form.dial_code}
          onChange={(e) => set('dial_code', e.target.value.replace(/[^\d]/g, '').slice(0, 5))}
          placeholder="e.g. 234, 1, 44, 233"
          inputMode="numeric"
        />
        <p className="mt-1 text-[11px] leading-snug text-slate-500">
          Used only when a number is typed in local form (0803…, 020…) — WhatsApp links get this code in front of
          it. Choosing a currency fills it in automatically; numbers saved with their own +code are never changed.
        </p>
      </div>
      {form.currency_code === 'custom' && (
        <div className="grid grid-cols-2 gap-3 sm:col-span-2">
          <div>
            <label className="label">Custom symbol</label>
            <input
              className="input"
              value={form.currency_symbol}
              onChange={(e) => set('currency_symbol', e.target.value)}
              placeholder="e.g. C$"
            />
          </div>
          <div>
            <label className="label">Decimal places</label>
            <select
              className="input"
              value={form.currency_decimal_places}
              onChange={(e) => set('currency_decimal_places', Number(e.target.value))}
            >
              <option value={0}>0 — whole units</option>
              <option value={2}>2 — cents / kobo</option>
            </select>
          </div>
        </div>
      )}
      <div className="sm:col-span-2">
        <div className="label">Bank account details (shown on receipts)</div>
        <div className="space-y-3">
          {form.bank_accounts.map((account) => (
            <div key={account.id} className="rounded-lg border border-navy-600 p-3">
              <div className="mb-2 flex items-center gap-2">
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase ${
                    bankCurrencyOf(account) === 'USD'
                      ? 'bg-sky-500/20 text-sky-300'
                      : 'bg-emerald-500/20 text-emerald-300'
                  }`}
                >
                  {bankCurrencyOf(account)}
                </span>
                <span className="truncate text-xs text-slate-400">
                  {account.bank_name.trim() || 'Untitled account'}
                </span>
              </div>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <div>
                  <label className="label">Bank name</label>
                  <input
                    className="input"
                    value={account.bank_name}
                    onChange={(e) => updateAccount(account.id, { bank_name: e.target.value })}
                    placeholder="e.g. GTBank"
                  />
                </div>
                <div>
                  <label className="label">Account name</label>
                  <input
                    className="input"
                    value={account.account_name}
                    onChange={(e) => updateAccount(account.id, { account_name: e.target.value })}
                  />
                </div>
                <div>
                  <label className="label">Account number</label>
                  <input
                    className="input"
                    value={account.account_number}
                    onChange={(e) => updateAccount(account.id, { account_number: e.target.value })}
                  />
                </div>
                <div>
                  <label className="label">Currency</label>
                  <select
                    className="input"
                    value={bankCurrencyOf(account)}
                    onChange={(e) => updateAccount(account.id, { currency: e.target.value as BankAccount['currency'] })}
                  >
                    {BANK_CURRENCIES.map((code) => (
                      <option key={code} value={code}>
                        {BANK_CURRENCY_META[code].label}
                      </option>
                    ))}
                  </select>
                </div>
                {bankCurrencyOf(account) === 'USD' && (
                  <div className="sm:col-span-2 lg:col-span-4">
                    <label className="label">SWIFT / Routing code (optional)</label>
                    <input
                      className="input"
                      value={account.swift_code ?? ''}
                      maxLength={32}
                      onChange={(e) => updateAccount(account.id, { swift_code: e.target.value })}
                      placeholder="e.g. GTBINGLA"
                    />
                  </div>
                )}
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-4">
                <label className="flex cursor-pointer items-center gap-2 text-sm text-slate-300">
                  <input
                    type="checkbox"
                    className="h-4 w-4 accent-emerald-500"
                    checked={account.is_default}
                    onChange={(e) => updateAccount(account.id, { is_default: e.target.checked })}
                  />
                  Default {bankCurrencyOf(account)} account
                </label>
                <label className="flex cursor-pointer items-center gap-2 text-sm text-slate-300">
                  <input
                    type="checkbox"
                    className="h-4 w-4 accent-emerald-500"
                    checked={account.show_on_receipt}
                    onChange={(e) => updateAccount(account.id, { show_on_receipt: e.target.checked })}
                  />
                  Show on receipts
                </label>
                <button
                  type="button"
                  className="btn-ghost ml-auto flex items-center gap-1 !px-2 !py-1 text-xs text-red-300 hover:text-red-200"
                  onClick={() => removeAccount(account.id)}
                >
                  <Trash2 className="h-3.5 w-3.5" /> Remove
                </button>
              </div>
            </div>
          ))}
          <button type="button" className="btn-secondary !py-1.5 text-xs" onClick={addAccount}>
            + Add bank account
          </button>
        </div>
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
      <div className="sm:col-span-2">
        <label className="label">Receipt webhook URL</label>
        <input
          className="input"
          type="url"
          value={form.webhook_url}
          onChange={(e) => set('webhook_url', e.target.value)}
          placeholder="Optional — https://your-app.example/receipts"
        />
        <p className="mt-1 text-xs text-slate-500">
          Get a JSON ping whenever a buyer downloads or signs their receipt on the public page: event, receipt number,
          branch, timestamp, download count and the signed name. It must be a public <span className="font-mono">https://</span>
          address — the server refuses local, private and internal hosts, gives up after 3 seconds and never lets a slow
          endpoint hold up your customer.
        </p>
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
    auto_lock_minutes: settings.auto_lock_minutes ?? DEFAULT_AUTO_LOCK_MINUTES,
    allow_negative_stock: settings.allow_negative_stock ?? false,
    max_cashier_discount_pct: settings.max_cashier_discount_pct ?? '',
    shift_variance_pin_threshold: settings.shift_variance_pin_threshold ?? '',
    min_model_stock: settings.min_model_stock ?? 2,
    vendor_credit_cashier_visible: settings.vendor_credit_cashier_visible ?? true,
    vendor_credit_hide_financials: settings.vendor_credit_hide_financials ?? true,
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
        shift_variance_pin_threshold:
          form.shift_variance_pin_threshold === '' ? null : Number(form.shift_variance_pin_threshold),
        min_model_stock: form.min_model_stock,
        vendor_credit_cashier_visible: form.vendor_credit_cashier_visible,
        vendor_credit_hide_financials: form.vendor_credit_hide_financials,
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
          <label className="label">Idle auto-lock</label>
          <select
            className="input"
            value={form.auto_lock_minutes}
            onChange={(e) => setForm({ ...form, auto_lock_minutes: Number(e.target.value) })}
          >
            {autoLockOptions(form.auto_lock_minutes).map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          <p className="mt-1 text-xs text-slate-500">
            Locks the terminal on any screen after this much inactivity. A half-built POS cart is kept and
            restored after the PIN unlock.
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
        <div>
          <label className="label">Shift variance needing a PIN — blank = note only</label>
          <input
            type="number"
            min={0}
            step="0.01"
            className="input"
            placeholder="e.g. 500"
            value={form.shift_variance_pin_threshold}
            onChange={(e) => setForm({ ...form, shift_variance_pin_threshold: e.target.value })}
          />
          <p className="mt-1 text-xs text-slate-500">
            Cash amount. Closing a drawer over or short by at least this much needs a manager/admin PIN on top of
            the discrepancy note; a closed drawer is locked and cannot be re-counted.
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
        <div className="flex items-start gap-3">
          <input
            id="vc-cashier-visible"
            type="checkbox"
            className="mt-0.5 h-4 w-4 accent-emerald-500"
            checked={form.vendor_credit_cashier_visible}
            onChange={(e) => setForm({ ...form, vendor_credit_cashier_visible: e.target.checked })}
          />
          <div>
            <label htmlFor="vc-cashier-visible" className="text-sm font-medium text-slate-300">
              Cashiers can view the Vendor Credit tab
            </label>
            <p className="mt-1 text-xs text-slate-500">
              Cashiers can look up vendor records, but only managers/admins can record items collected, mark
              returns or export — those actions change stock.
            </p>
          </div>
        </div>
        <div className="flex items-start gap-3">
          <input
            id="vc-hide-financials"
            type="checkbox"
            className="mt-0.5 h-4 w-4 accent-emerald-500"
            checked={form.vendor_credit_hide_financials}
            onChange={(e) => setForm({ ...form, vendor_credit_hide_financials: e.target.checked })}
          />
          <div>
            <label htmlFor="vc-hide-financials" className="text-sm font-medium text-slate-300">
              Hide vendor balances from cashiers
            </label>
            <p className="mt-1 text-xs text-slate-500">
              When on, cashiers cannot see amounts paid, net balances or item values on vendor credit records.
              Managers and admins always see full details.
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

function CustomerTypesForm() {
  const { settings, refreshSettings, user } = useAuth();
  const { toast } = useToast();
  const canManage = user!.role === 'owner_admin';
  const [visible, setVisible] = useState<Record<string, boolean>>(() => ({
    ...defaultPosCustomerTypes(),
    ...(settings.customer_types ?? {}),
  }));
  const [wholesaleMargin, setWholesaleMargin] = useState(String(settings.wholesale_margin_pct ?? 15));
  const [dispatchFee, setDispatchFee] = useState(String(settings.dispatch_fee_default ?? 0));
  const [busy, setBusy] = useState(false);

  const enabledCount = CUSTOMER_TYPES.filter((t) => visible[t.value] !== false).length;

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      const nextTypes = Object.fromEntries(
        CUSTOMER_TYPES.map((t) => [t.value, visible[t.value] !== false]),
      ) as StoreSettings['customer_types'];
      await updateSettings({
        customer_types: nextTypes,
        wholesale_margin_pct: Math.min(100, Math.max(0, Number(wholesaleMargin) || 0)),
        dispatch_fee_default: Math.max(0, Number(dispatchFee) || 0),
      });
      await logAudit({
        action: 'customer_types_updated',
        entity_type: 'settings',
        entity_id: settings.id,
        before: {
          visible: posVisibleCustomerTypes(settings),
          wholesale_margin_pct: settings.wholesale_margin_pct ?? 15,
          dispatch_fee_default: settings.dispatch_fee_default ?? 0,
        },
        after: {
          visible: Object.entries(nextTypes ?? {})
            .filter(([, on]) => on)
            .map(([name]) => name),
          wholesale_margin_pct: Number(wholesaleMargin) || 0,
          dispatch_fee_default: Number(dispatchFee) || 0,
        },
        actorId: user!.id,
        actorName: user!.display_name,
      });
      await refreshSettings();
      toast('success', 'Customer type rules saved — POS picks them up immediately');
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not save customer type settings');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="card space-y-5 p-5">
      <div>
        <h3 className="text-sm font-semibold text-slate-200">Customer Types &amp; Pricing Rules</h3>
        <p className="mt-1 text-xs text-slate-400">
          Choose which buyer types cashiers can pick at the counter, and how each one prices. Hidden types stay on
          existing customer records — they just stop appearing as POS shortcuts.
        </p>
        {!canManage && (
          <p className="badge mt-2 bg-amber-500/15 text-amber-300">
            <ShieldAlert className="h-3 w-3" /> Only the store owner can change these rules
          </p>
        )}
      </div>

      <div className="grid gap-5 sm:grid-cols-2">
        <div>
          <label className="label">Wholesale margin over cost (%)</label>
          <input
            type="number"
            min={0}
            max={100}
            step="0.5"
            className="input"
            disabled={!canManage}
            value={wholesaleMargin}
            onChange={(e) => setWholesaleMargin(e.target.value)}
          />
          <p className="mt-1 text-xs text-slate-500">
            Dealer, sub-dealer, repair-tech and staff sales are suggested at cost + this margin, capped at the
            retail price. Cashiers can always override the line price.
          </p>
        </div>
        <div>
          <label className="label">Default dispatch fee</label>
          <input
            type="number"
            min={0}
            step="0.01"
            className="input"
            disabled={!canManage}
            value={dispatchFee}
            onChange={(e) => setDispatchFee(e.target.value)}
          />
          <p className="mt-1 text-xs text-slate-500">
            Pre-filled when an online-order sale is rung up. Editable per sale, and added to the receipt total.
          </p>
        </div>
      </div>

      <div>
        <div className="mb-2 flex items-center justify-between gap-2">
          <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-400">Types available in POS</h4>
          <span className="text-[11px] text-slate-500">{enabledCount} of {CUSTOMER_TYPES.length} shown</span>
        </div>
        <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {CUSTOMER_TYPES.map((type) => {
            const on = visible[type.value] !== false;
            const flags = [
              type.behavior.wholesale_price && 'Wholesale price',
              type.behavior.credit_allowed && 'Credit / installments',
              type.behavior.invoice_required && 'A4 invoice',
              type.behavior.delivery_required && 'Delivery + dispatch fee',
              type.behavior.fast_checkout && 'Fast checkout',
            ].filter(Boolean) as string[];
            return (
              <label
                key={type.value}
                className={`flex min-h-[40px] cursor-pointer items-start gap-3 rounded-lg border p-3 transition-colors ${
                  on ? 'border-emerald-500/40 bg-navy-800' : 'border-navy-600 bg-navy-850 opacity-70'
                } ${canManage ? '' : 'cursor-not-allowed'}`}
              >
                <input
                  type="checkbox"
                  className="mt-0.5 h-4 w-4 shrink-0 accent-emerald-500"
                  disabled={!canManage}
                  checked={on}
                  onChange={(e) => setVisible({ ...visible, [type.value]: e.target.checked })}
                />
                <span className="min-w-0">
                  <span className={`badge ${type.badge}`}>{type.label}</span>
                  <span className="mt-1 block text-[11px] leading-snug text-slate-500">{type.hint}</span>
                  {flags.length > 0 && (
                    <span className="mt-1.5 flex flex-wrap gap-1">
                      {flags.map((flag) => (
                        <span key={flag} className="rounded bg-navy-700 px-1.5 py-0.5 text-[10px] text-slate-400">
                          {flag}
                        </span>
                      ))}
                    </span>
                  )}
                </span>
              </label>
            );
          })}
        </div>
        {enabledCount === 0 && (
          <p className="mt-2 text-xs text-amber-300">
            Every type is hidden, so the POS type bar will show only “Walk-in”. Select at least one buyer type.
          </p>
        )}
      </div>

      <div className="flex justify-end border-t border-navy-700 pt-4">
        <button type="submit" className="btn-primary" disabled={busy || !canManage}>
          <Save className="h-4 w-4" /> {busy ? 'Saving…' : 'Save Customer Type Rules'}
        </button>
      </div>
    </form>
  );
}

function DataImportCard() {
  const { user } = useAuth();
  const [wizardKind, setWizardKind] = useState<ImportKind | null>(null);

  if (user!.role === 'cashier') return null;

  return (
    <>
      <div className="card space-y-4 p-5">
        <div className="flex flex-wrap items-center gap-3">
          <div className="min-w-0 flex-1">
            <h3 className="text-sm font-semibold text-slate-200">Data Import &amp; Export</h3>
            <p className="text-xs text-slate-400">
              Load devices, products, customers and suppliers from an Excel/CSV file or a shared Google Sheet. Files
              parse entirely on this device, so import works with no connection — rows save locally and queue for the
              cloud. Download a blank template first to get the column names right.
            </p>
          </div>
          <Link to="/import-export" className="btn-secondary">
            <FileUp className="h-4 w-4" /> Export &amp; linked sheets
          </Link>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {IMPORT_KINDS.map((kind) => (
            <div key={kind.value} className="rounded-lg border border-navy-700 bg-navy-800/60 p-3">
              <div className="text-xs font-medium text-slate-200">{kind.label}</div>
              <div className="mt-0.5 text-[11px] text-slate-500">{kind.blurb}</div>
              <div className="mt-2 flex flex-wrap gap-2">
                <button className="btn-primary !py-1 text-[11px]" onClick={() => setWizardKind(kind.value)}>
                  <Upload className="h-3.5 w-3.5" /> Import
                </button>
                <button
                  className="btn-secondary !py-1 text-[11px]"
                  onClick={() => downloadTemplate(kind.value, 'xlsx')}
                >
                  <Download className="h-3.5 w-3.5" /> .xlsx template
                </button>
                <button
                  className="btn-ghost !py-1 text-[11px]"
                  onClick={() => downloadTemplate(kind.value, 'csv')}
                >
                  <Download className="h-3.5 w-3.5" /> .csv
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>

      {wizardKind && <DataImportModal open defaultKind={wizardKind} onClose={() => setWizardKind(null)} />}
    </>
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

function DeviceAuthCard() {
  const { user, offline, signOut } = useAuth();
  const counts = useSyncCounts();
  const syncState = useSyncState();
  const [wiping, setWiping] = useState(false);
  const profiles = useLiveQuery(() => listCachedAuthProfiles(), []);
  const legacyCount = useLiveQuery(() => db.users_offline.count(), []);
  const canWipe = mayWipeDeviceCache(user?.role);
  const lossWarning = wipeLossWarning(counts.pending);

  const unlockMethods = (entry: AuthCacheEntry) =>
    [entry.pin_hash ? 'PIN' : '', entry.verifier_hash ? 'password' : ''].filter(Boolean).join(' + ') || '—';

  return (
    <>
      <div className="card p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 flex-1">
            <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-200">
              <Smartphone className="h-4 w-4 text-emerald-400" /> This Device &amp; Offline Sign-In
            </h3>
            <p className="mt-1 text-xs text-slate-400">
              {offline
                ? 'You are running an offline session. Signing in again with your email or username while connected upgrades it silently — nothing you have queued is lost.'
                : syncState.online
                  ? 'Connected. Signing in here caches your PIN and an encrypted password verifier so this till keeps working with no internet.'
                  : 'Network unreachable — changes are queued locally and upload by themselves when the connection returns.'}
            </p>
          </div>
          <div className="flex flex-col items-stretch gap-2 sm:min-w-[260px]">
            <button className="btn-secondary w-full" onClick={() => void signOut()}>
              <LogOut className="h-4 w-4" /> Sign Out (Keep Offline Cache)
            </button>
          </div>
        </div>

        <div className="mt-4 grid gap-3 sm:grid-cols-3">
          <div className="rounded-lg bg-navy-800 px-3 py-2">
            <div className="text-[10px] uppercase tracking-wide text-slate-500">Session</div>
            <div className="mt-0.5 flex items-center gap-1.5 text-sm font-semibold text-slate-200">
              {offline ? (
                <>
                  <KeyRound className="h-3.5 w-3.5 text-amber-300" /> Offline
                </>
              ) : (
                <>
                  <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" /> Online
                </>
              )}
            </div>
            <div className="truncate text-[11px] text-slate-500">{user?.display_name}</div>
          </div>
          <div className="rounded-lg bg-navy-800 px-3 py-2">
            <div className="text-[10px] uppercase tracking-wide text-slate-500">Queued changes</div>
            <div className="mt-0.5 text-sm font-semibold text-slate-200">
              {counts.pending} pending{counts.conflicts > 0 ? `, ${counts.conflicts} conflicting` : ''}
            </div>
            <div className="text-[11px] text-slate-500">Last sync {formatDateTime(syncState.lastSyncAt ?? undefined)}</div>
          </div>
          <div className="rounded-lg bg-navy-800 px-3 py-2">
            <div className="text-[10px] uppercase tracking-wide text-slate-500">Cached profiles</div>
            <div className="mt-0.5 text-sm font-semibold text-slate-200">
              {(profiles?.length ?? 0) + (legacyCount ?? 0) > 0
                ? `${profiles?.length ?? 0} full${legacyCount ? ` + ${legacyCount} PIN-only` : ''}`
                : 'None yet'}
            </div>
            <div className="text-[11px] text-slate-500">
              {profiles?.length ? `Newest ${formatDateTime(profiles[0].cached_at)}` : 'Sign in online once'}
            </div>
          </div>
        </div>

        {profiles && profiles.length > 0 && (
          <ul className="mt-3 divide-y divide-navy-700 rounded-lg border border-navy-700">
            {profiles.map((entry) => (
              <li key={entry.user_id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-xs">
                <span className="font-medium text-slate-200">{entry.display_name}</span>
                <span className="text-slate-500">{entry.role.replace('_', ' ')}</span>
                <span className="text-emerald-300">{unlockMethods(entry)}</span>
                {entry.failed_attempts > 0 && (
                  <span className="text-amber-300">{entry.failed_attempts} failed attempt{entry.failed_attempts === 1 ? '' : 's'}</span>
                )}
                <span className="ml-auto text-slate-500">Last used {formatDateTime(entry.last_used_at)}</span>
              </li>
            ))}
          </ul>
        )}

        {/* Two taps deep and off the everyday sign-out path: a thumb aimed at "Sign out" must never be able to
            empty a till, and staff who only sell from it are kept off this entirely. */}
        {canWipe && (
          <div className="mt-5 border-t border-navy-700 pt-4">
            <h4 className="flex items-center gap-2 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
              <ShieldAlert className="h-3.5 w-3.5 text-red-400" /> Advanced — Device Storage
            </h4>
            <div className="mt-2 flex flex-wrap items-center justify-between gap-3 rounded-lg bg-navy-800 px-3 py-3">
              <p className="min-w-0 flex-1 text-[11px] leading-relaxed text-slate-400">
                Erases every local record, cached sign-in profile and queued change on this till, then signs you
                out. Meant for a device you are handing over or retiring — there is no way back.
              </p>
              <button className="btn-danger min-h-11 shrink-0" onClick={() => setWiping(true)}>
                <Eraser className="h-4 w-4" /> Wipe Device Cache &amp; Sign Out
              </button>
            </div>
          </div>
        )}
      </div>

      <Modal
        open={wiping}
        onClose={() => setWiping(false)}
        title="Erase this device completely?"
        footer={
          <div className="flex justify-end gap-2">
            <button className="btn-secondary" onClick={() => setWiping(false)}>
              Cancel
            </button>
            <button
              className="btn-danger"
              onClick={() => {
                setWiping(false);
                void signOut({ wipeDevice: true });
              }}
            >
              <Eraser className="h-4 w-4" /> Yes, wipe local data
            </button>
          </div>
        }
      >
        <p className="text-sm text-slate-300">
          This erases <strong className="text-amber-300">everything UchPOS holds on this device</strong> — local
          products, sales, customers, audit history, the sync queue and every cached sign-in profile — then signs you
          out. It cannot be undone.
        </p>
        {lossWarning && (
          <p className="mt-3 rounded-lg border border-red-500/30 bg-red-950/50 px-3 py-2 text-xs font-semibold leading-relaxed text-red-400">
            {lossWarning.lead}
            <span className="font-bold">{counts.pending}</span>
            {lossWarning.rest}
          </p>
        )}
        <p className="mt-3 text-xs text-slate-500">
          If you are only handing the till to another staff member, &ldquo;Sign Out (Keep Offline Cache)&rdquo; is
          enough — the next person unlocks with their own PIN and this device keeps working offline.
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
  { key: 'show_bank_details_58', label: 'Bank details (58mm)' },
  { key: 'show_bank_details_80', label: 'Bank details (80mm)' },
  { key: 'show_bank_details_a4', label: 'Bank details (A4)' },
  { key: 'show_bank_only_for_transfer_or_credit', label: 'Bank details only for transfer / credit sales' },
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
      <div className="animate-sheet-up relative mx-auto flex max-h-[92dvh] w-[95vw] max-w-md flex-col overflow-hidden rounded-2xl border border-navy-600 bg-navy-850 shadow-2xl sm:max-h-[92vh] sm:max-w-2xl sm:rounded-xl">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-navy-700 px-5 py-3">
          <h2 className="text-sm font-semibold text-slate-100">Test Receipt</h2>
          <div className="flex items-center gap-2">
            <select className="input !w-auto !py-1 text-xs" value={format} onChange={(e) => setFormat(e.target.value as PrintSettings['format'])}>
              <option value="thermal_58mm">58mm Thermal</option>
              <option value="thermal_80mm">80mm Thermal</option>
              <option value="invoice_a4">A4 Invoice</option>
            </select>
            <button className="btn-primary !px-3 !py-1.5 text-xs" onClick={printNow}>
              <Printer className="h-3.5 w-3.5" /> Print{copies > 1 ? ` ×${copies}` : ''}
            </button>
            <button onClick={onClose} className="text-slate-500 hover:text-slate-200" aria-label="Close">
              ×
            </button>
          </div>
        </div>
        <div className="thin-scroll flex-1 overflow-auto bg-navy-800/40 p-5">
          <div id="receipt-print-area" className="mx-auto space-y-4">
            {Array.from({ length: copies }).map((_, index) => (
              <ScaledPreview key={index} width={RECEIPT_WIDTH_PX[format]}>
                <ReceiptView sale={TEST_SALE} format={format} settingsOverride={settingsOverride} />
              </ScaledPreview>
            ))}
          </div>
        </div>
        <div className="border-t border-navy-700 px-5 py-2 text-xs text-slate-500">
          For full printer preview, print from Chrome or Edge.
        </div>
      </div>
    </div>
  );
}

/* ------------------------------ receipt templates ------------------------------ */

function formatForPaper(paper: ReceiptPaperSize): PrintSettings['format'] {
  return paper === '58mm' ? 'thermal_58mm' : paper === '80mm' ? 'thermal_80mm' : 'invoice_a4';
}

const TEMPLATE_SECTION_TOGGLES: Array<{ key: keyof ReceiptTemplate; label: string }> = [
  { key: 'show_logo', label: 'Store logo' },
  { key: 'show_tagline', label: 'Tagline' },
  { key: 'show_address', label: 'Address' },
  { key: 'show_phone', label: 'Phone numbers' },
  { key: 'show_email', label: 'Email' },
  { key: 'show_website_or_social', label: 'Website / social' },
  { key: 'show_tax_reg_no', label: 'CAC / TIN (A4)' },
  { key: 'show_cashier_name', label: 'Cashier name' },
  { key: 'show_customer_info', label: 'Customer info' },
  { key: 'show_imei_and_serial', label: 'IMEI / serial & battery' },
  { key: 'show_trade_in_details', label: 'Trade-in / swap details' },
  { key: 'show_warranty_terms', label: 'Warranty terms' },
  { key: 'show_bank_details', label: 'Bank details' },
  { key: 'show_qr_code', label: 'QR code' },
  { key: 'show_signature_line', label: 'Signature line (A4)' },
  { key: 'show_powered_by', label: '"Powered by UchPOS" badge' },
];

function newTemplateDraft(): ReceiptTemplate {
  const ts = new Date().toISOString();
  return {
    id: uuid(),
    name: 'Custom Template',
    paper_size: '80mm',
    header_alignment: 'left',
    font_style: 'sans',
    font_scale: 'Normal',
    margin_mm: 4,
    accent_color: '#10b981',
    show_logo: true,
    show_tagline: true,
    show_address: true,
    show_phone: true,
    show_email: true,
    show_website_or_social: true,
    show_tax_reg_no: true,
    show_cashier_name: true,
    show_customer_info: true,
    show_imei_and_serial: true,
    show_trade_in_details: true,
    show_warranty_terms: true,
    show_bank_details: true,
    show_qr_code: true,
    show_signature_line: true,
    show_powered_by: true,
    top_notice: '',
    warranty_box: '',
    footer_note: '',
    is_default: false,
    created_at: ts,
    updated_at: ts,
  };
}

function ReceiptTemplatesForm() {
  const { settings, refreshSettings, user } = useAuth();
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<ReceiptTemplate | null>(null);
  const [creating, setCreating] = useState(false);
  const [printTest, setPrintTest] = useState<ReceiptTemplate | null>(null);
  const editable = user!.role !== 'cashier';

  const templates = settings.receipt_templates ?? [];

  async function persist(next: ReceiptTemplate[]) {
    setBusy(true);
    try {
      await updateSettings({ receipt_templates: next });
      await refreshSettings();
      toast('success', 'Receipt templates saved — will sync to the server');
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not save templates');
    } finally {
      setBusy(false);
    }
  }

  async function setDefault(id: string) {
    const ts = new Date().toISOString();
    await persist(templates.map((template) => ({ ...template, is_default: template.id === id, updated_at: ts })));
  }

  async function duplicate(template: ReceiptTemplate) {
    const ts = new Date().toISOString();
    await persist([
      ...templates,
      {
        ...template,
        id: uuid(),
        name: `${template.name} Copy`,
        is_default: false,
        built_in: undefined,
        created_at: ts,
        updated_at: ts,
      },
    ]);
  }

  async function remove(id: string) {
    await persist(templates.filter((template) => template.id !== id));
  }

  if (!editable) {
    return (
      <div className="card border-amber-500/30 bg-amber-950/40 p-5 text-sm text-amber-200">
        Receipt templates can only be managed by the store manager or owner. Ask them to sign in to update these
        settings.
      </div>
    );
  }

  return (
    <div className="card space-y-4 p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-200">Receipt Templates</h3>
          <p className="mt-1 text-xs text-slate-400">
            Preset and custom receipt designs. The default template is used for sale receipts and reprints.
          </p>
        </div>
        <button className="btn-primary !py-1.5 text-xs" onClick={() => setCreating(true)} disabled={busy}>
          + New Template
        </button>
      </div>

      <div className="grid gap-3 lg:grid-cols-2">
        {templates.map((template) => (
          <div
            key={template.id}
            className={`rounded-lg border p-4 ${
              template.is_default ? 'border-emerald-500/50 bg-emerald-500/5' : 'border-navy-600'
            }`}
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2 text-sm font-semibold text-slate-200">
                  <span className="truncate">{template.name}</span>
                  {template.built_in && (
                    <span className="rounded-full bg-navy-700 px-2 py-0.5 text-[10px] font-semibold uppercase text-slate-400">
                      Built-in
                    </span>
                  )}
                  {template.is_default && (
                    <span className="rounded-full bg-emerald-500/20 px-2 py-0.5 text-[10px] font-semibold uppercase text-emerald-300">
                      Default
                    </span>
                  )}
                </div>
                <div className="mt-0.5 text-xs capitalize text-slate-500">
                  {template.paper_size} • {template.header_alignment} header • {template.font_style}
                </div>
              </div>
              <div className="flex shrink-0 flex-wrap justify-end gap-1.5">
                {!template.is_default && (
                  <button
                    className="btn-secondary !px-2 !py-1 text-[11px]"
                    onClick={() => setDefault(template.id)}
                    disabled={busy}
                  >
                    Set as Default
                  </button>
                )}
                <button
                  className="btn-secondary !px-2 !py-1 text-[11px]"
                  onClick={() => duplicate(template)}
                  disabled={busy}
                >
                  Duplicate
                </button>
                <button className="btn-secondary !px-2 !py-1 text-[11px]" onClick={() => setEditing(template)}>
                  Edit
                </button>
                <button className="btn-secondary !px-2 !py-1 text-[11px]" onClick={() => setPrintTest(template)}>
                  Print Test
                </button>
                <button
                  className="btn-ghost !px-2 !py-1 text-[11px] text-red-300 hover:text-red-200"
                  onClick={() => remove(template.id)}
                  disabled={busy}
                >
                  Delete
                </button>
              </div>
            </div>
          </div>
        ))}
      </div>
      {templates.length === 0 && (
        <p className="rounded-lg border border-navy-600 bg-navy-900/40 p-4 text-xs text-slate-500">
          No templates yet. Create one, or reload the app to restore the built-in presets.
        </p>
      )}

      {(creating || editing) && (
        <TemplateEditorModal
          initial={editing}
          onClose={() => {
            setCreating(false);
            setEditing(null);
          }}
        />
      )}
      {printTest && (
        <TemplateTestModal template={printTest} onClose={() => setPrintTest(null)} />
      )}
    </div>
  );
}

function TemplateEditorModal({ initial, onClose }: { initial: ReceiptTemplate | null; onClose: () => void }) {
  const { settings, refreshSettings } = useAuth();
  const { toast } = useToast();
  const [form, setForm] = useState<ReceiptTemplate>(initial ?? newTemplateDraft());
  const [busy, setBusy] = useState(false);
  const isA4 = form.paper_size === 'A4';
  const previewFormat = formatForPaper(form.paper_size);
  const previewSettings: StoreSettings = {
    ...settings,
    print: { ...DEFAULT_PRINT_SETTINGS, ...(settings.print ?? {}) },
  };

  function set<K extends keyof ReceiptTemplate>(key: K, value: ReceiptTemplate[K]) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  async function save() {
    if (!form.name.trim()) {
      toast('error', 'Template name is required');
      return;
    }
    setBusy(true);
    try {
      const list = settings.receipt_templates ?? [];
      const exists = list.some((template) => template.id === form.id);
      const ts = new Date().toISOString();
      const next = exists
        ? list.map((template) =>
            template.id === form.id ? { ...form, built_in: undefined, updated_at: ts } : template,
          )
        : [...list, { ...form, updated_at: ts }];
      await updateSettings({ receipt_templates: next });
      await refreshSettings();
      toast('success', initial ? 'Template updated' : 'Template created');
      onClose();
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not save template');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-4">
      <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" onClick={onClose} />
      <div className="animate-sheet-up relative flex max-h-[94dvh] w-full max-w-5xl flex-col overflow-hidden rounded-t-2xl border border-navy-600 bg-navy-850 shadow-2xl sm:max-h-[92vh] sm:rounded-xl">
        <div className="flex items-center justify-between gap-2 border-b border-navy-700 px-5 py-3">
          <h2 className="text-sm font-semibold text-slate-100">{initial ? 'Edit Template' : 'New Template'}</h2>
          <button onClick={onClose} className="text-slate-500 hover:text-slate-200" aria-label="Close">
            ×
          </button>
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-5 lg:flex-row">
          <div className="min-w-0 flex-1 space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <label className="label">Template name</label>
                <input className="input" value={form.name} onChange={(e) => set('name', e.target.value)} />
              </div>
              <div>
                <label className="label">Paper size</label>
                <select
                  className="input"
                  value={form.paper_size}
                  onChange={(e) => set('paper_size', e.target.value as ReceiptPaperSize)}
                >
                  <option value="58mm">58mm Thermal</option>
                  <option value="80mm">80mm Thermal</option>
                  <option value="A4">A4 Invoice</option>
                </select>
              </div>
              <div>
                <label className="label">Header alignment</label>
                <select
                  className="input"
                  value={form.header_alignment}
                  onChange={(e) => set('header_alignment', e.target.value as ReceiptTemplate['header_alignment'])}
                >
                  <option value="left">Left</option>
                  <option value="center">Center</option>
                  <option value="split">Split (logo left, info right)</option>
                </select>
              </div>
              <div>
                <label className="label">Font style</label>
                <select
                  className="input"
                  value={form.font_style}
                  onChange={(e) => set('font_style', e.target.value as ReceiptTemplate['font_style'])}
                >
                  <option value="sans">Clean Sans</option>
                  <option value="mono">Thermal Monospace</option>
                  <option value="serif">Classic Serif</option>
                </select>
              </div>
              <div>
                <label className="label">Font scale</label>
                <select
                  className="input"
                  value={form.font_scale}
                  onChange={(e) => set('font_scale', e.target.value as ReceiptTemplate['font_scale'])}
                >
                  <option value="Compact">Compact</option>
                  <option value="Normal">Normal</option>
                  <option value="Large">Large</option>
                </select>
              </div>
              <div>
                <label className="label">Page margins (mm)</label>
                <input
                  type="number"
                  min={0}
                  max={20}
                  className="input"
                  value={form.margin_mm}
                  onChange={(e) => set('margin_mm', Number(e.target.value))}
                />
              </div>
              <div>
                <label className="label">Accent colour (A4 only)</label>
                <input
                  type="color"
                  className="h-9 w-full cursor-pointer rounded border border-navy-600 bg-navy-800 p-1"
                  value={form.accent_color}
                  disabled={!isA4}
                  onChange={(e) => set('accent_color', e.target.value)}
                />
              </div>
            </div>

            <div>
              <div className="label">Sections</div>
              <div className="grid gap-2 sm:grid-cols-2">
                {TEMPLATE_SECTION_TOGGLES.map((toggle) => (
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

            <div className="grid gap-3">
              <div>
                <label className="label">Top notice (above the items)</label>
                <textarea
                  className="input min-h-[52px]"
                  value={form.top_notice}
                  onChange={(e) => set('top_notice', e.target.value)}
                  placeholder="e.g. Prices include VAT. Keep your receipt."
                />
              </div>
              <div>
                <label className="label">Warranty box (replaces standard warranty text)</label>
                <textarea
                  className="input min-h-[52px]"
                  value={form.warranty_box}
                  onChange={(e) => set('warranty_box', e.target.value)}
                />
              </div>
              <div>
                <label className="label">Footer thank-you note</label>
                <textarea
                  className="input min-h-[52px]"
                  value={form.footer_note}
                  onChange={(e) => set('footer_note', e.target.value)}
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3 border-t border-navy-700 pt-4">
              <button className="btn-primary" onClick={save} disabled={busy}>
                <Save className="h-4 w-4" /> {busy ? 'Saving…' : 'Save Template'}
              </button>
              <button className="btn-secondary" onClick={onClose}>
                Cancel
              </button>
            </div>
          </div>

          <div className="shrink-0 lg:w-[420px]">
            <div className="label">Live preview</div>
            <div id="receipt-print-area" className="mt-2 max-h-[70vh] space-y-4 overflow-y-auto rounded-lg bg-navy-800/40 p-4">
              <ScaledPreview width={RECEIPT_WIDTH_PX[previewFormat]}>
                <ReceiptView
                  sale={TEST_SALE}
                  format={previewFormat}
                  settingsOverride={previewSettings}
                  template={form}
                />
              </ScaledPreview>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function TemplateTestModal({ template, onClose }: { template: ReceiptTemplate; onClose: () => void }) {
  const { settings } = useAuth();
  const [copies, setCopies] = useState(1);
  const format = formatForPaper(template.paper_size);
  const previewSettings: StoreSettings = {
    ...settings,
    print: { ...DEFAULT_PRINT_SETTINGS, ...(settings.print ?? {}) },
  };

  const printNow = () => {
    setCopies(previewSettings.print.copies);
    setTimeout(() => {
      window.print();
      setCopies(1);
    }, 200);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-4">
      <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" onClick={onClose} />
      <div className="animate-sheet-up relative mx-auto flex max-h-[92dvh] w-[95vw] max-w-md flex-col overflow-hidden rounded-2xl border border-navy-600 bg-navy-850 shadow-2xl sm:max-h-[92vh] sm:max-w-2xl sm:rounded-xl">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-navy-700 px-5 py-3">
          <h2 className="text-sm font-semibold text-slate-100">Test Print — {template.name}</h2>
          <div className="flex items-center gap-2">
            <span className="text-xs text-slate-500">{template.paper_size}</span>
            <button className="btn-primary !px-3 !py-1.5 text-xs" onClick={printNow}>
              <Printer className="h-3.5 w-3.5" /> Print{copies > 1 ? ` ×${copies}` : ''}
            </button>
            <button onClick={onClose} className="text-slate-500 hover:text-slate-200" aria-label="Close">
              ×
            </button>
          </div>
        </div>
        <div className="thin-scroll flex-1 overflow-auto bg-navy-800/40 p-5">
          <div id="receipt-print-area" className="mx-auto space-y-4">
            {Array.from({ length: copies }).map((_, index) => (
              <ScaledPreview key={index} width={RECEIPT_WIDTH_PX[format]}>
                <ReceiptView sale={TEST_SALE} format={format} settingsOverride={previewSettings} template={template} />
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
  const { hardBlocked, limits, usage } = useSubscription();
  const [busy, setBusy] = useState(false);
  const [showAdd, setShowAdd] = useState(false);
  const [addForm, setAddForm] = useState({ username: '', display_name: '', role: 'cashier' as Role, password: '', pin: '' });
  const [editUser, setEditUser] = useState<ServerUser | null>(null);
  const [editForm, setEditForm] = useState({ display_name: '', role: 'cashier' as Role });
  const [reset, setReset] = useState<{ kind: 'password' | 'pin'; target: ServerUser } | null>(null);
  const [resetForm, setResetForm] = useState({ value: '', confirm: '' });
  const [removeTarget, setRemoveTarget] = useState<ServerUser | null>(null);
  const [serverUsers, setServerUsers] = useState<ServerUser[] | null>(null);
  const [reload, setReload] = useState(0);

  // Every staff endpoint on the server answers to an owner alone, so this card is honest about it:
  // anyone else reading the tab sees the roster their own terminal is holding, without the buttons.
  const canManage = user?.role === 'owner_admin';

  const localUsers = useLiveQuery(() => db.users_offline.orderBy('display_name').toArray(), [], []);

  useEffect(() => {
    if (!canManage || !syncState.online) return;
    let listening = true;
    api
      .listUsers()
      .then((rows) => {
        if (!listening) return;
        setServerUsers(
          rows.map((u) => ({
            id: u.id,
            username: u.username,
            display_name: u.display_name,
            role: u.role as Role,
            active: u.active !== false,
          })),
        );
      })
      .catch(() => {
        // A read that fails says nothing about the staff, so fall back to what this device knows.
        if (listening) setServerUsers(null);
      });
    return () => {
      listening = false;
    };
  }, [canManage, reload, syncState.online]);

  const userLimitReached = usage.users >= limits.max_users;
  const usersBlocked = hardBlocked || userLimitReached;

  const merged = useMemo<ServerUser[]>(() => {
    if (serverUsers) return [...serverUsers].sort((a, b) => a.display_name.localeCompare(b.display_name));
    // Offline the roster doubles as a directory of names, which is why a deleted account's row is
    // still on the device: their old receipts and shifts have to keep their author. It is not a
    // staff account to manage, though, so it stays out of this list.
    return (localUsers ?? [])
      .filter((u) => !u.deleted)
      .map((u) => ({
        id: u.id,
        username: u.username,
        display_name: u.display_name,
        role: u.role,
        active: u.active !== false,
      }));
  }, [localUsers, serverUsers]);

  async function createUser(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      await api.createUser(addForm);
      toast('success', `User ${addForm.username} created`);
      setAddForm({ username: '', display_name: '', role: 'cashier', password: '', pin: '' });
      setShowAdd(false);
      setReload((n) => n + 1);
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
      });
      toast('success', 'User updated');
      setEditUser(null);
      setReload((n) => n + 1);
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not update user');
    } finally {
      setBusy(false);
    }
  }

  function openReset(kind: 'password' | 'pin', target: ServerUser) {
    setResetForm({ value: '', confirm: '' });
    setReset({ kind, target });
  }

  async function submitReset(event: React.FormEvent) {
    event.preventDefault();
    if (!reset) return;
    if (reset.kind === 'password' && resetForm.value !== resetForm.confirm) {
      toast('error', 'The two passwords do not match');
      return;
    }
    setBusy(true);
    try {
      if (reset.kind === 'password') await api.resetUserPassword(reset.target.id, resetForm.value);
      else await api.resetUserPin(reset.target.id, resetForm.value);
      toast(
        'success',
        reset.kind === 'password'
          ? `${reset.target.display_name} must now sign in with the new password`
          : `PIN reset for ${reset.target.display_name}`,
      );
      setReset(null);
      setReload((n) => n + 1);
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not reset the credential');
    } finally {
      setBusy(false);
    }
  }

  async function toggleStatus(target: ServerUser) {
    setBusy(true);
    try {
      await api.setUserStatus(target.id, !target.active);
      toast(
        'success',
        target.active
          ? `${target.display_name} can no longer sign in or unlock a till`
          : `${target.display_name} restored — their next online sign-in puts the PIN back on every till`,
      );
      setReload((n) => n + 1);
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not change the account status');
    } finally {
      setBusy(false);
    }
  }

  async function removeUser() {
    if (!removeTarget) return;
    setBusy(true);
    try {
      await api.deleteUser(removeTarget.id);
      toast('success', `${removeTarget.display_name} removed. Their past receipts and shifts keep their name.`);
      setRemoveTarget(null);
      setReload((n) => n + 1);
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not remove the account');
    } finally {
      setBusy(false);
    }
  }

  function openEdit(target: ServerUser) {
    setEditUser(target);
    setEditForm({ display_name: target.display_name, role: target.role });
  }

  /**
   * The owner actions, in one place so the table row and the mobile card cannot drift apart.
   *
   * Every one of them is a server write: an offline terminal has no way to revoke a credential it
   * cannot push, so the buttons wait for a connection rather than promise what they cannot do.
   */
  function staffActions(target: ServerUser) {
    if (!canManage) return null;
    const isSelf = target.id === user?.id;
    const offline = !syncState.online;
    return (
      <div className="flex flex-wrap items-center justify-end gap-1">
        <button className="btn-ghost !py-0.5 text-xs" onClick={() => openEdit(target)}>
          <KeyRound className="h-3.5 w-3.5" /> Edit
        </button>
        <button className="btn-ghost !py-0.5 text-xs" disabled={offline} onClick={() => openReset('pin', target)}>
          <Hash className="h-3.5 w-3.5" /> Reset PIN
        </button>
        <button className="btn-ghost !py-0.5 text-xs" disabled={offline} onClick={() => openReset('password', target)}>
          <KeyRound className="h-3.5 w-3.5" /> Reset Password
        </button>
        <button
          className={`btn-ghost !py-0.5 text-xs ${target.active ? '!text-amber-300' : '!text-emerald-300'}`}
          disabled={offline || busy || isSelf}
          title={isSelf ? 'You cannot disable the account you are signed in with' : undefined}
          onClick={() => toggleStatus(target)}
        >
          <Power className="h-3.5 w-3.5" /> {target.active ? 'Disable' : 'Enable'}
        </button>
        <button
          className="btn-ghost !py-0.5 text-xs !text-red-300"
          disabled={offline || busy || isSelf}
          title={isSelf ? 'You cannot remove the account you are signed in with' : undefined}
          onClick={() => setRemoveTarget(target)}
        >
          <Trash2 className="h-3.5 w-3.5" /> Remove
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {!syncState.online && (
        <p className="rounded-lg border border-amber-500/30 bg-amber-950/50 px-4 py-3 text-xs text-amber-300">
          User management requires an internet connection. Once a staff member is disabled or removed, they
          leave each till&apos;s unlock roster as that device syncs; a new PIN needs the staff member to sign
          in online once before it works offline on a till that cached the old one.
        </p>
      )}

      {usersBlocked && (
        <p className="rounded-lg border border-amber-500/30 bg-amber-950/50 px-4 py-3 text-xs text-amber-300">
          {hardBlocked
            ? 'Your subscription is past its grace period, so adding staff accounts is paused. Renew to continue — your existing users can keep working.'
            : `Your plan allows ${limits.max_users} staff account${limits.max_users === 1 ? '' : 's'} and you have ${usage.users}. Upgrade your plan to add more.`}{' '}
          <Link to="/subscription" className="font-semibold underline">
            Manage subscription
          </Link>
        </p>
      )}

      <div className="card p-5">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-200">Staff Accounts</h2>
          <button
            className="btn-primary !py-1.5 text-xs"
            onClick={() => setShowAdd(true)}
            disabled={!syncState.online || usersBlocked}
            title={usersBlocked ? 'Subscription limit reached' : undefined}
          >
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
                  {u.active ? 'Active' : 'Disabled'}
                </span>
              ),
            },
            {
              key: 'actions',
              header: '',
              align: 'right' as const,
              nowrap: true,
              render: (u) => staffActions(u),
            },
          ]}
          rowKey={(u) => u.id}
          minWidth="760px"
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
                  {u.active ? 'Active' : 'Disabled'}
                </span>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="badge bg-navy-700 text-slate-300">{u.role.replace('_', ' ')}</span>
                {staffActions(u)}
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
              <label className="label" htmlFor="new-user-password">
                Password (min 6 chars)
              </label>
              <PasswordField
                id="new-user-password"
                autoComplete="new-password"
                value={addForm.password}
                onChange={(e) => setAddForm({ ...addForm, password: e.target.value })}
                required
                minLength={6}
              />
            </div>
            <div>
              <label className="label" htmlFor="new-user-pin">
                PIN (4–6 digits, for offline unlock)
              </label>
              <PasswordField
                id="new-user-pin"
                secretLabel="PIN"
                inputMode="numeric"
                maxLength={6}
                className="font-mono"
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

      {reset && (
        <div className="card p-5">
          <h2 className="mb-1 text-sm font-semibold text-slate-200">
            {reset.kind === 'password' ? 'Reset password' : 'Reset PIN'} — {reset.target.display_name}
          </h2>
          <p className="mb-4 text-xs text-slate-500">
            {reset.kind === 'password'
              ? 'Their current password stops working immediately, on every till signed in with it.'
              : 'The new PIN works online right away. A till with the old one cached needs that staff member to sign in there online once before it accepts it offline.'}
          </p>
          <form onSubmit={submitReset} className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="label" htmlFor="reset-secret">
                {reset.kind === 'password' ? 'New password (min 6 chars)' : 'New PIN (4–6 digits)'}
              </label>
              <PasswordField
                id="reset-secret"
                secretLabel={reset.kind === 'pin' ? 'PIN' : 'password'}
                autoComplete="new-password"
                inputMode={reset.kind === 'pin' ? 'numeric' : undefined}
                maxLength={reset.kind === 'pin' ? 6 : 128}
                className="font-mono"
                value={resetForm.value}
                onChange={(e) =>
                  setResetForm({
                    ...resetForm,
                    value:
                      reset.kind === 'pin' ? e.target.value.replace(/\D/g, '').slice(0, 6) : e.target.value,
                  })
                }
                required
                minLength={reset.kind === 'pin' ? 4 : 6}
              />
            </div>
            {reset.kind === 'password' && (
              <div>
                <label className="label" htmlFor="reset-secret-confirm">
                  Confirm new password
                </label>
                <PasswordField
                  id="reset-secret-confirm"
                  secretLabel="confirmation"
                  autoComplete="new-password"
                  className="font-mono"
                  value={resetForm.confirm}
                  onChange={(e) => setResetForm({ ...resetForm, confirm: e.target.value })}
                  required
                  minLength={6}
                />
              </div>
            )}
            <div className="flex items-end justify-end gap-2 sm:col-span-2">
              <button type="button" className="btn-secondary" onClick={() => setReset(null)}>
                Cancel
              </button>
              <button type="submit" className="btn-primary" disabled={busy}>
                {busy ? 'Saving…' : reset.kind === 'password' ? 'Set Password' : 'Set PIN'}
              </button>
            </div>
          </form>
        </div>
      )}

      {removeTarget && (
        <div className="card border-red-500/30 p-5">
          <h2 className="mb-1 flex items-center gap-2 text-sm font-semibold text-red-300">
            <ShieldAlert className="h-4 w-4" /> Remove {removeTarget.display_name}?
          </h2>
          <p className="mb-4 text-xs text-slate-400">
            Disable preserves history and blocks login immediately; Delete removes them from the till
            roster. Their completed sales, drawer shifts and audit entries keep their name either way.
          </p>
          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              className="btn-secondary"
              onClick={() => {
                setRemoveTarget(null);
                void toggleStatus(removeTarget);
              }}
            >
              Disable instead
            </button>
            <button className="btn-secondary" onClick={() => setRemoveTarget(null)}>
              Cancel
            </button>
            <button className="btn-primary !bg-red-600 !border-red-600" onClick={removeUser} disabled={busy}>
              {busy ? 'Removing…' : 'Remove Account'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

interface DraftRule {
  sale: string;
  repair: string;
  active: boolean;
}

function CommissionRulesCard() {
  const { user, settings, refreshSettings } = useAuth();
  const { toast } = useToast();
  const editable = user!.role === 'owner_admin';
  const [draft, setDraft] = useState<Record<string, DraftRule>>({});
  const [saving, setSaving] = useState(false);

  const staff = useLiveQuery(() => db.users_offline.orderBy('display_name').toArray(), [], []);

  const saved = useMemo(() => {
    const map = new Map<string, CommissionRule>();
    for (const rule of settings.commission_rules ?? []) map.set(rule.staff_id, rule);
    return map;
  }, [settings.commission_rules]);

  function view(staffId: string): DraftRule {
    const override = draft[staffId];
    if (override) return override;
    const rule = saved.get(staffId);
    return {
      sale: rule ? String(rule.sale_rate_pct) : '',
      repair: rule ? String(rule.repair_rate_pct) : '',
      active: rule ? rule.active : true,
    };
  }

  function set(staffId: string, patch: Partial<DraftRule>) {
    setDraft((current) => ({ ...current, [staffId]: { ...view(staffId), ...patch } }));
  }

  async function save() {
    const rules: CommissionRule[] = [];
    for (const person of staff ?? []) {
      const value = view(person.id);
      const sale = Number(value.sale || 0);
      const repair = Number(value.repair || 0);
      const valid = (rate: number) => Number.isFinite(rate) && rate >= 0 && rate <= 100;
      if (!valid(sale) || !valid(repair)) {
        toast('error', `Rates for ${person.display_name} must be between 0 and 100`);
        return;
      }
      if (sale === 0 && repair === 0) continue;
      rules.push({
        id: saved.get(person.id)?.id ?? uuid(),
        staff_id: person.id,
        staff_name: person.display_name,
        sale_rate_pct: sale,
        repair_rate_pct: repair,
        active: value.active,
      });
    }
    setSaving(true);
    try {
      await updateSettings({ commission_rules: rules });
      await refreshSettings();
      await logAudit({
        action: 'commission_rules_updated',
        entity_type: 'settings',
        entity_id: settings.id,
        before: { rules: settings.commission_rules ?? [] },
        after: { rules },
        actorId: user!.id,
        actorName: user!.display_name,
      });
      setDraft({});
      toast('success', 'Commission rules saved — will sync to the server');
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not save commission rules');
    } finally {
      setSaving(false);
    }
  }

  const activeCount = (settings.commission_rules ?? []).filter((rule) => rule.active).length;

  return (
    <div className="card p-5">
      <div className="mb-1 flex flex-wrap items-center justify-between gap-3">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-200">
          <Percent className="h-4 w-4 text-emerald-400" /> Staff Commissions
        </h2>
        <Link to="/shifts" className="text-xs text-emerald-400 hover:text-emerald-300">
          View monthly report
        </Link>
      </div>
      <p className="text-xs text-slate-500">
        Commission is calculated monthly from completed sales by each staff member and repair collections they
        record. {activeCount} staff member{activeCount === 1 ? '' : 's'} currently {activeCount === 1 ? 'has' : 'have'}{' '}
        an active rule.
      </p>

      {!editable && (
        <p className="mt-3 rounded-lg border border-amber-500/30 bg-amber-950/40 px-4 py-3 text-xs text-amber-200">
          Commission rates are managed by the store owner.
        </p>
      )}

      <div className="mt-4 space-y-3">
        {(staff ?? []).map((person) => {
          const value = view(person.id);
          return (
            <div key={person.id} className="flex flex-wrap items-end gap-3 rounded-lg border border-navy-600 p-3">
              <div className="min-w-[140px] flex-1">
                <div className="text-xs font-medium text-slate-200">{person.display_name}</div>
                <div className="text-[10px] uppercase tracking-wide text-slate-500">
                  {person.role.replace(/_/g, ' ')}
                </div>
              </div>
              <div className="w-28">
                <label className="label">Sales %</label>
                <input
                  className="input"
                  inputMode="decimal"
                  placeholder="0"
                  value={value.sale}
                  disabled={!editable}
                  onChange={(event) => set(person.id, { sale: event.target.value })}
                />
              </div>
              <div className="w-28">
                <label className="label">Repairs %</label>
                <input
                  className="input"
                  inputMode="decimal"
                  placeholder="0"
                  value={value.repair}
                  disabled={!editable}
                  onChange={(event) => set(person.id, { repair: event.target.value })}
                />
              </div>
              <label className="flex items-center gap-2 pb-2 text-xs text-slate-300">
                <input
                  type="checkbox"
                  className="h-4 w-4 accent-emerald-500"
                  checked={value.active}
                  disabled={!editable}
                  onChange={(event) => set(person.id, { active: event.target.checked })}
                />
                Active
              </label>
              {(value.sale !== '' || value.repair !== '') && editable && (
                <button
                  type="button"
                  className="btn-ghost !px-2 !py-1 text-xs text-red-300"
                  onClick={() => set(person.id, { sale: '', repair: '' })}
                >
                  <Trash2 className="h-3.5 w-3.5" /> Clear
                </button>
              )}
            </div>
          );
        })}
        {(staff ?? []).length === 0 && (
          <p className="text-xs text-slate-500">Add staff accounts above to set commission rates for them.</p>
        )}
      </div>

      {editable && (
        <div className="mt-4 flex items-center justify-between gap-3">
          <p className="text-[11px] text-slate-500">Leave both rates at 0 to exclude a staff member.</p>
          <button type="button" className="btn-primary !py-1.5 text-xs" onClick={() => void save()} disabled={saving}>
            <Save className="h-4 w-4" /> {saving ? 'Saving…' : 'Save Commission Rules'}
          </button>
        </div>
      )}
    </div>
  );
}
