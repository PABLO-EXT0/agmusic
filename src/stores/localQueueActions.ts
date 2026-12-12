import type { Track } from '../types';
import { useLibraryStore } from './useLibraryStore';
import { usePlayerStore } from './usePlayerStore';

/**
 * Local-queue edits composed from the existing player commands (no new backend commands):
 * "Clear played", Undo for a removed track, and "Save as playlist".
 */

/** Removes every track before the current one. */
export async function clearPlayedLocal(): Promise<void> {
  const { removeFromQueue } = usePlayerStore.getState();
  let guard = 0;
  for (;;) {
    const { queueIndex } = usePlayerStore.getState().playback;
    if (queueIndex === undefined || queueIndex <= 0 || guard++ > 1000) {
      return;
    }
    await removeFromQueue(0);
    if (usePlayerStore.getState().playback.queueIndex === queueIndex) {
      return; // the removal did not take effect; avoid looping
    }
  }
}

/** Puts a removed track back at its old index (append, then move). */
export async function restoreRemovedLocal(track: Track, index: number): Promise<void> {
  const { enqueue, reorderQueue } = usePlayerStore.getState();
  await enqueue(track);
  const last = usePlayerStore.getState().playback.queue.length - 1;
  const to = Math.max(0, Math.min(index, last));
  if (last > 0 && to !== last) {
    await reorderQueue(last, to);
  }
}

/** Creates a local playlist from the whole queue. Resolves false when creation fails. */
export async function saveQueueAsLocalPlaylist(name: string): Promise<boolean> {
  const { createPlaylist, addTrackToPlaylist } = useLibraryStore.getState();
  const queue = usePlayerStore.getState().playback.queue;
  if (queue.length === 0) {
    return false;
  }
  const created = await createPlaylist(name);
  if (!created) {
    return false;
  }
  for (const track of queue) {
    await addTrackToPlaylist(created.id, track);
  }
  return !useLibraryStore.getState().error;
}
