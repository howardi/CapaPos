import { api, ApiError } from '../services/api';
import type { ManagerApproval, OfflineUser, Role } from './types';
import { isRosterVisible } from './staffRoster';
import { pinHashMatches } from './utils';

/** The only two roles whose PIN may clear an override. A cashier can never approve their own sale. */
export const APPROVER_ROLES: readonly Role[] = ['store_manager', 'owner_admin'];

export function isApprover(role: string): role is Role {
  return (APPROVER_ROLES as readonly string[]).includes(role);
}

/** The columns an approved override contributes to an audit row. */
export interface OverrideTrail {
  requestedBy: string;
  requestedByName: string;
  approvedBy: string;
  approvedByName: string;
  referenceId: string;
  amountDelta?: number;
}

/**
 * Who asked, whose PIN cleared it, what it was about and how much it moved. Built in one place so no
 * gate can write an approval that is missing the approver.
 */
export function overrideTrail(input: {
  requestedBy: { id: string; display_name: string };
  approval: ManagerApproval;
  referenceId: string;
  amountDelta?: number;
}): OverrideTrail {
  return {
    requestedBy: input.requestedBy.id,
    requestedByName: input.requestedBy.display_name,
    approvedBy: input.approval.managerId,
    approvedByName: input.approval.managerName,
    referenceId: input.referenceId,
    ...(input.amountDelta === undefined ? {} : { amountDelta: input.amountDelta }),
  };
}

/** Cached profiles on this device that could plausibly approve — the ones worth showing in a picker. */
export function approvableManagers(users: OfflineUser[]): OfflineUser[] {
  return users.filter((user) => isApprover(user.role) && !!user.pin_hash && isRosterVisible(user));
}

/**
 * Checks a PIN against the hashes this device already holds, which is what keeps an override
 * usable when the shop's internet is down. A manager who has not signed in on this till since
 * changing their PIN simply will not match, so the row has to be refused rather than guessed at.
 */
export async function verifyOfflineApproval(
  users: OfflineUser[],
  managerId: string,
  pin: string,
): Promise<ManagerApproval | null> {
  const manager = users.find((user) => user.id === managerId);
  // The roster flag is the local echo of an owner suspending someone; the server refuses a
  // suspended manager outright, so an offline till may not be more generous than it.
  if (!manager || !isRosterVisible(manager) || !isApprover(manager.role) || !manager.pin_hash) return null;
  if (!(await pinHashMatches(pin, manager.pin_salt, manager.pin_hash))) return null;
  return {
    managerId: manager.id,
    managerName: manager.display_name || manager.username,
    managerRole: manager.role,
    source: 'offline',
  };
}

/**
 * Clears an override, online first.
 *
 * The server is the authority: a rejected PIN (403) or a throttled till (429) is an answer, and
 * falling through to the cached hash there would let a stale device beat a manager who has since
 * changed their PIN. A 401 or an unreachable API says nothing about the PIN, so only then does
 * the offline cache get its turn.
 */
export async function requestManagerApproval(input: {
  managerId: string;
  pin: string;
  reason?: string;
  cachedUsers: OfflineUser[];
}): Promise<ManagerApproval> {
  try {
    const approved = await api.verifyManagerPin({
      manager_id: input.managerId,
      pin: input.pin,
      reason: input.reason ?? '',
    });
    return {
      managerId: approved.manager_id,
      managerName: approved.manager_name,
      managerRole: approved.manager_role as Role,
      source: 'online',
    };
  } catch (error) {
    if (error instanceof ApiError && (error.status === 403 || error.status === 429)) throw error;
  }
  const offline = await verifyOfflineApproval(input.cachedUsers, input.managerId, input.pin);
  if (!offline) throw new ApiError(403, 'Manager PIN not accepted');
  return offline;
}
