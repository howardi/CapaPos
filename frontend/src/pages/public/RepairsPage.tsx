import { Link } from 'react-router-dom';
import { Printer } from 'lucide-react';
import { PublicCta, PublicIntro } from './PublicLayout';

const REPAIR_STEPS = [
  { title: 'Intake', body: 'Log the device, IMEI, reported fault and deposit on a job card.' },
  { title: 'Parts', body: 'Draw spare parts into the ticket so their cost lands on the repair, not the shop.' },
  { title: 'Pickup', body: 'Collect the balance and print a pickup receipt with the warranty terms.' },
];

const PRINT_CHIPS = ['80mm thermal', '58mm thermal', 'A4 invoice', 'Store logo', 'Bank details', 'NGN ₦', 'USD $', 'GBP £', 'EUR €'];

export function RepairsPage() {
  return (
    <>
      <section className="mx-auto max-w-7xl px-4 pb-16 pt-14 sm:px-6 lg:px-8">
        <PublicIntro
          eyebrow="Repairs & warranty"
          title="Job tickets that tie back to stock and warranty"
          blurb="Track every device from intake to pickup, consume spare parts against the ticket, and give the customer a receipt they can verify themselves months later."
        />

        <ol className="mt-8 grid gap-4 sm:grid-cols-3">
          {REPAIR_STEPS.map((step, i) => (
            <li key={step.title} className="rounded-xl border border-slate-800 bg-white p-4 dark:bg-[#111A2E]/70">
              <span className="flex h-7 w-7 items-center justify-center rounded-full bg-emerald-500/15 text-xs font-bold text-emerald-600 dark:text-emerald-300">
                {i + 1}
              </span>
              <span className="mt-3 block text-sm font-semibold text-slate-100">{step.title}</span>
              <span className="mt-1 block text-xs leading-relaxed text-slate-400">{step.body}</span>
            </li>
          ))}
        </ol>
      </section>

      <section className="border-y border-slate-800 bg-white py-16 dark:bg-[#0d1526]">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-emerald-600 dark:text-emerald-300">
            Receipts &amp; branding
          </span>
          <h2 className="mt-2 text-2xl font-bold tracking-tight text-slate-100 sm:text-3xl">
            Your shop’s name on every slip you print
          </h2>
          <p className="mt-3 max-w-xl text-sm leading-relaxed text-slate-300">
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

          <div className="mt-6 flex max-w-2xl items-start gap-3 rounded-xl border border-slate-800 bg-[#F8FAFC] p-4 dark:bg-[#0B1120]/60">
            <Printer className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600 dark:text-emerald-300" />
            <p className="text-xs leading-relaxed text-slate-300">
              Every receipt carries a verification QR. Customers open{' '}
              <code className="font-mono text-emerald-600 dark:text-emerald-300">/verify</code> and see the model,
              masked serial and warranty cover — never your cost price or margin.
            </p>
          </div>

          <div className="mt-6 flex flex-wrap gap-3">
            <Link to="/verify" className="btn-secondary">
              Verify a receipt
            </Link>
            <Link
              to="/features"
              className="text-sm font-medium text-emerald-600 transition-colors hover:text-emerald-500 dark:text-emerald-300"
            >
              See all features →
            </Link>
          </div>
        </div>
      </section>

      <PublicCta />
    </>
  );
}
