import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import * as XLSX from 'xlsx';
import {
  ArrowDownLeft,
  ArrowUpRight,
  Banknote,
  Copy,
  Eye,
  FileSpreadsheet,
  MessageCircle,
  Plus,
  RotateCcw,
  Search,
  ShieldAlert,
} from 'lucide-react';
import type {
  StoreSettings,
  VendorCollectedItem,
  VendorCredit,
  VendorCreditDirection,
  VendorCreditPayment,
} from '../lib/types';
import { formatDate, formatDateTime, localDateKey } from '../lib/utils';
import { formatCurrency } from '../utils/currency';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import {
  createVendorCredit,
  db,
  markVendorCreditReturned,
  recordVendorCreditPayment,
  vendorCreditDisplayStatus,
} from '../db/dexie';
import { phonePlaceholder, whatsappLink } from '../lib/whatsapp';
import { Modal } from '../components/Modal';
import { ResponsiveTable, type Column } from '../components/ResponsiveTable';

const CONDITIONS = ['Brand New', 'Open Box', 'Used', 'Refurbished'];

const DIRECTION_LABEL: Record<VendorCreditDirection, string> = {
  collected_by_us: 'We Collected',
  collected_by_them: 'They Collected',
  swap_both: 'Swap',
};

const DIRECTION_BADGE: Record<VendorCreditDirection, string> = {
  collected_by_us: 'bg-sky-500/15 text-sky-300',
  collected_by_them: 'bg-violet-500/15 text-violet-300',
  swap_both: 'bg-fuchsia-500/15 text-fuchsia-300',
};

const STATUS_BADGE: Record<'paid' | 'overdue' | 'partial' | 'unpaid' | 'returned', string> = {
  paid: 'bg-emerald-500/15 text-emerald-300',
  overdue: 'bg-red-500/15 text-red-300',
  partial: 'bg-amber-500/15 text-amber-300',
  unpaid: 'bg-slate-500/15 text-slate-300',
  returned: 'bg-slate-500/15 text-slate-400',
};

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function whoOwes(record: VendorCredit): string {
  if (Math.abs(record.net_balance) < 0.005) return 'Settled';
  return record.net_balance > 0 ? 'They owe us' : 'We owe them';
}

function itemIdentifier(item: VendorCollectedItem | undefined): string {
  if (!item) return '';
  return item.imei_1 || item.serial_number || item.sku || '';
}

function itemSpecs(item: VendorCollectedItem | undefined): string {
  if (!item) return '';
  const parts = [item.brand, item.model, item.storage, item.color, item.condition].filter(Boolean);
  return parts.join(' • ');
}

function vendorSummaryMessage(
  record: VendorCredit,
  storeName: string,
  settings: StoreSettings,
  hideFinancials = false,
): string {
  const lines = [`Hello ${record.vendor_name},`];
  if (record.item_we_collected) {
    lines.push(
      `We collected: ${record.item_we_collected.item_name}${
        itemIdentifier(record.item_we_collected) ? ` (${itemIdentifier(record.item_we_collected)})` : ''
      }.`,
    );
  }
  if (record.item_they_collected) {
    lines.push(
      `You collected: ${record.item_they_collected.item_name}${
        itemIdentifier(record.item_they_collected) ? ` (${itemIdentifier(record.item_they_collected)})` : ''
      }.`,
    );
  }
  if (!hideFinancials) {
    if (Math.abs(record.net_balance) < 0.005) {
      lines.push('Balance: Settled.');
    } else if (record.net_balance > 0) {
      lines.push(`Balance: you owe us ${formatCurrency(record.net_balance, settings)}.`);
    } else {
      lines.push(`Balance: we owe you ${formatCurrency(-record.net_balance, settings)}.`);
    }
  }
  lines.push(`— ${storeName}`);
  return lines.join('\n');
}

export function VendorCreditPanel() {
  const { user, settings } = useAuth();
  const { toast } = useToast();
  const isManager = user!.role !== 'cashier';
  const canView = isManager || (settings.vendor_credit_cashier_visible ?? true);
  const hideFinancials = !isManager && (settings.vendor_credit_hide_financials ?? true);

  const [recording, setRecording] = useState(false);
  const [paying, setPaying] = useState<VendorCredit | null>(null);
  const [viewing, setViewing] = useState<VendorCredit | null>(null);
  const [returning, setReturning] = useState<VendorCredit | null>(null);
  const [search, setSearch] = useState('');
  const [directionFilter, setDirectionFilter] = useState<'all' | VendorCreditDirection>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'paid' | 'overdue' | 'partial' | 'unpaid' | 'returned'>('all');
  const [typeFilter, setTypeFilter] = useState<'all' | 'serialized' | 'accessory'>('all');

  const records = useLiveQuery(() => db.vendor_credits.orderBy('created_at').reverse().toArray(), [], []);
  const payments = useLiveQuery(() => db.vendor_credit_payments.toArray(), [], []);

  const paymentsByRecord = useMemo(() => {
    const map = new Map<string, VendorCreditPayment[]>();
    for (const payment of payments ?? []) {
      const list = map.get(payment.vendor_credit_id) ?? [];
      list.push(payment);
      map.set(payment.vendor_credit_id, list);
    }
    return map;
  }, [payments]);

  const rows = useMemo(() => {
    const now = new Date();
    return (records ?? []).map((record) => ({
      record,
      displayStatus: vendorCreditDisplayStatus(record, now),
      payments: paymentsByRecord.get(record.id) ?? [],
    }));
  }, [records, paymentsByRecord]);

  const filtered = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return rows.filter(({ record, displayStatus }) => {
      if (directionFilter !== 'all' && record.direction !== directionFilter) return false;
      if (statusFilter !== 'all' && displayStatus !== statusFilter) return false;
      if (typeFilter !== 'all') {
        const we = record.item_we_collected;
        const they = record.item_they_collected;
        if ((we?.item_type ?? they?.item_type ?? '') !== typeFilter) return false;
      }
      if (needle) {
        const haystack = [
          record.vendor_name,
          record.vendor_phone,
          record.item_we_collected?.item_name ?? '',
          record.item_they_collected?.item_name ?? '',
          itemIdentifier(record.item_we_collected),
          itemIdentifier(record.item_they_collected),
        ]
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(needle)) return false;
      }
      return true;
    });
  }, [rows, search, directionFilter, statusFilter, typeFilter]);

  const openRows = useMemo(
    () => rows.filter((r) => r.displayStatus !== 'returned'),
    [rows],
  );

  const weOweTotal = round2(
    openRows.reduce((sum, r) => sum + (r.record.net_balance < 0 ? -r.record.net_balance : 0), 0),
  );
  const theyOweTotal = round2(
    openRows.reduce((sum, r) => sum + (r.record.net_balance > 0 ? r.record.net_balance : 0), 0),
  );
  const openCount = openRows.filter((r) => r.displayStatus === 'unpaid' || r.displayStatus === 'partial' || r.displayStatus === 'overdue').length;
  const overdueCount = rows.filter((r) => r.displayStatus === 'overdue').length;

  function exportExcel() {
    const data = filtered.map(({ record, displayStatus }) => ({
      'Vendor Name': record.vendor_name,
      'Vendor Phone': record.vendor_phone,
      Direction: DIRECTION_LABEL[record.direction],
      'Item We Collected': record.item_we_collected?.item_name ?? '',
      'We Collected IMEI/SKU': itemIdentifier(record.item_we_collected),
      'We Collected Value': record.item_we_collected?.total_value ?? '',
      'Item They Collected': record.item_they_collected?.item_name ?? '',
      'They Collected IMEI/SKU': itemIdentifier(record.item_they_collected),
      'They Collected Value': record.item_they_collected?.total_value ?? '',
      'Amount Paid': record.amount_paid,
      'Net Balance': record.net_balance,
      'Who Owes': whoOwes(record),
      'Date Collected': record.date_collected.slice(0, 10),
      'Due Date': record.due_date?.slice(0, 10) ?? '',
      Status: displayStatus,
    }));
    const worksheet = XLSX.utils.json_to_sheet(data);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, 'Vendor Credit');
    XLSX.writeFile(workbook, `vendor-credit-${new Date().toISOString().slice(0, 10)}.xlsx`);
    toast('success', 'Vendor credit exported to Excel');
  }

  async function copyText(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast('success', 'Copied to clipboard');
    } catch {
      toast('info', 'Could not copy — select and copy manually');
    }
  }

  if (!canView) {
    return (
      <div className="card p-6 text-center text-xs text-slate-500">
        Vendor credit tracking is not available for your role. Ask a manager to enable it in Settings.
      </div>
    );
  }

  const columns: Column<(typeof filtered)[number]>[] = [
    {
      key: 'vendor',
      header: 'Vendor / Person',
      render: ({ record }) => (
        <div>
          <div className="font-medium text-slate-200">{record.vendor_name}</div>
          <div className="flex items-center gap-1.5 text-[11px] text-slate-500">
            <a href={`tel:${record.vendor_phone}`} className="hover:text-slate-300">
              {record.vendor_phone}
            </a>
            <a
              href={whatsappLink(
                record.vendor_phone,
                vendorSummaryMessage(record, settings.store_name, settings, hideFinancials),
                settings,
              )}
              target="_blank"
              rel="noreferrer"
              className="text-emerald-400 hover:text-emerald-300"
              title="WhatsApp"
            >
              <MessageCircle className="h-3.5 w-3.5" />
            </a>
          </div>
        </div>
      ),
    },
    {
      key: 'direction',
      header: 'Direction',
      nowrap: true,
      render: ({ record }) => (
        <span className={`badge ${DIRECTION_BADGE[record.direction]}`}>{DIRECTION_LABEL[record.direction]}</span>
      ),
    },
    {
      key: 'we',
      header: 'Item We Collected',
      render: ({ record }) =>
        record.item_we_collected ? (
          <div className="max-w-[220px]">
            <div className="text-xs font-medium text-slate-300">{record.item_we_collected.item_name}</div>
            <div className="text-[11px] text-slate-500">{itemSpecs(record.item_we_collected)}</div>
            <IdentifierValue item={record.item_we_collected} onCopy={copyText} />
            {!hideFinancials && record.item_we_collected.total_value != null && (
              <div className="text-[11px] font-semibold text-amber-300">
                {formatCurrency(record.item_we_collected.total_value, settings)}
              </div>
            )}
          </div>
        ) : (
          <span className="text-slate-600">—</span>
        ),
    },
    {
      key: 'they',
      header: 'Item They Collected',
      render: ({ record }) =>
        record.item_they_collected ? (
          <div className="max-w-[220px]">
            <div className="text-xs font-medium text-slate-300">{record.item_they_collected.item_name}</div>
            <div className="text-[11px] text-slate-500">{itemSpecs(record.item_they_collected)}</div>
            <IdentifierValue item={record.item_they_collected} onCopy={copyText} />
            {!hideFinancials && record.item_they_collected.total_value != null && (
              <div className="text-[11px] font-semibold text-sky-300">
                {formatCurrency(record.item_they_collected.total_value, settings)}
              </div>
            )}
          </div>
        ) : (
          <span className="text-slate-600">—</span>
        ),
    },
    {
      key: 'paid',
      header: 'Paid',
      align: 'right',
      nowrap: true,
      render: ({ record }) =>
        hideFinancials ? (
          <span className="text-slate-600">—</span>
        ) : (
          <span className="text-xs text-slate-300">{formatCurrency(record.amount_paid, settings)}</span>
        ),
    },
    {
      key: 'net',
      header: 'Net Balance',
      align: 'right',
      nowrap: true,
      render: ({ record }) => {
        if (hideFinancials) return <span className="text-slate-600">—</span>;
        if (Math.abs(record.net_balance) < 0.005) {
          return <span className="badge bg-emerald-500/15 text-emerald-300">Settled</span>;
        }
        return record.net_balance > 0 ? (
          <div className="text-right">
            <div className="text-xs font-semibold text-emerald-300">{formatCurrency(record.net_balance, settings)}</div>
            <div className="text-[10px] text-slate-500">they owe us</div>
          </div>
        ) : (
          <div className="text-right">
            <div className="text-xs font-semibold text-red-300">{formatCurrency(-record.net_balance, settings)}</div>
            <div className="text-[10px] text-slate-500">we owe them</div>
          </div>
        );
      },
    },
    {
      key: 'dates',
      header: 'Collected / Due',
      nowrap: true,
      render: ({ record }) => (
        <div className="text-xs">
          <div className="text-slate-300">{formatDate(record.date_collected)}</div>
          {record.due_date && <div className="text-[11px] text-slate-500">due {formatDate(record.due_date)}</div>}
        </div>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      nowrap: true,
      render: ({ displayStatus }) => (
        <span className={`badge ${STATUS_BADGE[displayStatus]}`}>{displayStatus.replace('_', ' ')}</span>
      ),
    },
    {
      key: 'actions',
      header: '',
      align: 'right',
      nowrap: true,
      render: ({ record }) => {
        const settled = Math.abs(record.net_balance) < 0.005;
        return (
          <div className="flex justify-end gap-1.5">
            {!settled && record.status !== 'returned' && (
              <button className="btn-primary !px-2.5 !py-1 text-xs" onClick={() => setPaying(record)} title="Record payment / settlement">
                <Banknote className="h-3.5 w-3.5" /> Pay
              </button>
            )}
            <button className="btn-secondary !px-2.5 !py-1 text-xs" onClick={() => setViewing(record)} title="View details">
              <Eye className="h-3.5 w-3.5" />
            </button>
            {isManager && record.status !== 'returned' && (
              <button
                className="btn-ghost !px-2 !py-1 text-xs text-red-400"
                onClick={() => setReturning(record)}
                title="Mark returned"
              >
                <RotateCcw className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        );
      },
    },
  ];

  return (
    <div className="space-y-5">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="card p-4">
          <div className="text-[11px] uppercase tracking-wide text-slate-500">We owe vendors</div>
          <div className={`text-2xl font-bold ${hideFinancials ? 'text-slate-100' : 'text-red-300'}`}>
            {hideFinancials ? '—' : formatCurrency(weOweTotal, settings)}
          </div>
        </div>
        <div className="card p-4">
          <div className="text-[11px] uppercase tracking-wide text-slate-500">Vendors owe us</div>
          <div className={`text-2xl font-bold ${hideFinancials ? 'text-slate-100' : 'text-emerald-300'}`}>
            {hideFinancials ? '—' : formatCurrency(theyOweTotal, settings)}
          </div>
        </div>
        <div className="card p-4">
          <div className="text-[11px] uppercase tracking-wide text-slate-500">Net position</div>
          <div className={`text-2xl font-bold ${hideFinancials || round2(theyOweTotal - weOweTotal) >= 0 ? 'text-slate-100' : 'text-amber-300'}`}>
            {hideFinancials ? '—' : formatCurrency(round2(theyOweTotal - weOweTotal), settings)}
          </div>
        </div>
        <div className="card p-4">
          <div className="text-[11px] uppercase tracking-wide text-slate-500">Open records</div>
          <div className="text-2xl font-bold text-slate-100">
            {openCount}
            <span className={`ml-2 text-sm font-semibold ${overdueCount > 0 ? 'text-red-400' : 'text-emerald-400'}`}>
              {overdueCount} overdue
            </span>
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[200px] flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-slate-500" />
          <input
            className="input !pl-8"
            placeholder="Search vendor, phone, item, IMEI or SKU…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <div className="flex flex-wrap gap-1.5">
          <FilterChip active={directionFilter === 'all'} onClick={() => setDirectionFilter('all')}>
            All
          </FilterChip>
          <FilterChip active={directionFilter === 'collected_by_us'} onClick={() => setDirectionFilter('collected_by_us')}>
            We Collected
          </FilterChip>
          <FilterChip active={directionFilter === 'collected_by_them'} onClick={() => setDirectionFilter('collected_by_them')}>
            They Collected
          </FilterChip>
          <FilterChip active={directionFilter === 'swap_both'} onClick={() => setDirectionFilter('swap_both')}>
            Swaps
          </FilterChip>
        </div>
        <select
          className="input !w-auto"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)}
        >
          <option value="all">All statuses</option>
          <option value="unpaid">Unpaid</option>
          <option value="partial">Partial</option>
          <option value="paid">Paid</option>
          <option value="overdue">Overdue</option>
          <option value="returned">Returned</option>
        </select>
        <select
          className="input !w-auto"
          value={typeFilter}
          onChange={(e) => setTypeFilter(e.target.value as typeof typeFilter)}
        >
          <option value="all">All item types</option>
          <option value="serialized">Phones / Laptops</option>
          <option value="accessory">Accessories</option>
        </select>
        <div className="ml-auto flex gap-2">
          {isManager && (
            <button className="btn-secondary" onClick={exportExcel} title="Export to Excel">
              <FileSpreadsheet className="h-4 w-4" /> Export
            </button>
          )}
          {isManager && (
            <button className="btn-primary" onClick={() => setRecording(true)}>
              <Plus className="h-4 w-4" /> Record Item Collected
            </button>
          )}
        </div>
      </div>

      <div className="card">
        <div className="border-b border-navy-700 p-4">
          <h2 className="text-sm font-semibold text-slate-200">Vendor Credit &amp; Items Collected</h2>
          <p className="mt-0.5 text-xs text-slate-500">
            Two-way tracking of items between your store and vendors — who collected what, and who owes whom.
          </p>
        </div>
        <ResponsiveTable
          data={filtered}
          columns={columns}
          rowKey={(row) => row.record.id}
          minWidth="1180px"
          emptyState={
            <p className="px-3 py-10 text-center text-xs text-slate-500">
              No vendor credit records yet. Use “Record Item Collected” to track devices or accessories given to or
              collected from vendors.
            </p>
          }
          mobileCard={({ record, displayStatus, payments }) => {
            const settled = Math.abs(record.net_balance) < 0.005;
            return (
              <div className="space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="font-medium text-slate-200">{record.vendor_name}</div>
                    <div className="text-[11px] text-slate-500">{record.vendor_phone}</div>
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-1">
                    <span className={`badge ${DIRECTION_BADGE[record.direction]}`}>{DIRECTION_LABEL[record.direction]}</span>
                    <span className={`badge ${STATUS_BADGE[displayStatus]}`}>{displayStatus.replace('_', ' ')}</span>
                  </div>
                </div>
                <ItemBox title="Item We Collected" item={record.item_we_collected} tone="sky" hideValue={hideFinancials} onCopy={copyText} settings={settings} />
                <ItemBox title="Item They Collected" item={record.item_they_collected} tone="violet" hideValue={hideFinancials} onCopy={copyText} settings={settings} />
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <div className="text-[10px] text-slate-500">Paid</div>
                    <div className="text-xs text-slate-300">
                      {hideFinancials ? '—' : formatCurrency(record.amount_paid, settings)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-500">Net balance</div>
                    <div className={`text-xs font-semibold ${record.net_balance > 0 ? 'text-emerald-300' : record.net_balance < 0 ? 'text-red-300' : 'text-slate-300'}`}>
                      {hideFinancials
                        ? '—'
                        : settled
                          ? 'Settled'
                          : `${record.net_balance > 0 ? '+' : ''}${formatCurrency(record.net_balance, settings)}`}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-500">Collected</div>
                    <div className="text-xs text-slate-300">{formatDate(record.date_collected)}</div>
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-500">Due date</div>
                    <div className="text-xs text-slate-300">{record.due_date ? formatDate(record.due_date) : '—'}</div>
                  </div>
                </div>
                <div className="flex flex-wrap justify-end gap-2 border-t border-navy-700 pt-2">
                  <a
                    className="btn-secondary !px-3 !py-1.5 text-xs"
                    href={whatsappLink(
                record.vendor_phone,
                vendorSummaryMessage(record, settings.store_name, settings, hideFinancials),
                settings,
              )}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <MessageCircle className="h-3.5 w-3.5" /> WhatsApp
                  </a>
                  <button className="btn-secondary !px-3 !py-1.5 text-xs" onClick={() => setViewing(record)}>
                    <Eye className="h-3.5 w-3.5" /> Details
                  </button>
                  {isManager && !settled && record.status !== 'returned' && (
                    <button className="btn-primary !px-3 !py-1.5 text-xs" onClick={() => setPaying(record)}>
                      <Banknote className="h-3.5 w-3.5" /> Pay ({payments.length})
                    </button>
                  )}
                  {isManager && record.status !== 'returned' && (
                    <button className="btn-secondary !px-3 !py-1.5 text-xs !text-red-400" onClick={() => setReturning(record)}>
                      <RotateCcw className="h-3.5 w-3.5" /> Returned
                    </button>
                  )}
                </div>
              </div>
            );
          }}
        />
      </div>

      {recording && (
        <RecordItemModal
          onClose={() => setRecording(false)}
          onSaved={() => {
            setRecording(false);
            toast('success', 'Vendor credit record saved');
          }}
        />
      )}
      {paying && (
        <VendorPaymentModal
          record={paying}
          onClose={() => setPaying(null)}
          onSaved={(message) => {
            setPaying(null);
            toast('success', message);
          }}
        />
      )}
      {viewing && <DetailsModal record={viewing} onClose={() => setViewing(null)} onCopy={copyText} />}
      {returning && (
        <ReturnModal
          record={returning}
          onClose={() => setReturning(null)}
          onSaved={() => {
            setReturning(null);
            toast('success', 'Record marked as returned');
          }}
        />
      )}
    </div>
  );
}

/* ---------------------------------- small pieces ---------------------------------- */

function FilterChip({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      className={`rounded-full px-3 py-1.5 text-xs font-medium transition-colors ${
        active ? 'bg-emerald-500/20 text-emerald-300' : 'bg-navy-700 text-slate-400 hover:bg-navy-600'
      }`}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

function IdentifierValue({
  item,
  onCopy,
}: {
  item: VendorCollectedItem;
  onCopy: (text: string) => void;
}) {
  const identifier = itemIdentifier(item);
  if (!identifier) return null;
  return (
    <button
      className="group flex items-center gap-1 text-[11px] font-mono text-slate-400 hover:text-slate-200"
      onClick={() => onCopy(identifier)}
      title="Copy IMEI / serial / SKU"
    >
      {identifier}
      <Copy className="h-3 w-3 opacity-0 transition-opacity group-hover:opacity-100" />
    </button>
  );
}

function ItemBox({
  title,
  item,
  tone,
  hideValue,
  onCopy,
  settings,
}: {
  title: string;
  item?: VendorCollectedItem;
  tone: 'sky' | 'violet';
  hideValue: boolean;
  onCopy: (text: string) => void;
  settings: StoreSettings;
}) {
  const ring = tone === 'sky' ? 'border-sky-500/30' : 'border-violet-500/30';
  const label = tone === 'sky' ? 'text-sky-400' : 'text-violet-400';
  return (
    <div className={`rounded-lg border ${ring} bg-navy-900/40 px-3 py-2`}>
      <div className={`text-[10px] font-semibold uppercase tracking-wide ${label}`}>{title}</div>
      {item ? (
        <>
          <div className="text-xs font-medium text-slate-200">{item.item_name}</div>
          <div className="text-[11px] text-slate-500">{itemSpecs(item)}</div>
          <IdentifierValue item={item} onCopy={onCopy} />
          {!hideValue && item.total_value != null && (
            <div className="text-[11px] font-semibold text-amber-300">
              {formatCurrency(item.total_value, settings)} × {item.quantity}
            </div>
          )}
        </>
      ) : (
        <div className="text-xs text-slate-600">—</div>
      )}
    </div>
  );
}

/* ---------------------------------- record item collected ---------------------------------- */

interface ItemForm {
  itemType: 'serialized' | 'accessory';
  name: string;
  brand: string;
  model: string;
  storage: string;
  color: string;
  condition: string;
  imei: string;
  serial: string;
  sku: string;
  qty: number;
  unitValue: number;
}

function emptyItem(): ItemForm {
  return {
    itemType: 'serialized',
    name: '',
    brand: '',
    model: '',
    storage: '',
    color: '',
    condition: 'Used',
    imei: '',
    serial: '',
    sku: '',
    qty: 1,
    unitValue: 0,
  };
}

function itemTotal(item: ItemForm): number {
  const qty = item.itemType === 'serialized' ? 1 : Math.max(1, item.qty);
  return round2((Number(item.unitValue) || 0) * qty);
}

function ItemSection({
  title,
  tone,
  item,
  setItem,
  inventoryChecked,
  setInventoryChecked,
  inventoryLabel,
  settings,
}: {
  title: string;
  tone: 'sky' | 'violet';
  item: ItemForm;
  setItem: (patch: Partial<ItemForm>) => void;
  inventoryChecked: boolean;
  setInventoryChecked: (value: boolean) => void;
  inventoryLabel: string;
  settings: StoreSettings;
}) {
  const header = tone === 'sky' ? 'text-sky-400 border-sky-500/30' : 'text-violet-400 border-violet-500/30';
  return (
    <div className={`rounded-lg border ${header.split(' ')[1]} bg-navy-900/40 p-3`}>
      <div className={`mb-2 flex items-center justify-between`}>
        <h4 className={`text-xs font-semibold uppercase tracking-wide ${header.split(' ')[0]}`}>{title}</h4>
        <div className="flex gap-1 rounded-md bg-navy-800 p-0.5">
          <button
            type="button"
            className={`rounded px-2 py-1 text-[11px] ${item.itemType === 'serialized' ? 'bg-navy-600 text-slate-100' : 'text-slate-400'}`}
            onClick={() => setItem({ itemType: 'serialized', qty: 1 })}
          >
            Serialized (IMEI/Serial)
          </button>
          <button
            type="button"
            className={`rounded px-2 py-1 text-[11px] ${item.itemType === 'accessory' ? 'bg-navy-600 text-slate-100' : 'text-slate-400'}`}
            onClick={() => setItem({ itemType: 'accessory' })}
          >
            Bulk Accessory (Qty)
          </button>
        </div>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <label className="label">Item name *</label>
          <input
            className="input"
            placeholder={item.itemType === 'serialized' ? 'e.g. iPhone 14 Pro' : 'e.g. 20W USB-C Charger'}
            value={item.name}
            onChange={(e) => setItem({ name: e.target.value })}
          />
        </div>
        <div>
          <label className="label">Brand</label>
          <input className="input" value={item.brand} onChange={(e) => setItem({ brand: e.target.value })} />
        </div>
        <div>
          <label className="label">Model</label>
          <input className="input" value={item.model} onChange={(e) => setItem({ model: e.target.value })} />
        </div>
        <div>
          <label className="label">Storage</label>
          <input className="input" placeholder="e.g. 256GB" value={item.storage} onChange={(e) => setItem({ storage: e.target.value })} />
        </div>
        <div>
          <label className="label">Color</label>
          <input className="input" value={item.color} onChange={(e) => setItem({ color: e.target.value })} />
        </div>
        <div>
          <label className="label">Condition</label>
          <select className="input" value={item.condition} onChange={(e) => setItem({ condition: e.target.value })}>
            {CONDITIONS.map((condition) => (
              <option key={condition} value={condition}>
                {condition}
              </option>
            ))}
          </select>
        </div>
        {item.itemType === 'serialized' ? (
          <>
            <div>
              <label className="label">IMEI</label>
              <input className="input" placeholder="15-digit IMEI" value={item.imei} onChange={(e) => setItem({ imei: e.target.value })} />
            </div>
            <div>
              <label className="label">Serial number</label>
              <input className="input" placeholder="Serial no." value={item.serial} onChange={(e) => setItem({ serial: e.target.value })} />
            </div>
            <div>
              <label className="label">Unit value *</label>
              <input
                type="number"
                min={0}
                step={0.01}
                className="input"
                value={item.unitValue || ''}
                onChange={(e) => setItem({ unitValue: Number(e.target.value) || 0 })}
              />
            </div>
            <div className="flex items-end pb-2 text-xs text-slate-500">Quantity: 1 (single device)</div>
          </>
        ) : (
          <>
            <div>
              <label className="label">SKU</label>
              <input className="input" placeholder="Existing SKU to sync with inventory" value={item.sku} onChange={(e) => setItem({ sku: e.target.value })} />
            </div>
            <div>
              <label className="label">Quantity</label>
              <input
                type="number"
                min={1}
                className="input"
                value={item.qty || ''}
                onChange={(e) => setItem({ qty: Math.max(1, Number(e.target.value) || 1) })}
              />
            </div>
            <div>
              <label className="label">Unit value *</label>
              <input
                type="number"
                min={0}
                step={0.01}
                className="input"
                value={item.unitValue || ''}
                onChange={(e) => setItem({ unitValue: Number(e.target.value) || 0 })}
              />
            </div>
            <div className="flex items-end pb-2 text-xs text-slate-500">
              Total: {formatCurrency(itemTotal(item), settings)}
            </div>
          </>
        )}
      </div>
      <label className="mt-2 flex cursor-pointer items-center gap-2 text-xs text-slate-400">
        <input
          type="checkbox"
          className="h-3.5 w-3.5 accent-emerald-500"
          checked={inventoryChecked}
          onChange={(e) => setInventoryChecked(e.target.checked)}
        />
        {inventoryLabel}
      </label>
    </div>
  );
}

function RecordItemModal({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const { user, settings } = useAuth();
  const existing = useLiveQuery(() => db.vendor_credits.toArray(), [], []);
  const knownVendors = useMemo(() => {
    const map = new Map<string, string>();
    for (const record of existing ?? []) map.set(record.vendor_name.trim().toLowerCase(), record.vendor_phone);
    return [...map.entries()].map(([name, phone]) => ({ name, phone }));
  }, [existing]);

  const [vendorName, setVendorName] = useState('');
  const [vendorPhone, setVendorPhone] = useState('');
  const [direction, setDirection] = useState<VendorCreditDirection>('collected_by_us');
  const [we, setWe] = useState<ItemForm>(emptyItem());
  const [they, setThey] = useState<ItemForm>(emptyItem());
  const [weAddInventory, setWeAddInventory] = useState(false);
  const [theyDeductInventory, setTheyDeductInventory] = useState(false);
  const [deposit, setDeposit] = useState('');
  const [dateCollected, setDateCollected] = useState(localDateKey());
  const [dueDate, setDueDate] = useState('');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);

  const includeWe = direction === 'collected_by_us' || direction === 'swap_both';
  const includeThey = direction === 'collected_by_them' || direction === 'swap_both';
  const weTotal = itemTotal(we);
  const theyTotal = itemTotal(they);
  const net = round2(theyTotal - weTotal - (Number(deposit) || 0));

  function pickVendor(name: string, phone: string) {
    setVendorName(name);
    setVendorPhone(phone);
  }

  function buildItem(item: ItemForm, kind: 'we' | 'they'): Omit<VendorCollectedItem, 'total_value'> {
    const isSerialized = item.itemType === 'serialized';
    const quantity = isSerialized ? 1 : Math.max(1, item.qty);
    return {
      item_type: item.itemType,
      item_name: item.name.trim(),
      ...(item.brand.trim() ? { brand: item.brand.trim() } : {}),
      ...(item.model.trim() ? { model: item.model.trim() } : {}),
      ...(item.storage.trim() ? { storage: item.storage.trim() } : {}),
      ...(item.color.trim() ? { color: item.color.trim() } : {}),
      condition: item.condition,
      ...(isSerialized && item.imei.trim() ? { imei_1: item.imei.trim() } : {}),
      ...(isSerialized && item.serial.trim() ? { serial_number: item.serial.trim() } : {}),
      ...(!isSerialized && item.sku.trim() ? { sku: item.sku.trim() } : {}),
      quantity,
      ...(kind === 'we' ? { unit_cost: round2(item.unitValue) } : { unit_price: round2(item.unitValue) }),
    };
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!vendorName.trim() || !vendorPhone.trim()) {
      alert('Vendor name and phone number are required');
      return;
    }
    if (includeWe) {
      if (!we.name.trim()) {
        alert('"Item We Collected" needs an item name');
        return;
      }
      if (we.itemType === 'serialized' && !we.imei.trim() && !we.serial.trim()) {
        alert('"Item We Collected" needs an IMEI or serial number');
        return;
      }
    }
    if (includeThey) {
      if (!they.name.trim()) {
        alert('"Item They Collected" needs an item name');
        return;
      }
      if (they.itemType === 'serialized' && !they.imei.trim() && !they.serial.trim()) {
        alert('"Item They Collected" needs an IMEI or serial number to find the device in inventory');
        return;
      }
      if (they.itemType === 'accessory' && theyDeductInventory && !they.sku.trim()) {
        alert('To deduct an accessory from inventory, enter its SKU');
        return;
      }
    }
    setBusy(true);
    try {
      await createVendorCredit({
        vendorName,
        vendorPhone,
        direction,
        ...(includeWe ? { itemWeCollected: buildItem(we, 'we') } : {}),
        ...(includeThey ? { itemTheyCollected: buildItem(they, 'they') } : {}),
        depositPaid: Number(deposit) || 0,
        dateCollected: dateCollected ? `${dateCollected}T12:00:00.000Z` : new Date().toISOString(),
        ...(dueDate ? { dueDate: `${dueDate}T12:00:00.000Z` } : {}),
        notes,
        recordedBy: user!.id,
        recordedByName: user!.display_name,
        branchId: settings.branch_id,
        ...(includeWe && weAddInventory ? { addWeCollectedToInventory: true } : {}),
        ...(includeThey && theyDeductInventory ? { deductTheyCollectedFromInventory: true } : {}),
      });
      onSaved();
    } catch (error) {
      alert(error instanceof Error ? error.message : 'Could not save the record');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title="Record Item Collected"
      wide
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form="vendor-record-form" className="btn-primary" disabled={busy}>
            {busy ? 'Saving…' : 'Save Record'}
          </button>
        </div>
      }
    >
      <form id="vendor-record-form" onSubmit={submit}>
        <div className="space-y-4">
          <div>
            <label className="label">Direction *</label>
            <div className="flex flex-wrap gap-1.5">
              {(['collected_by_us', 'collected_by_them', 'swap_both'] as VendorCreditDirection[]).map((value) => (
                <button
                  key={value}
                  type="button"
                  className={`rounded-lg border px-3 py-2 text-xs font-medium ${
                    direction === value
                      ? 'border-emerald-500/50 bg-emerald-500/10 text-emerald-300'
                      : 'border-navy-600 bg-navy-800 text-slate-400 hover:text-slate-200'
                  }`}
                  onClick={() => setDirection(value)}
                >
                  {value === 'collected_by_us' && <ArrowDownLeft className="mr-1 inline h-3.5 w-3.5" />}
                  {value === 'collected_by_them' && <ArrowUpRight className="mr-1 inline h-3.5 w-3.5" />}
                  {DIRECTION_LABEL[value]}
                </button>
              ))}
            </div>
          </div>

          <div className="grid gap-2 sm:grid-cols-2">
            <div>
              <label className="label">Vendor / person name *</label>
              <input
                className="input"
                list="vendor-names"
                placeholder="Search or type a name"
                value={vendorName}
                onChange={(e) => setVendorName(e.target.value)}
              />
              <datalist id="vendor-names">
                {knownVendors.map((vendor) => (
                  <option key={vendor.name} value={vendor.name}>
                    {vendor.phone}
                  </option>
                ))}
              </datalist>
            </div>
            <div>
              <label className="label">Vendor phone (WhatsApp) *</label>
              <input
                className="input"
                placeholder={phonePlaceholder(settings)}
                value={vendorPhone}
                onChange={(e) => setVendorPhone(e.target.value)}
              />
            </div>
          </div>
          {knownVendors.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {knownVendors.slice(0, 6).map((vendor) => (
                <button
                  key={vendor.name}
                  type="button"
                  className="rounded-full bg-navy-700 px-2.5 py-1 text-[11px] text-slate-400 hover:bg-navy-600 hover:text-slate-200"
                  onClick={() => pickVendor(vendor.name, vendor.phone)}
                >
                  {vendor.name}
                </button>
              ))}
            </div>
          )}

          <div className={`grid gap-3 ${includeWe && includeThey ? 'lg:grid-cols-2' : ''}`}>
            {includeWe && (
              <ItemSection
                title="Item We Collected"
                tone="sky"
                item={we}
                setItem={(patch) => setWe((current) => ({ ...current, ...patch }))}
                inventoryChecked={weAddInventory}
                setInventoryChecked={setWeAddInventory}
                inventoryLabel="Add this item into inventory (serialized units or stock ledger)"
                settings={settings}
              />
            )}
            {includeThey && (
              <ItemSection
                title="Item They Collected"
                tone="violet"
                item={they}
                setItem={(patch) => setThey((current) => ({ ...current, ...patch }))}
                inventoryChecked={theyDeductInventory}
                setInventoryChecked={setTheyDeductInventory}
                inventoryLabel="Deduct this item from inventory (checks stock / in-stock status)"
                settings={settings}
              />
            )}
          </div>

          {includeWe && includeThey && (
            <div className="rounded-lg border border-fuchsia-500/30 bg-navy-900/40 px-3 py-2 text-xs">
              <span className="font-semibold text-fuchsia-300">Swap difference: </span>
              {Math.abs(net) < 0.005 ? (
                <span className="text-slate-300">even exchange</span>
              ) : net > 0 ? (
                <span className="text-emerald-300">they owe us {formatCurrency(net, settings)}</span>
              ) : (
                <span className="text-red-300">we owe them {formatCurrency(-net, settings)}</span>
              )}
              <span className="text-slate-500"> (their item {formatCurrency(theyTotal, settings)} − our item {formatCurrency(weTotal, settings)}{Number(deposit) > 0 ? ` − deposit ${formatCurrency(Number(deposit), settings)}` : ''})</span>
            </div>
          )}

          <div className="grid gap-2 sm:grid-cols-3">
            <div>
              <label className="label">Deposit paid now</label>
              <input
                type="number"
                min={0}
                step={0.01}
                className="input"
                placeholder="0.00"
                value={deposit}
                onChange={(e) => setDeposit(e.target.value)}
              />
            </div>
            <div>
              <label className="label">Date collected</label>
              <input type="date" className="input" value={dateCollected} onChange={(e) => setDateCollected(e.target.value)} />
            </div>
            <div>
              <label className="label">Due date (optional)</label>
              <input type="date" className="input" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
            </div>
          </div>
          <div>
            <label className="label">Notes</label>
            <textarea
              className="input"
              rows={2}
              placeholder="e.g. box and charger included, agreed terms…"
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

function VendorPaymentModal({
  record,
  onClose,
  onSaved,
}: {
  record: VendorCredit;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const { user, settings } = useAuth();
  const [amount, setAmount] = useState(String(Math.abs(record.net_balance) || ''));
  const [direction, setDirection] = useState<'we_paid_them' | 'they_paid_us'>(
    record.net_balance > 0 ? 'they_paid_us' : 'we_paid_them',
  );
  const [method, setMethod] = useState('Cash');
  const [reference, setReference] = useState('');
  const [sendWhatsApp, setSendWhatsApp] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const value = round2(Number(amount) || 0);
    if (value <= 0) return;
    setBusy(true);
    try {
      const payment = await recordVendorCreditPayment({
        vendorCreditId: record.id,
        amount: value,
        direction,
        method,
        reference,
        recordedBy: user!.id,
        recordedByName: user!.display_name,
        branchId: settings.branch_id,
      });
      if (sendWhatsApp) {
        const directionLabel = direction === 'we_paid_them' ? 'we paid you' : 'you paid us';
        const message = `Hello ${record.vendor_name},\n${directionLabel} ${formatCurrency(payment.amount, settings)} (${method}) for the items collected. Thank you! — ${settings.store_name}`;
        window.open(whatsappLink(record.vendor_phone, message, settings), '_blank');
      }
      onSaved(`Payment of ${formatCurrency(payment.amount, settings)} recorded for ${record.vendor_name}`);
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
      title={`Payment / settlement — ${record.vendor_name}`}
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form="vendor-payment-form" className="btn-primary" disabled={busy || !(Number(amount) > 0)}>
            {busy ? 'Saving…' : 'Record Payment'}
          </button>
        </div>
      }
    >
      <form id="vendor-payment-form" onSubmit={submit}>
        <div className="space-y-3">
          <div className="rounded-lg bg-navy-800 px-3 py-2 text-xs text-slate-400">
            Current balance:{' '}
            <span className={`font-semibold ${record.net_balance > 0 ? 'text-emerald-300' : record.net_balance < 0 ? 'text-red-300' : 'text-slate-300'}`}>
              {Math.abs(record.net_balance) < 0.005
                ? 'Settled'
                : `${record.net_balance > 0 ? 'they owe us' : 'we owe them'} ${formatCurrency(Math.abs(record.net_balance), settings)}`}
            </span>
          </div>
          <div>
            <label className="label">Amount *</label>
            <input
              type="number"
              min={0}
              step={0.01}
              className="input"
              autoFocus
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              required
            />
          </div>
          <div>
            <label className="label">Payment direction</label>
            <div className="flex gap-1.5">
              <button
                type="button"
                className={`flex-1 rounded-lg border px-3 py-2 text-xs font-medium ${
                  direction === 'we_paid_them'
                    ? 'border-emerald-500/50 bg-emerald-500/10 text-emerald-300'
                    : 'border-navy-600 bg-navy-800 text-slate-400'
                }`}
                onClick={() => setDirection('we_paid_them')}
              >
                We paid them
              </button>
              <button
                type="button"
                className={`flex-1 rounded-lg border px-3 py-2 text-xs font-medium ${
                  direction === 'they_paid_us'
                    ? 'border-emerald-500/50 bg-emerald-500/10 text-emerald-300'
                    : 'border-navy-600 bg-navy-800 text-slate-400'
                }`}
                onClick={() => setDirection('they_paid_us')}
              >
                They paid us
              </button>
            </div>
          </div>
          <div>
            <label className="label">Method</label>
            <select className="input" value={method} onChange={(e) => setMethod(e.target.value)}>
              <option value="Cash">Cash</option>
              <option value="Bank Transfer">Bank Transfer</option>
              <option value="POS Card">POS Card</option>
            </select>
          </div>
          <div>
            <label className="label">Reference / notes</label>
            <input className="input" placeholder="e.g. transfer reference" value={reference} onChange={(e) => setReference(e.target.value)} />
          </div>
          <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-400">
            <input
              type="checkbox"
              className="h-3.5 w-3.5 accent-emerald-500"
              checked={sendWhatsApp}
              onChange={(e) => setSendWhatsApp(e.target.checked)}
            />
            Send WhatsApp payment confirmation to the vendor
          </label>
        </div>
      </form>
    </Modal>
  );
}

/* ---------------------------------- details ---------------------------------- */

function DetailsModal({
  record,
  onClose,
  onCopy,
}: {
  record: VendorCredit;
  onClose: () => void;
  onCopy: (text: string) => void;
}) {
  const { settings } = useAuth();
  const payments = useLiveQuery(
    () => db.vendor_credit_payments.where('vendor_credit_id').equals(record.id).reverse().sortBy('created_at'),
    [record.id],
    [],
  );
  return (
    <Modal open onClose={onClose} title={`${record.vendor_name} — ${DIRECTION_LABEL[record.direction]}`} wide>
      <div className="space-y-4">
        <div className="grid gap-2 text-xs sm:grid-cols-2">
          <div className="rounded-lg bg-navy-800 px-3 py-2">
            <span className="text-slate-500">Phone: </span>
            <a href={`tel:${record.vendor_phone}`} className="text-slate-300">
              {record.vendor_phone}
            </a>
          </div>
          <div className="rounded-lg bg-navy-800 px-3 py-2">
            <span className="text-slate-500">Collected: </span>
            <span className="text-slate-300">{formatDate(record.date_collected)}</span>
            {record.due_date && (
              <>
                <span className="text-slate-500"> • Due: </span>
                <span className="text-slate-300">{formatDate(record.due_date)}</span>
              </>
            )}
          </div>
        </div>

        <div className="grid gap-3 lg:grid-cols-2">
          <DetailItemBlock title="Item We Collected" item={record.item_we_collected} onCopy={onCopy} settings={settings} />
          <DetailItemBlock title="Item They Collected" item={record.item_they_collected} onCopy={onCopy} settings={settings} />
        </div>

        <div className="grid gap-2 text-xs sm:grid-cols-3">
          <div className="rounded-lg bg-navy-800 px-3 py-2">
            <div className="text-slate-500">Deposit</div>
            <div className="text-slate-200">{formatCurrency(record.deposit_amount, settings)}</div>
          </div>
          <div className="rounded-lg bg-navy-800 px-3 py-2">
            <div className="text-slate-500">Total paid</div>
            <div className="text-slate-200">{formatCurrency(record.amount_paid, settings)}</div>
          </div>
          <div className="rounded-lg bg-navy-800 px-3 py-2">
            <div className="text-slate-500">Net balance</div>
            <div className={`font-semibold ${record.net_balance > 0 ? 'text-emerald-300' : record.net_balance < 0 ? 'text-red-300' : 'text-slate-200'}`}>
              {Math.abs(record.net_balance) < 0.005
                ? 'Settled'
                : `${whoOwes(record)} ${formatCurrency(Math.abs(record.net_balance), settings)}`}
            </div>
          </div>
        </div>

        {record.notes && (
          <div className="rounded-lg bg-navy-800 px-3 py-2 text-xs">
            <span className="text-slate-500">Notes: </span>
            <span className="text-slate-300">{record.notes}</span>
          </div>
        )}

        <div>
          <h4 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">Payments</h4>
          {(payments ?? []).length === 0 ? (
            <p className="text-xs text-slate-600">No payments recorded yet.</p>
          ) : (
            <div className="space-y-1">
              {(payments ?? []).map((payment) => (
                <div key={payment.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-navy-800 px-3 py-2 text-xs">
                  <span className="text-slate-300">
                    {formatCurrency(payment.amount, settings)}{' '}
                    <span className="text-slate-500">
                      • {payment.direction === 'we_paid_them' ? 'we paid them' : 'they paid us'} • {payment.method}
                      {payment.reference ? ` • ${payment.reference}` : ''}
                    </span>
                  </span>
                  <span className="text-slate-500">{formatDateTime(payment.created_at)}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        <p className="text-[11px] text-slate-600">
          Recorded by {record.recorded_by_name ?? record.recorded_by} • Updated {formatDateTime(record.updated_at)}
        </p>
      </div>
    </Modal>
  );
}

function DetailItemBlock({
  title,
  item,
  onCopy,
  settings,
}: {
  title: string;
  item?: VendorCollectedItem;
  onCopy: (text: string) => void;
  settings: StoreSettings;
}) {
  return (
    <div className="rounded-lg border border-navy-600 bg-navy-900/40 p-3">
      <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">{title}</h4>
      {item ? (
        <div className="space-y-0.5 text-xs">
          <div className="font-medium text-slate-200">
            {item.item_name} <span className="text-slate-500">× {item.quantity}</span>
          </div>
          {itemSpecs(item) && <div className="text-slate-400">{itemSpecs(item)}</div>}
          {itemIdentifier(item) && (
            <div className="flex items-center gap-1 font-mono text-[11px] text-slate-400">
              {itemIdentifier(item)}
              <button className="text-slate-500 hover:text-slate-200" onClick={() => onCopy(itemIdentifier(item))} title="Copy">
                <Copy className="h-3 w-3" />
              </button>
            </div>
          )}
          {item.total_value != null && (
            <div className="font-semibold text-amber-300">{formatCurrency(item.total_value, settings)}</div>
          )}
        </div>
      ) : (
        <p className="text-xs text-slate-600">—</p>
      )}
    </div>
  );
}

/* ---------------------------------- mark returned ---------------------------------- */

function ReturnModal({
  record,
  onClose,
  onSaved,
}: {
  record: VendorCredit;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { user } = useAuth();
  const [busy, setBusy] = useState(false);

  async function confirm() {
    setBusy(true);
    try {
      await markVendorCreditReturned(record.id, user!.id, user!.display_name);
      onSaved();
    } catch (error) {
      alert(error instanceof Error ? error.message : 'Could not mark as returned');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title="Mark as returned?"
      footer={
        <div className="flex justify-end gap-2">
          <button className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button className="btn-primary !bg-red-500 hover:!bg-red-400" onClick={confirm} disabled={busy}>
            {busy ? 'Saving…' : 'Mark Returned'}
          </button>
        </div>
      }
    >
      <div className="space-y-3 text-sm text-slate-300">
        <p className="flex items-center gap-2 text-red-300">
          <ShieldAlert className="h-4 w-4" /> This closes the record with {record.vendor_name}.
        </p>
        <p className="text-xs text-slate-400">
          Items added to inventory for this record will be removed again, and items deducted from inventory will be
          restored. The action is recorded in the audit trail.
        </p>
      </div>
    </Modal>
  );
}
