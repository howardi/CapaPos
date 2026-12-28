import { useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  MessageCircle,
  Plus,
  Search,
  ShieldCheck,
  Truck,
} from 'lucide-react';
import type { SerializedUnit, WarrantyClaim, WarrantyClaimStatus, WarrantyClaimType } from '../lib/types';
import { WARRANTY_CLAIM_STATUS_LABEL, WARRANTY_CLAIM_TYPE_LABEL } from '../lib/types';
import {
  createWarrantyClaim,
  db,
  findUnitByIdentifier,
  setWarrantyClaimStatus,
  UchPosError,
  updateWarrantyClaimDetails,
} from '../db/dexie';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { formatDate, localDateKey } from '../lib/utils';
import { buildWarrantyStatusMessage, phonePlaceholder, whatsappLink } from '../lib/whatsapp';
import { Modal } from './Modal';
import { ResponsiveTable, type Column } from './ResponsiveTable';

const STATUS_BADGE: Record<WarrantyClaimStatus, string> = {
  pending_inspection: 'bg-sky-500/15 text-sky-300',
  sent_to_supplier: 'bg-violet-500/15 text-violet-300',
  replaced: 'bg-emerald-500/15 text-emerald-300',
  repaired: 'bg-emerald-500/15 text-emerald-300',
  rejected: 'bg-red-500/15 text-red-300',
  closed: 'bg-slate-500/15 text-slate-300',
};

const STATUS_ORDER = Object.keys(WARRANTY_CLAIM_STATUS_LABEL) as WarrantyClaimStatus[];
const OPEN_STATUSES: WarrantyClaimStatus[] = ['pending_inspection', 'sent_to_supplier'];

const STATUS_DOT: Record<WarrantyClaimStatus, string> = {
  pending_inspection: 'bg-sky-400',
  sent_to_supplier: 'bg-violet-400',
  replaced: 'bg-emerald-400',
  repaired: 'bg-emerald-400',
  rejected: 'bg-red-400',
  closed: 'bg-slate-400',
};

/** Date-only keys are read at local noon so a negative UTC offset cannot show the day before. */
function dayLabel(dateKey?: string): string {
  return dateKey ? formatDate(`${dateKey}T12:00:00`) : '—';
}

function isOverdue(claim: WarrantyClaim): boolean {
  return Boolean(claim.expected_return_date) && OPEN_STATUSES.includes(claim.status)
    ? claim.expected_return_date! < localDateKey()
    : false;
}

interface WarrantyClaimsPanelProps {
  canManage: boolean;
  /** When set, "New Claim" explains the block instead of opening the form. */
  blockedReason?: string;
}

export function WarrantyClaimsPanel({ canManage, blockedReason }: WarrantyClaimsPanelProps) {
  const { settings } = useAuth();
  const { toast } = useToast();

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | WarrantyClaimStatus>('all');
  const [typeFilter, setTypeFilter] = useState<'all' | WarrantyClaimType>('all');
  const [creating, setCreating] = useState(false);
  const [viewingId, setViewingId] = useState<string | null>(null);

  const claims = useLiveQuery(() => db.warranty_claims.toArray(), [], []);
  const suppliers = useLiveQuery(() => db.suppliers.orderBy('name').toArray(), [], []);
  const tickets = useLiveQuery(
    () => db.repair_tickets.orderBy('date_received').reverse().limit(100).toArray(),
    [],
    [],
  );

  const viewing = useMemo(
    () => (claims ?? []).find((claim) => claim.id === viewingId) ?? null,
    [claims, viewingId],
  );

  const filtered = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return (claims ?? [])
      .filter((claim) => {
        if (statusFilter !== 'all' && claim.status !== statusFilter) return false;
        if (typeFilter !== 'all' && claim.claim_type !== typeFilter) return false;
        if (needle) {
          const haystack = [
            claim.claim_number,
            claim.imei_or_serial,
            claim.product_name,
            claim.customer_name ?? '',
            claim.customer_phone ?? '',
            claim.supplier_name ?? '',
            claim.issue_description,
          ]
            .join(' ')
            .toLowerCase();
          if (!haystack.includes(needle)) return false;
        }
        return true;
      })
      .sort((a, b) => b.date_opened.localeCompare(a.date_opened));
  }, [claims, search, statusFilter, typeFilter]);

  const kpis = useMemo(() => {
    const list = claims ?? [];
    const open = list.filter((claim) => OPEN_STATUSES.includes(claim.status));
    return {
      open: open.length,
      atSupplier: open.filter((claim) => claim.status === 'sent_to_supplier').length,
      overdue: open.filter(isOverdue).length,
      resolved: list.filter((claim) => !OPEN_STATUSES.includes(claim.status)).length,
    };
  }, [claims]);

  const columns: Column<WarrantyClaim>[] = [
    {
      key: 'claim_number',
      header: 'Claim',
      nowrap: true,
      render: (claim) => (
        <button
          className="font-mono text-xs font-semibold text-emerald-300 hover:underline"
          onClick={() => setViewingId(claim.id)}
        >
          {claim.claim_number}
        </button>
      ),
    },
    {
      key: 'claim_type',
      header: 'Type',
      nowrap: true,
      render: (claim) => (
        <span className="badge bg-navy-700 text-slate-300">{WARRANTY_CLAIM_TYPE_LABEL[claim.claim_type]}</span>
      ),
    },
    {
      key: 'device',
      header: 'Device',
      render: (claim) => (
        <div className="min-w-0">
          <div className="truncate text-xs text-slate-200">{claim.product_name}</div>
          <div className="truncate font-mono text-[11px] text-slate-500">{claim.imei_or_serial}</div>
        </div>
      ),
    },
    {
      key: 'customer',
      header: 'Customer / Supplier',
      render: (claim) => (
        <div className="min-w-0">
          <div className="truncate text-xs text-slate-300">{claim.customer_name ?? '—'}</div>
          <div className="truncate text-[11px] text-slate-500">
            {claim.claim_type === 'supplier_rma' ? claim.supplier_name ?? 'No supplier' : claim.supplier_name ?? ''}
          </div>
        </div>
      ),
    },
    {
      key: 'date_opened',
      header: 'Opened',
      nowrap: true,
      render: (claim) => <span className="text-xs text-slate-400">{formatDate(claim.date_opened)}</span>,
    },
    {
      key: 'expected_return_date',
      header: 'Expected back',
      nowrap: true,
      render: (claim) =>
        claim.expected_return_date ? (
          <span className={`text-xs ${isOverdue(claim) ? 'font-semibold text-red-300' : 'text-slate-400'}`}>
            {dayLabel(claim.expected_return_date)}
          </span>
        ) : (
          <span className="text-xs text-slate-600">—</span>
        ),
    },
    {
      key: 'status',
      header: 'Status',
      nowrap: true,
      render: (claim) => (
        <span className={`badge ${STATUS_BADGE[claim.status]}`}>{WARRANTY_CLAIM_STATUS_LABEL[claim.status]}</span>
      ),
    },
    {
      key: 'actions',
      header: '',
      align: 'right',
      nowrap: true,
      render: (claim) => (
        <div className="flex items-center justify-end gap-2">
          <button className="btn-ghost !px-2 !py-1 text-xs" onClick={() => setViewingId(claim.id)}>
            Open
          </button>
          {claim.customer_phone && (
            <a
              className="btn-ghost !px-2 !py-1 text-xs text-emerald-400"
              href={whatsappLink(
                claim.customer_phone,
                buildWarrantyStatusMessage({ settings, claim }),
                settings,
              )}
              target="_blank"
              rel="noreferrer"
            >
              <MessageCircle className="h-3.5 w-3.5" />
            </a>
          )}
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-5">
      {/* KPIs */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <div className="card p-4">
          <div className="flex items-center gap-2 text-[11px] uppercase tracking-wide text-slate-500">
            <ShieldCheck className="h-3.5 w-3.5" /> Open claims
          </div>
          <div className="mt-1 text-2xl font-bold text-slate-100">{kpis.open}</div>
        </div>
        <div className="card p-4">
          <div className="flex items-center gap-2 text-[11px] uppercase tracking-wide text-slate-500">
            <Truck className="h-3.5 w-3.5" /> With supplier
          </div>
          <div className="mt-1 text-2xl font-bold text-violet-300">{kpis.atSupplier}</div>
        </div>
        <div className="card p-4">
          <div className="flex items-center gap-2 text-[11px] uppercase tracking-wide text-slate-500">
            <CalendarClock className="h-3.5 w-3.5" /> Overdue
          </div>
          <div className="mt-1 text-2xl font-bold text-red-300">{kpis.overdue}</div>
        </div>
        <div className="card p-4">
          <div className="flex items-center gap-2 text-[11px] uppercase tracking-wide text-slate-500">
            <CheckCircle2 className="h-3.5 w-3.5" /> Resolved
          </div>
          <div className="mt-1 text-2xl font-bold text-emerald-300">{kpis.resolved}</div>
        </div>
      </div>

      {/* Toolbar */}
      <div className="card flex flex-wrap items-center gap-3 p-4">
        <div className="relative min-w-0 flex-1">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search claim, IMEI/serial, device, customer, supplier…"
            className="input w-full !pl-9"
          />
        </div>
        <select
          value={typeFilter}
          onChange={(e) => setTypeFilter(e.target.value as 'all' | WarrantyClaimType)}
          className="input w-40"
        >
          <option value="all">All types</option>
          {(Object.keys(WARRANTY_CLAIM_TYPE_LABEL) as WarrantyClaimType[]).map((type) => (
            <option key={type} value={type}>
              {WARRANTY_CLAIM_TYPE_LABEL[type]}
            </option>
          ))}
        </select>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as 'all' | WarrantyClaimStatus)}
          className="input w-44"
        >
          <option value="all">All statuses</option>
          {STATUS_ORDER.map((status) => (
            <option key={status} value={status}>
              {WARRANTY_CLAIM_STATUS_LABEL[status]}
            </option>
          ))}
        </select>
        {canManage && (
          <button
            className="btn-primary"
            onClick={() => {
              if (blockedReason) {
                toast('warning', blockedReason);
                return;
              }
              setCreating(true);
            }}
          >
            <Plus className="h-4 w-4" /> New Claim
          </button>
        )}
      </div>

      <div className="card">
        <ResponsiveTable
          data={filtered}
          columns={columns}
          rowKey={(claim) => claim.id}
          minWidth="900px"
          emptyState={
            <p className="px-3 py-8 text-center text-xs text-slate-500">
              {(claims ?? []).length === 0
                ? 'No warranty or RMA claims logged yet'
                : 'No claims match these filters'}
              {(claims ?? []).length === 0 && canManage ? ' — open the first one with "New Claim"' : ''}.
            </p>
          }
          mobileCard={(claim) => (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-sm font-semibold text-emerald-300">{claim.claim_number}</span>
                <span className={`badge shrink-0 ${STATUS_BADGE[claim.status]}`}>
                  {WARRANTY_CLAIM_STATUS_LABEL[claim.status]}
                </span>
              </div>
              <div className="text-xs text-slate-300">{claim.product_name}</div>
              <div className="font-mono text-[11px] text-slate-500">{claim.imei_or_serial}</div>
              <div className="text-[11px] text-slate-500">
                {WARRANTY_CLAIM_TYPE_LABEL[claim.claim_type]} • opened {formatDate(claim.date_opened)}
                {claim.customer_name ? ` • ${claim.customer_name}` : ''}
              </div>
              {isOverdue(claim) && (
                <div className="text-[11px] font-semibold text-red-300">
                  Overdue — was expected back {dayLabel(claim.expected_return_date)}
                </div>
              )}
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button className="btn-ghost !px-2 !py-1 text-xs" onClick={() => setViewingId(claim.id)}>
                  Open
                </button>
                {claim.customer_phone && (
                  <a
                    className="btn-ghost !px-2 !py-1 text-xs text-emerald-400"
                    href={whatsappLink(
                      claim.customer_phone,
                      buildWarrantyStatusMessage({ settings, claim }),
                      settings,
                    )}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <MessageCircle className="h-3.5 w-3.5" /> Status update
                  </a>
                )}
              </div>
            </div>
          )}
        />
      </div>

      <NewClaimModal
        open={creating}
        onClose={() => setCreating(false)}
        suppliers={suppliers ?? []}
        tickets={tickets ?? []}
        onCreated={(claim) => {
          setCreating(false);
          setViewingId(claim.id);
        }}
      />

      {viewing && (
        <ClaimSheet
          claim={viewing}
          canManage={canManage}
          onClose={() => setViewingId(null)}
          suppliers={suppliers ?? []}
        />
      )}
    </div>
  );
}

/* ------------------------------- new claim ------------------------------- */

interface NewClaimModalProps {
  open: boolean;
  onClose: () => void;
  suppliers: Array<{ id: string; name: string; phone?: string }>;
  tickets: Array<{
    id: string;
    ticket_number: string;
    customer_name: string;
    customer_phone: string;
    brand: string;
    model: string;
    imei_or_serial?: string;
  }>;
  onCreated: (claim: WarrantyClaim) => void;
}

function NewClaimModal({ open, onClose, suppliers, tickets, onCreated }: NewClaimModalProps) {
  const { settings, user } = useAuth();
  const { toast } = useToast();

  const [claimType, setClaimType] = useState<WarrantyClaimType>('customer_warranty');
  const [identifier, setIdentifier] = useState('');
  const [productName, setProductName] = useState('');
  const [issue, setIssue] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [supplierId, setSupplierId] = useState('');
  const [repairTicketId, setRepairTicketId] = useState('');
  const [dateOpened, setDateOpened] = useState(localDateKey());
  const [expectedReturnDate, setExpectedReturnDate] = useState('');
  const [status, setStatus] = useState<WarrantyClaimStatus>('pending_inspection');
  const [matched, setMatched] = useState<SerializedUnit | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setClaimType('customer_warranty');
    setIdentifier('');
    setProductName('');
    setIssue('');
    setCustomerName('');
    setCustomerPhone('');
    setSupplierId('');
    setRepairTicketId('');
    setDateOpened(localDateKey());
    setExpectedReturnDate('');
    setStatus('pending_inspection');
    setMatched(null);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const query = identifier.trim();
    if (!query) {
      setMatched(null);
      return;
    }
    let alive = true;
    void findUnitByIdentifier(query).then((unit) => {
      if (!alive) return;
      setMatched(unit ?? null);
      if (unit) setProductName((prev) => prev || `${unit.brand} ${unit.model}`.trim());
    });
    return () => {
      alive = false;
    };
  }, [open, identifier]);

  function linkTicket(ticketId: string) {
    setRepairTicketId(ticketId);
    const ticket = tickets.find((t) => t.id === ticketId);
    if (!ticket) return;
    setCustomerName(ticket.customer_name);
    setCustomerPhone(ticket.customer_phone);
    setProductName((prev) => prev || `${ticket.brand} ${ticket.model}`.trim());
    if (ticket.imei_or_serial) setIdentifier(ticket.imei_or_serial);
  }

  async function handleSave() {
    setSaving(true);
    try {
      const supplier = suppliers.find((s) => s.id === supplierId);
      const claim = await createWarrantyClaim({
        claimType,
        imeiOrSerial: identifier,
        productName,
        issueDescription: issue,
        unitId: matched?.id,
        customerName,
        customerPhone,
        supplierId: supplierId || undefined,
        supplierName: supplier?.name,
        repairTicketId: repairTicketId || undefined,
        dateOpened,
        expectedReturnDate: expectedReturnDate || undefined,
        status,
        branchId: settings.branch_id,
        actorId: user!.id,
        actorName: user!.display_name,
      });
      toast('success', `Claim ${claim.claim_number} opened`);
      onCreated(claim);
    } catch (error) {
      toast('error', error instanceof UchPosError ? error.message : 'Could not save the claim');
    } finally {
      setSaving(false);
    }
  }

  const needsSupplier = status === 'sent_to_supplier';

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="New Warranty / RMA Claim"
      wide
      footer={
        <div className="flex items-center justify-between gap-3">
          <span className="text-[11px] text-slate-500">
            The claim number is generated automatically and every status change is written to the device timeline.
          </span>
          <div className="flex gap-2">
            <button className="btn-secondary" onClick={onClose}>
              Cancel
            </button>
            <button className="btn-primary" onClick={() => void handleSave()} disabled={saving}>
              <Plus className="h-4 w-4" /> {saving ? 'Saving…' : 'Open Claim'}
            </button>
          </div>
        </div>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className="label">Claim type *</label>
          <select
            value={claimType}
            onChange={(e) => setClaimType(e.target.value as WarrantyClaimType)}
            className="input w-full"
          >
            {(Object.keys(WARRANTY_CLAIM_TYPE_LABEL) as WarrantyClaimType[]).map((type) => (
              <option key={type} value={type}>
                {WARRANTY_CLAIM_TYPE_LABEL[type]}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="label">Link a repair ticket</label>
          <select
            value={repairTicketId}
            onChange={(e) => linkTicket(e.target.value)}
            className="input w-full"
          >
            <option value="">Not from a repair</option>
            {tickets.map((ticket) => (
              <option key={ticket.id} value={ticket.id}>
                {ticket.ticket_number} — {ticket.brand} {ticket.model}
              </option>
            ))}
          </select>
        </div>

        <div className="sm:col-span-2">
          <label className="label">IMEI / Serial number *</label>
          <input
            value={identifier}
            onChange={(e) => setIdentifier(e.target.value)}
            className="input w-full font-mono"
            placeholder="Scan or type the device identifier"
          />
          {matched && (
            <p className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px] text-emerald-300">
              <ShieldCheck className="h-3.5 w-3.5" />
              Known device: {matched.brand} {matched.model} • {matched.status.replace('_', ' ')}
              {matched.imei_1 && matched.imei_1.toLowerCase() !== identifier.trim().toLowerCase()
                ? ` • SN ${matched.serial_number || matched.imei_1}`
                : ''}
            </p>
          )}
          {!matched && identifier.trim().length >= 6 && (
            <p className="mt-1.5 text-[11px] text-amber-300">
              No inventory device matches this identifier — the claim will be tracked by the number you typed.
            </p>
          )}
        </div>

        <div className="sm:col-span-2">
          <label className="label">Product name *</label>
          <input
            value={productName}
            onChange={(e) => setProductName(e.target.value)}
            className="input w-full"
            placeholder="Samsung Galaxy A54 128GB"
          />
        </div>

        <div className="sm:col-span-2">
          <label className="label">Issue description *</label>
          <textarea
            value={issue}
            onChange={(e) => setIssue(e.target.value)}
            className="input h-20 w-full resize-none"
            placeholder="What is the customer reporting?"
          />
        </div>

        <div>
          <label className="label">Customer name</label>
          <input
            value={customerName}
            onChange={(e) => setCustomerName(e.target.value)}
            className="input w-full"
            placeholder="Optional"
          />
        </div>
        <div>
          <label className="label">Customer phone</label>
          <input
            value={customerPhone}
            onChange={(e) => setCustomerPhone(e.target.value)}
            className="input w-full"
            placeholder={phonePlaceholder(settings)}
          />
        </div>

        <div>
          <label className="label">Supplier {needsSupplier ? '*' : '(optional)'}</label>
          <select
            value={supplierId}
            onChange={(e) => setSupplierId(e.target.value)}
            className="input w-full"
          >
            <option value="">Not sent yet</option>
            {suppliers.map((supplier) => (
              <option key={supplier.id} value={supplier.id}>
                {supplier.name}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="label">Status</label>
          <select
            value={status}
            onChange={(e) => setStatus(e.target.value as WarrantyClaimStatus)}
            className="input w-full"
          >
            {STATUS_ORDER.map((option) => (
              <option key={option} value={option}>
                {WARRANTY_CLAIM_STATUS_LABEL[option]}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="label">Date opened</label>
          <input
            type="date"
            value={dateOpened}
            onChange={(e) => setDateOpened(e.target.value)}
            className="input w-full"
          />
        </div>
        <div>
          <label className="label">Expected return date</label>
          <input
            type="date"
            value={expectedReturnDate}
            onChange={(e) => setExpectedReturnDate(e.target.value)}
            className="input w-full"
          />
        </div>
      </div>
    </Modal>
  );
}

/* ------------------------------- claim sheet ------------------------------- */

interface ClaimSheetProps {
  claim: WarrantyClaim;
  canManage: boolean;
  suppliers: Array<{ id: string; name: string }>;
  onClose: () => void;
}

function ClaimSheet({ claim, canManage, suppliers, onClose }: ClaimSheetProps) {
  const { settings, user } = useAuth();
  const { toast } = useToast();

  const [status, setStatus] = useState<WarrantyClaimStatus>(claim.status);
  const [note, setNote] = useState('');
  const [supplierId, setSupplierId] = useState(claim.supplier_id ?? '');
  const [expectedReturnDate, setExpectedReturnDate] = useState(claim.expected_return_date ?? '');
  const [resolutionNotes, setResolutionNotes] = useState(claim.resolution_notes ?? '');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setStatus(claim.status);
    setSupplierId(claim.supplier_id ?? '');
    setExpectedReturnDate(claim.expected_return_date ?? '');
    setResolutionNotes(claim.resolution_notes ?? '');
  }, [claim.id, claim.status, claim.supplier_id, claim.expected_return_date, claim.resolution_notes]);

  async function applyStatus() {
    setBusy(true);
    try {
      if (supplierId !== (claim.supplier_id ?? '')) {
        const supplier = suppliers.find((s) => s.id === supplierId);
        await updateWarrantyClaimDetails(
          claim.id,
          { supplier_id: supplierId, supplier_name: supplier?.name },
          user!.id,
          user!.display_name,
        );
      }
      if (status !== claim.status || note.trim()) {
        await setWarrantyClaimStatus(claim.id, status, user!.id, user!.display_name, note.trim() || undefined);
        toast('success', `${claim.claim_number} → ${WARRANTY_CLAIM_STATUS_LABEL[status]}`);
      } else {
        toast('success', 'Supplier updated');
      }
      setNote('');
    } catch (error) {
      toast('error', error instanceof UchPosError ? error.message : 'Could not update the claim');
    } finally {
      setBusy(false);
    }
  }

  async function saveDetails() {
    setBusy(true);
    try {
      const supplier = suppliers.find((s) => s.id === supplierId);
      await updateWarrantyClaimDetails(
        claim.id,
        {
          supplier_id: supplierId,
          supplier_name: supplier?.name,
          expected_return_date: expectedReturnDate,
          resolution_notes: resolutionNotes,
        },
        user!.id,
        user!.display_name,
      );
      toast('success', 'Claim details saved');
    } catch (error) {
      toast('error', error instanceof UchPosError ? error.message : 'Could not save the claim details');
    } finally {
      setBusy(false);
    }
  }

  const message = buildWarrantyStatusMessage({ settings, claim });

  return (
    <Modal open onClose={onClose} title={`Claim ${claim.claim_number}`} wide>
      <div className="space-y-5">
        <div className="flex flex-wrap items-center gap-2">
          <span className={`badge ${STATUS_BADGE[claim.status]}`}>{WARRANTY_CLAIM_STATUS_LABEL[claim.status]}</span>
          <span className="badge bg-navy-700 text-slate-300">{WARRANTY_CLAIM_TYPE_LABEL[claim.claim_type]}</span>
          {isOverdue(claim) && (
            <span className="badge bg-red-500/15 text-red-300">
              <AlertTriangle className="h-3 w-3" /> Overdue
            </span>
          )}
        </div>

        <dl className="grid gap-x-8 gap-y-2 text-sm sm:grid-cols-2">
          <SheetRow label="Device" value={claim.product_name} />
          <SheetRow label="IMEI / Serial" value={claim.imei_or_serial} mono />
          <SheetRow label="Customer" value={claim.customer_name ?? '—'} />
          <SheetRow label="Phone" value={claim.customer_phone ?? '—'} mono />
          <SheetRow label="Supplier" value={claim.supplier_name ?? '—'} />
          <SheetRow label="Opened" value={`${formatDate(claim.date_opened)} by ${claim.opened_by_name ?? '—'}`} />
          <SheetRow label="Expected back" value={dayLabel(claim.expected_return_date)} />
          <SheetRow
            label="Resolved"
            value={claim.resolved_at ? formatDate(claim.resolved_at) : '—'}
          />
        </dl>

        <div>
          <div className="label">Reported issue</div>
          <p className="rounded-lg border border-navy-700 bg-navy-800/50 p-3 text-xs text-slate-300">
            {claim.issue_description}
          </p>
        </div>

        {canManage && (
          <div className="rounded-lg border border-navy-700 bg-navy-800/40 p-4">
            <div className="mb-3 text-xs font-semibold text-slate-200">Move the claim forward</div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="label">New status</label>
                <select
                  value={status}
                  onChange={(e) => setStatus(e.target.value as WarrantyClaimStatus)}
                  className="input w-full"
                >
                  {STATUS_ORDER.map((option) => (
                    <option key={option} value={option}>
                      {WARRANTY_CLAIM_STATUS_LABEL[option]}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="label">Supplier</label>
                <select
                  value={supplierId}
                  onChange={(e) => setSupplierId(e.target.value)}
                  className="input w-full"
                >
                  <option value="">Not sent to a supplier</option>
                  {suppliers.map((supplier) => (
                    <option key={supplier.id} value={supplier.id}>
                      {supplier.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className="label">Note for this change</label>
                <input
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  className="input w-full"
                  placeholder="e.g. Supplier confirmed a board fault, replacement shipped"
                />
              </div>
            </div>
            <div className="mt-3 flex justify-end">
              <button
                className="btn-primary"
                onClick={() => void applyStatus()}
                disabled={busy || (status === claim.status && !note.trim())}
              >
                <CheckCircle2 className="h-4 w-4" /> Apply status
              </button>
            </div>
          </div>
        )}

        {canManage && (
          <div className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="label">Expected return date</label>
                <input
                  type="date"
                  value={expectedReturnDate}
                  onChange={(e) => setExpectedReturnDate(e.target.value)}
                  className="input w-full"
                />
              </div>
            </div>
            <div>
              <label className="label">Resolution notes</label>
              <textarea
                value={resolutionNotes}
                onChange={(e) => setResolutionNotes(e.target.value)}
                className="input h-20 w-full resize-none"
                placeholder="Findings, part numbers, courier reference…"
              />
            </div>
            <div className="flex justify-end">
              <button className="btn-secondary" onClick={() => void saveDetails()} disabled={busy}>
                Save details
              </button>
            </div>
          </div>
        )}

        <div>
          <div className="label">Status history</div>
          <div>
            {claim.status_history.map((change, index, all) => (
              <div key={`${change.at}-${index}`} className="relative flex gap-3">
                <div className="flex flex-col items-center">
                  <span className={`mt-1 h-2.5 w-2.5 shrink-0 rounded-full ${STATUS_DOT[change.status]}`} />
                  {index < all.length - 1 && <span className="w-px flex-1 bg-navy-700" />}
                </div>
                <div className={`min-w-0 flex-1 ${index < all.length - 1 ? 'pb-4' : ''}`}>
                  <div className="text-xs font-semibold text-slate-200">
                    {WARRANTY_CLAIM_STATUS_LABEL[change.status]}
                  </div>
                  {change.note && <div className="text-[11px] text-slate-400">{change.note}</div>}
                  <div className="text-[10px] text-slate-600">
                    {formatDate(change.at)} • {change.by_name ?? 'System'}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-navy-700 pt-4">
        {claim.customer_phone ? (
          <a
            className="btn-secondary"
            href={whatsappLink(claim.customer_phone, message, settings)}
            target="_blank"
            rel="noreferrer"
          >
            <MessageCircle className="h-4 w-4" /> WhatsApp status update
          </a>
        ) : (
          <span className="text-[11px] text-slate-500">Add a customer phone to send a status update.</span>
        )}
        <button className="btn-secondary" onClick={onClose}>
          Close
        </button>
      </div>

      <pre className="mt-4 whitespace-pre-wrap rounded-lg border border-navy-700 bg-navy-900/60 p-3 text-[11px] leading-relaxed text-slate-400">
        {message}
      </pre>
    </Modal>
  );
}

function SheetRow({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-navy-800 pb-1.5">
      <dt className="shrink-0 text-xs text-slate-500">{label}</dt>
      <dd className={`text-right text-xs text-slate-200 ${mono ? 'font-mono' : ''}`}>{value}</dd>
    </div>
  );
}
