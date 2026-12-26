import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useAuth } from './AuthContext';
import { db } from '../db/dexie';
import { api } from '../services/api';
import { isHardBlocked, isRenewalNeeded, limitsOf } from '../lib/billing';
import type {
  BillingTransaction,
  PlanInfo,
  Subscription,
  SubscriptionLimits,
  SubscriptionUsage,
} from '../lib/types';

interface SubscriptionContextValue {
  subscription: Subscription | null;
  plans: PlanInfo[];
  usage: SubscriptionUsage;
  transactions: BillingTransaction[];
  limits: SubscriptionLimits;
  hardBlocked: boolean;
  renewalNeeded: boolean;
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
}

const SubscriptionContext = createContext<SubscriptionContextValue | null>(null);

export function useSubscription(): SubscriptionContextValue {
  const value = useContext(SubscriptionContext);
  if (!value) throw new Error('useSubscription must be used inside SubscriptionProvider');
  return value;
}

export function SubscriptionProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const [subscription, setSubscription] = useState<Subscription | null>(null);
  const [plans, setPlans] = useState<PlanInfo[]>([]);
  const [usage, setUsage] = useState<SubscriptionUsage>({ branches: 0, users: 0 });
  const [transactions, setTransactions] = useState<BillingTransaction[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadCached = useCallback(async () => {
    const cached = await db.subscriptions.orderBy('updated_at').last();
    if (cached) setSubscription(cached);
    const txs = await db.billing_transactions.orderBy('created_at').reverse().toArray();
    if (txs.length > 0) setTransactions(txs);
  }, []);

  const refresh = useCallback(async () => {
    try {
      setError(null);
      setLoading(true);
      const snapshot = await api.billingPlans();
      const sub = snapshot.subscription as Subscription;
      setSubscription(sub);
      setPlans(snapshot.plans);
      setUsage(snapshot.usage);
      if (sub?.tenant_id) await db.subscriptions.put(sub);
      try {
        const { transactions: txs } = await api.billingTransactions();
        setTransactions(txs);
        await db.billing_transactions.clear();
        await db.billing_transactions.bulkPut(txs);
      } catch {
        /* transactions are a nicety; a stale cache is fine */
      }
    } catch (err) {
      // Offline or provider hiccup: the Dexie cache keeps gating decisions working.
      setError(err instanceof Error ? err.message : 'Could not reach billing service');
      await loadCached();
    } finally {
      setLoading(false);
    }
  }, [loadCached]);

  useEffect(() => {
    void loadCached();
    if (!user) return;
    if (navigator.onLine) void refresh();
  }, [loadCached, refresh, user?.id]);

  const limits = useMemo(() => limitsOf(subscription), [subscription]);

  const value = useMemo<SubscriptionContextValue>(
    () => ({
      subscription,
      plans: plans.length > 0 ? plans : [],
      usage,
      transactions,
      limits,
      hardBlocked: isHardBlocked(subscription),
      renewalNeeded: isRenewalNeeded(subscription),
      loading,
      error,
      refresh,
    }),
    [subscription, plans, usage, transactions, limits, loading, error, refresh],
  );

  return <SubscriptionContext.Provider value={value}>{children}</SubscriptionContext.Provider>;
}
