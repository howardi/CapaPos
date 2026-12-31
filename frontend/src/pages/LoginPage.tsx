import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { CloudOff, KeyRound, Lock, LogIn, Mail, User, Wifi } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { db, listCachedAuthProfiles } from '../db/dexie';
import { useSyncState } from '../context/SyncContext';
import { BrandLogo } from '../components/BrandLogo';
import { PasswordField } from '../components/PasswordField';
import { UserAvatar } from '../components/UserAvatar';
import { ApiError } from '../services/api';
import { syncEngine } from '../services/syncEngine';
import { safeReturnPath } from '../lib/authReturn';
import { forgetRememberedAccount, readRememberedAccount, rememberAccount } from '../lib/loginRemember';
import { isRosterVisible } from '../lib/staffRoster';

interface UnlockProfile {
  id: string;
  username: string;
  display_name: string;
  role: string;
  hasPin: boolean;
  hasPassword: boolean;
  avatarUrl: string;
}

export function LoginPage() {
  const { login, offlineLogin, offlinePasswordLogin } = useAuth();
  const syncState = useSyncState();
  const navigate = useNavigate();
  // A lock is a staff handover, not a cold start: the person at the till already has cached
  // credentials, so the PIN pad must be up and it must send them back to the route the lock left.
  const handoff = useLocation().state as { fromLock?: boolean; returnTo?: unknown; tab?: string } | null;
  const fromLock = handoff?.fromLock === true;
  // The recovery screen sends a locked-out staffer straight to the one credential that still works
  // without a reset, so a tab request from there is honoured exactly like a lock hand-off is.
  const startInPin = fromLock || handoff?.tab === 'pin';
  const returnTo = fromLock ? safeReturnPath(handoff?.returnTo) : null;
  const [mode, setMode] = useState<'online' | 'pin'>(() => (startInPin ? 'pin' : 'online'));
  const [method, setMethod] = useState<'pin' | 'password'>('pin');
  const [account, setAccount] = useState(() => readRememberedAccount(window.localStorage));
  const [remember, setRemember] = useState(() => Boolean(readRememberedAccount(window.localStorage)));
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [pin, setPin] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const cachedProfiles = useLiveQuery(() => listCachedAuthProfiles(), []);
  const legacyUsers = useLiveQuery(() => db.users_offline.orderBy('display_name').toArray(), []);

  // Cached credentials are the whole offline story: a device that signed in once can
  // unlock again with no network, so both the v12 cache and the older PIN table count.
  const profiles = useMemo<UnlockProfile[]>(() => {
    const merged = new Map<string, UnlockProfile>();
    for (const user of legacyUsers ?? []) {
      // A suspended or deleted account stays in this table as a name for the reports, but it must not
      // offer itself up as a tile on the unlock pad.
      if (!isRosterVisible(user)) continue;
      merged.set(user.id, {
        id: user.id,
        username: user.username,
        display_name: user.display_name,
        role: user.role,
        hasPin: Boolean(user.pin_hash),
        hasPassword: false,
        avatarUrl: user.avatar_url ?? '',
      });
    }
    for (const entry of cachedProfiles ?? []) {
      const legacy = merged.get(entry.user_id);
      merged.set(entry.user_id, {
        id: entry.user_id,
        username: entry.username,
        display_name: entry.display_name,
        role: entry.role,
        hasPin: Boolean(entry.pin_hash) || Boolean(legacy?.hasPin),
        hasPassword: Boolean(entry.verifier_hash),
        avatarUrl: entry.avatar_url || legacy?.avatarUrl || '',
      });
    }
    return [...merged.values()].sort((a, b) => a.display_name.localeCompare(b.display_name));
  }, [cachedProfiles, legacyUsers]);

  const chosen = useMemo(
    () => profiles.find((p) => p.id === selectedId) ?? profiles[0],
    [profiles, selectedId],
  );
  const online = syncState.online;
  const pinRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (profiles.length === 0) return;
    setMode(online && !startInPin ? 'online' : 'pin');
  }, [online, profiles.length, startInPin]);

  // "Online" in the browser is not "the API answers", so probe before trusting the tab choice. The
  // pad can sit open long enough for that first answer to go stale — a sleeping server wakes, a
  // hotspot returns — so ask again whenever the tab is looked at.
  useEffect(() => {
    let lastProbe = 0;
    const probe = () => {
      const now = Date.now();
      // Switching back to a tab fires focus and visibilitychange for the same visit.
      if (now - lastProbe < 2_000) return;
      lastProbe = now;
      void syncEngine.probeReachability();
    };
    probe();
    window.addEventListener('focus', probe);
    document.addEventListener('visibilitychange', probe);
    return () => {
      window.removeEventListener('focus', probe);
      document.removeEventListener('visibilitychange', probe);
    };
  }, []);

  useEffect(() => {
    if (mode !== 'pin') return;
    setPin('');
    setPassword('');
    setError('');
    if (chosen) {
      setSelectedId(chosen.id);
      setIdentifier(chosen.username);
    }
    (method === 'pin' ? pinRef : passwordRef).current?.focus();
  }, [mode, method, chosen?.id]);

  /** A hand-off resumes the route the till was locked on; anything else starts on the dashboard. */
  const resumeLockedRoute = () => {
    if (fromLock) navigate(returnTo ?? '/', { replace: true });
  };

  const submitOnline = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await login(account, password);
      // Only the name survives in storage, and only while the box is ticked — a till handed to the
      // next shift must not keep advertising who was here before.
      if (remember) rememberAccount(window.localStorage, account);
      else forgetRememberedAccount(window.localStorage);
      setPassword('');
      resumeLockedRoute();
    } catch (err) {
      if (err instanceof ApiError && err.status === 0) {
        // A sleeping server is not a dead end: hand the operator straight to the unlock
        // method that needs no connection at all.
        if (profiles.length > 0) {
          setError('Cannot reach the server. Sign in below with the PIN or password cached on this device.');
          setMode('pin');
        } else {
          setError('Cannot reach the server, and this device has no cached credentials yet. Check the connection and try again.');
        }
      } else {
        setError(err instanceof Error ? err.message : 'Login failed');
      }
    } finally {
      setBusy(false);
    }
  };

  const submitOffline = async (event: React.FormEvent) => {
    event.preventDefault();
    const who = identifier.trim();
    if (!who) return;
    setBusy(true);
    setError('');
    try {
      if (method === 'pin') await offlineLogin(who, pin);
      else await offlinePasswordLogin(who, password);
      resumeLockedRoute();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unlock failed');
      if (method === 'pin') {
        setPin('');
        pinRef.current?.focus();
      } else {
        setPassword('');
        passwordRef.current?.focus();
      }
    } finally {
      setBusy(false);
    }
  };

  const switchMethod = (next: 'pin' | 'password'): void => {
    setMethod(next);
    setError('');
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-navy-950 p-4">
      <div className="w-full max-w-md">
        <div className="mb-6 flex items-center justify-center gap-3">
          <Link to="/" aria-label="Go to UchPOS home" className="transition-opacity hover:opacity-80">
            <BrandLogo variant="full" subtitle="Offline-first inventory & POS" />
          </Link>
        </div>

        {!online && (
          <div className="mb-3 flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-950/40 px-3 py-2.5 text-xs text-amber-200">
            <CloudOff className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              <span className="font-semibold">Offline Mode</span> — sign in with your cached PIN or
              password. Everything you sell or edit is queued and syncs by itself once you reconnect.
            </span>
          </div>
        )}

        <div className="card p-6">
          <div className="mb-5 grid grid-cols-2 gap-2 rounded-lg bg-navy-800 p-1">
            <button
              onClick={() => setMode('online')}
              className={`flex min-h-11 items-center justify-center gap-2 rounded-md px-2 py-2 text-center text-[13px] font-medium leading-tight transition-colors sm:text-sm ${
                mode === 'online' ? 'bg-navy-700 text-emerald-300' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Wifi className="h-4 w-4 shrink-0" /> Online Sign In
            </button>
            <button
              onClick={() => setMode('pin')}
              disabled={profiles.length === 0}
              className={`flex min-h-11 items-center justify-center gap-2 rounded-md px-2 py-2 text-center text-[13px] font-medium leading-tight transition-colors disabled:opacity-40 sm:text-sm ${
                mode === 'pin' ? 'bg-navy-700 text-emerald-300' : 'text-slate-400 hover:text-slate-200'
              }`}
              title={
                profiles.length
                  ? 'Unlock with a PIN or password cached on this device'
                  : 'No cached profiles yet — sign in online once on this device'
              }
            >
              <KeyRound className="h-4 w-4 shrink-0" /> PIN Unlock (Offline Ready)
            </button>
          </div>

          {mode === 'online' ? (
            <form onSubmit={submitOnline} className="space-y-4">
              <div>
                <label className="label" htmlFor="account">
                  Email or username
                </label>
                <div className="relative">
                  <Mail className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-500" />
                  <input
                    id="account"
                    className="input pl-9"
                    value={account}
                    onChange={(e) => setAccount(e.target.value)}
                    autoComplete="username"
                    placeholder="owner@yourstore.com"
                    required
                    autoFocus
                  />
                </div>
              </div>
              <div>
                <label className="label" htmlFor="password">
                  Password
                </label>
                <PasswordField
                  id="password"
                  icon={Lock}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete="current-password"
                  required
                />
              </div>
              <div className="flex items-center justify-between gap-3">
                <label className="flex min-h-11 cursor-pointer items-center gap-2 text-xs text-slate-400">
                  <input
                    type="checkbox"
                    className="h-4 w-4 shrink-0 accent-emerald-500"
                    checked={remember}
                    onChange={(e) => setRemember(e.target.checked)}
                  />
                  Remember me on this device
                </label>
                <Link
                  to="/forgot-password"
                  className="shrink-0 text-xs font-medium text-emerald-300 hover:text-emerald-200"
                >
                  Forgot password?
                </Link>
              </div>
              <button type="submit" className="btn-primary w-full" disabled={busy}>
                <LogIn className="h-4 w-4" />
                {busy ? 'Signing in…' : 'Sign In'}
              </button>
              <p className="text-center text-xs text-slate-500">
                Signing in online caches this account on the device for offline unlock.
              </p>
            </form>
          ) : (
            <form onSubmit={submitOffline} className="space-y-4">
              {profiles.length > 0 && (
                <div>
                  <span className="label">Who is on this till?</span>
                  <div className="grid grid-cols-2 gap-2">
                    {profiles.map((profile) => (
                      <button
                        type="button"
                        key={profile.id}
                        onClick={() => {
                          setSelectedId(profile.id);
                          setIdentifier(profile.username);
                          setError('');
                          if (method === 'password' && !profile.hasPassword) switchMethod('pin');
                        }}
                        className={`flex min-h-14 items-center gap-2 rounded-lg border px-2.5 py-2 text-left transition-colors ${
                          chosen?.id === profile.id
                            ? 'border-emerald-500/60 bg-emerald-950/40'
                            : 'border-navy-700 bg-navy-800/60 hover:border-navy-600'
                        }`}
                      >
                        <UserAvatar
                          name={profile.display_name}
                          avatarUrl={profile.avatarUrl}
                          className="h-8 w-8 text-xs"
                        />
                        <span className="min-w-0">
                          <span className="block truncate text-sm font-medium text-slate-100">
                            {profile.display_name}
                          </span>
                          <span className="block truncate text-[11px] text-slate-400">
                            {profile.role.replace(/_/g, ' ')} ·{' '}
                            {[profile.hasPin && 'PIN', profile.hasPassword && 'password']
                              .filter(Boolean)
                              .join(' + ') || 'no cache'}
                          </span>
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div>
                <label className="label" htmlFor="offline-account">
                  Username or email
                </label>
                <div className="relative">
                  <User className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-500" />
                  <input
                    id="offline-account"
                    className="input pl-9"
                    value={identifier}
                    onChange={(e) => setIdentifier(e.target.value)}
                    autoComplete="username"
                    required
                  />
                </div>
              </div>

              {method === 'pin' ? (
                <div>
                  <label className="label" htmlFor="pin">
                    4–6 digit PIN
                  </label>
                  <PasswordField
                    id="pin"
                    ref={pinRef}
                    secretLabel="PIN"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    maxLength={6}
                    className="pl-11 text-center font-mono text-xl tracking-[0.5em]"
                    value={pin}
                    onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    required
                  />
                </div>
              ) : (
                <div>
                  <label className="label" htmlFor="offline-password">
                    Password
                  </label>
                  <PasswordField
                    id="offline-password"
                    ref={passwordRef}
                    icon={Lock}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    autoComplete="current-password"
                    required
                  />
                  <p className="mt-1.5 text-[11px] text-slate-500">
                    Checked against an encrypted verifier stored on this device — your password
                    itself is never saved.
                  </p>
                </div>
              )}

              <button type="submit" className="btn-primary w-full" disabled={busy || !identifier.trim() || (method === 'pin' && pin.length < 4)}>
                {busy ? 'Unlocking…' : 'Unlock Terminal'}
              </button>

              <button
                type="button"
                onClick={() => switchMethod(method === 'pin' ? 'password' : 'pin')}
                className="w-full text-center text-xs font-medium text-emerald-300 hover:text-emerald-200"
              >
                {method === 'pin' ? 'Unlock with a cached password instead' : 'Unlock with a PIN instead'}
              </button>

              <p className="text-center text-xs text-slate-500">
                Forgotten it?{' '}
                <Link to="/forgot-password" className="font-medium text-emerald-300 hover:text-emerald-200">
                  How to get a reset
                </Link>
              </p>
            </form>
          )}

          {error && (
            <p className="mt-4 rounded-lg border border-red-500/30 bg-red-950/50 px-3 py-2 text-xs text-red-300">
              {error}
            </p>
          )}
        </div>

        <p className="mt-4 text-center text-xs text-slate-600">
          Works fully offline — sales sync automatically when back online.
        </p>
        <p className="mt-2 text-center text-sm text-slate-400">
          Don&apos;t have an account?{' '}
          <Link to="/register" className="font-medium text-emerald-300 hover:text-emerald-200">
            Start free beta →
          </Link>
        </p>
      </div>
    </div>
  );
}
