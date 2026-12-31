import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  Building2,
  Check,
  FileSpreadsheet,
  ImagePlus,
  PackagePlus,
  Printer,
  ShieldCheck,
  Store,
  Users,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { updateSettings } from '../db/dexie';
import { phonePlaceholder } from '../lib/whatsapp';
import { api } from '../services/api';
import { BrandLogo } from '../components/BrandLogo';
import { PasswordField } from '../components/PasswordField';
import { CURRENCIES, type ReceiptFormat } from '../lib/types';

const PAPER_TO_FORMAT: Record<string, ReceiptFormat> = {
  '80mm': 'thermal_80mm',
  '58mm': 'thermal_58mm',
  A4: 'invoice_a4',
};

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
    image.onerror = () => reject(new Error('image decode failed'));
    image.src = dataUrl;
  });
  const scale = Math.min(1, maxSide / Math.max(image.width, image.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(image.width * scale));
  canvas.height = Math.max(1, Math.round(image.height * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) return dataUrl;
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/png');
}

export function OnboardingPage() {
  const { user, settings, refreshSettings } = useAuth();
  const { toast } = useToast();
  const navigate = useNavigate();

  const [step, setStep] = useState(0);
  const [busy, setBusy] = useState(false);

  // Step 1 — store profile
  const [storeName, setStoreName] = useState(settings.store_name !== 'My Store' ? settings.store_name : '');
  const [address, setAddress] = useState(settings.address);
  const [phone, setPhone] = useState(settings.phone);
  const [email, setEmail] = useState(settings.email);
  const [currencyCode, setCurrencyCode] = useState(settings.currency_code ?? 'NGN');
  const [logoUrl, setLogoUrl] = useState(settings.store_logo_url);

  // Step 2 — first branch
  const [branchName, setBranchName] = useState(settings.branch_name !== 'Main Branch' ? settings.branch_name : 'Main Shop');
  const [paperSize, setPaperSize] = useState('80mm');

  // Step 3 — security & staff
  const [ownerPin, setOwnerPin] = useState('');
  const [ownerPin2, setOwnerPin2] = useState('');
  const [addStaff, setAddStaff] = useState(false);
  const [staffName, setStaffName] = useState('');
  const [staffUsername, setStaffUsername] = useState('');
  const [staffPassword, setStaffPassword] = useState('');
  const [staffPin, setStaffPin] = useState('');

  const currency = CURRENCIES.find((c) => c.code === currencyCode) ?? CURRENCIES[0];

  function next() {
    if (step === 0 && !storeName.trim()) return toast('error', 'Store name is required');
    if (step === 1 && !branchName.trim()) return toast('error', 'Branch name is required');
    setStep((s) => Math.min(3, s + 1));
  }

  function back() {
    setStep((s) => Math.max(0, s - 1));
  }

  async function onLogoFile(file: File | undefined) {
    if (!file) return;
    try {
      setLogoUrl(await resizeToDataUrl(file, 400));
    } catch {
      toast('error', 'Could not read that image');
    }
  }

  async function finish(target = '/') {
    setBusy(true);
    try {
      if (ownerPin) {
        if (!/^\d{4}$/.test(ownerPin)) throw new Error('Manager override PIN must be exactly 4 digits');
        if (ownerPin !== ownerPin2) throw new Error('PINs do not match');
        await api.updateUser(user!.id, { pin: ownerPin });
      }
      if (addStaff) {
        if (!staffName.trim() || !staffUsername.trim() || staffPassword.length < 6 || !/^\d{4,6}$/.test(staffPin)) {
          throw new Error('Fill the cashier details: name, username, a password of 6+ characters and a 4–6 digit PIN');
        }
        await api.createUser({
          username: staffUsername.trim(),
          display_name: staffName.trim(),
          role: 'cashier',
          password: staffPassword,
          pin: staffPin,
        });
      }
      await updateSettings({
        store_name: storeName.trim(),
        address: address.trim(),
        phone: phone.trim(),
        email: email.trim(),
        currency_code: currency.code,
        currency_symbol: currency.symbol,
        currency_decimal_places: currency.decimal_places,
        store_logo_url: logoUrl,
        branch_name: branchName.trim(),
        print: { ...(settings.print ?? {}), format: PAPER_TO_FORMAT[paperSize] },
        onboarding_completed: true,
      });
      await refreshSettings();
      toast('success', `Welcome to UchPOS, ${storeName.trim()}! Your store is ready.`);
      navigate(target, { replace: true });
    } catch (err) {
      toast('error', err instanceof Error ? err.message : 'Could not finish setup');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-screen flex-col bg-navy-950">
      <header className="border-b border-navy-800 px-4 py-4 sm:px-8">
        <div className="mx-auto flex max-w-2xl items-center justify-between">
          <BrandLogo variant="compact" />
          <span className="text-xs text-slate-500">
            Step {step + 1} of 4 — {['Store Profile', 'First Branch', 'Security & Staff', 'Starter Inventory'][step]}
          </span>
        </div>
        <div className="mx-auto mt-3 flex max-w-2xl gap-1.5">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className={`h-1 flex-1 rounded-full ${i <= step ? 'bg-emerald-400' : 'bg-navy-800'}`} />
          ))}
        </div>
      </header>

      <main className="flex flex-1 items-start justify-center px-4 py-8 sm:px-8">
        <div className="card w-full max-w-2xl p-6">
          {step === 0 && (
            <section className="space-y-4">
              <h1 className="flex items-center gap-2 text-base font-semibold text-slate-100">
                <Store className="h-4 w-4 text-emerald-400" /> Tell us about your store
              </h1>
              <div className="space-y-3">
                <div>
                  <label className="label">Store name *</label>
                  <input className="input" value={storeName} onChange={(e) => setStoreName(e.target.value)} placeholder="e.g. Uche Phones & Gadgets" />
                </div>
                <div>
                  <label className="label">Address</label>
                  <input className="input" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Shop address" />
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label className="label">Phone</label>
                    <input className="input" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder={phonePlaceholder(settings)} />
                  </div>
                  <div>
                    <label className="label">Email</label>
                    <input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@store.com" />
                  </div>
                </div>
                <div>
                  <label className="label">Currency</label>
                  <select className="input" value={currencyCode} onChange={(e) => setCurrencyCode(e.target.value)}>
                    {CURRENCIES.map((c) => (
                      <option key={c.code} value={c.code}>
                        {c.symbol} {c.name} ({c.code})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="label">Store logo (optional)</label>
                  <label className="flex cursor-pointer items-center gap-3 rounded-lg border border-dashed border-navy-600 p-3 text-xs text-slate-400 hover:border-emerald-500/50">
                    <ImagePlus className="h-5 w-5" />
                    {logoUrl ? (
                      <span className="flex items-center gap-2">
                        <img src={logoUrl} alt="logo" className="h-8 w-8 rounded object-contain" /> Logo attached — click to replace
                      </span>
                    ) : (
                      'Upload a logo (PNG/JPG, resized automatically)'
                    )}
                    <input
                      type="file"
                      accept="image/*"
                      className="hidden"
                      onChange={(e) => void onLogoFile(e.target.files?.[0])}
                    />
                  </label>
                </div>
              </div>
            </section>
          )}

          {step === 1 && (
            <section className="space-y-4">
              <h1 className="flex items-center gap-2 text-base font-semibold text-slate-100">
                <Building2 className="h-4 w-4 text-emerald-400" /> Your first branch
              </h1>
              <div>
                <label className="label">Branch name *</label>
                <input className="input" value={branchName} onChange={(e) => setBranchName(e.target.value)} placeholder="Main Shop" />
              </div>
              <div>
                <label className="label">Receipt paper size</label>
                <div className="grid gap-2 sm:grid-cols-3">
                  {(['80mm', '58mm', 'A4'] as const).map((size) => (
                    <button
                      key={size}
                      type="button"
                      onClick={() => setPaperSize(size)}
                      className={`flex flex-col items-center gap-1 rounded-lg border p-3 text-xs ${
                        paperSize === size
                          ? 'border-emerald-500/60 bg-emerald-500/10 text-emerald-300'
                          : 'border-navy-700 text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      <Printer className="h-5 w-5" />
                      {size} thermal
                      <span className="text-[10px] text-slate-500">{size === 'A4' ? 'Full invoice sheet' : 'Standard receipt roll'}</span>
                    </button>
                  ))}
                </div>
                <p className="mt-2 text-[11px] text-slate-500">You can change this any time in Settings → Printing &amp; Receipts.</p>
              </div>
            </section>
          )}

          {step === 2 && (
            <section className="space-y-4">
              <h1 className="flex items-center gap-2 text-base font-semibold text-slate-100">
                <ShieldCheck className="h-4 w-4 text-emerald-400" /> Security &amp; staff
              </h1>
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="label" htmlFor="owner-pin">
                    Your 4-digit Manager Override PIN *
                  </label>
                  <PasswordField
                    id="owner-pin"
                    secretLabel="PIN"
                    inputMode="numeric"
                    maxLength={4}
                    value={ownerPin}
                    onChange={(e) => setOwnerPin(e.target.value.replace(/\D/g, ''))}
                    placeholder="••••"
                  />
                  <p className="mt-1 text-[10px] text-slate-500">Used to approve overrides like discounts and refunds.</p>
                </div>
                <div>
                  <label className="label" htmlFor="owner-pin2">
                    Confirm PIN *
                  </label>
                  <PasswordField
                    id="owner-pin2"
                    secretLabel="PIN confirmation"
                    inputMode="numeric"
                    maxLength={4}
                    value={ownerPin2}
                    onChange={(e) => setOwnerPin2(e.target.value.replace(/\D/g, ''))}
                    placeholder="••••"
                  />
                </div>
              </div>
              <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-300">
                <input type="checkbox" checked={addStaff} onChange={(e) => setAddStaff(e.target.checked)} className="accent-emerald-500" />
                <Users className="h-4 w-4" /> Add my first cashier / technician now
              </label>
              {addStaff && (
                <div className="grid gap-3 rounded-lg border border-navy-700 bg-navy-900/60 p-3 sm:grid-cols-2">
                  <div>
                    <label className="label">Staff display name</label>
                    <input className="input" value={staffName} onChange={(e) => setStaffName(e.target.value)} placeholder="e.g. Ada Obi" />
                  </div>
                  <div>
                    <label className="label">Username</label>
                    <input className="input" value={staffUsername} onChange={(e) => setStaffUsername(e.target.value)} placeholder="ada" autoCapitalize="none" />
                  </div>
                  <div>
                    <label className="label" htmlFor="staff-password">
                      Password (6+ characters)
                    </label>
                    <PasswordField
                      id="staff-password"
                      value={staffPassword}
                      onChange={(e) => setStaffPassword(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="label" htmlFor="staff-pin">
                      Staff PIN (4–6 digits)
                    </label>
                    <PasswordField
                      id="staff-pin"
                      secretLabel="PIN"
                      inputMode="numeric"
                      value={staffPin}
                      onChange={(e) => setStaffPin(e.target.value.replace(/\D/g, ''))}
                      placeholder="••••"
                    />
                  </div>
                </div>
              )}
              <p className="text-[11px] text-slate-500">
                Staff accounts are created on the server — an internet connection is needed for this step. You can add
                more staff later in Settings → Users &amp; PINs.
              </p>
            </section>
          )}

          {step === 3 && (
            <section className="space-y-4">
              <h1 className="flex items-center gap-2 text-base font-semibold text-slate-100">
                <PackagePlus className="h-4 w-4 text-emerald-400" /> Starter inventory (optional)
              </h1>
              <p className="text-xs text-slate-400">
                Get going in seconds — add stock now or start selling right away. You can do all of this later from the
                Inventory and Import pages.
              </p>
              <div className="grid gap-3 sm:grid-cols-2">
                <button
                  className="flex flex-col items-start gap-2 rounded-xl border border-navy-700 bg-navy-900/60 p-4 text-left hover:border-emerald-500/40"
                  onClick={() => void finish('/import-export')}
                  disabled={busy}
                >
                  <FileSpreadsheet className="h-5 w-5 text-sky-400" />
                  <span className="text-sm font-semibold text-slate-200">Import Excel / CSV</span>
                  <span className="text-[11px] text-slate-500">Bring over your existing product list in one go.</span>
                </button>
                <button
                  className="flex flex-col items-start gap-2 rounded-xl border border-navy-700 bg-navy-900/60 p-4 text-left hover:border-emerald-500/40"
                  onClick={() => void finish('/inventory')}
                  disabled={busy}
                >
                  <PackagePlus className="h-5 w-5 text-emerald-400" />
                  <span className="text-sm font-semibold text-slate-200">Add first device</span>
                  <span className="text-[11px] text-slate-500">Register a phone or gadget with IMEI and pricing.</span>
                </button>
              </div>
              <button
                className="w-full rounded-xl border border-navy-700 bg-navy-900/60 p-3 text-center text-xs text-slate-300 hover:border-emerald-500/40"
                onClick={() => void finish('/')}
                disabled={busy}
              >
                Skip for now — go straight to the Dashboard
              </button>
              <div className="flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs text-emerald-300">
                <Check className="h-4 w-4 shrink-0" />
                You're on the 14-day free trial — every feature unlocked, no card required.
              </div>
            </section>
          )}

          <div className="mt-6 flex items-center justify-between border-t border-navy-700 pt-4">
            <button className="btn-secondary" onClick={back} disabled={step === 0 || busy}>
              <ArrowLeft className="h-4 w-4" /> Back
            </button>
            {step < 3 ? (
              <button className="btn-primary" onClick={next}>
                Continue <ArrowRight className="h-4 w-4" />
              </button>
            ) : (
              <button className="btn-primary" onClick={() => void finish()} disabled={busy}>
                <Check className="h-4 w-4" /> {busy ? 'Setting up…' : 'Finish & go to Dashboard'}
              </button>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}
