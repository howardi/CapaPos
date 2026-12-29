import { describe, expect, it } from 'vitest';
import {
  diffRecords,
  isIdenticalToServer,
  localDocFor,
  recordIdFor,
  serverDocFor,
} from '../src/lib/syncConflicts';
import { SIGNATURE_MAX_BYTES } from '../src/lib/images';
import { buildSigningLinkMessage, whatsappLink } from '../src/lib/whatsapp';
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

describe('remote signing link message', () => {
  const LINK = 'https://uchpos.vercel.app/#/sign/kQ7_x9Tt2pLm4vRn8bWe1d';

  const message = (customerName?: string) =>
    buildSigningLinkMessage({
      storeName: 'Capa Electronics',
      customerName,
      receiptNo: 'MAIN-0001',
      url: LINK,
    });

  it('says who, what and where in one line', () => {
    expect(message('Ada Obi')).toBe(
      'Hi Ada Obi, please review and sign your receipt #MAIN-0001 from Capa Electronics: ' + LINK,
    );
  });

  it('still reads as a sentence for a walk-in sale with no name on file', () => {
    expect(message()).toBe(
      'Hi, please review and sign your receipt #MAIN-0001 from Capa Electronics: ' + LINK,
    );
  });

  it('carries no money the receipt does not already show', () => {
    // The link is what does the talking. Totals typed into the message are a second copy of the invoice
    // that can disagree with the one the server renders, and cost prices must never leave the shop.
    expect(message('Ada Obi')).not.toMatch(/[₦$£€]/);
    expect(message('Ada Obi')).not.toMatch(/\d[,.]\d{2}/);
    expect(message('Ada Obi').toLowerCase()).not.toContain('cost');
  });

  it('survives the WhatsApp encoding with its token intact', () => {
    // `#/` is percent-encoded in the text parameter, and a link the customer cannot open defeats the
    // whole feature, so the decoded href has to match what the app was given.
    const href = whatsappLink('08039998888', message('Ada Obi'), { currency_code: 'NGN' });
    expect(href.startsWith('https://wa.me/2348039998888?text=')).toBe(true);
    expect(decodeURIComponent(href)).toContain(LINK);
  });
});
