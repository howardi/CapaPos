import { describe, expect, it } from 'vitest';
import { buildContactHooks, smsLink, telLink } from '../src/lib/contactHooks';
import { signingTokenOf, verifyUrl } from '../src/lib/portal';
import type { StoreSettings } from '../src/lib/types';

const SETTINGS = { currency_code: 'NGN', phone: '+2348030000000' } as StoreSettings;

const hooks = (overrides: Partial<Parameters<typeof buildContactHooks>[0]> = {}) =>
  buildContactHooks(
    {
      phone: '+2348031112222',
      email: 'buyer@example.com',
      message: 'Hello *Ada*, your parcel is on the way.',
      subject: 'Your delivery',
      emailBody: 'Hello Ada, your parcel is on the way.',
      verifyLink: 'https://uchpos.vercel.app/#/verify/MAIN-0042',
      ...overrides,
    },
    SETTINGS,
  );

const byId = (id: string) => hooks().find((hook) => hook.id === id);

describe('contact hook link builders', () => {
  it('builds a wa.me link with the message encoded whole', () => {
    expect(byId('whatsapp')?.href).toBe(
      'https://wa.me/2348031112222?text=Hello%20*Ada*%2C%20your%20parcel%20is%20on%20the%20way.',
    );
  });

  it('builds a one-tap dialer in international form', () => {
    expect(telLink('+234 803 111 2222', SETTINGS)).toBe('tel:+2348031112222');
    expect(byId('call')?.href).toBe('tel:+2348031112222');
  });

  it('adds the store dial code to a bare national number instead of dialing a stranger', () => {
    expect(telLink('08031112222', SETTINGS)).toBe('tel:+2348031112222');
    expect(telLink('08031112222', { currency_code: 'USD' })).toBe('tel:+18031112222');
  });

  it('builds an sms URI with the short body encoded', () => {
    expect(smsLink('+2348031112222', 'Pay the rider ₦500', SETTINGS)).toBe(
      'sms:2348031112222?body=Pay%20the%20rider%20%E2%82%A6500',
    );
  });

  it('sends the sms the plain text, since a bubble prints asterisks literally', () => {
    expect(decodeURIComponent(byId('sms')!.href.split('?body=')[1])).toBe(
      'Hello Ada, your parcel is on the way.',
    );
  });

  it('builds a mailto with both subject and body encoded', () => {
    expect(byId('email')?.href).toBe(
      'mailto:buyer%40example.com?subject=Your%20delivery&body=Hello%20Ada%2C%20your%20parcel%20is%20on%20the%20way.',
    );
  });

  it('leaves the two copy channels as clipboard text, never an href', () => {
    expect(byId('copy_message')).toMatchObject({ href: '', copyText: 'Hello *Ada*, your parcel is on the way.' });
    expect(byId('copy_link')).toMatchObject({
      href: '',
      copyText: 'https://uchpos.vercel.app/#/verify/MAIN-0042',
    });
  });

  it('explains a channel it cannot open instead of offering a dead link', () => {
    const noPhone = buildContactHooks({ message: 'Hi', phone: '' }, SETTINGS);
    for (const id of ['whatsapp', 'call', 'sms']) {
      const hook = noPhone.find((item) => item.id === id);
      expect(hook?.href).toBe('');
      expect(hook?.unavailable).toBe('No number on file');
    }
    const noEmail = buildContactHooks({ message: 'Hi', email: '  ' }, SETTINGS);
    expect(noEmail.find((hook) => hook.id === 'email')?.unavailable).toBe('No email on file');
    // Copy stays available with nothing on file: it is the only path that always works.
    expect(noPhone.find((hook) => hook.id === 'copy_message')?.copyText).toBe('Hi');
    expect(noPhone.find((hook) => hook.id === 'copy_link')?.unavailable).toBe('No receipt to link');
  });

  it('refuses to build a URI out of a number that has no digits at all', () => {
    expect(telLink('not a number')).toBe('');
    expect(smsLink('', 'body')).toBe('');
  });
});

describe('receipt link and signing token', () => {
  it('carries the store-minted token onto the verification page', () => {
    expect(verifyUrl('RCP-MAIN-20261226-AOTF', 'https://uchpos.vercel.app', 't0k3n-abc')).toBe(
      'https://uchpos.vercel.app/#/verify/RCP-MAIN-20261226-AOTF?sign=t0k3n-abc',
    );
  });

  it('omits the query entirely when there is no token', () => {
    expect(verifyUrl('MAIN/42', 'https://uchpos.vercel.app')).toBe(
      'https://uchpos.vercel.app/#/verify/MAIN%2F42',
    );
    expect(verifyUrl('MAIN-0042', 'https://uchpos.vercel.app', '   ')).not.toContain('?sign=');
  });

  it('reads the token back out of the link the server returns', () => {
    expect(signingTokenOf('https://uchpos.vercel.app/#/sign/9f2c1a')).toBe('9f2c1a');
    expect(signingTokenOf('https://uchpos.vercel.app/#/sign/9f2c1a?x=1')).toBe('9f2c1a');
    expect(signingTokenOf('https://uchpos.vercel.app/#/verify/MAIN-0042')).toBe('');
    expect(signingTokenOf('')).toBe('');
  });
});
