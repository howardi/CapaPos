import { useEffect, useMemo, useRef, useState } from 'react';
import JsBarcode from 'jsbarcode';
import { Printer, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { formatCurrency } from '../utils/currency';
import { ScaledPreview } from './ScaledPreview';
import type { StoreSettings } from '../lib/types';

export interface LabelData {
  title: string;
  subtitle?: string;
  barcode: string;
  price?: number;
}

export type LabelSize = '50x25' | '50x30' | '40x30' | 'a4_sheet';

const MM_TO_PX = 96 / 25.4;
const SHEET_COLUMNS = 3;
const SHEET_ROWS = 8;
const SHEET_PAGE_LABELS = SHEET_COLUMNS * SHEET_ROWS;

const SIZES: Record<LabelSize, { label: string; mm: number; page: string; sheet?: boolean }> = {
  '50x25': { label: '50×25mm', mm: 50, page: '50mm 25mm' },
  '50x30': { label: '50×30mm', mm: 50, page: '50mm 30mm' },
  '40x30': { label: '40×30mm', mm: 40, page: '40mm 30mm' },
  a4_sheet: { label: 'A4 Sheet', mm: 210, page: 'A4', sheet: true },
};

const SIZE_ORDER: LabelSize[] = ['50x25', '50x30', '40x30', 'a4_sheet'];

interface Metrics {
  head: number;
  name: number;
  sub: number;
  barWidth: number;
  barHeight: number;
  barFont: number;
  hostHeight: number;
}

function metrics(size: LabelSize): Metrics {
  switch (size) {
    case '50x25':
      return { head: 9, name: 11, sub: 8, barWidth: 1.4, barHeight: 22, barFont: 8, hostHeight: 30 };
    case '40x30':
      return { head: 10, name: 12, sub: 9, barWidth: 1.1, barHeight: 28, barFont: 7, hostHeight: 36 };
    case '50x30':
      return { head: 9.5, name: 11.5, sub: 8.5, barWidth: 1.3, barHeight: 26, barFont: 8, hostHeight: 34 };
    case 'a4_sheet':
      return { head: 9, name: 11.5, sub: 8, barWidth: 1.25, barHeight: 26, barFont: 7.5, hostHeight: 34 };
  }
}

function LabelBarcode({ code, m }: { code: string; m: Metrics }) {
  const host = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!host.current) return;
    host.current.replaceChildren();
    try {
      JsBarcode(host.current, code, {
        format: 'CODE128',
        width: m.barWidth,
        height: m.barHeight,
        displayValue: true,
        fontSize: m.barFont,
        margin: 0,
      });
    } catch {
      const fallback = document.createElement('div');
      fallback.textContent = code;
      fallback.style.cssText = 'font-size:8px;letter-spacing:1px;';
      host.current.appendChild(fallback);
    }
  }, [code, m]);

  return (
    <div
      ref={host}
      style={{ marginTop: 'auto', display: 'flex', justifyContent: 'center', minHeight: m.hostHeight }}
    />
  );
}

interface BodyProps {
  data: LabelData;
  m: Metrics;
  showPrice: boolean;
  settings: StoreSettings;
}

function LabelBody({ data, m, showPrice, settings }: BodyProps) {
  return (
    <>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 4 }}>
        <span
          style={{
            fontWeight: 700,
            fontSize: m.head,
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}
        >
          {settings.store_name}
        </span>
        {showPrice && data.price != null && (
          <span style={{ fontWeight: 700, fontSize: m.head, whiteSpace: 'nowrap' }}>
            {formatCurrency(data.price, settings)}
          </span>
        )}
      </div>
      <div
        style={{
          fontWeight: 700,
          fontSize: m.name,
          marginTop: 1,
          whiteSpace: 'nowrap',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
        }}
      >
        {data.title}
      </div>
      {data.subtitle && (
        <div
          style={{
            fontSize: m.sub,
            color: '#333',
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}
        >
          {data.subtitle}
        </div>
      )}
      <LabelBarcode code={data.barcode} m={m} />
    </>
  );
}

export function LabelModal({
  open,
  onClose,
  items,
}: {
  open: boolean;
  onClose: () => void;
  items: LabelData[];
}) {
  const { settings } = useAuth();
  const [size, setSize] = useState<LabelSize>('50x30');
  const [copies, setCopies] = useState(1);
  const [showPrice, setShowPrice] = useState(true);

  useEffect(() => {
    if (!open) return;
    setSize(items.length > 1 ? 'a4_sheet' : '50x30');
    setCopies(1);
    setShowPrice(true);
  }, [open, items.length]);

  const config = SIZES[size];
  const m = metrics(size);

  const cells = useMemo(
    () =>
      items.flatMap((item) =>
        Array.from({ length: Math.max(1, Math.min(99, copies)) }, () => item),
      ),
    [items, copies],
  );

  const pages = useMemo(() => {
    const out: LabelData[][] = [];
    for (let i = 0; i < cells.length; i += SHEET_PAGE_LABELS) {
      out.push(cells.slice(i, i + SHEET_PAGE_LABELS));
    }
    return out.length > 0 ? out : [[]];
  }, [cells]);

  // Stickers preview up to three across so a multi-copy batch reads like the printed sheet.
  const previewCols = config.sheet ? 1 : Math.min(cells.length, 3);
  const previewWidth = Math.round(config.mm * MM_TO_PX * previewCols) + (previewCols - 1) * 12;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" onClick={onClose} />
      <div className="relative flex max-h-[92vh] w-full max-w-2xl flex-col rounded-xl border border-navy-600 bg-navy-850 shadow-2xl">
        {/* The sticker size has to drive the paper size, which the shared @page rule cannot do per job. */}
        <style>{`@media print { @page { size: ${config.page}; margin: 0; } }`}</style>

        <div className="flex flex-wrap items-center gap-2 border-b border-navy-700 px-5 py-3">
          <h2 className="text-sm font-semibold text-slate-100">
            Print Label{cells.length > 1 ? `s (${cells.length})` : ''}
          </h2>
          <div className="flex flex-1 flex-wrap items-center justify-end gap-2">
            <div className="flex rounded-lg bg-navy-800 p-0.5">
              {SIZE_ORDER.map((key) => (
                <button
                  key={key}
                  onClick={() => setSize(key)}
                  className={`rounded-md px-2.5 py-1 text-xs ${
                    size === key ? 'bg-navy-600 font-semibold text-emerald-300' : 'text-slate-400'
                  }`}
                >
                  {SIZES[key].label}
                </button>
              ))}
            </div>
            {!config.sheet && (
              <label className="flex items-center gap-1.5 text-xs text-slate-400">
                Copies
                <input
                  type="number"
                  min={1}
                  max={99}
                  value={copies}
                  onChange={(e) => setCopies(Number(e.target.value) || 1)}
                  className="input !h-7 !w-16 !py-0 text-xs"
                />
              </label>
            )}
            <label className="flex cursor-pointer items-center gap-1.5 text-xs text-slate-400">
              <input type="checkbox" checked={showPrice} onChange={(e) => setShowPrice(e.target.checked)} />
              Price
            </label>
            <button className="btn-primary !px-3 !py-1.5 text-xs" onClick={() => window.print()}>
              <Printer className="h-3.5 w-3.5" /> Print {cells.length}
            </button>
            <button onClick={onClose} className="text-slate-500 hover:text-slate-200" aria-label="Close">
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto bg-navy-800/40 p-6">
          <ScaledPreview width={previewWidth}>
            <div id="label-print-area">
              {config.sheet ? (
                pages.map((page, index) => (
                  <div key={index} className={`label-sheet ${index > 0 ? 'label-sheet-next' : ''}`}>
                    {page.map((item, cellIndex) => (
                      <div key={cellIndex} className="label-cell">
                        <LabelBody data={item} m={m} showPrice={showPrice} settings={settings} />
                      </div>
                    ))}
                    {page.length === 0 && (
                      <div className="label-cell">
                        <LabelBody
                          data={{ title: settings.store_name, barcode: 'NO-SELECTION' }}
                          m={m}
                          showPrice={false}
                          settings={settings}
                        />
                      </div>
                    )}
                  </div>
                ))
              ) : (
                <div className="flex flex-wrap justify-center gap-3">
                  {cells.map((item, index) => (
                    <div key={index} className={`label-sticker label-${size} shadow-2xl`}>
                      <LabelBody data={item} m={m} showPrice={showPrice} settings={settings} />
                    </div>
                  ))}
                </div>
              )}
            </div>
          </ScaledPreview>
          <p className="mt-4 text-center text-[11px] text-slate-500">
            {config.sheet
              ? `${SHEET_PAGE_LABELS} labels per A4 page in a ${SHEET_COLUMNS} × ${SHEET_ROWS} grid. Print at 100% scale, no fit-to-page.`
              : `Match the printer paper to ${config.label}. The barcode is Code 128 — scannable at POS.`}
          </p>
        </div>
      </div>
    </div>
  );
}
