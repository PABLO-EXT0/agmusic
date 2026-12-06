import {
  ChevronDown,
  ChevronUp,
  ListMusic,
  Music2,
  Trash2,
  Volume2,
  X,
} from 'lucide-react';
import { type TouchEvent, useRef, useState } from 'react';
import { usePlayerStore } from '../../stores/usePlayerStore';
import { formatDurationMs } from './format';

const SWIPE_REMOVE_THRESHOLD_PX = 70;

interface TouchDragMeta {
  index: number;
  startX: number;
  startY: number;
  lastDx: number;
  swiping: boolean;
}

/** Interactive playback queue panel with tap-to-play, reorder, clear, and swipe-to-remove. */
export function QueuePanel() {
  const playback = usePlayerStore((s) => s.playback);
  const play = usePlayerStore((s) => s.play);
  const reorderQueue = usePlayerStore((s) => s.reorderQueue);
  const removeFromQueue = usePlayerStore((s) => s.removeFromQueue);
  const clearQueue = usePlayerStore((s) => s.clearQueue);

  const touchRef = useRef<TouchDragMeta | null>(null);
  const suppressClickIndexRef = useRef<number | null>(null);
  const [swipeDrag, setSwipeDrag] = useState<{ index: number; offsetX: number } | null>(
    null,
  );

  const queue = playback.queue;
  const activeIndex =
    playback.queueIndex ??
    (playback.currentTrack
      ? queue.findIndex(
          (t) =>
            t.id === playback.currentTrack?.id &&
            t.pluginId === playback.currentTrack?.pluginId,
        )
      : -1);

  function handleTouchStart(index: number, e: TouchEvent<HTMLLIElement>): void {
    if (e.touches.length !== 1) {
      return;
    }
    const target = e.target;
    if (target instanceof HTMLElement && target.closest('[data-queue-action="true"]')) {
      return;
    }
    touchRef.current = {
      index,
      startX: e.touches[0].clientX,
      startY: e.touches[0].clientY,
      lastDx: 0,
      swiping: false,
    };
    suppressClickIndexRef.current = null;
  }

  function handleTouchMove(index: number, e: TouchEvent<HTMLLIElement>): void {
    const meta = touchRef.current;
    if (!meta || meta.index !== index || e.touches.length !== 1) {
      return;
    }

    const dx = e.touches[0].clientX - meta.startX;
    const dy = e.touches[0].clientY - meta.startY;

    if (!meta.swiping) {
      if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) {
        touchRef.current = null;
        setSwipeDrag(null);
        return;
      }
      if (dx < -12 && Math.abs(dx) > Math.abs(dy) * 1.2) {
        meta.swiping = true;
      }
    }

    if (meta.swiping) {
      meta.lastDx = dx;
      suppressClickIndexRef.current = index;
      const clamped = Math.max(-120, Math.min(0, dx));
      setSwipeDrag({ index, offsetX: clamped });
    }
  }

  function handleTouchEnd(index: number): void {
    const meta = touchRef.current;
    touchRef.current = null;
    setSwipeDrag(null);

    if (meta && meta.index === index && meta.swiping) {
      if (meta.lastDx < -SWIPE_REMOVE_THRESHOLD_PX) {
        void removeFromQueue(index);
      }
    }
  }

  function handleTouchCancel(): void {
    touchRef.current = null;
    setSwipeDrag(null);
  }

  if (queue.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-line bg-panel px-4 py-12 text-center">
        <ListMusic className="mb-2 h-8 w-8 text-muted" />
        <p className="text-sm font-medium text-muted">Queue is empty</p>
        <p className="mt-1 text-xs text-muted">
          Play or enqueue tracks to build your up-next list.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between px-1">
        <p className="text-xs font-medium text-muted">
          {queue.length} {queue.length === 1 ? 'track' : 'tracks'} in queue
        </p>
        <button
          type="button"
          onClick={() => void clearQueue()}
          className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-white/5 px-2.5 py-1 text-xs font-medium text-muted transition hover:bg-hover hover:text-fg active:bg-hover"
        >
          <Trash2 className="h-3.5 w-3.5" />
          Clear Queue
        </button>
      </div>

      <ul className="space-y-1.5" aria-label="Playback queue">
        {queue.map((track, index) => {
          const isActive = index === activeIndex;
          const offsetX = swipeDrag?.index === index ? swipeDrag.offsetX : 0;

          return (
            <li
              key={`${track.pluginId}:${track.id}:${index}`}
              onTouchStart={(e) => handleTouchStart(index, e)}
              onTouchMove={(e) => handleTouchMove(index, e)}
              onTouchEnd={() => handleTouchEnd(index)}
              onTouchCancel={handleTouchCancel}
              style={{
                transform: offsetX !== 0 ? `translateX(${offsetX}px)` : undefined,
                transition: offsetX !== 0 ? 'none' : 'transform 180ms ease-out',
              }}
              className={`flex items-center justify-between gap-2 rounded-lg border px-2.5 py-2 transition ${
                isActive
                  ? 'border-accent/30 bg-accent/15'
                  : 'border-transparent bg-panel hover:bg-raised'
              }`}
            >
              <button
                type="button"
                onClick={() => {
                  if (suppressClickIndexRef.current === index) {
                    suppressClickIndexRef.current = null;
                    return;
                  }
                  void play(track, queue);
                }}
                aria-current={isActive ? 'true' : undefined}
                className="flex min-w-0 flex-1 items-center gap-3 text-left"
              >
                <span className="flex w-5 shrink-0 items-center justify-center font-mono text-xs text-muted">
                  {isActive ? (
                    <Volume2 className="h-4 w-4 text-accent" />
                  ) : (
                    index + 1
                  )}
                </span>

                <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-raised">
                  {track.artworkUrl ? (
                    <img
                      src={track.artworkUrl}
                      alt={track.title}
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <Music2 className="h-4 w-4 text-muted" />
                  )}
                </div>

                <div className="min-w-0">
                  <p
                    className={`truncate text-sm font-medium ${
                      isActive ? 'text-accent' : 'text-fg'
                    }`}
                  >
                    {track.title}
                  </p>
                  <p className="truncate text-xs text-muted">
                    {track.artists.join(', ')}
                  </p>
                </div>
              </button>

              <div className="flex shrink-0 items-center gap-1" data-queue-action="true">
                <span className="mr-1 hidden font-mono text-xs text-muted sm:inline">
                  {formatDurationMs(track.durationMs)}
                </span>

                <button
                  type="button"
                  aria-label={`Move ${track.title} up`}
                  disabled={index === 0}
                  onClick={() => void reorderQueue(index, index - 1)}
                  className="flex h-7 w-7 items-center justify-center rounded-lg text-muted transition hover:bg-hover hover:text-fg disabled:opacity-30"
                >
                  <ChevronUp className="h-4 w-4" />
                </button>

                <button
                  type="button"
                  aria-label={`Move ${track.title} down`}
                  disabled={index === queue.length - 1}
                  onClick={() => void reorderQueue(index, index + 1)}
                  className="flex h-7 w-7 items-center justify-center rounded-lg text-muted transition hover:bg-hover hover:text-fg disabled:opacity-30"
                >
                  <ChevronDown className="h-4 w-4" />
                </button>

                <button
                  type="button"
                  aria-label={`Remove ${track.title} from queue`}
                  onClick={() => void removeFromQueue(index)}
                  className="flex h-7 w-7 items-center justify-center rounded-lg text-muted transition hover:bg-rose-500/20 hover:text-rose-300"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
