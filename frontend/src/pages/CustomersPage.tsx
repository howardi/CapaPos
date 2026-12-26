import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Phone, Plus, Repeat, Search, UserPlus, Users } from 'lucide-react';
import { createCustomer, db, updateCustomer } from '../db/dexie';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { EmptyState } from '../components/EmptyState';
import { Modal } from '../components/Modal';
import { ResponsiveTable, type Column } from '../components/ResponsiveTable';
import type { Customer, TradeInDetail } from '../lib/types';
import { formatDate, formatDateTime, formatMoney, warrantyStatus } from '../lib/utils';

interface TradeInRow extends TradeInDetail {
  receipt_no: string;
  date: string;
}

export function CustomersPage() {
  const { settings } = useAuth();
  const { toast } = useToast();
  const symbol = settings.currency_symbol;
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<Customer | null>(null);
  const [showAdd, setShowAdd] = useState(false);
  const [editing, setEditing] = useState<Customer | null>(null);

  const customers = useLiveQuery(() => db.customers.orderBy('name').toArray(), [], []);
  const sales = useLiveQuery(() => db.sales.toArray(), [], []);
  const units = useLiveQuery(() => db.serialized_units.toArray(), [], []);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return customers;
    return customers.filter((c) => `${c.name} ${c.phone ?? ''} ${c.email ?? ''}`.toLowerCase().includes(q));
  }, [customers, search]);

  const summary = useMemo(() => {
    return new Map(
      customers.map((customer) => {
        const customerSales = sales.filter((s) => s.customer_id === customer.id && s.status === 'completed');
        const totalSpend = customerSales.reduce((sum, s) => sum + s.total, 0);
        const deviceUnits = units.filter(
          (u) =>
            customerSales.some((s) => s.items.some((i) => i.type === 'serialized' && i.entity_id === u.id)) ||
            customerSales.some((s) => s.id === u.sale_id),
        );
        return [
          customer.id,
          {
            totalSpend,
            purchaseCount: customerSales.length,
            deviceCount: deviceUnits.length,
            activeWarranties: deviceUnits.filter((u) => {
              const sale = customerSales
                .filter((s) => s.items.some((i) => i.entity_id === u.id))
                .sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
              return sale ? warrantyStatus(sale.created_at, u.warranty_months) === 'active' : false;
            }).length,
          },
        ];
      }),
    );
  }, [customers, sales, units]);

  if (customers.length === 0) {
    return (
      <>
        <EmptyState
          icon={Users}
          title="No customers yet"
          description="Customers are saved automatically at checkout — or add them here with phone and email for warranty follow-ups."
          action={
            <button className="btn-primary" onClick={() => setShowAdd(true)}>
              <UserPlus className="h-4 w-4" /> Add Customer
            </button>
          }
        />
        <CustomerFormModal open={showAdd} onClose={() => setShowAdd(false)} />
      </>
    );
  }

  const columns: Column<Customer>[] = [
    {
      key: 'customer',
      header: 'Customer',
      render: (customer) => (
        <div>
          <div className="font-medium text-slate-200">{customer.name}</div>
          {customer.email && <div className="text-[10px] text-slate-500">{customer.email}</div>}
        </div>
      ),
    },
    {
      key: 'phone',
      header: 'Phone',
      nowrap: true,
      render: (customer) =>
        customer.phone ? (
          <span className="flex items-center gap-1.5 text-xs text-slate-300">
            <Phone className="h-3 w-3 text-slate-500" /> {customer.phone}
          </span>
        ) : (
          <span className="text-xs text-slate-600">—</span>
        ),
    },
    {
      key: 'devices',
      header: 'Devices',
      align: 'right',
      render: (customer) => <span className="text-sm text-slate-300">{summary.get(customer.id)?.deviceCount ?? 0}</span>,
    },
    {
      key: 'purchases',
      header: 'Purchases',
      align: 'right',
      render: (customer) => <span className="text-sm text-slate-300">{summary.get(customer.id)?.purchaseCount ?? 0}</span>,
    },
    {
      key: 'spend',
      header: 'Total spend',
      align: 'right',
      nowrap: true,
      render: (customer) => (
        <span className="font-semibold text-emerald-300">{formatMoney(summary.get(customer.id)?.totalSpend ?? 0, symbol)}</span>
      ),
    },
    {
      key: 'warranty',
      header: 'Active warranties',
      align: 'right',
      render: (customer) =>
        summary.get(customer.id)?.activeWarranties ? (
          <span className="badge bg-emerald-500/15 text-emerald-300">{summary.get(customer.id)?.activeWarranties}</span>
        ) : (
          <span className="text-xs text-slate-600">—</span>
        ),
    },
  ];

  return (
    <div className="space-y-4">
      <div className="card">
        <div className="flex flex-col gap-2 border-b border-navy-700 p-3 sm:flex-row sm:items-center">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-500" />
            <input
              className="input w-full py-2 pl-9 sm:w-80"
              placeholder="Search name / phone / email…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <button className="btn-primary !py-1.5 text-xs" onClick={() => setShowAdd(true)}>
            <Plus className="h-4 w-4" /> Add Customer
          </button>
        </div>

        <ResponsiveTable
          data={filtered}
          columns={columns}
          rowKey={(customer) => customer.id}
          minWidth="820px"
          emptyState={<p className="px-3 py-8 text-center text-xs text-slate-500">No customers match the current search.</p>}
          mobileCard={(customer) => {
            const s = summary.get(customer.id);
            return (
              <div className="cursor-pointer" onClick={() => setSelected(customer)}>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="truncate text-sm font-semibold text-slate-100">{customer.name}</div>
                    <div className="mt-0.5 truncate text-[11px] text-slate-500">
                      {customer.phone || 'No phone'}
                      {customer.email ? ` • ${customer.email}` : ''}
                    </div>
                  </div>
                  <span className="badge shrink-0 bg-emerald-500/15 text-emerald-300">
                    {s?.activeWarranties ?? 0} active
                  </span>
                </div>
                <div className="mt-2 grid grid-cols-3 gap-x-2 gap-y-1 text-xs">
                  <span className="text-slate-500">Devices</span>
                  <span className="text-slate-500">Purchases</span>
                  <span className="text-slate-500">Total spend</span>
                  <span className="text-slate-300">{s?.deviceCount ?? 0}</span>
                  <span className="text-slate-300">{s?.purchaseCount ?? 0}</span>
                  <span className="font-semibold text-emerald-300">{formatMoney(s?.totalSpend ?? 0, symbol)}</span>
                </div>
              </div>
            );
          }}
        />
      </div>

      <CustomerFormModal open={showAdd} onClose={() => setShowAdd(false)} />

      {selected && (
        <CustomerDetailModal
          customer={selected}
          onClose={() => setSelected(null)}
          onEdit={() => {
            setEditing(selected);
            setSelected(null);
          }}
        />
      )}
      {editing && (
        <CustomerFormModal
          customer={editing}
          open
          onClose={() => setEditing(null)}
          onSaved={() => toast('success', 'Customer updated')}
        />
      )}
    </div>
  );
}

function CustomerDetailModal({ customer, onClose, onEdit }: { customer: Customer; onClose: () => void; onEdit: () => void }) {
  const { settings } = useAuth();
  const symbol = settings.currency_symbol;

  const sales = useLiveQuery(() => db.sales.toArray(), [], []);
  const units = useLiveQuery(() => db.serialized_units.toArray(), [], []);

  const customerSales = (sales ?? []).filter((s) => s.customer_id === customer.id && s.status === 'completed');
  const totalSpend = customerSales.reduce((sum, s) => sum + s.total, 0);

  const deviceUnits = (units ?? []).filter(
    (u) =>
      customerSales.some((s) => s.items.some((i) => i.type === 'serialized' && i.entity_id === u.id)) ||
      customerSales.some((s) => s.id === u.sale_id),
  );

  const soldAtByUnit = new Map<string, string>();
  for (const u of deviceUnits) {
    const sale = customerSales
      .filter((s) => s.items.some((i) => i.entity_id === u.id))
      .sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
    if (sale) soldAtByUnit.set(u.id, sale.created_at);
  }

  const tradeIns = (sales ?? []).flatMap((s) =>
    (s.trade_ins ?? [])
      .filter(
        (t) =>
          t.customer_phone === customer.phone ||
          t.customer_name.toLowerCase() === customer.name.toLowerCase(),
      )
      .map((t) => ({ ...t, receipt_no: s.receipt_no, date: s.created_at })),
  ) as TradeInRow[];
  const tradedUnits = (units ?? []).filter(
    (u) => u.trade_in_customer && u.trade_in_customer.toLowerCase() === customer.name.toLowerCase(),
  );

  return (
    <Modal open onClose={onClose} title={`${customer.name} — Customer Profile`} wide>
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="card p-4">
          <h3 className="mb-3 text-xs font-semibold uppercase tracking-wide text-slate-400">Contact</h3>
          <dl className="space-y-1.5 text-xs">
            <ContactRow label="Name" value={customer.name} />
            <ContactRow label="Phone" value={customer.phone ?? '—'} />
            <ContactRow label="Email" value={customer.email ?? '—'} />
            <ContactRow label="Address" value={customer.address ?? '—'} />
            <ContactRow label="Customer since" value={formatDate(customer.created_at)} />
          </dl>
          <button className="btn-secondary mt-4 w-full !py-1.5 text-xs" onClick={onEdit}>
            Edit Contact
          </button>
        </div>

        <div className="card p-4 lg:col-span-2">
          <h3 className="mb-3 text-xs font-semibold uppercase tracking-wide text-slate-400">Summary</h3>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Stat label="Total spend" value={formatMoney(totalSpend, symbol)} />
            <Stat label="Purchases" value={String(customerSales.length)} />
            <Stat label="Devices owned" value={String(deviceUnits.length)} />
            <Stat
              label="Active warranties"
              value={String(deviceUnits.filter((u) => warrantyStatus(soldAtByUnit.get(u.id), u.warranty_months) === 'active').length)}
            />
          </div>
        </div>

        <div className="card p-4 lg:col-span-2">
          <h3 className="mb-3 text-xs font-semibold uppercase tracking-wide text-slate-400">Devices (IMEI / Serial)</h3>
          {deviceUnits.length === 0 ? (
            <p className="text-xs text-slate-500">No devices recorded for this customer yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full" style={{ minWidth: '480px' }}>
                <thead>
                  <tr>
                    <th className="th">Device</th>
                    <th className="th">IMEI / Serial</th>
                    <th className="th">Purchased</th>
                    <th className="th">Warranty</th>
                  </tr>
                </thead>
              <tbody>
                {deviceUnits.map((u) => {
                  const status = warrantyStatus(soldAtByUnit.get(u.id), u.warranty_months);
                  return (
                    <tr key={u.id}>
                      <td className="td text-xs text-slate-200">
                        {u.brand} {u.model}
                        <span className="ml-1 text-[10px] text-slate-500">
                          {[u.storage, u.color].filter(Boolean).join(' • ')}
                        </span>
                      </td>
                      <td className="td font-mono text-[11px] text-emerald-300">{u.imei_1 || u.serial_number || '—'}</td>
                      <td className="td text-xs text-slate-400">{formatDate(soldAtByUnit.get(u.id))}</td>
                      <td className="td">
                        <span
                          className={`badge ${
                            status === 'active'
                              ? 'bg-emerald-500/15 text-emerald-300'
                              : status === 'expired'
                                ? 'bg-amber-500/15 text-amber-300'
                                : 'bg-navy-700 text-slate-400'
                          }`}
                        >
                          {status}
                        </span>
                      </td>
                    </tr>
                  );
                })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="card p-4">
          <h3 className="mb-3 text-xs font-semibold uppercase tracking-wide text-slate-400">Trade-In History</h3>
          {tradeIns.length === 0 && tradedUnits.length === 0 ? (
            <p className="text-xs text-slate-500">No trade-ins recorded for this customer.</p>
          ) : (
            <div className="space-y-2">
              {tradeIns.map((t, index) => (
                <div key={`${t.receipt_no}-${index}`} className="rounded-lg bg-navy-800/60 p-2.5 text-xs">
                  <div className="flex items-center gap-1.5 font-medium text-slate-200">
                    <Repeat className="h-3 w-3 text-fuchsia-400" />
                    {t.brand} {t.model}
                    <span className="font-mono text-[10px] text-emerald-300">{t.imei_1}</span>
                  </div>
                  <div className="mt-1 flex justify-between text-[11px] text-slate-500">
                    <span>{formatDate(t.date)}</span>
                    <span className="font-semibold text-slate-300">{formatMoney(t.agreed_value, symbol)}</span>
                  </div>
                </div>
              ))}
              {tradedUnits.map((u) => (
                <div key={u.id} className="rounded-lg bg-navy-800/60 p-2.5 text-xs">
                  <div className="font-medium text-slate-200">
                    {u.brand} {u.model}
                    <span className="ml-1.5 font-mono text-[10px] text-emerald-300">{u.imei_1}</span>
                  </div>
                  <div className="mt-1 flex justify-between text-[11px] text-slate-500">
                    <span>{formatDate(u.trade_in_at)}</span>
                    <span className="badge bg-fuchsia-500/15 text-fuchsia-300">{u.status.replace(/_/g, ' ')}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="card p-4">
          <h3 className="mb-3 text-xs font-semibold uppercase tracking-wide text-slate-400">Purchase History</h3>
          {customerSales.length === 0 ? (
            <p className="text-xs text-slate-500">No completed purchases yet.</p>
          ) : (
            <div className="space-y-2">
              {customerSales
                .slice()
                .sort((a, b) => b.created_at.localeCompare(a.created_at))
                .slice(0, 10)
                .map((s) => (
                  <div key={s.id} className="flex items-center justify-between rounded-lg bg-navy-800/60 p-2.5 text-xs">
                    <div>
                      <div className="font-mono text-[11px] text-slate-300">{s.receipt_no}</div>
                      <div className="text-[10px] text-slate-500">{formatDateTime(s.created_at)}</div>
                    </div>
                    <div className="text-right">
                      <div className="font-semibold text-emerald-300">{formatMoney(s.total, symbol)}</div>
                      <div className="text-[10px] text-slate-500">{s.items.length} item{s.items.length === 1 ? '' : 's'}</div>
                    </div>
                  </div>
                ))}
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}

function ContactRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-4 border-b border-navy-800 pb-1">
      <dt className="text-slate-500">{label}</dt>
      <dd className="text-right text-slate-200">{value}</dd>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg bg-navy-800/60 p-3 text-center">
      <div className="text-base font-bold text-emerald-300">{value}</div>
      <div className="text-[10px] text-slate-500">{label}</div>
    </div>
  );
}

function CustomerFormModal({
  customer,
  open,
  onClose,
  onSaved,
}: {
  customer?: Customer | null;
  open: boolean;
  onClose: () => void;
  onSaved?: () => void;
}) {
  const [name, setName] = useState(customer?.name ?? '');
  const [phone, setPhone] = useState(customer?.phone ?? '');
  const [email, setEmail] = useState(customer?.email ?? '');
  const [address, setAddress] = useState(customer?.address ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError('');
    if (!name.trim()) return setError('Name is required');
    setBusy(true);
    try {
      if (customer) {
        await updateCustomer(customer.id, {
          name: name.trim(),
          phone: phone.trim() || undefined,
          email: email.trim() || undefined,
          address: address.trim() || undefined,
        });
      } else {
        await createCustomer({
          name: name.trim(),
          phone: phone.trim() || undefined,
          email: email.trim() || undefined,
          address: address.trim() || undefined,
        });
      }
      onSaved?.();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save customer');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={customer ? `Edit ${customer.name}` : 'Add Customer'}
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form="customer-form" className="btn-primary" disabled={busy || !name.trim()}>
            {busy ? 'Saving…' : customer ? 'Save Changes' : 'Add Customer'}
          </button>
        </div>
      }
    >
      <form id="customer-form" onSubmit={submit} className="space-y-3">
        <div>
          <label className="label">Name *</label>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
        </div>
        <div>
          <label className="label">Phone</label>
          <input className="input" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="0803 123 4567" />
        </div>
        <div>
          <label className="label">Email</label>
          <input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@example.com" />
        </div>
        <div>
          <label className="label">Address</label>
          <input className="input" value={address} onChange={(e) => setAddress(e.target.value)} />
        </div>
        {error && <p className="text-xs text-red-300">{error}</p>}
      </form>
    </Modal>
  );
}
