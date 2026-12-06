import {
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
import { rangeFill } from './ui';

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
      <div className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-md bg-raised ring-1 ring-line md:h-14 md:w-14">
        {track?.artworkUrl ? (
          <img src={track.artworkUrl} alt="" className="h-full w-full object-cover" />
        ) : (
          <Music2 className="h-5 w-5 text-muted" strokeWidth={1.5} />
        )}
      </div>
      <div className="min-w-0 flex-1 text-left">
        <p className="truncate text-sm font-medium text-fg">
          {track ? track.title : 'Nothing playing'}
        </p>
        <p className="truncate text-xs text-muted">
          {track ? track.artists.join(', ') : 'Pick a track to start'}
        </p>
        {stream && !isMobileLayout && (
          <p className="num mt-0.5 truncate text-[11px] text-muted">
            {stream.mimeType.replace('audio/', '')} · {stream.bitrate} kbps · {stream.resolverPluginId}
          </p>
        )}
      </div>
    </>
  );

  const playButton = (
    <button
      type="button"
      aria-label={isPlaying ? 'Pause' : 'Play'}
      onClick={() => {
        triggerHaptic('medium');
        void togglePlayPause();
      }}
      disabled={!track && playback.queue.length === 0}
      className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-accent text-page disabled:opacity-40"
    >
      {isLoading ? (
        <Loader2 className="h-5 w-5 animate-spin" />
      ) : isPlaying ? (
        <Pause className="h-5 w-5 fill-current" />
      ) : (
        <Play className="h-5 w-5 translate-x-0.5 fill-current" />
      )}
    </button>
  );

  const ctl = 'flex h-9 w-9 items-center justify-center rounded-lg transition-colors';

  /* Mobile: one slim row, progress as a hairline on top of the bar. */
  if (isMobileLayout) {
    return (
      <footer className="relative border-t border-line bg-panel">
        <div
          aria-hidden
          className="absolute inset-x-0 top-0 h-0.5 bg-line"
        >
          <div
            className="h-full bg-accent"
            style={{ width: `${durationMs ? (positionMs / durationMs) * 100 : 0}%` }}
          />
        </div>
        <div className="flex items-center gap-1 px-3 py-2">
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
              transform: swipeOffsetX !== 0 ? `translateX(${swipeOffsetX}px)` : undefined,
              transition: swipeOffsetX !== 0 ? 'none' : 'transform 180ms ease-out',
            }}
            className="flex min-w-0 flex-1 items-center gap-3 text-left"
          >
            {trackInfoContent}
          </button>
          {track && (
            <button
              type="button"
              aria-label="Open lyrics"
              onClick={() => void fetchLyrics(track)}
              className={`${ctl} text-muted hover:text-fg`}
            >
              <MicVocal className="h-4 w-4" strokeWidth={1.5} />
            </button>
          )}
          {playButton}
          <button
            type="button"
            aria-label="Next track"
            onClick={() => {
              triggerHaptic('light');
              void next();
            }}
            disabled={!track && playback.queue.length === 0}
            className={`${ctl} text-fg disabled:opacity-40`}
          >
            <SkipForward className="h-5 w-5 fill-current" />
          </button>
        </div>
      </footer>
    );
  }

  return (
    <footer className="border-t border-line bg-panel px-5 py-3">
      <div className="mx-auto grid max-w-[1600px] grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)_minmax(0,1fr)] items-center gap-6">
        {/* Track */}
        <div className="flex min-w-0 items-center gap-1">
          <button
            type="button"
            aria-label="Open full player"
            disabled={!track}
            onClick={openNowPlaying}
            className="flex min-w-0 flex-1 items-center gap-3 rounded-lg p-1 text-left enabled:hover:bg-hover"
          >
            {trackInfoContent}
          </button>
          {track && (
            <button
              type="button"
              aria-label={isLiked ? 'Unlike track' : 'Like track'}
              aria-pressed={isLiked}
              onClick={() => void toggleLike(track)}
              className={`${ctl} ${isLiked ? 'text-accent' : 'text-muted hover:text-fg'}`}
            >
              <Heart className={`h-4 w-4 ${isLiked ? 'fill-current' : ''}`} strokeWidth={1.5} />
            </button>
          )}
        </div>

        {/* Transport + scrubber */}
        <div className="flex flex-col items-center gap-1">
          <div className="flex items-center gap-2">
            <button
              type="button"
              aria-label="Toggle shuffle"
              aria-pressed={playback.shuffle}
              onClick={() => void toggleShuffle()}
              className={`${ctl} ${playback.shuffle ? 'text-accent' : 'text-muted hover:text-fg'}`}
            >
              <Shuffle className="h-4 w-4" strokeWidth={1.5} />
            </button>
            <button
              type="button"
              aria-label="Previous track"
              onClick={() => {
                triggerHaptic('light');
                void prev();
              }}
              disabled={!track}
              className={`${ctl} text-fg hover:bg-hover disabled:opacity-40`}
            >
              <SkipBack className="h-4 w-4 fill-current" />
            </button>
            {playButton}
            <button
              type="button"
              aria-label="Next track"
              onClick={() => {
                triggerHaptic('light');
                void next();
              }}
              disabled={!track && playback.queue.length === 0}
              className={`${ctl} text-fg hover:bg-hover disabled:opacity-40`}
            >
              <SkipForward className="h-4 w-4 fill-current" />
            </button>
            <button
              type="button"
              aria-label={`Repeat mode: ${playback.repeatMode}`}
              onClick={() => void cycleRepeatMode()}
              className={`${ctl} ${playback.repeatMode !== 'off' ? 'text-accent' : 'text-muted hover:text-fg'}`}
            >
              {playback.repeatMode === 'one' ? (
                <Repeat1 className="h-4 w-4" strokeWidth={1.5} />
              ) : (
                <Repeat className="h-4 w-4" strokeWidth={1.5} />
              )}
            </button>
          </div>

          <div className="flex w-full max-w-xl items-center gap-3">
            <span className="num w-10 text-right text-xs text-muted">{formatDurationMs(positionMs)}</span>
            <input
              type="range"
              aria-label="Seek playback position"
              min={0}
              max={durationMs || 100}
              value={durationMs ? positionMs : 0}
              style={rangeFill(durationMs ? positionMs : 0, durationMs || 100)}
              disabled={!track || durationMs === 0}
              onChange={(e) => void seek(Number(e.target.value))}
              className="w-full"
            />
            <span className="num w-10 text-xs text-muted">{formatDurationMs(durationMs)}</span>
          </div>
        </div>

        {/* Lyrics + volume */}
        <div className="flex items-center justify-end gap-1">
          {track && (
            <button
              type="button"
              aria-label="Open lyrics"
              onClick={() => void fetchLyrics(track)}
              className={`${ctl} text-muted hover:bg-hover hover:text-fg`}
            >
              <MicVocal className="h-4 w-4" strokeWidth={1.5} />
            </button>
          )}
          <button
            type="button"
            aria-label={playback.volume === 0 ? 'Unmute' : 'Mute'}
            onClick={() => void changeVolume(playback.volume === 0 ? 0.8 : 0)}
            className={`${ctl} text-muted hover:text-fg`}
          >
            {playback.volume === 0 ? (
              <VolumeX className="h-4 w-4" strokeWidth={1.5} />
            ) : (
              <Volume2 className="h-4 w-4" strokeWidth={1.5} />
            )}
          </button>
          <input
            type="range"
            aria-label="Volume"
            min={0}
            max={1}
            step={0.01}
            value={playback.volume}
            style={rangeFill(playback.volume, 1)}
            onChange={(e) => void changeVolume(Number(e.target.value))}
            className="w-28"
          />
        </div>
      </div>
    </footer>
  );
}
