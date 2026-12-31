import { Link, useNavigate } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertTriangle,
  ArrowRight,
  Boxes,
  FileBarChart2,
  PackagePlus,
  RefreshCw,
  ShoppingBag,
  Smartphone,
  TrendingUp,
  Wallet,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { db } from '../db/dexie';
import { useLowStockAlerts } from '../lib/lowStock';
import { useAuth } from '../context/AuthContext';
import { useSyncCounts, useSyncState } from '../context/SyncContext';
import { syncEngine } from '../services/syncEngine';
import { ResponsiveTable, type Column } from '../components/ResponsiveTable';
import { collapseRepeatedBrand } from '../lib/deviceName';
import { formatDateTime, greetingName, localDateKey, startOfDayIso, titleCaseName } from '../lib/utils';
import { formatCurrency } from '../utils/currency';
import type { Sale } from '../lib/types';

const LONG_DATE = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });

function greeting(now: Date): string {
  if (now.getHours() < 12) return 'Good morning';
  if (now.getHours() < 17) return 'Good afternoon';
  return 'Good evening';
}

export function DashboardPage() {
  const { user, settings } = useAuth();
  const navigate = useNavigate();
  const syncState = useSyncState();
  const counts = useSyncCounts();
  const canViewCosts = user!.role !== 'cashier';

  const todaySales = useLiveQuery(async () => {
    const start = startOfDayIso();
    return db.sales.where('created_at').aboveOrEqual(start).filter((s) => s.status === 'completed').toArray();
  }, []);

  const todayRepairTickets = useLiveQuery(async () => {
    const start = startOfDayIso();
    return (await db.repair_tickets.toArray()).filter(
      (t) => t.status !== 'cancelled' && t.created_at >= start,
    );
  }, []);

  const todayExpenses = useLiveQuery(async () => {
    const today = localDateKey();
    return db.expenses.where('date').equals(today).filter((e) => !e.deleted).toArray();
  }, []);

  const devicesInStock = useLiveQuery(
    () => db.serialized_units.where('status').equals('in_stock').count(),
    [],
    0,
  );

  const alerts = useLowStockAlerts();

  const recentSales = useLiveQuery(
    () => db.sales.orderBy('created_at').reverse().limit(6).toArray(),
    [],
    [],
  );

  const totalToday = todaySales?.reduce((sum, s) => sum + s.total, 0) ?? 0;
  const profitToday =
    todaySales?.reduce(
      (sum, s) =>
        sum +
        s.items.reduce((acc, i) => acc + ((i.unit_price ?? 0) - (i.cost_price ?? 0)) * (i.qty ?? 0), 0) -
        (s.discount_amount ?? 0),
      0,
    ) ?? 0;
  const repairPartsCogsToday =
    todayRepairTickets?.reduce(
      (sum, t) => sum + (t.parts_used ?? []).reduce((acc, p) => acc + p.unit_cost * p.quantity, 0),
      0,
    ) ?? 0;
  const expensesToday = todayExpenses?.reduce((sum, e) => sum + e.amount, 0) ?? 0;
  const netProfitToday = profitToday - repairPartsCogsToday - expensesToday;

  const recentColumns: Column<Sale>[] = [
    { key: 'receipt', header: 'Receipt', nowrap: true, render: (sale) => <span className="font-mono text-xs">{sale.receipt_no}</span> },
    { key: 'time', header: 'Time', nowrap: true, render: (sale) => <span className="text-xs text-slate-400">{formatDateTime(sale.created_at)}</span> },
    { key: 'customer', header: 'Customer', render: (sale) => titleCaseName(sale.customer_name) || 'Walk-in' },
    { key: 'items', header: 'Items', align: 'right' as const, render: (sale) => sale.items.reduce((n, i) => n + i.qty, 0) },
    {
      key: 'total',
      header: 'Total',
      align: 'right' as const,
      nowrap: true,
      render: (sale) => <span className="font-semibold text-emerald-300">{formatCurrency(sale.total, settings)}</span>,
    },
  ];

  const stats: { label: string; value: string; icon: LucideIcon; tone: string; to?: string }[] = [
    { label: "Today's Sales", value: formatCurrency(totalToday, settings), icon: ShoppingBag, tone: 'text-emerald-300 bg-emerald-500/10' },
    ...(canViewCosts
      ? [
          { label: 'Gross Profit Today', value: formatCurrency(profitToday, settings), icon: TrendingUp, tone: 'text-emerald-300 bg-emerald-500/10' },
          { label: 'Net Profit Today', value: formatCurrency(netProfitToday, settings), icon: Wallet, tone: 'text-slate-200 bg-navy-700' },
        ]
      : []),
    { label: 'Devices In Stock', value: String(devicesInStock), icon: Smartphone, tone: 'text-sky-300 bg-sky-500/10' },
    {
      label: 'Low-Stock Items',
      value: String(alerts.length),
      icon: AlertTriangle,
      tone: alerts.length > 0 ? 'text-amber-300 bg-amber-500/10' : 'text-slate-400 bg-navy-700',
      to: '/inventory?tab=lowstock',
    },
  ];

  const now = new Date();
  const saleCount = todaySales?.length ?? 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-1">
        <div>
          <h1 className="text-xl font-semibold text-slate-100">
            {greeting(now)}, {greetingName(user, settings.store_name)}
          </h1>
          <p className="mt-0.5 text-sm text-slate-400">
            {saleCount === 0
              ? 'No sales recorded yet today.'
              : `${saleCount} sale${saleCount === 1 ? '' : 's'} completed so far today.`}
          </p>
        </div>
        <p className="text-sm text-slate-500">{LONG_DATE.format(now)}</p>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5">
        {stats.map((stat, index) => {
          const Icon = stat.icon;
          // An odd card count would otherwise strand the last one alone on its own row.
          const fillRow = index === stats.length - 1 && stats.length % 2 === 1;
          const content = (
            <>
              <div className={`shrink-0 rounded-lg p-2 ${stat.tone}`}>
                <Icon className="h-[18px] w-[18px]" />
              </div>
              <div className="min-w-0">
                <div className="truncate text-xs font-medium text-slate-400">{stat.label}</div>
                <div className="mt-0.5 truncate text-lg font-semibold text-slate-100">{stat.value}</div>
              </div>
            </>
          );
          const className = `card flex items-center gap-3 p-4${fillRow ? ' col-span-2 sm:col-span-1' : ''}`;
          return stat.to ? (
            <Link key={stat.label} to={stat.to} className={`${className} transition-colors hover:border-navy-500`}>
              {content}
            </Link>
          ) : (
            <div key={stat.label} className={className}>
              {content}
            </div>
          );
        })}
      </div>

      <div className="grid gap-6 xl:grid-cols-3">
        <div className="space-y-7 xl:col-span-2">
          <section>
            <div className="mb-3 flex items-center justify-between gap-3">
              <h2 className="text-sm font-semibold text-slate-200">Quick actions</h2>
              <Link
                to="/pos"
                className="inline-flex items-center gap-1 text-xs font-medium text-emerald-400 hover:text-emerald-300"
              >
                Open POS <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <Link to="/pos" className="btn-primary">
                New Sale
              </Link>
              <Link to="/inventory" className="btn-secondary">
                <PackagePlus className="h-4 w-4" /> Add Stock
              </Link>
              <Link to="/warranty" className="btn-secondary">
                <Boxes className="h-4 w-4" /> IMEI Lookup
              </Link>
              {user!.role !== 'cashier' && (
                <Link to="/zreport" className="btn-secondary">
                  <FileBarChart2 className="h-4 w-4" /> Z-Report
                </Link>
              )}
            </div>
          </section>

          <section>
            <div className="mb-3 flex items-center justify-between gap-3">
              <h2 className="text-sm font-semibold text-slate-200">Recent sales</h2>
              <Link to="/sales" className="text-xs font-medium text-emerald-400 hover:text-emerald-300">
                View all
              </Link>
            </div>
            {recentSales.length === 0 ? (
              <div className="card px-5 py-8 text-center">
                <p className="text-sm text-slate-300">No sales on this device yet.</p>
                <p className="mt-1 text-xs text-slate-500">Open the POS terminal to record your first sale.</p>
                <Link to="/pos" className="btn-secondary mt-4 flex w-fit mx-auto">
                  Open POS
                </Link>
              </div>
            ) : (
              <div className="card overflow-hidden">
                <ResponsiveTable
                  data={recentSales}
                  columns={recentColumns}
                  rowKey={(sale) => sale.id}
                  minWidth="620px"
                  frameClassName="max-h-[340px]"
                  onRowClick={(sale) => navigate(`/sales?receipt=${encodeURIComponent(sale.receipt_no)}`)}
                  mobileCard={(sale) => (
                    <div className="space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <span className="font-mono text-xs text-slate-300">{sale.receipt_no}</span>
                        <span className="text-sm font-semibold text-emerald-300">
                          {formatCurrency(sale.total, settings)}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500">
                        <span>{formatDateTime(sale.created_at)}</span>
                        <span>{titleCaseName(sale.customer_name) || 'Walk-in'}</span>
                        <span>
                          {sale.items.reduce((n, i) => n + i.qty, 0)} item
                          {sale.items.reduce((n, i) => n + i.qty, 0) === 1 ? '' : 's'}
                        </span>
                      </div>
                    </div>
                  )}
                />
              </div>
            )}
          </section>
        </div>

        <div className="space-y-6">
          <div className="card p-5">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-200">Cloud Backup</h2>
              <button
                className="btn-ghost"
                onClick={() => void syncEngine.syncNow()}
                disabled={!syncState.online}
                title={syncState.online ? 'Back up now' : 'You are offline'}
              >
                <RefreshCw className={`h-4 w-4 ${syncState.phase !== 'idle' ? 'animate-spin' : ''}`} />
              </button>
            </div>
            <div className="space-y-2 text-xs">
              <div className="flex justify-between">
                <span className="text-slate-500">Connection</span>
                <span className={syncState.online ? 'text-emerald-300' : 'text-amber-300'}>
                  {syncState.online ? 'Online' : 'Offline'}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Waiting to upload</span>
                <span className={counts.pending > 0 ? 'text-amber-300' : 'text-slate-300'}>{counts.pending}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Needs review</span>
                <span className={counts.conflicts > 0 ? 'text-red-300' : 'text-slate-300'}>{counts.conflicts}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Last backed up</span>
                <span className="text-slate-300">
                  {syncState.lastSyncAt ? formatDateTime(syncState.lastSyncAt) : 'Never'}
                </span>
              </div>
            </div>
            {counts.conflicts > 0 && (
              <Link to="/sync" className="btn-danger mt-3 w-full text-xs">
                Review {counts.conflicts} change{counts.conflicts > 1 ? 's' : ''}
              </Link>
            )}
          </div>

          <div className="card p-5">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-200">Low stock alerts</h2>
              <Link to="/inventory?tab=lowstock" className="text-xs text-emerald-400 hover:text-emerald-300">
                View all
              </Link>
            </div>
            {alerts.length === 0 ? (
              <p className="text-xs text-slate-500">All accessories and device models are sufficiently stocked.</p>
            ) : (
              <ul className="thin-scroll max-h-[280px] space-y-2 overflow-y-auto">
                {alerts.slice(0, 6).map((alert) => (
                  <li key={alert.key} className="flex items-center justify-between rounded-lg bg-navy-800/60 px-3 py-2">
                    <div className="min-w-0">
                      <div className="truncate text-xs font-medium text-slate-200">{collapseRepeatedBrand(alert.name)}</div>
                      <div className="text-[10px] text-slate-500">
                        {alert.kind === 'accessory' ? `SKU ${alert.detail}` : 'Serialized model'}
                      </div>
                    </div>
                    <span
                      className={`badge ${
                        alert.status === 'out' ? 'bg-red-500/15 text-red-300' : 'bg-amber-500/15 text-amber-300'
                      }`}
                    >
                      {alert.status === 'out' ? 'Out of stock' : `${alert.qty_on_hand} left`}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
