/**
 * Every image this app keeps lives in IndexedDB and rides the sync payload as a data URL, so a size
 * ceiling is correctness rather than tidiness: one uncompressed phone photo is a few megabytes of
 * base64, which blows the push request past the server's payload cap and stalls the till's whole
 * outbox behind it. Callers hand in a budget and get either an image that fits or an error.
 */
export interface ImageBudget {
  /** Longest edge in pixels. Portrait and landscape alike, so nothing is cropped. */
  maxSide: number;
  /** Hard limit on the returned data URL, counted in characters, which is what the wire pays for. */
  maxBytes: number;
  /** Preferred encodings, best-looking first. The first one that fits within the budget wins. */
  mimes?: string[];
}

export const AVATAR_BUDGET: ImageBudget = { maxSide: 160, maxBytes: 40 * 1024 };
export const PRODUCT_IMAGE_BUDGET: ImageBudget = { maxSide: 320, maxBytes: 50 * 1024 };
/** A signature is a thin black stroke on white, so it compresses far below the cap this enforces. */
export const SIGNATURE_MAX_BYTES = 40 * 1024;

const FALLBACK_MIMES = ['image/webp', 'image/jpeg'];
const QUALITY_STEPS = [0.9, 0.8, 0.7, 0.6, 0.5, 0.4, 0.3];

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(new Error('Could not read that file'));
    reader.readAsDataURL(file);
  });
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('That file is not an image the browser can open'));
    image.src = src;
  });
}

/**
 * `toDataURL` answers with PNG instead of failing when it does not know the requested format, so the
 * prefix is the only way to learn whether the encoder actually honoured it.
 */
function supports(mime: string): boolean {
  const probe = document.createElement('canvas');
  probe.width = 1;
  probe.height = 1;
  return probe.toDataURL(mime).startsWith(`data:${mime}`);
}

function encodeUnder(canvas: HTMLCanvasElement, maxBytes: number, mimes: string[]): string | null {
  for (const mime of mimes) {
    if (!supports(mime)) continue;
    for (const quality of QUALITY_STEPS) {
      const url = canvas.toDataURL(mime, quality);
      if (url.length <= maxBytes) return url;
    }
  }
  return null;
}

/**
 * Scales a file down to the budget's longest edge and encodes it as small as the budget allows.
 * JPEG/WebP cannot carry transparency, so a logo-shaped image loses its alpha here; that is the
 * trade the budget makes, and it is why signature capture stays on PNG.
 */
export async function compressImageToDataUrl(file: File, budget: ImageBudget): Promise<string> {
  const source = await loadImage(await readAsDataUrl(file));
  const scale = Math.min(1, budget.maxSide / Math.max(source.width, source.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(source.width * scale));
  canvas.height = Math.max(1, Math.round(source.height * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('This browser cannot process images');
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  const encoded = encodeUnder(canvas, budget.maxBytes, budget.mimes ?? FALLBACK_MIMES);
  if (encoded) return encoded;
  // A photograph can refuse to fit at any quality, so the last resort is fewer pixels, not a lie
  // about the size or an image that gets the store's outbox stuck.
  for (const side of [0.75, 0.5, 0.35]) {
    const small = document.createElement('canvas');
    small.width = Math.max(1, Math.round(canvas.width * side));
    small.height = Math.max(1, Math.round(canvas.height * side));
    const smallCtx = small.getContext('2d');
    if (!smallCtx) break;
    smallCtx.drawImage(source, 0, 0, small.width, small.height);
    const fitted = encodeUnder(small, budget.maxBytes, budget.mimes ?? FALLBACK_MIMES);
    if (fitted) return fitted;
  }
  throw new Error(
    `That image is too detailed to fit in ${Math.round(budget.maxBytes / 1024)}KB. Try a simpler crop or a smaller file.`,
  );
}

/**
 * Shrinks a hand-drawn signature canvas to a receipt-sized stroke. PNG keeps the transparent
 * background so the receipt's own paper colour shows through in both themes, and the line art is far
 * too sparse to approach the cap, which is why the check here is a guard rather than a compressor.
 */
export function signatureDataUrl(canvas: HTMLCanvasElement, maxBytes = SIGNATURE_MAX_BYTES): string {
  const url = canvas.toDataURL('image/png');
  if (url.length > maxBytes) {
    throw new Error('That signature is too detailed to store. Try writing it larger and slower.');
  }
  return url;
}
