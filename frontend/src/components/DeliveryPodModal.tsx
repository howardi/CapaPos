import { useState } from 'react';
import { CheckCircle2, ImagePlus, PenLine, Trash2, X } from 'lucide-react';
import { Modal } from './Modal';
import { useSignaturePad } from './useSignaturePad';
import { PRODUCT_IMAGE_BUDGET, compressImageToDataUrl } from '../lib/images';
import { podDraftError, podPatch, POD_NOTE_MAX_CHARS, POD_RECIPIENT_MAX_CHARS } from '../lib/deliveryPod';
import { updateSaleDelivery } from '../db/dexie';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import type { Sale } from '../lib/types';

interface DeliveryPodModalProps {
  sale: Sale;
  open: boolean;
  onClose: () => void;
  onSaved?: (sale: Sale) => void;
}

/**
 * The doorstep half of dispatch: the rider hands the box over, the receiver signs, and the parcel
 * becomes `delivered` with something behind it. It writes the proof through `sale_delivery` rather
 * than the sale itself, so a counter that still holds an older copy of the receipt cannot roll the
 * signature back on its next sync.
 *
 * The ink is required. A delivery marked without a mark is exactly the claim this screen exists to
 * settle, so that path stays where it belongs — the manager's plain "Mark Delivered" button.
 */
export function DeliveryPodModal({ sale, open, onClose, onSaved }: DeliveryPodModalProps) {
  const { user } = useAuth();
  const { toast } = useToast();
  const [recipient, setRecipient] = useState(sale.customer_name ?? '');
  const [note, setNote] = useState(sale.pod_note ?? '');
  const [photo, setPhoto] = useState(sale.pod_photo ?? '');
  const [photoBusy, setPhotoBusy] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const pad = useSignaturePad({ active: open });

  const pickPhoto = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setPhotoBusy(true);
    setError('');
    try {
      setPhoto(await compressImageToDataUrl(file, PRODUCT_IMAGE_BUDGET));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not attach that photo');
    } finally {
      setPhotoBusy(false);
    }
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const name = recipient.trim();
    if (!name) {
      setError('Type the name of whoever collected the parcel.');
      return;
    }
    const mark = pad.drawSignature();
    if (!mark) {
      setError(pad.error ?? 'Ask the receiver to sign in the box.');
      return;
    }
    const draft = {
      recipient: name,
      signature: mark.customer_signature,
      note: note.trim(),
      photo,
      by: user?.id ?? '',
      byName: user?.display_name || user?.username || '',
    };
    const invalid = podDraftError(draft);
    if (invalid) {
      setError(invalid);
      return;
    }
    setBusy(true);
    setError('');
    try {
      const saved = await updateSaleDelivery(sale.id, {
        delivery_status: 'delivered',
        ...podPatch(draft),
      });
      onSaved?.(saved);
      onClose();
      toast('success', `${sale.receipt_no} delivered — proof saved`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save that delivery confirmation');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title={`Confirm delivery — ${sale.receipt_no}`}>
      <form onSubmit={submit} className="space-y-4">
        <p className="text-sm text-slate-400">
          {sale.delivery_address
            ? `Delivered to ${sale.delivery_address}.`
            : 'Ask whoever collects the parcel to sign below.'}
        </p>

        <div>
          <label className="label" htmlFor="pod-recipient">
            Recipient name
          </label>
          <input
            id="pod-recipient"
            className="input"
            value={recipient}
            onChange={(event) => setRecipient(event.target.value)}
            placeholder="e.g. Ada Obi"
            maxLength={POD_RECIPIENT_MAX_CHARS}
            required
            autoFocus
          />
          <p className="mt-1 text-[11px] text-slate-500">
            Whoever actually took the box, not necessarily the customer on the receipt.
          </p>
        </div>

        <div>
          <span className="label flex items-center gap-1.5">
            <PenLine className="h-3.5 w-3.5" /> Receiver signature
          </span>
          <div className="overflow-hidden rounded-lg border border-navy-600 bg-white">
            <canvas
              ref={pad.canvasRef}
              style={{ height: pad.padHeight, touchAction: 'none' }}
              className="block w-full cursor-crosshair"
              {...pad.canvasProps}
              aria-label="Receiver signature area"
            />
          </div>
          <div className="mt-2 flex items-center justify-between gap-2">
            <p className="text-[11px] text-slate-500">Works with a finger, a stylus or a mouse.</p>
            <button type="button" className="btn-secondary !py-1 text-xs" onClick={pad.clear}>
              <Trash2 className="h-3.5 w-3.5" /> Clear
            </button>
          </div>
        </div>

        <div>
          <label className="label" htmlFor="pod-note">
            Delivery note (optional)
          </label>
          <textarea
            id="pod-note"
            className="input min-h-[64px]"
            value={note}
            onChange={(event) => setNote(event.target.value)}
            placeholder="Left with the security desk at Block C."
            maxLength={POD_NOTE_MAX_CHARS}
          />
        </div>

        <div>
          <span className="label">Drop-off photo (optional)</span>
          {photo ? (
            <div className="flex items-center gap-3 rounded-lg border border-navy-700 bg-navy-800/60 p-2">
              <img src={photo} alt="Drop-off" className="h-16 w-16 rounded-md object-cover" />
              <p className="min-w-0 flex-1 truncate text-[11px] text-slate-500">
                {Math.round(photo.length / 1024)}KB attached
              </p>
              <button type="button" className="btn-secondary !py-1 text-xs" onClick={() => setPhoto('')}>
                <X className="h-3.5 w-3.5" /> Remove
              </button>
            </div>
          ) : (
            <label className="btn-secondary cursor-pointer !py-2 text-xs">
              <ImagePlus className="h-4 w-4" />
              {photoBusy ? 'Compressing…' : 'Attach photo'}
              <input
                type="file"
                accept="image/*"
                capture="environment"
                className="hidden"
                onChange={pickPhoto}
                disabled={photoBusy}
              />
            </label>
          )}
        </div>

        {error && (
          <p className="rounded-lg border border-red-500/30 bg-red-950/50 px-3 py-2 text-xs text-red-300">{error}</p>
        )}

        <div className="flex items-center justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn-primary" disabled={busy || photoBusy}>
            <CheckCircle2 className="h-4 w-4" />
            {busy ? 'Saving…' : 'Submit Delivery Confirmation'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
