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

describe('RemoteClient playlists', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    FakeWS.instances = [];
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function connected() {
    const { client } = make();
    client.connect();
    const ws = FakeWS.instances[0];
    ws.open();
    ws.recv(hello);
    return { client, ws };
  }

  it('listPlaylists sends list_playlists and resolves with the items', async () => {
    const { client, ws } = connected();
    const p = client.listPlaylists();
    expect(ws.sent[0]).toMatchObject({ type: 'list_playlists' });
    const items = [{ id: 'p1', source: 'user', name: 'Mix', track_count: 2 }];
    ws.recv({ type: 'playlists', id: ws.sent[0].id, items });
    await expect(p).resolves.toEqual(items);
  });

  it('enqueuePlaylist sends the wire shape and rejects with not_found', async () => {
    const { client, ws } = connected();
    const p = client.enqueuePlaylist('user', 'p1', 'next');
    expect(ws.sent[0]).toMatchObject({
      type: 'enqueue_playlist',
      source: 'user',
      playlist_id: 'p1',
      mode: 'next',
    });
    ws.recv({ type: 'ack', id: ws.sent[0].id });
    await expect(p).resolves.toBeUndefined();

    const q = client.enqueuePlaylist('plugin', 'x:y', 'queue');
    ws.recv({ type: 'error', id: ws.sent[1].id, code: 'not_found', message: 'gone' });
    await expect(q).rejects.toMatchObject({ code: 'not_found' });
  });

  it('rejects when not connected', async () => {
    const { client } = make();
    await expect(client.listPlaylists()).rejects.toMatchObject({ code: 'not_connected' });
  });
});
