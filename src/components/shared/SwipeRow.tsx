import { Trash2 } from 'lucide-react';
import { forwardRef, useRef, useState } from 'react';
import type { ReactNode, CSSProperties } from 'react';
import { clampRowSwipe, rowSwipeAction } from './uiMath';

interface SwipeRowProps {
  children: ReactNode;
  /** Swipe left past the threshold. Omit to disable. */
  onSwipeRemove?: () => void;
  /** Swipe right past the threshold. Omit to disable. */
  onSwipePlayNext?: () => void;
  removeLabel?: string;
  playNextLabel?: string;
  /** Classes for the sliding surface (background, opacity, drag elevation). */
  surfaceClassName?: string;
  /** Style for the outer item (drag translation). */
  style?: CSSProperties;
  className?: string;
  testId?: string;
}

/**
 * List row that reveals "Play next" (swipe right) and "Remove" (swipe left) actions under touch.
 * Mouse pointers do not swipe (desktop uses buttons). Vertical scrolling is left to the browser.
 */
export const SwipeRow = forwardRef<HTMLLIElement, SwipeRowProps>(function SwipeRow(
  { children, onSwipeRemove, onSwipePlayNext, removeLabel = 'Remove', playNextLabel = 'Play next', surfaceClassName = '', style, className = '', testId = 'queue-li' },
  ref,
) {
  const [offset, setOffset] = useState(0);
  const start = useRef<{ x: number; y: number; id: number } | null>(null);
  const horizontal = useRef(false);

  const reset = () => {
    start.current = null;
    horizontal.current = false;
    setOffset(0);
  };

  return (
    <li ref={ref} data-testid={testId} className={`relative overflow-hidden rounded-[var(--r-row)] ${className}`} style={style}>
      {onSwipePlayNext && offset > 0 && (
        <div
          className="absolute inset-y-0 left-0 flex w-28 items-center gap-1.5 bg-[rgba(212,175,106,0.14)] pl-4 text-[13px] font-medium text-[#D4AF6A]"
          aria-hidden="true"
        >
          {playNextLabel}
        </div>
      )}
      {onSwipeRemove && offset < 0 && (
        <div
          className="absolute inset-y-0 right-0 flex w-28 items-center justify-end gap-1.5 bg-[rgba(217,107,107,0.16)] pr-4 text-[13px] font-medium text-[#D96B6B]"
          aria-hidden="true"
        >
          {removeLabel} <Trash2 className="h-4 w-4" strokeWidth={1.6} />
        </div>
      )}
      <div
        data-testid="queue-row"
        style={{
          transform: `translateX(${offset}px)`,
          touchAction: 'pan-y',
          transition: start.current ? 'none' : 'transform var(--dur-fast) var(--ease-vesper)',
          minHeight: 'var(--row-h)',
        }}
        className={`relative flex items-center gap-1 rounded-[var(--r-row)] bg-[#0A0A09] ${surfaceClassName}`}
        onPointerDown={(e) => {
          if (e.pointerType === 'mouse') return;
          start.current = { x: e.clientX, y: e.clientY, id: e.pointerId };
        }}
        onPointerMove={(e) => {
          const st = start.current;
          if (!st || st.id !== e.pointerId) return;
          const dx = e.clientX - st.x;
          const dy = e.clientY - st.y;
          if (!horizontal.current) {
            if (Math.abs(dx) < 8 || Math.abs(dx) < Math.abs(dy)) return;
            horizontal.current = true;
          }
          setOffset(clampRowSwipe(dx));
        }}
        onPointerUp={() => {
          const final = offset;
          const wasSwipe = horizontal.current;
          reset();
          if (!wasSwipe) return;
          const action = rowSwipeAction(final);
          if (action === 'remove') onSwipeRemove?.();
          else if (action === 'playNext') onSwipePlayNext?.();
        }}
        onPointerCancel={reset}
      >
        {children}
      </div>
    </li>
  );
});
