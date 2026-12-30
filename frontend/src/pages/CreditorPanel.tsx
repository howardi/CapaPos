import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Banknote, GitCompareArrows, Landmark, Plus, Scale } from 'lucide-react';
import {
  addManualCreditor,
  db,
  listCreditorPayments,
  partyKey,
  recordCreditorPayment,
  recordVendorCreditPayment,
  type PartyBalance,
} from '../db/dexie';
import { round2 } from '../lib/money';
import { addDaysIso, formatDate, localDateKey } from '../lib/utils';
import { phonePlaceholder } from '../lib/whatsapp';
import { formatCurrency } from '../utils/currency';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { Modal } from '../components/Modal';
import { ResponsiveTable, type Column } from '../components/ResponsiveTable';

const SOURCE_LABEL: Record<PartyBalance['source'], string> = {
  purchase_order: 'Purchase order',
  vendor_credit: 'Vendor credit',
};

const SOURCE_BADGE: Record<PartyBalance['source'], string> = {
  purchase_order: 'bg-sky-500/15 text-sky-300',
  vendor_credit: 'bg-purple-500/15 text-purple-300',
};

function matchesQuery(row: PartyBalance, needle: string): boolean {
  if (!needle) return true;
  const text = needle.trim().toLowerCase();
  return (
    row.party_name.toLowerCase().includes(text) ||
    row.party_phone.includes(text) ||
    row.reference.toLowerCase().includes(text)
  );
}

/* ---------------------------------- creditors / payables ---------------------------------- */

export function CreditorsPanel({ balances }: { balances: PartyBalance[] }) {
  const { user, settings } = useAuth();
  const { toast } = useToast();
  const isManager = user!.role !== 'cashier';
  const [query, setQuery] = useState('');
  const [branch, setBranch] = useState('');
  const [paying, setPaying] = useState<PartyBalance | null>(null);
  const [adding, setAdding] = useState(false);

  const payableRows = useMemo(() => balances.filter((row) => row.direction === 'payable'), [balances]);
  const branches = useMemo(() => {
    const set = new Set<string>();
    for (const row of payableRows) set.add(row.branch_id);
    return [...set].sort();
  }, [payableRows]);
  const rows = useMemo(
    () => payableRows.filter((row) => (!branch || row.branch_id === branch) && matchesQuery(row, query)),
    [payableRows, branch, query],
  );
  const totalOwed = round2(rows.reduce((sum, row) => sum + row.amount, 0));
  const creditorCount = useMemo(
    () => new Set(rows.map((row) => partyKey(row.party_name, row.party_phone))).size,
    [rows],
  );

  const columns: Column<PartyBalance>[] = [
    {
      key: 'creditor',
      header: 'Creditor',
      render: (row) => (
        <div>
          <div className="font-medium text-slate-200">{row.party_name}</div>
          {row.party_phone && <div className="text-[11px] text-slate-500">{row.party_phone}</div>}
        </div>
      ),
    },
    {
      key: 'bill',
      header: 'Bill',
      render: (row) => (
        <div className="space-y-1">
          <div className="text-xs text-slate-300">{row.reference}</div>
          <span className={`badge ${SOURCE_BADGE[row.source]}`}>{SOURCE_LABEL[row.source]}</span>
        </div>
      ),
    },
    { key: 'branch', header: 'Branch', nowrap: true, render: (row) => <span className="text-xs">{row.branch_id}</span> },
    {
      key: 'total',
      header: 'Bill total',
      align: 'right' as const,
      nowrap: true,
      render: (row) => formatCurrency(row.bill_total, settings),
    },
    {
      key: 'paid',
      header: 'Settled',
      align: 'right' as const,
      nowrap: true,
      render: (row) => <span className="text-slate-400">{formatCurrency(row.paid_so_far, settings)}</span>,
    },
    {
      key: 'owed',
      header: 'Balance owed',
      align: 'right' as const,
      nowrap: true,
      render: (row) => <span className="font-semibold text-red-300">{formatCurrency(row.amount, settings)}</span>,
    },
    {
      key: 'date',
      header: 'Billed',
      nowrap: true,
      render: (row) => (
        <div className="text-xs text-slate-400">
          <div>{formatDate(row.created_at)}</div>
          {row.due_date && <div className="text-[10px] text-slate-500">due {formatDate(row.due_date)}</div>}
        </div>
      ),
    },
    {
      key: 'actions',
      header: '',
      align: 'right' as const,
      nowrap: true,
      render: (row) =>
        isManager ? (
          <button className="btn-primary !px-2.5 !py-1 text-xs" onClick={() => setPaying(row)}>
            <Banknote className="h-3.5 w-3.5" /> Pay
          </button>
        ) : (
          <span className="text-[11px] text-slate-500">Ask a manager to settle</span>
        ),
    },
  ];

  return (
    <div className="space-y-4">
      <div className="card flex flex-wrap items-end gap-3 p-3.5">
        <div className="min-w-[180px] flex-1">
          <label className="label" htmlFor="creditor-search">
            Search creditor
          </label>
          <input
            id="creditor-search"
            className="input"
            placeholder="Name, phone or PO number"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <div className="w-full sm:w-40">
          <label className="label" htmlFor="creditor-branch">
            Branch
          </label>
          <select id="creditor-branch" className="input" value={branch} onChange={(e) => setBranch(e.target.value)}>
            <option value="">All branches</option>
            {branches.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </div>
        <div className="rounded-lg bg-navy-800 px-3 py-2 text-xs text-slate-400">
          <Landmark className="mr-1.5 inline h-3.5 w-3.5 text-red-300" />
          {creditorCount} creditor{creditorCount === 1 ? '' : 's'} ·{' '}
          <span className="font-semibold text-red-300">{formatCurrency(totalOwed, settings)}</span>
        </div>
      </div>

      <div className="card">
        <div className="flex flex-wrap items-end justify-between gap-3 border-b border-navy-700 p-4">
          <div>
            <h2 className="text-sm font-semibold text-slate-200">Who we owe</h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Unsettled purchase orders plus vendor credits where the shop holds less than the dealer does. Payments
              record offline and queue for sync.
            </p>
          </div>
          {isManager && (
            <button className="btn-primary" onClick={() => setAdding(true)}>
              <Plus className="h-4 w-4" /> Add Creditor (We Owe)
            </button>
          )}
        </div>
        <ResponsiveTable
          data={rows}
          columns={columns}
          rowKey={(row) => `${row.source}:${row.id}`}
          minWidth="900px"
          emptyState={
            <p className="px-3 py-10 text-center text-xs text-slate-500">
              {payableRows.length === 0
                ? 'Nothing owed yet. Add a creditor with the button above, raise a purchase order in Suppliers & POs, or record items a dealer collected.'
                : 'Adjust the search or branch filter to see the other payables.'}
            </p>
          }
          mobileCard={(row) => (
            <div className="space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="font-medium text-slate-200">{row.party_name}</div>
                  {row.party_phone && <div className="text-[11px] text-slate-500">{row.party_phone}</div>}
                </div>
                <span className={`badge shrink-0 ${SOURCE_BADGE[row.source]}`}>{SOURCE_LABEL[row.source]}</span>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <div className="text-[10px] text-slate-500">Bill</div>
                  <div className="text-xs text-slate-300">{row.reference}</div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-500">Settled</div>
                  <div className="text-xs text-slate-300">{formatCurrency(row.paid_so_far, settings)}</div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-500">Owed</div>
                  <div className="text-xs font-semibold text-red-300">{formatCurrency(row.amount, settings)}</div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-500">Branch</div>
                  <div className="text-xs text-slate-300">{row.branch_id}</div>
                </div>
                <div className="col-span-2">
                  <div className="text-[10px] text-slate-500">{row.due_date ? 'Due' : 'Billed'}</div>
                  <div className="text-xs text-slate-300">{formatDate(row.due_date || row.created_at)}</div>
                </div>
              </div>
              <div className="flex flex-wrap justify-end gap-2 border-t border-navy-700 pt-2">
                {isManager ? (
                  <button className="btn-primary !px-3 !py-1.5 text-xs" onClick={() => setPaying(row)}>
                    <Banknote className="h-3.5 w-3.5" /> Pay creditor
                  </button>
                ) : (
                  <span className="text-[11px] text-slate-500">Ask a manager to settle</span>
                )}
              </div>
            </div>
          )}
        />
      </div>

      {adding && (
        <AddCreditorModal
          onClose={() => setAdding(false)}
          onSaved={(message) => {
            setAdding(false);
            toast('success', message);
          }}
        />
      )}
      {paying && (
        <PayCreditorModal
          row={paying}
          onClose={() => setPaying(null)}
          onSaved={(message) => {
            setPaying(null);
            toast('success', message);
          }}
        />
      )}
    </div>
  );
}

/* ---------------------------------- add a creditor by hand ---------------------------------- */

function AddCreditorModal({ onClose, onSaved }: { onClose: () => void; onSaved: (message: string) => void }) {
  const { user, settings } = useAuth();
  const suppliers = useLiveQuery(() => db.suppliers.orderBy('name').toArray(), [], []);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [phoneEdited, setPhoneEdited] = useState(false);
  const [amount, setAmount] = useState('');
  const [dueDate, setDueDate] = useState(() => addDaysIso(localDateKey(), 30).slice(0, 10));
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);

  const value = round2(Number(amount) || 0);

  function pickName(next: string) {
    setName(next);
    if (phoneEdited) return;
    const key = next.trim().toLowerCase();
    const hit = key ? (suppliers ?? []).find((s) => s.name.trim().toLowerCase() === key) : undefined;
    setPhone(hit?.phone ?? '');
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      const record = await addManualCreditor({
        vendorName: name,
        vendorPhone: phone,
        amount: value,
        dueDate,
        notes,
        actorId: user!.id,
        actorName: user!.display_name,
        branchId: settings.branch_id,
      });
      onSaved(`Owed ${record.vendor_name} ${formatCurrency(Math.abs(record.net_balance), settings)}`);
    } catch (error) {
      alert(error instanceof Error ? error.message : 'Could not add the creditor');
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title="Add creditor — we owe"
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            form="add-creditor-form"
            className="btn-primary"
            disabled={busy || !name.trim() || !(value > 0)}
          >
            {busy ? 'Saving…' : 'Add creditor'}
          </button>
        </div>
      }
    >
      <form id="add-creditor-form" onSubmit={submit} className="space-y-3">
        <p className="rounded-lg bg-navy-800 px-3 py-2 text-xs text-slate-400">
          For money the shop already owes — goods taken on credit, a dealer balance from the old records, an
          invoice not yet paid. It joins payable and the two-way ledger at once, and settles with “Pay” like any
          other bill.
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label className="label" htmlFor="creditor-name">
              Supplier / person name *
            </label>
            <input
              id="creditor-name"
              className="input"
              list="creditor-known-suppliers"
              placeholder="Pick a supplier or type a name"
              autoFocus
              value={name}
              onChange={(e) => pickName(e.target.value)}
              required
            />
            <datalist id="creditor-known-suppliers">
              {(suppliers ?? []).map((supplier) => (
                <option key={supplier.id} value={supplier.name}>
                  {supplier.phone ?? ''}
                </option>
              ))}
            </datalist>
          </div>
          <div>
            <label className="label" htmlFor="creditor-phone">
              Phone (optional)
            </label>
            <input
              id="creditor-phone"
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
            <label className="label" htmlFor="creditor-amount">
              Amount we owe ({settings.currency_symbol || '₦'}) *
            </label>
            <input
              id="creditor-amount"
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
            <label className="label" htmlFor="creditor-due">
              Due date
            </label>
            <input
              id="creditor-due"
              type="date"
              className="input"
              value={dueDate}
              onChange={(e) => setDueDate(e.target.value)}
            />
          </div>
          <div className="sm:col-span-2">
            <label className="label" htmlFor="creditor-notes">
              Notes / bill ref
            </label>
            <input
              id="creditor-notes"
              className="input"
              placeholder="e.g. Invoice INV-221, goods collected 12 Nov"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
          </div>
        </div>
      </form>
    </Modal>
  );
}

/* ---------------------------------- pay creditor ---------------------------------- */

const PAYMENT_METHODS = ['Cash', 'Bank Transfer', 'POS'];

function PayCreditorModal({
  row,
  onClose,
  onSaved,
}: {
  row: PartyBalance;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const { user, settings } = useAuth();
  const isOrder = row.source === 'purchase_order';
  const [amount, setAmount] = useState(String(row.amount));
  const [method, setMethod] = useState(PAYMENT_METHODS[0]);
  const [reference, setReference] = useState('');
  const [paidOn, setPaidOn] = useState(localDateKey());
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  const history = useLiveQuery(
    () => (isOrder ? listCreditorPayments(row.id) : Promise.resolve([])),
    [row.id, isOrder],
    [],
  );
  const value = round2(Number(amount) || 0);
  const overPays = isOrder && value > round2(row.amount + 0.004);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!(value > 0) || busy) return;
    setBusy(true);
    try {
      if (isOrder) {
        await recordCreditorPayment({
          purchaseOrderId: row.id,
          amount: value,
          method,
          reference,
          paidOn,
          note,
          recordedBy: user!.id,
          recordedByName: user!.display_name,
          branchId: settings.branch_id,
        });
      } else {
        await recordVendorCreditPayment({
          vendorCreditId: row.id,
          amount: value,
          direction: 'we_paid_them',
          method,
          reference: [reference, note].filter(Boolean).join(' — ') || undefined,
          recordedBy: user!.id,
          recordedByName: user!.display_name,
          branchId: settings.branch_id,
        });
      }
      onSaved(`Paid ${row.party_name} ${formatCurrency(value, settings)}`);
    } catch (error) {
      // The balance is recomputed locally before writing, so a stale row is the usual cause.
      alert(error instanceof Error ? error.message : 'Could not record the payment');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={`Pay ${row.party_name}`}
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            form="pay-creditor-form"
            className="btn-primary"
            disabled={busy || !(value > 0) || overPays}
          >
            {busy ? 'Saving…' : 'Record payment'}
          </button>
        </div>
      }
    >
      <form id="pay-creditor-form" onSubmit={submit} className="space-y-3">
        <div className="rounded-lg bg-navy-800 px-3 py-2 text-xs text-slate-400">
          {row.reference} · {row.branch_id} · outstanding{' '}
          <span className="font-semibold text-red-300">{formatCurrency(row.amount, settings)}</span>
          {!isOrder && (
            <div className="mt-1 text-[11px] text-slate-500">
              Settling a vendor credit updates the two-way item balance for this dealer.
            </div>
          )}
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label className="label" htmlFor="pay-amount">
              Amount *
            </label>
            <input
              id="pay-amount"
              type="number"
              min={0}
              step={0.01}
              className="input"
              autoFocus
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              required
            />
            {overPays && (
              <p className="mt-1 text-[11px] text-red-300">
                Cannot exceed the outstanding balance of {formatCurrency(row.amount, settings)}.
              </p>
            )}
          </div>
          <div>
            <label className="label" htmlFor="pay-method">
              Payment method
            </label>
            <select id="pay-method" className="input" value={method} onChange={(e) => setMethod(e.target.value)}>
              {PAYMENT_METHODS.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="pay-reference">
              Reference
            </label>
            <input
              id="pay-reference"
              className="input"
              placeholder="e.g. transfer receipt 4471"
              value={reference}
              onChange={(e) => setReference(e.target.value)}
            />
          </div>
          {isOrder && (
            <div>
              <label className="label" htmlFor="pay-date">
                Payment date
              </label>
              <input
                id="pay-date"
                type="date"
                className="input"
                value={paidOn}
                onChange={(e) => setPaidOn(e.target.value)}
              />
            </div>
          )}
        </div>
        <div>
          <label className="label" htmlFor="pay-note">
            Note
          </label>
          <input
            id="pay-note"
            className="input"
            placeholder="Optional — what this settlement covered"
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
        </div>

        {isOrder && (history?.length ?? 0) > 0 && (
          <div className="rounded-lg border border-navy-700 p-3">
            <div className="mb-1.5 text-[11px] uppercase tracking-wide text-slate-500">Settlement history</div>
            <ul className="space-y-1 text-xs">
              {history!.map((payment) => (
                <li key={payment.id} className="flex flex-wrap items-center gap-2">
                  <span className="text-slate-300">{formatDate(payment.paid_on)}</span>
                  <span className="font-medium text-slate-200">{formatCurrency(payment.amount, settings)}</span>
                  <span className="badge bg-navy-700 text-slate-300">{payment.method}</span>
                  {payment.reference && <span className="text-slate-500">{payment.reference}</span>}
                </li>
              ))}
            </ul>
          </div>
        )}
      </form>
    </Modal>
  );
}

/* ---------------------------------- two-way ledger ---------------------------------- */

interface PartyLedgerRow {
  key: string;
  name: string;
  phone: string;
  receivable: number;
  payable: number;
  net: number;
  bills: number;
  sources: string;
  branches: string;
}

const SIDE_FILTERS = [
  { value: 'all', label: 'All counterparties' },
  { value: 'both', label: 'Both directions' },
  { value: 'receivable', label: 'They owe us' },
  { value: 'payable', label: 'We owe them' },
];

export function TwoWayLedgerPanel({ balances }: { balances: PartyBalance[] }) {
  const { settings } = useAuth();
  const [query, setQuery] = useState('');
  const [side, setSide] = useState('all');

  const ledger = useMemo<PartyLedgerRow[]>(() => {
    const map = new Map<string, PartyLedgerRow>();
    const sourceSets = new Map<string, Set<string>>();
    const branchSets = new Map<string, Set<string>>();
    for (const row of balances) {
      const key = partyKey(row.party_name, row.party_phone);
      const current =
        map.get(key) ??
        ({
          key,
          name: row.party_name,
          phone: row.party_phone,
          receivable: 0,
          payable: 0,
          net: 0,
          bills: 0,
          sources: '',
          branches: '',
        } satisfies PartyLedgerRow);
      if (row.direction === 'receivable') current.receivable = round2(current.receivable + row.amount);
      else current.payable = round2(current.payable + row.amount);
      current.bills += 1;
      map.set(key, current);
      const sources = sourceSets.get(key) ?? new Set<string>();
      sources.add(SOURCE_LABEL[row.source]);
      sourceSets.set(key, sources);
      const branches = branchSets.get(key) ?? new Set<string>();
      branches.add(row.branch_id);
      branchSets.set(key, branches);
    }
    return [...map.values()]
      .map((entry) => ({
        ...entry,
        net: round2(entry.receivable - entry.payable),
        sources: [...(sourceSets.get(entry.key) ?? [])].join(' · '),
        branches: [...(branchSets.get(entry.key) ?? [])].sort().join(', '),
      }))
      .filter((entry) => entry.receivable > 0 || entry.payable > 0)
      .sort((a, b) => Math.abs(b.net) - Math.abs(a.net));
  }, [balances]);

  const rows = useMemo(
    () =>
      ledger.filter((entry) => {
        if (side === 'both' && !(entry.receivable > 0 && entry.payable > 0)) return false;
        if (side === 'receivable' && entry.receivable <= 0) return false;
        if (side === 'payable' && entry.payable <= 0) return false;
        if (!query) return true;
        const text = query.trim().toLowerCase();
        return entry.name.toLowerCase().includes(text) || entry.phone.includes(text);
      }),
    [ledger, side, query],
  );

  const twoWayCount = useMemo(
    () => ledger.filter((entry) => entry.receivable > 0 && entry.payable > 0).length,
    [ledger],
  );

  const columns: Column<PartyLedgerRow>[] = [
    {
      key: 'party',
      header: 'Counterparty',
      render: (row) => (
        <div>
          <div className="font-medium text-slate-200">{row.name}</div>
          {row.phone && <div className="text-[11px] text-slate-500">{row.phone}</div>}
        </div>
      ),
    },
    {
      key: 'activity',
      header: 'Open bills',
      render: (row) => (
        <div className="text-xs text-slate-400">
          <div>
            {row.bills} bill{row.bills === 1 ? '' : 's'} · {row.branches}
          </div>
          <div className="text-[10px] text-slate-500">{row.sources}</div>
        </div>
      ),
    },
    {
      key: 'receivable',
      header: 'They owe us',
      align: 'right' as const,
      nowrap: true,
      render: (row) =>
        row.receivable > 0 ? (
          <span className="text-emerald-300">{formatCurrency(row.receivable, settings)}</span>
        ) : (
          <span className="text-slate-600">—</span>
        ),
    },
    {
      key: 'payable',
      header: 'We owe them',
      align: 'right' as const,
      nowrap: true,
      render: (row) =>
        row.payable > 0 ? <span className="text-red-300">{formatCurrency(row.payable, settings)}</span> : (
          <span className="text-slate-600">—</span>
        ),
    },
    {
      key: 'net',
      header: 'Net position',
      align: 'right' as const,
      nowrap: true,
      render: (row) => (
        <span
          className={`font-semibold ${
            row.net > 0 ? 'text-emerald-300' : row.net < 0 ? 'text-red-300' : 'text-slate-300'
          }`}
        >
          {formatCurrency(row.net, settings)}
        </span>
      ),
    },
    {
      key: 'status',
      header: 'Standing',
      nowrap: true,
      render: (row) => {
        const settled = Math.abs(row.net) < 0.005;
        const twoSided = row.receivable > 0 && row.payable > 0;
        if (settled) return <span className="badge bg-emerald-500/15 text-emerald-300">square</span>;
        if (twoSided)
          return (
            <span className="badge bg-amber-500/15 text-amber-300">
              {row.net > 0 ? 'both ways, net owed to us' : 'both ways, we owe'}
            </span>
          );
        if (row.net > 0)
          return <span className="badge bg-emerald-500/15 text-emerald-300">they owe us</span>;
        return <span className="badge bg-red-500/15 text-red-300">we owe them</span>;
      },
    },
  ];

  return (
    <div className="space-y-4">
      <div className="card flex flex-wrap items-end gap-3 p-3.5">
        <div className="min-w-[180px] flex-1">
          <label className="label" htmlFor="ledger-search">
            Search counterparty
          </label>
          <input
            id="ledger-search"
            className="input"
            placeholder="Name or phone"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <div className="w-full sm:w-44">
          <label className="label" htmlFor="ledger-side">
            Show
          </label>
          <select id="ledger-side" className="input" value={side} onChange={(e) => setSide(e.target.value)}>
            {SIDE_FILTERS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
        <div className="rounded-lg bg-navy-800 px-3 py-2 text-xs text-slate-400">
          <GitCompareArrows className="mr-1.5 inline h-3.5 w-3.5 text-amber-300" />
          {twoWayCount} trading both ways
        </div>
      </div>

      <div className="card">
        <div className="border-b border-navy-700 p-4">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-200">
            <Scale className="h-4 w-4 text-slate-400" /> Two-way ledger
          </h2>
          <p className="mt-0.5 text-xs text-slate-500">
            Dealers and sub-dealers netted across everything they supply and collect, so one line shows who the shop
            really owes.
          </p>
        </div>
        <ResponsiveTable
          data={rows}
          columns={columns}
          rowKey={(row) => row.key}
          minWidth="880px"
          emptyState={
            <p className="px-3 py-10 text-center text-xs text-slate-500">
              {ledger.length === 0
                ? 'No open bills on either side yet. Purchase orders and vendor item records appear here automatically.'
                : 'No counterparty matches this filter.'}
            </p>
          }
          mobileCard={(row) => (
            <div className="space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="font-medium text-slate-200">{row.name}</div>
                  {row.phone && <div className="text-[11px] text-slate-500">{row.phone}</div>}
                </div>
                <span
                  className={`badge shrink-0 ${
                    Math.abs(row.net) < 0.005
                      ? 'bg-emerald-500/15 text-emerald-300'
                      : row.net > 0
                        ? 'bg-emerald-500/15 text-emerald-300'
                        : 'bg-red-500/15 text-red-300'
                  }`}
                >
                  {Math.abs(row.net) < 0.005 ? 'square' : row.net > 0 ? 'they owe us' : 'we owe'}
                </span>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <div className="text-[10px] text-slate-500">They owe us</div>
                  <div className="text-xs text-emerald-300">{formatCurrency(row.receivable, settings)}</div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-500">We owe them</div>
                  <div className="text-xs text-red-300">{formatCurrency(row.payable, settings)}</div>
                </div>
                <div>
                  <div className="text-[10px] text-slate-500">Net</div>
                  <div
                    className={`text-xs font-semibold ${
                      row.net > 0 ? 'text-emerald-300' : row.net < 0 ? 'text-red-300' : 'text-slate-300'
                    }`}
                  >
                    {formatCurrency(row.net, settings)}
                  </div>
                </div>
              </div>
              <div className="border-t border-navy-700 pt-2 text-[11px] text-slate-500">
                {row.bills} bill{row.bills === 1 ? '' : 's'} · {row.sources} · {row.branches}
              </div>
            </div>
          )}
        />
      </div>
    </div>
  );
}
