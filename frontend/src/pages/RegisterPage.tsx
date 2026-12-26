import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Building2, Lock, Mail, Phone, ScanBarcode, Store, User } from 'lucide-react';
import { useAuth } from '../context/AuthContext';

const CURRENCIES: Array<{ code: string; symbol: string }> = [
  { code: 'NGN', symbol: '₦' },
  { code: 'USD', symbol: '$' },
  { code: 'GHS', symbol: '₵' },
  { code: 'KES', symbol: 'KSh' },
  { code: 'ZAR', symbol: 'R' },
  { code: 'GBP', symbol: '£' },
  { code: 'EUR', symbol: '€' },
];

export function RegisterPage() {
  const { register } = useAuth();
  const [businessName, setBusinessName] = useState('');
  const [storeSlug, setStoreSlug] = useState('');
  const [ownerName, setOwnerName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [currency, setCurrency] = useState('NGN');
  const [branchName, setBranchName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await register({
        business_name: businessName.trim(),
        store_slug: storeSlug.trim() || undefined,
        owner_name: ownerName.trim(),
        email: email.trim(),
        phone: phone.trim(),
        password,
        default_currency: currency,
        main_branch_name: branchName.trim() || undefined,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Registration failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-navy-950 p-4">
      <div className="w-full max-w-md">
        <div className="mb-6 flex items-center justify-center gap-3">
          <div className="rounded-xl bg-emerald-500/10 p-3">
            <ScanBarcode className="h-9 w-9 text-emerald-400" />
          </div>
          <div>
            <h1 className="text-2xl font-bold tracking-wide text-slate-100">CapaPOS</h1>
            <p className="text-xs text-slate-500">Create your store account</p>
          </div>
        </div>

        <form onSubmit={submit} className="card space-y-4 p-6">
          <div>
            <label className="label" htmlFor="reg-business">
              Business name
            </label>
            <div className="relative">
              <Building2 className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-500" />
              <input
                id="reg-business"
                className="input pl-9"
                value={businessName}
                onChange={(e) => setBusinessName(e.target.value)}
                placeholder="e.g. Capa Electronics"
                required
                autoFocus
              />
            </div>
          </div>
          <div>
            <label className="label" htmlFor="reg-slug">
              Store ID (used for staff sign-in — optional, auto-generated)
            </label>
            <div className="relative">
              <Store className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-500" />
              <input
                id="reg-slug"
                className="input pl-9 lowercase"
                value={storeSlug}
                onChange={(e) => setStoreSlug(e.target.value.replace(/[^a-z0-9-]/g, '').slice(0, 63))}
                placeholder="e.g. capa-electronics"
              />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="label" htmlFor="reg-owner">
                Owner name
              </label>
              <div className="relative">
                <User className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-500" />
                <input
                  id="reg-owner"
                  className="input pl-9"
                  value={ownerName}
                  onChange={(e) => setOwnerName(e.target.value)}
                  required
                />
              </div>
            </div>
            <div>
              <label className="label" htmlFor="reg-branch">
                Main branch
              </label>
              <input
                id="reg-branch"
                className="input"
                value={branchName}
                onChange={(e) => setBranchName(e.target.value)}
                placeholder="Main Branch"
              />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="label" htmlFor="reg-email">
                Email
              </label>
              <div className="relative">
                <Mail className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-500" />
                <input
                  id="reg-email"
                  type="email"
                  className="input pl-9"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                />
              </div>
            </div>
            <div>
              <label className="label" htmlFor="reg-phone">
                Phone
              </label>
              <div className="relative">
                <Phone className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-500" />
                <input
                  id="reg-phone"
                  type="tel"
                  className="input pl-9"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  required
                />
              </div>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="label" htmlFor="reg-password">
                Password
              </label>
              <div className="relative">
                <Lock className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-500" />
                <input
                  id="reg-password"
                  type="password"
                  className="input pl-9"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete="new-password"
                  minLength={6}
                  required
                />
              </div>
            </div>
            <div>
              <label className="label" htmlFor="reg-currency">
                Currency
              </label>
              <select
                id="reg-currency"
                className="input"
                value={currency}
                onChange={(e) => setCurrency(e.target.value)}
              >
                {CURRENCIES.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.code} ({c.symbol})
                  </option>
                ))}
              </select>
            </div>
          </div>

          {error && (
            <p className="rounded-lg border border-red-500/30 bg-red-950/50 px-3 py-2 text-xs text-red-300">
              {error}
            </p>
          )}

          <button type="submit" className="btn-primary w-full" disabled={busy}>
            {busy ? 'Creating your store…' : 'Create Store'}
          </button>
          <p className="text-center text-[11px] text-slate-500">
            You will be signed in as the store owner. Default staff PIN: 1234 — change it in Settings.
          </p>
        </form>

        <p className="mt-4 text-center text-xs text-slate-600">
          Already have a store?{' '}
          <Link to="/login" className="text-emerald-400 hover:text-emerald-300">
            Sign in
          </Link>
        </p>
      </div>
    </div>
  );
}
