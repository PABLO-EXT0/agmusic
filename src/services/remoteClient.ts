import type { PlaybackState, RepeatMode, Track } from '../types';

/**
 * Phone-side client for the desktop LAN remote control server (protocol v1).
 *
 * Wire format: see `src-tauri/src/remote/protocol.rs`. Client commands are
 * `{ id, type, ...args }`; the server answers with `ack` / `error` (echoing `id`) and pushes
 * `state` snapshots. The phone cannot supply tracks; it can list the desktop's playlists and ask it to enqueue one.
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
}

export type RemoteServerMessage =
  | { type: 'hello'; server_name: string; protocol_version: number }
  | ({ type: 'state' } & RemoteStatePayload)
  | { type: 'ack'; id: number }
  | { type: 'error'; id: number | null; code: string; message: string }
  | { type: 'playlists'; id: number; items: RemotePlaylistSummary[] }
  | { type: 'pong' };

export type RemotePlaylistSource = 'user' | 'offline' | 'plugin';
export type EnqueueMode = 'queue' | 'next';

export interface RemotePlaylistSummary {
  id: string;
  source: RemotePlaylistSource;
  name: string;
  /** Absent when the desktop does not know the count. */
  track_count?: number;
}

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
  | { type: 'list_playlists' }
  | { type: 'enqueue_playlist'; source: RemotePlaylistSource; playlist_id: string; mode: EnqueueMode };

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
  onHello?: (info: { serverName: string; protocolVersion: number; address: string }) => void;
  onState?: (state: RemoteStatePayload) => void;
  /** Server `error` messages (including `stale_queue`) that carry no pending request. */
  onServerError?: (err: RemoteError, id: number | null) => void;
}

interface Pending {
  resolve: (value?: RemotePlaylistSummary[]) => void;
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
  /** Index into `addresses` of the last address that completed a handshake. */
  private startOffset = 0;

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
  enqueuePlaylist = (source: RemotePlaylistSource, playlistId: string, mode: EnqueueMode) =>
    this.send({ type: 'enqueue_playlist', source, playlist_id: playlistId, mode });

  /** Requests the desktop's playlists; resolves with the `playlists` reply. */
  listPlaylists(): Promise<RemotePlaylistSummary[]> {
    return this.request<RemotePlaylistSummary[]>({ type: 'list_playlists' });
  }

  /** Sends a command and resolves when the server acks it; rejects with a `RemoteError`. */
  send(command: RemoteCommand): Promise<void> {
    return this.request<void>(command);
  }

  private request<T>(command: RemoteCommand): Promise<T> {
    const ws = this.ws;
    if (this.status !== 'connected' || !ws || ws.readyState !== 1) {
      return Promise.reject(new RemoteError('not_connected', 'Not connected to the desktop.'));
    }
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new RemoteError('timeout', 'The desktop did not respond.'));
      }, this.opts.requestTimeoutMs);
      this.pending.set(id, { resolve: resolve as Pending['resolve'], reject, timer });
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
        this.opts.onHello?.({
          serverName: msg.server_name,
          protocolVersion: msg.protocol_version,
          address: this.currentAddress,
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
      case 'playlists': {
        const p = this.pending.get(msg.id);
        if (p) {
          clearTimeout(p.timer);
          this.pending.delete(msg.id);
          p.resolve(Array.isArray(msg.items) ? msg.items : []);
        }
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
