/**
 * Which sidebar entry owns the highlight when several point at the same page.
 *
 * The router matches on pathname alone, so `/sales` and `/sales?tab=deliveries` would both light up on the
 * deliveries tab. These helpers make the pair behave like real tabs: exactly one of them is active at a time.
 */

export interface NavLocation {
  pathname: string;
  search: string;
}

export interface NavLinkTarget {
  pathname: string;
  tab: string | null;
}

export function parseNavLink(to: string): NavLinkTarget {
  const split = to.indexOf('?');
  if (split === -1) return { pathname: to, tab: null };
  return { pathname: to.slice(0, split), tab: new URLSearchParams(to.slice(split + 1)).get('tab') };
}

/**
 * `hrefs` is every link the sidebar actually renders, so a tab nobody links to — the receipts default —
 * still leaves its parent entry highlighted.
 */
export function isNavLinkActive(to: string, location: NavLocation, hrefs: readonly string[] = [to]): boolean {
  const target = parseNavLink(to);
  if (target.pathname !== location.pathname) return false;
  const liveTab = new URLSearchParams(location.search).get('tab');
  if (target.tab) return liveTab === target.tab;
  const claimed = new Set(hrefs.map((href) => parseNavLink(href).tab).filter((tab): tab is string => !!tab));
  return liveTab === null || !claimed.has(liveTab);
}
