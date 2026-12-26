import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Eye, History, MessageCircle, RotateCcw, Search } from 'lucide-react';
import { db, returnSale, round2, type RestockSpec } from '../db/dexie';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { EmptyState } from '../components/EmptyState';
import { Modal } from '../components/Modal';
import type { ReturnedItem, Sale, SaleItem } from '../lib/types';
import { formatDateTime, formatMoney } from '../lib/utils';
import { buildSaleWhatsAppMessage, whatsappLink } from '../lib/whatsapp';

export function SalesPage() {
  const { user, settings } = useAuth();
  const { toast } = useToast();
  const canReturn = user!.role !== 'cashier';
  const symbol = settings.currency_symbol;

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'completed' | 'returned'>('all');
  const [viewing, setViewing] = useState<Sale | null>(null);
  const [returning, setReturning] = useState<Sale | null>(null);

  const sales = useLiveQuery(() => db.sales.orderBy('created_at').reverse().toArray(), [], []);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return sales.filter((sale) => {
      if (statusFilter !== 'all' && sale.status !== statusFilter) return false;
      if (!q) return true;
      const hay =
        `${sale.receipt_no} ${sale.customer_name ?? ''} ${sale.items.map((i) => i.serial_or_sku).join(' ')}`.toLowerCase();
      return hay.includes(q);
    });
  }, [sales, search, statusFilter]);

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
      <div className="flex items-center gap-2 border-b border-navy-700 p-3">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-500" />
          <input
            className="input w-72 pl-9"
            placeholder="Receipt, IMEI or customer…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <select className="input w-40" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)}>
          <option value="all">All statuses</option>
          <option value="completed">Completed</option>
          <option value="returned">Returned</option>
        </select>
        <div className="flex-1" />
        <span className="text-xs text-slate-500">{filtered.length} sale{filtered.length === 1 ? '' : 's'}</span>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full min-w-[820px]">
          <thead>
            <tr>
              <th className="th">Receipt</th>
              <th className="th">Date</th>
              <th className="th">Customer</th>
              <th className="th">Items</th>
              <th className="th text-right">Total</th>
              <th className="th">Status</th>
              <th className="th" />
            </tr>
          </thead>
          <tbody>
            {filtered.map((sale) => (
              <tr key={sale.id} className="hover:bg-navy-800/50">
                <td className="td font-mono text-xs">{sale.receipt_no}</td>
                <td className="td text-xs">{formatDateTime(sale.created_at)}</td>
                <td className="td">{sale.customer_name ?? 'Walk-in'}</td>
                <td className="td">
                  {sale.items.map((item, index) => (
                    <div key={index} className="truncate text-xs text-slate-400">
                      {item.qty}× {item.name}
                    </div>
                  ))}
                </td>
                <td className="td text-right font-semibold text-emerald-300">{formatMoney(sale.total, symbol)}</td>
                <td className="td">
                  <span
                    className={`badge ${
                      sale.status === 'returned' ? 'bg-red-500/15 text-red-300' : 'bg-emerald-500/15 text-emerald-300'
                    }`}
                  >
                    {sale.status === 'returned' ? 'Returned' : 'Completed'}
                  </span>
                </td>
                <td className="td">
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
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {filtered.length === 0 && (
          <p className="px-3 py-8 text-center text-xs text-slate-500">No sales match the current filters.</p>
        )}
      </div>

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
  const symbol = settings.currency_symbol;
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
        </p>
        <p className="text-slate-400">
          Status: <span className="text-slate-200">{sale.status}</span>
        </p>
      </div>
      {phone && (
        <div className="mb-3 flex justify-end">
          <a
            className="btn-secondary !px-3 !py-1.5 text-xs"
            href={whatsappLink(phone, buildSaleWhatsAppMessage({ settings, sale, credit }))}
            target="_blank"
            rel="noreferrer"
          >
            <MessageCircle className="h-3.5 w-3.5" /> Send receipt on WhatsApp
          </a>
        </div>
      )}
      <table className="w-full">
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
              <td className="td text-right">{formatMoney(item.unit_price, symbol)}</td>
              <td className="td text-right">{formatMoney(item.unit_price * item.qty, symbol)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="mt-3 space-y-1 border-t border-navy-700 pt-3 text-sm">
        <div className="flex justify-between text-slate-400">
          <span>Subtotal</span>
          <span>{formatMoney(sale.subtotal, symbol)}</span>
        </div>
        {sale.discount_amount > 0 && (
          <div className="flex justify-between text-amber-300">
            <span>Discount</span>
            <span>-{formatMoney(sale.discount_amount, symbol)}</span>
          </div>
        )}
        <div className="flex justify-between font-bold text-slate-100">
          <span>Total</span>
          <span>{formatMoney(sale.total, symbol)}</span>
        </div>
        {sale.payments.map((payment, index) => (
          <div key={index} className="flex justify-between text-xs text-slate-400">
            <span>{payment.method}</span>
            <span>{formatMoney(payment.amount, symbol)}</span>
          </div>
        ))}
        {sale.returned_items && sale.returned_items.length > 0 && (
          <div className="mt-3 rounded-lg border border-red-500/30 bg-red-950/40 p-3">
            <p className="mb-1 text-xs font-semibold text-red-300">
              Returned {sale.returned_at ? `on ${formatDateTime(sale.returned_at)}` : ''}
            </p>
            {sale.returned_items.map((item, index) => (
              <p key={index} className="text-xs text-red-300/90">
                {item.name} — refund {formatMoney(item.refund_amount, symbol)}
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
  const symbol = settings.currency_symbol;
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
        (sale.discount_amount / sale.subtotal)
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
    <Modal open onClose={onClose} title={`Return / Refund — ${sale.receipt_no}`} wide>
      <table className="w-full">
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
      <div className="mt-4 flex items-center justify-between rounded-lg bg-navy-800 p-3">
        <div className="text-xs text-slate-400">
          Item total {formatMoney(refundTotal, symbol)}
          {discountShare > 0 && <> − discount share {formatMoney(discountShare, symbol)}</>}
        </div>
        <div className="text-sm font-bold text-emerald-300">Refund: {formatMoney(netRefund, symbol)}</div>
      </div>
      <div className="mt-4 flex justify-end gap-2">
        <button className="btn-secondary" onClick={onClose}>
          Cancel
        </button>
        <button
          className="btn-danger"
          disabled={busy || !selections.some((s) => s.selected)}
          onClick={() => void submit()}
        >
          <RotateCcw className="h-4 w-4" />
          {busy ? 'Processing…' : `Confirm Return (${formatMoney(netRefund, symbol)})`}
        </button>
      </div>
    </Modal>
  );
}
