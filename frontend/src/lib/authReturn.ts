/**
 * Where to send an operator after they unlock a locked till.
 *
 * A lock is a hand-off in the middle of work, so `/login` has to remember the route the till was
 * left on and put the next unlock straight back there. The router is a HashRouter, so the live
 * route lives inside `location.hash` rather than `location.pathname`.
 */

/** The route the app is on right now, in the `/pos?tab=x` form `navigate` accepts. */
export function currentAppPath(): string {
  const raw = window.location.hash.replace(/^#/, '');
  return raw.startsWith('/') ? raw : '/';
}

/**
 * Accepts only an internal app path, so a tampered history entry cannot bounce an unlocked
 * operator somewhere else: `//host` and `\host` both resolve off-origin, and `/login` would
 * trap them back on the pad they just escaped.
 */
export function safeReturnPath(target: unknown): string | null {
  if (typeof target !== 'string' || !target.startsWith('/')) return null;
  if (target.includes('\\')) return null;
  if (/[\s\u0000-\u001f\u007f]/.test(target)) return null;
  if (target.startsWith('//')) return null;
  if (target.split(/[?#]/)[0] === '/login') return null;
  return target;
}
