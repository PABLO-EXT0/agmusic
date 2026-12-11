import { create } from 'zustand';
import {
  RemoteClient,
  RemoteError,
  type RemoteClientOptions,
  type RemoteConnectionStatus,
  type RemotePlaylistSummary,
  type RemotePlaylistSource,
  type EnqueueMode,
  type RemoteStatePayload,
  type PairingTarget,
  pairWithHost,
} from '../services/remoteClient';
import {
  remoteClientDeleteToken,
  remoteClientGetToken,
  remoteClientStoreToken,
} from '../services/tauri';
import type { PlaybackState, RepeatMode, Track } from '../types';
import { toErrorMessage } from './utils';

// Phone side of LAN remote control. (The desktop Settings section lives in `useRemoteStore`.)
// Non-secret host metadata is kept in localStorage; device tokens go through the secret store.

const HOSTS_KEY = 'vesper.remote.hosts';
const ACTIVE_KEY = 'vesper.remote.active';
const AUTHED_KEY = 'vesper.remote.authed';
const MODE_KEY = 'vesper.remote.mode';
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
}

/** `phone` = play locally; `remote` = control the paired desktop. */
export type ControlMode = 'phone' | 'remote';

interface RemoteControlState {
  hosts: RemoteHost[];
  activeHostId: string | null;
  mode: ControlMode;
  status: RemoteConnectionStatus;
  serverName: string | null;
  snapshot: RemoteSnapshot | null;
  /** True while optimistic edits are shown and no server `state` has confirmed them yet. */
  dirty: boolean;
  staleNotice: boolean;
  error: string | null;
  pairing: boolean;
  /** Desktop playlists (null until first loaded) and the state of the last load. */
  playlists: RemotePlaylistSummary[] | null;
  playlistsLoading: boolean;
  playlistsError: string | null;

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
  loadPlaylists: () => Promise<void>;
  /** Result is returned (not stored in `error`) so the playlists tab can show it inline. */
  enqueuePlaylist: (
    source: RemotePlaylistSource,
    playlistId: string,
    mode: EnqueueMode,
  ) => Promise<{ ok: true } | { ok: false; error: string }>;
}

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

  const NO_PLAYLISTS = { playlists: null, playlistsLoading: false, playlistsError: null } as const;
  /** Bumped on every load/reset so older in-flight playlist responses are ignored. */
  let playlistsRequest = 0;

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
              ...NO_PLAYLISTS,
              error: 'Re-pair needed: this desktop no longer accepts this phone.',
            });
          } else {
            // Never authenticated: could be a wrong/transient host, so keep the token.
            set({
              status,
              snapshot: null,
              dirty: false,
              ...NO_PLAYLISTS,
              error: 'This desktop rejected the connection. Check you are connecting to the right PC.',
            });
          }
          return;
        }
        set({ status });
      },
      onHello: ({ serverName, address }) => {
        if (client !== c) {
          return;
        }
        markAuthed(host.id);
        set({ serverName });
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
    playlistsRequest += 1;
    set({ status: 'connecting', snapshot: null, dirty: false, staleNotice: false, error: null, ...NO_PLAYLISTS });
    c.connect();
  };

  return {
    hosts: readHosts(),
    activeHostId: readStore(ACTIVE_KEY),
    mode: 'phone',
    status: 'idle',
    serverName: null,
    snapshot: null,
    dirty: false,
    staleNotice: false,
    error: null,
    pairing: false,
    playlists: null,
    playlistsLoading: false,
    playlistsError: null,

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
      playlistsRequest += 1;
      writeStore(MODE_KEY, 'phone');
      set({
        status: 'idle',
        snapshot: null,
        dirty: false,
        serverName: null,
        mode: 'phone',
        ...NO_PLAYLISTS,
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
    loadPlaylists: async () => {
      const c = client;
      if (!c) {
        set({ playlistsError: 'Not connected to the desktop.', playlistsLoading: false });
        return;
      }
      const req = ++playlistsRequest;
      set({ playlistsLoading: true, playlistsError: null });
      try {
        const items = await c.listPlaylists();
        if (client === c && req === playlistsRequest) {
          set({ playlists: items, playlistsLoading: false });
        }
      } catch (err) {
        if (client === c && req === playlistsRequest) {
          set({ playlistsLoading: false, playlistsError: toErrorMessage(err) });
        }
      }
    },

    enqueuePlaylist: async (source, playlistId, mode) => {
      const c = client;
      if (!c) {
        return { ok: false, error: 'Not connected to the desktop.' };
      }
      try {
        await c.enqueuePlaylist(source, playlistId, mode);
        return { ok: true };
      } catch (err) {
        return { ok: false, error: toErrorMessage(err) };
      }
    },

    clearQueue: () =>
      run(
        (c) => c.clearQueue(),
        (s) => ({ ...s, queue: [], currentIndex: null }),
      ),
  };
});
