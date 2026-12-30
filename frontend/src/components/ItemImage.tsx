import { useRef, useState } from 'react';
import {
  Cable,
  Camera,
  Headphones,
  ImagePlus,
  Laptop,
  Package,
  Smartphone,
  Tablet,
  Trash2,
  Watch,
} from 'lucide-react';
import { PRODUCT_IMAGE_BUDGET, compressImageToDataUrl } from '../lib/images';

const ICON_BY_WORD: Array<{ needles: string[]; Icon: typeof Package }> = [
  { needles: ['phone', 'iphone', 'android'], Icon: Smartphone },
  { needles: ['laptop', 'macbook', 'desktop', 'computer'], Icon: Laptop },
  { needles: ['tablet', 'ipad'], Icon: Tablet },
  { needles: ['watch'], Icon: Watch },
  {
    needles: ['earbud', 'headphone', 'earphone', 'audio', 'speaker', 'sound', 'gaming'],
    Icon: Headphones,
  },
  { needles: ['cable', 'adapter', 'charger', 'power', 'batter'], Icon: Cable },
];

/** A store with 400 SKUs and no photos must not read as 400 identical grey squares. */
export function categoryIconFor(category?: string) {
  const needle = (category ?? '').toLowerCase();
  for (const entry of ICON_BY_WORD) {
    if (entry.needles.some((word) => needle.includes(word))) return entry.Icon;
  }
  return Package;
}

interface ItemImageProps {
  name?: string;
  category?: string;
  imageUrl?: string;
  className?: string;
}

export function ItemImage({ name, category, imageUrl, className = 'h-9 w-9' }: ItemImageProps) {
  if (imageUrl) {
    return (
      <img
        src={imageUrl}
        alt={name ? `${name} photo` : 'Item photo'}
        loading="lazy"
        className={`${className} shrink-0 rounded-md border border-navy-600 bg-navy-800 object-cover`}
      />
    );
  }
  const Icon = categoryIconFor(category);
  return (
    <span
      className={`${className} flex shrink-0 items-center justify-center rounded-md border border-navy-600 bg-navy-800 text-slate-500`}
      role="img"
      aria-label={`${category || 'Item'} icon`}
    >
      <Icon className="h-1/2 w-1/2" />
    </span>
  );
}

interface ItemImagePickerProps {
  value?: string;
  name?: string;
  category?: string;
  onChange: (next: string) => void;
  /** Overrides the footer note where one photo stands in for several records, e.g. a bulk intake batch. */
  hint?: string;
}

/**
 * The photo is squeezed before it ever reaches state, so an operator cannot save a 4MB camera shot
 * into IndexedDB and stall the till's outbox behind it. Clearing writes an empty string rather than
 * deleting the key, which is what tells the server "remove it" instead of "leave what you have".
 */
export function ItemImagePicker({ value, name, category, onChange, hint }: ItemImagePickerProps) {
  const fileRef = useRef<HTMLInputElement>(null);
  const cameraRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function pick(file?: File) {
    if (!file) return;
    setError('');
    setBusy(true);
    try {
      onChange(await compressImageToDataUrl(file, PRODUCT_IMAGE_BUDGET));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not read that image');
    } finally {
      setBusy(false);
    }
  }

  const input = (ref: React.RefObject<HTMLInputElement>, capture?: string) => (
    <input
      ref={ref}
      type="file"
      accept="image/png,image/jpeg,image/webp"
      {...(capture ? { capture: 'environment' as const } : {})}
      className="hidden"
      onChange={(e) => {
        void pick(e.target.files?.[0]);
        e.target.value = '';
      }}
    />
  );

  return (
    <div className="sm:col-span-2">
      <label className="label">Item photo</label>
      <div className="flex flex-wrap items-center gap-3">
        <ItemImage name={name} category={category} imageUrl={value} className="h-16 w-16" />
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn-secondary !py-1.5 text-xs" disabled={busy} onClick={() => fileRef.current?.click()}>
            <ImagePlus className="h-3.5 w-3.5" /> {value ? 'Change photo' : 'Upload photo'}
          </button>
          <button type="button" className="btn-ghost !py-1.5 text-xs" disabled={busy} onClick={() => cameraRef.current?.click()}>
            <Camera className="h-3.5 w-3.5" /> Camera
          </button>
          {value && (
            <button type="button" className="btn-ghost !py-1.5 text-xs text-red-400" disabled={busy} onClick={() => onChange('')}>
              <Trash2 className="h-3.5 w-3.5" /> Remove
            </button>
          )}
        </div>
        {input(fileRef)}
        {input(cameraRef, 'environment')}
      </div>
      {error ? (
        <p className="mt-1.5 text-[11px] text-amber-300">{error}</p>
      ) : (
        <p className="mt-1.5 text-[11px] text-slate-500">
          Resized to 320px and kept under 50KB, so the picture stores offline and syncs to every till.
          {hint ? ` ${hint}` : ''}
        </p>
      )}
    </div>
  );
}
