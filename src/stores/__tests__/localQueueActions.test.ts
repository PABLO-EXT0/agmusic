import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Track } from '../../types';

const player = {
  playback: { queue: [] as Track[], queueIndex: undefined as number | undefined },
  removeFromQueue: vi.fn(),
  enqueue: vi.fn(),
  reorderQueue: vi.fn(),
};
const library = {
  error: null as string | null,
  createPlaylist: vi.fn(),
  addTrackToPlaylist: vi.fn(),
};

vi.mock('../usePlayerStore', () => ({ usePlayerStore: { getState: () => player } }));
vi.mock('../useLibraryStore', () => ({ useLibraryStore: { getState: () => library } }));

import { clearPlayedLocal, restoreRemovedLocal, saveQueueAsLocalPlaylist } from '../localQueueActions';

const t = (id: string): Track => ({ id, pluginId: 'p', title: id, artists: ['a'], durationMs: 1000 });

beforeEach(() => {
  vi.clearAllMocks();
  library.error = null;
  player.playback = { queue: [t('a'), t('b'), t('c'), t('d')], queueIndex: 2 };
});

describe('clearPlayedLocal', () => {
  it('removes tracks before the current one until it is first', async () => {
    player.removeFromQueue.mockImplementation(async () => {
      player.playback = { queue: player.playback.queue.slice(1), queueIndex: (player.playback.queueIndex ?? 0) - 1 };
    });
    await clearPlayedLocal();
    expect(player.removeFromQueue).toHaveBeenCalledTimes(2);
    expect(player.removeFromQueue).toHaveBeenCalledWith(0);
    expect(player.playback.queueIndex).toBe(0);
  });

  it('does nothing when nothing is played', async () => {
    player.playback = { queue: [t('a')], queueIndex: 0 };
    await clearPlayedLocal();
    expect(player.removeFromQueue).not.toHaveBeenCalled();
  });

  it('stops if a removal had no effect', async () => {
    player.removeFromQueue.mockResolvedValue(undefined);
    await clearPlayedLocal();
    expect(player.removeFromQueue).toHaveBeenCalledTimes(1);
  });
});

describe('restoreRemovedLocal', () => {
  it('appends then moves the track back to its old index', async () => {
    player.enqueue.mockImplementation(async (track: Track) => {
      player.playback = { ...player.playback, queue: [...player.playback.queue, track] };
    });
    await restoreRemovedLocal(t('x'), 1);
    expect(player.enqueue).toHaveBeenCalled();
    expect(player.reorderQueue).toHaveBeenCalledWith(4, 1);
  });

  it('skips the move when the old index is the end', async () => {
    player.enqueue.mockImplementation(async (track: Track) => {
      player.playback = { ...player.playback, queue: [...player.playback.queue, track] };
    });
    await restoreRemovedLocal(t('x'), 99);
    expect(player.reorderQueue).not.toHaveBeenCalled();
  });
});

describe('saveQueueAsLocalPlaylist', () => {
  it('creates a playlist and adds every queued track in order', async () => {
    library.createPlaylist.mockResolvedValue({ id: 'pl1' });
    expect(await saveQueueAsLocalPlaylist('Mix')).toBe(true);
    expect(library.createPlaylist).toHaveBeenCalledWith('Mix');
    expect(library.addTrackToPlaylist.mock.calls.map((c) => c[1].id)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('returns false when the playlist cannot be created or the queue is empty', async () => {
    library.createPlaylist.mockResolvedValue(null);
    expect(await saveQueueAsLocalPlaylist('Mix')).toBe(false);
    expect(library.addTrackToPlaylist).not.toHaveBeenCalled();
    player.playback = { queue: [], queueIndex: undefined };
    expect(await saveQueueAsLocalPlaylist('Mix')).toBe(false);
  });
});
