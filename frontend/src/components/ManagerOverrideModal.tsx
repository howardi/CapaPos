import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db/dexie';
import { approvableManagers, requestManagerApproval } from '../lib/managerOverride';
import { ApiError } from '../services/api';
import type { ManagerApproval } from '../lib/types';
import { Modal } from './Modal';
import { PasswordField } from './PasswordField';

/**
 * The manager PIN gate for a cashier's override: a void, an over-limit discount, a below-cost
 * price, an out-of-tolerance drawer. It is a modal over the live screen rather than a route, so
 * the cashier stays signed in and the cart survives, and it asks the server first so a PIN that
 * has since been changed online cannot be cleared against a stale device.
 */
export function ManagerOverrideModal({
  open,
  reason,
  title = 'Manager approval required',
  confirmLabel = 'Approve',
  noteLabel,
  onNoteChange,
  onCancel,
  onApproved,
}: {
  open: boolean;
  reason: string;
  title?: string;
  confirmLabel?: string;
  /** When set, the manager also types this note and it travels into the audit entry. */
  noteLabel?: string;
  onNoteChange?: (note: string) => void;
  onCancel: () => void;
  onApproved: (approval: ManagerApproval) => void;
}) {
  const cachedUsers = useLiveQuery(() => db.users_offline.toArray(), [], []);
  const managers = approvableManagers(cachedUsers ?? []);
  const [managerId, setManagerId] = useState('');
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (open) {
      setPin('');
      setError('');
      setBusy(false);
    }
  }, [open]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!managerId) {
      setError('Select a manager or admin');
      return;
    }
    setBusy(true);
    setError('');
    try {
      onApproved(await requestManagerApproval({ managerId, pin, reason, cachedUsers: cachedUsers ?? [] }));
    } catch (err) {
      setError(err instanceof ApiError && err.status === 429 ? err.message : 'Incorrect PIN — try again');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open={open}
      onClose={onCancel}
      title={title}
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onCancel}>
            Cancel
          </button>
          <button
            type="submit"
            form="manager-override-form"
            className="btn-primary"
            disabled={busy || !managerId || pin.length < 4}
          >
            {busy ? 'Checking…' : confirmLabel}
          </button>
        </div>
      }
    >
      <form id="manager-override-form" onSubmit={submit}>
        <p className="text-sm text-slate-300">
          This action needs manager approval: <span className="font-semibold text-amber-300">{reason}</span>. The
          override is recorded in the audit trail with the approving manager&apos;s name.
        </p>
        {noteLabel && (
          <div className="mt-4">
            <label className="label">{noteLabel}</label>
            <input
              className="input"
              maxLength={200}
              placeholder="Why this is being approved"
              onChange={(event) => onNoteChange?.(event.target.value)}
            />
          </div>
        )}
        <div className="mt-4 space-y-3">
          <div>
            <label className="label">Manager / Admin</label>
            <select className="input" value={managerId} onChange={(event) => setManagerId(event.target.value)}>
              <option value="">Select…</option>
              {managers.map((manager) => (
                <option key={manager.id} value={manager.id}>
                  {manager.display_name || manager.username} ({manager.role.replace('_', ' ')})
                </option>
              ))}
            </select>
            {managers.length === 0 && (
              <p className="mt-1 text-xs text-slate-500">
                No manager or owner has signed in on this device yet, so there is no offline PIN to check
                against. Sign them in online once and they will be available here.
              </p>
            )}
          </div>
          <div>
            <label className="label" htmlFor="override-pin">
              PIN
            </label>
            <PasswordField
              id="override-pin"
              secretLabel="PIN"
              inputMode="numeric"
              maxLength={6}
              className="font-mono"
              value={pin}
              onChange={(event) => setPin(event.target.value.replace(/\D/g, '').slice(0, 6))}
              autoFocus
            />
          </div>
          {error && <p className="text-xs text-red-300">{error}</p>}
        </div>
      </form>
    </Modal>
  );
}
