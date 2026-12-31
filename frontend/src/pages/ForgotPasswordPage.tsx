import { Link, useNavigate } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { ArrowLeft, KeyRound, Mail, Phone, ShieldCheck, Store } from 'lucide-react';
import { db } from '../db/dexie';
import { BrandLogo } from '../components/BrandLogo';
import { isRosterVisible } from '../lib/staffRoster';
import type { Role } from '../lib/types';

const MANAGER_ROLES: Role[] = ['store_manager', 'owner_admin'];

const STEPS = [
  'Open Settings → Staff & Users.',
  'Find the locked account and tap Reset password.',
  'Set the new password, then sign in with it on this till.',
];

/**
 * UchPOS keeps a bcrypt hash, so there is genuinely no "email me a new password" to offer — not even
 * to whoever runs the store. Rather than fake a reset link that would 404, this page states who can
 * issue a new password, lists the managers already cached on this device, and gives the till's own
 * way back in: the PIN, which needs no network and no reset.
 */
export function ForgotPasswordPage() {
  const navigate = useNavigate();
  const users = useLiveQuery(() => db.users_offline.toArray(), [], []);
  const cached = useLiveQuery(() => db.auth_cache.toArray(), [], []);
  const settingsRows = useLiveQuery(() => db.settings.toArray(), [], []);

  const managers = new Map<string, { name: string; username: string; email: string; role: string }>();
  for (const user of users.filter(isRosterVisible)) {
    if (!MANAGER_ROLES.includes(user.role)) continue;
    managers.set(user.id, {
      name: user.display_name || user.username,
      username: user.username,
      email: user.email ?? '',
      role: user.role,
    });
  }
  for (const entry of cached) {
    if (!MANAGER_ROLES.includes(entry.role)) continue;
    const known = managers.get(entry.user_id);
    managers.set(entry.user_id, {
      name: known?.name || entry.display_name || entry.username,
      username: entry.username,
      email: known?.email || entry.email || '',
      role: entry.role,
    });
  }
  const contacts = [...managers.values()].sort((a, b) => a.name.localeCompare(b.name));

  const store = settingsRows.find((row) => !row.local_draft) ?? settingsRows[0];
  const phones = [store?.phone, store?.phone_secondary].filter((phone): phone is string => Boolean(phone));

  return (
    <div className="flex min-h-screen items-center justify-center bg-navy-950 p-4">
      <div className="w-full max-w-lg">
        <div className="mb-6 flex items-center justify-center gap-3">
          <Link to="/" aria-label="Go to UchPOS home" className="transition-opacity hover:opacity-80">
            <BrandLogo variant="full" subtitle="Offline-first inventory & POS" />
          </Link>
        </div>

        <div className="card space-y-5 p-6">
          <div>
            <h1 className="text-lg font-semibold text-slate-100">Forgot your password?</h1>
            <p className="mt-1 text-sm text-slate-400">
              UchPOS stores a one-way hash of every password, so no server, support inbox or admin panel
              can read yours out and send it back. A manager or store owner sets a new one for you — the
              steps are below.
            </p>
          </div>

          <div className="rounded-lg border border-navy-700 bg-navy-800/60 p-4">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-100">
              <KeyRound className="h-4 w-4 text-emerald-300" /> Still locked out right now?
            </h2>
            <p className="mt-1 text-xs text-slate-400">
              The PIN cached on this till opens it without a network or a reset, so the queue can keep
              moving while you arrange a new password.
            </p>
            <button className="btn-primary mt-3 !py-1.5 text-xs" onClick={() => navigate('/login', { state: { tab: 'pin' } })}>
              <KeyRound className="h-3.5 w-3.5" /> Unlock with my PIN
            </button>
          </div>

          <div className="rounded-lg border border-navy-700 bg-navy-800/60 p-4">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-100">
              <ShieldCheck className="h-4 w-4 text-emerald-300" /> Who can reset it
            </h2>
            <p className="mt-1 text-xs text-slate-400">A manager or the store owner, from their own signed-in till:</p>
            <ol className="mt-2 space-y-1 text-xs text-slate-300">
              {STEPS.map((step, index) => (
                <li key={step} className="flex gap-2">
                  <span className="font-mono text-emerald-300">{index + 1}.</span>
                  <span>{step}</span>
                </li>
              ))}
            </ol>
            <p className="mt-2 text-[11px] text-slate-500">
              A reset also ends the sessions already running under that account, so any other till has to
              sign in again with the new password.
            </p>

            {contacts.length > 0 ? (
              <div className="mt-3 border-t border-navy-700 pt-3">
                <p className="text-[11px] uppercase tracking-wide text-slate-500">
                  Managers signed in on this device
                </p>
                <ul className="mt-2 space-y-1.5">
                  {contacts.map((person) => (
                    <li key={person.username} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                      <span className="font-medium text-slate-200">{person.name}</span>
                      <span className="badge bg-navy-700 text-slate-400">
                        {person.role === 'owner_admin' ? 'Owner' : 'Manager'}
                      </span>
                      {person.email && (
                        <a className="inline-flex items-center gap-1 text-emerald-300 hover:text-emerald-200" href={`mailto:${person.email}`}>
                          <Mail className="h-3 w-3" /> {person.email}
                        </a>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            ) : (
              <p className="mt-3 border-t border-navy-700 pt-3 text-[11px] text-slate-500">
                No manager has signed in on this device yet, so its cache holds no names to ask. Whoever set
                this store up — usually the owner — is the one who can reset it.
              </p>
            )}
          </div>

          {phones.length > 0 && (
            <div className="rounded-lg border border-navy-700 bg-navy-800/60 p-4">
              <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-100">
                <Store className="h-4 w-4 text-emerald-300" /> {store?.store_name || 'This store'}
              </h2>
              <p className="mt-1 text-xs text-slate-400">Call the shop line and ask them to reset it for you.</p>
              <div className="mt-2 flex flex-wrap gap-2">
                {phones.map((phone) => (
                  <a key={phone} className="btn-secondary !py-1.5 text-xs" href={`tel:${phone.replace(/[^\d+]/g, '')}`}>
                    <Phone className="h-3.5 w-3.5" /> {phone}
                  </a>
                ))}
              </div>
            </div>
          )}

          <Link
            to="/login"
            state={{ tab: 'pin' }}
            className="flex items-center justify-center gap-1.5 text-center text-xs font-medium text-emerald-300 hover:text-emerald-200"
          >
            <ArrowLeft className="h-3.5 w-3.5" /> Back to sign in
          </Link>
        </div>
      </div>
    </div>
  );
}
