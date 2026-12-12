import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../services/tauri', () => ({
  remoteClientStoreToken: vi.fn(async () => {}),
  remoteClientGetToken: vi.fn(async () => 'tok'),
  remoteClientDeleteToken: vi.fn(async () => {}),
}));

import { RemoteError, type RemoteClientOptions, type RemoteStatePayload } from '../../services/remoteClient';
import * as tauri from '../../services/tauri';
import type { Track } from '../../types';
import {
  estimatePositionMs,
  setRemoteClientFactory,
  useRemoteControlStore,
} from '../useRemoteControlStore';

const track = (id: string): Track => ({
  id,
  pluginId: 'p',
  title: `T${id}`,
  artists: [],
  durationMs: 100_000,
});

function payload(over: Partial<RemoteStatePayload> = {}): RemoteStatePayload {
  const queue = [track('a'), track('b'), track('c')];
  return {
    playback: {
      status: 'playing',
      currentTrack: queue[1],
      positionMs: 1000,
      durationMs: 100_000,
      volume: 0.5,
      shuffle: false,
      repeatMode: 'off',
      queue: [],
      queueIndex: 1,
    },
    queue,
    current_index: 1,
    position_ms: 1000,
    queue_revision: 7,
    ts: 0,
    ...over,
  };
}

class FakeClient {
  calls: Array<[string, ...unknown[]]> = [];
  failWith: RemoteError | null = null;
  constructor(public opts: RemoteClientOptions) {}
  connect() {
    this.opts.onStatus?.('connecting');
  }
  disconnect() {}
  reconnectNow() {}
  private rec(name: string, ...args: unknown[]) {
    this.calls.push([name, ...args]);
    return this.failWith ? Promise.reject(this.failWith) : Promise.resolve();
  }
  toggle = () => this.rec('toggle');
  next = () => this.rec('next');
  prev = () => this.rec('prev');
  seek = (ms: number) => this.rec('seek', ms);
  setVolume = (v: number) => this.rec('setVolume', v);
  setRepeat = (m: string) => this.rec('setRepeat', m);
  toggleShuffle = () => this.rec('toggleShuffle');
  playIndex = (i: number, r: number) => this.rec('playIndex', i, r);
  remove = (i: number, r: number) => this.rec('remove', i, r);
  reorder = (f: number, t: number, r: number) => this.rec('reorder', f, t, r);
  clearQueue = () => this.rec('clearQueue');
  volumeStep = (d: number) => this.rec('volumeStep', d);
  setLike = (l: boolean, t?: unknown) => (t ? this.rec('setLike', l, t) : this.rec('setLike', l));
  addToPlaylist = (id: string, t?: unknown) => (t ? this.rec('addToPlaylist', id, t) : this.rec('addToPlaylist', id));
  saveQueueAsPlaylist = (n: string) => this.rec('saveQueueAsPlaylist', n);
  enqueue = (src: unknown, pos: string) => this.rec('enqueue', src, pos);
  setSleepTimer = (t: unknown) => this.rec('setSleepTimer', t);
  cancelSleepTimer = () => this.rec('cancelSleepTimer');
  search = (q: string, o?: number, l?: number) => {
    this.calls.push(['search', q, o, l]);
    return this.failWith
      ? Promise.reject(this.failWith)
      : Promise.resolve({ kind: 'tracks', items: [track('s')], total: 1, offset: 0 });
  };
  browse = (w: string) => {
    this.calls.push(['browse', w]);
    return Promise.resolve({ kind: w, items: [], total: 0, offset: 0 });
  };
  getTracks = (src: unknown) => {
    this.calls.push(['getTracks', src]);
    return Promise.resolve({ kind: 'tracks', items: [], total: 0, offset: 0 });
  };
  getLyrics = () => Promise.resolve({ kind: 'lyrics', track_id: 'b', lyrics: null });
  fetchArt = (k: string) => Promise.resolve(`blob:art/${k}`);
}

let fake: FakeClient;

async function connected() {
  useRemoteControlStore.setState({
    hosts: [{ id: 'h1', name: 'PC', port: 47821, addresses: ['192.168.1.5'] }],
  });
  await useRemoteControlStore.getState().connect('h1');
  fake.opts.onHello?.({ serverName: 'PC', protocolVersion: 1, address: '192.168.1.5' });
  fake.opts.onStatus?.('connected');
  fake.opts.onState?.(payload());
}

beforeEach(() => {
  vi.clearAllMocks();
  try {
    localStorage.removeItem('vesper.remote.authed');
  } catch {
    // no localStorage
  }
  setRemoteClientFactory((o) => (fake = new FakeClient(o)) as never);
  useRemoteControlStore.setState({
    hosts: [],
    activeHostId: null,
    mode: 'phone',
    status: 'idle',
    snapshot: null,
    dirty: false,
    staleNotice: false,
    error: null,
  });
});

describe('useRemoteControlStore', () => {
  it('reads the token from secure storage, connects and mirrors status and state', async () => {
    await connected();
    const s = useRemoteControlStore.getState();
    expect(tauri.remoteClientGetToken).toHaveBeenCalledWith('h1');
    expect(fake.opts.token).toBe('tok');
    expect(s.status).toBe('connected');
    expect(s.serverName).toBe('PC');
    expect(s.snapshot?.queue).toHaveLength(3);
    expect(s.snapshot?.revision).toBe(7);
    fake.opts.onStatus?.('reconnecting');
    expect(useRemoteControlStore.getState().status).toBe('reconnecting');
  });

  it('applies optimistic updates immediately and reconciles with the next state', async () => {
    await connected();
    const p = useRemoteControlStore.getState().toggle();
    let s = useRemoteControlStore.getState();
    expect(s.snapshot?.playback.status).toBe('paused');
    expect(s.dirty).toBe(true);
    await p;
    // the server disagrees (e.g. desktop resumed): its state wins
    fake.opts.onState?.(payload({ playback: { ...payload().playback, status: 'playing' } }));
    s = useRemoteControlStore.getState();
    expect(s.snapshot?.playback.status).toBe('playing');
    expect(s.dirty).toBe(false);

    await useRemoteControlStore.getState().setVolume(0.9);
    expect(useRemoteControlStore.getState().snapshot?.playback.volume).toBe(0.9);
    await useRemoteControlStore.getState().seek(5000);
    expect(useRemoteControlStore.getState().snapshot?.positionMs).toBe(5000);
  });

  it('removes and reorders optimistically with the revision, adjusting the current index', async () => {
    await connected();
    await useRemoteControlStore.getState().removeAt(0);
    expect(fake.calls.at(-1)).toEqual(['remove', 0, 7]);
    let s = useRemoteControlStore.getState().snapshot!;
    expect(s.queue.map((t) => t.id)).toEqual(['b', 'c']);
    expect(s.currentIndex).toBe(0);

    fake.opts.onState?.(payload());
    await useRemoteControlStore.getState().reorder(0, 2);
    expect(fake.calls.at(-1)).toEqual(['reorder', 0, 2, 7]);
    s = useRemoteControlStore.getState().snapshot!;
    expect(s.queue.map((t) => t.id)).toEqual(['b', 'c', 'a']);
    expect(s.currentIndex).toBe(0);
  });

  it('rolls back an optimistic edit when the command fails without a newer state', async () => {
    await connected();
    fake.failWith = new RemoteError('timeout', 'The desktop did not respond.');
    await useRemoteControlStore.getState().toggle();
    const s = useRemoteControlStore.getState();
    expect(s.snapshot?.playback.status).toBe('playing');
    expect(s.dirty).toBe(false);
    expect(s.error).toBe('The desktop did not respond.');
  });

  it('handles stale_queue: notice instead of error, and the fresh state replaces the edit', async () => {
    await connected();
    fake.failWith = new RemoteError('stale_queue', 'queue changed');
    // the server sends the error, then pushes a fresh state
    await useRemoteControlStore.getState().removeAt(0);
    fake.opts.onState?.(
      payload({ queue: [track('x'), track('a'), track('b'), track('c')], queue_revision: 8, current_index: 2 }),
    );
    const s = useRemoteControlStore.getState();
    expect(s.staleNotice).toBe(false);
    expect(s.error).toBeNull();
    expect(s.snapshot?.revision).toBe(8);
    expect(s.snapshot?.queue).toHaveLength(4);
    // a later edit uses the new revision
    fake.failWith = null;
    await useRemoteControlStore.getState().removeAt(1);
    expect(fake.calls.at(-1)).toEqual(['remove', 1, 8]);
  });

  it('flags stale_queue as a notice when no state has arrived yet and clears it on the next state', async () => {
    await connected();
    fake.failWith = new RemoteError('stale_queue', 'queue changed');
    await useRemoteControlStore.getState().playIndex(2);
    expect(useRemoteControlStore.getState().staleNotice).toBe(true);
    expect(useRemoteControlStore.getState().error).toBeNull();
    expect(useRemoteControlStore.getState().snapshot?.revision).toBe(7); // edit rolled back
    fake.opts.onState?.(payload({ queue_revision: 9 }));
    expect(useRemoteControlStore.getState().staleNotice).toBe(false);
  });

  it('ignores callbacks from a replaced client', async () => {
    await connected();
    const old = fake;
    await useRemoteControlStore.getState().connect('h1');
    expect(fake).not.toBe(old);
    old.opts.onState?.(payload({ queue_revision: 99 }));
    expect(useRemoteControlStore.getState().snapshot?.revision).not.toBe(99);
  });

  it('forgetting the active host disconnects and deletes its token', async () => {
    await connected();
    await useRemoteControlStore.getState().forgetHost('h1');
    const s = useRemoteControlStore.getState();
    expect(tauri.remoteClientDeleteToken).toHaveBeenCalledWith('h1');
    expect(s.hosts).toHaveLength(0);
    expect(s.status).toBe('idle');
    expect(s.snapshot).toBeNull();
  });

  it('interpolates the position only while playing', () => {
    const base = {
      playback: { ...payload().playback },
      queue: [],
      currentIndex: null,
      positionMs: 1000,
      revision: 1,
      receivedAt: 10_000,
    };
    expect(estimatePositionMs(base, 12_500)).toBe(3500);
    expect(estimatePositionMs({ ...base, playback: { ...base.playback, status: 'paused' } }, 12_500)).toBe(1000);
    expect(estimatePositionMs(base, 10_000_000)).toBe(100_000);
  });

  it('drops the token and flags re-pairing when the client reports unauthorized', async () => {
    await connected();
    fake.opts.onStatus?.('unauthorized');
    const s = useRemoteControlStore.getState();
    expect(s.status).toBe('unauthorized');
    expect(s.snapshot).toBeNull();
    expect(s.error).toMatch(/Re-pair needed/);
    expect(tauri.remoteClientDeleteToken).toHaveBeenCalledWith('h1');
  });

  it('keeps the token when 4401 arrives from a host that never authenticated', async () => {
    useRemoteControlStore.setState({
      hosts: [{ id: 'h2', name: 'PC', port: 47821, addresses: ['192.168.1.5'] }],
    });
    await useRemoteControlStore.getState().connect('h2');
    fake.opts.onStatus?.('unauthorized');
    const s = useRemoteControlStore.getState();
    expect(s.status).toBe('unauthorized');
    expect(s.error).not.toMatch(/Re-pair needed/);
    expect(tauri.remoteClientDeleteToken).not.toHaveBeenCalled();
  });

  it('keeps the token on an ordinary reconnecting status', async () => {
    await connected();
    fake.opts.onStatus?.('reconnecting');
    expect(tauri.remoteClientDeleteToken).not.toHaveBeenCalled();
  });
});

describe('useRemoteControlStore library and extras', () => {
  it('mirrors sleep timer and liked from state, plus hello features', async () => {
    await connected();
    fake.opts.onHello?.({ serverName: 'PC', protocolVersion: 1, address: '192.168.1.5', features: ['art'] });
    fake.opts.onState?.(
      payload({ sleep_timer: { mode: { minutes: 5 }, remainingSeconds: 250 }, liked: true }),
    );
    const s = useRemoteControlStore.getState();
    expect(s.features).toEqual(['art']);
    expect(s.snapshot?.liked).toBe(true);
    expect(s.snapshot?.sleepTimer).toEqual({ mode: { minutes: 5 }, remainingSeconds: 250 });
    fake.opts.onState?.(payload());
    expect(useRemoteControlStore.getState().snapshot?.liked).toBeNull();
  });

  it('applies optimistic volume step, like and sleep timer edits and rolls back on failure', async () => {
    await connected();
    const st = useRemoteControlStore.getState();
    await st.volumeStep(0.25);
    expect(fake.calls.at(-1)).toEqual(['volumeStep', 0.25]);
    expect(useRemoteControlStore.getState().snapshot?.playback.volume).toBeCloseTo(0.75);
    await st.volumeStep(0.9);
    expect(useRemoteControlStore.getState().snapshot?.playback.volume).toBe(1);

    await st.setLike(true);
    expect(useRemoteControlStore.getState().snapshot?.liked).toBe(true);
    await st.setSleepTimer(30);
    expect(useRemoteControlStore.getState().snapshot?.sleepTimer).toEqual({
      mode: { minutes: 30 },
      remainingSeconds: 1800,
    });
    await st.setSleepTimer('endOfTrack');
    expect(useRemoteControlStore.getState().snapshot?.sleepTimer).toEqual({ mode: 'endOfTrack' });
    await st.cancelSleepTimer();
    expect(useRemoteControlStore.getState().snapshot?.sleepTimer).toEqual({ mode: 'off' });

    fake.opts.onState?.(payload({ liked: false }));
    fake.failWith = new RemoteError('invalid_argument', 'nothing is playing');
    await useRemoteControlStore.getState().setLike(true);
    const s = useRemoteControlStore.getState();
    expect(s.snapshot?.liked).toBe(false);
    expect(s.error).toBeTruthy();
  });

  it('forwards enqueue and add-to-playlist', async () => {
    await connected();
    const st = useRemoteControlStore.getState();
    await st.enqueue({ kind: 'album', plugin_id: 'p', id: 'al' }, 'next');
    expect(fake.calls.at(-1)).toEqual(['enqueue', { kind: 'album', plugin_id: 'p', id: 'al' }, 'next']);
    await st.enqueue({ kind: 'liked' });
    expect(fake.calls.at(-1)).toEqual(['enqueue', { kind: 'liked' }, 'end']);
    await st.addToPlaylist('pl');
    expect(fake.calls.at(-1)).toEqual(['addToPlaylist', 'pl']);
  });

  it('returns query results, null with an error on failure, and null when offline', async () => {
    expect(await useRemoteControlStore.getState().search('x')).toBeNull();
    await connected();
    const st = useRemoteControlStore.getState();
    const page = await st.search('hi', 2, 5);
    expect(page?.items[0].id).toBe('s');
    expect(fake.calls.at(-1)).toEqual(['search', 'hi', 2, 5]);
    expect((await st.browse('playlists'))?.kind).toBe('playlists');
    expect((await st.getTracks({ kind: 'liked' }))?.kind).toBe('tracks');
    expect(await st.getLyrics()).toEqual({ trackId: 'b', lyrics: null });
    expect(await st.fetchArt('current')).toBe('blob:art/current');
    fake.failWith = new RemoteError('timeout', 'The desktop did not respond.');
    expect(await useRemoteControlStore.getState().search('hi')).toBeNull();
    expect(useRemoteControlStore.getState().error).toBe('The desktop did not respond.');
  });

  it('flags desktop offline on a deliberate close and clears it when connected again', async () => {
    await connected();
    fake.opts.onDesktopOffline?.();
    expect(useRemoteControlStore.getState().desktopOffline).toBe(true);
    fake.opts.onStatus?.('reconnecting');
    expect(useRemoteControlStore.getState().desktopOffline).toBe(true);
    fake.opts.onStatus?.('connected');
    expect(useRemoteControlStore.getState().desktopOffline).toBe(false);
  });
});

describe('useRemoteControlStore offline and retry', () => {
  it('flags desktop offline on 4503 and clears it when connected again', async () => {
    await connected();
    fake.opts.onDesktopOffline?.();
    fake.opts.onStatus?.('reconnecting');
    expect(useRemoteControlStore.getState().desktopOffline).toBe(true);
    fake.opts.onStatus?.('connected');
    expect(useRemoteControlStore.getState().desktopOffline).toBe(false);
  });

  it('retry reconnects immediately while retrying, else reconnects to the last paired desktop', async () => {
    await connected();
    const spy = vi.spyOn(fake, 'reconnectNow');
    fake.opts.onStatus?.('reconnecting');
    await useRemoteControlStore.getState().retry();
    expect(spy).toHaveBeenCalled();

    const before = fake;
    useRemoteControlStore.setState({ status: 'closed' });
    await useRemoteControlStore.getState().retry();
    expect(fake).not.toBe(before);
  });

  describe('remote rework actions', () => {
    const withFeatures = (features: string[]) => {
      fake.opts.onHello?.({ serverName: 'PC', protocolVersion: 1, address: '192.168.1.5', features });
    };

    it('undo-remove re-inserts at the same index: enqueue at end, wait for state, reorder with the fresh revision', async () => {
      await connected();
      const removedTrack = track('b');
      await useRemoteControlStore.getState().removeAt(1);
      // the desktop confirms the removal
      fake.opts.onState?.(payload({ queue: [track('a'), track('c')], queue_revision: 8, current_index: 0 }));
      const p = useRemoteControlStore.getState().restoreRemoved(removedTrack, 1);
      await Promise.resolve();
      expect(fake.calls.at(-1)).toEqual(['enqueue', { kind: 'track', plugin_id: 'p', id: 'b' }, 'end']);
      // the desktop pushes the queue with the track appended
      fake.opts.onState?.(payload({ queue: [track('a'), track('c'), track('b')], queue_revision: 9, current_index: 0 }));
      await expect(p).resolves.toBe(true);
      expect(fake.calls.at(-1)).toEqual(['reorder', 2, 1, 9]);
    });

    it('undo-remove skips the reorder when the track belongs at the end, and gives up without a state', async () => {
      await connected();
      const p = useRemoteControlStore.getState().restoreRemoved(track('z'), 99);
      await Promise.resolve();
      fake.opts.onState?.(payload({ queue: [track('a'), track('b'), track('c'), track('z')], queue_revision: 8 }));
      await expect(p).resolves.toBe(true);
      expect(fake.calls.some((c) => c[0] === 'reorder')).toBe(false);

      vi.useFakeTimers();
      const q = useRemoteControlStore.getState().restoreRemoved(track('y'), 0);
      await vi.advanceTimersByTimeAsync(5000);
      await expect(q).resolves.toBe(false);
      vi.useRealTimers();
    });

    it('playNow queues next then plays the inserted track', async () => {
      await connected(); // current index 1
      const p = useRemoteControlStore.getState().playNow({ kind: 'album', plugin_id: 'p', id: 'alb' });
      await Promise.resolve();
      expect(fake.calls.at(-1)).toEqual(['enqueue', { kind: 'album', plugin_id: 'p', id: 'alb' }, 'next']);
      fake.opts.onState?.(payload({ queue_revision: 8 }));
      await p;
      expect(fake.calls.at(-1)).toEqual(['playIndex', 2, 8]);
    });

    it('undo-remove finds the re-enqueued track by id even when it is not last, and reports a failed reorder', async () => {
      await connected();
      fake.opts.onState?.(payload({ queue: [track('a'), track('c')], current_index: 0, queue_revision: 8 }));
      const p = useRemoteControlStore.getState().restoreRemoved(track('b'), 0);
      await Promise.resolve();
      // the desktop put it somewhere other than the end (a track was also appended after it)
      fake.opts.onState?.(payload({ queue: [track('a'), track('c'), track('b'), track('d')], current_index: 0, queue_revision: 9 }));
      await expect(p).resolves.toBe(true);
      expect(fake.calls.at(-1)).toEqual(['reorder', 2, 0, 9]);

      const q = useRemoteControlStore.getState().restoreRemoved(track('x'), 0);
      await Promise.resolve();
      fake.opts.onState?.(payload({ queue: [track('a'), track('b'), track('c'), track('x')], queue_revision: 10 }));
      fake.failWith = new RemoteError('stale_queue', 'stale');
      await expect(q).resolves.toBe(false);
      fake.failWith = null;
    });

    it('undo-remove fails when the enqueued track is not in the new queue', async () => {
      await connected();
      const p = useRemoteControlStore.getState().restoreRemoved(track('z'), 0);
      await Promise.resolve();
      fake.opts.onState?.(payload({ queue_revision: 9 }));
      await expect(p).resolves.toBe(false);
    });

    it('clearPlayed is not aborted by a stale flag that was already set', async () => {
      await connected(); // current index 1
      useRemoteControlStore.setState({ staleNotice: true });
      const p = useRemoteControlStore.getState().clearPlayed();
      await Promise.resolve();
      await Promise.resolve();
      expect(fake.calls.at(-1)).toEqual(['remove', 0, 7]);
      fake.opts.onState?.(payload({ queue: [track('b'), track('c')], current_index: 0, queue_revision: 8 }));
      await expect(p).resolves.toBe(true);
    });

    it('clearPlayed stops when a removal goes stale', async () => {
      await connected();
      fake.failWith = new RemoteError('stale_queue', 'stale');
      await expect(useRemoteControlStore.getState().clearPlayed()).resolves.toBe(false);
      fake.failWith = null;
    });

    it('playNow with nothing playing plays the enqueued track, wherever it landed', async () => {
      await connected();
      fake.opts.onState?.(payload({ current_index: null, queue_revision: 8 }));
      expect(useRemoteControlStore.getState().snapshot?.currentIndex).toBeNull();
      const p = useRemoteControlStore.getState().playNow({ kind: 'track', plugin_id: 'p', id: 'n' });
      await Promise.resolve();
      expect(fake.calls.at(-1)).toEqual(['enqueue', { kind: 'track', plugin_id: 'p', id: 'n' }, 'next']);
      fake.opts.onState?.(payload({ queue: [track('a'), track('b'), track('c'), track('n')], current_index: null, queue_revision: 9 }));
      await p;
      expect(fake.calls.at(-1)).toEqual(['playIndex', 3, 9]);
    });

    it('likes a library track only when the desktop supports targeting', async () => {
      await connected();
      const ref = { plugin_id: 'p', id: 'q' };
      await useRemoteControlStore.getState().setLike(true, ref);
      expect(useRemoteControlStore.getState().error).toMatch(/Update Vesper/);
      expect(fake.calls.some((c) => c[0] === 'setLike')).toBe(false);
      useRemoteControlStore.setState({ error: null });
      withFeatures(['target_track']);
      await useRemoteControlStore.getState().setLike(true, ref);
      expect(fake.calls.at(-1)).toEqual(['setLike', true, ref]);
      await useRemoteControlStore.getState().addToPlaylist('pl', ref);
      expect(fake.calls.at(-1)).toEqual(['addToPlaylist', 'pl', ref]);
    });

    it('saves the queue as a playlist when supported, otherwise explains', async () => {
      await connected();
      await expect(useRemoteControlStore.getState().saveQueueAsPlaylist('Trip')).resolves.toBe(false);
      expect(useRemoteControlStore.getState().error).toMatch(/Update Vesper/);
      useRemoteControlStore.setState({ error: null });
      withFeatures(['save_queue_playlist']);
      await expect(useRemoteControlStore.getState().saveQueueAsPlaylist('Trip')).resolves.toBe(true);
      expect(fake.calls.at(-1)).toEqual(['saveQueueAsPlaylist', 'Trip']);
    });

    it('persists the keep-screen-on setting', () => {
      useRemoteControlStore.getState().setKeepAwake(true);
      expect(useRemoteControlStore.getState().keepAwake).toBe(true);
      useRemoteControlStore.getState().setKeepAwake(false);
      expect(useRemoteControlStore.getState().keepAwake).toBe(false);
    });
  });
});
