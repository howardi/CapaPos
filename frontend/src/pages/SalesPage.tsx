import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import * as XLSX from 'xlsx';
import { Banknote, Ban, Bike, Check, ChevronDown, Download, Eye, FileSpreadsheet, Filter, History, ListOrdered, MessageCircle, PenLine, Plus, Printer, ReceiptText, RotateCcw, Search, Send, Settings2, Trash2, Truck, Archive, X } from 'lucide-react';
import { db, deleteRider, logAudit, returnSale, updateRider, updateSaleDelivery, voidSale, type RestockSpec } from '../db/dexie';
import { returnRefund } from '../lib/profitLoss';
import { round2 } from '../lib/money';
import { canDeleteRider, sortRiders } from '../lib/riders';
import { dispatchFeePayer, dispatchSplit, holdsMoney } from '../lib/deliveryPod';
import {
  NO_DELIVERY_FILTERS,
  archivableIds,
  archivableSelection,
  archiveQuestion,
  canArchive,
  dropArchived,
  filtersActive,
  isArchivable,
  pluralDeliveries,
  type DeliveryFilters,
} from '../lib/deliveryBulk';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { EmptyState } from '../components/EmptyState';
import { Modal } from '../components/Modal';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { RiderFormModal } from '../components/RiderModal';
import { ResponsiveTable, type Column } from '../components/ResponsiveTable';
import { ItemsCell } from '../components/ItemsCell';
import {
  allRowsOpen,
  bulkToggleLabel,
  itemSearchHaystack,
  multiItemKeys,
  toggleKey,
} from '../lib/orderItems';
import { collapseRepeatedBrand } from '../lib/deviceName';
import { isSigned, SaleSignatureButton } from '../components/SaleSignatureButton';
import { DeliveryPodModal } from '../components/DeliveryPodModal';
import { NotifyCustomerModal } from '../components/NotifyCustomerModal';
import { ReceiptModal } from '../components/ReceiptModal';
import { ManagerOverrideModal } from '../components/ManagerOverrideModal';
import { overrideTrail } from '../lib/managerOverride';
import { SendSigningLinkButton } from '../components/SendSigningLinkButton';
import { ItemImage } from '../components/ItemImage';
import type { CustomerType, DeliveryStatus, ManagerApproval, Product, ReturnedItem, Rider, Sale, SaleItem } from '../lib/types';
import {
  buildItemizedRows,
  filterItemizedRows,
  itemizedExportRows,
  summarizeItemizedRows,
  type ItemizedRow,
} from '../lib/itemizedSales';
import { ALL_CUSTOMER_TYPE_VALUES, customerTypeBadge, customerTypeLabel } from '../lib/customerTypes';
import { CustomerTypeChips } from './CustomersPage';
import { endOfDayIso, formatDateTime, localDateKey, startOfDayIso } from '../lib/utils';
import { formatCurrency } from '../utils/currency';
import { buildRiderDispatchMessage, buildSaleWhatsAppMessage, whatsappLink } from '../lib/whatsapp';

type SalesTab = 'receipts' | 'itemized' | 'deliveries';

const TABS: Array<{ value: SalesTab; label: string; Icon: typeof ReceiptText }> = [
  { value: 'receipts', label: 'Receipts', Icon: ReceiptText },
  { value: 'itemized', label: 'Itemized Sales', Icon: ListOrdered },
  { value: 'deliveries', label: 'Deliveries', Icon: Truck },
];

export function SalesPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const requested = searchParams.get('tab');
  const tab: SalesTab = TABS.some((entry) => entry.value === requested) ? (requested as SalesTab) : 'receipts';

  function setTab(next: SalesTab) {
    const params = new URLSearchParams(searchParams);
    if (next === 'receipts') params.delete('tab');
    else params.set('tab', next);
    setSearchParams(params, { replace: true });
  }

  const tabButton = (id: SalesTab, label: string, Icon: typeof ReceiptText) => (
    <button
      onClick={() => setTab(id)}
      className={`flex min-w-0 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-2 py-2 text-xs font-medium transition-colors sm:gap-2 sm:px-3 sm:text-sm ${
        tab === id ? 'bg-navy-700 text-emerald-300' : 'text-slate-400 hover:text-slate-200'
      }`}
    >
      <Icon className="h-4 w-4 shrink-0" />
      {label}
    </button>
  );

  return (
    <div className="space-y-4">
      <div className="no-scrollbar flex flex-nowrap gap-1 overflow-x-auto rounded-lg bg-navy-800 p-1 sm:w-[34rem]">
        {TABS.map(({ value, label, Icon }) => tabButton(value, label, Icon))}
      </div>
      {tab === 'receipts' ? <ReceiptsTab /> : tab === 'itemized' ? <ItemizedSalesTab /> : <DeliveriesTab />}
    </div>
  );
}

/** A void is a full return, but a manager reading the list needs the two apart. */
function saleStatus(sale: Sale): { text: string; tone: string } {
  if (sale.status !== 'returned') return { text: 'Completed', tone: 'bg-emerald-500/15 text-emerald-300' };
  return sale.voided
    ? { text: 'Voided', tone: 'bg-slate-500/20 text-slate-300' }
    : { text: 'Returned', tone: 'bg-red-500/15 text-red-300' };
}

type OverrideKind = 'refund' | 'void';

/** A receipt back — one a cashier only reaches holding a manager's approval. */
interface GatedAction {
  sale: Sale;
  approval: ManagerApproval | null;
  note: string;
}

/**
 * Which item cells are open, keyed by row.
 *
 * Kept as a set of ids rather than a boolean per row so the state survives the list re-sorting, and as
 * one hook shared by both tabs so a receipt row and a delivery row expand the same way.
 */
function useItemExpansion(rows: readonly Sale[]) {
  const [openKeys, setOpenKeys] = useState<Set<string>>(() => new Set());
  const keys = useMemo(() => multiItemKeys(rows, (row) => row.id, (row) => row.items), [rows]);
  function toggle(key: string) {
    setOpenKeys((current) => toggleKey(current, key));
  }
  return { keys, openKeys, toggle, setOpenKeys };
}

/**
 * The convenience that only pays for itself once a list has several multi-item orders in it — with two
 * rows, tapping each pill is faster than reading what a global button would do to them.
 */
function ExpandItemsToggle({
  keys,
  openKeys,
  onChange,
}: {
  keys: string[];
  openKeys: ReadonlySet<string>;
  onChange: (next: Set<string>) => void;
}) {
  if (keys.length < 2) return null;
  const allOpen = allRowsOpen(openKeys, keys);
  return (
    <button
      className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-navy-600 bg-navy-800 px-2.5 py-1.5 text-xs font-medium text-slate-400 transition-colors hover:text-slate-200"
      onClick={() => onChange(allOpen ? new Set() : new Set(keys))}
      title={
        allOpen
          ? 'Fold every multi-item order back to a single line'
          : 'Open every multi-item order at once'
      }
    >
      <ChevronDown className={`h-3.5 w-3.5 transition-transform ${allOpen ? 'rotate-180' : ''}`} />
      {bulkToggleLabel(allOpen)}
    </button>
  );
}

function ReceiptsTab() {
  const { user, settings } = useAuth();
  const { toast } = useToast();
  // Cashiers may still take a device back — they just cannot do it on their own say-so.
  const isCashier = user!.role === 'cashier';

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'completed' | 'returned'>('all');
  const [typeFilter, setTypeFilter] = useState<CustomerType | 'all'>('all');
  const [viewing, setViewing] = useState<Sale | null>(null);
  const [returning, setReturning] = useState<GatedAction | null>(null);
  const [voiding, setVoiding] = useState<GatedAction | null>(null);
  const [gating, setGating] = useState<{ sale: Sale; kind: OverrideKind } | null>(null);
  const [gateNote, setGateNote] = useState('');
  const [searchParams, setSearchParams] = useSearchParams();

  /**
   * Gate first, then open the work. Asking for the PIN before the cashier picks any lines means
   * a cancelled prompt leaves nothing half-entered behind, and the approval travels with the
   * receipt rather than with whatever screen happened to be open when it was keyed.
   */
  function requestAction(sale: Sale, kind: OverrideKind) {
    if (!isCashier) {
      openAction(sale, kind, null, '');
      return;
    }
    setGateNote('');
    setGating({ sale, kind });
  }

  function openAction(sale: Sale, kind: OverrideKind, approval: ManagerApproval | null, note: string) {
    const action = { sale, approval, note };
    if (kind === 'void') setVoiding(action);
    else setReturning(action);
  }

  /**
   * The override gets its own audit row because the state change it unlocked is written by the
   * server during sync. This one answers "who let this happen and what did it cost the till",
   * which no amount of status-flipping history will ever show.
   */
  function overrideAudit(action: GatedAction, actionName: string, amountDelta: number, detail: string) {
    const approval = action.approval;
    if (!approval) return Promise.resolve();
    return logAudit({
      action: actionName,
      entity_type: 'sale',
      entity_id: action.sale.id,
      before: { status: action.sale.status, total: action.sale.total },
      after: { receipt_no: action.sale.receipt_no, approved_via: approval.source ?? 'online' },
      reason: [action.note, detail].filter(Boolean).join(' — '),
      actorId: user!.id,
      actorName: user!.display_name,
      override: overrideTrail({
        requestedBy: user!,
        approval,
        referenceId: action.sale.id,
        amountDelta,
      }),
    });
  }

  async function submitReturn(action: GatedAction, items: ReturnedItem[], restockTargets: RestockSpec[]) {
    const sale = action.sale;
    await returnSale(sale.id, items, restockTargets, user!.id, settings.branch_id, {
      approval: action.approval ?? undefined,
      reason: action.note,
      actorName: user!.display_name,
    });
    const { refund } = returnRefund(
      sale,
      items.map((item) => ({ entity_id: item.entity_id, qty: item.qty })),
    );
    await overrideAudit(action, 'refund_override', round2(-refund), `Refund ${formatCurrency(refund, settings)}`);
    toast('success', `Return recorded for ${sale.receipt_no}`);
  }

  async function submitVoid(action: GatedAction, reason: string) {
    const sale = action.sale;
    const refund = await voidSale(sale.id, {
      actorId: user!.id,
      actorName: user!.display_name,
      branchId: settings.branch_id,
      reason: [reason, action.note].filter(Boolean).join(' — '),
      approval: action.approval ?? undefined,
    });
    await overrideAudit(action, 'void_override', round2(-refund), `Void of ${sale.receipt_no}`);
    toast('success', `${sale.receipt_no} voided`);
  }

  const sales = useLiveQuery(() => db.sales.orderBy('created_at').reverse().toArray(), [], []);

  /**
   * The dashboard hands over the receipt its row was pointing at. Opening it here, rather than carrying a
   * sale object between pages, keeps one copy of the detail view — and the param is spent as soon as it is
   * read, so closing the modal does not reopen it and a second click on the same row still does something.
   */
  const deepLink = searchParams.get('receipt');

  useEffect(() => {
    if (!deepLink) return;
    // An empty list is not yet a verdict: useLiveQuery hands back its default while the query is running.
    if (sales.length === 0) return;
    const match = sales.find((sale) => sale.receipt_no === deepLink);
    if (match) setViewing(match);
    else toast('error', `Receipt ${deepLink} is not on this device`);
    const params = new URLSearchParams(searchParams);
    params.delete('receipt');
    setSearchParams(params, { replace: true });
  }, [deepLink, sales, searchParams, setSearchParams, toast]);

  const typeCounts = useMemo(() => {
    const counts = new Map<CustomerType, number>();
    for (const sale of sales) {
      const type = sale.customer_type ?? 'walk_in';
      counts.set(type, (counts.get(type) ?? 0) + 1);
    }
    return counts;
  }, [sales]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return sales.filter((sale) => {
      if (statusFilter !== 'all' && sale.status !== statusFilter) return false;
      if (typeFilter !== 'all' && (sale.customer_type ?? 'walk_in') !== typeFilter) return false;
      if (!q) return true;
      // Every line of the order answers to search, even the ones the collapsed cell is hiding.
      const hay =
        `${sale.receipt_no} ${sale.customer_name ?? ''} ${sale.company_name ?? ''} ${itemSearchHaystack(sale.items)}`.toLowerCase();
      return hay.includes(q);
    });
  }, [sales, search, statusFilter, typeFilter]);

  const expansion = useItemExpansion(filtered);

  const columns: Column<Sale>[] = [
    {
      key: 'receipt',
      header: 'Receipt',
      nowrap: true,
      render: (sale) => <span className="font-mono text-xs">{sale.receipt_no}</span>,
    },
    {
      key: 'date',
      header: 'Date',
      nowrap: true,
      render: (sale) => <span className="text-xs">{formatDateTime(sale.created_at)}</span>,
    },
    { key: 'customer', header: 'Customer', render: (sale) => sale.customer_name ?? 'Walk-in' },
    {
      key: 'type',
      header: 'Type',
      nowrap: true,
      render: (sale) => {
        const type = sale.customer_type ?? 'walk_in';
        return (
          <span className={`badge ${customerTypeBadge(type)}`}>
            {customerTypeLabel(type)}
            {sale.price_tier === 'wholesale' && <span className="ml-1 text-[9px] opacity-80">• WS</span>}
          </span>
        );
      },
    },
    {
      key: 'items',
      header: 'Items',
      render: (sale) => (
        <ItemsCell
          items={sale.items}
          open={expansion.openKeys.has(sale.id)}
          onToggle={() => expansion.toggle(sale.id)}
        />
      ),
    },
    {
      key: 'total',
      header: 'Total',
      align: 'right',
      nowrap: true,
      render: (sale) => <span className="font-semibold text-emerald-300">{formatCurrency(sale.total, settings)}</span>,
    },
    {
      key: 'status',
      header: 'Status',
      render: (sale) => {
        const status = saleStatus(sale);
        return <span className={`badge ${status.tone}`}>{status.text}</span>;
      },
    },
    {
      key: 'actions',
      header: '',
      align: 'right',
      nowrap: true,
      render: (sale) => (
        <div className="flex justify-end gap-1">
          <button className="btn-ghost !p-1" title="View receipt" onClick={() => setViewing(sale)}>
            <Eye className="h-4 w-4" />
          </button>
          {sale.status === 'completed' && (
            <>
              <button
                className="btn-ghost !p-1 text-amber-400 hover:text-amber-300"
                title="Return / refund"
                onClick={() => requestAction(sale, 'refund')}
              >
                <RotateCcw className="h-4 w-4" />
              </button>
              <button
                className="btn-ghost !p-1 text-red-400 hover:text-red-300"
                title="Void receipt"
                onClick={() => requestAction(sale, 'void')}
              >
                <Ban className="h-4 w-4" />
              </button>
            </>
          )}
        </div>
      ),
    },
  ];

  if (sales.length === 0) {
    return (
      <EmptyState
        icon={History}
        title="No sales yet"
        description="Completed sales appear here with full receipt details and the return/refund workflow."
      />
    );
  }

  return (
    <div className="card">
      <div className="flex flex-col gap-2 border-b border-navy-700 p-3 sm:flex-row sm:items-center">
        <div className="relative sm:w-72">
          <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-500" />
          <input
            className="input w-full pl-9"
            placeholder="Receipt, IMEI, company or customer…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <select className="input w-full sm:w-40" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)}>
          <option value="all">All statuses</option>
          <option value="completed">Completed</option>
          <option value="returned">Returned</option>
        </select>
        <ExpandItemsToggle
          keys={expansion.keys}
          openKeys={expansion.openKeys}
          onChange={expansion.setOpenKeys}
        />
        <div className="hidden flex-1 sm:block" />
        <span className="text-xs text-slate-500">{filtered.length} sale{filtered.length === 1 ? '' : 's'}</span>
      </div>

      <div className="border-b border-navy-700 px-3 py-2">
        <CustomerTypeChips counts={typeCounts} value={typeFilter} onChange={setTypeFilter} />
      </div>

      <ResponsiveTable
        data={filtered}
        columns={columns}
        rowKey={(sale) => sale.id}
        minWidth="920px"
        emptyState={<p className="px-3 py-8 text-center text-xs text-slate-500">No sales match the current filters.</p>}
        mobileCard={(sale) => (
          <div>
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="font-mono text-sm font-semibold text-slate-100">{sale.receipt_no}</div>
                <div className="mt-0.5 text-[11px] text-slate-500">{formatDateTime(sale.created_at)}</div>
              </div>
              <span className={`badge shrink-0 ${saleStatus(sale).tone}`}>{saleStatus(sale).text}</span>
            </div>
            <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
              <span className="text-slate-500">Customer</span>
              <span className="truncate text-right text-slate-300">{sale.customer_name ?? 'Walk-in'}</span>
              <span className="text-slate-500">Type</span>
              <span className="text-right">
                <span className={`badge ${customerTypeBadge(sale.customer_type ?? 'walk_in')}`}>
                  {customerTypeLabel(sale.customer_type ?? 'walk_in')}
                </span>
              </span>
              {sale.company_name && (
                <>
                  <span className="text-slate-500">Company</span>
                  <span className="truncate text-right text-slate-300">{sale.company_name}</span>
                </>
              )}
              <span className="text-slate-500">Items</span>
              <ItemsCell
                items={sale.items}
                open={expansion.openKeys.has(sale.id)}
                onToggle={() => expansion.toggle(sale.id)}
                narrow
                align="right"
              />
              <span className="text-slate-500">Total</span>
              <span className="text-right font-semibold text-emerald-300">{formatCurrency(sale.total, settings)}</span>
            </div>
            <div className="mt-3 flex flex-wrap justify-end gap-2 border-t border-navy-700 pt-2">
              <button className="btn-secondary !px-3 !py-1.5 text-xs" onClick={() => setViewing(sale)}>
                <Eye className="h-3.5 w-3.5" /> Receipt
              </button>
              {sale.status === 'completed' && (
                <>
                  <button
                    className="btn-secondary !px-3 !py-1.5 text-xs !text-amber-400"
                    onClick={() => requestAction(sale, 'refund')}
                  >
                    <RotateCcw className="h-3.5 w-3.5" /> Return
                  </button>
                  <button
                    className="btn-secondary !px-3 !py-1.5 text-xs !text-red-400"
                    onClick={() => requestAction(sale, 'void')}
                  >
                    <Ban className="h-3.5 w-3.5" /> Void
                  </button>
                </>
              )}
            </div>
          </div>
        )}
      />

      {viewing && <SaleDetailModal sale={viewing} onClose={() => setViewing(null)} />}
      {returning && (
        <ReturnModal
          sale={returning.sale}
          onClose={() => setReturning(null)}
          onReturned={(items, restockTargets) => submitReturn(returning, items, restockTargets)}
        />
      )}
      {voiding && <VoidSaleModal sale={voiding.sale} onClose={() => setVoiding(null)} onVoid={(reason) => submitVoid(voiding, reason)} />}
      <ManagerOverrideModal
        open={gating !== null}
        title={gating?.kind === 'void' ? 'Manager approval to void' : 'Manager approval to refund'}
        confirmLabel={gating?.kind === 'void' ? 'Approve Void' : 'Approve Refund'}
        reason={
          gating
            ? `${gating.kind === 'void' ? 'Voiding' : 'Refunding'} receipt ${gating.sale.receipt_no} (${formatCurrency(
                gating.sale.total,
                settings,
              )})`
            : ''
        }
        noteLabel="Reason for approving (optional)"
        onNoteChange={setGateNote}
        onCancel={() => setGating(null)}
        onApproved={(approval) => {
          const pending = gating!;
          const note = gateNote.trim();
          setGating(null);
          openAction(pending.sale, pending.kind, approval, note);
        }}
      />
    </div>
  );
}

/* ================================ deliveries / dispatch tracking ================================ */

const DELIVERY_STATUS_LABEL: Record<DeliveryStatus, string> = {
  pending_dispatch: 'Pending Dispatch',
  out_for_delivery: 'Out for Delivery',
  delivered: 'Delivered',
  failed: 'Failed / Returned',
};

const DELIVERY_STATUS_BADGE: Record<DeliveryStatus, string> = {
  pending_dispatch: 'bg-amber-500/15 text-amber-300',
  out_for_delivery: 'bg-sky-500/15 text-sky-300',
  delivered: 'bg-emerald-500/15 text-emerald-300',
  failed: 'bg-red-500/15 text-red-300',
};

/**
 * The one thing a rider wants at the gate, said in two words: does he collect the fee off the buyer, or
 * is the shop settling him? Absent on a parcel that was dispatched before the POS asked, rather than
 * guessed at — a wrong "Collect" line has a bike boy asking a customer for money she already paid.
 */
function feePayerBadge(sale: Sale): { label: string; tone: string } | null {
  const payer = dispatchFeePayer(sale);
  if (!payer || dispatchSplit(sale).riderFee <= 0) return null;
  return payer === 'store_prepaid'
    ? { label: 'Fee: Paid in store', tone: 'bg-emerald-500/15 text-emerald-300' }
    : { label: 'Fee: Collect', tone: 'bg-amber-500/15 text-amber-300' };
}

const DELIVERY_FILTERS: Array<{ value: 'all' | DeliveryStatus; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'pending_dispatch', label: DELIVERY_STATUS_LABEL.pending_dispatch },
  { value: 'out_for_delivery', label: DELIVERY_STATUS_LABEL.out_for_delivery },
  { value: 'delivered', label: DELIVERY_STATUS_LABEL.delivered },
  { value: 'failed', label: 'Failed / Returned' },
];

function DeliveriesTab() {
  const { user, settings } = useAuth();
  const { toast } = useToast();
  // A till may chase a parcel and hand the rider his note; only a manager clears the cash he holds.
  const isManager = user!.role !== 'cashier';
  // One object rather than four loose states, so "is anything filtered?" and "reset it all" read the
  // same truth the pills do — the version that keeps a list of the filters somewhere else is the one
  // that silently misses the fifth filter someone adds next month.
  const [filters, setFilters] = useState<DeliveryFilters>(NO_DELIVERY_FILTERS);
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [confirmingArchive, setConfirmingArchive] = useState(false);
  const [viewing, setViewing] = useState<Sale | null>(null);
  const [podFor, setPodFor] = useState<Sale | null>(null);
  const [notifyFor, setNotifyFor] = useState<Sale | null>(null);
  const [showRiders, setShowRiders] = useState(false);
  const [addingRider, setAddingRider] = useState(false);

  const deliveries = useLiveQuery(
    async () => (await db.sales.orderBy('created_at').reverse().toArray()).filter((sale) => Boolean(sale.delivery_status)),
    [],
    [] as Sale[],
  );
  const riders = useLiveQuery(() => db.riders.toArray(), [], [] as Rider[]);
  const directory = useMemo(() => sortRiders(riders.filter((rider) => !rider.deleted)), [riders]);
  const activeCount = useMemo(() => directory.filter((rider) => rider.active).length, [directory]);
  const customerContacts = useLiveQuery(
    async () => {
      const byId: Record<string, { phone?: string; email?: string }> = {};
      for (const customer of await db.customers.toArray()) {
        if (customer.phone || customer.email) byId[customer.id] = { phone: customer.phone, email: customer.email };
      }
      return byId;
    },
    [],
    {} as Record<string, { phone?: string; email?: string }>,
  );

  // What each bike boy is still carrying back to the till — the number an owner wants before closing.
  // The dispatch fee is his pay, so it is read out of the figure rather than counted as the store's.
  const riderHolds = useMemo(() => {
    const holds: Record<string, { count: number; amount: number }> = {};
    for (const sale of deliveries) {
      if (!sale.rider_id || !sale.payment_on_delivery || sale.pod_settled) continue;
      const entry = holds[sale.rider_id] ?? { count: 0, amount: 0 };
      entry.count += 1;
      entry.amount += dispatchSplit(sale).itemsDue;
      holds[sale.rider_id] = entry;
    }
    return holds;
  }, [deliveries]);
  const moneyOnTheRoad = Object.values(riderHolds).reduce((sum, hold) => sum + hold.amount, 0);
  const awaitingDispatch = deliveries.filter((sale) => sale.delivery_status === 'pending_dispatch').length;

  // Parcels a bike boy has already carried. One with history is retired rather than deleted — the
  // deliveries list is the store's proof of who took what, and the rider's name has to survive it.
  const riderHistory = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const sale of deliveries) {
      if (!sale.rider_id) continue;
      counts[sale.rider_id] = (counts[sale.rider_id] ?? 0) + 1;
    }
    return counts;
  }, [deliveries]);

  const filtered = useMemo(() => {
    const q = filters.search.trim().toLowerCase();
    return dropArchived(deliveries, filters.archived).filter((sale) => {
      if (filters.status !== 'all' && sale.delivery_status !== filters.status) return false;
      if (filters.rider === 'unassigned' && sale.rider_id) return false;
      if (filters.rider !== 'all' && filters.rider !== 'unassigned' && sale.rider_id !== filters.rider) return false;
      if (filters.podOnly && !holdsMoney(sale)) return false;
      if (!q) return true;
      return (
        `${sale.receipt_no} ${sale.customer_name ?? ''} ${sale.rider_name ?? ''} ${sale.delivery_address ?? ''} ` +
        `${itemSearchHaystack(sale.items)}`
      )
        .toLowerCase()
        .includes(q);
    });
  }, [deliveries, filters]);

  const expansion = useItemExpansion(filtered);

  // Select All means every row the owner can currently see, and only the ones that may be archived —
  // ticking a parcel still holding cash would let a bulk tap bury money that is owed back.
  const selectableIds = useMemo(() => archivableIds(filtered), [filtered]);
  const allSelected = selectableIds.length > 0 && selectableIds.every((id) => selected.has(id));
  // The count the bar and the confirmation both speak from: a tick made before the owner changed the
  // filters must not be archived out of sight, so only what is still on screen is ever counted.
  const picked = useMemo(() => archivableSelection(filtered, selected), [filtered, selected]);

  function setFilter<K extends keyof DeliveryFilters>(key: K, value: DeliveryFilters[K]) {
    setFilters((current) => ({ ...current, [key]: value }));
  }

  function clearFilters() {
    setFilters(NO_DELIVERY_FILTERS);
  }

  function toggleRow(sale: Sale) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(sale.id)) next.delete(sale.id);
      else next.add(sale.id);
      return next;
    });
  }

  function toggleAllRows() {
    setSelected(allSelected ? new Set() : new Set(selectableIds));
  }

  async function archiveSelected() {
    const rows = picked;
    setSelected(new Set());
    for (const sale of rows) {
      try {
        await updateSaleDelivery(sale.id, { delivery_archived: true });
      } catch (error) {
        toast('error', error instanceof Error ? error.message : `Could not archive ${sale.receipt_no}`);
        return;
      }
    }
    if (rows.length) {
      toast('success', `${pluralDeliveries(rows.length)} out of the way — receipt and history untouched`);
    }
  }

  async function setStatus(sale: Sale, next: DeliveryStatus) {
    try {
      await updateSaleDelivery(sale.id, { delivery_status: next });
      toast('success', `${sale.receipt_no} — ${DELIVERY_STATUS_LABEL[next]}`);
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not update that delivery');
    }
  }

  async function settlePod(sale: Sale) {
    try {
      await updateSaleDelivery(sale.id, { pod_settled: true });
      toast('success', `${formatCurrency(dispatchSplit(sale).itemsDue, settings)} back in the till`);
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not settle that POD');
    }
  }

  function dispatchHref(sale: Sale): string {
    const text = buildRiderDispatchMessage({
      settings,
      sale,
      customerPhone: sale.customer_id ? customerContacts[sale.customer_id]?.phone : undefined,
    });
    return whatsappLink(sale.rider_phone ?? '', text, settings);
  }

  // Cashiers get no tickbox at all rather than a disabled one: an archive takes a parcel out of the
  // queue they are working, so the control is not theirs to see greyed out and wonder about.
  const pickColumn: Column<Sale> = {
    key: 'pick',
    align: 'center',
    nowrap: true,
    header: (
      <input
        type="checkbox"
        aria-label="Select every parcel on this list that is ready to archive"
        title={
          selectableIds.length
            ? 'Select every parcel on this list that is ready to archive'
            : 'Nothing here is ready yet — a parcel leaves the list only once it is delivered and its cash is settled'
        }
        checked={allSelected}
        disabled={selectableIds.length === 0}
        onChange={toggleAllRows}
      />
    ),
    render: (sale) => (
      <input
        type="checkbox"
        aria-label={`Select ${sale.receipt_no} for archiving`}
        title={
          isArchivable(sale)
            ? 'Ready to archive — delivered and nothing owed'
            : 'Still on the road — delivered with the cash settled before it can leave this list'
        }
        checked={selected.has(sale.id)}
        disabled={!isArchivable(sale)}
        onChange={() => toggleRow(sale)}
      />
    ),
  };

  const actions = (sale: Sale) => {
    const status = sale.delivery_status ?? 'pending_dispatch';
    const riderKnown = Boolean(sale.rider_phone);
    return (
      <div className="flex flex-wrap items-center justify-end gap-1.5">
        {status === 'pending_dispatch' && (
          <button
            className="btn-secondary !px-3 !py-1.5 text-xs !text-sky-300"
            onClick={() => setStatus(sale, 'out_for_delivery')}
          >
            <Bike className="h-3.5 w-3.5" /> Mark Out for Delivery
          </button>
        )}
        {status === 'out_for_delivery' && (
          <>
            <button
              className="btn-primary !px-3 !py-1.5 text-xs"
              onClick={() => setPodFor(sale)}
              title="Take a name and a signature at the door, then close the parcel"
            >
              <PenLine className="h-3.5 w-3.5" /> Confirm Delivery
            </button>
            <button
              className="btn-secondary !px-3 !py-1.5 text-xs !text-emerald-300"
              onClick={() => setStatus(sale, 'delivered')}
              title="Closes the parcel with no proof attached — for a paper sign-off or a returned call"
            >
              <Check className="h-3.5 w-3.5" /> Mark Delivered
            </button>
            <button
              className="btn-secondary !px-3 !py-1.5 text-xs !text-red-300"
              onClick={() => setStatus(sale, 'failed')}
            >
              <X className="h-3.5 w-3.5" /> Mark Failed
            </button>
          </>
        )}
        <button
          className="btn-secondary !px-3 !py-1.5 text-xs !text-emerald-300"
          onClick={() => setNotifyFor(sale)}
          title="Send the buyer their rider's name and number, the address and the digital receipt"
        >
          <Send className="h-3.5 w-3.5" /> Notify Customer
        </button>
        {riderKnown && (
          <a className="btn-secondary !px-3 !py-1.5 text-xs" href={dispatchHref(sale)} target="_blank" rel="noreferrer">
            <MessageCircle className="h-3.5 w-3.5" /> WhatsApp Rider
          </a>
        )}
        {status !== 'out_for_delivery' && (
          <SaleSignatureButton
            sale={sale}
            idleLabel="Capture Customer Signature"
            signedLabel="Re-sign"
            title="Ask the receiver to sign — this prints on the receipt"
            modalTitle="Customer signature"
          />
        )}
        {holdsMoney(sale) &&
          (isManager ? (
            <button
              className="btn-secondary !px-3 !py-1.5 text-xs !text-amber-300"
              onClick={() => settlePod(sale)}
              title="The rider has brought this money back"
            >
              <Banknote className="h-3.5 w-3.5" /> Mark POD Settled
            </button>
          ) : (
            <span
              className="badge bg-amber-500/15 text-amber-300"
              title="Only a manager or owner can confirm the rider returned the cash"
            >
              <Banknote className="h-3.5 w-3.5" /> POD with rider
            </span>
          ))}
      </div>
    );
  };

  function openDirectory(withForm: boolean) {
    setAddingRider(withForm);
    setShowRiders(true);
  }

  function closeDirectory() {
    setAddingRider(false);
    setShowRiders(false);
  }

  return (
    <div className="card">
      <div className="flex flex-wrap items-center gap-2 border-b border-navy-700 p-3">
        <span
          className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold ${
            directory.length ? 'bg-emerald-500/15 text-emerald-300' : 'bg-navy-800 text-slate-400'
          }`}
          title="Riders saved on this device, offline"
        >
          <Bike className="h-3.5 w-3.5" />
          {directory.length} Rider{directory.length === 1 ? '' : 's'}
        </span>
        {directory.length > 0 && (
          <span className="text-[11px] text-slate-500">
            {activeCount} active{activeCount < directory.length ? ` · ${directory.length - activeCount} retired` : ''}
          </span>
        )}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {isManager && (
            <button className="btn-secondary !px-3 !py-1.5 text-xs" onClick={() => openDirectory(true)}>
              <Plus className="h-3.5 w-3.5" /> Add Rider
            </button>
          )}
          <button className="btn-secondary !px-3 !py-1.5 text-xs" onClick={() => openDirectory(false)}>
            <Settings2 className="h-3.5 w-3.5" /> Manage Riders
          </button>
        </div>
      </div>

      {deliveries.length === 0 ? (
        <div className="p-3">
          <EmptyState
            icon={Bike}
            title="No deliveries tracked yet"
            description="Turn on Requires Dispatch Rider at the till — or sell to an Online / Waybill Order customer — and the parcel shows up here until it is delivered and the rider's cash is back."
            action={
              isManager ? (
                <button className="btn-primary" onClick={() => openDirectory(true)}>
                  <Plus className="h-4 w-4" /> Add your first rider
                </button>
              ) : undefined
            }
          />
        </div>
      ) : (
        <>
      <div className="flex flex-wrap items-center gap-2 border-b border-navy-700 p-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {DELIVERY_FILTERS.map((filter) => (
            <button
              key={filter.value}
              onClick={() => setFilter('status', filter.value)}
              className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                filters.status === filter.value
                  ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-300'
                  : 'border-navy-600 bg-navy-800 text-slate-400 hover:text-slate-200'
              }`}
            >
              {filter.label}
            </button>
          ))}
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <select
            className="input w-full !py-1.5 text-xs sm:w-48"
            value={filters.rider}
            onChange={(e) => setFilter('rider', e.target.value)}
            aria-label="Filter by rider"
          >
            <option value="all">All riders</option>
            <option value="unassigned">Unassigned</option>
            {directory.map((rider) => (
              <option key={rider.id} value={rider.id}>
                {rider.name}
                {rider.active ? '' : ' (retired)'}
              </option>
            ))}
          </select>
          <button
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors ${
              filters.podOnly
                ? 'border-amber-500/60 bg-amber-500/15 text-amber-300'
                : 'border-navy-600 bg-navy-800 text-slate-400 hover:text-slate-200'
            }`}
            onClick={() => setFilter('podOnly', !filters.podOnly)}
            title="Parcels whose rider is still holding store cash"
          >
            <Banknote className="h-3.5 w-3.5" /> POD Unsettled
          </button>
          <button
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors ${
              filters.archived
                ? 'border-slate-400/60 bg-slate-400/15 text-slate-200'
                : 'border-navy-600 bg-navy-800 text-slate-400 hover:text-slate-200'
            }`}
            onClick={() => setFilter('archived', !filters.archived)}
            title="Bring back the parcels you have archived out of this list"
          >
            <Archive className="h-3.5 w-3.5" /> Show Archived
          </button>
          {filtersActive(filters) && (
            <button
              className="inline-flex items-center gap-1.5 rounded-lg border border-transparent px-2.5 py-1.5 text-xs font-medium text-slate-400 underline-offset-2 transition-colors hover:text-slate-200 hover:underline"
              onClick={clearFilters}
              title="Reset the search, status, rider and cash filters in one go"
            >
              <Filter className="h-3.5 w-3.5" /> Clear Filters
            </button>
          )}
        </div>
      </div>

      <div className="flex flex-col gap-2 border-b border-navy-700 p-3 sm:flex-row sm:items-center">
        <div className="relative sm:w-72">
          <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-500" />
          <input
            className="input w-full pl-9"
            placeholder="Receipt, customer, rider, item or address…"
            value={filters.search}
            onChange={(e) => setFilter('search', e.target.value)}
          />
        </div>
        <div className="flex flex-wrap items-center gap-2 text-[11px]">
          <span className="badge bg-navy-700 text-slate-300">{awaitingDispatch} waiting to go out</span>
          <span
            className={`badge ${moneyOnTheRoad > 0 ? 'bg-amber-500/15 text-amber-300' : 'bg-emerald-500/15 text-emerald-300'}`}
          >
            {formatCurrency(moneyOnTheRoad, settings)} with riders
          </span>
        </div>
        <ExpandItemsToggle
          keys={expansion.keys}
          openKeys={expansion.openKeys}
          onChange={expansion.setOpenKeys}
        />
        <div className="hidden flex-1 sm:block" />
        <span className="text-xs text-slate-500">{pluralDeliveries(filtered.length)}</span>
      </div>

      {picked.length > 0 && canArchive(user!.role) && (
        <div className="flex flex-wrap items-center gap-2 border-b border-navy-700 bg-navy-800 px-3 py-2">
          <span className="text-xs font-semibold text-slate-200">{picked.length} selected</span>
          <button
            className="btn-secondary !px-2.5 !py-1 text-xs"
            onClick={() => setSelected(new Set())}
            title="Tick nobody — leaves the list exactly as it is"
          >
            <X className="h-3.5 w-3.5" /> Clear
          </button>
          <button
            className="btn-primary !px-2.5 !py-1 text-xs"
            onClick={() => setConfirmingArchive(true)}
            title="Hide these parcels from the default list. The receipt, the sale and the verify link all stay."
          >
            <Archive className="h-3.5 w-3.5" /> Archive Selected
          </button>
          <span className="text-[11px] text-slate-500">Receipts and sales history stay untouched</span>
        </div>
      )}

      <ResponsiveTable
        data={filtered}
        columns={[
          ...(canArchive(user!.role) ? [pickColumn] : []),
          {
            key: 'receipt',
            header: 'Parcel',
            render: (sale) => (
              <div className="min-w-0">
                <button
                  className="font-mono text-xs font-semibold text-slate-100 hover:text-emerald-300"
                  title="View receipt"
                  onClick={() => setViewing(sale)}
                >
                  {sale.receipt_no}
                </button>
                <div className="text-[11px] text-slate-500">{formatDateTime(sale.created_at)}</div>
              </div>
            ),
          },
          {
            key: 'customer',
            header: 'Customer',
            render: (sale) => (
              <div className="min-w-0">
                <div className="truncate text-sm text-slate-200">{sale.customer_name || 'Walk-in'}</div>
                {sale.customer_id && customerContacts[sale.customer_id]?.phone && (
                  <div className="truncate text-[11px] text-slate-500">
                    {customerContacts[sale.customer_id]?.phone}
                  </div>
                )}
              </div>
            ),
          },
          {
            key: 'rider',
            header: 'Rider',
            render: (sale) => {
              const fee = feePayerBadge(sale);
              return (
                <div className="min-w-0">
                  {sale.rider_name ? (
                    <>
                      <div className="truncate text-sm text-slate-200">{sale.rider_name}</div>
                      <div className="truncate text-[11px] text-slate-500">{sale.rider_phone || 'no phone on file'}</div>
                    </>
                  ) : (
                    <span className="text-xs text-slate-500">Unassigned</span>
                  )}
                  {fee && <div className={`badge mt-0.5 ${fee.tone}`}>{fee.label}</div>}
                </div>
              );
            },
          },
          {
            key: 'address',
            header: 'Deliver to',
            render: (sale) => (
              <span className="line-clamp-2 text-xs text-slate-400" title={sale.delivery_address}>
                {sale.delivery_address || '—'}
              </span>
            ),
          },
          {
            key: 'items',
            header: 'Items',
            render: (sale) => (
              <ItemsCell
                items={sale.items}
                open={expansion.openKeys.has(sale.id)}
                onToggle={() => expansion.toggle(sale.id)}
              />
            ),
          },
          {
            key: 'pod',
            header: 'POD',
            align: 'right',
            nowrap: true,
            render: (sale) => {
              if (!sale.payment_on_delivery) {
                return <span className="text-xs text-slate-500">Paid at till</span>;
              }
              return (
                <div className="space-y-0.5">
                  <div className="text-sm font-semibold text-amber-300">
                    {formatCurrency(dispatchSplit(sale).itemsDue, settings)}
                  </div>
                  <span
                    className={`badge ${sale.pod_settled ? 'bg-emerald-500/15 text-emerald-300' : 'bg-red-500/15 text-red-300'}`}
                  >
                    {sale.pod_settled ? 'Settled' : 'With rider'}
                  </span>
                </div>
              );
            },
          },
          {
            key: 'status',
            header: 'Status',
            nowrap: true,
            render: (sale) => {
              const status = sale.delivery_status ?? 'pending_dispatch';
              return (
                <div className="space-y-0.5">
                  <span className={`badge ${DELIVERY_STATUS_BADGE[status]}`}>{DELIVERY_STATUS_LABEL[status]}</span>
                  {status === 'delivered' && sale.delivered_at && (
                    <div className="text-[11px] text-slate-500">{formatDateTime(sale.delivered_at)}</div>
                  )}
                  {!isSigned(sale) && !sale.pod_signature && status === 'delivered' && (
                    <div className="text-[11px] text-amber-400/80">no proof</div>
                  )}
                  {sale.pod_signature && (
                    <div className="text-[11px] text-emerald-400/80" title={sale.pod_recipient}>
                      signed{sale.pod_photo ? ' + photo' : ''}
                    </div>
                  )}
                </div>
              );
            },
          },
          { key: 'actions', header: '', align: 'right', render: actions },
        ]}
        rowKey={(sale) => sale.id}
        minWidth="1160px"
        emptyState={
          <p className="px-3 py-8 text-center text-xs text-slate-500">No deliveries match the current filters.</p>
        }
        mobileCard={(sale) => {
          const fee = feePayerBadge(sale);
          return (
          <div>
            <div className="flex items-start justify-between gap-2">
              <div className="flex min-w-0 items-start gap-2">
                {canArchive(user!.role) && (
                  <input
                    type="checkbox"
                    aria-label={`Select ${sale.receipt_no} for archiving`}
                    className="mt-0.5 shrink-0"
                    checked={selected.has(sale.id)}
                    disabled={!isArchivable(sale)}
                    onChange={() => toggleRow(sale)}
                  />
                )}
                <div className="min-w-0">
                  <button
                    className="font-mono text-sm font-semibold text-slate-100 hover:text-emerald-300"
                    onClick={() => setViewing(sale)}
                  >
                    {sale.receipt_no}
                  </button>
                  <div className="mt-0.5 text-[11px] text-slate-500">{formatDateTime(sale.created_at)}</div>
                </div>
              </div>
              <span className={`badge shrink-0 ${DELIVERY_STATUS_BADGE[sale.delivery_status ?? 'pending_dispatch']}`}>
                {DELIVERY_STATUS_LABEL[sale.delivery_status ?? 'pending_dispatch']}
              </span>
            </div>
            <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
              <span className="text-slate-500">Customer</span>
              <span className="truncate text-right text-slate-300">{sale.customer_name || 'Walk-in'}</span>
              <span className="text-slate-500">Rider</span>
              <span className="truncate text-right text-slate-300">{sale.rider_name || 'Unassigned'}</span>
              <span className="text-slate-500">Address</span>
              <span className="text-right text-slate-300">{sale.delivery_address || '—'}</span>
              <span className="text-slate-500">Items</span>
              <ItemsCell
                items={sale.items}
                open={expansion.openKeys.has(sale.id)}
                onToggle={() => expansion.toggle(sale.id)}
                narrow
                align="right"
              />
              <span className="text-slate-500">POD</span>
              <span className="text-right font-semibold text-amber-300">
                {sale.payment_on_delivery
                  ? `${formatCurrency(dispatchSplit(sale).itemsDue, settings)}${sale.pod_settled ? ' · settled' : ' · with rider'}`
                  : 'Paid at till'}
              </span>
              {fee && (
                <>
                  <span className="text-slate-500">Rider fee</span>
                  <span className={`badge justify-self-end ${fee.tone}`}>{fee.label}</span>
                </>
              )}
            </div>
            <div className="mt-3 border-t border-navy-700 pt-2">{actions(sale)}</div>
          </div>
          );
        }}
      />
        </>
      )}

      {viewing && <SaleDetailModal sale={viewing} onClose={() => setViewing(null)} />}
      <ConfirmDialog
        open={confirmingArchive}
        onClose={() => setConfirmingArchive(false)}
        onConfirm={archiveSelected}
        title="Archive from the deliveries list"
        message={archiveQuestion(picked.length)}
        confirmLabel="Archive Selected"
      />
      {podFor && (
        <DeliveryPodModal sale={podFor} open onClose={() => setPodFor(null)} onSaved={() => setPodFor(null)} />
      )}
      {notifyFor && (
        <NotifyCustomerModal
          sale={notifyFor}
          open
          onClose={() => setNotifyFor(null)}
          customerPhone={notifyFor.customer_id ? customerContacts[notifyFor.customer_id]?.phone : undefined}
          customerEmail={notifyFor.customer_id ? customerContacts[notifyFor.customer_id]?.email : undefined}
        />
      )}
      <RidersModal
        open={showRiders}
        onClose={closeDirectory}
        holds={riderHolds}
        history={riderHistory}
        adding={addingRider}
        setAdding={setAddingRider}
        canWrite={isManager}
      />
    </div>
  );
}

function RidersModal({
  open,
  onClose,
  holds,
  history,
  adding,
  setAdding,
  canWrite,
}: {
  open: boolean;
  onClose: () => void;
  holds: Record<string, { count: number; amount: number }>;
  history: Record<string, number>;
  adding: boolean;
  setAdding: (value: boolean) => void;
  canWrite: boolean;
}) {
  const { user, settings } = useAuth();
  const { toast } = useToast();
  const [editing, setEditing] = useState<Rider | null>(null);
  const [confirming, setConfirming] = useState<Rider | null>(null);

  const riders = useLiveQuery(
    async () => sortRiders((await db.riders.toArray()).filter((rider) => !rider.deleted)),
    [],
    [] as Rider[],
  );

  async function toggleActive(rider: Rider) {
    try {
      await updateRider(rider.id, { active: !rider.active }, user!.id, user!.display_name);
      toast('success', rider.active ? `${rider.name} retired from the roster` : `${rider.name} back on the roster`);
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not update that rider');
    }
  }

  async function remove(rider: Rider) {
    try {
      await deleteRider(rider.id, user!.id, user!.display_name, holds[rider.id]?.count ?? 0);
      setConfirming(null);
      toast('success', `${rider.name} removed from the roster`);
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not delete that rider');
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Dispatch riders (${riders.length})`}
      wide
      footer={
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] text-slate-500">
            {canWrite
              ? 'Retiring a rider keeps every delivery he already carried. Deleting is only for one who never went out.'
              : 'The roster is read-only here — an owner or manager keeps it.'}
          </span>
          {canWrite && (
            <button className="btn-primary" onClick={() => setAdding(true)}>
              <Plus className="h-4 w-4" /> Add rider
            </button>
          )}
        </div>
      }
    >
      {riders.length === 0 ? (
        <p className="py-6 text-center text-sm text-slate-500">
          No riders yet. Add the bike boys you send parcels out with — the POS picker reads this list offline.
        </p>
      ) : (
        <ul className="space-y-2">
          {riders.map((rider) => {
            const hold = holds[rider.id];
            const deletable = canWrite && canDeleteRider(history[rider.id] ?? 0);
            return (
              <li
                key={rider.id}
                className="flex flex-wrap items-center gap-2 rounded-lg border border-navy-700 bg-navy-800/60 p-2.5"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="truncate text-sm font-semibold text-slate-100">{rider.name}</span>
                    <span className={`badge ${rider.active ? 'bg-emerald-500/15 text-emerald-300' : 'bg-slate-500/15 text-slate-400'}`}>
                      {rider.active ? 'Active' : 'Retired'}
                    </span>
                    {rider.default_fee !== undefined && (
                      <span className="badge bg-navy-700 text-slate-300">
                        Fee {formatCurrency(rider.default_fee, settings)}
                      </span>
                    )}
                    {hold && (
                      <span className="badge bg-amber-500/15 text-amber-300">
                        {hold.count} · {formatCurrency(hold.amount, settings)}
                      </span>
                    )}
                  </div>
                  <div className="mt-0.5 truncate text-[11px] text-slate-500">
                    {rider.phone}
                    {rider.company_or_plate ? ` · ${rider.company_or_plate}` : ''}
                    {rider.notes ? ` — ${rider.notes}` : ''}
                  </div>
                </div>
                {canWrite && (
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button className="btn-secondary !px-3 !py-1.5 text-xs" onClick={() => setEditing(rider)}>
                      Edit
                    </button>
                    <button
                      className={`btn-secondary !px-3 !py-1.5 text-xs ${rider.active ? '!text-red-300' : '!text-emerald-300'}`}
                      onClick={() => toggleActive(rider)}
                    >
                      {rider.active ? 'Retire' : 'Restore'}
                    </button>
                    {deletable &&
                      (confirming?.id === rider.id ? (
                        <>
                          <span className="text-[11px] text-slate-400">Delete him?</span>
                          <button
                            className="btn-secondary !px-3 !py-1.5 text-xs !text-red-300"
                            onClick={() => remove(rider)}
                          >
                            Confirm
                          </button>
                          <button
                            className="btn-secondary !px-3 !py-1.5 text-xs"
                            onClick={() => setConfirming(null)}
                          >
                            Cancel
                          </button>
                        </>
                      ) : (
                        <button
                          className="btn-secondary !px-3 !py-1.5 text-xs !text-red-300"
                          onClick={() => setConfirming(rider)}
                          title="Never carried a parcel, so nothing is lost by removing him"
                        >
                          <Trash2 className="h-3.5 w-3.5" /> Delete
                        </button>
                      ))}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <RiderFormModal open={adding} onClose={() => setAdding(false)} />
      <RiderFormModal open={editing !== null} rider={editing ?? undefined} onClose={() => setEditing(null)} />
    </Modal>
  );
}

/* ================================ itemized sales report ================================ */

const ITEM_TYPE_BADGE: Record<SaleItem['type'], string> = {
  serialized: 'bg-sky-500/15 text-sky-300',
  accessory: 'bg-violet-500/15 text-violet-300',
};

function ItemizedSalesTab() {
  const { user, settings } = useAuth();
  const { toast } = useToast();
  /** The server strips `cost_price` from sale lines on cashier pulls, so cost is untrusted there anyway. */
  const showCost = user!.role !== 'cashier';

  const [fromDate, setFromDate] = useState(() =>
    localDateKey(new Date(new Date().getFullYear(), new Date().getMonth(), 1)),
  );
  const [toDate, setToDate] = useState(() => localDateKey());
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState<'all' | SaleItem['type']>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | Sale['status']>('all');
  const [cashierFilter, setCashierFilter] = useState('all');
  const [customerTypeFilter, setCustomerTypeFilter] = useState<'all' | CustomerType>('all');
  const [viewing, setViewing] = useState<Sale | null>(null);

  const sales = useLiveQuery(() => db.sales.orderBy('created_at').reverse().toArray(), [], []);

  const period = useMemo(() => {
    const from = new Date(`${fromDate}T12:00:00`);
    const to = new Date(`${toDate}T12:00:00`);
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from > to) return null;
    return { fromIso: startOfDayIso(from), toIso: endOfDayIso(to) };
  }, [fromDate, toDate]);

  const lineRows = useMemo(() => buildItemizedRows(sales), [sales]);

  const cashierOptions = useMemo(() => {
    const names = new Set<string>();
    for (const sale of sales) if (sale.sold_by_name) names.add(sale.sold_by_name);
    return Array.from(names).sort((a, b) => a.localeCompare(b));
  }, [sales]);

  const customerTypeOptions = useMemo(() => {
    const present = new Set<CustomerType>();
    for (const sale of sales) present.add(sale.customer_type ?? 'walk_in');
    return ALL_CUSTOMER_TYPE_VALUES.filter((value) => present.has(value));
  }, [sales]);

  const filtered = useMemo(
    () =>
      period
        ? filterItemizedRows(lineRows, {
            fromIso: period.fromIso,
            toIso: period.toIso,
            search,
            type: typeFilter,
            status: statusFilter,
            cashier: cashierFilter,
            customerType: customerTypeFilter,
          })
        : [],
    [lineRows, period, search, typeFilter, statusFilter, cashierFilter, customerTypeFilter],
  );

  const summary = useMemo(() => summarizeItemizedRows(filtered), [filtered]);

  const exportData = () => itemizedExportRows(filtered, showCost);

  function exportExcel() {
    const data = exportData();
    if (data.length === 0) return;
    const worksheet = XLSX.utils.json_to_sheet(data);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, 'Itemized Sales');
    XLSX.writeFile(workbook, `itemized-sales-${fromDate}-to-${toDate}.xlsx`);
    toast('success', `${data.length} itemized line${data.length === 1 ? '' : 's'} exported to Excel`);
  }

  function exportCsv() {
    const data = exportData();
    if (data.length === 0) return;
    const headers = Object.keys(data[0]);
    const lines = [headers, ...data.map((record) => headers.map((key) => record[key] ?? ''))].map((cells) =>
      cells.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(','),
    );
    const blob = new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `itemized-sales-${fromDate}-to-${toDate}.csv`;
    link.click();
    URL.revokeObjectURL(url);
    toast('success', `${data.length} itemized line${data.length === 1 ? '' : 's'} exported to CSV`);
  }

  const columns: Column<ItemizedRow>[] = [
    {
      key: 'date',
      header: 'Date',
      nowrap: true,
      render: (row) => <span className="text-xs text-slate-300">{formatDateTime(row.sale.created_at)}</span>,
    },
    {
      key: 'receipt',
      header: 'Receipt #',
      nowrap: true,
      render: (row) => (
        <button
          className="font-mono text-xs text-emerald-300 hover:underline"
          title="Open receipt"
          onClick={() => setViewing(row.sale)}
        >
          {row.sale.receipt_no}
        </button>
      ),
    },
    {
      key: 'item',
      header: 'Item Name',
      render: (row) => (
        <div className="min-w-0">
          <div className="truncate text-slate-200">{row.item.name}</div>
          <span className={`badge mt-0.5 ${ITEM_TYPE_BADGE[row.item.type]}`}>
            {row.item.type === 'serialized' ? 'Device' : 'Accessory'}
          </span>
        </div>
      ),
    },
    {
      key: 'identifier',
      header: 'IMEI / Serial / SKU',
      nowrap: true,
      render: (row) => <span className="font-mono text-[11px] text-slate-400">{row.item.serial_or_sku}</span>,
    },
    { key: 'qty', header: 'Qty', align: 'right', render: (row) => row.qty },
    {
      key: 'unitPrice',
      header: 'Unit Price',
      align: 'right',
      nowrap: true,
      render: (row) => formatCurrency(row.item.unit_price || 0, settings),
    },
    {
      key: 'lineTotal',
      header: 'Line Total',
      align: 'right',
      nowrap: true,
      render: (row) => <span className="font-semibold text-slate-100">{formatCurrency(row.lineTotal, settings)}</span>,
    },
    ...(showCost
      ? [
          {
            key: 'cost',
            header: 'Unit Cost / Profit',
            align: 'right' as const,
            nowrap: true,
            render: (row: ItemizedRow) => (
              <div>
                <div className="text-xs text-slate-400">{formatCurrency(row.item.cost_price || 0, settings)}</div>
                <div
                  className={`text-xs font-semibold ${
                    row.profit >= 0 ? 'text-emerald-300' : 'text-red-300'
                  }`}
                >
                  {formatCurrency(row.profit, settings)}
                </div>
              </div>
            ),
          },
        ]
      : []),
    {
      key: 'customer',
      header: 'Customer',
      render: (row) => (
        <div className="min-w-0">
          <div className="truncate text-slate-200">{row.sale.customer_name ?? 'Walk-in'}</div>
          <span className={`badge mt-0.5 ${customerTypeBadge(row.sale.customer_type ?? 'walk_in')}`}>
            {customerTypeLabel(row.sale.customer_type ?? 'walk_in')}
          </span>
        </div>
      ),
    },
    {
      key: 'cashier',
      header: 'Cashier',
      nowrap: true,
      render: (row) => <span className="text-xs text-slate-300">{row.sale.sold_by_name ?? '—'}</span>,
    },
    {
      key: 'status',
      header: 'Status',
      nowrap: true,
      render: (row) => (
        <span
          className={`badge ${
            row.sale.status === 'returned' ? 'bg-red-500/15 text-red-300' : 'bg-emerald-500/15 text-emerald-300'
          }`}
        >
          {row.sale.status === 'returned' ? 'Returned' : 'Completed'}
        </span>
      ),
    },
  ];

  return (
    <>
      <div className="card flex flex-wrap items-end gap-3 p-4">
        <div>
          <label className="label">From</label>
          <input type="date" className="input w-40" value={fromDate} onChange={(e) => setFromDate(e.target.value)} />
        </div>
        <div>
          <label className="label">To</label>
          <input type="date" className="input w-40" value={toDate} onChange={(e) => setToDate(e.target.value)} />
        </div>
        <div className="relative min-w-[13rem] flex-1">
          <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-500" />
          <input
            className="input w-full pl-9"
            placeholder="Item, IMEI / serial / SKU, receipt or customer…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <select
          className="input w-full sm:w-40"
          value={typeFilter}
          onChange={(e) => setTypeFilter(e.target.value as typeof typeFilter)}
        >
          <option value="all">All item types</option>
          <option value="serialized">Devices (Serialized)</option>
          <option value="accessory">Accessories</option>
        </select>
        <select
          className="input w-full sm:w-36"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)}
        >
          <option value="all">All statuses</option>
          <option value="completed">Completed</option>
          <option value="returned">Returned</option>
        </select>
        <select
          className="input w-full sm:w-40"
          value={cashierFilter}
          onChange={(e) => setCashierFilter(e.target.value)}
        >
          <option value="all">All cashiers</option>
          {cashierOptions.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
        <select
          className="input w-full sm:w-40"
          value={customerTypeFilter}
          onChange={(e) => setCustomerTypeFilter(e.target.value as typeof customerTypeFilter)}
        >
          <option value="all">All customer types</option>
          {customerTypeOptions.map((value) => (
            <option key={value} value={value}>
              {customerTypeLabel(value)}
            </option>
          ))}
        </select>
        <div className="ml-auto flex gap-2">
          <button className="btn-secondary !px-3 !py-1.5 text-xs" onClick={exportExcel} disabled={filtered.length === 0}>
            <FileSpreadsheet className="h-3.5 w-3.5" /> Export Excel
          </button>
          <button className="btn-secondary !px-3 !py-1.5 text-xs" onClick={exportCsv} disabled={filtered.length === 0}>
            <Download className="h-3.5 w-3.5" /> Export CSV
          </button>
        </div>
      </div>

      <div className="card p-4">
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          <div className="rounded-lg bg-navy-800 p-3">
            <div className="text-[10px] uppercase tracking-wide text-slate-500">Total Lines / Qty Sold</div>
            <div className="mt-1 text-lg font-bold text-slate-100">
              {summary.lines} <span className="text-xs font-medium text-slate-400">line{summary.lines === 1 ? '' : 's'}</span>
            </div>
            <div className="text-[11px] text-slate-500">
              {summary.qty} unit{summary.qty === 1 ? '' : 's'} · {summary.receipts} receipt{summary.receipts === 1 ? '' : 's'}
            </div>
          </div>
          <div className="rounded-lg bg-navy-800 p-3">
            <div className="text-[10px] uppercase tracking-wide text-slate-500">Total Revenue</div>
            <div className="mt-1 text-lg font-bold text-emerald-300">{formatCurrency(summary.revenue, settings)}</div>
            <div className="text-[11px] text-slate-500">qty × unit price</div>
          </div>
          {showCost && (
            <div className="rounded-lg bg-navy-800 p-3">
              <div className="text-[10px] uppercase tracking-wide text-slate-500">Total Gross Profit</div>
              <div className={`mt-1 text-lg font-bold ${summary.profit >= 0 ? 'text-slate-100' : 'text-red-300'}`}>
                {formatCurrency(summary.profit, settings)}
              </div>
              <div className="text-[11px] text-slate-500">
                {summary.marginPct}% margin · cost {formatCurrency(summary.cost, settings)}
              </div>
            </div>
          )}
        </div>
        {showCost && (summary.discounts > 0 || summary.dispatchFees > 0) && (
          <p className="mt-2 text-[10px] leading-relaxed text-slate-500">
            Line values are gross of the {formatCurrency(summary.discounts, settings)} discounted on these receipts and
            exclude {formatCurrency(summary.dispatchFees, settings)} of dispatch fees, so after both these receipts carry{' '}
            {formatCurrency(summary.pnlGrossProfit, settings)} of gross profit — before the Profit &amp; Loss statement
            nets any refunds.
          </p>
        )}
        {!period && (
          <p className="mt-2 text-[10px] text-amber-300">
            The start date must be on or before the end date, so no lines are listed.
          </p>
        )}

        <div className="mt-3">
          <ResponsiveTable
            data={filtered}
            columns={columns}
            rowKey={(row) => row.key}
            minWidth={showCost ? '1240px' : '1080px'}
            emptyState={
              <p className="px-3 py-8 text-center text-xs text-slate-500">
                No itemized lines match the current filters.
              </p>
            }
            mobileCard={(row) => (
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="truncate text-sm font-semibold text-slate-100">{row.item.name}</div>
                    <div className="mt-0.5 font-mono text-[10px] text-slate-500">{row.item.serial_or_sku}</div>
                  </div>
                  <span
                    className={`badge shrink-0 ${
                      row.sale.status === 'returned' ? 'bg-red-500/15 text-red-300' : 'bg-emerald-500/15 text-emerald-300'
                    }`}
                  >
                    {row.sale.status === 'returned' ? 'Returned' : 'Completed'}
                  </span>
                </div>
                <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
                  <span className="text-slate-500">Receipt</span>
                  <button
                    className="truncate text-right font-mono text-[11px] text-emerald-300"
                    onClick={() => setViewing(row.sale)}
                  >
                    {row.sale.receipt_no}
                  </button>
                  <span className="text-slate-500">Sold</span>
                  <span className="truncate text-right text-slate-300">{formatDateTime(row.sale.created_at)}</span>
                  <span className="text-slate-500">Type</span>
                  <span className={`badge w-fit ${ITEM_TYPE_BADGE[row.item.type]}`}>
                    {row.item.type === 'serialized' ? 'Device' : 'Accessory'}
                  </span>
                  <span className="text-slate-500">Qty × Unit price</span>
                  <span className="text-right text-slate-300">
                    {row.qty} × {formatCurrency(row.item.unit_price || 0, settings)}
                  </span>
                  <span className="text-slate-500">Line total</span>
                  <span className="text-right font-semibold text-emerald-300">
                    {formatCurrency(row.lineTotal, settings)}
                  </span>
                  {showCost && (
                    <>
                      <span className="text-slate-500">Unit cost / Profit</span>
                      <span className="text-right text-slate-300">
                        {formatCurrency(row.item.cost_price || 0, settings)} ·{' '}
                        <span className={row.profit >= 0 ? 'text-emerald-300' : 'text-red-300'}>
                          {formatCurrency(row.profit, settings)}
                        </span>
                      </span>
                    </>
                  )}
                  <span className="text-slate-500">Customer</span>
                  <span className="truncate text-right text-slate-300">
                    {row.sale.customer_name ?? 'Walk-in'}
                    <span className="ml-1 text-[10px] text-slate-500">
                      {customerTypeLabel(row.sale.customer_type ?? 'walk_in')}
                    </span>
                  </span>
                  <span className="text-slate-500">Cashier</span>
                  <span className="truncate text-right text-slate-300">{row.sale.sold_by_name ?? '—'}</span>
                </div>
                <div className="mt-3 flex justify-end border-t border-navy-700 pt-2">
                  <button className="btn-secondary !px-3 !py-1.5 text-xs" onClick={() => setViewing(row.sale)}>
                    <Eye className="h-3.5 w-3.5" /> Receipt
                  </button>
                </div>
              </div>
            )}
          />
        </div>

        <p className="mt-3 border-t border-navy-700 pt-2 text-[11px] text-slate-500">
          {summary.lines} line{summary.lines === 1 ? '' : 's'} from {summary.receipts} receipt
          {summary.receipts === 1 ? '' : 's'} in the selected range.
        </p>
      </div>

      {viewing && <SaleDetailModal sale={viewing} onClose={() => setViewing(null)} />}
    </>
  );
}

function SaleDetailModal({ sale: saleProp, onClose }: { sale: Sale; onClose: () => void }) {
  const { settings } = useAuth();
  // Local copy so the acceptance mark lands in the header the moment it is captured.
  const [sale, setSale] = useState(saleProp);
  const [receipt, setReceipt] = useState(false);
  const [notifying, setNotifying] = useState(false);
  useEffect(() => setSale(saleProp), [saleProp]);
    const customer = useLiveQuery(
    async () => (sale.customer_id ? db.customers.get(sale.customer_id) : undefined),
    [sale.customer_id],
  );
  const credit = useLiveQuery(
    async () => (sale.credit_account_id ? db.credit_accounts.get(sale.credit_account_id) : undefined),
    [sale.credit_account_id],
  );
  // Only the SKUs on this receipt, so opening a sale never pulls every photo in the store into memory.
  const photos = useLiveQuery(
    async () => {
      const ids = sale.items.filter((item) => item.type === 'accessory').map((item) => item.entity_id);
      if (ids.length === 0) return new Map<string, Product>();
      return new Map((await db.products.where('id').anyOf(ids).toArray()).map((p) => [p.id, p]));
    },
    [sale],
    new Map<string, Product>(),
  );
  const phone = credit?.customer_phone || customer?.phone || '';
  return (
    <>
    <Modal open onClose={onClose} title={`Sale ${sale.receipt_no}`} wide>
      <div className="mb-3 grid gap-x-6 gap-y-1 text-xs sm:grid-cols-2">
        <p className="text-slate-400">
          Date: <span className="text-slate-200">{formatDateTime(sale.created_at)}</span>
        </p>
        <p className="text-slate-400">
          Cashier: <span className="text-slate-200">{sale.sold_by_name ?? '—'}</span>
        </p>
        <p className="text-slate-400">
          Customer: <span className="text-slate-200">{sale.customer_name ?? 'Walk-in'}</span>
          <span className={`badge ml-2 ${customerTypeBadge(sale.customer_type ?? 'walk_in')}`}>
            {customerTypeLabel(sale.customer_type ?? 'walk_in')}
          </span>
        </p>
        <p className="text-slate-400">
          Status: <span className="text-slate-200">{sale.status}</span>
        </p>
        {isSigned(sale) && (
          <div className="sm:col-span-2">
            <p className="flex flex-wrap items-center gap-2">
              <span className="badge bg-emerald-500/15 text-emerald-300">
                <PenLine className="h-3 w-3" />
                Signed by {(sale.customer_signed_name || sale.customer_name || 'customer').trim()}
              </span>
              {sale.customer_signed_at && (
                <span className="text-slate-400">{formatDateTime(sale.customer_signed_at)}</span>
              )}
              {!sale.customer_signature && <span className="text-slate-500">(typed)</span>}
            </p>
            {sale.customer_signature && (
              <img
                src={sale.customer_signature}
                alt={`Signature of ${sale.customer_signed_name || 'the customer'}`}
                className="mt-1.5 h-16 w-36 rounded-md bg-white object-contain p-1"
              />
            )}
          </div>
        )}
        {sale.receipt_downloaded_at && (
          <p className="text-slate-400 sm:col-span-2">
            <span className="badge bg-sky-500/15 text-sky-300">
              <Download className="h-3 w-3" /> Receipt downloaded
            </span>
            <span className="ml-2 text-slate-200">
              {formatDateTime(sale.receipt_downloaded_at)}
              {(sale.receipt_download_count ?? 1) > 1 ? ` · opened ${(sale.receipt_download_count ?? 1)} times` : ''}
            </span>
          </p>
        )}
        {sale.company_name && (
          <p className="text-slate-400">
            Company: <span className="text-slate-200">{sale.company_name}</span>
          </p>
        )}
        {sale.customer_tax_reg_no && (
          <p className="text-slate-400">
            Tax Reg No: <span className="font-mono text-slate-200">{sale.customer_tax_reg_no}</span>
          </p>
        )}
        {sale.price_tier === 'wholesale' && (
          <p className="text-slate-400">
            Price tier: <span className="badge bg-emerald-500/15 text-emerald-300">Wholesale</span>
          </p>
        )}
        {sale.delivery_address && (
          <p className="text-slate-400">
            Deliver to: <span className="text-slate-200">{sale.delivery_address}</span>
          </p>
        )}
      </div>
      {(sale.pod_signature || sale.pod_recipient) && (
        <div className="mb-3 rounded-lg border border-navy-700 bg-navy-800/60 p-3">
          <h3 className="flex items-center gap-1.5 text-xs font-semibold text-emerald-300">
            <PenLine className="h-3.5 w-3.5" /> Proof of delivery
          </h3>
          <p className="mt-1 text-xs text-slate-300">
            {sale.pod_recipient || 'Receiver'}
            {sale.delivered_at ? ` · ${formatDateTime(sale.delivered_at)}` : ''}
          </p>
          {sale.pod_by_name && (
            <p className="mt-0.5 text-[11px] text-slate-500">Confirmed by {sale.pod_by_name}</p>
          )}
          {sale.pod_note && <p className="mt-1 text-[11px] italic text-slate-400">“{sale.pod_note}”</p>}
          <div className="mt-2 flex flex-wrap items-end gap-3">
            {sale.pod_signature && (
              <figure className="m-0">
                <img
                  src={sale.pod_signature}
                  alt={`Signature of ${sale.pod_recipient || 'the receiver'}`}
                  className="h-20 w-40 rounded-md bg-white object-contain p-1"
                />
                <figcaption className="mt-1 text-[10px] text-slate-500">Receiver&apos;s mark</figcaption>
              </figure>
            )}
            {sale.pod_photo && (
              <figure className="m-0">
                <img
                  src={sale.pod_photo}
                  alt="Drop-off"
                  className="h-20 w-20 rounded-md border border-navy-700 object-cover"
                />
                <figcaption className="mt-1 text-[10px] text-slate-500">Drop-off photo</figcaption>
              </figure>
            )}
          </div>
        </div>
      )}
      <div className="mb-3 flex flex-wrap items-center justify-end gap-2">
        <button className="btn-secondary !px-3 !py-1.5 text-xs" onClick={() => setReceipt(true)}>
          <Printer className="h-3.5 w-3.5" /> Print / View Receipt
        </button>
        <SaleSignatureButton sale={sale} onSaved={setSale} />
        <SendSigningLinkButton sale={sale} settings={settings} customerPhone={phone} />
        {phone && (
          <a
            className="btn-secondary !px-3 !py-1.5 text-xs"
            href={whatsappLink(phone, buildSaleWhatsAppMessage({ settings, sale, credit }), settings)}
            target="_blank"
            rel="noreferrer"
          >
            <MessageCircle className="h-3.5 w-3.5" /> Send receipt on WhatsApp
          </a>
        )}
        {sale.delivery_status && (
          <button
            className="btn-secondary !px-3 !py-1.5 text-xs !text-emerald-300"
            onClick={() => setNotifying(true)}
            title="Send the buyer their rider's name and number, the address and the digital receipt"
          >
            <Send className="h-3.5 w-3.5" /> Notify Customer
          </button>
        )}
      </div>
      <div className="table-frame max-h-[55vh] overflow-x-auto">
        <table className="w-full" style={{ minWidth: '440px' }}>
          <thead>
            <tr>
              <th className="th">Item</th>
            <th className="th">Qty</th>
            <th className="th text-right">Price</th>
            <th className="th text-right">Line total</th>
          </tr>
        </thead>
        <tbody>
          {sale.items.map((item, index) => (
            <tr key={index}>
              <td className="td">
                <div className="flex items-start gap-2">
                  {item.type === 'accessory' && (
                    <ItemImage
                      name={item.name}
                      category={photos.get(item.entity_id)?.category}
                      imageUrl={photos.get(item.entity_id)?.image_url}
                      className="h-8 w-8"
                    />
                  )}
                  <div className="min-w-0">
                    <div className="text-slate-200">{collapseRepeatedBrand(item.name)}</div>
                    <div className="font-mono text-[10px] text-slate-500">
                      {item.type === 'serialized' ? `IMEI/SN ${item.serial_or_sku}` : `SKU ${item.serial_or_sku}`}
                    </div>
                  </div>
                </div>
              </td>
              <td className="td">{item.qty}</td>
              <td className="td text-right">{formatCurrency(item.unit_price, settings)}</td>
              <td className="td text-right">{formatCurrency(item.unit_price * item.qty, settings)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>
      <div className="mt-3 space-y-1 border-t border-navy-700 pt-3 text-sm">
        <div className="flex justify-between text-slate-400">
          <span>Subtotal</span>
          <span>{formatCurrency(sale.subtotal, settings)}</span>
        </div>
        {sale.discount_amount > 0 && (
          <div className="flex justify-between text-amber-300">
            <span>Discount</span>
            <span>-{formatCurrency(sale.discount_amount, settings)}</span>
          </div>
        )}
        {sale.dispatch_fee ? (
          <div className="flex justify-between text-sky-300">
            <span>Dispatch fee</span>
            <span>{formatCurrency(sale.dispatch_fee, settings)}</span>
          </div>
        ) : null}
        <div className="flex justify-between font-bold text-slate-100">
          <span>Total</span>
          <span>{formatCurrency(sale.total, settings)}</span>
        </div>
        {sale.payments.map((payment, index) => (
          <div key={index} className="flex justify-between text-xs text-slate-400">
            <span>{payment.method}</span>
            <span>{formatCurrency(payment.amount, settings)}</span>
          </div>
        ))}
        {sale.returned_items && sale.returned_items.length > 0 && (
          <div className="mt-3 rounded-lg border border-red-500/30 bg-red-950/40 p-3">
            <p className="mb-1 text-xs font-semibold text-red-300">
              Returned {sale.returned_at ? `on ${formatDateTime(sale.returned_at)}` : ''}
            </p>
            {sale.returned_items.map((item, index) => (
              <p key={index} className="text-xs text-red-300/90">
                {collapseRepeatedBrand(item.name)} — refund {formatCurrency(item.refund_amount, settings)}
                {item.restocked ? ' (restocked)' : ''}
              </p>
            ))}
          </div>
        )}
      </div>
    </Modal>
      {receipt && <ReceiptModal sale={sale} credit={credit} onClose={() => setReceipt(false)} />}
      {notifying && (
        <NotifyCustomerModal
          sale={sale}
          open
          onClose={() => setNotifying(false)}
          customerPhone={phone || undefined}
          customerEmail={customer?.email}
        />
      )}
    </>
  );
}

/**
 * The whole-receipt cancel: no line picking, because a void says the sale never stood. The reason
 * is required — unlike a partial return, nothing about a void is self-explanatory from the data.
 */
function VoidSaleModal({
  sale,
  onClose,
  onVoid,
}: {
  sale: Sale;
  onClose: () => void;
  onVoid: (reason: string) => Promise<void>;
}) {
  const { settings } = useAuth();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const { refund } = useMemo(
    () => returnRefund(sale, sale.items.map((item) => ({ entity_id: item.entity_id, qty: item.qty }))),
    [sale],
  );

  async function submit() {
    if (!reason.trim()) return;
    setBusy(true);
    try {
      await onVoid(reason.trim());
      onClose();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={`Void receipt — ${sale.receipt_no}`}
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button className="btn-danger" disabled={busy || !reason.trim()} onClick={() => void submit()}>
            <Ban className="h-4 w-4" />
            {busy ? 'Voiding…' : `Void & refund ${formatCurrency(refund, settings)}`}
          </button>
        </div>
      }
    >
      <p className="text-sm text-slate-300">
        Every item goes back to stock and the receipt is cancelled for revenue and the drawer count. A voided
        receipt stays visible in the sales list, so this is auditable rather than erased.
      </p>
      <div className="mt-4">
        <label className="label">Reason for voiding</label>
        <textarea
          className="input min-h-[72px]"
          maxLength={200}
          placeholder="Customer changed their mind, duplicate receipt, wrong till…"
          value={reason}
          onChange={(event) => setReason(event.target.value)}
        />
      </div>
    </Modal>
  );
}

interface ReturnSelection {
  item: SaleItem;
  selected: boolean;
  restock: 'none' | 'in_stock' | 'damaged';
}

function ReturnModal({
  sale,
  onClose,
  onReturned,
}: {
  sale: Sale;
  onClose: () => void;
  onReturned: (items: ReturnedItem[], restockTargets: RestockSpec[]) => Promise<void>;
}) {
  const { settings } = useAuth();
    const [selections, setSelections] = useState<ReturnSelection[]>(
    sale.items.map((item) => ({
      item,
      selected: true,
      restock: item.type === 'serialized' ? 'in_stock' : 'none',
    })),
  );
  const [busy, setBusy] = useState(false);

  // Same proration the P&L and cash-flow ledger apply after the return is saved, so the preview
  // the operator approves is the figure that lands in the books.
  const { gross: refundTotal, discountShare, refund: netRefund } = useMemo(
    () =>
      returnRefund(
        sale,
        selections.filter((s) => s.selected).map((s) => ({ entity_id: s.item.entity_id, qty: s.item.qty })),
      ),
    [sale, selections],
  );

  async function submit() {
    const chosen = selections.filter((s) => s.selected);
    if (chosen.length === 0) return;
    setBusy(true);
    try {
      const returnedItems: ReturnedItem[] = chosen.map((s) => ({
        entity_id: s.item.entity_id,
        type: s.item.type,
        name: s.item.name,
        serial_or_sku: s.item.serial_or_sku,
        qty: s.item.qty,
        refund_amount: netRefund,
        restocked: s.restock !== 'none',
      }));
      const restockTargets: RestockSpec[] = chosen
        .filter((s) => s.item.type === 'serialized' && s.restock !== 'none')
        .map((s) => ({ unit_id: s.item.entity_id, new_status: s.restock as RestockSpec['new_status'] }));
      await onReturned(returnedItems, restockTargets);
      onClose();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={`Return / Refund — ${sale.receipt_no}`}
      wide
      footer={
        <div className="flex justify-end gap-2">
          <button className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn-danger"
            disabled={busy || !selections.some((s) => s.selected)}
            onClick={() => void submit()}
          >
            <RotateCcw className="h-4 w-4" />
            {busy ? 'Processing…' : `Confirm Return (${formatCurrency(netRefund, settings)})`}
          </button>
        </div>
      }
    >
      <div className="table-frame max-h-[55vh] overflow-x-auto">
        <table className="w-full" style={{ minWidth: '460px' }}>
          <thead>
            <tr>
              <th className="th">Return?</th>
            <th className="th">Item</th>
            <th className="th">Restock as</th>
          </tr>
        </thead>
        <tbody>
          {selections.map((selection, index) => (
            <tr key={index} className={selection.selected ? '' : 'opacity-50'}>
              <td className="td">
                <input
                  type="checkbox"
                  checked={selection.selected}
                  onChange={(e) =>
                    setSelections((current) =>
                      current.map((s, i) => (i === index ? { ...s, selected: e.target.checked } : s)),
                    )
                  }
                />
              </td>
              <td className="td">
                <div className="text-slate-200">{selection.item.name}</div>
                <div className="font-mono text-[10px] text-slate-500">{selection.item.serial_or_sku}</div>
              </td>
              <td className="td">
                {selection.item.type === 'serialized' ? (
                  <>
                    <select
                      className="input w-40 !py-1 text-xs"
                      value={selection.restock}
                      onChange={(e) =>
                        setSelections((current) =>
                          current.map((s, i) =>
                            i === index ? { ...s, restock: e.target.value as ReturnSelection['restock'] } : s,
                          ),
                        )
                      }
                    >
                      <option value="in_stock">Back to In Stock (sellable)</option>
                      <option value="damaged">Damaged / Quarantine</option>
                      <option value="none">Do not restock</option>
                    </select>
                    {selection.restock === 'damaged' && (
                      <p className="mt-1 text-[10px] text-amber-300">Excluded from POS search until re-checked.</p>
                    )}
                  </>
                ) : (
                  <span className="text-xs text-slate-500">Qty {selection.item.qty} back to stock</span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>
      <div className="mt-4 flex items-center justify-between rounded-lg bg-navy-800 p-3">
        <div className="text-xs text-slate-400">
          Item total {formatCurrency(refundTotal, settings)}
          {discountShare > 0 && <> − discount share {formatCurrency(discountShare, settings)}</>}
        </div>
        <div className="text-sm font-bold text-emerald-300">Refund: {formatCurrency(netRefund, settings)}</div>
      </div>
    </Modal>
  );
}
