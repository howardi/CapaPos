import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { MessageCircle, Printer, X } from 'lucide-react';
import { DEFAULT_PRINT_SETTINGS } from '../lib/types';
import type { CreditAccount, ReceiptFormat, Sale } from '../lib/types';
import { useAuth } from '../context/AuthContext';
import { db } from '../db/dexie';
import { behaviorFor } from '../lib/customerTypes';
import { buildSaleWhatsAppMessage, whatsappLink } from '../lib/whatsapp';
import { ReceiptView } from './ReceiptView';
import { SaleSignatureButton } from './SaleSignatureButton';
import { SendSigningLinkButton } from './SendSigningLinkButton';
import { RECEIPT_WIDTH_PX, ScaledPreview } from './ScaledPreview';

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

/**
 * The receipt a sale prints as, opened straight from the record it was saved to — so a signature that
 * arrived later, on a link the customer signed from the street, is still on the paper when it is
 * reprinted.
 */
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
          <div className="mx-auto">
            <ScaledPreview width={RECEIPT_WIDTH_PX[format]}>
              <ReceiptView sale={sale} format={format} template={defaultTemplate} />
            </ScaledPreview>
          </div>
        </div>
        <div className="border-t border-navy-700 px-5 py-2 text-xs text-slate-500">
          For full printer preview, print from Chrome or Edge.
        </div>
      </div>

      {/* The paper copy is portalled onto <body> instead of printed out of this modal: Chrome paginates
          the document as laid out, so a receipt left inside the till printed the whole app behind it as
          blank pages, and the fixed, width-capped, overflow-hidden modal cut its right edge off. */}
      {createPortal(
        <div id="receipt-print-area" className="hidden print:block">
          {Array.from({ length: printCopies }).map((_, index) => (
            <div key={index} className="receipt-page">
              <ReceiptView sale={sale} format={format} template={defaultTemplate} />
            </div>
          ))}
        </div>,
        document.body,
      )}
    </div>
  );
}
