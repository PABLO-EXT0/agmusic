import { Loader2, Pause, Play, SkipForward } from 'lucide-react';
import type { ReactNode } from 'react';

interface MiniPlayerProps {
  title: string;
  subtitle: string;
  art: ReactNode;
  playing: boolean;
  loading?: boolean;
  /** Progress 0..100 shown as a hairline along the bottom edge. */
  progressPct: number;
  onOpen: () => void;
  onToggle: () => void;
  onNext: () => void;
  /** Extra classes for the outer card (margins, positioning). */
  className?: string;
}

/** Docked mini-player: art, title, next and a gold play button over a progress hairline. Tap the info to open Now Playing. */
export function MiniPlayer({ title, subtitle, art, playing, loading, progressPct, onOpen, onToggle, onNext, className = 'mx-3 mb-2' }: MiniPlayerProps) {
  const pct = Math.max(0, Math.min(100, progressPct));
  return (
    <div
      className={`relative shrink-0 overflow-hidden rounded-[var(--r-card)] border border-[rgba(244,241,234,0.14)] bg-[#1C1B18] shadow-[var(--shadow-pop)] ${className}`}
    >
      <div className="flex items-center gap-3 p-2">
        <button type="button" aria-label="Open Now Playing" onClick={onOpen} className="press flex min-w-0 flex-1 items-center gap-3 text-left">
          {art}
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-semibold text-[#F4F1EA]">{title}</span>
            <span className="block truncate text-xs text-[#A09A8E]">{subtitle}</span>
          </span>
        </button>
        <button
          type="button"
          aria-label="Next"
          onClick={onNext}
          className="press flex h-11 w-11 shrink-0 items-center justify-center text-[#A09A8E]"
        >
          <SkipForward className="h-5 w-5" strokeWidth={1.6} />
        </button>
        <button
          type="button"
          aria-label={playing ? 'Pause' : 'Play'}
          onClick={onToggle}
          className="press flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[#D4AF6A] text-[#14110A]"
        >
          {loading ? (
            <Loader2 className="h-5 w-5 animate-spin" strokeWidth={1.8} />
          ) : playing ? (
            <Pause className="h-5 w-5" strokeWidth={1.8} fill="currentColor" />
          ) : (
            <Play className="h-5 w-5" strokeWidth={1.8} fill="currentColor" />
          )}
        </button>
      </div>
      <div className="absolute inset-x-3 bottom-0 h-[2px] rounded-full bg-[rgba(244,241,234,0.1)]" aria-hidden="true">
        <div className="h-full rounded-full bg-[#D4AF6A]" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}
