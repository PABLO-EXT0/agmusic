import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

const state = {
  snapshot: {
    currentIndex: 0,
    queue: [
      { id: 'a', pluginId: 'p', title: 'One', artists: ['X'], durationMs: 1000 },
      { id: 'b', pluginId: 'p', title: 'Two', artists: ['Y'], durationMs: 2000 },
    ],
  },
  staleNotice: false,
  status: 'connected',
  artUrl: (_kind: string, ids?: { id?: string }) => `http://pc/art?id=${ids?.id}`,
  playIndex: vi.fn(),
  reorder: vi.fn(),
  removeAt: vi.fn(),
  clearQueue: vi.fn(),
};

vi.mock('../../../stores/useRemoteControlStore', () => ({
  useRemoteControlStore: (sel: (s: typeof state) => unknown) => sel(state),
}));

import { RemoteQueue, clampSwipe, shouldRemoveOnSwipe } from '../RemoteQueue';

describe('RemoteQueue', () => {
  it('renders per-row move and remove buttons with 44px targets', () => {
    const html = renderToStaticMarkup(<RemoteQueue />);
    expect(html).toContain('Move One up');
    expect(html).toContain('Move Two down');
    expect(html).toContain('Remove Two from queue');
    expect(html).toContain('h-11 w-11');
    // first up / last down disabled
    expect(html).toMatch(/aria-label="Move One up"[^>]*disabled/);
    expect(html).toMatch(/aria-label="Move Two down"[^>]*disabled/);
  });

  it('renders art per row from the desktop', () => {
    const html = renderToStaticMarkup(<RemoteQueue />);
    expect(html).toContain('/art?id=a');
    expect(html).toContain('/art?id=b');
  });

  it('swipe helpers clamp and threshold', () => {
    expect(clampSwipe(50)).toBe(0);
    expect(clampSwipe(-500)).toBe(-120);
    expect(shouldRemoveOnSwipe(-40)).toBe(false);
    expect(shouldRemoveOnSwipe(-90)).toBe(true);
  });
});
