import { useEffect, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { pulse } from '../../utils/pulse';
import { classifyArtSwipe, doubleTapSeekDelta, isDoubleTap, SEEK_STEP_MS, type TapPoint } from './uiMath';

interface ArtGesturesProps {
  children: ReactNode;
  onPrev: () => void;
  onNext: () => void;
  /** Double-tap seek by `deltaMs` (negative on the left half). Omit or set `canSeek` false to disable. */
  onSeekBy?: (deltaMs: number) => void;
  canSeek?: boolean;
  className?: string;
}

/**
 * Square art stage sized by container queries (fits the available box without scrolling).
 * Swipe left/right for next/previous; double-tap the left/right half to seek -/+10 s.
 */
export function ArtGestures({ children, onPrev, onNext, onSeekBy, canSeek = true, className = '' }: ArtGesturesProps) {
  const gesture = useRef<{ x: number; y: number; id: number } | null>(null);
  const lastTap = useRef<TapPoint | null>(null);
  const flashKey = useRef(0);
  const [dragX, setDragX] = useState(0);
  const [flash, setFlash] = useState<{ key: number; text: string; side: 'left' | 'right' } | null>(null);

  useEffect(() => {
    if (!flash) return;
    const t = setTimeout(() => setFlash(null), 700);
    return () => clearTimeout(t);
  }, [flash]);

  const up = (e: React.PointerEvent<HTMLDivElement>) => {
    const g = gesture.current;
    gesture.current = null;
    setDragX(0);
    if (!g || g.id !== e.pointerId) return;
    const dx = e.clientX - g.x;
    const dy = e.clientY - g.y;
    const swipe = classifyArtSwipe(dx, dy);
    if (swipe) {
      lastTap.current = null;
      pulse('skip');
      (swipe === 'next' ? onNext : onPrev)();
      return;
    }
    if (Math.abs(dx) > 10 || Math.abs(dy) > 10) return;
    const tap: TapPoint = { t: Date.now(), x: e.clientX, y: e.clientY };
    if (isDoubleTap(lastTap.current, tap)) {
      lastTap.current = null;
      if (!canSeek || !onSeekBy) return;
      const rect = e.currentTarget.getBoundingClientRect();
      const delta = doubleTapSeekDelta(e.clientX, rect.left, rect.width);
      pulse('tap');
      onSeekBy(delta);
      flashKey.current += 1;
      setFlash({ key: flashKey.current, text: `${delta < 0 ? '-' : '+'}${SEEK_STEP_MS / 1000}s`, side: delta < 0 ? 'left' : 'right' });
    } else {
      lastTap.current = tap;
    }
  };

  const style: CSSProperties = {
    touchAction: 'pan-y',
    transform: `translateX(${dragX}px)`,
    transition: gesture.current ? 'none' : 'transform var(--dur-base) var(--ease-vesper)',
  };

  return (
    <div className={`flex min-h-24 flex-1 items-center justify-center [container-type:size] ${className}`}>
      <div
        data-testid="remote-art-gestures"
        className="relative aspect-square w-[min(100cqw,100cqh)] shrink-0"
        style={style}
        onPointerDown={(e) => {
          gesture.current = { x: e.clientX, y: e.clientY, id: e.pointerId };
        }}
        onPointerMove={(e) => {
          const g = gesture.current;
          if (!g || g.id !== e.pointerId) return;
          const dx = e.clientX - g.x;
          if (Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(e.clientY - g.y)) {
            setDragX(Math.max(-80, Math.min(80, dx * 0.45)));
          }
        }}
        onPointerUp={up}
        onPointerCancel={() => {
          gesture.current = null;
          setDragX(0);
        }}
      >
        {children}
        {flash && (
          <span
            key={flash.key}
            aria-live="polite"
            className={`rise pointer-events-none absolute top-1/2 -translate-y-1/2 rounded-full bg-black/60 px-3 py-1.5 text-sm font-semibold text-[#F4F1EA] ${
              flash.side === 'left' ? 'left-4' : 'right-4'
            }`}
          >
            {flash.text}
          </span>
        )}
      </div>
    </div>
  );
}
