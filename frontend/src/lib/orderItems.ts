import { collapseRepeatedBrand } from './deviceName';
import type { SaleItem } from './types';

/**
 * One sale's item list, told three different ways for the same cell: a single line that needs no toggle,
 * a collapsed summary that keeps the row the height of its neighbours, and the full list behind it.
 *
 * The names come back already brand-collapsed. Sale lines keep the name they were rung up with, so rows
 * written before the till stopped doubling the brand still read "Samsung Samsung Galaxy S22 Ultra" in
 * the database — a list view is where a customer notices, and there is no reason to show it to them.
 */

export interface ItemSummary {
  /** The line shown while the cell is collapsed — the first item, truncated by CSS, not by us. */
  lead: string;
  /** How many lines the toggle is hiding. */
  hidden: number;
  /** `3 items` — what a narrow mobile card has room for instead of the item's name. */
  countLabel: string;
  /** Every line the expanded cell shows. */
  lines: string[];
  /** A one-item order is already one line, so it gets no button. */
  collapsible: boolean;
}

export function itemLine(item: SaleItem): string {
  return `${item.qty}× ${collapseRepeatedBrand(item.name)}`;
}

export function summarizeItems(items: SaleItem[]): ItemSummary {
  const lines = items.map(itemLine);
  return {
    lead: lines[0] ?? '',
    hidden: Math.max(lines.length - 1, 0),
    countLabel: `${lines.length} item${lines.length === 1 ? '' : 's'}`,
    lines,
    collapsible: lines.length > 1,
  };
}

export function moreLabel(hidden: number): string {
  return `+${hidden} more`;
}

/**
 * The row's own affordances sit behind this cell in some views — opening the detail modal because the
 * cashier meant to open the item list is the kind of mistake that gets a receipt cancelled midway. The
 * hand-off lives here so the desktop table and the mobile card cannot drift apart.
 */
export function toggleItemsCell(event: { stopPropagation(): void }, onToggle: () => void): void {
  event.stopPropagation();
  onToggle();
}

/**
 * Search has to keep answering for every line in the order, not just the one the collapsed cell shows —
 * otherwise the item vanishes from the moment the list gets shorter. The raw name is matched alongside
 * the collapsed one so a search typed from an old printed receipt still lands.
 */
export function itemSearchHaystack(items: SaleItem[]): string {
  return items
    .flatMap((item) => [item.name ?? '', collapseRepeatedBrand(item.name), item.serial_or_sku ?? ''])
    .join(' ')
    .toLowerCase();
}

/** Which rows actually have a toggle, so "Expand all" can count them and be told apart from "Collapse all". */
export function multiItemKeys<T>(
  rows: readonly T[],
  keyOf: (row: T) => string,
  itemsOf: (row: T) => SaleItem[] | undefined,
): string[] {
  return rows.filter((row) => (itemsOf(row)?.length ?? 0) > 1).map(keyOf);
}

export function toggleKey(current: ReadonlySet<string>, key: string): Set<string> {
  const next = new Set(current);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return next;
}

/**
 * One button for both directions, named after what it is about to do rather than the state it leaves
 * behind — a list where everything is already open reads as "Expand all" to anyone who did not tick it.
 */
export function bulkToggleLabel(allOpen: boolean): 'Collapse all' | 'Expand all' {
  return allOpen ? 'Collapse all' : 'Expand all';
}

export function allRowsOpen(openKeys: ReadonlySet<string>, keys: readonly string[]): boolean {
  return keys.length > 0 && keys.every((key) => openKeys.has(key));
}
