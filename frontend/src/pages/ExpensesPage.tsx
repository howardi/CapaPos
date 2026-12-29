import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import * as XLSX from 'xlsx';
import { FileSpreadsheet, Pencil, Plus, Receipt, Search, Trash2 } from 'lucide-react';
import { db, createExpense, deleteExpense, logAudit, updateExpense } from '../db/dexie';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { EmptyState } from '../components/EmptyState';
import { Modal } from '../components/Modal';
import { ResponsiveTable, type Column } from '../components/ResponsiveTable';
import { formatCurrency } from '../utils/currency';
import { formatDate, localDateKey } from '../lib/utils';
import { EXPENSE_PAYMENT_METHODS, expensePaymentLabel, type ExpensePaymentMethod } from '../lib/types';
import type { Expense } from '../lib/types';

const CATEGORY_SUGGESTIONS = [
  'Rent',
  'Salaries',
  'Utilities',
  'Transport',
  'Marketing',
  'Supplies',
  'Repairs & Maintenance',
  'Bank Charges',
  'Other',
];

/** One tender colour per method, so the badge in the table and the dropdown in the form agree. */
const METHOD_BADGE_STYLES: Record<string, string> = {
  cash: 'bg-emerald-500/15 text-emerald-300',
  bank_transfer: 'bg-sky-500/15 text-sky-300',
  pos_card: 'bg-violet-500/15 text-violet-300',
  other: 'bg-amber-500/15 text-amber-300',
  unspecified: 'bg-navy-700 text-slate-400',
};

function methodBadgeClass(method?: ExpensePaymentMethod) {
  return METHOD_BADGE_STYLES[method ?? 'unspecified'] ?? METHOD_BADGE_STYLES.other;
}

function MethodBadge({ method }: { method?: ExpensePaymentMethod }) {
  return <span className={`badge ${methodBadgeClass(method)}`}>{expensePaymentLabel(method)}</span>;
}

type ExpenseForm = {
  category: string;
  amount: string;
  date: string;
  note: string;
  /** Empty means "not recorded", which only ever happens when editing an expense made before this field. */
  payment_method: ExpensePaymentMethod | '';
};

function emptyForm(date: string): ExpenseForm {
  return { category: '', amount: '', date, note: '', payment_method: 'cash' };
}

export function ExpensesPage() {
  const { user, settings } = useAuth();
  const { toast } = useToast();
  const today = localDateKey();
  const [month, setMonth] = useState(today.slice(0, 7));
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('All');
  const [methodFilter, setMethodFilter] = useState('All');
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<Expense | null>(null);
  const [deleting, setDeleting] = useState<Expense | null>(null);
  const [form, setForm] = useState(() => emptyForm(today));
  const [saving, setSaving] = useState(false);

  const expenses = useLiveQuery(() => db.expenses.orderBy('date').reverse().toArray(), [], []);

  const categories = useMemo(
    () => Array.from(new Set((expenses ?? []).filter((e) => !e.deleted).map((e) => e.category).filter(Boolean))).sort(),
    [expenses],
  );

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return (expenses ?? []).filter(
      (e) =>
        !e.deleted &&
        e.date.startsWith(month) &&
        (categoryFilter === 'All' || e.category === categoryFilter) &&
        (methodFilter === 'All' || (e.payment_method ?? 'none') === methodFilter) &&
        (!term || e.category.toLowerCase().includes(term) || e.note.toLowerCase().includes(term)),
    );
  }, [expenses, month, search, categoryFilter, methodFilter]);

  const monthTotal = filtered.reduce((sum, e) => sum + e.amount, 0);

  const byCategory = useMemo(() => {
    const map = new Map<string, number>();
    for (const e of filtered) map.set(e.category, (map.get(e.category) ?? 0) + e.amount);
    return Array.from(map.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5);
  }, [filtered]);

  function openCreate() {
    setForm(emptyForm(today));
    setCreating(true);
  }

  function openEdit(expense: Expense) {
    setForm({
      category: expense.category,
      amount: String(expense.amount),
      date: expense.date,
      note: expense.note,
      // Left blank rather than guessed at, so saving an old record cannot invent a tender for it.
      payment_method: expense.payment_method ?? '',
    });
    setEditing(expense);
  }

  async function save() {
    const category = form.category.trim();
    const amount = Number(form.amount);
    const paymentMethod = form.payment_method || undefined;
    if (!category) {
      toast('error', 'Category is required');
      return;
    }
    if (!Number.isFinite(amount) || amount <= 0) {
      toast('error', 'Amount must be a positive number');
      return;
    }
    setSaving(true);
    try {
      if (editing) {
        await updateExpense(editing.id, {
          category,
          amount,
          date: form.date || today,
          note: form.note.trim(),
          payment_method: paymentMethod,
        });
        await logAudit({
          action: 'expense_updated',
          entity_type: 'expense',
          entity_id: editing.id,
          before: { amount: editing.amount, category: editing.category, payment_method: editing.payment_method },
          after: { amount, category, payment_method: paymentMethod },
          actorId: user!.id,
          actorName: user!.display_name,
        });
        toast('success', 'Expense updated');
      } else {
        const created = await createExpense({
          category,
          amount,
          note: form.note.trim(),
          date: form.date || today,
          paymentMethod,
          branchId: settings.branch_id,
          actorId: user!.id,
          actorName: user!.display_name,
        });
        await logAudit({
          action: 'expense_created',
          entity_type: 'expense',
          entity_id: created.id,
          after: { amount, category },
          actorId: user!.id,
          actorName: user!.display_name,
        });
        toast('success', 'Expense recorded');
      }
      setCreating(false);
      setEditing(null);
    } finally {
      setSaving(false);
    }
  }

  async function confirmDelete() {
    if (!deleting) return;
    await deleteExpense(deleting.id);
    await logAudit({
      action: 'expense_deleted',
      entity_type: 'expense',
      entity_id: deleting.id,
      before: { amount: deleting.amount, category: deleting.category },
      actorId: user!.id,
      actorName: user!.display_name,
    });
    toast('success', 'Expense deleted');
    setDeleting(null);
  }

  function exportExcel() {
    const data = filtered.map((e) => ({
      Date: e.date,
      Category: e.category,
      'Payment Method': expensePaymentLabel(e.payment_method),
      Note: e.note,
      Amount: e.amount,
      'Recorded By': e.created_by_name ?? '',
      Created: formatDate(e.created_at),
    }));
    const worksheet = XLSX.utils.json_to_sheet(data);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, 'Expenses');
    XLSX.writeFile(workbook, `expenses-${month}.xlsx`);
    toast('success', 'Expenses exported to Excel');
  }

  const columns: Column<Expense>[] = [
    { key: 'date', header: 'Date', nowrap: true, render: (e) => <span className="text-xs text-slate-300">{e.date}</span> },
    { key: 'category', header: 'Category', render: (e) => e.category },
    { key: 'method', header: 'Paid With', nowrap: true, render: (e) => <MethodBadge method={e.payment_method} /> },
    { key: 'note', header: 'Note', render: (e) => <span className="text-xs text-slate-400">{e.note || '—'}</span> },
    { key: 'by', header: 'Recorded By', render: (e) => e.created_by_name ?? '—' },
    {
      key: 'amount',
      header: 'Amount',
      align: 'right' as const,
      nowrap: true,
      render: (e) => <span className="font-semibold text-slate-100">{formatCurrency(e.amount, settings)}</span>,
    },
    {
      key: 'actions',
      header: '',
      align: 'right' as const,
      nowrap: true,
      render: (e) => (
        <div className="flex justify-end gap-1">
          <button className="btn-ghost !px-2 text-xs" onClick={() => openEdit(e)} aria-label={`Edit ${e.category}`}>
            <Pencil className="h-3.5 w-3.5" />
          </button>
          <button
            className="btn-ghost !px-2 text-xs text-red-300"
            onClick={() => setDeleting(e)}
            aria-label={`Delete ${e.category}`}
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="card p-4">
          <div className="text-[11px] font-medium uppercase tracking-wide text-slate-500">Month Expenses</div>
          <div className="mt-1 text-lg font-bold text-slate-100">{formatCurrency(monthTotal, settings)}</div>
        </div>
        <div className="card p-4">
          <div className="text-[11px] font-medium uppercase tracking-wide text-slate-500">Entries</div>
          <div className="mt-1 text-lg font-bold text-slate-100">{filtered.length}</div>
        </div>
        <div className="card col-span-2 p-4">
          <div className="text-[11px] font-medium uppercase tracking-wide text-slate-500">Top Categories</div>
          {byCategory.length === 0 ? (
            <div className="mt-1 text-sm text-slate-500">No expenses in this period.</div>
          ) : (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {byCategory.map(([category, total]) => (
                <span key={category} className="badge bg-navy-700 text-slate-300">
                  {category}: <span className="font-semibold text-slate-100">{formatCurrency(total, settings)}</span>
                </span>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="card flex flex-wrap items-end gap-3 p-4">
        <div>
          <label className="label">Month</label>
          <input type="month" className="input w-40" value={month} onChange={(e) => setMonth(e.target.value)} />
        </div>
        <div>
          <label className="label">Category</label>
          <select className="input w-44" value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)}>
            <option value="All">All categories</option>
            {categories.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="label">Paid with</label>
          <select className="input w-40" value={methodFilter} onChange={(e) => setMethodFilter(e.target.value)}>
            <option value="All">All methods</option>
            {EXPENSE_PAYMENT_METHODS.map((m) => (
              <option key={m.value} value={m.value}>
                {m.label}
              </option>
            ))}
            <option value="none">Not recorded</option>
          </select>
        </div>
        <div className="min-w-[180px] flex-1">
          <label className="label">Search</label>
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
            <input
              className="input w-full pl-8"
              placeholder="Search notes or categories…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
        </div>
        <div className="hidden flex-1 sm:block" />
        <button className="btn-secondary" onClick={exportExcel} disabled={filtered.length === 0}>
          <FileSpreadsheet className="h-4 w-4" /> Export Excel
        </button>
        <button className="btn-primary" onClick={openCreate}>
          <Plus className="h-4 w-4" /> New Expense
        </button>
      </div>

      <div className="card p-4">
        {filtered.length === 0 ? (
          <EmptyState
            icon={Receipt}
            title="No expenses for this period"
            description="Record rent, salaries, utilities and other running costs to see your true net profit."
            action={
              <button className="btn-primary" onClick={openCreate}>
                <Plus className="h-4 w-4" /> Record an expense
              </button>
            }
          />
        ) : (
          <ResponsiveTable
            data={filtered}
            columns={columns}
            rowKey={(e) => e.id}
            minWidth="780px"
            mobileCard={(e) => (
              <div className="space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-sm font-semibold text-slate-200">{e.category}</div>
                    <div className="text-[10px] text-slate-500">{e.date}</div>
                  </div>
                  <span className="text-sm font-semibold text-slate-100">{formatCurrency(e.amount, settings)}</span>
                </div>
                {e.note && <div className="text-xs text-slate-400">{e.note}</div>}
                <MethodBadge method={e.payment_method} />
                <div className="flex gap-2">
                  <button className="btn-secondary flex-1 text-xs" onClick={() => openEdit(e)}>
                    <Pencil className="h-3.5 w-3.5" /> Edit
                  </button>
                  <button className="btn-secondary flex-1 text-xs text-red-300" onClick={() => setDeleting(e)}>
                    <Trash2 className="h-3.5 w-3.5" /> Delete
                  </button>
                </div>
              </div>
            )}
          />
        )}
      </div>

      <Modal
        open={creating || editing !== null}
        onClose={() => {
          setCreating(false);
          setEditing(null);
        }}
        title={editing ? 'Edit Expense' : 'Record Expense'}
        footer={
          <div className="flex justify-end gap-2">
            <button
              className="btn-secondary"
              onClick={() => {
                setCreating(false);
                setEditing(null);
              }}
            >
              Cancel
            </button>
            <button className="btn-primary" onClick={() => void save()} disabled={saving}>
              {editing ? 'Save Changes' : 'Record Expense'}
            </button>
          </div>
        }
      >
        <div className="space-y-4">
          <div>
            <label className="label">Category</label>
            <input
              className="input w-full"
              list="expense-categories"
              placeholder="e.g. Rent, Salaries…"
              value={form.category}
              onChange={(e) => setForm({ ...form, category: e.target.value })}
            />
            <datalist id="expense-categories">
              {CATEGORY_SUGGESTIONS.map((c) => (
                <option key={c} value={c} />
              ))}
            </datalist>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="label">Amount</label>
              <input
                type="number"
                min="0"
                step="0.01"
                className="input w-full"
                placeholder="0.00"
                value={form.amount}
                onChange={(e) => setForm({ ...form, amount: e.target.value })}
              />
            </div>
            <div>
              <label className="label">Date</label>
              <input
                type="date"
                className="input w-full"
                value={form.date}
                onChange={(e) => setForm({ ...form, date: e.target.value })}
              />
            </div>
          </div>
          <div>
            <label className="label">Paid with</label>
            <select
              className="input w-full"
              value={form.payment_method}
              onChange={(e) => setForm({ ...form, payment_method: e.target.value as ExpenseForm['payment_method'] })}
            >
              {editing && !editing.payment_method && <option value="">Not recorded</option>}
              {EXPENSE_PAYMENT_METHODS.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label}
                </option>
              ))}
            </select>
            <p className="mt-1 text-[11px] text-slate-500">
              This is how the money left the shop, and it is what splits Money Out in Accounting.
            </p>
          </div>
          <div>
            <label className="label">Note (optional)</label>
            <textarea
              className="input w-full"
              rows={2}
              placeholder="What was this for?"
              value={form.note}
              onChange={(e) => setForm({ ...form, note: e.target.value })}
            />
          </div>
        </div>
      </Modal>

      <Modal
        open={deleting !== null}
        onClose={() => setDeleting(null)}
        title="Delete expense?"
        footer={
          <div className="flex justify-end gap-2">
            <button className="btn-secondary" onClick={() => setDeleting(null)}>
              Cancel
            </button>
            <button className="btn-danger" onClick={() => void confirmDelete()}>
              <Trash2 className="h-4 w-4" /> Delete
            </button>
          </div>
        }
      >
        {deleting && (
          <p className="text-sm text-slate-300">
            Delete <span className="font-semibold">{deleting.category}</span> of{' '}
            <span className="font-semibold">{formatCurrency(deleting.amount, settings)}</span> recorded on{' '}
            {deleting.date}? It will be removed from profit reports on all devices.
          </p>
        )}
      </Modal>
    </div>
  );
}