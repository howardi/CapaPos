import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError } from '../src/services/api';
import { formatWait, normalizeReceiptCode } from '../src/lib/utils';

/**
 * A receipt number is the only credential the public verify page is given, and it arrives off somebody
 * else's phone: a scanner that lower-cases, a clipboard that appends a newline, an address bar that never
 * decoded the QR generator's escapes. Every one of those used to be a hard "Not Found" for a slip that
 * exists, and every one of them also charged the caller a step toward a fifteen-minute cooldown shared
 * with everyone else on the same carrier address.
 *
 * The fix is split across four files, so these gates hold the whole chain together: the normaliser the
 * page reads the number through, the wait formatter, the `Retry-After` header the client now carries, and
 * the two places in `VerifyPage.tsx` where a customer either sees their receipt or is told how long to
 * wait for it.
 */

const utilsSource = readFileSync(new URL('../src/lib/utils.ts', import.meta.url), 'utf8');
const verifySource = readFileSync(new URL('../src/pages/VerifyPage.tsx', import.meta.url), 'utf8');
const apiSource = readFileSync(new URL('../src/services/api.ts', import.meta.url), 'utf8');
const typesSource = readFileSync(new URL('../src/lib/types.ts', import.meta.url), 'utf8');
const backendVerify = readFileSync(
  new URL('../../backend/app/routes/verify.py', import.meta.url),
  'utf8',
);
const backendSecurity = readFileSync(new URL('../../backend/app/security.py', import.meta.url), 'utf8');

/** Just the lookup effect, so a gate cannot land on the manual-entry box below it. */
function lookupRegion(): string {
  const start = verifySource.indexOf('  useEffect(() => {');
  const end = verifySource.indexOf('  function submit(');
  if (start === -1 || end === -1) throw new Error('no lookup effect region');
  return verifySource.slice(start, end);
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the number a phone hands over', () => {
  it('comes back as the number the shop printed', () => {
    const printed = 'RCP-MAIN-20261231-HH42CG';
    expect(normalizeReceiptCode(printed.toLowerCase())).toBe(printed);
    expect(normalizeReceiptCode(`  ${printed}\n`)).toBe(printed);
    expect(normalizeReceiptCode(`${printed} `)).toBe(printed);
    expect(normalizeReceiptCode(`%20${printed}%0A`)).toBe(printed);
    expect(normalizeReceiptCode(` ${printed.slice(0, 8)} ${printed.slice(8)} `)).toBe(printed);
  });

  it('survives what a buyer types rather than throwing', () => {
    // A stray `%` is not an escape sequence, and decodeURIComponent throws on those. The buyer's
    // number is not the reason their note came out wrong, so it must come back as typed rather than
    // take the whole page down with an unhandled URIError.
    expect(normalizeReceiptCode('100% off')).toBe('100%OFF');
    expect(normalizeReceiptCode('')).toBe('');
    expect(normalizeReceiptCode(null)).toBe('');
    expect(normalizeReceiptCode(undefined)).toBe('');
    expect(normalizeReceiptCode('\n\t ')).toBe('');
  });

  it('never invents a number out of nothing', () => {
    // An empty code must not reach the API: it would be a request against `/api/verify/` and a
    // refusal that quotes an empty receipt back at the customer.
    expect(normalizeReceiptCode('%20%0A')).toBe('');
    expect(normalizeReceiptCode('   ')).toBe('');
  });

  it('agrees with the server about what the same slip looks like', () => {
    // Two normalisers, one on each side of the wire. If either starts keeping a character the other
    // drops, the page shows "receipt " and the API answers 404 for the same paper.
    expect(backendVerify).toContain('re.sub(r"\\s+", "", unquote(str(raw or ""))).upper()');
    expect(utilsSource).toContain("text.replace(/\\s+/g, '').toUpperCase()");
  });
});

describe('the wait a customer is read out', () => {
  it('speaks in the unit a person on a phone can use', () => {
    expect(formatWait(1)).toBe('a moment');
    expect(formatWait(45)).toBe('45 seconds');
    expect(formatWait(60)).toBe('about 1 minute');
    expect(formatWait(803)).toBe('about 14 minutes');
    expect(formatWait(900)).toBe('about 15 minutes');
  });

  it('does not fall apart on a nonsense number', () => {
    expect(formatWait(Number.NaN)).toBe('a moment');
    expect(formatWait(0)).toBe('a moment');
    expect(formatWait(-5)).toBe('a moment');
  });

  it('uses the same words the server chose', () => {
    // The sentence in the response body and the sentence the page builds must not disagree about
    // whether 60 is a minute, or a buyer reading both wonders which wait they are actually on.
    expect(backendSecurity).toContain('return f"about {minutes} minute');
    expect(backendSecurity).toContain('return f"{seconds} seconds"');
  });
});

describe('the cooldown a server states', () => {
  it('carries Retry-After through the client as a number', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        json(429, { detail: 'Too many failed attempts. Try again in about 1 minute.' }, { 'Retry-After': '60' }),
      ),
    );
    const error = await api.verifyReceipt('RCP-MAIN-20261231-HH42CG').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(429);
    expect((error as ApiError).retryAfter).toBe(60);
  });

  it('leaves the wait unknown when the header is missing or junk', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(429, { detail: 'Too many failed attempts.' })));
    expect((await api.verifyReceipt('X').catch((e: unknown) => e) as ApiError).retryAfter).toBeNull();

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json(503, { detail: 'Maintenance' }, { 'Retry-After': 'Wed, 21 Oct 2026 07:28:00 GMT' })),
    );
    expect((await api.verifyReceipt('X').catch((e: unknown) => e) as ApiError).retryAfter).toBeNull();
  });

  it('parses the header before the body, so a prose detail cannot become the number', () => {
    // The body is copy for a human; the header is the machine-readable wait. Reading the digits out of
    // the sentence instead is how "about 1 minute" turns into a 1-second countdown.
    expect(apiSource).toContain("response.headers.get('retry-after')");
    expect(apiSource).toContain('new ApiError(response.status, detail, retryAfter)');
  });
});

describe('the verify page reads its number off the address', () => {
  it('fetches the normalised code, never the raw route param', () => {
    const effect = lookupRegion();
    expect(effect).toContain('const code = normalizeReceiptCode(receiptCode);');
    expect(effect).toContain('.verifyReceipt(code)');
    expect(effect).not.toContain('.verifyReceipt(receiptCode)');
    expect(verifySource).toContain('const code = normalizeReceiptCode(query);');
  });

  it('refuses to look a plain refusal up as its own mistake', () => {
    // A truncated or unknown number still has to be refused, and the sentence has to quote the number
    // the shop will recognise, not whatever the caller's phone happened to send.
    expect(lookupRegion()).toContain('`We could not find receipt ${code}.');
  });

  it('tells a wait apart from a wrong number', () => {
    const effect = lookupRegion();
    expect(effect).toContain('refusal?.status === 429');
    expect(effect).toContain('const notFound = refusal?.status === 404;');
    expect(effect).toContain('notFound: false');
    // The old card said "Not Found / Invalid Receipt" for both, which is how a correct slip ends up
    // being retyped fifty times by a customer who was never wrong about the number.
    expect(effect).toContain('${formatWait(wait)}');
    expect(effect).not.toMatch(/\$\{wait\} seconds/);
    expect(effect).toContain('Please wait about a minute');
  });

  it('shows a cancelled sale as itself instead of as a bad scan', () => {
    expect(typesSource).toContain("status?: 'valid' | 'returned' | 'voided';");
    expect(verifySource).toContain("const saleStatus = receipt?.status ?? 'valid';");
    expect(verifySource).toContain('saleStatus !== ');
    expect(verifySource).toContain('This sale was cancelled by the store');
    expect(verifySource).toContain('These items were returned');
  });
});

describe('the server side of the same promise', () => {
  it('cools a public page off for a minute, not a quarter hour', () => {
    expect(backendSecurity).toMatch(/VERIFY_WINDOW_SECONDS = 600/);
    expect(backendSecurity).toMatch(/VERIFY_MAX_ATTEMPTS = 30/);
    expect(backendSecurity).toMatch(/VERIFY_LOCKOUT_SECONDS = 60/);
  });

  it('clears the budget the moment a number resolves', () => {
    // Every GET that found the receipt used to leave the counter exactly where it was, so a shop's
    // whole afternoon of customers sharing one CGNAT address arrived at a cooldown together.
    expect(backendVerify).toContain('await clear_failed_attempts(db, attempt_key)');
    expect(backendVerify).toContain('window_seconds=VERIFY_WINDOW_SECONDS');
  });

  it('reads both the current and the legacy field, case-insensitively', () => {
    expect(backendVerify).toContain('{"$or": [{"receipt_no": pattern}, {"receipt_code": pattern}]}');
    expect(backendVerify).toContain('"$options": "i"');
    // ...and only after the index-backed exact read, or a public route becomes a collection scan.
    expect(backendVerify.indexOf('{"receipt_no": code}')).toBeLessThan(
      backendVerify.indexOf('"$options": "i"'),
    );
  });

  it('answers a returned or voided slip with a status, not a 404', () => {
    expect(backendVerify).toContain('"status": _receipt_status(sale),');
    expect(backendVerify).toContain('return "voided"');
    expect(backendVerify).toContain('return "returned"');
    // The staff note behind a voiding can name a cashier, so it stays where it was written.
    expect(backendVerify).not.toContain('"void_reason"');
  });
});
