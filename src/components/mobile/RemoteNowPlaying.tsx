import {
  Cast,
  Loader2,
  MoreVertical,
  Pause,
  Play,
  Repeat,
  Shuffle,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { RemoteArt } from './RemoteArt';
import { RemoteLyrics } from './RemoteLyrics';
import { RemoteTrackActions } from './RemoteTrackActions';
import { RemoteWaveform } from './RemoteWaveform';
import { RemoteSheet, sheetAction } from './RemoteSheet';
import { useLivePositionMs } from './useRemoteLive';
import { remoteHaptic } from './remoteHaptics';
import {
  applySeekDelta,
  classifyArtSwipe,
  doubleTapSeekDelta,
  formatRemainingMs,
  isDoubleTap,
  SEEK_STEP_MS,
  type TapPoint,
} from './remoteMath';
import { useNavigationStore } from '../../stores/useNavigationStore';
import { useRemoteControlStore } from '../../stores/useRemoteControlStore';
import type { RepeatMode } from '../../types';
import { extractArtworkColor } from '../../utils/extractArtworkColor';
import { formatDurationMs } from '../shared/format';

const NEXT_REPEAT: Record<RepeatMode, RepeatMode> = { off: 'all', all: 'one', one: 'off' };

/** Art-derived glow color (`"r, g, b"`) for the current track, or null until known. */
function useAmbientRgb(trackId: string | undefined): string | null {
  const fetchArt = useRemoteControlStore((s) => s.fetchArt);
  const [rgb, setRgb] = useState<string | null>(null);
  useEffect(() => {
    if (!trackId) {
      setRgb(null);
      return;
    }
    let cancelled = false;
    void fetchArt('current', { id: trackId })
      .then((url) => extractArtworkColor(url ?? undefined, trackId))
      .then((c) => {
        if (!cancelled) setRgb(c);
      });
    return () => {
      cancelled = true;
    };
  }, [fetchArt, trackId]);
  return rgb;
}

/** Now Playing view that mirrors and controls the paired desktop player. */
export function RemoteNowPlaying() {
  const snapshot = useRemoteControlStore((s) => s.snapshot);
  const status = useRemoteControlStore((s) => s.status);
  const serverName = useRemoteControlStore((s) => s.serverName);
  const toggle = useRemoteControlStore((s) => s.toggle);
  const next = useRemoteControlStore((s) => s.next);
  const prev = useRemoteControlStore((s) => s.prev);
  const seek = useRemoteControlStore((s) => s.seek);
  const setVolume = useRemoteControlStore((s) => s.setVolume);
  const setRepeat = useRemoteControlStore((s) => s.setRepeat);
  const toggleShuffle = useRemoteControlStore((s) => s.toggleShuffle);
  const getLyrics = useRemoteControlStore((s) => s.getLyrics);
  const setMode = useRemoteControlStore((s) => s.setMode);
  const disconnect = useRemoteControlStore((s) => s.disconnect);
  const setActiveTab = useNavigationStore((s) => s.setActiveTab);
  const [showLyrics, setShowLyrics] = useState(false);
  const [showVolume, setShowVolume] = useState(false);
  const [menu, setMenu] = useState(false);
  const [scrub, setScrub] = useState<number | null>(null);
  const [flash, setFlash] = useState<{ key: number; text: string; side: 'left' | 'right' } | null>(null);
  const [dragX, setDragX] = useState(0);

  const livePosition = useLivePositionMs(snapshot);
  const track = snapshot?.playback.currentTrack;
  const ambient = useAmbientRgb(track?.id);

  const gesture = useRef<{ x: number; y: number; id: number; moved: boolean } | null>(null);
  const lastTap = useRef<TapPoint | null>(null);
  const flashKey = useRef(0);
  useEffect(() => {
    if (!flash) return;
    const t = setTimeout(() => setFlash(null), 700);
    return () => clearTimeout(t);
  }, [flash]);

  if (!snapshot) {
    return (
      <div className="flex flex-col items-center gap-3 p-10 text-sm text-[#A09A8E]">
        <Loader2 className="h-5 w-5 animate-spin text-[#D4AF6A]" strokeWidth={1.5} />
        Waiting for the desktop...
      </div>
    );
  }

  const { playback } = snapshot;
  const durationMs = playback.durationMs || track?.durationMs || 0;
  const positionMs = Math.min(durationMs || Infinity, scrub ?? livePosition);
  const volumePct = Math.round(playback.volume * 100);
  const playing = playback.status === 'playing';
  const loading = playback.status === 'loading';
  const live = status === 'connected';
  const repeatOn = playback.repeatMode !== 'off';

  const side =
    'press relative flex h-11 w-11 items-center justify-center rounded-full active:bg-[#1C1B18]';

  const artPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const g = gesture.current;
    gesture.current = null;
    setDragX(0);
    if (!g || g.id !== e.pointerId) return;
    const dx = e.clientX - g.x;
    const dy = e.clientY - g.y;
    const swipe = classifyArtSwipe(dx, dy);
    if (swipe) {
      lastTap.current = null;
      remoteHaptic('skip');
      void (swipe === 'next' ? next() : prev());
      return;
    }
    if (Math.abs(dx) > 10 || Math.abs(dy) > 10) return;
    const tap: TapPoint = { t: Date.now(), x: e.clientX, y: e.clientY };
    if (isDoubleTap(lastTap.current, tap)) {
      lastTap.current = null;
      const rect = e.currentTarget.getBoundingClientRect();
      const delta = doubleTapSeekDelta(e.clientX, rect.left, rect.width);
      if (durationMs > 0) {
        remoteHaptic('tap');
        void seek(applySeekDelta(livePosition, delta, durationMs));
        flashKey.current += 1;
        setFlash({
          key: flashKey.current,
          text: `${delta < 0 ? '-' : '+'}${SEEK_STEP_MS / 1000}s`,
          side: delta < 0 ? 'left' : 'right',
        });
      }
    } else {
      lastTap.current = tap;
    }
  };

  return (
    <div
      className="relative isolate mx-auto flex h-full min-h-0 w-full max-w-md flex-col gap-2 px-5 pb-2 pt-1"
      style={ambient ? ({ '--art-ambient-rgb': ambient } as React.CSSProperties) : undefined}
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-[-30%] top-[-10%] -z-10 h-[62%] opacity-80"
        style={{
          background: 'radial-gradient(55% 60% at 50% 30%, rgba(var(--art-ambient-rgb), 1), transparent 72%)',
          transition: 'opacity var(--dur-slow) var(--ease-vesper)',
        }}
      />

      <div className="flex shrink-0 items-center justify-between">
        <button
          type="button"
          aria-label="Play on this phone instead"
          onClick={() => setMode('phone')}
          className="press flex h-10 w-10 items-center justify-center rounded-full text-[#A09A8E] active:bg-[#1C1B18]"
        >
          <Cast className="h-5 w-5" strokeWidth={1.6} />
        </button>
        <div className="flex h-[34px] min-w-0 items-center gap-2 rounded-full border border-[rgba(244,241,234,0.14)] bg-[rgba(19,18,16,0.7)] px-3.5 text-[12.5px] text-[#A09A8E] backdrop-blur">
          <span
            aria-hidden="true"
            className={`h-[7px] w-[7px] shrink-0 rounded-full ${live ? 'bg-[#7FB685] shadow-[0_0_8px_#7FB685]' : 'bg-[#D4A359]'}`}
          />
          <span className="min-w-0 truncate">
            <b className="font-semibold text-[#F4F1EA]">{serverName ?? 'Your computer'}</b>
            {' · '}
            {live ? 'connected' : status === 'reconnecting' || status === 'connecting' ? 'reconnecting' : 'offline'}
          </span>
        </div>
        <button
          type="button"
          aria-label="More"
          onClick={() => {
            remoteHaptic('sheet');
            setMenu(true);
          }}
          className="press flex h-10 w-10 items-center justify-center rounded-full text-[#A09A8E] active:bg-[#1C1B18]"
        >
          <MoreVertical className="h-5 w-5" strokeWidth={1.6} />
        </button>
      </div>

      {showLyrics ? (
        <div className="min-h-24 flex-1 overflow-y-auto overscroll-contain">
          <RemoteLyrics trackId={track?.id} positionMs={positionMs} load={getLyrics} />
        </div>
      ) : (
        <div className="flex min-h-24 flex-1 items-center justify-center [container-type:size]">
          <div
            data-testid="remote-art-gestures"
            className="relative aspect-square w-[min(100cqw,100cqh)] shrink-0"
            style={{
              touchAction: 'pan-y',
              transform: `translateX(${dragX}px)`,
              transition: gesture.current ? 'none' : 'transform var(--dur-base) var(--ease-vesper)',
            }}
            onPointerDown={(e) => {
              gesture.current = { x: e.clientX, y: e.clientY, id: e.pointerId, moved: false };
            }}
            onPointerMove={(e) => {
              const g = gesture.current;
              if (!g || g.id !== e.pointerId) return;
              const dx = e.clientX - g.x;
              if (Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(e.clientY - g.y)) {
                g.moved = true;
                setDragX(Math.max(-80, Math.min(80, dx * 0.45)));
              }
            }}
            onPointerUp={artPointerUp}
            onPointerCancel={() => {
              gesture.current = null;
              setDragX(0);
            }}
          >
            <RemoteArt
              kind="current"
              id={track?.id}
              alt={track?.title ?? ''}
              className="h-full w-full rounded-[24px] bg-[#131210] shadow-[0_30px_60px_-18px_rgba(var(--art-ambient-rgb),0.9)]"
              iconClassName="h-12 w-12"
            />
            {flash && (
              <span
                key={flash.key}
                aria-live="polite"
                className={`rise pointer-events-none absolute top-1/2 -translate-y-1/2 rounded-full bg-black/60 px-3 py-1.5 text-sm font-semibold text-[#F4F1EA] ${
                  flash.side === 'left' ? 'left-4' : 'right-4'
                }`}
              >
                {flash.text}
              </span>
            )}
          </div>
        </div>
      )}

      <div className="relative min-w-0 shrink-0 px-1">
        <h3 className="truncate text-xl font-bold leading-tight tracking-tight text-[#F4F1EA]">
          {track ? track.title : 'Nothing playing'}
        </h3>
        <p className="truncate text-sm leading-tight text-[#A09A8E]">
          {track ? [track.artists.join(', '), track.album].filter(Boolean).join(' · ') : ' '}
        </p>
        {playback.error && <p className="text-xs text-[#D96B6B]">{playback.error}</p>}
      </div>

      <div className="shrink-0 px-1">
        <RemoteWaveform
          trackId={track?.id}
          positionMs={positionMs}
          durationMs={durationMs}
          disabled={!track || durationMs === 0}
          onScrub={setScrub}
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
          aria-label="Shuffle"
          aria-pressed={playback.shuffle}
          onClick={() => {
            remoteHaptic('tap');
            void toggleShuffle();
          }}
          className={`${side} ${playback.shuffle ? 'text-[#D4AF6A]' : 'text-[#A09A8E]'}`}
        >
          <Shuffle className="h-5 w-5" strokeWidth={1.6} />
        </button>
        <button
          type="button"
          aria-label="Previous"
          onClick={() => {
            remoteHaptic('skip');
            void prev();
          }}
          className={`${side} text-[#F4F1EA]`}
        >
          <SkipBack className="h-6 w-6" strokeWidth={1.6} fill="currentColor" />
        </button>
        <button
          type="button"
          aria-label={playing ? 'Pause' : 'Play'}
          onClick={() => {
            remoteHaptic('play');
            void toggle();
          }}
          className="press flex h-16 w-16 items-center justify-center rounded-full bg-gradient-to-br from-[#E6C585] to-[#C69B4F] text-[#14110A] shadow-[0_12px_30px_-8px_rgba(212,175,106,0.6),0_0_0_6px_rgba(212,175,106,0.1)] [@media(min-height:720px)]:h-[72px] [@media(min-height:720px)]:w-[72px]"
        >
          {loading ? (
            <Loader2 className="h-7 w-7 animate-spin" strokeWidth={1.6} />
          ) : playing ? (
            <Pause className="h-7 w-7" strokeWidth={1.6} fill="currentColor" />
          ) : (
            <Play className="h-7 w-7" strokeWidth={1.6} fill="currentColor" />
          )}
        </button>
        <button
          type="button"
          aria-label="Next"
          onClick={() => {
            remoteHaptic('skip');
            void next();
          }}
          className={`${side} text-[#F4F1EA]`}
        >
          <SkipForward className="h-6 w-6" strokeWidth={1.6} fill="currentColor" />
        </button>
        <button
          type="button"
          aria-label={`Repeat ${playback.repeatMode}`}
          aria-pressed={repeatOn}
          onClick={() => {
            remoteHaptic('tap');
            void setRepeat(NEXT_REPEAT[playback.repeatMode]);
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

      <RemoteTrackActions
        lyricsOpen={showLyrics}
        onToggleLyrics={() => setShowLyrics((v) => !v)}
        volumeOpen={showVolume}
        onToggleVolume={() => setShowVolume((v) => !v)}
      />

      {showVolume && (
        <div className="rise flex h-11 shrink-0 items-center gap-3 rounded-full border border-[rgba(244,241,234,0.14)] bg-[#1C1B18] px-4">
          <button
            type="button"
            aria-label={playback.volume === 0 ? 'Unmute' : 'Mute'}
            onClick={() => void setVolume(playback.volume === 0 ? 0.5 : 0)}
            className="text-[#A09A8E]"
          >
            {playback.volume === 0 ? (
              <VolumeX className="h-4 w-4" strokeWidth={1.6} />
            ) : (
              <Volume2 className="h-4 w-4" strokeWidth={1.6} />
            )}
          </button>
          <input
            type="range"
            aria-label="Desktop volume"
            min={0}
            max={100}
            value={volumePct}
            onChange={(e) => void setVolume(Number(e.target.value) / 100)}
            style={{
              background: `linear-gradient(to right, #D4AF6A ${volumePct}%, rgba(244, 241, 234, 0.14) ${volumePct}%)`,
            }}
            className="vesper-range h-[3px] w-full rounded-full"
          />
          <span className="w-7 text-right text-xs tabular-nums text-[#F4F1EA]">{volumePct}</span>
        </div>
      )}

      {menu && (
        <RemoteSheet label="Remote options" onClose={() => setMenu(false)}>
          <button
            type="button"
            className={sheetAction}
            onClick={() => {
              setMenu(false);
              setActiveTab('settings');
            }}
          >
            Settings
          </button>
          <button
            type="button"
            className={sheetAction}
            onClick={() => {
              setMenu(false);
              setMode('phone');
            }}
          >
            Play on this phone instead
          </button>
          <button
            type="button"
            className={`${sheetAction} text-[#D96B6B]`}
            onClick={() => {
              setMenu(false);
              disconnect();
            }}
          >
            Disconnect
          </button>
        </RemoteSheet>
      )}
    </div>
  );
}
