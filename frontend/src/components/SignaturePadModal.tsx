import { useEffect, useRef, useState } from 'react';
import { Modal } from './Modal';
import { SIGNATURE_MAX_BYTES, signatureDataUrl } from '../lib/images';
import { nowIso } from '../lib/utils';

export interface SignatureResult {
  /** PNG data URL of the drawn mark, or empty when the customer typed a name instead of signing. */
  customer_signature: string;
  customer_signed_at: string;
  customer_signed_name?: string;
}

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

const PAD_HEIGHT = 180;
const STROKE_WIDTH = 2.4;

/**
 * Captures the acceptance mark at the till. Two ways out, because a shop counter is not a place where
 * every customer will put a finger on a screen: draw it, or type the name, which the receipt prints
 * as a signed-name line rather than as a blank the customer supposedly filled in.
 */
export function SignaturePadModal({ open, onClose, onSave, customerName, receiptNo, title }: SignaturePadModalProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const lastPoint = useRef<{ x: number; y: number } | null>(null);
  const [hasInk, setHasInk] = useState(false);
  const [typedName, setTypedName] = useState(customerName ?? '');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setHasInk(false);
    setTypedName(customerName ?? '');
    setError(null);
    const canvas = canvasRef.current;
    if (!canvas) return;
    // A backing store matched to device pixels, or a signature drawn on a phone looks like jagged
    // graphite and prints worse than the pen stroke it is meant to replace.
    const ratio = Math.max(1, window.devicePixelRatio || 1);
    canvas.width = Math.round(canvas.clientWidth * ratio);
    canvas.height = Math.round(PAD_HEIGHT * ratio);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.scale(ratio, ratio);
    // Black on transparent: the receipt is always white paper, so this reads in either theme and
    // needs no colour correction on the way to the printer.
    ctx.strokeStyle = '#000';
    ctx.lineWidth = STROKE_WIDTH;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
  }, [customerName, open]);

  const pointFrom = (event: PointerEvent | React.PointerEvent<HTMLCanvasElement>) => {
    const rect = canvasRef.current!.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };

  const onPointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.setPointerCapture(event.pointerId);
    drawing.current = true;
    lastPoint.current = pointFrom(event);
    setError(null);
  };

  const onPointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawing.current || !lastPoint.current) return;
    const ctx = canvasRef.current?.getContext('2d');
    if (!ctx) return;
    const next = pointFrom(event);
    const prev = lastPoint.current;
    // Straight segments between sparse pointer samples turn a fast signature into a polygon, so each
    // new sample extends a curve whose control point is the previous one.
    ctx.beginPath();
    ctx.moveTo(prev.x, prev.y);
    ctx.quadraticCurveTo(prev.x, prev.y, (prev.x + next.x) / 2, (prev.y + next.y) / 2);
    ctx.stroke();
    lastPoint.current = next;
    if (!hasInk) setHasInk(true);
  };

  const onPointerUp = () => {
    drawing.current = false;
    lastPoint.current = null;
  };

  const clear = () => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (canvas && ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
    setHasInk(false);
    setTypedName(customerName ?? '');
    setError(null);
  };

  const saveDrawing = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (!hasInk) {
      setError('Nothing to save yet — sign in the box, or type the name below.');
      return;
    }
    try {
      const dataUrl = signatureDataUrl(canvas, SIGNATURE_MAX_BYTES);
      onSave({ customer_signature: dataUrl, customer_signed_at: nowIso() });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save that signature');
    }
  };

  const saveTyped = () => {
    const name = typedName.trim();
    if (!name) {
      setError('Type the name the receipt should show, or sign in the box.');
      return;
    }
    onSave({ customer_signature: '', customer_signed_at: nowIso(), customer_signed_name: name });
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title ?? 'Customer signature'}
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button className="btn-secondary" onClick={clear}>
            Clear
          </button>
          <div className="flex gap-2">
            <button className="btn-secondary" onClick={onClose}>
              Skip
            </button>
            <button className="btn-primary" onClick={saveDrawing}>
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
            ref={canvasRef}
            style={{ height: PAD_HEIGHT, touchAction: 'none' }}
            className="block w-full cursor-crosshair"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
            aria-label="Signature area"
          />
        </div>
        {error && <p className="text-sm text-rose-400">{error}</p>}
        <div className="rounded-lg border border-navy-700 bg-navy-800/60 p-3">
          <label className="label" htmlFor="signed-name">
            Won&apos;t sign the screen? Type their name
          </label>
          <div className="flex gap-2">
            <input
              id="signed-name"
              className="input w-full"
              placeholder="e.g. Ada Obi"
              value={typedName}
              onChange={(event) => setTypedName(event.target.value)}
            />
            <button className="btn-secondary shrink-0" onClick={saveTyped}>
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
