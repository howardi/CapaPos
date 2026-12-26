import { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Minus, Plus, Printer, ScanBarcode, Trash2, User as UserIcon, X } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import type { Payment, PaymentMethod, Sale, SaleItem } from '../lib/types';
import { formatDate, formatDateTime, formatMoney, warrantyExpiry } from '../lib/utils';
import { useAuth } from '../context/AuthContext';
import { checkoutSale, createCustomer, db } from '../db/dexie';
import { Modal } from '../components/Modal';

interface ReceiptModalProps {
  sale: Sale;
  onClose: () => void;
}

export function ReceiptModal({ sale, onClose }: ReceiptModalProps) {
  const { settings } = useAuth();
  const [width, setWidth] = useState<'58' | '80'>('58');
  const symbol = settings.currency_symbol;
  const receiptRef = `CapaPOS|${sale.receipt_no}|${sale.total}`;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" onClick={onClose} />
      <div className="relative flex max-h-[92vh] w-full max-w-xl flex-col rounded-xl border border-navy-600 bg-navy-850 shadow-2xl">
        <div className="flex items-center justify-between border-b border-navy-700 px-5 py-3">
          <h2 className="text-sm font-semibold text-slate-100">Receipt {sale.receipt_no}</h2>
          <div className="flex items-center gap-2">
            <div className="flex rounded-lg bg-navy-800 p-0.5">
              <button
                onClick={() => setWidth('58')}
                className={`rounded-md px-2.5 py-1 text-xs ${width === '58' ? 'bg-navy-600 font-semibold text-emerald-300' : 'text-slate-400'}`}
              >
                58mm
              </button>
              <button
                onClick={() => setWidth('80')}
                className={`rounded-md px-2.5 py-1 text-xs ${width === '80' ? 'bg-navy-600 font-semibold text-emerald-300' : 'text-slate-400'}`}
              >
                80mm
              </button>
            </div>
            <button className="btn-primary !px-3 !py-1.5 text-xs" onClick={() => window.print()}>
              <Printer className="h-3.5 w-3.5" /> Print
            </button>
            <button onClick={onClose} className="text-slate-500 hover:text-slate-200" aria-label="Close">
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto bg-navy-800/40 p-5">
          <div id="receipt-print-area" className={`receipt mx-auto shadow-2xl ${width === '80' ? 'receipt-80' : ''}`}>
            <div style={{ textAlign: 'center' }}>
              {settings.logo && <img src={settings.logo} alt="logo" style={{ maxHeight: 40, margin: '0 auto 4px' }} />}
              <div style={{ fontWeight: 'bold', fontSize: width === '80' ? 16 : 13 }}>{settings.store_name}</div>
              {settings.branch_name !== settings.store_name && <div>{settings.branch_name}</div>}
              {settings.address && <div>{settings.address}</div>}
              {settings.phone && <div>Tel: {settings.phone}</div>}
            </div>
            <div style={{ borderTop: '1px dashed #000', margin: '6px 0' }} />
            <div>Receipt: {sale.receipt_no}</div>
            <div>Date: {formatDateTime(sale.created_at)}</div>
            <div>Cashier: {sale.sold_by_name ?? '—'}</div>
            {sale.customer_name && <div>Customer: {sale.customer_name}</div>}
            <div style={{ borderTop: '1px dashed #000', margin: '6px 0' }} />
            <table style={{ width: '100%' }}>
              <tbody>
                {sale.items.map((item, index) => (
                  <tr key={index} style={{ verticalAlign: 'top' }}>
                    <td colSpan={2}>
                      <div style={{ fontWeight: 'bold' }}>{item.name}</div>
                      <div>
                        {item.type === 'serialized' ? `IMEI/SN: ${item.serial_or_sku}` : `SKU: ${item.serial_or_sku}`}
                      </div>
                      {item.qty > 1 && <div>Qty: {item.qty}</div>}
                      {item.type === 'serialized' && item.warranty_months != null && item.warranty_months > 0 && (
                        <div>Warranty until: {formatDate(warrantyExpiry(sale.created_at, item.warranty_months))}</div>
                      )}
                    </td>
                    <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                      {formatMoney(item.unit_price * item.qty, symbol)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div style={{ borderTop: '1px dashed #000', margin: '6px 0' }} />
            <div>Subtotal: <span style={{ float: 'right' }}>{formatMoney(sale.subtotal, symbol)}</span></div>
            {sale.discount_amount > 0 && (
              <div>
                Discount{sale.discount_type === 'percent' ? ` (${sale.discount_value}%)` : ''}:{' '}
                <span style={{ float: 'right' }}>-{formatMoney(sale.discount_amount, symbol)}</span>
              </div>
            )}
            <div style={{ fontWeight: 'bold', fontSize: width === '80' ? 14 : 12 }}>
              TOTAL: <span style={{ float: 'right' }}>{formatMoney(sale.total, symbol)}</span>
            </div>
            <div style={{ borderTop: '1px dashed #000', margin: '6px 0' }} />
            {sale.payments.map((payment, index) => (
              <div key={index}>
                {payment.method}: <span style={{ float: 'right' }}>{formatMoney(payment.amount, symbol)}</span>
              </div>
            ))}
            <div style={{ borderTop: '1px dashed #000', margin: '6px 0' }} />
            {settings.warranty_terms && <div style={{ fontSize: width === '80' ? 11 : 10 }}>{settings.warranty_terms}</div>}
            {settings.receipt_footer && (
              <div style={{ textAlign: 'center', marginTop: 4, fontSize: width === '80' ? 11 : 10 }}>
                {settings.receipt_footer}
              </div>
            )}
            <div style={{ display: 'flex', justifyContent: 'center', marginTop: 6 }}>
              <QRCodeSVG value={receiptRef} size={width === '80' ? 64 : 52} />
            </div>
            <div style={{ textAlign: 'center', fontSize: 9 }}>{sale.receipt_no}</div>
          </div>
        </div>
      </div>
    </div>
  );
}

interface CartRow extends SaleItem {
  cart_key: string;
}

export function PosPage() {
  const { user, settings } = useAuth();
  const symbol = settings.currency_symbol;
  const [query, setQuery] = useState('');
  const [cart, setCart] = useState<CartRow[]>([]);
  const [discountType, setDiscountType] = useState<'none' | 'fixed' | 'percent'>('none');
  const [discountValue, setDiscountValue] = useState('');
  const [customerId, setCustomerId] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [payments, setPayments] = useState<Payment[]>([]);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('Cash');
  const [paymentAmount, setPaymentAmount] = useState('');
  const [showCustomerModal, setShowCustomerModal] = useState(false);
  const [newCustomerName, setNewCustomerName] = useState('');
  const [newCustomerPhone, setNewCustomerPhone] = useState('');
  const [receiptSale, setReceiptSale] = useState<Sale | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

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

  useEffect(() => {
    searchRef.current?.focus();
  }, []);

  const subtotal = useMemo(() => cart.reduce((sum, item) => sum + item.unit_price * item.qty, 0), [cart]);
  const discountAmount = useMemo(() => {
    const value = Number(discountValue) || 0;
    if (discountType === 'fixed') return Math.min(value, subtotal);
    if (discountType === 'percent') return (subtotal * Math.min(value, 100)) / 100;
    return 0;
  }, [subtotal, discountType, discountValue]);
  const total = subtotal - discountAmount;
  const paid = payments.reduce((sum, p) => sum + p.amount, 0);
  const remaining = Math.max(total - paid, 0);

  function addToCart(item: Omit<CartRow, 'cart_key'>) {
    setCart((current) => {
      if (item.type === 'accessory') {
        const existing = current.find((c) => c.entity_id === item.entity_id && c.type === 'accessory');
        if (existing) {
          return current.map((c) => (c.entity_id === item.entity_id ? { ...c, qty: c.qty + 1 } : c));
        }
      }
      return [...current, { ...item, cart_key: `${item.type}:${item.entity_id}` }];
    });
    setQuery('');
    searchRef.current?.focus();
  }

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
      });
    }
  }

  function addPayment() {
    const amount = Number(paymentAmount) || remaining;
    if (amount <= 0) return;
    setPayments((current) => [...current, { method: paymentMethod, amount: Math.round(amount * 100) / 100 }]);
    setPaymentAmount('');
  }

  async function completeSale() {
    if (cart.length === 0) return;
    if (paid < total) {
      alert(`Payment is short by ${formatMoney(remaining, symbol)}`);
      return;
    }
    try {
      const sale = await checkoutSale({
        items: cart.map(({ cart_key: _cartKey, ...item }) => item),
        discountType,
        discountValue: Number(discountValue) || 0,
        payments: payments.map((p) => ({ ...p })),
        customerId: customerId || undefined,
        customerName: customerName || undefined,
        soldBy: user!.id,
        soldByName: user!.display_name,
        branchId: settings.branch_id,
      });
      setReceiptSale(sale);
      setCart([]);
      setDiscountType('none');
      setDiscountValue('');
      setCustomerId('');
      setCustomerName('');
      setPayments([]);
      setPaymentAmount('');
    } catch (error) {
      alert(error instanceof Error ? error.message : 'Could not complete sale');
    }
  }

  return (
    <div className="grid gap-6 xl:grid-cols-5">
      <div className="space-y-4 xl:col-span-3">
        <div className="card p-4">
          <div className="relative">
            <ScanBarcode className="pointer-events-none absolute left-3 top-3 h-5 w-5 text-emerald-400" />
            <input
              ref={searchRef}
              className="input py-3 pl-10 text-base"
              placeholder="Scan barcode / IMEI / serial, or type to search…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={handleSearchEnter}
            />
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
                    })
                  }
                >
                  <span className="text-sm text-slate-200">
                    {unit.brand} {unit.model}
                    <span className="ml-2 font-mono text-xs text-emerald-400">{unit.imei_1 || unit.serial_number}</span>
                  </span>
                  <span className="text-sm font-semibold text-slate-300">{formatMoney(unit.selling_price, symbol)}</span>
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
                    })
                  }
                >
                  <span className="text-sm text-slate-200">
                    {product.name}
                    <span className="ml-2 font-mono text-xs text-sky-400">{product.sku}</span>
                  </span>
                  <span className="text-sm font-semibold text-slate-300">
                    {formatMoney(product.selling_price, symbol)}
                    <span className="ml-2 text-[10px] text-slate-500">{product.quantity_on_hand} in stock</span>
                  </span>
                </button>
              ))}
              {q.length >= 2 && unitResults?.length === 0 && productResults?.length === 0 && (
                <p className="px-3 py-2 text-xs text-slate-500">No in-stock items match “{query}”.</p>
              )}
            </div>
          )}
        </div>

        <div className="card p-4">
          <h2 className="mb-3 text-sm font-semibold text-slate-200">Cart ({cart.length})</h2>
          {cart.length === 0 ? (
            <p className="rounded-lg border border-dashed border-navy-600 px-4 py-8 text-center text-xs text-slate-500">
              Cart is empty — scan an item or search above.
            </p>
          ) : (
            <table className="w-full">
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
                      <div className="font-medium text-slate-200">{item.name}</div>
                      <div className="font-mono text-[10px] text-slate-500">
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
                    <td className="td text-right">{formatMoney(item.unit_price, symbol)}</td>
                    <td className="td text-right font-semibold">
                      {formatMoney(item.unit_price * item.qty, symbol)}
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
          )}

          <div className="mt-4 grid gap-4 border-t border-navy-700 pt-4 sm:grid-cols-3">
            <div>
              <label className="label">Discount type</label>
              <select className="input" value={discountType} onChange={(e) => setDiscountType(e.target.value as typeof discountType)}>
                <option value="none">None</option>
                <option value="fixed">Fixed ({symbol})</option>
                <option value="percent">Percent (%)</option>
              </select>
            </div>
            {discountType !== 'none' && (
              <div>
                <label className="label">{discountType === 'fixed' ? 'Amount' : 'Percent'}</label>
                <input
                  type="number"
                  min={0}
                  step={discountType === 'percent' ? 1 : 0.01}
                  className="input"
                  value={discountValue}
                  onChange={(e) => setDiscountValue(e.target.value)}
                />
              </div>
            )}
            <div>
              <label className="label">Customer</label>
              <div className="flex gap-2">
                <CustomerPicker value={customerId} name={customerName} onChange={(id, name) => {
                  setCustomerId(id);
                  setCustomerName(name);
                }} />
                <button className="btn-secondary !px-3" title="New customer" onClick={() => setShowCustomerModal(true)}>
                  <UserIcon className="h-4 w-4" />
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className="space-y-4 xl:col-span-2">
        <div className="card p-5">
          <h2 className="mb-3 text-sm font-semibold text-slate-200">Payment</h2>
          <div className="space-y-1.5 text-sm">
            <div className="flex justify-between text-slate-400">
              <span>Subtotal</span>
              <span>{formatMoney(subtotal, symbol)}</span>
            </div>
            {discountAmount > 0 && (
              <div className="flex justify-between text-amber-300">
                <span>Discount</span>
                <span>-{formatMoney(discountAmount, symbol)}</span>
              </div>
            )}
            <div className="flex justify-between text-base font-bold text-slate-100">
              <span>Total</span>
              <span>{formatMoney(total, symbol)}</span>
            </div>
            <div className="flex justify-between text-emerald-300">
              <span>Paid</span>
              <span>{formatMoney(paid, symbol)}</span>
            </div>
            <div className={`flex justify-between ${remaining > 0 ? 'text-red-300' : 'text-emerald-300'}`}>
              <span>Remaining</span>
              <span>{formatMoney(remaining, symbol)}</span>
            </div>
          </div>

          <div className="mt-4 space-y-2">
            {payments.map((payment, index) => (
              <div key={index} className="flex items-center justify-between rounded-lg bg-navy-800 px-3 py-2 text-sm">
                <span className="text-slate-300">{payment.method}</span>
                <span className="font-semibold">{formatMoney(payment.amount, symbol)}</span>
                <button
                  className="btn-ghost !p-1 text-red-400"
                  onClick={() => setPayments((current) => current.filter((_, i) => i !== index))}
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>

          <div className="mt-3 flex gap-2">
            <select className="input w-40" value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value as PaymentMethod)}>
              <option value="Cash">Cash</option>
              <option value="Bank Transfer">Bank Transfer</option>
              <option value="POS Card">POS Card</option>
            </select>
            <input
              type="number"
              min={0}
              step={0.01}
              className="input"
              placeholder={remaining > 0 ? formatMoney(remaining, symbol) : 'Amount'}
              value={paymentAmount}
              onChange={(e) => setPaymentAmount(e.target.value)}
            />
            <button className="btn-secondary" onClick={addPayment}>
              Add
            </button>
          </div>
          {remaining > 0 && (
            <button
              className="btn-ghost mt-2 w-full text-xs text-emerald-400"
              onClick={() => setPayments((c) => [...c, { method: paymentMethod, amount: Math.round(remaining * 100) / 100 }])}
            >
              Fill remaining with {paymentMethod}
            </button>
          )}

          <button className="btn-primary mt-4 w-full py-3 text-base" disabled={cart.length === 0} onClick={() => void completeSale()}>
            Complete Sale {total > 0 && `— ${formatMoney(total, symbol)}`}
          </button>
        </div>

        <div className="card p-4 text-[11px] leading-relaxed text-slate-500">
          <p>
            <span className="font-semibold text-slate-400">Scanner tip:</span> USB/Bluetooth barcode scanners act as
            keyboards — just scan into the search box. Exact barcode, IMEI or serial matches are added instantly.
          </p>
          <p className="mt-1">Works fully offline. Sales queue locally and sync automatically when online.</p>
        </div>
      </div>

      <CustomerModal
        open={showCustomerModal}
        name={newCustomerName}
        phone={newCustomerPhone}
        onName={setNewCustomerName}
        onPhone={setNewCustomerPhone}
        onClose={() => setShowCustomerModal(false)}
        onCreated={(customer) => {
          setCustomerId(customer.id);
          setCustomerName(customer.name);
          setNewCustomerName('');
          setNewCustomerPhone('');
          setShowCustomerModal(false);
        }}
      />

      {receiptSale && <ReceiptModal sale={receiptSale} onClose={() => setReceiptSale(null)} />}
    </div>
  );
}

function CustomerPicker({
  value,
  name,
  onChange,
}: {
  value: string;
  name: string;
  onChange: (id: string, name: string) => void;
}) {
  const customers = useLiveQuery(() => db.customers.orderBy('name').toArray(), [], []);
  return (
    <select
      className="input"
      value={value}
      onChange={(e) => {
        const customer = customers.find((c) => c.id === e.target.value);
        onChange(customer?.id ?? '', customer?.name ?? '');
      }}
    >
      <option value="">{name || 'Walk-in customer'}</option>
      {customers.map((customer) => (
        <option key={customer.id} value={customer.id}>
          {customer.name}
          {customer.phone ? ` — ${customer.phone}` : ''}
        </option>
      ))}
    </select>
  );
}

interface CustomerModalProps {
  open: boolean;
  name: string;
  phone: string;
  onName: (value: string) => void;
  onPhone: (value: string) => void;
  onClose: () => void;
  onCreated: (customer: { id: string; name: string }) => void;
}

function CustomerModal({ open, name, phone, onName, onPhone, onClose, onCreated }: CustomerModalProps) {
  const [busy, setBusy] = useState(false);
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    try {
      const customer = await createCustomer({ name: name.trim(), phone: phone.trim() || undefined });
      onCreated(customer);
    } catch (error) {
      alert(error instanceof Error ? error.message : 'Could not create customer');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal open={open} onClose={onClose} title="New Customer">
      <form onSubmit={submit}>
        <div className="space-y-3">
          <div>
            <label className="label">Name</label>
            <input className="input" value={name} onChange={(e) => onName(e.target.value)} required autoFocus />
          </div>
          <div>
            <label className="label">Phone</label>
            <input className="input" value={phone} onChange={(e) => onPhone(e.target.value)} />
          </div>
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn-primary" disabled={busy || !name.trim()}>
            {busy ? 'Saving…' : 'Save Customer'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
