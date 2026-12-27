import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { AlertTriangle, Bell, CalendarClock, PackageX, RefreshCw, Truck } from 'lucide-react';
import { db, creditAccountDisplayStatus } from '../db/dexie';
import { useAuth } from '../context/AuthContext';
import { useSyncCounts } from '../context/SyncContext';
import { useLowStockAlerts } from '../lib/lowStock';
import { startOfDayIso } from '../lib/utils';

interface BellItem {
  id: string;
  icon: typeof Bell;
  label: string;
  detail: string;
  tone: 'red' | 'amber' | 'sky' | 'purple';
  to: string;
}

export function NotificationBell() {
  const [open, setOpen] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  const { user, settings } = useAuth();
  const counts = useSyncCounts();
  const alerts = useLowStockAlerts();

  const creditAccounts = useLiveQuery(() => db.credit_accounts.toArray(), [], []);
  const transfers = useLiveQuery(() => db.transfers.toArray(), [], []);
  const openShifts = useLiveQuery(() => db.cash_drawer_shifts.where('status').equals('open').toArray(), [], []);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (panelRef.current && !panelRef.current.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const items: BellItem[] = [];

  if (user!.role !== 'cashier') {
    items.push({
      id: 'daily-digest',
      icon: CalendarClock,
      label: 'Daily digest ready to send',
      detail: 'Revenue, net profit and follow-ups in one WhatsApp message',
      tone: 'sky',
      to: '/digest',
    });
    const dayStart = startOfDayIso();
    for (const shift of (openShifts ?? []).filter((s) => s.opened_at < dayStart).slice(0, 4)) {
      items.push({
        id: `shift-${shift.id}`,
        icon: AlertTriangle,
        label: `Drawer still open: ${shift.staff_name}`,
        detail: `Opened ${shift.opened_at.slice(0, 10)} — reconcile before close of business`,
        tone: 'red',
        to: '/shifts',
      });
    }
  }

  for (const alert of alerts) {
    items.push({
      id: alert.key,
      icon: alert.status === 'out' ? PackageX : AlertTriangle,
      label: alert.status === 'out' ? `Out of stock: ${alert.name}` : `Low stock: ${alert.name}`,
      detail:
        alert.kind === 'accessory'
          ? `${alert.qty_on_hand} left (reorder at ${alert.threshold}) — order ${alert.suggested_qty}`
          : `${alert.detail} — below ${alert.threshold} unit minimum`,
      tone: alert.status === 'out' ? 'red' : 'amber',
      to: `/inventory?tab=lowstock&stock=${alert.status}&kind=${alert.kind}`,
    });
  }

  const overdue =
    creditAccounts?.filter((account) => creditAccountDisplayStatus(account) === 'overdue') ?? [];
  for (const account of overdue.slice(0, 8)) {
    items.push({
      id: `credit-${account.id}`,
      icon: CalendarClock,
      label: `Overdue installment: ${account.customer_name}`,
      detail: `Balance due ${account.due_date.slice(0, 10)}`,
      tone: 'red',
      to: '/credit?filter=overdue',
    });
  }

  const incoming =
    transfers?.filter((t) => t.status === 'in_transit' && t.to_branch_id === settings.branch_id) ?? [];
  for (const transfer of incoming.slice(0, 8)) {
    items.push({
      id: `transfer-${transfer.id}`,
      icon: Truck,
      label: `Incoming transfer ${transfer.reference}`.trim(),
      detail: 'In transit to this branch',
      tone: 'sky',
      to: '/transfers',
    });
  }

  if (counts.conflicts > 0) {
    items.push({
      id: 'sync-conflicts',
      icon: RefreshCw,
      label: `${counts.conflicts} sync conflict${counts.conflicts === 1 ? '' : 's'} need review`,
      detail: 'Open the Sync Center to resolve',
      tone: 'purple',
      to: '/sync',
    });
  }

  const total = items.length;
  const toneStyles: Record<BellItem['tone'], string> = {
    red: 'bg-red-500/15 text-red-300',
    amber: 'bg-amber-500/15 text-amber-300',
    sky: 'bg-sky-500/15 text-sky-300',
    purple: 'bg-purple-500/15 text-purple-300',
  };

  return (
    <div className="relative" ref={panelRef}>
      <button
        className="btn-ghost relative !px-2"
        onClick={() => setOpen((v) => !v)}
        aria-label={`Notifications (${total})`}
        title={`Notifications (${total})`}
      >
        <Bell className="h-5 w-5" />
        {total > 0 && (
          <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-red-500 px-1 text-[9px] font-bold text-white">
            {total > 9 ? '9+' : total}
          </span>
        )}
      </button>

      {open && (
        <div className="absolute right-0 top-full z-50 mt-2 max-h-[70vh] w-[min(24rem,calc(100vw-2rem))] overflow-y-auto rounded-xl border border-navy-600 bg-navy-850 p-2 shadow-xl sm:w-96">
          <div className="flex items-center justify-between px-3 pb-2 pt-1">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">Alerts</h3>
            <span className="text-[10px] text-slate-500">{total} active</span>
          </div>
          {total === 0 ? (
            <p className="px-3 py-6 text-center text-xs text-slate-500">
              All clear — no stock, sync, credit or transfer alerts.
            </p>
          ) : (
            <div className="space-y-1">
              {items.map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.id}
                    className="flex w-full items-start gap-2.5 rounded-lg px-3 py-2 text-left transition-colors hover:bg-navy-800"
                    onClick={() => {
                      setOpen(false);
                      navigate(item.to);
                    }}
                  >
                    <span className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full ${toneStyles[item.tone]}`}>
                      <Icon className="h-3.5 w-3.5" />
                    </span>
                    <span className="min-w-0">
                      <span className="block truncate text-xs font-medium text-slate-200">{item.label}</span>
                      <span className="block truncate text-[11px] text-slate-500">{item.detail}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
