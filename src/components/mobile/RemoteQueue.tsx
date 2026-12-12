import { useRemoteControlStore } from '../../stores/useRemoteControlStore';
import { QueueList } from '../shared/QueueList';
import { RemoteArt } from './RemoteArt';
import { useLivePositionMs } from './useRemoteLive';

// Kept for backward compatibility with earlier tests/callers.
export const SWIPE_REMOVE_THRESHOLD = 80;
export const SWIPE_MAX = 120;

/** Clamp a horizontal drag to leftward-only movement. */
export function clampSwipe(dx: number): number {
  return Math.max(-SWIPE_MAX, Math.min(0, dx));
}

/** True when a released swipe is far enough left to remove the row. */
export function shouldRemoveOnSwipe(dx: number): boolean {
  return dx <= -SWIPE_REMOVE_THRESHOLD;
}

/** Remote queue: the shared queue list bound to the paired desktop's queue. All edits carry the queue revision. */
export function RemoteQueue() {
  const snapshot = useRemoteControlStore((s) => s.snapshot);
  const staleNotice = useRemoteControlStore((s) => s.staleNotice);
  const playIndex = useRemoteControlStore((s) => s.playIndex);
  const reorder = useRemoteControlStore((s) => s.reorder);
  const removeAt = useRemoteControlStore((s) => s.removeAt);
  const clearQueue = useRemoteControlStore((s) => s.clearQueue);
  const clearPlayed = useRemoteControlStore((s) => s.clearPlayed);
  const restoreRemoved = useRemoteControlStore((s) => s.restoreRemoved);
  const saveQueueAsPlaylist = useRemoteControlStore((s) => s.saveQueueAsPlaylist);
  const positionMs = useLivePositionMs(snapshot ?? null, 5000);

  return (
    <QueueList
      queue={snapshot?.queue ?? []}
      currentIndex={snapshot?.currentIndex ?? null}
      positionMs={positionMs}
      staleNotice={staleNotice}
      emptyText="The desktop queue is empty."
      renderArt={(track, kind, className) =>
        kind === 'current' ? (
          <RemoteArt kind="current" id={track.id} className={className} />
        ) : (
          <RemoteArt kind="track" pluginId={track.pluginId} id={track.id} className={className} />
        )
      }
      onPlayIndex={(i) => void playIndex(i)}
      onReorder={(from, to) => void reorder(from, to)}
      onRemove={(i) => void removeAt(i)}
      onRestore={(track, index) => void restoreRemoved(track, index)}
      onClearPlayed={() => void clearPlayed()}
      onClearQueue={() => void clearQueue()}
      onSave={saveQueueAsPlaylist}
    />
  );
}
