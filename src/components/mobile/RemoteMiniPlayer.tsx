import { useRemoteControlStore } from '../../stores/useRemoteControlStore';
import { pulse } from '../../utils/pulse';
import { MiniPlayer } from '../shared/MiniPlayer';
import { RemoteArt } from './RemoteArt';
import { useLivePositionMs } from './useRemoteLive';

/** Remote binding of the shared docked mini-player. Tap the info to open Now Playing. */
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
  return (
    <MiniPlayer
      title={track.title}
      subtitle={track.artists.join(', ')}
      art={<RemoteArt kind="current" id={track.id} className="h-11 w-11 shrink-0 rounded-[10px]" />}
      playing={snapshot.playback.status === 'playing'}
      loading={snapshot.playback.status === 'loading'}
      progressPct={durationMs ? (positionMs / durationMs) * 100 : 0}
      onOpen={onOpen}
      onToggle={() => {
        pulse('play');
        void toggle();
      }}
      onNext={() => {
        pulse('skip');
        void next();
      }}
    />
  );
}
