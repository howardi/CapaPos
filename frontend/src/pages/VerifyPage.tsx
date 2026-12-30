import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { BadgeCheck, Clock, MessageCircle, Search, ShieldQuestion, Store } from 'lucide-react';
import { ApiError, api } from '../services/api';
import { BrandLogo } from '../components/BrandLogo';
import { whatsappLink } from '../lib/whatsapp';
import { collapseRepeatedBrand, joinBrandModel } from '../lib/deviceName';
import { formatDate, formatMoney } from '../lib/utils';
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

export function VerifyPage() {
  const { receiptCode } = useParams();
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [state, setState] = useState<State>(receiptCode ? { kind: 'loading' } : { kind: 'idle' });

  useEffect(() => {
    if (!receiptCode) {
      setState({ kind: 'idle' });
      return;
    }
    let cancelled = false;
    setState({ kind: 'loading' });
    api
      .verifyReceipt(receiptCode)
      .then((receipt) => {
        if (!cancelled) setState({ kind: 'ready', receipt });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        const notFound = error instanceof ApiError && error.status === 404;
        setState({
          kind: 'error',
          notFound,
          message: notFound
            ? `We could not find receipt ${receiptCode}. Check the number printed at the top of your receipt.`
            : error instanceof Error && error.message
              ? error.message
              : 'Verification is temporarily unavailable. Please try again when you have a connection.',
        });
      });
    return () => {
      cancelled = true;
    };
  }, [receiptCode]);

  function submit(event: React.FormEvent) {
    event.preventDefault();
    const code = query.trim().toUpperCase();
    if (!code) return;
    navigate(`/verify/${encodeURIComponent(code)}`);
  }

  const receipt = state.kind === 'ready' ? state.receipt : null;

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
    </div>
  );
}
