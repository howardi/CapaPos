import { useCallback, useEffect, useState } from 'react';
import { Ban, Building2, CheckCircle2, RefreshCw, ShieldCheck, Users, GitBranch, Boxes } from 'lucide-react';
import { api } from '../services/api';
import type { PlanName, TenantRow } from '../lib/types';
import { useToast } from '../context/ToastContext';

const PLAN_NAMES: PlanName[] = ['trial', 'starter', 'pro', 'enterprise'];

const LIMIT_FIELDS: Array<{ key: 'max_branches' | 'max_users' | 'max_devices'; label: string }> = [
  { key: 'max_branches', label: 'Branches' },
  { key: 'max_users', label: 'Users' },
  { key: 'max_devices', label: 'Devices' },
];

export function SuperAdminPage() {
  const { toast } = useToast();
  const [tenants, setTenants] = useState<TenantRow[]>([]);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingIdSet, setEditingIdSet] = useState(false);

  const load = useCallback(async () => {
    setBusy(true);
    setError('');
    try {
      setTenants(await api.listTenants());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load tenants');
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const patchTenant = async (id: string, patch: { plan_name?: string; status?: string }) => {
    try {
      await api.updateTenantPlan(id, patch);
      await load();
      toast('success', patch.status ? `Tenant ${patch.status === 'suspended' ? 'suspended' : 'reactivated'}` : 'Plan updated');
    } catch (err) {
      toast('error', err instanceof Error ? err.message : 'Action failed');
    }
  };

  if (busy) {
    return (
      <div className="flex h-64 items-center justify-center text-slate-500">
        <div className="h-6 w-6 animate-spin rounded-full border-2 border-emerald-500 border-t-transparent" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="page-title flex items-center gap-2">
            <ShieldCheck className="h-6 w-6 text-emerald-400" /> Platform Admin
          </h1>
          <p className="text-sm text-slate-400">Manage stores, plans and suspensions across the CapaPOS platform.</p>
        </div>
        <button onClick={() => void load()} className="btn-secondary" disabled={busy}>
          <RefreshCw className={`h-4 w-4 ${busy ? 'animate-spin' : ''}`} /> Refresh
        </button>
      </div>

      {error && (
        <p className="rounded-lg border border-red-500/30 bg-red-950/50 px-3 py-2 text-xs text-red-300">{error}</p>
      )}

      <div className="card overflow-x-auto p-0">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-navy-700 text-left text-xs uppercase tracking-wide text-slate-500">
              <th className="px-4 py-3">Store</th>
              <th className="px-4 py-3">Owner</th>
              <th className="px-4 py-3">Plan</th>
              <th className="px-4 py-3">Status</th>
              <th className="px-4 py-3 text-center">Users</th>
              <th className="px-4 py-3 text-center">Branches</th>
              <th className="px-4 py-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody>
            {tenants.map((tenant) => (
              <TenantRowView
                key={tenant.id}
                tenant={tenant}
                editing={editingId === tenant.id && editingIdSet}
                onEdit={() => {
                  setEditingId(tenant.id);
                  setEditingIdSet(true);
                }}
                onCloseEdit={() => setEditingIdSet(false)}
                onSave={async (patch) => {
                  try {
                    await api.updateTenantPlan(tenant.id, patch);
                    await load();
                    setEditingIdSet(false);
                    toast('success', 'Plan updated');
                  } catch (err) {
                    toast('error', err instanceof Error ? err.message : 'Update failed');
                  }
                }}
                onSuspend={async () => {
                  if (!window.confirm(`Suspend "${tenant.business_name}"? All staff logins will be blocked.`)) return;
                  try {
                    await api.suspendTenant(tenant.id);
                    await load();
                    toast('success', 'Tenant suspended');
                  } catch (err) {
                    toast('error', err instanceof Error ? err.message : 'Suspend failed');
                  }
                }}
                onReactivate={async () => {
                  await patchTenant(tenant.id, { status: 'active' });
                }}
              />
            ))}
          </tbody>
        </table>
        {tenants.length === 0 && (
          <p className="px-4 py-8 text-center text-sm text-slate-500">No stores registered yet.</p>
        )}
      </div>
    </div>
  );
}

function TenantRowView({
  tenant,
  editing,
  onEdit,
  onCloseEdit,
  onSave,
  onSuspend,
  onReactivate,
}: {
  tenant: TenantRow;
  editing: boolean;
  onEdit: () => void;
  onCloseEdit: () => void;
  onSave: (patch: { plan_name?: string; limits?: Record<string, unknown> }) => Promise<void>;
  onSuspend: () => Promise<void>;
  onReactivate: () => Promise<void>;
}) {
  const [planName, setPlanName] = useState<PlanName>(tenant.plan.plan_name);
  const [limits, setLimits] = useState(tenant.plan.limits);
  const [flags, setFlags] = useState({
    allow_google_sheets: tenant.plan.limits.allow_google_sheets,
    allow_credit_sales: tenant.plan.limits.allow_credit_sales,
    allow_audit_log: tenant.plan.limits.allow_audit_log,
  });
  const [saving, setSaving] = useState(false);

  const suspended = tenant.plan.status === 'suspended';

  const save = async () => {
    setSaving(true);
    try {
      await onSave({
        plan_name: planName,
        limits: {
          max_branches: limits.max_branches,
          max_users: limits.max_users,
          max_devices: limits.max_devices,
          allow_google_sheets: flags.allow_google_sheets,
          allow_credit_sales: flags.allow_credit_sales,
          allow_audit_log: flags.allow_audit_log,
        },
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <tr className="border-b border-navy-800/60 align-top hover:bg-navy-800/30">
      <td className="px-4 py-3">
        <div className="flex items-center gap-2 font-medium text-slate-200">
          <Building2 className="h-4 w-4 shrink-0 text-emerald-400" />
          {tenant.business_name}
        </div>
        <div className="mt-0.5 text-xs text-slate-500">{tenant.slug}</div>
      </td>
      <td className="px-4 py-3 text-slate-400">
        <div>{tenant.owner_name}</div>
        <div className="text-xs text-slate-500">{tenant.owner_email}</div>
        {tenant.owner_phone && <div className="text-xs text-slate-500">{tenant.owner_phone}</div>}
      </td>
      <td className="px-4 py-3">
        {editing ? (
          <div className="space-y-2">
            <select className="input py-1.5 text-xs" value={planName} onChange={(e) => setPlanName(e.target.value as PlanName)}>
              {PLAN_NAMES.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
            <div className="space-y-1">
              {LIMIT_FIELDS.map((field) => (
                <label key={field.key} className="flex items-center justify-between gap-2 text-xs text-slate-400">
                  {field.label}
                  <input
                    type="number"
                    min={-1}
                    className="input w-20 py-1 text-xs"
                    value={limits[field.key]}
                    onChange={(e) => setLimits({ ...limits, [field.key]: Number(e.target.value) })}
                  />
                </label>
              ))}
            </div>
          </div>
        ) : (
          <div>
            <div className="capitalize text-slate-200">{tenant.plan.plan_name}</div>
            <div className="mt-0.5 space-y-0.5 text-[11px] text-slate-500">
              <div className="flex items-center gap-1">
                <GitBranch className="h-3 w-3" /> {tenant.plan.limits.max_branches === -1 ? '∞' : tenant.plan.limits.max_branches} branches
              </div>
              <div className="flex items-center gap-1">
                <Users className="h-3 w-3" /> {tenant.plan.limits.max_users === -1 ? '∞' : tenant.plan.limits.max_users} users
              </div>
              <div className="flex items-center gap-1">
                <Boxes className="h-3 w-3" /> {tenant.plan.limits.max_devices === -1 ? '∞' : tenant.plan.limits.max_devices} devices
              </div>
              <div className="text-slate-600">
                {tenant.plan.limits.allow_google_sheets ? 'Sheets ✓' : 'Sheets ✗'} ·{' '}
                {tenant.plan.limits.allow_credit_sales ? 'Credit ✓' : 'Credit ✗'}
              </div>
            </div>
          </div>
        )}
      </td>
      <td className="px-4 py-3">
        {editing ? (
          <div className="flex flex-wrap gap-1.5">
            {(['allow_google_sheets', 'allow_credit_sales', 'allow_audit_log'] as const).map((flag) => (
              <button
                key={flag}
                onClick={() => setFlags({ ...flags, [flag]: !flags[flag] })}
                className={`rounded-full border px-2 py-0.5 text-[10px] ${
                  flags[flag]
                    ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                    : 'border-navy-600 text-slate-500'
                }`}
              >
                {flag.replace(/^allow_/, '').replace(/_/g, ' ')}
              </button>
            ))}
          </div>
        ) : (
          <span
            className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${
              suspended
                ? 'bg-red-500/10 text-red-300'
                : tenant.plan.status === 'expired'
                  ? 'bg-amber-500/10 text-amber-300'
                  : 'bg-emerald-500/10 text-emerald-300'
            }`}
          >
            {suspended ? <Ban className="h-3.5 w-3.5" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
            {tenant.plan.status}
          </span>
        )}
      </td>
      <td className="px-4 py-3 text-center text-slate-300">{tenant.user_count}</td>
      <td className="px-4 py-3 text-center text-slate-300">{tenant.branch_count}</td>
      <td className="px-4 py-3 text-right">
        {editing ? (
          <div className="flex justify-end gap-1.5">
            <button className="btn-secondary px-2.5 py-1 text-xs" onClick={onCloseEdit} disabled={saving}>
              Cancel
            </button>
            <button className="btn-primary px-2.5 py-1 text-xs" onClick={() => void save()} disabled={saving}>
              {saving ? 'Saving…' : 'Save'}
            </button>
          </div>
        ) : (
          <div className="flex justify-end gap-1.5">
            <button className="btn-secondary px-2.5 py-1 text-xs" onClick={onEdit}>
              Plan
            </button>
            {suspended ? (
              <button className="btn-primary px-2.5 py-1 text-xs" onClick={() => void onReactivate()}>
                Reactivate
              </button>
            ) : (
              <button className="btn-danger px-2.5 py-1 text-xs" onClick={() => void onSuspend()}>
                Suspend
              </button>
            )}
          </div>
        )}
      </td>
    </tr>
  );
}
