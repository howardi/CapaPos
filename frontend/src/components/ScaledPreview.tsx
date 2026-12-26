import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { ReceiptFormat } from '../lib/types';

export const RECEIPT_WIDTH_PX: Record<ReceiptFormat, number> = {
  thermal_58mm: 219,
  thermal_80mm: 302,
  invoice_a4: 794,
};

interface ScaledPreviewProps {
  width: number;
  children: ReactNode;
  minScale?: number;
}

export function ScaledPreview({ width, children, minScale = 0.5 }: ScaledPreviewProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  const [sizerHeight, setSizerHeight] = useState<number>();

  useLayoutEffect(() => {
    const scroll = scrollRef.current;
    const sheet = sheetRef.current;
    if (!scroll || !sheet) return;
    const update = () => {
      const next = Math.max(Math.min(1, scroll.clientWidth / width), minScale);
      setScale(next);
      setSizerHeight(Math.ceil(sheet.offsetHeight * next));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(scroll);
    observer.observe(sheet);
    return () => observer.disconnect();
  }, [width, minScale]);

  return (
    <div ref={scrollRef} className="preview-scroll overflow-x-auto">
      <div
        className="preview-sizer mx-auto"
        style={{ width: Math.round(width * scale), height: sizerHeight }}
      >
        <div
          ref={sheetRef}
          className="preview-sheet mx-auto"
          style={{ width, transform: scale < 1 ? `scale(${scale})` : undefined, transformOrigin: 'top left' }}
        >
          {children}
        </div>
      </div>
    </div>
  );
}