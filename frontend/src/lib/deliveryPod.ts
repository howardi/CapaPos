import { PRODUCT_IMAGE_BUDGET, SIGNATURE_MAX_BYTES } from './images';

/**
 * The doorstep proof, in one place, because the same numbers are written twice more: once in the
 * inputs (which stop a rider typing past the ceiling) and once in `sync.py` (which is the only copy a
 * hostile till cannot edit). If a limit here is raised past the server's, the delivery is accepted at
 * the door and rejected on the next push, which is the worst possible time to discover it.
 */
export const POD_RECIPIENT_MAX_CHARS = 120;
export const POD_NOTE_MAX_CHARS = 300;
export const POD_STAFF_MAX_CHARS = 64;
export const POD_STAFF_NAME_MAX_CHARS = 120;
export const POD_SIGNATURE_MAX_CHARS = SIGNATURE_MAX_BYTES;
export const POD_PHOTO_MAX_CHARS = PRODUCT_IMAGE_BUDGET.maxBytes;

/** Raster only — an SVG is markup, and markup in an `<img src>` is a script the store's phones run. */
export const POD_IMAGE_PREFIXES = ['data:image/png', 'data:image/webp', 'data:image/jpeg'];

export interface PodDraft {
  recipient: string;
  signature: string;
  note: string;
  photo: string;
  by: string;
  byName: string;
}

const isRaster = (url: string) => POD_IMAGE_PREFIXES.some((prefix) => url.startsWith(prefix));

/** Empty string means the doorstep screen may hand this draft to the outbox. */
export function podDraftError(draft: PodDraft): string {
  if (!draft.recipient.trim()) return 'Type the name of whoever collected the parcel.';
  if (!draft.signature) return 'Ask the receiver to sign in the box.';
  if (!isRaster(draft.signature)) return 'The signature has to be a PNG, WebP or JPEG image.';
  if (draft.signature.length > POD_SIGNATURE_MAX_CHARS) return 'That signature is too detailed to store.';
  if (draft.photo && !isRaster(draft.photo)) return 'The drop-off photo has to be a PNG, WebP or JPEG image.';
  if (draft.photo && draft.photo.length > POD_PHOTO_MAX_CHARS) {
    return 'The drop-off photo is larger than this store may keep. Attach a smaller one.';
  }
  return '';
}

/** The six columns this writes on the sale, trimmed and cut to the same ceilings the server applies. */
export function podPatch(draft: PodDraft) {
  return {
    pod_recipient: draft.recipient.trim().slice(0, POD_RECIPIENT_MAX_CHARS),
    pod_signature: draft.signature,
    pod_note: draft.note.trim().slice(0, POD_NOTE_MAX_CHARS),
    pod_photo: draft.photo,
    pod_by: draft.by.slice(0, POD_STAFF_MAX_CHARS),
    pod_by_name: draft.byName.slice(0, POD_STAFF_NAME_MAX_CHARS),
  };
}
