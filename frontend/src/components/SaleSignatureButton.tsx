import { useState } from 'react';
import { PenLine } from 'lucide-react';
import { SignaturePadModal } from './SignaturePadModal';
import type { SignatureResult } from './SignaturePadModal';
import { updateSaleSignature } from '../db/dexie';
import { useToast } from '../context/ToastContext';
import type { Sale } from '../lib/types';

/** True once an acceptance mark — drawn or typed — is attached to the sale. */
export function isSigned(sale: Sale): boolean {
  return Boolean(sale.customer_signature || (sale.customer_signed_name ?? '').trim());
}

interface SaleSignatureButtonProps {
  sale: Sale;
  onSaved?: (sale: Sale) => void;
  className?: string;
  /** The same pad serves two jobs — the till calls it a signature, the doorstep a proof of delivery. */
  idleLabel?: string;
  signedLabel?: string;
  title?: string;
  /** Heading shown on the pad itself, which differs from the button tooltip at the doorstep. */
  modalTitle?: string;
}

/**
 * The one button that opens the pad, so the till and the sales history cannot drift apart on what a
 * saved signature means. The sale arrives already written — this only reports the newer copy back.
 */
export function SaleSignatureButton({
  sale,
  onSaved,
  className = 'btn-secondary !px-3 !py-1.5 text-xs',
  idleLabel = 'Capture Customer Signature',
  signedLabel = 'Re-sign',
  title,
  modalTitle,
}: SaleSignatureButtonProps) {
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const signed = isSigned(sale);

  const save = async (result: SignatureResult) => {
    setBusy(true);
    try {
      onSaved?.(await updateSaleSignature(sale.id, result));
      setOpen(false);
      toast('success', signed ? 'Signature replaced' : 'Signature captured');
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not save that signature');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button
        className={`${className}${signed ? ' !text-emerald-300' : ''}`}
        onClick={() => setOpen(true)}
        disabled={busy}
        title={title ?? (signed ? 'Replace the customer signature' : 'Ask the customer to sign')}
      >
        <PenLine className="h-3.5 w-3.5" />
        {signed ? signedLabel : idleLabel}
      </button>
      <SignaturePadModal
        open={open}
        onClose={() => setOpen(false)}
        onSave={save}
        customerName={sale.customer_name}
        receiptNo={sale.receipt_no}
        title={modalTitle}
      />
    </>
  );
}
