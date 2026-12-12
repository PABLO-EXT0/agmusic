import type {
  PlaybackState,
  RemoteArtKind,
  RemoteBrowseKind,
  RemoteDataPayload,
  RemoteLibrarySource,
  RemoteTrackRef,
  RemoteQueuePosition,
  RepeatMode,
  SleepTimerState,
  Track,
} from '../types';
import { REMOTE_MAX_PAGE_LIMIT, REMOTE_MAX_QUERY_CHARS, REMOTE_MAX_SLEEP_MINUTES } from '../types';

/**
 * Phone-side client for the desktop LAN remote control server (protocol v1).
 *
 * Wire format: see `src-tauri/src/remote/protocol.rs`. Client commands are
 * `{ id, type, ...args }`; the server answers with `ack` / `error` (echoing `id`) and pushes
 * `state` snapshots. Library commands (search, browse, enqueue, likes, lyrics, sleep timer)
 * are additive and keep protocol version 1; lists and lyrics come back as `data` replies.
 * Album art is fetched over authenticated HTTP (`fetchArt`).
 */

export const PROTOCOL_VERSION = 1;

/** Snapshot pushed by the server. Outer keys are snake_case, `playback` / `queue` are camelCase. */
export interface RemoteStatePayload {
  playback: PlaybackState;
  queue: Track[];
  current_index: number | null;
  position_ms: number;
  queue_revision: number;
  /** Unix epoch milliseconds when the snapshot was taken on the desktop. */
  ts: number;
  /** Sleep timer (camelCase keys, like `playback`). Absent from older desktops. */
  sleep_timer?: SleepTimerState;
  /** Whether the current track is liked; absent when nothing is playing. */
  liked?: boolean;
}

export type RemoteServerMessage =
  | { type: 'hello'; server_name: string; protocol_version: number; features?: string[] }
  | ({ type: 'state' } & RemoteStatePayload)
  | { type: 'ack'; id: number }
  | { type: 'error'; id: number | null; code: string; message: string }
  | { type: 'pong' }
  | { type: 'data'; id: number; data: RemoteDataPayload };

export type RemoteCommand =
  | { type: 'play' }
  | { type: 'pause' }
  | { type: 'toggle' }
  | { type: 'next' }
  | { type: 'prev' }
  | { type: 'seek'; position_ms: number }
  | { type: 'set_volume'; volume: number }
  | { type: 'set_repeat'; mode: RepeatMode }
  | { type: 'toggle_shuffle' }
  | { type: 'play_index'; index: number; revision: number }
  | { type: 'remove'; index: number; revision: number }
  | { type: 'reorder'; from: number; to: number; revision: number }
  | { type: 'clear_queue' }
  | { type: 'volume_step'; delta: number }
  | { type: 'get_lyrics' }
  | { type: 'search'; query: string; offset?: number; limit?: number }
  | { type: 'browse'; what: RemoteBrowseKind; offset?: number; limit?: number }
  | { type: 'get_tracks'; source: RemoteLibrarySource; offset?: number; limit?: number }
  | { type: 'enqueue'; source: RemoteLibrarySource; position: RemoteQueuePosition }
  | { type: 'set_like'; liked: boolean; track?: RemoteTrackRef }
  | { type: 'add_to_playlist'; playlist_id: string; track?: RemoteTrackRef }
  | { type: 'save_queue_as_playlist'; name: string }
  | { type: 'set_sleep_timer'; minutes?: number; end_of_track?: boolean }
  | { type: 'cancel_sleep_timer' };

export type RemoteConnectionStatus =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'closed'
  /** The server rejected the token (close code 4401): re-pairing is required, no retries. */
  | 'unauthorized';

/** WebSocket close code the server uses for an invalid or revoked token. */
export const CLOSE_UNAUTHORIZED = 4401;

/** Close code sent when the desktop turns remote control off or quits: show "desktop offline". */
export const CLOSE_DESKTOP_SHUTDOWN = 4503;

/** Error from the server (`code` from protocol `error_code`) or a local failure. */
export class RemoteError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'RemoteError';
    this.code = code;
  }
}

// --- Addresses & pairing payloads ---

/** True for hosts we are willing to speak cleartext http/ws to: RFC1918, link-local, loopback, `.local`. */
export function isPrivateHost(host: string): boolean {
  const h = host.trim().toLowerCase();
  if (h === 'localhost' || h.endsWith('.local')) {
    return true;
  }
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (!m) {
    return false;
  }
  const o = m.slice(1).map(Number);
  if (o.some((n) => n > 255)) {
    return false;
  }
  const [a, b] = o;
  return (
    a === 10 ||
    a === 127 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254)
  );
}

export interface PairingTarget {
  name: string;
  port: number;
  addresses: string[];
  code: string;
}

function validPort(port: unknown): port is number {
  return typeof port === 'number' && Number.isInteger(port) && port > 0 && port < 65536;
}

/** Normalizes a typed pairing code (case-insensitive, ignores spaces and dashes). */
export function normalizePairingCode(code: string): string {
  return code.replace(/[\s-]/g, '').toUpperCase();
}

/** Parses the QR / pasted JSON payload produced by `remote_create_pairing`. */
export function parsePairingPayload(text: string): PairingTarget {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new RemoteError('bad_payload', 'Not a Vesper pairing code.');
  }
  const o = raw as Record<string, unknown> | null;
  if (
    !o ||
    typeof o !== 'object' ||
    o.v !== PROTOCOL_VERSION ||
    typeof o.code !== 'string' ||
    !validPort(o.port) ||
    !Array.isArray(o.addresses)
  ) {
    throw new RemoteError('bad_payload', 'Unsupported or malformed pairing code.');
  }
  const addresses = o.addresses.filter((a): a is string => typeof a === 'string' && isPrivateHost(a));
  if (addresses.length === 0) {
    throw new RemoteError('no_address', 'The pairing code has no usable local network address.');
  }
  return {
    name: typeof o.name === 'string' && o.name ? o.name : 'Desktop',
    port: o.port,
    addresses,
    code: normalizePairingCode(o.code),
  };
}

/** Builds a pairing target from manually typed host, port and code. */
export function parseManualEntry(host: string, port: string | number, code: string): PairingTarget {
  const h = host.trim();
  const p = typeof port === 'number' ? port : Number(port.trim());
  if (!isPrivateHost(h)) {
    throw new RemoteError('bad_host', 'Enter a local network address such as 192.168.1.20.');
  }
  if (!validPort(p)) {
    throw new RemoteError('bad_port', 'Enter a valid port.');
  }
  const c = normalizePairingCode(code);
  if (!c) {
    throw new RemoteError('bad_code', 'Enter the pairing code.');
  }
  return { name: h, port: p, addresses: [h], code: c };
}

export interface PairResult {
  address: string;
  deviceId: string;
  token: string;
  serverName: string;
  protocolVersion: number;
}

const PAIR_TIMEOUT_MS = 4000;

/** POST /pair against each candidate address in order; the first server that answers decides. */
export async function pairWithHost(
  target: PairingTarget,
  deviceName: string,
  fetchImpl: typeof fetch = (...a) => fetch(...a),
  timeoutMs = PAIR_TIMEOUT_MS,
): Promise<PairResult> {
  let lastNetworkError: unknown = null;
  for (const address of target.addresses) {
    if (!isPrivateHost(address)) {
      continue;
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetchImpl(`http://${address}:${target.port}/pair`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: target.code, device_name: deviceName }),
        signal: ctrl.signal,
      });
      if (res.status === 401) {
        throw new RemoteError('invalid_code', 'The pairing code is wrong or expired. Create a new one on the desktop.');
      }
      if (res.status === 429) {
        const retry = res.headers.get('Retry-After');
        throw new RemoteError(
          'rate_limited',
          `Too many attempts. Try again${retry ? ` in ${retry}s` : ' shortly'}.`,
        );
      }
      if (!res.ok) {
        throw new RemoteError('pair_failed', `Pairing failed (HTTP ${res.status}).`);
      }
      const body = (await res.json()) as {
        device_id: string;
        token: string;
        server_name: string;
        protocol_version: number;
      };
      return {
        address,
        deviceId: body.device_id,
        token: body.token,
        serverName: body.server_name,
        protocolVersion: body.protocol_version,
      };
    } catch (err) {
      if (err instanceof RemoteError) {
        throw err; // the desktop answered; do not retry other addresses with a spent code
      }
      lastNetworkError = err;
    } finally {
      clearTimeout(timer);
    }
  }
  throw new RemoteError(
    'unreachable',
    lastNetworkError
      ? 'Could not reach the desktop. Check that both devices are on the same Wi-Fi and the firewall allows the port.'
      : 'No usable address to connect to.',
  );
}

function page(offset: number, limit: number): { offset: number; limit: number } {
  return {
    offset: Math.max(0, Math.floor(offset)),
    limit: Math.min(REMOTE_MAX_PAGE_LIMIT, Math.max(1, Math.floor(limit))),
  };
}

type DataOf<K extends RemoteDataPayload['kind']> = Extract<RemoteDataPayload, { kind: K }>;

function expectKind<K extends RemoteDataPayload['kind']>(
  data: RemoteDataPayload | undefined,
  kind: K,
): DataOf<K> {
  if (!data || data.kind !== kind) {
    throw new RemoteError('bad_reply', 'Unexpected reply from the desktop.');
  }
  return data as DataOf<K>;
}

// --- WebSocket client ---

export interface RemoteClientOptions {
  addresses: string[];
  port: number;
  token: string;
  /** Preferred address (the last one that worked); tried first. */
  preferredAddress?: string;
  WebSocketImpl?: typeof WebSocket;
  /** Delay before reconnecting after `failures` consecutive failures within one address cycle. */
  baseDelayMs?: number;
  maxDelayMs?: number;
  connectTimeoutMs?: number;
  requestTimeoutMs?: number;
  pingIntervalMs?: number;
  /** Close the socket if nothing was received for this long. */
  deadAfterMs?: number;
  onStatus?: (status: RemoteConnectionStatus) => void;
  onHello?: (info: {
    serverName: string;
    protocolVersion: number;
    address: string;
    /** Optional capabilities announced by the desktop (empty for older desktops). */
    features?: string[];
  }) => void;
  /** The desktop closed the connection on purpose (app quit or remote control disabled). */
  onDesktopOffline?: () => void;
  onState?: (state: RemoteStatePayload) => void;
  /** Server `error` messages (including `stale_queue`) that carry no pending request. */
  onServerError?: (err: RemoteError, id: number | null) => void;
}

interface Pending {
  resolve: (data?: RemoteDataPayload) => void;
  reject: (e: RemoteError) => void;
  timer: ReturnType<typeof setTimeout>;
}

/** Reconnecting WebSocket client with request/ack tracking. */
export class RemoteClient {
  private readonly opts: Required<
    Pick<
      RemoteClientOptions,
      | 'baseDelayMs'
      | 'maxDelayMs'
      | 'connectTimeoutMs'
      | 'requestTimeoutMs'
      | 'pingIntervalMs'
      | 'deadAfterMs'
    >
  > &
    RemoteClientOptions;
  private readonly addresses: string[];
  private status: RemoteConnectionStatus = 'idle';
  private ws: WebSocket | null = null;
  private wanted = false;
  private failures = 0;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private lastRx = 0;
  private currentAddress = '';
  private artCache = new Map<string, Promise<string | null>>();
  /** Index into `addresses` of the last address that completed a handshake. */
  private startOffset = 0;
  private serverFeatures: string[] = [];

  constructor(options: RemoteClientOptions) {
    this.opts = {
      baseDelayMs: 1000,
      maxDelayMs: 15000,
      connectTimeoutMs: 4000,
      requestTimeoutMs: 8000,
      pingIntervalMs: 10000,
      deadAfterMs: 25000,
      ...options,
    };
    const usable = options.addresses.filter(isPrivateHost);
    if (usable.length === 0) {
      throw new RemoteError('no_address', 'No usable local network address.');
    }
    const pref = options.preferredAddress;
    this.addresses =
      pref && usable.includes(pref) ? [pref, ...usable.filter((a) => a !== pref)] : usable;
  }

  getStatus(): RemoteConnectionStatus {
    return this.status;
  }

  connect(): void {
    if (this.wanted) {
      return;
    }
    this.wanted = true;
    this.failures = 0;
    this.openSocket('connecting');
  }

  /** Stops reconnecting and closes the socket. */
  disconnect(): void {
    this.wanted = false;
    this.clearTimers();
    this.teardownSocket();
    this.revokeArt();
    this.rejectAll(new RemoteError('closed', 'Disconnected.'));
    this.setStatus('closed');
  }

  /** Forces an immediate reconnect attempt (e.g. when the app returns to the foreground). */
  reconnectNow(): void {
    if (!this.wanted || this.status === 'connected') {
      return;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (!this.ws) {
      this.openSocket('reconnecting');
    }
  }

  // Typed v1 API. Index-based edits take the queue revision the UI last saw.
  play = () => this.send({ type: 'play' });
  pause = () => this.send({ type: 'pause' });
  toggle = () => this.send({ type: 'toggle' });
  next = () => this.send({ type: 'next' });
  prev = () => this.send({ type: 'prev' });
  seek = (positionMs: number) =>
    this.send({ type: 'seek', position_ms: Math.max(0, Math.round(positionMs)) });
  setVolume = (volume: number) =>
    this.send({ type: 'set_volume', volume: Math.min(1, Math.max(0, volume)) });
  setRepeat = (mode: RepeatMode) => this.send({ type: 'set_repeat', mode });
  toggleShuffle = () => this.send({ type: 'toggle_shuffle' });
  playIndex = (index: number, revision: number) =>
    this.send({ type: 'play_index', index, revision });
  remove = (index: number, revision: number) => this.send({ type: 'remove', index, revision });
  reorder = (from: number, to: number, revision: number) =>
    this.send({ type: 'reorder', from, to, revision });
  clearQueue = () => this.send({ type: 'clear_queue' });

  // Library / extras (additive to v1). Arguments are validated locally too; the desktop re-validates.
  volumeStep = (delta: number) =>
    this.send({ type: 'volume_step', delta: Math.min(1, Math.max(-1, delta)) });
  /** Without `track` this targets the current track; with it needs the `target_track` feature. */
  setLike = (liked: boolean, track?: RemoteTrackRef) =>
    this.send(
      track && this.supportsTargetTrack()
        ? { type: 'set_like', liked, track }
        : { type: 'set_like', liked },
    );
  addToPlaylist = (playlistId: string, track?: RemoteTrackRef) =>
    this.send(
      track && this.supportsTargetTrack()
        ? { type: 'add_to_playlist', playlist_id: playlistId, track }
        : { type: 'add_to_playlist', playlist_id: playlistId },
    );
  /** Older desktops ignore `track` and would act on the current song, so it is only sent when announced. */
  private supportsTargetTrack(): boolean {
    return this.serverFeatures.includes('target_track');
  }
  /** Creates a desktop playlist from the current queue (feature `save_queue_playlist`). */
  saveQueueAsPlaylist = (name: string) => this.send({ type: 'save_queue_as_playlist', name });
  enqueue = (source: RemoteLibrarySource, position: RemoteQueuePosition = 'end') =>
    this.send({ type: 'enqueue', source, position });
  /** Starts a timer for `minutes` (1..720) or until the end of the current track. */
  setSleepTimer = (timer: number | 'endOfTrack') => {
    if (timer === 'endOfTrack') {
      return this.send({ type: 'set_sleep_timer', end_of_track: true });
    }
    const minutes = Math.round(timer);
    if (!Number.isFinite(minutes) || minutes < 1 || minutes > REMOTE_MAX_SLEEP_MINUTES) {
      return Promise.reject(
        new RemoteError('invalid_argument', `Sleep timer must be 1-${REMOTE_MAX_SLEEP_MINUTES} minutes.`),
      );
    }
    return this.send({ type: 'set_sleep_timer', minutes });
  };
  cancelSleepTimer = () => this.send({ type: 'cancel_sleep_timer' });

  getLyrics = async () => {
    const d = await this.request({ type: 'get_lyrics' });
    return expectKind(d, 'lyrics');
  };
  search = async (query: string, offset = 0, limit = 25) => {
    const q = query.trim();
    if (!q || [...q].length > REMOTE_MAX_QUERY_CHARS) {
      throw new RemoteError('invalid_argument', 'Enter a search of 1-200 characters.');
    }
    return expectKind(await this.request({ type: 'search', query: q, ...page(offset, limit) }), 'tracks');
  };
  browse = async (what: RemoteBrowseKind, offset = 0, limit = 25) =>
    expectKind(await this.request({ type: 'browse', what, ...page(offset, limit) }), what);
  getTracks = async (source: RemoteLibrarySource, offset = 0, limit = 25) =>
    expectKind(await this.request({ type: 'get_tracks', source, ...page(offset, limit) }), 'tracks');

  /**
   * Fetches album art from the connected desktop (`GET /art`, `Authorization: Bearer` header; the
   * token never appears in a URL) and returns a blob object URL, cached per request URL.
   * Resolves null while not connected or on failure. Cached object URLs are revoked on `disconnect`.
   * `current` needs no ids (pass the track id to key the cache per track); `playlist` needs only `id`.
   */
  fetchArt(kind: RemoteArtKind, ids: { pluginId?: string; id?: string } = {}): Promise<string | null> {
    if (this.status !== 'connected' || !this.currentAddress) {
      return Promise.resolve(null);
    }
    const q = new URLSearchParams({ kind });
    if (ids.pluginId) {
      q.set('plugin_id', ids.pluginId);
    }
    if (ids.id) {
      q.set('id', ids.id);
    }
    const key = q.toString();
    const hit = this.artCache.get(key);
    if (hit) {
      return hit;
    }
    const url = `http://${this.currentAddress}:${this.opts.port}/art?${key}`;
    const p = (async () => {
      try {
        const res = await fetch(url, { headers: { Authorization: `Bearer ${this.opts.token}` } });
        if (!res.ok) {
          this.artCache.delete(key);
          return null;
        }
        return URL.createObjectURL(await res.blob());
      } catch {
        this.artCache.delete(key);
        return null;
      }
    })();
    this.artCache.set(key, p);
    return p;
  }

  private revokeArt(): void {
    const cached = [...this.artCache.values()];
    this.artCache.clear();
    for (const p of cached) {
      void p.then((u) => {
        if (u) {
          URL.revokeObjectURL(u);
        }
      });
    }
  }

  /** Sends a command and resolves when the server acks it; rejects with a `RemoteError`. */
  async send(command: RemoteCommand): Promise<void> {
    await this.request(command);
  }

  /** Sends a command and resolves with the `data` reply (undefined for a plain ack). */
  request(command: RemoteCommand): Promise<RemoteDataPayload | undefined> {
    const ws = this.ws;
    if (this.status !== 'connected' || !ws || ws.readyState !== 1) {
      return Promise.reject(new RemoteError('not_connected', 'Not connected to the desktop.'));
    }
    const id = this.nextId++;
    return new Promise<RemoteDataPayload | undefined>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new RemoteError('timeout', 'The desktop did not respond.'));
      }, this.opts.requestTimeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        ws.send(JSON.stringify({ id, ...command }));
      } catch {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new RemoteError('not_connected', 'Not connected to the desktop.'));
      }
    });
  }

  // --- internals ---

  private setStatus(status: RemoteConnectionStatus): void {
    if (this.status !== status) {
      this.status = status;
      this.opts.onStatus?.(status);
    }
  }

  private url(address: string): string {
    return `ws://${address}:${this.opts.port}/ws?token=${encodeURIComponent(this.opts.token)}`;
  }

  private openSocket(phase: 'connecting' | 'reconnecting'): void {
    this.setStatus(phase);
    const address = this.addresses[(this.startOffset + this.failures) % this.addresses.length];
    this.currentAddress = address;
    const Impl = this.opts.WebSocketImpl ?? WebSocket;
    let ws: WebSocket;
    try {
      ws = new Impl(this.url(address));
    } catch {
      this.handleFailure();
      return;
    }
    this.ws = ws;
    this.lastRx = Date.now();
    this.connectTimer = setTimeout(() => {
      if (this.ws === ws && this.status !== 'connected') {
        this.dropSocket(ws);
        this.handleFailure();
      }
    }, this.opts.connectTimeoutMs);

    ws.onmessage = (ev: MessageEvent) => {
      if (this.ws !== ws) {
        return;
      }
      this.lastRx = Date.now();
      this.handleMessage(ev.data);
    };
    ws.onclose = (ev?: CloseEvent) => {
      if (this.ws !== ws) {
        return;
      }
      this.dropSocket(ws);
      if (ev?.code === CLOSE_DESKTOP_SHUTDOWN) {
        this.opts.onDesktopOffline?.();
      }
      if (ev?.code === CLOSE_UNAUTHORIZED) {
        // Token invalid/revoked: retrying can never succeed. Stop and ask the user to re-pair.
        this.wanted = false;
        this.clearTimers();
        this.rejectAll(new RemoteError('unauthorized', 'This phone is no longer authorized.'));
        this.setStatus('unauthorized');
        return;
      }
      this.handleFailure();
    };
    ws.onerror = () => {
      // `onclose` always follows; handled there.
    };
  }

  private handleMessage(data: unknown): void {
    if (typeof data !== 'string') {
      return;
    }
    let msg: RemoteServerMessage;
    try {
      msg = JSON.parse(data) as RemoteServerMessage;
    } catch {
      return;
    }
    switch (msg.type) {
      case 'hello':
        if (msg.protocol_version !== PROTOCOL_VERSION) {
          this.opts.onServerError?.(
            new RemoteError('version_mismatch', 'Desktop and phone app versions are incompatible.'),
            null,
          );
          this.disconnect();
          return;
        }
        this.failures = 0;
        this.startOffset = Math.max(0, this.addresses.indexOf(this.currentAddress));
        if (this.connectTimer) {
          clearTimeout(this.connectTimer);
          this.connectTimer = null;
        }
        this.setStatus('connected');
        this.startPing();
        this.serverFeatures = Array.isArray(msg.features) ? msg.features : [];
        this.opts.onHello?.({
          serverName: msg.server_name,
          protocolVersion: msg.protocol_version,
          address: this.currentAddress,
          features: this.serverFeatures,
        });
        break;
      case 'state': {
        const { type: _t, ...payload } = msg;
        this.opts.onState?.(payload);
        break;
      }
      case 'ack': {
        const p = this.pending.get(msg.id);
        if (p) {
          clearTimeout(p.timer);
          this.pending.delete(msg.id);
          p.resolve();
        }
        break;
      }
      case 'data': {
        const p = this.pending.get(msg.id);
        if (p) {
          clearTimeout(p.timer);
          this.pending.delete(msg.id);
          p.resolve(msg.data);
        }
        break;
      }
      case 'error': {
        const err = new RemoteError(msg.code, msg.message);
        const p = msg.id != null ? this.pending.get(msg.id) : undefined;
        if (p && msg.id != null) {
          clearTimeout(p.timer);
          this.pending.delete(msg.id);
          p.reject(err);
        }
        this.opts.onServerError?.(err, msg.id);
        break;
      }
      case 'pong':
        break;
    }
  }

  private startPing(): void {
    this.stopPing();
    this.pingTimer = setInterval(() => {
      const ws = this.ws;
      if (!ws || this.status !== 'connected') {
        return;
      }
      if (Date.now() - this.lastRx > this.opts.deadAfterMs) {
        this.dropSocket(ws);
        this.handleFailure();
        return;
      }
      try {
        ws.send(JSON.stringify({ id: this.nextId++, type: 'ping' }));
      } catch {
        this.dropSocket(ws);
        this.handleFailure();
      }
    }, this.opts.pingIntervalMs);
  }

  private stopPing(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private dropSocket(ws: WebSocket): void {
    if (this.ws === ws) {
      this.teardownSocket();
    }
  }

  private teardownSocket(): void {
    this.stopPing();
    if (this.connectTimer) {
      clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.onmessage = null;
      ws.onclose = null;
      ws.onerror = null;
      try {
        ws.close();
      } catch {
        // already closed
      }
    }
  }

  private handleFailure(): void {
    this.rejectAll(new RemoteError('not_connected', 'Connection lost.'));
    if (!this.wanted) {
      return;
    }
    const wasConnected = this.status === 'connected';
    if (!wasConnected) {
      this.failures += 1;
    }
    this.setStatus('reconnecting');
    const n = this.addresses.length;
    // A dropped live connection retries the same address first. Otherwise walk through all
    // candidate addresses quickly, then back off exponentially per full cycle.
    const delay = wasConnected
      ? this.opts.baseDelayMs
      : this.failures % n !== 0
        ? 200
        : Math.min(
            this.opts.maxDelayMs,
            this.opts.baseDelayMs * 2 ** (Math.floor(this.failures / n) - 1),
          );
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.wanted && !this.ws) {
        this.openSocket('reconnecting');
      }
    }, delay);
  }

  private rejectAll(err: RemoteError): void {
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    this.pending.clear();
  }

  private clearTimers(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }
}
