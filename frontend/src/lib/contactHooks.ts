import type { PhoneContext } from './types';
import { mailtoLink, toWhatsAppNumber, whatsappLink } from './whatsapp';

/**
 * A shop's follow-up is typed at the counter and read on a phone in traffic, so the channel has to be
 * whichever one that customer actually answers: WhatsApp where it is the norm, a plain text or a call
 * where it is not, and a clipboard for the buyer reached only through an Instagram DM. Each builder
 * returns an empty href rather than a half-formed URI when there is no address on file — a dead
 * `sms:` link opened on a phone dials nothing and the shop never learns the message did not go.
 */
export type ContactChannelId = 'whatsapp' | 'call' | 'sms' | 'email' | 'copy_message' | 'copy_link';

export interface ContactHook {
  id: ContactChannelId;
  label: string;
  /** Ready to open as-is. Empty on the two clipboard channels, and whenever the address is missing. */
  href: string;
  /** Set on the clipboard channels, which have no href for a browser to follow. */
  copyText?: string;
  /** Shown in place of a link that cannot work, so the button explains rather than vanishes. */
  unavailable?: string;
}

export interface ContactHookArgs {
  phone?: string;
  email?: string;
  /** The note as the shop wrote it, WhatsApp asterisks included. */
  message: string;
  /** Falls back to `message` with the bold markers stripped — a text bubble prints `*` literally. */
  smsMessage?: string;
  subject?: string;
  /** Falls back to the plain body of `message` when the caller has no email-specific draft. */
  emailBody?: string;
  /** The customer's own receipt page, which is what a DM or a Telegram message needs to carry. */
  verifyLink?: string;
}

/**
 * `tel:` wants the subscriber number in international form without the trailing formatting a human
 * typed, so it shares the one normalizer the WhatsApp link uses rather than guessing twice.
 */
export function telLink(phone: string, ctx?: PhoneContext): string {
  const digits = toWhatsAppNumber(phone, ctx);
  return digits ? `tel:+${digits}` : '';
}

export function smsLink(phone: string, body: string, ctx?: PhoneContext): string {
  const digits = toWhatsAppNumber(phone, ctx);
  if (!digits) return '';
  return `sms:${digits}?body=${encodeURIComponent(body)}`;
}

const plainText = (message: string) => message.replace(/\*/g, '');

export function buildContactHooks(args: ContactHookArgs, ctx?: PhoneContext): ContactHook[] {
  const phone = (args.phone ?? '').trim();
  const email = (args.email ?? '').trim();
  const smsBody = (args.smsMessage ?? plainText(args.message)).trim();
  const link = (args.verifyLink ?? '').trim();

  return [
    {
      id: 'whatsapp',
      label: 'WhatsApp',
      href: phone ? whatsappLink(phone, args.message, ctx) : '',
      unavailable: phone ? undefined : 'No number on file',
    },
    {
      id: 'call',
      label: 'Call',
      href: telLink(phone, ctx),
      unavailable: phone ? undefined : 'No number on file',
    },
    {
      id: 'sms',
      label: 'Send SMS',
      href: phone ? smsLink(phone, smsBody, ctx) : '',
      unavailable: phone ? undefined : 'No number on file',
    },
    {
      id: 'email',
      label: 'Email',
      href: email
        ? mailtoLink(email, args.subject ?? '', args.emailBody ?? plainText(args.message))
        : '',
      unavailable: email ? undefined : 'No email on file',
    },
    {
      id: 'copy_message',
      label: 'Copy Message',
      href: '',
      copyText: args.message,
    },
    {
      id: 'copy_link',
      label: 'Copy Receipt Link',
      href: '',
      copyText: link,
      unavailable: link ? undefined : 'No receipt to link',
    },
  ];
}
