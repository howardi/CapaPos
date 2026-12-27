import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowLeft, CloudOff, LogIn, ShieldCheck, Store, UserPlus } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useSyncState } from '../context/SyncContext';
import { BrandLogo } from '../components/BrandLogo';
import { CURRENCIES } from '../lib/types';

const TRIAL_COPY = '3 months';

export function RegisterPage() {
  const { register } = useAuth();
  const syncState = useSyncState();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [form, setForm] = useState({
    business_name: '',
    owner_name: '',
    email: '',
    phone: '',
    username: '',
    password: '',
    confirm: '',
    pin: '',
    currency_code: 'NGN',
  });

  const online = syncState.online;
  const set = (key: keyof typeof form) => (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setForm((prev) => ({ ...prev, [key]: event.target.value }));

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError('');
    if (form.password.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }
    if (form.password !== form.confirm) {
      setError('The two passwords do not match.');
      return;
    }
    if (!/^\d{4,6}$/.test(form.pin)) {
      setError('The till PIN must be 4 to 6 digits — staff use it to unlock the terminal offline.');
      return;
    }
    setBusy(true);
    try {
      await register({
        business_name: form.business_name.trim(),
        owner_name: form.owner_name.trim(),
        email: form.email.trim(),
        phone: form.phone.trim(),
        username: form.username.trim(),
        password: form.password,
        pin: form.pin,
        currency_code: form.currency_code,
      });
      navigate('/onboarding', { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create your store. Check your connection.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-navy-950 px-4 py-8">
      <div className="mx-auto w-full max-w-xl">
        <Link
          to="/login"
          className="mb-6 inline-flex items-center gap-2 text-sm text-slate-400 transition-colors hover:text-emerald-300"
        >
          <ArrowLeft className="h-4 w-4" /> Back to sign in
        </Link>

        <div className="mb-6 flex items-center justify-center gap-3">
          <BrandLogo variant="full" subtitle="Offline-first inventory & POS" />
        </div>

        <div className="card p-6">
          <h1 className="text-lg font-semibold text-slate-100">Create your store</h1>
          <p className="mt-1 flex items-start gap-2 text-sm text-slate-400">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
            <span>
              Founding Beta: free for {TRIAL_COPY}, no card required. Your stock, sales and staff stay in
              their own private space.
            </span>
          </p>

          {!online && (
            <p className="mt-4 flex items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-950/50 px-3 py-2 text-xs text-amber-300">
              <CloudOff className="h-4 w-4 shrink-0" />
              You appear to be offline, so the store cannot be created yet. Sign in works offline once the store
              exists.
            </p>
          )}

          <form onSubmit={submit} className="mt-5 space-y-4">
            <div>
              <label className="label" htmlFor="business_name">
                Store name
              </label>
              <div className="relative">
                <Store className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-500" />
                <input
                  id="business_name"
                  className="input pl-9"
                  value={form.business_name}
                  onChange={set('business_name')}
                  placeholder="Uchpos Electronics"
                  autoComplete="organization"
                  required
                  maxLength={120}
                />
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className="label" htmlFor="owner_name">
                  Owner name <span className="text-slate-500">(optional)</span>
                </label>
                <input
                  id="owner_name"
                  className="input"
                  value={form.owner_name}
                  onChange={set('owner_name')}
                  autoComplete="name"
                  maxLength={120}
                />
              </div>
              <div>
                <label className="label" htmlFor="currency_code">
                  Currency
                </label>
                <select id="currency_code" className="input" value={form.currency_code} onChange={set('currency_code')}>
                  {CURRENCIES.map((currency) => (
                    <option key={currency.code} value={currency.code}>
                      {currency.symbol} {currency.code} — {currency.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className="label" htmlFor="email">
                  Email <span className="text-slate-500">(optional)</span>
                </label>
                <input
                  id="email"
                  type="email"
                  className="input"
                  value={form.email}
                  onChange={set('email')}
                  autoComplete="email"
                  maxLength={160}
                />
              </div>
              <div>
                <label className="label" htmlFor="phone">
                  Phone <span className="text-slate-500">(optional)</span>
                </label>
                <input
                  id="phone"
                  type="tel"
                  className="input"
                  value={form.phone}
                  onChange={set('phone')}
                  autoComplete="tel"
                  maxLength={40}
                />
              </div>
            </div>

            <div className="border-t border-navy-700 pt-4">
              <h2 className="text-sm font-semibold text-slate-200">Your login</h2>
              <div className="mt-3 space-y-4">
                <div>
                  <label className="label" htmlFor="username">
                    Username
                  </label>
                  <input
                    id="username"
                    className="input"
                    value={form.username}
                    onChange={set('username')}
                    placeholder="uchpos-owner"
                    autoComplete="username"
                    required
                    minLength={3}
                    maxLength={64}
                  />
                  <p className="mt-1 text-xs text-slate-500">
                    Usernames are unique across UchPOS, so add your store initial if a common name is taken.
                  </p>
                </div>
                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <label className="label" htmlFor="password">
                      Password
                    </label>
                    <input
                      id="password"
                      type="password"
                      className="input"
                      value={form.password}
                      onChange={set('password')}
                      autoComplete="new-password"
                      required
                      minLength={8}
                      maxLength={128}
                    />
                  </div>
                  <div>
                    <label className="label" htmlFor="confirm">
                      Repeat password
                    </label>
                    <input
                      id="confirm"
                      type="password"
                      className="input"
                      value={form.confirm}
                      onChange={set('confirm')}
                      autoComplete="new-password"
                      required
                      minLength={8}
                      maxLength={128}
                    />
                  </div>
                </div>
                <div>
                  <label className="label" htmlFor="pin">
                    Till PIN (4–6 digits)
                  </label>
                  <input
                    id="pin"
                    type="password"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    maxLength={6}
                    className="input max-w-[12rem] text-center font-mono text-lg tracking-[0.4em]"
                    value={form.pin}
                    onChange={(e) => setForm((p) => ({ ...p, pin: e.target.value.replace(/\D/g, '').slice(0, 6) }))}
                    required
                  />
                  <p className="mt-1 text-xs text-slate-500">
                    Lets you reopen the till on a shop device with no internet.
                  </p>
                </div>
              </div>
            </div>

            {error && (
              <p className="rounded-lg border border-red-500/30 bg-red-950/50 px-3 py-2 text-xs text-red-300">
                {error}
              </p>
            )}

            <button type="submit" className="btn-primary w-full" disabled={busy || !online}>
              <UserPlus className="h-4 w-4" />
              {busy ? 'Creating your store…' : 'Create store & start free trial'}
            </button>
          </form>

          <p className="mt-4 text-center text-sm text-slate-400">
            Already have a store?{' '}
            <Link to="/login" className="inline-flex items-center gap-1 font-medium text-emerald-300 hover:text-emerald-200">
              <LogIn className="h-3.5 w-3.5" /> Sign in
            </Link>
          </p>
        </div>

        <p className="mt-4 text-center text-xs text-slate-600">
          Works fully offline — sales sync automatically when back online.
        </p>
      </div>
    </div>
  );
}
