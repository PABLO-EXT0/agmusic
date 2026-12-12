import {
  Check,
  CheckCircle2,
  ChevronDown,
  Download,
  Heart,
  ListMusic,
  ListPlus,
  Loader2,
  MicVocal,
  Moon,
  MoreHorizontal,
  MoreVertical,
  Pause,
  Play,
  RefreshCw,
  Repeat,
  ScrollText,
  Shuffle,
  SkipBack,
  SkipForward,
  Speaker,
  Volume2,
  VolumeX,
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
import { pulse } from '../../utils/pulse';
import { ActionSheet, ActionSheetItem } from '../shared/ActionSheet';
import { AmbientGlow } from '../shared/AmbientGlow';
import { ArtGestures } from '../shared/ArtGestures';
import { formatDurationMs, formatStreamQualityBadge } from '../shared/format';
import { LocalPlaylistPicker } from '../shared/LocalPlaylistPicker';
import { PlaybackLogsModal } from '../shared/PlaybackLogsModal';
import { QueuePanel } from '../shared/QueuePanel';
import { TrackArt } from '../shared/TrackArt';
import { applySeekDelta, formatRemainingMs } from '../shared/uiMath';
import { VideoStage } from '../shared/VideoStage';
import { Waveform } from '../shared/Waveform';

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
  const [sheet, setSheet] = useState<'none' | 'options' | 'sleep' | 'playlist'>('none');
  const [showVolume, setShowVolume] = useState(false);
  const [logsOpen, setLogsOpen] = useState(false);
  const [devicesLoading, setDevicesLoading] = useState(false);
  const [dragOffsetY, setDragOffsetY] = useState(0);

  const lastRequestedTrackIdRef = useRef<string | null>(null);
  const bodyScrollRef = useRef<HTMLDivElement>(null);
  const swipeRef = useRef<VerticalSwipeMeta | null>(null);
  const lyricLineRefs = useRef<Record<number, HTMLButtonElement | null>>({});

  const durationMs = playback.durationMs || track?.durationMs || 0;
  const positionMs = Math.min(playback.positionMs, durationMs || playback.positionMs);
  const volumePct = Math.min(100, Math.max(0, playback.volume * 100));
  const isPlaying = playback.status === 'playing';
  const isLoading = playback.status === 'loading';
  const sleepBadge = formatSleepBadge(sleepTimer);

  useEffect(() => {
    if (!nowPlayingOpen) {
      lastRequestedTrackIdRef.current = null;
      swipeRef.current = null;
      setDragOffsetY(0);
      setSheet('none');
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
      if (sheet !== 'none') {
        setSheet('none');
      } else if (drawerTab !== 'none') {
        setDrawerTab('none');
      } else {
        closeNowPlaying();
      }
    };
    window.addEventListener('agmusic:back', handleBack);
    return () => window.removeEventListener('agmusic:back', handleBack);
  }, [nowPlayingOpen, sheet, drawerTab, closeNowPlaying]);

  useEffect(() => {
    if (!nowPlayingOpen) {
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && sheet === 'none') {
        closeNowPlaying();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [nowPlayingOpen, sheet, closeNowPlaying]);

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

  const downloadStatus = downloadItem?.status;
  const downloading = downloadStatus === 'queued' || downloadStatus === 'downloading';
  const downloaded = downloadStatus === 'completed';
  const downloadProgress =
    downloadItem && downloadItem.bytesTotal > 0
      ? Math.round((downloadItem.bytesDownloaded / downloadItem.bytesTotal) * 100)
      : null;

  if (!nowPlayingOpen) {
    return null;
  }

  const chip =
    'press flex h-12 min-w-0 flex-1 flex-col items-center justify-center rounded-2xl border transition-colors disabled:opacity-40';
  const chipOff = 'border-[rgba(244,241,234,0.08)] bg-[#131210] text-[#A09A8E]';
  const chipOn = 'border-[rgba(212,175,106,0.36)] bg-[rgba(212,175,106,0.14)] text-[#D4AF6A]';
  const side = 'press relative flex h-11 w-11 items-center justify-center rounded-full active:bg-[#1C1B18]';
  const repeatOn = playback.repeatMode !== 'off';
  const sleepOn = sleepTimer.mode !== 'off';

  const sleepSection = (
    <div className="space-y-2">
      <p className="px-1 text-xs font-medium text-[#A09A8E]">Sleep timer</p>
      {sleepOn && (
        <p className="rounded-[var(--r-row)] border border-[rgba(212,175,106,0.36)] bg-[#131210] px-3 py-2 text-xs tabular-nums text-[#D4AF6A]">
          {sleepTimer.mode === 'endOfTrack'
            ? 'Pauses at the end of the current track'
            : typeof sleepTimer.remainingSeconds === 'number'
              ? `Time remaining: ${formatRemainingCountdown(sleepTimer.remainingSeconds)}`
              : typeof sleepTimer.mode === 'object'
                ? `Timer set for ${sleepTimer.mode.minutes} minutes`
                : ''}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {SLEEP_TIMER_OPTIONS.map((option) => {
          const active = isSameSleepMode(sleepTimer.mode, option.mode);
          return (
            <button
              key={option.label}
              type="button"
              aria-pressed={active}
              onClick={() => {
                void usePlayerStore.getState().setSleepTimer(option.mode);
                setSheet('none');
              }}
              className={`press min-h-11 rounded-full border px-4 text-sm transition-colors ${
                active
                  ? 'border-[rgba(212,175,106,0.36)] bg-[rgba(212,175,106,0.14)] text-[#D4AF6A]'
                  : 'border-[rgba(244,241,234,0.14)] text-[#F4F1EA] active:bg-[#24221E]'
              }`}
            >
              {option.label}
            </button>
          );
        })}
      </div>
    </div>
  );

  return (
    <div
      role="dialog"
      aria-label="Now Playing"
      style={{
        transform: dragOffsetY > 0 ? `translateY(${dragOffsetY}px)` : undefined,
        transition: dragOffsetY > 0 ? 'none' : 'transform 200ms var(--ease-vesper)',
      }}
      className="np-sheet np-dock pt-safe pb-safe fixed inset-0 isolate z-50 flex flex-col bg-[#0A0A09] text-[#F4F1EA] md:bottom-[var(--playerbar-h,96px)] md:left-auto md:w-[440px] md:border-l md:border-[rgba(244,241,234,0.08)] md:shadow-[-24px_0_60px_-30px_#000]"
    >
      <AmbientGlow />
      <header
        onTouchStart={handleSwipeStart}
        onTouchMove={handleSwipeMove}
        onTouchEnd={handleSwipeEnd}
        onTouchCancel={handleSwipeCancel}
        className="flex shrink-0 items-center justify-between gap-2 px-4 pb-1 pt-2"
      >
        <button
          type="button"
          aria-label="Collapse now playing"
          onClick={closeNowPlaying}
          className="press flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-[#A09A8E] active:bg-[#1C1B18]"
        >
          <ChevronDown className="h-6 w-6" strokeWidth={1.6} />
        </button>

        <div
          role="group"
          aria-label="Media mode"
          className="inline-flex h-[34px] items-center rounded-full border border-[rgba(244,241,234,0.14)] bg-[rgba(19,18,16,0.7)] p-0.5 backdrop-blur"
        >
          {(['song', 'video'] as const).map((m) => (
            <button
              key={m}
              type="button"
              aria-pressed={mediaMode === m}
              onClick={() => void setMediaMode(m, m === 'video')}
              className={`h-full rounded-full px-4 text-[12.5px] font-medium transition-colors ${
                mediaMode === m ? 'bg-[rgba(212,175,106,0.18)] text-[#D4AF6A]' : 'text-[#A09A8E]'
              }`}
            >
              {m === 'song' ? 'Song' : 'Video'}
            </button>
          ))}
        </div>

        <button
          type="button"
          aria-label="Playback options"
          onClick={() => {
            pulse('sheet');
            setSheet('options');
            if (inTauri) {
              setDevicesLoading(true);
              void loadAudioOutputDevices().finally(() => setDevicesLoading(false));
            }
          }}
          className="press relative flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-[#A09A8E] active:bg-[#1C1B18]"
        >
          <MoreVertical className="h-5 w-5" strokeWidth={1.6} />
          {sleepBadge && <span className="absolute right-2 top-2 h-2 w-2 rounded-full bg-[#D4AF6A]" />}
        </button>
      </header>

      {drawerTab === 'lyrics' ? (
        <div ref={bodyScrollRef} className="mx-auto min-h-24 w-full max-w-md flex-1 overflow-y-auto overscroll-contain px-5 py-2">
          <div className="space-y-3">
            <div className="flex items-center justify-between border-b border-[rgba(244,241,234,0.08)] pb-2">
              <h3 className="text-sm font-semibold text-[#F4F1EA]">Lyrics</h3>
              <button type="button" onClick={() => setDrawerTab('none')} className="text-xs font-medium text-[#D4AF6A]">
                Done
              </button>
            </div>

            {!track ? (
              <p className="py-12 text-center text-sm text-[#A09A8E]">Play a track to view lyrics</p>
            ) : lyricsLoading ? (
              <p className="py-12 text-center text-sm text-[#A09A8E]">Loading lyrics</p>
            ) : !lyrics || lyrics.trackId !== track.id ? (
              <p className="py-12 text-center text-sm text-[#A09A8E]">No lyrics returned by enabled lyrics plugins</p>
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
                          className={`w-full rounded-[var(--r-row)] border px-3.5 py-2.5 text-left transition-colors ${
                            isActive
                              ? 'border-[rgba(212,175,106,0.36)] bg-[#1C1B18] text-[#D4AF6A]'
                              : 'border-transparent text-[#F4F1EA] hover:bg-[#131210]'
                          }`}
                        >
                          <div className="flex items-baseline justify-between gap-2">
                            <span className="text-sm font-medium">{line.text}</span>
                            <span className="shrink-0 text-[11px] tabular-nums text-[#6D685E]">{formatDurationMs(line.timeMs)}</span>
                          </div>
                          {line.translation && <p className="mt-0.5 text-xs text-[#A09A8E]">{line.translation}</p>}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : (
              <div className="space-y-3">
                <p className="text-xs text-[#6D685E]">{lyrics.source} · Plain text</p>
                <pre className="whitespace-pre-wrap font-sans text-sm leading-relaxed text-[#F4F1EA]">
                  {lyrics.plainText || 'Lyrics content is empty'}
                </pre>
              </div>
            )}
          </div>
        </div>
      ) : drawerTab === 'queue' ? (
        <div ref={bodyScrollRef} className="mx-auto min-h-24 w-full max-w-md flex-1 overflow-y-auto overscroll-contain py-2">
          <div className="flex items-center justify-between border-b border-[rgba(244,241,234,0.08)] px-5 pb-2">
            <h3 className="text-sm font-semibold text-[#F4F1EA]">Queue</h3>
            <button type="button" onClick={() => setDrawerTab('none')} className="text-xs font-medium text-[#D4AF6A]">
              Done
            </button>
          </div>
          <QueuePanel compact />
        </div>
      ) : (
        <div ref={bodyScrollRef} className="mx-auto flex min-h-0 w-full max-w-md flex-1 flex-col gap-2 px-5 pb-2 pt-1">
          <div
            onTouchStart={handleSwipeStart}
            onTouchMove={handleSwipeMove}
            onTouchEnd={handleSwipeEnd}
            onTouchCancel={handleSwipeCancel}
            className="flex min-h-0 flex-1 flex-col"
          >
            {mediaMode === 'video' ? (
              <div className="flex min-h-24 flex-1 items-center justify-center">
                <VideoStage className="w-full rounded-[24px]" />
              </div>
            ) : (
              <ArtGestures
                onPrev={() => void prev()}
                onNext={() => void next()}
                canSeek={durationMs > 0}
                onSeekBy={(delta) => void seek(applySeekDelta(positionMs, delta, durationMs))}
              >
                <TrackArt
                  src={track?.artworkUrl}
                  alt={track?.title}
                  className="h-full w-full rounded-[24px] bg-[#131210] shadow-[0_30px_60px_-18px_rgba(var(--art-ambient-rgb),0.9)]"
                  iconClassName="h-12 w-12"
                />
              </ArtGestures>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-2 px-1">
            <div className="min-w-0 flex-1">
              <h3 className="truncate text-xl font-bold leading-tight tracking-tight">{track ? track.title : 'Nothing playing'}</h3>
              <p className="truncate text-sm leading-tight text-[#A09A8E]">
                {track ? [track.artists.join(', '), track.album].filter(Boolean).join(' · ') : 'Select a track to listen'}
              </p>
            </div>
            {qualityBadge && (
              <span className="shrink-0 rounded-full border border-[rgba(212,175,106,0.36)] bg-[#131210] px-2 py-0.5 text-[11px] font-medium tabular-nums text-[#D4AF6A]">
                {qualityBadge}
              </span>
            )}
          </div>

          <div className="shrink-0 px-1">
            <Waveform
              trackId={track?.id}
              positionMs={positionMs}
              durationMs={durationMs}
              disabled={!track || durationMs === 0}
              onSeek={(ms) => void seek(ms)}
            />
            <div className="flex items-center justify-between text-[11.5px] tabular-nums text-[#6D685E]">
              <span className="text-[#A09A8E]">{formatDurationMs(positionMs)}</span>
              <span>{formatRemainingMs(positionMs, durationMs)}</span>
            </div>
          </div>

          <div className="flex shrink-0 items-center justify-between px-1">
            <button
              type="button"
              aria-label="Toggle shuffle"
              aria-pressed={playback.shuffle}
              onClick={() => {
                pulse('tap');
                void toggleShuffle();
              }}
              className={`${side} ${playback.shuffle ? 'text-[#D4AF6A]' : 'text-[#A09A8E]'}`}
            >
              <Shuffle className="h-5 w-5" strokeWidth={1.6} />
            </button>
            <button
              type="button"
              aria-label="Previous track"
              disabled={!track}
              onClick={() => {
                pulse('skip');
                void prev();
              }}
              className={`${side} text-[#F4F1EA] disabled:opacity-40`}
            >
              <SkipBack className="h-6 w-6" strokeWidth={1.6} fill="currentColor" />
            </button>
            <button
              type="button"
              aria-label={isPlaying ? 'Pause' : 'Play'}
              disabled={!track && playback.queue.length === 0}
              onClick={() => {
                pulse('play');
                void togglePlayPause();
              }}
              className="press flex h-16 w-16 items-center justify-center rounded-full bg-gradient-to-br from-[#E6C585] to-[#C69B4F] text-[#14110A] shadow-[0_12px_30px_-8px_rgba(212,175,106,0.6),0_0_0_6px_rgba(212,175,106,0.1)] disabled:opacity-40 [@media(min-height:720px)]:h-[72px] [@media(min-height:720px)]:w-[72px]"
            >
              {isLoading ? (
                <Loader2 className="h-7 w-7 animate-spin" strokeWidth={1.6} />
              ) : isPlaying ? (
                <Pause className="h-7 w-7" strokeWidth={1.6} fill="currentColor" />
              ) : (
                <Play className="h-7 w-7" strokeWidth={1.6} fill="currentColor" />
              )}
            </button>
            <button
              type="button"
              aria-label="Next track"
              disabled={!track && playback.queue.length === 0}
              onClick={() => {
                pulse('skip');
                void next();
              }}
              className={`${side} text-[#F4F1EA] disabled:opacity-40`}
            >
              <SkipForward className="h-6 w-6" strokeWidth={1.6} fill="currentColor" />
            </button>
            <button
              type="button"
              aria-label={`Repeat mode: ${playback.repeatMode}`}
              aria-pressed={repeatOn}
              onClick={() => {
                pulse('tap');
                void cycleRepeatMode();
              }}
              className={`${side} ${repeatOn ? 'text-[#D4AF6A]' : 'text-[#A09A8E]'}`}
            >
              <Repeat className="h-5 w-5" strokeWidth={1.6} />
              {playback.repeatMode === 'one' && (
                <span
                  data-testid="repeat-one-badge"
                  className="absolute right-0.5 top-0.5 flex h-[15px] w-[15px] items-center justify-center rounded-full bg-[#D4AF6A] text-[9px] font-extrabold text-[#14110A]"
                >
                  1
                </span>
              )}
            </button>
          </div>

          <div className="flex shrink-0 items-stretch gap-2">
            <button
              type="button"
              aria-label={isLiked ? 'Unlike track' : 'Like track'}
              aria-pressed={isLiked}
              disabled={!track}
              onClick={() => {
                if (!track) return;
                pulse('tap');
                void toggleLike(track);
              }}
              className={`${chip} ${isLiked ? chipOn : chipOff}`}
            >
              <Heart className="h-5 w-5" strokeWidth={1.6} fill={isLiked ? 'currentColor' : 'none'} />
            </button>
            <button
              type="button"
              aria-label="Add to playlist"
              disabled={!track}
              onClick={() => {
                pulse('sheet');
                setSheet('playlist');
              }}
              className={`${chip} ${chipOff}`}
            >
              <ListPlus className="h-5 w-5" strokeWidth={1.6} />
            </button>
            <button
              type="button"
              aria-label="Sleep timer"
              aria-pressed={sleepOn}
              onClick={() => {
                pulse('sheet');
                setSheet('sleep');
              }}
              className={`${chip} ${sleepOn ? chipOn : chipOff}`}
            >
              <Moon className="h-5 w-5" strokeWidth={1.6} />
              {sleepBadge && <span className="-mt-0.5 max-w-full truncate text-[9px] tabular-nums leading-none">{sleepBadge}</span>}
            </button>
            <button type="button" aria-label="Lyrics" aria-pressed={false} onClick={() => setDrawerTab('lyrics')} className={`${chip} ${chipOff}`}>
              <MicVocal className="h-5 w-5" strokeWidth={1.6} />
            </button>
            <button type="button" aria-label="Queue" aria-pressed={false} onClick={() => setDrawerTab('queue')} className={`${chip} ${chipOff}`}>
              <ListMusic className="h-5 w-5" strokeWidth={1.6} />
              {playback.queue.length > 0 && (
                <span className="-mt-0.5 text-[9px] tabular-nums leading-none">{playback.queue.length}</span>
              )}
            </button>
            <button
              type="button"
              aria-label="Volume"
              aria-pressed={showVolume}
              onClick={() => setShowVolume((v) => !v)}
              className={`${chip} ${showVolume ? chipOn : chipOff}`}
            >
              <Volume2 className="h-5 w-5" strokeWidth={1.6} />
            </button>
          </div>

          {showVolume && (
            <div className="rise flex h-11 shrink-0 items-center gap-3 rounded-full border border-[rgba(244,241,234,0.14)] bg-[#1C1B18] px-4">
              <button
                type="button"
                aria-label={playback.volume === 0 ? 'Unmute' : 'Mute'}
                onClick={() => void changeVolume(playback.volume === 0 ? 0.8 : 0)}
                className="text-[#A09A8E]"
              >
                {playback.volume === 0 ? <VolumeX className="h-4 w-4" strokeWidth={1.6} /> : <Volume2 className="h-4 w-4" strokeWidth={1.6} />}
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
              <span className="w-7 text-right text-xs tabular-nums text-[#F4F1EA]">{Math.round(volumePct)}</span>
            </div>
          )}
        </div>
      )}

      {sheet === 'sleep' && (
        <ActionSheet label="Sleep timer" onClose={() => setSheet('none')}>
          <h3 className="px-2 pb-2 text-base font-semibold text-[#F4F1EA]">Sleep timer</h3>
          {sleepSection}
        </ActionSheet>
      )}

      {sheet === 'playlist' && track && <LocalPlaylistPicker track={track} onClose={() => setSheet('none')} />}

      {sheet === 'options' && (
        <ActionSheet label="Playback options" onClose={() => setSheet('none')}>
          <h3 className="px-2 pb-3 text-base font-semibold text-[#F4F1EA]">Playback options</h3>
          <div className="space-y-5">
            <div className="space-y-2">
              <p className="px-1 text-xs font-medium text-[#A09A8E]">Playback speed</p>
              <div role="group" aria-label="Playback speed" className="flex items-center gap-1 rounded-full border border-[rgba(244,241,234,0.08)] bg-[#131210] p-1">
                {PLAYBACK_SPEEDS.map((speed) => {
                  const active = Math.abs(playbackSpeed - speed) < 0.01;
                  return (
                    <button
                      key={speed}
                      type="button"
                      aria-pressed={active}
                      onClick={() => void useSettingsStore.getState().setPlaybackSpeed(speed)}
                      className={`flex-1 rounded-full py-2 text-xs font-medium tabular-nums transition-colors ${
                        active ? 'bg-[rgba(212,175,106,0.18)] text-[#D4AF6A]' : 'text-[#A09A8E]'
                      }`}
                    >
                      {speed}x
                    </button>
                  );
                })}
              </div>
            </div>

            {sleepSection}

            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2 px-1">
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
                    void loadAudioOutputDevices().finally(() => setDevicesLoading(false));
                  }}
                  className="flex h-8 w-8 items-center justify-center rounded-full border border-[rgba(244,241,234,0.08)] bg-[#131210] text-[#A09A8E] disabled:opacity-40"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${devicesLoading ? 'animate-spin' : ''}`} strokeWidth={1.5} />
                </button>
              </div>
              <ActionSheetItem
                label="System default"
                onClick={() => void selectAudioOutputDevice(null)}
                trailing={
                  !audioDevices.some((d) => d.isActive && !d.isDefault) ? <Check className="h-4 w-4 text-[#D4AF6A]" strokeWidth={1.8} /> : undefined
                }
              />
              {audioDevices.map((device) => (
                <ActionSheetItem
                  key={device.id}
                  label={`${device.name} (${device.kind})`}
                  onClick={() => void selectAudioOutputDevice(device.id)}
                  trailing={device.isActive ? <Check className="h-4 w-4 text-[#D4AF6A]" strokeWidth={1.8} /> : undefined}
                />
              ))}
            </div>

            <div className="border-t border-[rgba(244,241,234,0.08)] pt-2">
              {track && (
                <ActionSheetItem
                  icon={
                    downloading ? (
                      <Loader2 className="h-5 w-5 animate-spin text-[#D4AF6A]" strokeWidth={1.6} />
                    ) : downloaded ? (
                      <CheckCircle2 className="h-5 w-5 text-[#7FB685]" strokeWidth={1.6} />
                    ) : (
                      <Download className="h-5 w-5 text-[#A09A8E]" strokeWidth={1.6} />
                    )
                  }
                  label={
                    downloading
                      ? `Cancel download${downloadProgress !== null ? ` (${downloadProgress}%)` : ''}`
                      : downloaded
                        ? 'Downloaded for offline playback'
                        : 'Download track'
                  }
                  onClick={() => {
                    if (downloading) void cancelDownload(track.pluginId, track.id);
                    else if (!downloaded) void downloadTrack(track);
                    setSheet('none');
                  }}
                />
              )}
              <ActionSheetItem
                icon={<ScrollText className="h-5 w-5 text-[#A09A8E]" strokeWidth={1.6} />}
                label="Playback logs"
                onClick={() => {
                  setSheet('none');
                  setLogsOpen(true);
                }}
              />
              {track && (
                <ActionSheetItem
                  icon={<MoreHorizontal className="h-5 w-5 text-[#A09A8E]" strokeWidth={1.6} />}
                  label="Track options & playlists"
                  onClick={() => {
                    setSheet('none');
                    openContextMenu(track);
                  }}
                />
              )}
            </div>
          </div>
        </ActionSheet>
      )}

      <PlaybackLogsModal open={logsOpen} onClose={() => setLogsOpen(false)} />
    </div>
  );
}
