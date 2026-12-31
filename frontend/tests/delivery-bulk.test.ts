import { describe, expect, it } from 'vitest';
import {
  NO_DELIVERY_FILTERS,
  archivableIds,
  archivableSelection,
  archiveQuestion,
  canArchive,
  deliveryWord,
  dropArchived,
  filtersActive,
  isArchivable,
  itemsDueOf,
  pluralDeliveries,
  type DeliveryFilters,
} from '../src/lib/deliveryBulk';
import { holdsMoney } from '../src/lib/deliveryPod';
import { sale } from './factories';
import type { Sale } from '../src/lib/types';

/**
 * The queue tidy-up. Everything here is a guard against one mistake: a control that looks like it is
 * clearing a list is standing a few pixels from a button that used to erase a receipt, so the tests
 * insist that archiving moves nothing but visibility.
 */

const deliveredSettled = sale({
  receipt_no: 'MAIN-0101',
  delivery_status: 'delivered',
  payment_on_delivery: true,
  pod_amount_due: 15_000,
  pod_settled: true,
  customer_signature: 'data:image/png;base64,SELLER=',
});

const deliveredOwing = sale({
  receipt_no: 'MAIN-0102',
  delivery_status: 'delivered',
  payment_on_delivery: true,
  pod_amount_due: 15_000,
  pod_settled: false,
});

const deliveredNothingOwed = sale({
  receipt_no: 'MAIN-0103',
  delivery_status: 'delivered',
  payment_on_delivery: true,
  pod_amount_due: 0,
  pod_settled: false,
});

const paidAtTill = sale({ receipt_no: 'MAIN-0104', delivery_status: 'delivered', payment_on_delivery: false });

const onTheRoad = sale({ receipt_no: 'MAIN-0105', delivery_status: 'out_for_delivery', payment_on_delivery: true });

const bounced = sale({ receipt_no: 'MAIN-0106', delivery_status: 'failed', payment_on_delivery: true });

const ROWS: Sale[] = [deliveredSettled, deliveredOwing, deliveredNothingOwed, paidAtTill, onTheRoad, bounced];

function withFilters(overrides: Partial<DeliveryFilters>): DeliveryFilters {
  return { ...NO_DELIVERY_FILTERS, ...overrides };
}

describe('delivery pluralisation', () => {
  it('says one delivery and two deliveries', () => {
    expect(deliveryWord(1)).toBe('delivery');
    expect(deliveryWord(2)).toBe('deliveries');
    expect(pluralDeliveries(1)).toBe('1 delivery');
    expect(pluralDeliveries(2)).toBe('2 deliveries');
  });

  it('pluralises zero the way the count reads on an empty list', () => {
    expect(pluralDeliveries(0)).toBe('0 deliveries');
  });

  it('spells the confirmation copy in both numbers', () => {
    expect(archiveQuestion(1)).toBe(
      'Archive 1 selected delivery from the active list? Receipts and sales history will remain intact.',
    );
    expect(archiveQuestion(2)).toBe(
      'Archive 2 selected deliveries from the active list? Receipts and sales history will remain intact.',
    );
  });
});

describe('clear filters visibility', () => {
  it('stays hidden while the list is untouched', () => {
    expect(filtersActive(NO_DELIVERY_FILTERS)).toBe(false);
  });

  it('wakes for any one of the five controls', () => {
    expect(filtersActive(withFilters({ search: 'praise' }))).toBe(true);
    expect(filtersActive(withFilters({ status: 'delivered' }))).toBe(true);
    expect(filtersActive(withFilters({ rider: 'rid-1' }))).toBe(true);
    expect(filtersActive(withFilters({ podOnly: true }))).toBe(true);
    expect(filtersActive(withFilters({ archived: true }))).toBe(true);
  });

  it('ignores a search box holding only a space', () => {
    expect(filtersActive(withFilters({ search: '   ' }))).toBe(false);
  });

  it('treats the rider dropdown default as no filter', () => {
    expect(filtersActive(withFilters({ rider: 'all' }))).toBe(false);
    expect(filtersActive(withFilters({ rider: 'unassigned' }))).toBe(true);
  });
});

describe('archivable parcels', () => {
  it('accepts a parcel that went out, came back and settled', () => {
    expect(isArchivable(deliveredSettled)).toBe(true);
    expect(isArchivable(paidAtTill)).toBe(true);
  });

  it('refuses to hide a parcel still carrying the till money', () => {
    expect(holdsMoney(deliveredOwing)).toBe(true);
    expect(isArchivable(deliveredOwing)).toBe(false);
  });

  it('accepts a delivered POD whose balance came down to nothing', () => {
    expect(holdsMoney(deliveredNothingOwed)).toBe(false);
    expect(isArchivable(deliveredNothingOwed)).toBe(true);
  });

  it('keeps an undelivered and a failed parcel on the board', () => {
    expect(isArchivable(onTheRoad)).toBe(false);
    expect(isArchivable(bounced)).toBe(false);
  });

  it('selects only the settled parcels out of a mixed list', () => {
    expect(archivableIds(ROWS)).toEqual([
      deliveredSettled.id,
      deliveredNothingOwed.id,
      paidAtTill.id,
    ]);
  });

  it('drops a tick that stopped being archivable after the filter moved', () => {
    const picked = new Set([deliveredSettled.id, deliveredOwing.id]);
    expect(archivableSelection(ROWS, picked).map((row) => row.id)).toEqual([deliveredSettled.id]);
  });
});

describe('archiving hides a row and nothing else', () => {
  const archived = ROWS.map((row, index) => (index === 0 ? { ...row, delivery_archived: true } : row));

  it('keeps the row off the default queue and back on the archived one', () => {
    expect(dropArchived(archived, false).map((row) => row.receipt_no)).not.toContain('MAIN-0101');
    expect(dropArchived(archived, false)).toHaveLength(ROWS.length - 1);
    expect(dropArchived(archived, true)).toHaveLength(ROWS.length);
  });

  it('writes no money, and reads the same money back off the hidden row', () => {
    const hidden = archived[0];
    expect(hidden.delivery_archived).toBe(true);
    expect(hidden.total).toBe(deliveredSettled.total);
    expect(hidden.subtotal).toBe(deliveredSettled.subtotal);
    expect(hidden.discount_amount).toBe(deliveredSettled.discount_amount);
    expect(hidden.payments).toBe(deliveredSettled.payments);
    expect(itemsDueOf(hidden)).toBe(itemsDueOf(deliveredSettled));
    expect(itemsDueOf(hidden)).toBe(15_000);
  });

  it('leaves the receipt and the proof a customer signed for intact', () => {
    const hidden = { ...deliveredSettled, delivery_archived: true };
    expect(hidden.receipt_no).toBe('MAIN-0101');
    expect(hidden.customer_signature).toBe('data:image/png;base64,SELLER=');
    expect(hidden.items).toEqual(deliveredSettled.items);
  });

  it('never touches the queue figures for the parcels left in view', () => {
    const visible = dropArchived(archived, false);
    expect(visible.reduce((sum, row) => sum + itemsDueOf(row), 0)).toBe(
      ROWS.filter((row) => row.id !== deliveredSettled.id).reduce((sum, row) => sum + itemsDueOf(row), 0),
    );
  });
});

describe('who may archive', () => {
  it('opens the control to an owner and a manager', () => {
    expect(canArchive('owner')).toBe(true);
    expect(canArchive('manager')).toBe(true);
  });

  it('shuts a cashier out of clearing the queue', () => {
    expect(canArchive('cashier')).toBe(false);
  });

  it('refuses a role it cannot name rather than guessing', () => {
    expect(canArchive(undefined)).toBe(false);
  });
});
