import { useEffect, useRef, useState } from 'react';
import JsBarcode from 'jsbarcode';
import { Printer, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { formatMoney } from '../lib/utils';

export interface LabelData {
  title: string;
  subtitle?: string;
  barcode: string;
  price?: number;
}

export function LabelModal({ open, onClose, data }: { open: boolean; onClose: () => void; data: LabelData }) {
  const { settings } = useAuth();
  const [size, setSize] = useState<'50x25' | '40x30'>('50x25');
  const [showPrice, setShowPrice] = useState(true);
  const barcodeHost = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open || !barcodeHost.current) return;
    barcodeHost.current.replaceChildren();
    try {
      JsBarcode(barcodeHost.current, data.barcode, {
        format: 'CODE128',
        width: size === '50x25' ? 1.4 : 1.1,
        height: size === '50x25' ? 22 : 28,
        displayValue: true,
        fontSize: size === '50x25' ? 8 : 7,
        margin: 0,
      });
    } catch {
      const fallback = document.createElement('div');
      fallback.textContent = data.barcode;
      fallback.style.cssText = 'font-size:8px;letter-spacing:1px;';
      barcodeHost.current.appendChild(fallback);
    }
  }, [open, data, size]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" onClick={onClose} />
      <div className="relative flex max-h-[92vh] w-full max-w-md flex-col rounded-xl border border-navy-600 bg-navy-850 shadow-2xl">
        <div className="flex flex-wrap items-center gap-2 border-b border-navy-700 px-5 py-3">
          <h2 className="text-sm font-semibold text-slate-100">Print Label</h2>
          <div className="flex flex-1 items-center justify-end gap-2">
            <div className="flex rounded-lg bg-navy-800 p-0.5">
              <button
                onClick={() => setSize('50x25')}
                className={`rounded-md px-2.5 py-1 text-xs ${size === '50x25' ? 'bg-navy-600 font-semibold text-emerald-300' : 'text-slate-400'}`}
              >
                50×25mm
              </button>
              <button
                onClick={() => setSize('40x30')}
                className={`rounded-md px-2.5 py-1 text-xs ${size === '40x30' ? 'bg-navy-600 font-semibold text-emerald-300' : 'text-slate-400'}`}
              >
                40×30mm
              </button>
            </div>
            <label className="flex cursor-pointer items-center gap-1.5 text-xs text-slate-400">
              <input type="checkbox" checked={showPrice} onChange={(e) => setShowPrice(e.target.checked)} />
              Price
            </label>
            <button className="btn-primary !px-3 !py-1.5 text-xs" onClick={() => window.print()}>
              <Printer className="h-3.5 w-3.5" /> Print
            </button>
            <button onClick={onClose} className="text-slate-500 hover:text-slate-200" aria-label="Close">
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto bg-navy-800/40 p-6">
          <div id="label-print-area">
            <div className={`label-sticker mx-auto shadow-2xl ${size === '50x25' ? 'label-50x25' : 'label-40x30'}`}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 4 }}>
                <span style={{ fontWeight: 700, fontSize: size === '50x25' ? 9 : 10, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {settings.store_name}
                </span>
                {showPrice && data.price != null && (
                  <span style={{ fontWeight: 700, fontSize: size === '50x25' ? 9 : 10, whiteSpace: 'nowrap' }}>
                    {formatMoney(data.price, settings.currency_symbol)}
                  </span>
                )}
              </div>
              <div
                style={{
                  fontWeight: 700,
                  fontSize: size === '50x25' ? 11 : 12,
                  marginTop: 1,
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
              >
                {data.title}
              </div>
              {data.subtitle && (
                <div style={{ fontSize: size === '50x25' ? 8 : 9, color: '#333', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {data.subtitle}
                </div>
              )}
              <div
                ref={barcodeHost}
                style={{ marginTop: 'auto', display: 'flex', justifyContent: 'center', minHeight: size === '50x25' ? 30 : 36 }}
              />
            </div>
          </div>
          <p className="mt-4 text-center text-[11px] text-slate-500">
            Use a thermal label printer with the matching paper size. The barcode is Code 128 — scannable at POS.
          </p>
        </div>
      </div>
    </div>
  );
}
