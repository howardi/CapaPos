import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import * as XLSX from 'xlsx';
import { Download, Eye, FileSpreadsheet, History, ListOrdered, MessageCircle, ReceiptText, RotateCcw, Search } from 'lucide-react';
import { db, returnSale, type RestockSpec } from '../db/dexie';
import { returnRefund } from '../lib/profitLoss';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { EmptyState } from '../components/EmptyState';
import { Modal } from '../components/Modal';
import { ResponsiveTable, type Column } from '../components/ResponsiveTable';
import { isSigned, SaleSignatureButton } from '../components/SaleSignatureButton';
import { ItemImage } from '../components/ItemImage';
import type { CustomerType, Product, ReturnedItem, Sale, SaleItem } from '../lib/types';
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
import { buildSaleWhatsAppMessage, whatsappLink } from '../lib/whatsapp';

type SalesTab = 'receipts' | 'itemized';

export function SalesPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const tab: SalesTab = searchParams.get('tab') === 'itemized' ? 'itemized' : 'receipts';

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
      <div className="no-scrollbar flex flex-nowrap gap-1 overflow-x-auto rounded-lg bg-navy-800 p-1 sm:w-[26rem]">
        {tabButton('receipts', 'Receipts', ReceiptText)}
        {tabButton('itemized', 'Itemized Sales', ListOrdered)}
      </div>
      {tab === 'receipts' ? <ReceiptsTab /> : <ItemizedSalesTab />}
    </div>
  );
}

function ReceiptsTab() {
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
          <p className="text-slate-400">
            Signed by:{' '}
            <span className="text-slate-200">
              {(sale.customer_signed_name || sale.customer_name || 'customer').trim()}
              {sale.customer_signed_at ? ` · ${formatDateTime(sale.customer_signed_at)}` : ''}
            </span>
            {!sale.customer_signature && <span className="ml-1 text-slate-500">(typed)</span>}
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
      <div className="mb-3 flex flex-wrap items-center justify-end gap-2">
        <SaleSignatureButton sale={sale} onSaved={setSale} />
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
      </div>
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
                    <div className="text-slate-200">{item.name}</div>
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
