import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { KeyRound, Save, Store, Upload, UserPlus, Users } from 'lucide-react';
import { db, updateSettings } from '../db/dexie';
import { api } from '../services/api';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { useSyncState } from '../context/SyncContext';
import type { Role } from '../lib/types';

export function SettingsPage() {
  const [tab, setTab] = useState<'store' | 'users'>('store');
  return (
    <div className="space-y-4">
      <div className="flex gap-1 rounded-lg bg-navy-800 p-1 sm:w-72">
        <button
          onClick={() => setTab('store')}
          className={`flex flex-1 items-center justify-center gap-2 rounded-md px-3 py-2 text-sm font-medium transition-colors ${
            tab === 'store' ? 'bg-navy-700 text-emerald-300' : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <Store className="h-4 w-4" /> Store
        </button>
        <button
          onClick={() => setTab('users')}
          className={`flex flex-1 items-center justify-center gap-2 rounded-md px-3 py-2 text-sm font-medium transition-colors ${
            tab === 'users' ? 'bg-navy-700 text-emerald-300' : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <Users className="h-4 w-4" /> Users & PINs
        </button>
      </div>
      {tab === 'store' ? <StoreSettingsForm /> : <UsersManagement />}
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
      <div className="flex justify-end gap-2 sm:col-span-2">
        <button type="submit" className="btn-primary" disabled={busy}>
          <Save className="h-4 w-4" /> {busy ? 'Saving…' : 'Save Settings'}
        </button>
      </div>
    </form>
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
