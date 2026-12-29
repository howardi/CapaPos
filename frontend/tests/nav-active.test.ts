import { describe, expect, it } from 'vitest';
import { isNavLinkActive, parseNavLink } from '../src/lib/navActive';

const SALES = '/sales';
const DELIVERIES = '/sales?tab=deliveries';
const SIDEBAR = [SALES, DELIVERIES, '/inventory'];

const at = (pathname: string, search = '') => ({ pathname, search });

describe('parseNavLink', () => {
  it('splits a tab link into its page and tab', () => {
    expect(parseNavLink(DELIVERIES)).toEqual({ pathname: '/sales', tab: 'deliveries' });
    expect(parseNavLink(SALES)).toEqual({ pathname: '/sales', tab: null });
  });
});

describe('isNavLinkActive', () => {
  it('keeps the two /sales entries from lighting up together', () => {
    const deliveries = at('/sales', '?tab=deliveries');
    expect(isNavLinkActive(DELIVERIES, deliveries, SIDEBAR)).toBe(true);
    expect(isNavLinkActive(SALES, deliveries, SIDEBAR)).toBe(false);
  });

  it('leaves Sales & Returns active on the tabs nothing else links to', () => {
    for (const search of ['', '?tab=receipts', '?tab=itemized']) {
      expect(isNavLinkActive(SALES, at('/sales', search), SIDEBAR)).toBe(true);
      expect(isNavLinkActive(DELIVERIES, at('/sales', search), SIDEBAR)).toBe(false);
    }
  });

  it('ignores other query parameters when comparing tabs', () => {
    expect(isNavLinkActive(DELIVERIES, at('/sales', '?from=2026-12-01&tab=deliveries'), SIDEBAR)).toBe(true);
  });

  it('stays quiet on a different page and still highlights a plain link', () => {
    expect(isNavLinkActive(DELIVERIES, at('/inventory', '?tab=deliveries'), SIDEBAR)).toBe(false);
    expect(isNavLinkActive('/inventory', at('/inventory'), SIDEBAR)).toBe(true);
  });

  it('treats a lone tab link as its own owner when the sidebar hides its sibling', () => {
    expect(isNavLinkActive(DELIVERIES, at('/sales', '?tab=deliveries'), [DELIVERIES])).toBe(true);
    expect(isNavLinkActive(SALES, at('/sales', '?tab=deliveries'), [SALES])).toBe(true);
  });
});
