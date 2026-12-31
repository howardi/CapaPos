import { dispatchSplit, holdsMoney } from './deliveryPod';
import type { DeliveryStatus, Sale } from './types';

/**
 * What the Deliveries queue is filtered by, in one object so "are any filters on?" and "reset them
 * all" stay a single truth. A screen that kept these as loose variables would have to remember the
 * list in two places and drifts the moment someone adds a fifth filter.
 */
export interface DeliveryFilters {
  search: string;
  status: 'all' | DeliveryStatus;
  rider: string;
  podOnly: boolean;
  archived: boolean;
}

export const NO_DELIVERY_FILTERS: DeliveryFilters = {
  search: '',
  status: 'all',
  rider: 'all',
  podOnly: false,
  archived: false,
};

/** Whitespace alone is not a filter — clearing on a stray space would look like the button did nothing. */
export function filtersActive(filters: DeliveryFilters): boolean {
  return (
    filters.search.trim() !== '' ||
    filters.status !== 'all' ||
    filters.rider !== 'all' ||
    filters.podOnly ||
    filters.archived
  );
}

export function deliveryWord(count: number): string {
  return count === 1 ? 'delivery' : 'deliveries';
}

export function pluralDeliveries(count: number): string {
  return `${count} ${deliveryWord(count)}`;
}

/**
 * A parcel may leave the active queue once it is handed over and the rider's cash is back.
 *
 * "Delivered" alone is not enough: archiving a parcel whose POD money is still on the road would hide
 * the exact figure an owner needs at closing, which is how cash goes missing quietly. A `failed` parcel
 * stays too — it usually means stock has to come back or a refund is owed, so it is unfinished work.
 */
export function isArchivable(sale: Sale): boolean {
  return sale.delivery_status === 'delivered' && !holdsMoney(sale);
}

export function archivableIds(rows: Sale[]): string[] {
  return rows.filter(isArchivable).map((sale) => sale.id);
}

/** Everything the owner picked that may actually be archived — a stale id from a re-render is dropped. */
export function archivableSelection(rows: Sale[], selected: ReadonlySet<string>): Sale[] {
  return rows.filter((sale) => selected.has(sale.id) && isArchivable(sale));
}

export function archiveQuestion(count: number): string {
  return `Archive ${count} selected ${deliveryWord(
    count,
  )} from the active list? Receipts and sales history will remain intact.`;
}

/** Only the owner and managers tidy the queue; a till clearing parcels it still owes for is not its call. */
export function canArchive(role: string | undefined): boolean {
  return role !== undefined && role !== 'cashier';
}

/**
 * The archived flag hides a row from the default queue and nothing else. Totals, receipts and the
 * public `/verify/<receipt_no>` link are untouched, which is the whole point of a soft hide.
 */
export function dropArchived(rows: Sale[], showArchived: boolean): Sale[] {
  return showArchived ? rows : rows.filter((sale) => !sale.delivery_archived);
}

/** Money a parcel represents, kept separate from the hide so a test can prove archiving never moves it. */
export function itemsDueOf(sale: Sale): number {
  return dispatchSplit(sale).itemsDue;
}
