import { describe, expect, it } from 'vitest';
import {
  POD_NOTE_MAX_CHARS,
  POD_RECIPIENT_MAX_CHARS,
  podDraftError,
  podPatch,
} from '../src/lib/deliveryPod';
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
