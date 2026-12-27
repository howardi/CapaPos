import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import * as XLSX from 'xlsx';
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  FileSpreadsheet,
  FileUp,
  MessageCircle,
  PackageCheck,
  Pencil,
  Phone,
  Plus,
  Printer,
  Search,
  Send,
  Trash2,
  Truck,
  X,
} from 'lucide-react';
import type { POStatus, PurchaseOrder, StoreSettings, Supplier } from '../lib/types';
import { DEFAULT_PRINT_SETTINGS } from '../lib/types';
import { formatDateTime } from '../lib/utils';
import { formatCurrency } from '../utils/currency';
import { useAuth } from '../context/AuthContext';
import { useSubscription } from '../context/SubscriptionContext';
import { useToast } from '../context/ToastContext';
import {
  CapaPosError,
  createPurchaseOrder,
  createSupplier,
  db,
  poTotalCost,
  receivePurchaseOrderItems,
  updatePurchaseOrder,
  updateSupplier,
  type ReceivePOUnit,
} from '../db/dexie';
import { phonePlaceholder, whatsappLink } from '../lib/whatsapp';
import { Modal } from '../components/Modal';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { DataImportModal } from '../components/DataImportModal';
import { ResponsiveTable, type Column } from '../components/ResponsiveTable';
import { StoreHeader } from '../components/StoreHeader';
import { RECEIPT_WIDTH_PX, ScaledPreview } from '../components/ScaledPreview';

const PO_STATUS_LABEL: Record<POStatus, string> = {
  draft: 'Draft',
  ordered: 'Ordered',
  partially_received: 'Partially Received',
  received: 'Received',
  cancelled: 'Cancelled',
};

const PO_STATUS_BADGE: Record<POStatus, string> = {
  draft: 'bg-slate-500/15 text-slate-300',
  ordered: 'bg-sky-500/15 text-sky-300',
  partially_received: 'bg-amber-500/15 text-amber-300',
  received: 'bg-emerald-500/15 text-emerald-300',
  cancelled: 'bg-red-500/15 text-red-300',
};

const UNIT_CONDITIONS = ['Brand New', 'Open Box', 'Used', 'Refurbished', 'Damaged'] as const;

/* ---------------------------------- A4 purchase order document ---------------------------------- */

function POView({ order, store }: { order: PurchaseOrder; store: StoreSettings }) {
  const print = { ...DEFAULT_PRINT_SETTINGS, ...(store.print ?? {}) };
  const fontSize = 12.5;
  const accent = '#1e3a5f';
  const supplier = order.supplier_name;

  return (
    <div className="receipt invoice-a4" style={{ fontSize, padding: '10mm' }}>
      <StoreHeader
        store={store}
        print={print}
        format="invoice_a4"
        fontSize={fontSize}
        accentColor={accent}
        right={
          <>
            <div style={{ fontWeight: 'bold', fontSize: fontSize + 2, letterSpacing: 1 }}>PURCHASE ORDER</div>
            <div>PO No: {order.po_number}</div>
            <div>Date: {formatDateTime(order.created_at)}</div>
            <div>Status: {PO_STATUS_LABEL[order.status]}</div>
          </>
        }
      />

      <div style={{ marginTop: 12, display: 'flex', justifyContent: 'space-between', gap: 16 }}>
        <div>
          <div style={{ fontWeight: 'bold', borderBottom: `1px solid ${accent}`, paddingBottom: 3, marginBottom: 6 }}>
            Supplier
          </div>
          <div style={{ fontWeight: 'bold' }}>{supplier}</div>
          {order.notes && <div style={{ marginTop: 4, fontSize: fontSize - 1 }}>{order.notes}</div>}
        </div>
        <div style={{ textAlign: 'right' }}>
          <div style={{ fontWeight: 'bold', borderBottom: `1px solid ${accent}`, paddingBottom: 3, marginBottom: 6 }}>
            Delivery
          </div>
          <div>{store.branch_name}</div>
          <div>{store.address}</div>
        </div>
      </div>

      <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: 14 }}>
        <thead>
          <tr>
            <th style={{ textAlign: 'left', padding: '4px 6px', borderBottom: `2px solid ${accent}` }}>Item</th>
            <th style={{ textAlign: 'left', padding: '4px 6px', borderBottom: `2px solid ${accent}` }}>SKU / Model</th>
            <th style={{ textAlign: 'center', padding: '4px 6px', borderBottom: `2px solid ${accent}` }}>Type</th>
            <th style={{ textAlign: 'right', padding: '4px 6px', borderBottom: `2px solid ${accent}` }}>Ordered</th>
            <th style={{ textAlign: 'right', padding: '4px 6px', borderBottom: `2px solid ${accent}` }}>Received</th>
            <th style={{ textAlign: 'right', padding: '4px 6px', borderBottom: `2px solid ${accent}` }}>Unit Cost</th>
            <th style={{ textAlign: 'right', padding: '4px 6px', borderBottom: `2px solid ${accent}` }}>Total</th>
          </tr>
        </thead>
        <tbody>
          {order.items.map((item, index) => (
            <tr key={index} style={{ verticalAlign: 'top' }}>
              <td style={{ padding: '4px 6px', borderBottom: '1px solid #ddd' }}>{item.name}</td>
              <td style={{ padding: '4px 6px', borderBottom: '1px solid #ddd', fontFamily: "'Courier New', monospace" }}>
                {item.sku_or_model}
              </td>
              <td style={{ padding: '4px 6px', borderBottom: '1px solid #ddd', textAlign: 'center' }}>
                {item.is_serialized ? 'Serialized' : 'Accessory'}
              </td>
              <td style={{ padding: '4px 6px', borderBottom: '1px solid #ddd', textAlign: 'right' }}>{item.ordered_qty}</td>
              <td style={{ padding: '4px 6px', borderBottom: '1px solid #ddd', textAlign: 'right' }}>{item.received_qty}</td>
              <td style={{ padding: '4px 6px', borderBottom: '1px solid #ddd', textAlign: 'right', whiteSpace: 'nowrap' }}>
                {formatCurrency(item.unit_cost, store)}
              </td>
              <td style={{ padding: '4px 6px', borderBottom: '1px solid #ddd', textAlign: 'right', whiteSpace: 'nowrap' }}>
                {formatCurrency(item.unit_cost * item.ordered_qty, store)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 12 }}>
        <div style={{ width: 260 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between' }}>
            <span>Shipping / other</span>
            <span>{formatCurrency(order.shipping_other_cost, store)}</span>
          </div>
          <div style={{ borderTop: `1px solid ${accent}`, margin: '4px 0' }} />
          <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 'bold', fontSize: fontSize + 3 }}>
            <span>TOTAL</span>
            <span>{formatCurrency(order.total_cost, store)}</span>
          </div>
        </div>
      </div>

      <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 'auto', paddingTop: 48 }}>
        <div style={{ textAlign: 'center' }}>
          <div style={{ width: 200, borderTop: `1px solid ${accent}`, paddingTop: 2 }}>Prepared by</div>
        </div>
        <div style={{ textAlign: 'center' }}>
          <div style={{ width: 200, borderTop: `1px solid ${accent}`, paddingTop: 2 }}>Supplier acknowledgement</div>
        </div>
      </div>
    </div>
  );
}

interface POPrintModalProps {
  order: PurchaseOrder;
  onClose: () => void;
}

function POPrintModal({ order, onClose }: POPrintModalProps) {
  const { settings } = useAuth();
  const [printCopies, setPrintCopies] = useState(1);

  const handlePrint = () => {
    setPrintCopies(1);
    setTimeout(() => {
      window.print();
      setPrintCopies(1);
    }, 200);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-4">
      <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" onClick={onClose} />
      <div className="animate-sheet-up relative flex max-h-[92dvh] w-full max-w-2xl flex-col overflow-hidden rounded-t-2xl border border-navy-600 bg-navy-850 shadow-2xl sm:max-h-[92vh] sm:rounded-xl">
        <div className="flex items-center justify-between border-b border-navy-700 px-5 py-3">
          <h2 className="text-sm font-semibold text-slate-100">Purchase Order {order.po_number} (A4)</h2>
          <div className="flex items-center gap-2">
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
            <ScaledPreview width={RECEIPT_WIDTH_PX.invoice_a4}>
              <POView order={order} store={settings} />
            </ScaledPreview>
          </div>
        </div>
      </div>
    </div>
  );
}

function poWhatsAppText(order: PurchaseOrder, storeName: string, settings: StoreSettings): string {
  const lines = [
    `Hello, this is ${storeName}.`,
    `Purchase Order ${order.po_number} (${PO_STATUS_LABEL[order.status]}):`,
  ];
  for (const item of order.items) {
    lines.push(
      `• ${item.ordered_qty}x ${item.name} (${item.sku_or_model}) — ${formatCurrency(item.unit_cost * item.ordered_qty, settings)}`,
    );
  }
  lines.push(`Total: ${formatCurrency(order.total_cost, settings)}.`);
  lines.push(`— ${storeName}`);
  return lines.join('\n');
}

/* ---------------------------------- page ---------------------------------- */

interface POItemDraft {
  product_id?: string;
  name: string;
  sku_or_model: string;
  is_serialized: boolean;
  ordered_qty: number;
  unit_cost: number;
}

export function SuppliersPage() {
  const { user, settings } = useAuth();
  const { toast } = useToast();
  const { hardBlocked, limits } = useSubscription();
  const [searchParams, setSearchParams] = useSearchParams();
  const isManager = user!.role !== 'cashier';
  const suppliersBlocked = hardBlocked || !limits.enable_suppliers_po;

  const [tab, setTab] = useState<'suppliers' | 'orders'>('suppliers');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | POStatus>('all');
  const [showImport, setShowImport] = useState(false);

  const suppliers = useLiveQuery(() => db.suppliers.orderBy('name').toArray(), [], []);
  const orders = useLiveQuery(() => db.purchase_orders.orderBy('created_at').reverse().toArray(), [], []);
  const vendorCredits = useLiveQuery(() => db.vendor_credits.toArray(), [], []);
  const products = useLiveQuery(() => db.products.orderBy('name').toArray(), [], []);

  /* ------------------------------- supplier modal state ------------------------------- */

  const [supplierModal, setSupplierModal] = useState<Supplier | null>(null);
  const [supplierName, setSupplierName] = useState('');
  const [supplierPhone, setSupplierPhone] = useState('');
  const [supplierEmail, setSupplierEmail] = useState('');
  const [supplierAddress, setSupplierAddress] = useState('');
  const [supplierSpecialty, setSupplierSpecialty] = useState('');
  const [supplierNotes, setSupplierNotes] = useState('');
  const [saving, setSaving] = useState(false);

  const vendorSuggestions = useMemo(() => {
    const names = new Set<string>();
    const phones = new Set<string>();
    for (const record of vendorCredits ?? []) {
      if (record.vendor_name) names.add(record.vendor_name);
      if (record.vendor_phone) phones.add(record.vendor_phone);
    }
    return { names: Array.from(names), phones: Array.from(phones) };
  }, [vendorCredits]);

  function openNewSupplier() {
    setSupplierModal({} as Supplier);
    setSupplierName('');
    setSupplierPhone('');
    setSupplierEmail('');
    setSupplierAddress('');
    setSupplierSpecialty('');
    setSupplierNotes('');
  }

  function openEditSupplier(supplier: Supplier) {
    setSupplierModal(supplier);
    setSupplierName(supplier.name);
    setSupplierPhone(supplier.phone);
    setSupplierEmail(supplier.email ?? '');
    setSupplierAddress(supplier.address ?? '');
    setSupplierSpecialty(supplier.specialty ?? '');
    setSupplierNotes(supplier.notes ?? '');
  }

  async function handleSaveSupplier() {
    setSaving(true);
    try {
      if (supplierModal && supplierModal.id) {
        await updateSupplier(
          supplierModal.id,
          {
            name: supplierName,
            phone: supplierPhone,
            email: supplierEmail,
            address: supplierAddress,
            specialty: supplierSpecialty,
            notes: supplierNotes,
          },
          user!.id,
          user!.display_name,
        );
        toast('success', 'Supplier updated');
      } else {
        await createSupplier({
          name: supplierName,
          phone: supplierPhone,
          email: supplierEmail,
          address: supplierAddress,
          specialty: supplierSpecialty,
          notes: supplierNotes,
          branchId: settings.branch_id,
          actorId: user!.id,
          actorName: user!.display_name,
        });
        toast('success', 'Supplier added');
      }
      setSupplierModal(null);
    } catch (error) {
      toast('error', error instanceof CapaPosError ? error.message : 'Failed to save supplier');
    } finally {
      setSaving(false);
    }
  }

  /* ------------------------------- PO modal state ------------------------------- */

  const [poModal, setPoModal] = useState(false);
  const [poSupplierId, setPoSupplierId] = useState('');
  const [poItems, setPoItems] = useState<POItemDraft[]>([]);
  const [poProductId, setPoProductId] = useState('');
  const [poCustomName, setPoCustomName] = useState('');
  const [poCustomSku, setPoCustomSku] = useState('');
  const [poCustomSerialized, setPoCustomSerialized] = useState(false);
  const [poCustomCost, setPoCustomCost] = useState(0);
  const [poShipping, setPoShipping] = useState(0);
  const [poNotes, setPoNotes] = useState('');
  const [poSaveAsOrder, setPoSaveAsOrder] = useState(false);

  const [receiving, setReceiving] = useState<PurchaseOrder | null>(null);
  const [receiveQty, setReceiveQty] = useState<Record<number, number>>({});
  const [receiveUnits, setReceiveUnits] = useState<Record<number, ReceivePOUnit[]>>({});
  const [cancellingPo, setCancellingPo] = useState<PurchaseOrder | null>(null);
  const [printingPo, setPrintingPo] = useState<PurchaseOrder | null>(null);

  const poDraftTotal = poTotalCost(
    poItems.map((i) => ({ ...i, received_qty: 0 })),
    poShipping,
  );

  function openNewPo() {
    setPoSupplierId('');
    setPoItems([]);
    setPoProductId('');
    setPoCustomName('');
    setPoCustomSku('');
    setPoCustomSerialized(false);
    setPoCustomCost(0);
    setPoShipping(0);
    setPoNotes('');
    setPoSaveAsOrder(false);
    setPoModal(true);
  }

  function addProductLine() {
    const product = (products ?? []).find((p) => p.id === poProductId);
    if (!product) return;
    setPoItems([
      ...poItems,
      {
        product_id: product.id,
        name: product.name,
        sku_or_model: product.sku,
        is_serialized: false,
        ordered_qty: 1,
        unit_cost: product.cost_price,
      },
    ]);
    setPoProductId('');
  }

  function addCustomLine() {
    if (!poCustomName.trim()) return;
    setPoItems([
      ...poItems,
      {
        name: poCustomName.trim(),
        sku_or_model: poCustomSku.trim() || poCustomName.trim(),
        is_serialized: poCustomSerialized,
        ordered_qty: 1,
        unit_cost: poCustomCost,
      },
    ]);
    setPoCustomName('');
    setPoCustomSku('');
    setPoCustomSerialized(false);
    setPoCustomCost(0);
  }

  async function handleCreatePo() {
    const supplier = (suppliers ?? []).find((s) => s.id === poSupplierId);
    if (!supplier) {
      toast('error', 'Select a supplier (add one under the Suppliers tab first)');
      return;
    }
    setSaving(true);
    try {
      const order = await createPurchaseOrder({
        supplierId: supplier.id,
        supplierName: supplier.name,
        items: poItems.map((i) => ({ ...i, received_qty: 0 })),
        shippingOtherCost: poShipping,
        status: poSaveAsOrder ? 'ordered' : 'draft',
        notes: poNotes,
        createdBy: user!.id,
        createdByName: user!.display_name,
        branchId: settings.branch_id,
      });
      toast('success', `${order.po_number} saved as ${PO_STATUS_LABEL[order.status]}`);
      setPoModal(false);
      setTab('orders');
    } catch (error) {
      toast('error', error instanceof CapaPosError ? error.message : 'Failed to create purchase order');
    } finally {
      setSaving(false);
    }
  }

  async function handleMarkOrdered(order: PurchaseOrder) {
    try {
      await updatePurchaseOrder(order.id, { status: 'ordered' }, user!.id, user!.display_name);
      toast('success', `${order.po_number} marked as ordered`);
    } catch (error) {
      toast('error', error instanceof CapaPosError ? error.message : 'Failed to update order');
    }
  }

  async function handleCancelPo() {
    if (!cancellingPo) return;
    try {
      await updatePurchaseOrder(cancellingPo.id, { status: 'cancelled' }, user!.id, user!.display_name);
      toast('success', `${cancellingPo.po_number} cancelled`);
      setCancellingPo(null);
    } catch (error) {
      toast('error', error instanceof CapaPosError ? error.message : 'Failed to cancel order');
    }
  }

  function openReceive(order: PurchaseOrder) {
    const qty: Record<number, number> = {};
    const units: Record<number, ReceivePOUnit[]> = {};
    order.items.forEach((item, index) => {
      const remaining = item.ordered_qty - item.received_qty;
      qty[index] = remaining;
      units[index] =
        item.is_serialized && remaining > 0
          ? Array.from({ length: remaining }, () => ({
              imei_1: '',
              serial_number: '',
              brand: '',
              model: item.sku_or_model,
              condition: 'Brand New',
              selling_price: 0,
              warranty_months: 0,
            }))
          : [];
    });
    setReceiveQty(qty);
    setReceiveUnits(units);
    setReceiving(order);
  }

  function setReceiveLineQty(index: number, qty: number) {
    const clamped = Math.max(0, Math.min(Math.round(qty), (receiving?.items[index].ordered_qty ?? 0) - (receiving?.items[index].received_qty ?? 0)));
    setReceiveQty({ ...receiveQty, [index]: clamped });
    setReceiveUnits({
      ...receiveUnits,
      [index]: Array.from({ length: clamped }, (_, i) => {
        const previous = receiveUnits[index]?.[i];
        return (
          previous ?? {
            imei_1: '',
            serial_number: '',
            brand: '',
            model: receiving?.items[index].sku_or_model ?? '',
            condition: 'Brand New',
            selling_price: 0,
            warranty_months: 0,
          }
        );
      }),
    });
  }

  function setReceiveUnit(index: number, unitIndex: number, patch: Partial<ReceivePOUnit>) {
    const units = (receiveUnits[index] ?? []).map((u, i) => (i === unitIndex ? { ...u, ...patch } : u));
    setReceiveUnits({ ...receiveUnits, [index]: units });
  }

  async function handleReceive() {
    if (!receiving) return;
    setSaving(true);
    try {
      const lines = receiving.items
        .map((_, index) => {
          const qty = receiveQty[index] ?? 0;
          if (qty <= 0) return null;
          return { itemIndex: index, qty, units: receiveUnits[index] ?? [] };
        })
        .filter(
          (line): line is { itemIndex: number; qty: number; units: ReceivePOUnit[] } => line !== null,
        );
      if (lines.length === 0) {
        toast('info', 'Enter a quantity to receive for at least one line');
        return;
      }
      await receivePurchaseOrderItems(receiving.id, lines, user!.id, user!.display_name);
      toast('success', `Items received on ${receiving.po_number}`);
      setReceiving(null);
    } catch (error) {
      toast('error', error instanceof CapaPosError ? error.message : 'Failed to receive items');
    } finally {
      setSaving(false);
    }
  }

  function exportOrdersXlsx() {
    const data = (orders ?? []).map((order) => ({
      'PO Number': order.po_number,
      Supplier: order.supplier_name,
      Status: PO_STATUS_LABEL[order.status],
      Items: order.items.length,
      'Total Cost': order.total_cost,
      'Shipping / Other': order.shipping_other_cost,
      Created: order.created_at.slice(0, 10),
      Updated: order.updated_at.slice(0, 10),
    }));
    const worksheet = XLSX.utils.json_to_sheet(data);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, 'Purchase Orders');
    XLSX.writeFile(workbook, `purchase-orders-${new Date().toISOString().slice(0, 10)}.xlsx`);
    toast('success', 'Purchase orders exported to Excel');
  }

  function exportPoXlsx(order: PurchaseOrder) {
    const rows: Record<string, string | number>[] = [
      { Field: 'PO Number', Value: order.po_number },
      { Field: 'Supplier', Value: order.supplier_name },
      { Field: 'Status', Value: PO_STATUS_LABEL[order.status] },
      { Field: 'Created', Value: order.created_at.slice(0, 10) },
    ];
    order.items.forEach((item, index) => {
      rows.push(
        { Field: `Item ${index + 1}`, Value: item.name },
        { Field: `SKU/Model ${index + 1}`, Value: item.sku_or_model },
        { Field: `Type ${index + 1}`, Value: item.is_serialized ? 'Serialized' : 'Accessory' },
        { Field: `Ordered ${index + 1}`, Value: item.ordered_qty },
        { Field: `Received ${index + 1}`, Value: item.received_qty },
        { Field: `Unit Cost ${index + 1}`, Value: item.unit_cost },
        { Field: `Line Total ${index + 1}`, Value: item.unit_cost * item.ordered_qty },
      );
    });
    rows.push(
      { Field: 'Shipping / Other', Value: order.shipping_other_cost },
      { Field: 'Total Cost', Value: order.total_cost },
    );
    const worksheet = XLSX.utils.json_to_sheet(rows);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, order.po_number);
    XLSX.writeFile(workbook, `${order.po_number}-${new Date().toISOString().slice(0, 10)}.xlsx`);
    toast('success', `${order.po_number} exported to Excel`);
  }

  function supplierPhoneOf(order: PurchaseOrder): string {
    return (suppliers ?? []).find((s) => s.id === order.supplier_id)?.phone ?? '';
  }

  /* Pre-fill a draft PO from the Inventory → Low Stock "Create Purchase Order" button. */
  useEffect(() => {
    const poLine = searchParams.get('po_line');
    if (!poLine) return;
    try {
      const parsed = JSON.parse(poLine) as {
        name: string;
        sku_or_model: string;
        is_serialized: boolean;
        ordered_qty: number;
      };
      const product = (products ?? []).find(
        (p) => !parsed.is_serialized && p.sku.trim().toLowerCase() === (parsed.sku_or_model ?? '').trim().toLowerCase(),
      );
      setTab('orders');
      openNewPo();
      setPoItems([
        {
          product_id: product?.id,
          name: parsed.name,
          sku_or_model: parsed.sku_or_model,
          is_serialized: parsed.is_serialized,
          ordered_qty: parsed.ordered_qty,
          unit_cost: product?.cost_price ?? 0,
        },
      ]);
      setSearchParams({}, { replace: true });
    } catch {
      setSearchParams({}, { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams]);

  if (!isManager) {
    return (
      <div className="card p-6 text-center text-xs text-slate-500">
        Suppliers and purchase orders are available to managers and admins only.
      </div>
    );
  }

  const filteredOrders = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return (orders ?? []).filter((order) => {
      if (statusFilter !== 'all' && order.status !== statusFilter) return false;
      if (needle) {
        const haystack = [order.po_number, order.supplier_name, order.notes ?? ''].join(' ').toLowerCase();
        if (!haystack.includes(needle)) return false;
      }
      return true;
    });
  }, [orders, search, statusFilter]);

  const supplierColumns: Column<Supplier>[] = [
    {
      key: 'name',
      header: 'Supplier',
      render: (supplier) => (
        <div>
          <div className="font-medium text-slate-200">{supplier.name}</div>
          <div className="flex items-center gap-1.5 text-[11px] text-slate-500">
            <a href={`tel:${supplier.phone}`} className="hover:text-slate-300">
              {supplier.phone}
            </a>
            <a
              href={whatsappLink(supplier.phone, `Hello ${supplier.name}, this is ${settings.store_name}.`, settings)}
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
      key: 'specialty',
      header: 'Specialty',
      render: (supplier) => supplier.specialty ?? <span className="text-slate-600">—</span>,
    },
    {
      key: 'contact',
      header: 'Contact',
      render: (supplier) => (
        <div className="max-w-[220px] text-xs text-slate-400">
          {supplier.email && <div>{supplier.email}</div>}
          {supplier.address && <div>{supplier.address}</div>}
        </div>
      ),
    },
    {
      key: 'notes',
      header: 'Notes',
      render: (supplier) => (
        <span className="block max-w-56 truncate text-xs text-slate-500" title={supplier.notes}>
          {supplier.notes ?? '—'}
        </span>
      ),
    },
    {
      key: 'actions',
      header: '',
      align: 'right',
      nowrap: true,
      render: (supplier) => (
        <button className="btn-ghost !px-2 !py-1 text-xs" onClick={() => openEditSupplier(supplier)}>
          <Pencil className="h-3 w-3" /> Edit
        </button>
      ),
    },
  ];

  const orderColumns: Column<PurchaseOrder>[] = [
    {
      key: 'po',
      header: 'PO Number',
      nowrap: true,
      render: (order) => (
        <div>
          <div className="font-mono text-xs font-semibold text-emerald-300">{order.po_number}</div>
          <div className="text-[11px] text-slate-500">{formatDateTime(order.created_at)}</div>
        </div>
      ),
    },
    {
      key: 'supplier',
      header: 'Supplier',
      render: (order) => <span className="text-xs text-slate-300">{order.supplier_name}</span>,
    },
    {
      key: 'status',
      header: 'Status',
      nowrap: true,
      render: (order) => <span className={`badge ${PO_STATUS_BADGE[order.status]}`}>{PO_STATUS_LABEL[order.status]}</span>,
    },
    {
      key: 'items',
      header: 'Items',
      align: 'right',
      nowrap: true,
      render: (order) => (
        <span className="text-xs text-slate-300">
          {order.items.length} line{order.items.length === 1 ? '' : 's'}
        </span>
      ),
    },
    {
      key: 'progress',
      header: 'Received',
      align: 'right',
      nowrap: true,
      render: (order) => {
        const received = order.items.reduce((sum, i) => sum + i.received_qty, 0);
        const ordered = order.items.reduce((sum, i) => sum + i.ordered_qty, 0);
        return (
          <span className="text-xs text-slate-400">
            {received} / {ordered}
          </span>
        );
      },
    },
    {
      key: 'total',
      header: 'Total Cost',
      align: 'right',
      nowrap: true,
      render: (order) => <span className="text-xs font-semibold text-slate-200">{formatCurrency(order.total_cost, settings)}</span>,
    },
    {
      key: 'actions',
      header: '',
      align: 'right',
      nowrap: true,
      render: (order) => (
        <div className="flex items-center justify-end gap-1">
          {order.status === 'draft' && (
            <button
              className="btn-ghost !px-2 !py-1 text-xs text-sky-400"
              onClick={() => void handleMarkOrdered(order)}
              title="Mark as ordered"
            >
              <Send className="h-3 w-3" /> Order
            </button>
          )}
          {(order.status === 'ordered' || order.status === 'partially_received') && (
            <button className="btn-primary !px-2 !py-1 text-xs" onClick={() => openReceive(order)}>
              <PackageCheck className="h-3 w-3" /> Receive
            </button>
          )}
          <button className="btn-ghost !px-2 !py-1 text-xs" onClick={() => setPrintingPo(order)} title="Print A4 PO">
            <Printer className="h-3 w-3" />
          </button>
          <button className="btn-ghost !px-2 !py-1 text-xs" onClick={() => exportPoXlsx(order)} title="Export Excel">
            <FileSpreadsheet className="h-3 w-3" />
          </button>
          {supplierPhoneOf(order) && (
            <a
              className="btn-ghost !px-2 !py-1 text-xs text-emerald-400"
              href={whatsappLink(supplierPhoneOf(order), poWhatsAppText(order, settings.store_name, settings), settings)}
              target="_blank"
              rel="noreferrer"
              title="Send PO via WhatsApp"
            >
              <MessageCircle className="h-3 w-3" />
            </a>
          )}
          {order.status !== 'received' && order.status !== 'cancelled' && (
            <button
              className="btn-ghost !px-2 !py-1 text-xs text-red-400"
              onClick={() => setCancellingPo(order)}
              title="Cancel order"
            >
              <Trash2 className="h-3 w-3" />
            </button>
          )}
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-5">
      {/* Toolbar */}
      <div className="card flex flex-wrap items-center gap-3 p-4">
        <div className="flex rounded-lg bg-navy-800 p-0.5">
          <button
            onClick={() => setTab('suppliers')}
            className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs ${tab === 'suppliers' ? 'bg-navy-600 font-semibold text-emerald-300' : 'text-slate-400'}`}
          >
            <Building2 className="h-3.5 w-3.5" /> Suppliers
          </button>
          <button
            onClick={() => setTab('orders')}
            className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs ${tab === 'orders' ? 'bg-navy-600 font-semibold text-emerald-300' : 'text-slate-400'}`}
          >
            <Truck className="h-3.5 w-3.5" /> Purchase Orders
          </button>
        </div>
        <div className="flex-1" />
        {tab === 'suppliers' ? (
          <>
            {isManager && (
              <button
                className="btn-secondary"
                onClick={() => {
                  if (suppliersBlocked) {
                    toast(
                      'warning',
                      hardBlocked
                        ? 'Renew your subscription to add suppliers.'
                        : 'Suppliers & purchase orders are not included in your current plan. Upgrade to enable them.',
                    );
                    return;
                  }
                  setShowImport(true);
                }}
              >
                <FileUp className="h-4 w-4" /> Import Excel / Sheet
              </button>
            )}
            <button
              className="btn-primary"
              onClick={() => {
                if (suppliersBlocked) {
                  toast(
                    'warning',
                    hardBlocked
                      ? 'Renew your subscription to add suppliers.'
                      : 'Suppliers & purchase orders are not included in your current plan. Upgrade to enable them.',
                  );
                  return;
                }
                openNewSupplier();
              }}
            >
              <Plus className="h-4 w-4" /> New Supplier
            </button>
          </>
        ) : (
          <>
            <button className="btn-secondary" onClick={exportOrdersXlsx}>
              <FileSpreadsheet className="h-4 w-4" /> Export Excel
            </button>
            <button
              className="btn-primary"
              onClick={() => {
                if (suppliersBlocked) {
                  toast(
                    'warning',
                    hardBlocked
                      ? 'Renew your subscription to create purchase orders.'
                      : 'Suppliers & purchase orders are not included in your current plan. Upgrade to enable them.',
                  );
                  return;
                }
                openNewPo();
              }}
            >
              <Plus className="h-4 w-4" /> Create Purchase Order
            </button>
          </>
        )}
      </div>

      {suppliersBlocked && (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-amber-500/30 bg-amber-950/50 px-4 py-3 text-xs text-amber-300">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span className="flex-1">
            {hardBlocked
              ? 'Creating new suppliers and purchase orders is paused while your subscription is past its grace period. Existing POs, receiving and exports remain available.'
              : 'Suppliers & purchase orders are not included in your current plan. Existing POs stay available — upgrade to create new ones.'}
          </span>
          <Link to="/subscription" className="font-semibold underline">
            Manage subscription
          </Link>
        </div>
      )}

      {tab === 'suppliers' ? (
        <div className="card">
          <ResponsiveTable
            data={suppliers ?? []}
            columns={supplierColumns}
            rowKey={(supplier) => supplier.id}
            minWidth="760px"
            emptyState={
              <p className="px-3 py-8 text-center text-xs text-slate-500">
                No suppliers yet — add your first supplier, or use the auto-suggested vendor names from your
                vendor credit records.
              </p>
            }
            mobileCard={(supplier) => (
              <div className="space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-sm font-medium text-slate-200">{supplier.name}</div>
                    <div className="text-[11px] text-slate-500">{supplier.specialty ?? ''}</div>
                  </div>
                  <a
                    href={whatsappLink(supplier.phone, `Hello ${supplier.name}, this is ${settings.store_name}.`, settings)}
                    target="_blank"
                    rel="noreferrer"
                    className="shrink-0 text-emerald-400"
                  >
                    <MessageCircle className="h-4 w-4" />
                  </a>
                </div>
                <div className="flex items-center gap-1.5 text-xs text-slate-400">
                  <Phone className="h-3 w-3" /> {supplier.phone}
                </div>
                <button className="btn-ghost !px-2 !py-1 text-xs" onClick={() => openEditSupplier(supplier)}>
                  <Pencil className="h-3 w-3" /> Edit
                </button>
              </div>
            )}
          />
        </div>
      ) : (
        <div className="card">
          <div className="flex flex-wrap items-center gap-3 border-b border-navy-700 p-4">
            <div className="relative min-w-0 flex-1">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search PO number or supplier…"
                className="input w-full !pl-9"
              />
            </div>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as 'all' | POStatus)}
              className="input w-48"
            >
              <option value="all">All statuses</option>
              {(Object.keys(PO_STATUS_LABEL) as POStatus[]).map((status) => (
                <option key={status} value={status}>
                  {PO_STATUS_LABEL[status]}
                </option>
              ))}
            </select>
          </div>
          <ResponsiveTable
            data={filteredOrders}
            columns={orderColumns}
            rowKey={(order) => order.id}
            minWidth="880px"
            emptyState={
              <p className="px-3 py-8 text-center text-xs text-slate-500">
                No purchase orders yet — create one from the toolbar, or use "Create Purchase Order" on the
                Inventory Low Stock tab.
              </p>
            }
            mobileCard={(order) => (
              <div className="space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <span className="font-mono text-sm font-semibold text-emerald-300">{order.po_number}</span>
                  <span className={`badge shrink-0 ${PO_STATUS_BADGE[order.status]}`}>{PO_STATUS_LABEL[order.status]}</span>
                </div>
                <div className="text-xs text-slate-300">{order.supplier_name}</div>
                <div className="text-[11px] text-slate-500">
                  {order.items.length} lines • {formatCurrency(order.total_cost, settings)} •{' '}
                  {formatDateTime(order.created_at)}
                </div>
                <div className="flex flex-wrap gap-2 pt-1">
                  {order.status === 'draft' && (
                    <button className="btn-ghost !px-2 !py-1 text-xs text-sky-400" onClick={() => void handleMarkOrdered(order)}>
                      <Send className="h-3 w-3" /> Mark ordered
                    </button>
                  )}
                  {(order.status === 'ordered' || order.status === 'partially_received') && (
                    <button className="btn-primary !px-2 !py-1 text-xs" onClick={() => openReceive(order)}>
                      <PackageCheck className="h-3 w-3" /> Receive items
                    </button>
                  )}
                  <button className="btn-ghost !px-2 !py-1 text-xs" onClick={() => setPrintingPo(order)}>
                    <Printer className="h-3 w-3" /> Print
                  </button>
                  <button className="btn-ghost !px-2 !py-1 text-xs" onClick={() => exportPoXlsx(order)}>
                    <FileSpreadsheet className="h-3 w-3" /> Excel
                  </button>
                  {supplierPhoneOf(order) && (
                    <a
                      className="btn-ghost !px-2 !py-1 text-xs text-emerald-400"
                      href={whatsappLink(supplierPhoneOf(order), poWhatsAppText(order, settings.store_name, settings), settings)}
                      target="_blank"
                      rel="noreferrer"
                    >
                      <MessageCircle className="h-3 w-3" /> WhatsApp
                    </a>
                  )}
                  {order.status !== 'received' && order.status !== 'cancelled' && (
                    <button className="btn-ghost !px-2 !py-1 text-xs text-red-400" onClick={() => setCancellingPo(order)}>
                      Cancel
                    </button>
                  )}
                </div>
              </div>
            )}
          />
        </div>
      )}

      {showImport && (
        <DataImportModal open onClose={() => setShowImport(false)} defaultKind="supplier" />
      )}

      {/* Supplier modal */}
      <Modal
        open={supplierModal !== null}
        onClose={() => setSupplierModal(null)}
        title={supplierModal && supplierModal.id ? 'Edit supplier' : 'New supplier'}
        footer={
          <div className="flex justify-end gap-2">
            <button className="btn-secondary" onClick={() => setSupplierModal(null)}>
              Cancel
            </button>
            <button className="btn-primary" onClick={() => void handleSaveSupplier()} disabled={saving}>
              <Plus className="h-4 w-4" /> {saving ? 'Saving…' : 'Save supplier'}
            </button>
          </div>
        }
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="label">Supplier name *</label>
            <input
              value={supplierName}
              onChange={(e) => setSupplierName(e.target.value)}
              className="input w-full"
              placeholder="ABC Gadgets Ltd"
              list="supplier-name-suggestions"
            />
            <datalist id="supplier-name-suggestions">
              {vendorSuggestions.names.map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
          </div>
          <div>
            <label className="label">Phone *</label>
            <input
              value={supplierPhone}
              onChange={(e) => setSupplierPhone(e.target.value)}
              className="input w-full"
              placeholder={phonePlaceholder(settings)}
              list="supplier-phone-suggestions"
            />
            <datalist id="supplier-phone-suggestions">
              {vendorSuggestions.phones.map((phone) => (
                <option key={phone} value={phone} />
              ))}
            </datalist>
          </div>
          <div>
            <label className="label">Email</label>
            <input value={supplierEmail} onChange={(e) => setSupplierEmail(e.target.value)} className="input w-full" placeholder="sales@supplier.com" />
          </div>
          <div>
            <label className="label">Specialty</label>
            <input value={supplierSpecialty} onChange={(e) => setSupplierSpecialty(e.target.value)} className="input w-full" placeholder="Phone parts, screens…" />
          </div>
          <div className="sm:col-span-2">
            <label className="label">Address</label>
            <input value={supplierAddress} onChange={(e) => setSupplierAddress(e.target.value)} className="input w-full" placeholder="Shop 4, Computer Village…" />
          </div>
          <div className="sm:col-span-2">
            <label className="label">Notes</label>
            <textarea value={supplierNotes} onChange={(e) => setSupplierNotes(e.target.value)} className="input w-full" rows={2} placeholder="Payment terms, delivery times…" />
          </div>
        </div>
      </Modal>

      {/* PO modal */}
      <Modal
        open={poModal}
        onClose={() => setPoModal(false)}
        title="Create Purchase Order"
        wide
        footer={
          <div className="flex items-center justify-between gap-3">
            <span className="text-xs text-slate-400">
              Total cost:{' '}
              <span className="font-semibold text-slate-200">{formatCurrency(poDraftTotal, settings)}</span>
            </span>
            <div className="flex gap-2">
              <button className="btn-secondary" onClick={() => setPoModal(false)}>
                Cancel
              </button>
              <label className="flex items-center gap-1.5 text-xs text-slate-400">
                <input type="checkbox" checked={poSaveAsOrder} onChange={(e) => setPoSaveAsOrder(e.target.checked)} />
                Send to supplier now
              </label>
              <button className="btn-primary" onClick={() => void handleCreatePo()} disabled={saving}>
                <Plus className="h-4 w-4" />
                {saving ? 'Saving…' : poSaveAsOrder ? 'Create & Mark Ordered' : 'Save Draft'}
              </button>
            </div>
          </div>
        }
      >
        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="label">Supplier *</label>
              <select value={poSupplierId} onChange={(e) => setPoSupplierId(e.target.value)} className="input w-full">
                <option value="">Select supplier…</option>
                {(suppliers ?? []).map((supplier) => (
                  <option key={supplier.id} value={supplier.id}>
                    {supplier.name} — {supplier.phone}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="label">Shipping / other cost</label>
              <input type="number" min={0} step="0.01" value={poShipping || ''} onChange={(e) => setPoShipping(Number(e.target.value))} className="input w-full" placeholder="0.00" />
            </div>
          </div>

          <div className="rounded-lg border border-navy-700 p-3">
            <div className="mb-2 text-xs font-semibold text-slate-300">Add lines</div>
            <div className="flex flex-wrap items-center gap-2">
              <select value={poProductId} onChange={(e) => setPoProductId(e.target.value)} className="input min-w-48 flex-1">
                <option value="">From inventory (accessories)…</option>
                {(products ?? []).map((product) => (
                  <option key={product.id} value={product.id}>
                    {product.name} ({product.sku}) — cost {formatCurrency(product.cost_price, settings)}
                  </option>
                ))}
              </select>
              <button type="button" className="btn-secondary" onClick={addProductLine} disabled={!poProductId}>
                <Plus className="h-3.5 w-3.5" /> Add
              </button>
            </div>
            <div className="mt-2 flex flex-wrap items-end gap-2 border-t border-navy-700 pt-3">
              <input
                value={poCustomName}
                onChange={(e) => setPoCustomName(e.target.value)}
                className="input min-w-40 flex-1"
                placeholder="Custom item name (e.g. iPhone 13, 128GB)"
              />
              <input
                value={poCustomSku}
                onChange={(e) => setPoCustomSku(e.target.value)}
                className="input w-36"
                placeholder="SKU / model"
              />
              <input
                type="number"
                min={0}
                step="0.01"
                value={poCustomCost || ''}
                onChange={(e) => setPoCustomCost(Number(e.target.value))}
                className="input w-28"
                placeholder="Unit cost"
              />
              <label className="flex items-center gap-1.5 pb-2 text-xs text-slate-400">
                <input type="checkbox" checked={poCustomSerialized} onChange={(e) => setPoCustomSerialized(e.target.checked)} />
                Serialized
              </label>
              <button type="button" className="btn-secondary" onClick={addCustomLine}>
                <Plus className="h-3.5 w-3.5" /> Add
              </button>
            </div>
          </div>

          {poItems.length > 0 && (
            <div className="space-y-2">
              {poItems.map((item, index) => (
                <div key={index} className="flex items-center gap-2 rounded-lg border border-navy-700 bg-navy-900/60 p-2">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-medium text-slate-200">{item.name}</div>
                    <div className="text-[10px] text-slate-500">
                      {item.sku_or_model} • {item.is_serialized ? 'Serialized' : 'Accessory'}
                    </div>
                  </div>
                  <input
                    type="number"
                    min={1}
                    value={item.ordered_qty}
                    onChange={(e) =>
                      setPoItems(poItems.map((p, i) => (i === index ? { ...p, ordered_qty: Math.max(1, Math.round(Number(e.target.value))) } : p)))
                    }
                    className="input w-20 text-center"
                    title="Ordered qty"
                  />
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    value={item.unit_cost || ''}
                    onChange={(e) =>
                      setPoItems(poItems.map((p, i) => (i === index ? { ...p, unit_cost: Number(e.target.value) } : p)))
                    }
                    className="input w-28 text-right"
                    title="Unit cost"
                  />
                  <button
                    type="button"
                    className="text-slate-500 hover:text-red-400"
                    onClick={() => setPoItems(poItems.filter((_, i) => i !== index))}
                    aria-label="Remove line"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              ))}
            </div>
          )}

          <div>
            <label className="label">Notes</label>
            <textarea value={poNotes} onChange={(e) => setPoNotes(e.target.value)} className="input w-full" rows={2} placeholder="Delivery address, expected date…" />
          </div>
        </div>
      </Modal>

      {/* Receive items modal */}
      <Modal
        open={receiving !== null}
        onClose={() => setReceiving(null)}
        title={receiving ? `Receive items — ${receiving.po_number}` : ''}
        wide
        footer={
          <div className="flex items-center justify-between gap-3">
            <span className="text-xs text-slate-400">
              Accessories add to stock; serialized units enter inventory with the landed unit cost.
            </span>
            <div className="flex gap-2">
              <button className="btn-secondary" onClick={() => setReceiving(null)}>
                Cancel
              </button>
              <button className="btn-primary" onClick={() => void handleReceive()} disabled={saving}>
                <PackageCheck className="h-4 w-4" /> {saving ? 'Receiving…' : 'Receive items'}
              </button>
            </div>
          </div>
        }
      >
        {receiving && (
          <div className="space-y-4">
            {receiving.items.map((item, index) => {
              const remaining = item.ordered_qty - item.received_qty;
              if (remaining <= 0) {
                return (
                  <div key={index} className="flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs text-emerald-300">
                    <CheckCircle2 className="h-4 w-4" />
                    {item.name} — fully received ({item.received_qty}/{item.ordered_qty})
                  </div>
                );
              }
              const qty = receiveQty[index] ?? remaining;
              return (
                <div key={index} className="rounded-lg border border-navy-700 p-3">
                  <div className="flex flex-wrap items-center gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-medium text-slate-200">{item.name}</div>
                      <div className="text-[10px] text-slate-500">
                        {item.sku_or_model} • {item.is_serialized ? 'Serialized' : 'Accessory'} • received{' '}
                        {item.received_qty}/{item.ordered_qty} • unit cost {formatCurrency(item.unit_cost, settings)}
                      </div>
                    </div>
                    <input
                      type="number"
                      min={0}
                      max={remaining}
                      value={qty}
                      onChange={(e) => setReceiveLineQty(index, Number(e.target.value))}
                      className="input w-20 text-center"
                      title="Qty to receive"
                    />
                  </div>
                  {item.is_serialized && qty > 0 && (
                    <div className="mt-3 space-y-2 border-t border-navy-700 pt-3">
                      <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                        IMEI / serial intake (model, branch and landed cost are pre-filled)
                      </div>
                      {Array.from({ length: qty }).map((_, unitIndex) => {
                        const unit = receiveUnits[index]?.[unitIndex];
                        if (!unit) return null;
                        return (
                          <div key={unitIndex} className="grid gap-2 rounded-lg bg-navy-900/60 p-2 sm:grid-cols-3">
                            <input
                              value={unit.imei_1}
                              onChange={(e) => setReceiveUnit(index, unitIndex, { imei_1: e.target.value })}
                              className="input"
                              placeholder="IMEI 1"
                            />
                            <input
                              value={unit.serial_number ?? ''}
                              onChange={(e) => setReceiveUnit(index, unitIndex, { serial_number: e.target.value })}
                              className="input"
                              placeholder="Serial number"
                            />
                            <input
                              value={unit.brand}
                              onChange={(e) => setReceiveUnit(index, unitIndex, { brand: e.target.value })}
                              className="input"
                              placeholder="Brand"
                            />
                            <input
                              value={unit.model}
                              onChange={(e) => setReceiveUnit(index, unitIndex, { model: e.target.value })}
                              className="input"
                              placeholder="Model"
                            />
                            <select
                              value={unit.condition}
                              onChange={(e) => setReceiveUnit(index, unitIndex, { condition: e.target.value as ReceivePOUnit['condition'] })}
                              className="input"
                            >
                              {UNIT_CONDITIONS.map((condition) => (
                                <option key={condition} value={condition}>
                                  {condition}
                                </option>
                              ))}
                            </select>
                            <input
                              type="number"
                              min={0}
                              step="0.01"
                              value={unit.selling_price || ''}
                              onChange={(e) => setReceiveUnit(index, unitIndex, { selling_price: Number(e.target.value) })}
                              className="input"
                              placeholder="Selling price"
                            />
                            <input
                              type="number"
                              min={0}
                              value={unit.warranty_months}
                              onChange={(e) => setReceiveUnit(index, unitIndex, { warranty_months: Math.max(0, Math.round(Number(e.target.value))) })}
                              className="input"
                              placeholder="Warranty months"
                            />
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </Modal>

      {/* Cancel PO confirm */}
      <ConfirmDialog
        open={cancellingPo !== null}
        onClose={() => setCancellingPo(null)}
        onConfirm={() => void handleCancelPo()}
        title={`Cancel ${cancellingPo?.po_number ?? ''}?`}
        message="The order will be marked as cancelled and can no longer receive items. This cannot be undone."
        confirmLabel="Cancel order"
        danger
      />

      {/* Print PO */}
      {printingPo && <POPrintModal order={printingPo} onClose={() => setPrintingPo(null)} />}
    </div>
  );
}
