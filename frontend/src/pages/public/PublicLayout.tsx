import { useEffect, useState, type ReactNode } from 'react';
import { Link, Outlet, useLocation } from 'react-router-dom';
import { ArrowRight, BadgeCheck, Menu, Moon, Sun, X } from 'lucide-react';
import { BrandLogo } from '../../components/BrandLogo';
import { useTheme } from '../../context/ThemeContext';
import { isNavLinkActive } from '../../lib/navActive';

/** The five sections that used to be anchors on one long landing page. */
export const PUBLIC_NAV = [
  { to: '/features', label: 'Features' },
  { to: '/pricing', label: 'Pricing' },
  { to: '/repairs', label: 'Repairs' },
  { to: '/offline-sync', label: 'Offline Sync' },
  { to: '/resources', label: 'Resources' },
];

const PUBLIC_HREFS = PUBLIC_NAV.map((link) => link.to);

/**
 * Highlighting goes through the same helper the app sidebar uses rather than `NavLink`, which would pull
 * router code the entry chunk had pruned back into the eager bundle.
 */
const isNavActive = (location: ReturnType<typeof useLocation>, to: string) =>
  isNavLinkActive(to, location, PUBLIC_HREFS);

export function PublicLayout() {
  const { resolved, toggle } = useTheme();
  const [menuOpen, setMenuOpen] = useState(false);
  const location = useLocation();

  // Each section is its own page now, so a nav tap has to land at the top of the new one rather than
  // wherever the previous page left the scroll.
  useEffect(() => {
    window.scrollTo(0, 0);
    setMenuOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [menuOpen]);

  return (
    <div className="min-h-dvh overflow-x-hidden bg-[#F8FAFC] text-slate-200 dark:bg-[#0B1120]">
      <div className="bg-gradient-to-r from-emerald-600 to-emerald-500 px-4 py-2.5 text-center text-[12px] font-semibold text-slate-950 sm:text-[13px]">
        <BadgeCheck className="mr-1.5 inline h-4 w-4 -translate-y-px" aria-hidden="true" />
        Founding Beta Offer: Free for 3 months — no card required.
        <Link to="/pricing" className="ml-2 hidden underline underline-offset-2 hover:no-underline sm:inline">
          See the plans
        </Link>
      </div>

      <header className="sticky top-0 z-50 border-b border-slate-800 bg-white/85 backdrop-blur-md dark:bg-[#0B1120]/85">
        <nav className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-3 px-4 sm:px-6 lg:px-8">
          <Link to="/" aria-label="Go to UchPOS home" className="transition-opacity hover:opacity-80">
            <BrandLogo variant="compact" />
          </Link>

          <div className="hidden items-center md:flex">
            {PUBLIC_NAV.map((link) => {
              const active = isNavActive(location, link.to);
              return (
                <Link
                  key={link.to}
                  to={link.to}
                  aria-current={active ? 'page' : undefined}
                  className={
                    active
                      ? 'rounded-lg bg-emerald-500/10 px-2 py-2 text-[13px] font-semibold text-emerald-600 transition-colors lg:px-3 lg:text-sm dark:text-emerald-300'
                      : 'rounded-lg px-2 py-2 text-[13px] font-medium text-slate-300 transition-colors hover:bg-navy-800 hover:text-slate-100 lg:px-3 lg:text-sm'
                  }
                >
                  {link.label}
                </Link>
              );
            })}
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
              className="btn-ghost !min-h-[44px] !px-2.5 md:hidden"
              aria-label="Open navigation menu"
              aria-expanded={menuOpen}
            >
              {menuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
            </button>
          </div>
        </nav>

        {menuOpen && (
          <div className="border-t border-slate-800 bg-white px-4 pb-4 pt-2 dark:bg-[#0B1120] md:hidden">
            <div className="space-y-1">
              {PUBLIC_NAV.map((link) => {
                const active = isNavActive(location, link.to);
                return (
                  <Link
                    key={link.to}
                    to={link.to}
                    aria-current={active ? 'page' : undefined}
                    className={
                      active
                        ? 'block w-full rounded-lg bg-emerald-500/10 px-3 py-3 text-left text-sm font-semibold text-emerald-600 dark:text-emerald-300'
                        : 'block w-full rounded-lg px-3 py-3 text-left text-sm font-medium text-slate-200 hover:bg-navy-800'
                    }
                  >
                    {link.label}
                  </Link>
                );
              })}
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

      <main>
        <Outlet />
      </main>

      <footer className="border-t border-slate-800 bg-white py-8 dark:bg-[#0d1526]">
        <div className="mx-auto flex max-w-7xl flex-col gap-5 px-4 sm:px-6 lg:px-8">
          <BrandLogo variant="compact" />
          <div className="flex flex-wrap gap-x-6 gap-y-2 text-xs">
            {PUBLIC_NAV.map((link) => {
              const active = isNavActive(location, link.to);
              return (
                <Link
                  key={link.to}
                  to={link.to}
                  aria-current={active ? 'page' : undefined}
                  className={
                    active
                      ? 'font-semibold text-emerald-600 dark:text-emerald-300'
                      : 'text-slate-400 transition-colors hover:text-emerald-600 dark:hover:text-emerald-300'
                  }
                >
                  {link.label}
                </Link>
              );
            })}
            <Link to="/verify" className="text-slate-400 transition-colors hover:text-emerald-600 dark:hover:text-emerald-300">
              Verify Warranty
            </Link>
            <Link to="/login" className="text-slate-400 transition-colors hover:text-emerald-600 dark:hover:text-emerald-300">
              Sign In
            </Link>
          </div>
          <p className="text-[11px] text-slate-500">
            © {new Date().getFullYear()} UchPOS. Offline-first inventory &amp; POS for electronics retail.
          </p>
        </div>
      </footer>
    </div>
  );
}

/** The heading block every dedicated public page opens with. */
export function PublicIntro({
  eyebrow,
  title,
  blurb,
  center = false,
}: {
  eyebrow: string;
  title: ReactNode;
  blurb: string;
  center?: boolean;
}) {
  return (
    <div className={center ? 'text-center' : 'max-w-2xl'}>
      <span className="text-[11px] font-semibold uppercase tracking-wider text-emerald-600 dark:text-emerald-300">
        {eyebrow}
      </span>
      <h1 className="mt-2 text-3xl font-extrabold tracking-tight text-slate-100 sm:text-4xl">{title}</h1>
      <p className={`mt-3 text-sm leading-relaxed text-slate-300 sm:text-base ${center ? 'mx-auto max-w-xl' : 'max-w-xl'}`}>
        {blurb}
      </p>
    </div>
  );
}

/** The closing conversion block, repeated on each public page rather than buried under one footer. */
export function PublicCta() {
  return (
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
  );
}
