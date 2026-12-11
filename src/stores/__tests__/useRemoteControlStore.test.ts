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
  playlists: unknown[] = [{ id: 'p1', source: 'user', name: 'Mix', track_count: 2 }];
  listPlaylists = async () => {
    await this.rec('listPlaylists');
    return this.playlists;
  };
  enqueuePlaylist = (s: string, id: string, m: string) => this.rec('enqueuePlaylist', s, id, m);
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

  it('loads playlists and reports load errors', async () => {
    await connected();
    await useRemoteControlStore.getState().loadPlaylists();
    expect(useRemoteControlStore.getState().playlists).toEqual(fake.playlists);
    expect(useRemoteControlStore.getState().playlistsLoading).toBe(false);

    fake.failWith = new RemoteError('timeout', 'The desktop did not respond.');
    await useRemoteControlStore.getState().loadPlaylists();
    expect(useRemoteControlStore.getState().playlistsError).toBe('The desktop did not respond.');
  });

  it('ignores stale playlist responses and clears playlists on disconnect', async () => {
    await connected();
    const resolvers: Array<(v: unknown[]) => void> = [];
    fake.listPlaylists = () => new Promise((r) => resolvers.push(r));
    const first = useRemoteControlStore.getState().loadPlaylists();
    const second = useRemoteControlStore.getState().loadPlaylists();
    resolvers[1]([{ id: 'new', source: 'user', name: 'New', track_count: 1 }]);
    await second;
    resolvers[0]([{ id: 'old', source: 'user', name: 'Old', track_count: 1 }]);
    await first;
    expect(useRemoteControlStore.getState().playlists).toEqual([
      { id: 'new', source: 'user', name: 'New', track_count: 1 },
    ]);
    useRemoteControlStore.getState().disconnect();
    expect(useRemoteControlStore.getState().playlists).toBeNull();
  });

  it('enqueuePlaylist returns ok or the error message', async () => {
    await connected();
    const ok = await useRemoteControlStore.getState().enqueuePlaylist('user', 'p1', 'queue');
    expect(ok).toEqual({ ok: true });
    expect(fake.calls.at(-1)).toEqual(['enqueuePlaylist', 'user', 'p1', 'queue']);
    fake.failWith = new RemoteError('not_found', 'Playlist not found.');
    const bad = await useRemoteControlStore.getState().enqueuePlaylist('user', 'zz', 'next');
    expect(bad).toEqual({ ok: false, error: 'Playlist not found.' });
  });
});
