import type { ReactNode } from 'react';
import { usePlayerStore } from '../../stores/usePlayerStore';
import { clearPlayedLocal, restoreRemovedLocal, saveQueueAsLocalPlaylist } from '../../stores/localQueueActions';
import { QueueList } from './QueueList';
import { TrackArt } from './TrackArt';

/** Local queue: the shared queue list (swipe, drag reorder, Undo, save as playlist) bound to the player store. */
export function QueuePanel({ compact = false, headerActions }: { compact?: boolean; headerActions?: ReactNode }) {
  const playback = usePlayerStore((s) => s.playback);
  const play = usePlayerStore((s) => s.play);
  const reorderQueue = usePlayerStore((s) => s.reorderQueue);
  const removeFromQueue = usePlayerStore((s) => s.removeFromQueue);
  const clearQueue = usePlayerStore((s) => s.clearQueue);

  const queue = playback.queue;
  const activeIndex =
    playback.queueIndex ??
    (playback.currentTrack
      ? queue.findIndex((t) => t.id === playback.currentTrack?.id && t.pluginId === playback.currentTrack?.pluginId)
      : -1);

  return (
    <QueueList
      queue={queue}
      currentIndex={activeIndex >= 0 ? activeIndex : null}
      positionMs={playback.positionMs}
      compact={compact}
      headerActions={headerActions}
      emptyText="Queue is empty. Play or add tracks to build your up-next list."
      renderArt={(track, _kind, className) => <TrackArt src={track.artworkUrl} alt={track.title} className={className} />}
      onPlayIndex={(i) => void play(queue[i], queue)}
      onReorder={(from, to) => void reorderQueue(from, to)}
      onRemove={(i) => void removeFromQueue(i)}
      onRestore={(track, index) => void restoreRemovedLocal(track, index)}
      onClearPlayed={() => void clearPlayedLocal()}
      onClearQueue={() => void clearQueue()}
      onSave={saveQueueAsLocalPlaylist}
    />
  );
}
