import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  allRowsOpen,
  bulkToggleLabel,
  itemLine,
  itemSearchHaystack,
  moreLabel,
  multiItemKeys,
  summarizeItems,
  toggleItemsCell,
  toggleKey,
} from '../src/lib/orderItems';
import { item, sale } from './factories';
import type { Sale, SaleItem } from '../src/lib/types';

/**
 * A receipt list where one six-accessory order grows its row to six lines is a list you stop reading.
 * These helpers decide what a row shows while collapsed, what it shows once opened, and — the part that
 * cannot be tested from a node process — that the toggle belongs to the cell and not to the row.
 */

const salesSource = readFileSync(new URL('../src/pages/SalesPage.tsx', import.meta.url), 'utf8');
const cellSource = readFileSync(new URL('../src/components/ItemsCell.tsx', import.meta.url), 'utf8');

function order(items: SaleItem[]): Sale {
  return sale({ items });
}

const single = order([item({ name: 'Anker Nano II 65W', qty: 1, unit_price: 1_500, cost_price: 900 })]);
const trio = order([
  item({ name: 'Anker Nano II 65W', qty: 1, unit_price: 1_500, cost_price: 900, serial_or_sku: 'ANK-65W' }),
  item({ name: 'Samsung Samsung Galaxy S22 Ultra', qty: 1, unit_price: 480_000, cost_price: 410_000, serial_or_sku: 'IMEI-1' }),
  item({ name: 'USB-C Cable 1m', qty: 2, unit_price: 800, cost_price: 300, serial_or_sku: 'CB-USBC' }),
]);

describe('a one-item order needs no toggle', () => {
  it('is already a single line', () => {
    const summary = summarizeItems(single.items);
    expect(summary.collapsible).toBe(false);
    expect(summary.lead).toBe('1× Anker Nano II 65W');
    expect(summary.lines).toEqual(['1× Anker Nano II 65W']);
    expect(summary.hidden).toBe(0);
  });

  it('reads the quantity the receipt charged', () => {
    expect(itemLine(item({ name: 'Case', qty: 3, unit_price: 100, cost_price: 50 }))).toBe('3× Case');
  });

  it('says nothing for an order with no lines', () => {
    expect(summarizeItems([])).toEqual({ lead: '', hidden: 0, countLabel: '0 items', lines: [], collapsible: false });
  });
});

describe('a multi-item order collapses to one line', () => {
  const summary = summarizeItems(trio.items);

  it('keeps the first item as the preview and counts the rest', () => {
    expect(summary.collapsible).toBe(true);
    expect(summary.lead).toBe('1× Anker Nano II 65W');
    expect(summary.hidden).toBe(2);
    expect(moreLabel(summary.hidden)).toBe('+2 more');
  });

  it('offers the narrow mobile wording', () => {
    expect(summary.countLabel).toBe('3 items');
    expect(summarizeItems(single.items).countLabel).toBe('1 item');
  });

  it('shows every line when expanded', () => {
    expect(summary.lines).toEqual([
      '1× Anker Nano II 65W',
      '1× Samsung Galaxy S22 Ultra',
      '2× USB-C Cable 1m',
    ]);
  });
});

describe('brand deduplication', () => {
  it('collapses the doubled brand a legacy sale line carries', () => {
    expect(itemLine(trio.items[1])).toBe('1× Samsung Galaxy S22 Ultra');
  });

  it('leaves a name that merely starts with a repeated syllable alone', () => {
    expect(itemLine(item({ name: 'Mikano Oven Mikano 30L', qty: 1, unit_price: 100, cost_price: 50 }))).toBe(
      '1× Mikano Oven Mikano 30L',
    );
  });

  it('survives the blank names a hand-entered row can produce', () => {
    expect(itemLine(item({ name: '', qty: 1, unit_price: 100, cost_price: 50 }))).toBe('1× ');
  });
});

describe('the toggle belongs to the cell, not the row', () => {
  it('stops propagation before opening, so the detail modal never wakes up', () => {
    const calls: string[] = [];
    const event = { stopPropagation: () => calls.push('stop') };
    toggleItemsCell(event, () => calls.push('toggle'));
    expect(calls).toEqual(['stop', 'toggle']);
  });

  it('still toggles when nothing upstream is listening', () => {
    let opened = false;
    toggleItemsCell({ stopPropagation: () => {} }, () => {
      opened = true;
    });
    expect(opened).toBe(true);
  });
});

describe('search answers for every line while collapsed', () => {
  const haystack = itemSearchHaystack(trio.items);

  it('matches the item the preview is hiding', () => {
    expect(haystack).toContain('usb-c cable 1m');
    expect(haystack).toContain('cb-usbc');
  });

  it('matches both the doubled and the clean brand spelling', () => {
    expect(haystack).toContain('samsung samsung galaxy s22 ultra');
    expect(haystack).toContain('samsung galaxy s22 ultra');
  });

  it('stays safe on an order with nothing in it', () => {
    expect(itemSearchHaystack([])).toBe('');
    const blank = item({ name: '', qty: 1, unit_price: 0, cost_price: 0, serial_or_sku: '' });
    expect(itemSearchHaystack([blank]).trim()).toBe('');
  });
});

describe('expand all', () => {
  const rows = [single, trio, order([item({ name: 'Cable', qty: 1, unit_price: 100, cost_price: 50 })])];
  const keys = multiItemKeys(rows, (row) => row.id, (row) => row.items);

  it('counts only the rows that have a toggle', () => {
    expect(keys).toEqual([trio.id]);
    const wider = [...rows, order([])];
    expect(multiItemKeys(wider, (row) => row.id, (row) => row.items)).toEqual([trio.id]);
  });

  it('flips one key without mutating the set the row read from', () => {
    const before = new Set<string>();
    const next = toggleKey(before, trio.id);
    expect(next.has(trio.id)).toBe(true);
    expect(before.size).toBe(0);
    expect(toggleKey(next, trio.id).size).toBe(0);
  });

  it('names itself after the action it is about to take', () => {
    expect(allRowsOpen(new Set<string>(), keys)).toBe(false);
    expect(bulkToggleLabel(false)).toBe('Expand all');
    const opened = toggleKeysOf(keys);
    expect(allRowsOpen(opened, keys)).toBe(true);
    expect(bulkToggleLabel(allRowsOpen(opened, keys))).toBe('Collapse all');
  });

  it('refuses to call an empty list fully expanded', () => {
    expect(allRowsOpen(new Set(['x']), [])).toBe(false);
  });
});

function toggleKeysOf(keys: string[]): Set<string> {
  return keys.reduce<Set<string>>((acc, key) => toggleKey(acc, key), new Set());
}

describe('the collapsible cell is wired through the sales screens', () => {
  it('renders one shared cell in every multi-item view', () => {
    expect(salesSource).toContain('<ItemsCell');
    // Receipts table, Receipts mobile card, Deliveries table, Deliveries mobile card.
    expect(salesSource.split('<ItemsCell').length - 1).toBeGreaterThanOrEqual(4);
    expect(salesSource).toContain('narrow');
  });

  it('filters on the whole order rather than the visible line', () => {
    expect(salesSource).toContain('itemSearchHaystack(sale.items)');
  });

  it('carries the toolbar toggle into both tabs', () => {
    expect(salesSource).toContain('<ExpandItemsToggle');
    expect(salesSource.split('<ExpandItemsToggle').length - 1).toBe(2);
    expect(salesSource).toContain('multiItemKeys');
  });

  it('deduplicates the brand in the return lines too', () => {
    expect(salesSource).toContain('collapseRepeatedBrand(item.name)');
  });

  it('exposes the open state so the row is not mistaken for a link', () => {
    expect(cellSource).toContain('aria-expanded={open}');
    expect(cellSource).toContain('toggleItemsCell(event, onToggle)');
    expect(cellSource).toContain('rotate-180');
  });

  it('keeps a collapsed row to a single truncated line', () => {
    expect(cellSource).toContain('max-w-[240px]');
    expect(cellSource).toContain('truncate');
  });
});
