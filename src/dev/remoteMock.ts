import type { RemoteClient } from '../services/remoteClient';
import { setRemoteClientForMock, useRemoteControlStore, type RemoteSnapshot } from '../stores/useRemoteControlStore';
import type { Track } from '../types';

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

const HUES: Array<[string, string, string]> = [
  ['#e8a05a', '#8e3b5c', '#2a1a3a'],
  ['#4f8fa8', '#1d3b5c', '#0f1a2e'],
  ['#c9b06a', '#6b5a2a', '#1e1a0e'],
  ['#7fb685', '#2c5a4a', '#0e2420'],
  ['#d96b6b', '#7a2a3c', '#24111a'],
  ['#9a82d0', '#4a3a8a', '#1a1438'],
  ['#e0d6c0', '#8a7f66', '#2e2a22'],
  ['#f08a5d', '#b83b5e', '#3a1530'],
];

function artFor(seed: string): string {
  let h = 0;
  for (const ch of seed) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const [a, b, c] = HUES[h % HUES.length];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset=".6" stop-color="${b}"/><stop offset="1" stop-color="${c}"/></linearGradient></defs><rect width="100" height="100" fill="url(#g)"/></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

const t = (id: string, title: string, artist: string, album: string, secs: number): Track => ({
  id,
  pluginId: 'mock',
  title,
  artists: [artist],
  album,
  durationMs: secs * 1000,
});

const QUEUE: Track[] = [
  t('t0', 'Last Light Over Water', 'Halden Row', 'Glass Meridian', 201),
  t('t1', 'Neon Cathedral', 'Halden Row', 'Glass Meridian', 223),
  t('t2', 'Salt Flats at Dusk', 'Marrow & Pine', 'Low Season', 238),
  t('t3', 'Paper Lanterns', 'Odessa Vale', 'Embers, Vol. 2', 197),
  t('t4', 'Low Tide Radio', 'The Quiet Hours', 'Static Bloom', 262),
  t('t5', 'Velvet Static', 'Kiln', 'Static Bloom', 214),
  t('t6', 'Northbound', 'Anya Lorne', 'Meridian', 245),
  t('t7', 'Cartographer', 'Glass Meridian', 'Atlas', 231),
  t('t8', 'Harbour Lights', 'Halden Row', 'Low Season', 207),
  t('t9', 'Ashes in Stereo', 'Halden Row', 'Embers, Vol. 2', 219),
];

const ALBUMS = [
  ['a1', 'Glass Meridian', 'Halden Row'],
  ['a2', 'Low Season', 'Halden Row'],
  ['a3', 'Embers, Vol. 2', 'Halden Row'],
  ['a4', 'Static Bloom', 'The Quiet Hours'],
  ['a5', 'Atlas', 'Glass Meridian'],
  ['a6', 'Meridian', 'Anya Lorne'],
].map(([id, title, artist]) => ({ id, pluginId: 'mock', title, artists: [artist] }));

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
