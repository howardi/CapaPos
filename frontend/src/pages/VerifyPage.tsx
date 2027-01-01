import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { QRCodeSVG } from 'qrcode.react';
import {
  BadgeCheck,
  Clock,
  Download,
  MessageCircle,
  Search,
  ShieldQuestion,
  Signature as SignatureIcon,
  Store,
} from 'lucide-react';
import { ApiError, api } from '../services/api';
import { BrandLogo } from '../components/BrandLogo';
import { useSignaturePad } from '../components/useSignaturePad';
import type { SignatureResult } from '../components/useSignaturePad';
import { whatsappLink } from '../lib/whatsapp';
import { PRINT_QR_SIZE_PX, QR_QUIET_ZONE_MODULES, verifyUrl } from '../lib/portal';
import { A4_POINTS, DUPLICATE_A4_POINTS, pointsToPx } from '../lib/receiptPaper';
import { collapseRepeatedBrand, joinBrandModel } from '../lib/deviceName';
import { formatDate, formatDateTime, formatMoney, formatWait, normalizeReceiptCode } from '../lib/utils';
import type { VerifiedReceipt, VerifiedReceiptItem } from '../lib/types';

type State =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'error'; message: string; notFound: boolean }
  | { kind: 'ready'; receipt: VerifiedReceipt };

function warrantyBadge(item: VerifiedReceiptItem) {
  const { status, expires_at: expiresAt } = item.warranty;
  if (status === 'active') {
    return {
      label: expiresAt ? `Warranty active until ${formatDate(expiresAt)}` : 'Warranty active',
      className: 'bg-emerald-500/15 text-emerald-300',
    };
  }
  if (status === 'expired') {
    return {
      label: expiresAt ? `Warranty expired ${formatDate(expiresAt)}` : 'Warranty expired',
      className: 'bg-red-500/15 text-red-300',
    };
  }
  return { label: 'No warranty recorded', className: 'bg-navy-700 text-slate-400' };
}

/** The spec strip under an item heading. The heading already carries the device name, so the strip
 * only repeats it when the sale line was rung up with something else (a generic "Phone", say). */
function specLine(item: VerifiedReceiptItem, heading: string): string {
  const unit = item.unit;
  if (!unit) return item.qty > 1 ? `Quantity: ${item.qty}` : 'Accessory / item';
  const device = joinBrandModel(unit.brand, unit.model);
  const rest = [unit.storage, unit.color, unit.condition].filter(Boolean);
  if (!device || heading.toLowerCase().includes(device.toLowerCase())) return rest.join(' · ');
  return [device, ...rest].join(' · ');
}

/** "Alpha Electronics — Ikeja Branch", falling back to whichever half the store bothered to fill in. */
function storeLabel(store: VerifiedReceipt['store']): string {
  const name = (store.name ?? '').trim();
  const branch = (store.branch_name ?? '').trim();
  if (name && branch && branch.toLowerCase() !== name.toLowerCase()) return `${name} — ${branch}`;
  return name || branch || 'this store';
}

/** What the customer sees once their mark is on file, whichever route carried it here. */
interface SignedAs {
  at: string;
  name: string;
  /** Only a mark drawn during this visit — a public page never gets the stored image bytes back. */
  mark: string;
}

/** The warranty line as it reads on paper: the badge text with the colour taken out of it. */
function warrantyPrint(item: VerifiedReceiptItem): string {
  const { status, expires_at: expiresAt } = item.warranty;
  if (status === 'active') return expiresAt ? `Active until ${formatDate(expiresAt)}` : 'Active';
  if (status === 'expired') return expiresAt ? `Expired ${formatDate(expiresAt)}` : 'Expired';
  return 'Not covered';
}

/**
 * The copy the buyer saves for themselves, laid out on the same paper class the till prints so it
 * matches the receipt handed over at the counter, and on the same A4 ramp — a buyer reprinting from the
 * portal gets the same readability, not the small screen sizes. It is built from the verified payload and
 * nothing else: a cost price, a margin or a database id is not merely hidden here, it never reaches the
 * object this reads, so widening the endpoint later cannot leak it onto a customer's printer.
 *
 * It is ruled in rows, not the counter's grid, and carries its own A4 sheet: nobody is scanning this
 * under a till light, and the browser that exports it has never heard of the shop. Every measurement that
 * makes it readable lives in `.receipt-duplicate` so both the layout and its gates have one owner.
 *
 * The QR at its foot is the same inline SVG the counter prints — vector, with the ISO quiet zone — because
 * a `<canvas>` is exactly what Android's "Save as PDF" hands back as a blank square, and a buyer who cannot
 * scan their own copy has been handed a receipt they have to trust instead.
 */
function PublicReceiptDoc({ receipt }: { receipt: VerifiedReceipt }) {
  const money = (value: number) => formatMoney(value, receipt.currency_symbol || '₦');
  const signedName = (receipt.signed_name ?? '').trim();
  // One href, read once: the code and the line of small print beside it must be the same address, or a
  // buyer who types what they see lands somewhere other than where their camera was sent.
  const verifyHref = verifyUrl(receipt.receipt_no, window.location.origin);
  const type = {
    storeName: pointsToPx(DUPLICATE_A4_POINTS.store_name),
    heading: pointsToPx(A4_POINTS.heading),
    ref: pointsToPx(A4_POINTS.body),
    meta: pointsToPx(DUPLICATE_A4_POINTS.meta),
    itemName: pointsToPx(DUPLICATE_A4_POINTS.item_name),
    body: pointsToPx(A4_POINTS.body),
    total: pointsToPx(DUPLICATE_A4_POINTS.total),
    small: pointsToPx(A4_POINTS.small_print),
  };
  return (
    <div className="receipt invoice-a4 receipt-duplicate">
      <div className="receipt-header dup-header">
        <div style={{ minWidth: 0 }}>
          {receipt.store.logo_url && (
            <img
              src={receipt.store.logo_url}
              alt=""
              style={{ display: 'block', height: '14mm', maxWidth: '60mm', objectFit: 'contain', marginBottom: '3mm' }}
            />
          )}
          <div style={{ fontSize: type.storeName, fontWeight: 700 }}>{receipt.store.name || 'Receipt'}</div>
          {receipt.store.branch_name && <p style={{ fontSize: type.meta }}>{receipt.store.branch_name}</p>}
          {receipt.store.phone && <p style={{ fontSize: type.meta }}>Tel {receipt.store.phone}</p>}
        </div>
        <div className="dup-ref">
          <div style={{ fontSize: type.heading, fontWeight: 700, letterSpacing: '1px' }}>DUPLICATE RECEIPT</div>
          <p style={{ fontSize: type.ref, fontWeight: 700 }}>{receipt.receipt_no}</p>
          <p style={{ fontSize: type.meta }}>{formatDateTime(receipt.purchased_at)}</p>
        </div>
      </div>

      <table className="dup-table" style={{ fontSize: type.body }}>
        <thead>
          <tr>
            <th className="dup-col-item">Item</th>
            <th className="dup-col-qty">Qty</th>
            <th className="dup-col-imei">IMEI / Serial</th>
            <th className="dup-col-warranty">Warranty</th>
          </tr>
        </thead>
        <tbody>
          {receipt.items.map((item, index) => {
            const heading = collapseRepeatedBrand(item.name);
            return (
              <tr key={`${item.name}-${index}`}>
                <td className="dup-col-item">
                  <div style={{ fontWeight: 700, fontSize: type.itemName }}>{heading}</div>
                  <div className="dup-spec" style={{ fontSize: type.meta }}>
                    {specLine(item, heading)}
                  </div>
                </td>
                <td className="dup-col-qty">{item.qty}</td>
                <td className="dup-col-imei">{item.identifier || '—'}</td>
                <td className="dup-col-warranty">{warrantyPrint(item)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>

      {receipt.total !== null && receipt.total !== undefined && (
        <div className="invoice-totals dup-totals">
          <div className="dup-total-line" style={{ fontSize: type.total }}>
            <span>Total paid</span>
            <span>{money(receipt.total)}</span>
          </div>
        </div>
      )}

      <div className="invoice-foot dup-foot" style={{ fontSize: type.small }}>
        {receipt.store.warranty_terms && (
          <div className="dup-block">
            <div style={{ fontWeight: 700 }}>Warranty terms</div>
            <div>{receipt.store.warranty_terms}</div>
          </div>
        )}
        {signedName && (
          <div className="dup-block">
            Accepted by {signedName}
            {receipt.signed_at ? ` on ${formatDate(receipt.signed_at)}` : ''}
          </div>
        )}
        <div className="dup-close">
          <div className="dup-foot-lines">
            <div>Verify or reprint this receipt any time: {verifyHref}</div>
            <div className="dup-spec">
              Please keep this copy. Warranty cover is shown per item and runs from the sale date above.
            </div>
            <div>Powered by UchPOS</div>
          </div>
          <div className="dup-qr">
            <QRCodeSVG
              value={verifyHref}
              size={PRINT_QR_SIZE_PX.duplicate_a4}
              marginSize={QR_QUIET_ZONE_MODULES}
            />
            <div className="dup-qr-caption">Scan to verify receipt &amp; warranty</div>
          </div>
        </div>
      </div>
    </div>
  );
}

export function VerifyPage() {
  const { receiptCode } = useParams();
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [state, setState] = useState<State>(
    normalizeReceiptCode(receiptCode) ? { kind: 'loading' } : { kind: 'idle' },
  );
  const [reloadTick, setReloadTick] = useState(0);
  const [signed, setSigned] = useState<SignedAs | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [params] = useSearchParams();

  // A link the store sent arrives as `/#/verify/<code>?sign=<token>`. With a token the buyer signs the
  // one receipt the shop opened for them; without one the mark is matched to the number they typed,
  // and a receipt that already carries a mark still refuses a second.
  const signToken = (params.get('sign') ?? '').trim();

  useEffect(() => {
    // Read the number off the address the way the shop printed it. A QR generator that double-encodes,
    // a clipboard that adds a newline and a phone that lowercases all used to reach the server as a
    // different receipt than the one on the paper, and come back as "not found".
    const code = normalizeReceiptCode(receiptCode);
    if (!code) {
      setState({ kind: 'idle' });
      return;
    }
    let cancelled = false;
    setState({ kind: 'loading' });
    // One buyer's mark must not follow them onto the next receipt they type into the same page.
    setSigned(null);
    setSubmitError(null);
    api
      .verifyReceipt(code)
      .then((receipt) => {
        if (!cancelled) setState({ kind: 'ready', receipt });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        const refusal = error instanceof ApiError ? error : null;
        // A cooldown is not a bad receipt, and the two must not wear the same face: "we could not find
        // it" sends a buyer back to squint at a number that was correct the first time.
        if (refusal?.status === 429) {
          const wait = refusal.retryAfter;
          setState({
            kind: 'error',
            notFound: false,
            message:
              wait === null
                ? 'Too many attempts in a row. Please wait about a minute, then scan or type the number again.'
                : `Too many attempts in a row. You can check this receipt again in ${formatWait(wait)}.`,
          });
          return;
        }
        const notFound = refusal?.status === 404;
        setState({
          kind: 'error',
          notFound,
          message: notFound
            ? `We could not find receipt ${code}. Check the number printed at the top of your receipt.`
            : error instanceof Error && error.message
              ? error.message
              : 'Verification is temporarily unavailable. Please try again when you have a connection.',
        });
      });
    return () => {
      cancelled = true;
    };
  }, [receiptCode, reloadTick]);

  function submit(event: React.FormEvent) {
    event.preventDefault();
    const code = normalizeReceiptCode(query);
    if (!code) return;
    navigate(`/verify/${encodeURIComponent(code)}`);
  }

  const receipt = state.kind === 'ready' ? state.receipt : null;
  // Optional on the type because an older bundle's response has no such field, and a receipt that
  // simply does not say it was cancelled must keep reading as a purchase.
  const saleStatus = receipt?.status ?? 'valid';
  const signedAs: SignedAs | null =
    signed ??
    (receipt?.signed_at || receipt?.signed_name
      ? { at: receipt.signed_at ?? '', name: (receipt.signed_name ?? '').trim(), mark: '' }
      : null);
  const pad = useSignaturePad({ active: !!receipt && !signedAs });

  const download = () => {
    if (!receipt) return;
    // Tracking runs beside the print dialog rather than in front of it: a slow network must not cost a
    // buyer their receipt, and a download count that never landed is a bookkeeping miss, not a loss.
    setPreparing(true);
    api
      .reportReceiptDownload(receipt.receipt_no)
      .catch(() => undefined)
      .finally(() => setPreparing(false));
    window.print();
  };

  const send = async (result: SignatureResult | null) => {
    if (!receipt || !result) return;
    setSubmitting(true);
    setSubmitError(null);
    // A drawn mark arrives without a name, but a buyer who typed one beside it should still be named on
    // the shop's copy — the mark alone tells the owner a hand signed, not whose.
    const name = (result.customer_signed_name ?? '').trim() || pad.typedName.trim();
    const body = {
      customer_signature: result.customer_signature,
      customer_signed_name: name,
    };
    try {
      const res = signToken
        ? await api.submitSignature(signToken, body)
        : await api.signReceipt(receipt.receipt_no, body);
      setSigned({ at: res.signed_at, name: res.signed_name, mark: result.customer_signature });
    } catch (error: unknown) {
      if (error instanceof ApiError && error.status === 409) {
        // Someone's mark is already on this receipt. Read it back rather than guessing at it, so the
        // page names who signed instead of showing a refusal with no explanation.
        setReloadTick((tick) => tick + 1);
      } else {
        setSubmitError(
          error instanceof Error && error.message
            ? error.message
            : 'Could not send your signature. Check your connection and try again.',
        );
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-dvh bg-navy-900 px-4 py-8 sm:py-12">
      <div className="mx-auto w-full max-w-xl space-y-5">
        <div className="flex items-center justify-between gap-3">
          <BrandLogo variant="compact" />
          <Link to="/" className="text-xs text-slate-400 hover:text-emerald-300">
            Store staff sign in
          </Link>
        </div>

        <div className="card overflow-hidden">
          <div className="border-b border-navy-700 bg-navy-850 px-5 py-4">
            <h1 className="text-base font-semibold text-slate-100">Receipt &amp; Warranty Verification</h1>
            <p className="mt-0.5 text-xs text-slate-500">
              Scan the QR code on your receipt or type the receipt number to confirm your purchase and warranty cover.
            </p>
          </div>

          <div className="px-5 py-4">
            <form onSubmit={submit} className="flex flex-wrap items-end gap-2">
              <div className="min-w-[180px] flex-1">
                <label className="label">Receipt number</label>
                <input
                  className="input"
                  placeholder="e.g. RCP-MAIN-20261226-AOTF"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  autoCapitalize="characters"
                  autoComplete="off"
                />
              </div>
              <button type="submit" className="btn-primary" disabled={query.trim() === ''}>
                <Search className="h-4 w-4" /> Verify
              </button>
            </form>
          </div>

          <div className="px-5 pb-5">
            {state.kind === 'loading' && (
              <div className="flex items-center gap-3 rounded-lg border border-navy-700 bg-navy-800/60 px-4 py-5 text-sm text-slate-400">
                <Clock className="h-4 w-4 animate-pulse text-emerald-400" />
                Checking your receipt…
              </div>
            )}

            {state.kind === 'error' && (
              <div
                className={`flex items-start gap-3 rounded-lg border px-4 py-4 text-sm ${
                  state.notFound
                    ? 'border-amber-500/40 bg-amber-500/15 text-amber-300'
                    : 'border-red-500/40 bg-red-500/15 text-red-300'
                }`}
              >
                <ShieldQuestion className="mt-0.5 h-5 w-5 shrink-0" />
                <div className="min-w-0">
                  <div className="text-sm font-semibold">
                    {state.notFound ? 'Not Found / Invalid Receipt' : 'Verification unavailable'}
                  </div>
                  <p className="mt-0.5 text-xs leading-relaxed opacity-90">{state.message}</p>
                </div>
              </div>
            )}

            {state.kind === 'idle' && (
              <div className="rounded-lg border border-dashed border-navy-600 px-4 py-8 text-center">
                <Store className="mx-auto h-6 w-6 text-slate-500" />
                <p className="mt-2 text-xs text-slate-500">
                  Enter a receipt number above, or scan the QR code printed at the bottom of your receipt.
                </p>
              </div>
            )}

            {receipt && (
              <div className="space-y-4">
                {saleStatus !== 'valid' && (
                  <div className="flex items-start gap-3 rounded-lg border border-amber-500/40 bg-amber-500/15 px-4 py-3">
                    <ShieldQuestion className="mt-0.5 h-5 w-5 shrink-0 text-amber-400" />
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-amber-300">
                        {saleStatus === 'voided' ? 'This sale was cancelled by the store' : 'These items were returned'}
                      </div>
                      <p className="mt-0.5 text-xs leading-relaxed text-amber-400/90">
                        {saleStatus === 'voided'
                          ? 'The number below is genuine, but the store voided the sale, so it no longer counts as proof of purchase and cover does not run from it. Ask the store if you still hold the item.'
                          : 'The number below is genuine, but these items went back to the store, so cover on this receipt no longer applies. Ask the store if you are unsure what this means for you.'}
                      </p>
                    </div>
                  </div>
                )}
                <div className="flex items-start gap-3 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-4 py-3">
                  <BadgeCheck className="mt-0.5 h-5 w-5 shrink-0 text-emerald-400" />
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-emerald-300">Verified Authentic Sale</div>
                    <div className="mt-0.5 text-xs font-medium text-emerald-400/90">{storeLabel(receipt.store)}</div>
                    <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs">
                      <div>
                        <dt className="text-slate-500">Receipt</dt>
                        <dd className="font-mono text-emerald-300">{receipt.receipt_no}</dd>
                      </div>
                      <div>
                        <dt className="text-slate-500">Sale date</dt>
                        <dd className="text-emerald-300">{formatDate(receipt.purchased_at)}</dd>
                      </div>
                      {receipt.total !== null && receipt.total !== undefined && (
                        <div className="col-span-2">
                          <dt className="text-slate-500">Total paid</dt>
                          <dd className="font-semibold text-emerald-300">
                            {formatMoney(receipt.total, receipt.currency_symbol || '₦')}
                          </dd>
                        </div>
                      )}
                    </dl>
                  </div>
                </div>

                {receipt.store.logo_url && (
                  <div className="flex justify-center rounded-lg border border-navy-700 bg-white p-3">
                    <img src={receipt.store.logo_url} alt="" className="h-12 object-contain" />
                  </div>
                )}

                <div className="space-y-3">
                  {receipt.items.map((item, index) => {
                    const badge = warrantyBadge(item);
                    const heading = collapseRepeatedBrand(item.name);
                    return (
                      <div key={`${item.name}-${index}`} className="rounded-lg border border-navy-700 bg-navy-800/50 p-4">
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="text-sm font-semibold text-slate-100">{heading}</div>
                            <div className="mt-0.5 text-xs text-slate-500">{specLine(item, heading)}</div>
                          </div>
                          <span className={`badge ${badge.className}`}>{badge.label}</span>
                        </div>
                        {item.identifier && (
                          <div className="mt-2 font-mono text-[11px] tracking-wider text-slate-400">
                            {item.qty > 1 ? `${item.qty} units · ` : ''}
                            {item.unit ? 'IMEI / Serial' : 'SKU'}: {item.identifier}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                <div className="rounded-lg border border-navy-700 bg-navy-800/50 px-4 py-3">
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Warranty Terms</div>
                  {receipt.store.warranty_terms ? (
                    <p className="mt-1 text-xs leading-relaxed text-slate-400">{receipt.store.warranty_terms}</p>
                  ) : (
                    <p className="mt-1 text-xs leading-relaxed text-slate-500">
                      Warranty cover runs per item, as badged above. Ask the store for the terms that apply to this
                      purchase.
                    </p>
                  )}
                </div>

                <button type="button" className="btn-primary w-full" onClick={download} disabled={preparing}>
                  <Download className="h-4 w-4" />
                  {preparing ? 'Preparing your copy…' : 'Download Receipt'}
                </button>

                {signedAs ? (
                  <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-4 py-4">
                    <div className="flex items-start gap-3">
                      <BadgeCheck className="mt-0.5 h-5 w-5 shrink-0 text-emerald-400" />
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-emerald-300">
                          Signed by {signedAs.name || 'the customer'}
                          {signedAs.at ? ` on ${formatDateTime(signedAs.at)}` : ''}
                        </div>
                        <p className="mt-0.5 text-xs leading-relaxed text-emerald-400/90">
                          Your acceptance of receipt {receipt.receipt_no} is recorded with {storeLabel(receipt.store)}.
                          Nothing further is needed.
                        </p>
                        {signedAs.mark && (
                          <div className="mt-2 rounded-md bg-white px-3 py-2">
                            <img src={signedAs.mark} alt="Your signature" className="h-16 object-contain" />
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="rounded-lg border border-navy-700 bg-navy-800/50 px-4 py-4">
                    <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-100">
                      <SignatureIcon className="h-4 w-4 text-emerald-400" /> Sign to Confirm Receipt
                    </h2>
                    <p className="mt-1 text-xs leading-relaxed text-slate-400">
                      Check the items above, then sign in the box. Your mark tells {storeLabel(receipt.store)} that the
                      goods reached you in the condition agreed. Only the first signature is kept.
                    </p>
                    <div className="mt-3 overflow-hidden rounded-lg border border-navy-600 bg-white">
                      <canvas
                        ref={pad.canvasRef}
                        style={{ height: pad.padHeight, touchAction: 'none' }}
                        className="block w-full cursor-crosshair touch-none"
                        {...pad.canvasProps}
                        aria-label="Signature area"
                      />
                    </div>
                    <p className="mt-1 text-[11px] text-slate-500">Use a finger, stylus or mouse.</p>
                    {pad.error && <p className="mt-2 text-xs text-red-300">{pad.error}</p>}
                    {submitError && <p className="mt-2 text-xs text-red-300">{submitError}</p>}
                    <div className="mt-3 flex items-end gap-2">
                      <div className="min-w-0 flex-1">
                        <label className="label">Can&apos;t sign here? Type your name</label>
                        <input
                          className="input"
                          placeholder="e.g. Ada Obi"
                          value={pad.typedName}
                          onChange={(event) => pad.setTypedName(event.target.value)}
                        />
                      </div>
                      <button
                        type="button"
                        className="btn-secondary shrink-0 !py-2 text-xs"
                        onClick={() => void send(pad.useTypedName())}
                        disabled={submitting}
                      >
                        Use Name
                      </button>
                    </div>
                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                      <button
                        type="button"
                        className="btn-secondary !py-2 text-xs"
                        onClick={pad.clear}
                        disabled={submitting}
                      >
                        Clear
                      </button>
                      <button
                        type="button"
                        className="btn-primary !py-2 text-xs"
                        onClick={() => void send(pad.drawSignature())}
                        disabled={submitting}
                      >
                        <SignatureIcon className="h-3.5 w-3.5" />
                        {submitting ? 'Sending…' : 'Confirm & Sign'}
                      </button>
                    </div>
                  </div>
                )}

                {receipt.store.phone && (
                  <a
                    className="btn-secondary w-full"
                    href={whatsappLink(
                      receipt.store.phone,
                      `Hello, I am asking about receipt ${receipt.receipt_no} (${receipt.store.name}).`,
                      {
                        currency_code: receipt.store.currency_code ?? '',
                        dial_code: receipt.store.dial_code,
                      },
                    )}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    <MessageCircle className="h-4 w-4" /> Ask the store about this purchase
                  </a>
                )}

                <p className="text-[11px] leading-relaxed text-slate-500">
                  This page shows only the purchase details the store publishes for warranty support — item models,
                  masked serial numbers and warranty cover. Internal records, staff details and device history are never
                  shown here.
                </p>
              </div>
            )}
          </div>
        </div>

        <p className="text-center text-[11px] text-slate-600">
          Powered by UchPOS · receipts verified against the store’s live records
        </p>
      </div>

      {/* The paper copy is portalled onto <body> so the print stylesheet can isolate it: the rule that
          hides everything else keys off a direct body child, and the app's own dark shell must not
          reach the printer as ink. On screen this node stays display:none. */}
      {receipt &&
        createPortal(
          <div id="receipt-print-area" className="hidden print:block">
            <div className="receipt-page">
              <PublicReceiptDoc receipt={receipt} />
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
