import { useEffect, useState } from 'react';
import { Bike } from 'lucide-react';
import type { Rider } from '../lib/types';
import { createRider, updateRider } from '../db/dexie';
import { useAuth } from '../context/AuthContext';
import { Modal } from './Modal';

interface RiderFormModalProps {
  open: boolean;
  onClose: () => void;
  /** Omit to create; pass a rider to edit its details or switch it off. */
  rider?: Rider;
  onSaved?: (rider: Rider) => void;
}

/**
 * One place to register a bike boy, because the dispatch note is written at the counter while the
 * customer waits — the cashier cannot be asked to visit another page to add the rider holding the parcel.
 */
export function RiderFormModal({ open, onClose, rider, onSaved }: RiderFormModalProps) {
  const { user } = useAuth();
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [companyOrPlate, setCompanyOrPlate] = useState('');
  const [defaultFee, setDefaultFee] = useState('');
  const [notes, setNotes] = useState('');
  const [active, setActive] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setName(rider?.name ?? '');
    setPhone(rider?.phone ?? '');
    setCompanyOrPlate(rider?.company_or_plate ?? '');
    setDefaultFee(rider?.default_fee === undefined ? '' : String(rider.default_fee));
    setNotes(rider?.notes ?? '');
    setActive(rider?.active ?? true);
    setError(null);
    setBusy(false);
  }, [open, rider]);

  async function save() {
    if (!user) return;
    setBusy(true);
    setError(null);
    const fee = defaultFee.trim() === '' ? undefined : Number(defaultFee);
    if (fee !== undefined && !Number.isFinite(fee)) {
      setError('Default fee has to be a number, or leave it blank to ask each time');
      setBusy(false);
      return;
    }
    const fields = {
      name,
      phone,
      company_or_plate: companyOrPlate,
      default_fee: fee ?? ('' as const),
      notes,
      active,
    };
    try {
      const saved = rider
        ? await updateRider(rider.id, fields, user.id, user.display_name)
        : await createRider({ ...fields, actorId: user.id, actorName: user.display_name });
      onSaved?.(saved);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save rider');
      setBusy(false);
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={rider ? `Edit rider — ${rider.name}` : 'Add dispatch rider'}
      footer={
        <div className="flex items-center justify-between gap-2">
          <span className="min-w-0 truncate text-[11px] text-slate-500">
            Offline-safe — saved on this till and synced later.
          </span>
          <div className="flex shrink-0 items-center gap-2">
            <button className="btn-secondary !px-3" onClick={onClose}>
              Cancel
            </button>
            <button className="btn-primary" onClick={save} disabled={busy || !name.trim() || !phone.trim()}>
              <Bike className="h-4 w-4" />
              {busy ? 'Saving…' : rider ? 'Save rider' : 'Add rider'}
            </button>
          </div>
        </div>
      }
    >
      <div className="space-y-3">
        <div>
          <label className="label" htmlFor="rider-name">
            Name
          </label>
          <input
            id="rider-name"
            className="input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Praise"
            autoFocus
          />
        </div>
        <div>
          <label className="label" htmlFor="rider-phone">
            Phone (WhatsApp)
          </label>
          <input
            id="rider-phone"
            className="input"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            placeholder="+2348031234567"
            inputMode="tel"
          />
        </div>
        <div>
          <label className="label" htmlFor="rider-company">
            Company or plate
          </label>
          <input
            id="rider-company"
            className="input"
            value={companyOrPlate}
            onChange={(e) => setCompanyOrPlate(e.target.value)}
            placeholder="Gokada · PHC-412-QA"
          />
        </div>
        <div>
          <label className="label" htmlFor="rider-fee">
            Default dispatch fee
          </label>
          <input
            id="rider-fee"
            className="input"
            value={defaultFee}
            onChange={(e) => setDefaultFee(e.target.value)}
            placeholder="Leave blank to ask each time"
            inputMode="decimal"
          />
          <p className="mt-1 text-[11px] text-slate-500">
            What this bike boy usually charges. The POS till pre-fills it the moment you pick him.
          </p>
        </div>
        <div>
          <label className="label" htmlFor="rider-notes">
            Notes
          </label>
          <textarea
            id="rider-notes"
            className="input min-h-[64px] resize-y"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Only available mornings, drops at the junction…"
          />
        </div>
        <label className="flex cursor-pointer items-center justify-between gap-3 rounded-lg border border-navy-700 bg-navy-800/60 p-2.5">
          <span className="min-w-0">
            <span className="block text-xs font-medium text-slate-200">Active</span>
            <span className="block text-[11px] text-slate-500">
              Off keeps him off the POS picker but on every parcel he already carried.
            </span>
          </span>
          <input
            id="rider-active"
            type="checkbox"
            className="h-4 w-4 shrink-0 accent-emerald-500"
            checked={active}
            onChange={(e) => setActive(e.target.checked)}
          />
        </label>
        {error && <p className="text-xs text-red-300">{error}</p>}
      </div>
    </Modal>
  );
}
