import { describe, expect, it } from 'vitest';
import { onboardingDecision } from '../src/lib/onboarding';

/**
 * The gate Spec G §2 asks for: a returning user on a clean browser must never be told to register
 * their shop, and only a store the server itself reports as unconfigured may open the wizard.
 */
const owner = { role: 'owner_admin' };
const manager = { role: 'store_manager' };
const cashier = { role: 'cashier' };
const superAdmin = { role: 'owner_admin', is_super_admin: true };

describe('onboardingDecision', () => {
  it('waits instead of judging while a fresh device has no server answer', () => {
    // Exactly the failing case: scaffold defaults, still loading, owner_admin signed in.
    const scaffold = { onboarding_completed: undefined, local_draft: true };
    expect(onboardingDecision(owner, scaffold, 'pending')).toBe('loading');
  });

  it('sends a returning owner straight to the app once the server confirms setup is done', () => {
    expect(onboardingDecision(owner, { onboarding_completed: true }, 'ready')).toBe('app');
  });

  it('opens the wizard only for an explicit not-onboarded answer', () => {
    expect(onboardingDecision(owner, { onboarding_completed: false }, 'ready')).toBe('wizard');
  });

  it('treats a settings document that predates onboarding as a store that was already running', () => {
    expect(onboardingDecision(owner, {}, 'ready')).toBe('app');
  });

  it('never shows the wizard to a super admin, even one whose tenant looks unconfigured', () => {
    expect(onboardingDecision(superAdmin, { onboarding_completed: false }, 'ready')).toBe('app');
    expect(onboardingDecision(superAdmin, { local_draft: true }, 'pending')).toBe('app');
  });

  it('never shows the wizard to store managers or cashiers under any condition', () => {
    for (const staff of [manager, cashier]) {
      expect(onboardingDecision(staff, { onboarding_completed: false }, 'ready')).toBe('app');
      expect(onboardingDecision(staff, { local_draft: true }, 'pending')).toBe('app');
      expect(onboardingDecision(staff, { onboarding_completed: false }, 'unconfirmed')).toBe('app');
    }
  });

  it('loads the app instead of guessing when the server never answered', () => {
    // Offline unlock, or a sign-in against an API that is asleep. Neither is a new store.
    expect(onboardingDecision(owner, { local_draft: true }, 'unconfirmed')).toBe('app');
    expect(onboardingDecision(owner, { onboarding_completed: false }, 'unconfirmed')).toBe('app');
  });

  it('refuses to trust a scaffold row even if something already marked it ready', () => {
    expect(onboardingDecision(owner, { local_draft: true }, 'ready')).toBe('app');
  });

  it('leaves the signed-out case to the login screen', () => {
    expect(onboardingDecision(null, { onboarding_completed: false }, 'ready')).toBe('app');
    expect(onboardingDecision(null, null, 'pending')).toBe('app');
  });
});
