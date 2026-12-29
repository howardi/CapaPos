import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertTriangle,
  Banknote,
  CheckCircle2,
  ChevronRight,
  ClipboardList,
  Columns,
  List,
  MessageCircle,
  Phone,
  Plus,
  Printer,
  Search,
  ShieldCheck,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import type {
  PaymentMethod,
  ReceiptFormat,
  RepairPartUsed,
  RepairStatus,
  RepairTicket,
} from '../lib/types';
import { DEFAULT_PRINT_SETTINGS, REPAIR_STATUS_FLOW } from '../lib/types';
import { formatDate, formatDateTime } from '../lib/utils';
import { formatCurrency } from '../utils/currency';
import { useAuth } from '../context/AuthContext';
import { useSubscription } from '../context/SubscriptionContext';
import { useToast } from '../context/ToastContext';
import {
  assignRepairParts,
  UchPosError,
  collectRepairPayment,
  createRepairTicket,
  db,
  removeRepairPart,
  updateRepairTicketDetails,
  updateRepairTicketStatus,
} from '../db/dexie';
import { round2 } from '../lib/money';
import { buildRepairStatusMessage, phonePlaceholder, whatsappLink } from '../lib/whatsapp';
import { Modal } from '../components/Modal';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { ResponsiveTable, type Column } from '../components/ResponsiveTable';
import { RepairTicketView } from '../components/RepairTicketView';
import { WarrantyClaimsPanel } from '../components/WarrantyClaimsPanel';
import { RECEIPT_WIDTH_PX, ScaledPreview } from '../components/ScaledPreview';

const STATUS_LABEL: Record<RepairStatus, string> = {
  received: 'Received',
  diagnosing: 'Diagnosing',
  waiting_parts: 'Waiting Parts',
  in_repair: 'In Repair',
  ready: 'Ready',
  picked_up: 'Picked Up',
  cancelled: 'Cancelled',
};

const STATUS_BADGE: Record<RepairStatus, string> = {
  received: 'bg-sky-500/15 text-sky-300',
  diagnosing: 'bg-violet-500/15 text-violet-300',
  waiting_parts: 'bg-amber-500/15 text-amber-300',
  in_repair: 'bg-indigo-500/15 text-indigo-300',
  ready: 'bg-emerald-500/15 text-emerald-300',
  picked_up: 'bg-slate-500/15 text-slate-300',
  cancelled: 'bg-red-500/15 text-red-300',
};

const DEVICE_TYPES = ['Phone', 'iPhone', 'Tablet', 'Laptop', 'MacBook', 'Desktop', 'Other'] as const;

const PAYMENT_METHODS: PaymentMethod[] = ['Cash', 'Bank Transfer', 'POS Card'];

const FORMAT_LABELS: Array<{ value: ReceiptFormat; label: string }> = [
  { value: 'thermal_58mm', label: '58mm Thermal' },
  { value: 'thermal_80mm', label: '80mm Thermal' },
  { value: 'invoice_a4', label: 'A4 Invoice' },
];

const BOARD_COLUMNS: RepairStatus[] = [...REPAIR_STATUS_FLOW, 'cancelled'];

function nextStatus(status: RepairStatus): RepairStatus | null {
  const index = REPAIR_STATUS_FLOW.indexOf(status);
  if (index === -1) return null;
  return REPAIR_STATUS_FLOW[index + 1] ?? null;
}

function maskPasscode(value: string | undefined): string {
  if (!value) return '';
  return value.replace(/./g, '•');
}

interface SectionTabsProps {
  section: 'tickets' | 'claims';
  onChange: (section: 'tickets' | 'claims') => void;
}

/**
 * Repairs and warranty/RMA claims share one page but are separate worklists, so each section
 * owns its own render tree instead of being hidden with CSS.
 */
function SectionTabs({ section, onChange }: SectionTabsProps) {
  return (
    <div className="flex rounded-lg bg-navy-800 p-0.5 sm:w-fit">
      <button
        onClick={() => onChange('tickets')}
        className={`flex flex-1 items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs sm:flex-none ${
          section === 'tickets' ? 'bg-navy-600 font-semibold text-emerald-300' : 'text-slate-400'
        }`}
      >
        <Wrench className="h-3.5 w-3.5" /> Repair Tickets
      </button>
      <button
        onClick={() => onChange('claims')}
        className={`flex flex-1 items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs sm:flex-none ${
          section === 'claims' ? 'bg-navy-600 font-semibold text-emerald-300' : 'text-slate-400'
        }`}
      >
        <ShieldCheck className="h-3.5 w-3.5" /> Warranty &amp; RMA
      </button>
    </div>
  );
}

interface RepairPrintModalProps {
  ticket: RepairTicket;
  mode: 'claim' | 'final';
  onClose: () => void;
}

function RepairPrintModal({ ticket, mode, onClose }: RepairPrintModalProps) {
  const { settings } = useAuth();
  const print = { ...DEFAULT_PRINT_SETTINGS, ...(settings.print ?? {}) };
  const [format, setFormat] = useState<ReceiptFormat>(print.format);
  const [printCopies, setPrintCopies] = useState(1);
  const defaultTemplate = (settings.receipt_templates ?? []).find((t) => t.is_default);

  const handlePrint = () => {
    setPrintCopies(print.copies);
    setTimeout(() => {
      window.print();
      setPrintCopies(1);
    }, 200);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-4">
      <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" onClick={onClose} />
      <div className="animate-sheet-up relative flex max-h-[92dvh] w-full max-w-2xl flex-col overflow-hidden rounded-t-2xl border border-navy-600 bg-navy-850 shadow-2xl sm:max-h-[92vh] sm:rounded-xl">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-navy-700 px-5 py-3">
          <h2 className="text-sm font-semibold text-slate-100">
            {mode === 'claim' ? 'Repair Claim Ticket' : 'Repair Receipt'} {ticket.ticket_number}
          </h2>
          <div className="flex items-center gap-2">
            <div className="flex rounded-lg bg-navy-800 p-0.5">
              {FORMAT_LABELS.map((f) => (
                <button
                  key={f.value}
                  onClick={() => setFormat(f.value)}
                  className={`rounded-md px-2.5 py-1 text-xs ${format === f.value ? 'bg-navy-600 font-semibold text-emerald-300' : 'text-slate-400'}`}
                >
                  {f.label}
                </button>
              ))}
            </div>
            <button className="btn-primary !px-3 !py-1.5 text-xs" onClick={handlePrint}>
              <Printer className="h-3.5 w-3.5" /> Print{printCopies > 1 ? ` ×${printCopies}` : ''}
            </button>
            <button onClick={onClose} className="text-slate-500 hover:text-slate-200" aria-label="Close">
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>
        <div className="flex-1 overflow-y-auto bg-navy-800/40 p-5">
          <div id="receipt-print-area" className="mx-auto space-y-4">
            {Array.from({ length: printCopies }).map((_, index) => (
              <ScaledPreview key={index} width={RECEIPT_WIDTH_PX[format]}>
                <RepairTicketView ticket={ticket} mode={mode} format={format} template={defaultTemplate} />
              </ScaledPreview>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

interface PaymentRow {
  method: PaymentMethod;
  amount: number;
}

function PaymentRows({
  rows,
  onChange,
  label,
}: {
  rows: PaymentRow[];
  onChange: (rows: PaymentRow[]) => void;
  label: string;
}) {
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium text-slate-400">{label}</span>
        <button
          type="button"
          className="btn-ghost !px-2 !py-1 text-xs text-emerald-400"
          onClick={() => onChange([...rows, { method: 'Cash', amount: 0 }])}
        >
          <Plus className="h-3 w-3" /> Add payment
        </button>
      </div>
      {rows.map((row, index) => (
        <div key={index} className="flex items-center gap-2">
          <select
            value={row.method}
            onChange={(e) =>
              onChange(rows.map((r, i) => (i === index ? { ...r, method: e.target.value as PaymentMethod } : r)))
            }
            className="input w-36"
          >
            {PAYMENT_METHODS.map((method) => (
              <option key={method} value={method}>
                {method}
              </option>
            ))}
          </select>
          <input
            type="number"
            min={0}
            step="0.01"
            value={row.amount || ''}
            placeholder="0.00"
            onChange={(e) =>
              onChange(rows.map((r, i) => (i === index ? { ...r, amount: Number(e.target.value) } : r)))
            }
            className="input flex-1"
          />
          <button
            type="button"
            className="text-slate-500 hover:text-red-400"
            onClick={() => onChange(rows.filter((_, i) => i !== index))}
            aria-label="Remove payment"
          >
            <Trash2 className="h-4 w-4" />
          </button>
        </div>
      ))}
    </div>
  );
}

export function RepairsPage() {
  const { user, settings } = useAuth();
  const { toast } = useToast();
  const { hardBlocked, limits } = useSubscription();
  const isManager = user!.role !== 'cashier';
  const repairsBlocked = hardBlocked || !limits.enable_repairs;

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | RepairStatus>('all');
  const [view, setView] = useState<'table' | 'board'>('table');
  // The claims tab lives in the URL so the device timeline can point straight at it.
  const [searchParams, setSearchParams] = useSearchParams();
  const section: 'tickets' | 'claims' = searchParams.get('section') === 'claims' ? 'claims' : 'tickets';

  function changeSection(next: 'tickets' | 'claims') {
    setSearchParams(next === 'claims' ? { section: 'claims' } : {}, { replace: true });
  }

  const [creating, setCreating] = useState(false);
  const [viewing, setViewing] = useState<RepairTicket | null>(null);
  const [collecting, setCollecting] = useState<RepairTicket | null>(null);
  const [cancelling, setCancelling] = useState<RepairTicket | null>(null);
  const [removingPart, setRemovingPart] = useState<{ ticket: RepairTicket; index: number } | null>(null);
  const [addingParts, setAddingParts] = useState<RepairTicket | null>(null);
  const [printing, setPrinting] = useState<{ ticket: RepairTicket; mode: 'claim' | 'final' } | null>(null);
  const [editing, setEditing] = useState<RepairTicket | null>(null);
  const [editFields, setEditFields] = useState({
    assigned_technician: '',
    estimated_total: 0,
    labor_cost: 0,
    warranty_days: 30,
    estimated_ready_date: '',
    fault_description: '',
    accessories_left: '',
    pre_existing_conditions: '',
  });

  const tickets = useLiveQuery(() => db.repair_tickets.orderBy('date_received').reverse().toArray(), [], []);
  const products = useLiveQuery(() => db.products.orderBy('name').toArray(), [], []);

  const filtered = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return (tickets ?? []).filter((ticket) => {
      if (statusFilter !== 'all' && ticket.status !== statusFilter) return false;
      if (needle) {
        const haystack = [
          ticket.ticket_number,
          ticket.customer_name,
          ticket.customer_phone,
          ticket.brand,
          ticket.model,
          ticket.imei_or_serial ?? '',
          ticket.fault_description,
        ]
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(needle)) return false;
      }
      return true;
    });
  }, [tickets, search, statusFilter]);

  const kpis = useMemo(() => {
    const open = (tickets ?? []).filter((t) => t.status !== 'cancelled' && t.status !== 'picked_up');
    return {
      inProgress: open.filter((t) => t.status !== 'ready').length,
      ready: open.filter((t) => t.status === 'ready').length,
      deposits: round2((tickets ?? []).filter((t) => t.status !== 'cancelled').reduce((sum, t) => sum + t.deposit_paid, 0)),
      outstanding: round2(open.reduce((sum, t) => sum + t.balance_due, 0)),
    };
  }, [tickets]);

  /* ---------------------------------- create modal state ---------------------------------- */

  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [deviceType, setDeviceType] = useState<RepairTicket['device_type']>('Phone');
  const [brand, setBrand] = useState('');
  const [model, setModel] = useState('');
  const [color, setColor] = useState('');
  const [imei, setImei] = useState('');
  const [passcodeNote, setPasscodeNote] = useState('');
  const [fault, setFault] = useState('');
  const [accessoriesLeft, setAccessoriesLeft] = useState('');
  const [preExisting, setPreExisting] = useState('');
  const [technician, setTechnician] = useState('');
  const [parts, setParts] = useState<RepairPartUsed[]>([]);
  const [partProductId, setPartProductId] = useState('');
  const [laborCost, setLaborCost] = useState(0);
  const [estimatedTotal, setEstimatedTotal] = useState(0);
  const [depositRows, setDepositRows] = useState<PaymentRow[]>([]);
  const [warrantyDays, setWarrantyDays] = useState(settings.repair_default_warranty_days ?? 30);
  const [estimatedReadyDate, setEstimatedReadyDate] = useState('');
  const [saving, setSaving] = useState(false);

  const computedTotal = round2(parts.reduce((sum, p) => sum + p.unit_price * p.quantity, 0) + (laborCost || 0));

  useEffect(() => {
    setEstimatedTotal(computedTotal);
  }, [computedTotal]);

  function resetCreateForm() {
    setCustomerName('');
    setCustomerPhone('');
    setDeviceType('Phone');
    setBrand('');
    setModel('');
    setColor('');
    setImei('');
    setPasscodeNote('');
    setFault('');
    setAccessoriesLeft('');
    setPreExisting('');
    setTechnician('');
    setParts([]);
    setPartProductId('');
    setLaborCost(0);
    setEstimatedTotal(0);
    setDepositRows([]);
    setWarrantyDays(settings.repair_default_warranty_days ?? 30);
    setEstimatedReadyDate('');
  }

  function addPart() {
    const product = (products ?? []).find((p) => p.id === partProductId);
    if (!product) return;
    setParts([
      ...parts,
      {
        product_id: product.id,
        sku: product.sku,
        name: product.name,
        quantity: 1,
        unit_cost: product.cost_price,
        unit_price: product.selling_price,
      },
    ]);
    setPartProductId('');
  }

  function updatePart(index: number, patch: Partial<RepairPartUsed>) {
    setParts(parts.map((p, i) => (i === index ? { ...p, ...patch, quantity: Math.max(1, Math.round(patch.quantity ?? p.quantity)) } : p)));
  }

  async function handleCreate() {
    setSaving(true);
    try {
      const ticket = await createRepairTicket({
        customerName,
        customerPhone,
        deviceType,
        brand,
        model,
        color,
        imeiOrSerial: imei,
        devicePasscodeNote: passcodeNote,
        faultDescription: fault,
        accessoriesLeft,
        preExistingConditions: preExisting,
        assignedTechnician: technician,
        parts,
        laborCost,
        estimatedTotal,
        depositPayments: depositRows.map((r) => ({ method: r.method, amount: r.amount })),
        warrantyDays,
        estimatedReadyDate: estimatedReadyDate || undefined,
        receivedBy: user!.id,
        receivedByName: user!.display_name,
        branchId: settings.branch_id,
      });
      toast('success', `Ticket ${ticket.ticket_number} created`);
      setCreating(false);
      resetCreateForm();
      setPrinting({ ticket, mode: 'claim' });
    } catch (error) {
      toast('error', error instanceof UchPosError ? error.message : 'Failed to create repair ticket');
    } finally {
      setSaving(false);
    }
  }

  /* ---------------------------------- actions ---------------------------------- */

  async function handleAdvance(ticket: RepairTicket) {
    if (ticket.status === 'ready') {
      setCollecting(ticket);
      return;
    }
    const next = nextStatus(ticket.status);
    if (!next) return;
    try {
      const updated = await updateRepairTicketStatus(ticket.id, next, user!.id, user!.display_name);
      toast('success', `${ticket.ticket_number} → ${STATUS_LABEL[next]}`);
      if (next === 'ready') setPrinting({ ticket: updated, mode: 'final' });
      if (viewing?.id === ticket.id) setViewing(updated);
    } catch (error) {
      toast('error', error instanceof UchPosError ? error.message : 'Failed to update status');
    }
  }

  async function handleSetStatus(ticket: RepairTicket, status: RepairStatus) {
    if (status === ticket.status) return;
    if (status === 'picked_up') {
      setCollecting(ticket);
      return;
    }
    if (status === 'cancelled') {
      setCancelling(ticket);
      return;
    }
    try {
      const updated = await updateRepairTicketStatus(ticket.id, status, user!.id, user!.display_name);
      toast('success', `${ticket.ticket_number} → ${STATUS_LABEL[status]}`);
      if (viewing?.id === ticket.id) setViewing(updated);
    } catch (error) {
      toast('error', error instanceof UchPosError ? error.message : 'Failed to update status');
    }
  }

  async function handleCollect() {
    if (!collecting) return;
    setSaving(true);
    try {
      const updated = await collectRepairPayment(
        collecting.id,
        collectRows.map((r) => ({ method: r.method, amount: r.amount })),
        user!.id,
        user!.display_name,
      );
      toast('success', `${collecting.ticket_number} marked as picked up`);
      setCollecting(null);
      setCollectRows([]);
      setPrinting({ ticket: updated, mode: 'final' });
      if (viewing?.id === collecting.id) setViewing(updated);
    } catch (error) {
      toast('error', error instanceof UchPosError ? error.message : 'Failed to collect payment');
    } finally {
      setSaving(false);
    }
  }

  const [collectRows, setCollectRows] = useState<PaymentRow[]>([]);

  async function handleCancel() {
    if (!cancelling) return;
    try {
      const updated = await updateRepairTicketStatus(
        cancelling.id,
        'cancelled',
        user!.id,
        user!.display_name,
        cancelReason,
      );
      toast('success', `${cancelling.ticket_number} cancelled — parts returned to stock`);
      setCancelling(null);
      setCancelReason('');
      if (viewing?.id === cancelling.id) setViewing(updated);
    } catch (error) {
      toast('error', error instanceof UchPosError ? error.message : 'Failed to cancel ticket');
    }
  }

  const [cancelReason, setCancelReason] = useState('');

  function openEdit(ticket: RepairTicket) {
    setEditFields({
      assigned_technician: ticket.assigned_technician ?? '',
      estimated_total: ticket.estimated_total,
      labor_cost: ticket.labor_cost,
      warranty_days: ticket.warranty_days,
      estimated_ready_date: ticket.estimated_ready_date?.slice(0, 10) ?? '',
      fault_description: ticket.fault_description,
      accessories_left: ticket.accessories_left ?? '',
      pre_existing_conditions: ticket.pre_existing_conditions ?? '',
    });
    setEditing(ticket);
  }

  async function handleSaveEdit() {
    if (!editing) return;
    try {
      const updated = await updateRepairTicketDetails(
        editing.id,
        {
          assigned_technician: editFields.assigned_technician,
          estimated_total: editFields.estimated_total,
          labor_cost: editFields.labor_cost,
          warranty_days: editFields.warranty_days,
          estimated_ready_date: editFields.estimated_ready_date || undefined,
          fault_description: editFields.fault_description,
          accessories_left: editFields.accessories_left,
          pre_existing_conditions: editFields.pre_existing_conditions,
        },
        user!.id,
        user!.display_name,
      );
      toast('success', 'Ticket details updated');
      setEditing(null);
      if (viewing?.id === updated.id) setViewing(updated);
    } catch (error) {
      toast('error', error instanceof UchPosError ? error.message : 'Failed to update ticket');
    }
  }

  async function handleRemovePart() {
    if (!removingPart) return;
    try {
      const updated = await removeRepairPart(removingPart.ticket.id, removingPart.index, user!.id, user!.display_name);
      toast('success', 'Part removed and returned to stock');
      setRemovingPart(null);
      if (viewing?.id === updated.id) setViewing(updated);
    } catch (error) {
      toast('error', error instanceof UchPosError ? error.message : 'Failed to remove part');
    }
  }

  /* ---------------------------------- parts add modal state ---------------------------------- */

  const [newParts, setNewParts] = useState<RepairPartUsed[]>([]);
  const [newPartProductId, setNewPartProductId] = useState('');

  function openAddParts(ticket: RepairTicket) {
    setNewParts([]);
    setNewPartProductId('');
    setAddingParts(ticket);
  }

  async function handleAddParts() {
    if (!addingParts) return;
    if (newParts.length === 0) {
      toast('info', 'Add at least one part');
      return;
    }
    try {
      const updated = await assignRepairParts(addingParts.id, newParts, user!.id, user!.display_name);
      toast('success', 'Parts assigned — deducted from stock');
      setAddingParts(null);
      setNewParts([]);
      if (viewing?.id === updated.id) setViewing(updated);
    } catch (error) {
      toast('error', error instanceof UchPosError ? error.message : 'Failed to assign parts');
    }
  }

  function addNewPart() {
    const product = (products ?? []).find((p) => p.id === newPartProductId);
    if (!product) return;
    setNewParts([
      ...newParts,
      {
        product_id: product.id,
        sku: product.sku,
        name: product.name,
        quantity: 1,
        unit_cost: product.cost_price,
        unit_price: product.selling_price,
      },
    ]);
    setNewPartProductId('');
  }

  function statusAlertHref(ticket: RepairTicket): string {
    return whatsappLink(ticket.customer_phone, buildRepairStatusMessage({ settings, ticket }), settings);
  }

  function productStock(productId?: string): number {
    return (products ?? []).find((p) => p.id === productId)?.quantity_on_hand ?? 0;
  }

  /* ---------------------------------- table columns ---------------------------------- */

  const columns: Column<RepairTicket>[] = [
    {
      key: 'ticket',
      header: 'Ticket',
      nowrap: true,
      render: (ticket) => (
        <div>
          <div className="flex items-center gap-1.5 font-mono text-xs font-semibold text-emerald-300">
            {ticket.ticket_number}
            {ticket.status === 'ready' && <CheckCircle2 className="h-3.5 w-3.5" />}
          </div>
          <div className="text-[11px] text-slate-500">{formatDateTime(ticket.date_received)}</div>
        </div>
      ),
    },
    {
      key: 'customer',
      header: 'Customer',
      render: (ticket) => (
        <div>
          <div className="font-medium text-slate-200">{ticket.customer_name}</div>
          <div className="flex items-center gap-1.5 text-[11px] text-slate-500">
            <a href={`tel:${ticket.customer_phone}`} className="hover:text-slate-300">
              {ticket.customer_phone}
            </a>
            <a
              href={statusAlertHref(ticket)}
              target="_blank"
              rel="noreferrer"
              className="text-emerald-400 hover:text-emerald-300"
              title="Send WhatsApp status alert"
            >
              <MessageCircle className="h-3.5 w-3.5" />
            </a>
          </div>
        </div>
      ),
    },
    {
      key: 'device',
      header: 'Device',
      render: (ticket) => (
        <div className="max-w-[220px]">
          <div className="text-xs font-medium text-slate-300">
            {ticket.brand} {ticket.model}
          </div>
          <div className="text-[11px] text-slate-500">
            {[ticket.device_type, ticket.color, ticket.imei_or_serial ? `IMEI/SN: ${ticket.imei_or_serial}` : '']
              .filter(Boolean)
              .join(' • ')}
          </div>
        </div>
      ),
    },
    {
      key: 'passcode',
      header: 'Passcode',
      nowrap: true,
      render: (ticket) =>
        ticket.device_passcode_note ? (
          <span className="font-mono text-xs text-slate-400" title="Visible in ticket details">
            {maskPasscode(ticket.device_passcode_note)}
          </span>
        ) : (
          <span className="text-slate-600">—</span>
        ),
    },
    {
      key: 'status',
      header: 'Status',
      nowrap: true,
      render: (ticket) => <span className={`badge ${STATUS_BADGE[ticket.status]}`}>{STATUS_LABEL[ticket.status]}</span>,
    },
    {
      key: 'balance',
      header: 'Balance Due',
      align: 'right',
      nowrap: true,
      render: (ticket) =>
        ticket.status === 'cancelled' ? (
          <span className="text-slate-600">—</span>
        ) : ticket.balance_due > 0 ? (
          <span className="text-xs font-semibold text-amber-300">{formatCurrency(ticket.balance_due, settings)}</span>
        ) : (
          <span className="text-xs text-emerald-300">Paid</span>
        ),
    },
    {
      key: 'actions',
      header: '',
      align: 'right',
      nowrap: true,
      render: (ticket) => (
        <div className="flex items-center justify-end gap-1">
          <button
            className="btn-ghost !px-2 !py-1 text-xs"
            onClick={() => setViewing(ticket)}
            title="Details"
          >
            <ClipboardList className="h-3.5 w-3.5" /> Details
          </button>
          {isManager && ticket.status !== 'cancelled' && ticket.status !== 'picked_up' && (
            <button
              className="btn-ghost !px-2 !py-1 text-xs text-emerald-400"
              onClick={() => void handleAdvance(ticket)}
              title={ticket.status === 'ready' ? 'Collect payment & mark picked up' : 'Advance status'}
            >
              {ticket.status === 'ready' ? (
                <>
                  <Banknote className="h-3.5 w-3.5" /> Collect
                </>
              ) : (
                <>
                  <ChevronRight className="h-3.5 w-3.5" />
                  {STATUS_LABEL[nextStatus(ticket.status) ?? 'ready']}
                </>
              )}
            </button>
          )}
        </div>
      ),
    },
  ];

  if (section === 'claims') {
    return (
      <div className="space-y-5">
        <SectionTabs section={section} onChange={changeSection} />
        <WarrantyClaimsPanel
          canManage={isManager}
          blockedReason={
            repairsBlocked
              ? hardBlocked
                ? 'Renew your subscription to log new warranty claims.'
                : 'Warranty & RMA tracking ships with the Repairs module — upgrade to enable it.'
              : undefined
          }
        />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <SectionTabs section={section} onChange={changeSection} />

      {/* KPIs */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <div className="card p-4">
          <div className="flex items-center gap-2 text-[11px] uppercase tracking-wide text-slate-500">
            <Wrench className="h-3.5 w-3.5" /> In progress
          </div>
          <div className="mt-1 text-2xl font-bold text-slate-100">{kpis.inProgress}</div>
        </div>
        <div className="card p-4">
          <div className="flex items-center gap-2 text-[11px] uppercase tracking-wide text-slate-500">
            <CheckCircle2 className="h-3.5 w-3.5" /> Ready for pickup
          </div>
          <div className="mt-1 text-2xl font-bold text-emerald-300">{kpis.ready}</div>
        </div>
        <div className="card p-4">
          <div className="text-[11px] uppercase tracking-wide text-slate-500">Deposits held</div>
          <div className="mt-1 text-2xl font-bold text-sky-300">{formatCurrency(kpis.deposits, settings)}</div>
        </div>
        <div className="card p-4">
          <div className="text-[11px] uppercase tracking-wide text-slate-500">Outstanding balance</div>
          <div className="mt-1 text-2xl font-bold text-amber-300">{formatCurrency(kpis.outstanding, settings)}</div>
        </div>
      </div>

      {/* Toolbar */}
      <div className="card flex flex-wrap items-center gap-3 p-4">
        <div className="relative min-w-0 flex-1">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search ticket, customer, phone, device, IMEI…"
            className="input w-full !pl-9"
          />
        </div>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as 'all' | RepairStatus)}
          className="input w-40"
        >
          <option value="all">All statuses</option>
          {([...REPAIR_STATUS_FLOW, 'cancelled'] as RepairStatus[]).map((status) => (
            <option key={status} value={status}>
              {STATUS_LABEL[status]}
            </option>
          ))}
        </select>
        <div className="flex rounded-lg bg-navy-800 p-0.5">
          <button
            onClick={() => setView('table')}
            className={`flex items-center gap-1 rounded-md px-2.5 py-1.5 text-xs ${view === 'table' ? 'bg-navy-600 font-semibold text-emerald-300' : 'text-slate-400'}`}
          >
            <List className="h-3.5 w-3.5" /> List
          </button>
          <button
            onClick={() => setView('board')}
            className={`flex items-center gap-1 rounded-md px-2.5 py-1.5 text-xs ${view === 'board' ? 'bg-navy-600 font-semibold text-emerald-300' : 'text-slate-400'}`}
          >
            <Columns className="h-3.5 w-3.5" /> Board
          </button>
        </div>
        {isManager && (
          <button
            className="btn-primary"
            onClick={() => {
              if (repairsBlocked) {
                toast(
                  'warning',
                  hardBlocked
                    ? 'Renew your subscription to create new repair tickets.'
                    : 'Repairs are not included in your current plan. Upgrade to enable them.',
                );
                return;
              }
              setCreating(true);
            }}
          >
            <Plus className="h-4 w-4" /> New Repair Ticket
          </button>
        )}
      </div>

      {repairsBlocked && (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-amber-500/30 bg-amber-950/50 px-4 py-3 text-xs text-amber-300">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span className="flex-1">
            {hardBlocked
              ? 'Creating new repair tickets is paused while your subscription is past its grace period. Existing tickets, history and printing remain available.'
              : 'Repairs are not included in your current plan. Existing tickets stay available — upgrade to keep creating new ones.'}
          </span>
          <Link to="/subscription" className="font-semibold underline">
            Manage subscription
          </Link>
        </div>
      )}

      {/* Board view */}
      {view === 'board' ? (
        <div className="overflow-x-auto pb-2">
          <div className="flex min-w-max gap-3">
            {BOARD_COLUMNS.map((status) => {
              const columnTickets = filtered.filter((t) => t.status === status);
              return (
                <div key={status} className="flex w-64 shrink-0 flex-col rounded-xl border border-navy-700 bg-navy-900/60">
                  <div className="flex items-center justify-between border-b border-navy-700 px-3 py-2">
                    <span className="text-xs font-semibold text-slate-300">{STATUS_LABEL[status]}</span>
                    <span className="rounded-full bg-navy-700 px-2 py-0.5 text-[10px] font-bold text-slate-400">
                      {columnTickets.length}
                    </span>
                  </div>
                  <div className="flex-1 space-y-2 p-2">
                    {columnTickets.map((ticket) => (
                      <div key={ticket.id} className="card !bg-navy-850 p-3">
                        <div className="flex items-center justify-between gap-2">
                          <button
                            className="truncate font-mono text-xs font-semibold text-emerald-300 hover:underline"
                            onClick={() => setViewing(ticket)}
                          >
                            {ticket.ticket_number}
                          </button>
                          <a
                            href={statusAlertHref(ticket)}
                            target="_blank"
                            rel="noreferrer"
                            className="shrink-0 text-emerald-400 hover:text-emerald-300"
                            title="Send WhatsApp status alert"
                          >
                            <MessageCircle className="h-3.5 w-3.5" />
                          </a>
                        </div>
                        <div className="mt-1 text-xs text-slate-300">
                          {ticket.brand} {ticket.model}
                        </div>
                        <div className="text-[11px] text-slate-500">{ticket.customer_name}</div>
                        {ticket.status !== 'cancelled' && (
                          <div className="mt-1.5 text-[11px] font-semibold text-amber-300">
                            Balance: {formatCurrency(ticket.balance_due, settings)}
                          </div>
                        )}
                        {isManager && ticket.status !== 'cancelled' && ticket.status !== 'picked_up' && (
                          <button
                            className="btn-ghost mt-2 w-full !py-1 text-xs text-emerald-400"
                            onClick={() => void handleAdvance(ticket)}
                          >
                            {ticket.status === 'ready' ? (
                              <>
                                <Banknote className="h-3 w-3" /> Collect payment
                              </>
                            ) : (
                              <>
                                <ChevronRight className="h-3 w-3" /> Move to{' '}
                                {STATUS_LABEL[nextStatus(ticket.status) ?? 'ready']}
                              </>
                            )}
                          </button>
                        )}
                      </div>
                    ))}
                    {columnTickets.length === 0 && (
                      <p className="px-2 py-6 text-center text-[11px] text-slate-600">No tickets</p>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="card">
          <ResponsiveTable
            data={filtered}
            columns={columns}
            rowKey={(ticket) => ticket.id}
            minWidth="900px"
            emptyState={
              <p className="px-3 py-8 text-center text-xs text-slate-500">
                No repair tickets yet{isManager ? ' — create the first one with "New Repair Ticket"' : ''}.
              </p>
            }
            mobileCard={(ticket) => (
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-sm font-semibold text-emerald-300">{ticket.ticket_number}</span>
                  <span className={`badge shrink-0 ${STATUS_BADGE[ticket.status]}`}>{STATUS_LABEL[ticket.status]}</span>
                </div>
                <div className="text-xs text-slate-300">
                  {ticket.brand} {ticket.model} • {ticket.customer_name}
                </div>
                <div className="text-[11px] text-slate-500">
                  {ticket.customer_phone} • {formatDate(ticket.date_received)}
                </div>
                {ticket.status !== 'cancelled' && (
                  <div className="text-xs font-semibold text-amber-300">
                    Balance: {formatCurrency(ticket.balance_due, settings)}
                  </div>
                )}
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button className="btn-ghost !px-2 !py-1 text-xs" onClick={() => setViewing(ticket)}>
                    Details
                  </button>
                  {isManager && ticket.status !== 'cancelled' && ticket.status !== 'picked_up' && (
                    <button
                      className="btn-ghost !px-2 !py-1 text-xs text-emerald-400"
                      onClick={() => void handleAdvance(ticket)}
                    >
                      {ticket.status === 'ready' ? 'Collect payment' : `→ ${STATUS_LABEL[nextStatus(ticket.status) ?? 'ready']}`}
                    </button>
                  )}
                </div>
              </div>
            )}
          />
        </div>
      )}

      {/* Create modal */}
      <Modal
        open={creating}
        onClose={() => setCreating(false)}
        title="New Repair Ticket"
        wide
        footer={
          <div className="flex items-center justify-between gap-3">
            <span className="text-xs text-slate-400">
              Estimated total:{' '}
              <span className="font-semibold text-slate-200">{formatCurrency(estimatedTotal, settings)}</span>
            </span>
            <div className="flex gap-2">
              <button className="btn-secondary" onClick={() => setCreating(false)}>
                Cancel
              </button>
              <button className="btn-primary" onClick={() => void handleCreate()} disabled={saving}>
                <Plus className="h-4 w-4" /> {saving ? 'Saving…' : 'Create & Print Claim Ticket'}
              </button>
            </div>
          </div>
        }
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="label">Customer name *</label>
            <input value={customerName} onChange={(e) => setCustomerName(e.target.value)} className="input w-full" placeholder="John Doe" />
          </div>
          <div>
            <label className="label">Customer phone *</label>
            <input value={customerPhone} onChange={(e) => setCustomerPhone(e.target.value)} className="input w-full" placeholder={phonePlaceholder(settings)} />
          </div>
          <div>
            <label className="label">Device type</label>
            <select value={deviceType} onChange={(e) => setDeviceType(e.target.value as RepairTicket['device_type'])} className="input w-full">
              {DEVICE_TYPES.map((type) => (
                <option key={type} value={type}>
                  {type}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="label">Assigned technician</label>
            <input value={technician} onChange={(e) => setTechnician(e.target.value)} className="input w-full" placeholder="Optional" />
          </div>
          <div>
            <label className="label">Brand *</label>
            <input value={brand} onChange={(e) => setBrand(e.target.value)} className="input w-full" placeholder="Samsung" />
          </div>
          <div>
            <label className="label">Model *</label>
            <input value={model} onChange={(e) => setModel(e.target.value)} className="input w-full" placeholder="Galaxy A54" />
          </div>
          <div>
            <label className="label">Colour</label>
            <input value={color} onChange={(e) => setColor(e.target.value)} className="input w-full" placeholder="Black" />
          </div>
          <div>
            <label className="label">IMEI / Serial</label>
            <input value={imei} onChange={(e) => setImei(e.target.value)} className="input w-full" placeholder="Optional" />
          </div>
          <div>
            <label className="label">Device passcode / pattern note</label>
            <input value={passcodeNote} onChange={(e) => setPasscodeNote(e.target.value)} className="input w-full" placeholder="Stored securely, visible in details only" />
          </div>
          <div>
            <label className="label">Estimated ready date</label>
            <input type="date" value={estimatedReadyDate} onChange={(e) => setEstimatedReadyDate(e.target.value)} className="input w-full" />
          </div>
          <div className="sm:col-span-2">
            <label className="label">Fault description *</label>
            <textarea value={fault} onChange={(e) => setFault(e.target.value)} className="input w-full" rows={2} placeholder="Screen cracked, battery drains fast…" />
          </div>
          <div>
            <label className="label">Accessories left with device</label>
            <input value={accessoriesLeft} onChange={(e) => setAccessoriesLeft(e.target.value)} className="input w-full" placeholder="Charger, case…" />
          </div>
          <div>
            <label className="label">Pre-existing conditions</label>
            <input value={preExisting} onChange={(e) => setPreExisting(e.target.value)} className="input w-full" placeholder="Scratches, dents…" />
          </div>
        </div>

        <div className="mt-5 border-t border-navy-700 pt-4">
          <div className="mb-2 text-xs font-semibold text-slate-300">Spare parts (deducted from inventory)</div>
          <div className="flex gap-2">
            <select value={partProductId} onChange={(e) => setPartProductId(e.target.value)} className="input flex-1">
              <option value="">Select a part from inventory…</option>
              {(products ?? []).map((product) => (
                <option key={product.id} value={product.id}>
                  {product.name} ({product.sku}) — stock {product.quantity_on_hand}
                </option>
              ))}
            </select>
            <button type="button" className="btn-secondary" onClick={addPart} disabled={!partProductId}>
              <Plus className="h-3.5 w-3.5" /> Add
            </button>
          </div>
          {parts.length > 0 && (
            <div className="mt-2 space-y-2">
              {parts.map((part, index) => (
                <div key={index} className="flex items-center gap-2 rounded-lg border border-navy-700 bg-navy-900/60 p-2">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-medium text-slate-200">{part.name}</div>
                    <div className="text-[10px] text-slate-500">{part.sku} • stock {productStock(part.product_id)}</div>
                  </div>
                  <input
                    type="number"
                    min={1}
                    value={part.quantity}
                    onChange={(e) => updatePart(index, { quantity: Number(e.target.value) })}
                    className="input w-16 text-center"
                    title="Quantity"
                  />
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    value={part.unit_price || ''}
                    onChange={(e) => updatePart(index, { unit_price: Number(e.target.value) })}
                    className="input w-24 text-right"
                    title="Unit price charged"
                  />
                  <button
                    type="button"
                    className="text-slate-500 hover:text-red-400"
                    onClick={() => setParts(parts.filter((_, i) => i !== index))}
                    aria-label="Remove part"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              ))}
            </div>
          )}
          <div className="mt-3 grid gap-4 sm:grid-cols-2">
            <div>
              <label className="label">Labour cost</label>
              <input type="number" min={0} step="0.01" value={laborCost || ''} onChange={(e) => setLaborCost(Number(e.target.value))} className="input w-full" placeholder="0.00" />
            </div>
            <div>
              <label className="label">Estimated total</label>
              <input type="number" min={0} step="0.01" value={estimatedTotal || ''} onChange={(e) => setEstimatedTotal(Number(e.target.value))} className="input w-full" />
            </div>
          </div>
        </div>

        <div className="mt-4 border-t border-navy-700 pt-4">
          <PaymentRows rows={depositRows} onChange={setDepositRows} label="Deposit payments (split across methods)" />
          <div className="mt-3 grid gap-4 sm:grid-cols-2">
            <div>
              <label className="label">Repair warranty (days)</label>
              <input type="number" min={0} value={warrantyDays} onChange={(e) => setWarrantyDays(Math.max(0, Number(e.target.value)))} className="input w-full" />
            </div>
          </div>
        </div>
      </Modal>

      {/* Details modal */}
      <Modal
        open={viewing !== null}
        onClose={() => setViewing(null)}
        title={viewing ? `Ticket ${viewing.ticket_number}` : ''}
        wide
      >
        {viewing && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <span className={`badge ${STATUS_BADGE[viewing.status]}`}>{STATUS_LABEL[viewing.status]}</span>
              {viewing.estimated_ready_date && viewing.status !== 'picked_up' && viewing.status !== 'cancelled' && (
                <span className="text-xs text-slate-400">Est. ready {formatDate(viewing.estimated_ready_date)}</span>
              )}
              {viewing.date_picked_up && (
                <span className="text-xs text-slate-400">Picked up {formatDateTime(viewing.date_picked_up)}</span>
              )}
              <div className="flex-1" />
              <a
                className="btn-secondary !px-3 !py-1.5 text-xs"
                href={statusAlertHref(viewing)}
                target="_blank"
                rel="noreferrer"
              >
                <MessageCircle className="h-3.5 w-3.5" /> WhatsApp alert
              </a>
              <a className="btn-ghost !px-3 !py-1.5 text-xs" href={`tel:${viewing.customer_phone}`}>
                <Phone className="h-3.5 w-3.5" /> Call
              </a>
              <button className="btn-ghost !px-3 !py-1.5 text-xs" onClick={() => setPrinting({ ticket: viewing, mode: 'claim' })}>
                <Printer className="h-3.5 w-3.5" /> Claim ticket
              </button>
              {viewing.status === 'picked_up' && (
                <button className="btn-ghost !px-3 !py-1.5 text-xs" onClick={() => setPrinting({ ticket: viewing, mode: 'final' })}>
                  <Printer className="h-3.5 w-3.5" /> Final receipt
                </button>
              )}
              {isManager && viewing.status !== 'cancelled' && viewing.status !== 'picked_up' && (
                <button className="btn-ghost !px-3 !py-1.5 text-xs text-sky-400" onClick={() => openEdit(viewing)}>
                  Edit details
                </button>
              )}
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="rounded-lg border border-navy-700 p-3">
                <div className="text-[11px] uppercase tracking-wide text-slate-500">Customer</div>
                <div className="mt-1 text-sm font-medium text-slate-200">{viewing.customer_name}</div>
                <div className="text-xs text-slate-400">{viewing.customer_phone}</div>
              </div>
              <div className="rounded-lg border border-navy-700 p-3">
                <div className="text-[11px] uppercase tracking-wide text-slate-500">Device</div>
                <div className="mt-1 text-sm font-medium text-slate-200">
                  {viewing.device_type} — {viewing.brand} {viewing.model}
                  {viewing.color ? ` (${viewing.color})` : ''}
                </div>
                <div className="text-xs text-slate-400">
                  {viewing.imei_or_serial ? `IMEI/SN: ${viewing.imei_or_serial}` : ''}
                </div>
              </div>
            </div>

            {viewing.device_passcode_note && (
              <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3">
                <div className="text-[11px] uppercase tracking-wide text-amber-400">Device passcode / pattern</div>
                <div className="mt-1 font-mono text-sm text-amber-200">{viewing.device_passcode_note}</div>
              </div>
            )}

            <div>
              <div className="text-[11px] uppercase tracking-wide text-slate-500">Fault reported</div>
              <p className="mt-1 whitespace-pre-line text-sm text-slate-200">{viewing.fault_description}</p>
              {viewing.accessories_left && (
                <p className="mt-1 text-xs text-slate-400">Accessories: {viewing.accessories_left}</p>
              )}
              {viewing.pre_existing_conditions && (
                <p className="mt-1 text-xs text-slate-400">Pre-existing: {viewing.pre_existing_conditions}</p>
              )}
              {viewing.assigned_technician && (
                <p className="mt-1 text-xs text-slate-400">Technician: {viewing.assigned_technician}</p>
              )}
            </div>

            <div>
              <div className="flex items-center justify-between">
                <div className="text-[11px] uppercase tracking-wide text-slate-500">Parts & labour</div>
                {isManager && viewing.status !== 'cancelled' && viewing.status !== 'picked_up' && (
                  <button className="btn-ghost !px-2 !py-1 text-xs text-emerald-400" onClick={() => openAddParts(viewing)}>
                    <Plus className="h-3 w-3" /> Add parts
                  </button>
                )}
              </div>
              <div className="mt-1 space-y-1">
                {viewing.parts_used.map((part, index) => (
                  <div key={index} className="flex items-center justify-between gap-2 text-xs">
                    <span className="text-slate-300">
                      {part.quantity}x {part.name}{' '}
                      {isManager && (
                        <span className="text-slate-500">(cost {formatCurrency(part.unit_cost, settings)})</span>
                      )}
                    </span>
                    <span className="flex items-center gap-2">
                      <span className="text-slate-200">{formatCurrency(part.unit_price * part.quantity, settings)}</span>
                      {isManager && viewing.status !== 'cancelled' && viewing.status !== 'picked_up' && (
                        <button
                          className="text-slate-500 hover:text-red-400"
                          onClick={() => setRemovingPart({ ticket: viewing, index })}
                          title="Remove part (returns it to stock)"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </span>
                  </div>
                ))}
                {viewing.parts_used.length === 0 && <p className="text-xs text-slate-600">No parts recorded</p>}
                {viewing.labor_cost > 0 && (
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-slate-300">Labour</span>
                    <span className="text-slate-200">{formatCurrency(viewing.labor_cost, settings)}</span>
                  </div>
                )}
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-3">
              <div className="rounded-lg border border-navy-700 p-3 text-center">
                <div className="text-[11px] uppercase tracking-wide text-slate-500">Estimated total</div>
                <div className="mt-1 text-lg font-bold text-slate-100">{formatCurrency(viewing.estimated_total, settings)}</div>
              </div>
              <div className="rounded-lg border border-navy-700 p-3 text-center">
                <div className="text-[11px] uppercase tracking-wide text-slate-500">Deposit paid</div>
                <div className="mt-1 text-lg font-bold text-sky-300">{formatCurrency(viewing.deposit_paid, settings)}</div>
              </div>
              <div className="rounded-lg border border-navy-700 p-3 text-center">
                <div className="text-[11px] uppercase tracking-wide text-slate-500">Balance due</div>
                <div className="mt-1 text-lg font-bold text-amber-300">{formatCurrency(viewing.balance_due, settings)}</div>
              </div>
            </div>

            {viewing.payments.length > 0 && (
              <div>
                <div className="text-[11px] uppercase tracking-wide text-slate-500">Payments</div>
                <div className="mt-1 space-y-1">
                  {viewing.payments.map((payment) => (
                    <div key={payment.id} className="flex items-center justify-between text-xs">
                      <span className="text-slate-400">
                        {payment.kind === 'deposit' ? 'Deposit' : 'Final'} ({payment.method}) —{' '}
                        {formatDateTime(payment.created_at)}
                      </span>
                      <span className="text-slate-200">{formatCurrency(payment.amount, settings)}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {isManager && viewing.status !== 'cancelled' && viewing.status !== 'picked_up' && (
              <div className="flex flex-wrap items-center gap-2 border-t border-navy-700 pt-3">
                <select
                  value={viewing.status}
                  onChange={(e) => void handleSetStatus(viewing, e.target.value as RepairStatus)}
                  className="input w-44"
                >
                  {REPAIR_STATUS_FLOW.filter((s) => s !== 'picked_up').map((status) => (
                    <option key={status} value={status}>
                      {STATUS_LABEL[status]}
                    </option>
                  ))}
                </select>
                {viewing.status === 'ready' ? (
                  <button className="btn-primary" onClick={() => setCollecting(viewing)}>
                    <Banknote className="h-4 w-4" /> Collect Payment & Mark Picked Up
                  </button>
                ) : (
                  <button className="btn-primary" onClick={() => void handleAdvance(viewing)}>
                    <ChevronRight className="h-4 w-4" /> Move to {STATUS_LABEL[nextStatus(viewing.status) ?? 'ready']}
                  </button>
                )}
                <div className="flex-1" />
                <button className="btn-danger" onClick={() => setCancelling(viewing)}>
                  <Trash2 className="h-4 w-4" /> Cancel ticket
                </button>
              </div>
            )}
            {viewing.status === 'cancelled' && (
              <div className="rounded-lg border border-red-500/30 bg-red-950/30 p-3 text-xs text-red-300">
                {viewing.cancel_reason ? `Cancelled: ${viewing.cancel_reason}` : 'This ticket was cancelled — all parts were returned to stock.'}
              </div>
            )}
          </div>
        )}
      </Modal>

      {/* Edit details modal */}
      <Modal
        open={editing !== null}
        onClose={() => setEditing(null)}
        title={editing ? `Edit ticket ${editing.ticket_number}` : ''}
        footer={
          <div className="flex justify-end gap-2">
            <button className="btn-secondary" onClick={() => setEditing(null)}>
              Cancel
            </button>
            <button className="btn-primary" onClick={() => void handleSaveEdit()}>
              Save changes
            </button>
          </div>
        }
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="label">Assigned technician</label>
            <input
              value={editFields.assigned_technician}
              onChange={(e) => setEditFields({ ...editFields, assigned_technician: e.target.value })}
              className="input w-full"
            />
          </div>
          <div>
            <label className="label">Estimated ready date</label>
            <input
              type="date"
              value={editFields.estimated_ready_date}
              onChange={(e) => setEditFields({ ...editFields, estimated_ready_date: e.target.value })}
              className="input w-full"
            />
          </div>
          <div>
            <label className="label">Labour cost</label>
            <input
              type="number"
              min={0}
              step="0.01"
              value={editFields.labor_cost || ''}
              onChange={(e) => setEditFields({ ...editFields, labor_cost: Number(e.target.value) })}
              className="input w-full"
            />
          </div>
          <div>
            <label className="label">Estimated total</label>
            <input
              type="number"
              min={0}
              step="0.01"
              value={editFields.estimated_total || ''}
              onChange={(e) => setEditFields({ ...editFields, estimated_total: Number(e.target.value) })}
              className="input w-full"
            />
          </div>
          <div>
            <label className="label">Repair warranty (days)</label>
            <input
              type="number"
              min={0}
              value={editFields.warranty_days}
              onChange={(e) => setEditFields({ ...editFields, warranty_days: Math.max(0, Number(e.target.value)) })}
              className="input w-full"
            />
          </div>
          <div className="sm:col-span-2">
            <label className="label">Fault description</label>
            <textarea
              value={editFields.fault_description}
              onChange={(e) => setEditFields({ ...editFields, fault_description: e.target.value })}
              className="input w-full"
              rows={2}
            />
          </div>
          <div>
            <label className="label">Accessories left</label>
            <input
              value={editFields.accessories_left}
              onChange={(e) => setEditFields({ ...editFields, accessories_left: e.target.value })}
              className="input w-full"
            />
          </div>
          <div>
            <label className="label">Pre-existing conditions</label>
            <input
              value={editFields.pre_existing_conditions}
              onChange={(e) => setEditFields({ ...editFields, pre_existing_conditions: e.target.value })}
              className="input w-full"
            />
          </div>
        </div>
      </Modal>

      {/* Add parts modal */}
      <Modal
        open={addingParts !== null}
        onClose={() => setAddingParts(null)}
        title={addingParts ? `Add parts — ${addingParts.ticket_number}` : ''}
        footer={
          <div className="flex justify-end gap-2">
            <button className="btn-secondary" onClick={() => setAddingParts(null)}>
              Cancel
            </button>
            <button className="btn-primary" onClick={() => void handleAddParts()}>
              <Plus className="h-4 w-4" /> Assign parts (deduct stock)
            </button>
          </div>
        }
      >
        <div className="space-y-3">
          <div className="flex gap-2">
            <select value={newPartProductId} onChange={(e) => setNewPartProductId(e.target.value)} className="input flex-1">
              <option value="">Select a part from inventory…</option>
              {(products ?? []).map((product) => (
                <option key={product.id} value={product.id}>
                  {product.name} ({product.sku}) — stock {product.quantity_on_hand}
                </option>
              ))}
            </select>
            <button type="button" className="btn-secondary" onClick={addNewPart} disabled={!newPartProductId}>
              <Plus className="h-3.5 w-3.5" /> Add
            </button>
          </div>
          {newParts.map((part, index) => (
            <div key={index} className="flex items-center gap-2 rounded-lg border border-navy-700 bg-navy-900/60 p-2">
              <div className="min-w-0 flex-1">
                <div className="truncate text-xs font-medium text-slate-200">{part.name}</div>
                <div className="text-[10px] text-slate-500">{part.sku}</div>
              </div>
              <input
                type="number"
                min={1}
                value={part.quantity}
                onChange={(e) =>
                  setNewParts(newParts.map((p, i) => (i === index ? { ...p, quantity: Math.max(1, Math.round(Number(e.target.value))) } : p)))
                }
                className="input w-16 text-center"
              />
              <input
                type="number"
                min={0}
                step="0.01"
                value={part.unit_price || ''}
                onChange={(e) =>
                  setNewParts(newParts.map((p, i) => (i === index ? { ...p, unit_price: Number(e.target.value) } : p)))
                }
                className="input w-24 text-right"
                title="Unit price charged"
              />
              <button
                type="button"
                className="text-slate-500 hover:text-red-400"
                onClick={() => setNewParts(newParts.filter((_, i) => i !== index))}
                aria-label="Remove part"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
          ))}
        </div>
      </Modal>

      {/* Collect payment modal */}
      <Modal
        open={collecting !== null}
        onClose={() => setCollecting(null)}
        title={collecting ? `Collect payment — ${collecting.ticket_number}` : ''}
        footer={
          <div className="flex items-center justify-between gap-3">
            <span className="text-xs text-slate-400">
              {collecting && (
                <>
                  Balance due:{' '}
                  <span className="font-semibold text-amber-300">{formatCurrency(collecting.balance_due, settings)}</span>
                </>
              )}
            </span>
            <div className="flex gap-2">
              <button className="btn-secondary" onClick={() => setCollecting(null)}>
                Cancel
              </button>
              <button className="btn-primary" onClick={() => void handleCollect()} disabled={saving}>
                <Banknote className="h-4 w-4" /> {saving ? 'Saving…' : 'Mark Picked Up & Print Receipt'}
              </button>
            </div>
          </div>
        }
      >
        {collecting && (
          <div className="space-y-4">
            <p className="text-xs text-slate-400">
              Collect the remaining balance for {collecting.customer_name} ({collecting.brand} {collecting.model}).
              The ticket will be marked as picked up and the final repair receipt will print with the warranty
              expiry date.
            </p>
            <PaymentRows rows={collectRows} onChange={setCollectRows} label="Payments received" />
          </div>
        )}
      </Modal>

      {/* Cancel confirm */}
      <ConfirmDialog
        open={cancelling !== null}
        onClose={() => setCancelling(null)}
        onConfirm={() => void handleCancel()}
        title={`Cancel ticket ${cancelling?.ticket_number ?? ''}?`}
        message="All spare parts will be returned to stock and the customer deposit stays recorded. This cannot be undone."
        confirmLabel="Cancel ticket"
        danger
      >
        {cancelling && (
          <textarea
            value={cancelReason}
            onChange={(e) => setCancelReason(e.target.value)}
            className="input mt-3 w-full"
            rows={2}
            placeholder="Reason for cancellation (optional)"
          />
        )}
      </ConfirmDialog>

      {/* Remove part confirm */}
      <ConfirmDialog
        open={removingPart !== null}
        onClose={() => setRemovingPart(null)}
        onConfirm={() => void handleRemovePart()}
        title="Remove part from ticket?"
        message={
          removingPart
            ? `"${removingPart.ticket.parts_used[removingPart.index]?.name}" will be returned to inventory and removed from the ticket.`
            : ''
        }
        confirmLabel="Remove part"
        danger
      />

      {/* Print modal */}
      {printing && (
        <RepairPrintModal
          ticket={printing.ticket}
          mode={printing.mode}
          onClose={() => setPrinting(null)}
        />
      )}
    </div>
  );
}
