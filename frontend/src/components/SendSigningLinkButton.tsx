import { useState } from 'react';
import { Check, Copy, Link2, MessageCircle, WifiOff } from 'lucide-react';
import { Modal } from './Modal';
import { api } from '../services/api';
import { useSyncState } from '../context/SyncContext';
import { useToast } from '../context/ToastContext';
import { buildSigningLinkMessage, whatsappLink } from '../lib/whatsapp';
import { formatDateTime } from '../lib/utils';
import type { Sale, SignatureLink, StoreSettings } from '../lib/types';

interface SendSigningLinkButtonProps {
  sale: Sale;
  settings: Pick<StoreSettings, 'store_name' | 'phone' | 'currency_code' | 'dial_code'>;
  /** The buyer's number comes from their profile — a walk-in sale carries none, so WhatsApp stays hidden. */
  customerPhone?: string;
  className?: string;
}

/**
 * Hands a receipt to a customer who is not standing at the counter. The link is minted server-side and
 * opens a page this store cannot see into, so the only thing this component keeps is the URL itself.
 */
export function SendSigningLinkButton({
  sale,
  settings,
  customerPhone,
  className = 'btn-secondary !px-3 !py-1.5 text-xs',
}: SendSigningLinkButtonProps) {
  const { toast } = useToast();
  const { online } = useSyncState();
  const [link, setLink] = useState<SignatureLink | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  const mint = async () => {
    setBusy(true);
    try {
      setLink(await api.createSignatureLink(sale.id));
      setCopied(false);
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not create a signing link');
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link.url);
      setCopied(true);
      toast('success', 'Signing link copied');
    } catch {
      toast('error', 'Your browser blocked the copy — select the link and copy it manually');
    }
  };

  const message = link
    ? buildSigningLinkMessage({
        storeName: settings.store_name || 'our store',
        customerName: sale.customer_name,
        receiptNo: sale.receipt_no,
        url: link.url,
      })
    : '';

  return (
    <>
      <button
        className={className}
        onClick={() => void mint()}
        disabled={!online || busy}
        title={online ? 'Send the customer a one-time link to sign this receipt remotely' : 'Needs internet to send a link'}
      >
        {!online ? <WifiOff className="h-3.5 w-3.5" /> : <Link2 className="h-3.5 w-3.5" />}
        Send Signing Link
      </button>
      <Modal
        open={Boolean(link)}
        onClose={() => setLink(null)}
        title={`Signing link for ${sale.receipt_no}`}
        footer={
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button className="btn-secondary" onClick={() => setLink(null)}>
              Done
            </button>
            {customerPhone && (
              <a
                className="btn-primary"
                href={whatsappLink(customerPhone, message, settings)}
                target="_blank"
                rel="noreferrer"
              >
                <MessageCircle className="h-4 w-4" /> Send via WhatsApp
              </a>
            )}
          </div>
        }
      >
        {link && (
          <div className="space-y-4">
            <p className="text-sm text-slate-400">
              Send this to the customer. It opens their receipt for signing on any phone or laptop, works once, and
              closes {formatDateTime(link.expires_at)}.
            </p>
            <div className="flex gap-2">
              <input
                className="input w-full font-mono text-xs"
                readOnly
                value={link.url}
                onFocus={(event) => event.currentTarget.select()}
              />
              <button className="btn-secondary shrink-0" onClick={() => void copy()}>
                {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                {copied ? 'Copied' : 'Copy Link'}
              </button>
            </div>
            <p className="text-xs text-slate-500">
              Nothing else needs doing here. When they sign, the mark arrives on this sale with the next sync and prints
              on the receipt.
            </p>
          </div>
        )}
      </Modal>
    </>
  );
}
