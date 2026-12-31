import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * A Z-report is read standing at a printer, and the blank page of paper that used to come out above the
 * store name was the till's own layout being printed along with it: the report sheet sat `position:
 * absolute` inside a fixed, bottom-anchored, `overflow-hidden` modal, so it started a page down, lost its
 * right edge, and — because an absolutely positioned box never paginates — lost every A4 section past the
 * first page.
 *
 * A node process cannot measure a print preview, so these gates pin the contract the layout is built from:
 * one sheet component that portals its own print copy onto `<body>`, print rules that take the rest of the
 * app out of the layout, and a paper box with a real gutter, tabular figures and the naira face.
 */

const css = readFileSync(new URL('../src/index.css', import.meta.url), 'utf8');
const sheetSource = readFileSync(new URL('../src/components/ZReportSheet.tsx', import.meta.url), 'utf8');
const shiftsSource = readFileSync(new URL('../src/pages/ShiftsPage.tsx', import.meta.url), 'utf8');
const zreportSource = readFileSync(new URL('../src/pages/ZReportPage.tsx', import.meta.url), 'utf8');

/** The body of the first rule whose opener matches, so an assertion can never land on a comment. */
function ruleBody(opener: RegExp): string {
  const match = css.match(opener);
  if (!match) throw new Error(`no .css rule matching ${opener}`);
  const start = (match.index ?? 0) + match[0].length;
  return css.slice(start, css.indexOf('}', start));
}

const printBlock = css.slice(css.indexOf('@media print'));
const sheetBox = ruleBody(/\.zreport-sheet\s*\{/);
const thermalSheet = ruleBody(/\.zreport-sheet\.zreport-80\s*\{/);
const a4Sheet = ruleBody(/\.zreport-sheet\.zreport-a4\s*\{/);
const printHost = ruleBody(/body > #zreport-print-area\s*\{/);
const rollBox = ruleBody(/\.zreport-80,\s*\.zreport-80 \*\s*\{/);
const rollSummary = ruleBody(/\.zreport-80 \.zreport-summary\s*\{/);
const rollSummaryBox = ruleBody(/\.zreport-80 \.zreport-summary > \*\s*\{/);
const rollRow = ruleBody(/\.zreport-80 \.flex\.justify-between\s*\{/);
const rollLabel = ruleBody(/\.zreport-80 \.flex\.justify-between > :first-child\s*\{/);
const rollAmount = ruleBody(/\.zreport-80 \.flex\.justify-between > :last-child\s*\{/);
const rollFont = (utility: string) => ruleBody(new RegExp(`\\.zreport-80 \\.(text-${utility})\\s*\\{`));

/** The report markup only, not the toolbar that surrounds it on the page. */
function sheetRegion(source: string): string {
  const start = source.indexOf('<ZReportSheet');
  const end = source.indexOf('</ZReportSheet>');
  if (start === -1 || end === -1) throw new Error('no <ZReportSheet> region');
  return source.slice(start, end);
}

describe('the z-report paper box', () => {
  it('is paper, not a panel: white sheet, black ink, centred on the page', () => {
    expect(sheetBox).toContain('background: #fff');
    expect(sheetBox).toContain('color: #000');
    expect(sheetBox).toContain('margin: 0 auto');
    expect(sheetBox).toContain('box-sizing: border-box');
  });

  it('carries the naira face and tabular figures the money columns are set on', () => {
    expect(sheetBox).toContain("'UchPos Naira'");
    expect(sheetBox).toContain('font-variant-numeric: tabular-nums');
  });

  it('takes the page box on the roll and keeps a gutter inside the head', () => {
    expect(thermalSheet).toContain('width: 100%');
    expect(thermalSheet).toContain('max-width: 80mm');
    const padding = thermalSheet.match(/padding:\s*(\d+)mm (\d+)mm/);
    expect(padding).not.toBeNull();
    expect(Number(padding![1])).toBeGreaterThanOrEqual(4);
    expect(Number(padding![2])).toBeGreaterThanOrEqual(3);
    expect(Number(padding![2])).toBeLessThan(Number(padding![1]));
  });

  it('takes the page box on A4 and keeps its 10mm / 12mm margin', () => {
    expect(a4Sheet).toContain('width: 100%');
    expect(a4Sheet).toContain('max-width: 210mm');
    expect(a4Sheet).toContain('padding: 10mm 12mm');
  });

  it('follows the length of the report instead of being propped to a page', () => {
    expect(thermalSheet).toContain('height: auto');
    expect(a4Sheet).toContain('height: auto');
    expect(thermalSheet).not.toContain('min-height');
    expect(a4Sheet).not.toContain('min-height');
  });

  it('lifts the small report lines to 8.5pt on paper', () => {
    expect(ruleBody(/\.zreport-sheet\.zreport-a4 \.zreport-small\s*\{/)).toContain('font-size: 8.5pt');
  });

  it('replaces the bare width rule the preview used to be built from', () => {
    expect(css).not.toMatch(/^\.zreport-80\s*\{/m);
    expect(css).not.toContain('zreport-80 mx-auto');
  });
});

describe('nothing on the roll reaches past its right edge', () => {
  it('clips nothing by making every box in the roll measure the roll', () => {
    expect(rollBox).toContain('box-sizing: border-box');
    expect(rollBox).toContain('max-width: 100%');
    expect(thermalSheet).toContain('overflow-wrap: break-word');
  });

  it('lets the three summary boxes give up gap and padding before the figures give up digits', () => {
    expect(rollSummary).toContain('gap: 4px');
    expect(rollSummaryBox).toContain('min-width: 0');
    expect(rollSummaryBox).toContain('padding: 4px 2px');
  });

  it.each([
    ['table cells and labels', 'xs', 8],
    ['row lines', 'sm', 8.5],
    ['the Net Total', 'base', 10],
  ])('sets %s on the roll to %spt', (_label, utility, pt) => {
    expect(rollFont(utility)).toContain(`font-size: ${pt}pt`);
  });

  it('wraps the label and shrinks the amount never', () => {
    expect(rollRow).toContain('gap: 6px');
    expect(rollLabel).toContain('min-width: 0');
    expect(rollAmount).toContain('flex-shrink: 0');
    expect(rollAmount).toContain('text-align: right');
  });

  it('hangs those rules off a marker class both reports actually carry', () => {
    expect(zreportSource).toContain('zreport-summary');
    expect(shiftsSource).toContain('zreport-summary');
  });

  it('leaves the A4 sheet on its own geometry', () => {
    expect(a4Sheet).toContain('max-width: 210mm');
    expect(a4Sheet).toContain('padding: 10mm 12mm');
    expect(css).not.toMatch(/\.zreport-a4[^,{]*\{[^}]*(?:max-width:\s*80mm|font-size:\s*8pt)/);
  });
});

describe('the print wrapper starts at the top', () => {
  it('drops the absolute positioning that landed the report under a blank page', () => {
    expect(printBlock).not.toMatch(/#zreport-print-area\s*\{[^}]*position:\s*absolute/);
  });

  it('takes the till out of the layout, not just out of sight', () => {
    expect(printBlock).toContain('body:has(> #zreport-print-area) > *:not(#zreport-print-area)');
    const isolation = ruleBody(/body:has\(> #zreport-print-area\) > \*:not\(#zreport-print-area\)\s*\{/);
    expect(isolation).toContain('display: none !important');
  });

  it('prints as normal top-of-flow block content so a long report paginates', () => {
    expect(printHost).toContain('position: static');
    expect(printHost).toContain('display: block');
    expect(printHost).toContain('width: 100%');
    expect(printHost).toContain('margin: 0');
    expect(printHost).toContain('background: #fff');
  });

  it('keeps the page margin zero, which is what the sheet gutter is measured against', () => {
    expect(ruleBody(/@page\s*\{/)).toContain('margin: 0');
  });

  it('prints the roll in one ink and leaves the A4 negatives coloured', () => {
    const ink = ruleBody(/body > #zreport-print-area \.zreport-80,[\s\S]*?\{/);
    expect(ink).toContain('color: #000 !important');
    expect(ink).toContain('border-color: #000 !important');
    expect(printBlock).not.toMatch(/\.zreport-a4[^{]*\{[^}]*color: #000 !important/);
  });

  it('keeps summary sections whole and binds each heading to its table', () => {
    const blocks = ruleBody(/body > #zreport-print-area \.zreport-sheet > \*,[\s\S]*?\{/);
    expect(blocks).toContain('break-inside: avoid');
    expect(printBlock).toContain('body > #zreport-print-area .zreport-sheet h3');
    expect(ruleBody(/body > #zreport-print-area \.zreport-sheet h3\s*\{/)).toContain('break-after: avoid');
  });
});

describe('one sheet, mounted twice', () => {
  it('portals its own print copy onto <body> behind the hidden-until-print flag', () => {
    expect(sheetSource).toContain('createPortal(');
    expect(sheetSource).toContain('document.body');
    expect(sheetSource).toContain('id="zreport-print-area"');
    expect(sheetSource).toContain('className="hidden print:block"');
  });

  it('prints the same element it previews, so paper cannot disagree with the pane', () => {
    expect(sheetSource.match(/\{sheet\}/g)?.length).toBe(2);
    expect(sheetSource).toContain('zreport-sheet ${thermal');
  });

  it('owns the heading block both reports used to hand-roll', () => {
    expect(sheetSource).toContain('<StoreHeader');
    expect(sheetSource).toContain('zreport-small');
    expect(sheetSource).toContain('border-b-2 border-slate-900');
  });
});

describe('both z-report surfaces use it', () => {
  it.each([
    ['ShiftsPage', shiftsSource, 'Shift Z-Report'],
    ['ZReportPage', zreportSource, 'End-of-Day Z-Report'],
  ])('%s renders <%s> through the shared sheet and no longer hand-writes a print area', (_name, source, title) => {
    expect(source).toContain('<ZReportSheet');
    expect(source).toContain(`title="${title}"`);
    expect(source).not.toContain('id="zreport-print-area"');
    expect(source).not.toContain("import { StoreHeader } from '../components/StoreHeader'");
  });

  it.each([
    ['ShiftsPage', sheetRegion(shiftsSource)],
    ['ZReportPage', sheetRegion(zreportSource)],
  ])('%s sheet carries nothing that pushes content down the page', (_name, region) => {
    for (const anchor of ['mt-auto', 'min-h-screen', 'justify-end', 'items-end', 'justify-center', 'h-[']) {
      expect(region).not.toContain(anchor);
    }
  });

  it('keeps the label-left / amount-right rows and the drawer reconciliation on the report', () => {
    expect(shiftsSource).toContain('text-right font-semibold');
    expect(shiftsSource).toContain('Cash Reconciliation');
    expect(shiftsSource).toContain('Tenders Taken');
    expect(zreportSource).toContain('Payments Received');
    expect(zreportSource).toContain('Sales Breakdown');
  });

  it('marks its fine print with the sheet class instead of a sub-8.5pt utility', () => {
    expect(sheetRegion(shiftsSource)).toContain('zreport-small');
    expect(sheetRegion(zreportSource)).toContain('zreport-small');
    expect(sheetRegion(shiftsSource)).not.toContain('text-[10px]');
    expect(sheetRegion(zreportSource)).not.toContain('text-[10px]');
  });
});

describe('the other print documents keep their own contract', () => {
  it('leaves the receipt portal isolation intact', () => {
    expect(printBlock).toContain('body:has(> #receipt-print-area) > *:not(#receipt-print-area)');
    expect(ruleBody(/body > #receipt-print-area\s*\{/)).toContain('position: static');
  });

  it('still prints every other area absolutely, since none of them is portalled', () => {
    expect(printBlock).toMatch(/#pnl-print-area\s*\{[^}]*position: absolute/);
    expect(printBlock).toMatch(/#label-print-area\s*\{[^}]*position: absolute/);
  });
});
