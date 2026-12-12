import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  RemoteClient,
  RemoteError,
  isPrivateHost,
  pairWithHost,
  parseManualEntry,
  parsePairingPayload,
} from '../remoteClient';

class FakeWS {
  static instances: FakeWS[] = [];
  readyState = 0;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onclose: ((e?: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;
  sent: Array<Record<string, unknown>> = [];
  constructor(public url: string) {
    FakeWS.instances.push(this);
  }
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.readyState = 3;
  }
  // test helpers
  open() {
    this.readyState = 1;
  }
  recv(msg: unknown) {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
  drop(code?: number) {
    this.readyState = 3;
    this.onclose?.(code === undefined ? undefined : { code });
  }
}

const hello = { type: 'hello', server_name: 'pc', protocol_version: 1 };

function make(extra: Partial<ConstructorParameters<typeof RemoteClient>[0]> = {}) {
  const statuses: string[] = [];
  const client = new RemoteClient({
    addresses: ['192.168.1.5', '10.0.0.7'],
    port: 47821,
    token: 'tok/en',
    WebSocketImpl: FakeWS as unknown as typeof WebSocket,
    onStatus: (s) => statuses.push(s),
    ...extra,
  });
  return { client, statuses };
}

describe('address validation and payloads', () => {
  it('accepts private hosts only', () => {
    for (const h of ['192.168.0.2', '10.1.2.3', '172.16.0.1', '172.31.9.9', 'pc.local', '169.254.1.1'])
      expect(isPrivateHost(h)).toBe(true);
    for (const h of ['8.8.8.8', '172.32.0.1', '192.169.0.1', 'example.com', '300.1.1.1', ''])
      expect(isPrivateHost(h)).toBe(false);
  });

  it('parses the QR payload and drops public addresses', () => {
    const t = parsePairingPayload(
      JSON.stringify({ v: 1, name: 'PC', port: 47821, addresses: ['8.8.8.8', '192.168.1.5'], code: 'abcd-2345' }),
    );
    expect(t).toEqual({ name: 'PC', port: 47821, addresses: ['192.168.1.5'], code: 'ABCD2345' });
    expect(() => parsePairingPayload('nope')).toThrow(RemoteError);
    expect(() => parsePairingPayload(JSON.stringify({ v: 2, port: 1, addresses: [], code: 'x' }))).toThrow();
    expect(() =>
      parsePairingPayload(JSON.stringify({ v: 1, port: 1, addresses: ['8.8.8.8'], code: 'x' })),
    ).toThrow(/network address/);
  });

  it('validates manual entry', () => {
    expect(parseManualEntry(' 192.168.1.9 ', '47821', 'ab cd')).toMatchObject({
      addresses: ['192.168.1.9'],
      port: 47821,
      code: 'ABCD',
    });
    expect(() => parseManualEntry('1.1.1.1', '1', 'x')).toThrow();
    expect(() => parseManualEntry('192.168.1.9', '99999', 'x')).toThrow();
    expect(() => parseManualEntry('192.168.1.9', '1', ' ')).toThrow();
  });
});

describe('pairWithHost', () => {
  const target = { name: 'PC', port: 47821, addresses: ['192.168.1.5', '10.0.0.7'], code: 'ABCD' };

  it('tries the next address after a network failure', async () => {
    const f = vi
      .fn()
      .mockRejectedValueOnce(new TypeError('network'))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ device_id: 'd1', token: 't', server_name: 'PC', protocol_version: 1 }),
          { status: 200 },
        ),
      );
    const r = await pairWithHost(target, 'phone', f as unknown as typeof fetch);
    expect(r).toMatchObject({ address: '10.0.0.7', deviceId: 'd1', token: 't' });
    expect(f.mock.calls[1][0]).toBe('http://10.0.0.7:47821/pair');
    expect(JSON.parse(f.mock.calls[1][1].body)).toEqual({ code: 'ABCD', device_name: 'phone' });
  });

  it('stops on a bad code instead of trying other addresses', async () => {
    const f = vi.fn().mockResolvedValue(new Response('{}', { status: 401 }));
    await expect(pairWithHost(target, 'p', f as unknown as typeof fetch)).rejects.toMatchObject({
      code: 'invalid_code',
    });
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('reports unreachable when every address fails', async () => {
    const f = vi.fn().mockRejectedValue(new TypeError('x'));
    await expect(pairWithHost(target, 'p', f as unknown as typeof fetch)).rejects.toMatchObject({
      code: 'unreachable',
    });
  });
});

describe('RemoteClient', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    FakeWS.instances = [];
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('connects with the url-encoded token and becomes connected on hello', () => {
    const { client, statuses } = make();
    client.connect();
    expect(FakeWS.instances[0].url).toBe('ws://192.168.1.5:47821/ws?token=tok%2Fen');
    FakeWS.instances[0].open();
    FakeWS.instances[0].recv(hello);
    expect(client.getStatus()).toBe('connected');
    expect(statuses).toEqual(['connecting', 'connected']);
  });

  it('tracks requests: ack resolves, error rejects, close rejects pending', async () => {
    const { client } = make();
    client.connect();
    const ws = FakeWS.instances[0];
    ws.open();
    ws.recv(hello);

    const p1 = client.seek(1500.4);
    expect(ws.sent[0]).toMatchObject({ type: 'seek', position_ms: 1500 });
    ws.recv({ type: 'ack', id: ws.sent[0].id });
    await expect(p1).resolves.toBeUndefined();

    const p2 = client.remove(2, 9);
    expect(ws.sent[1]).toMatchObject({ type: 'remove', index: 2, revision: 9 });
    ws.recv({ type: 'error', id: ws.sent[1].id, code: 'stale_queue', message: 'x' });
    await expect(p2).rejects.toMatchObject({ code: 'stale_queue' });

    const p3 = client.toggle();
    ws.drop();
    await expect(p3).rejects.toMatchObject({ code: 'not_connected' });
    await expect(client.next()).rejects.toMatchObject({ code: 'not_connected' });
  });

  it('times out unanswered requests', async () => {
    const { client } = make({ requestTimeoutMs: 1000 });
    client.connect();
    const ws = FakeWS.instances[0];
    ws.open();
    ws.recv(hello);
    const p = client.toggle();
    const assertion = expect(p).rejects.toMatchObject({ code: 'timeout' });
    await vi.advanceTimersByTimeAsync(1001);
    await assertion;
  });

  it('cycles addresses on failure, then backs off exponentially', () => {
    const { client } = make({ baseDelayMs: 1000, maxDelayMs: 4000 });
    client.connect();
    FakeWS.instances[0].drop(); // failure 1 -> next address quickly
    expect(client.getStatus()).toBe('reconnecting');
    vi.advanceTimersByTime(200);
    expect(FakeWS.instances[1].url).toContain('10.0.0.7');
    FakeWS.instances[1].drop(); // failure 2 -> full cycle done: base * 2^0
    vi.advanceTimersByTime(999);
    expect(FakeWS.instances).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(FakeWS.instances).toHaveLength(3);
    expect(FakeWS.instances[2].url).toContain('192.168.1.5');
    FakeWS.instances[2].drop();
    vi.advanceTimersByTime(200);
    FakeWS.instances[3].drop(); // failure 4 -> base * 2^1
    vi.advanceTimersByTime(1999);
    expect(FakeWS.instances).toHaveLength(4);
    vi.advanceTimersByTime(1);
    expect(FakeWS.instances).toHaveLength(5);
  });

  it('retries a dropped live connection on the same address and resets on hello', () => {
    const { client } = make({ baseDelayMs: 500 });
    client.connect();
    FakeWS.instances[0].drop();
    vi.advanceTimersByTime(200);
    FakeWS.instances[1].open();
    FakeWS.instances[1].recv(hello); // connected on 10.0.0.7
    FakeWS.instances[1].drop();
    vi.advanceTimersByTime(500);
    expect(FakeWS.instances[2].url).toContain('10.0.0.7');
  });

  it('gives up on a socket that never handshakes', () => {
    const { client } = make({ connectTimeoutMs: 1000 });
    client.connect();
    vi.advanceTimersByTime(1000);
    expect(client.getStatus()).toBe('reconnecting');
    vi.advanceTimersByTime(200);
    expect(FakeWS.instances).toHaveLength(2);
  });

  it('pings periodically and reconnects when the server goes silent', () => {
    const { client } = make({ pingIntervalMs: 1000, deadAfterMs: 2500, baseDelayMs: 100 });
    client.connect();
    const ws = FakeWS.instances[0];
    ws.open();
    ws.recv(hello);
    vi.advanceTimersByTime(1000);
    expect(ws.sent.at(-1)).toMatchObject({ type: 'ping' });
    ws.recv({ type: 'pong' });
    vi.advanceTimersByTime(3000); // silent past deadAfterMs
    expect(client.getStatus()).toBe('reconnecting');
    vi.advanceTimersByTime(100);
    expect(FakeWS.instances).toHaveLength(2);
  });

  it('stops reconnecting after disconnect()', () => {
    const { client } = make();
    client.connect();
    FakeWS.instances[0].drop();
    client.disconnect();
    vi.advanceTimersByTime(60_000);
    expect(FakeWS.instances).toHaveLength(1);
    expect(client.getStatus()).toBe('closed');
  });

  it('forwards state snapshots and refuses an incompatible protocol version', () => {
    const onState = vi.fn();
    const onServerError = vi.fn();
    const { client } = make({ onState, onServerError });
    client.connect();
    const ws = FakeWS.instances[0];
    ws.open();
    ws.recv(hello);
    ws.recv({ type: 'state', playback: {}, queue: [], current_index: null, position_ms: 5, queue_revision: 3, ts: 1 });
    expect(onState).toHaveBeenCalledWith(expect.objectContaining({ queue_revision: 3, position_ms: 5 }));
    expect(onState.mock.calls[0][0]).not.toHaveProperty('type');

    const b = make({ onServerError });
    b.client.connect();
    const ws2 = FakeWS.instances.at(-1)!;
    ws2.open();
    ws2.recv({ type: 'hello', server_name: 'x', protocol_version: 2 });
    expect(onServerError).toHaveBeenCalledWith(expect.objectContaining({ code: 'version_mismatch' }), null);
    expect(b.client.getStatus()).toBe('closed');
  });

  it('rejects construction without any private address', () => {
    expect(() => make({ addresses: ['8.8.8.8'] })).toThrow(RemoteError);
  });
});

describe('unauthorized close (4401)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    FakeWS.instances = [];
  });
  afterEach(() => vi.useRealTimers());

  it('stops reconnecting and reports unauthorized on 4401', () => {
    const { client, statuses } = make();
    client.connect();
    const ws = FakeWS.instances[0];
    ws.drop(4401);
    expect(client.getStatus()).toBe('unauthorized');
    expect(statuses.at(-1)).toBe('unauthorized');
    vi.advanceTimersByTime(10 * 60_000);
    expect(FakeWS.instances).toHaveLength(1);
    client.reconnectNow();
    expect(FakeWS.instances).toHaveLength(1);
  });

  it('stops after a revoke of an established connection', () => {
    const { client } = make();
    client.connect();
    const ws = FakeWS.instances[0];
    ws.open();
    ws.recv(hello);
    expect(client.getStatus()).toBe('connected');
    ws.drop(4401);
    vi.advanceTimersByTime(60_000);
    expect(client.getStatus()).toBe('unauthorized');
    expect(FakeWS.instances).toHaveLength(1);
  });

  it('keeps reconnecting after a 1011 server error close', () => {
    const { client } = make();
    client.connect();
    FakeWS.instances[0].drop(1011);
    expect(client.getStatus()).not.toBe('unauthorized');
    vi.advanceTimersByTime(60_000);
    expect(FakeWS.instances.length).toBeGreaterThan(1);
  });

  it('still reconnects after an ordinary disconnect', () => {
    const { client } = make();
    client.connect();
    const ws = FakeWS.instances[0];
    ws.open();
    ws.recv(hello);
    ws.drop(1006);
    expect(client.getStatus()).toBe('reconnecting');
    vi.advanceTimersByTime(60_000);
    expect(FakeWS.instances.length).toBeGreaterThan(1);
  });
});

describe('library and extras API', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    FakeWS.instances = [];
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function ready(extra: Partial<ConstructorParameters<typeof RemoteClient>[0]> = {}) {
    const { client } = make(extra);
    client.connect();
    const ws = FakeWS.instances[0];
    ws.open();
    ws.recv({ ...hello, features: ['art', 'search'] });
    return { client, ws };
  }
  const last = (ws: FakeWS) => ws.sent[ws.sent.length - 1];

  it('exposes hello features and defaults to none for older desktops', () => {
    const onHello = vi.fn();
    const { client } = make({ onHello });
    client.connect();
    FakeWS.instances[0].open();
    FakeWS.instances[0].recv(hello);
    expect(onHello).toHaveBeenCalledWith(expect.objectContaining({ features: [] }));
  });

  it('sends volume_step clamped to -1..1, and like / playlist / enqueue ids only', async () => {
    const { client, ws } = ready();
    void client.volumeStep(5);
    expect(last(ws)).toMatchObject({ type: 'volume_step', delta: 1 });
    void client.volumeStep(-0.05);
    expect(last(ws)).toMatchObject({ type: 'volume_step', delta: -0.05 });
    void client.setLike(true);
    expect(last(ws)).toMatchObject({ type: 'set_like', liked: true });
    void client.addToPlaylist('pl1');
    expect(last(ws)).toMatchObject({ type: 'add_to_playlist', playlist_id: 'pl1' });
    void client.enqueue({ kind: 'playlist', id: 'pl1' }, 'next');
    expect(last(ws)).toMatchObject({
      type: 'enqueue',
      position: 'next',
      source: { kind: 'playlist', id: 'pl1' },
    });
    const p = client.enqueue({ kind: 'track', plugin_id: 'p', id: 't' });
    expect(last(ws)).toMatchObject({ type: 'enqueue', position: 'end' });
    ws.recv({ type: 'ack', id: last(ws).id });
    await expect(p).resolves.toBeUndefined();
  });

  it('omits `track` on like / playlist unless the desktop announced target_track', () => {
    const ref = { plugin_id: 'p', id: 't' };
    const old = ready();
    void old.client.setLike(true, ref);
    expect(last(old.ws).track).toBeUndefined();
    void old.client.addToPlaylist('pl', ref);
    expect(last(old.ws).track).toBeUndefined();

    const { client } = make({});
    client.connect();
    const ws = FakeWS.instances[FakeWS.instances.length - 1];
    ws.open();
    ws.recv({ ...hello, features: ['target_track'] });
    void client.setLike(true, ref);
    expect(last(ws)).toMatchObject({ type: 'set_like', track: ref });
    void client.addToPlaylist('pl', ref);
    expect(last(ws)).toMatchObject({ type: 'add_to_playlist', track: ref });
  });

  it('validates and sends the sleep timer', async () => {
    const { client, ws } = ready();
    void client.setSleepTimer(15.4);
    expect(last(ws)).toMatchObject({ type: 'set_sleep_timer', minutes: 15 });
    void client.setSleepTimer('endOfTrack');
    expect(last(ws)).toMatchObject({ type: 'set_sleep_timer', end_of_track: true });
    void client.cancelSleepTimer();
    expect(last(ws)).toMatchObject({ type: 'cancel_sleep_timer' });
    const before = ws.sent.length;
    await expect(client.setSleepTimer(0)).rejects.toMatchObject({ code: 'invalid_argument' });
    await expect(client.setSleepTimer(721)).rejects.toMatchObject({ code: 'invalid_argument' });
    await expect(client.setSleepTimer(Number.NaN)).rejects.toMatchObject({ code: 'invalid_argument' });
    expect(ws.sent.length).toBe(before);
  });

  it('resolves search / browse / get_tracks / get_lyrics from data replies and clamps paging', async () => {
    const { client, ws } = ready();
    const s = client.search('  hello ', -3, 500);
    expect(last(ws)).toMatchObject({ type: 'search', query: 'hello', offset: 0, limit: 50 });
    ws.recv({ type: 'data', id: last(ws).id, data: { kind: 'tracks', items: [], total: 0, offset: 0 } });
    await expect(s).resolves.toMatchObject({ kind: 'tracks', total: 0 });

    const b = client.browse('albums', 5, 10);
    expect(last(ws)).toMatchObject({ type: 'browse', what: 'albums', offset: 5, limit: 10 });
    ws.recv({ type: 'data', id: last(ws).id, data: { kind: 'albums', items: [], total: 0, offset: 5 } });
    await expect(b).resolves.toMatchObject({ kind: 'albums' });

    const o = client.browse('offline_playlists');
    expect(last(ws)).toMatchObject({ type: 'browse', what: 'offline_playlists', offset: 0, limit: 25 });
    ws.recv({ type: 'data', id: last(ws).id, data: { kind: 'offline_playlists', items: [], total: 0, offset: 0 } });
    await expect(o).resolves.toMatchObject({ kind: 'offline_playlists' });

    const t = client.getTracks({ kind: 'liked' });
    expect(last(ws)).toMatchObject({ type: 'get_tracks', source: { kind: 'liked' }, offset: 0, limit: 25 });
    ws.recv({ type: 'data', id: last(ws).id, data: { kind: 'tracks', items: [], total: 0, offset: 0 } });
    await t;

    const l = client.getLyrics();
    expect(last(ws)).toMatchObject({ type: 'get_lyrics' });
    ws.recv({ type: 'data', id: last(ws).id, data: { kind: 'lyrics', track_id: 'x', lyrics: null } });
    await expect(l).resolves.toEqual({ kind: 'lyrics', track_id: 'x', lyrics: null });
  });

  it('rejects empty or oversized searches locally, and mismatched replies', async () => {
    const { client, ws } = ready();
    const before = ws.sent.length;
    await expect(client.search('   ')).rejects.toMatchObject({ code: 'invalid_argument' });
    await expect(client.search('x'.repeat(201))).rejects.toMatchObject({ code: 'invalid_argument' });
    expect(ws.sent.length).toBe(before);
    const b = client.browse('artists');
    ws.recv({ type: 'data', id: last(ws).id, data: { kind: 'albums', items: [], total: 0, offset: 0 } });
    await expect(b).rejects.toMatchObject({ code: 'bad_reply' });
    const e = client.search('q');
    ws.recv({ type: 'error', id: last(ws).id, code: 'invalid_argument', message: 'bad' });
    await expect(e).rejects.toMatchObject({ code: 'invalid_argument' });
  });

  it('fetches art with a bearer header, caches blob URLs and revokes them on disconnect', async () => {
    const { client } = make();
    expect(await client.fetchArt('current')).toBeNull();
    client.connect();
    FakeWS.instances[0].open();
    FakeWS.instances[0].recv(hello);
    const fetchMock = vi.fn(async () => ({ ok: true, blob: async () => new Blob(['x']) }));
    vi.stubGlobal('fetch', fetchMock);
    const create = vi.fn(() => 'blob:one');
    const revoke = vi.fn();
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: create, revokeObjectURL: revoke }));
    expect(await client.fetchArt('track', { pluginId: 'p 1', id: 'a/b' })).toBe('blob:one');
    expect(await client.fetchArt('track', { pluginId: 'p 1', id: 'a/b' })).toBe('blob:one');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [reqUrl, init] = fetchMock.mock.calls[0] as unknown as [string, { headers: Record<string, string> }];
    const url = new URL(reqUrl);
    expect(url.origin).toBe('http://192.168.1.5:47821');
    expect(url.pathname).toBe('/art');
    expect(url.searchParams.has('token')).toBe(false);
    expect(url.searchParams.get('plugin_id')).toBe('p 1');
    expect(init.headers.Authorization).toBe('Bearer tok/en');
    client.disconnect();
    await Promise.resolve();
    await Promise.resolve();
    expect(revoke).toHaveBeenCalledWith('blob:one');
    vi.unstubAllGlobals();
  });

  it('reports a desktop-offline close (4503) and keeps reconnecting', () => {
    const onDesktopOffline = vi.fn();
    const { client, statuses } = make({ onDesktopOffline });
    client.connect();
    const ws = FakeWS.instances[0];
    ws.open();
    ws.recv(hello);
    ws.drop(4503);
    expect(onDesktopOffline).toHaveBeenCalledTimes(1);
    expect(statuses[statuses.length - 1]).toBe('reconnecting');
    vi.advanceTimersByTime(1100);
    expect(FakeWS.instances.length).toBe(2);
  });
});
