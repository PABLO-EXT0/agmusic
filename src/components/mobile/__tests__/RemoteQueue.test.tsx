import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

const state = {
  snapshot: {
    playback: { status: 'paused' },
    positionMs: 0,
    receivedAt: 0,
    currentIndex: 0,
    queue: [
      { id: 'a', pluginId: 'p', title: 'One', artists: ['X'], durationMs: 1000 },
      { id: 'b', pluginId: 'p', title: 'Two', artists: ['Y'], durationMs: 2000 },
    ],
  },
  staleNotice: false,
  status: 'connected',
  fetchArt: () => Promise.resolve('blob:art'),
  playIndex: vi.fn(),
  reorder: vi.fn(),
  removeAt: vi.fn(),
  clearQueue: vi.fn(),
  clearPlayed: vi.fn(),
  restoreRemoved: vi.fn(),
  saveQueueAsPlaylist: vi.fn(),
};

vi.mock('../../../stores/useRemoteControlStore', () => ({
  useRemoteControlStore: (sel: (s: typeof state) => unknown) => sel(state),
  estimatePositionMs: (s: { positionMs: number }) => s.positionMs,
}));

import { RemoteQueue, clampSwipe, shouldRemoveOnSwipe } from '../RemoteQueue';

describe('RemoteQueue', () => {
  it('renders the summary, queue actions and per-row drag handles with 44px targets', () => {
    const html = renderToStaticMarkup(<RemoteQueue />);
    expect(html).toContain('1 track left');
    expect(html).toContain('Save as playlist');
    expect(html).toContain('Clear played');
    expect(html).toContain('Clear queue');
    expect(html).toContain('Now playing');
    expect(html).toContain('Reorder Two');
    expect(html).toContain('h-11 w-11');
    // the current track is shown in the now-playing card, not as a draggable row
    expect(html).not.toContain('Reorder One');
    // nothing is played before the current track, so Clear played is disabled
    expect(html).toMatch(/<button[^>]*disabled[^>]*>(?:(?!<\/button>).)*Clear played/s);
  });

  it('legacy swipe helpers clamp and threshold', () => {
    expect(clampSwipe(50)).toBe(0);
    expect(clampSwipe(-500)).toBe(-120);
    expect(shouldRemoveOnSwipe(-40)).toBe(false);
    expect(shouldRemoveOnSwipe(-90)).toBe(true);
  });
});
