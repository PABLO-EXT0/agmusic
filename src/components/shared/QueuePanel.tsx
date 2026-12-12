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
import { Art } from './Art';

const SWIPE_REMOVE_THRESHOLD_PX = 70;

interface TouchDragMeta {
  index: number;
  startX: number;
  startY: number;
  lastDx: number;
  swiping: boolean;
}

/** Interactive playback queue panel with tap-to-play, reorder, clear, bitrate badge, and swipe-to-remove. */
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
  const activeStream = playback.currentStream;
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
      <div className="flex flex-col items-center justify-center rounded-[12px] border border-dashed border-[rgba(244,241,234,0.1)] bg-[#131210] px-4 py-12 text-center">
        <ListMusic className="mb-2 h-6 w-6 text-[#6D685E]" strokeWidth={1.5} />
        <p className="text-sm font-medium text-[#F4F1EA]">Queue is empty</p>
        <p className="mt-1 text-xs text-[#6D685E]">
          Play or enqueue tracks to build your up-next list
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2 px-1">
        <p className="text-xs font-medium tabular-nums text-[#A09A8E]">
          {queue.length} {queue.length === 1 ? 'track' : 'tracks'} in queue
        </p>
        <button
          type="button"
          onClick={() => void clearQueue()}
          className="inline-flex h-8 items-center gap-1.5 rounded-[8px] border border-[rgba(244,241,234,0.08)] bg-[#1C1B18] px-3 text-xs font-medium text-[#A09A8E] transition-colors hover:text-[#F4F1EA]"
        >
          <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
          <span>Clear queue</span>
        </button>
      </div>

      <ul className="space-y-1" aria-label="Playback queue">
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
                transition:
                  offsetX !== 0
                    ? 'none'
                    : 'transform 160ms var(--ease-vesper)',
              }}
              className={`flex items-center justify-between gap-2 rounded-[10px] border px-2.5 py-2 transition-colors ${
                isActive
                  ? 'border-[rgba(212,175,106,0.36)] bg-[#1C1B18]'
                  : 'border-transparent bg-[#131210] hover:border-[rgba(244,241,234,0.08)] hover:bg-[#1C1B18]'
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
                <span className="flex w-5 shrink-0 items-center justify-center text-xs tabular-nums text-[#6D685E]">
                  {isActive ? (
                    <Volume2 className="h-4 w-4 text-[#D4AF6A]" strokeWidth={1.5} />
                  ) : (
                    index + 1
                  )}
                </span>

                <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-[6px] bg-[#1C1B18] border border-[rgba(244,241,234,0.08)]">
                  {track.artworkUrl ? (
                    <Art
                      src={track.artworkUrl}
                      alt={track.title}
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <Music2 className="h-4 w-4 text-[#6D685E]" strokeWidth={1.5} />
                  )}
                </div>

                <div className="min-w-0 flex-1">
                  <p
                    className={`truncate text-sm font-medium ${
                      isActive ? 'text-[#D4AF6A]' : 'text-[#F4F1EA]'
                    }`}
                  >
                    {track.title}
                  </p>
                  <p className="truncate text-xs text-[#A09A8E]">
                    {track.artists.join(', ')}
                  </p>
                </div>
              </button>

              <div className="flex shrink-0 items-center gap-1" data-queue-action="true">
                {isActive && activeStream && (
                  <span className="hidden rounded-[4px] border border-[rgba(212,175,106,0.36)] bg-[#131210] px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-[#D4AF6A] sm:inline-block">
                    {activeStream.bitrate} kbps
                  </span>
                )}

                <span className="hidden min-w-[38px] pr-1 text-right text-xs tabular-nums text-[#6D685E] sm:inline">
                  {formatDurationMs(track.durationMs)}
                </span>

                <button
                  type="button"
                  aria-label={`Move ${track.title} up`}
                  disabled={index === 0}
                  onClick={() => void reorderQueue(index, index - 1)}
                  className="flex h-8 w-8 items-center justify-center rounded-[8px] text-[#A09A8E] transition-colors hover:bg-[#24221E] hover:text-[#F4F1EA] disabled:opacity-30"
                >
                  <ChevronUp className="h-4 w-4" strokeWidth={1.5} />
                </button>

                <button
                  type="button"
                  aria-label={`Move ${track.title} down`}
                  disabled={index === queue.length - 1}
                  onClick={() => void reorderQueue(index, index + 1)}
                  className="flex h-8 w-8 items-center justify-center rounded-[8px] text-[#A09A8E] transition-colors hover:bg-[#24221E] hover:text-[#F4F1EA] disabled:opacity-30"
                >
                  <ChevronDown className="h-4 w-4" strokeWidth={1.5} />
                </button>

                <button
                  type="button"
                  aria-label={`Remove ${track.title} from queue`}
                  onClick={() => void removeFromQueue(index)}
                  className="flex h-8 w-8 items-center justify-center rounded-[8px] text-[#A09A8E] transition-colors hover:bg-[#24221E] hover:text-[#D96B6B]"
                >
                  <X className="h-4 w-4" strokeWidth={1.5} />
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
