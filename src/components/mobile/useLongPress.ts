import { useCallback, useRef } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { exceedsLongPressSlop, LONG_PRESS_MS } from './remoteMath';

/**
 * Pointer handlers that fire `onLongPress` after a held press. Moving past the slop cancels it,
 * and a click that follows a fired long press is swallowed (`consumeClick`).
 */
export function useLongPress(onLongPress: () => void, ms: number = LONG_PRESS_MS) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const origin = useRef<{ x: number; y: number } | null>(null);
  const fired = useRef(false);

  const clear = useCallback(() => {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    origin.current = null;
  }, []);

  return {
    handlers: {
      onPointerDown: (e: ReactPointerEvent) => {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        fired.current = false;
        origin.current = { x: e.clientX, y: e.clientY };
        timer.current = setTimeout(() => {
          fired.current = true;
          timer.current = null;
          onLongPress();
        }, ms);
      },
      onPointerMove: (e: ReactPointerEvent) => {
        const o = origin.current;
        if (o && exceedsLongPressSlop(e.clientX - o.x, e.clientY - o.y)) {
          clear();
        }
      },
      onPointerUp: clear,
      onPointerCancel: clear,
      onPointerLeave: clear,
      onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
    },
    /** True once (and resets) when the last press was a long press, so the click can be ignored. */
    consumeClick: () => {
      const was = fired.current;
      fired.current = false;
      return was;
    },
  };
}
