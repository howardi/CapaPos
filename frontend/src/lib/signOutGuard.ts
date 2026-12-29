/**
 * The two decisions the sign-out dialog makes before it erases a device.
 *
 * A wipe cannot be undone on the till and silently destroys whatever it had not managed to upload,
 * so the control is deliberately harder to reach than a plain sign-out — and staff who sell from a
 * counter but do not own the store are kept off it entirely.
 */
import type { Role } from './types';

/** Roles allowed to hand a device over empty; a cashier may only sign out of one. */
export const WIPE_ALLOWED_ROLES: readonly Role[] = ['owner_admin', 'store_manager'];

export function mayWipeDeviceCache(role: Role | null | undefined): boolean {
  return !!role && WIPE_ALLOWED_ROLES.includes(role);
}

/** The loss sentence split around its number, so a screen can set the count in bold without copying. */
export interface LossWarning {
  lead: string;
  rest: string;
}

/**
 * The loss warning for the second confirmation, or `null` when nothing is at stake. `pending` is the
 * outbox count still unconfirmed by the server, which is exactly what a wipe discards.
 */
export function wipeLossWarning(pending: number): LossWarning | null {
  if (pending <= 0) return null;
  return {
    lead: 'Warning: ',
    rest: ` unsynced record${pending === 1 ? '' : 's'} have not been uploaded yet and will be permanently lost.`,
  };
}
