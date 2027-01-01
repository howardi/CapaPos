import { currencySymbol } from '../utils/currency';

export function uuid(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function formatMoney(amount: number, symbol = '₦', decimals = 2): string {
  const formatted = Math.abs(amount).toLocaleString(undefined, {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
  return `${amount < 0 ? '-' : ''}${currencySymbol(symbol)}${formatted}`;
}

export function formatDate(iso?: string): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

export function formatDateTime(iso?: string): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/**
 * Calendar date as YYYY-MM-DD in the device's own timezone. Timestamps stay UTC ISO-8601,
 * but "today" for a till — receipt numbers, date pickers, due dates — is a local concept.
 */
export function localDateKey(date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

// Receipt codes are the only credential the public /verify endpoint asks for, and the date
// and branch parts are guessable, so this suffix carries all the entropy. Math.random() is
// both predictable and able to return fewer characters than asked for.
// Exactly 32 symbols so the byte reduction below stays unbiased, and without I, L, O or U
// because a cashier retypes this code from a printed slip.
const RECEIPT_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

function receiptSuffix(length: number): string {
  const bytes = new Uint8Array(length);
  if (typeof crypto !== 'undefined' && 'getRandomValues' in crypto) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  let out = '';
  for (let i = 0; i < length; i += 1) out += RECEIPT_ALPHABET[bytes[i] % RECEIPT_ALPHABET.length];
  return out;
}

export function receiptNo(branchId: string): string {
  const stamp = localDateKey().replace(/-/g, '');
  return `RCP-${branchId.slice(0, 4).toUpperCase()}-${stamp}-${receiptSuffix(6)}`;
}

/**
 * The number as the shop printed it, whatever a scanner, a clipboard or a thumb handed back.
 *
 * This mirrors the server's own normalisation character for character, and it has to: the code shown
 * on the page, the code put in the query and the code that resolves have to be one string. React
 * Router has already decoded the path segment once, so the decode here only catches a number that
 * arrived double-encoded out of a QR generator.
 */
export function normalizeReceiptCode(raw: string | null | undefined): string {
  let text = String(raw ?? '');
  try {
    text = decodeURIComponent(text);
  } catch {
    /* a % that is not an escape is a buyer typing what they can see on the slip */
  }
  return text.replace(/\s+/g, '').toUpperCase();
}

/**
 * A cooldown in the unit a person reads. "803 seconds" asks a customer standing at a counter to do
 * arithmetic; this is what they are actually waiting.
 */
export function formatWait(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 1) return 'a moment';
  if (seconds < 60) return `${Math.round(seconds)} seconds`;
  const minutes = Math.ceil(seconds / 60);
  return minutes === 1 ? 'about 1 minute' : `about ${minutes} minutes`;
}

export function warrantyExpiry(soldAtIso: string, warrantyMonths: number): string {
  const date = new Date(soldAtIso);
  date.setMonth(date.getMonth() + warrantyMonths);
  return date.toISOString();
}

export function addDaysIso(iso: string, days: number): string {
  const date = new Date(iso);
  date.setDate(date.getDate() + days);
  return date.toISOString();
}

export function warrantyStatus(soldAtIso: string | undefined, warrantyMonths: number): 'active' | 'expired' | 'none' {
  if (!soldAtIso) return 'none';
  const expiry = new Date(warrantyExpiry(soldAtIso, warrantyMonths));
  return expiry.getTime() > Date.now() ? 'active' : 'expired';
}

export function startOfDayIso(date = new Date()): string {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  return d.toISOString();
}

export function endOfDayIso(date = new Date()): string {
  const d = new Date(date);
  d.setHours(23, 59, 59, 999);
  return d.toISOString();
}

export async function sha256Hex(text: string): Promise<string> {
  const data = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function pinHashMatches(pin: string, salt: string, expectedHash: string): Promise<boolean> {
  const digest = await sha256Hex(`${salt}:${pin}`);
  return digest === expectedHash;
}

/**
 * OWASP's 2023 floor for PBKDF2-SHA256. High enough that a stolen device is not a
 * practical offline password search, low enough that unlocking stays under a second
 * on a budget Android till.
 */
export const PBKDF2_ITERATIONS = 210_000;

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function pbkdf2Hex(password: string, saltHex: string, iterations: number): Promise<string> {
  const baseKey = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, [
    'deriveBits',
  ]);
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      hash: 'SHA-256',
      salt: new Uint8Array(hexToBytes(saltHex)),
      iterations,
    },
    baseKey,
    256,
  );
  return bytesToHex(new Uint8Array(bits));
}

function hexToBytes(hex: string): number[] {
  const pairs = hex.match(/.{1,2}/g) ?? [];
  return pairs.map((pair) => parseInt(pair, 16));
}

export function randomSaltHex(byteLength = 16): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

/** Salted derivation of the password that lets a device check it with no server. */
export async function derivePasswordVerifier(
  password: string,
  saltHex = randomSaltHex(),
  iterations = PBKDF2_ITERATIONS,
): Promise<{ salt: string; hash: string; iterations: number }> {
  return { salt: saltHex, hash: await pbkdf2Hex(password, saltHex, iterations), iterations };
}

/**
 * Compared by recomputing rather than by timing-sensitive string equality: the salt and
 * iteration count come from the cache, so the only secret here is the password itself.
 */
export async function verifyPasswordVerifier(
  password: string,
  saltHex: string,
  expectedHash: string,
  iterations = PBKDF2_ITERATIONS,
): Promise<boolean> {
  if (!saltHex || !expectedHash) return false;
  return (await pbkdf2Hex(password, saltHex, iterations)) === expectedHash;
}

export function uniqueBy<T>(items: T[], key: (item: T) => string): T[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const k = key(item);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/**
 * The name a greeting should use. Till staff are saved as "First Last", so the first word is the
 * one that reads like a person rather than a shop sign; a single-word display name still works.
 */
export function greetingName(
  user: { display_name?: string; username?: string } | null | undefined,
  storeName?: string,
): string {
  const displayName = (user?.display_name ?? '').trim();
  return (
    displayName.split(/\s+/)[0] ||
    (user?.username ?? '').trim() ||
    (storeName ?? '').trim() ||
    'there'
  );
}

/**
 * The way a saved name should be shown, which is not necessarily the way it was typed: a walk-up sale
 * keyed at the counter often ends up as "otobong". Only the leading letter of each word is folded up, so
 * an acronym keeps the caps its owner gave it ("LTD"), a hyphenated name keeps its shape ("Walk-in") and
 * an interior capital survives ("MacDonald"). Nothing is written back — the record keeps what was entered.
 */
export function titleCaseName(name?: string | null): string {
  return (name ?? '').replace(/(\S)(\S*)/g, (_, first: string, rest: string) => first.toUpperCase() + rest);
}

/**
 * The letters shown until a user uploads a photo. Two words give "HW"; a single word gives its first
 * two letters, which still reads as a person rather than a blank circle.
 */
export function initials(name?: string | null): string {
  const words = (name ?? '').trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '?';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[words.length - 1][0]).toUpperCase();
}

/** Same phone-folding rule the payables ledger uses, so 0803… and +234803… are one person. */
export function phoneKey(phone?: string): string {
  const digits = (phone ?? '').replace(/\D/g, '');
  if (digits.startsWith('234')) return digits.slice(3);
  if (digits.startsWith('0')) return digits.slice(1);
  return digits;
}
