import { describe, expect, it } from 'vitest';
import {
  POD_NOTE_MAX_CHARS,
  POD_RECIPIENT_MAX_CHARS,
  dispatchFeePayer,
  dispatchSplit,
  podAmountDue,
  podDraftError,
  podPatch,
} from '../src/lib/deliveryPod';
import { computeTotals } from '../src/lib/money';
import { PRODUCT_IMAGE_BUDGET, SIGNATURE_MAX_BYTES } from '../src/lib/images';
import {
  describeSyncEvent,
  diffRecords,
  isIdenticalToServer,
  localDocFor,
  recordIdFor,
  serverDocFor,
} from '../src/lib/syncConflicts';
import type { SyncEvent } from '../src/lib/types';

// backend/app/routes/sync.py — the ceilings a push is accepted against. A client that lets a rider
// past its own form still gets the delivery bounced as a conflict, which is discovered back at the
// shop rather than at the door.
const SERVER_SIGNATURE_CEILING = 45_000;
const SERVER_PHOTO_CEILING = 52_000;
const SERVER_RECIPIENT_LIMIT = 120;
const SERVER_NOTE_LIMIT = 300;

const MARK = 'data:image/png;base64,iVBORw0KGgo=';
const PHOTO = 'data:image/webp;base64,UklGRg==';

function draft(overrides: Partial<Parameters<typeof podDraftError>[0]> = {}) {
  return {
    recipient: 'Zainab Obi',
    signature: MARK,
    note: 'Left with the security desk at Block C.',
    photo: PHOTO,
    by: 'usr-4',
    byName: 'Praise',
    ...overrides,
  };
}

/** Mirrors the payload `updateSaleDelivery` queues when a rider closes a parcel at the door. */
function podEvent(payload: Record<string, unknown>): SyncEvent {
  return {
    client_event_id: 'evt-7',
    entity_type: 'sale_delivery',
    action: 'update',
    payload,
    created_at: '2026-12-30T14:00:00.000Z',
    status: 'conflict',
    attempts: 1,
  };
}

const POD_PAYLOAD = {
  sale_id: 'sal-9',
  receipt_no: 'MAIN-0042',
  delivery_status: 'delivered',
  delivered_at: '2026-12-30T14:00:00.000Z',
  ...podPatch(draft()),
  updated_at: '2026-12-30T14:00:00.000Z',
};

/** The whole sale as the server holds it — money, rider and till signature included. */
const SERVER_SALE: Record<string, unknown> = {
  _id: 'sal-9',
  tenant_id: 'ten-1',
  receipt_no: 'MAIN-0042',
  total: 150000,
  customer_signature: 'data:image/png;base64,TILL=',
  rider_name: 'Praise',
  delivery_status: 'out_for_delivery',
  pod_recipient: '',
  pod_signature: '',
  pod_settled: false,
};

describe('proof of delivery ceilings', () => {
  it('keeps the client budgets pinned to the server guards', () => {
    expect(SIGNATURE_MAX_BYTES).toBeLessThanOrEqual(SERVER_SIGNATURE_CEILING);
    expect(PRODUCT_IMAGE_BUDGET.maxBytes).toBeLessThanOrEqual(SERVER_PHOTO_CEILING);
    expect(POD_RECIPIENT_MAX_CHARS).toBe(SERVER_RECIPIENT_LIMIT);
    expect(POD_NOTE_MAX_CHARS).toBe(SERVER_NOTE_LIMIT);
  });

  it('accepts a full doorstep proof', () => {
    expect(podDraftError(draft())).toBe('');
    expect(podDraftError(draft({ photo: '' }))).toBe('');
  });

  it('refuses a delivery with nobody named', () => {
    expect(podDraftError(draft({ recipient: '   ' }))).toMatch(/whoever collected/);
  });

  it('refuses a parcel closed without a mark', () => {
    expect(podDraftError(draft({ signature: '' }))).toMatch(/sign in the box/);
  });

  it('blocks markup where a raster belongs', () => {
    const svg = 'data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+';
    expect(podDraftError(draft({ signature: svg }))).toMatch(/PNG, WebP or JPEG/);
    expect(podDraftError(draft({ photo: svg }))).toMatch(/PNG, WebP or JPEG/);
  });

  it('blocks an oversize blob before it can stall the outbox', () => {
    expect(podDraftError(draft({ signature: `data:image/png;base64,${'A'.repeat(SIGNATURE_MAX_BYTES)}` }))).toMatch(
      /too detailed/,
    );
    expect(podDraftError(draft({ photo: `data:image/jpeg;base64,${'A'.repeat(PRODUCT_IMAGE_BUDGET.maxBytes)}` }))).toMatch(
      /larger than this store/,
    );
  });

  it('trims and caps the copy it writes to the sale', () => {
    const patch = podPatch(
      draft({ recipient: `  ${'R'.repeat(200)}  `, note: 'n'.repeat(400), by: 'u'.repeat(90), byName: 'N'.repeat(200) }),
    );
    expect(patch.pod_recipient).toHaveLength(POD_RECIPIENT_MAX_CHARS);
    expect(patch.pod_note).toHaveLength(POD_NOTE_MAX_CHARS);
    expect(patch.pod_by).toHaveLength(64);
    expect(patch.pod_by_name).toHaveLength(120);
    expect(podPatch(draft({ recipient: ' Ada ' })).pod_recipient).toBe('Ada');
  });
});

describe('proof of delivery sync events', () => {
  it('keys the fight on the sale the parcel belongs to', () => {
    expect(recordIdFor('sale_delivery', POD_PAYLOAD)).toBe('sal-9');
  });

  it('names the row as a dispatch closing, not a mystery sale', () => {
    expect(describeSyncEvent(podEvent(POD_PAYLOAD))).toContain('MAIN-0042');
    expect(describeSyncEvent(podEvent(POD_PAYLOAD))).toContain('(delivered)');
  });

  it('carries the proof columns without the sale id', () => {
    expect(Object.keys(localDocFor(podEvent(POD_PAYLOAD))).sort()).toEqual(
      [
        'delivery_status',
        'delivered_at',
        'pod_by',
        'pod_by_name',
        'pod_note',
        'pod_photo',
        'pod_recipient',
        'pod_signature',
        'receipt_no',
        'updated_at',
      ].sort(),
    );
  });

  it('compares only what the doorstep tap speaks for', () => {
    const event = podEvent(POD_PAYLOAD);
    expect(Object.keys(serverDocFor(event, SERVER_SALE) ?? {})).not.toContain('total');
    expect(Object.keys(serverDocFor(event, SERVER_SALE) ?? {})).not.toContain('customer_signature');
    expect(
      diffRecords(localDocFor(event), serverDocFor(event, { ...SERVER_SALE, ...POD_PAYLOAD })),
    ).toEqual([]);
    expect(isIdenticalToServer(event, { ...SERVER_SALE, ...POD_PAYLOAD })).toBe(true);
  });

  it('reports the recipient when two tills close the same parcel differently', () => {
    const server = { ...SERVER_SALE, ...POD_PAYLOAD, pod_recipient: 'Ota Obi' };
    expect(
      diffRecords(localDocFor(podEvent(POD_PAYLOAD)), serverDocFor(podEvent(POD_PAYLOAD), server)),
    ).toEqual([{ field: 'pod_recipient', local: 'Zainab Obi', server: 'Ota Obi' }]);
  });
});

describe('dispatch money at checkout', () => {
  it('leaves nothing for the till when the goods are paid and only the fee is outstanding', () => {
    const totals = computeTotals([{ qty: 1, unit_price: 60000 }], 'none', 0, 10000);
    expect(totals.dispatchFee).toBe(10000);
    expect(podAmountDue({ subtotal: totals.subtotal, discountAmount: totals.discountAmount, paid: 60000 })).toBe(0);
  });

  it('keeps the fee out of the collect box when the goods are still owed', () => {
    const totals = computeTotals([{ qty: 1, unit_price: 60000 }], 'none', 0, 10000);
    expect(totals.total).toBe(70000);
    expect(podAmountDue({ subtotal: totals.subtotal, discountAmount: totals.discountAmount, paid: 10000 })).toBe(
      50000,
    );
  });

  it('answers to the discount but not to the delivery fee', () => {
    const free = computeTotals([{ qty: 1, unit_price: 60000 }], 'fixed', 5000, 0);
    const costly = computeTotals([{ qty: 1, unit_price: 60000 }], 'fixed', 5000, 25000);
    expect(costly.total).toBe(80000);
    expect(podAmountDue({ subtotal: free.subtotal, discountAmount: free.discountAmount, paid: 0 })).toBe(55000);
    expect(podAmountDue({ subtotal: costly.subtotal, discountAmount: costly.discountAmount, paid: 0 })).toBe(55000);
  });

  it('takes the amount the cashier keyed as it stands', () => {
    expect(podAmountDue({ subtotal: 60000, discountAmount: 0, paid: 10000, override: 42000 })).toBe(42000);
    expect(podAmountDue({ subtotal: 60000, discountAmount: 0, paid: 60000, override: 0 })).toBe(0);
    expect(podAmountDue({ subtotal: 60000, discountAmount: 0, paid: 0, override: -5 })).toBe(0);
  });

  it('reads a new receipt without subtracting the fee twice', () => {
    expect(
      dispatchSplit({ subtotal: 60000, discount_amount: 0, payments: [{ amount: 10000 }], pod_amount_due: 50000, dispatch_fee: 10000 }),
    ).toEqual({ riderFee: 10000, itemsDue: 50000 });
  });

  it('takes the fee back out of a receipt written before the split', () => {
    expect(
      dispatchSplit({ subtotal: 60000, discount_amount: 0, payments: [{ amount: 10000 }], pod_amount_due: 60000, dispatch_fee: 10000 }),
    ).toEqual({ riderFee: 10000, itemsDue: 50000 });
  });

  it('reads the same money off a fee-only legacy POD', () => {
    const goods = { subtotal: 60000, discount_amount: 0, payments: [{ amount: 60000 }], dispatch_fee: 10000 };
    expect(dispatchSplit({ ...goods, pod_amount_due: 10000 })).toEqual({ riderFee: 10000, itemsDue: 0 });
    expect(dispatchSplit({ ...goods, pod_amount_due: 0 })).toEqual({ riderFee: 10000, itemsDue: 0 });
  });

  it('trusts a hand-keyed amount rather than shaving a fee off it', () => {
    // ₦55,000 is neither the items balance (₦60,000) nor the old fee-inclusive figure (₦70,000), so it is
    // the cashier's own number and stays whole — subtracting the fee here would short the till.
    expect(
      dispatchSplit({ subtotal: 60000, discount_amount: 0, payments: [], pod_amount_due: 55000, dispatch_fee: 10000 }),
    ).toEqual({ riderFee: 10000, itemsDue: 55000 });
  });

  it('has nothing to split when delivery is free', () => {
    expect(
      dispatchSplit({ subtotal: 60000, discount_amount: 0, payments: [{ amount: 20000 }], pod_amount_due: 40000, dispatch_fee: 0 }),
    ).toEqual({ riderFee: 0, itemsDue: 40000 });
    expect(dispatchSplit({})).toEqual({ riderFee: 0, itemsDue: 0 });
  });
});

describe('dispatch fee payer', () => {
  it('round-trips the two names the POS writes', () => {
    expect(dispatchFeePayer({ dispatch_fee_payer: 'customer_on_delivery' })).toBe('customer_on_delivery');
    expect(dispatchFeePayer({ dispatch_fee_payer: 'store_prepaid' })).toBe('store_prepaid');
  });

  it('reads an absent or unrecognised payer as nothing recorded', () => {
    // A sale document is whatever the pushing client wrote, and this value is printed into a note that
    // tells a bike boy to ask a customer for money — anything that is not one of the two names says nothing.
    expect(dispatchFeePayer({})).toBeNull();
    expect(dispatchFeePayer({ dispatch_fee_payer: undefined })).toBeNull();
    expect(dispatchFeePayer({ dispatch_fee_payer: 'manager_decides' })).toBeNull();
    expect(dispatchFeePayer({ dispatch_fee_payer: 'STORE_PREPAID' })).toBeNull();
    expect(dispatchFeePayer({ dispatch_fee_payer: 42 })).toBeNull();
  });
});
