import { Modal } from './Modal';
import { useSignaturePad } from './useSignaturePad';
import type { SignatureResult } from './useSignaturePad';

export type { SignatureResult };

interface SignaturePadModalProps {
  open: boolean;
  onClose: () => void;
  onSave: (result: SignatureResult) => void;
  /** Prefills the typed-name fallback so a cashier rarely has to write it. */
  customerName?: string;
  receiptNo?: string;
  /** The same pad captures proof of delivery, where "Customer signature" would be the wrong word. */
  title?: string;
}

/**
 * Captures the acceptance mark at the till. Two ways out, because a shop counter is not a place where
 * every customer will put a finger on a screen: draw it, or type the name, which the receipt prints
 * as a signed-name line rather than as a blank the customer supposedly filled in.
 *
 * The drawing itself lives in useSignaturePad, which the customer's own remote signing page shares, so
 * a mark made on the shop tablet and one made on a phone are the same mark on the same paper.
 */
export function SignaturePadModal({ open, onClose, onSave, customerName, receiptNo, title }: SignaturePadModalProps) {
  const pad = useSignaturePad({ customerName, active: open });

  const submit = (result: SignatureResult | null) => {
    if (result) onSave(result);
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title ?? 'Customer signature'}
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button className="btn-secondary" onClick={pad.clear}>
            Clear
          </button>
          <div className="flex gap-2">
            <button className="btn-secondary" onClick={onClose}>
              Skip
            </button>
            <button className="btn-primary" onClick={() => submit(pad.drawSignature())}>
              Save Signature
            </button>
          </div>
        </div>
      }
    >
      <div className="space-y-4">
        <p className="text-sm text-slate-400">
          Ask the customer to sign below{receiptNo ? ` for receipt ${receiptNo}` : ''}. This is optional — the sale
          is already recorded either way.
        </p>
        <div className="overflow-hidden rounded-lg border border-navy-600 bg-white">
          <canvas
            ref={pad.canvasRef}
            style={{ height: pad.padHeight, touchAction: 'none' }}
            className="block w-full cursor-crosshair"
            {...pad.canvasProps}
            aria-label="Signature area"
          />
        </div>
        {pad.error && <p className="text-sm text-rose-400">{pad.error}</p>}
        <div className="rounded-lg border border-navy-700 bg-navy-800/60 p-3">
          <label className="label" htmlFor="signed-name">
            Won&apos;t sign the screen? Type their name
          </label>
          <div className="flex gap-2">
            <input
              id="signed-name"
              className="input w-full"
              placeholder="e.g. Ada Obi"
              value={pad.typedName}
              onChange={(event) => pad.setTypedName(event.target.value)}
            />
            <button className="btn-secondary shrink-0" onClick={() => submit(pad.useTypedName())}>
              Use Typed Name
            </button>
          </div>
          <p className="mt-2 text-xs text-slate-500">
            The receipt then prints the name under the signature line, stamped as typed rather than drawn.
          </p>
        </div>
      </div>
    </Modal>
  );
}
