import { Link } from 'react-router-dom';
import { Banknote, RefreshCw, ShieldCheck } from 'lucide-react';
import { PublicCta, PublicIntro } from './PublicLayout';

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

export function OfflineSyncPage() {
  return (
    <>
      <section className="mx-auto max-w-7xl px-4 pb-16 pt-14 sm:px-6 lg:px-8">
        <PublicIntro
          eyebrow="Offline sync & controls"
          title="The counter never stops — and never loses an event"
          blurb="Every sale is written to the till's own database before anything touches the network, so an outage costs you nothing but a delay. Here is what that looks like from behind the counter."
        />

        <ul className="mt-8 space-y-4">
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
      </section>

      <section className="border-y border-slate-800 bg-white py-16 dark:bg-[#0d1526]">
        <div className="mx-auto grid max-w-7xl gap-10 px-4 sm:px-6 lg:grid-cols-2 lg:px-8">
          <div>
            <span className="text-[11px] font-semibold uppercase tracking-wider text-emerald-600 dark:text-emerald-300">
              On reconnect
            </span>
            <h2 className="mt-2 text-2xl font-bold tracking-tight text-slate-100 sm:text-3xl">
              A queue you can actually read
            </h2>
            <p className="mt-3 max-w-xl text-sm leading-relaxed text-slate-300">
              The sync screen shows each pending event with its own reference, so at the end of a bad-network day you can
              see exactly what has landed and what is still waiting — instead of guessing whether the sale was lost.
            </p>
            <ul className="mt-5 space-y-2.5 text-sm text-slate-300">
              <li className="flex gap-2.5">
                <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500" />
                Events replay in the order they happened, so stock and takings never double-count.
              </li>
              <li className="flex gap-2.5">
                <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500" />
                A retry of an event the server already has is acknowledged, not re-applied.
              </li>
              <li className="flex gap-2.5">
                <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500" />
                Conflicts surface on the device that queued them, while the evidence is still on the counter.
              </li>
            </ul>
          </div>

          <div className="h-fit rounded-2xl border border-slate-800 bg-[#F8FAFC] p-5 dark:border-slate-700 dark:bg-[#111A2E]/70">
            <div className="flex items-center justify-between gap-3">
              <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">Sync queue</span>
              <span className="badge bg-emerald-500/15 text-emerald-600 dark:text-emerald-300">Back online</span>
            </div>
            <ul className="mt-4 space-y-2.5">
              {QUEUE_ROWS.map((row) => (
                <li
                  key={row.ref}
                  className="flex items-center justify-between gap-3 rounded-lg border border-slate-800 bg-white px-3 py-2.5 text-xs dark:border-slate-700 dark:bg-[#0B1120]/60"
                >
                  <span className="min-w-0">
                    <span className="block truncate font-medium text-slate-200">{row.label}</span>
                    <span className="block font-mono text-[10px] text-slate-500">{row.ref}</span>
                  </span>
                  <span
                    className={`badge shrink-0 ${
                      row.state === 'Synced'
                        ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300'
                        : 'bg-amber-500/15 text-amber-400 dark:text-amber-300'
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

      <section className="mx-auto max-w-7xl px-4 py-16 sm:px-6 lg:px-8">
        <div className="grid gap-4 sm:grid-cols-2">
          <Link
            to="/features"
            className="group flex items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-white px-5 py-4 text-sm font-semibold text-slate-100 transition-colors hover:border-emerald-500/50 dark:bg-[#111A2E]/70"
          >
            See the rest of the feature set
            <span className="text-emerald-600 transition-transform group-hover:translate-x-0.5 dark:text-emerald-300">→</span>
          </Link>
          <Link
            to="/pricing"
            className="group flex items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-white px-5 py-4 text-sm font-semibold text-slate-100 transition-colors hover:border-emerald-500/50 dark:bg-[#111A2E]/70"
          >
            Compare plans and branch limits
            <span className="text-emerald-600 transition-transform group-hover:translate-x-0.5 dark:text-emerald-300">→</span>
          </Link>
        </div>
      </section>

      <PublicCta />
    </>
  );
}
