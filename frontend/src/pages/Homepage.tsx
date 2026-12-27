import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  BadgeCheck,
  Banknote,
  Check,
  CreditCard,
  Menu,
  Moon,
  Play,
  Printer,
  RefreshCw,
  ScanLine,
  ShieldCheck,
  Star,
  Sun,
  Store,
  Wrench,
  X,
  Zap,
} from 'lucide-react';
import { BrandLogo, UchPOSMark } from '../components/BrandLogo';
import { useTheme } from '../context/ThemeContext';

const NAV_LINKS = [
  { id: 'features', label: 'Features' },
  { id: 'pricing', label: 'Pricing' },
  { id: 'repairs', label: 'Repairs' },
  { id: 'offline', label: 'Offline Sync' },
  { id: 'resources', label: 'Resources' },
];

const HERO_FEATURES = [
  {
    icon: ScanLine,
    title: 'IMEI & Serial Tracking',
    body: 'Every device scanned in at intake and out at sale — full lifecycle from box to warranty claim.',
  },
  {
    icon: RefreshCw,
    title: 'Offline-First Sync',
    body: 'Keep selling when the network drops. Sales queue locally and reconcile the moment you are back.',
  },
  {
    icon: CreditCard,
    title: 'Two-Way Credit Ledger',
    body: 'Installments, balances and overdue alerts for customers — plus what you owe your vendors.',
  },
  {
    icon: Wrench,
    title: 'Repairs & Job Tickets',
    body: 'Job cards, parts drawn from stock, deposits and pickup receipts your customers can trust.',
  },
];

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

const DEMO_STEPS = [
  { at: '0:00', title: 'Ring up a sale', body: 'Scan the barcode or IMEI, drop it in the cart, take split cash and transfer payment.' },
  { at: '0:35', title: 'Print or send the receipt', body: '80mm thermal, 58mm or A4 invoice — with your logo, bank details and a warranty QR.' },
  { at: '1:05', title: 'Lose the internet', body: 'Keep selling. Every event queues locally with a claim-first id so nothing double-counts.' },
  { at: '1:35', title: 'Close the day', body: 'Z-Report with true net profit — gross margin minus repair parts and expenses.' },
];

const PRINT_CHIPS = ['80mm thermal', '58mm thermal', 'A4 invoice', 'Store logo', 'Bank details', 'NGN ₦', 'USD $', 'GBP £', 'EUR €'];

const REPAIR_STEPS = [
  { title: 'Intake', body: 'Log the device, IMEI, reported fault and deposit on a job card.' },
  { title: 'Parts', body: 'Draw spare parts into the ticket so their cost lands on the repair, not the shop.' },
  { title: 'Pickup', body: 'Collect the balance and print a pickup receipt with the warranty terms.' },
];

const OFFLINE_ROWS = [
  {
    icon: RefreshCw,
    title: 'Claim-first outbox',
    body: 'Sales, credit payments and stock moves queue locally and replay once, even if the push retries.',
  },
  {
    icon: ShieldCheck,
    title: 'Immutable audit trail',
    body: 'Price overrides, returns, waivers and drawer variances are logged and can never be edited.',
  },
  {
    icon: Banknote,
    title: 'Drawer shifts & commissions',
    body: 'Open with a float, close with a count. Over/short needs a reason; monthly commission follows sales and repairs.',
  },
];

const QUEUE_ROWS = [
  { ref: 'SAL-2291', label: 'Sale • Tecno Spark 30', state: 'Synced' },
  { ref: 'SAL-2290', label: 'Sale • JBL Flip 6', state: 'Synced' },
  { ref: 'CP-0143', label: 'Credit payment • ₦18,000', state: 'Synced' },
  { ref: 'SAL-2292', label: 'Sale • Repair deposit', state: 'Queued' },
];

const RESOURCE_CARDS = [
  {
    icon: Store,
    title: 'Onboarding in minutes',
    body: 'A guided first-run wizard sets your store, branch, receipt size and first staff before your first sale.',
  },
  {
    icon: ScanLine,
    title: 'Verify a receipt',
    body: 'Customers confirm a purchase and warranty cover from the QR on their slip — no account needed.',
  },
  {
    icon: CreditCard,
    title: 'Bring your own data',
    body: 'Excel and Google Sheets import/export for stock, customers and sales, plus full JSON backup and restore.',
  },
];

function naira(value: number): string {
  return `₦${value.toLocaleString('en-NG')}`;
}

function scrollToSection(id: string) {
  document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function Barcode({ className = '' }: { className?: string }) {
  const bars = [3, 1, 2, 1, 1, 3, 1, 2, 3, 1, 1, 2, 1, 3, 2, 1, 1, 3, 1, 2, 2, 1, 3, 1];
  let x = 0;
  return (
    <svg viewBox={`0 0 ${bars.reduce((a, b) => a + b + 1, 0)} 16`} className={className} aria-hidden="true">
      {bars.map((width, i) => {
        const rect = <rect key={i} x={x} y={0} width={width} height={16} fill="currentColor" />;
        x += width + 1;
        return rect;
      })}
    </svg>
  );
}

/* These glass cards overlay a photograph, so they stay dark in both themes. */
function HeroPanel() {
  const [photoFailed, setPhotoFailed] = useState(false);

  return (
    <div className="relative mx-auto w-full max-w-xl lg:max-w-none">
      <div className="relative aspect-[4/3] w-full overflow-hidden rounded-2xl border border-white/10 shadow-2xl lg:aspect-[16/11]">
        {photoFailed ? (
          <div className="absolute inset-0 bg-gradient-to-br from-[#0B1120] via-[#123049] to-[#06231d]">
            <div className="absolute inset-0 opacity-30 [background-image:radial-gradient(circle_at_30%_25%,rgba(16,185,129,0.55),transparent_55%)]" />
            <div className="absolute inset-0 flex items-center justify-center">
              <UchPOSMark size={132} className="text-emerald-400/25" />
            </div>
          </div>
        ) : (
          <img
            src="/branding/hero-shop.jpg"
            alt="Shop owner assisting a customer with a new smartphone in an electronics store"
            className="h-full w-full object-cover object-center"
            onError={() => setPhotoFailed(true)}
          />
        )}

        <div className="absolute left-3 top-3 w-[9.5rem] rounded-xl border border-white/10 bg-[#111A2E]/85 p-2.5 shadow-xl backdrop-blur-md sm:left-4 sm:top-4 sm:w-[13rem] sm:p-3">
          <div className="flex items-center gap-1.5 text-[9px] font-semibold uppercase tracking-wider text-white/60 sm:text-[10px]">
            Main Branch
            <span className="relative flex h-2 w-2 shrink-0">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[#34d399] opacity-60" />
              <span className="relative inline-flex h-2 w-2 rounded-full bg-[#34d399]" />
            </span>
          </div>
          <div className="mt-1 text-[10px] font-semibold text-[#6ee7b7]">Online • Synced</div>
          <div className="mt-2 text-[11px] text-white/60">Today Sales</div>
          <div className="text-base font-bold tabular-nums text-white sm:text-lg">{naira(2840000)}</div>
          <div className="mt-1 text-[11px] text-white/60">Active Repairs: 48</div>
        </div>

        <div className="absolute right-3 top-3 rounded-xl border border-white/10 bg-[#111A2E]/85 px-2.5 py-2 shadow-xl backdrop-blur-md sm:right-4 sm:top-4 sm:px-3 sm:py-2.5 lg:top-1/2 lg:-translate-y-1/2">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[#fbbf24]">
            <Zap className="h-3.5 w-3.5 shrink-0" />
            Offline Mode
          </div>
          <div className="mt-0.5 text-[10px] text-white/60">Active • Saved Locally</div>
        </div>

        <div className="absolute bottom-3 left-3 w-[13rem] rounded-xl border border-white/10 bg-[#111A2E]/85 p-2.5 shadow-xl backdrop-blur-md sm:bottom-4 sm:left-4 sm:w-[15rem] sm:p-3">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[#6ee7b7]">
            <BadgeCheck className="h-4 w-4 shrink-0" />
            IMEI Verified • 30-Day Warranty
          </div>
          <div className="mt-2.5 flex items-center gap-2.5">
            <div className="h-11 w-7 shrink-0 rounded-md border border-white/20 bg-gradient-to-b from-[#64748b] to-[#1e293b] p-0.5">
              <div className="h-full w-full rounded-sm bg-[#0b1526]/80" />
            </div>
            <div className="min-w-0 flex-1">
              <Barcode className="h-4 w-full text-white/85" />
              <div className="mt-1 truncate font-mono text-[10px] tracking-wider text-white/60">IMEI: 354892...</div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function DemoModal({ onClose }: { onClose: () => void }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-[60] flex items-end justify-center sm:items-center sm:p-4">
      <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" onClick={onClose} role="presentation" />
      <div className="animate-sheet-up relative w-full max-w-lg overflow-hidden rounded-t-2xl border border-slate-800 bg-[#F8FAFC] shadow-2xl dark:bg-[#111A2E] sm:rounded-2xl">
        <div className="flex items-center justify-between border-b border-slate-800/70 px-5 py-3.5">
          <h3 className="text-sm font-semibold text-slate-100">UchPOS in two minutes</h3>
          <button
            onClick={onClose}
            className="rounded-lg px-2 py-1 text-slate-400 transition-colors hover:bg-navy-800 hover:text-slate-200"
            aria-label="Close demo preview"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <ol className="space-y-3 px-5 py-4">
          {DEMO_STEPS.map((step) => (
            <li key={step.at} className="flex gap-3 rounded-xl border border-slate-800/70 bg-white p-3 dark:bg-[#0B1120]/60">
              <span className="mt-0.5 shrink-0 rounded-md bg-emerald-500/15 px-2 py-1 font-mono text-[11px] text-emerald-600 dark:text-emerald-300">
                {step.at}
              </span>
              <span className="min-w-0">
                <span className="block text-sm font-semibold text-slate-100">{step.title}</span>
                <span className="block text-xs text-slate-400">{step.body}</span>
              </span>
            </li>
          ))}
        </ol>
        <div className="border-t border-slate-800/70 px-5 py-4">
          <Link to="/register" className="btn-primary w-full" onClick={onClose}>
            Start 14-Day Free Trial <ArrowRight className="h-4 w-4" />
          </Link>
        </div>
      </div>
    </div>
  );
}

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

export function Homepage() {
  const { resolved, toggle } = useTheme();
  const [menuOpen, setMenuOpen] = useState(false);
  const [annual, setAnnual] = useState(false);
  const [demoOpen, setDemoOpen] = useState(false);

  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [menuOpen]);

  const go = (id: string) => {
    setMenuOpen(false);
    scrollToSection(id);
  };

  return (
    <div className="min-h-dvh overflow-x-hidden bg-[#F8FAFC] text-slate-200 dark:bg-[#0B1120]">
      <header className="sticky top-0 z-50 border-b border-slate-800 bg-white/85 backdrop-blur-md dark:bg-[#0B1120]/85">
        <nav className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-3 px-4 sm:px-6 lg:px-8">
          <BrandLogo variant="compact" />

          <div className="hidden items-center gap-1 lg:flex">
            {NAV_LINKS.map((link) => (
              <button
                key={link.id}
                onClick={() => go(link.id)}
                className="rounded-lg px-3 py-2 text-sm font-medium text-slate-300 transition-colors hover:bg-navy-800 hover:text-slate-100"
              >
                {link.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2">
            <Link
              to="/login"
              className="hidden rounded-lg px-3 py-2.5 text-sm font-medium text-slate-300 transition-colors hover:text-emerald-500 sm:block"
            >
              Sign In
            </Link>
            <button
              onClick={toggle}
              className="btn-ghost !min-h-[44px] !px-2.5"
              aria-label={resolved === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              title={resolved === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            >
              {resolved === 'dark' ? <Sun className="h-5 w-5" /> : <Moon className="h-5 w-5" />}
            </button>
            <Link
              to="/register"
              className="hidden rounded-lg bg-emerald-500 px-4 py-2.5 text-sm font-semibold text-slate-950 transition-colors hover:bg-emerald-400 sm:inline-flex"
            >
              Start Free Trial
            </Link>
            <button
              onClick={() => setMenuOpen((open) => !open)}
              className="btn-ghost !min-h-[44px] !px-2.5 lg:hidden"
              aria-label="Open navigation menu"
              aria-expanded={menuOpen}
            >
              {menuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
            </button>
          </div>
        </nav>

        {menuOpen && (
          <div className="border-t border-slate-800 bg-white px-4 pb-4 pt-2 dark:bg-[#0B1120] lg:hidden">
            <div className="space-y-1">
              {NAV_LINKS.map((link) => (
                <button
                  key={link.id}
                  onClick={() => go(link.id)}
                  className="block w-full rounded-lg px-3 py-3 text-left text-sm font-medium text-slate-200 hover:bg-navy-800"
                >
                  {link.label}
                </button>
              ))}
            </div>
            <div className="mt-3 grid grid-cols-2 gap-2">
              <Link to="/login" className="btn-secondary">
                Sign In
              </Link>
              <Link to="/register" className="btn-primary">
                Start Free Trial
              </Link>
            </div>
          </div>
        )}
      </header>

      {/* Hero */}
      <section className="relative">
        <div
          className="pointer-events-none absolute left-1/2 top-0 h-[34rem] w-[52rem] max-w-full -translate-x-1/2 rounded-full bg-emerald-500 opacity-20 blur-3xl"
          aria-hidden="true"
        />
        <div className="relative mx-auto grid max-w-7xl gap-10 px-4 pb-16 pt-14 sm:px-6 lg:grid-cols-2 lg:gap-12 lg:px-8 lg:pb-24 lg:pt-20">
          <div className="flex flex-col justify-center">
            <span className="inline-flex w-fit items-center gap-1.5 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-3 py-1.5 text-[11px] font-semibold uppercase tracking-wider text-emerald-600 dark:text-emerald-300">
              <Zap className="h-3.5 w-3.5" /> Offline-First Electronics Retail
            </span>
            <h1 className="mt-5 text-4xl font-extrabold leading-[1.1] tracking-tight text-slate-100 sm:text-5xl lg:text-6xl">
              Built for Real Shops. <span className="text-emerald-500">Online or Offline.</span>
            </h1>
            <p className="mt-5 max-w-xl text-base text-slate-300 sm:text-lg">
              UchPOS runs your phones-and-gadgets store end to end — IMEI-level stock, repairs, credit ledgers and
              Z-reports that keep working when the network does not.
            </p>
            <div className="mt-7 flex flex-wrap gap-3">
              <Link to="/register" className="btn-primary">
                Start 14-Day Free Trial <ArrowRight className="h-4 w-4" />
              </Link>
              <button onClick={() => setDemoOpen(true)} className="btn-secondary">
                <Play className="h-4 w-4" /> Watch 2-Min Demo
              </button>
            </div>
            <p className="mt-3 text-xs text-slate-400">
              No card required — we provision your store and send your owner login.
            </p>
            <div className="mt-8 flex flex-wrap items-center gap-4">
              <div className="flex -space-x-2">
                {['AO', 'CI', 'FB', 'NK'].map((initials, i) => (
                  <span
                    key={initials}
                    className={`flex h-8 w-8 items-center justify-center rounded-full border-2 border-white text-[10px] font-bold text-white dark:border-[#0B1120] ${
                      ['bg-emerald-600', 'bg-sky-600', 'bg-amber-600', 'bg-purple-600'][i]
                    }`}
                  >
                    {initials}
                  </span>
                ))}
              </div>
              <div>
                <div className="flex gap-0.5 text-amber-500">
                  {[0, 1, 2, 3, 4].map((i) => (
                    <Star key={i} className="h-3.5 w-3.5 fill-current" />
                  ))}
                </div>
                <p className="mt-0.5 text-xs text-slate-400">Trusted by tech retailers across West Africa &amp; beyond.</p>
              </div>
            </div>
          </div>

          <div className="flex items-center">
            <HeroPanel />
          </div>
        </div>
      </section>

      {/* Feature strip */}
      <section id="features" className="mx-auto max-w-7xl scroll-mt-20 px-4 pb-16 sm:px-6 lg:px-8">
        <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-4">
          {HERO_FEATURES.map((feature) => {
            const Icon = feature.icon;
            return (
              <div
                key={feature.title}
                className="rounded-2xl border border-slate-800 bg-white p-5 transition-colors hover:border-emerald-500/50 dark:bg-[#111A2E]/70"
              >
                <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-300">
                  <Icon className="h-5 w-5" />
                </span>
                <h3 className="mt-3.5 text-sm font-semibold text-slate-100">{feature.title}</h3>
                <p className="mt-1.5 text-xs leading-relaxed text-slate-400">{feature.body}</p>
              </div>
            );
          })}
        </div>
      </section>

      {/* Repairs, receipts & branding */}
      <section id="repairs" className="scroll-mt-20 border-y border-slate-800 bg-white py-16 dark:bg-[#0d1526]">
        <div className="mx-auto grid max-w-7xl gap-10 px-4 sm:px-6 lg:grid-cols-2 lg:px-8">
          <div>
            <span className="text-[11px] font-semibold uppercase tracking-wider text-emerald-600 dark:text-emerald-300">
              Repairs &amp; warranty
            </span>
            <h2 className="mt-2 text-2xl font-bold tracking-tight text-slate-100 sm:text-3xl">
              Job tickets that tie back to stock and warranty
            </h2>
            <p className="mt-3 text-sm leading-relaxed text-slate-300">
              Track every device from intake to pickup, consume spare parts against the ticket, and give the customer a
              receipt they can verify themselves months later.
            </p>
            <ol className="mt-6 space-y-3">
              {REPAIR_STEPS.map((step, i) => (
                <li key={step.title} className="flex gap-3 rounded-xl border border-slate-800 bg-[#F8FAFC] p-4 dark:bg-[#0B1120]/60">
                  <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-emerald-500/15 text-xs font-bold text-emerald-600 dark:text-emerald-300">
                    {i + 1}
                  </span>
                  <span className="min-w-0">
                    <span className="block text-sm font-semibold text-slate-100">{step.title}</span>
                    <span className="block text-xs leading-relaxed text-slate-400">{step.body}</span>
                  </span>
                </li>
              ))}
            </ol>
          </div>

          <div>
            <span className="text-[11px] font-semibold uppercase tracking-wider text-emerald-600 dark:text-emerald-300">
              Receipts &amp; branding
            </span>
            <h2 className="mt-2 text-2xl font-bold tracking-tight text-slate-100 sm:text-3xl">
              Your shop’s name on every slip you print
            </h2>
            <p className="mt-3 text-sm leading-relaxed text-slate-300">
              Print exactly what your counter needs and nothing it does not. Toggle the logo, bank details, cashier name,
              warranty terms and QR per paper size — then hand the customer a link they can check on their own phone.
            </p>
            <div className="mt-6 flex flex-wrap gap-2">
              {PRINT_CHIPS.map((chip) => (
                <span
                  key={chip}
                  className="rounded-full border border-slate-800 bg-[#F8FAFC] px-3 py-1.5 text-xs font-medium text-slate-300 dark:bg-[#0B1120]/60"
                >
                  {chip}
                </span>
              ))}
            </div>
            <div className="mt-6 flex items-start gap-3 rounded-xl border border-slate-800 bg-[#F8FAFC] p-4 dark:bg-[#0B1120]/60">
              <Printer className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600 dark:text-emerald-300" />
              <p className="text-xs leading-relaxed text-slate-300">
                Every receipt carries a verification QR. Customers open{' '}
                <code className="font-mono text-emerald-600 dark:text-emerald-300">/verify</code> and see the model,
                masked serial and warranty cover — never your cost price or margin.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* Offline sync */}
      <section id="offline" className="mx-auto max-w-7xl scroll-mt-20 px-4 py-16 sm:px-6 lg:px-8">
        <div className="grid gap-10 lg:grid-cols-2">
          <div>
            <span className="text-[11px] font-semibold uppercase tracking-wider text-emerald-600 dark:text-emerald-300">
              Offline sync &amp; controls
            </span>
            <h2 className="mt-2 text-2xl font-bold tracking-tight text-slate-100 sm:text-3xl">
              The counter never stops — and never loses an event
            </h2>
            <ul className="mt-6 space-y-4">
              {OFFLINE_ROWS.map((row) => {
                const Icon = row.icon;
                return (
                  <li key={row.title} className="flex gap-3">
                    <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-600 dark:text-emerald-300">
                      <Icon className="h-5 w-5" />
                    </span>
                    <span className="min-w-0">
                      <span className="block text-sm font-semibold text-slate-100">{row.title}</span>
                      <span className="block text-xs leading-relaxed text-slate-400">{row.body}</span>
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>

          <div className="rounded-2xl border border-slate-800 bg-white p-5 dark:bg-[#111A2E]/70">
            <div className="flex items-center justify-between gap-3">
              <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">Sync queue</span>
              <span className="badge bg-emerald-500/15 text-emerald-600 dark:text-emerald-300">Back online</span>
            </div>
            <ul className="mt-4 space-y-2.5">
              {QUEUE_ROWS.map((row) => (
                <li
                  key={row.ref}
                  className="flex items-center justify-between gap-3 rounded-lg border border-slate-800 bg-[#F8FAFC] px-3 py-2.5 text-xs dark:bg-[#0B1120]/60"
                >
                  <span className="min-w-0">
                    <span className="block truncate font-medium text-slate-200">{row.label}</span>
                    <span className="block font-mono text-[10px] text-slate-500">{row.ref}</span>
                  </span>
                  <span
                    className={`badge shrink-0 ${
                      row.state === 'Synced'
                        ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300'
                        : 'bg-amber-500/15 text-amber-500 dark:text-amber-300'
                    }`}
                  >
                    {row.state}
                  </span>
                </li>
              ))}
            </ul>
            <p className="mt-4 text-[11px] leading-relaxed text-slate-400">
              Writes land in the local database first, so the queue keeps filling even with the network down — then
              replays in order once you reconnect.
            </p>
          </div>
        </div>
      </section>

      {/* Pricing */}
      <section id="pricing" className="mx-auto max-w-7xl scroll-mt-20 px-4 pb-16 sm:px-6 lg:px-8">
        <div className="text-center">
          <h2 className="text-2xl font-bold tracking-tight text-slate-100 sm:text-3xl">Pricing that fits one counter or ten</h2>
          <p className="mx-auto mt-2 max-w-xl text-sm text-slate-400">
            Every plan starts with a 14-day trial — no card required. Prices in naira, billed through Paystack.
          </p>
          <div className="mt-6 inline-flex items-center gap-1 rounded-full border border-slate-800 bg-white p-1 dark:bg-[#111A2E]">
            {[
              { label: 'Monthly', value: false },
              { label: 'Annual · 2 months free', value: true },
            ].map((option) => (
              <button
                key={option.label}
                onClick={() => setAnnual(option.value)}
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
      </section>

      {/* Resources */}
      <section id="resources" className="mx-auto max-w-7xl scroll-mt-20 px-4 pb-16 sm:px-6 lg:px-8">
        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {RESOURCE_CARDS.map((card) => {
            const Icon = card.icon;
            return (
              <div key={card.title} className="rounded-2xl border border-slate-800 bg-white p-5 dark:bg-[#111A2E]/70">
                <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-600 dark:text-emerald-300">
                  <Icon className="h-5 w-5" />
                </span>
                <h3 className="mt-3 text-sm font-semibold text-slate-100">{card.title}</h3>
                <p className="mt-1.5 text-xs leading-relaxed text-slate-400">{card.body}</p>
              </div>
            );
          })}
        </div>
      </section>

      {/* Final CTA */}
      <section className="mx-auto max-w-7xl px-4 pb-20 sm:px-6 lg:px-8">
        <div className="overflow-hidden rounded-2xl border border-slate-800 bg-white p-8 text-center shadow-sm dark:bg-[#111A2E]/85 dark:backdrop-blur-md sm:p-12">
          <h2 className="text-2xl font-bold tracking-tight text-slate-100 sm:text-3xl">
            Ready to run your shop with zero downtime?
          </h2>
          <p className="mx-auto mt-3 max-w-xl text-sm text-slate-300">
            Set up your counter in an afternoon. Keep selling through outages, and close every day knowing exactly what
            you made.
          </p>
          <div className="mt-7 flex flex-wrap justify-center gap-3">
            <Link to="/register" className="btn-primary">
              Create Your Store Free <ArrowRight className="h-4 w-4" />
            </Link>
            <Link to="/login" className="btn-secondary">
              Sign In
            </Link>
          </div>
        </div>
      </section>

      <footer className="border-t border-slate-800 bg-white py-8 dark:bg-[#0d1526]">
        <div className="mx-auto flex max-w-7xl flex-col gap-5 px-4 sm:px-6 lg:px-8">
          <BrandLogo variant="compact" />
          <div className="flex flex-wrap gap-x-6 gap-y-2 text-xs">
            {NAV_LINKS.map((link) => (
              <button
                key={link.id}
                onClick={() => scrollToSection(link.id)}
                className="text-slate-400 transition-colors hover:text-emerald-600 dark:hover:text-emerald-300"
              >
                {link.label}
              </button>
            ))}
            <Link
              to="/verify"
              className="text-slate-400 transition-colors hover:text-emerald-600 dark:hover:text-emerald-300"
            >
              Verify Warranty
            </Link>
            <Link
              to="/login"
              className="text-slate-400 transition-colors hover:text-emerald-600 dark:hover:text-emerald-300"
            >
              Sign In
            </Link>
          </div>
          <p className="text-[11px] text-slate-500">
            © {new Date().getFullYear()} UchPOS. Offline-first inventory &amp; POS for electronics retail.
          </p>
        </div>
      </footer>

      {demoOpen && <DemoModal onClose={() => setDemoOpen(false)} />}
    </div>
  );
}
