/**
 * The single place that decides whether a device may send its owner through store setup.
 *
 * The rule it exists to enforce: a till's local settings row proves nothing on its own. On a fresh
 * browser the row is defaults the device wrote for itself before any server answered, and reading
 * `onboarding_completed` off it made every returning user — owner, manager, cashier or platform
 * admin — look like a brand-new signup. So the decision needs the settings *provenance*, not just
 * the settings.
 */
import type { StoreSettings } from './types';

/**
 * `pending` — a server answer is expected and has not arrived.
 * `ready` — the settings in hand came from the server, so their flags mean what they say.
 * `unconfirmed` — we waited and nothing came back; the local copy is all there is, and it is not
 * evidence of anything, so the app loads rather than asks someone to register their store.
 */
export type SettingsStatus = 'pending' | 'ready' | 'unconfirmed';

export type OnboardingDecision = 'loading' | 'wizard' | 'app';

/** The two user fields the gate reads, kept narrow so a session shape can be handed in. */
export interface GateUser {
  role: string;
  is_super_admin?: boolean;
}

/** The settings the gate judges: provenance plus the setup answer, nothing else. */
export type GateSettings = Pick<StoreSettings, 'onboarding_completed'> &
  Partial<Pick<StoreSettings, 'local_draft'>>;

export function onboardingDecision(
  user: GateUser | null,
  settings: GateSettings | null,
  status: SettingsStatus,
): OnboardingDecision {
  // Sign-in is its own screen's problem, and staff or platform admins were never asked to set up
  // a store, so they reach the app whatever the settings say.
  if (!user || user.is_super_admin || user.role !== 'owner_admin') return 'app';
  if (status === 'pending') return 'loading';
  // No answer arrived: hold the app open rather than guess at a first run.
  if (status !== 'ready') return 'app';
  // A scaffold is deviceDefaults, not the store's reply, even if something marked it ready.
  if (!settings || settings.local_draft) return 'app';
  // Only an explicit `false` from the server is a store that has not been configured yet. An
  // absent flag means the document predates onboarding, which means the store was already running.
  return settings.onboarding_completed === false ? 'wizard' : 'app';
}
