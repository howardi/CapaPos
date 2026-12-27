import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Eye, History, MessageCircle, RotateCcw, Search } from 'lucide-react';
import { db, returnSale, round2, type RestockSpec } from '../db/dexie';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { EmptyState } from '../components/EmptyState';
import { Modal } from '../components/Modal';
import { ResponsiveTable, type Column } from '../components/ResponsiveTable';
import type { CustomerType, ReturnedItem, Sale, SaleItem } from '../lib/types';
import { customerTypeBadge, customerTypeLabel } from '../lib/customerTypes';
import { CustomerTypeChips } from './CustomersPage';
import { formatDateTime } from '../lib/utils';
import { formatCurrency } from '../utils/currency';
import { buildSaleWhatsAppMessage, whatsappLink } from '../lib/whatsapp';

export function SalesPage() {
  const { user, settings } = useAuth();
  const { toast } = useToast();
  const canReturn = user!.role !== 'cashier';
  
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'completed' | 'returned'>('all');
  const [typeFilter, setTypeFilter] = useState<CustomerType | 'all'>('all');
  const [viewing, setViewing] = useState<Sale | null>(null);
  const [returning, setReturning] = useState<Sale | null>(null);

  const sales = useLiveQuery(() => db.sales.orderBy('created_at').reverse().toArray(), [], []);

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
      const hay =
        `${sale.receipt_no} ${sale.customer_name ?? ''} ${sale.company_name ?? ''} ${sale.items
          .map((i) => i.serial_or_sku)
          .join(' ')}`.toLowerCase();
      return hay.includes(q);
    });
  }, [sales, search, statusFilter, typeFilter]);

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
        <div className="space-y-0.5">
          {sale.items.map((item, index) => (
            <div key={index} className="truncate text-xs text-slate-400">
              {item.qty}× {item.name}
            </div>
          ))}
        </div>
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
      render: (sale) => (
        <span
          className={`badge ${
            sale.status === 'returned' ? 'bg-red-500/15 text-red-300' : 'bg-emerald-500/15 text-emerald-300'
          }`}
        >
          {sale.status === 'returned' ? 'Returned' : 'Completed'}
        </span>
      ),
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
          {canReturn && sale.status === 'completed' && (
            <button
              className="btn-ghost !p-1 text-amber-400 hover:text-amber-300"
              title="Return / refund"
              onClick={() => setReturning(sale)}
            >
              <RotateCcw className="h-4 w-4" />
            </button>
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
              <span
                className={`badge shrink-0 ${
                  sale.status === 'returned' ? 'bg-red-500/15 text-red-300' : 'bg-emerald-500/15 text-emerald-300'
                }`}
              >
                {sale.status === 'returned' ? 'Returned' : 'Completed'}
              </span>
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
              <span className="truncate text-right text-slate-300">
                {sale.items.map((item) => `${item.qty}× ${item.name}`).join(', ')}
              </span>
              <span className="text-slate-500">Total</span>
              <span className="text-right font-semibold text-emerald-300">{formatCurrency(sale.total, settings)}</span>
            </div>
            <div className="mt-3 flex flex-wrap justify-end gap-2 border-t border-navy-700 pt-2">
              <button className="btn-secondary !px-3 !py-1.5 text-xs" onClick={() => setViewing(sale)}>
                <Eye className="h-3.5 w-3.5" /> Receipt
              </button>
              {canReturn && sale.status === 'completed' && (
                <button className="btn-secondary !px-3 !py-1.5 text-xs !text-amber-400" onClick={() => setReturning(sale)}>
                  <RotateCcw className="h-3.5 w-3.5" /> Return
                </button>
              )}
            </div>
          </div>
        )}
      />

      {viewing && <SaleDetailModal sale={viewing} onClose={() => setViewing(null)} />}
      {returning && (
        <ReturnModal
          sale={returning}
          onClose={() => setReturning(null)}
          onReturned={async (items, restockTargets) => {
            await returnSale(returning.id, items, restockTargets, user!.id, settings.branch_id);
            toast('success', `Return recorded for ${returning.receipt_no}`);
          }}
        />
      )}
    </div>
  );
}

function SaleDetailModal({ sale, onClose }: { sale: Sale; onClose: () => void }) {
  const { settings } = useAuth();
    const customer = useLiveQuery(
    async () => (sale.customer_id ? db.customers.get(sale.customer_id) : undefined),
    [sale.customer_id],
  );
  const credit = useLiveQuery(
    async () => (sale.credit_account_id ? db.credit_accounts.get(sale.credit_account_id) : undefined),
    [sale.credit_account_id],
  );
  const phone = credit?.customer_phone || customer?.phone || '';
  return (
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
      {phone && (
        <div className="mb-3 flex justify-end">
          <a
            className="btn-secondary !px-3 !py-1.5 text-xs"
            href={whatsappLink(phone, buildSaleWhatsAppMessage({ settings, sale, credit }), settings)}
            target="_blank"
            rel="noreferrer"
          >
            <MessageCircle className="h-3.5 w-3.5" /> Send receipt on WhatsApp
          </a>
        </div>
      )}
      <div className="overflow-x-auto">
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
                <div className="text-slate-200">{item.name}</div>
                <div className="font-mono text-[10px] text-slate-500">
                  {item.type === 'serialized' ? `IMEI/SN ${item.serial_or_sku}` : `SKU ${item.serial_or_sku}`}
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
                {item.name} — refund {formatCurrency(item.refund_amount, settings)}
                {item.restocked ? ' (restocked)' : ''}
              </p>
            ))}
          </div>
        )}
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

  const refundTotal = useMemo(
    () =>
      selections
        .filter((s) => s.selected)
        .reduce((sum, s) => sum + round2(s.item.unit_price * s.item.qty), 0),
    [selections],
  );
  const discountShare =
    sale.subtotal > 0
      ? selections.filter((s) => s.selected).reduce((sum, s) => sum + s.item.unit_price * s.item.qty, 0) *
        (sale.discount_amount ?? 0) / (sale.subtotal ?? 0)
      : 0;
  const netRefund = round2(refundTotal - discountShare);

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
      <div className="overflow-x-auto">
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
