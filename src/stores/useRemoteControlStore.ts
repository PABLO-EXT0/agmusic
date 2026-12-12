import { create } from 'zustand';
import {
  RemoteClient,
  RemoteError,
  type RemoteClientOptions,
  type RemoteConnectionStatus,
  type RemoteStatePayload,
  type PairingTarget,
  pairWithHost,
} from '../services/remoteClient';
import {
  remoteClientDeleteToken,
  remoteClientGetToken,
  remoteClientStoreToken,
} from '../services/tauri';
import type {
  Lyrics,
  PlaybackState,
  RemoteArtKind,
  RemoteBrowseKind,
  RemoteDataPayload,
  RemoteLibrarySource,
  RemoteQueuePosition,
  RemoteTrackRef,
  RepeatMode,
  SleepTimerState,
  Track,
} from '../types';
import { toErrorMessage } from './utils';

// Phone side of LAN remote control. (The desktop Settings section lives in `useRemoteStore`.)
// Non-secret host metadata is kept in localStorage; device tokens go through the secret store.

const HOSTS_KEY = 'vesper.remote.hosts';
const ACTIVE_KEY = 'vesper.remote.active';
const AUTHED_KEY = 'vesper.remote.authed';
const MODE_KEY = 'vesper.remote.mode';
const KEEP_AWAKE_KEY = 'vesper.remote.keepAwake';
const DEVICE_NAME = 'Vesper phone';

export interface RemoteHost {
  /** Device id issued by the desktop at pairing; also the secret-store key suffix. */
  id: string;
  name: string;
  port: number;
  addresses: string[];
  lastAddress?: string;
}

/** Last server snapshot (plus optimistic edits) and when we received it. */
export interface RemoteSnapshot {
  playback: PlaybackState;
  queue: Track[];
  currentIndex: number | null;
  positionMs: number;
  revision: number;
  /** Local `Date.now()` when received, used to interpolate position. */
  receivedAt: number;
  /** Sleep timer on the desktop (null for older desktops that do not report it). */
  sleepTimer?: SleepTimerState | null;
  /** Whether the current track is liked (null when unknown or nothing is playing). */
  liked?: boolean | null;
}

/** `phone` = play locally; `remote` = control the paired desktop. */
export type ControlMode = 'phone' | 'remote';

interface RemoteControlState {
  hosts: RemoteHost[];
  activeHostId: string | null;
  mode: ControlMode;
  status: RemoteConnectionStatus;
  serverName: string | null;
  /** Optional capabilities the connected desktop announced (empty for older desktops). */
  features: string[];
  /** True after the desktop closed on purpose (quit / remote control disabled) until it is back. */
  desktopOffline: boolean;
  snapshot: RemoteSnapshot | null;
  /** True while optimistic edits are shown and no server `state` has confirmed them yet. */
  dirty: boolean;
  staleNotice: boolean;
  error: string | null;
  pairing: boolean;
  /** Keep the screen on while the remote panel is open (default off). */
  keepAwake: boolean;
  setKeepAwake: (on: boolean) => void;

  loadHosts: () => void;
  pair: (target: PairingTarget) => Promise<boolean>;
  connect: (hostId: string) => Promise<void>;
  disconnect: () => void;
  forgetHost: (hostId: string) => Promise<void>;
  setMode: (mode: ControlMode) => void;
  /** Reconnects to the last active desktop if the user was last controlling it. */
  restore: () => Promise<void>;
  /** Re-attempts a connection now (call when the app returns to the foreground). */
  nudge: () => void;
  /** User-initiated retry: reconnect now, or start a fresh connection to the last paired desktop. */
  retry: () => Promise<void>;
  clearError: () => void;

  toggle: () => Promise<void>;
  next: () => Promise<void>;
  prev: () => Promise<void>;
  seek: (positionMs: number) => Promise<void>;
  setVolume: (volume: number) => Promise<void>;
  setRepeat: (mode: RepeatMode) => Promise<void>;
  toggleShuffle: () => Promise<void>;
  playIndex: (index: number) => Promise<void>;
  removeAt: (index: number) => Promise<void>;
  reorder: (from: number, to: number) => Promise<void>;
  clearQueue: () => Promise<void>;
  /** Removes every track before the current one. Resolves false if the desktop did not confirm. */
  clearPlayed: () => Promise<boolean>;
  /** Re-inserts a removed track at its old index (enqueue at end, then reorder). */
  restoreRemoved: (track: Track, index: number) => Promise<boolean>;
  /** Queues `source` right after the current track and starts it. */
  playNow: (source: RemoteLibrarySource) => Promise<void>;
  /** Creates a desktop playlist from the queue. Resolves false on failure (error is set). */
  saveQueueAsPlaylist: (name: string) => Promise<boolean>;

  volumeStep: (delta: number) => Promise<void>;
  /** `track` targets a track other than the current one (needs the `target_track` feature). */
  setLike: (liked: boolean, track?: RemoteTrackRef) => Promise<void>;
  addToPlaylist: (playlistId: string, track?: RemoteTrackRef) => Promise<void>;
  enqueue: (source: RemoteLibrarySource, position?: RemoteQueuePosition) => Promise<void>;
  setSleepTimer: (timer: number | 'endOfTrack') => Promise<void>;
  cancelSleepTimer: () => Promise<void>;
  /** Library queries resolve with the page, or null after setting `error`. */
  search: (query: string, offset?: number, limit?: number) => Promise<TracksPage | null>;
  browse: (what: RemoteBrowseKind, offset?: number, limit?: number) => Promise<RemoteDataPayload | null>;
  getTracks: (source: RemoteLibrarySource, offset?: number, limit?: number) => Promise<TracksPage | null>;
  getLyrics: () => Promise<{ trackId: string; lyrics: Lyrics | null } | null>;
  /** Blob URL for album art from the connected desktop (cached), or null when offline/unavailable. */
  fetchArt: (
    kind: RemoteArtKind,
    ids?: { pluginId?: string; id?: string },
  ) => Promise<string | null>;
}

type TracksPage = Extract<RemoteDataPayload, { kind: 'tracks' }>;

// --- persistence (tolerates environments without localStorage) ---

const memoryStorage = new Map<string, string>();

function readStore(key: string): string | null {
  try {
    if (typeof localStorage !== 'undefined') {
      return localStorage.getItem(key);
    }
  } catch {
    // fall through
  }
  return memoryStorage.get(key) ?? null;
}

function writeStore(key: string, value: string | null): void {
  try {
    if (typeof localStorage !== 'undefined') {
      if (value === null) {
        localStorage.removeItem(key);
      } else {
        localStorage.setItem(key, value);
      }
      return;
    }
  } catch {
    // fall through
  }
  if (value === null) {
    memoryStorage.delete(key);
  } else {
    memoryStorage.set(key, value);
  }
}

function readAuthed(): string[] {
  try {
    const raw = JSON.parse(readStore(AUTHED_KEY) ?? '[]') as unknown;
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function markAuthed(id: string): void {
  const ids = readAuthed();
  if (!ids.includes(id)) {
    writeStore(AUTHED_KEY, JSON.stringify([...ids, id]));
  }
}

function readHosts(): RemoteHost[] {
  try {
    const raw = JSON.parse(readStore(HOSTS_KEY) ?? '[]') as unknown;
    return Array.isArray(raw)
      ? raw.filter(
          (h): h is RemoteHost =>
            !!h && typeof h.id === 'string' && typeof h.port === 'number' && Array.isArray(h.addresses),
        )
      : [];
  } catch {
    return [];
  }
}

// --- client lifecycle ---

type ClientFactory = (options: RemoteClientOptions) => RemoteClient;
let clientFactory: ClientFactory = (options) => new RemoteClient(options);
let client: RemoteClient | null = null;

/** Test hook: replaces how `RemoteClient`s are created. */
export function setRemoteClientFactory(factory: ClientFactory | null): void {
  clientFactory = factory ?? ((options) => new RemoteClient(options));
}

/** Test/dev hook: installs a stand-in client (the `?remoteMock=1` preview and unit tests). */
export function setRemoteClientForMock(c: RemoteClient | null): void {
  client = c;
}

export const FEATURE_TARGET_TRACK = 'target_track';
export const FEATURE_SAVE_QUEUE = 'save_queue_playlist';

/** Estimated live position (ms), extrapolating from the last snapshot while playing. */
export function estimatePositionMs(snap: RemoteSnapshot, now: number = Date.now()): number {
  const base = snap.positionMs;
  if (snap.playback.status !== 'playing') {
    return base;
  }
  const dur = snap.playback.durationMs || Number.POSITIVE_INFINITY;
  return Math.min(dur, base + Math.max(0, now - snap.receivedAt));
}

function snapshotFrom(p: RemoteStatePayload): RemoteSnapshot {
  return {
    playback: { ...p.playback, queue: [] },
    queue: p.queue,
    currentIndex: p.current_index,
    positionMs: p.position_ms,
    revision: p.queue_revision,
    receivedAt: Date.now(),
    sleepTimer: p.sleep_timer ?? null,
    liked: p.liked ?? null,
  };
}

export const useRemoteControlStore = create<RemoteControlState>((set, get) => {
  /** Applies an optimistic edit to the mirrored snapshot; the next server `state` replaces it. */
  const optimistic = (edit: (s: RemoteSnapshot) => RemoteSnapshot): void => {
    const snap = get().snapshot;
    if (snap) {
      set({ snapshot: edit(snap), dirty: true });
    }
  };

  /**
   * Runs a command. On failure the optimistic edit is dropped by restoring the pre-edit
   * snapshot (unless a newer server state already arrived); `stale_queue` is surfaced as a
   * notice because the server pushes a fresh state right after it.
   */
  const run = async (
    fn: (c: RemoteClient, revision: number) => Promise<void>,
    edit?: (s: RemoteSnapshot) => RemoteSnapshot,
  ): Promise<void> => {
    const c = client;
    const before = get().snapshot;
    if (!c || !before) {
      return;
    }
    if (edit) {
      optimistic(edit);
    }
    try {
      await fn(c, before.revision);
    } catch (err) {
      // `dirty` is cleared by any server `state`; if none arrived since our edit, roll it back.
      if (edit && get().dirty) {
        set({ snapshot: before, dirty: false });
      }
      if (err instanceof RemoteError && err.code === 'stale_queue') {
        set({ staleNotice: true });
      } else {
        set({ error: toErrorMessage(err) });
      }
    }
  };

  /** Resolves true once a server `state` newer than `prevRevision` arrived (or it already has). */
  const waitForRevisionChange = (prevRevision: number, timeoutMs = 4000): Promise<boolean> =>
    new Promise((resolve) => {
      const changed = () => {
        const s = get();
        return !!s.snapshot && !s.dirty && s.snapshot.revision !== prevRevision;
      };
      if (changed()) {
        resolve(true);
        return;
      }
      const timer = setTimeout(() => {
        unsub();
        resolve(false);
      }, timeoutMs);
      const unsub = useRemoteControlStore.subscribe(() => {
        if (changed()) {
          clearTimeout(timer);
          unsub();
          resolve(true);
        }
      });
    });

  /** Runs a data query; on failure sets `error` and resolves null. */
  const query_ = async <T>(fn: (c: RemoteClient) => Promise<T>): Promise<T | null> => {
    const c = client;
    if (!c || get().status !== 'connected') {
      return null;
    }
    try {
      return await fn(c);
    } catch (err) {
      set({ error: toErrorMessage(err) });
      return null;
    }
  };

  const startClient = (host: RemoteHost, token: string): void => {
    client?.disconnect();
    const c = clientFactory({
      addresses: host.addresses,
      port: host.port,
      token,
      preferredAddress: host.lastAddress,
      onStatus: (status) => {
        if (client !== c) {
          return;
        }
        if (status === 'unauthorized') {
          if (readAuthed().includes(host.id)) {
            // Confirmed revoke (this host accepted us before): the token is useless, drop it
            // and ask to re-pair.
            void remoteClientDeleteToken(host.id).catch(() => {});
            set({
              status,
              snapshot: null,
              dirty: false,
              error: 'Re-pair needed: this desktop no longer accepts this phone.',
            });
          } else {
            // Never authenticated: could be a wrong/transient host, so keep the token.
            set({
              status,
              snapshot: null,
              dirty: false,
              error: 'This desktop rejected the connection. Check you are connecting to the right PC.',
            });
          }
          return;
        }
        set(status === 'connected' ? { status, desktopOffline: false } : { status });
      },
      onDesktopOffline: () => {
        if (client === c) {
          set({ desktopOffline: true });
        }
      },
      onHello: ({ serverName, address, features }) => {
        if (client !== c) {
          return;
        }
        markAuthed(host.id);
        set({ serverName, features: features ?? [], desktopOffline: false });
        if (host.lastAddress !== address) {
          host.lastAddress = address;
          const hosts = get().hosts.map((h) => (h.id === host.id ? { ...h, lastAddress: address } : h));
          set({ hosts });
          writeStore(HOSTS_KEY, JSON.stringify(hosts));
        }
      },
      onState: (payload) => {
        if (client !== c) {
          return;
        }
        set({ snapshot: snapshotFrom(payload), dirty: false, staleNotice: false, error: null });
      },
      onServerError: (err) => {
        if (client !== c) {
          return;
        }
        if (err.code === 'version_mismatch') {
          set({ error: err.message });
        }
      },
    });
    client = c;
    set({ status: 'connecting', snapshot: null, dirty: false, staleNotice: false, error: null });
    c.connect();
  };

  return {
    hosts: readHosts(),
    activeHostId: readStore(ACTIVE_KEY),
    mode: 'phone',
    status: 'idle',
    serverName: null,
    features: [],
    desktopOffline: false,
    snapshot: null,
    dirty: false,
    staleNotice: false,
    error: null,
    pairing: false,
    keepAwake: readStore(KEEP_AWAKE_KEY) === '1',
    setKeepAwake: (on) => {
      writeStore(KEEP_AWAKE_KEY, on ? '1' : null);
      set({ keepAwake: on });
    },

    loadHosts: () => {
      set({ hosts: readHosts(), activeHostId: readStore(ACTIVE_KEY) });
    },

    pair: async (target) => {
      set({ pairing: true, error: null });
      try {
        const result = await pairWithHost(target, DEVICE_NAME);
        await remoteClientStoreToken(result.deviceId, result.token);
        const host: RemoteHost = {
          id: result.deviceId,
          name: result.serverName || target.name,
          port: target.port,
          addresses: target.addresses,
          lastAddress: result.address,
        };
        const hosts = [...get().hosts.filter((h) => h.id !== host.id), host];
        writeStore(HOSTS_KEY, JSON.stringify(hosts));
        writeStore(ACTIVE_KEY, host.id);
        set({ hosts, activeHostId: host.id, pairing: false });
        startClient(host, result.token);
        writeStore(MODE_KEY, 'remote');
        set({ mode: 'remote' });
        return true;
      } catch (err) {
        set({ pairing: false, error: toErrorMessage(err) });
        return false;
      }
    },

    connect: async (hostId) => {
      const host = get().hosts.find((h) => h.id === hostId);
      if (!host) {
        set({ error: 'Unknown desktop.' });
        return;
      }
      try {
        const token = await remoteClientGetToken(hostId);
        if (!token) {
          set({ error: 'Pairing for this desktop was lost. Pair again.' });
          return;
        }
        writeStore(ACTIVE_KEY, hostId);
        set({ activeHostId: hostId });
        startClient(host, token);
      } catch (err) {
        set({ error: toErrorMessage(err) });
      }
    },

    disconnect: () => {
      client?.disconnect();
      client = null;
      writeStore(MODE_KEY, 'phone');
      set({
        status: 'idle',
        snapshot: null,
        dirty: false,
        serverName: null,
        features: [],
        desktopOffline: false,
        mode: 'phone',
      });
    },

    forgetHost: async (hostId) => {
      if (get().activeHostId === hostId) {
        get().disconnect();
        writeStore(ACTIVE_KEY, null);
        set({ activeHostId: null });
      }
      const hosts = get().hosts.filter((h) => h.id !== hostId);
      writeStore(HOSTS_KEY, JSON.stringify(hosts));
      set({ hosts });
      try {
        await remoteClientDeleteToken(hostId);
      } catch (err) {
        set({ error: toErrorMessage(err) });
      }
    },

    setMode: (mode) => {
      writeStore(MODE_KEY, mode);
      set({ mode });
      const { activeHostId, status } = get();
      if (mode === 'remote' && activeHostId && (status === 'idle' || status === 'closed')) {
        void get().connect(activeHostId);
      }
    },

    restore: async () => {
      const { activeHostId, status } = get();
      if (readStore(MODE_KEY) === 'remote' && activeHostId && status === 'idle') {
        set({ mode: 'remote' });
        await get().connect(activeHostId);
      }
    },

    nudge: () => client?.reconnectNow(),

    retry: async () => {
      const { activeHostId, status } = get();
      if (client && (status === 'reconnecting' || status === 'connecting')) {
        client.reconnectNow();
        return;
      }
      if (activeHostId) {
        set({ error: null });
        await get().connect(activeHostId);
      }
    },

    clearError: () => set({ error: null, staleNotice: false }),

    toggle: () =>
      run(
        (c) => c.toggle(),
        (s) => ({
          ...s,
          playback: {
            ...s.playback,
            status: s.playback.status === 'playing' ? 'paused' : 'playing',
          },
          positionMs: estimatePositionMs(s),
          receivedAt: Date.now(),
        }),
      ),
    next: () => run((c) => c.next()),
    prev: () => run((c) => c.prev()),
    seek: (positionMs) =>
      run(
        (c) => c.seek(positionMs),
        (s) => ({ ...s, positionMs, receivedAt: Date.now() }),
      ),
    setVolume: (volume) =>
      run(
        (c) => c.setVolume(volume),
        (s) => ({ ...s, playback: { ...s.playback, volume } }),
      ),
    setRepeat: (mode) =>
      run(
        (c) => c.setRepeat(mode),
        (s) => ({ ...s, playback: { ...s.playback, repeatMode: mode } }),
      ),
    toggleShuffle: () =>
      run(
        (c) => c.toggleShuffle(),
        (s) => ({ ...s, playback: { ...s.playback, shuffle: !s.playback.shuffle } }),
      ),
    playIndex: (index) =>
      run(
        (c, rev) => c.playIndex(index, rev),
        (s) => {
          const track = s.queue[index];
          return track
            ? {
                ...s,
                currentIndex: index,
                positionMs: 0,
                receivedAt: Date.now(),
                playback: { ...s.playback, currentTrack: track, status: 'loading' },
              }
            : s;
        },
      ),
    removeAt: (index) =>
      run(
        (c, rev) => c.remove(index, rev),
        (s) => {
          if (index < 0 || index >= s.queue.length) {
            return s;
          }
          const queue = s.queue.filter((_, i) => i !== index);
          let currentIndex = s.currentIndex;
          if (currentIndex !== null && index < currentIndex) {
            currentIndex -= 1;
          }
          return { ...s, queue, currentIndex };
        },
      ),
    reorder: (from, to) =>
      run(
        (c, rev) => c.reorder(from, to, rev),
        (s) => {
          if (from === to || from < 0 || to < 0 || from >= s.queue.length || to >= s.queue.length) {
            return s;
          }
          const queue = s.queue.slice();
          const [moved] = queue.splice(from, 1);
          queue.splice(to, 0, moved);
          let currentIndex = s.currentIndex;
          if (currentIndex !== null) {
            if (currentIndex === from) {
              currentIndex = to;
            } else if (from < currentIndex && to >= currentIndex) {
              currentIndex -= 1;
            } else if (from > currentIndex && to <= currentIndex) {
              currentIndex += 1;
            }
          }
          return { ...s, queue, currentIndex };
        },
      ),
    clearQueue: () =>
      run(
        (c) => c.clearQueue(),
        (s) => ({ ...s, queue: [], currentIndex: null }),
      ),
    clearPlayed: async () => {
      // Each removal changes the queue revision, so wait for the desktop's state between edits.
      let guard = 0;
      for (;;) {
        const snap = get().snapshot;
        const current = snap?.currentIndex ?? null;
        if (!snap || current === null || current <= 0 || guard++ > 500) {
          return true;
        }
        const rev = snap.revision;
        const errBefore = get().error;
        // A stale flag left over from earlier must not read as a failure of this removal.
        set({ staleNotice: false });
        await get().removeAt(0);
        if (get().staleNotice || get().error !== errBefore) {
          return false;
        }
        if (!(await waitForRevisionChange(rev))) {
          return false;
        }
      }
    },
    restoreRemoved: async (track, index) => {
      const snap = get().snapshot;
      if (!snap) {
        return false;
      }
      const rev = snap.revision;
      const sameTrack = (t: Track) => t.id === track.id && t.pluginId === track.pluginId;
      const countBefore = snap.queue.filter(sameTrack).length;
      const errBefore = get().error;
      await get().enqueue({ kind: 'track', plugin_id: track.pluginId, id: track.id }, 'end');
      if (get().error !== errBefore || !(await waitForRevisionChange(rev))) {
        return false;
      }
      const fresh = get().snapshot;
      if (!fresh) {
        return false;
      }
      // Locate the re-enqueued copy by id rather than assuming it landed last.
      let from = -1;
      const matches = fresh.queue.reduce<number[]>((acc, t, i) => (sameTrack(t) ? [...acc, i] : acc), []);
      if (matches.length > countBefore) {
        from = matches[matches.length - 1];
      }
      if (from < 0) {
        return false;
      }
      const to = Math.max(0, Math.min(index, fresh.queue.length - 1));
      if (to === from) {
        return true;
      }
      const reorderErrBefore = get().error;
      set({ staleNotice: false });
      await get().reorder(from, to);
      return !get().staleNotice && get().error === reorderErrBefore;
    },
    playNow: async (source) => {
      const snap = get().snapshot;
      if (!snap) {
        return;
      }
      const rev = snap.revision;
      const before = snap.queue;
      const errBefore = get().error;
      await get().enqueue(source, 'next');
      if (get().error !== errBefore || !(await waitForRevisionChange(rev))) {
        return;
      }
      const fresh = get().snapshot;
      if (!fresh) {
        return;
      }
      let target: number;
      if (snap.currentIndex !== null) {
        // 'next' inserts right after the playing track.
        target = snap.currentIndex + 1;
      } else {
        // Nothing is playing: do not assume where the desktop put it; find the first new entry.
        if (fresh.queue.length <= before.length) {
          return;
        }
        target = fresh.queue.findIndex(
          (t, i) => i >= before.length || t.id !== before[i].id || t.pluginId !== before[i].pluginId,
        );
        if (target < 0) {
          return;
        }
      }
      if (target >= fresh.queue.length) {
        return;
      }
      await get().playIndex(target);
    },
    saveQueueAsPlaylist: async (name) => {
      if (!get().features.includes(FEATURE_SAVE_QUEUE)) {
        set({ error: 'Update Vesper on your computer to save the queue as a playlist.' });
        return false;
      }
      const errBefore = get().error;
      await run((c) => c.saveQueueAsPlaylist(name));
      return get().error === errBefore;
    },
    volumeStep: (delta) =>
      run(
        (c) => c.volumeStep(delta),
        (s) => ({
          ...s,
          playback: {
            ...s.playback,
            volume: Math.min(1, Math.max(0, s.playback.volume + delta)),
          },
        }),
      ),
    setLike: (liked, track) => {
      if (track) {
        if (!get().features.includes(FEATURE_TARGET_TRACK)) {
          set({ error: 'Update Vesper on your computer to like songs from the library.' });
          return Promise.resolve();
        }
        return run((c) => c.setLike(liked, track));
      }
      return run(
        (c) => c.setLike(liked),
        (s) => ({ ...s, liked }),
      );
    },
    addToPlaylist: (playlistId, track) => {
      if (track && !get().features.includes(FEATURE_TARGET_TRACK)) {
        set({ error: 'Update Vesper on your computer to add songs from the library to playlists.' });
        return Promise.resolve();
      }
      return run((c) => (track ? c.addToPlaylist(playlistId, track) : c.addToPlaylist(playlistId)));
    },
    // The queue changes on the desktop; its next `state` push carries the new queue and revision.
    enqueue: (source, position = 'end') => run((c) => c.enqueue(source, position)),
    setSleepTimer: (timer) =>
      run(
        (c) => c.setSleepTimer(timer),
        (s) => ({
          ...s,
          sleepTimer:
            timer === 'endOfTrack'
              ? { mode: 'endOfTrack' }
              : { mode: { minutes: timer }, remainingSeconds: Math.round(timer) * 60 },
        }),
      ),
    cancelSleepTimer: () =>
      run(
        (c) => c.cancelSleepTimer(),
        (s) => ({ ...s, sleepTimer: { mode: 'off' } }),
      ),
    search: (query, offset, limit) => query_((c) => c.search(query, offset, limit)),
    browse: (what, offset, limit) => query_((c) => c.browse(what, offset, limit)),
    getTracks: (source, offset, limit) => query_((c) => c.getTracks(source, offset, limit)),
    getLyrics: async () => {
      const d = await query_((c) => c.getLyrics());
      return d ? { trackId: d.track_id, lyrics: d.lyrics } : null;
    },
    fetchArt: (kind, ids) => client?.fetchArt(kind, ids) ?? Promise.resolve(null),
  };
});
