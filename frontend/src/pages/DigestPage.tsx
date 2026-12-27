import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  ArrowUpRight,
  CalendarClock,
  Check,
  Copy,
  MessageCircle,
  Package,
  Wallet,
} from 'lucide-react';
import { creditAccountDisplayStatus, db } from '../db/dexie';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { useLowStockAlerts } from '../lib/lowStock';
import { formatCurrency } from '../utils/currency';
import { formatDate, localDateKey } from '../lib/utils';
import {
  buildCreditReminderMessage,
  buildDailyDigestMessage,
  buildPickupReminderMessage,
  buildVendorReminderMessage,
  whatsappLink,
} from '../lib/whatsapp';
import type { CreditAccount, VendorCredit } from '../lib/types';

const dayOf = (iso?: string) => (iso ? localDateKey(new Date(iso)) : '');

export function DigestPage() {
  const { settings } = useAuth();
  const { toast } = useToast();
  const today = localDateKey();
  const [date, setDate] = useState(today);
  const [phoneDraft, setPhoneDraft] = useState('');
  const [copied, setCopied] = useState(false);
  const phone = phoneDraft || settings.phone || '';

  const sales = useLiveQuery(() => db.sales.toArray(), [], []);
  const tickets = useLiveQuery(() => db.repair_tickets.toArray(), [], []);
  const creditAccounts = useLiveQuery(() => db.credit_accounts.toArray(), [], []);
  const creditPayments = useLiveQuery(() => db.credit_payments.toArray(), [], []);
  const vendorCredits = useLiveQuery(() => db.vendor_credits.toArray(), [], []);
  const shifts = useLiveQuery(() => db.cash_drawer_shifts.toArray(), [], []);
  const expenses = useLiveQuery(() => db.expenses.toArray(), [], []);
  const alerts = useLowStockAlerts();

  const digest = useMemo(() => {
    const daySales = (sales ?? []).filter((s) => s.status === 'completed' && dayOf(s.created_at) === date);
    const revenue = daySales.reduce((sum, s) => sum + s.total, 0);
    const itemsSold = daySales.reduce((sum, s) => sum + s.items.reduce((n, i) => n + i.qty, 0), 0);
    const grossProfit = daySales.reduce(
      (sum, s) =>
        sum +
        s.items.reduce((acc, i) => acc + ((i.unit_price ?? 0) - (i.cost_price ?? 0)) * (i.qty ?? 0), 0) -
        (s.discount_amount ?? 0),
      0,
    );

    const dayTickets = (tickets ?? []).filter(
      (t) => t.status !== 'cancelled' && dayOf(t.created_at) === date,
    );
    const repairPartsCogs = dayTickets.reduce(
      (sum, t) => sum + (t.parts_used ?? []).reduce((acc, p) => acc + p.unit_cost * p.quantity, 0),
      0,
    );
    const allPayments = (tickets ?? []).flatMap((t) => t.payments ?? []);
    const dayPayments = allPayments.filter((p) => dayOf(p.created_at) === date);
    const repairCollected = dayPayments.reduce((sum, p) => sum + p.amount, 0);
    const repairCash = dayPayments.filter((p) => p.method === 'Cash').reduce((sum, p) => sum + p.amount, 0);

    const dayExpenses = (expenses ?? []).filter((e) => !e.deleted && e.date === date);
    const expenseTotal = dayExpenses.reduce((sum, e) => sum + e.amount, 0);
    const netProfit = grossProfit - repairPartsCogs - expenseTotal;

    const saleCash = daySales.reduce(
      (sum, s) => sum + s.payments.filter((p) => p.method === 'Cash').reduce((a, p) => a + p.amount, 0),
      0,
    );
    const creditCash = (creditPayments ?? [])
      .filter((p) => dayOf(p.created_at) === date && p.method === 'Cash')
      .reduce((sum, p) => sum + p.amount, 0);
    const refundsCash = (sales ?? [])
      .filter((s) => s.status === 'returned' && dayOf(s.returned_at ?? '') === date)
      .reduce(
        (sum, s) =>
          sum +
          (s.payments.some((p) => p.method === 'Cash')
            ? (s.returned_items ?? []).reduce((acc, i) => acc + i.refund_amount, 0)
            : 0),
        0,
      );
    const cashIn = saleCash + repairCash + creditCash;
    const cashOut = expenseTotal + refundsCash;

    const closedShifts = (shifts ?? []).filter((s) => s.status === 'closed' && dayOf(s.closed_at) === date);
    const drawerVariance = closedShifts.reduce((sum, s) => sum + s.variance, 0);
    const openDrawers = (shifts ?? []).filter((s) => s.status === 'open').length;

    const newCreditTaken = (creditAccounts ?? [])
      .filter((a) => dayOf(a.created_at) === date)
      .reduce((sum, a) => sum + Math.max(0, a.total_amount - a.down_payment_amount), 0);
    const overdueAccounts = (creditAccounts ?? [])
      .filter((a) => a.remaining_balance > 0 && creditAccountDisplayStatus(a) === 'overdue')
      .sort((a, b) => (a.due_date < b.due_date ? -1 : 1));
    const overdueTotal = overdueAccounts.reduce((sum, a) => sum + a.remaining_balance, 0);

    const openVendor = (vendorCredits ?? []).filter((v) => Math.abs(v.net_balance) >= 0.005);
    const vendorsOweUsList = openVendor
      .filter((v) => v.net_balance > 0)
      .sort((a, b) => b.net_balance - a.net_balance);
    const weOweVendorsList = openVendor
      .filter((v) => v.net_balance < 0)
      .sort((a, b) => a.net_balance - b.net_balance);

    const pickups = (tickets ?? [])
      .filter((t) => t.status === 'ready')
      .sort((a, b) => (a.updated_at < b.updated_at ? -1 : 1));

    return {
      date,
      revenue,
      transactions: daySales.length,
      itemsSold,
      grossProfit,
      repairPartsCogs,
      repairCollected,
      expenses: expenseTotal,
      netProfit,
      cashIn,
      cashOut,
      drawerVariance,
      openDrawers,
      newCreditTaken,
      overdueCount: overdueAccounts.length,
      overdueTotal,
      overdueAccounts,
      vendorsOweUsList,
      weOweVendorsList,
      vendorsOweUs: vendorsOweUsList.reduce((sum, v) => sum + v.net_balance, 0),
      weOweVendors: weOweVendorsList.reduce((sum, v) => sum + -v.net_balance, 0),
      pickups,
      pickupsWaiting: pickups.length,
      lowStockCount: alerts.length,
    };
  }, [sales, tickets, expenses, creditPayments, creditAccounts, vendorCredits, shifts, alerts, date]);

  const digestText = useMemo(
    () => buildDailyDigestMessage({ settings, data: digest }),
    [settings, digest],
  );
  const digestLink = phone ? whatsappLink(phone, digestText, settings) : '';

  async function copySummary() {
    try {
      await navigator.clipboard.writeText(digestText);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
      toast('success', 'Daily summary copied to clipboard');
    } catch {
      toast('error', 'Could not copy — select the text manually');
    }
  }

  const stats: { label: string; value: string; tone: string; hint?: string }[] = [
    { label: 'Revenue', value: formatCurrency(digest.revenue, settings), tone: 'text-slate-100' },
    { label: 'Gross Profit', value: formatCurrency(digest.grossProfit, settings), tone: 'text-emerald-300' },
    { label: 'Repairs Collected', value: formatCurrency(digest.repairCollected, settings), tone: 'text-sky-300' },
    { label: 'Expenses', value: formatCurrency(digest.expenses, settings), tone: 'text-amber-300' },
    {
      label: 'Net Profit',
      value: formatCurrency(digest.netProfit, settings),
      tone: digest.netProfit >= 0 ? 'text-emerald-300' : 'text-red-300',
      hint: 'after repair parts cost',
    },
    {
      label: 'Cash Position',
      value: `${formatCurrency(digest.cashIn, settings)} in · ${formatCurrency(digest.cashOut, settings)} out`,
      tone: 'text-slate-100',
    },
  ];

  return (
    <div className="space-y-4">
      <div className="card flex flex-wrap items-end justify-between gap-3 p-4">
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label className="label">Digest date</label>
            <input type="date" className="input w-44" value={date} onChange={(e) => setDate(e.target.value)} />
          </div>
          <div>
            <label className="label">Send summary to</label>
            <input
              className="input w-44"
              inputMode="tel"
              placeholder={settings.phone || 'Owner WhatsApp number'}
              value={phoneDraft}
              onChange={(e) => setPhoneDraft(e.target.value)}
            />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button className="btn-secondary !py-2 text-xs" onClick={() => void copySummary()}>
            {copied ? <Check className="h-4 w-4 text-emerald-400" /> : <Copy className="h-4 w-4" />}
            {copied ? 'Copied' : 'Copy summary'}
          </button>
          {digestLink ? (
            <a
              className="btn-primary !py-2 text-xs"
              href={digestLink}
              target="_blank"
              rel="noopener noreferrer"
            >
              <MessageCircle className="h-4 w-4" /> Send on WhatsApp
            </a>
          ) : (
            <span className="badge bg-amber-500/15 text-amber-300">Add a phone number to send</span>
          )}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
        {stats.map((stat) => (
          <div key={stat.label} className="card p-4">
            <div className="text-[11px] font-medium uppercase tracking-wide text-slate-500">{stat.label}</div>
            <div className={`mt-1 text-lg font-bold ${stat.tone}`}>{stat.value}</div>
            {stat.hint && <div className="text-[10px] text-slate-500">{stat.hint}</div>}
          </div>
        ))}
      </div>

      {digest.openDrawers > 0 && (
        <Link
          to="/shifts"
          className="flex items-center gap-3 rounded-lg border border-amber-500/40 bg-amber-950/40 px-4 py-3 text-sm text-amber-200"
        >
          <Wallet className="h-4 w-4 shrink-0" />
          {digest.openDrawers} cash drawer{digest.openDrawers === 1 ? '' : 's'} still open — reconcile before close of
          business.
          <ArrowUpRight className="ml-auto h-4 w-4" />
        </Link>
      )}

      <div className="grid gap-4 xl:grid-cols-2">
        <ReminderCard
          title="Overdue credit reminders"
          count={digest.overdueCount}
          total={digest.overdueTotal}
          emptyText="No installments are past their due date."
          link="/credit"
        >
          {digest.overdueAccounts.slice(0, 8).map((account: CreditAccount) => (
            <ReminderRow
              key={account.id}
              name={account.customer_name}
              meta={`${account.installment_plan} · due ${formatDate(account.due_date)} · ${daysLate(account.due_date)} days late`}
              amount={account.remaining_balance}
              href={whatsappLink(account.customer_phone, buildCreditReminderMessage({ settings, account }), settings)}
            />
          ))}
        </ReminderCard>

        <ReminderCard
          title="Vendors owing the shop"
          count={digest.vendorsOweUsList.length}
          total={digest.vendorsOweUs}
          emptyText="No vendor owes the shop money right now."
          link="/credit"
        >
          {digest.vendorsOweUsList.slice(0, 8).map((record: VendorCredit) => (
            <ReminderRow
              key={record.id}
              name={record.vendor_name}
              meta={
                record.due_date
                  ? `Agreed ${formatDate(record.due_date)} · ${daysLate(record.due_date)} days past`
                  : `Collected ${formatDate(record.date_collected)}`
              }
              amount={record.net_balance}
              href={whatsappLink(
                record.vendor_phone,
                buildVendorReminderMessage({
                  settings,
                  vendorName: record.vendor_name,
                  amount: record.net_balance,
                  dueDate: record.due_date,
                }),
                settings,
              )}
            />
          ))}
        </ReminderCard>

        <ReminderCard
          title="Repairs waiting for pickup"
          count={digest.pickups.length}
          emptyText="Nothing is sitting ready for collection."
          link="/repairs"
        >
          {digest.pickups.slice(0, 8).map((ticket) => (
            <ReminderRow
              key={ticket.id}
              name={ticket.customer_name}
              meta={`${ticket.model} · #${ticket.ticket_number} · ready since ${formatDate(ticket.updated_at)}`}
              amount={ticket.balance_due}
              href={whatsappLink(ticket.customer_phone, buildPickupReminderMessage({ settings, ticket }), settings)}
            />
          ))}
        </ReminderCard>

        <ReminderCard
          title="We owe suppliers"
          count={digest.weOweVendorsList.length}
          total={digest.weOweVendors}
          emptyText="No outstanding supplier balances to settle."
          link="/suppliers"
        >
          {digest.weOweVendorsList.slice(0, 8).map((record: VendorCredit) => (
            <ReminderRow
              key={record.id}
              name={record.vendor_name}
              meta={`${record.item_they_collected?.item_name ?? record.item_we_collected?.item_name ?? 'Account'} · collected ${formatDate(record.date_collected)}`}
              amount={-record.net_balance}
              href={whatsappLink(
                record.vendor_phone,
                `Hello ${record.vendor_name}, this is ${settings.store_name} confirming the ${formatCurrency(-record.net_balance, settings)} we owe you. When can we settle?`,
                settings,
              )}
            />
          ))}
        </ReminderCard>
      </div>

      <div className="card flex flex-wrap items-center justify-between gap-3 p-4">
        <div className="flex items-center gap-3">
          <Package className="h-5 w-5 text-emerald-400" />
          <div>
            <div className="text-sm font-semibold text-slate-200">
              {digest.lowStockCount} stock alert{digest.lowStockCount === 1 ? '' : 's'}
            </div>
            <div className="text-xs text-slate-500">
              New credit opened today: {formatCurrency(digest.newCreditTaken, settings)}
            </div>
          </div>
        </div>
        <Link to="/inventory?tab=lowstock" className="btn-secondary !py-1.5 text-xs">
          Review restock list
        </Link>
      </div>
    </div>
  );
}

function daysLate(dueDate: string): number {
  const due = new Date(dueDate).getTime();
  if (Number.isNaN(due)) return 0;
  return Math.max(0, Math.round((Date.now() - due) / 86_400_000));
}

function ReminderCard({
  title,
  count,
  total,
  emptyText,
  link,
  children,
}: {
  title: string;
  count: number;
  total?: number;
  emptyText: string;
  link: string;
  children: React.ReactNode;
}) {
  const { settings } = useAuth();
  return (
    <div className="card p-5">
      <div className="mb-3 flex items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-200">
            <CalendarClock className="h-4 w-4 text-emerald-400" /> {title}
          </h2>
          <p className="mt-0.5 text-xs text-slate-500">
            {count === 0
              ? 'Nothing to chase'
              : `${count} record${count === 1 ? '' : 's'}${total ? ` · ${formatCurrency(total, settings)}` : ''}`}
          </p>
        </div>
        <Link to={link} className="text-xs text-emerald-400 hover:text-emerald-300">
          Open
        </Link>
      </div>
      {count === 0 ? (
        <p className="rounded-lg border border-dashed border-navy-600 px-4 py-6 text-center text-xs text-slate-500">
          {emptyText}
        </p>
      ) : (
        <div className="space-y-2">{children}</div>
      )}
    </div>
  );
}

function ReminderRow({
  name,
  meta,
  amount,
  href,
}: {
  name: string;
  meta: string;
  amount: number;
  href: string;
}) {
  const { settings } = useAuth();
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-lg border border-navy-700 bg-navy-800/40 px-3 py-2.5">
      <div className="min-w-0 flex-1">
        <div className="truncate text-xs font-medium text-slate-200">{name}</div>
        <div className="truncate text-[11px] text-slate-500">{meta}</div>
      </div>
      <div className="text-xs font-semibold text-slate-100">
        {amount > 0 ? formatCurrency(amount, settings) : 'Settled'}
      </div>
      <a
        className="btn-secondary !px-3 !py-2 text-xs"
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={`Send WhatsApp reminder to ${name}`}
      >
        <MessageCircle className="h-4 w-4" /> Remind
      </a>
    </div>
  );
}
