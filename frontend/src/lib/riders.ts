import { round2 } from './money';
import type { Rider } from './types';

/** What the till charges for this parcel: the rider's own rate, else the store's default, else free. */
export function riderDispatchFee(rider: Pick<Rider, 'default_fee'> | undefined, fallback?: number): number {
  const fee = rider?.default_fee;
  if (fee !== undefined && fee !== null && Number.isFinite(Number(fee))) return round2(Number(fee));
  return round2(fallback ?? 0);
}

/**
 * A rider the till has already sent a parcel with stays on the roster, switched off rather than
 * erased — the deliveries list is the store's evidence of who carried what. Only a rider who has
 * never been dispatched is worth deleting.
 */
export function canDeleteRider(dispatchedCount: number): boolean {
  return dispatchedCount === 0;
}

/** Directory rows: the picker's order, active first, then alphabetical. */
export function sortRiders<T extends Pick<Rider, 'name' | 'active'>>(riders: T[]): T[] {
  return [...riders].sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name));
}
