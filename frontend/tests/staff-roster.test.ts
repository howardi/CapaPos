import { describe, expect, it } from 'vitest';
import { isPinStale, isRosterVisible } from '../src/lib/staffRoster';
import { approvableManagers, verifyOfflineApproval } from '../src/lib/managerOverride';
import type { OfflineUser, Role } from '../src/lib/types';
import { sha256Hex } from '../src/lib/utils';

/**
 * What an owner's Disable / Remove buttons have to accomplish on a terminal that is often offline:
 * the name stays so old receipts keep their author, but the PIN stops working the moment the till
 * next talks to the server. These two predicates are the whole decision, so they are tested bare.
 */

const STAMP = '2026-02-03T10:15:30.000Z';

describe('roster visibility', () => {
  it('reads a row written before owners could suspend staff as still working', () => {
    // Every cached profile in the field omits both keys. Treating that as a suspension would lock
    // out whole shops the moment this ships.
    expect(isRosterVisible({})).toBe(true);
    expect(isRosterVisible({ active: true, deleted: false })).toBe(true);
  });

  it('hides a suspended and a deleted account alike', () => {
    expect(isRosterVisible({ active: false })).toBe(false);
    expect(isRosterVisible({ deleted: true })).toBe(false);
    // Removal sets both flags, and an enabled tombstone is not a thing an owner can leave behind.
    expect(isRosterVisible({ active: true, deleted: true })).toBe(false);
  });
});

describe('cached PIN freshness', () => {
  it('says nothing is stale while the server holds no reset stamp', () => {
    expect(isPinStale(STAMP, undefined)).toBe(false);
    expect(isPinStale(STAMP, '')).toBe(false);
    expect(isPinStale(undefined, undefined)).toBe(false);
  });

  it('treats a hash this device cannot date as spent', () => {
    // The reset hash never travels to the till, so a device holding an unstampable copy has to
    // assume it predates the reset and ask for one online sign-in.
    expect(isPinStale(undefined, STAMP)).toBe(true);
    expect(isPinStale('', STAMP)).toBe(true);
  });

  it('compares the two stamps rather than trusting either side', () => {
    expect(isPinStale(STAMP, STAMP)).toBe(false);
    expect(isPinStale('2026-02-03T10:15:30.000Z', '2026-02-03T10:15:30.001Z')).toBe(true);
    expect(isPinStale('2026-02-03T10:15:31.000Z', STAMP)).toBe(false);
  });
});

async function cached(role: Role, pin: string, flags: Partial<OfflineUser> = {}): Promise<OfflineUser> {
  const pin_salt = `${role}-salt`;
  return {
    id: `${role}-1`,
    username: `${role}-1`,
    display_name: `${role} one`,
    role,
    pin_salt,
    pin_hash: await sha256Hex(`${pin_salt}:${pin}`),
    updated_at: STAMP,
    ...flags,
  };
}

describe('offline manager override after an owner acts', () => {
  it('keeps a suspended manager out of the approver picker', async () => {
    const active = await cached('store_manager', '4821');
    const suspended = await cached('owner_admin', '3311', { active: false });
    expect(approvableManagers([active, suspended]).map((u) => u.id)).toEqual(['store_manager-1']);
  });

  it('refuses a disabled manager whose PIN still matches the cached hash', async () => {
    // The server refuses an inactive manager outright, so a till may not be more generous than it.
    const suspended = await cached('owner_admin', '3311', { active: false });
    expect(await verifyOfflineApproval([suspended], 'owner_admin-1', '3311')).toBeNull();
    expect(await verifyOfflineApproval([suspended], 'owner_admin-1', '0000')).toBeNull();
  });

  it('still approves a manager the owner left alone', async () => {
    const manager = await cached('store_manager', '4821', { deleted: false, active: true });
    const approval = await verifyOfflineApproval([manager], 'store_manager-1', '4821');
    expect(approval).toMatchObject({ managerId: 'store_manager-1', managerRole: 'store_manager' });
  });
});
