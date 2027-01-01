import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { QRCodeSVG } from 'qrcode.react';
import { describe, expect, it } from 'vitest';
import { PRINT_QR_SIZE_PX, QR_QUIET_ZONE_MODULES, verifyUrl } from '../src/lib/portal';
import { A4_POINTS, DUPLICATE_A4_POINTS, pointsToPx } from '../src/lib/receiptPaper';

/**
 * The duplicate receipt a buyer saves from `/#/verify/<code>` is the only document in this app the till
 * never prints itself: a phone browser lays it out and a PDF driver nobody has heard of exports it. It
 * shared the counter invoice's ruled grid, which - no side padding in the cells - is exactly what made it
 * read as ink standing on a rule.
 *
 * So it gets its own paper contract: rows instead of a grid, 10px/12px of cell padding, an 18pt masthead,
 * item lines a band above the counter's invoice, a QR at the foot and a named A4 page with real gutters. The
 * layout cannot be proven from a node process, so these gates pin the contract the layout is built from, and
 * pin the two things the rest of the app still needs from that same portal - the counter invoice's ruled grid
 * and the thermal `@page { margin: 0 }`.
 */

const css = readFileSync(new URL('../src/index.css', import.meta.url), 'utf8');
const verifySource = readFileSync(new URL('../src/pages/VerifyPage.tsx', import.meta.url), 'utf8');
const paper = readFileSync(new URL('../src/lib/receiptPaper.ts', import.meta.url), 'utf8');

/** The body of the first rule whose opener matches, so an assertion can never land on a comment. */
function ruleBody(opener: RegExp, source = css): string {
  const match = source.match(opener);
  if (!match) throw new Error(`no .css rule matching ${opener}`);
  const start = (match.index ?? 0) + match[0].length;
  return source.slice(start, source.indexOf('}', start));
}

/** The balanced block after the first `{` at or after `from`, for at-rules that nest rules. */
function blockFrom(source: string, from: number): string {
  if (from < 0) throw new Error('no at-rule to read');
  const open = source.indexOf('{', from);
  if (open === -1) throw new Error('no block opener');
  let depth = 0;
  for (let index = open; index < source.length; index += 1) {
    if (source[index] === '{') depth += 1;
    if (source[index] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(open + 1, index);
    }
  }
  throw new Error('unbalanced block');
}

const printBlock = css.slice(css.indexOf('@media print'));
const sheet = ruleBody(/\.receipt-duplicate\s*\{/);
const header = ruleBody(/\.receipt-duplicate \.dup-header\s*\{/);
const table = ruleBody(/\.receipt-duplicate \.dup-table\s*\{/);
const cells = ruleBody(/\.receipt-duplicate \.dup-table th,\s*[\s\S]*?\{/);
const headCells = ruleBody(/\.receipt-duplicate \.dup-table thead th\s*\{/);
const totalLine = ruleBody(/\.receipt-duplicate \.dup-total-line\s*\{/);
const close = ruleBody(/\.receipt-duplicate \.dup-close\s*\{/);
const printedCells = ruleBody(/#receipt-print-area \.receipt\.invoice-a4\.receipt-duplicate td,[\s\S]*?\{/);
const dupPage = ruleBody(/@page dup-a4\s*\{/);
const dupHost = ruleBody(/body > #receipt-print-area:has\(\.receipt-duplicate\)\s*\{/);
const padlessSheet = blockFrom(printBlock, printBlock.indexOf('@supports (page: dup-a4)'));

/** Just the print document, so a screen-side string cannot satisfy a paper-side gate. */
function docRegion(): string {
  const start = verifySource.indexOf('function PublicReceiptDoc');
  const end = verifySource.indexOf('\nexport function VerifyPage');
  if (start === -1 || end === -1) throw new Error('no PublicReceiptDoc region');
  return verifySource.slice(start, end);
}

const doc = docRegion();

describe('the duplicate gets its own paper', () => {
  it('prints ink and background as authored, on the naira face', () => {
    expect(sheet).toContain('print-color-adjust: exact');
    expect(sheet).toContain('background: #fff');
    expect(sheet).toContain('color: #000');
    expect(sheet).toContain("'UchPos Naira'");
    expect(sheet).toContain('font-variant-numeric: tabular-nums');
  });

  it('gives every line room to breathe', () => {
    expect(sheet).toContain('line-height: 1.5');
    expect(sheet).toContain('padding: 12mm');
    expect(sheet).toContain('box-sizing: border-box');
  });

  it('is capped to a sheet rather than propped open to a page', () => {
    expect(sheet).toContain('max-width: 210mm');
    expect(sheet).toContain('margin: 0 auto');
  });

  it('keeps the invoice paper classes so the counter face still applies', () => {
    expect(doc).toContain('className="receipt invoice-a4 receipt-duplicate"');
    expect(doc).not.toContain("style={{ padding: '14mm 12mm' }}");
  });
});

describe('the sheet asks for A4 with balanced gutters', () => {
  it('declares a named A4 page with a 12mm margin', () => {
    expect(dupPage).toContain('size: A4');
    expect(dupPage).toContain('margin: 12mm');
  });

  it('binds that page to the portal only when it carries the duplicate', () => {
    expect(dupHost).toContain('page: dup-a4');
    expect(printBlock).toContain('body > #receipt-print-area:has(.receipt-duplicate)');
  });

  it('drops its own padding where the named page is honoured', () => {
    expect(padlessSheet).toContain('.receipt-duplicate');
    expect(padlessSheet).toContain('padding: 0');
  });

  it("leaves the till's own sheet at margin 0, because a roll has no gutter to give up", () => {
    expect(ruleBody(/@page\s*\{/)).toContain('margin: 0');
    expect(printBlock.match(/@page\s*\{/g)).toHaveLength(1);
  });
});

describe('the items table is rows, not a grid', () => {
  it('pads every cell off the rule', () => {
    expect(cells).toContain('padding: 10px 12px');
    expect(printedCells).toContain('padding: 10px 12px !important');
  });

  it('keeps only the bottom edge, as a row hairline', () => {
    expect(cells).toContain('border: 0');
    expect(cells).toContain('border-bottom: 1px solid #d1d5db');
    expect(printedCells).toContain('border-width: 0 0 1px !important');
    expect(printedCells).toContain('border-color: #d1d5db !important');
    expect(printedCells).not.toContain('border-width: 1px !important');
  });

  it('sets the header apart with a black rule of its own', () => {
    expect(headCells).toContain('border-bottom: 1px solid #000');
    expect(printBlock).toContain('border-bottom-color: #000 !important');
  });

  it('aligns each column the way it is read', () => {
    expect(ruleBody(/\.receipt-duplicate \.dup-col-item\s*\{/)).toContain('text-align: left');
    expect(ruleBody(/\.receipt-duplicate \.dup-col-qty\s*\{/)).toContain('text-align: center');
    expect(ruleBody(/\.receipt-duplicate \.dup-col-imei\s*\{/)).toContain('text-align: center');
    expect(ruleBody(/\.receipt-duplicate \.dup-col-warranty\s*\{/)).toContain('text-align: right');
    for (const column of ['dup-col-item', 'dup-col-qty', 'dup-col-imei', 'dup-col-warranty']) {
      expect(doc).toContain(`className="${column}"`);
    }
  });

  it('is a full-width collapsed table with room under the header', () => {
    expect(table).toContain('width: 100%');
    expect(table).toContain('border-collapse: collapse');
    expect(table).toContain('margin-top: 6mm');
  });

  it('lifts the condition line clear of the item name', () => {
    expect(ruleBody(/\.receipt-duplicate \.dup-spec\s*\{/)).toContain('margin-top: 2px');
    expect(doc).toContain('className="dup-spec"');
  });

  it('retires the cramped inline contract', () => {
    expect(doc).not.toContain("padding: '2mm 0'");
    expect(doc).not.toContain("padding: '2.5mm 0'");
    expect(doc).not.toContain("fontFamily: 'monospace'");
    expect(doc).not.toContain("borderBottom: '1px solid #000'");
  });
});

describe('the heading and the foot', () => {
  it('is a two-column header closed by one heavy rule', () => {
    expect(header).toContain('display: flex');
    expect(header).toContain('justify-content: space-between');
    expect(header).toContain('border-bottom: 1.5px solid #000');
    expect(header).toContain('padding-bottom: 5mm');
    expect(doc).toContain('className="receipt-header dup-header"');
    expect(doc).toContain('className="dup-ref"');
  });

  it('sizes every line from a named band, never a hand-typed number', () => {
    expect(doc).toContain('DUPLICATE_A4_POINTS.store_name');
    expect(doc).toContain('DUPLICATE_A4_POINTS.item_name');
    expect(doc).toContain('DUPLICATE_A4_POINTS.meta');
    expect(doc).toContain('DUPLICATE_A4_POINTS.total');
    expect(doc).toContain('A4_POINTS.heading');
    expect(doc).toContain('A4_POINTS.body');
    expect(doc).toContain('A4_POINTS.small_print');
    expect(doc).not.toMatch(/pointsToPx\(\d/);
    expect(doc).not.toContain("fontSize: '12px'");
    expect(doc).not.toContain("fontSize: '13px'");
    expect(doc).toContain("letterSpacing: '1px'");
  });

  it('lifts the three lines a buyer comes back for above the counter invoice', () => {
    expect(DUPLICATE_A4_POINTS.item_name).toBe(10.5);
    expect(DUPLICATE_A4_POINTS.meta).toBe(9.5);
    expect(DUPLICATE_A4_POINTS.total).toBe(13);
    expect(pointsToPx(DUPLICATE_A4_POINTS.item_name)).toBeGreaterThan(pointsToPx(A4_POINTS.body));
    expect(pointsToPx(DUPLICATE_A4_POINTS.meta)).toBeGreaterThan(pointsToPx(A4_POINTS.small_print));
    expect(pointsToPx(DUPLICATE_A4_POINTS.total)).toBeGreaterThan(pointsToPx(A4_POINTS.total));
  });

  it('puts the bigger name on the item and the condition strip on the metadata band', () => {
    expect(doc).toContain('<div style={{ fontWeight: 700, fontSize: type.itemName }}>{heading}</div>');
    expect(doc).toContain('<div className="dup-spec" style={{ fontSize: type.meta }}>');
    expect(doc).toContain('<div className="dup-total-line" style={{ fontSize: type.total }}>');
  });

  it('keeps the shared ramp it borrows from honest about points', () => {
    expect(paper).toMatch(/body: 10/);
    expect(paper).toMatch(/total: 12/);
    expect(paper).toMatch(/small_print: 8\.5/);
    expect(paper).toMatch(/store_name: 18/);
    expect(paper).toMatch(/item_name: 10\.5/);
    expect(paper).toMatch(/meta: 9\.5/);
    expect(paper).toMatch(/total: 13/);
  });

  it('gives total paid a rule and vertical room', () => {
    expect(totalLine).toContain('border-top: 1.5px solid #000');
    expect(totalLine).toContain('padding: 12px 0');
    expect(totalLine).toContain('font-weight: 700');
    expect(doc).toContain('<span>Total paid</span>');
  });

  it('spaces the foot instead of pushing it down an elastic page', () => {
    expect(ruleBody(/\.receipt-duplicate \.dup-foot\s*\{/)).toContain('margin-top: 10mm');
    expect(ruleBody(/\.receipt-duplicate \.dup-block\s*\{/)).toContain('margin-bottom: 4mm');
    expect(doc).not.toContain("marginTop: 'auto'");
    expect(doc).not.toContain("paddingTop: '10mm'");
  });

  it('keeps the copy that tells a buyer what the paper is for', () => {
    expect(doc).toContain('DUPLICATE RECEIPT');
    expect(doc).toContain('Warranty terms');
    expect(doc).toContain('Verify or reprint this receipt any time:');
    expect(doc).toContain('Please keep this copy.');
    expect(doc).toContain('IMEI / Serial');
  });
});

describe('the code a buyer scans from a desk', () => {
  it('is the counter code as an inline SVG, not a canvas that exports blank', () => {
    expect(verifySource).toContain("import { QRCodeSVG } from 'qrcode.react';");
    expect(doc).toContain('<QRCodeSVG');
    expect(doc).toContain('value={verifyHref}');
    expect(doc).not.toContain('canvas');
    expect(doc).not.toContain('toDataURL');
  });

  /**
   * The literal string a phone's PDF driver receives, rendered here the same way React renders it on the
   * page. A raster canvas can come back blank from "Save as PDF"; two `<path>`s of pure vector ink cannot,
   * and the quiet zone is drawn *inside* the box, so the printed footprint stays exactly the band.
   */
  const markup = renderToString(
    createElement(QRCodeSVG, {
      value: verifyUrl('RCP-MAIN-20261226-AOTF', 'https://uchpos.vercel.app'),
      size: PRINT_QR_SIZE_PX.duplicate_a4,
      marginSize: QR_QUIET_ZONE_MODULES,
    }),
  );

  it('ships as vector ink on white, the markup a PDF driver cannot blank out', () => {
    expect(markup.startsWith('<svg')).toBe(true);
    expect(markup).not.toContain('canvas');
    expect(markup).toContain(`width="${PRINT_QR_SIZE_PX.duplicate_a4}"`);
    expect(markup).toContain(`height="${PRINT_QR_SIZE_PX.duplicate_a4}"`);
    expect(markup).toContain('fill="#FFFFFF"');
    expect(markup).toContain('fill="#000000"');
    expect(markup).toContain('shape-rendering="crispEdges"');
  });

  it('draws the quiet zone inside the box, so the sheet keeps its full width', () => {
    const modules = Number(markup.match(/viewBox="0 0 (\d+) \d+"/)?.[1]);
    expect(Number.isFinite(modules)).toBe(true);
    expect(modules).toBeGreaterThan(2 * QR_QUIET_ZONE_MODULES);
    expect(PRINT_QR_SIZE_PX.duplicate_a4).toBeGreaterThanOrEqual(modules * 2.5);
  });

  it('lands in the 90-110px band and keeps the shared quiet zone', () => {
    expect(PRINT_QR_SIZE_PX.duplicate_a4).toBeGreaterThanOrEqual(90);
    expect(PRINT_QR_SIZE_PX.duplicate_a4).toBeLessThanOrEqual(110);
    expect(doc).toContain('size={PRINT_QR_SIZE_PX.duplicate_a4}');
    expect(doc).toContain('marginSize={QR_QUIET_ZONE_MODULES}');
    expect(QR_QUIET_ZONE_MODULES).toBeGreaterThanOrEqual(2);
  });

  it('encodes the deployed verify address, once, the same one it prints beside it', () => {
    expect(doc).toContain('const verifyHref = verifyUrl(receipt.receipt_no, window.location.origin)');
    expect(doc.match(/verifyUrl\(/g)).toHaveLength(1);
    expect(doc).toContain('Verify or reprint this receipt any time: {verifyHref}');
    expect(verifyUrl('RCP-MAIN-20261226-AOTF', 'http://localhost:5173')).toBe(
      'https://uchpos.vercel.app/#/verify/RCP-MAIN-20261226-AOTF',
    );
  });

  it('says what the code is for, and keeps the sheet in black on white', () => {
    expect(doc).toContain('Scan to verify receipt &amp; warranty');
    expect(doc).toContain('Powered by UchPOS');
    expect(doc).toContain('className="dup-qr-caption"');
    expect(sheet).toContain('color: #000');
    expect(sheet).toContain('background: #fff');
  });

  it('closes the sheet with one crisp rule and holds the code clear of the text', () => {
    expect(doc).toContain('className="dup-close"');
    expect(doc).toContain('className="dup-foot-lines"');
    expect(close).toContain('border-top: 1px solid #000');
    expect(close).toContain('display: flex');
    expect(close).toContain('justify-content: space-between');
    expect(close).toContain('padding-top: 5mm');
    expect(ruleBody(/\.receipt-duplicate \.dup-qr\s*\{/)).toContain('flex: 0 0 auto');
    expect(ruleBody(/\.receipt-duplicate \.dup-foot-lines\s*\{/)).toContain('min-width: 0');
  });

  it('travels inside the foot the one-page contract already refuses to split', () => {
    expect(doc.indexOf('invoice-foot dup-foot')).toBeLessThan(doc.indexOf('<QRCodeSVG'));
    expect(doc.indexOf('invoice-foot dup-foot')).toBeLessThan(doc.indexOf('<div className="dup-close">'));
  });
});

describe('one page, through the portal it already had', () => {
  it('still prints from a copy portalled onto <body>', () => {
    expect(verifySource).toContain('createPortal(');
    expect(verifySource).toContain('<div id="receipt-print-area" className="hidden print:block">');
    expect(verifySource).toContain('document.body');
    expect(verifySource).toContain('<PublicReceiptDoc receipt={receipt} />');
    expect(verifySource).toContain('className="receipt-page"');
  });

  it('keeps the blocks the one-page contract binds together', () => {
    expect(doc).toContain('invoice-totals dup-totals');
    expect(doc).toContain('invoice-foot dup-foot');
    expect(ruleBody(/#receipt-print-area \.receipt-header,[\s\S]*?\{/)).toContain('break-inside: avoid');
    expect(printBlock).toContain('#receipt-print-area tr');
    expect(printBlock).toContain('#receipt-print-area thead');
  });

  it('still lets the counter invoice print its ruled grid', () => {
    expect(ruleBody(/#receipt-print-area \.receipt\.invoice-a4 td,[\s\S]*?\{/)).toContain('border-width: 1px !important');
  });

  it('leaves the thermal rolls their own widths', () => {
    expect(ruleBody(/\.receipt\s*\{/)).toContain('width: 58mm');
    expect(ruleBody(/\.receipt\.receipt-80\s*\{/)).toContain('width: 80mm');
  });
});

describe("nothing private reaches the buyer's printer", () => {
  it('reads none of the till-only fields', () => {
    for (const field of [
      'cost_price',
      'wholesale',
      'profit',
      'margin_pct',
      'unit_price',
      '_id',
      'tenant_id',
      'branch_id',
      'sale_id',
      'cashier',
      'served_by',
      'staff',
      'discount',
    ]) {
      expect(doc).not.toContain(field);
    }
  });

  it('names the public fields it is built from', () => {
    for (const field of [
      'receipt.store.name',
      'receipt.receipt_no',
      'receipt.purchased_at',
      'receipt.total',
      'item.identifier',
      'item.qty',
    ]) {
      expect(doc).toContain(field);
    }
  });
});
