import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { CloudOff, KeyRound, Lock, LogIn, ScanBarcode, Store, User, Wifi } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { db } from '../db/dexie';
import { useSyncState } from '../context/SyncContext';

export function LoginPage() {
  const { login, offlineLogin } = useAuth();
  const syncState = useSyncState();
  const [mode, setMode] = useState<'online' | 'pin'>('online');
  const [storeSlug, setStoreSlug] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [pin, setPin] = useState('');
  const [selectedUserId, setSelectedUserId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const offlineUsers = useLiveQuery(() => db.users_offline.orderBy('display_name').toArray(), []);
  const pinUser = useMemo(
    () => offlineUsers?.find((u) => u.id === selectedUserId) ?? offlineUsers?.[0],
    [offlineUsers, selectedUserId],
  );
  const online = syncState.online;
  const pinRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (offlineUsers && offlineUsers.length > 0) setMode(online ? 'online' : 'pin');
  }, [offlineUsers, online]);

  useEffect(() => {
    if (mode === 'pin') {
      setPin('');
      if (!selectedUserId && offlineUsers?.[0]) setSelectedUserId(offlineUsers[0].id);
      pinRef.current?.focus();
    }
  }, [mode, offlineUsers, selectedUserId]);

  const submitOnline = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await login(username, password, storeSlug.trim() || undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Login failed');
    } finally {
      setBusy(false);
    }
  };

  const submitPin = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!pinUser) return;
    setBusy(true);
    setError('');
    try {
      await offlineLogin(pinUser.id, pin);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Incorrect PIN');
      setPin('');
      pinRef.current?.focus();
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
            <p className="text-xs text-slate-500">Offline-first inventory & POS</p>
          </div>
        </div>

        <div className="card p-6">
          <div className="mb-5 grid grid-cols-2 gap-2 rounded-lg bg-navy-800 p-1">
            <button
              onClick={() => setMode('online')}
              className={`flex items-center justify-center gap-2 rounded-md px-3 py-2 text-sm font-medium transition-colors ${
                mode === 'online' ? 'bg-navy-700 text-emerald-300' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Wifi className="h-4 w-4" /> Online
            </button>
            <button
              onClick={() => setMode('pin')}
              disabled={!offlineUsers || offlineUsers.length === 0}
              className={`flex items-center justify-center gap-2 rounded-md px-3 py-2 text-sm font-medium transition-colors disabled:opacity-40 ${
                mode === 'pin' ? 'bg-navy-700 text-emerald-300' : 'text-slate-400 hover:text-slate-200'
              }`}
              title={offlineUsers?.length ? 'Unlock with PIN' : 'No offline profiles yet — log in online once'}
            >
              <KeyRound className="h-4 w-4" /> PIN Unlock
            </button>
          </div>

          {mode === 'online' ? (
            <form onSubmit={submitOnline} className="space-y-4">
              <div>
                <label className="label" htmlFor="store-slug">
                  Store (leave blank for super admin)
                </label>
                <div className="relative">
                  <Store className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-500" />
                  <input
                    id="store-slug"
                    className="input pl-9"
                    value={storeSlug}
                    onChange={(e) => setStoreSlug(e.target.value)}
                    placeholder="e.g. my-store"
                    autoComplete="organization"
                  />
                </div>
              </div>
              <div>
                <label className="label" htmlFor="username">
                  Username
                </label>
                <div className="relative">
                  <User className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-500" />
                  <input
                    id="username"
                    className="input pl-9"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    autoComplete="username"
                    required
                  />
                </div>
              </div>
              <div>
                <label className="label" htmlFor="password">
                  Password
                </label>
                <div className="relative">
                  <Lock className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-500" />
                  <input
                    id="password"
                    type="password"
                    className="input pl-9"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    autoComplete="current-password"
                    required
                  />
                </div>
              </div>
              {!online && (
                <p className="flex items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-950/50 px-3 py-2 text-xs text-amber-300">
                  <CloudOff className="h-4 w-4 shrink-0" />
                  You appear to be offline. You can still log in with a PIN if this terminal has cached profiles.
                </p>
              )}
              <button type="submit" className="btn-primary w-full" disabled={busy || !online}>
                <LogIn className="h-4 w-4" />
                {busy ? 'Signing in…' : 'Sign In'}
              </button>
            </form>
          ) : (
            <form onSubmit={submitPin} className="space-y-4">
              <div>
                <label className="label" htmlFor="pin-user">
                  Staff member
                </label>
                <select
                  id="pin-user"
                  className="input"
                  value={pinUser?.id ?? ''}
                  onChange={(e) => setSelectedUserId(e.target.value)}
                >
                  {offlineUsers?.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.display_name} ({u.role.replace('_', ' ')})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="label" htmlFor="pin">
                  4–6 digit PIN
                </label>
                <input
                  id="pin"
                  ref={pinRef}
                  type="password"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  maxLength={6}
                  className="input text-center font-mono text-xl tracking-[0.5em]"
                  value={pin}
                  onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  required
                />
              </div>
              <button type="submit" className="btn-primary w-full" disabled={busy || pin.length < 4}>
                {busy ? 'Unlocking…' : 'Unlock Terminal'}
              </button>
            </form>
          )}

          {error && (
            <p className="mt-4 rounded-lg border border-red-500/30 bg-red-950/50 px-3 py-2 text-xs text-red-300">
              {error}
            </p>
          )}
        </div>

        <p className="mt-4 text-center text-xs text-slate-600">
          New store?{' '}
          <Link to="/register" className="text-emerald-400 hover:text-emerald-300">
            Create a free account
          </Link>{' '}
          · Works fully offline — sales sync automatically when back online.
        </p>
      </div>
    </div>
  );
}
