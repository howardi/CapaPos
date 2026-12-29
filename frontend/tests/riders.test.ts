import { describe, expect, it } from 'vitest';
import { canDeleteRider, riderDispatchFee, sortRiders } from '../src/lib/riders';
import type { Rider } from '../src/lib/types';

function rider(name: string, overrides: Partial<Rider> = {}): Rider {
  return {
    id: name.toLowerCase(),
    name,
    phone: '+2348031234567',
    active: true,
    created_at: '2026-12-29T09:00:00.000Z',
    updated_at: '2026-12-29T09:00:00.000Z',
    ...overrides,
  } as Rider;
}

describe('rider dispatch fee', () => {
  it('charges the rate the bike boy always asks for', () => {
    expect(riderDispatchFee(rider('Praise', { default_fee: 1500 }))).toBe(1500);
  });

  it('falls back to the store default only when the rider never named a price', () => {
    expect(riderDispatchFee(rider('Praise'), 800)).toBe(800);
    expect(riderDispatchFee(undefined, 800)).toBe(800);
  });

  it('honours a free ride instead of replacing it with the store default', () => {
    expect(riderDispatchFee(rider('Praise', { default_fee: 0 }), 800)).toBe(0);
  });

  // A rider record pulled before the fee column existed carries null rather than being absent.
  it('treats a null fee as "ask each time"', () => {
    expect(riderDispatchFee({ default_fee: null as unknown as number }, 800)).toBe(800);
  });

  it('rounds kobo off the till figure', () => {
    expect(riderDispatchFee(rider('Praise', { default_fee: 1500.456 }))).toBe(1500.46);
  });
});

describe('rider directory ordering', () => {
  it('keeps working riders ahead of retired ones, then goes alphabetical', () => {
    const roster = [
      rider('Zubair', { active: false }),
      rider('Praise'),
      rider('Ayo'),
      rider('Boma', { active: false }),
    ];
    expect(sortRiders(roster).map((entry) => entry.name)).toEqual(['Ayo', 'Praise', 'Boma', 'Zubair']);
  });

  it('leaves the stored roster untouched', () => {
    const roster = [rider('Praise'), rider('Ayo')];
    sortRiders(roster);
    expect(roster.map((entry) => entry.name)).toEqual(['Praise', 'Ayo']);
  });
});

describe('rider deletion', () => {
  it('deletes only a rider who never carried a parcel', () => {
    expect(canDeleteRider(0)).toBe(true);
    expect(canDeleteRider(1)).toBe(false);
  });
});
