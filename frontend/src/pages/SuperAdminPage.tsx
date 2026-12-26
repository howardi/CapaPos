import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Ban,
  Building2,
  CheckCircle2,
  Crown,
  Eye,
  Hourglass,
  RefreshCw,
  Search,
  TrendingUp,
  Users,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { api } from '../services/api';
import { formatNaira, PLANS } from '../lib/billing';
import { formatDateTime } from '../lib/utils';
import { Modal } from '../components/Modal';
import { ResponsiveTable } from '../components/ResponsiveTable';
import type {
  BillingCycle,
  PlanId,
  SubscriptionStatus,
  SuperAdminKpis,
  SuperAdminTenant,
  SuperAdminTenantDetail,
} from '../lib/types';

const STATUS_BADGE: Record<SubscriptionStatus, string> = {
  trialing: 'bg-sky-500/15 text-sky-300',
  active: 'bg-emerald-500/15 text-emerald-300',
  past_due: 'bg-amber-500/15 text-amber-300',
  suspended: 'bg-red-500/15 text-red-300',
  cancelled: 'bg-slate-500/15 text-slate-400',
};

export function SuperAdminPage() {
  const { user } = useAuth();
  const { toast } = useToast();

  const [kpis, setKpis] = useState<SuperAdminKpis | null>(null);
  const [tenants, setTenants] = useState<SuperAdminTenant[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [planFilter, setPlanFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [detail, setDetail] = useState<SuperAdminTenantDetail | null>(null);
  const [planFor, setPlanFor] = useState<SuperAdminTenant | null>(null);
  const [planId, setPlanId] = useState<PlanId>('pro');
  const [planCycle, setPlanCycle] = useState<BillingCycle>('monthly');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [kpiData, tenantData] = await Promise.all([
        api.superAdminKpis(),
        api.superAdminTenants({ search, plan: planFilter, status: statusFilter }),
      ]);
      setKpis(kpiData);
      setTenants(tenantData.tenants);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load the super-admin console');
    } finally {
      setLoading(false);
    }
  }, [search, planFilter, statusFilter]);

  useEffect(() => {
    void load();
  }, [load]);

  async function openDetail(tenant: SuperAdminTenant) {
    try {
      setDetail(await api.superAdminTenantDetail(tenant.tenant_id));
    } catch (err) {
      toast('error', err instanceof Error ? err.message : 'Could not load tenant details');
    }
  }

  async function extendTrial(tenant: SuperAdminTenant) {
    setBusy(true);
    try {
      await api.superAdminExtendTrial(tenant.tenant_id, 14);
      toast('success', `Trial extended 14 days for ${tenant.store_name}`);
      await load();
    } catch (err) {
      toast('error', err instanceof Error ? err.message : 'Could not extend trial');
    } finally {
      setBusy(false);
    }
  }

  async function changePlan() {
    if (!planFor) return;
    setBusy(true);
    try {
      await api.superAdminChangePlan(planFor.tenant_id, planId, planCycle);
      toast('success', `${planFor.store_name} moved to ${PLANS.find((p) => p.plan_id === planId)?.name ?? planId} (${planCycle})`);
      setPlanFor(null);
      await load();
    } catch (err) {
      toast('error', err instanceof Error ? err.message : 'Could not change plan');
    } finally {
      setBusy(false);
    }
  }

  async function toggleSuspend(tenant: SuperAdminTenant) {
    setBusy(true);
    const next = tenant.status === 'suspended' ? 'active' : 'suspended';
    try {
      await api.superAdminSetStatus(tenant.tenant_id, next);
      toast('success', next === 'suspended' ? `${tenant.store_name} suspended` : `${tenant.store_name} reactivated`);
      await load();
    } catch (err) {
      toast('error', err instanceof Error ? err.message : 'Could not update tenant status');
    } finally {
      setBusy(false);
    }
  }

  const kpiCards = useMemo(() => {
    if (!kpis) return [];
    return [
      { label: 'Total Tenants', value: String(kpis.total_tenants), icon: Building2, tone: 'text-slate-100' },
      { label: 'Active Paying Stores', value: String(kpis.active_paying), icon: CheckCircle2, tone: 'text-emerald-300' },
      { label: 'Trialing Stores', value: String(kpis.trialing), icon: Hourglass, tone: 'text-sky-300' },
      { label: 'MRR', value: formatNaira(kpis.mrr), icon: TrendingUp, tone: 'text-emerald-300' },
      { label: 'Suspended', value: String(kpis.suspended), icon: Ban, tone: 'text-red-300' },
      {
        label: 'Sync Errors (7d)',
        value: `${kpis.sync_errors}`,
        icon: AlertTriangle,
        tone: kpis.sync_errors > 0 ? 'text-amber-300' : 'text-slate-400',
      },
    ];
  }, [kpis]);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-lg font-semibold text-slate-100">
            <Crown className="h-5 w-5 text-amber-300" /> Super Admin Console
          </h1>
          <p className="text-xs text-slate-500">Platform-level tenant overview — signed in as {user?.display_name}.</p>
        </div>
        <button className="btn-secondary" onClick={() => void load()} disabled={loading}>
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /> Refresh
        </button>
      </div>

      {error && (
        <div className="rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-300">{error}</div>
      )}

      {/* KPI cards */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
        {kpiCards.map((kpi) => {
          const Icon = kpi.icon;
          return (
            <div key={kpi.label} className="rounded-xl border border-navy-700 bg-navy-800/60 p-3">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">{kpi.label}</span>
                <Icon className={`h-3.5 w-3.5 ${kpi.tone}`} />
              </div>
              <div className={`mt-1.5 text-lg font-bold ${kpi.tone}`}>{kpi.value}</div>
            </div>
          );
        })}
      </div>

      {/* Filters */}
      <div className="card flex flex-wrap items-center gap-3 p-4">
        <div className="relative min-w-52 flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search store, owner, tenant id…"
            className="input w-full !pl-9"
          />
        </div>
        <select className="input w-36" value={planFilter} onChange={(e) => setPlanFilter(e.target.value)}>
          <option value="">All plans</option>
          {PLANS.map((p) => (
            <option key={p.plan_id} value={p.plan_id}>
              {p.name}
            </option>
          ))}
        </select>
        <select className="input w-40" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
          <option value="">All statuses</option>
          {(['trialing', 'active', 'past_due', 'suspended', 'cancelled'] as SubscriptionStatus[]).map((s) => (
            <option key={s} value={s}>
              {s.replace('_', ' ')}
            </option>
          ))}
        </select>
      </div>

      {/* Tenants table */}
      <div className="card">
        <ResponsiveTable
          data={tenants}
          columns={[
            {
              key: 'store',
              header: 'Store Name',
              render: (t) => (
                <div>
                  <div className="font-medium text-slate-200">{t.store_name}</div>
                  <div className="font-mono text-[10px] text-slate-500">{t.tenant_id.slice(0, 12)}…</div>
                </div>
              ),
            },
            {
              key: 'owner',
              header: 'Owner Contact',
              render: (t) => (
                <div>
                  <div className="text-xs text-slate-300">
                    {t.owner_name || t.owner_username || '—'}
                  </div>
                  <div className="text-[10px] text-slate-500">{t.store_phone || t.store_email || ''}</div>
                </div>
              ),
            },
            {
              key: 'plan',
              header: 'Plan',
              nowrap: true,
              render: (t) => <span className="badge bg-navy-700 text-slate-300">{t.plan_id}</span>,
            },
            { key: 'branches', header: 'Branches', align: 'right' as const, nowrap: true, render: (t) => t.branches_count },
            { key: 'users', header: 'Users', align: 'right' as const, nowrap: true, render: (t) => t.users_count },
            {
              key: 'lastSync',
              header: 'Last Synced',
              nowrap: true,
              render: (t) => <span className="text-xs text-slate-400">{t.last_synced_at ? formatDateTime(t.last_synced_at) : '—'}</span>,
            },
            {
              key: 'status',
              header: 'Status',
              nowrap: true,
              render: (t) => (
                <span className={`badge ${STATUS_BADGE[t.status]}`}>{t.status.replace('_', ' ')}</span>
              ),
            },
            {
              key: 'actions',
              header: '',
              align: 'right' as const,
              nowrap: true,
              render: (t) => (
                <div className="flex justify-end gap-1">
                  <button className="btn-ghost !px-2 !py-1 text-xs" onClick={() => void openDetail(t)} title="View details">
                    <Eye className="h-3.5 w-3.5" /> View
                  </button>
                  <button
                    className="btn-ghost !px-2 !py-1 text-xs"
                    onClick={() => void extendTrial(t)}
                    disabled={busy}
                    title="Extend trial by 14 days"
                  >
                    <Hourglass className="h-3.5 w-3.5" /> Extend
                  </button>
                  <button
                    className="btn-ghost !px-2 !py-1 text-xs"
                    onClick={() => {
                      setPlanFor(t);
                      setPlanId(t.plan_id === 'trial' ? 'pro' : t.plan_id);
                      setPlanCycle(t.billing_cycle);
                    }}
                    disabled={busy}
                    title="Change plan"
                  >
                    <Activity className="h-3.5 w-3.5" /> Plan
                  </button>
                  <button
                    className={`btn-ghost !px-2 !py-1 text-xs ${t.status === 'suspended' ? 'text-emerald-300' : 'text-red-300'}`}
                    onClick={() => void toggleSuspend(t)}
                    disabled={busy}
                    title={t.status === 'suspended' ? 'Reactivate' : 'Suspend'}
                  >
                    {t.status === 'suspended' ? <CheckCircle2 className="h-3.5 w-3.5" /> : <Ban className="h-3.5 w-3.5" />}
                    {t.status === 'suspended' ? 'Reactivate' : 'Suspend'}
                  </button>
                </div>
              ),
            },
          ]}
          rowKey={(t) => t.tenant_id}
          minWidth="980px"
          emptyState={<p className="py-8 text-center text-xs text-slate-500">No tenants match the current filters.</p>}
          mobileCard={(t) => (
            <div className="space-y-2">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="text-sm font-medium text-slate-200">{t.store_name}</div>
                  <div className="text-[11px] text-slate-500">
                    {t.owner_name || t.owner_username} · {t.store_phone}
                  </div>
                </div>
                <span className={`badge shrink-0 ${STATUS_BADGE[t.status]}`}>{t.status.replace('_', ' ')}</span>
              </div>
              <div className="flex flex-wrap gap-2 text-[11px] text-slate-400">
                <span className="badge bg-navy-700 text-slate-300">{t.plan_id}</span>
                <span>
                  <Users className="mr-1 inline h-3 w-3" />
                  {t.users_count} users · {t.branches_count} branches
                </span>
              </div>
              <div className="flex flex-wrap gap-2 border-t border-navy-700 pt-2">
                <button className="btn-ghost !px-2 !py-1 text-xs" onClick={() => void openDetail(t)}>
                  <Eye className="h-3.5 w-3.5" /> View
                </button>
                <button className="btn-ghost !px-2 !py-1 text-xs" onClick={() => void extendTrial(t)} disabled={busy}>
                  <Hourglass className="h-3.5 w-3.5" /> Extend trial
                </button>
                <button
                  className="btn-ghost !px-2 !py-1 text-xs"
                  onClick={() => {
                    setPlanFor(t);
                    setPlanId(t.plan_id === 'trial' ? 'pro' : t.plan_id);
                    setPlanCycle(t.billing_cycle);
                  }}
                  disabled={busy}
                >
                  <Activity className="h-3.5 w-3.5" /> Change plan
                </button>
                <button
                  className={`btn-ghost !px-2 !py-1 text-xs ${t.status === 'suspended' ? 'text-emerald-300' : 'text-red-300'}`}
                  onClick={() => void toggleSuspend(t)}
                  disabled={busy}
                >
                  {t.status === 'suspended' ? <CheckCircle2 className="h-3.5 w-3.5" /> : <Ban className="h-3.5 w-3.5" />}
                  {t.status === 'suspended' ? 'Reactivate' : 'Suspend'}
                </button>
              </div>
            </div>
          )}
        />
      </div>

      {/* Tenant details */}
      <Modal
        open={detail !== null}
        onClose={() => setDetail(null)}
        title={detail ? `Tenant details — ${detail.profile.store_name}` : ''}
        wide
      >
        {detail && (
          <div className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-3">
              <InfoTile label="Plan" value={detail.subscription.plan_id} />
              <InfoTile label="Status" value={detail.subscription.status.replace('_', ' ')} />
              <InfoTile
                label="Trial ends"
                value={detail.subscription.trial_ends_at ? formatDateTime(detail.subscription.trial_ends_at) : '—'}
              />
              <InfoTile label="Owner" value={detail.profile.owner_name || detail.profile.owner_username} />
              <InfoTile label="Contact" value={detail.profile.store_phone || detail.profile.store_email} />
              <InfoTile label="Provider" value={detail.subscription.provider} />
            </div>

            <div>
              <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Sync queue health (last 7 days)</h3>
              <div className="flex flex-wrap gap-3 text-xs">
                <span
                  className={`rounded-lg border px-3 py-1.5 ${
                    detail.sync_health.conflicts > 0
                      ? 'border-red-500/40 bg-red-500/10 text-red-300'
                      : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                  }`}
                >
                  {detail.sync_health.conflicts} conflicts
                </span>
                <span
                  className={`rounded-lg border px-3 py-1.5 ${
                    detail.sync_health.processing > 0
                      ? 'border-amber-500/40 bg-amber-500/10 text-amber-300'
                      : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                  }`}
                >
                  {detail.sync_health.processing} unprocessed events
                </span>
              </div>
              <p className="mt-2 text-[10px] text-slate-500">
                Diagnostics only — customer data, passwords and PINs are never shown here.
              </p>
            </div>

            <div>
              <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
                Staff ({detail.users.length})
              </h3>
              <div className="space-y-1.5">
                {detail.users.map((u) => (
                  <div key={u.id} className="flex items-center justify-between rounded-lg border border-navy-700 bg-navy-900/60 px-3 py-1.5 text-xs">
                    <span className="text-slate-200">
                      {u.display_name} <span className="font-mono text-[10px] text-slate-500">@{u.username}</span>
                    </span>
                    <span className={`badge ${u.active ? 'bg-emerald-500/15 text-emerald-300' : 'bg-red-500/15 text-red-300'}`}>
                      {u.role.replace('_', ' ')} {u.active ? '' : '· disabled'}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div>
              <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Recent billing</h3>
              {detail.transactions.length === 0 ? (
                <p className="text-xs text-slate-500">No payments recorded.</p>
              ) : (
                <div className="space-y-1.5">
                  {detail.transactions.map((tx) => (
                    <div key={tx.id} className="flex items-center justify-between rounded-lg border border-navy-700 bg-navy-900/60 px-3 py-1.5 text-xs">
                      <span className="text-slate-300">
                        {formatNaira(tx.amount)} · {tx.plan_id} · {tx.billing_cycle}
                      </span>
                      <span className="text-[10px] text-slate-500">
                        {tx.status} · {formatDateTime(tx.created_at)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </Modal>

      {/* Change plan */}
      <Modal open={planFor !== null} onClose={() => setPlanFor(null)} title={planFor ? `Change plan — ${planFor.store_name}` : ''}>
        {planFor && (
          <div className="space-y-4">
            <div>
              <label className="label">Plan</label>
              <select className="input" value={planId} onChange={(e) => setPlanId(e.target.value as PlanId)}>
                {PLANS.map((p) => (
                  <option key={p.plan_id} value={p.plan_id}>
                    {p.name} — {formatNaira(p.price_monthly)}/mo
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="label">Billing cycle</label>
              <select className="input" value={planCycle} onChange={(e) => setPlanCycle(e.target.value as BillingCycle)}>
                <option value="monthly">Monthly</option>
                <option value="annual">Annual</option>
              </select>
            </div>
            <p className="text-[11px] text-slate-500">
              Applies immediately with provider “manual” and no charge. Use this for negotiated or offline payments.
            </p>
            <div className="flex justify-end gap-2">
              <button className="btn-secondary" onClick={() => setPlanFor(null)}>
                Cancel
              </button>
              <button className="btn-primary" onClick={() => void changePlan()} disabled={busy}>
                Apply plan
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}

function InfoTile({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-navy-700 bg-navy-900/60 p-3">
      <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">{label}</div>
      <div className="mt-0.5 truncate text-xs text-slate-200">{value}</div>
    </div>
  );
}
