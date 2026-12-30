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
  Printer,
  ReceiptText,
  Settings2,
  Wallet,
} from 'lucide-react';
import { closeCashDrawerShift, db, logAudit, openCashDrawerShift } from '../db/dexie';
import { round2 } from '../lib/money';
import {
  eventsForShift,
  expectedCashFor,
  moneyEventsOf,
  needsManagerApproval,
  shiftTally,
  TENDERS,
  zReportTally,
  type ShiftRows,
} from '../lib/shiftReport';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { EmptyState } from '../components/EmptyState';
import { Modal } from '../components/Modal';
import { ManagerOverrideModal } from '../components/ManagerOverrideModal';
import { overrideTrail } from '../lib/managerOverride';
import { ResponsiveTable, type Column } from '../components/ResponsiveTable';
import { StoreHeader } from '../components/StoreHeader';
import { formatCurrency } from '../utils/currency';
import { formatDateTime, localDateKey } from '../lib/utils';
import { DEFAULT_PRINT_SETTINGS, type CashDrawerShift, type ManagerApproval, type ShiftTally } from '../lib/types';

/** Calendar month (YYYY-MM) in the till's own timezone; stored timestamps are UTC. */
function monthOf(iso?: string | null): string {
  return iso ? localDateKey(new Date(iso)).slice(0, 7) : '';
}

/** The four tables a drawer has to answer for, live — the same rows `shiftReport` counts. */function useShiftRows(): ShiftRows {
  return useLiveQuery(
    async () => {
      const [sales, repairs, creditPayments, expenses] = await Promise.all([
        db.sales.toArray(),
        db.repair_tickets.toArray(),
        db.credit_payments.toArray(),
        db.expenses.toArray(),
      ]);
      return { sales, repairs, creditPayments, expenses };
    },
    [],
    { sales: [], repairs: [], creditPayments: [], expenses: [] },
  );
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

/**
 * What the cashier signs off when the drawer closes. The tally travels with it so the figures
 * frozen into the shift are the ones on screen at close, not whatever the tables say afterwards.
 */
interface CloseInput {
  expected: number;
  counted: number;
  countedPos: number | null;
  notes: string;
  variance: number;
  tally: ShiftTally;
}

function DrawerPanel() {
  const { user, settings } = useAuth();
  const { toast } = useToast();
  const isManager = user!.role !== 'cashier';
  const month = localDateKey().slice(0, 7);
  const rows = useShiftRows();
  const events = useMemo(() => moneyEventsOf(rows), [rows]);
  const [floatInput, setFloatInput] = useState('');
  const [tillInput, setTillInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [closing, setClosing] = useState<CashDrawerShift | null>(null);
  const [reporting, setReporting] = useState<CashDrawerShift | null>(null);
  const [statusFilter, setStatusFilter] = useState<'all' | 'open' | 'closed'>('all');
  // A drawer whose variance clears the shop's limit waits here until a manager keys a PIN.
  const [pending, setPending] = useState<{ shift: CashDrawerShift; input: CloseInput } | null>(null);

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
  const cashAtStake = openShifts.reduce((sum, shift) => sum + expectedCashFor(shift, events), 0);

  const myEvents = useMemo(
    () => (myOpen ? eventsForShift(myOpen, events).filter((event) => event.tender === 'Cash') : []),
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
      const tillLabel = tillInput.trim();
      const shift = await openCashDrawerShift({
        branchId: settings.branch_id,
        staffId: user!.id,
        staffName: user!.display_name,
        openingFloat,
        tillLabel,
      });
      await logAudit({
        action: 'shift_opened',
        entity_type: 'cash_drawer_shift',
        entity_id: shift.id,
        after: { opening_float: openingFloat, staff: user!.display_name, till_label: tillLabel },
        actorId: user!.id,
        actorName: user!.display_name,
      });
      toast('success', `Drawer opened with ${formatCurrency(openingFloat, settings)} float`);
      setFloatInput('');
      setTillInput('');
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not open the drawer');
    } finally {
      setBusy(false);
    }
  }

  async function closeShift(shift: CashDrawerShift, input: CloseInput, approval: ManagerApproval | null) {
    setBusy(true);
    try {
      const closed = await closeCashDrawerShift(shift.id, {
        expectedCash: input.expected,
        countedCash: input.counted,
        ...(input.countedPos !== null ? { countedPos: input.countedPos } : {}),
        notes: input.notes,
        approval: approval ?? undefined,
        tally: input.tally,
      });
      await logAudit({
        action: 'shift_closed',
        entity_type: 'cash_drawer_shift',
        entity_id: closed.id,
        before: { expected_cash: input.expected, status: 'open' },
        after: {
          counted_cash: closed.counted_cash,
          counted_pos: closed.counted_pos ?? 0,
          variance: closed.variance,
          notes: input.notes,
          approved_via: approval?.source ?? 'none',
        },
        reason:
          closed.variance === 0
            ? undefined
            : `Over/short ${formatCurrency(closed.variance, settings)}${approval ? ` — approved by ${approval.managerName}` : ''}`,
        actorId: user!.id,
        actorName: user!.display_name,
        ...(approval
          ? {
              override: overrideTrail({
                requestedBy: user!,
                approval,
                referenceId: closed.id,
                amountDelta: closed.variance,
              }),
            }
          : {}),
      });
      toast(
        closed.variance === 0 ? 'success' : 'info',
        closed.variance === 0
          ? 'Drawer balanced and closed'
          : `Drawer closed ${closed.variance > 0 ? 'over' : 'short'} by ${formatCurrency(Math.abs(closed.variance), settings)}`,
      );
      setClosing(null);
      // A till closing its drawer is about to be asked for the Z, so hand it over on the spot.
      setReporting(closed);
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not close the drawer');
    } finally {
      setBusy(false);
    }
  }

  function requestClose(shift: CashDrawerShift, input: CloseInput) {
    if (needsManagerApproval(input.variance, settings.shift_variance_pin_threshold)) {
      setPending({ shift, input });
      return;
    }
    void closeShift(shift, input, null);
  }

  const staffName = (shift: CashDrawerShift) =>
    shift.staff_id === user!.id ? `${shift.staff_name} (you)` : shift.staff_name;
  const columns: Column<CashDrawerShift>[] = [
    {
      key: 'staff',
      header: 'Staff',
      render: (shift) => (
        <div>
          <span className="text-xs font-medium text-slate-200">{staffName(shift)}</span>
          {shift.till_label && <div className="text-[10px] text-slate-500">{shift.till_label}</div>}
        </div>
      ),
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
          {formatCurrency(shift.status === 'closed' ? shift.expected_cash : expectedCashFor(shift, events), settings)}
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
        ) : (
          <div className="flex items-center justify-end gap-2">
            {shift.variance !== 0 && shift.notes && (
              <span className="hidden max-w-36 truncate text-[10px] text-slate-500 xl:inline" title={shift.notes}>
                {shift.notes}
              </span>
            )}
            <button className="btn-secondary !px-2.5 !py-1 text-xs" onClick={() => setReporting(shift)}>
              <ReceiptText className="h-3.5 w-3.5" /> Z-Report
            </button>
          </div>
        ),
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
              <p className="mt-0.5 text-xs text-slate-500">
                Open since {formatDateTime(myOpen.opened_at)}
                {myOpen.till_label ? ` · ${myOpen.till_label}` : ''}
              </p>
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
                {formatCurrency(expectedCashFor(myOpen, events), settings)}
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
          <div className="sm:w-44">
            <label className="label">Opening float in drawer</label>
            <input
              className="input"
              inputMode="decimal"
              placeholder="0"
              value={floatInput}
              onChange={(event) => setFloatInput(event.target.value)}
            />
          </div>
          <div className="sm:w-40">
            <label className="label">Till / counter (optional)</label>
            <input
              className="input"
              maxLength={24}
              placeholder="e.g. Till 1"
              value={tillInput}
              onChange={(event) => setTillInput(event.target.value)}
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
                        shift.status === 'closed' ? shift.expected_cash : expectedCashFor(shift, events),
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
                {shift.status === 'open' ? (
                  <button className="btn-secondary !px-3 !py-1.5 text-xs" onClick={() => setClosing(shift)}>
                    Close &amp; Reconcile
                  </button>
                ) : (
                  <div className="space-y-2">
                    {shift.notes && <p className="text-[11px] text-slate-500">{shift.notes}</p>}
                    <button className="btn-secondary !px-3 !py-1.5 text-xs" onClick={() => setReporting(shift)}>
                      <ReceiptText className="h-3.5 w-3.5" /> Z-Report
                    </button>
                  </div>
                )}
              </div>
            )}
          />
        )}
      </div>

      <CloseShiftModal
        key={closing?.id ?? 'none'}
        shift={closing}
        rows={rows}
        busy={busy}
        onClose={() => {
          // Esc belongs to whichever layer is on top, so the reconciliation form survives a cancelled PIN.
          if (pending) return;
          setClosing(null);
        }}
        onSubmit={(input) => {
          if (closing) requestClose(closing, input);
        }}
      />

      <ManagerOverrideModal
        open={pending !== null}
        title="Manager approval to close"
        confirmLabel="Approve Close"
        reason={
          pending
            ? `drawer counted ${pending.input.variance > 0 ? 'over' : 'short'} by ${formatCurrency(
                Math.abs(pending.input.variance),
                settings,
              )}`
            : ''
        }
        onCancel={() => setPending(null)}
        onApproved={(approval) => {
          const gate = pending;
          setPending(null);
          if (gate) void closeShift(gate.shift, gate.input, approval);
        }}
      />

      <ShiftZReportModal shift={reporting} rows={rows} onClose={() => setReporting(null)} />
    </div>
  );
}

function CloseShiftModal({
  shift,
  rows,
  busy,
  onClose,
  onSubmit,
}: {
  shift: CashDrawerShift | null;
  rows: ShiftRows;
  busy: boolean;
  onClose: () => void;
  onSubmit: (input: CloseInput) => void;
}) {
  const { settings } = useAuth();
  const tally = useMemo(() => (shift ? shiftTally(shift, rows) : null), [shift, rows]);
  // Null until the cashier actually types in this field: until then it tracks the live system figure,
  // so a sale rung up while the notes are being counted cannot read as unexplained cash.
  const [expectedOverride, setExpectedOverride] = useState<string | null>(null);
  const [counted, setCounted] = useState('');
  const [countedPos, setCountedPos] = useState('');
  const [notes, setNotes] = useState('');

  const expectedText = expectedOverride ?? (tally ? String(tally.expected_cash) : '');
  const expectedNum = Number(expectedText || 0);
  const countedNum = Number(counted || 0);
  const posNum = countedPos.trim() === '' ? null : Number(countedPos);
  const variance = round2(countedNum - expectedNum);
  const needsNote = variance !== 0;
  const needsPin = needsManagerApproval(variance, settings.shift_variance_pin_threshold);
  const ready =
    tally !== null &&
    Number.isFinite(expectedNum) &&
    expectedNum >= 0 &&
    counted.trim() !== '' &&
    Number.isFinite(countedNum) &&
    countedNum >= 0 &&
    (posNum === null || (Number.isFinite(posNum) && posNum >= 0)) &&
    (!needsNote || notes.trim() !== '');

  function submit() {
    if (!tally || !ready || busy) return;
    onSubmit({
      expected: expectedNum,
      counted: countedNum,
      countedPos: posNum,
      notes: notes.trim(),
      variance,
      tally,
    });
  }

  return (
    <Modal
      wide
      open={shift !== null}
      onClose={onClose}
      title="Reconcile & close drawer"
      footer={
        <div className="flex justify-end gap-2">
          <button className="btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn-primary" onClick={submit} disabled={!ready || busy}>
            {busy ? 'Closing…' : 'Close Drawer'}
          </button>
        </div>
      }
    >
      {!shift || !tally ? null : (
        <div className="space-y-4">
          <div className="rounded-lg bg-navy-800/60 p-3 text-xs text-slate-400">
            <span className="font-semibold text-slate-200">{shift.staff_name}</span>
            {shift.till_label ? ` · ${shift.till_label}` : ''} · opened {formatDateTime(shift.opened_at)} · float{' '}
            {formatCurrency(shift.opening_float, settings)}
          </div>

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <div className="rounded-lg bg-navy-800/60 p-2.5">
              <div className="text-[10px] uppercase tracking-wide text-slate-500">Sales</div>
              <div className="text-sm font-semibold text-slate-100">{tally.sales_count}</div>
            </div>
            <div className="rounded-lg bg-navy-800/60 p-2.5">
              <div className="text-[10px] uppercase tracking-wide text-slate-500">Gross Sales</div>
              <div className="text-sm font-semibold text-slate-100">{formatCurrency(tally.gross_sales, settings)}</div>
            </div>
            <div className="rounded-lg bg-navy-800/60 p-2.5">
              <div className="text-[10px] uppercase tracking-wide text-slate-500">Cash In</div>
              <div className="text-sm font-semibold text-emerald-300">{formatCurrency(tally.cash_in, settings)}</div>
            </div>
            <div className="rounded-lg bg-navy-800/60 p-2.5">
              <div className="text-[10px] uppercase tracking-wide text-slate-500">Cash Out</div>
              <div className="text-sm font-semibold text-red-300">{formatCurrency(tally.cash_out, settings)}</div>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label className="label">Expected cash</label>
              <input
                className="input"
                inputMode="decimal"
                value={expectedText}
                onChange={(event) => setExpectedOverride(event.target.value)}
              />
              <p className="mt-1 text-[10px] text-slate-500">
                Float plus cash sales, repairs and repayments, less refunds and payouts.
              </p>
            </div>
            <div>
              <label className="label">Counted cash</label>
              <input
                className="input"
                inputMode="decimal"
                placeholder="0"
                autoFocus
                value={counted}
                onChange={(event) => setCounted(event.target.value)}
              />
            </div>
            <div>
              <label className="label">Counted POS slips</label>
              <input
                className="input"
                inputMode="decimal"
                placeholder="optional"
                value={countedPos}
                onChange={(event) => setCountedPos(event.target.value)}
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
            {needsPin && (
              <span className="mt-1 block text-[11px] font-normal text-amber-300">
                A manager or owner must approve a difference of this size with their PIN.
              </span>
            )}
          </div>

          {needsNote && (
            <div className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-950/30 p-3">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
              <div className="min-w-0 flex-1">
                <label className="label">Reason for the difference *</label>
                <input
                  className="input"
                  maxLength={200}
                  placeholder="e.g. float handed to manager, change given to regulars"
                  value={notes}
                  onChange={(event) => setNotes(event.target.value)}
                />
                <p className="mt-1 text-[10px] text-slate-400">Recorded in the audit trail with the variance.</p>
              </div>
            </div>
          )}

          <p className="text-[10px] text-slate-500">
            Once closed, the drawer and its Z-report are locked: the counted figures cannot be changed or
            re-counted, locally or on the server.
          </p>
        </div>
      )}
    </Modal>
  );
}

/**
 * The Z for a single closed drawer, printed in the same 80mm / A4 styles as every other UchPOS
 * document and downloadable as CSV for the owner's book. It reads the tally frozen at close, so the
 * paper always shows what was signed off rather than what the tables say today.
 */
function ShiftZReportModal({
  shift,
  rows,
  onClose,
}: {
  shift: CashDrawerShift | null;
  rows: ShiftRows;
  onClose: () => void;
}) {
  const { settings } = useAuth();
  const print = { ...DEFAULT_PRINT_SETTINGS, ...(settings.print ?? {}) };
  const [thermal, setThermal] = useState(true);
  const tally = useMemo(() => (shift ? zReportTally(shift, rows) : null), [shift, rows]);

  if (!shift || !tally) return null;

  const span = `${formatDateTime(shift.opened_at)} → ${
    shift.closed_at ? formatDateTime(shift.closed_at) : 'open'
  }`;
  const who = `${shift.staff_name}${shift.till_label ? ` · ${shift.till_label}` : ''}`;
  const countedPos = shift.counted_pos ?? 0;

  function exportCsv() {
    const lines: string[][] = [
      ['Shift Z-Report', who],
      ['Opened', formatDateTime(shift!.opened_at)],
      ['Closed', shift!.closed_at ? formatDateTime(shift!.closed_at) : ''],
      [],
      ['Metric', 'Amount'],
      ['Sales count', String(tally!.sales_count)],
      ['Items sold', String(tally!.items_sold)],
      ['Gross sales', tally!.gross_sales.toFixed(2)],
      ['Discounts', tally!.discounts.toFixed(2)],
      ['Refunds', (-tally!.refunds).toFixed(2)],
      ['Repair revenue', tally!.repair_revenue.toFixed(2)],
      ['Credit collected', tally!.credit_collected.toFixed(2)],
      ['Expenses paid', (-tally!.expenses_paid).toFixed(2)],
    ];
    for (const method of TENDERS) lines.push([`Tender · ${method}`, tally!.tender[method].toFixed(2)]);
    lines.push(
      [],
      ['Reconciliation', 'Amount'],
      ['Opening float', tally!.opening_float.toFixed(2)],
      ['Expected cash', shift!.expected_cash.toFixed(2)],
      ['Counted cash', shift!.counted_cash.toFixed(2)],
      ['Counted POS slips', countedPos.toFixed(2)],
      ['Variance', shift!.variance.toFixed(2)],
      [],
      ['Approved by', shift!.approved_by_name ?? ''],
      ['Discrepancy note', shift!.notes ?? ''],
    );
    const csv = lines
      .map((line) => line.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(','))
      .join('\r\n');
    const blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `shift-zreport-${localDateKey(new Date(shift!.closed_at ?? shift!.opened_at))}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  }

  const line = (label: string, value: number, opts?: { out?: boolean; bold?: boolean }) => (
    <tr>
      <td className={`py-1 ${opts?.bold ? 'font-semibold text-slate-900' : ''}`}>{label}</td>
      <td className={`py-1 text-right font-semibold ${opts?.out ? 'text-red-700' : ''}`}>
        {opts?.out ? '-' : ''}
        {formatCurrency(Math.abs(value), settings)}
      </td>
    </tr>
  );

  return (
    <Modal
      wide
      open
      onClose={onClose}
      title="Shift Z-Report"
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex rounded-lg bg-navy-800 p-0.5">
            <button
              onClick={() => setThermal(true)}
              className={`rounded-md px-2.5 py-1 text-xs ${thermal ? 'bg-navy-600 font-semibold text-emerald-300' : 'text-slate-400'}`}
            >
              80mm
            </button>
            <button
              onClick={() => setThermal(false)}
              className={`rounded-md px-2.5 py-1 text-xs ${!thermal ? 'bg-navy-600 font-semibold text-emerald-300' : 'text-slate-400'}`}
            >
              A4
            </button>
          </div>
          <div className="flex gap-2">
            <button className="btn-secondary" onClick={exportCsv}>
              <Download className="h-4 w-4" /> CSV
            </button>
            <button className="btn-primary" onClick={() => window.print()}>
              <Printer className="h-4 w-4" /> Print Z-Report
            </button>
          </div>
        </div>
      }
    >
      <div className="card bg-white p-5 text-slate-900">
        <div id="zreport-print-area" className={`bg-white text-slate-900 ${thermal ? 'zreport-80 mx-auto' : ''}`}>
          {thermal ? (
            <div className="border-b-2 border-slate-900 pb-3 text-center">
              <StoreHeader store={settings} print={print} format="thermal_80mm" fontSize={12} />
              <p className="mt-2 text-sm font-bold uppercase tracking-widest">Shift Z-Report</p>
              <p className="text-xs">{who}</p>
              <p className="text-[10px] text-slate-500">{span}</p>
            </div>
          ) : (
            <StoreHeader
              store={settings}
              print={print}
              format="invoice_a4"
              fontSize={12.5}
              subheading="Shift Z-Report"
              right={
                <>
                  <p className="text-xs">{who}</p>
                  <p className="text-[10px] text-slate-500">{span}</p>
                </>
              }
            />
          )}

          <div className="mt-4 grid grid-cols-3 gap-2 text-center text-xs">
            <div className="rounded border border-slate-300 p-2">
              <div className="text-slate-500">Sales</div>
              <div className="text-sm font-bold">{tally.sales_count}</div>
            </div>
            <div className="rounded border border-slate-300 p-2">
              <div className="text-slate-500">Items sold</div>
              <div className="text-sm font-bold">{tally.items_sold}</div>
            </div>
            <div className="rounded border border-slate-300 p-2">
              <div className="text-slate-500">Repairs paid</div>
              <div className="text-sm font-bold">{tally.repair_count}</div>
            </div>
          </div>

          <div className="mt-4">
            <h3 className="mb-1 border-b border-slate-300 pb-1 text-xs font-bold uppercase">Sales &amp; Service</h3>
            <table className="w-full text-xs">
              <tbody>
                {line('Gross sales', tally.gross_sales)}
                {tally.discounts > 0 && line('Discounts given', tally.discounts, { out: true })}
                {tally.refunds > 0 && line('Refunds & returns', tally.refunds, { out: true })}
                {tally.repair_revenue > 0 && line('Repair revenue', tally.repair_revenue)}
                {tally.credit_collected > 0 && line('Credit repayments', tally.credit_collected)}
                {tally.expenses_paid > 0 && line('Expenses paid out', tally.expenses_paid, { out: true })}
              </tbody>
            </table>
          </div>

          <div className="mt-4">
            <h3 className="mb-1 border-b border-slate-300 pb-1 text-xs font-bold uppercase">Tenders Taken</h3>
            <table className="w-full text-xs">
              <tbody>
                {TENDERS.filter((method) => tally.tender[method] !== 0).map((method) => (
                  <tr key={method}>
                    <td className="py-1">{method}</td>
                    <td className="py-1 text-right font-semibold">{formatCurrency(tally.tender[method], settings)}</td>
                  </tr>
                ))}
                {TENDERS.every((method) => tally.tender[method] === 0) && (
                  <tr>
                    <td className="py-1 text-slate-500">No takings on this drawer</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          <div className="mt-4">
            <h3 className="mb-1 border-b border-slate-300 pb-1 text-xs font-bold uppercase">Cash Reconciliation</h3>
            <table className="w-full text-xs">
              <tbody>
                {line('Opening float', tally.opening_float)}
                {line('Cash in drawer', tally.cash_in)}
                {tally.cash_out > 0 && line('Cash out of drawer', tally.cash_out, { out: true })}
                {line('Expected cash', shift.expected_cash, { bold: true })}
                {line('Counted cash', shift.counted_cash, { bold: true })}
                {countedPos > 0 && line('Counted POS slips', countedPos)}
              </tbody>
            </table>
            <div className="mt-2 flex items-center justify-between rounded border border-slate-900 px-2 py-1.5 text-sm font-bold">
              <span>{shift.variance === 0 ? 'Balanced' : shift.variance > 0 ? 'Over' : 'Short'}</span>
              <span>
                {shift.variance > 0 ? '+' : ''}
                {formatCurrency(shift.variance, settings)}
              </span>
            </div>
          </div>

          {(shift.notes || shift.approved_by_name) && (
            <div className="mt-4 space-y-1 text-xs">
              {shift.notes && (
                <p>
                  <span className="font-bold uppercase">Note:</span> {shift.notes}
                </p>
              )}
              {shift.approved_by_name && (
                <p>
                  <span className="font-bold uppercase">Variance approved by:</span> {shift.approved_by_name}
                </p>
              )}
            </div>
          )}

          <div className="mt-4 border-t border-slate-300 pt-2 text-center text-[10px] text-slate-500">
            <p>Locked at close — this shift cannot be re-counted or edited.</p>
            {settings.receipt_footer && <p className="mt-1">{settings.receipt_footer}</p>}
          </div>
        </div>
      </div>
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
