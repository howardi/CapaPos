import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertTriangle,
  Banknote,
  CalendarClock,
  MessageCircle,
  Pencil,
  Plus,
  Printer,
  ShieldAlert,
  X,
} from 'lucide-react';
import type { CreditAccount, CreditPayment, InstallmentPlan, ReceiptFormat, Sale } from '../lib/types';
import { DEFAULT_PRINT_SETTINGS } from '../lib/types';
import { addDaysIso, formatDate, formatDateTime, localDateKey } from '../lib/utils';
import { round2 } from '../lib/money';
import { formatCurrency } from '../utils/currency';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import {
  addManualDebtor,
  creditAccountDisplayStatus,
  db,
  listPartyBalances,
  recordCreditPayment,
  updateCreditAccount,
} from '../db/dexie';
import { buildCreditReminderMessage, buildCreditStatementMessage, phonePlaceholder, whatsappLink } from '../lib/whatsapp';
import { Modal } from '../components/Modal';
import { ResponsiveTable, type Column } from '../components/ResponsiveTable';
import { RECEIPT_WIDTH_PX, ScaledPreview } from '../components/ScaledPreview';
import { StoreHeader } from '../components/StoreHeader';
import { VendorCreditPanel } from './VendorCreditPanel';
import { CreditorsPanel, TwoWayLedgerPanel } from './CreditorPanel';

const PLAN_OPTIONS: InstallmentPlan[] = ['Custom', 'Weekly', 'Bi-Weekly', 'Monthly'];

interface CreditRow {
  account: CreditAccount;
  status: 'paid_off' | 'overdue' | 'partial';
  payments: CreditPayment[];
}

const STATUS_STYLES: Record<'paid_off' | 'overdue' | 'partial', string> = {
  paid_off: 'bg-emerald-500/15 text-emerald-300',
  overdue: 'bg-red-500/15 text-red-300',
  partial: 'bg-amber-500/15 text-amber-300',
};

export function CreditPage() {
  const { user, settings } = useAuth();
  const { toast } = useToast();
  const isManager = user!.role !== 'cashier';
  const [tab, setTab] = useState<'debtors' | 'creditors' | 'twoway' | 'vendor'>('debtors');
  const [adding, setAdding] = useState(false);
  const [paying, setPaying] = useState<CreditAccount | null>(null);
  const [editing, setEditing] = useState<CreditAccount | null>(null);
  const [waiving, setWaiving] = useState<CreditAccount | null>(null);
  const [statement, setStatement] = useState<CreditAccount | null>(null);

  const accounts = useLiveQuery(() => db.credit_accounts.orderBy('created_at').reverse().toArray(), [], []);
  const payments = useLiveQuery(() => db.credit_payments.orderBy('created_at').reverse().toArray(), [], []);
  const balances = useLiveQuery(() => listPartyBalances(), [], []);
  const paymentsByAccount = useMemo(() => {
    const map = new Map<string, CreditPayment[]>();
    for (const payment of payments ?? []) {
      const list = map.get(payment.account_id) ?? [];
      list.push(payment);
      map.set(payment.account_id, list);
    }
    return map;
  }, [payments]);

  const rows = useMemo<CreditRow[]>(() => {
    const now = new Date();
    return (accounts ?? []).map((account) => ({
      account,
      status: creditAccountDisplayStatus(account, now),
      payments: paymentsByAccount.get(account.id) ?? [],
    }));
  }, [accounts, paymentsByAccount]);

  const overdue = rows.filter((row) => row.status === 'overdue');
  const upcoming = rows.filter((row) => {
    if (row.status !== 'partial') return false;
    const due = new Date(`${row.account.due_date.slice(0, 10)}T23:59:59`);
    const diff = due.getTime() - Date.now();
    return !Number.isNaN(due.getTime()) && diff >= 0 && diff <= 7 * 24 * 3600 * 1000;
  });

  const totalOutstanding = round2((rows ?? []).reduce((sum, row) => sum + row.account.remaining_balance, 0));

  // Receivable is customer instalments plus any vendor balance tipped our way; payable
  // is unsettled purchase orders plus the vendor records where they hold more than we do.
  const payableBills = useMemo(() => (balances ?? []).filter((b) => b.direction === 'payable'), [balances]);
  const vendorReceivable = round2(
    (balances ?? []).filter((b) => b.direction === 'receivable').reduce((sum, b) => sum + b.amount, 0),
  );
  const totalPayable = round2(payableBills.reduce((sum, b) => sum + b.amount, 0));
  const totalReceivable = round2(totalOutstanding + vendorReceivable);
  const netPosition = round2(totalReceivable - totalPayable);

  const tabButtons: { id: typeof tab; label: string; show: boolean }[] = [
    { id: 'debtors', label: 'Customer Credit (Debtors)', show: true },
    { id: 'creditors', label: 'Creditors / Payables', show: isManager },
    { id: 'twoway', label: 'Two-Way Ledger', show: isManager },
    { id: 'vendor', label: 'Vendor Credit & Items Collected', show: isManager || (settings.vendor_credit_cashier_visible ?? true) },
  ];

  const creditColumns: Column<CreditRow>[] = [
    {
      key: 'customer',
      header: 'Customer',
      render: (row) => (
        <div>
          <div className="font-medium text-slate-200">{row.account.customer_name}</div>
          {row.account.customer_phone && <div className="text-[11px] text-slate-500">{row.account.customer_phone}</div>}
          {row.account.notes && <div className="text-[11px] text-slate-600">{row.account.notes}</div>}
        </div>
      ),
    },
    { key: 'total', header: 'Total', align: 'right' as const, nowrap: true, render: (row) => formatCurrency(row.account.total_amount, settings) },
    {
      key: 'balance',
      header: 'Balance',
      align: 'right' as const,
      nowrap: true,
      render: (row) => <span className="font-semibold text-amber-300">{formatCurrency(row.account.remaining_balance, settings)}</span>,
    },
    { key: 'plan', header: 'Plan', render: (row) => <span className="text-xs">{row.account.installment_plan}</span> },
    { key: 'due', header: 'Due date', nowrap: true, render: (row) => <span className="text-xs">{formatDate(row.account.due_date)}</span> },
    {
      key: 'status',
      header: 'Status',
      nowrap: true,
      render: (row) => <span className={`badge ${STATUS_STYLES[row.status]}`}>{row.status.replace('_', ' ')}</span>,
    },
    { key: 'payments', header: 'Payments', render: (row) => <span className="text-xs text-slate-400">{row.payments.length}</span> },
    {
      key: 'actions',
      header: '',
      align: 'right' as const,
      nowrap: true,
      render: (row) => {
        const { account } = row;
        const restockable = account.remaining_balance > 0 && account.payment_status !== 'returned';
        return (
          <div className="flex justify-end gap-1.5">
            <button className="btn-secondary !px-2.5 !py-1 text-xs" onClick={() => setStatement(account)} title="Statement & receipt">
              <Printer className="h-3.5 w-3.5" /> Statement
            </button>
            {restockable && (
              <button className="btn-primary !px-2.5 !py-1 text-xs" onClick={() => setPaying(account)} title="Record payment">
                <Banknote className="h-3.5 w-3.5" /> Payment
              </button>
            )}
            {isManager && account.payment_status !== 'returned' && (
              <>
                <button className="btn-ghost !px-2 !py-1 text-xs text-sky-400" onClick={() => setEditing(account)} title="Edit terms">
                  <Pencil className="h-3.5 w-3.5" />
                </button>
                {account.remaining_balance > 0 && (
                  <button className="btn-ghost !px-2 !py-1 text-xs text-red-400" onClick={() => setWaiving(account)} title="Waive balance">
                    <ShieldAlert className="h-3.5 w-3.5" />
                  </button>
                )}
              </>
            )}
          </div>
        );
      },
    },
  ];

  return (
    <div className="space-y-5">
      {isManager && (
        <div className="grid gap-4 sm:grid-cols-3">
          <div className="card p-4">
            <div className="text-[11px] uppercase tracking-wide text-slate-500">Total receivable</div>
            <div className="text-2xl font-bold text-emerald-400">{formatCurrency(totalReceivable, settings)}</div>
            <div className="mt-0.5 truncate text-[11px] text-slate-500">
              {formatCurrency(totalOutstanding, settings)} from customers · {formatCurrency(vendorReceivable, settings)}{' '}
              from vendors
            </div>
          </div>
          <div className="card p-4">
            <div className="text-[11px] uppercase tracking-wide text-slate-500">Total payable</div>
            <div className="text-2xl font-bold text-red-300">{formatCurrency(totalPayable, settings)}</div>
            <div className="mt-0.5 text-[11px] text-slate-500">
              {payableBills.length} open bill{payableBills.length === 1 ? '' : 's'} with suppliers and dealers
            </div>
          </div>
          <div className="card p-4">
            <div className="text-[11px] uppercase tracking-wide text-slate-500">Net position</div>
            <div
              className={`text-2xl font-bold ${
                netPosition > 0 ? 'text-emerald-400' : netPosition < 0 ? 'text-red-300' : 'text-slate-200'
              }`}
            >
              {formatCurrency(netPosition, settings)}
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500">
              {netPosition >= 0 ? 'Receivable − payable: the shop is net owed' : 'Receivable − payable: the shop is net in debt'}
            </div>
          </div>
        </div>
      )}

      <div className="flex flex-wrap gap-1.5 rounded-lg bg-navy-800 p-1 sm:w-fit">
        {tabButtons
          .filter((option) => option.show)
          .map((option) => (
            <button
              key={option.id}
              className={`rounded-md px-3 py-1.5 text-xs font-medium ${
                tab === option.id ? 'bg-navy-600 text-slate-100' : 'text-slate-400 hover:text-slate-200'
              }`}
              onClick={() => setTab(option.id)}
            >
              {option.label}
            </button>
          ))}
      </div>

      {tab === 'vendor' ? (
        <VendorCreditPanel />
      ) : tab === 'creditors' ? (
        <CreditorsPanel balances={balances ?? []} />
      ) : tab === 'twoway' ? (
        <TwoWayLedgerPanel balances={balances ?? []} />
      ) : (
        <>
      <div className="grid gap-4 sm:grid-cols-3">
        <div className="card p-4">
          <div className="text-[11px] uppercase tracking-wide text-slate-500">Open accounts</div>
          <div className="text-2xl font-bold text-slate-100">{rows.length}</div>
        </div>
        <div className="card p-4">
          <div className="text-[11px] uppercase tracking-wide text-slate-500">Outstanding balance</div>
          <div className="text-2xl font-bold text-amber-300">{formatCurrency(totalOutstanding, settings)}</div>
        </div>
        <div className="card p-4">
          <div className="text-[11px] uppercase tracking-wide text-slate-500">Overdue</div>
          <div className={`text-2xl font-bold ${overdue.length > 0 ? 'text-red-400' : 'text-emerald-400'}`}>
            {overdue.length}
          </div>
        </div>
      </div>

      {overdue.length > 0 && (
        <div className="card border-red-500/30 p-4">
          <h2 className="mb-2 flex items-center gap-2 text-sm font-semibold text-red-300">
            <AlertTriangle className="h-4 w-4" /> Overdue installments
          </h2>
          <div className="space-y-1.5">
            {overdue.map((row) => (
              <div key={row.account.id} className="flex flex-wrap items-center gap-2 text-xs">
                <span className="font-semibold text-slate-200">{row.account.customer_name}</span>
                <span className="text-slate-500">{row.account.customer_phone}</span>
                <span className="badge bg-red-500/15 text-red-300">
                  {formatCurrency(row.account.remaining_balance, settings)} — due {formatDate(row.account.due_date)}
                </span>
                <a
                  className="btn-ghost !py-0.5 text-xs text-emerald-400"
                  href={whatsappLink(
                    row.account.customer_phone,
                    buildCreditReminderMessage({ settings, account: row.account }),
                    settings,
                  )}
                  target="_blank"
                  rel="noreferrer"
                >
                  <MessageCircle className="h-3 w-3" /> Send reminder
                </a>
              </div>
            ))}
          </div>
        </div>
      )}

      {upcoming.length > 0 && (
        <div className="card border-amber-500/30 p-4">
          <h2 className="mb-2 flex items-center gap-2 text-sm font-semibold text-amber-300">
            <CalendarClock className="h-4 w-4" /> Due within 7 days
          </h2>
          <div className="space-y-1.5">
            {upcoming.map((row) => (
              <div key={row.account.id} className="flex flex-wrap items-center gap-2 text-xs">
                <span className="font-semibold text-slate-200">{row.account.customer_name}</span>
                <span className="text-slate-500">{row.account.customer_phone}</span>
                <span className="badge bg-amber-500/15 text-amber-300">
                  {formatCurrency(row.account.remaining_balance, settings)} — due {formatDate(row.account.due_date)}
                </span>
                <a
                  className="btn-ghost !py-0.5 text-xs text-emerald-400"
                  href={whatsappLink(
                    row.account.customer_phone,
                    buildCreditReminderMessage({ settings, account: row.account }),
                    settings,
                  )}
                  target="_blank"
                  rel="noreferrer"
                >
                  <MessageCircle className="h-3 w-3" /> Send reminder
                </a>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="card">
        <div className="flex flex-wrap items-end justify-between gap-3 border-b border-navy-700 p-4">
          <div>
            <h2 className="text-sm font-semibold text-slate-200">Credit &amp; Installments</h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Balances, due dates and payment history. Payments recorded here work offline and sync when online.
            </p>
          </div>
          {isManager && (
            <button className="btn-primary" onClick={() => setAdding(true)}>
              <Plus className="h-4 w-4" /> Add Debtor (They Owe Us)
            </button>
          )}
        </div>
        <ResponsiveTable
          data={rows}
          columns={creditColumns}
          rowKey={(row) => row.account.id}
          minWidth="820px"
          emptyState={
            <p className="px-3 py-10 text-center text-xs text-slate-500">
              {isManager
                ? 'No debtors yet. Sell on credit from the POS terminal, or add someone who already owes the shop with “Add Debtor (They Owe Us)”.'
                : 'No credit sales yet. A manager can add a debtor who already owes the shop, or sell on credit from the POS terminal.'}
            </p>
          }
          mobileCard={(row) => {
            const { account } = row;
            const restockable = account.remaining_balance > 0 && account.payment_status !== 'returned';
            return (
              <div className="space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="font-medium text-slate-200">{account.customer_name}</div>
                    {account.customer_phone && <div className="text-[11px] text-slate-500">{account.customer_phone}</div>}
                    {account.notes && <div className="text-[11px] text-slate-600">{account.notes}</div>}
                  </div>
                  <span className={`badge shrink-0 ${STATUS_STYLES[row.status]}`}>{row.status.replace('_', ' ')}</span>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <div className="text-[10px] text-slate-500">Total</div>
                    <div className="text-xs text-slate-300">{formatCurrency(account.total_amount, settings)}</div>
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-500">Balance</div>
                    <div className="text-xs font-semibold text-amber-300">{formatCurrency(account.remaining_balance, settings)}</div>
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-500">Payments</div>
                    <div className="text-xs text-slate-300">{row.payments.length}</div>
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-500">Plan</div>
                    <div className="text-xs text-slate-300">{account.installment_plan}</div>
                  </div>
                  <div className="col-span-2">
                    <div className="text-[10px] text-slate-500">Due date</div>
                    <div className="text-xs text-slate-300">{formatDate(account.due_date)}</div>
                  </div>
                </div>
                <div className="flex flex-wrap justify-end gap-2 border-t border-navy-700 pt-2">
                  <button className="btn-secondary !px-3 !py-1.5 text-xs" onClick={() => setStatement(account)}>
                    <Printer className="h-3.5 w-3.5" /> Statement
                  </button>
                  {restockable && (
                    <button className="btn-primary !px-3 !py-1.5 text-xs" onClick={() => setPaying(account)}>
                      <Banknote className="h-3.5 w-3.5" /> Payment
                    </button>
                  )}
                  {isManager && account.payment_status !== 'returned' && (
                    <>
                      <button className="btn-secondary !px-3 !py-1.5 text-xs !text-sky-400" onClick={() => setEditing(account)}>
                        <Pencil className="h-3.5 w-3.5" /> Edit
                      </button>
                      {account.remaining_balance > 0 && (
                        <button className="btn-secondary !px-3 !py-1.5 text-xs !text-red-400" onClick={() => setWaiving(account)}>
                          <ShieldAlert className="h-3.5 w-3.5" /> Waive
                        </button>
                      )}
                    </>
                  )}
                </div>
              </div>
            );
          }}
        />
      </div>

      {adding && (
        <AddDebtorModal
          onClose={() => setAdding(false)}
          onSaved={(message) => {
            setAdding(false);
            toast('success', message);
          }}
        />
      )}
      {paying && (
        <PaymentModal
          account={paying}
          onClose={() => setPaying(null)}
          onSaved={(message) => {
            setPaying(null);
            toast('success', message);
          }}
        />
      )}
      {editing && (
        <EditTermsModal
          account={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            toast('success', 'Installment terms updated');
          }}
        />
      )}
      {waiving && (
        <WaiveModal
          account={waiving}
          onClose={() => setWaiving(null)}
          onSaved={() => {
            setWaiving(null);
            toast('success', 'Balance waived');
          }}
        />
      )}
      {statement && <StatementModal account={statement} onClose={() => setStatement(null)} />}
        </>
      )}
    </div>
  );
}

/* ---------------------------------- add a debtor by hand ---------------------------------- */

function AddDebtorModal({ onClose, onSaved }: { onClose: () => void; onSaved: (message: string) => void }) {
  const { user, settings } = useAuth();
  const customers = useLiveQuery(() => db.customers.orderBy('name').toArray(), [], []);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [phoneEdited, setPhoneEdited] = useState(false);
  const [amount, setAmount] = useState('');
  const [dueDate, setDueDate] = useState(() => addDaysIso(localDateKey(), 30).slice(0, 10));
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);

  const matched = useMemo(() => {
    const key = name.trim().toLowerCase();
    return key ? (customers ?? []).find((c) => c.name.trim().toLowerCase() === key) : undefined;
  }, [customers, name]);
  const value = round2(Number(amount) || 0);

  function pickName(next: string) {
    setName(next);
    if (phoneEdited) return;
    const key = next.trim().toLowerCase();
    const hit = key ? (customers ?? []).find((c) => c.name.trim().toLowerCase() === key) : undefined;
    setPhone(hit?.phone ?? '');
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      const account = await addManualDebtor({
        customerName: name,
        customerPhone: phone,
        customerId: matched?.id,
        amount: value,
        dueDate,
        notes,
        actorId: user!.id,
        actorName: user!.display_name,
        branchId: settings.branch_id,
      });
      onSaved(`${account.customer_name} added owing ${formatCurrency(account.total_amount, settings)}`);
    } catch (error) {
      alert(error instanceof Error ? error.message : 'Could not add the debtor');
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title="Add debtor — they owe us"
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            form="add-debtor-form"
            className="btn-primary"
            disabled={busy || !name.trim() || !(value > 0)}
          >
            {busy ? 'Saving…' : 'Add debtor'}
          </button>
        </div>
      }
    >
      <form id="add-debtor-form" onSubmit={submit} className="space-y-3">
        <p className="rounded-lg bg-navy-800 px-3 py-2 text-xs text-slate-400">
          For anyone who already owes the shop — an old ledger balance or a debt agreed outside the till. It counts
          towards receivable straight away and syncs when this device is online.
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label className="label" htmlFor="debtor-name">
              Customer name *
            </label>
            <input
              id="debtor-name"
              className="input"
              list="debtor-known-customers"
              placeholder="Pick an existing customer or type a name"
              autoFocus
              value={name}
              onChange={(e) => pickName(e.target.value)}
              required
            />
            <datalist id="debtor-known-customers">
              {(customers ?? []).map((customer) => (
                <option key={customer.id} value={customer.name}>
                  {customer.phone ?? ''}
                </option>
              ))}
            </datalist>
            {matched && (
              <p className="mt-1 text-[11px] text-emerald-400">
                Links to the existing {matched.customer_type === 'walk_in' ? '' : matched.customer_type} customer
                profile.
              </p>
            )}
          </div>
          <div>
            <label className="label" htmlFor="debtor-phone">
              Phone (optional)
            </label>
            <input
              id="debtor-phone"
              className="input"
              placeholder={phonePlaceholder(settings)}
              value={phone}
              onChange={(e) => {
                setPhoneEdited(true);
                setPhone(e.target.value);
              }}
            />
          </div>
          <div>
            <label className="label" htmlFor="debtor-amount">
              Amount owed ({settings.currency_symbol || '₦'}) *
            </label>
            <input
              id="debtor-amount"
              type="number"
              min={0}
              step={0.01}
              className="input"
              placeholder="0.00"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              required
            />
          </div>
          <div>
            <label className="label" htmlFor="debtor-due">
              Due date
            </label>
            <input
              id="debtor-due"
              type="date"
              className="input"
              value={dueDate}
              onChange={(e) => setDueDate(e.target.value)}
            />
          </div>
          <div className="sm:col-span-2">
            <label className="label" htmlFor="debtor-notes">
              Notes / reference
            </label>
            <input
              id="debtor-notes"
              className="input"
              placeholder="e.g. Opening balance, old ledger, invoice 4471"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
          </div>
        </div>
      </form>
    </Modal>
  );
}

/* ---------------------------------- record payment ---------------------------------- */

function PaymentModal({
  account,
  onClose,
  onSaved,
}: {
  account: CreditAccount;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const { user, settings } = useAuth();
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState('Cash');
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const value = round2(Number(amount) || 0);
    if (value <= 0) return;
    setBusy(true);
    try {
      const payment = await recordCreditPayment({
        accountId: account.id,
        amount: value,
        method,
        receivedBy: user!.id,
        receivedByName: user!.display_name,
        branchId: settings.branch_id,
      });
      const paidOff = round2(account.remaining_balance - payment.amount) <= 0;
      onSaved(
        paidOff
          ? 'Payment recorded — credit fully paid off!'
          : `Payment of ${formatCurrency(payment.amount, settings)} recorded`,
      );
    } catch (error) {
      alert(error instanceof Error ? error.message : 'Could not record payment');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={`Record payment — ${account.customer_name}`}
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form="credit-payment-form" className="btn-primary" disabled={busy || !(Number(amount) > 0)}>
            {busy ? 'Saving…' : 'Record Payment'}
          </button>
        </div>
      }
    >
      <form id="credit-payment-form" onSubmit={submit}>
        <div className="space-y-3">
          <div className="rounded-lg bg-navy-800 px-3 py-2 text-xs text-slate-400">
            Balance: <span className="font-semibold text-amber-300">{formatCurrency(account.remaining_balance, settings)}</span>
            <span className="mx-2">•</span>
            Plan: {account.installment_plan}
            <span className="mx-2">•</span>
            Due: {formatDate(account.due_date)}
          </div>
          <div>
            <label className="label">Amount *</label>
            <input
              type="number"
              min={0}
              step={0.01}
              className="input"
              autoFocus
              placeholder={formatCurrency(account.remaining_balance, settings)}
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              required
            />
            <button
              type="button"
              className="btn-ghost mt-1 text-xs text-emerald-400"
              onClick={() => setAmount(String(round2(account.remaining_balance)))}
            >
              Pay full balance
            </button>
          </div>
          <div>
            <label className="label">Method</label>
            <select className="input" value={method} onChange={(e) => setMethod(e.target.value)}>
              <option value="Cash">Cash</option>
              <option value="Bank Transfer">Bank Transfer</option>
              <option value="POS Card">POS Card</option>
            </select>
          </div>
        </div>
      </form>
    </Modal>
  );
}

/* ---------------------------------- edit terms ---------------------------------- */

function EditTermsModal({
  account,
  onClose,
  onSaved,
}: {
  account: CreditAccount;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [plan, setPlan] = useState<InstallmentPlan>(account.installment_plan);
  const [dueDate, setDueDate] = useState(account.due_date.slice(0, 10));
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      await updateCreditAccount(account.id, { installment_plan: plan, due_date: dueDate });
      onSaved();
    } catch (error) {
      alert(error instanceof Error ? error.message : 'Could not update terms');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={`Edit terms — ${account.customer_name}`}
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form="credit-terms-form" className="btn-primary" disabled={busy}>
            {busy ? 'Saving…' : 'Save Terms'}
          </button>
        </div>
      }
    >
      <form id="credit-terms-form" onSubmit={submit}>
        <div className="space-y-3">
          <div>
            <label className="label">Installment plan</label>
            <select className="input" value={plan} onChange={(e) => setPlan(e.target.value as InstallmentPlan)}>
              {PLAN_OPTIONS.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="label">Due date</label>
            <input type="date" className="input" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
          </div>
        </div>
      </form>
    </Modal>
  );
}

/* ---------------------------------- waive balance ---------------------------------- */

function WaiveModal({
  account,
  onClose,
  onSaved,
}: {
  account: CreditAccount;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { settings } = useAuth();
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const value = round2(Number(amount) || 0);
    if (value <= 0 || !reason.trim()) return;
    setBusy(true);
    try {
      await updateCreditAccount(account.id, { waived_amount: value, waive_reason: reason.trim() });
      onSaved();
    } catch (error) {
      alert(error instanceof Error ? error.message : 'Could not waive balance');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={`Waive balance — ${account.customer_name}`}
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            form="credit-waive-form"
            className="btn-danger"
            disabled={busy || !(Number(amount) > 0) || !reason.trim()}
          >
            {busy ? 'Saving…' : 'Waive Balance'}
          </button>
        </div>
      }
    >
      <form id="credit-waive-form" onSubmit={submit}>
        <div className="space-y-3">
          <p className="rounded-lg bg-red-950/40 px-3 py-2 text-xs text-red-200/80">
            Waiving reduces the customer's balance permanently. This action is recorded in the audit trail.
          </p>
          <div>
            <label className="label">Amount to waive *</label>
            <input
              type="number"
              min={0}
              step={0.01}
              className="input"
              autoFocus
              placeholder={formatCurrency(account.remaining_balance, settings)}
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              required
            />
          </div>
          <div>
            <label className="label">Reason *</label>
            <input
              className="input"
              placeholder="e.g. damaged device, goodwill…"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              required
            />
          </div>
        </div>
      </form>
    </Modal>
  );
}

/* ---------------------------------- statement & print ---------------------------------- */

const FORMAT_LABELS: Array<{ value: ReceiptFormat; label: string }> = [
  { value: 'thermal_58mm', label: '58mm Thermal' },
  { value: 'thermal_80mm', label: '80mm Thermal' },
  { value: 'invoice_a4', label: 'A4 Invoice' },
];

function StatementModal({ account, onClose }: { account: CreditAccount; onClose: () => void }) {
  const { settings } = useAuth();
  const [format, setFormat] = useState<ReceiptFormat>('thermal_80mm');
  const [printCopies, setPrintCopies] = useState(1);

  const sale = useLiveQuery(() => db.sales.get(account.sale_id), [account.sale_id]);
  const payments = useLiveQuery(
    () => db.credit_payments.where('account_id').equals(account.id).sortBy('created_at'),
    [account.id],
  );
  const status = creditAccountDisplayStatus(account);

  const handlePrint = () => {
    setPrintCopies(settings.print?.copies ?? 1);
    setTimeout(() => {
      window.print();
      setPrintCopies(1);
    }, 200);
  };

  const statementArgs = { settings, account, sale: sale ?? undefined };
  const whatsappPhone = account.customer_phone;

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-4">
      <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" onClick={onClose} />
      <div className="animate-sheet-up relative flex max-h-[92dvh] w-full max-w-2xl flex-col overflow-hidden rounded-t-2xl border border-navy-600 bg-navy-850 shadow-2xl sm:max-h-[92vh] sm:rounded-xl">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-navy-700 px-5 py-3">
          <h2 className="text-sm font-semibold text-slate-100">Installment statement — {account.customer_name}</h2>
          <div className="flex items-center gap-2">
            <div className="flex rounded-lg bg-navy-800 p-0.5">
              {FORMAT_LABELS.map((f) => (
                <button
                  key={f.value}
                  onClick={() => setFormat(f.value)}
                  className={`rounded-md px-2.5 py-1 text-xs ${format === f.value ? 'bg-navy-600 font-semibold text-emerald-300' : 'text-slate-400'}`}
                >
                  {f.label}
                </button>
              ))}
            </div>
            {whatsappPhone && (
              <a
                className="btn-secondary !px-3 !py-1.5 text-xs"
                href={whatsappLink(whatsappPhone, buildCreditStatementMessage(statementArgs), settings)}
                target="_blank"
                rel="noreferrer"
                title="Send statement on WhatsApp"
              >
                <MessageCircle className="h-3.5 w-3.5" /> WhatsApp
              </a>
            )}
            {whatsappPhone && account.remaining_balance > 0 && (
              <a
                className="btn-secondary !px-3 !py-1.5 text-xs"
                href={whatsappLink(whatsappPhone, buildCreditReminderMessage(statementArgs), settings)}
                target="_blank"
                rel="noreferrer"
                title="Send payment reminder on WhatsApp"
              >
                <CalendarClock className="h-3.5 w-3.5" /> Reminder
              </a>
            )}
            <button className="btn-primary !px-3 !py-1.5 text-xs" onClick={handlePrint}>
              <Printer className="h-3.5 w-3.5" /> Print{printCopies > 1 ? ` ×${printCopies}` : ''}
            </button>
            <button onClick={onClose} className="text-slate-500 hover:text-slate-200" aria-label="Close">
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto bg-navy-800/40 p-5">
          <div id="credit-statement-print-area" className="mx-auto space-y-4">
            {Array.from({ length: printCopies }).map((_, index) => (
              <ScaledPreview key={index} width={RECEIPT_WIDTH_PX[format]}>
                <CreditStatementView
                  account={account}
                  sale={sale}
                  payments={payments ?? []}
                  format={format}
                  status={status}
                />
              </ScaledPreview>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

function CreditStatementView({
  account,
  sale,
  payments,
  format,
  status,
}: {
  account: CreditAccount;
  sale?: Sale;
  payments: CreditPayment[];
  format: ReceiptFormat;
  status: 'paid_off' | 'overdue' | 'partial';
}) {
  const { settings } = useAuth();
  const fontSize = format === 'invoice_a4' ? 12.5 : format === 'thermal_80mm' ? 12 : 10.5;
  const print = { ...DEFAULT_PRINT_SETTINGS, ...(settings.print ?? {}) };
  const containerStyle: React.CSSProperties = {
    fontSize,
    padding: format === 'invoice_a4' ? '10mm' : '4mm',
    color: '#000',
    background: '#fff',
  };
  const divider = <div style={{ borderTop: '1px dashed #000', margin: '5px 0' }} />;
  const line = (label: string, value: string, bold = false) => (
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontWeight: bold ? 'bold' : 'normal' }}>
      <span>{label}</span>
      <span style={{ whiteSpace: 'nowrap' }}>{value}</span>
    </div>
  );

  return (
    <div
      className={`receipt ${format === 'thermal_80mm' ? 'receipt-80' : ''} ${format === 'invoice_a4' ? 'invoice-a4' : ''}`}
      style={containerStyle}
    >
      <StoreHeader
        store={settings}
        print={print}
        format={format}
        fontSize={fontSize}
        subheading="INSTALLMENT STATEMENT"
      />
      {divider}
      <div>Customer: {account.customer_name}</div>
      <div>Phone: {account.customer_phone}</div>
      {sale && <div>Receipt: {sale.receipt_no}</div>}
      <div>Opened: {formatDateTime(account.created_at)}</div>
      {divider}
      {line('Total', formatCurrency(account.total_amount, settings))}
      {line('Paid upfront', formatCurrency(account.down_payment_amount, settings))}
      {account.waived_amount > 0 && line('Waived', formatCurrency(account.waived_amount, settings))}
      {(payments ?? []).map((payment, index) => (
        <div key={payment.id}>
          {line(
            `${index + 1}. ${formatDate(payment.created_at)} (${payment.method})`,
            formatCurrency(payment.amount, settings),
          )}
        </div>
      ))}
      {divider}
      {line('BALANCE', formatCurrency(account.remaining_balance, settings), true)}
      {line('Plan', account.installment_plan)}
      {line('Due date', formatDate(account.due_date))}
      {line('Status', status === 'paid_off' ? 'PAID OFF' : status === 'overdue' ? 'OVERDUE' : 'ACTIVE', true)}
      {divider}
      {sale && sale.items.length > 0 && (
        <>
          <div style={{ fontWeight: 'bold' }}>Items</div>
          {sale.items.map((item) => (
            <div key={item.entity_id} style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
              <span>
                {item.name}
                {item.type === 'serialized' ? ` (${item.serial_or_sku})` : ''}
              </span>
              <span style={{ whiteSpace: 'nowrap' }}>{formatCurrency(item.unit_price * item.qty, settings)}</span>
            </div>
          ))}
          {divider}
        </>
      )}
      {settings.warranty_terms && <div>{settings.warranty_terms}</div>}
      <div style={{ textAlign: 'center', marginTop: 3 }}>{settings.receipt_footer || 'Powered by UchPOS'}</div>
      <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 32 }}>
        <div style={{ width: 180, borderTop: '1px solid #000', paddingTop: 2, textAlign: 'center' }}>
          Customer signature
        </div>
        <div style={{ width: 180, borderTop: '1px solid #000', paddingTop: 2, textAlign: 'center' }}>
          Authorised by
        </div>
      </div>
    </div>
  );
}
