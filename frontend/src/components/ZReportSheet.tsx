import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { StoreHeader } from './StoreHeader';
import type { PrintSettings, StoreSettings } from '../lib/types';

interface ZReportSheetProps {
  settings: StoreSettings;
  print: PrintSettings;
  /** 80mm roll when true, A4 report paper when false. */
  thermal: boolean;
  /** The report's own title, e.g. `Shift Z-Report`. */
  title: string;
  /** Drawer/staff and period lines — under the title on the roll, split right on A4. */
  meta: ReactNode;
  children: ReactNode;
}

/**
 * A Z-report sheet renders itself twice: once where the page put it, for the preview, and once portalled
 * onto `<body>` as `#zreport-print-area`, which is the copy the printer sees. Same element both times, so
 * a report can never print a layout the owner did not just look at.
 *
 * The portal is what removes the blank page above the store name. Printed in place, the sheet sat
 * `position: absolute` inside a fixed, bottom-anchored, `overflow-hidden` modal — so it started a page
 * down and lost its right edge — and an absolutely positioned box never paginates, which is how an A4
 * report arriving at three sections lost the third. It is the same contract `ReceiptModal` uses.
 */
export function ZReportSheet({ settings, print, thermal, title, meta, children }: ZReportSheetProps) {
  const sheet = (
    <div className={`zreport-sheet ${thermal ? 'zreport-80' : 'zreport-a4'}`}>
      {thermal ? (
        <div className="border-b-2 border-slate-900 pb-3 text-center">
          <StoreHeader store={settings} print={print} format="thermal_80mm" fontSize={12} />
          <p className="mt-2 text-sm font-bold uppercase tracking-widest">{title}</p>
          <div className="zreport-small">{meta}</div>
        </div>
      ) : (
        <StoreHeader
          store={settings}
          print={print}
          format="invoice_a4"
          fontSize={12.5}
          subheading={title}
          right={<div className="zreport-small">{meta}</div>}
        />
      )}
      {children}
    </div>
  );

  return (
    <>
      {sheet}
      {createPortal(
        <div id="zreport-print-area" className="hidden print:block">
          {sheet}
        </div>,
        document.body,
      )}
    </>
  );
}
