import { afterEach, describe, expect, it, vi } from 'vitest';
import { installRemoteNativeCommands, publishRemoteNativeState } from '../remoteNative';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('remoteNative bridge', () => {
  it('publishes JSON to the native bridge and tolerates its absence', () => {
    const update = vi.fn();
    vi.stubGlobal('window', { VesperRemoteNative: { update } });
    const state = { connected: true, host: 'PC', title: 'T', artist: 'A', playing: true };
    publishRemoteNativeState(state);
    expect(JSON.parse(update.mock.calls[0][0])).toEqual(state);
    vi.stubGlobal('window', {});
    expect(() => publishRemoteNativeState(state)).not.toThrow();
  });

  it('routes native commands and rejects unknown ones', () => {
    const win: Record<string, unknown> = {};
    vi.stubGlobal('window', win);
    const run = { toggle: vi.fn(), next: vi.fn(), prev: vi.fn() };
    const off = installRemoteNativeCommands(run);
    const call = win.__agmusicRemoteCommand as (n: string) => boolean;
    expect(call('toggle')).toBe(true);
    expect(call('next')).toBe(true);
    expect(call('bogus')).toBe(false);
    expect(run.toggle).toHaveBeenCalledTimes(1);
    expect(run.prev).not.toHaveBeenCalled();
    off();
    expect(win.__agmusicRemoteCommand).toBeUndefined();
  });
});

describe('volume key capture', () => {
  it('toggles capture on the native bridge', async () => {
    const setCaptureVolumeKeys = vi.fn();
    vi.stubGlobal('window', { VesperRemoteNative: { update: vi.fn(), setCaptureVolumeKeys } });
    const { setRemoteVolumeKeyCapture } = await import('../remoteNative');
    setRemoteVolumeKeyCapture(true);
    setRemoteVolumeKeyCapture(false);
    expect(setCaptureVolumeKeys.mock.calls).toEqual([[true], [false]]);
  });
});
