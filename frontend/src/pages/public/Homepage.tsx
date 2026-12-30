import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  BadgeCheck,
  Play,
  Star,
  X,
  Zap,
} from 'lucide-react';
import { HIGHLIGHT_FEATURES, naira } from './content';
import { PUBLIC_NAV, PublicCta } from './PublicLayout';

/** One line per dedicated page, so `/` can point at them without restating their content. */
const EXPLORE_BLURBS: Record<string, string> = {
  '/features': 'IMEI tracking, credit ledgers, stock transfers, reports and everything else in the till.',
  '/pricing': 'Starter, Pro and Enterprise — with a 14-day trial on every plan.',
  '/repairs': 'Job tickets, spare parts, receipts and warranty your customer can verify alone.',
  '/offline-sync': 'What happens at the counter when the network does not.',
  '/resources': 'Onboarding, receipt verification and bringing your own data.',
};

const DEMO_STEPS = [
  { at: '0:00', title: 'Ring up a sale', body: 'Scan the barcode or IMEI, drop it in the cart, take split cash and transfer payment.' },
  { at: '0:35', title: 'Print or send the receipt', body: '80mm thermal, 58mm or A4 invoice — with your logo, bank details and a warranty QR.' },
  { at: '1:05', title: 'Lose the internet', body: 'Keep selling. Every event queues locally with a claim-first id so nothing double-counts.' },
  { at: '1:35', title: 'Close the day', body: 'Z-Report with true net profit — gross margin minus repair parts and expenses.' },
];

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
  return (
    <div className="relative mx-auto w-full max-w-xl lg:max-w-none">
      <div className="relative aspect-[4/3] w-full overflow-hidden rounded-2xl border border-white/10 bg-gradient-to-br from-[#0B1120] via-[#123049] to-[#06231d] shadow-2xl lg:aspect-[16/11]">
        <img
          src="/branding/hero-shop.jpg"
          alt="Shop owner assisting a customer with a new smartphone in an electronics store"
          className="h-full w-full object-cover object-center"
        />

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

export function Homepage() {
  const [demoOpen, setDemoOpen] = useState(false);

  return (
    <>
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
              The ultimate POS and inventory system for phone, laptop, and repair stores. Track IMEI &amp; serials,
              manage multi-branch stock, and run sales seamlessly with zero internet required.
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

      {/* Highlights */}
      <section className="mx-auto max-w-7xl px-4 pb-16 sm:px-6 lg:px-8">
        <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-4">
          {HIGHLIGHT_FEATURES.map((feature) => {
            const Icon = feature.icon;
            return (
              <div
                key={feature.title}
                className="rounded-2xl border border-slate-800 bg-white p-5 transition-colors hover:border-emerald-500/50 dark:bg-[#111A2E]/70"
              >
                <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-300">
                  <Icon className="h-5 w-5" />
                </span>
                <h2 className="mt-3.5 text-sm font-semibold text-slate-100">{feature.title}</h2>
                <p className="mt-1.5 text-xs leading-relaxed text-slate-400">{feature.body}</p>
              </div>
            );
          })}
        </div>
      </section>

      {/* Where to go next */}
      <section className="mx-auto max-w-7xl px-4 pb-16 sm:px-6 lg:px-8">
        <h2 className="text-2xl font-bold tracking-tight text-slate-100 sm:text-3xl">Look around</h2>
        <p className="mt-2 max-w-xl text-sm text-slate-400">
          Each part of the shop has its own page — start wherever your counter hurts most.
        </p>
        <div className="mt-7 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {PUBLIC_NAV.map((link) => (
            <Link
              key={link.to}
              to={link.to}
              className="group flex items-start justify-between gap-3 rounded-2xl border border-slate-800 bg-white p-5 transition-colors hover:border-emerald-500/50 dark:bg-[#111A2E]/70"
            >
              <span className="min-w-0">
                <span className="block text-sm font-semibold text-slate-100">{link.label}</span>
                <span className="mt-1 block text-xs leading-relaxed text-slate-400">{EXPLORE_BLURBS[link.to]}</span>
              </span>
              <ArrowRight className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 transition-transform group-hover:translate-x-0.5 dark:text-emerald-300" />
            </Link>
          ))}
        </div>
      </section>

      <PublicCta />

      {demoOpen && <DemoModal onClose={() => setDemoOpen(false)} />}
    </>
  );
}
