import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { BadgeCheck, Clock, ShieldQuestion, Signature as SignatureIcon } from 'lucide-react';
import { ApiError, api } from '../services/api';
import { useSignaturePad } from '../components/useSignaturePad';
import type { SignatureResult } from '../components/useSignaturePad';
import { formatCurrency } from '../utils/currency';
import { formatDateTime } from '../lib/utils';
import type { SigningInvoice } from '../lib/types';

type State =
  | { kind: 'loading' }
  | { kind: 'dead'; heading: string; message: string }
  | { kind: 'ready'; invoice: SigningInvoice };

/** What the customer sees once their mark is on the file, whichever way it got there. */
interface SignedAs {
  at: string;
  name: string;
  /** Only the mark drawn in this visit: the server never echoes stored image bytes back to a public page. */
  mark: string;
}

function deadLink(error: unknown): State {
  if (error instanceof ApiError && error.status === 410) {
    return {
      kind: 'dead',
      heading: 'This signing link is no longer open',
      message:
        error.message || 'The link has either expired or already recorded a signature. Ask the store to send a new one.',
    };
  }
  if (error instanceof ApiError && error.status === 404) {
    return {
      kind: 'dead',
      heading: 'We could not find this signing link',
      message: 'The address is incomplete or belongs to a receipt this store has removed. Ask the store to resend the link.',
    };
  }
  return {
    kind: 'dead',
    heading: 'The receipt could not be loaded',
    message:
      error instanceof Error && error.message
        ? error.message
        : 'Please check your connection and open the link again.',
  };
}

export function SignPage() {
  const { token } = useParams();
  const [state, setState] = useState<State>(() => (token ? { kind: 'loading' } : deadLink(null)));
  const [signed, setSigned] = useState<SignedAs | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    setState({ kind: 'loading' });
    api
      .signingInvoice(token)
      .then((invoice) => {
        if (cancelled) return;
        setState({ kind: 'ready', invoice });
      })
      .catch((error: unknown) => {
        if (!cancelled) setState(deadLink(error));
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  const invoice = state.kind === 'ready' ? state.invoice : null;
  const signedAs: SignedAs | null =
    signed ??
    (invoice?.already_signed ? { at: invoice.signed_at, name: invoice.signed_name, mark: '' } : null);
  const pad = useSignaturePad({ customerName: invoice?.customer_name, active: !!invoice && !signedAs });

  const send = async (result: SignatureResult | null) => {
    if (!token || !result) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const res = await api.submitSignature(token, {
        customer_signature: result.customer_signature,
        customer_signed_name: result.customer_signed_name ?? '',
      });
      setSigned({ at: res.signed_at, name: res.signed_name, mark: result.customer_signature });
    } catch (error: unknown) {
      // A link that is spent or out of date is a different page, not an error line on this one; anything
      // else — a rejected mark, a dropped connection — leaves the drawing intact so the customer can retry.
      if (error instanceof ApiError && (error.status === 404 || error.status === 410)) {
        setState(deadLink(error));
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

  const money = (value: number) =>
    formatCurrency(value, {
      currency_symbol: invoice?.currency_symbol,
      currency_decimal_places: invoice?.currency_decimal_places,
    });

  return (
    <div className="min-h-dvh bg-slate-100 px-3 py-6 text-slate-900 sm:px-4 sm:py-10">
      <div className="mx-auto w-full max-w-lg space-y-4">
        {state.kind === 'loading' && (
          <div className="flex items-center gap-3 rounded-xl border border-slate-200 bg-white px-5 py-8 text-sm text-slate-500">
            <Clock className="h-4 w-4 animate-pulse text-emerald-600" />
            Loading your receipt…
          </div>
        )}

        {state.kind === 'dead' && (
          <div className="rounded-xl border border-slate-200 bg-white p-6">
            <div className="flex items-start gap-3">
              <ShieldQuestion className="mt-0.5 h-6 w-6 shrink-0 text-amber-600" />
              <div>
                <h1 className="text-base font-semibold">{state.heading}</h1>
                <p className="mt-1 text-sm text-slate-600">{state.message}</p>
              </div>
            </div>
          </div>
        )}

        {invoice && (
          <>
            <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
              <div className="flex items-start justify-between gap-3 border-b border-dashed border-slate-300 px-5 py-4">
                <div className="min-w-0">
                  {invoice.store.logo_url && (
                    <img src={invoice.store.logo_url} alt="" className="mb-2 h-10 max-w-[160px] object-contain" />
                  )}
                  <div className="truncate text-base font-semibold">{invoice.store.name || 'Your store'}</div>
                  {invoice.store.address && <div className="mt-0.5 text-xs text-slate-500">{invoice.store.address}</div>}
                  {invoice.store.phone && <div className="text-xs text-slate-500">{invoice.store.phone}</div>}
                </div>
                <div className="shrink-0 text-right">
                  <div className="text-[11px] uppercase tracking-wide text-slate-500">Receipt</div>
                  <div className="font-mono text-sm font-semibold">{invoice.receipt_no}</div>
                  <div className="mt-0.5 text-xs text-slate-500">{formatDateTime(invoice.date)}</div>
                </div>
              </div>

              {invoice.customer_name && (
                <div className="border-b border-slate-200 px-5 py-3 text-sm">
                  <span className="text-slate-500">Billed to </span>
                  <span className="font-medium">{invoice.customer_name}</span>
                </div>
              )}

              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-[11px] uppercase tracking-wide text-slate-500">
                    <th className="px-5 py-2 font-medium">Item</th>
                    <th className="px-2 py-2 text-right font-medium">Qty</th>
                    <th className="px-2 py-2 text-right font-medium">Price</th>
                    <th className="px-5 py-2 text-right font-medium">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {invoice.items.map((item, index) => (
                    <tr key={`${item.name}-${index}`} className="border-t border-slate-100 align-top">
                      <td className="px-5 py-2">{item.name}</td>
                      <td className="px-2 py-2 text-right tabular-nums">{item.qty}</td>
                      <td className="px-2 py-2 text-right tabular-nums">{money(item.unit_price)}</td>
                      <td className="px-5 py-2 text-right font-medium tabular-nums">{money(item.amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>

              <div className="space-y-1 border-t border-dashed border-slate-300 px-5 py-4 text-sm">
                <Row label="Subtotal" value={money(invoice.subtotal)} />
                {invoice.discount !== 0 && <Row label="Discount" value={`-${money(invoice.discount)}`} />}
                {invoice.dispatch_fee !== 0 && <Row label="Dispatch fee" value={money(invoice.dispatch_fee)} />}
                <Row label="Total" value={money(invoice.total)} strong />
                <Row label="Amount paid" value={money(invoice.amount_paid)} />
                {invoice.balance_due > 0 && <Row label="Balance due" value={money(invoice.balance_due)} strong />}
              </div>
            </div>

            {signedAs ? (
              <div className="rounded-xl border border-emerald-300 bg-emerald-50 p-5">
                <div className="flex items-start gap-3">
                  <BadgeCheck className="mt-0.5 h-6 w-6 shrink-0 text-emerald-600" />
                  <div className="min-w-0">
                    <h2 className="text-base font-semibold text-emerald-900">Signed — thank you</h2>
                    <p className="mt-1 text-sm text-emerald-800">
                      Your acceptance of receipt {invoice.receipt_no} is recorded with{' '}
                      {invoice.store.name || 'the store'} and no further action is needed.
                    </p>
                    <div className="mt-3 rounded-lg border border-emerald-200 bg-white p-3">
                      {signedAs.mark ? (
                        <img src={signedAs.mark} alt="Your signature" className="h-20 object-contain" />
                      ) : (
                        <div className="flex items-center gap-2 text-sm font-medium">
                          <SignatureIcon className="h-4 w-4 text-slate-400" />
                          {signedAs.name || 'Signature on file'}
                        </div>
                      )}
                      <div className="mt-1 text-xs text-slate-500">
                        {signedAs.name ? `${signedAs.name} · ` : ''}
                        {formatDateTime(signedAs.at)}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            ) : (
              <div className="rounded-xl border border-slate-200 bg-white p-5">
                <h2 className="flex items-center gap-2 text-base font-semibold">
                  <SignatureIcon className="h-4 w-4 text-slate-400" /> Sign to confirm
                </h2>
                <p className="mt-1 text-sm text-slate-600">
                  Check the details above, then sign in the box. Your signature confirms you received these goods in the
                  agreed condition. This link works once, and closes after you sign.
                </p>
                <div className="mt-4 overflow-hidden rounded-lg border border-slate-300 bg-white">
                  <canvas
                    ref={pad.canvasRef}
                    style={{ height: pad.padHeight, touchAction: 'none' }}
                    className="block w-full cursor-crosshair touch-none"
                    {...pad.canvasProps}
                    aria-label="Signature area"
                  />
                </div>
                <p className="mt-1 text-[11px] text-slate-500">Use a finger, stylus or mouse.</p>
                {pad.error && <p className="mt-2 text-sm text-red-600">{pad.error}</p>}
                {submitError && <p className="mt-2 text-sm text-red-600">{submitError}</p>}
                <div className="mt-3 flex items-end gap-2">
                  <div className="flex-1">
                    <label className="mb-1 block text-xs font-medium uppercase tracking-wide text-slate-500">
                      Can&apos;t sign here? Type your name
                    </label>
                    <input
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-emerald-500"
                      placeholder="e.g. Ada Obi"
                      value={pad.typedName}
                      onChange={(event) => pad.setTypedName(event.target.value)}
                    />
                  </div>
                  <button
                    type="button"
                    className="shrink-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                    onClick={() => void send(pad.useTypedName())}
                    disabled={submitting}
                  >
                    Use Name
                  </button>
                </div>
                <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
                  <button
                    type="button"
                    className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                    onClick={pad.clear}
                    disabled={submitting}
                  >
                    Clear
                  </button>
                  <button
                    type="button"
                    className="rounded-lg bg-emerald-600 px-5 py-2 text-sm font-semibold text-white hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
                    onClick={() => void send(pad.drawSignature())}
                    disabled={submitting}
                  >
                    {submitting ? 'Sending…' : 'Confirm & Sign'}
                  </button>
                </div>
              </div>
            )}

            <p className="px-1 pb-2 text-center text-[11px] leading-relaxed text-slate-500">
              This page shows only what is printed on your receipt. The store&apos;s cost prices, staff records and other
              sales are never shown here, and the link opens this one receipt only.
            </p>
          </>
        )}
      </div>
    </div>
  );
}

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={`flex items-center justify-between gap-3 ${strong ? 'font-semibold' : 'text-slate-600'}`}>
      <span>{label}</span>
      <span className="tabular-nums">{value}</span>
    </div>
  );
}
