import {
  ChevronUp,
  Heart,
  Loader2,
  MicVocal,
  Music2,
  Pause,
  Play,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { type TouchEvent, useEffect, useRef, useState } from 'react';
import { usePlatform } from '../../hooks/usePlatform';
import { isTauriRuntime } from '../../services/tauri';
import { useLibraryStore } from '../../stores/useLibraryStore';
import { usePlayerStore } from '../../stores/usePlayerStore';
import { mediaKey } from '../../stores/utils';
import { triggerHaptic } from '../../utils/haptics';
import { formatDurationMs } from './format';

const MINI_SWIPE_THRESHOLD_PX = 60;

interface HorizontalTouchMeta {
  startX: number;
  startY: number;
  lastDx: number;
  swiping: boolean;
}

/** Persistent playback bar with stream metadata badge, transport controls, seek, and volume. */
export function PlayerBar() {
  const { isMobileLayout } = usePlatform();
  const playback = usePlayerStore((s) => s.playback);
  const togglePlayPause = usePlayerStore((s) => s.togglePlayPause);
  const next = usePlayerStore((s) => s.next);
  const prev = usePlayerStore((s) => s.prev);
  const seek = usePlayerStore((s) => s.seek);
  const changeVolume = usePlayerStore((s) => s.changeVolume);
  const toggleShuffle = usePlayerStore((s) => s.toggleShuffle);
  const cycleRepeatMode = usePlayerStore((s) => s.cycleRepeatMode);
  const fetchLyrics = usePlayerStore((s) => s.fetchLyrics);
  const refreshState = usePlayerStore((s) => s.refreshState);
  const openNowPlaying = usePlayerStore((s) => s.openNowPlaying);

  const inTauri = isTauriRuntime();
  const track = playback.currentTrack;
  const stream = playback.currentStream;
  const durationMs = playback.durationMs || track?.durationMs || 0;
  const positionMs = Math.min(playback.positionMs, durationMs || playback.positionMs);
  const isPlaying = playback.status === 'playing';
  const isLoading = playback.status === 'loading';

  const isLiked = useLibraryStore((s) =>
    track ? Boolean(s.likedIds[mediaKey(track.pluginId, track.id)]) : false,
  );
  const toggleLike = useLibraryStore((s) => s.toggleLike);

  const touchMetaRef = useRef<HorizontalTouchMeta | null>(null);
  const suppressOpenClickRef = useRef(false);
  const [swipeOffsetX, setSwipeOffsetX] = useState(0);

  const shouldPollState =
    inTauri &&
    (Boolean(track) || playback.status === 'playing' || playback.status === 'loading');

  useEffect(() => {
    if (!shouldPollState) {
      return;
    }
    const tick = () => {
      if (typeof document !== 'undefined' && document.hidden) {
        return;
      }
      void refreshState();
    };
    const timer = setInterval(tick, 1000);
    const onVisibilityChange = () => {
      if (typeof document !== 'undefined' && !document.hidden) {
        void refreshState();
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }
    return () => {
      clearInterval(timer);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
    };
  }, [shouldPollState, refreshState]);

  function handleMiniTouchStart(e: TouchEvent<HTMLButtonElement>): void {
    suppressOpenClickRef.current = false;
    if (e.touches.length !== 1) {
      return;
    }
    touchMetaRef.current = {
      startX: e.touches[0].clientX,
      startY: e.touches[0].clientY,
      lastDx: 0,
      swiping: false,
    };
  }

  function handleMiniTouchMove(e: TouchEvent<HTMLButtonElement>): void {
    const meta = touchMetaRef.current;
    if (!meta || e.touches.length !== 1) {
      return;
    }

    const dx = e.touches[0].clientX - meta.startX;
    const dy = e.touches[0].clientY - meta.startY;

    if (!meta.swiping) {
      if (Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx)) {
        touchMetaRef.current = null;
        setSwipeOffsetX(0);
        return;
      }
      if (Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy)) {
        meta.swiping = true;
      }
    }

    if (meta.swiping) {
      meta.lastDx = dx;
      suppressOpenClickRef.current = true;
      setSwipeOffsetX(Math.max(-84, Math.min(84, dx)));
    }
  }

  function handleMiniTouchEnd(): void {
    const meta = touchMetaRef.current;
    touchMetaRef.current = null;
    setSwipeOffsetX(0);

    if (meta?.swiping) {
      if (meta.lastDx < -MINI_SWIPE_THRESHOLD_PX) {
        void next();
      } else if (meta.lastDx > MINI_SWIPE_THRESHOLD_PX) {
        void prev();
      }
    }
  }

  function handleMiniTouchCancel(): void {
    touchMetaRef.current = null;
    setSwipeOffsetX(0);
  }

  const trackInfoContent = (
    <>
      <div className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-raised">
        {track?.artworkUrl ? (
          <img
            src={track.artworkUrl}
            alt={track.title}
            className="h-full w-full object-cover"
          />
        ) : (
          <Music2 className="h-5 w-5 text-muted" />
        )}
      </div>

      <div className="min-w-0 flex-1 text-left">
        <p className="truncate text-sm font-semibold text-fg">
          {track ? track.title : 'Nothing playing'}
        </p>
        <p className="truncate text-xs text-muted">
          {track ? track.artists.join(', ') : 'Select a track to start playback'}
        </p>
        {stream && (
          <div className="mt-1 flex flex-wrap items-center gap-1.5">
            <span className="rounded-md bg-accent/15 px-1.5 py-0.5 font-mono text-[10px] font-medium text-accent">
              {stream.resolverPluginId} · {stream.mimeType} · {stream.bitrate} kbps
            </span>
          </div>
        )}
      </div>
    </>
  );

  return (
    <footer className="border-t border-line bg-page px-3 py-2.5 md:px-5 md:py-3">
      <div className="mx-auto flex max-w-7xl flex-col gap-2.5 md:grid md:grid-cols-[1fr_1.4fr_1fr] md:items-center md:gap-4">
        {/* Track metadata & resolved stream badge */}
        <div className="flex min-w-0 items-center justify-between gap-3">
          {isMobileLayout ? (
            <button
              type="button"
              aria-label="Open now playing"
              onTouchStart={handleMiniTouchStart}
              onTouchMove={handleMiniTouchMove}
              onTouchEnd={handleMiniTouchEnd}
              onTouchCancel={handleMiniTouchCancel}
              onClick={() => {
                if (suppressOpenClickRef.current) {
                  suppressOpenClickRef.current = false;
                  return;
                }
                openNowPlaying();
              }}
              style={{
                transform:
                  swipeOffsetX !== 0 ? `translateX(${swipeOffsetX}px)` : undefined,
                transition: swipeOffsetX !== 0 ? 'none' : 'transform 180ms ease-out',
              }}
              className="flex min-w-0 flex-1 items-center gap-3 rounded-lg py-0.5 pr-1 text-left transition active:bg-panel"
            >
              {trackInfoContent}
              <ChevronUp className="h-4 w-4 shrink-0 text-muted" />
            </button>
          ) : (
            <button
              type="button"
              aria-label="Open full player"
              disabled={!track}
              onClick={openNowPlaying}
              className="flex min-w-0 items-center gap-3 rounded-xl text-left transition enabled:hover:bg-zinc-900"
            >
              {trackInfoContent}
            </button>
          )}

          {isMobileLayout && track && (
            <button
              type="button"
              aria-label="Open lyrics"
              onClick={() => void fetchLyrics(track)}
              className="rounded-lg p-2 text-muted hover:bg-raised hover:text-accent"
            >
              <MicVocal className="h-4 w-4" />
            </button>
          )}
        </div>

        {/* Transport & seek slider */}
        <div className="flex flex-col items-center gap-1.5">
          <div className="flex items-center gap-2 sm:gap-3">
            <button
              type="button"
              aria-label="Toggle shuffle"
              aria-pressed={playback.shuffle}
              onClick={() => void toggleShuffle()}
              className={`rounded-lg p-2 transition ${
                playback.shuffle
                  ? 'text-accent'
                  : 'text-muted hover:text-fg'
              }`}
            >
              <Shuffle className="h-4 w-4" />
            </button>

            <button
              type="button"
              aria-label="Previous track"
              onClick={() => {
                triggerHaptic('light');
                void prev();
              }}
              disabled={!track}
              className="rounded-lg p-2 text-fg transition hover:bg-raised disabled:opacity-40"
            >
              <SkipBack className="h-4 w-4 fill-current" />
            </button>

            <button
              type="button"
              aria-label={isPlaying ? 'Pause' : 'Play'}
              onClick={() => {
                triggerHaptic('medium');
                void togglePlayPause();
              }}
              disabled={!track && playback.queue.length === 0}
              className="flex h-10 w-10 items-center justify-center rounded-full bg-accent text-page transition disabled:opacity-40"
            >
              {isLoading ? (
                <Loader2 className="h-5 w-5 animate-spin" />
              ) : isPlaying ? (
                <Pause className="h-5 w-5 fill-current" />
              ) : (
                <Play className="h-5 w-5 translate-x-0.5 fill-current" />
              )}
            </button>

            <button
              type="button"
              aria-label="Next track"
              onClick={() => {
                triggerHaptic('light');
                void next();
              }}
              disabled={!track && playback.queue.length === 0}
              className="rounded-lg p-2 text-fg transition hover:bg-raised disabled:opacity-40"
            >
              <SkipForward className="h-4 w-4 fill-current" />
            </button>

            <button
              type="button"
              aria-label={`Repeat mode: ${playback.repeatMode}`}
              onClick={() => void cycleRepeatMode()}
              className={`rounded-lg p-2 transition ${
                playback.repeatMode !== 'off'
                  ? 'text-accent'
                  : 'text-muted hover:text-fg'
              }`}
            >
              {playback.repeatMode === 'one' ? (
                <Repeat1 className="h-4 w-4" />
              ) : (
                <Repeat className="h-4 w-4" />
              )}
            </button>
          </div>

          <div className="flex w-full items-center gap-2">
            <span className="w-10 text-right font-mono text-[11px] text-muted">
              {formatDurationMs(positionMs)}
            </span>
            <input
              type="range"
              aria-label="Seek playback position"
              min={0}
              max={durationMs || 100}
              value={durationMs ? positionMs : 0}
              disabled={!track || durationMs === 0}
              onChange={(e) => void seek(Number(e.target.value))}
              className="h-1.5 w-full cursor-pointer accent-accent disabled:cursor-not-allowed disabled:opacity-40"
            />
            <span className="w-10 font-mono text-[11px] text-muted">
              {formatDurationMs(durationMs)}
            </span>
          </div>
        </div>

        {/* Desktop like, lyrics & volume actions */}
        {!isMobileLayout && (
          <div className="flex items-center justify-end gap-2">
            {track && (
              <>
                <button
                  type="button"
                  aria-label={isLiked ? 'Unlike track' : 'Like track'}
                  aria-pressed={isLiked}
                  onClick={() => void toggleLike(track)}
                  className={`rounded-lg p-2 transition hover:bg-raised ${
                    isLiked ? 'text-rose-500' : 'text-muted hover:text-rose-400'
                  }`}
                >
                  <Heart className={`h-4 w-4 ${isLiked ? 'fill-current' : ''}`} />
                </button>

                <button
                  type="button"
                  aria-label="Open lyrics"
                  onClick={() => void fetchLyrics(track)}
                  className="rounded-lg p-2 text-muted transition hover:bg-raised hover:text-accent"
                >
                  <MicVocal className="h-4 w-4" />
                </button>
              </>
            )}

            <button
              type="button"
              aria-label={playback.volume === 0 ? 'Unmute' : 'Mute'}
              onClick={() => void changeVolume(playback.volume === 0 ? 0.8 : 0)}
              className="rounded-lg p-1.5 text-muted transition hover:text-fg"
            >
              {playback.volume === 0 ? (
                <VolumeX className="h-4 w-4" />
              ) : (
                <Volume2 className="h-4 w-4" />
              )}
            </button>

            <input
              type="range"
              aria-label="Volume"
              min={0}
              max={1}
              step={0.01}
              value={playback.volume}
              onChange={(e) => void changeVolume(Number(e.target.value))}
              className="h-1.5 w-24 cursor-pointer accent-accent"
            />
          </div>
        )}
      </div>
    </footer>
  );
}
