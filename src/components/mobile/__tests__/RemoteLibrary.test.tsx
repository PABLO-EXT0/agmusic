import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

const state = {
  status: 'connected',
  snapshot: {
    playback: { currentTrack: { id: 't', pluginId: 'p', title: 'Song', artists: [], durationMs: 1 } },
    liked: true,
    sleepTimer: { mode: { minutes: 30 }, remainingSeconds: 600 },
  },
  fetchArt: () => Promise.resolve(null),
  enqueue: vi.fn(),
  search: vi.fn(),
  browse: vi.fn(),
  getTracks: vi.fn(),
  playNow: vi.fn(),
  setLike: vi.fn(),
  addToPlaylist: vi.fn(),
  setSleepTimer: vi.fn(),
  cancelSleepTimer: vi.fn(),
};

vi.mock('../../../stores/useRemoteControlStore', () => ({
  useRemoteControlStore: (sel: (s: typeof state) => unknown) => sel(state),
}));

import { RemoteLibrary } from '../RemoteLibrary';
import { RemoteTrackActions } from '../RemoteTrackActions';

describe('RemoteLibrary', () => {
  it('renders a search box and the filter chips', () => {
    const html = renderToStaticMarkup(<RemoteLibrary />);
    expect(html).toContain('Search the desktop library');
    for (const label of ['Songs', 'Albums', 'Artists', 'Playlists', 'Liked']) {
      expect(html).toContain(label);
    }
  });
});

describe('RemoteTrackActions', () => {
  it('shows liked state and the remaining sleep time', () => {
    const html = renderToStaticMarkup(<RemoteTrackActions />);
    expect(html).toContain('aria-label="Unlike"');
    expect(html).toContain('10:00 left');
    expect(html).toContain('Add to playlist');
  });
});
