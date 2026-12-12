import {
  Check,
  ChevronDown,
  ChevronUp,
  Film,
  Heart,
  ListMusic,
  Loader2,
  MicVocal,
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
  Sliders,
  Speaker,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { type TouchEvent, useEffect, useRef, useState } from 'react';
import { usePlatform } from '../../hooks/usePlatform';
import { isTauriRuntime } from '../../services/tauri';
import { useLibraryStore } from '../../stores/useLibraryStore';
import { useNavigationStore } from '../../stores/useNavigationStore';
import { usePlayerStore } from '../../stores/usePlayerStore';
import { useSettingsStore } from '../../stores/useSettingsStore';
import { mediaKey } from '../../stores/utils';
import { triggerHaptic } from '../../utils/haptics';
import { EqualizerModal } from './EqualizerModal';
import { formatDurationMs, formatStreamQualityBadge } from './format';
import { PlaybackLogsModal } from './PlaybackLogsModal';
import { VideoStage } from './VideoStage';
import { MiniPlayer } from './MiniPlayer';
import { Waveform } from './Waveform';
import { TrackArt } from './TrackArt';

const MINI_SWIPE_THRESHOLD_PX = 60;

interface HorizontalTouchMeta {
  startX: number;
  startY: number;
  lastDx: number;
  swiping: boolean;
}

/** Persistent warm-charcoal playback bar with Song/Video live toggle, video stage drawer, transport, and EQ. */
export function PlayerBar() {
  const { isMobileLayout, isAndroid } = usePlatform();
  const playback = usePlayerStore((s) => s.playback);
  const mediaMode = usePlayerStore((s) => s.mediaMode);
  const videoInfo = usePlayerStore((s) => s.videoInfo);
  const videoExpanded = usePlayerStore((s) => s.videoExpanded);
  const setMediaMode = usePlayerStore((s) => s.setMediaMode);
  const setVideoExpanded = usePlayerStore((s) => s.setVideoExpanded);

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
  const closeNowPlaying = usePlayerStore((s) => s.closeNowPlaying);
  const nowPlayingOpen = usePlayerStore((s) => s.nowPlayingOpen);

  const openSystemEqualizer = useSettingsStore((s) => s.openEqualizer);
  const audioDevices = useSettingsStore((s) => s.audioDevices);
  const loadAudioOutputDevices = useSettingsStore(
    (s) => s.loadAudioOutputDevices,
  );
  const selectAudioOutputDevice = useSettingsStore(
    (s) => s.selectAudioOutputDevice,
  );
  const activeTab = useNavigationStore((s) => s.activeTab);
  const setActiveTab = useNavigationStore((s) => s.setActiveTab);

  const inTauri = isTauriRuntime();
  const track = playback.currentTrack;
  const stream = playback.currentStream;
  const qualityBadge = formatStreamQualityBadge(stream);
  const durationMs = playback.durationMs || track?.durationMs || 0;
  const positionMs = Math.min(playback.positionMs, durationMs || playback.positionMs);
  const progressPct = durationMs > 0 ? Math.min(100, Math.max(0, (positionMs / durationMs) * 100)) : 0;
  const volumePct = Math.min(100, Math.max(0, playback.volume * 100));
  const isPlaying = playback.status === 'playing';
  const isLoading = playback.status === 'loading';

  const isLiked = useLibraryStore((s) =>
    track ? Boolean(s.likedIds[mediaKey(track.pluginId, track.id)]) : false,
  );
  const toggleLike = useLibraryStore((s) => s.toggleLike);

  const touchMetaRef = useRef<HorizontalTouchMeta | null>(null);
  const suppressOpenClickRef = useRef(false);
  const devicePopoverRef = useRef<HTMLDivElement | null>(null);
  const [swipeOffsetX, setSwipeOffsetX] = useState(0);
  const [eqOpen, setEqOpen] = useState(false);
  const [logsOpen, setLogsOpen] = useState(false);
  const [devicePopoverOpen, setDevicePopoverOpen] = useState(false);
  const [devicesLoading, setDevicesLoading] = useState(false);

  const activeOutputDevice =
    audioDevices.find((d) => d.isActive) ??
    audioDevices.find((d) => d.isDefault);

  useEffect(() => {
    if (!devicePopoverOpen) {
      return;
    }
    const handleOutside = (event: MouseEvent) => {
      if (
        devicePopoverRef.current &&
        !devicePopoverRef.current.contains(event.target as Node)
      ) {
        setDevicePopoverOpen(false);
      }
    };
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setDevicePopoverOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleEscape);
    };
  }, [devicePopoverOpen]);

  const handleRefreshDevices = async () => {
    if (!inTauri || devicesLoading) {
      return;
    }
    setDevicesLoading(true);
    try {
      await loadAudioOutputDevices();
    } finally {
      setDevicesLoading(false);
    }
  };

  const handleToggleDevicePopover = () => {
    const next = !devicePopoverOpen;
    setDevicePopoverOpen(next);
    if (next && inTauri) {
      void handleRefreshDevices();
    }
  };

  const footerRef = useRef<HTMLElement | null>(null);
  // Publish the bar height so the desktop Now Playing panel can dock above it.
  useEffect(() => {
    const el = footerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') {
      return;
    }
    const apply = () => document.documentElement.style.setProperty('--playerbar-h', `${el.offsetHeight}px`);
    apply();
    const ro = new ResizeObserver(apply);
    ro.observe(el);
    return () => ro.disconnect();
  }, [isMobileLayout]);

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

  function handleMiniTouchStart(e: TouchEvent<HTMLElement>): void {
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

  function handleMiniTouchMove(e: TouchEvent<HTMLElement>): void {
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
      <TrackArt src={track?.artworkUrl} alt={track?.title} className="h-12 w-12 shrink-0 rounded-[var(--r-card)] shadow-[0_8px_20px_-10px_rgba(var(--art-ambient-rgb),0.9)]" />

      <div className="min-w-0 flex-1 text-left">
        <div className="flex items-center gap-2">
          <p className="truncate text-sm font-medium text-[#F4F1EA]">
            {track ? track.title : 'Nothing playing'}
          </p>
          {qualityBadge && (
            <span className="hidden shrink-0 rounded-[4px] border border-[rgba(212,175,106,0.36)] bg-[#131210] px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-[#D4AF6A] sm:inline-block">
              {qualityBadge}
            </span>
          )}
        </div>
        <p className="truncate text-xs text-[#A09A8E]">
          {track ? track.artists.join(', ') : 'Select a track to listen'}
          {stream ? ` · ${stream.resolverPluginId}` : ''}
        </p>
      </div>
    </>
  );

  if (isMobileLayout) {
    // Phone: docked mini-player (swipe the info left/right for next/previous, tap to open Now Playing).
    if (!track) {
      return null;
    }
    return (
      <div
        onTouchStart={handleMiniTouchStart}
        onTouchMove={handleMiniTouchMove}
        onTouchEnd={handleMiniTouchEnd}
        onTouchCancel={handleMiniTouchCancel}
        style={{
          transform: swipeOffsetX !== 0 ? `translateX(${swipeOffsetX}px)` : undefined,
          transition: swipeOffsetX !== 0 ? 'none' : 'transform var(--dur-base) var(--ease-vesper)',
        }}
      >
        <MiniPlayer
          title={track.title}
          subtitle={track.artists.join(', ')}
          art={<TrackArt src={track.artworkUrl} alt={track.title} className="h-11 w-11 shrink-0 rounded-[var(--r-row)]" />}
          playing={isPlaying}
          loading={isLoading}
          progressPct={progressPct}
          onOpen={() => {
            if (suppressOpenClickRef.current) {
              suppressOpenClickRef.current = false;
              return;
            }
            openNowPlaying();
          }}
          onToggle={() => {
            triggerHaptic('medium');
            void togglePlayPause();
          }}
          onNext={() => {
            triggerHaptic('light');
            void next();
          }}
        />
      </div>
    );
  }

  return (
    <>
      {/* Anchored desktop Video stage panel when Video mode is active & expanded */}
      {!isMobileLayout && mediaMode === 'video' && videoExpanded && (
        <section
          aria-label="Video stage"
          className="border-t border-[rgba(244,241,234,0.08)] bg-[#0A0A09] px-4 py-3"
        >
          <div className="mx-auto max-w-3xl space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <Film className="h-4 w-4 shrink-0 text-[#D4AF6A]" strokeWidth={1.5} />
                <span className="truncate text-xs font-medium text-[#F4F1EA]">
                  {track ? `${track.title} — ${track.artists.join(', ')}` : 'Video stage'}
                </span>
                {videoInfo && (
                  <span className="shrink-0 rounded-[4px] border border-[rgba(212,175,106,0.36)] bg-[#131210] px-1.5 py-0.5 text-[10px] font-medium text-[#D4AF6A]">
                    {videoInfo.mode.toUpperCase()}
                  </span>
                )}
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void setMediaMode('song', false)}
                  className="h-7 rounded-full border border-[rgba(244,241,234,0.08)] bg-[#131210] px-2.5 text-xs font-medium text-[#A09A8E] transition-colors hover:text-[#F4F1EA]"
                >
                  Switch to Song
                </button>
                <button
                  type="button"
                  aria-label="Collapse video stage"
                  onClick={() => setVideoExpanded(false)}
                  className="flex h-7 w-7 items-center justify-center rounded-full border border-[rgba(244,241,234,0.08)] bg-[#131210] text-[#A09A8E] transition-colors hover:text-[#F4F1EA]"
                >
                  <ChevronDown className="h-4 w-4" strokeWidth={1.5} />
                </button>
              </div>
            </div>

            <div className="mx-auto max-w-xl">
              <VideoStage />
            </div>
          </div>
        </section>
      )}

      <footer ref={footerRef} className="relative isolate border-t border-[rgba(244,241,234,0.08)] bg-[#0E0D0B] px-3 py-2.5 md:px-5 md:py-3">
        {track && <div aria-hidden="true" className="art-glow" />}
        <div className="mx-auto flex max-w-7xl flex-col gap-2.5 md:flex-row md:items-center md:justify-between md:gap-3">
          {/* Track metadata & mobile sheet trigger */}
          <div className="flex min-w-0 items-center justify-between gap-2 md:min-w-0 md:flex-1 md:max-w-[260px] xl:max-w-[320px]">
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
                  transition:
                    swipeOffsetX !== 0
                      ? 'none'
                      : 'transform 180ms var(--ease-vesper)',
                }}
                className="flex min-w-0 flex-1 items-center gap-3 rounded-full py-0.5 pr-1 text-left transition-colors active:bg-[#131210]"
              >
                {trackInfoContent}
                <ChevronUp className="h-4 w-4 shrink-0 text-[#6D685E]" strokeWidth={1.5} />
              </button>
            ) : (
              <button
                type="button"
                aria-label="Toggle now playing panel"
                aria-expanded={nowPlayingOpen}
                onClick={() => (nowPlayingOpen ? closeNowPlaying() : openNowPlaying())}
                className="press flex min-w-0 items-center gap-3 rounded-[var(--r-row)] py-0.5 pr-2 text-left transition-colors hover:bg-[#1C1B18]"
              >
                {trackInfoContent}
              </button>
            )}

            {isMobileLayout && track && (
              <div className="flex shrink-0 items-center gap-1">
                <div
                  role="group"
                  aria-label="Media mode"
                  className="inline-flex rounded-full border border-[rgba(244,241,234,0.08)] bg-[#131210] p-0.5"
                >
                  <button
                    type="button"
                    aria-pressed={mediaMode === 'song'}
                    onClick={() => void setMediaMode('song', false)}
                    className={`rounded-full px-2 py-1 text-[11px] font-medium transition-colors ${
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
                    onClick={() => {
                      void setMediaMode('video', true);
                      openNowPlaying();
                    }}
                    className={`rounded-full px-2 py-1 text-[11px] font-medium transition-colors ${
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
                  aria-label="Open lyrics"
                  onClick={() => void fetchLyrics(track)}
                  className="flex h-9 w-9 items-center justify-center rounded-full text-[#A09A8E] transition-colors hover:bg-[#1C1B18] hover:text-[#F4F1EA]"
                >
                  <MicVocal className="h-4 w-4" strokeWidth={1.5} />
                </button>

                <button
                  type="button"
                  aria-label={playback.volume === 0 ? 'Unmute' : 'Mute'}
                  onClick={() => void changeVolume(playback.volume === 0 ? 0.8 : 0)}
                  className="flex h-9 w-8 shrink-0 items-center justify-center rounded-full text-[#A09A8E] transition-colors hover:bg-[#1C1B18] hover:text-[#F4F1EA]"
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
                  className="vesper-range h-[3px] w-12 shrink-0 rounded-full"
                />
              </div>
            )}
          </div>

          {/* Transport & thin brushed-gold scrubber */}
          <div
            data-testid="player-center-controls"
            className="flex min-w-0 flex-col items-center gap-1.5 md:min-w-0 md:flex-1 md:max-w-[440px]"
          >
            <div className="flex items-center gap-0.5 sm:gap-1 xl:gap-1.5">
              <button
                type="button"
                aria-label="Toggle shuffle"
                aria-pressed={playback.shuffle}
                onClick={() => void toggleShuffle()}
                className={`flex h-8 w-8 items-center justify-center rounded-full transition-colors ${
                  playback.shuffle
                    ? 'text-[#D4AF6A]'
                    : 'text-[#A09A8E] hover:bg-[#1C1B18] hover:text-[#F4F1EA]'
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
                className="flex h-8 w-8 items-center justify-center rounded-full text-[#F4F1EA] transition-colors hover:bg-[#1C1B18] disabled:opacity-40"
              >
                <SkipBack className="h-4 w-4 fill-current" strokeWidth={1.5} />
              </button>

              <button
                type="button"
                aria-label="Skip back 10 seconds"
                title="Seek back 10s"
                disabled={!track || durationMs === 0}
                onClick={() => {
                  triggerHaptic('light');
                  void seek(Math.max(0, positionMs - 10_000));
                }}
                className="inline-flex h-8 items-center gap-0.5 rounded-full px-1.5 text-[11px] font-medium tabular-nums text-[#A09A8E] transition-colors hover:bg-[#1C1B18] hover:text-[#F4F1EA] disabled:opacity-40"
              >
                <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.5} />
                <span className="hidden xl:inline">-10s</span>
              </button>

              <button
                type="button"
                aria-label={isPlaying ? 'Pause' : 'Play'}
                onClick={() => {
                  triggerHaptic('medium');
                  void togglePlayPause();
                }}
                disabled={!track && playback.queue.length === 0}
                className="press flex h-10 w-10 items-center justify-center rounded-full bg-gradient-to-br from-[#E6C585] to-[#C69B4F] text-[#14110A] shadow-[0_8px_20px_-8px_rgba(212,175,106,0.7)] transition-[filter] hover:brightness-110 disabled:opacity-40"
              >
                {isLoading ? (
                  <Loader2 className="h-4 w-4 animate-spin" strokeWidth={1.5} />
                ) : (
                  <span className="pp-icon" data-playing={isPlaying ? '1' : '0'}>
                    <Play className="h-4 w-4 translate-x-0.5 fill-current" strokeWidth={1.5} />
                    <Pause className="h-4 w-4 fill-current" strokeWidth={1.5} />
                  </span>
                )}
              </button>

              <button
                type="button"
                aria-label="Skip forward 10 seconds"
                title="Seek forward 10s"
                disabled={!track || durationMs === 0}
                onClick={() => {
                  triggerHaptic('light');
                  const target = durationMs
                    ? Math.min(durationMs, positionMs + 10_000)
                    : positionMs + 10_000;
                  void seek(target);
                }}
                className="inline-flex h-8 items-center gap-0.5 rounded-full px-1.5 text-[11px] font-medium tabular-nums text-[#A09A8E] transition-colors hover:bg-[#1C1B18] hover:text-[#F4F1EA] disabled:opacity-40"
              >
                <span className="hidden xl:inline">+10s</span>
                <RotateCw className="h-3.5 w-3.5" strokeWidth={1.5} />
              </button>

              <button
                type="button"
                aria-label="Next track"
                onClick={() => {
                  triggerHaptic('light');
                  void next();
                }}
                disabled={!track && playback.queue.length === 0}
                className="flex h-8 w-8 items-center justify-center rounded-full text-[#F4F1EA] transition-colors hover:bg-[#1C1B18] disabled:opacity-40"
              >
                <SkipForward className="h-4 w-4 fill-current" strokeWidth={1.5} />
              </button>

              <button
                type="button"
                aria-label={`Repeat mode: ${playback.repeatMode}`}
                onClick={() => void cycleRepeatMode()}
                className={`flex h-8 w-8 items-center justify-center rounded-full transition-colors ${
                  playback.repeatMode !== 'off'
                    ? 'text-[#D4AF6A]'
                    : 'text-[#A09A8E] hover:bg-[#1C1B18] hover:text-[#F4F1EA]'
                }`}
              >
                {playback.repeatMode === 'one' ? (
                  <Repeat1 className="h-4 w-4" strokeWidth={1.5} />
                ) : (
                  <Repeat className="h-4 w-4" strokeWidth={1.5} />
                )}
              </button>
            </div>

            <div className="flex w-full items-center gap-2">
              <span className="w-10 text-right text-[11px] tabular-nums text-[#6D685E]">
                {formatDurationMs(positionMs)}
              </span>
              <Waveform
                trackId={track?.id}
                positionMs={positionMs}
                durationMs={durationMs}
                disabled={!track || durationMs === 0}
                heightClass="h-6"
                onSeek={(ms) => void seek(ms)}
              />
              <span className="w-10 text-[11px] tabular-nums text-[#6D685E]">
                {formatDurationMs(durationMs)}
              </span>
            </div>
          </div>

          {/* Desktop Song|Video segmented switch, like, lyrics, queue, EQ & volume */}
          {!isMobileLayout && (
            <div
              data-testid="player-right-controls"
              className="flex shrink-0 items-center justify-end gap-0.5 xl:gap-1"
            >
              <div
                role="group"
                aria-label="Media mode"
                className="inline-flex shrink-0 rounded-full border border-[rgba(244,241,234,0.08)] bg-[#131210] p-0.5"
              >
                <button
                  type="button"
                  aria-pressed={mediaMode === 'song'}
                  onClick={() => void setMediaMode('song', false)}
                  className={`rounded-full px-2 py-0.5 text-[11px] font-medium transition-colors xl:px-2.5 xl:py-1 xl:text-xs ${
                    mediaMode === 'song'
                      ? 'bg-[#1C1B18] text-[#F4F1EA]'
                      : 'text-[#A09A8E] hover:text-[#F4F1EA]'
                  }`}
                >
                  Song
                </button>
                <button
                  type="button"
                  aria-pressed={mediaMode === 'video'}
                  onClick={() => void setMediaMode('video', true)}
                  className={`rounded-full px-2 py-0.5 text-[11px] font-medium transition-colors xl:px-2.5 xl:py-1 xl:text-xs ${
                    mediaMode === 'video'
                      ? 'bg-[#1C1B18] text-[#D4AF6A]'
                      : 'text-[#A09A8E] hover:text-[#F4F1EA]'
                  }`}
                >
                  Video
                </button>
              </div>

              {mediaMode === 'video' && !videoExpanded && (
                <button
                  type="button"
                  aria-label="Expand video stage"
                  onClick={() => setVideoExpanded(true)}
                  className="flex h-7 w-7 items-center justify-center rounded-full border border-[rgba(212,175,106,0.36)] bg-[#131210] text-[#D4AF6A] transition-colors hover:bg-[#1C1B18] xl:h-8 xl:w-8"
                >
                  <ChevronUp className="h-4 w-4" strokeWidth={1.5} />
                </button>
              )}

              {track && (
                <>
                  <button
                    type="button"
                    aria-label={isLiked ? 'Unlike track' : 'Like track'}
                    aria-pressed={isLiked}
                    onClick={() => void toggleLike(track)}
                    className={`flex h-7 w-7 items-center justify-center rounded-full transition-colors hover:bg-[#1C1B18] xl:h-8 xl:w-8 ${
                      isLiked ? 'text-[#D4AF6A]' : 'text-[#A09A8E] hover:text-[#F4F1EA]'
                    }`}
                  >
                    <Heart
                      className={`h-4 w-4 ${isLiked ? 'fill-current' : ''}`}
                      strokeWidth={1.5}
                    />
                  </button>

                  <button
                    type="button"
                    aria-label="Open lyrics"
                    onClick={() => void fetchLyrics(track)}
                    className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[#A09A8E] transition-colors hover:bg-[#1C1B18] hover:text-[#F4F1EA] xl:h-8 xl:w-8"
                  >
                    <MicVocal className="h-4 w-4" strokeWidth={1.5} />
                  </button>
                </>
              )}

              <button
                type="button"
                aria-label="Open queue"
                onClick={() => setActiveTab('queue')}
                className={`flex h-7 w-7 items-center justify-center rounded-full transition-colors hover:bg-[#1C1B18] xl:h-8 xl:w-8 ${
                  activeTab === 'queue'
                    ? 'text-[#D4AF6A]'
                    : 'text-[#A09A8E] hover:text-[#F4F1EA]'
                }`}
              >
                <ListMusic className="h-4 w-4" strokeWidth={1.5} />
              </button>

              <button
                type="button"
                aria-label="Open equalizer"
                onClick={() => {
                  if (isAndroid) {
                    void openSystemEqualizer();
                  } else {
                    setEqOpen(true);
                  }
                }}
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[#A09A8E] transition-colors hover:bg-[#1C1B18] hover:text-[#F4F1EA] xl:h-8 xl:w-8"
              >
                <Sliders className="h-4 w-4" strokeWidth={1.5} />
              </button>

              <button
                type="button"
                aria-label="Open playback logs"
                title="Playback logs"
                onClick={() => setLogsOpen(true)}
                className="hidden h-7 w-7 items-center justify-center rounded-full text-[#A09A8E] transition-colors hover:bg-[#1C1B18] hover:text-[#F4F1EA] lg:flex xl:h-8 xl:w-8"
              >
                <ScrollText className="h-4 w-4" strokeWidth={1.5} />
              </button>

              <div ref={devicePopoverRef} className="relative">
                <button
                  type="button"
                  aria-label="Audio output device"
                  aria-expanded={devicePopoverOpen}
                  title={
                    activeOutputDevice
                      ? `Output: ${activeOutputDevice.name}`
                      : 'Audio output device'
                  }
                  onClick={handleToggleDevicePopover}
                  className={`flex h-7 items-center gap-1 rounded-full px-1.5 text-xs transition-colors hover:bg-[#1C1B18] xl:h-8 ${
                    devicePopoverOpen || activeOutputDevice
                      ? 'text-[#D4AF6A]'
                      : 'text-[#A09A8E] hover:text-[#F4F1EA]'
                  }`}
                >
                  <Speaker className="h-4 w-4" strokeWidth={1.5} />
                  {activeOutputDevice && (
                    <span className="hidden max-w-[76px] truncate text-[11px] font-medium xl:inline">
                      {activeOutputDevice.name}
                    </span>
                  )}
                </button>

                {devicePopoverOpen && (
                  <div
                    role="dialog"
                    aria-label="Select audio output device"
                    className="v-menu absolute bottom-full right-0 z-40 mb-2 w-72 p-3"
                  >
                    <div className="mb-2 flex items-center justify-between gap-2 border-b border-[rgba(244,241,234,0.08)] pb-2">
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-[#F4F1EA]">
                          Audio output
                        </p>
                        <p className="truncate text-[11px] text-[#A09A8E]">
                          {activeOutputDevice
                            ? `Active: ${activeOutputDevice.name}`
                            : 'System default speaker'}
                        </p>
                      </div>
                      <button
                        type="button"
                        aria-label="Refresh audio output devices"
                        disabled={!inTauri || devicesLoading}
                        onClick={() => void handleRefreshDevices()}
                        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-[rgba(244,241,234,0.08)] bg-[#131210] text-[#A09A8E] hover:bg-[#1C1B18] hover:text-[#F4F1EA] disabled:opacity-40"
                      >
                        <RefreshCw
                          className={`h-3.5 w-3.5 ${devicesLoading ? 'animate-spin' : ''}`}
                          strokeWidth={1.5}
                        />
                      </button>
                    </div>

                    <div className="max-h-56 space-y-1 overflow-y-auto">
                      <button
                        type="button"
                        onClick={() => {
                          void selectAudioOutputDevice(null);
                          setDevicePopoverOpen(false);
                        }}
                        className="flex w-full items-center justify-between gap-2 rounded-full px-2.5 py-2 text-left text-xs text-[#F4F1EA] transition-colors hover:bg-[#1C1B18]"
                      >
                        <span className="truncate">System default</span>
                        {!audioDevices.some((d) => d.isActive && !d.isDefault) && (
                          <Check className="h-3.5 w-3.5 shrink-0 text-[#D4AF6A]" strokeWidth={1.5} />
                        )}
                      </button>

                      {audioDevices.length === 0 ? (
                        <p className="px-2.5 py-2 text-[11px] text-[#6D685E]">
                          {inTauri
                            ? 'No alternate output devices detected'
                            : 'Available in native Tauri runtime'}
                        </p>
                      ) : (
                        audioDevices.map((device) => (
                          <button
                            key={device.id}
                            type="button"
                            onClick={() => {
                              void selectAudioOutputDevice(device.id);
                              setDevicePopoverOpen(false);
                            }}
                            className="flex w-full items-center justify-between gap-2 rounded-full px-2.5 py-2 text-left transition-colors hover:bg-[#1C1B18]"
                          >
                            <div className="min-w-0">
                              <p className="truncate text-xs font-medium text-[#F4F1EA]">
                                {device.name}
                              </p>
                              <p className="truncate text-[10px] text-[#6D685E]">
                                {device.kind}
                                {device.isDefault ? ' · Default' : ''}
                              </p>
                            </div>
                            {device.isActive && (
                              <Check
                                className="h-3.5 w-3.5 shrink-0 text-[#D4AF6A]"
                                strokeWidth={1.5}
                              />
                            )}
                          </button>
                        ))
                      )}
                    </div>
                  </div>
                )}
              </div>

              <button
                type="button"
                aria-label={playback.volume === 0 ? 'Unmute' : 'Mute'}
                onClick={() => void changeVolume(playback.volume === 0 ? 0.8 : 0)}
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[#A09A8E] transition-colors hover:bg-[#1C1B18] hover:text-[#F4F1EA] xl:h-8 xl:w-8"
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
                className="vesper-range h-[3px] w-12 shrink-0 rounded-full lg:w-14 xl:w-20"
              />
            </div>
          )}
        </div>
      </footer>

      <EqualizerModal open={eqOpen} onClose={() => setEqOpen(false)} />
      <PlaybackLogsModal open={logsOpen} onClose={() => setLogsOpen(false)} />
    </>
  );
}
