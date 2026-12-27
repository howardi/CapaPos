import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { BadgeCheck, Clock, MessageCircle, Search, ShieldQuestion, Store } from 'lucide-react';
import { ApiError, api } from '../services/api';
import { BrandLogo } from '../components/BrandLogo';
import { whatsappLink } from '../lib/whatsapp';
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

function specLine(item: VerifiedReceiptItem): string {
  const unit = item.unit;
  if (!unit) return item.qty > 1 ? `Quantity: ${item.qty}` : 'Accessory / item';
  return [unit.brand, unit.model, unit.storage, unit.color, unit.condition].filter(Boolean).join(' · ');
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
                <span>{state.message}</span>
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
                    <div className="text-sm font-semibold text-emerald-300">
                      Verified purchase from {receipt.store.name || 'our store'}
                    </div>
                    <div className="mt-0.5 text-xs text-emerald-400">
                      Receipt {receipt.receipt_no} · {formatDate(receipt.purchased_at)}
                      {receipt.total !== null && receipt.total !== undefined
                        ? ` · Paid ${formatMoney(receipt.total, receipt.currency_symbol || '₦')}`
                        : ''}
                    </div>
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
                    return (
                      <div key={`${item.name}-${index}`} className="rounded-lg border border-navy-700 bg-navy-800/50 p-4">
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="text-sm font-semibold text-slate-100">{item.name}</div>
                            <div className="mt-0.5 text-xs text-slate-500">{specLine(item)}</div>
                          </div>
                          <span className={`badge ${badge.className}`}>{badge.label}</span>
                        </div>
                        {item.identifier && (
                          <div className="mt-2 font-mono text-[11px] tracking-wider text-slate-400">
                            {item.qty > 1 ? `${item.qty} units · ` : ''}
                            IMEI / Serial: {item.identifier}
                          </div>
                        )}
                      </div>
                    );
                  })}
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
