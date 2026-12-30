import { Link } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import { HIGHLIGHT_FEATURES, MORE_FEATURES } from './content';
import { PublicCta, PublicIntro } from './PublicLayout';

function FeatureGrid({ cards }: { cards: typeof HIGHLIGHT_FEATURES }) {
  return (
    <div className="mt-8 grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
      {cards.map((feature) => {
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
  );
}

export function FeaturesPage() {
  return (
    <>
      <section className="mx-auto max-w-7xl px-4 pb-16 pt-14 sm:px-6 lg:px-8">
        <PublicIntro
          eyebrow="Features"
          title="Everything the counter does, in one place"
          blurb="Stock, sales, credit and repairs share one local database, so a sale rings up against real stock and every figure still adds up after an outage."
        />
        <FeatureGrid cards={HIGHLIGHT_FEATURES} />
      </section>

      <section className="mx-auto max-w-7xl px-4 pb-16 sm:px-6 lg:px-8">
        <h2 className="text-2xl font-bold tracking-tight text-slate-100 sm:text-3xl">And the rest of the shop</h2>
        <p className="mt-2 max-w-xl text-sm text-slate-400">
          The parts that make an electronics retailer's day shorter once the till itself works.
        </p>
        <FeatureGrid cards={MORE_FEATURES} />
      </section>

      <section className="mx-auto max-w-7xl px-4 pb-16 sm:px-6 lg:px-8">
        <div className="grid gap-4 sm:grid-cols-3">
          {[
            { to: '/repairs', label: 'Repairs & warranty' },
            { to: '/offline-sync', label: 'Offline sync & controls' },
            { to: '/pricing', label: 'Plans & limits' },
          ].map((link) => (
            <Link
              key={link.to}
              to={link.to}
              className="group flex items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-white px-5 py-4 text-sm font-semibold text-slate-100 transition-colors hover:border-emerald-500/50 dark:bg-[#111A2E]/70"
            >
              {link.label}
              <ArrowRight className="h-4 w-4 shrink-0 text-emerald-600 transition-transform group-hover:translate-x-0.5 dark:text-emerald-300" />
            </Link>
          ))}
        </div>
      </section>

      <PublicCta />
    </>
  );
}
