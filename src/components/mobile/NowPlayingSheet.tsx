import {
  CheckCircle2,
  ChevronDown,
  Download,
  Heart,
  Loader2,
  Moon,
  Music2,
  Pause,
  Play,
  Repeat,
  Repeat1,
  RotateCcw,
  RotateCw,
  Shuffle,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { type TouchEvent, useEffect, useMemo, useRef, useState } from 'react';
import { useDownloadStore } from '../../stores/useDownloadStore';
import { useLibraryStore } from '../../stores/useLibraryStore';
import { usePlayerStore } from '../../stores/usePlayerStore';
import { useSettingsStore } from '../../stores/useSettingsStore';
import { mediaKey } from '../../stores/utils';
import type { SleepTimerMode, SleepTimerState } from '../../types';
import { triggerHaptic } from '../../utils/haptics';
import { extractDominantColors, type ExtractedPalette } from '../../utils/palette';
import { formatDurationMs } from '../shared/format';
import { rangeFill } from '../shared/ui';
import { QueuePanel } from '../shared/QueuePanel';
import { useToastStore } from '../../stores/useToastStore';
import { canPlayMuxedVideo, SongVideoToggle, VideoSurface } from '../shared/TrackVideo';

type NowPlayingTab = 'player' | 'lyrics' | 'queue';

const SHEET_TABS: { id: NowPlayingTab; label: string }[] = [
  { id: 'player', label: 'Player' },
  { id: 'lyrics', label: 'Lyrics' },
  { id: 'queue', label: 'Queue' },
];

const PLAYBACK_SPEEDS = [0.75, 1, 1.25, 1.5, 2] as const;

const SLEEP_TIMER_OPTIONS: { label: string; mode: SleepTimerMode }[] = [
  { label: '15 min', mode: { minutes: 15 } },
  { label: '30 min', mode: { minutes: 30 } },
  { label: '45 min', mode: { minutes: 45 } },
  { label: '60 min', mode: { minutes: 60 } },
  { label: 'End of track', mode: 'endOfTrack' },
  { label: 'Off', mode: 'off' },
];

const SWIPE_DISMISS_THRESHOLD_PX = 85;

const DEFAULT_PALETTE: ExtractedPalette = {
  primary: 'rgb(24, 24, 27)',
  secondary: 'rgb(20, 20, 22)',
};

function isSameSleepMode(a: SleepTimerMode, b: SleepTimerMode): boolean {
  if (a === b) {
    return true;
  }
  if (typeof a === 'object' && typeof b === 'object') {
    return a.minutes === b.minutes;
  }
  return false;
}

function formatSleepBadge(timer: SleepTimerState): string | null {
  if (timer.mode === 'off') {
    return null;
  }
  if (timer.mode === 'endOfTrack') {
    return 'EoT';
  }
  if (typeof timer.remainingSeconds === 'number' && timer.remainingSeconds > 0) {
    const mins = Math.floor(timer.remainingSeconds / 60);
    const secs = timer.remainingSeconds % 60;
    if (mins >= 10) {
      return `${mins}m`;
    }
    return `${mins}:${secs.toString().padStart(2, '0')}`;
  }
  return `${timer.mode.minutes}m`;
}

function formatRemainingCountdown(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

interface VerticalSwipeMeta {
  startX: number;
  startY: number;
  lastDy: number;
  dragging: boolean;
}

/** Full-screen mobile Now Playing sheet with dynamic gradient, gestures, sleep timer, speed, lyrics, and queue. */
export function NowPlayingSheet() {
  const nowPlayingOpen = usePlayerStore((s) => s.nowPlayingOpen);
  const closeNowPlaying = usePlayerStore((s) => s.closeNowPlaying);
  const playback = usePlayerStore((s) => s.playback);
  const togglePlayPause = usePlayerStore((s) => s.togglePlayPause);
  const next = usePlayerStore((s) => s.next);
  const prev = usePlayerStore((s) => s.prev);
  const seek = usePlayerStore((s) => s.seek);
  const changeVolume = usePlayerStore((s) => s.changeVolume);
  const toggleShuffle = usePlayerStore((s) => s.toggleShuffle);
  const cycleRepeatMode = usePlayerStore((s) => s.cycleRepeatMode);
  const lyrics = usePlayerStore((s) => s.lyrics);
  const lyricsLoading = usePlayerStore((s) => s.lyricsLoading);
  const fetchLyrics = usePlayerStore((s) => s.fetchLyrics);
  const sleepTimer = usePlayerStore((s) => s.sleepTimer);

  const playbackSpeed = useSettingsStore((s) => s.playbackSpeed);

  const track = playback.currentTrack;
  const stream = playback.currentStream;

  const isLiked = useLibraryStore((s) =>
    track ? Boolean(s.likedIds[mediaKey(track.pluginId, track.id)]) : false,
  );
  const toggleLike = useLibraryStore((s) => s.toggleLike);

  const downloadItem = useDownloadStore((s) =>
    track ? s.downloadsByKey[mediaKey(track.pluginId, track.id)] : undefined,
  );
  const downloadTrack = useDownloadStore((s) => s.downloadTrack);
  const cancelDownload = useDownloadStore((s) => s.cancelDownload);

  const [activeTab, setActiveTab] = useState<NowPlayingTab>('player');
  const [sleepTimerOpen, setSleepTimerOpen] = useState(false);
  const [palette, setPalette] = useState<ExtractedPalette>(DEFAULT_PALETTE);
  const [dragOffsetY, setDragOffsetY] = useState(0);
  const [viewMode, setViewMode] = useState<'song' | 'video'>('song');
  const canShowVideo = track?.pluginId === 'ytmusic';
  const showToast = useToastStore((s) => s.showToast);
  const changeViewMode = (m: 'song' | 'video') => {
    if (m === 'video' && !canPlayMuxedVideo()) {
      showToast('Video is not supported by this system (missing H.264 codec). Audio keeps playing.');
      return;
    }
    setViewMode(m);
  };

  const lastRequestedTrackIdRef = useRef<string | null>(null);
  const bodyScrollRef = useRef<HTMLDivElement>(null);
  const swipeRef = useRef<VerticalSwipeMeta | null>(null);
  const lyricLineRefs = useRef<Record<number, HTMLButtonElement | null>>({});

  const durationMs = playback.durationMs || track?.durationMs || 0;
  const positionMs = Math.min(playback.positionMs, durationMs || playback.positionMs);
  const isPlaying = playback.status === 'playing';
  const isLoading = playback.status === 'loading';
  const sleepBadge = formatSleepBadge(sleepTimer);

  // Extract dynamic ambient gradient colors whenever track artwork/title changes.
  useEffect(() => {
    let cancelled = false;
    void extractDominantColors(track?.artworkUrl, track?.title).then((nextPalette) => {
      if (!cancelled) {
        setPalette(nextPalette);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [track?.artworkUrl, track?.title]);

  // Reset transient modal/gesture state when sheet closes.
  useEffect(() => {
    if (!nowPlayingOpen) {
      lastRequestedTrackIdRef.current = null;
      swipeRef.current = null;
      setDragOffsetY(0);
      setSleepTimerOpen(false);
    }
  }, [nowPlayingOpen]);

  // Fetch lyrics lazily when switching to Lyrics tab.
  useEffect(() => {
    if (!nowPlayingOpen) {
      return;
    }
    if (activeTab !== 'lyrics' || !track || lyricsLoading) {
      return;
    }
    if (lyrics?.trackId === track.id || lastRequestedTrackIdRef.current === track.id) {
      return;
    }
    lastRequestedTrackIdRef.current = track.id;
    void fetchLyrics(track, false);
  }, [nowPlayingOpen, activeTab, track, lyrics, lyricsLoading, fetchLyrics]);

  // Handle Android hardware back button while modal/sheet is open.
  useEffect(() => {
    if (!nowPlayingOpen) {
      return;
    }
    const handleBack = (event: Event) => {
      event.preventDefault();
      if (sleepTimerOpen) {
        setSleepTimerOpen(false);
      } else {
        closeNowPlaying();
      }
    };
    window.addEventListener('agmusic:back', handleBack);
    return () => window.removeEventListener('agmusic:back', handleBack);
  }, [nowPlayingOpen, sleepTimerOpen, closeNowPlaying]);

  const activeLyricIndex = useMemo(() => {
    if (!track || !lyrics || lyrics.trackId !== track.id || !lyrics.synced) {
      return -1;
    }
    for (let idx = 0; idx < lyrics.lines.length; idx++) {
      const line = lyrics.lines[idx];
      const nextLine = lyrics.lines[idx + 1];
      if (
        playback.positionMs >= line.timeMs &&
        (!nextLine || playback.positionMs < nextLine.timeMs)
      ) {
        return idx;
      }
    }
    return -1;
  }, [track, lyrics, playback.positionMs]);

  // Smoothly auto-scroll active synced lyric line to center.
  useEffect(() => {
    if (!nowPlayingOpen || activeTab !== 'lyrics' || activeLyricIndex < 0) {
      return;
    }
    const activeButton = lyricLineRefs.current[activeLyricIndex];
    if (activeButton && typeof activeButton.scrollIntoView === 'function') {
      activeButton.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [nowPlayingOpen, activeTab, activeLyricIndex]);

  function handleSwipeStart(e: TouchEvent<HTMLElement>): void {
    if (e.touches.length !== 1) {
      return;
    }
    const target = e.target;
    if (
      target instanceof HTMLElement &&
      target.closest('input, textarea, select, [data-no-sheet-swipe="true"]')
    ) {
      return;
    }
    if (bodyScrollRef.current && bodyScrollRef.current.scrollTop > 0) {
      return;
    }
    swipeRef.current = {
      startX: e.touches[0].clientX,
      startY: e.touches[0].clientY,
      lastDy: 0,
      dragging: false,
    };
  }

  function handleSwipeMove(e: TouchEvent<HTMLElement>): void {
    const meta = swipeRef.current;
    if (!meta || e.touches.length !== 1) {
      return;
    }
    const dx = e.touches[0].clientX - meta.startX;
    const dy = e.touches[0].clientY - meta.startY;

    if (!meta.dragging) {
      if (Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy)) {
        swipeRef.current = null;
        setDragOffsetY(0);
        return;
      }
      if (dy > 10 && dy > Math.abs(dx) * 1.2) {
        meta.dragging = true;
      }
    }

    if (meta.dragging) {
      meta.lastDy = dy;
      setDragOffsetY(Math.max(0, Math.min(260, dy)));
    }
  }

  function handleSwipeEnd(): void {
    const meta = swipeRef.current;
    swipeRef.current = null;
    setDragOffsetY(0);

    if (meta?.dragging && meta.lastDy > SWIPE_DISMISS_THRESHOLD_PX) {
      closeNowPlaying();
    }
  }

  function handleSwipeCancel(): void {
    swipeRef.current = null;
    setDragOffsetY(0);
  }

  function renderDownloadButton() {
    if (!track) {
      return null;
    }
    const status = downloadItem?.status;
    if (status === 'queued' || status === 'downloading') {
      const progress =
        downloadItem && downloadItem.bytesTotal > 0
          ? Math.round((downloadItem.bytesDownloaded / downloadItem.bytesTotal) * 100)
          : null;
      return (
        <button
          type="button"
          aria-label="Cancel download"
          onClick={() => void cancelDownload(track.pluginId, track.id)}
          className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-hover px-2.5 text-xs font-medium text-accent transition hover:bg-hover"
        >
          <Loader2 className="h-4 w-4 animate-spin" />
          {progress !== null && <span>{progress}%</span>}
        </button>
      );
    }

    if (status === 'completed') {
      return (
        <span
          role="status"
          aria-label="Downloaded for offline playback"
          className="inline-flex h-10 w-10 items-center justify-center rounded-lg bg-raised text-fg"
        >
          <CheckCircle2 className="h-5 w-5" />
        </span>
      );
    }

    return (
      <button
        type="button"
        aria-label="Download track"
        onClick={() => void downloadTrack(track)}
        className="flex h-10 w-10 items-center justify-center rounded-lg text-muted transition hover:bg-hover hover:text-fg active:bg-hover"
      >
        <Download className="h-5 w-5" />
      </button>
    );
  }

  if (!nowPlayingOpen) {
    return null;
  }

  return (
    <div
      role="dialog"
      aria-label="Now Playing"
      style={{
        backgroundImage: `linear-gradient(180deg, color-mix(in srgb, ${palette.primary} 16%, var(--color-page)) 0%, var(--color-page) 62%)`,
        transform: dragOffsetY > 0 ? `translateY(${dragOffsetY}px)` : undefined,
        transition: dragOffsetY > 0 ? 'none' : 'transform 200ms ease-out',
      }}
      className="fixed inset-0 z-50 flex flex-col bg-page text-fg pt-safe pb-safe"
    >
      {/* Header with swipe-down handle */}
      <header
        onTouchStart={handleSwipeStart}
        onTouchMove={handleSwipeMove}
        onTouchEnd={handleSwipeEnd}
        onTouchCancel={handleSwipeCancel}
        className="flex items-center justify-between gap-2 px-4 py-3"
      >
        <button
          type="button"
          aria-label="Collapse now playing"
          onClick={closeNowPlaying}
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-fg transition hover:bg-hover active:bg-hover"
        >
          <ChevronDown className="h-6 w-6" />
        </button>

        <div className="min-w-0 flex-1 text-center">
          <div className="mx-auto mb-1 h-1 w-8 rounded-full bg-white/25" aria-hidden="true" />
          <h2 className="text-sm font-medium text-fg">Now playing</h2>
          {stream && (
            <p className="num truncate text-[11px] text-muted">
              {stream.mimeType.replace('audio/', '')} · {stream.bitrate} kbps · {stream.resolverPluginId}
            </p>
          )}
        </div>

        <button
          type="button"
          aria-label="Sleep timer"
          onClick={() => setSleepTimerOpen(true)}
          className={`relative flex h-10 shrink-0 items-center justify-center gap-1 rounded-lg px-2.5 text-xs font-medium transition ${
            sleepTimer.mode !== 'off'
              ? 'text-accent'
              : 'text-fg hover:bg-hover active:bg-hover'
          }`}
        >
          <Moon className="h-4 w-4" />
          {sleepBadge && <span className="num text-[11px]">{sleepBadge}</span>}
        </button>
      </header>

      {/* Section tabs: quiet text with an accent rule under the selected one */}
      <div className="border-b border-line px-4">
        <div
          role="tablist"
          aria-label="Now playing sections"
          className="mx-auto flex max-w-md justify-center gap-2"
        >
          {SHEET_TABS.map((tab) => {
            const selected = activeTab === tab.id;
            const label =
              tab.id === 'queue' && playback.queue.length > 0
                ? `${tab.label} ${playback.queue.length}`
                : tab.label;

            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => setActiveTab(tab.id)}
                className={`num relative h-11 flex-1 text-sm font-medium transition-colors ${
                  selected ? 'text-fg' : 'text-muted hover:text-fg'
                }`}
              >
                {label}
                {selected && (
                  <span className="absolute inset-x-4 bottom-0 h-0.5 rounded-full bg-accent" />
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Body */}
      <div ref={bodyScrollRef} className="flex-1 overflow-y-auto px-5 py-4">
        {activeTab === 'player' && (
          <div className="mx-auto flex h-full max-w-md flex-col justify-between gap-6 lg:grid lg:max-w-5xl lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)] lg:content-center lg:items-center lg:gap-x-20 lg:gap-y-8 [&>*:not(:first-child)]:lg:col-start-2 [&>*:first-child]:lg:col-start-1 [&>*:first-child]:lg:row-span-4 [&>*:first-child]:lg:row-start-1">
            {/* Upper swipe-down region: Artwork & Track Metadata */}
            <div
              onTouchStart={handleSwipeStart}
              onTouchMove={handleSwipeMove}
              onTouchEnd={handleSwipeEnd}
              onTouchCancel={handleSwipeCancel}
              className="space-y-4"
            >
              {canShowVideo && <SongVideoToggle mode={viewMode} onChange={changeViewMode} />}

              {/* Artwork, or the muted music video slaved to the audio clock */}
              {canShowVideo && viewMode === 'video' ? (
                <VideoSurface videoId={track.id} />
              ) : (
              <div className="mx-auto flex aspect-square w-full max-w-[320px] items-center justify-center overflow-hidden rounded-xl bg-raised ring-1 ring-line lg:max-w-[460px]">
                {track?.artworkUrl ? (
                  <img
                    src={track.artworkUrl}
                    alt={track.title}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <Music2 className="h-16 w-16 text-muted" strokeWidth={1.5} />
                )}
              </div>
              )}

              {/* Track metadata + Like & Download actions */}
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0 flex-1 space-y-0.5 text-left">
                  <h3 className="t-title truncate text-2xl text-fg">
                    {track ? track.title : 'Nothing playing'}
                  </h3>
                  <p className="truncate text-sm text-fg-2">
                    {track
                      ? track.artists.join(', ')
                      : 'Select a track to start playback'}
                  </p>
                  {track?.album && (
                    <p className="truncate text-xs text-muted">{track.album}</p>
                  )}
                </div>

                {track && (
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      aria-label={isLiked ? 'Unlike track' : 'Like track'}
                      aria-pressed={isLiked}
                      onClick={() => {
                        triggerHaptic('light');
                        void toggleLike(track);
                      }}
                      className={`flex h-10 w-10 items-center justify-center rounded-lg transition hover:bg-hover active:bg-hover ${
                        isLiked ? 'text-accent' : 'text-fg-2'
                      }`}
                    >
                      <Heart className={`h-5 w-5 ${isLiked ? 'fill-current' : ''}`} />
                    </button>

                    {renderDownloadButton()}
                  </div>
                )}
              </div>
            </div>

            {/* Seek bar + quick -10s / +10s skip */}
            <div className="space-y-1.5">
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
              <div className="num flex items-center justify-between text-xs text-muted">
                <span>{formatDurationMs(positionMs)}</span>
                <div className="flex items-center gap-2 font-sans">
                  <button
                    type="button"
                    aria-label="Skip back 10 seconds"
                    disabled={!track || durationMs === 0}
                    onClick={() => {
                      triggerHaptic('light');
                      void seek(Math.max(0, positionMs - 10_000));
                    }}
                    className="inline-flex h-8 items-center gap-1 rounded-md px-2 text-xs text-fg-2 hover:bg-hover hover:text-fg disabled:opacity-40"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    <span>-10s</span>
                  </button>
                  <button
                    type="button"
                    aria-label="Skip forward 10 seconds"
                    disabled={!track || durationMs === 0}
                    onClick={() => {
                      triggerHaptic('light');
                      const target = durationMs
                        ? Math.min(durationMs, positionMs + 10_000)
                        : positionMs + 10_000;
                      void seek(target);
                    }}
                    className="inline-flex h-8 items-center gap-1 rounded-md px-2 text-xs text-fg-2 hover:bg-hover hover:text-fg disabled:opacity-40"
                  >
                    <span>+10s</span>
                    <RotateCw className="h-3.5 w-3.5" />
                  </button>
                </div>
                <span>{formatDurationMs(durationMs)}</span>
              </div>
            </div>

            {/* Touch-friendly transport controls */}
            <div className="flex items-center justify-between gap-2 lg:justify-center lg:gap-6">
              <button
                type="button"
                aria-label="Toggle shuffle"
                aria-pressed={playback.shuffle}
                onClick={() => {
                  triggerHaptic('light');
                  void toggleShuffle();
                }}
                className={`flex h-12 w-12 items-center justify-center rounded-lg transition ${
                  playback.shuffle
                    ? 'text-accent'
                    : 'text-muted hover:bg-hover hover:text-fg'
                }`}
              >
                <Shuffle className="h-5 w-5" />
              </button>

              <button
                type="button"
                aria-label="Previous track"
                onClick={() => {
                  triggerHaptic('light');
                  void prev();
                }}
                disabled={!track}
                className="flex h-12 w-12 items-center justify-center rounded-lg text-fg transition hover:bg-hover active:bg-hover disabled:opacity-40"
              >
                <SkipBack className="h-6 w-6 fill-current" />
              </button>

              <button
                type="button"
                aria-label={isPlaying ? 'Pause' : 'Play'}
                onClick={() => {
                  triggerHaptic('medium');
                  void togglePlayPause();
                }}
                disabled={!track && playback.queue.length === 0}
                className="flex h-16 w-16 items-center justify-center rounded-full bg-accent text-page transition active:scale-95 disabled:opacity-40"
              >
                {isLoading ? (
                  <Loader2 className="h-7 w-7 animate-spin" />
                ) : isPlaying ? (
                  <Pause className="h-7 w-7 fill-current" />
                ) : (
                  <Play className="h-7 w-7 translate-x-0.5 fill-current" />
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
                className="flex h-12 w-12 items-center justify-center rounded-lg text-fg transition hover:bg-hover active:bg-hover disabled:opacity-40"
              >
                <SkipForward className="h-6 w-6 fill-current" />
              </button>

              <button
                type="button"
                aria-label={`Repeat mode: ${playback.repeatMode}`}
                onClick={() => {
                  triggerHaptic('light');
                  void cycleRepeatMode();
                }}
                className={`flex h-12 w-12 items-center justify-center rounded-lg transition ${
                  playback.repeatMode !== 'off'
                    ? 'text-accent'
                    : 'text-muted hover:bg-hover hover:text-fg'
                }`}
              >
                {playback.repeatMode === 'one' ? (
                  <Repeat1 className="h-5 w-5" />
                ) : (
                  <Repeat className="h-5 w-5" />
                )}
              </button>
            </div>

            {/* Volume & Playback Speed */}
            <div className="space-y-3 pb-1">
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  aria-label={playback.volume === 0 ? 'Unmute' : 'Mute'}
                  onClick={() => void changeVolume(playback.volume === 0 ? 0.8 : 0)}
                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-muted transition hover:bg-hover hover:text-fg"
                >
                  {playback.volume === 0 ? (
                    <VolumeX className="h-5 w-5" />
                  ) : (
                    <Volume2 className="h-5 w-5" />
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
                  className="w-full"
                />
              </div>

              <div
                role="group"
                aria-label="Playback speed"
                className="flex items-center justify-between gap-0.5 rounded-xl border border-line bg-panel p-0.5"
              >
                {PLAYBACK_SPEEDS.map((speed) => {
                  const active = Math.abs(playbackSpeed - speed) < 0.01;
                  return (
                    <button
                      key={speed}
                      type="button"
                      aria-pressed={active}
                      onClick={() =>
                        void useSettingsStore.getState().setPlaybackSpeed(speed)
                      }
                      className={`num flex-1 rounded-md py-1.5 text-xs font-medium transition-colors ${
                        active
                          ? 'bg-raised text-fg'
                          : 'text-muted hover:bg-hover hover:text-fg'
                      }`}
                    >
                      {speed}x
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        {activeTab === 'lyrics' && (
          <div className="mx-auto max-w-lg">
            {!track ? (
              <p className="py-12 text-center text-sm text-muted">
                Play a track to view lyrics.
              </p>
            ) : lyricsLoading ? (
              <p className="py-12 text-center text-sm text-muted">
                Loading lyrics
              </p>
            ) : !lyrics || lyrics.trackId !== track.id ? (
              <p className="py-12 text-center text-sm text-muted">
                No lyrics were returned by enabled lyrics plugins.
              </p>
            ) : lyrics.synced && lyrics.lines.length > 0 ? (
              <div className="space-y-3">
                <p className="text-xs text-muted">
                  Source: {lyrics.source} · Synced, tap a line to seek
                </p>
                <ul className="space-y-2">
                  {lyrics.lines.map((line, idx) => {
                    const isActive = idx === activeLyricIndex;

                    return (
                      <li key={`${line.timeMs}-${idx}`}>
                        <button
                          ref={(el) => {
                            lyricLineRefs.current[idx] = el;
                          }}
                          type="button"
                          aria-current={isActive ? 'true' : undefined}
                          onClick={() => void seek(line.timeMs)}
                          className={`w-full rounded-lg px-3 py-2 text-left transition-colors ${
                            isActive
                              ? 'text-fg'
                              : 'text-muted hover:text-fg-2'
                          }`}
                        >
                          <div className="flex items-baseline justify-between gap-2">
                            <span
                              className={`text-lg ${
                                isActive ? 'font-medium' : ''
                              }`}
                            >
                              {line.text}
                            </span>
                            <span className="num shrink-0 text-[11px] text-muted">
                              {formatDurationMs(line.timeMs)}
                            </span>
                          </div>
                          {line.translation && (
                            <p className="mt-0.5 text-xs text-muted">
                              {line.translation}
                            </p>
                          )}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : (
              <div className="space-y-3">
                <p className="text-xs text-muted">
                  Source: {lyrics.source} · Plain text
                </p>
                <pre className="whitespace-pre-wrap font-sans text-sm leading-relaxed text-fg">
                  {lyrics.plainText || 'Lyrics content is empty.'}
                </pre>
              </div>
            )}
          </div>
        )}

        {activeTab === 'queue' && (
          <div className="mx-auto max-w-lg">
            <QueuePanel />
          </div>
        )}
      </div>

      {/* Sleep Timer Modal */}
      {sleepTimerOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Sleep timer"
          onClick={() => setSleepTimerOpen(false)}
          className="fixed inset-0 z-60 flex items-end justify-center bg-page/80 p-4 sm:items-center"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-xl border border-line bg-panel p-5 text-fg"
          >
            <div className="mb-4 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Moon className="h-5 w-5 text-muted" strokeWidth={1.5} />
                <h3 className="t-title text-lg">Sleep timer</h3>
              </div>
              <button
                type="button"
                aria-label="Close sleep timer"
                onClick={() => setSleepTimerOpen(false)}
                className="flex h-8 w-8 items-center justify-center rounded-lg text-muted hover:bg-hover hover:text-fg"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {sleepTimer.mode !== 'off' && (
              <p className="mb-3 rounded-lg border border-line px-3 py-2 text-xs text-fg-2">
                {sleepTimer.mode === 'endOfTrack'
                  ? 'Playback will pause at the end of the current track.'
                  : typeof sleepTimer.remainingSeconds === 'number'
                    ? `Time remaining: ${formatRemainingCountdown(sleepTimer.remainingSeconds)}`
                    : `Timer set for ${sleepTimer.mode.minutes} minutes.`}
              </p>
            )}

            <div className="grid grid-cols-2 gap-2">
              {SLEEP_TIMER_OPTIONS.map((option) => {
                const active = isSameSleepMode(sleepTimer.mode, option.mode);
                return (
                  <button
                    key={option.label}
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      void usePlayerStore.getState().setSleepTimer(option.mode);
                      setSleepTimerOpen(false);
                    }}
                    className={`rounded-lg border px-3 py-2.5 text-sm font-medium transition ${
                      active
                        ? 'border-line-strong bg-raised text-fg'
                        : 'border-line text-fg-2 hover:bg-hover'
                    }`}
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
