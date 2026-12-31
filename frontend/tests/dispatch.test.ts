import { describe, expect, it } from 'vitest';
import {
  describeSyncEvent,
  diffRecords,
  isIdenticalToServer,
  localDocFor,
  recordIdFor,
  serverDocFor,
} from '../src/lib/syncConflicts';
import {
  buildCustomerDispatchEmail,
  buildCustomerDispatchMessage,
  buildRiderDispatchMessage,
  mailtoLink,
  whatsappLink,
} from '../src/lib/whatsapp';
import type { Sale, StoreSettings, SyncEvent } from '../src/lib/types';

const SETTINGS = {
  store_name: 'Capa Electronics',
  branch_id: 'MAIN',
  phone: '+2348030000000',
  currency_symbol: '₦',
  currency_decimal_places: 2,
  currency_code: 'NGN',
} as StoreSettings;

/** Mirrors the payload `updateSaleDelivery` queues when a tap walks a parcel out. */
const PAYLOAD = {
  sale_id: 'sal-9',
  receipt_no: 'MAIN-0042',
  rider_id: 'rid-1',
  rider_name: 'Praise',
  rider_phone: '+2348031112222',
  delivery_status: 'out_for_delivery',
  delivery_address: '12 Aba Road, PH',
  payment_on_delivery: true,
  pod_amount_due: 15000,
  pod_settled: false,
  dispatched_at: '2026-12-29T10:00:00.000Z',
  updated_at: '2026-12-29T10:00:00.000Z',
};

function deliveryEvent(payload: Record<string, unknown>): SyncEvent {
  return {
    client_event_id: 'evt-1',
    entity_type: 'sale_delivery',
    action: 'update',
    payload,
    created_at: '2026-12-29T10:00:00.000Z',
    status: 'conflict',
    attempts: 1,
  };
}

/** The whole sale as the server holds it — money and signature included. */
const SERVER_SALE: Record<string, unknown> = {
  _id: 'sal-9',
  tenant_id: 'ten-1',
  receipt_no: 'MAIN-0042',
  total: 150000,
  payments: [{ method: 'Cash', amount: 135000 }],
  status: 'completed',
  customer_signature: 'data:image/png;base64,MARK=',
  rider_id: 'rid-1',
  rider_name: 'Praise',
  rider_phone: '+2348031112222',
  delivery_status: 'out_for_delivery',
  delivery_address: '12 Aba Road, PH',
  payment_on_delivery: true,
  pod_amount_due: 15000,
  pod_settled: false,
  dispatched_at: '2026-12-29T10:00:00.000Z',
  updated_at: '2026-12-29T10:00:00.000Z',
};

function sale(overrides: Partial<Sale>): Sale {
  return {
    id: 'sal-9',
    receipt_no: 'MAIN-0042',
    items: [
      {
        type: 'serialized',
        entity_id: 'u-1',
        name: 'iPhone 13',
        serial_or_sku: '356789012345678',
        qty: 1,
        unit_price: 150000,
        cost_price: 120000,
        line_total: 150000,
      },
      {
        type: 'accessory',
        entity_id: 'p-1',
        name: 'Charger',
        serial_or_sku: 'ACC-CHG-01',
        qty: 2,
        unit_price: 3000,
        cost_price: 1500,
        line_total: 6000,
      },
    ],
    subtotal: 156000,
    discount_type: 'fixed',
    discount_value: 6000,
    discount_amount: 6000,
    total: 150000,
    payments: [{ method: 'Cash', amount: 135000 }],
    sold_by: 'usr-1',
    branch_id: 'MAIN',
    status: 'completed',
    created_at: '2026-12-29T09:00:00.000Z',
    updated_at: '2026-12-29T10:00:00.000Z',
    customer_name: 'Ada Obi',
    delivery_address: '12 Aba Road, PH',
    rider_name: 'Praise',
    rider_phone: '+2348031112222',
    ...overrides,
  } as Sale;
}

describe('dispatch sync events', () => {
  it('keys the fight on the sale the parcel belongs to', () => {
    expect(recordIdFor('sale_delivery', PAYLOAD)).toBe('sal-9');
  });

  it('names the row as a dispatch, not a mystery sale', () => {
    expect(describeSyncEvent(deliveryEvent(PAYLOAD))).toContain('MAIN-0042');
    expect(describeSyncEvent(deliveryEvent(PAYLOAD))).toContain('out_for_delivery');
  });

  it('compares only the fields a dispatch tap speaks for', () => {
    const event = deliveryEvent(PAYLOAD);
    expect(Object.keys(serverDocFor(event, SERVER_SALE) ?? {})).not.toContain('total');
    expect(diffRecords(localDocFor(event), serverDocFor(event, SERVER_SALE))).toEqual([]);
  });

  it('leaves the money and the signature out of the diff entirely', () => {
    const server = { ...SERVER_SALE, total: 999, customer_signature: '' };
    expect(isIdenticalToServer(deliveryEvent(PAYLOAD), server)).toBe(true);
  });

  it('still reports a status the server disagrees with', () => {
    const server = { ...SERVER_SALE, delivery_status: 'delivered' };
    expect(
      diffRecords(localDocFor(deliveryEvent(PAYLOAD)), serverDocFor(deliveryEvent(PAYLOAD), server)),
    ).toEqual([
      { field: 'delivery_status', local: 'out_for_delivery', server: 'delivered' },
    ]);
  });
});

describe('rider dispatch note', () => {
  it('tells the rider where, who and how much to bring back', () => {
    const text = buildRiderDispatchMessage({
      settings: SETTINGS,
      sale: sale({ payment_on_delivery: true, pod_amount_due: 15000, pod_settled: false }),
      customerPhone: '+2348039998888',
    });
    expect(text).toContain('Capa Electronics');
    expect(text).toContain('MAIN-0042');
    expect(text).toContain('Ada Obi — +2348039998888');
    expect(text).toContain('12 Aba Road, PH');
    expect(text).toContain('1x iPhone 13 | 356789012345678');
    expect(text).toContain('2x Charger');
    expect(text).toContain('Collect for items (POD): ₦15,000.00');
    expect(text).toContain('Return the cash to the store the same day.');
  });

  it('names the rider fee as their pay and never asks them to return it', () => {
    const text = buildRiderDispatchMessage({
      settings: SETTINGS,
      // A legacy receipt: the goods were settled at the counter, so only the ₦2,000 fee is left inside
      // the POD figure checkout wrote.
      sale: sale({
        payment_on_delivery: true,
        pod_amount_due: 2000,
        dispatch_fee: 2000,
        total: 152000,
        payments: [{ method: 'Cash', amount: 150000 }],
      }),
    });
    expect(text).toContain('Delivery fee (rider pay): ₦2,000.00');
    expect(text).not.toContain('Collect for items');
    expect(text).not.toContain('Return the cash to the store');
    expect(text).toContain('PAID — Do not collect');
  });

  it('reads the same money off a receipt written under the items-only rule', () => {
    const text = buildRiderDispatchMessage({
      settings: SETTINGS,
      sale: sale({
        payment_on_delivery: true,
        pod_amount_due: 15000,
        dispatch_fee: 2000,
        total: 152000,
      }),
    });
    expect(text).toContain('Delivery fee (rider pay): ₦2,000.00');
    expect(text).toContain('Collect for items (POD): ₦15,000.00');
    expect(text).not.toContain('₦17,000.00');
  });

  it('separates item money from the fee when both are still owed', () => {
    const text = buildRiderDispatchMessage({
      settings: SETTINGS,
      // checkout's old outstanding figure: ₦15,000 of goods + the ₦2,000 fee the buyer has not paid.
      sale: sale({
        payment_on_delivery: true,
        pod_amount_due: 17000,
        dispatch_fee: 2000,
        total: 152000,
      }),
    });
    expect(text).toContain('Delivery fee (rider pay): ₦2,000.00');
    expect(text).toContain('Collect for items (POD): ₦15,000.00');
    expect(text).toContain('Return the cash to the store the same day.');
    expect(text).not.toContain('₦17,000.00');
  });

  it('stays silent about a fee when delivery is free', () => {
    const text = buildRiderDispatchMessage({
      settings: SETTINGS,
      sale: sale({ payment_on_delivery: true, pod_amount_due: 0, dispatch_fee: 0 }),
    });
    expect(text).not.toContain('Delivery fee');
    expect(text).not.toContain('Collect for items');
    expect(text).toContain('PAID — Do not collect');
  });

  it('says do not collect when the buyer already paid in full', () => {
    const text = buildRiderDispatchMessage({ settings: SETTINGS, sale: sale({}) });
    expect(text).toContain('PAID — Do not collect');
    expect(text).not.toContain('Collect for items');
  });

  it('never asks for money twice on a settled parcel', () => {
    const text = buildRiderDispatchMessage({
      settings: SETTINGS,
      sale: sale({ payment_on_delivery: true, pod_amount_due: 15000, pod_settled: true, dispatch_fee: 2000 }),
    });
    expect(text).toContain('already settled');
    expect(text).not.toContain('Collect for items');
    expect(text).not.toContain('Return the cash to the store');
  });

  it('stops the rider on a receipt that was returned', () => {
    const text = buildRiderDispatchMessage({
      settings: SETTINGS,
      sale: sale({ status: 'returned', payment_on_delivery: true, pod_amount_due: 15000, dispatch_fee: 2000 }),
    });
    expect(text).toContain('do not deliver');
    expect(text).not.toContain('Collect for items');
    expect(text).not.toContain('Delivery fee');
  });

  it('opens WhatsApp on the rider number, not the customer number', () => {
    const href = whatsappLink(
      '+2348031112222',
      buildRiderDispatchMessage({ settings: SETTINGS, sale: sale({}), customerPhone: '+2348039998888' }),
      SETTINGS,
    );
    expect(href.split('?')[0]).toBe('https://wa.me/2348031112222');
  });
});

/**
 * ₦150,000 of goods after the discount, ₦135,000 tendered, a ₦2,000 fee in its own column. This is what
 * checkout writes now: `pod_amount_due` is the ₦15,000 the buyer still owes for the items.
 */
function dispatched(overrides: Partial<Sale> = {}): Sale {
  return sale({
    customer_id: 'cus-9',
    delivery_status: 'out_for_delivery',
    payment_on_delivery: true,
    pod_amount_due: 15000,
    dispatch_fee: 2000,
    total: 152000,
    ...overrides,
  });
}

/** The same parcel as a receipt rung up before the split, when checkout folded the fee into the POD. */
function legacyDispatched(overrides: Partial<Sale> = {}): Sale {
  return dispatched({ pod_amount_due: 17000, ...overrides });
}

const NOTE = { origin: 'https://uchpos.vercel.app' };

describe('customer dispatch note', () => {
  it('sends the buyer their rider, the address, the split money and the receipt link', () => {
    const text = buildCustomerDispatchMessage({ settings: SETTINGS, sale: dispatched(), ...NOTE });
    expect(text).toContain('Capa Electronics — Delivery Update');
    expect(text).toContain('Branch: MAIN');
    expect(text).toContain('Hi Ada Obi, your order is on the way.');
    expect(text).toContain('Receipt: MAIN-0042');
    expect(text).toContain('1x iPhone 13');
    expect(text).toContain('2x Charger');
    expect(text).toContain('Items: ₦150,000.00');
    expect(text).toContain('Items Paid: ₦135,000.00');
    expect(text).toContain('Balance due on delivery: ₦15,000.00');
    expect(text).toContain('Rider fee: ₦2,000.00');
    expect(text).toContain('Total Paid: ₦135,000.00');
    expect(text).toContain('Name: Praise — tel:2348031112222');
    expect(text).toContain('Deliver to: 12 Aba Road, PH');
    expect(text).toContain('Your digital receipt: https://uchpos.vercel.app/#/verify/MAIN-0042');
    expect(text).toContain('Questions? Call +2348030000000');
  });

  it('shows the same figures for a receipt written before the split', () => {
    const text = buildCustomerDispatchMessage({ settings: SETTINGS, sale: legacyDispatched(), ...NOTE });
    expect(text).toContain('Items: ₦150,000.00');
    expect(text).toContain('Items Paid: ₦135,000.00');
    expect(text).toContain('Balance due on delivery: ₦15,000.00');
    expect(text).toContain('Rider fee: ₦2,000.00');
    expect(text).not.toContain('₦17,000.00');
  });

  it('never recycles the rider cash instruction into the buyer note', () => {
    const text = buildCustomerDispatchMessage({ settings: SETTINGS, sale: dispatched(), ...NOTE });
    expect(text).not.toContain('Return the cash to the store');
    expect(text).not.toContain('Collect for items');
    expect(text).not.toContain('POD');
  });

  it('leaves the balance line out once the goods are settled', () => {
    const text = buildCustomerDispatchMessage({
      settings: SETTINGS,
      sale: dispatched({ pod_amount_due: 0, payments: [{ method: 'Cash', amount: 150000 }] }),
      ...NOTE,
    });
    expect(text).toContain('Items Paid: ₦150,000.00');
    expect(text).not.toContain('Balance due on delivery');
    expect(text).toContain('Rider fee: ₦2,000.00');
  });

  it('says nothing about a fee when the parcel rode free', () => {
    const text = buildCustomerDispatchMessage({
      settings: SETTINGS,
      sale: dispatched({ pod_amount_due: 0, dispatch_fee: 0, total: 150000, payments: [{ method: 'Cash', amount: 150000 }] }),
      ...NOTE,
    });
    expect(text).not.toContain('Rider fee');
    expect(text).not.toContain('Balance due on delivery');
    expect(text).toContain('Items Paid: ₦150,000.00');
  });

  it('counts a settled parcel as money the buyer no longer owes', () => {
    const text = buildCustomerDispatchMessage({ settings: SETTINGS, sale: dispatched({ pod_settled: true }), ...NOTE });
    expect(text).not.toContain('Balance due on delivery');
    expect(text).toContain('Items Paid: ₦150,000.00');
  });

  it('keeps cost, margin, serials and every stored id out of the message', () => {
    const text = buildCustomerDispatchMessage({ settings: SETTINGS, sale: dispatched(), ...NOTE });
    expect(text).not.toContain('120,000');
    expect(text).not.toContain('1,500');
    expect(text).not.toContain('356789012345678');
    expect(text).not.toContain('sal-9');
    expect(text).not.toContain('cus-9');
    expect(text).not.toContain('u-1');
    expect(text).not.toContain('p-1');
  });

  it('does not promise a delivery for a receipt that was returned', () => {
    const text = buildCustomerDispatchMessage({ settings: SETTINGS, sale: dispatched({ status: 'returned' }), ...NOTE });
    expect(text).toContain('this order was returned and is not being delivered');
    expect(text).not.toContain('Balance due on delivery');
    expect(text).not.toContain('Name: Praise');
  });

  it('opens WhatsApp on the buyer number with the encoded note', () => {
    const text = buildCustomerDispatchMessage({ settings: SETTINGS, sale: dispatched(), ...NOTE });
    const href = whatsappLink('+2348039998888', text, SETTINGS);
    expect(href.split('?')[0]).toBe('https://wa.me/2348039998888');
    expect(decodeURIComponent(href.split('text=')[1])).toContain('your order is on the way');
  });

  it('sends the same note by email without the WhatsApp asterisks', () => {
    const mail = buildCustomerDispatchEmail({ settings: SETTINGS, sale: dispatched(), ...NOTE });
    expect(mail.subject).toBe('Your Capa Electronics delivery — MAIN-0042');
    expect(mail.body).not.toContain('*');
    expect(mail.body).toContain('Balance due on delivery: ₦15,000.00');
    expect(mail.body).toContain('https://uchpos.vercel.app/#/verify/MAIN-0042');
    const href = mailtoLink('ada@example.com', mail.subject, mail.body);
    expect(href.startsWith('mailto:ada%40example.com?subject=Your%20Capa%20Electronics%20delivery')).toBe(true);
    expect(href).toContain('&body=');
    expect(decodeURIComponent(href.split('&body=')[1])).toContain('Rider fee: ₦2,000.00');
  });

  it('hangs the signing token off the receipt link so one note carries read and sign', () => {
    const text = buildCustomerDispatchMessage({
      settings: SETTINGS,
      sale: dispatched(),
      origin: 'https://uchpos.vercel.app',
      signingToken: 'Ab3-xy_9',
    });
    expect(text).toContain('Your digital receipt: https://uchpos.vercel.app/#/verify/MAIN-0042?sign=Ab3-xy_9');
  });

  it('sends a plain receipt link when no token was minted', () => {
    const mail = buildCustomerDispatchEmail({
      settings: SETTINGS,
      sale: dispatched(),
      origin: 'https://uchpos.vercel.app',
      signingToken: '   ',
    });
    expect(mail.body).toContain('https://uchpos.vercel.app/#/verify/MAIN-0042');
    expect(mail.body).not.toContain('?sign=');
  });
});

describe('who pays the rider', () => {
  /** The same parcel with the goods settled at the counter, so only the ₦2,000 fee is in question. */
  const goodsSettled = { pod_amount_due: 0, payments: [{ method: 'Cash' as const, amount: 150000 }] };

  it('tells the rider to take his fee off the buyer at the door', () => {
    const text = buildRiderDispatchMessage({
      settings: SETTINGS,
      sale: dispatched({ ...goodsSettled, dispatch_fee_payer: 'customer_on_delivery' }),
    });
    expect(text).toContain('*Delivery fee (rider pay): ₦2,000.00* — collect from customer.');
    expect(text).toContain('Items payment: PAID — Do not collect for items.');
    expect(text).not.toContain('Payment: PAID — Do not collect.');
    expect(text).not.toContain('paid by store');
  });

  it('says the shop settles the rider when the fee was paid in store', () => {
    const text = buildRiderDispatchMessage({
      settings: SETTINGS,
      sale: dispatched({ ...goodsSettled, dispatch_fee_payer: 'store_prepaid' }),
    });
    expect(text).toContain('*Delivery fee (rider pay): ₦2,000.00* — paid by store.');
    expect(text).toContain('Payment: PAID — Do not collect.');
    expect(text).not.toContain('collect from customer');
    expect(text).not.toContain('Items payment');
  });

  it('keeps collecting the items balance whatever the fee arrangement is', () => {
    for (const payer of ['customer_on_delivery', 'store_prepaid'] as const) {
      const text = buildRiderDispatchMessage({
        settings: SETTINGS,
        sale: dispatched({ dispatch_fee_payer: payer }),
      });
      expect(text).toContain(`*Delivery fee (rider pay): ₦2,000.00* — ${payer === 'store_prepaid' ? 'paid by store' : 'collect from customer'}.`);
      expect(text).toContain('*Collect for items (POD): ₦15,000.00*');
      expect(text).toContain('Return the cash to the store the same day.');
      expect(text).not.toContain('₦17,000.00');
      expect(text).not.toContain('Items payment');
    }
  });

  it('still names items as already collected on a settled parcel whose fee is the buyers', () => {
    const text = buildRiderDispatchMessage({
      settings: SETTINGS,
      sale: dispatched({ pod_settled: true, dispatch_fee_payer: 'customer_on_delivery' }),
    });
    expect(text).toContain('POD money: already settled at the counter — nothing to collect for items.');
    expect(text).not.toContain('Collect for items');
  });

  it('leaves the settled line alone when the store already covered the fee', () => {
    const text = buildRiderDispatchMessage({
      settings: SETTINGS,
      sale: dispatched({ pod_settled: true, dispatch_fee_payer: 'store_prepaid' }),
    });
    expect(text).toContain('POD money: already settled at the counter — nothing to collect.');
    expect(text).not.toContain('nothing to collect for items');
    expect(text).toContain('— paid by store.');
  });

  it('says nothing about who pays on a receipt the POS never asked about', () => {
    const text = buildRiderDispatchMessage({ settings: SETTINGS, sale: dispatched(goodsSettled) });
    expect(text).toContain('*Delivery fee (rider pay): ₦2,000.00*');
    expect(text).not.toContain('collect from customer');
    expect(text).not.toContain('paid by store');
    expect(text).toContain('Payment: PAID — Do not collect.');
  });

  it('stays out of the fee talk when the parcel rode free', () => {
    const text = buildRiderDispatchMessage({
      settings: SETTINGS,
      sale: dispatched({ ...goodsSettled, dispatch_fee: 0, total: 150000, dispatch_fee_payer: 'customer_on_delivery' }),
    });
    expect(text).not.toContain('Delivery fee');
    expect(text).not.toContain('collect from customer');
    expect(text).toContain('Payment: PAID — Do not collect.');
  });

  it('tells the buyer the fee goes to the rider at the door', () => {
    const text = buildCustomerDispatchMessage({
      settings: SETTINGS,
      sale: dispatched({ dispatch_fee_payer: 'customer_on_delivery' }),
      ...NOTE,
    });
    expect(text).toContain('Rider fee: ₦2,000.00 (pay directly to the rider on delivery)');
    expect(text).toContain('Balance due on delivery: ₦15,000.00');
    expect(text).not.toContain('Paid in store');
    expect(text).not.toContain('POD');
  });

  it('reassures the buyer that a store-paid fee is not his to hand over', () => {
    const text = buildCustomerDispatchMessage({
      settings: SETTINGS,
      sale: dispatched({ ...goodsSettled, dispatch_fee_payer: 'store_prepaid' }),
      ...NOTE,
    });
    expect(text).toContain('Rider fee: ₦2,000.00 (Paid in store)');
    expect(text).not.toContain('pay directly to the rider');
    expect(text).not.toContain('Balance due on delivery');
  });

  it('leaves an unrecorded payer out of the buyer note and the email', () => {
    // A client that pushed something else entirely is treated the same as a receipt from before the toggle.
    const unlisted = { ...dispatched(goodsSettled), dispatch_fee_payer: 'manager_decides' } as Sale;
    for (const receipt of [dispatched(goodsSettled), unlisted]) {
      const text = buildCustomerDispatchMessage({ settings: SETTINGS, sale: receipt, ...NOTE });
      expect(text).toContain('Rider fee: ₦2,000.00\n');
      expect(text).not.toContain('Paid in store');
      expect(text).not.toContain('pay directly to the rider');
    }
    const mail = buildCustomerDispatchEmail({
      settings: SETTINGS,
      sale: dispatched({ ...goodsSettled, dispatch_fee_payer: 'store_prepaid' }),
      ...NOTE,
    });
    expect(mail.body).not.toContain('*');
    expect(mail.body).toContain('Rider fee: ₦2,000.00 (Paid in store)');
  });
});
