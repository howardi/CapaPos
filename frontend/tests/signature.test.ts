import { describe, expect, it } from 'vitest';
import {
  diffRecords,
  isIdenticalToServer,
  localDocFor,
  recordIdFor,
  serverDocFor,
} from '../src/lib/syncConflicts';
import { SIGNATURE_MAX_BYTES } from '../src/lib/images';
import type { SyncEvent } from '../src/lib/types';

/** Mirrors the payload `updateSaleSignature` queues. */
function signatureEvent(payload: Record<string, unknown>): SyncEvent {
  return {
    client_event_id: 'evt-1',
    entity_type: 'sale_signature',
    action: 'update',
    payload,
    created_at: '2026-12-29T10:00:00.000Z',
    status: 'conflict',
    attempts: 1,
  };
}

const MARK = 'data:image/png;base64,iVBORw0KGgo=';
const PAYLOAD = {
  sale_id: 'sal-1',
  receipt_no: 'MAIN-0001',
  customer_signature: MARK,
  customer_signed_at: '2026-12-29T10:00:00.000Z',
  customer_signed_name: '',
};

/** A sale as the server holds it, so partial-record events have something whole to meet. */
const SERVER_SALE = {
  _id: 'sal-1',
  tenant_id: 'ten-1',
  receipt_no: 'MAIN-0001',
  total: 15000,
  subtotal: 15000,
  status: 'completed',
  customer_signature: MARK,
  customer_signed_at: '2026-12-29T10:00:00.000Z',
  customer_signed_name: '',
  updated_at: '2026-12-28T09:00:00.000Z',
};

describe('signature sync events', () => {
  it('keys the fight on the sale the mark belongs to', () => {
    expect(recordIdFor('sale_signature', PAYLOAD)).toBe('sal-1');
  });

  it('drops the record id from the document it wants to store', () => {
    const local = localDocFor(signatureEvent(PAYLOAD));
    expect(local).not.toHaveProperty('sale_id');
    expect(local).toHaveProperty('customer_signature', MARK);
  });

  it('compares only the fields a signature event speaks for', () => {
    const event = signatureEvent(PAYLOAD);
    const server = serverDocFor(event, SERVER_SALE);
    expect(Object.keys(server ?? {}).sort()).toEqual(
      ['customer_signature', 'customer_signed_at', 'customer_signed_name', 'receipt_no'].sort(),
    );
    expect(diffRecords(localDocFor(event), server)).toEqual([]);
  });

  it('treats a mark the server already holds as no conflict at all', () => {
    expect(isIdenticalToServer(signatureEvent(PAYLOAD), SERVER_SALE)).toBe(true);
  });

  it('still reports a genuinely different mark', () => {
    const server = { ...SERVER_SALE, customer_signature: 'data:image/png;base64,OTHER=' };
    const diffs = diffRecords(localDocFor(signatureEvent(PAYLOAD)), serverDocFor(signatureEvent(PAYLOAD), server));
    expect(diffs.map((d) => d.field)).toEqual(['customer_signature']);
  });

  it('leaves a whole-record entity untouched by the projection', () => {
    const saleEvent: SyncEvent = {
      ...signatureEvent({ sale: { id: 'sal-1', total: 15000 } }),
      entity_type: 'sale',
    };
    expect(serverDocFor(saleEvent, SERVER_SALE)).toBe(SERVER_SALE);
  });

  it('keeps the pad cap under the ceiling the server refuses at', () => {
    // The server bounds `customer_signature` at 45,000 characters. A mark the app accepts has to fit,
    // or the sale's signature would sit in the outbox rejecting itself forever.
    expect(SIGNATURE_MAX_BYTES).toBeLessThan(45_000);
  });
});
