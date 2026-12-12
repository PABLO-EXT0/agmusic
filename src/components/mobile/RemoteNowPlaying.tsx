import {
  Loader2,
  Mic2,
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
import { useEffect, useState } from 'react';
import { RemoteArt } from './RemoteArt';
import { RemoteLyrics } from './RemoteLyrics';
import { RemoteTrackActions } from './RemoteTrackActions';
import { estimatePositionMs, useRemoteControlStore } from '../../stores/useRemoteControlStore';
import type { RepeatMode } from '../../types';
import { triggerHaptic } from '../../utils/haptics';
import { formatDurationMs } from '../shared/format';

const NEXT_REPEAT: Record<RepeatMode, RepeatMode> = { off: 'all', all: 'one', one: 'off' };

/** Now Playing view that mirrors and controls the paired desktop player. */
export function RemoteNowPlaying() {
  const snapshot = useRemoteControlStore((s) => s.snapshot);
  const toggle = useRemoteControlStore((s) => s.toggle);
  const next = useRemoteControlStore((s) => s.next);
  const prev = useRemoteControlStore((s) => s.prev);
  const seek = useRemoteControlStore((s) => s.seek);
  const setVolume = useRemoteControlStore((s) => s.setVolume);
  const setRepeat = useRemoteControlStore((s) => s.setRepeat);
  const toggleShuffle = useRemoteControlStore((s) => s.toggleShuffle);
  const getLyrics = useRemoteControlStore((s) => s.getLyrics);
  const [showLyrics, setShowLyrics] = useState(false);

  // Interpolate the position locally between server snapshots.
  const [now, setNow] = useState(() => Date.now());
  const playing = snapshot?.playback.status === 'playing';
  useEffect(() => {
    if (!playing) {
      return;
    }
    const id = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(id);
  }, [playing]);

  // Local scrub value so the thumb does not jump while dragging.
  const [scrub, setScrub] = useState<number | null>(null);

  if (!snapshot) {
    return (
      <div className="flex flex-col items-center gap-3 p-10 text-sm text-[#A09A8E]">
        <Loader2 className="h-5 w-5 animate-spin text-[#D4AF6A]" strokeWidth={1.5} />
        Waiting for the desktop...
      </div>
    );
  }

  const { playback } = snapshot;
  const track = playback.currentTrack;
  const durationMs = playback.durationMs || track?.durationMs || 0;
  const positionMs = Math.min(durationMs || Infinity, scrub ?? estimatePositionMs(snapshot, now));
  const progressPct = durationMs ? Math.min(100, (positionMs / durationMs) * 100) : 0;
  const volumePct = Math.round(playback.volume * 100);
  const loading = playback.status === 'loading';
  const RepeatIcon = playback.repeatMode === 'one' ? Repeat1 : Repeat;

  const side =
    'flex h-10 w-10 items-center justify-center rounded-full transition active:scale-90 active:bg-[#1C1B18]';

  return (
    <div className="mx-auto flex h-full min-h-0 w-full max-w-md flex-col gap-2 px-5 pb-1 pt-2">
      {showLyrics ? (
        <div className="min-h-24 flex-1 overflow-y-auto overscroll-contain">
          <RemoteLyrics trackId={track?.id} positionMs={positionMs} load={getLyrics} />
        </div>
      ) : (
        <div className="flex min-h-24 flex-1 items-center justify-center [container-type:size]">
          <RemoteArt
            kind="current"
            id={track?.id}
            alt={track?.title ?? ''}
            className="aspect-square w-[min(100cqw,100cqh)] shrink-0 rounded-[8px] bg-[#131210]"
            iconClassName="h-12 w-12"
          />
        </div>
      )}

      <div className="min-w-0 shrink-0 space-y-0.5">
        <h3 className="truncate text-base font-semibold text-[#F4F1EA]">
          {track ? track.title : 'Nothing playing'}
        </h3>
        <p className="truncate text-sm leading-tight text-[#A09A8E]">{track ? track.artists.join(', ') : ' '}</p>
        {playback.error && <p className="text-xs text-[#D96B6B]">{playback.error}</p>}
      </div>

      <div className="shrink-0 space-y-1">
        <input
          type="range"
          aria-label="Seek playback position"
          min={0}
          max={durationMs || 100}
          value={durationMs ? positionMs : 0}
          disabled={!track || durationMs === 0}
          onChange={(e) => setScrub(Number(e.target.value))}
          onPointerUp={() => {
            if (scrub !== null) {
              void seek(scrub);
              setScrub(null);
            }
          }}
          onKeyUp={() => {
            if (scrub !== null) {
              void seek(scrub);
              setScrub(null);
            }
          }}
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

      <div className="flex shrink-0 items-center justify-between">
        <button
          type="button"
          aria-label="Shuffle"
          aria-pressed={playback.shuffle}
          onClick={() => {
            triggerHaptic();
            void toggleShuffle();
          }}
          className={`${side} ${playback.shuffle ? 'text-[#D4AF6A]' : 'text-[#A09A8E]'}`}
        >
          <Shuffle className="h-5 w-5" strokeWidth={1.5} />
        </button>
        <button type="button" aria-label="Previous" onClick={() => void prev()} className={`${side} text-[#F4F1EA]`}>
          <SkipBack className="h-6 w-6" strokeWidth={1.5} />
        </button>
        <button
          type="button"
          aria-label={playing ? 'Pause' : 'Play'}
          onClick={() => {
            triggerHaptic('medium');
            void toggle();
          }}
          className="flex h-14 w-14 items-center justify-center rounded-full bg-[#F4F1EA] text-[#0A0A09] active:bg-[#EAE5DA]"
        >
          {loading ? (
            <Loader2 className="h-6 w-6 animate-spin" strokeWidth={1.5} />
          ) : playing ? (
            <Pause className="h-6 w-6" strokeWidth={1.5} />
          ) : (
            <Play className="h-6 w-6" strokeWidth={1.5} />
          )}
        </button>
        <button type="button" aria-label="Next" onClick={() => void next()} className={`${side} text-[#F4F1EA]`}>
          <SkipForward className="h-6 w-6" strokeWidth={1.5} />
        </button>
        <button
          type="button"
          aria-label={`Repeat ${playback.repeatMode}`}
          aria-pressed={playback.repeatMode !== 'off'}
          onClick={() => void setRepeat(NEXT_REPEAT[playback.repeatMode])}
          className={`${side} ${playback.repeatMode !== 'off' ? 'text-[#D4AF6A]' : 'text-[#A09A8E]'}`}
        >
          <RepeatIcon className="h-5 w-5" strokeWidth={1.5} />
        </button>
      </div>

      <RemoteTrackActions />

      <div className="flex shrink-0 items-center gap-3 py-1">
        <button
          type="button"
          aria-label={playback.volume === 0 ? 'Unmute' : 'Mute'}
          onClick={() => void setVolume(playback.volume === 0 ? 0.5 : 0)}
          className="text-[#A09A8E]"
        >
          {playback.volume === 0 ? (
            <VolumeX className="h-4 w-4" strokeWidth={1.5} />
          ) : (
            <Volume2 className="h-4 w-4" strokeWidth={1.5} />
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
      </div>

      <button
        type="button"
        aria-pressed={showLyrics}
        onClick={() => setShowLyrics((v) => !v)}
        className={`flex min-h-10 shrink-0 items-center justify-center gap-2 rounded-[8px] text-sm active:bg-[#1C1B18] ${
          showLyrics ? 'text-[#D4AF6A]' : 'text-[#A09A8E]'
        }`}
      >
        <Mic2 className="h-4 w-4" strokeWidth={1.5} />
        Lyrics
      </button>
    </div>
  );
}
