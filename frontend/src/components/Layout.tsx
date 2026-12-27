import { useMemo, useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import {
  Boxes,
  Banknote,
  CalendarClock,
  CreditCard,
  Crown,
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
import { BrandLogo } from './BrandLogo';
import { SyncBadge } from './SyncBadge';
import { NotificationBell } from './NotificationBell';
import { BackButton } from './BackButton';
import { RenewalBanner } from './RenewalBanner';

interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  roles?: string[];
  superAdmin?: boolean;
  badge?: 'pending' | 'conflicts' | 'lowStock';
}

const NAV_ITEMS: NavItem[] = [
  { to: '/', label: 'Dashboard', icon: LayoutDashboard },
  { to: '/pos', label: 'POS Terminal', icon: ShoppingCart },
  { to: '/inventory', label: 'Inventory', icon: Boxes, badge: 'lowStock' },
  { to: '/warranty', label: 'Device Timeline', icon: ShieldCheck },
  { to: '/customers', label: 'Customers', icon: Users },
  { to: '/transfers', label: 'Stock Transfers', icon: Truck, roles: ['owner_admin', 'store_manager'] },
  { to: '/sales', label: 'Sales & Returns', icon: History },
  { to: '/credit', label: 'Credit & Installments', icon: CreditCard },
  { to: '/repairs', label: 'Repairs', icon: Wrench },
  { to: '/suppliers', label: 'Suppliers & POs', icon: Package, roles: ['owner_admin', 'store_manager'] },
  { to: '/expenses', label: 'Expenses', icon: Receipt, roles: ['owner_admin', 'store_manager'] },
  { to: '/shifts', label: 'Shifts & Commissions', icon: Banknote },
  { to: '/digest', label: 'Daily Digest', icon: CalendarClock, roles: ['owner_admin', 'store_manager'] },
  { to: '/zreport', label: 'Z-Report', icon: FileBarChart2, roles: ['owner_admin', 'store_manager'] },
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
  '/zreport': 'End-of-Day Z-Report',
  '/import-export': 'Import / Export Center',
  '/sync': 'Sync & Conflicts Center',
  '/audit': 'Audit Trail',
  '/settings': 'Settings',
  '/subscription': 'Subscription & Billing',
  '/super-admin': 'Super Admin Console',
};

export function Layout() {
  const { user, offline, lock, logout, settings } = useAuth();
  const location = useLocation();
  const counts = useSyncCounts();
  const syncState = useSyncState();
  const { resolved, toggle } = useTheme();
  const lowStockAlerts = useLowStockAlerts();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [confirmLogout, setConfirmLogout] = useState(false);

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
        {navItems.map((item) => {
          const Icon = item.icon;
          const count =
            item.badge === 'pending'
              ? counts.pending
              : item.badge === 'conflicts'
                ? counts.conflicts
                : item.badge === 'lowStock'
                  ? lowStockAlerts.length
                  : 0;
          return (
            <NavLink
              key={item.to}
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
          );
        })}
      </nav>
      <div className="border-t border-navy-700 px-3 py-3">
        <div className={`mb-2 flex items-center gap-2 px-1 ${collapsed ? 'justify-center' : ''}`}>
          <div className="relative flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-navy-700 text-xs font-bold text-emerald-300">
            {user?.display_name?.slice(0, 2).toUpperCase() ?? '??'}
            <span
              className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-navy-950 ${
                isOnline ? 'bg-emerald-500' : 'bg-red-400'
              }`}
              title={isOnline ? 'Online — syncing' : 'Offline — changes are queued locally'}
            />
          </div>
          {!collapsed && (
            <div className="min-w-0 flex-1">
              <div className="truncate text-xs font-semibold text-slate-200">{user?.display_name}</div>
              <div className="truncate text-[10px] text-slate-500">
                {user?.role.replace('_', ' ')}
                {isOnline ? '' : ' • offline'}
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
              if (counts.pending > 0) {
                setConfirmLogout(true);
              } else {
                logout();
              }
            }}
            title={collapsed ? 'Logout' : undefined}
          >
            <LogOut className="h-4 w-4" /> {!collapsed && 'Logout'}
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
            <h1 className="truncate text-base font-semibold text-slate-100">{title}</h1>
          </div>
          <div className="flex items-center gap-2 sm:gap-3">
            {syncState.lastError && navigator.onLine && (
              <span className="hidden max-w-[240px] truncate text-xs text-amber-400 md:inline">
                {syncState.lastError}
              </span>
            )}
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
          <RenewalBanner />
          <Outlet />
        </main>
      </div>

      {confirmLogout && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setConfirmLogout(false);
          }}
        >
          <div className="card w-full max-w-md p-6">
            <h2 className="text-base font-semibold text-slate-100">Unsaved changes pending sync</h2>
            <p className="mt-2 text-sm text-slate-400">
              You have <span className="font-semibold text-amber-300">{counts.pending}</span> local change
              {counts.pending === 1 ? '' : 's'} that {counts.pending === 1 ? 'has' : 'have'} not been synced to
              the server yet. Logging out will keep them queued on this device, but they will only upload the
              next time this device syncs.
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button className="btn-secondary" onClick={() => setConfirmLogout(false)}>
                Stay signed in
              </button>
              <button className="btn-danger" onClick={logout}>
                <LogOut className="h-4 w-4" /> Logout anyway
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
