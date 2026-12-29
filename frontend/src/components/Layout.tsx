import { Fragment, useMemo, useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import {
  AlertTriangle,
  Boxes,
  Banknote,
  Calculator,
  CalendarClock,
  CreditCard,
  Crown,
  Eraser,
  FileBarChart2,
  FileSpreadsheet,
  History,
  LayoutDashboard,
  Lock,
  LogOut,
  Menu,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  ScrollText,
  Receipt,
  Settings,
  ShieldCheck,
  ShoppingCart,
  Sun,
  TrendingUp,
  Truck,
  Users,
  Wrench,
  Package,
  X,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useSyncCounts, useSyncState } from '../context/SyncContext';
import { useTheme } from '../context/ThemeContext';
import { useLowStockAlerts } from '../lib/lowStock';
import { mayWipeDeviceCache, wipeLossWarning } from '../lib/signOutGuard';
import { BrandLogo } from './BrandLogo';
import { SyncBadge } from './SyncBadge';
import { NotificationBell } from './NotificationBell';
import { BackButton } from './BackButton';
import { UserAvatar } from './UserAvatar';
import { RenewalBanner } from './RenewalBanner';
import { UpdateBanner } from './UpdateBanner';

interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  roles?: string[];
  superAdmin?: boolean;
  badge?: 'pending' | 'conflicts' | 'lowStock';
  /** Muted group header printed above this item when it starts a new section. */
  section?: string;
}

const FINANCE_SECTION = 'Finance & Accounting';

const NAV_ITEMS: NavItem[] = [
  { to: '/', label: 'Dashboard', icon: LayoutDashboard },
  { to: '/pos', label: 'POS Terminal', icon: ShoppingCart },
  { to: '/inventory', label: 'Inventory', icon: Boxes, badge: 'lowStock' },
  { to: '/warranty', label: 'Device Timeline', icon: ShieldCheck },
  { to: '/customers', label: 'Customers', icon: Users },
  { to: '/transfers', label: 'Stock Transfers', icon: Truck, roles: ['owner_admin', 'store_manager'] },
  { to: '/sales', label: 'Sales & Returns', icon: History },
  { to: '/repairs', label: 'Repairs', icon: Wrench },
  { to: '/suppliers', label: 'Suppliers & POs', icon: Package, roles: ['owner_admin', 'store_manager'] },
  { to: '/credit', label: 'Credit & Installments', icon: CreditCard, section: FINANCE_SECTION },
  { to: '/expenses', label: 'Expenses', icon: Receipt, roles: ['owner_admin', 'store_manager'] },
  { to: '/shifts', label: 'Shifts & Commissions', icon: Banknote },
  { to: '/digest', label: 'Daily Digest', icon: CalendarClock, roles: ['owner_admin', 'store_manager'] },
  { to: '/reports/pnl', label: 'Profit & Loss', icon: TrendingUp, roles: ['owner_admin', 'store_manager'] },
  { to: '/zreport', label: 'Z-Report', icon: FileBarChart2, roles: ['owner_admin', 'store_manager'] },
  { to: '/accounting', label: 'Accounting', icon: Calculator, roles: ['owner_admin', 'store_manager'] },
  { to: '/import-export', label: 'Import / Export', icon: FileSpreadsheet, roles: ['owner_admin', 'store_manager'] },
  { to: '/sync', label: 'Sync Center', icon: RefreshCw, badge: 'conflicts' },
  { to: '/audit', label: 'Audit Trail', icon: ScrollText, roles: ['owner_admin'] },
  { to: '/settings', label: 'Settings', icon: Settings, roles: ['owner_admin'] },
  { to: '/super-admin', label: 'Super Admin', icon: Crown, superAdmin: true },
];

const PAGE_TITLES: Record<string, string> = {
  '/': 'Dashboard',
  '/pos': 'POS Terminal',
  '/inventory': 'Inventory',
  '/warranty': 'Device Timeline & Warranty Lookup',
  '/customers': 'Customers',
  '/transfers': 'Stock Transfers',
  '/sales': 'Sales & Returns',
  '/credit': 'Credit & Installments',
  '/repairs': 'Repairs & Job Tickets',
  '/suppliers': 'Suppliers & Purchase Orders',
  '/expenses': 'Expenses',
  '/shifts': 'Shifts & Commissions',
  '/digest': 'Daily Digest & Reminders',
  '/reports/pnl': 'Profit & Loss Statement',
  '/zreport': 'End-of-Day Z-Report',
  '/accounting': 'Accounting',
  '/import-export': 'Import / Export Center',
  '/sync': 'Sync & Conflicts Center',
  '/audit': 'Audit Trail',
  '/settings': 'Settings',
  '/subscription': 'Subscription & Billing',
  '/super-admin': 'Super Admin Console',
};

export function Layout() {
  const { user, offline, lock, signOut, settings } = useAuth();
  const location = useLocation();
  const counts = useSyncCounts();
  const syncState = useSyncState();
  const { resolved, toggle } = useTheme();
  const lowStockAlerts = useLowStockAlerts();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [signOutOpen, setSignOutOpen] = useState(false);
  const [wipeConfirmOpen, setWipeConfirmOpen] = useState(false);
  const canWipe = mayWipeDeviceCache(user?.role);
  const lossWarning = wipeLossWarning(counts.pending);

  const isOnline = syncState.online && !offline;

  const navItems = useMemo(
    () =>
      NAV_ITEMS.filter(
        (item) =>
          (!item.roles || (user && item.roles.includes(user.role))) &&
          (!item.superAdmin || Boolean(user?.is_super_admin)),
      ),
    [user],
  );

  const title = PAGE_TITLES[location.pathname] ?? 'UchPOS';

  const sidebarContent = (
    <>
      <div className={`flex items-center gap-2.5 border-b border-navy-700 py-4 ${collapsed ? 'justify-center px-2' : 'px-4'}`}>
        {collapsed ? (
          <BrandLogo variant="icon" size={28} />
        ) : (
          <>
            <div className="min-w-0">
              <BrandLogo variant="compact" />
              <div className="mt-1 truncate text-[10px] text-slate-500">{settings.store_name}</div>
            </div>
            <button
              className="btn-ghost ml-auto !px-2 lg:hidden"
              onClick={() => setSidebarOpen(false)}
              aria-label="Close menu"
            >
              <X className="h-4 w-4" />
            </button>
          </>
        )}
      </div>
      <nav className="flex-1 space-y-1 overflow-y-auto px-2 py-3">
        {navItems.map((item, index) => {
          const Icon = item.icon;
          const count =
            item.badge === 'pending'
              ? counts.pending
              : item.badge === 'conflicts'
                ? counts.conflicts
                : item.badge === 'lowStock'
                  ? lowStockAlerts.length
                  : 0;
          // Only sections the role can actually see get a header, and only once each.
          const header = item.section && item.section !== navItems[index - 1]?.section ? item.section : null;
          return (
            <Fragment key={item.to}>
              {header &&
                (collapsed ? (
                  <div className="mx-1 my-2 border-t border-navy-700" role="separator" />
                ) : (
                  <div className="px-3 pb-1 pt-4 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                    {header}
                  </div>
                ))}
              <NavLink
                to={item.to}
                end={item.to === '/'}
                onClick={() => setSidebarOpen(false)}
                title={collapsed ? item.label : undefined}
                className={({ isActive }) =>
                  `flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm transition-colors ${
                    collapsed ? 'justify-center px-2' : ''
                  } ${
                    isActive
                      ? 'bg-emerald-500/15 font-semibold text-emerald-300'
                      : 'text-slate-400 hover:bg-navy-800 hover:text-slate-200'
                  }`
                }
              >
                <Icon className="h-4 w-4 shrink-0" />
                {!collapsed && <span className="flex-1">{item.label}</span>}
                {!collapsed && count > 0 && (
                  <span
                    className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold ${
                      item.badge === 'conflicts' ? 'bg-red-500/20 text-red-300' : 'bg-amber-500/20 text-amber-300'
                    }`}
                  >
                    {count}
                  </span>
                )}
              </NavLink>
            </Fragment>
          );
        })}
      </nav>
      <div className="border-t border-navy-700 px-3 py-3">
        <div className={`mb-2 flex items-center gap-2 px-1 ${collapsed ? 'justify-center' : ''}`}>
          <UserAvatar
            name={user?.display_name}
            avatarUrl={user?.avatar_url}
            className="h-8 w-8 text-xs"
            badge={
              <span
                className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-navy-950 ${
                  isOnline ? 'bg-emerald-500' : 'bg-red-400'
                }`}
                title={isOnline ? 'Online — syncing' : 'Offline — changes are queued locally'}
              />
            }
          />
          {!collapsed && (
            <div className="min-w-0 flex-1">
              <div className="truncate text-xs font-semibold text-slate-200">{user?.display_name}</div>
              <div className="truncate text-[10px] text-slate-500">
                {user?.role.replace('_', ' ')}
                {offline ? ' • offline session' : isOnline ? '' : ' • network offline'}
              </div>
            </div>
          )}
        </div>
        <div className={`flex gap-1 ${collapsed ? 'flex-col' : ''}`}>
          <button className="btn-ghost flex-1" onClick={lock} title={collapsed ? 'Lock' : undefined}>
            <Lock className="h-4 w-4" /> {!collapsed && 'Lock'}
          </button>
          <button
            className="btn-ghost flex-1"
            onClick={() => {
              setWipeConfirmOpen(false);
              setSignOutOpen(true);
            }}
            title={collapsed ? 'Sign out' : undefined}
          >
            <LogOut className="h-4 w-4" /> {!collapsed && 'Sign out'}
          </button>
        </div>
      </div>
    </>
  );

  return (
    <div className="flex min-h-screen overflow-x-hidden">
      <aside
        className={`fixed inset-y-0 left-0 z-40 hidden flex-col border-r border-navy-700 bg-navy-950 lg:flex ${
          collapsed ? 'w-16' : 'w-56'
        }`}
      >
        {sidebarContent}
      </aside>

      <div
        className={`fixed inset-0 z-50 transition-opacity duration-200 lg:hidden ${
          sidebarOpen ? 'opacity-100' : 'pointer-events-none opacity-0'
        }`}
        aria-hidden={!sidebarOpen}
      >
        <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={() => setSidebarOpen(false)} />
        <aside
          className={`absolute inset-y-0 left-0 flex w-64 max-w-[85vw] flex-col border-r border-navy-700 bg-navy-950 shadow-2xl transition-transform duration-200 ease-out ${
            sidebarOpen ? 'translate-x-0' : '-translate-x-full'
          }`}
        >
          {sidebarContent}
        </aside>
      </div>

      <div className={`flex min-h-screen min-w-0 flex-1 flex-col ${collapsed ? 'lg:ml-16' : 'lg:ml-56'}`}>
        <header className="sticky top-0 z-30 flex items-center justify-between border-b border-navy-700 bg-navy-900/95 px-4 py-3 backdrop-blur lg:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <button
              className="btn-ghost !px-2 lg:hidden"
              onClick={() => setSidebarOpen(true)}
              aria-label="Open menu"
            >
              <Menu className="h-5 w-5" />
            </button>
            <button
              className="btn-ghost hidden !px-2 lg:inline-flex"
              onClick={() => setCollapsed((c) => !c)}
              aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            >
              {collapsed ? <PanelLeftOpen className="h-5 w-5" /> : <PanelLeftClose className="h-5 w-5" />}
            </button>
            {location.pathname !== '/' && <BackButton />}
            <h1 className="mr-2 min-w-0 flex-1 truncate text-base font-semibold text-slate-100">{title}</h1>
          </div>
          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
            {syncState.lastError && navigator.onLine && (
              <span className="hidden max-w-[240px] truncate text-xs text-amber-400 md:inline">
                {syncState.lastError}
              </span>
            )}
            {/* Never gated by breakpoint: on a till the drawer needs a tap first, so this is the face
                the operator actually sees. */}
            <UserAvatar name={user?.display_name} avatarUrl={user?.avatar_url} className="h-7 w-7 text-[10px]" />
            <button
              className="btn-ghost !px-2"
              onClick={toggle}
              aria-label={resolved === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              title={resolved === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            >
              {resolved === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
            <NotificationBell />
            <SyncBadge />
          </div>
        </header>
        <main className="min-w-0 flex-1 p-3 sm:p-4 lg:p-6">
          <UpdateBanner />
          <RenewalBanner />
          <Outlet />
        </main>
      </div>

      {signOutOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setSignOutOpen(false);
          }}
        >
          <div className="card w-full max-w-md p-6">
            <h2 className="text-base font-semibold text-slate-100">Sign out of this device?</h2>
            {counts.pending > 0 && (
              <p className="mt-3 rounded-lg border border-amber-500/30 bg-amber-950/50 px-3 py-2 text-xs text-amber-300">
                You have <span className="font-semibold">{counts.pending}</span> local change
                {counts.pending === 1 ? '' : 's'} not yet synced. Wiping the cache discards them permanently —
                sign out keeping the cache, or sync first.
              </p>
            )}
            <div className="mt-5">
              <button
                className="btn-primary w-full justify-between"
                onClick={() => {
                  setSignOutOpen(false);
                  void signOut();
                }}
              >
                <span className="flex items-center gap-2">
                  <LogOut className="h-4 w-4" />
                  Sign Out (Keep Offline Cache)
                </span>
                <span className="text-[11px] font-normal text-emerald-100/80">this till stays unlockable</span>
              </button>
            </div>
            <p className="mt-4 text-[11px] leading-relaxed text-slate-500">
              Keeping the cache leaves this device able to sign you in offline with your PIN or password, and
              any queued sales upload automatically next time it connects. Wiping erases every local record, the
              offline sign-in profiles and the sync queue — only do this on a device you are handing over.
            </p>
            <div className="mt-5 flex justify-end">
              <button className="btn-ghost" onClick={() => setSignOutOpen(false)}>
                Stay signed in
              </button>
            </div>
            {/* Deliberately out of the action stack, past a separator, and two taps deep: a thumb reaching
                for sign-out must not be able to erase a till, and a cashier never gets the choice at all. */}
            {canWipe && (
              <div className="mt-7 border-t border-navy-700 pt-3 text-center">
                <button
                  className="inline-flex min-h-11 items-center gap-1.5 rounded-lg px-4 py-3 text-xs font-medium text-red-400 transition-colors hover:bg-red-500/10 hover:text-red-300"
                  onClick={() => setWipeConfirmOpen(true)}
                >
                  <Eraser className="h-3.5 w-3.5" />
                  Wipe Device Cache &amp; Sign Out
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Lives and dies with the sign-out dialog: dismissing that one must not strand this question on screen. */}
      {signOutOpen && wipeConfirmOpen && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setWipeConfirmOpen(false);
          }}
        >
          <div className="card w-full max-w-sm p-6">
            <div className="flex items-start gap-3">
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-red-400" />
              <div className="min-w-0">
                <h2 className="text-base font-semibold text-slate-100">Erase this device completely?</h2>
                {lossWarning ? (
                  <p className="mt-2 text-xs font-semibold leading-relaxed text-red-400">
                    {lossWarning.lead}
                    <span className="font-bold">{counts.pending}</span>
                    {lossWarning.rest}
                  </p>
                ) : (
                  <p className="mt-2 text-xs leading-relaxed text-slate-400">
                    Everything on this device — records, offline sign-in profiles and the sync queue — goes with
                    it. There is no way back from this screen.
                  </p>
                )}
              </div>
            </div>
            <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <button className="btn-secondary" onClick={() => setWipeConfirmOpen(false)}>
                Cancel
              </button>
              <button
                className="btn-danger"
                onClick={() => {
                  setWipeConfirmOpen(false);
                  setSignOutOpen(false);
                  void signOut({ wipeDevice: true });
                }}
              >
                <Eraser className="h-4 w-4" />
                Yes, wipe local data
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
