import {
  Check,
  CheckCircle2,
  ChevronDown,
  Download,
  Heart,
  ListMusic,
  Loader2,
  MicVocal,
  Moon,
  MoreHorizontal,
  Music2,
  Pause,
  Play,
  RefreshCw,
  Repeat,
  Repeat1,
  RotateCcw,
  RotateCw,
  ScrollText,
  Shuffle,
  SkipBack,
  SkipForward,
  Speaker,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { type TouchEvent, useEffect, useMemo, useRef, useState } from 'react';
import { isTauriRuntime } from '../../services/tauri';
import { useDownloadStore } from '../../stores/useDownloadStore';
import { useLibraryStore } from '../../stores/useLibraryStore';
import { useNavigationStore } from '../../stores/useNavigationStore';
import { usePlayerStore } from '../../stores/usePlayerStore';
import { useSettingsStore } from '../../stores/useSettingsStore';
import { mediaKey } from '../../stores/utils';
import type { SleepTimerMode, SleepTimerState } from '../../types';
import {
  applyArtworkAmbientCssVar,
  extractArtworkColor,
} from '../../utils/extractArtworkColor';
import { triggerHaptic } from '../../utils/haptics';
import { formatDurationMs, formatStreamQualityBadge } from '../shared/format';
import { PlaybackLogsModal } from '../shared/PlaybackLogsModal';
import { QueuePanel } from '../shared/QueuePanel';
import { VideoStage } from '../shared/VideoStage';
import { Art } from '../shared/Art';

type DrawerTab = 'none' | 'lyrics' | 'queue';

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

/**
 * Full-screen mobile Now Playing sheet in Obsidian Warm Charcoal & Gold:
 * - Top chevron + segmented Song | Video pill + menu button
 * - Square artwork or live VideoStage with warm matte `--art-ambient-rgb` backdrop tint
 * - Title, artist, heart, bitrate badge, thin brushed-gold scrubber, warm ivory Play/Pause circle
 * - Bottom Lyrics / Queue drawer switcher
 */
export function NowPlayingSheet() {
  const nowPlayingOpen = usePlayerStore((s) => s.nowPlayingOpen);
  const closeNowPlaying = usePlayerStore((s) => s.closeNowPlaying);
  const playback = usePlayerStore((s) => s.playback);
  const mediaMode = usePlayerStore((s) => s.mediaMode);
  const setMediaMode = usePlayerStore((s) => s.setMediaMode);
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
  const audioDevices = useSettingsStore((s) => s.audioDevices);
  const loadAudioOutputDevices = useSettingsStore(
    (s) => s.loadAudioOutputDevices,
  );
  const selectAudioOutputDevice = useSettingsStore(
    (s) => s.selectAudioOutputDevice,
  );
  const openContextMenu = useNavigationStore((s) => s.openContextMenu);

  const inTauri = isTauriRuntime();
  const track = playback.currentTrack;
  const stream = playback.currentStream;
  const qualityBadge = formatStreamQualityBadge(stream);

  const isLiked = useLibraryStore((s) =>
    track ? Boolean(s.likedIds[mediaKey(track.pluginId, track.id)]) : false,
  );
  const toggleLike = useLibraryStore((s) => s.toggleLike);

  const downloadItem = useDownloadStore((s) =>
    track ? s.downloadsByKey[mediaKey(track.pluginId, track.id)] : undefined,
  );
  const downloadTrack = useDownloadStore((s) => s.downloadTrack);
  const cancelDownload = useDownloadStore((s) => s.cancelDownload);

  const [drawerTab, setDrawerTab] = useState<DrawerTab>('none');
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [logsOpen, setLogsOpen] = useState(false);
  const [devicesLoading, setDevicesLoading] = useState(false);
  const [ambientRgb, setAmbientRgb] = useState<string>('44, 38, 28');
  const [dragOffsetY, setDragOffsetY] = useState(0);

  const lastRequestedTrackIdRef = useRef<string | null>(null);
  const bodyScrollRef = useRef<HTMLDivElement>(null);
  const swipeRef = useRef<VerticalSwipeMeta | null>(null);
  const lyricLineRefs = useRef<Record<number, HTMLButtonElement | null>>({});

  const durationMs = playback.durationMs || track?.durationMs || 0;
  const positionMs = Math.min(playback.positionMs, durationMs || playback.positionMs);
  const progressPct =
    durationMs > 0 ? Math.min(100, Math.max(0, (positionMs / durationMs) * 100)) : 0;
  const volumePct = Math.min(100, Math.max(0, playback.volume * 100));
  const isPlaying = playback.status === 'playing';
  const isLoading = playback.status === 'loading';
  const sleepBadge = formatSleepBadge(sleepTimer);

  // Extract warm muted dominant RGB triplet for `--art-ambient-rgb` behind active artwork only.
  useEffect(() => {
    let cancelled = false;
    void extractArtworkColor(track?.artworkUrl, track?.title).then((rgb) => {
      if (!cancelled) {
        setAmbientRgb(rgb);
        applyArtworkAmbientCssVar(rgb);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [track?.artworkUrl, track?.title]);

  useEffect(() => {
    if (!nowPlayingOpen) {
      lastRequestedTrackIdRef.current = null;
      swipeRef.current = null;
      setDragOffsetY(0);
      setOptionsOpen(false);
      setDrawerTab('none');
    }
  }, [nowPlayingOpen]);

  useEffect(() => {
    if (!nowPlayingOpen || drawerTab !== 'lyrics' || !track || lyricsLoading) {
      return;
    }
    if (lyrics?.trackId === track.id || lastRequestedTrackIdRef.current === track.id) {
      return;
    }
    lastRequestedTrackIdRef.current = track.id;
    void fetchLyrics(track, false);
  }, [nowPlayingOpen, drawerTab, track, lyrics, lyricsLoading, fetchLyrics]);

  useEffect(() => {
    if (!nowPlayingOpen) {
      return;
    }
    const handleBack = (event: Event) => {
      event.preventDefault();
      if (optionsOpen) {
        setOptionsOpen(false);
      } else if (drawerTab !== 'none') {
        setDrawerTab('none');
      } else {
        closeNowPlaying();
      }
    };
    window.addEventListener('agmusic:back', handleBack);
    return () => window.removeEventListener('agmusic:back', handleBack);
  }, [nowPlayingOpen, optionsOpen, drawerTab, closeNowPlaying]);

  const activeLyricIndex = useMemo(() => {
    if (!track || !lyrics || lyrics.trackId !== track.id || !lyrics.synced) {
      return -1;
    }
    for (let idx = 0; idx < lyrics.lines.length; idx += 1) {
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

  useEffect(() => {
    if (!nowPlayingOpen || drawerTab !== 'lyrics' || activeLyricIndex < 0) {
      return;
    }
    const activeButton = lyricLineRefs.current[activeLyricIndex];
    if (activeButton && typeof activeButton.scrollIntoView === 'function') {
      activeButton.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [nowPlayingOpen, drawerTab, activeLyricIndex]);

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
          className="inline-flex h-9 items-center gap-1.5 rounded-[8px] border border-[rgba(212,175,106,0.36)] bg-[#131210] px-2.5 text-xs font-medium tabular-nums text-[#D4AF6A]"
        >
          <Loader2 className="h-4 w-4 animate-spin" strokeWidth={1.5} />
          {progress !== null && <span>{progress}%</span>}
        </button>
      );
    }

    if (status === 'completed') {
      return (
        <span
          role="status"
          aria-label="Downloaded for offline playback"
          className="inline-flex h-9 w-9 items-center justify-center rounded-[8px] text-[#7FB685]"
        >
          <CheckCircle2 className="h-4 w-4" strokeWidth={1.5} />
        </span>
      );
    }

    return (
      <button
        type="button"
        aria-label="Download track"
        onClick={() => void downloadTrack(track)}
        className="flex h-9 w-9 items-center justify-center rounded-[8px] text-[#A09A8E] transition-colors hover:bg-[#1C1B18] hover:text-[#F4F1EA]"
      >
        <Download className="h-4 w-4" strokeWidth={1.5} />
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
        transform: dragOffsetY > 0 ? `translateY(${dragOffsetY}px)` : undefined,
        transition:
          dragOffsetY > 0
            ? 'none'
            : 'transform 200ms var(--ease-vesper)',
      }}
      className="np-sheet pt-safe pb-safe fixed inset-0 isolate z-50 flex flex-col bg-[#0A0A09] text-[#F4F1EA]"
    >
      <div aria-hidden="true" className="art-glow" />
      {/* Top bar: Chevron + segmented Song | Video pill + Menu */}
      <header
        onTouchStart={handleSwipeStart}
        onTouchMove={handleSwipeMove}
        onTouchEnd={handleSwipeEnd}
        onTouchCancel={handleSwipeCancel}
        className="flex items-center justify-between gap-2 border-b border-[rgba(244,241,234,0.08)] px-4 py-3"
      >
        <button
          type="button"
          aria-label="Collapse now playing"
          onClick={closeNowPlaying}
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[8px] text-[#A09A8E] transition-colors hover:bg-[#1C1B18] hover:text-[#F4F1EA]"
        >
          <ChevronDown className="h-5 w-5" strokeWidth={1.5} />
        </button>

        <div
          role="group"
          aria-label="Media mode"
          className="inline-flex rounded-[8px] border border-[rgba(244,241,234,0.08)] bg-[#131210] p-0.5"
        >
          <button
            type="button"
            aria-pressed={mediaMode === 'song'}
            onClick={() => void setMediaMode('song', false)}
            className={`rounded-[6px] px-3.5 py-1 text-xs font-medium transition-colors ${
              mediaMode === 'song'
                ? 'bg-[#1C1B18] text-[#F4F1EA]'
                : 'text-[#6D685E] hover:text-[#A09A8E]'
            }`}
          >
            Song
          </button>
          <button
            type="button"
            aria-pressed={mediaMode === 'video'}
            onClick={() => void setMediaMode('video', true)}
            className={`rounded-[6px] px-3.5 py-1 text-xs font-medium transition-colors ${
              mediaMode === 'video'
                ? 'bg-[#1C1B18] text-[#D4AF6A]'
                : 'text-[#6D685E] hover:text-[#A09A8E]'
            }`}
          >
            Video
          </button>
        </div>

        <button
          type="button"
          aria-label="Playback options"
          onClick={() => {
            setOptionsOpen(true);
            if (inTauri) {
              setDevicesLoading(true);
              void loadAudioOutputDevices().finally(() =>
                setDevicesLoading(false),
              );
            }
          }}
          className="relative flex h-10 w-10 shrink-0 items-center justify-center rounded-[8px] text-[#A09A8E] transition-colors hover:bg-[#1C1B18] hover:text-[#F4F1EA]"
        >
          <MoreHorizontal className="h-5 w-5" strokeWidth={1.5} />
          {sleepBadge && (
            <span className="absolute right-1 top-1 h-2 w-2 rounded-full bg-[#D4AF6A]" />
          )}
        </button>
      </header>

      {/* Main Content or Lyrics/Queue Drawer */}
      <div ref={bodyScrollRef} className="flex-1 overflow-y-auto px-5 py-4">
        {drawerTab === 'none' ? (
          <div className="mx-auto flex h-full max-w-md flex-col justify-between gap-5">
            {/* Artwork / Video stage with subtle matte `--art-ambient-rgb` backdrop */}
            <div
              onTouchStart={handleSwipeStart}
              onTouchMove={handleSwipeMove}
              onTouchEnd={handleSwipeEnd}
              onTouchCancel={handleSwipeCancel}
              className="space-y-4"
            >
              <div
                style={{
                  backgroundColor: `rgba(${ambientRgb}, 0.42)`,
                }}
                className="mx-auto w-full max-w-[300px] rounded-[12px] border border-[rgba(244,241,234,0.08)] p-2.5 transition-colors"
              >
                {mediaMode === 'video' ? (
                  <VideoStage className="rounded-[8px]" />
                ) : (
                  <div className="flex aspect-square w-full items-center justify-center overflow-hidden rounded-[8px] border border-[rgba(244,241,234,0.08)] bg-[#131210]">
                    {track?.artworkUrl ? (
                      <Art
                        src={track.artworkUrl}
                        alt={track.title}
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <Music2 className="h-12 w-12 text-[#6D685E]" strokeWidth={1.5} />
                    )}
                  </div>
                )}
              </div>

              {/* Title, artist, bitrate badge, heart & download */}
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1 space-y-1 text-left">
                  <h3 className="truncate text-lg font-semibold text-[#F4F1EA]">
                    {track ? track.title : 'Nothing playing'}
                  </h3>
                  <p className="truncate text-sm text-[#A09A8E]">
                    {track ? track.artists.join(', ') : 'Select a track to listen'}
                  </p>
                  <div className="flex flex-wrap items-center gap-2 pt-0.5">
                    {qualityBadge && (
                      <span className="rounded-[4px] border border-[rgba(212,175,106,0.36)] bg-[#131210] px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-[#D4AF6A]">
                        {qualityBadge}
                      </span>
                    )}
                    {track?.album && (
                      <span className="truncate text-xs text-[#6D685E]">
                        {track.album}
                      </span>
                    )}
                  </div>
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
                      className={`flex h-9 w-9 items-center justify-center rounded-[8px] transition-colors hover:bg-[#1C1B18] ${
                        isLiked ? 'text-[#D4AF6A]' : 'text-[#A09A8E]'
                      }`}
                    >
                      <Heart
                        className={`h-5 w-5 ${isLiked ? 'fill-current' : ''}`}
                        strokeWidth={1.5}
                      />
                    </button>

                    {renderDownloadButton()}
                  </div>
                )}
              </div>
            </div>

            {/* Thin brushed-gold scrubber line + tabular timestamps */}
            <div className="space-y-2">
              <input
                type="range"
                aria-label="Seek playback position"
                min={0}
                max={durationMs || 100}
                value={durationMs ? positionMs : 0}
                disabled={!track || durationMs === 0}
                onChange={(e) => void seek(Number(e.target.value))}
                style={{
                  background: `linear-gradient(to right, #D4AF6A ${progressPct}%, rgba(244, 241, 234, 0.14) ${progressPct}%)`,
                }}
                className="vesper-range h-[3px] w-full rounded-full"
              />
              <div className="flex items-center justify-between text-xs tabular-nums text-[#6D685E]">
                <span>{formatDurationMs(positionMs)}</span>
                <span>{formatDurationMs(durationMs)}</span>
              </div>
            </div>

            {/* Transport controls with -10s/+10s seek and warm ivory Play/Pause circle */}
            <div className="flex items-center justify-between gap-1">
              <button
                type="button"
                aria-label="Toggle shuffle"
                aria-pressed={playback.shuffle}
                onClick={() => {
                  triggerHaptic('light');
                  void toggleShuffle();
                }}
                className={`flex h-9 w-9 items-center justify-center rounded-[8px] transition-colors ${
                  playback.shuffle
                    ? 'text-[#D4AF6A]'
                    : 'text-[#A09A8E] hover:bg-[#131210] hover:text-[#F4F1EA]'
                }`}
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
                className="flex h-10 w-10 items-center justify-center rounded-[8px] text-[#F4F1EA] transition-colors hover:bg-[#131210] disabled:opacity-40"
              >
                <SkipBack className="h-5 w-5 fill-current" strokeWidth={1.5} />
              </button>

              <button
                type="button"
                aria-label="Skip back 10 seconds"
                disabled={!track || durationMs === 0}
                onClick={() => {
                  triggerHaptic('light');
                  void seek(Math.max(0, positionMs - 10_000));
                }}
                className="inline-flex h-9 items-center gap-0.5 rounded-[8px] border border-[rgba(244,241,234,0.08)] bg-[#131210] px-1.5 text-[11px] font-medium tabular-nums text-[#A09A8E] transition-colors hover:text-[#F4F1EA] disabled:opacity-40"
              >
                <RotateCcw className="h-3 w-3" strokeWidth={1.5} />
                <span>-10s</span>
              </button>

              <button
                type="button"
                aria-label={isPlaying ? 'Pause' : 'Play'}
                onClick={() => {
                  triggerHaptic('medium');
                  void togglePlayPause();
                }}
                disabled={!track && playback.queue.length === 0}
                className="flex h-13 w-13 shrink-0 items-center justify-center rounded-full bg-[#F4F1EA] text-[#0A0A09] press transition-colors hover:bg-[#EAE5DA] disabled:opacity-40"
              >
                {isLoading ? (
                  <Loader2 className="h-6 w-6 animate-spin" strokeWidth={1.5} />
                ) : (
                  <span className="pp-icon" data-playing={isPlaying ? '1' : '0'}>
                    <Play className="h-6 w-6 translate-x-0.5 fill-current" strokeWidth={1.5} />
                    <Pause className="h-6 w-6 fill-current" strokeWidth={1.5} />
                  </span>
                )}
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
                className="inline-flex h-9 items-center gap-0.5 rounded-[8px] border border-[rgba(244,241,234,0.08)] bg-[#131210] px-1.5 text-[11px] font-medium tabular-nums text-[#A09A8E] transition-colors hover:text-[#F4F1EA] disabled:opacity-40"
              >
                <span>+10s</span>
                <RotateCw className="h-3 w-3" strokeWidth={1.5} />
              </button>

              <button
                type="button"
                aria-label="Next track"
                onClick={() => {
                  triggerHaptic('light');
                  void next();
                }}
                disabled={!track && playback.queue.length === 0}
                className="flex h-10 w-10 items-center justify-center rounded-[8px] text-[#F4F1EA] transition-colors hover:bg-[#131210] disabled:opacity-40"
              >
                <SkipForward className="h-5 w-5 fill-current" strokeWidth={1.5} />
              </button>

              <button
                type="button"
                aria-label={`Repeat mode: ${playback.repeatMode}`}
                onClick={() => {
                  triggerHaptic('light');
                  void cycleRepeatMode();
                }}
                className={`flex h-9 w-9 items-center justify-center rounded-[8px] transition-colors ${
                  playback.repeatMode !== 'off'
                    ? 'text-[#D4AF6A]'
                    : 'text-[#A09A8E] hover:bg-[#131210] hover:text-[#F4F1EA]'
                }`}
              >
                {playback.repeatMode === 'one' ? (
                  <Repeat1 className="h-4 w-4" strokeWidth={1.5} />
                ) : (
                  <Repeat className="h-4 w-4" strokeWidth={1.5} />
                )}
              </button>
            </div>

            {/* Volume slider */}
            <div className="flex items-center gap-3">
              <button
                type="button"
                aria-label={playback.volume === 0 ? 'Unmute' : 'Mute'}
                onClick={() => void changeVolume(playback.volume === 0 ? 0.8 : 0)}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[8px] text-[#A09A8E] hover:bg-[#131210] hover:text-[#F4F1EA]"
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
                onChange={(e) => void changeVolume(Number(e.target.value))}
                style={{
                  background: `linear-gradient(to right, #D4AF6A ${volumePct}%, rgba(244, 241, 234, 0.14) ${volumePct}%)`,
                }}
                className="vesper-range h-[3px] w-full rounded-full"
              />
            </div>
          </div>
        ) : drawerTab === 'lyrics' ? (
          <div className="mx-auto max-w-lg space-y-3">
            <div className="flex items-center justify-between border-b border-[rgba(244,241,234,0.08)] pb-2">
              <h3 className="text-sm font-semibold text-[#F4F1EA]">Lyrics</h3>
              <button
                type="button"
                onClick={() => setDrawerTab('none')}
                className="text-xs font-medium text-[#D4AF6A]"
              >
                Done
              </button>
            </div>

            {!track ? (
              <p className="py-12 text-center text-sm text-[#A09A8E]">
                Play a track to view lyrics
              </p>
            ) : lyricsLoading ? (
              <p className="py-12 text-center text-sm text-[#A09A8E]">
                Loading lyrics
              </p>
            ) : !lyrics || lyrics.trackId !== track.id ? (
              <p className="py-12 text-center text-sm text-[#A09A8E]">
                No lyrics returned by enabled lyrics plugins
              </p>
            ) : lyrics.synced && lyrics.lines.length > 0 ? (
              <div className="space-y-3">
                <p className="text-xs text-[#6D685E]">
                  {lyrics.source} · Synced (tap a line to seek)
                </p>
                <ul className="space-y-1.5">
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
                          className={`w-full rounded-[8px] border px-3.5 py-2.5 text-left transition-colors ${
                            isActive
                              ? 'border-[rgba(212,175,106,0.36)] bg-[#1C1B18] text-[#D4AF6A]'
                              : 'border-transparent text-[#F4F1EA] hover:bg-[#131210]'
                          }`}
                        >
                          <div className="flex items-baseline justify-between gap-2">
                            <span className="text-sm font-medium">{line.text}</span>
                            <span className="shrink-0 text-[11px] tabular-nums text-[#6D685E]">
                              {formatDurationMs(line.timeMs)}
                            </span>
                          </div>
                          {line.translation && (
                            <p className="mt-0.5 text-xs text-[#A09A8E]">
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
                <p className="text-xs text-[#6D685E]">
                  {lyrics.source} · Plain text
                </p>
                <pre className="whitespace-pre-wrap font-sans text-sm leading-relaxed text-[#F4F1EA]">
                  {lyrics.plainText || 'Lyrics content is empty'}
                </pre>
              </div>
            )}
          </div>
        ) : (
          <div className="mx-auto max-w-lg space-y-3">
            <div className="flex items-center justify-between border-b border-[rgba(244,241,234,0.08)] pb-2">
              <h3 className="text-sm font-semibold text-[#F4F1EA]">Queue</h3>
              <button
                type="button"
                onClick={() => setDrawerTab('none')}
                className="text-xs font-medium text-[#D4AF6A]"
              >
                Done
              </button>
            </div>
            <QueuePanel />
          </div>
        )}
      </div>

      {/* Bottom Lyrics / Queue drawer switcher */}
      <footer className="border-t border-[rgba(244,241,234,0.08)] bg-[#0E0D0B] px-4 py-2.5">
        <div className="mx-auto grid max-w-md grid-cols-2 gap-2">
          <button
            type="button"
            aria-pressed={drawerTab === 'lyrics'}
            onClick={() =>
              setDrawerTab((prev) => (prev === 'lyrics' ? 'none' : 'lyrics'))
            }
            className={`inline-flex h-10 items-center justify-center gap-2 rounded-[8px] border text-xs font-medium transition-colors ${
              drawerTab === 'lyrics'
                ? 'border-[rgba(212,175,106,0.36)] bg-[#1C1B18] text-[#D4AF6A]'
                : 'border-[rgba(244,241,234,0.08)] bg-[#131210] text-[#A09A8E] hover:text-[#F4F1EA]'
            }`}
          >
            <MicVocal className="h-4 w-4" strokeWidth={1.5} />
            <span>Lyrics</span>
          </button>

          <button
            type="button"
            aria-pressed={drawerTab === 'queue'}
            onClick={() =>
              setDrawerTab((prev) => (prev === 'queue' ? 'none' : 'queue'))
            }
            className={`inline-flex h-10 items-center justify-center gap-2 rounded-[8px] border text-xs font-medium tabular-nums transition-colors ${
              drawerTab === 'queue'
                ? 'border-[rgba(212,175,106,0.36)] bg-[#1C1B18] text-[#D4AF6A]'
                : 'border-[rgba(244,241,234,0.08)] bg-[#131210] text-[#A09A8E] hover:text-[#F4F1EA]'
            }`}
          >
            <ListMusic className="h-4 w-4" strokeWidth={1.5} />
            <span>
              Queue{playback.queue.length > 0 ? ` (${playback.queue.length})` : ''}
            </span>
          </button>
        </div>
      </footer>

      {/* Options Modal (Sleep Timer, Speed, Track Actions) */}
      {optionsOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Playback options"
          onClick={() => setOptionsOpen(false)}
          className="fixed inset-0 z-60 flex items-end justify-center bg-[#0A0A09]/75 p-4 sm:items-center"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="max-h-[85vh] w-full max-w-sm space-y-5 overflow-y-auto rounded-[16px] border border-[rgba(244,241,234,0.1)] bg-[#0E0D0B] p-5 text-[#F4F1EA]"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Moon className="h-4 w-4 text-[#D4AF6A]" strokeWidth={1.5} />
                <h3 className="text-sm font-semibold">Playback options</h3>
              </div>
              <button
                type="button"
                aria-label="Close options"
                onClick={() => setOptionsOpen(false)}
                className="flex h-8 w-8 items-center justify-center rounded-[8px] text-[#A09A8E] hover:bg-[#1C1B18] hover:text-[#F4F1EA]"
              >
                <X className="h-4 w-4" strokeWidth={1.5} />
              </button>
            </div>

            {/* Playback Speed */}
            <div className="space-y-2">
              <p className="text-xs font-medium text-[#A09A8E]">Playback speed</p>
              <div
                role="group"
                aria-label="Playback speed"
                className="flex items-center gap-1 rounded-[8px] border border-[rgba(244,241,234,0.08)] bg-[#131210] p-1"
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
                      className={`flex-1 rounded-[6px] py-1.5 text-xs font-medium tabular-nums transition-colors ${
                        active
                          ? 'border border-[rgba(212,175,106,0.36)] bg-[#1C1B18] text-[#D4AF6A]'
                          : 'border border-transparent text-[#A09A8E] hover:text-[#F4F1EA]'
                      }`}
                    >
                      {speed}x
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Sleep Timer */}
            <div className="space-y-2">
              <p className="text-xs font-medium text-[#A09A8E]">Sleep timer</p>
              {sleepTimer.mode !== 'off' && (
                <p className="rounded-[8px] border border-[rgba(212,175,106,0.36)] bg-[#131210] px-3 py-2 text-xs tabular-nums text-[#D4AF6A]">
                  {sleepTimer.mode === 'endOfTrack'
                    ? 'Pauses at the end of the current track'
                    : typeof sleepTimer.remainingSeconds === 'number'
                      ? `Time remaining: ${formatRemainingCountdown(sleepTimer.remainingSeconds)}`
                      : `Timer set for ${sleepTimer.mode.minutes} minutes`}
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
                        setOptionsOpen(false);
                      }}
                      className={`rounded-[8px] border px-3 py-2 text-xs font-medium transition-colors ${
                        active
                          ? 'border-[rgba(212,175,106,0.36)] bg-[#1C1B18] text-[#D4AF6A]'
                          : 'border-[rgba(244,241,234,0.08)] bg-[#131210] text-[#F4F1EA] hover:bg-[#1C1B18]'
                      }`}
                    >
                      {option.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Audio Output Device */}
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <p className="flex items-center gap-1.5 text-xs font-medium text-[#A09A8E]">
                  <Speaker className="h-3.5 w-3.5 text-[#D4AF6A]" strokeWidth={1.5} />
                  <span>Audio output</span>
                </p>
                <button
                  type="button"
                  aria-label="Refresh audio devices"
                  disabled={!inTauri || devicesLoading}
                  onClick={() => {
                    setDevicesLoading(true);
                    void loadAudioOutputDevices().finally(() =>
                      setDevicesLoading(false),
                    );
                  }}
                  className="flex h-7 w-7 items-center justify-center rounded-[6px] border border-[rgba(244,241,234,0.08)] bg-[#131210] text-[#A09A8E] hover:text-[#F4F1EA] disabled:opacity-40"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${devicesLoading ? 'animate-spin' : ''}`}
                    strokeWidth={1.5}
                  />
                </button>
              </div>
              <div className="space-y-1">
                <button
                  type="button"
                  onClick={() => void selectAudioOutputDevice(null)}
                  className="flex w-full items-center justify-between gap-2 rounded-[8px] border border-[rgba(244,241,234,0.08)] bg-[#131210] px-3 py-2 text-left text-xs text-[#F4F1EA] transition-colors hover:bg-[#1C1B18]"
                >
                  <span className="truncate">System default</span>
                  {!audioDevices.some((d) => d.isActive && !d.isDefault) && (
                    <Check className="h-3.5 w-3.5 shrink-0 text-[#D4AF6A]" strokeWidth={1.5} />
                  )}
                </button>
                {audioDevices.map((device) => (
                  <button
                    key={device.id}
                    type="button"
                    onClick={() => void selectAudioOutputDevice(device.id)}
                    className="flex w-full items-center justify-between gap-2 rounded-[8px] border border-[rgba(244,241,234,0.08)] bg-[#131210] px-3 py-2 text-left text-xs text-[#F4F1EA] transition-colors hover:bg-[#1C1B18]"
                  >
                    <span className="min-w-0 truncate">
                      {device.name}
                      <span className="ml-1.5 text-[10px] text-[#6D685E]">
                        {device.kind}
                      </span>
                    </span>
                    {device.isActive && (
                      <Check className="h-3.5 w-3.5 shrink-0 text-[#D4AF6A]" strokeWidth={1.5} />
                    )}
                  </button>
                ))}
              </div>
            </div>

            <button
              type="button"
              onClick={() => {
                setOptionsOpen(false);
                setLogsOpen(true);
              }}
              className="flex w-full items-center justify-center gap-2 rounded-[8px] border border-[rgba(244,241,234,0.08)] bg-[#131210] py-2.5 text-xs font-medium text-[#F4F1EA] transition-colors hover:bg-[#1C1B18]"
            >
              <ScrollText className="h-4 w-4 text-[#D4AF6A]" strokeWidth={1.5} />
              <span>Playback logs</span>
            </button>

            {track && (
              <button
                type="button"
                onClick={() => {
                  setOptionsOpen(false);
                  openContextMenu(track);
                }}
                className="w-full rounded-[8px] border border-[rgba(244,241,234,0.08)] bg-[#131210] py-2.5 text-xs font-medium text-[#F4F1EA] transition-colors hover:bg-[#1C1B18]"
              >
                Track options &amp; playlists
              </button>
            )}
          </div>
        </div>
      )}

      <PlaybackLogsModal open={logsOpen} onClose={() => setLogsOpen(false)} />
    </div>
  );
}
