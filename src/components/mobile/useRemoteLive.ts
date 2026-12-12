import { useEffect, useState } from 'react';
import { estimatePositionMs, type RemoteSnapshot } from '../../stores/useRemoteControlStore';

/** Position of the desktop player, interpolated locally between server snapshots. */
export function useLivePositionMs(snapshot: RemoteSnapshot | null, intervalMs = 500): number {
  const [now, setNow] = useState(() => Date.now());
  const playing = snapshot?.playback.status === 'playing';
  useEffect(() => {
    if (!playing) {
      return;
    }
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [playing, intervalMs]);
  return snapshot ? estimatePositionMs(snapshot, now) : 0;
}
