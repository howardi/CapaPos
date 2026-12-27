import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import * as XLSX from 'xlsx';
import {
  AlertTriangle,
  Banknote,
  CheckCircle2,
  Clock,
  Download,
  Percent,
  Settings2,
  Wallet,
} from 'lucide-react';
import { closeCashDrawerShift, db, logAudit, openCashDrawerShift } from '../db/dexie';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { EmptyState } from '../components/EmptyState';
import { Modal } from '../components/Modal';
import { ResponsiveTable, type Column } from '../components/ResponsiveTable';
import { formatCurrency } from '../utils/currency';
import { formatDateTime, localDateKey } from '../lib/utils';
import type { CashDrawerShift } from '../lib/types';

interface CashEvent {
  at: string;
  staff_id: string;
  amount: number;
  label: string;
}

function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

/** Calendar month (YYYY-MM) in the till's own timezone; stored timestamps are UTC. */
function monthOf(iso?: string | null): string {
  return iso ? localDateKey(new Date(iso)).slice(0, 7) : '';
}

function lookbackIso(days = 60): string {
  const date = new Date();
  date.setDate(date.getDate() - days);
  return date.toISOString();
}

/** Every cash movement that lands in (or leaves) a staff member's drawer. */
function useCashEvents(): CashEvent[] {
  const lookback = useMemo(() => lookbackIso(), []);
  return useLiveQuery(async () => {
    const [sales, tickets, creditPayments, expenses] = await Promise.all([
      db.sales.toArray(),
      db.repair_tickets.toArray(),
      db.credit_payments.toArray(),
      db.expenses.toArray(),
    ]);
    const events: CashEvent[] = [];
    for (const sale of sales) {
      const cashIn = sale.payments
        .filter((payment) => payment.method === 'Cash')
        .reduce((sum, payment) => sum + payment.amount, 0);
      if (cashIn > 0 && sale.created_at >= lookback) {
        events.push({ at: sale.created_at, staff_id: sale.sold_by, amount: cashIn, label: `Sale ${sale.receipt_no}` });
      }
      const refund = (sale.returned_items ?? []).reduce((sum, item) => sum + item.refund_amount, 0);
      const returnedAt = sale.returned_at ?? '';
      if (refund > 0 && cashIn > 0 && returnedAt >= lookback) {
        events.push({
          at: returnedAt,
          staff_id: sale.returned_by ?? sale.sold_by,
          amount: -refund,
          label: `Refund ${sale.receipt_no}`,
        });
      }
    }
    for (const ticket of tickets) {
      for (const payment of ticket.payments ?? []) {
        if (payment.method !== 'Cash' || payment.created_at < lookback) continue;
        events.push({
          at: payment.created_at,
          staff_id: payment.recorded_by,
          amount: payment.amount,
          label: `Repair ${ticket.ticket_number}`,
        });
      }
    }
    for (const payment of creditPayments) {
      if (payment.method !== 'Cash' || payment.created_at < lookback) continue;
      events.push({
        at: payment.created_at,
        staff_id: payment.received_by,
        amount: payment.amount,
        label: 'Credit repayment',
      });
    }
    for (const expense of expenses) {
      if (expense.deleted || !expense.created_by || expense.created_at < lookback) continue;
      events.push({
        at: expense.created_at,
        staff_id: expense.created_by,
        amount: -expense.amount,
        label: `Expense · ${expense.category}`,
      });
    }
    return events.sort((a, b) => (a.at < b.at ? 1 : -1));
  }, [lookback], [] as CashEvent[]);
}

function expectedForShift(shift: CashDrawerShift, events: CashEvent[]): number {
  const net = events
    .filter(
      (event) =>
        event.staff_id === shift.staff_id &&
        event.at >= shift.opened_at &&
        (!shift.closed_at || event.at <= shift.closed_at),
    )
    .reduce((sum, event) => sum + event.amount, 0);
  return round2(shift.opening_float + net);
}

export function ShiftsPage() {
  const { user } = useAuth();
  const canSeeCommissions = user!.role !== 'cashier';
  const [tab, setTab] = useState<'drawers' | 'commissions'>('drawers');
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-1 rounded-lg bg-navy-800 p-1 sm:w-[34rem]">
        <button
          onClick={() => setTab('drawers')}
          className={`flex flex-1 items-center justify-center gap-2 rounded-md px-3 py-2 text-sm font-medium transition-colors ${
            tab === 'drawers' ? 'bg-navy-700 text-emerald-300' : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <Wallet className="h-4 w-4" /> Cash Drawers
        </button>
        {canSeeCommissions && (
          <button
            onClick={() => setTab('commissions')}
            className={`flex flex-1 items-center justify-center gap-2 rounded-md px-3 py-2 text-sm font-medium transition-colors ${
              tab === 'commissions' ? 'bg-navy-700 text-emerald-300' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Percent className="h-4 w-4" /> Commissions
          </button>
        )}
      </div>
      {tab === 'commissions' && canSeeCommissions ? <CommissionReport /> : <DrawerPanel />}
    </div>
  );
}

function DrawerPanel() {
  const { user, settings } = useAuth();
  const { toast } = useToast();
  const isManager = user!.role !== 'cashier';
  const month = localDateKey().slice(0, 7);
  const events = useCashEvents();
  const [floatInput, setFloatInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [closing, setClosing] = useState<CashDrawerShift | null>(null);
  const [statusFilter, setStatusFilter] = useState<'all' | 'open' | 'closed'>('all');

  const shifts = useLiveQuery(async () => {
    const all = await db.cash_drawer_shifts.orderBy('opened_at').reverse().toArray();
    return isManager ? all : all.filter((shift) => shift.staff_id === user!.id);
  }, [isManager, user!.id], []);

  const myOpen = useMemo(
    () => (shifts ?? []).find((shift) => shift.staff_id === user!.id && shift.status === 'open'),
    [shifts, user!.id],
  );

  const openShifts = useMemo(() => (shifts ?? []).filter((shift) => shift.status === 'open'), [shifts]);
  const closedThisMonth = useMemo(
    () => (shifts ?? []).filter((shift) => shift.status === 'closed' && monthOf(shift.closed_at) === month),
    [shifts, month],
  );
  const monthVariance = closedThisMonth.reduce((sum, shift) => sum + shift.variance, 0);
  const cashAtStake = openShifts.reduce((sum, shift) => sum + expectedForShift(shift, events), 0);

  const myEvents = useMemo(
    () =>
      myOpen
        ? events.filter(
            (event) => event.staff_id === myOpen.staff_id && event.at >= myOpen.opened_at && !myOpen.closed_at,
          )
        : [],
    [events, myOpen],
  );
  const myCashIn = myEvents.filter((e) => e.amount > 0).reduce((sum, e) => sum + e.amount, 0);
  const myCashOut = myEvents.filter((e) => e.amount < 0).reduce((sum, e) => sum + Math.abs(e.amount), 0);

  const filtered = useMemo(() => {
    const list = shifts ?? [];
    return statusFilter === 'all' ? list : list.filter((shift) => shift.status === statusFilter);
  }, [shifts, statusFilter]);

  async function openDrawer() {
    const openingFloat = Number(floatInput || 0);
    if (!Number.isFinite(openingFloat) || openingFloat < 0) {
      toast('error', 'Opening float must be zero or a positive amount');
      return;
    }
    setBusy(true);
    try {
      const shift = await openCashDrawerShift({
        branchId: settings.branch_id,
        staffId: user!.id,
        staffName: user!.display_name,
        openingFloat,
      });
      await logAudit({
        action: 'shift_opened',
        entity_type: 'cash_drawer_shift',
        entity_id: shift.id,
        after: { opening_float: openingFloat, staff: user!.display_name },
        actorId: user!.id,
        actorName: user!.display_name,
      });
      toast('success', `Drawer opened with ${formatCurrency(openingFloat, settings)} float`);
      setFloatInput('');
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not open the drawer');
    } finally {
      setBusy(false);
    }
  }

  async function closeShift(shift: CashDrawerShift, expectedCash: number, countedCash: number, notes: string) {
    setBusy(true);
    try {
      const closed = await closeCashDrawerShift(shift.id, { expectedCash, countedCash, notes });
      await logAudit({
        action: 'shift_closed',
        entity_type: 'cash_drawer_shift',
        entity_id: closed.id,
        before: { expected_cash: expectedCash },
        after: { counted_cash: countedCash, variance: closed.variance, notes },
        reason: closed.variance === 0 ? undefined : `Over/short ${formatCurrency(closed.variance, settings)}`,
        actorId: user!.id,
        actorName: user!.display_name,
      });
      toast(
        closed.variance === 0 ? 'success' : 'info',
        closed.variance === 0
          ? 'Drawer balanced and closed'
          : `Drawer closed ${closed.variance > 0 ? 'over' : 'short'} by ${formatCurrency(Math.abs(closed.variance), settings)}`,
      );
      setClosing(null);
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not close the drawer');
    } finally {
      setBusy(false);
    }
  }

  const staffName = (shift: CashDrawerShift) =>
    shift.staff_id === user!.id ? `${shift.staff_name} (you)` : shift.staff_name;

  const columns: Column<CashDrawerShift>[] = [
    {
      key: 'staff',
      header: 'Staff',
      render: (shift) => <span className="text-xs font-medium text-slate-200">{staffName(shift)}</span>,
    },
    {
      key: 'opened',
      header: 'Opened',
      nowrap: true,
      render: (shift) => <span className="text-xs text-slate-400">{formatDateTime(shift.opened_at)}</span>,
    },
    {
      key: 'closed',
      header: 'Closed',
      nowrap: true,
      render: (shift) => (
        <span className="text-xs text-slate-400">{shift.closed_at ? formatDateTime(shift.closed_at) : '—'}</span>
      ),
    },
    {
      key: 'float',
      header: 'Float',
      align: 'right' as const,
      nowrap: true,
      render: (shift) => <span className="text-xs text-slate-300">{formatCurrency(shift.opening_float, settings)}</span>,
    },
    {
      key: 'expected',
      header: 'Expected',
      align: 'right' as const,
      nowrap: true,
      render: (shift) => (
        <span className="text-xs text-slate-300">
          {formatCurrency(shift.status === 'closed' ? shift.expected_cash : expectedForShift(shift, events), settings)}
        </span>
      ),
    },
    {
      key: 'counted',
      header: 'Counted',
      align: 'right' as const,
      nowrap: true,
      render: (shift) => (
        <span className="text-xs text-slate-300">
          {shift.status === 'closed' ? formatCurrency(shift.counted_cash, settings) : '—'}
        </span>
      ),
    },
    {
      key: 'variance',
      header: 'Variance',
      align: 'right' as const,
      nowrap: true,
      render: (shift) => {
        if (shift.status === 'open') return <span className="text-xs text-slate-500">—</span>;
        const tone =
          shift.variance === 0 ? 'text-slate-400' : shift.variance > 0 ? 'text-sky-300' : 'text-red-300';
        return (
          <span className={`text-xs font-semibold ${tone}`}>
            {shift.variance > 0 ? '+' : ''}
            {formatCurrency(shift.variance, settings)}
          </span>
        );
      },
    },
    {
      key: 'status',
      header: 'Status',
      nowrap: true,
      render: (shift) => (
        <span className={`badge ${shift.status === 'open' ? 'bg-emerald-500/15 text-emerald-300' : 'bg-navy-700 text-slate-400'}`}>
          {shift.status === 'open' ? 'Open' : 'Closed'}
        </span>
      ),
    },
    {
      key: 'action',
      header: '',
      align: 'right' as const,
      nowrap: true,
      render: (shift) =>
        shift.status === 'open' ? (
          <button className="btn-secondary !px-2.5 !py-1 text-xs" onClick={() => setClosing(shift)}>
            Close
          </button>
        ) : shift.notes ? (
          <span className="text-[10px] text-slate-500">{shift.notes.slice(0, 24)}</span>
        ) : null,
    },
  ];

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="card p-4">
          <div className="text-[11px] font-medium uppercase tracking-wide text-slate-500">Open Drawers</div>
          <div className="mt-1 text-lg font-bold text-slate-100">{openShifts.length}</div>
        </div>
        <div className="card p-4">
          <div className="text-[11px] font-medium uppercase tracking-wide text-slate-500">Cash In Drawers</div>
          <div className="mt-1 text-lg font-bold text-slate-100">{formatCurrency(cashAtStake, settings)}</div>
        </div>
        <div className="card p-4">
          <div className="text-[11px] font-medium uppercase tracking-wide text-slate-500">Shifts Closed (Month)</div>
          <div className="mt-1 text-lg font-bold text-slate-100">{closedThisMonth.length}</div>
        </div>
        <div className="card p-4">
          <div className="text-[11px] font-medium uppercase tracking-wide text-slate-500">Net Variance (Month)</div>
          <div
            className={`mt-1 text-lg font-bold ${
              monthVariance === 0 ? 'text-slate-100' : monthVariance > 0 ? 'text-sky-300' : 'text-red-300'
            }`}
          >
            {monthVariance > 0 ? '+' : ''}
            {formatCurrency(monthVariance, settings)}
          </div>
        </div>
      </div>

      {myOpen ? (
        <div className="card p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-200">My Drawer</h2>
              <p className="mt-0.5 text-xs text-slate-500">Open since {formatDateTime(myOpen.opened_at)}</p>
            </div>
            <button className="btn-primary !py-1.5 text-xs" onClick={() => setClosing(myOpen)}>
              <CheckCircle2 className="h-4 w-4" /> Close &amp; Reconcile
            </button>
          </div>
          <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-lg bg-navy-800/60 p-3">
              <div className="text-[10px] uppercase tracking-wide text-slate-500">Opening Float</div>
              <div className="mt-1 text-sm font-semibold text-slate-100">
                {formatCurrency(myOpen.opening_float, settings)}
              </div>
            </div>
            <div className="rounded-lg bg-navy-800/60 p-3">
              <div className="text-[10px] uppercase tracking-wide text-slate-500">Cash Received</div>
              <div className="mt-1 text-sm font-semibold text-emerald-300">
                {formatCurrency(myCashIn, settings)}
              </div>
            </div>
            <div className="rounded-lg bg-navy-800/60 p-3">
              <div className="text-[10px] uppercase tracking-wide text-slate-500">Cash Paid Out</div>
              <div className="mt-1 text-sm font-semibold text-red-300">{formatCurrency(myCashOut, settings)}</div>
            </div>
            <div className="rounded-lg border border-emerald-500/30 bg-emerald-950/30 p-3">
              <div className="text-[10px] uppercase tracking-wide text-emerald-400/80">Expected In Drawer</div>
              <div className="mt-1 text-sm font-bold text-emerald-200">
                {formatCurrency(expectedForShift(myOpen, events), settings)}
              </div>
            </div>
          </div>
          <div className="mt-4">
            <div className="label">Cash activity this shift</div>
            {myEvents.length === 0 ? (
              <p className="text-xs text-slate-500">No cash movements recorded against your drawer yet.</p>
            ) : (
              <ul className="divide-y divide-navy-700/70 rounded-lg border border-navy-700">
                {myEvents.slice(0, 6).map((event, index) => (
                  <li key={`${event.at}-${index}`} className="flex items-center justify-between gap-3 px-3 py-2">
                    <div className="min-w-0">
                      <div className="truncate text-xs text-slate-200">{event.label}</div>
                      <div className="text-[10px] text-slate-500">{formatDateTime(event.at)}</div>
                    </div>
                    <span className={`shrink-0 text-xs font-semibold ${event.amount >= 0 ? 'text-emerald-300' : 'text-red-300'}`}>
                      {event.amount >= 0 ? '+' : ''}
                      {formatCurrency(event.amount, settings)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {myEvents.length > 6 && (
              <p className="mt-1 text-[10px] text-slate-500">+ {myEvents.length - 6} more movements</p>
            )}
          </div>
        </div>
      ) : (
        <div className="card flex flex-col gap-3 p-5 sm:flex-row sm:items-end">
          <div className="sm:w-56">
            <label className="label">Opening float in drawer</label>
            <input
              className="input"
              inputMode="decimal"
              placeholder="0"
              value={floatInput}
              onChange={(event) => setFloatInput(event.target.value)}
            />
          </div>
          <button className="btn-primary" onClick={() => void openDrawer()} disabled={busy}>
            <Banknote className="h-4 w-4" /> Open Drawer
          </button>
          <p className="text-xs text-slate-500 sm:max-w-xs">
            Count the notes and coins you start with so the drawer can be balanced at close.
          </p>
        </div>
      )}

      <div className="card p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-sm font-semibold text-slate-200">
            {isManager ? 'All Shifts' : 'My Shift History'}
          </h2>
          <div className="flex gap-1 rounded-lg bg-navy-800 p-1">
            {(['all', 'open', 'closed'] as const).map((value) => (
              <button
                key={value}
                onClick={() => setStatusFilter(value)}
                className={`rounded-md px-3 py-1 text-xs font-medium capitalize transition-colors ${
                  statusFilter === value ? 'bg-navy-700 text-emerald-300' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {value}
              </button>
            ))}
          </div>
        </div>
        {filtered.length === 0 ? (
          <EmptyState
            icon={Clock}
            title="No shifts yet"
            description="Open your drawer at the start of the day so cash takings, refunds and payouts stay traceable to one person."
          />
        ) : (
          <ResponsiveTable
            data={filtered}
            columns={columns}
            rowKey={(shift) => shift.id}
            minWidth="860px"
            mobileCard={(shift) => (
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-200">{staffName(shift)}</span>
                  <span
                    className={`badge ${shift.status === 'open' ? 'bg-emerald-500/15 text-emerald-300' : 'bg-navy-700 text-slate-400'}`}
                  >
                    {shift.status === 'open' ? 'Open' : 'Closed'}
                  </span>
                </div>
                <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-slate-500">
                  <span>Opened {formatDateTime(shift.opened_at)}</span>
                  {shift.closed_at && <span>Closed {formatDateTime(shift.closed_at)}</span>}
                </div>
                <div className="grid grid-cols-3 gap-2 text-[11px]">
                  <div>
                    <div className="text-slate-500">Float</div>
                    <div className="text-slate-200">{formatCurrency(shift.opening_float, settings)}</div>
                  </div>
                  <div>
                    <div className="text-slate-500">Expected</div>
                    <div className="text-slate-200">
                      {formatCurrency(
                        shift.status === 'closed' ? shift.expected_cash : expectedForShift(shift, events),
                        settings,
                      )}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500">Variance</div>
                    <div
                      className={
                        shift.status === 'open'
                          ? 'text-slate-400'
                          : shift.variance === 0
                            ? 'text-slate-200'
                            : shift.variance > 0
                              ? 'text-sky-300'
                              : 'text-red-300'
                      }
                    >
                      {shift.status === 'open'
                        ? '—'
                        : `${shift.variance > 0 ? '+' : ''}${formatCurrency(shift.variance, settings)}`}
                    </div>
                  </div>
                </div>
                {shift.status === 'open' && (
                  <button className="btn-secondary !px-3 !py-1.5 text-xs" onClick={() => setClosing(shift)}>
                    Close &amp; Reconcile
                  </button>
                )}
              </div>
            )}
          />
        )}
      </div>

      <CloseShiftModal
        key={closing?.id ?? 'none'}
        shift={closing}
        systemExpected={closing ? expectedForShift(closing, events) : 0}
        busy={busy}
        onClose={() => setClosing(null)}
        onSubmit={(expected, counted, notes) => void (closing && closeShift(closing, expected, counted, notes))}
      />
    </div>
  );
}

function CloseShiftModal({
  shift,
  systemExpected,
  busy,
  onClose,
  onSubmit,
}: {
  shift: CashDrawerShift | null;
  systemExpected: number;
  busy: boolean;
  onClose: () => void;
  onSubmit: (expected: number, counted: number, notes: string) => void;
}) {
  const { settings } = useAuth();
  const [expected, setExpected] = useState(() => String(systemExpected));
  const [counted, setCounted] = useState('');
  const [notes, setNotes] = useState('');

  const expectedNum = Number(expected || 0);
  const countedNum = Number(counted || 0);
  const variance = round2(countedNum - expectedNum);
  const needsNote = variance !== 0;

  function submit() {
    if (!Number.isFinite(expectedNum) || expectedNum < 0) return;
    if (counted === '' || !Number.isFinite(countedNum) || countedNum < 0) return;
    if (needsNote && notes.trim() === '') return;
    onSubmit(expectedNum, countedNum, notes.trim());
  }

  return (
    <Modal
      open={shift !== null}
      onClose={onClose}
      title="Reconcile & close drawer"
      footer={
        <div className="flex justify-end gap-2">
          <button className="btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn-primary" onClick={submit} disabled={busy}>
            Close Drawer
          </button>
        </div>
      }
    >
      {!shift ? null : (
        <div className="space-y-4">
          <div className="rounded-lg bg-navy-800/60 p-3 text-xs text-slate-400">
            <span className="font-semibold text-slate-200">{shift.staff_name}</span> · opened{' '}
            {formatDateTime(shift.opened_at)} · float {formatCurrency(shift.opening_float, settings)}
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="label">Expected cash</label>
              <input
                className="input"
                inputMode="decimal"
                value={expected}
                onChange={(event) => setExpected(event.target.value)}
              />
              <p className="mt-1 text-[10px] text-slate-500">
                System estimate from cash sales, repairs, repayments and payouts:{' '}
                {formatCurrency(systemExpected, settings)}
              </p>
            </div>
            <div>
              <label className="label">Counted cash</label>
              <input
                className="input"
                inputMode="decimal"
                placeholder="0"
                value={counted}
                onChange={(event) => setCounted(event.target.value)}
              />
            </div>
          </div>
          <div
            className={`rounded-lg p-3 text-sm font-semibold ${
              variance === 0
                ? 'bg-navy-800/60 text-slate-300'
                : variance > 0
                  ? 'bg-sky-950/40 text-sky-200'
                  : 'bg-red-950/40 text-red-200'
            }`}
          >
            {variance === 0
              ? 'Balanced — counted cash matches expected.'
              : `${variance > 0 ? 'Over' : 'Short'} by ${formatCurrency(Math.abs(variance), settings)}`}
          </div>
          {needsNote && (
            <div className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-950/30 p-3">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
              <div className="min-w-0 flex-1">
                <label className="label">Reason for the difference *</label>
                <input
                  className="input"
                  placeholder="e.g. float handed to manager, change given to regulars"
                  value={notes}
                  onChange={(event) => setNotes(event.target.value)}
                />
                <p className="mt-1 text-[10px] text-slate-400">Recorded in the audit trail with the variance.</p>
              </div>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}

interface CommissionRow {
  staffId: string;
  staffName: string;
  role: string;
  hasRule: boolean;
  saleRate: number;
  repairRate: number;
  salesBase: number;
  repairBase: number;
  salesCommission: number;
  repairCommission: number;
  total: number;
}

function CommissionReport() {
  const { user, settings } = useAuth();
  const { toast } = useToast();
  const today = localDateKey();
  const [month, setMonth] = useState(today.slice(0, 7));

  const rules = settings.commission_rules ?? [];
  const activeRules = useMemo(() => rules.filter((rule) => rule.active), [rules]);

  const staff = useLiveQuery(() => db.users_offline.orderBy('display_name').toArray(), [], []);

  const sales = useLiveQuery(async () => {
    const all = await db.sales.toArray();
    return all.filter((sale) => sale.status === 'completed' && monthOf(sale.created_at) === month);
  }, [month], []);

  const tickets = useLiveQuery(async () => {
    const all = await db.repair_tickets.toArray();
    return all.filter(
      (ticket) =>
        ticket.status !== 'cancelled' &&
        (ticket.payments ?? []).some((payment) => monthOf(payment.created_at) === month),
    );
  }, [month], []);

  const rows = useMemo<CommissionRow[]>(() => {
    const salesBase = new Map<string, number>();
    for (const sale of sales ?? []) {
      salesBase.set(sale.sold_by, (salesBase.get(sale.sold_by) ?? 0) + sale.total);
    }
    const repairBase = new Map<string, number>();
    for (const ticket of tickets ?? []) {
      // Credit the technician when one is assigned, otherwise the person who collected payment.
      const owner = ticket.assigned_technician || ticket.received_by;
      const collected = (ticket.payments ?? [])
        .filter((payment) => monthOf(payment.created_at) === month)
        .reduce((sum, payment) => sum + payment.amount, 0);
      if (collected > 0) repairBase.set(owner, (repairBase.get(owner) ?? 0) + collected);
    }

    const ids = new Set<string>([...salesBase.keys(), ...repairBase.keys(), ...activeRules.map((r) => r.staff_id)]);
    const nameById = new Map((staff ?? []).map((person) => [person.id, person]));
    const list: CommissionRow[] = [];
    for (const id of ids) {
      const person = nameById.get(id);
      const rule = activeRules.find((r) => r.staff_id === id);
      const salesForStaff = round2(salesBase.get(id) ?? 0);
      const repairsForStaff = round2(repairBase.get(id) ?? 0);
      const salesCommission = round2((salesForStaff * (rule?.sale_rate_pct ?? 0)) / 100);
      const repairCommission = round2((repairsForStaff * (rule?.repair_rate_pct ?? 0)) / 100);
      list.push({
        staffId: id,
        staffName: person?.display_name ?? rule?.staff_name ?? 'Former staff',
        role: person?.role ?? '—',
        hasRule: Boolean(rule),
        saleRate: rule?.sale_rate_pct ?? 0,
        repairRate: rule?.repair_rate_pct ?? 0,
        salesBase: salesForStaff,
        repairBase: repairsForStaff,
        salesCommission,
        repairCommission,
        total: round2(salesCommission + repairCommission),
      });
    }
    return list.sort((a, b) => b.total - a.total || b.salesBase - a.salesBase);
  }, [sales, tickets, activeRules, staff, month]);

  const totals = rows.reduce(
    (acc, row) => ({
      salesBase: acc.salesBase + row.salesBase,
      repairBase: acc.repairBase + row.repairBase,
      payout: acc.payout + row.total,
    }),
    { salesBase: 0, repairBase: 0, payout: 0 },
  );
  const missingRules = rows.filter((row) => !row.hasRule && (row.salesBase > 0 || row.repairBase > 0));

  function exportExcel() {
    const header = [
      'Staff',
      'Role',
      'Sales Value',
      'Sales %',
      'Sales Commission',
      'Repairs Collected',
      'Repairs %',
      'Repair Commission',
      'Total Commission',
    ];
    const body: (string | number)[][] = rows.map((row) => [
      row.staffName,
      row.role,
      row.salesBase,
      row.saleRate,
      row.salesCommission,
      row.repairBase,
      row.repairRate,
      row.repairCommission,
      row.total,
    ]);
    body.push([
      'TOTAL',
      '',
      round2(totals.salesBase),
      '',
      round2(rows.reduce((sum, row) => sum + row.salesCommission, 0)),
      round2(totals.repairBase),
      '',
      round2(rows.reduce((sum, row) => sum + row.repairCommission, 0)),
      round2(totals.payout),
    ]);
    const worksheet = XLSX.utils.aoa_to_sheet([header, ...body]);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, 'Commissions');
    XLSX.writeFile(workbook, `commissions-${month}.xlsx`);
    toast('success', 'Commission report exported to Excel');
  }

  const columns: Column<CommissionRow>[] = [
    {
      key: 'staff',
      header: 'Staff',
      render: (row) => (
        <div className="flex items-center gap-2">
          <span className="text-xs font-medium text-slate-200">{row.staffName}</span>
          {!row.hasRule && (row.salesBase > 0 || row.repairBase > 0) && (
            <span className="badge bg-amber-500/15 text-amber-300">No rule</span>
          )}
        </div>
      ),
    },
    {
      key: 'sales',
      header: 'Sales Value',
      align: 'right' as const,
      nowrap: true,
      render: (row) => <span className="text-xs text-slate-300">{formatCurrency(row.salesBase, settings)}</span>,
    },
    {
      key: 'saleRate',
      header: 'Rate',
      align: 'right' as const,
      nowrap: true,
      render: (row) => <span className="text-xs text-slate-500">{row.saleRate}%</span>,
    },
    {
      key: 'repairs',
      header: 'Repairs Collected',
      align: 'right' as const,
      nowrap: true,
      render: (row) => <span className="text-xs text-slate-300">{formatCurrency(row.repairBase, settings)}</span>,
    },
    {
      key: 'repairRate',
      header: 'Rate',
      align: 'right' as const,
      nowrap: true,
      render: (row) => <span className="text-xs text-slate-500">{row.repairRate}%</span>,
    },
    {
      key: 'total',
      header: 'Commission Due',
      align: 'right' as const,
      nowrap: true,
      render: (row) => (
        <span className="text-xs font-semibold text-emerald-300">{formatCurrency(row.total, settings)}</span>
      ),
    },
  ];

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="card p-4">
          <div className="text-[11px] font-medium uppercase tracking-wide text-slate-500">Commissionable Sales</div>
          <div className="mt-1 text-lg font-bold text-slate-100">{formatCurrency(totals.salesBase, settings)}</div>
        </div>
        <div className="card p-4">
          <div className="text-[11px] font-medium uppercase tracking-wide text-slate-500">Repairs Collected</div>
          <div className="mt-1 text-lg font-bold text-slate-100">{formatCurrency(totals.repairBase, settings)}</div>
        </div>
        <div className="card p-4">
          <div className="text-[11px] font-medium uppercase tracking-wide text-slate-500">Total Payout</div>
          <div className="mt-1 text-lg font-bold text-emerald-300">{formatCurrency(totals.payout, settings)}</div>
        </div>
        <div className="card p-4">
          <div className="text-[11px] font-medium uppercase tracking-wide text-slate-500">Active Rules</div>
          <div className="mt-1 text-lg font-bold text-slate-100">{activeRules.length}</div>
        </div>
      </div>

      <div className="card flex flex-wrap items-end justify-between gap-3 p-4">
        <div>
          <label className="label">Month</label>
          <input type="month" className="input w-40" value={month} onChange={(e) => setMonth(e.target.value)} />
        </div>
        <div className="flex items-center gap-2">
          {user!.role === 'owner_admin' && (
            <Link to="/settings" className="btn-ghost !py-1.5 text-xs">
              <Settings2 className="h-4 w-4" /> Commission rates
            </Link>
          )}
          <button className="btn-secondary !py-1.5 text-xs" onClick={exportExcel} disabled={rows.length === 0}>
            <Download className="h-4 w-4" /> Export Excel
          </button>
        </div>
      </div>

      {activeRules.length === 0 && rows.length === 0 ? (
        <EmptyState
          icon={Percent}
          title="No commission rules yet"
          description="Set a sales and repair commission percentage per staff member in Settings, then this report fills in automatically from real sales and repair collections."
          action={
            user!.role === 'owner_admin' ? (
              <Link to="/settings" className="btn-primary !py-1.5 text-xs">
                Configure commissions
              </Link>
            ) : undefined
          }
        />
      ) : (
        <div className="card p-5">
          <h2 className="mb-3 text-sm font-semibold text-slate-200">
            Commission Report — {month}
          </h2>
          <ResponsiveTable
            data={rows}
            columns={columns}
            rowKey={(row) => row.staffId}
            minWidth="760px"
            mobileCard={(row) => (
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-2">
                    <span className="text-xs font-semibold text-slate-200">{row.staffName}</span>
                    {!row.hasRule && (row.salesBase > 0 || row.repairBase > 0) && (
                      <span className="badge bg-amber-500/15 text-amber-300">No rule</span>
                    )}
                  </span>
                  <span className="text-sm font-bold text-emerald-300">{formatCurrency(row.total, settings)}</span>
                </div>
                <div className="grid grid-cols-2 gap-2 text-[11px]">
                  <div>
                    <div className="text-slate-500">
                      Sales @ {row.saleRate}%
                    </div>
                    <div className="text-slate-200">
                      {formatCurrency(row.salesBase, settings)} → {formatCurrency(row.salesCommission, settings)}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500">
                      Repairs @ {row.repairRate}%
                    </div>
                    <div className="text-slate-200">
                      {formatCurrency(row.repairBase, settings)} → {formatCurrency(row.repairCommission, settings)}
                    </div>
                  </div>
                </div>
              </div>
            )}
          />
          {missingRules.length > 0 && (
            <p className="mt-3 text-[11px] text-amber-300/90">
              {missingRules.map((row) => row.staffName).join(', ')} transacted this month without an active
              commission rule.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
