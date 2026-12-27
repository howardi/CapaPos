import type {
  BillingCycle,
  PlanId,
  PlanInfo,
  Subscription,
  SubscriptionLimits,
} from './types';

export const TRIAL_DAYS = 14;
export const GRACE_PERIOD_DAYS = 7;

export const PLANS: PlanInfo[] = [
  {
    plan_id: 'trial',
    name: 'Trial',
    description: 'Everything unlocked for 14 days — no card required.',
    price_monthly: 0,
    price_annual: 0,
    trial_days: TRIAL_DAYS,
    limits: {
      max_branches: 1,
      max_users: 3,
      enable_repairs: true,
      enable_suppliers_po: true,
      enable_whatsapp_alerts: true,
    },
    features: [
      'Up to 3 staff accounts',
      'Repairs & job tickets',
      'Suppliers & purchase orders',
      'WhatsApp customer alerts',
    ],
  },
  {
    plan_id: 'starter',
    name: 'Starter',
    description: 'Core POS and inventory for a single shop.',
    price_monthly: 3000,
    price_annual: 30000,
    limits: {
      max_branches: 1,
      max_users: 3,
      enable_repairs: true,
      enable_suppliers_po: true,
      enable_whatsapp_alerts: false,
    },
    features: [
      'Up to 3 staff accounts',
      '1 branch',
      'Repairs & job tickets',
      'Suppliers & purchase orders',
    ],
  },
  {
    plan_id: 'pro',
    name: 'Pro',
    description: 'Multi-branch operations with automated WhatsApp alerts.',
    price_monthly: 8000,
    price_annual: 80000,
    limits: {
      max_branches: 3,
      max_users: 10,
      enable_repairs: true,
      enable_suppliers_po: true,
      enable_whatsapp_alerts: true,
    },
    features: [
      'Up to 10 staff accounts',
      'Up to 3 branches',
      'WhatsApp customer alerts',
      'Priority sync',
    ],
  },
  {
    plan_id: 'enterprise',
    name: 'Enterprise',
    description: 'For chains and service centers at scale.',
    price_monthly: 25000,
    price_annual: 250000,
    limits: {
      max_branches: 10,
      max_users: 50,
      enable_repairs: true,
      enable_suppliers_po: true,
      enable_whatsapp_alerts: true,
    },
    features: [
      'Up to 50 staff accounts',
      'Up to 10 branches',
      'Everything in Pro',
      'Dedicated support',
    ],
  },
];

export function planById(planId: PlanId): PlanInfo {
  return PLANS.find((p) => p.plan_id === planId) ?? PLANS[0];
}

export function planPrice(planId: PlanId, cycle: BillingCycle): number {
  const plan = planById(planId);
  return cycle === 'annual' ? plan.price_annual : plan.price_monthly;
}

export function limitsOf(sub: Subscription | null | undefined): SubscriptionLimits {
  if (sub?.limits) return sub.limits;
  return planById(sub?.plan_id ?? 'trial').limits;
}

export function statusOf(sub: Subscription | null | undefined): Subscription['status'] {
  return sub?.status ?? 'trialing';
}

/** Days remaining on the current trial (negative once expired). */
export function trialDaysLeft(sub: Subscription | null | undefined): number | null {
  if (!sub || sub.plan_id !== 'trial' || !sub.trial_ends_at) return null;
  const ends = new Date(sub.trial_ends_at).getTime();
  return Math.ceil((ends - Date.now()) / 86_400_000);
}

/** True once a non-active subscription is past its grace period. */
export function isHardBlocked(sub: Subscription | null | undefined): boolean {
  if (!sub) return false;
  const status = statusOf(sub);
  if (status === 'active' || status === 'trialing' || status === 'cancelled') return false;
  // past_due / suspended: grace period from the stored end (or period end).
  const grace = sub.grace_period_ends_at ?? sub.current_period_end ?? sub.trial_ends_at;
  if (!grace) return true;
  return new Date(grace).getTime() < Date.now();
}

/** Soft notice: renewal needed but still inside the grace period. */
export function isRenewalNeeded(sub: Subscription | null | undefined): boolean {
  if (!sub) return false;
  const status = statusOf(sub);
  return status === 'past_due' || status === 'suspended';
}

export function formatNaira(amount: number): string {
  return `₦${amount.toLocaleString(undefined)}`;
}
