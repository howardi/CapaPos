import { Link } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertTriangle,
  ArrowRight,
  Boxes,
  FileBarChart2,
  PackagePlus,
  RefreshCw,
  Smartphone,
  TrendingUp,
} from 'lucide-react';
import { db } from '../db/dexie';
import { useLowStockAlerts } from '../lib/lowStock';
import { useAuth } from '../context/AuthContext';
import { useSyncCounts, useSyncState } from '../context/SyncContext';
import { syncEngine } from '../services/syncEngine';
import { ResponsiveTable, type Column } from '../components/ResponsiveTable';
import { formatDateTime, startOfDayIso } from '../lib/utils';
import { formatCurrency } from '../utils/currency';
import type { Sale } from '../lib/types';

export function DashboardPage() {
  const { user, settings } = useAuth();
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
    const today = new Date().toISOString().slice(0, 10);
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
  const trueNetProfitToday = profitToday - repairPartsCogsToday - expensesToday;

  const recentColumns: Column<Sale>[] = [
    { key: 'receipt', header: 'Receipt', nowrap: true, render: (sale) => <span className="font-mono text-xs">{sale.receipt_no}</span> },
    { key: 'time', header: 'Time', nowrap: true, render: (sale) => <span className="text-xs text-slate-400">{formatDateTime(sale.created_at)}</span> },
    { key: 'customer', header: 'Customer', render: (sale) => sale.customer_name ?? 'Walk-in' },
    { key: 'items', header: 'Items', align: 'right' as const, render: (sale) => sale.items.reduce((n, i) => n + i.qty, 0) },
    {
      key: 'total',
      header: 'Total',
      align: 'right' as const,
      nowrap: true,
      render: (sale) => <span className="font-semibold text-emerald-300">{formatCurrency(sale.total, settings)}</span>,
    },
  ];

  const stats: { label: string; value: string; icon: typeof TrendingUp; tone: string; to?: string }[] = [
    { label: "Today's Sales", value: formatCurrency(totalToday, settings), icon: TrendingUp, tone: 'text-emerald-300 bg-emerald-500/10' },
    ...(canViewCosts
      ? [
          { label: 'Gross Profit Today', value: formatCurrency(profitToday, settings), icon: TrendingUp, tone: 'text-emerald-300 bg-emerald-500/10' },
          { label: 'True Net Profit Today', value: formatCurrency(trueNetProfitToday, settings), icon: TrendingUp, tone: 'text-emerald-300 bg-emerald-500/10' },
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

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
        {stats.map((stat) => {
          const Icon = stat.icon;
          const content = (
            <>
              <div className={`rounded-lg p-2.5 ${stat.tone}`}>
                <Icon className="h-5 w-5" />
              </div>
              <div>
                <div className="text-[11px] font-medium uppercase tracking-wide text-slate-500">{stat.label}</div>
                <div className="text-lg font-bold text-slate-100">{stat.value}</div>
              </div>
            </>
          );
          return stat.to ? (
            <Link
              key={stat.label}
              to={stat.to}
              className="card flex items-center gap-4 p-4 transition-colors hover:border-navy-500"
            >
              {content}
            </Link>
          ) : (
            <div key={stat.label} className="card flex items-center gap-4 p-4">
              {content}
            </div>
          );
        })}
      </div>

      <div className="grid gap-6 xl:grid-cols-3">
        <div className="card p-5 xl:col-span-2">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-200">Quick Actions</h2>
          </div>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Link to="/pos" className="btn-primary">
              New Sale <ArrowRight className="h-4 w-4" />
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

          <h2 className="mb-3 mt-6 text-sm font-semibold text-slate-200">Recent Sales</h2>
          {recentSales.length === 0 ? (
            <p className="rounded-lg border border-dashed border-navy-600 px-4 py-8 text-center text-xs text-slate-500">
              No sales yet. Open the POS terminal to record your first sale.
            </p>
          ) : (
            <ResponsiveTable
              data={recentSales}
              columns={recentColumns}
              rowKey={(sale) => sale.id}
              minWidth="620px"
              mobileCard={(sale) => (
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <span className="font-mono text-xs text-slate-300">{sale.receipt_no}</span>
                    <span className="text-sm font-semibold text-emerald-300">{formatCurrency(sale.total, settings)}</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500">
                    <span>{formatDateTime(sale.created_at)}</span>
                    <span>{sale.customer_name ?? 'Walk-in'}</span>
                    <span>{sale.items.reduce((n, i) => n + i.qty, 0)} item{sale.items.reduce((n, i) => n + i.qty, 0) === 1 ? '' : 's'}</span>
                  </div>
                </div>
              )}
            />
          )}
        </div>

        <div className="space-y-6">
          <div className="card p-5">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-200">Sync Status</h2>
              <button
                className="btn-ghost"
                onClick={() => void syncEngine.syncNow()}
                disabled={!syncState.online}
                title={syncState.online ? 'Sync now' : 'You are offline'}
              >
                <RefreshCw className={`h-4 w-4 ${syncState.phase !== 'idle' ? 'animate-spin' : ''}`} />
              </button>
            </div>
            <div className="space-y-2 text-xs">
              <div className="flex justify-between">
                <span className="text-slate-500">Status</span>
                <span className={syncState.online ? 'text-emerald-300' : 'text-amber-300'}>
                  {syncState.online ? 'Online' : 'Offline'}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Pending events</span>
                <span className={counts.pending > 0 ? 'text-amber-300' : 'text-slate-300'}>{counts.pending}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Conflicts</span>
                <span className={counts.conflicts > 0 ? 'text-red-300' : 'text-slate-300'}>{counts.conflicts}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Last sync</span>
                <span className="text-slate-300">{syncState.lastSyncAt ? formatDateTime(syncState.lastSyncAt) : 'Never'}</span>
              </div>
            </div>
            {counts.conflicts > 0 && (
              <Link to="/sync" className="btn-danger mt-3 w-full text-xs">
                Resolve {counts.conflicts} conflict{counts.conflicts > 1 ? 's' : ''}
              </Link>
            )}
          </div>

          <div className="card p-5">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-200">Low Stock Alerts</h2>
              <Link to="/inventory?tab=lowstock" className="text-xs text-emerald-400 hover:text-emerald-300">
                View all
              </Link>
            </div>
            {alerts.length === 0 ? (
              <p className="text-xs text-slate-500">All accessories and device models are sufficiently stocked.</p>
            ) : (
              <ul className="space-y-2">
                {alerts.slice(0, 6).map((alert) => (
                  <li key={alert.key} className="flex items-center justify-between rounded-lg bg-navy-800/60 px-3 py-2">
                    <div className="min-w-0">
                      <div className="truncate text-xs font-medium text-slate-200">{alert.name}</div>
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
