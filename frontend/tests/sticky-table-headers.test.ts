import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * A table header is the legend for a screenful of numbers. On a phone — where the rows are taller and
 * the viewport is shorter — it scrolls away after four rows and every column below it has to be read by
 * counting across from the first cell again. Locking the header inside the table's own scroller keeps the
 * legend on screen while the rows move, and keeps the page title, tabs and filters above it in view.
 *
 * The layout itself cannot be proven from a node process, so these gates pin the contract the layout is
 * built from: one shared frame class, applied by the shared table component and by each raw table, with
 * z-order that survives the already-pinned first column.
 */

const css = readFileSync(new URL('../src/index.css', import.meta.url), 'utf8');
const tableSource = readFileSync(new URL('../src/components/ResponsiveTable.tsx', import.meta.url), 'utf8');
const posSource = readFileSync(new URL('../src/pages/PosPage.tsx', import.meta.url), 'utf8');
const salesSource = readFileSync(new URL('../src/pages/SalesPage.tsx', import.meta.url), 'utf8');
const customersSource = readFileSync(new URL('../src/pages/CustomersPage.tsx', import.meta.url), 'utf8');

/** The body of the first rule whose opener matches, so an assertion can never land on a comment. */
function ruleBody(opener: RegExp): string {
  const match = css.match(opener);
  if (!match) throw new Error(`no .css rule matching ${opener}`);
  const start = (match.index ?? 0) + match[0].length;
  return css.slice(start, css.indexOf('}', start));
}

const frame = ruleBody(/\.table-frame\s*\{/);
const headCell = ruleBody(/\.table-frame thead th\s*\{/);
const cornerCell = ruleBody(/\.table-frame thead th:first-child\s*\{/);
const pinnedColumn = ruleBody(/\.sticky-first-col th:first-child,[\s\S]*?\{/);

describe('the shared table frame', () => {
  it('scrolls on both axes so the header has something to stick inside', () => {
    expect(frame).toContain('overflow: auto');
    expect(frame).toContain('position: relative');
  });

  it('bounds its height by the viewport instead of the length of the data', () => {
    expect(frame).toContain('max-height');
    expect(frame).toMatch(/max\(20rem, calc\(100dvh/);
  });

  it('clears the app header through the same variable Layout publishes', () => {
    expect(frame).toContain('var(--app-header-h)');
    expect(frame).toContain('--table-frame-offset, 15rem');
  });

  it('keeps a usable pane when the toolbar eats most of a short viewport', () => {
    expect(frame).toContain('max(20rem,');
  });

  it('stays a component-layer rule so a page can still cap it with a max-h utility', () => {
    const components = css.slice(css.indexOf('@layer components {'), css.indexOf('@layer utilities {'));
    expect(components).toContain('.table-frame {');
    expect(css.indexOf('@layer utilities {')).toBeGreaterThan(-1);
  });

  it('is its own stacking context so a header cannot punch through app chrome', () => {
    expect(frame).toContain('z-index: 1');
  });
});

describe('the locked header row', () => {
  it('pins every header cell to the top of the frame', () => {
    expect(headCell).toContain('position: sticky');
    expect(headCell).toContain('top: 0');
  });

  it('is opaque, so scrolling rows never bleed through the surface', () => {
    expect(headCell).toContain('background-color: rgb(var(--c-navy-850))');
    const th = ruleBody(/\.th\s*\{/);
    expect(th).toContain('bg-navy-850');
    expect(th).toContain('border-b');
  });

  it('is theme-driven, since only the colour variable changes under html.dark', () => {
    expect(headCell).not.toMatch(/#[0-9a-f]{3,6}/i);
    expect(css).toMatch(/html\.dark \{[^}]*--c-navy-850: 24 27 33/);
  });

  it('out-orders the pinned first column, which is sticky on both axes', () => {
    expect(Number(pinnedColumn.match(/z-index: (\d+)/)?.[1])).toBeLessThan(Number(headCell.match(/z-index: (\d+)/)?.[1]));
    expect(Number(cornerCell.match(/z-index: (\d+)/)?.[1])).toBeGreaterThan(
      Number(pinnedColumn.match(/z-index: (\d+)/)?.[1]),
    );
  });
});

describe('every in-app data table is framed', () => {
  it('through the shared component the pages render', () => {
    expect(tableSource).toContain('className={`table-frame -mx-4 px-4 sm:mx-0 sm:px-0');
    expect(tableSource).not.toContain('overflow-hidden');
  });

  it('in the header cell class that carries the surface and the rule', () => {
    expect(tableSource).toContain('className={`th ${ALIGN');
  });

  it('and through the raw tables the shared component never sees', () => {
    expect(posSource.match(/className="table-frame/g) ?? []).toHaveLength(1);
    expect(salesSource.match(/className="table-frame/g) ?? []).toHaveLength(2);
    expect(customersSource.match(/className="table-frame/g) ?? []).toHaveLength(1);
  });

  it('sized to the modal when the table lives inside one', () => {
    expect(salesSource).toContain('table-frame max-h-[55vh] overflow-x-auto');
    expect(customersSource).toContain('table-frame max-h-[40vh] overflow-x-auto');
  });

  it('leaving the POS cart on its own already-bounded height', () => {
    expect(posSource).toContain('table-frame max-h-44 overflow-auto');
    expect(posSource).toContain('lg:max-h-[55vh]');
  });
});

describe('paper and public copies keep their own flow', () => {
  /**
   * A sticky header inside a print document is a header that never repeats and a scroller that clips the
   * rows the printer was asked to put on paper. These render receipts, purchase orders and the public
   * verification sheet, so they must not inherit the frame.
   */
  const documents = [
    '../src/components/ReceiptView.tsx',
    '../src/components/RepairTicketView.tsx',
    '../src/pages/VerifyPage.tsx',
    '../src/pages/SignPage.tsx',
    '../src/pages/SuppliersPage.tsx',
    '../src/pages/ShiftsPage.tsx',
    '../src/pages/ZReportPage.tsx',
  ];

  it.each(documents)('%s renders unframed', (path) => {
    expect(readFileSync(new URL(path, import.meta.url), 'utf8')).not.toContain('table-frame');
  });

  it('leaving the table header rule free of any print override', () => {
    expect(css.slice(css.indexOf('@media print {'))).not.toContain('table-frame');
  });
});

describe('mobile cards are untouched', () => {
  it('because a stacked card has no column header to lock', () => {
    const mobileBranch = tableSource.slice(
      tableSource.indexOf('if (isMobile)'),
      tableSource.indexOf('className={`table-frame'),
    );
    expect(mobileBranch).toContain('<div className="space-y-3">');
    // Still the bare card surface — a row may add a pointer affordance, never a sticky frame.
    expect(mobileBranch).toContain('className={`card p-4');
    expect(mobileBranch).not.toContain('<table');
    expect(mobileBranch).not.toContain('table-frame');
  });
});
