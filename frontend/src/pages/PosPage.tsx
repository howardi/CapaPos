import { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Minus, Plus, Printer, Repeat, ScanBarcode, Trash2, User as UserIcon, X, MessageCircle, CreditCard, ChevronUp, Package, Truck, Building2, Bike, Banknote } from 'lucide-react';
import { DEFAULT_PRINT_SETTINGS } from '../lib/types';
import type { CreditAccount, Customer, CustomerType, InstallmentPlan, Payment, PaymentMethod, PriceTier, Product, ReceiptFormat, Rider, Sale, SaleItem, SerializedUnit, TradeInDetail } from '../lib/types';
import { localDateKey, pinHashMatches, uuid } from '../lib/utils';
import { formatCurrency } from '../utils/currency';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { checkoutSale, createCustomer, db, logAudit, wholesalePrice } from '../db/dexie';
import { amountDue, changeDue, computeTotals, round2, sumMoney } from '../lib/money';
import { CUSTOMER_TYPES, behaviorFor, customerTypeDef, customerTypeLabel, posVisibleCustomerTypes } from '../lib/customerTypes';
import { buildSaleWhatsAppMessage, whatsappLink } from '../lib/whatsapp';
import { ItemImage } from '../components/ItemImage';
import { Modal } from '../components/Modal';
import { RiderFormModal } from '../components/RiderModal';
import { ReceiptView } from '../components/ReceiptView';
import { SaleSignatureButton } from '../components/SaleSignatureButton';
import { SendSigningLinkButton } from '../components/SendSigningLinkButton';
import { RECEIPT_WIDTH_PX, ScaledPreview } from '../components/ScaledPreview';

interface ReceiptModalProps {
  sale: Sale;
  credit?: CreditAccount;
  onClose: () => void;
  autoPrint?: boolean;
}

const FORMAT_LABELS: Array<{ value: ReceiptFormat; label: string }> = [
  { value: 'thermal_58mm', label: '58mm Thermal' },
  { value: 'thermal_80mm', label: '80mm Thermal' },
  { value: 'invoice_a4', label: 'A4 Invoice' },
];

export function ReceiptModal({ sale: saleProp, credit, onClose, autoPrint = false }: ReceiptModalProps) {
  const { settings } = useAuth();
  // Held locally so a signature shows on the preview the instant it is captured, instead of only after
  // the till next reads the sale back out of IndexedDB.
  const [sale, setSale] = useState(saleProp);
  useEffect(() => setSale(saleProp), [saleProp]);
  const print = { ...DEFAULT_PRINT_SETTINGS, ...(settings.print ?? {}) };
  // Corporate buyers get the A4 invoice by default; the cashier can still switch back.
  const [format, setFormat] = useState<ReceiptFormat>(
    behaviorFor(sale.customer_type).invoice_required ? 'invoice_a4' : print.format,
  );
  const [printCopies, setPrintCopies] = useState(1);
  const defaultTemplate = (settings.receipt_templates ?? []).find((template) => template.is_default);

  const customer = useLiveQuery(async () => (sale.customer_id ? db.customers.get(sale.customer_id) : undefined), [
    sale.customer_id,
  ]);
  const whatsappPhone = credit?.customer_phone || customer?.phone || '';
  const whatsappHref = whatsappPhone
    ? whatsappLink(whatsappPhone, buildSaleWhatsAppMessage({ settings, sale, credit }), settings)
    : '';

  useEffect(() => {
    if (!autoPrint) return;
    const timer = setTimeout(() => {
      setPrintCopies(print.copies);
      setTimeout(() => {
        window.print();
        setPrintCopies(1);
      }, 200);
    }, 400);
    return () => clearTimeout(timer);
  }, [autoPrint, print.copies]);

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
      <div className="animate-sheet-up relative mx-auto flex max-h-[92dvh] w-[95vw] max-w-md flex-col overflow-hidden rounded-2xl border border-navy-600 bg-navy-850 shadow-2xl sm:max-h-[92vh] sm:max-w-2xl sm:rounded-xl">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-navy-700 px-5 py-3">
          <h2 className="text-sm font-semibold text-slate-100">Receipt {sale.receipt_no}</h2>
          <div className="flex flex-wrap items-center justify-end gap-2">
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
            <SaleSignatureButton sale={sale} onSaved={setSale} />
            <SendSigningLinkButton sale={sale} settings={settings} customerPhone={whatsappPhone} />
            {whatsappHref && (
              <a
                className="btn-secondary !px-3 !py-1.5 text-xs"
                href={whatsappHref}
                target="_blank"
                rel="noreferrer"
                title="Send receipt on WhatsApp"
              >
                <MessageCircle className="h-3.5 w-3.5" /> WhatsApp
              </a>
            )}
            <button className="btn-primary !px-3 !py-1.5 text-xs" onClick={handlePrint}>
              <Printer className="h-3.5 w-3.5" /> Print
              {printCopies > 1 ? ` ×${printCopies}` : ''}
            </button>
            <button onClick={onClose} className="text-slate-500 hover:text-slate-200" aria-label="Close">
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        <div className="thin-scroll flex-1 overflow-auto bg-navy-800/40 p-5">
          <div id="receipt-print-area" className="mx-auto space-y-4">
            {Array.from({ length: printCopies }).map((_, index) => (
              <ScaledPreview key={index} width={RECEIPT_WIDTH_PX[format]}>
                <ReceiptView sale={sale} format={format} template={defaultTemplate} />
              </ScaledPreview>
            ))}
          </div>
        </div>
        <div className="border-t border-navy-700 px-5 py-2 text-xs text-slate-500">
          For full printer preview, print from Chrome or Edge.
        </div>
      </div>
    </div>
  );
}

interface CartRow extends SaleItem {
  cart_key: string;
  catalog_price: number;
  /** Owner's trade price from the price list, when the product carries one. */
  wholesale_price?: number;
  /** True while the line price comes from the customer's wholesale tier. */
  tier_priced?: boolean;
}

interface BrowseTab {
  key: string;
  label: string;
  total: number;
  in_stock: number;
}

// Old product name kept on purpose: renaming it discards a till's saved half-built cart.
const CART_SNAPSHOT_KEY = 'capapos_pos_cart';

interface PosSnapshot {
  cart: CartRow[];
  discountType: 'none' | 'fixed' | 'percent';
  discountValue: string;
  customerId: string;
  customerName: string;
  customerPhone: string;
  payments: Payment[];
  paymentMethod: PaymentMethod;
  paymentAmount: string;
  tradeIns: TradeInDetail[];
  creditMode: boolean;
  installmentPlan: InstallmentPlan;
  dueDate: string;
  dispatchFee: string;
  riderId: string;
  deliveryAddress: string;
  podOn: boolean;
  podAmount: string;
  dispatchOverride: boolean;
}

function readCartSnapshot(): PosSnapshot | null {
  try {
    const raw = sessionStorage.getItem(CART_SNAPSHOT_KEY);
    return raw ? (JSON.parse(raw) as PosSnapshot) : null;
  } catch {
    return null;
  }
}

function defaultDueDate(): string {
  const date = new Date();
  date.setDate(date.getDate() + 30);
  return localDateKey(date);
}

interface ManagerApproval {
  managerId: string;
  managerName: string;
}

export function PosPage() {
  const { user, settings, lock } = useAuth();
  const { toast } = useToast();
  const symbol = settings.currency_symbol;
  const [restored] = useState<PosSnapshot | null>(readCartSnapshot);
  const [query, setQuery] = useState('');
  const [cart, setCart] = useState<CartRow[]>(() => restored?.cart ?? []);
  const [discountType, setDiscountType] = useState<'none' | 'fixed' | 'percent'>(
    () => restored?.discountType ?? 'none',
  );
  const [discountValue, setDiscountValue] = useState(() => restored?.discountValue ?? '');
  const [customerId, setCustomerId] = useState(() => restored?.customerId ?? '');
  const [customerName, setCustomerName] = useState(() => restored?.customerName ?? '');
  const [payments, setPayments] = useState<Payment[]>(() => restored?.payments ?? []);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>(() => restored?.paymentMethod ?? 'Cash');
  const [paymentAmount, setPaymentAmount] = useState(() => restored?.paymentAmount ?? '');
  const [showCustomerModal, setShowCustomerModal] = useState(false);
  const [newCustomerName, setNewCustomerName] = useState('');
  const [newCustomerPhone, setNewCustomerPhone] = useState('');
  const [newCustomerType, setNewCustomerType] = useState<CustomerType>('walk_in');
  const [showTradeIn, setShowTradeIn] = useState(false);
  const [tradeIns, setTradeIns] = useState<TradeInDetail[]>(() => restored?.tradeIns ?? []);
  const [receiptSale, setReceiptSale] = useState<Sale | null>(null);
  const [receiptCredit, setReceiptCredit] = useState<CreditAccount | undefined>(undefined);
  const [creditMode, setCreditMode] = useState(() => restored?.creditMode ?? false);
  const [installmentPlan, setInstallmentPlan] = useState<InstallmentPlan>(() => restored?.installmentPlan ?? 'Monthly');
  const [dueDate, setDueDate] = useState(() => restored?.dueDate ?? defaultDueDate());
  const [customerPhone, setCustomerPhone] = useState(() => restored?.customerPhone ?? '');
  const [overrideReason, setOverrideReason] = useState<string | null>(null);
  const [browseCategory, setBrowseCategory] = useState('All');
  const [inStockOnly, setInStockOnly] = useState(true);
  const [dispatchFee, setDispatchFee] = useState(() => restored?.dispatchFee ?? '');
  const [riderId, setRiderId] = useState(() => restored?.riderId ?? '');
  const [deliveryAddress, setDeliveryAddress] = useState(() => restored?.deliveryAddress ?? '');
  const [podOn, setPodOn] = useState(() => restored?.podOn ?? false);
  const [podAmount, setPodAmount] = useState(() => restored?.podAmount ?? '');
  const [dispatchOverride, setDispatchOverride] = useState(() => restored?.dispatchOverride ?? false);
  const [showRiderModal, setShowRiderModal] = useState(false);
  const [posTypeOverride, setPosTypeOverride] = useState<CustomerType | ''>('');
  const [showCartSheet, setShowCartSheet] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (restored?.cart && restored.cart.length > 0) {
      toast('info', 'Previous cart restored after screen lock');
    }
    sessionStorage.removeItem(CART_SNAPSHOT_KEY);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Idle auto-lock: snapshot the cart so nothing is lost, then require a PIN to resume.
  const latestStateRef = useRef({ cart, discountType, discountValue, customerId, customerName, customerPhone, payments, paymentMethod, paymentAmount, tradeIns, creditMode, installmentPlan, dueDate, dispatchFee, riderId, deliveryAddress, podOn, podAmount, dispatchOverride });
  latestStateRef.current = { cart, discountType, discountValue, customerId, customerName, customerPhone, payments, paymentMethod, paymentAmount, tradeIns, creditMode, installmentPlan, dueDate, dispatchFee, riderId, deliveryAddress, podOn, podAmount, dispatchOverride };

  useEffect(() => {
    if (!user) return;
    const minutes = settings.auto_lock_minutes ?? 15;
    if (minutes <= 0) return;
    let timer = window.setTimeout(autoLock, minutes * 60_000);
    function autoLock() {
      const state = latestStateRef.current;
      if (state.cart.length === 0 && state.tradeIns.length === 0 && state.payments.length === 0) {
        lock();
        return;
      }
      try {
        sessionStorage.setItem(CART_SNAPSHOT_KEY, JSON.stringify(state));
      } catch {
        /* storage unavailable */
      }
      lock();
    }
    const reset = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(autoLock, minutes * 60_000);
    };
    const activityEvents: Array<keyof WindowEventMap> = ['mousemove', 'mousedown', 'keydown', 'touchstart', 'wheel'];
    for (const eventName of activityEvents) window.addEventListener(eventName, reset, { passive: true });
    return () => {
      window.clearTimeout(timer);
      for (const eventName of activityEvents) window.removeEventListener(eventName, reset);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, settings.auto_lock_minutes]);

  const q = query.trim().toLowerCase();

  const productResults = useLiveQuery(async () => {
    if (q.length < 2) return [];
    const products = await db.products
      .filter((p) => `${p.name} ${p.sku} ${p.barcode ?? ''}`.toLowerCase().includes(q))
      .toArray();
    return products.slice(0, 8);
  }, [q]);

  const unitResults = useLiveQuery(async () => {
    if (q.length < 2) return [];
    const units = await db.serialized_units
      .where('status')
      .equals('in_stock')
      .filter(
        (u) =>
          `${u.imei_1} ${u.imei_2 ?? ''} ${u.serial_number ?? ''} ${u.model} ${u.brand}`.toLowerCase().includes(q),
      )
      .toArray();
    return units.slice(0, 8);
  }, [q]);

  const productStock = useLiveQuery(
    async () =>
      (await db.products.toArray()).map((p) => ({
        id: p.id,
        category: p.category?.trim() || 'Uncategorised',
        qty: p.quantity_on_hand,
        image_url: p.image_url ?? '',
      })),
    [],
    [] as Array<{ id: string; category: string; qty: number; image_url: string }>,
  );

  // A cart line keeps the name it was sold under, so the photo is looked up live by product id.
  const productPhotos = useMemo(
    () => new Map((productStock ?? []).map((p) => [p.id, p])),
    [productStock],
  );

  const unitCounts = useLiveQuery(
    async () => ({
      total: await db.serialized_units.count(),
      in_stock: await db.serialized_units.where('status').equals('in_stock').count(),
    }),
    [],
    { total: 0, in_stock: 0 },
  );

  // Tabs come from what this store actually stocks — no hardcoded category list.
  const browseTabs = useMemo<BrowseTab[]>(() => {
    const byCategory = new Map<string, { total: number; in_stock: number }>();
    for (const product of productStock ?? []) {
      const entry = byCategory.get(product.category) ?? { total: 0, in_stock: 0 };
      entry.total += 1;
      if (product.qty > 0) entry.in_stock += 1;
      byCategory.set(product.category, entry);
    }
    const accessoryTotals = { total: 0, in_stock: 0 };
    for (const entry of byCategory.values()) {
      accessoryTotals.total += entry.total;
      accessoryTotals.in_stock += entry.in_stock;
    }
    const tabs: BrowseTab[] = [
      {
        key: 'All',
        label: 'All',
        total: accessoryTotals.total + unitCounts.total,
        in_stock: accessoryTotals.in_stock + unitCounts.in_stock,
      },
      { key: 'Devices', label: 'Devices', total: unitCounts.total, in_stock: unitCounts.in_stock },
    ];
    for (const [category, entry] of [...byCategory.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      tabs.push({ key: category, label: category, total: entry.total, in_stock: entry.in_stock });
    }
    return tabs;
  }, [productStock, unitCounts]);

  const browseCells = useLiveQuery(
    async () => {
      const empty = { products: [] as Product[], units: [] as SerializedUnit[], totalUnits: 0 };
      if (q.length >= 2) return empty;
      if (browseCategory === 'Devices') {
        let units = await db.serialized_units.where('status').equals('in_stock').toArray();
        if (!inStockOnly) units = await db.serialized_units.toArray();
        units = units.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
        return { products: [] as Product[], units: units.slice(0, 36), totalUnits: units.length };
      }
      const products = (
        await db.products
          .filter(
            (p) =>
              (inStockOnly ? p.quantity_on_hand > 0 : true) &&
              (browseCategory === 'All' || (p.category?.trim() || 'Uncategorised') === browseCategory),
          )
          .toArray()
      )
        .sort((a, b) => a.name.localeCompare(b.name))
        .slice(0, 120);
      return { products, units: [] as SerializedUnit[], totalUnits: 0 };
    },
    [browseCategory, inStockOnly, q],
    { products: [] as Product[], units: [] as SerializedUnit[], totalUnits: 0 },
  );

  useEffect(() => {
    searchRef.current?.focus();
  }, []);

  const activeCustomer = useLiveQuery(
    async (): Promise<Customer | undefined> =>
      customerId ? db.customers.get(customerId) : undefined,
    [customerId],
    undefined as Customer | undefined,
  );
  // The cashier's pick in the Customer type dropdown wins; otherwise the attached customer's
  // saved type describes the buyer.
  const activeType: CustomerType = posTypeOverride || activeCustomer?.customer_type || 'walk_in';
  const customerBehavior = behaviorFor(activeType);
  const typePriceTier = customerTypeDef(activeType)?.price_tier ?? 'retail';
  const priceTier: PriceTier = posTypeOverride ? typePriceTier : activeCustomer?.default_price_tier ?? typePriceTier;
  const wholesaleMargin = settings.wholesale_margin_pct ?? 15;

  // Riders are pulled for every role, so the picker works on a till that has never seen the network.
  const activeRiders = useLiveQuery(
    async () => (await db.riders.toArray()).filter((rider) => rider.active && !rider.deleted),
    [],
    [] as Rider[],
  );
  const showDispatch = customerBehavior.delivery_required || dispatchOverride;
  const selectedRider = activeRiders.find((rider) => rider.id === riderId);

  const visibleCustomerTypes = posVisibleCustomerTypes(settings);
  // A customer tagged with a type the owner has since switched off still has to show truthfully.
  const customerTypeOptions = CUSTOMER_TYPES.filter(
    (def) => visibleCustomerTypes.includes(def.value) || def.value === activeType,
  );

  const outstandingCredit = useLiveQuery(
    async () => {
      if (!customerId) return 0;
      const accounts = await db.credit_accounts.toArray();
      return accounts
        .filter((account) => account.customer_id === customerId && account.payment_status !== 'paid_off')
        .reduce((sum, account) => sum + account.remaining_balance, 0);
    },
    [customerId],
    0,
  );
  const creditLimit = activeCustomer?.credit_limit ?? 0;
  const creditHeadroom = round2(creditLimit - outstandingCredit);

  function suggestedUnitPrice(costPrice: number, catalogPrice: number, explicit?: number): number {
    return priceTier === 'wholesale'
      ? wholesalePrice(costPrice, catalogPrice, wholesaleMargin, explicit)
      : catalogPrice;
  }

  // Running-account buyers get the installment toggle pre-armed; a type that forbids credit clears it.
  useEffect(() => {
    if (!customerBehavior.credit_allowed) setCreditMode(false);
    else if (activeType === 'credit' || activeType === 'sub_dealer') setCreditMode(true);
  }, [customerId, activeType]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (customerBehavior.delivery_required && dispatchFee === '') {
      setDispatchFee(String(settings.dispatch_fee_default ?? 0));
    }
  }, [customerId, posTypeOverride]); // eslint-disable-line react-hooks/exhaustive-deps

  // The buyer's saved address is where the parcel has to land, so carry it in rather than
  // make the cashier retype it in front of a queue.
  useEffect(() => {
    if (!showDispatch) return;
    setDeliveryAddress((current) => current || activeCustomer?.delivery_address || '');
  }, [customerId, posTypeOverride, showDispatch]); // eslint-disable-line react-hooks/exhaustive-deps

  // Re-price untouched cart lines when the attached customer changes the expected tier.
  useEffect(() => {
    setCart((current) => {
      let changed = false;
      const next = current.map((row) => {
        if (!row.tier_priced && row.unit_price !== row.catalog_price) return row;
        const target = priceTier === 'wholesale'
          ? wholesalePrice(row.cost_price, row.catalog_price, wholesaleMargin, row.wholesale_price)
          : row.catalog_price;
        if (target === row.unit_price && !row.tier_priced) return row;
        changed = true;
        return { ...row, unit_price: target, tier_priced: target !== row.catalog_price };
      });
      return changed ? next : current;
    });
  }, [priceTier, wholesaleMargin]);

  const dispatchFeeValue = customerBehavior.delivery_required ? round2(Number(dispatchFee) || 0) : 0;
  // Same helper checkoutSale runs, so the preview on screen is the figure that gets persisted.
  const totals = useMemo(
    () => computeTotals(cart, discountType, Number(discountValue) || 0, dispatchFeeValue),
    [cart, discountType, discountValue, dispatchFeeValue],
  );
  const { subtotal, discountAmount, total } = totals;
  const paid = sumMoney(payments.map((p) => p.amount));
  const tradeInValue = sumMoney(tradeIns.map((t) => t.agreed_value));
  const remaining = amountDue(total, paid, tradeInValue);
  const change = changeDue(total, paid, tradeInValue);
  const overCreditLimit = creditMode && creditLimit > 0 && remaining > creditHeadroom;

  // What the rider owes the till on return is exactly what the buyer still has not paid here.
  function togglePod() {
    const next = !podOn;
    setPodOn(next);
    setPodAmount(next ? String(round2(remaining)) : '');
  }

  function addToCart(item: Omit<CartRow, 'cart_key'>) {
    const duplicate = cart.some((c) => c.type === 'serialized' && c.entity_id === item.entity_id);
    if (item.type === 'serialized' && duplicate) {
      toast('error', 'This device is already in the cart');
      return;
    }
    const suggested = suggestedUnitPrice(item.cost_price, item.catalog_price, item.wholesale_price);
    const priced: Omit<CartRow, 'cart_key'> = {
      ...item,
      unit_price: suggested,
      tier_priced: suggested !== item.catalog_price,
    };
    setCart((current) => {
      if (priced.type === 'accessory') {
        const existing = current.find((c) => c.entity_id === priced.entity_id && c.type === 'accessory');
        if (existing) {
          return current.map((c) => (c.entity_id === priced.entity_id ? { ...c, qty: c.qty + 1 } : c));
        }
      }
      return [...current, { ...priced, cart_key: `${priced.type}:${priced.entity_id}` }];
    });
    setQuery('');
    searchRef.current?.focus();
  }

  function addTradeIn(detail: TradeInDetail) {
    const serialKey = detail.imei_1.toLowerCase();
    const inCart = cart.some(
      (item) => item.type === 'serialized' && item.serial_or_sku.toLowerCase() === serialKey,
    );
    if (inCart) {
      toast('error', 'This IMEI is already in the cart');
      return;
    }
    const alreadyTraded = tradeIns.some((t) => t.imei_1.toLowerCase() === serialKey);
    if (alreadyTraded) {
      toast('error', 'This IMEI is already in the trade-in list');
      return;
    }
    setTradeIns((current) => [...current, detail]);
  }

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'F2') {
        event.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
      } else if (event.key === 'F4') {
        event.preventDefault();
        setShowTradeIn(true);
      } else if (event.key === 'F8') {
        event.preventDefault();
        void completeSaleRef.current();
      } else if (event.key === 'Escape' && showCartSheet) {
        event.preventDefault();
        setShowCartSheet(false);
      } else if (event.key === 'Escape' && receiptSale) {
        event.preventDefault();
        setReceiptSale(null);
        setReceiptCredit(undefined);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [receiptSale, showCartSheet]);

  const completeSaleRef = useRef(completeSale);
  completeSaleRef.current = completeSale;

  function handleSearchEnter(event: React.KeyboardEvent) {
    if (event.key !== 'Enter' || !q) return;
    event.preventDefault();
    // Exact scanner matches take priority: barcode / IMEI / serial.
    const exactProduct = productResults?.find(
      (p) => p.barcode?.toLowerCase() === q || p.sku.toLowerCase() === q,
    );
    const exactUnit = unitResults?.find(
      (u) => u.imei_1.toLowerCase() === q || (u.imei_2 ?? '').toLowerCase() === q || (u.serial_number ?? '').toLowerCase() === q,
    );
    if (exactUnit) {
      addToCart({
        type: 'serialized',
        entity_id: exactUnit.id,
        name: `${exactUnit.brand} ${exactUnit.model}`,
        serial_or_sku: exactUnit.imei_1 || exactUnit.serial_number || '',
        qty: 1,
        unit_price: exactUnit.selling_price,
        cost_price: exactUnit.cost_price,
        warranty_months: exactUnit.warranty_months,
        catalog_price: exactUnit.selling_price,
      });
    } else if (exactProduct) {
      addToCart({
        type: 'accessory',
        entity_id: exactProduct.id,
        name: exactProduct.name,
        serial_or_sku: exactProduct.sku,
        qty: 1,
        unit_price: exactProduct.selling_price,
        cost_price: exactProduct.cost_price,
        catalog_price: exactProduct.selling_price,
        wholesale_price: exactProduct.wholesale_price,
      });
    } else if (unitResults && unitResults.length > 0) {
      const unit = unitResults[0];
      addToCart({
        type: 'serialized',
        entity_id: unit.id,
        name: `${unit.brand} ${unit.model}`,
        serial_or_sku: unit.imei_1 || unit.serial_number || '',
        qty: 1,
        unit_price: unit.selling_price,
        cost_price: unit.cost_price,
        warranty_months: unit.warranty_months,
        catalog_price: unit.selling_price,
      });
    } else if (productResults && productResults.length > 0) {
      const product = productResults[0];
      addToCart({
        type: 'accessory',
        entity_id: product.id,
        name: product.name,
        serial_or_sku: product.sku,
        qty: 1,
        unit_price: product.selling_price,
        cost_price: product.cost_price,
        catalog_price: product.selling_price,
        wholesale_price: product.wholesale_price,
      });
    }
  }

  function addPayment() {
    const amount = Number(paymentAmount) || remaining;
    if (amount <= 0) return;
    setPayments((current) => [...current, { method: paymentMethod, amount: round2(amount) }]);
    setPaymentAmount('');
  }

  async function completeSale(approval?: ManagerApproval) {
    if (cart.length === 0) return;
    if (creditMode) {
      if (!customerName.trim() || !customerPhone.trim()) {
        alert('Credit sales require a customer name and phone number');
        return;
      }
    } else if (remaining > 0) {
      alert(`Payment is short by ${formatCurrency(remaining, settings)}`);
      return;
    }
    if (overCreditLimit) {
      const overBy = round2(remaining - creditHeadroom);
      const proceed = window.confirm(
        `${customerName || 'This customer'} exceeds their ${formatCurrency(
          creditLimit,
          settings,
        )} credit limit by ${formatCurrency(overBy, settings)}. Continue with this credit sale?`,
      );
      if (!proceed) return;
    }
    if (!approval) {
      const discountPct =
        discountType === 'percent'
          ? Number(discountValue) || 0
          : subtotal > 0
            ? (discountAmount / subtotal) * 100
            : 0;
      const limit = settings.max_cashier_discount_pct;
      const belowCost = cart.filter((item) => item.unit_price < item.cost_price);
      const reasons: string[] = [];
      if (limit !== null && limit !== undefined && discountPct > limit) {
        reasons.push(`discount of ${round2(discountPct)}% exceeds the ${limit}% cashier limit`);
      }
      if (belowCost.length > 0) {
        reasons.push(`${belowCost.length} item${belowCost.length === 1 ? '' : 's'} priced below cost`);
      }
      if (reasons.length > 0) {
        if (user!.role === 'cashier') {
          setOverrideReason(reasons.join(' and '));
          return;
        }
        // Managers/admins self-authorize; the audit trail records their name below.
        approval = { managerId: user!.id, managerName: user!.display_name };
      }
    }
    try {
      const sale = await checkoutSale({
        items: cart.map(
          ({
            cart_key: _cartKey,
            catalog_price: _catalogPrice,
            wholesale_price: _wholesalePrice,
            tier_priced: _tierPriced,
            ...item
          }) => item,
        ),
        discountType,
        discountValue: Number(discountValue) || 0,
        payments: payments.map((p) => ({ ...p })),
        tradeIns,
        customerId: customerId || undefined,
        customerName: customerName || undefined,
        customerPhone: customerPhone || undefined,
        soldBy: user!.id,
        soldByName: user!.display_name,
        branchId: settings.branch_id,
        customerType: activeType,
        priceTier,
        dispatchFee: dispatchFeeValue,
        ...(showDispatch
          ? {
              delivery: {
                riderId: riderId || undefined,
                riderName: selectedRider?.name,
                riderPhone: selectedRider?.phone,
                deliveryAddress: deliveryAddress.trim() || undefined,
                paymentOnDelivery: podOn,
                ...(podOn && podAmount.trim() !== '' ? { podAmountDue: round2(Number(podAmount) || 0) } : {}),
              },
            }
          : {}),
        ...(creditMode ? { credit: { installmentPlan, dueDate } } : {}),
      });
      setReceiptSale(sale);
      setReceiptCredit(creditMode && sale.credit_account_id ? await db.credit_accounts.get(sale.credit_account_id) : undefined);
      // Append-only audit entries for actions the server cannot see locally.
      const overridden = cart.filter(
        (item) => Math.abs(item.unit_price - item.catalog_price) > 0.004,
      );
      for (const item of overridden) {
        await logAudit({
          action: 'price_override',
          entity_type: 'sale',
          entity_id: sale.id,
          after: {
            name: item.name,
            serial_or_sku: item.serial_or_sku,
            catalog_price: item.catalog_price,
            charged_price: item.unit_price,
            ...(approval
              ? { approved_by: approval.managerName, approved_by_id: approval.managerId }
              : {}),
          },
          actorId: user!.id,
          actorName: user!.display_name,
        });
      }
      if (discountAmount > 0) {
        await logAudit({
          action: 'manual_discount',
          entity_type: 'sale',
          entity_id: sale.id,
          after: {
            discount_type: discountType,
            discount_value: Number(discountValue) || 0,
            discount_amount: discountAmount,
            ...(approval
              ? { approved_by: approval.managerName, approved_by_id: approval.managerId }
              : {}),
          },
          actorId: user!.id,
          actorName: user!.display_name,
        });
      }
      if (creditMode) {
        await logAudit({
          action: 'credit_sale_created',
          entity_type: 'credit_account',
          entity_id: sale.credit_account_id ?? '',
          after: {
            receipt_no: sale.receipt_no,
            installment_plan: installmentPlan,
            due_date: dueDate,
            remaining_balance: remaining,
          },
          actorId: user!.id,
          actorName: user!.display_name,
        });
      }
      const accessoryIds = cart.filter((item) => item.type === 'accessory').map((item) => item.entity_id);
      if (accessoryIds.length > 0) {
        const touched = await db.products.bulkGet(accessoryIds);
        const flagged = touched.filter(
          (product): product is NonNullable<typeof product> =>
            product !== undefined && product.quantity_on_hand <= product.reorder_level,
        );
        if (flagged.length > 0) {
          toast(
            'warning',
            `Low stock: ${flagged.map((product) => `${product.name} (${product.quantity_on_hand} left)`).join(', ')}`,
          );
        }
      }
      setCart([]);
      setDiscountType('none');
      setDiscountValue('');
      setCustomerId('');
      setCustomerName('');
      setCustomerPhone('');
      setPosTypeOverride('');
      setPayments([]);
      setPaymentAmount('');
      setTradeIns([]);
      setCreditMode(false);
      setDispatchFee('');
      setRiderId('');
      setDeliveryAddress('');
      setPodOn(false);
      setPodAmount('');
      setDispatchOverride(false);
    } catch (error) {
      alert(error instanceof Error ? error.message : 'Could not complete sale');
    }
  }

  const cartCardNode = (
    <div className="card p-3.5 lg:flex lg:min-h-0 lg:flex-col">
      <h2 className="mb-2.5 text-sm font-semibold text-slate-200">Cart ({cart.length})</h2>
      {cart.length === 0 ? (
        <p className="rounded-lg border border-dashed border-navy-600 px-4 py-6 text-center text-xs text-slate-500">
          Cart is empty — scan an item or search above.
        </p>
      ) : (
        <div className="max-h-44 overflow-auto [@media(min-height:840px)]:max-h-64 lg:max-h-none lg:min-h-0 lg:flex-1">
          <table className="w-full [&_td]:px-2 [&_td]:py-1 [&_th]:px-2 [&_th]:py-1" style={{ minWidth: '400px' }}>
            <thead>
              <tr>
                <th className="th">Item</th>
                <th className="th">Qty</th>
                <th className="th text-right">Price</th>
                <th className="th text-right">Line</th>
                <th className="th" />
              </tr>
            </thead>
            <tbody>
              {cart.map((item) => (
                <tr key={item.cart_key}>
                  <td className="td">
                    <div className="flex items-start gap-2">
                      {item.type === 'accessory' && (
                        <ItemImage
                          name={item.name}
                          category={productPhotos.get(item.entity_id)?.category}
                          imageUrl={productPhotos.get(item.entity_id)?.image_url}
                          className="h-7 w-7"
                        />
                      )}
                      <div className="max-w-[150px] truncate font-medium text-slate-200">{item.name}</div>
                    </div>
                    {item.tier_priced && (
                      <div className="mt-0.5 flex items-center gap-1">
                        <span className="badge bg-emerald-500/15 text-emerald-300">Wholesale</span>
                        <span className="text-[10px] text-slate-500 line-through">
                          {formatCurrency(item.catalog_price, settings)}
                        </span>
                      </div>
                    )}
                    <div className="max-w-[150px] truncate font-mono text-[10px] text-slate-500">
                      {item.type === 'serialized' ? `IMEI/SN ${item.serial_or_sku}` : `SKU ${item.serial_or_sku}`}
                    </div>
                  </td>
                  <td className="td">
                    {item.type === 'accessory' ? (
                      <div className="flex items-center gap-1">
                        <button
                          className="btn-ghost !p-1"
                          onClick={() =>
                            setCart((c) =>
                              c.map((row) =>
                                row.cart_key === item.cart_key
                                  ? { ...row, qty: Math.max(1, row.qty - 1) }
                                  : row,
                              ),
                            )
                          }
                        >
                          <Minus className="h-3.5 w-3.5" />
                        </button>
                        <span className="w-6 text-center text-sm">{item.qty}</span>
                        <button
                          className="btn-ghost !p-1"
                          onClick={() =>
                            setCart((c) =>
                              c.map((row) =>
                                row.cart_key === item.cart_key ? { ...row, qty: row.qty + 1 } : row,
                              ),
                            )
                          }
                        >
                          <Plus className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ) : (
                      <span className="text-sm text-slate-400">1</span>
                    )}
                  </td>
                  <td className="td text-right">
                    <input
                      type="number"
                      min={0}
                      step={0.01}
                      title="Price override"
                      className="input !w-24 !py-1 text-right text-sm"
                      value={item.unit_price}
                      onChange={(e) =>
                        setCart((c) =>
                          c.map((row) =>
                            row.cart_key === item.cart_key ? { ...row, unit_price: Number(e.target.value) || 0 } : row,
                          ),
                        )
                      }
                    />
                  </td>
                  <td className="td text-right font-semibold">
                    {formatCurrency(item.unit_price * item.qty, settings)}
                  </td>
                  <td className="td text-right">
                    <button
                      className="btn-ghost !p-1 text-red-400 hover:text-red-300"
                      onClick={() => setCart((c) => c.filter((row) => row.cart_key !== item.cart_key))}
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="mt-3 space-y-2 border-t border-navy-700 pt-3">
        <div className="grid w-full grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="min-w-0">
            <label className="label" htmlFor="pos-discount-type">
              Discount type
            </label>
            <select
              id="pos-discount-type"
              className="input"
              value={discountType}
              onChange={(e) => setDiscountType(e.target.value as typeof discountType)}
            >
              <option value="none">None</option>
              <option value="fixed">Fixed ({symbol})</option>
              <option value="percent">Percent (%)</option>
            </select>
          </div>
          <div className="min-w-0">
            <label className="label" htmlFor="pos-customer-type">
              Customer type
            </label>
            <select
              id="pos-customer-type"
              className="input"
              value={activeType}
              title={customerTypeDef(activeType)?.hint}
              onChange={(e) => setPosTypeOverride(e.target.value as CustomerType)}
            >
              {customerTypeOptions.map((def) => (
                <option key={def.value} value={def.value}>
                  {def.pos_label}
                </option>
              ))}
            </select>
          </div>
        </div>
        {discountType !== 'none' && (
          <div className="flex items-center gap-2">
            <label className="label !mb-0 whitespace-nowrap" htmlFor="pos-discount-value">
              {discountType === 'fixed' ? `Amount (${symbol})` : 'Percent (%)'}
            </label>
            <input
              id="pos-discount-value"
              type="number"
              min={0}
              step={discountType === 'percent' ? 1 : 0.01}
              className="input !w-28"
              value={discountValue}
              onChange={(e) => setDiscountValue(e.target.value)}
            />
          </div>
        )}
        <div>
          <label className="label">Customer</label>
          <div className="flex w-full items-end gap-2">
            <CustomerPicker
              value={customerId}
              name={customerName}
              types={visibleCustomerTypes}
              onChange={(id, name, phone) => {
                setCustomerId(id);
                setCustomerName(name);
                setCustomerPhone(phone);
                setPosTypeOverride('');
              }}
            />
            <button
              className="btn-secondary shrink-0 !px-3"
              title="New customer"
              onClick={() => {
                setNewCustomerType(activeType);
                setShowCustomerModal(true);
              }}
            >
              <UserIcon className="h-4 w-4" />
            </button>
          </div>
        </div>
        {customerBehavior.invoice_required ? (
          <p className="flex items-center gap-1.5 rounded-lg border border-violet-500/40 bg-violet-500/10 px-1.5 py-0.5 text-[10px] leading-snug text-violet-300">
            <Building2 className="h-3.5 w-3.5 shrink-0" />
            <span className="min-w-0 truncate" title={customerTypeDef(activeType)?.hint}>
              A4 invoice with tax + bank details
              {activeCustomer?.company_name ? ` · billed to ${activeCustomer.company_name}` : ''}
            </span>
          </p>
        ) : (
          activeType !== 'walk_in' &&
          !customerBehavior.delivery_required &&
          !creditMode && (
            <p className="truncate text-[10px] leading-snug text-slate-500" title={customerTypeDef(activeType)?.hint}>
              {customerTypeDef(activeType)?.hint}
            </p>
          )
        )}
        {customerBehavior.delivery_required && (
          <div className="flex items-center justify-between gap-2 rounded-lg border border-sky-500/40 bg-sky-500/10 px-1.5 py-1 text-[11px]">
            <span
              className="inline-flex min-w-0 items-center gap-1.5 font-semibold text-sky-300"
              title={activeCustomer?.delivery_address || 'No saved delivery address — add it on the customer.'}
            >
              <Truck className="h-3.5 w-3.5 shrink-0" />
              <span className="min-w-0 truncate font-normal text-slate-300">
                {activeCustomer?.delivery_address || 'No saved delivery address'}
              </span>
            </span>
            <span className="flex shrink-0 items-center gap-1.5">
              <span className="text-[10px] uppercase tracking-wide text-slate-400">Dispatch</span>
              <input
                className="input !w-20 !py-1 text-right text-sm"
                type="number"
                min={0}
                step={0.01}
                value={dispatchFee}
                onChange={(e) => setDispatchFee(e.target.value)}
                placeholder="0"
                aria-label="Dispatch fee"
              />
            </span>
          </div>
        )}
        {!customerBehavior.delivery_required && (
          <button
            className={`inline-flex w-fit items-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] transition-colors ${
              dispatchOverride
                ? 'border-sky-500/60 bg-sky-500/15 text-sky-300'
                : 'border-navy-600 bg-navy-800 text-slate-400 hover:text-slate-200'
            }`}
            onClick={() => setDispatchOverride((value) => !value)}
          >
            <Bike className="h-3.5 w-3.5" />
            {dispatchOverride ? 'Dispatch rider required' : 'Requires Dispatch Rider'}
          </button>
        )}
        {showDispatch && (
          <div className="space-y-1.5 rounded-lg border border-sky-500/40 bg-sky-500/10 px-2 py-2">
            <div className="flex items-center gap-2">
              <select
                className="input min-w-0 flex-1 !py-1.5 text-sm"
                value={riderId}
                onChange={(e) => setRiderId(e.target.value)}
                aria-label="Dispatch rider"
              >
                <option value="">
                  {activeRiders.length === 0 ? 'No riders registered yet' : '— Select rider —'}
                </option>
                {activeRiders.map((rider) => (
                  <option key={rider.id} value={rider.id}>
                    {rider.name}
                    {rider.company_or_plate ? ` · ${rider.company_or_plate}` : ''} · {rider.phone}
                  </option>
                ))}
              </select>
              <button
                className="btn-secondary shrink-0 !px-2.5 !py-1.5"
                title="Add a rider"
                onClick={() => setShowRiderModal(true)}
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
            </div>
            <input
              className="input !py-1.5 text-sm"
              value={deliveryAddress}
              onChange={(e) => setDeliveryAddress(e.target.value)}
              placeholder="Delivery address"
              aria-label="Delivery address"
            />
            <div className="flex flex-wrap items-center gap-2">
              <button
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] transition-colors ${
                  podOn
                    ? 'border-amber-500/60 bg-amber-500/15 text-amber-300'
                    : 'border-navy-600 bg-navy-800 text-slate-400 hover:text-slate-200'
                }`}
                onClick={togglePod}
              >
                <Banknote className="h-3.5 w-3.5" />
                Payment on Delivery
              </button>
              {podOn && (
                <span className="flex items-center gap-1.5">
                  <span className="text-[10px] uppercase tracking-wide text-slate-400">Collect</span>
                  <input
                    className="input !w-28 !py-1.5 text-right text-sm"
                    type="number"
                    min={0}
                    step={0.01}
                    value={podAmount}
                    onChange={(e) => setPodAmount(e.target.value)}
                    aria-label="POD amount due"
                  />
                </span>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );

  const paymentCardNode = (
    <div className="card p-3.5">
      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-[13px] font-semibold text-slate-200">Payment</h2>
        <div className="flex items-center gap-1.5">
          <button
            className={`btn-secondary !px-2.5 !py-1 text-[11px] ${creditMode ? '!border-emerald-600 !bg-emerald-600/30 !text-emerald-300' : ''}`}
            onClick={() => setCreditMode((v) => !v)}
          >
            <CreditCard className="h-3.5 w-3.5" /> Credit / Installment
          </button>
          <button className="btn-secondary !px-2.5 !py-1 text-[11px]" onClick={() => setShowTradeIn(true)}>
            <Repeat className="h-3.5 w-3.5" /> Trade-In / Swap <Kbd>F4</Kbd>
          </button>
        </div>
      </div>
      <div className="space-y-1 text-[13px]">
        <div className="flex justify-between text-slate-400">
          <span>Subtotal</span>
          <span>{formatCurrency(subtotal, settings)}</span>
        </div>
        {discountAmount > 0 && (
          <div className="flex justify-between text-amber-300">
            <span>Discount</span>
            <span>-{formatCurrency(discountAmount, settings)}</span>
          </div>
        )}
        <div className="flex justify-between text-base font-bold text-slate-100">
          <span>Total</span>
          <span>{formatCurrency(total, settings)}</span>
        </div>
        {tradeInValue > 0 && (
          <div className="flex justify-between text-emerald-300">
            <span>Trade-In Credit</span>
            <span>-{formatCurrency(tradeInValue, settings)}</span>
          </div>
        )}
        <div className="flex justify-between text-emerald-300">
          <span>{creditMode ? 'Down payment' : 'Paid'}</span>
          <span>{formatCurrency(paid, settings)}</span>
        </div>
        {change > 0 ? (
          <div className="flex justify-between text-base font-bold text-amber-300">
            <span>Change Due</span>
            <span>{formatCurrency(change, settings)}</span>
          </div>
        ) : (
          <div className={`flex justify-between ${remaining > 0 ? 'text-red-300' : 'text-emerald-300'}`}>
            <span>{creditMode ? 'Balance to finance' : 'Remaining'}</span>
            <span>{formatCurrency(remaining, settings)}</span>
          </div>
        )}
      </div>

      {creditMode && (
        <div
          className="mt-2 flex flex-wrap items-center gap-1.5 rounded-lg border border-emerald-700/50 bg-emerald-900/20 p-1"
          title="Installment terms — payments added below are the down payment"
        >
          <select
            aria-label="Installment plan"
            className="input min-w-[86px] flex-1 !py-1.5 text-sm"
            value={installmentPlan}
            onChange={(e) => setInstallmentPlan(e.target.value as InstallmentPlan)}
          >
            <option value="Custom">Custom</option>
            <option value="Weekly">Weekly</option>
            <option value="Bi-Weekly">Bi-weekly</option>
            <option value="Monthly">Monthly</option>
          </select>
          <input
            aria-label="First due date"
            type="date"
            className="input min-w-[112px] flex-[1.2] !py-1.5 text-sm"
            value={dueDate}
            onChange={(e) => setDueDate(e.target.value)}
          />
          {!activeCustomer?.phone?.trim() && (
            <input
              className="input min-w-[96px] flex-1 !py-1.5 text-sm"
              placeholder="Phone req."
              aria-label="Customer phone (required for credit)"
              value={customerPhone}
              onChange={(e) => setCustomerPhone(e.target.value)}
            />
          )}
          {creditLimit > 0 && (
            <p className={`basis-full text-[10px] leading-snug ${overCreditLimit ? 'font-semibold text-red-300' : 'text-slate-500'}`}>
              Limit {formatCurrency(creditLimit, settings)} · outstanding {formatCurrency(outstandingCredit, settings)} ·
              available {formatCurrency(Math.max(creditHeadroom, 0), settings)}
              {overCreditLimit && ` — this sale exceeds it by ${formatCurrency(remaining - creditHeadroom, settings)}`}
            </p>
          )}
        </div>
      )}

      {payments.length > 0 && (
        <div className="mt-2 space-y-1.5">
          {payments.map((payment, index) => (
            <div key={index} className="flex items-center justify-between rounded-lg bg-navy-800 px-2.5 py-1.5 text-[13px]">
              <span className="text-slate-300">{payment.method}</span>
              <span className="font-semibold">{formatCurrency(payment.amount, settings)}</span>
              <button
                className="btn-ghost !p-1 text-red-400"
                onClick={() => setPayments((current) => current.filter((_, i) => i !== index))}
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}

      {tradeIns.length > 0 && (
        <div className="mt-2.5 space-y-1.5">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-400">Traded-in devices</h3>
          {tradeIns.map((t) => (
            <div key={t.unit_id} className="flex items-center justify-between rounded-lg bg-navy-800 px-2.5 py-1.5 text-[13px]">
              <span className="text-slate-300">
                {t.brand} {t.model}
                <span className="ml-1.5 font-mono text-[10px] text-emerald-400">{t.imei_1}</span>
              </span>
              <span className="font-semibold">{formatCurrency(t.agreed_value, settings)}</span>
              <button
                className="btn-ghost !p-1 text-red-400"
                onClick={() => setTradeIns((current) => current.filter((row) => row.unit_id !== t.unit_id))}
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}

      <div className="mt-2 flex gap-2">
        <select className="input w-28 shrink-0 sm:w-40" value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value as PaymentMethod)}>
          <option value="Cash">Cash</option>
          <option value="Bank Transfer">Bank Transfer</option>
          <option value="POS Card">POS Card</option>
        </select>
        <input
          type="number"
          min={0}
          step={0.01}
          className="input min-w-0 flex-1"
          placeholder={remaining > 0 ? formatCurrency(remaining, settings) : 'Amount'}
          value={paymentAmount}
          onChange={(e) => setPaymentAmount(e.target.value)}
        />
        <button className="btn-secondary shrink-0" onClick={addPayment}>
          Add
        </button>
      </div>
      {remaining > 0 && !creditMode && (
        <button
          className="btn-ghost mt-1.5 w-full text-[11px] text-emerald-400"
          onClick={() => setPayments((c) => [...c, { method: paymentMethod, amount: round2(remaining) }])}
        >
          Fill remaining with {paymentMethod}
        </button>
      )}
    </div>
  );

  const completeButton = (
    <button
      className="btn-primary w-full py-2.5 text-[15px]"
      disabled={cart.length === 0}
      onClick={() => {
        setShowCartSheet(false);
        void completeSale();
      }}
    >
      {creditMode ? 'Complete Credit Sale' : 'Complete Sale'} {total > 0 && `— ${formatCurrency(total, settings)}`}
      <Kbd className="!border-navy-950/40 !bg-navy-950/20 !text-navy-950">F8</Kbd>
    </button>
  );

  const tipsCardNode = (
    <div className="card flex items-center gap-2 p-2 text-[10px] leading-none text-slate-500">
      <ScanBarcode className="h-3.5 w-3.5 shrink-0 text-slate-400" />
      <span
        className="min-w-0 flex-1 truncate"
        title="Scanners type straight into the search box. Works offline, syncs online."
      >
        Scanner → search box · offline-first
      </span>
      <span className="flex shrink-0 items-center gap-1.5">
        <span className="inline-flex items-center gap-1">
          <Kbd>F2</Kbd> search
        </span>
        <span className="inline-flex items-center gap-1">
          <Kbd>F4</Kbd> swap
        </span>
        <span className="inline-flex items-center gap-1">
          <Kbd>F8</Kbd> sale
        </span>
        <Kbd>Esc</Kbd>
      </span>
    </div>
  );

  return (
    <div className="pb-24 lg:pb-0">
      <div className="lg:flex lg:items-start lg:gap-6">
        <div className="min-w-0 flex-1 space-y-4">
        <div className="card sticky top-[57px] z-20 p-4 lg:static">
          <div className="relative">
            <ScanBarcode className="pointer-events-none absolute left-3 top-3 h-5 w-5 text-emerald-400" />
            <input
              ref={searchRef}
              className="input py-3 pl-10 pr-14 text-base"
              placeholder="Scan barcode / IMEI / serial, or type to search…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={handleSearchEnter}
            />
            <Kbd className="absolute right-3 top-3">F2</Kbd>
          </div>
          {q.length >= 2 && (
            <div className="mt-2 max-h-64 space-y-1 overflow-y-auto">
              {unitResults?.map((unit) => (
                <button
                  key={unit.id}
                  className="flex w-full items-center justify-between rounded-lg px-3 py-2 text-left hover:bg-navy-800"
                  onClick={() =>
                    addToCart({
                      type: 'serialized',
                      entity_id: unit.id,
                      name: `${unit.brand} ${unit.model}`,
                      serial_or_sku: unit.imei_1 || unit.serial_number || '',
                      qty: 1,
                      unit_price: unit.selling_price,
                      cost_price: unit.cost_price,
                      warranty_months: unit.warranty_months,
                      catalog_price: unit.selling_price,
                    })
                  }
                >
                  <span className="text-sm text-slate-200">
                    {unit.brand} {unit.model}
                    <span className="ml-2 font-mono text-xs text-emerald-400">{unit.imei_1 || unit.serial_number}</span>
                  </span>
                  <span className="text-sm font-semibold text-slate-300">{formatCurrency(unit.selling_price, settings)}</span>
                </button>
              ))}
              {productResults?.map((product) => (
                <button
                  key={product.id}
                  className="flex w-full items-center justify-between rounded-lg px-3 py-2 text-left hover:bg-navy-800"
                  onClick={() =>
                    addToCart({
                      type: 'accessory',
                      entity_id: product.id,
                      name: product.name,
                      serial_or_sku: product.sku,
                      qty: 1,
                      unit_price: product.selling_price,
                      cost_price: product.cost_price,
                      catalog_price: product.selling_price,
                      wholesale_price: product.wholesale_price,
                    })
                  }
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    <ItemImage
                      name={product.name}
                      category={product.category}
                      imageUrl={product.image_url}
                      className="h-8 w-8"
                    />
                    <span className="truncate text-sm text-slate-200">
                      {product.name}
                      <span className="ml-2 font-mono text-xs text-sky-400">{product.sku}</span>
                    </span>
                  </span>
                  <span className="text-sm font-semibold text-slate-300">
                    {formatCurrency(product.selling_price, settings)}
                    <span className="ml-2 text-[10px] text-slate-500">{product.quantity_on_hand} in stock</span>
                  </span>
                </button>
              ))}
              {q.length >= 2 && unitResults?.length === 0 && productResults?.length === 0 && (
                <p className="px-3 py-2 text-xs text-slate-500">No in-stock items match “{query}”.</p>
              )}
            </div>
          )}
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <div className="flex min-w-0 flex-1 flex-wrap gap-2 sm:flex-nowrap sm:overflow-x-auto sm:whitespace-nowrap sm:no-scrollbar">
              {browseTabs.map((tab) => {
                const count = inStockOnly ? tab.in_stock : tab.total;
                const active = browseCategory === tab.key;
                return (
                  <button
                    key={tab.key}
                    onClick={() => setBrowseCategory(tab.key)}
                    className={`badge min-h-[40px] shrink-0 border px-3 text-xs transition-colors ${
                      active
                        ? 'border-emerald-500 bg-emerald-500/15 text-emerald-300'
                        : 'border-navy-600 bg-navy-800 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {tab.label}
                    <span className={active ? 'text-emerald-400/80' : 'text-slate-500'}>({count})</span>
                  </button>
                );
              })}
            </div>
            <button
              onClick={() => setInStockOnly((v) => !v)}
              className={`badge min-h-[40px] shrink-0 border px-3 text-xs transition-colors ${
                inStockOnly
                  ? 'border-emerald-500 bg-emerald-500/15 text-emerald-300'
                  : 'border-navy-600 bg-navy-800 text-slate-400 hover:text-slate-200'
              }`}
              title="Show categories even when everything is sold out"
            >
              <Package className="h-3.5 w-3.5" /> In Stock Only
            </button>
          </div>
        </div>

        {q.length < 2 && (
          <div className="card p-4">
            <div className="mb-3 flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-slate-200">
                {browseCategory === 'Devices'
                  ? inStockOnly
                    ? 'Devices in stock'
                    : 'All devices'
                  : browseCategory === 'All'
                    ? 'Browse products'
                    : browseCategory}
              </h2>
              <span className="text-[11px] text-slate-500">
                {browseCells.products.length + browseCells.units.length} shown
              </span>
            </div>
            {browseCells.products.length === 0 && browseCells.units.length === 0 ? (
              <p className="rounded-lg border border-dashed border-navy-600 px-4 py-8 text-center text-xs text-slate-500">
                {inStockOnly
                  ? 'Nothing in stock here — turn off In Stock Only, or scan or search for an item instead.'
                  : 'No stock records in this category yet — add it from Inventory.'}
              </p>
            ) : (
              <>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3">
                  {browseCells.units.map((unit) => (
                    <div key={unit.id} className="card flex flex-col gap-2 border-navy-600 p-3">
                      <div className="min-w-0">
                        <div className="truncate text-sm font-semibold text-slate-200">
                          {unit.brand} {unit.model}
                        </div>
                        <div className="mt-0.5 flex items-center justify-between gap-2">
                          <span className="truncate font-mono text-[10px] text-emerald-400">
                            {unit.imei_1 || unit.serial_number}
                          </span>
                          <span className="shrink-0 rounded-full bg-navy-800 px-1.5 py-0.5 text-[9px] font-semibold text-slate-400">
                            {unit.condition}
                          </span>
                        </div>
                      </div>
                      <div className="mt-auto flex items-center justify-between gap-2 border-t border-navy-700 pt-2">
                        <span className="text-sm font-bold text-emerald-300">
                          {formatCurrency(unit.selling_price, settings)}
                        </span>
                        <button
                          className="btn-primary !px-3 !py-1.5 text-xs"
                          onClick={() =>
                            addToCart({
                              type: 'serialized',
                              entity_id: unit.id,
                              name: `${unit.brand} ${unit.model}`,
                              serial_or_sku: unit.imei_1 || unit.serial_number || '',
                              qty: 1,
                              unit_price: unit.selling_price,
                              cost_price: unit.cost_price,
                              warranty_months: unit.warranty_months,
                              catalog_price: unit.selling_price,
                            })
                          }
                        >
                          Add
                        </button>
                      </div>
                    </div>
                  ))}
                  {browseCells.products.map((product) => (
                    <div key={product.id} className="card flex flex-col gap-2 border-navy-600 p-3">
                      <div className="flex items-start gap-2.5">
                        <ItemImage
                          name={product.name}
                          category={product.category}
                          imageUrl={product.image_url}
                          className="h-11 w-11"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-sm font-semibold text-slate-200">{product.name}</div>
                          <div className="mt-0.5 flex items-center justify-between gap-2">
                            <span className="truncate font-mono text-[10px] text-sky-400">{product.sku}</span>
                            {product.quantity_on_hand > 0 ? (
                              <span className="shrink-0 text-[10px] text-slate-500">
                                {product.quantity_on_hand} in stock
                              </span>
                            ) : (
                              <span className="badge shrink-0 bg-red-500/15 text-red-300">Out of stock</span>
                            )}
                          </div>
                        </div>
                      </div>
                      <div className="mt-auto flex items-center justify-between gap-2 border-t border-navy-700 pt-2">
                        <span className="text-sm font-bold text-emerald-300">
                          {formatCurrency(product.selling_price, settings)}
                        </span>
                        <button
                          className="btn-primary !px-3 !py-1.5 text-xs"
                          onClick={() =>
                            addToCart({
                              type: 'accessory',
                              entity_id: product.id,
                              name: product.name,
                              serial_or_sku: product.sku,
                              qty: 1,
                              unit_price: product.selling_price,
                              cost_price: product.cost_price,
                              catalog_price: product.selling_price,
                              wholesale_price: product.wholesale_price,
                            })
                          }
                        >
                          Add
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
                {browseCategory === 'Devices' && browseCells.totalUnits > browseCells.units.length && (
                  <p className="mt-3 text-center text-[11px] text-slate-500">
                    Showing the {browseCells.units.length} newest devices — type in the search box to find a specific
                    IMEI.
                  </p>
                )}
              </>
            )}
          </div>
        )}
      </div>

      <div className="sticky top-[65px] hidden max-h-[calc(100dvh-89px)] w-96 shrink-0 flex-col gap-2.5 overflow-y-auto lg:flex xl:w-[420px]">
        {cartCardNode}
        {paymentCardNode}
        <div className="shrink-0">{completeButton}</div>
        <div className="shrink-0">{tipsCardNode}</div>
      </div>
    </div>

    <div className="fixed inset-x-0 bottom-0 z-40 border-t border-navy-700 bg-navy-900/95 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur lg:hidden">
      <button className="btn-primary w-full justify-between py-3" onClick={() => setShowCartSheet(true)}>
        <span>
          {cart.length} {cart.length === 1 ? 'item' : 'items'} • {formatCurrency(total, settings)}
        </span>
        <span className="inline-flex items-center gap-1.5">
          View Cart / Checkout <ChevronUp className="h-4 w-4" />
        </span>
      </button>
    </div>

    {showCartSheet && (
      <div className="fixed inset-0 z-50 lg:hidden">
        <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" onClick={() => setShowCartSheet(false)} />
        <div className="animate-sheet-up absolute inset-x-0 bottom-0 top-10 flex flex-col overflow-hidden rounded-t-2xl border border-b-0 border-navy-600 bg-navy-900 shadow-2xl">
          <div className="flex shrink-0 items-center justify-between border-b border-navy-700 px-4 py-3">
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-slate-100">Cart & Checkout</h2>
              <p className="truncate text-[11px] text-slate-500">
                {cart.length} {cart.length === 1 ? 'item' : 'items'} • {formatCurrency(total, settings)}
              </p>
            </div>
            <button className="btn-ghost !p-2" onClick={() => setShowCartSheet(false)} aria-label="Close cart">
              <X className="h-5 w-5" />
            </button>
          </div>
          <div className="flex-1 flex flex-col gap-2.5 overflow-y-auto p-3 [&>*]:shrink-0">
            {cartCardNode}
            {paymentCardNode}
          </div>
          <div className="shrink-0 border-t border-navy-700 bg-navy-900 p-4">{completeButton}</div>
        </div>
      </div>
    )}
        <CustomerModal
        open={showCustomerModal}
        name={newCustomerName}
        phone={newCustomerPhone}
        type={newCustomerType}
        onName={setNewCustomerName}
        onPhone={setNewCustomerPhone}
        onType={setNewCustomerType}
        onClose={() => setShowCustomerModal(false)}
        onCreated={(customer) => {
          setCustomerId(customer.id);
          setCustomerName(customer.name);
          setCustomerPhone(customer.phone ?? '');
          setPosTypeOverride('');
          setNewCustomerName('');
          setNewCustomerPhone('');
          setNewCustomerType('walk_in');
          setShowCustomerModal(false);
        }}
      />

      <TradeInModal open={showTradeIn} onClose={() => setShowTradeIn(false)} onAdd={addTradeIn} />

      <RiderFormModal
        open={showRiderModal}
        onClose={() => setShowRiderModal(false)}
        onSaved={(rider) => setRiderId(rider.id)}
      />

      <ManagerPinModal
        open={overrideReason !== null}
        reason={overrideReason ?? ''}
        onCancel={() => setOverrideReason(null)}
        onApproved={(approval) => {
          setOverrideReason(null);
          void completeSale(approval);
        }}
      />

      {receiptSale && (
        <ReceiptModal
          sale={receiptSale}
          credit={receiptCredit}
          onClose={() => {
            setReceiptSale(null);
            setReceiptCredit(undefined);
          }}
          autoPrint={settings.print?.auto_print ?? false}
        />
      )}
    </div>
  );
}

interface TradeInModalProps {
  open: boolean;
  onClose: () => void;
  onAdd: (detail: TradeInDetail) => void;
}

function TradeInModal({ open, onClose, onAdd }: TradeInModalProps) {
  const [brand, setBrand] = useState('');
  const [model, setModel] = useState('');
  const [storage, setStorage] = useState('');
  const [color, setColor] = useState('');
  const [imei1, setImei1] = useState('');
  const [serialNumber, setSerialNumber] = useState('');
  const [condition, setCondition] = useState<'Used' | 'Damaged' | 'Open Box'>('Used');
  const [batteryHealth, setBatteryHealth] = useState('');
  const [notes, setNotes] = useState('');
  const [value, setValue] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');

  const valid =
    brand.trim() && model.trim() && imei1.trim() && customerName.trim() && customerPhone.trim() && Number(value) > 0;

  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!valid) return;
    onAdd({
      unit_id: uuid(),
      brand: brand.trim(),
      model: model.trim(),
      storage: storage.trim() || undefined,
      color: color.trim() || undefined,
      imei_1: imei1.trim(),
      serial_number: serialNumber.trim() || undefined,
      condition,
      battery_health_pct: batteryHealth === '' ? null : Number(batteryHealth),
      inspection_notes: notes.trim() || undefined,
      agreed_value: Math.round(Number(value) * 100) / 100,
      customer_name: customerName.trim(),
      customer_phone: customerPhone.trim(),
    });
    setBrand('');
    setModel('');
    setStorage('');
    setColor('');
    setImei1('');
    setSerialNumber('');
    setCondition('Used');
    setBatteryHealth('');
    setNotes('');
    setValue('');
    onClose();
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Trade-In / Swap"
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form="tradein-form" className="btn-primary" disabled={!valid}>
            Add Trade-In
          </button>
        </div>
      }
    >
      <form id="tradein-form" onSubmit={submit}>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label className="label">Customer name *</label>
            <input className="input" value={customerName} onChange={(e) => setCustomerName(e.target.value)} required />
          </div>
          <div>
            <label className="label">Customer phone *</label>
            <input className="input" value={customerPhone} onChange={(e) => setCustomerPhone(e.target.value)} required />
          </div>
          <div>
            <label className="label">Brand *</label>
            <input className="input" value={brand} onChange={(e) => setBrand(e.target.value)} required />
          </div>
          <div>
            <label className="label">Model *</label>
            <input className="input" value={model} onChange={(e) => setModel(e.target.value)} required />
          </div>
          <div>
            <label className="label">Storage</label>
            <input className="input" placeholder="128GB" value={storage} onChange={(e) => setStorage(e.target.value)} />
          </div>
          <div>
            <label className="label">Color</label>
            <input className="input" placeholder="Black" value={color} onChange={(e) => setColor(e.target.value)} />
          </div>
          <div>
            <label className="label">IMEI 1 *</label>
            <input className="input" value={imei1} onChange={(e) => setImei1(e.target.value)} required />
          </div>
          <div>
            <label className="label">Serial number</label>
            <input className="input" value={serialNumber} onChange={(e) => setSerialNumber(e.target.value)} />
          </div>
          <div>
            <label className="label">Condition</label>
            <select
              className="input"
              value={condition}
              onChange={(e) => setCondition(e.target.value as 'Used' | 'Damaged' | 'Open Box')}
            >
              <option value="Used">Used</option>
              <option value="Open Box">Open Box</option>
              <option value="Damaged">Damaged</option>
            </select>
          </div>
          <div>
            <label className="label">Battery health %</label>
            <input
              type="number"
              min={0}
              max={100}
              className="input"
              placeholder="e.g. 87"
              value={batteryHealth}
              onChange={(e) => setBatteryHealth(e.target.value)}
            />
          </div>
          <div className="sm:col-span-2">
            <label className="label">Agreed trade-in value *</label>
            <input
              type="number"
              min={0}
              step={0.01}
              className="input"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              required
            />
          </div>
          <div className="sm:col-span-2">
            <label className="label">Inspection notes</label>
            <textarea
              className="input min-h-[60px]"
              placeholder="Scratches, missing accessories, functional checks…"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
          </div>
        </div>
        <p className="mt-3 text-[11px] text-slate-500">
          The traded-in device enters inventory as “pending check” with cost price = agreed value. A manager approves
          it (and sets the selling price) from Inventory before it can be sold.
        </p>
      </form>
    </Modal>
  );
}

function Kbd({ children, className = '' }: { children: React.ReactNode; className?: string }) {
  return (
    <kbd
      className={`rounded border border-navy-500 bg-navy-700 px-1.5 py-0.5 font-mono text-[10px] leading-none text-slate-300 ${className}`}
    >
      {children}
    </kbd>
  );
}

function ManagerPinModal({
  open,
  reason,
  onCancel,
  onApproved,
}: {
  open: boolean;
  reason: string;
  onCancel: () => void;
  onApproved: (approval: ManagerApproval) => void;
}) {
  const managers = useLiveQuery(
    () => db.users_offline.where('role').anyOf('owner_admin', 'store_manager').toArray(),
    [],
    [],
  );
  const [userId, setUserId] = useState('');
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (open) {
      setPin('');
      setError('');
      setBusy(false);
    }
  }, [open]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const manager = managers?.find((m) => m.id === userId);
    if (!manager) {
      setError('Select a manager or admin');
      return;
    }
    if (!manager.pin_hash) {
      setError('This manager has no offline PIN profile — they must log in online once.');
      return;
    }
    setBusy(true);
    try {
      if (await pinHashMatches(pin, manager.pin_salt, manager.pin_hash)) {
        onApproved({ managerId: manager.id, managerName: manager.display_name || manager.username });
      } else {
        setError('Incorrect PIN');
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open={open}
      onClose={onCancel}
      title="Manager approval required"
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" form="manager-pin-form" className="btn-primary" disabled={busy || !userId || pin.length === 0}>
            {busy ? 'Checking…' : 'Approve Sale'}
          </button>
        </div>
      }
    >
      <form id="manager-pin-form" onSubmit={submit}>
        <p className="text-sm text-slate-300">
          This sale needs manager approval: <span className="font-semibold text-amber-300">{reason}</span>. The
          override is recorded in the audit trail with the approving manager&apos;s name.
        </p>
        <div className="mt-4 space-y-3">
          <div>
            <label className="label">Manager / Admin</label>
            <select className="input" value={userId} onChange={(e) => setUserId(e.target.value)}>
              <option value="">Select…</option>
              {(managers ?? []).map((m) => (
                <option key={m.id} value={m.id}>
                  {m.display_name || m.username} ({m.role.replace('_', ' ')})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="label">PIN</label>
            <input
              type="password"
              inputMode="numeric"
              maxLength={6}
              className="input font-mono"
              value={pin}
              onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
              autoFocus
            />
          </div>
          {error && <p className="text-xs text-red-300">{error}</p>}
        </div>
      </form>
    </Modal>
  );
}

function CustomerPicker({
  value,
  name,
  types,
  onChange,
}: {
  value: string;
  name: string;
  types: CustomerType[];
  onChange: (id: string, name: string, phone: string) => void;
}) {
  const customers = useLiveQuery(() => db.customers.orderBy('name').toArray(), [], []);
  // Types the owner enabled in Settings stay available; a saved customer keeps its own tag either way.
  const visible = new Set(types);
  const options = customers.filter((c) => !c.customer_type || visible.has(c.customer_type));
  return (
    <select
      className="input min-w-0 flex-1"
      value={value}
      onChange={(e) => {
        const customer = customers.find((c) => c.id === e.target.value);
        onChange(customer?.id ?? '', customer?.name ?? '', customer?.phone ?? '');
      }}
    >
      <option value="">{name || 'Guest / Unsaved (optional)'}</option>
      {options.map((customer) => (
        <option key={customer.id} value={customer.id}>
          {customer.name}
          {customer.phone ? ` — ${customer.phone}` : ''}
          {customer.customer_type ? ` · ${customerTypeLabel(customer.customer_type)}` : ''}
        </option>
      ))}
    </select>
  );
}

interface CustomerModalProps {
  open: boolean;
  name: string;
  phone: string;
  type: CustomerType;
  onName: (value: string) => void;
  onPhone: (value: string) => void;
  onType: (value: CustomerType) => void;
  onClose: () => void;
  onCreated: (customer: { id: string; name: string; phone?: string }) => void;
}

function CustomerModal({ open, name, phone, type, onName, onPhone, onType, onClose, onCreated }: CustomerModalProps) {
  const [busy, setBusy] = useState(false);
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    try {
      const customer = await createCustomer({
        name: name.trim(),
        phone: phone.trim() || undefined,
        customer_type: type,
        default_price_tier: customerTypeDef(type)?.price_tier ?? 'retail',
      });
      onCreated(customer);
    } catch (error) {
      alert(error instanceof Error ? error.message : 'Could not create customer');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="New Customer"
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form="pos-customer-form" className="btn-primary" disabled={busy || !name.trim()}>
            {busy ? 'Saving…' : 'Save Customer'}
          </button>
        </div>
      }
    >
      <form id="pos-customer-form" onSubmit={submit}>
        <div className="space-y-3">
          <div>
            <label className="label">Name</label>
            <input className="input" value={name} onChange={(e) => onName(e.target.value)} required autoFocus />
          </div>
          <div>
            <label className="label">Phone</label>
            <input className="input" value={phone} onChange={(e) => onPhone(e.target.value)} />
          </div>
          <div>
            <label className="label">Customer Type</label>
            <select className="input" value={type} onChange={(e) => onType(e.target.value as CustomerType)}>
              {CUSTOMER_TYPES.map((def) => (
                <option key={def.value} value={def.value}>
                  {def.pos_label}
                </option>
              ))}
            </select>
            <p className="mt-1 text-[11px] text-slate-500">{customerTypeDef(type)?.hint}</p>
          </div>
        </div>
      </form>
    </Modal>
  );
}
