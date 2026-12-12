import { Loader2, Pause, Play, SkipForward } from 'lucide-react';
import { useRemoteControlStore } from '../../stores/useRemoteControlStore';
import { remoteHaptic } from './remoteHaptics';
import { RemoteArt } from './RemoteArt';
import { useLivePositionMs } from './useRemoteLive';

/** Docked mini-player shown above the bottom nav on Queue and Library. Tap the info to open Now Playing. */
export function RemoteMiniPlayer({ onOpen }: { onOpen: () => void }) {
  const snapshot = useRemoteControlStore((s) => s.snapshot);
  const toggle = useRemoteControlStore((s) => s.toggle);
  const next = useRemoteControlStore((s) => s.next);
  const positionMs = useLivePositionMs(snapshot, 1000);
  const track = snapshot?.playback.currentTrack;
  if (!snapshot || !track) {
    return null;
  }
  const durationMs = snapshot.playback.durationMs || track.durationMs || 0;
  const pct = durationMs ? Math.min(100, (positionMs / durationMs) * 100) : 0;
  const playing = snapshot.playback.status === 'playing';
  const loading = snapshot.playback.status === 'loading';
  return (
    <div className="relative mx-3 mb-2 shrink-0 overflow-hidden rounded-[18px] border border-[rgba(244,241,234,0.14)] bg-[#1C1B18] shadow-[0_10px_30px_-12px_#000]">
      <div className="flex items-center gap-3 p-2">
        <button
          type="button"
          aria-label="Open Now Playing"
          onClick={onOpen}
          className="press flex min-w-0 flex-1 items-center gap-3 text-left"
        >
          <RemoteArt kind="current" id={track.id} className="h-11 w-11 shrink-0 rounded-[10px]" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-semibold text-[#F4F1EA]">{track.title}</span>
            <span className="block truncate text-xs text-[#A09A8E]">{track.artists.join(', ')}</span>
          </span>
        </button>
        <button
          type="button"
          aria-label="Next"
          onClick={() => {
            remoteHaptic('skip');
            void next();
          }}
          className="press flex h-11 w-11 shrink-0 items-center justify-center text-[#A09A8E]"
        >
          <SkipForward className="h-5 w-5" strokeWidth={1.6} />
        </button>
        <button
          type="button"
          aria-label={playing ? 'Pause' : 'Play'}
          onClick={() => {
            remoteHaptic('play');
            void toggle();
          }}
          className="press flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[#D4AF6A] text-[#14110A]"
        >
          {loading ? (
            <Loader2 className="h-5 w-5 animate-spin" strokeWidth={1.8} />
          ) : playing ? (
            <Pause className="h-5 w-5" strokeWidth={1.8} fill="currentColor" />
          ) : (
            <Play className="h-5 w-5" strokeWidth={1.8} fill="currentColor" />
          )}
        </button>
      </div>
      <div className="absolute inset-x-3 bottom-0 h-[2px] rounded-full bg-[rgba(244,241,234,0.1)]" aria-hidden="true">
        <div className="h-full rounded-full bg-[#D4AF6A]" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}
