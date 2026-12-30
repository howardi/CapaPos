import { Link } from 'react-router-dom';
import { ArrowRight, CreditCard, ScanLine, Store } from 'lucide-react';
import { PublicCta, PublicIntro } from './PublicLayout';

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

export function ResourcesPage() {
  return (
    <>
      <section className="mx-auto max-w-7xl px-4 pb-16 pt-14 sm:px-6 lg:px-8">
        <PublicIntro
          eyebrow="Resources"
          title="Getting set up, and getting your data in"
          blurb="Three things people ask about before they commit to a till: how long setup takes, whether a customer can trust the receipt, and what happens to the spreadsheet they already keep."
        />

        <div className="mt-8 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {RESOURCE_CARDS.map((card) => {
            const Icon = card.icon;
            return (
              <div
                key={card.title}
                className="rounded-2xl border border-slate-800 bg-white p-5 transition-colors hover:border-emerald-500/50 dark:bg-[#111A2E]/70"
              >
                <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-600 dark:text-emerald-300">
                  <Icon className="h-5 w-5" />
                </span>
                <h2 className="mt-3 text-sm font-semibold text-slate-100">{card.title}</h2>
                <p className="mt-1.5 text-xs leading-relaxed text-slate-400">{card.body}</p>
              </div>
            );
          })}
        </div>
      </section>

      <section className="border-y border-slate-800 bg-white py-16 dark:bg-[#0d1526]">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="rounded-2xl border border-slate-800 bg-[#F8FAFC] p-6 dark:border-slate-700 dark:bg-[#111A2E]/70 sm:p-8">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-emerald-600 dark:text-emerald-300">
              No account needed
            </span>
            <h2 className="mt-2 text-2xl font-bold tracking-tight text-slate-100">Receipt &amp; warranty checks</h2>
            <p className="mt-3 max-w-2xl text-sm leading-relaxed text-slate-300">
              Anyone with a slip can open the verification page, enter the receipt number printed at the top of it — for
              example <code className="font-mono text-emerald-600 dark:text-emerald-300">RCP-MAIN-20261226-AOTF</code> —
              and see the model, the masked serial and how long the warranty runs. The page is deliberately public: it
              shows the customer what they bought, and never your cost price or margin.
            </p>
            <div className="mt-6 flex flex-wrap items-center gap-3">
              <Link to="/verify" className="btn-primary">
                Open the verification page <ArrowRight className="h-4 w-4" />
              </Link>
              <span className="text-xs text-slate-400">
                Or scan the QR on any receipt this shop has printed.
              </span>
            </div>
          </div>
        </div>
      </section>

      <section className="mx-auto max-w-7xl px-4 py-16 sm:px-6 lg:px-8">
        <div className="grid gap-4 sm:grid-cols-2">
          <Link
            to="/features"
            className="group flex items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-white px-5 py-4 text-sm font-semibold text-slate-100 transition-colors hover:border-emerald-500/50 dark:bg-[#111A2E]/70"
          >
            Browse everything the till does
            <span className="text-emerald-600 transition-transform group-hover:translate-x-0.5 dark:text-emerald-300">→</span>
          </Link>
          <Link
            to="/repairs"
            className="group flex items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-white px-5 py-4 text-sm font-semibold text-slate-100 transition-colors hover:border-emerald-500/50 dark:bg-[#111A2E]/70"
          >
            How repairs and warranty are tracked
            <span className="text-emerald-600 transition-transform group-hover:translate-x-0.5 dark:text-emerald-300">→</span>
          </Link>
        </div>
      </section>

      <PublicCta />
    </>
  );
}
