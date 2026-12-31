import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * The Dashboard is a glance screen: an owner scrolls to it, reads the top line, and leaves. Two of its boxes
 * are tall enough to be read while the page itself scrolls, which drags the column captions — RECEIPT, TIME,
 * CUSTOMER, ITEMS, TOTAL — and the "Low stock alerts" title up and out of view, so every number below them
 * has to be read by counting across from scratch. Capping each box turns it into its own pane: the caption
 * stays, the rows slide under it.
 *
 * The lock itself is not invented here. `.table-frame` already scrolls inside itself and already sticks its
 * `thead`, and a card can override its viewport-derived height with a plain utility because Tailwind's
 * utilities layer is ordered after the components layer. These gates pin the parts that could silently
 * undo that: which element ends up as the scroller, that the cap reaches the frame rather than a wrapper,
 * and that the mobile card branch — which has no column header at all — does not get a second scrollbar.
 */

const css = readFileSync(new URL('../src/index.css', import.meta.url), 'utf8');
const tableSource = readFileSync(new URL('../src/components/ResponsiveTable.tsx', import.meta.url), 'utf8');
const dashboardSource = readFileSync(new URL('../src/pages/DashboardPage.tsx', import.meta.url), 'utf8');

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
const thClass = ruleBody(/\.th\s*\{/);

describe('the frame is the scroller, so nothing above it can undo the lock', () => {
  it('overflows on both axes and stays its own stacking context', () => {
    expect(frame).toContain('overflow: auto');
    expect(frame).toContain('position: relative');
    expect(frame).toContain('z-index: 1');
  });

  it('sticks the header to the top of that frame, above the pinned first column', () => {
    expect(headCell).toContain('position: sticky');
    expect(headCell).toContain('top: 0');
    expect(Number(headCell.match(/z-index:\s*(\d+)/)?.[1])).toBeGreaterThan(10);
    expect(cornerCell).toContain('z-index: 30');
  });

  it('paints an opaque surface into the header cell so no row bleeds through', () => {
    expect(headCell).toContain('background-color: rgb(var(--c-navy-850))');
    expect(thClass).toContain('bg-navy-850');
    expect(thClass).toContain('border-b');
  });

  it('leaves a page-level cap in reach, because utilities are ordered after components', () => {
    expect(css.indexOf('@layer components {')).toBeLessThan(css.indexOf('@layer utilities {'));
    expect(frame).toContain('max-height: max(20rem,');
  });
});

describe('a table can be capped without disturbing every other table', () => {
  it('the frame takes extra classes through one opt-in prop', () => {
    expect(tableSource).toContain('frameClassName?: string');
    expect(tableSource).toContain('frameClassName,');
    expect(tableSource).toMatch(/className=\{`table-frame -mx-4 px-4 sm:mx-0 sm:px-0\$\{frameClassName \? ` \$\{frameClassName\}` : ''\}`\}/);
  });

  it('the phone card branch stays unbounded, so a swipe moves the page not a pane', () => {
    const mobileBranch = tableSource.slice(tableSource.indexOf('if (isMobile)'), tableSource.indexOf('className={`table-frame'));
    expect(mobileBranch).toContain('<div className="space-y-3">');
    expect(mobileBranch).not.toContain('frameClassName');
    expect(mobileBranch).not.toContain('overflow-y');
  });

  it('only the Dashboard asks for a cap today', () => {
    const pages = ['DashboardPage', 'SalesPage', 'InventoryPage', 'CustomersPage', 'PosPage', 'RepairsPage'];
    const uses = pages
      .map((page) => readFileSync(new URL(`../src/pages/${page}.tsx`, import.meta.url), 'utf8'))
      .filter((source) => source.includes('frameClassName='));
    expect(uses).toHaveLength(1);
    expect(uses[0]).toBe(dashboardSource);
  });
});

describe('the Dashboard boxes each scroll inside themselves', () => {
  it('Recent sales is capped on the frame that scrolls', () => {
    const tableCall = dashboardSource.slice(
      dashboardSource.indexOf('<ResponsiveTable'),
      dashboardSource.indexOf('mobileCard={(sale)'),
    );
    expect(tableCall).toContain('frameClassName="max-h-[340px]"');
    expect(tableCall).toContain('minWidth="620px"');
  });

  it('keeps the rounded clip on the card while the frame does the scrolling', () => {
    expect(dashboardSource).toContain('<div className="card overflow-hidden">');
    const cardOpen = dashboardSource.indexOf('<div className="card overflow-hidden">');
    const tableOpen = dashboardSource.indexOf('<ResponsiveTable', cardOpen);
    expect(tableOpen).toBeGreaterThan(-1);
    expect(tableOpen).toBeLessThan(cardOpen + 400);
  });

  it('Low stock alerts scrolls its item list, not the card', () => {
    const list = dashboardSource.slice(dashboardSource.indexOf('{alerts.length === 0'));
    const items = list.slice(0, list.indexOf('</ul>'));
    expect(items).toMatch(/<ul className="thin-scroll max-h-\[280px\] space-y-2 overflow-y-auto">/);
    // The title row is a sibling above the scroller, which is what keeps it on screen.
    expect(dashboardSource.indexOf('Low stock alerts')).toBeLessThan(dashboardSource.indexOf('max-h-[280px]'));
    expect(items).not.toContain('View all');
  });

  it('no ancestor of the item list clamps it twice', () => {
    const betweenTitleAndScroller = dashboardSource.slice(
      dashboardSource.indexOf('Low stock alerts'),
      dashboardSource.indexOf('<ul className='),
    );
    expect(betweenTitleAndScroller).toContain('View all');
    expect(betweenTitleAndScroller).not.toContain('overflow-');
    expect(betweenTitleAndScroller).not.toContain('max-h-[');
  });
});
