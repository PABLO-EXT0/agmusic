import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let effect: (() => void | (() => void)) | null = null;
vi.mock('react', () => ({
  useEffect: (fn: () => void | (() => void)) => {
    effect = fn;
  },
}));

import { useWakeLock } from '../useWakeLock';

type Deferred = { resolve: (s: unknown) => void };

describe('useWakeLock', () => {
  let request: ReturnType<typeof vi.fn>;
  let visibility: (() => void) | null;
  let doc: { hidden: boolean; addEventListener: (t: string, f: () => void) => void; removeEventListener: () => void };
  let pendings: Deferred[];

  beforeEach(() => {
    pendings = [];
    visibility = null;
    request = vi.fn(() => new Promise((resolve) => pendings.push({ resolve })));
    vi.stubGlobal('navigator', { wakeLock: { request } });
    doc = {
      hidden: false,
      addEventListener: (_t, f) => {
        visibility = f;
      },
      removeEventListener: () => {
        visibility = null;
      },
    };
    vi.stubGlobal('document', doc);
  });
  afterEach(() => vi.unstubAllGlobals());

  const mount = () => {
    useWakeLock(true);
    return effect!() as () => void;
  };
  const sentinel = () => ({ release: vi.fn(async () => {}), addEventListener: vi.fn() });

  it('does not request again while a request is in flight or a sentinel is held', async () => {
    mount();
    visibility!();
    expect(request).toHaveBeenCalledTimes(1);
    const s = sentinel();
    pendings[0].resolve(s);
    await Promise.resolve();
    await Promise.resolve();
    visibility!();
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('requests again after the browser releases the sentinel', async () => {
    mount();
    const s = sentinel();
    pendings[0].resolve(s);
    await Promise.resolve();
    await Promise.resolve();
    const onRelease = s.addEventListener.mock.calls[0][1] as () => void;
    onRelease();
    visibility!();
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('releases the sentinel on unmount, including one that resolves after unmount', async () => {
    const cleanup = mount();
    cleanup();
    const late = sentinel();
    pendings[0].resolve(late);
    await Promise.resolve();
    await Promise.resolve();
    expect(late.release).toHaveBeenCalledTimes(1);

    const cleanup2 = mount();
    const held = sentinel();
    pendings[1].resolve(held);
    await Promise.resolve();
    await Promise.resolve();
    cleanup2();
    expect(held.release).toHaveBeenCalledTimes(1);
  });
});
