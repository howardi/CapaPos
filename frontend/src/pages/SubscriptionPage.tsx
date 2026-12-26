import { useCallback, useRef, useState } from 'react';
import { AlertTriangle, BadgeCheck, Check, CreditCard, RefreshCw, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useSubscription } from '../context/SubscriptionContext';
import { useToast } from '../context/ToastContext';
import { formatDate } from '../lib/utils';
import { formatNaira, planPrice, trialDaysLeft } from '../lib/billing';
import { api } from '../services/api';
import type { BillingCycle, PlanId, SubscriptionStatus } from '../lib/types';

declare global {
  interface Window {
    PaystackPop?: {
      setup: (options: Record<string, unknown>) => { openIframe: () => void };
    };
  }
}

const STATUS_STYLES: Record<SubscriptionStatus, string> = {
  trialing: 'border-sky-500/40 bg-sky-500/10 text-sky-300',
  active: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
  past_due: 'border-amber-500/40 bg-amber-500/10 text-amber-300',
  suspended: 'border-red-500/40 bg-red-500/10 text-red-300',
  cancelled: 'border-slate-500/40 bg-slate-500/10 text-slate-400',
};

function loadPaystackScript(): Promise<boolean> {
  return new Promise((resolve) => {
    if (window.PaystackPop) {
      resolve(true);
      return;
    }
    const script = document.createElement('script');
    script.src = 'https://js.paystack.co/v1/inline.js';
    script.onload = () => resolve(true);
    script.onerror = () => resolve(false);
    document.head.appendChild(script);
  });
}

export function SubscriptionPage() {
  const { user, settings } = useAuth();
  const { subscription, plans, usage, transactions, limits, loading, hardBlocked, renewalNeeded, refresh } =
    useSubscription();
  const { toast } = useToast();
  const [cycle, setCycle] = useState<BillingCycle>('monthly');
  const [busyPlan, setBusyPlan] = useState<PlanId | null>(null);
  const [verifying, setVerifying] = useState<string | null>(null);
  const verifyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const isOwner = user?.role === 'owner_admin';

  const startCheckout = useCallback(
    async (planId: PlanId) => {
      if (!isOwner) return;
      setBusyPlan(planId);
      try {
        const init = await api.billingCheckout(planId, cycle);
        const loaded = await loadPaystackScript();
        if (!loaded || !window.PaystackPop) {
          throw new Error('Could not load the Paystack checkout script');
        }
        const popup = window.PaystackPop.setup({
          key: init.public_key,
          email: settings.email || `${user?.username ?? 'owner'}@uchpos.local`,
          amount: planPrice(planId, cycle) * 100,
          currency: 'NGN',
          ref: init.reference,
          metadata: { custom_fields: [] },
          onClose: () => {
            setBusyPlan(null);
            void verifyAfterPayment(init.reference);
          },
          callback: () => {
            setBusyPlan(null);
            void verifyAfterPayment(init.reference);
          },
        });
        popup.openIframe();
      } catch (err) {
        setBusyPlan(null);
        toast(
          'error',
          err instanceof Error && err.message.includes('not configured')
            ? 'Payment provider is not configured yet. Contact support to activate billing or pay manually.'
            : err instanceof Error
              ? err.message
              : 'Could not start checkout',
        );
      }
    },
    [cycle, isOwner, settings.email, toast, user?.username],
  );

  function verifyAfterPayment(reference: string) {
    if (verifyTimer.current) clearTimeout(verifyTimer.current);
    verifyTimer.current = setTimeout(() => {
      setVerifying(reference);
      void api
        .billingVerify(reference)
        .then((result) => {
          if (result.paid) {
            toast('success', 'Payment confirmed — your plan is now active');
            void refresh();
          } else {
            toast('info', 'Payment is still processing. It will activate automatically once confirmed.');
          }
        })
        .catch(() => toast('info', 'Still verifying payment — check again in a moment.'))
        .finally(() => setVerifying(null));
    }, 1500);
  }

  const status = subscription?.status ?? 'trialing';
  const trialLeft = trialDaysLeft(subscription);
  const plan = subscription ? plans.find((p) => p.plan_id === subscription.plan_id) : null;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold text-slate-100">Subscription &amp; Billing</h1>
          <p className="text-xs text-slate-500">Plan, usage and payment history for {settings.store_name || 'your store'}.</p>
        </div>
        <button className="btn-secondary" onClick={() => void refresh()} disabled={loading}>
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /> Refresh
        </button>
      </div>

      {(hardBlocked || renewalNeeded) && (
        <div
          className={`flex flex-wrap items-center gap-3 rounded-lg border p-3 text-xs ${
            hardBlocked ? 'border-red-500/40 bg-red-500/10 text-red-300' : 'border-amber-500/40 bg-amber-500/10 text-amber-300'
          }`}
        >
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span className="flex-1">
            {hardBlocked
              ? 'Your subscription is past its grace period. Creating new branches, users and repairs is paused — renew now or export your data. Existing sales, history and exports stay available.'
              : 'Your subscription needs renewal. Please renew before the grace period ends to keep creating new branches, users and repairs.'}
          </span>
        </div>
      )}

      {/* Current plan */}
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-xl border border-navy-700 bg-navy-800/60 p-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-slate-200">Current plan</h2>
            <span className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${STATUS_STYLES[status]}`}>
              {status.replace('_', ' ')}
            </span>
          </div>
          <div className="mt-3 flex items-baseline gap-2">
            <span className="text-2xl font-bold text-slate-100">{plan?.name ?? (subscription?.plan_id ?? 'trial')}</span>
            <span className="text-xs text-slate-500">
              {subscription?.billing_cycle === 'annual' ? 'billed annually' : 'billed monthly'}
            </span>
          </div>
          <div className="mt-3 space-y-1.5 text-xs text-slate-400">
            {trialLeft !== null && (
              <div>
                {trialLeft > 0 ? (
                  <span className="text-sky-300">
                    Trial ends in {trialLeft} day{trialLeft === 1 ? '' : 's'} ({formatDate(subscription!.trial_ends_at!)})
                  </span>
                ) : (
                  <span className="text-amber-300">Trial ended — choose a plan to continue with full access</span>
                )}
              </div>
            )}
            {subscription?.current_period_end && (
              <div>
                Renews {formatDate(subscription.current_period_end)} · provider:{' '}
                <span className="capitalize">{subscription.provider}</span>
              </div>
            )}
            {subscription?.amount_paid ? (
              <div>
                Last payment {formatNaira(subscription.amount_paid)} {subscription.currency}
                {subscription.last_payment_reference ? ` · ${subscription.last_payment_reference}` : ''}
              </div>
            ) : null}
          </div>
          <div className="mt-4 space-y-3">
            <UsageBar label="Branches" used={usage.branches} max={limits.max_branches} />
            <UsageBar label="Staff users" used={usage.users} max={limits.max_users} />
          </div>
          <div className="mt-4 flex flex-wrap gap-2 text-[11px]">
            <FeatureChip enabled={limits.enable_repairs} label="Repairs" />
            <FeatureChip enabled={limits.enable_suppliers_po} label="Suppliers & PO" />
            <FeatureChip enabled={limits.enable_whatsapp_alerts} label="WhatsApp alerts" />
          </div>
        </div>

        {/* Billing history */}
        <div className="rounded-xl border border-navy-700 bg-navy-800/60 p-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-200">Payment history</h2>
            <CreditCard className="h-4 w-4 text-slate-500" />
          </div>
          {transactions.length === 0 ? (
            <p className="mt-3 text-xs text-slate-500">No payments yet. Your trial keeps everything unlocked.</p>
          ) : (
            <div className="mt-3 space-y-2">
              {transactions.slice(0, 6).map((tx) => (
                <div key={tx.id} className="flex items-center justify-between gap-2 rounded-lg border border-navy-700 bg-navy-900/60 px-3 py-2 text-xs">
                  <div className="min-w-0">
                    <div className="truncate font-medium text-slate-200">
                      {tx.plan_id} · {tx.billing_cycle}
                    </div>
                    <div className="truncate text-[10px] text-slate-500">
                      {formatDate(tx.created_at)} · {tx.reference}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-slate-300">{formatNaira(tx.amount)}</span>
                    <span
                      className={`rounded-full border px-2 py-0.5 text-[9px] font-semibold uppercase ${
                        tx.status === 'success'
                          ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                          : tx.status === 'failed'
                            ? 'border-red-500/40 bg-red-500/10 text-red-300'
                            : 'border-amber-500/40 bg-amber-500/10 text-amber-300'
                      }`}
                    >
                      {tx.status}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Plans */}
      <div>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-sm font-semibold text-slate-200">Plans</h2>
          <div className="flex rounded-lg bg-navy-800 p-1">
            {(['monthly', 'annual'] as BillingCycle[]).map((c) => (
              <button
                key={c}
                onClick={() => setCycle(c)}
                className={`rounded-md px-3 py-1.5 text-xs font-medium capitalize ${
                  cycle === c ? 'bg-navy-700 text-emerald-300' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {c}
                {c === 'annual' && <span className="ml-1 text-[10px] text-emerald-400">2 mo free</span>}
              </button>
            ))}
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {plans.map((p) => {
            const current = subscription?.plan_id === p.plan_id;
            const price = planPrice(p.plan_id, cycle);
            return (
              <div
                key={p.plan_id}
                className={`relative flex flex-col rounded-xl border p-4 ${
                  current ? 'border-emerald-500/50 bg-emerald-500/5' : 'border-navy-700 bg-navy-800/60'
                }`}
              >
                {current && (
                  <span className="absolute right-3 top-3 flex items-center gap-1 text-[10px] font-semibold text-emerald-300">
                    <BadgeCheck className="h-3.5 w-3.5" /> CURRENT
                  </span>
                )}
                <h3 className="text-sm font-semibold text-slate-100">{p.name}</h3>
                <p className="mt-1 min-h-8 text-[11px] text-slate-500">{p.description}</p>
                <div className="mt-2">
                  <span className="text-xl font-bold text-slate-100">{formatNaira(price)}</span>
                  <span className="text-[10px] text-slate-500"> /{cycle === 'annual' ? 'year' : 'month'}</span>
                </div>
                <ul className="mt-3 flex-1 space-y-1.5 text-[11px] text-slate-400">
                  {p.features.map((feature) => (
                    <li key={feature} className="flex items-start gap-1.5">
                      <Check className="mt-0.5 h-3 w-3 shrink-0 text-emerald-400" />
                      {feature}
                    </li>
                  ))}
                </ul>
                <button
                  className={`btn-primary mt-4 w-full ${current || busyPlan === p.plan_id ? 'opacity-60' : ''}`}
                  disabled={current || busyPlan !== null || !isOwner || verifying !== null}
                  onClick={() => void startCheckout(p.plan_id)}
                >
                  {verifying === p.plan_id || busyPlan === p.plan_id
                    ? 'Processing…'
                    : current
                      ? 'Current plan'
                      : p.plan_id === 'trial'
                        ? 'Switch to Trial'
                        : `Upgrade to ${p.name}`}
                </button>
              </div>
            );
          })}
        </div>
        <p className="mt-3 text-[11px] text-slate-500">
          Payments are processed by Paystack and verified server-side via signed webhooks. Annual plans include two
          months free. {!isOwner && 'Only the store owner can change plans.'}
        </p>
      </div>

      {verifying && (
        <div className="flex items-center gap-2 rounded-lg border border-sky-500/40 bg-sky-500/10 p-3 text-xs text-sky-300">
          <RefreshCw className="h-4 w-4 animate-spin" /> Verifying your payment with Paystack…
        </div>
      )}
    </div>
  );
}

function UsageBar({ label, used, max }: { label: string; used: number; max: number }) {
  const pct = max > 0 ? Math.min(100, Math.round((used / max) * 100)) : 0;
  return (
    <div>
      <div className="mb-1 flex items-center justify-between text-[11px]">
        <span className="text-slate-400">{label}</span>
        <span className={pct >= 100 ? 'text-amber-300' : 'text-slate-500'}>
          {used} / {max === 0 ? '∞' : max}
        </span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-navy-700">
        <div
          className={`h-full rounded-full ${pct >= 100 ? 'bg-amber-400' : 'bg-emerald-400'}`}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}

function FeatureChip({ enabled, label }: { enabled: boolean; label: string }) {
  return (
    <span
      className={`flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium ${
        enabled
          ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
          : 'border-slate-600 bg-navy-900 text-slate-500'
      }`}
    >
      {enabled ? <Check className="h-3 w-3" /> : <X className="h-3 w-3" />} {label}
    </span>
  );
}
