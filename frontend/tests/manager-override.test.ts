import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError } from '../src/services/api';
import {
  approvableManagers,
  isApprover,
  overrideTrail,
  requestManagerApproval,
  verifyOfflineApproval,
} from '../src/lib/managerOverride';
import type { OfflineUser, Role } from '../src/lib/types';
import { sha256Hex } from '../src/lib/utils';

/**
 * The override gate has to hold with the shop's internet down, so the maths lives in a pure module
 * over the profiles this device already cached. These are the cases the modal cannot be allowed to
 * get wrong: a cashier clearing their own limit, and a stale device overruling a manager who has
 * since changed their PIN.
 */

const MANAGER_PIN = '9047';
const OWNER_PIN = '3311';
const CASHIER_PIN = '1122';

/** A cached profile written the way login writes one: salted SHA-256 over `salt:pin`. */
async function profile(input: {
  id: string;
  role: Role;
  pin?: string;
  display_name?: string;
  username?: string;
}): Promise<OfflineUser> {
  const pin_salt = `${input.id}-salt`;
  return {
    id: input.id,
    username: input.username ?? input.id,
    display_name: input.display_name ?? '',
    role: input.role,
    pin_salt,
    pin_hash: input.pin ? await sha256Hex(`${pin_salt}:${input.pin}`) : '',
    updated_at: '2026-01-15T08:00:00.000Z',
  };
}

/** Manager and owner with usable PINs, a cashier, and a manager whose hash never reached this till. */
async function roster(): Promise<OfflineUser[]> {
  return [
    await profile({ id: 'cashier-1', role: 'cashier', pin: CASHIER_PIN, display_name: 'Kato' }),
    await profile({ id: 'mgr-1', role: 'store_manager', pin: MANAGER_PIN, display_name: 'Ada' }),
    await profile({ id: 'owner-1', role: 'owner_admin', pin: OWNER_PIN, username: 'chidi' }),
    await profile({ id: 'mgr-2', role: 'store_manager', display_name: 'Sara' }),
  ];
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('who may approve', () => {
  it('accepts only the two manager roles', () => {
    expect(isApprover('store_manager')).toBe(true);
    expect(isApprover('owner_admin')).toBe(true);
    expect(isApprover('cashier')).toBe(false);
    expect(isApprover('')).toBe(false);
  });

  it('lists only profiles that can actually clear a gate', async () => {
    const users = await roster();
    expect(approvableManagers(users).map((user) => user.id)).toEqual(['mgr-1', 'owner-1']);
  });
});

describe('offline PIN check', () => {
  it('accepts a store manager PIN against the cached hash', async () => {
    const approval = await verifyOfflineApproval(await roster(), 'mgr-1', MANAGER_PIN);
    expect(approval).toMatchObject({ managerId: 'mgr-1', managerName: 'Ada', managerRole: 'store_manager', source: 'offline' });
  });

  it('accepts an owner PIN and falls back to the username when no display name is cached', async () => {
    const approval = await verifyOfflineApproval(await roster(), 'owner-1', OWNER_PIN);
    expect(approval).toMatchObject({ managerId: 'owner-1', managerName: 'chidi', managerRole: 'owner_admin' });
  });

  it('refuses a cashier PIN that is otherwise perfectly correct', async () => {
    expect(await verifyOfflineApproval(await roster(), 'cashier-1', CASHIER_PIN)).toBeNull();
  });

  it('refuses a wrong PIN, an uncached manager and one whose hash is missing', async () => {
    const users = await roster();
    expect(await verifyOfflineApproval(users, 'mgr-1', '0000')).toBeNull();
    expect(await verifyOfflineApproval(users, 'ghost-1', MANAGER_PIN)).toBeNull();
    expect(await verifyOfflineApproval(users, 'mgr-2', '1234')).toBeNull();
  });
});

describe('requesting an approval', () => {
  it('trusts the server while it answers, and sends the reason along', async () => {
    const spy = vi.spyOn(api, 'verifyManagerPin').mockResolvedValue({
      valid: true,
      manager_id: 'mgr-1',
      manager_name: 'Ada',
      manager_role: 'store_manager',
    });
    const approval = await requestManagerApproval({
      managerId: 'mgr-1',
      pin: MANAGER_PIN,
      reason: 'Void a mis-rung sale',
      cachedUsers: await roster(),
    });
    expect(approval).toEqual({
      managerId: 'mgr-1',
      managerName: 'Ada',
      managerRole: 'store_manager',
      source: 'online',
    });
    expect(spy).toHaveBeenCalledWith({ manager_id: 'mgr-1', pin: MANAGER_PIN, reason: 'Void a mis-rung sale' });
  });

  it('treats a server rejection as final even when the cached hash would have matched', async () => {
    // The manager changed their PIN on another device. A till that quietly accepted the old hash
    // would be approving overrides the manager has already withdrawn.
    vi.spyOn(api, 'verifyManagerPin').mockRejectedValue(new ApiError(403, 'Manager PIN not accepted'));
    await expect(
      requestManagerApproval({ managerId: 'mgr-1', pin: MANAGER_PIN, cachedUsers: await roster() }),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('treats a throttled till as final too', async () => {
    vi.spyOn(api, 'verifyManagerPin').mockRejectedValue(new ApiError(429, 'Too many attempts'));
    await expect(
      requestManagerApproval({ managerId: 'mgr-1', pin: MANAGER_PIN, cachedUsers: await roster() }),
    ).rejects.toMatchObject({ status: 429 });
  });

  it('reaches for the cache when the network is down', async () => {
    vi.spyOn(api, 'verifyManagerPin').mockRejectedValue(new TypeError('Failed to fetch'));
    const approval = await requestManagerApproval({
      managerId: 'owner-1',
      pin: OWNER_PIN,
      cachedUsers: await roster(),
    });
    expect(approval.source).toBe('offline');
    expect(approval.managerId).toBe('owner-1');
  });

  it('reaches for the cache when only the caller session has expired', async () => {
    vi.spyOn(api, 'verifyManagerPin').mockRejectedValue(new ApiError(401, 'Session expired'));
    const approval = await requestManagerApproval({
      managerId: 'mgr-1',
      pin: MANAGER_PIN,
      cachedUsers: await roster(),
    });
    expect(approval.source).toBe('offline');
  });

  it('refuses a cashier offline, and refuses an unmatched PIN with nothing to fall back on', async () => {
    const users = await roster();
    vi.spyOn(api, 'verifyManagerPin').mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(
      requestManagerApproval({ managerId: 'cashier-1', pin: CASHIER_PIN, cachedUsers: users }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      requestManagerApproval({ managerId: 'mgr-1', pin: '0000', cachedUsers: users }),
    ).rejects.toBeInstanceOf(ApiError);
  });
});

describe('the audit trail an approval leaves', () => {
  const approval = {
    managerId: 'mgr-1',
    managerName: 'Ada',
    managerRole: 'store_manager' as Role,
    source: 'online' as const,
  };

  it('records who asked, whose PIN cleared it, what it was about and how much moved', () => {
    expect(
      overrideTrail({
        requestedBy: { id: 'cashier-1', display_name: 'Kato' },
        approval,
        referenceId: 'sale-9',
        amountDelta: -45000.5,
      }),
    ).toEqual({
      requestedBy: 'cashier-1',
      requestedByName: 'Kato',
      approvedBy: 'mgr-1',
      approvedByName: 'Ada',
      referenceId: 'sale-9',
      amountDelta: -45000.5,
    });
  });

  it('leaves the amount out rather than inventing a zero when the gate moved no money', () => {
    const trail = overrideTrail({
      requestedBy: { id: 'cashier-1', display_name: 'Kato' },
      approval,
      referenceId: 'unit-4',
    });
    expect('amountDelta' in trail).toBe(false);
    expect(Object.keys(trail).sort()).toEqual([
      'approvedBy',
      'approvedByName',
      'referenceId',
      'requestedBy',
      'requestedByName',
    ]);
  });
});
