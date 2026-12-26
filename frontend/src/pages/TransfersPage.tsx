import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  ArrowRight,
  Minus,
  PackageCheck,
  Plus,
  ScanBarcode,
  Search,
  Send,
  Truck,
  X,
} from 'lucide-react';
import { cancelTransfer, createTransfer, db, markTransferInTransit, receiveTransfer } from '../db/dexie';
import { useAuth } from '../context/AuthContext';
import { useSubscription } from '../context/SubscriptionContext';
import { useToast } from '../context/ToastContext';
import { EmptyState } from '../components/EmptyState';
import { Modal } from '../components/Modal';
import { ResponsiveTable, type Column } from '../components/ResponsiveTable';
import type { Transfer, TransferItem, TransferStatus } from '../lib/types';
import { formatDateTime } from '../lib/utils';

function statusBadge(status: TransferStatus) {
  const map: Record<TransferStatus, string> = {
    pending: 'bg-slate-500/15 text-slate-300',
    in_transit: 'bg-sky-500/15 text-sky-300',
    received: 'bg-emerald-500/15 text-emerald-300',
    cancelled: 'bg-red-500/15 text-red-300',
  };
  return <span className={`badge ${map[status]}`}>{status.replace('_', ' ')}</span>;
}

export function TransfersPage() {
  const { user, settings } = useAuth();
  const { toast } = useToast();
  const [tab, setTab] = useState<'outgoing' | 'incoming'>('outgoing');
  const [showCreate, setShowCreate] = useState(false);

  const transfers = useLiveQuery(() => db.transfers.orderBy('created_at').reverse().toArray(), [], []);

  const visible = useMemo(
    () =>
      (transfers ?? []).filter((t) =>
        tab === 'outgoing' ? t.from_branch_id === settings.branch_id : t.to_branch_id === settings.branch_id,
      ),
    [transfers, tab, settings.branch_id],
  );

  const run = (action: () => Promise<void>, success: string) => {
    action()
      .then(() => toast('success', success))
      .catch((error: Error) => toast('error', error.message));
  };

  const transferColumns: Column<Transfer>[] = [
    {
      key: 'reference',
      header: 'Reference',
      nowrap: true,
      render: (t) => (
        <div>
          <div className="font-mono text-xs text-emerald-300">{t.reference}</div>
          {t.notes && <div className="text-[10px] text-slate-500">{t.notes}</div>}
        </div>
      ),
    },
    {
      key: 'route',
      header: 'Route',
      render: (t) => (
        <div>
          <div className="flex items-center gap-1.5 text-xs text-slate-300">
            {t.from_branch_name} <ArrowRight className="h-3 w-3 shrink-0 text-slate-500" /> {t.to_branch_name}
          </div>
          <div className="text-[10px] text-slate-500">by {t.created_by_name ?? '—'}</div>
        </div>
      ),
    },
    {
      key: 'items',
      header: 'Items',
      render: (t) => (
        <div className="flex max-w-72 flex-wrap gap-1">
          {t.items.map((item, index) => (
            <span key={`${item.entity_id}-${index}`} className="badge bg-navy-700 text-slate-300">
              {item.qty > 1 ? `${item.qty}× ` : ''}
              {item.serial_or_sku}
            </span>
          ))}
        </div>
      ),
    },
    { key: 'status', header: 'Status', render: (t) => statusBadge(t.status) },
    { key: 'created', header: 'Created', nowrap: true, render: (t) => <span className="text-xs text-slate-400">{formatDateTime(t.created_at)}</span> },
    {
      key: 'actions',
      header: 'Actions',
      align: 'right' as const,
      nowrap: true,
      render: (t) => (
        <div className="flex justify-end gap-1">
          {tab === 'outgoing' && t.status === 'pending' && (
            <button
              className="btn-secondary !px-2 !py-1 text-xs"
              onClick={() => run(() => markTransferInTransit(t.id), 'Transfer marked in transit')}
            >
              <Truck className="h-3.5 w-3.5" /> In Transit
            </button>
          )}
          {tab === 'incoming' && t.status === 'in_transit' && (
            <button
              className="btn-primary !px-2 !py-1 text-xs"
              onClick={() =>
                run(() => receiveTransfer(t.id, user!.id, settings.branch_id), 'Transfer received — stock is now in this branch')
              }
            >
              <PackageCheck className="h-3.5 w-3.5" /> Receive
            </button>
          )}
          {(t.status === 'pending' || t.status === 'in_transit') && (
            <button
              className="btn-ghost !px-2 !py-1 text-xs text-red-400 hover:text-red-300"
              onClick={() => run(() => cancelTransfer(t.id), 'Transfer cancelled — stock returned')}
            >
              <X className="h-3.5 w-3.5" /> Cancel
            </button>
          )}
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex gap-1 rounded-lg bg-navy-800 p-1">
          <button
            onClick={() => setTab('outgoing')}
            className={`flex items-center gap-2 rounded-md px-3 py-2 text-sm font-medium transition-colors ${
              tab === 'outgoing' ? 'bg-navy-700 text-emerald-300' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Send className="h-4 w-4" /> Outgoing
          </button>
          <button
            onClick={() => setTab('incoming')}
            className={`flex items-center gap-2 rounded-md px-3 py-2 text-sm font-medium transition-colors ${
              tab === 'incoming' ? 'bg-navy-700 text-emerald-300' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Truck className="h-4 w-4" /> Incoming
          </button>
        </div>
        <div className="hidden flex-1 sm:block" />
        <button className="btn-primary !py-1.5 text-xs" onClick={() => setShowCreate(true)}>
          <Plus className="h-4 w-4" /> New Transfer
        </button>
      </div>

      {visible.length === 0 ? (
        <EmptyState
          icon={Truck}
          title={tab === 'outgoing' ? 'No outgoing transfers' : 'No incoming transfers'}
          description={
            tab === 'outgoing'
              ? 'Send serialized devices or accessory stock to another branch. Devices are reserved until received or cancelled.'
              : 'Incoming transfers appear here once another branch sends stock your way. Receive them to make stock sellable at this branch.'
          }
        />
      ) : (
        <div className="card">
          <ResponsiveTable
            data={visible}
            columns={transferColumns}
            rowKey={(t) => t.id}
            minWidth="900px"
            emptyState={
              <p className="px-3 py-8 text-center text-xs text-slate-500">No {tab} transfers recorded yet.</p>
            }
            mobileCard={(t) => {
              const actions = (
                <div className="flex flex-wrap justify-end gap-2">
                  {tab === 'outgoing' && t.status === 'pending' && (
                    <button
                      className="btn-secondary !px-3 !py-1.5 text-xs"
                      onClick={() => run(() => markTransferInTransit(t.id), 'Transfer marked in transit')}
                    >
                      <Truck className="h-3.5 w-3.5" /> In Transit
                    </button>
                  )}
                  {tab === 'incoming' && t.status === 'in_transit' && (
                    <button
                      className="btn-primary !px-3 !py-1.5 text-xs"
                      onClick={() => run(() => receiveTransfer(t.id, user!.id, settings.branch_id), 'Transfer received — stock is now in this branch')}
                    >
                      <PackageCheck className="h-3.5 w-3.5" /> Receive
                    </button>
                  )}
                  {(t.status === 'pending' || t.status === 'in_transit') && (
                    <button
                      className="btn-secondary !px-3 !py-1.5 text-xs !text-red-400"
                      onClick={() => run(() => cancelTransfer(t.id), 'Transfer cancelled — stock returned')}
                    >
                      <X className="h-3.5 w-3.5" /> Cancel
                    </button>
                  )}
                </div>
              );
              return (
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="font-mono text-xs text-emerald-300">{t.reference}</div>
                      {t.notes && <div className="text-[10px] text-slate-500">{t.notes}</div>}
                    </div>
                    {statusBadge(t.status)}
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <div className="text-[10px] text-slate-500">Route</div>
                      <div className="text-xs text-slate-300">
                        {t.from_branch_name} → {t.to_branch_name}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] text-slate-500">Created</div>
                      <div className="text-xs text-slate-400">{formatDateTime(t.created_at)}</div>
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-500">Items</div>
                    <div className="mt-1 flex flex-wrap gap-1">
                      {t.items.map((item, index) => (
                        <span key={`${item.entity_id}-${index}`} className="badge bg-navy-700 text-slate-300">
                          {item.qty > 1 ? `${item.qty}× ` : ''}
                          {item.serial_or_sku}
                        </span>
                      ))}
                    </div>
                  </div>
                  {actions}
                </div>
              );
            }}
          />
        </div>
      )}

      <CreateTransferModal open={showCreate} onClose={() => setShowCreate(false)} />
    </div>
  );
}

interface PickedItem extends TransferItem {
  pick_key: string;
}

function CreateTransferModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { user, settings } = useAuth();
  const { toast } = useToast();
  const { hardBlocked, limits } = useSubscription();
  const [toBranchId, setToBranchId] = useState('');
  const [toBranchName, setToBranchName] = useState('');
  const [notes, setNotes] = useState('');
  const [query, setQuery] = useState('');
  const [items, setItems] = useState<PickedItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const transfers = useLiveQuery(() => db.transfers.toArray(), [], []);
  const settingsCount = useLiveQuery(() => db.settings.count(), [], 1);
  const knownBranches = useMemo(() => {
    const set = new Set<string>();
    for (const t of transfers ?? []) {
      if (t.from_branch_id !== settings.branch_id) set.add(`${t.from_branch_id}|${t.from_branch_name}`);
      if (t.to_branch_id !== settings.branch_id) set.add(`${t.to_branch_id}|${t.to_branch_name}`);
    }
    return Array.from(set).map((entry) => {
      const [id, name] = entry.split('|');
      return { id, name };
    });
  }, [transfers, settings.branch_id]);

  const q = query.trim().toLowerCase();
  const unitResults = useLiveQuery(async () => {
    if (q.length < 2) return [];
    return (
      await db.serialized_units
        .where('status')
        .equals('in_stock')
        .filter((u) => u.branch_id === settings.branch_id)
        .toArray()
    ).filter((u) =>
      `${u.imei_1} ${u.imei_2 ?? ''} ${u.serial_number ?? ''} ${u.brand} ${u.model}`.toLowerCase().includes(q),
    );
  }, [q, settings.branch_id]);
  const productResults = useLiveQuery(async () => {
    if (q.length < 2) return [];
    const products = await db.products.toArray();
    return products.filter(
      (p) =>
        p.branch_id === settings.branch_id &&
        p.quantity_on_hand > 0 &&
        `${p.name} ${p.sku} ${p.barcode ?? ''}`.toLowerCase().includes(q),
    );
  }, [q, settings.branch_id]);

  function addUnit(unit: { id: string; brand: string; model: string; imei_1: string; serial_number?: string }) {
    setItems((current) => {
      if (current.some((i) => i.entity_id === unit.id)) return current;
      return [
        ...current,
        {
          type: 'serialized',
          entity_id: unit.id,
          name: `${unit.brand} ${unit.model}`,
          serial_or_sku: unit.imei_1 || unit.serial_number || '',
          qty: 1,
          pick_key: `serialized:${unit.id}`,
        },
      ];
    });
    setQuery('');
  }

  function addProduct(product: { id: string; name: string; sku: string }) {
    setItems((current) => {
      const existing = current.find((i) => i.entity_id === product.id && i.type === 'accessory');
      if (existing) {
        return current.map((i) => (i.entity_id === product.id ? { ...i, qty: i.qty + 1 } : i));
      }
      return [
        ...current,
        {
          type: 'accessory',
          entity_id: product.id,
          name: product.name,
          serial_or_sku: product.sku,
          qty: 1,
          pick_key: `accessory:${product.id}`,
        },
      ];
    });
    setQuery('');
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError('');
    if (!toBranchId.trim() || !toBranchName.trim()) return setError('Destination branch ID and name are required');
    if (items.length === 0) return setError('Add at least one item to transfer');
    const newBranchId = toBranchId.trim().toUpperCase();
    const isNewBranch = !knownBranches.some((b) => b.id === newBranchId);
    if (isNewBranch && (hardBlocked || (settingsCount ?? 1) >= limits.max_branches)) {
      return setError(
        hardBlocked
          ? 'Renew your subscription to open new branches.'
          : `Your plan allows ${limits.max_branches} branch${limits.max_branches === 1 ? '' : 'es'}. Upgrade to add another branch.`,
      );
    }
    setBusy(true);
    try {
      await createTransfer({
        from_branch_id: settings.branch_id,
        from_branch_name: settings.branch_name,
        to_branch_id: newBranchId,
        to_branch_name: toBranchName.trim(),
        items: items.map(({ pick_key: _pickKey, ...item }) => item),
        notes: notes.trim() || undefined,
        createdBy: user!.id,
        createdByName: user!.display_name,
      });
      toast('success', 'Transfer created — items reserved at this branch');
      setToBranchId('');
      setToBranchName('');
      setNotes('');
      setItems([]);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create transfer');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`New Transfer from ${settings.branch_name}`}
      wide
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form="new-transfer-form" className="btn-primary" disabled={busy}>
            <ScanBarcode className="h-4 w-4" /> {busy ? 'Creating…' : 'Create Transfer'}
          </button>
        </div>
      }
    >
      <form id="new-transfer-form" onSubmit={submit} className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label className="label">Destination branch ID *</label>
            <input
              className="input"
              value={toBranchId}
              onChange={(e) => setToBranchId(e.target.value)}
              placeholder="e.g. BR2"
              list="known-branch-ids"
            />
            <datalist id="known-branch-ids">
              {knownBranches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </datalist>
          </div>
          <div>
            <label className="label">Destination branch name *</label>
            <input
              className="input"
              value={toBranchName}
              onChange={(e) => setToBranchName(e.target.value)}
              placeholder="e.g. Ikeja Branch"
            />
          </div>
        </div>

        <div>
          <label className="label">Add items (scan IMEI or search)</label>
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-500" />
            <input
              className="input py-2 pl-9"
              placeholder="Scan barcode / IMEI / serial, or type to search…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          {q.length >= 2 && (
            <div className="mt-2 max-h-48 space-y-1 overflow-y-auto rounded-lg border border-navy-700 bg-navy-900 p-1">
              {unitResults?.map((unit) => (
                <button
                  key={unit.id}
                  type="button"
                  className="flex w-full items-center justify-between rounded-md px-3 py-1.5 text-left text-sm hover:bg-navy-800"
                  onClick={() => addUnit(unit)}
                >
                  <span className="text-slate-200">
                    {unit.brand} {unit.model}
                    <span className="ml-2 font-mono text-xs text-emerald-400">{unit.imei_1 || unit.serial_number}</span>
                  </span>
                  <span className="text-[10px] text-slate-500">device</span>
                </button>
              ))}
              {productResults?.map((product) => (
                <button
                  key={product.id}
                  type="button"
                  className="flex w-full items-center justify-between rounded-md px-3 py-1.5 text-left text-sm hover:bg-navy-800"
                  onClick={() => addProduct(product)}
                >
                  <span className="text-slate-200">
                    {product.name}
                    <span className="ml-2 font-mono text-xs text-sky-400">{product.sku}</span>
                  </span>
                  <span className="text-[10px] text-slate-500">{product.quantity_on_hand} in stock</span>
                </button>
              ))}
              {unitResults?.length === 0 && productResults?.length === 0 && (
                <p className="px-3 py-2 text-xs text-slate-500">No in-stock items match at this branch.</p>
              )}
            </div>
          )}
        </div>

        {items.length > 0 && (
          <div className="space-y-2">
            {items.map((item) => (
              <div key={item.pick_key} className="flex items-center justify-between rounded-lg bg-navy-800 px-3 py-2 text-sm">
                <span className="text-slate-300">
                  {item.name}
                  <span className="ml-2 font-mono text-[10px] text-slate-500">{item.serial_or_sku}</span>
                </span>
                <span className="flex items-center gap-2">
                  {item.type === 'accessory' && (
                    <>
                      <button
                        type="button"
                        className="btn-ghost !p-1"
                        onClick={() =>
                          setItems((c) =>
                            c.map((row) =>
                              row.pick_key === item.pick_key ? { ...row, qty: Math.max(1, row.qty - 1) } : row,
                            ),
                          )
                        }
                      >
                        <Minus className="h-3.5 w-3.5" />
                      </button>
                      <span className="w-6 text-center">{item.qty}</span>
                      <button
                        type="button"
                        className="btn-ghost !p-1"
                        onClick={() =>
                          setItems((c) =>
                            c.map((row) => (row.pick_key === item.pick_key ? { ...row, qty: row.qty + 1 } : row)),
                          )
                        }
                      >
                        <Plus className="h-3.5 w-3.5" />
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    className="btn-ghost !p-1 text-red-400"
                    onClick={() => setItems((c) => c.filter((row) => row.pick_key !== item.pick_key))}
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </span>
              </div>
            ))}
          </div>
        )}

        <div>
          <label className="label">Notes (optional)</label>
          <input className="input" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Courier, driver, reference…" />
        </div>

        {error && <p className="text-xs text-red-300">{error}</p>}
      </form>
    </Modal>
  );
}
