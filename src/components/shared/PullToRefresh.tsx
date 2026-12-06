import { ArrowDown, Loader2 } from 'lucide-react';
import { useRef, useState } from 'react';
import type { ReactNode, TouchEvent } from 'react';
import { triggerHaptic } from '../../utils/haptics';

interface PullToRefreshProps {
  onRefresh: () => Promise<void> | void;
  children: ReactNode;
  disabled?: boolean;
}

const TRIGGER_THRESHOLD_PX = 64;
const MAX_PULL_PX = 96;

function findNearestScrollTop(el: HTMLElement | null): number {
  let current: HTMLElement | null = el;
  while (current) {
    if (current.scrollTop > 0) {
      return current.scrollTop;
    }
    const style = window.getComputedStyle(current);
    const overflowY = style.overflowY;
    if (
      (overflowY === 'auto' || overflowY === 'scroll') &&
      current.scrollHeight > current.clientHeight
    ) {
      return current.scrollTop;
    }
    current = current.parentElement;
  }
  return typeof document !== 'undefined'
    ? document.documentElement.scrollTop
    : 0;
}

/** Lightweight touch pull-to-refresh wrapper for scrollable content views. */
export function PullToRefresh({
  onRefresh,
  children,
  disabled = false,
}: PullToRefreshProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const startYRef = useRef<number | null>(null);
  const startXRef = useRef<number | null>(null);
  const [pullPx, setPullPx] = useState(0);
  const [refreshing, setRefreshing] = useState(false);

  function handleTouchStart(e: TouchEvent<HTMLDivElement>): void {
    if (disabled || refreshing || e.touches.length !== 1) {
      startYRef.current = null;
      return;
    }
    if (findNearestScrollTop(containerRef.current) > 2) {
      startYRef.current = null;
      return;
    }
    startYRef.current = e.touches[0].clientY;
    startXRef.current = e.touches[0].clientX;
  }

  function handleTouchMove(e: TouchEvent<HTMLDivElement>): void {
    if (
      disabled ||
      refreshing ||
      startYRef.current === null ||
      startXRef.current === null ||
      e.touches.length !== 1
    ) {
      return;
    }
    const dy = e.touches[0].clientY - startYRef.current;
    const dx = Math.abs(e.touches[0].clientX - startXRef.current);
    if (dy <= 0 || dx > dy) {
      if (pullPx > 0) {
        setPullPx(0);
      }
      return;
    }
    if (findNearestScrollTop(containerRef.current) > 2) {
      startYRef.current = null;
      setPullPx(0);
      return;
    }
    const damped = Math.min(MAX_PULL_PX, Math.round(dy * 0.48));
    setPullPx(damped);
  }

  function handleTouchEnd(): void {
    if (startYRef.current === null) {
      return;
    }
    startYRef.current = null;
    startXRef.current = null;
    if (pullPx >= TRIGGER_THRESHOLD_PX && !refreshing) {
      setPullPx(0);
      setRefreshing(true);
      triggerHaptic('light');
      void Promise.resolve(onRefresh()).finally(() => {
        setRefreshing(false);
      });
    } else {
      setPullPx(0);
    }
  }

  const readyToTrigger = pullPx >= TRIGGER_THRESHOLD_PX;

  return (
    <div
      ref={containerRef}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onTouchCancel={handleTouchEnd}
      className="relative"
    >
      {(pullPx > 8 || refreshing) && (
        <div
          className="flex items-center justify-center overflow-hidden transition-[height] duration-150"
          style={{ height: refreshing ? 40 : Math.max(24, pullPx) }}
        >
          <span className="inline-flex items-center gap-1.5 rounded-[8px] border border-[rgba(244,241,234,0.1)] bg-[#131210] px-3 py-1 text-xs font-medium text-[#F4F1EA]">
            {refreshing ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[#D4AF6A]" strokeWidth={1.5} />
                Refreshing
              </>
            ) : (
              <>
                <ArrowDown
                  className={`h-3.5 w-3.5 transition-transform ${
                    readyToTrigger ? 'rotate-180 text-[#D4AF6A]' : 'text-[#A09A8E]'
                  }`}
                  strokeWidth={1.5}
                />
                {readyToTrigger ? 'Release to refresh' : 'Pull to refresh'}
              </>
            )}
          </span>
        </div>
      )}
      {children}
    </div>
  );
}
