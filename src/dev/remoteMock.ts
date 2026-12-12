import type { RemoteClient } from '../services/remoteClient';
import { setRemoteClientForMock, useRemoteControlStore, type RemoteSnapshot } from '../stores/useRemoteControlStore';
import { ALBUMS, artFor, QUEUE } from './mockData';

/**
 * Dev-only preview of the phone remote with fixture state (`?remoteMock=1`), so the UI can be
 * screenshotted in a desktop browser without a paired PC. Never active in production builds:
 * every entry point checks `import.meta.env.DEV`.
 */
export function remoteMockRequested(): boolean {
  if (!import.meta.env.DEV || typeof window === 'undefined') {
    return false;
  }
  return new URLSearchParams(window.location.search).get('remoteMock') === '1';
}

export function installRemoteMock(): void {
  if (!import.meta.env.DEV) {
    return;
  }
  const store = useRemoteControlStore;
  let revision = 1;
  const push = (patch: (s: RemoteSnapshot) => RemoteSnapshot) => {
    const s = store.getState().snapshot;
    if (s) {
      revision += 1;
      store.setState({ snapshot: { ...patch(s), revision, receivedAt: Date.now() }, dirty: false });
    }
  };
  const ok = () => Promise.resolve();
  const mock = {
    connect: () => {},
    disconnect: () => {},
    reconnectNow: () => {},
    toggle: ok,
    next: ok,
    prev: ok,
    seek: ok,
    setVolume: ok,
    setRepeat: ok,
    toggleShuffle: ok,
    playIndex: ok,
    // The store already applied these optimistically; the "server" just confirms with a new revision.
    remove: () => {
      push((s) => s);
      return ok();
    },
    reorder: () => {
      push((s) => s);
      return ok();
    },
    clearQueue: ok,
    enqueue: (source: { kind: string; id?: string }) => {
      const found = QUEUE.find((x) => source.kind === 'track' && x.id === source.id);
      push((s) => ({ ...s, queue: found ? [...s.queue, found] : s.queue }));
      return ok();
    },
    saveQueueAsPlaylist: ok,
    setLike: ok,
    addToPlaylist: ok,
    setSleepTimer: ok,
    cancelSleepTimer: ok,
    volumeStep: ok,
    search: (q: string) =>
      Promise.resolve({
        kind: 'tracks' as const,
        items: QUEUE.filter((x) => `${x.title} ${x.artists[0]} ${x.album}`.toLowerCase().includes(q.toLowerCase())),
        total: 0,
        offset: 0,
      }),
    browse: (what: string) =>
      Promise.resolve({
        kind: what,
        items: what === 'albums' ? ALBUMS : [],
        total: what === 'albums' ? ALBUMS.length : 0,
        offset: 0,
      }),
    getTracks: () => Promise.resolve({ kind: 'tracks' as const, items: QUEUE.slice(0, 5), total: 5, offset: 0 }),
    getLyrics: () => Promise.resolve({ kind: 'lyrics', track_id: 't1', lyrics: null }),
    fetchArt: (_kind: string, ids?: { id?: string }) => Promise.resolve(artFor(ids?.id ?? 't1')),
  } as unknown as RemoteClient;
  setRemoteClientForMock(mock);

  store.setState({
    mode: 'remote',
    activeHostId: 'mock',
    hosts: [{ id: 'mock', name: 'Living-room PC', port: 47821, addresses: ['127.0.0.1'] }],
    status: 'connected',
    serverName: 'Living-room PC',
    features: ['art', 'target_track', 'save_queue_playlist'],
    desktopOffline: false,
    snapshot: {
      playback: {
        status: 'playing',
        currentTrack: QUEUE[1],
        positionMs: 84_000,
        durationMs: QUEUE[1].durationMs,
        volume: 0.62,
        shuffle: true,
        repeatMode: 'one',
        queue: [],
        queueIndex: 1,
      },
      queue: QUEUE,
      currentIndex: 1,
      positionMs: 84_000,
      revision,
      receivedAt: Date.now(),
      sleepTimer: { mode: 'off' },
      liked: true,
    },
  });
}
