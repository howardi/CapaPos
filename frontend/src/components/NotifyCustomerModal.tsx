import { useEffect, useMemo, useState } from 'react';
import { Check, Copy, Link2, Mail, MessageCircle, Phone, Send } from 'lucide-react';
import { Modal } from './Modal';
import { api } from '../services/api';
import { useAuth } from '../context/AuthContext';
import { useSyncState } from '../context/SyncContext';
import { useToast } from '../context/ToastContext';
import { buildContactHooks } from '../lib/contactHooks';
import type { ContactChannelId } from '../lib/contactHooks';
import { signingTokenOf, verifyUrl } from '../lib/portal';
import { buildCustomerDispatchEmail, buildCustomerDispatchMessage } from '../lib/whatsapp';
import type { Sale } from '../lib/types';

interface NotifyCustomerModalProps {
  sale: Sale;
  open: boolean;
  onClose: () => void;
  /** Read off the buyer's profile — a walk-in parcel has neither, and the field is left to staff. */
  customerPhone?: string;
  customerEmail?: string;
}

const CHANNEL_ICON: Record<ContactChannelId, typeof MessageCircle> = {
  whatsapp: MessageCircle,
  call: Phone,
  sms: Send,
  email: Mail,
  copy_message: Copy,
  copy_link: Link2,
};

/** WhatsApp is the only hook that leaves the app for a browser tab; the others dial from this page. */
const OPENS_TAB: Partial<Record<ContactChannelId, boolean>> = { whatsapp: true };

/**
 * One tap sends the buyer their rider, their address and their receipt link. The note is shown before
 * anything opens because a cashier pressing this in front of a queue must be able to see that it names
 * the rider correctly and asks for the right cash — and because copy is the only path that works when
 * the store has no number or email for the customer at all, or reaches them through a DM instead.
 */
export function NotifyCustomerModal({ sale, open, onClose, customerPhone, customerEmail }: NotifyCustomerModalProps) {
  const { settings } = useAuth();
  const { toast } = useToast();
  const { online } = useSyncState();
  const [phone, setPhone] = useState(customerPhone ?? '');
  const [email, setEmail] = useState(customerEmail ?? '');
  const [copied, setCopied] = useState<ContactChannelId | null>(null);
  const [signToken, setSignToken] = useState('');

  const alreadyMarked = Boolean(sale.customer_signature || sale.customer_signed_name);

  // The receipt link sent here is the buyer's own verify page, and a token hung off it lets them sign
  // there without a second message. Minting takes the server, so offline the note goes out with the
  // plain link — and the buyer can still sign on that page either way.
  useEffect(() => {
    if (!open || !online || alreadyMarked) return;
    let cancelled = false;
    api
      .createSignatureLink(sale.id)
      .then((link) => {
        if (!cancelled) setSignToken(signingTokenOf(link.url));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [open, online, alreadyMarked, sale.id]);

  const args = useMemo(
    () => ({ settings, sale, origin: window.location.origin, signingToken: signToken }),
    [settings, sale, signToken],
  );
  const message = useMemo(() => buildCustomerDispatchMessage(args), [args]);
  const mail = useMemo(() => buildCustomerDispatchEmail(args), [args]);
  const receiptLink = verifyUrl(sale.receipt_no, window.location.origin, signToken);
  const hooks = useMemo(
    () =>
      buildContactHooks(
        { phone, email, message, subject: mail.subject, emailBody: mail.body, verifyLink: receiptLink },
        settings,
      ),
    [phone, email, message, mail, receiptLink, settings],
  );

  const copyInto = async (channel: ContactChannelId, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(channel);
      toast(
        'success',
        channel === 'copy_link' ? 'Receipt link copied' : 'Delivery note copied — paste it into any app',
      );
    } catch {
      toast('error', 'Your browser blocked the copy — select the text above and copy it manually');
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Notify customer — ${sale.receipt_no}`}
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11px] text-slate-500">
            {alreadyMarked
              ? 'This receipt is already signed.'
              : signToken
                ? 'The receipt link below also lets the buyer sign on their own phone.'
                : 'The buyer can still sign on the receipt page you send.'}
          </span>
          <button className="btn-primary" onClick={onClose}>
            Done
          </button>
        </div>
      }
    >
      <div className="space-y-4">
        <textarea
          className="input h-56 w-full resize-none font-mono text-xs leading-relaxed"
          readOnly
          value={message}
          onFocus={(event) => event.currentTarget.select()}
          aria-label="Delivery note to the customer"
        />
        <div className="flex flex-wrap items-end gap-2">
          <label className="min-w-0 flex-1 text-[11px] text-slate-400">
            Customer WhatsApp number
            <input
              className="input mt-1 w-full text-sm"
              value={phone}
              onChange={(event) => setPhone(event.target.value)}
              placeholder="+234…"
              aria-label="Customer WhatsApp number"
            />
          </label>
          <label className="min-w-0 flex-1 text-[11px] text-slate-400">
            Customer email
            <input
              className="input mt-1 w-full text-sm"
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="buyer@example.com"
              aria-label="Customer email"
            />
          </label>
        </div>
        <div className="flex flex-wrap gap-2">
          {hooks.map((hook) => {
            const Icon = CHANNEL_ICON[hook.id];
            if (hook.copyText !== undefined) {
              return (
                <button
                  key={hook.id}
                  type="button"
                  className="btn-secondary !py-2 text-xs"
                  disabled={!hook.copyText}
                  title={hook.copyText ? undefined : hook.unavailable}
                  onClick={() => void copyInto(hook.id, hook.copyText ?? '')}
                >
                  {copied === hook.id ? <Check className="h-3.5 w-3.5" /> : <Icon className="h-3.5 w-3.5" />}
                  {copied === hook.id ? 'Copied' : hook.label}
                </button>
              );
            }
            if (!hook.href) {
              return (
                <button
                  key={hook.id}
                  type="button"
                  className="btn-secondary !py-2 text-xs"
                  disabled
                  title={hook.unavailable}
                >
                  <Icon className="h-3.5 w-3.5" /> {hook.label}
                </button>
              );
            }
            const tab = OPENS_TAB[hook.id];
            return (
              <a
                key={hook.id}
                className="btn-secondary !py-2 text-xs"
                href={hook.href}
                target={tab ? '_blank' : undefined}
                rel={tab ? 'noreferrer' : undefined}
              >
                <Icon className="h-3.5 w-3.5" /> {hook.label}
              </a>
            );
          })}
        </div>
        <p className="text-[11px] text-slate-500">
          The note carries the rider, the address and the receipt link only — never your cost prices or margins. A
          channel with no number or email behind it stays greyed out, so nothing can send to nowhere.
        </p>
      </div>
    </Modal>
  );
}
