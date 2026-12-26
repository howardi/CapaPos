import { useMemo } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  Boxes,
  FileBarChart2,
  FileSpreadsheet,
  History,
  LayoutDashboard,
  Lock,
  LogOut,
  RefreshCw,
  ScanBarcode,
  Settings,
  ShieldCheck,
  ShoppingCart,
  Truck,
  Users,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { db } from '../db/dexie';
import { useAuth } from '../context/AuthContext';
import { useSyncCounts, useSyncState } from '../context/SyncContext';
import { SyncBadge } from './SyncBadge';
import { StockAlertBell } from './StockAlertBell';

interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  roles?: string[];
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
  { to: '/zreport', label: 'Z-Report', icon: FileBarChart2, roles: ['owner_admin', 'store_manager'] },
  { to: '/import-export', label: 'Import / Export', icon: FileSpreadsheet, roles: ['owner_admin', 'store_manager'] },
  { to: '/sync', label: 'Sync Center', icon: RefreshCw, badge: 'conflicts' },
  { to: '/settings', label: 'Settings', icon: Settings, roles: ['owner_admin'] },
  { to: '/super-admin', label: 'Super Admin', icon: ShieldCheck, roles: ['super_admin'] },
];

const PAGE_TITLES: Record<string, string> = {
  '/': 'Dashboard',
  '/pos': 'POS Terminal',
  '/inventory': 'Inventory',
  '/warranty': 'Device Timeline & Warranty Lookup',
  '/customers': 'Customers',
  '/transfers': 'Stock Transfers',
  '/sales': 'Sales & Returns',
  '/zreport': 'End-of-Day Z-Report',
  '/import-export': 'Import / Export Center',
  '/sync': 'Sync & Conflicts Center',
  '/settings': 'Settings',
  '/super-admin': 'Platform Administration',
};

export function Layout() {
  const { user, offline, lock, logout, settings } = useAuth();
  const location = useLocation();
  const counts = useSyncCounts();
  const syncState = useSyncState();

  const lowStock = useLiveQuery(
    async () => {
      const products = await db.products.toArray();
      return products
        .filter((p) => p.quantity_on_hand <= p.reorder_level)
        .sort((a, b) => a.quantity_on_hand - b.quantity_on_hand);
    },
    [],
    [],
  );

  const navItems = useMemo(() => {
    if (user?.role === 'super_admin') {
      return NAV_ITEMS.filter((item) => item.roles?.includes('super_admin'));
    }
    return NAV_ITEMS.filter((item) => !item.roles || (user && item.roles.includes(user.role)));
  }, [user]);

  const title = PAGE_TITLES[location.pathname] ?? 'CapaPOS';

  return (
    <div className="flex min-h-screen">
      <aside className="fixed inset-y-0 left-0 z-40 flex w-56 flex-col border-r border-navy-700 bg-navy-950">
        <div className="flex items-center gap-2.5 border-b border-navy-700 px-4 py-4">
          <ScanBarcode className="h-7 w-7 text-emerald-400" />
          <div>
            <div className="text-sm font-bold tracking-wide text-slate-100">CapaPOS</div>
            <div className="text-[10px] text-slate-500">
              {user?.role === 'super_admin' ? 'Platform' : settings.store_name}
            </div>
          </div>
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
                    ? lowStock.length
                    : 0;
            return (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.to === '/'}
                className={({ isActive }) =>
                  `flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm transition-colors ${
                    isActive
                      ? 'bg-emerald-500/15 font-semibold text-emerald-300'
                      : 'text-slate-400 hover:bg-navy-800 hover:text-slate-200'
                  }`
                }
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span className="flex-1">{item.label}</span>
                {count > 0 && (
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
          <div className="mb-2 flex items-center gap-2 px-1">
            <div className="flex h-8 w-8 items-center justify-center rounded-full bg-navy-700 text-xs font-bold text-emerald-300">
              {user?.display_name?.slice(0, 2).toUpperCase() ?? '??'}
            </div>
            <div className="min-w-0 flex-1">
              <div className="truncate text-xs font-semibold text-slate-200">{user?.display_name}</div>
              <div className="truncate text-[10px] text-slate-500">
                {user?.role.replace('_', ' ')}
                {offline ? ' • offline' : ''}
              </div>
            </div>
          </div>
          <div className="flex gap-1">
            <button className="btn-ghost flex-1" onClick={lock}>
              <Lock className="h-4 w-4" /> Lock
            </button>
            <button className="btn-ghost flex-1" onClick={() => void logout()}>
              <LogOut className="h-4 w-4" /> Logout
            </button>
          </div>
        </div>
      </aside>

      <div className="ml-56 flex min-h-screen flex-1 flex-col">
        <header className="sticky top-0 z-30 flex items-center justify-between border-b border-navy-700 bg-navy-900/95 px-6 py-3 backdrop-blur">
          <h1 className="text-base font-semibold text-slate-100">{title}</h1>
          <div className="flex items-center gap-3">
            {syncState.lastError && navigator.onLine && (
              <span className="hidden text-xs text-amber-400 md:inline">{syncState.lastError}</span>
            )}
            {user?.role !== 'super_admin' && (
              <>
                <StockAlertBell products={lowStock} />
                <SyncBadge />
              </>
            )}
          </div>
        </header>
        <main className="flex-1 p-6">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
