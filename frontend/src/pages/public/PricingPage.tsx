import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Check } from 'lucide-react';
import { naira } from './content';
import { PublicCta, PublicIntro } from './PublicLayout';

interface Plan {
  id: string;
  name: string;
  blurb: string;
  monthly: number;
  annual: number;
  features: string[];
  highlight?: boolean;
}

const PLANS: Plan[] = [
  {
    id: 'starter',
    name: 'Starter',
    blurb: 'Core POS and inventory for a single counter.',
    monthly: 3000,
    annual: 30000,
    features: ['1 branch', 'Up to 3 staff accounts', 'Repairs & job tickets', 'Suppliers & purchase orders'],
  },
  {
    id: 'pro',
    name: 'Pro',
    blurb: 'Multi-branch operations with automated WhatsApp alerts.',
    monthly: 8000,
    annual: 80000,
    features: ['Up to 3 branches', 'Up to 10 staff accounts', 'WhatsApp customer alerts', 'Priority sync'],
    highlight: true,
  },
  {
    id: 'enterprise',
    name: 'Enterprise',
    blurb: 'For chains and service centres at scale.',
    monthly: 25000,
    annual: 250000,
    features: ['Up to 10 branches', 'Up to 50 staff accounts', 'Everything in Pro', 'Dedicated support'],
  },
];

function PricingCard({ plan, annual }: { plan: Plan; annual: boolean }) {
  const price = annual ? plan.annual : plan.monthly;
  return (
    <div
      className={`relative flex flex-col rounded-2xl border p-5 transition-colors ${
        plan.highlight
          ? 'border-emerald-500 bg-white shadow-xl shadow-emerald-500/10 dark:bg-[#111A2E]'
          : 'border-slate-800 bg-white hover:border-emerald-500/50 dark:bg-[#111A2E]/70'
      }`}
    >
      {plan.highlight && (
        <span className="absolute -top-2.5 left-5 rounded-full bg-emerald-500 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-slate-950">
          Most popular
        </span>
      )}
      <h3 className="text-base font-semibold text-slate-100">{plan.name}</h3>
      <p className="mt-1 text-xs text-slate-400">{plan.blurb}</p>
      <div className="mt-4 flex items-end gap-1.5">
        <span className="text-3xl font-extrabold tabular-nums tracking-tight text-slate-100">{naira(price)}</span>
        <span className="pb-1 text-xs text-slate-400">/{annual ? 'year' : 'month'}</span>
      </div>
      {annual && (
        <p className="mt-1 text-[11px] text-emerald-600 dark:text-emerald-300">Two months free vs monthly billing.</p>
      )}
      <ul className="mt-4 flex-1 space-y-2">
        {plan.features.map((feature) => (
          <li key={feature} className="flex items-start gap-2 text-xs text-slate-300">
            <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-500" />
            {feature}
          </li>
        ))}
      </ul>
      <Link to="/register" className={`mt-5 w-full ${plan.highlight ? 'btn-primary' : 'btn-secondary'}`}>
        Choose {plan.name}
      </Link>
    </div>
  );
}

export function PricingPage() {
  const [annual, setAnnual] = useState(false);

  return (
    <>
      <section className="mx-auto max-w-7xl px-4 pb-16 pt-14 sm:px-6 lg:px-8">
        <PublicIntro
          center
          eyebrow="Pricing"
          title="Pricing that fits one counter or ten"
          blurb="Every plan starts with a 14-day trial — no card required. Prices in naira, billed through Paystack."
        />

        <div className="mt-7 flex justify-center">
          <div className="inline-flex items-center gap-1 rounded-full border border-slate-800 bg-white p-1 dark:bg-[#111A2E]">
            {[
              { label: 'Monthly', value: false },
              { label: 'Annual · 2 months free', value: true },
            ].map((option) => (
              <button
                key={option.label}
                onClick={() => setAnnual(option.value)}
                aria-pressed={annual === option.value}
                className={`rounded-full px-4 py-2 text-xs font-semibold transition-colors ${
                  annual === option.value ? 'bg-emerald-500 text-slate-950' : 'text-slate-400 hover:text-slate-100'
                }`}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>

        <div className="mt-9 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {PLANS.map((plan) => (
            <PricingCard key={plan.id} plan={plan} annual={annual} />
          ))}
        </div>

        <p className="mx-auto mt-8 max-w-2xl text-center text-xs leading-relaxed text-slate-400">
          Every plan runs offline-first: the till keeps selling while the network is down and replays the queue when it
          returns. See{' '}
          <Link to="/offline-sync" className="font-medium text-emerald-600 hover:underline dark:text-emerald-300">
            how sync works
          </Link>{' '}
          or{' '}
          <Link to="/features" className="font-medium text-emerald-600 hover:underline dark:text-emerald-300">
            what is included
          </Link>
          .
        </p>
      </section>

      <PublicCta />
    </>
  );
}
