import { useRef, useState } from 'react';
import { ChevronDown, ChevronUp, ListMusic, Music2, Trash2, Volume2, X } from 'lucide-react';
import { useRemoteControlStore } from '../../stores/useRemoteControlStore';
import { formatDurationMs } from '../shared/format';

export const SWIPE_REMOVE_THRESHOLD = 80;
export const SWIPE_MAX = 120;

/** Clamp a horizontal drag to leftward-only movement. */
export function clampSwipe(dx: number): number {
  return Math.max(-SWIPE_MAX, Math.min(0, dx));
}

/** True when a released swipe is far enough left to remove the row. */
export function shouldRemoveOnSwipe(dx: number): boolean {
  return dx <= -SWIPE_REMOVE_THRESHOLD;
}

/** Desktop queue: tap to play, reorder with arrows, remove (button or swipe left), clear. All edits carry the queue revision. */
export function RemoteQueue() {
  const snapshot = useRemoteControlStore((s) => s.snapshot);
  const staleNotice = useRemoteControlStore((s) => s.staleNotice);
  const playIndex = useRemoteControlStore((s) => s.playIndex);
  const reorder = useRemoteControlStore((s) => s.reorder);
  const removeAt = useRemoteControlStore((s) => s.removeAt);
  const clearQueue = useRemoteControlStore((s) => s.clearQueue);

  const queue = snapshot?.queue ?? [];
  const activeIndex = snapshot?.currentIndex ?? -1;

  return (
    <div className="space-y-2 p-3">
      <div className="flex items-center justify-between px-1">
        <h3 className="text-sm font-semibold text-[#F4F1EA]">
          Up next <span className="tabular-nums text-[#6D685E]">({queue.length})</span>
        </h3>
        <button
          type="button"
          disabled={queue.length === 0}
          onClick={() => void clearQueue()}
          className="flex items-center gap-1 rounded-[8px] px-2 py-1.5 text-xs text-[#A09A8E] active:bg-[#1C1B18] disabled:opacity-40"
        >
          <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
          Clear
        </button>
      </div>

      {staleNotice && (
        <p role="status" className="rounded-[8px] bg-[#131210] px-3 py-2 text-xs text-[#D4A359]">
          The queue changed on the desktop. Showing the latest version; try again.
        </p>
      )}

      {queue.length === 0 ? (
        <div className="flex flex-col items-center gap-2 p-10 text-sm text-[#6D685E]">
          <ListMusic className="h-8 w-8" strokeWidth={1.5} />
          The desktop queue is empty.
        </div>
      ) : (
        <ul className="space-y-1">
          {queue.map((track, index) => {
            const active = index === activeIndex;
            return (
              <SwipeRow
                key={`${track.pluginId}:${track.id}:${index}`}
                className={active ? 'bg-[#1C1B18]' : ''}
                onSwipeRemove={() => void removeAt(index)}
              >
                <button
                  type="button"
                  onClick={() => void playIndex(index)}
                  className="flex min-w-0 flex-1 items-center gap-3 rounded-[8px] p-2 text-left active:bg-[#1C1B18]"
                >
                  <span className="w-5 shrink-0 text-center text-xs tabular-nums text-[#6D685E]">
                    {active ? <Volume2 className="h-4 w-4 text-[#D4AF6A]" strokeWidth={1.5} /> : index + 1}
                  </span>
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-[6px] border border-[rgba(244,241,234,0.08)] bg-[#1C1B18]">
                    {track.artworkUrl ? (
                      <img src={track.artworkUrl} alt="" className="h-full w-full object-cover" />
                    ) : (
                      <Music2 className="h-4 w-4 text-[#6D685E]" strokeWidth={1.5} />
                    )}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className={`block truncate text-sm font-medium ${active ? 'text-[#D4AF6A]' : 'text-[#F4F1EA]'}`}>
                      {track.title}
                    </span>
                    <span className="block truncate text-xs text-[#A09A8E]">
                      {track.artists.join(', ')} · {formatDurationMs(track.durationMs)}
                    </span>
                  </span>
                </button>
                <div className="flex shrink-0 items-center">
                  <button
                    type="button"
                    aria-label={`Move ${track.title} up`}
                    disabled={index === 0}
                    onClick={() => void reorder(index, index - 1)}
                    className="flex h-11 w-11 items-center justify-center text-[#A09A8E] disabled:opacity-30"
                  >
                    <ChevronUp className="h-4 w-4" strokeWidth={1.5} />
                  </button>
                  <button
                    type="button"
                    aria-label={`Move ${track.title} down`}
                    disabled={index === queue.length - 1}
                    onClick={() => void reorder(index, index + 1)}
                    className="flex h-11 w-11 items-center justify-center text-[#A09A8E] disabled:opacity-30"
                  >
                    <ChevronDown className="h-4 w-4" strokeWidth={1.5} />
                  </button>
                  <button
                    type="button"
                    aria-label={`Remove ${track.title} from queue`}
                    onClick={() => void removeAt(index)}
                    className="flex h-11 w-11 items-center justify-center text-[#A09A8E] active:text-[#D96B6B]"
                  >
                    <X className="h-4 w-4" strokeWidth={1.5} />
                  </button>
                </div>
              </SwipeRow>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function SwipeRow({
  children,
  className,
  onSwipeRemove,
}: {
  children: React.ReactNode;
  className: string;
  onSwipeRemove: () => void;
}) {
  const [offset, setOffset] = useState(0);
  const start = useRef<{ x: number; y: number; id: number } | null>(null);
  const horizontal = useRef(false);

  const reset = () => {
    start.current = null;
    horizontal.current = false;
    setOffset(0);
  };

  return (
    <li className="relative overflow-hidden rounded-[8px] bg-[#D96B6B]/20">
      <div className="absolute inset-y-0 right-0 flex w-24 items-center justify-center text-[#D96B6B]" aria-hidden="true">
        <Trash2 className="h-5 w-5" strokeWidth={1.5} />
      </div>
      <div
        data-testid="queue-row"
        style={{
          transform: `translateX(${offset}px)`,
          touchAction: 'pan-y',
          transition: start.current ? 'none' : 'transform 150ms',
        }}
        className={`relative flex items-center gap-1 rounded-[8px] bg-[#0E0D0B] ${className}`}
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
          setOffset(clampSwipe(dx));
        }}
        onPointerUp={() => {
          const final = offset;
          const wasSwipe = horizontal.current;
          reset();
          if (wasSwipe && shouldRemoveOnSwipe(final)) onSwipeRemove();
        }}
        onPointerCancel={reset}
      >
        {children}
      </div>
    </li>
  );
}
