import { useMemo, useState } from 'react';
import { Check, Copy, Mail, MessageCircle } from 'lucide-react';
import { Modal } from './Modal';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import {
  buildCustomerDispatchEmail,
  buildCustomerDispatchMessage,
  mailtoLink,
  whatsappLink,
} from '../lib/whatsapp';
import type { Sale } from '../lib/types';

interface NotifyCustomerModalProps {
  sale: Sale;
  open: boolean;
  onClose: () => void;
  /** Read off the buyer's profile — a walk-in parcel has neither, and the field is left to staff. */
  customerPhone?: string;
  customerEmail?: string;
}

/**
 * One tap sends the buyer their rider, their address and their receipt link. The note is shown before
 * anything opens because a cashier pressing this in front of a queue must be able to see that it names
 * the rider correctly and asks for the right cash — and because copy is the only path that works when
 * the store has no number or address for the customer at all.
 */
export function NotifyCustomerModal({ sale, open, onClose, customerPhone, customerEmail }: NotifyCustomerModalProps) {
  const { settings } = useAuth();
  const { toast } = useToast();
  const [phone, setPhone] = useState(customerPhone ?? '');
  const [email, setEmail] = useState(customerEmail ?? '');
  const [copied, setCopied] = useState(false);

  const args = useMemo(
    () => ({ settings, sale, origin: window.location.origin }),
    [settings, sale],
  );
  const message = useMemo(() => buildCustomerDispatchMessage(args), [args]);
  const mail = useMemo(() => buildCustomerDispatchEmail(args), [args]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(message);
      setCopied(true);
      toast('success', 'Delivery note copied — paste it into any app');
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
          <button className="btn-secondary" onClick={() => void copy()}>
            {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
            {copied ? 'Copied' : 'Copy Message'}
          </button>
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
          {phone.trim() ? (
            <a
              className="btn-primary shrink-0 !py-2 text-xs"
              href={whatsappLink(phone, message, settings)}
              target="_blank"
              rel="noreferrer"
            >
              <MessageCircle className="h-3.5 w-3.5" /> WhatsApp Customer
            </a>
          ) : (
            <span className="shrink-0 text-[11px] text-slate-500">
              No number on file — type one above, or copy the note.
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-end gap-2">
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
          {email.trim() ? (
            <a
              className="btn-secondary shrink-0 !py-2 text-xs"
              href={mailtoLink(email, mail.subject, mail.body)}
            >
              <Mail className="h-3.5 w-3.5" /> Email Customer
            </a>
          ) : (
            <span className="shrink-0 text-[11px] text-slate-500">
              No email on file — use Copy Message instead.
            </span>
          )}
        </div>
        <p className="text-[11px] text-slate-500">
          The note carries the rider, the address and the receipt link only — never your cost prices or margins.
        </p>
      </div>
    </Modal>
  );
}
