import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

const state = {
  playlists: [
    { id: 'p1', source: 'user', name: 'Road Trip', track_count: 2 },
    { id: 'p2', source: 'offline', name: 'Solo', track_count: 1 },
  ] as unknown[] | null,
  playlistsLoading: false,
  playlistsError: null as string | null,
  loadPlaylists: vi.fn(),
  enqueuePlaylist: vi.fn(),
};

vi.mock('../../../stores/useRemoteControlStore', () => ({
  useRemoteControlStore: (sel: (s: typeof state) => unknown) => sel(state),
}));

import { RemotePlaylists, runPlaylistAction } from '../RemotePlaylists';

const pl = { id: 'p1', source: 'user', name: 'Road Trip', track_count: 2 } as const;

describe('RemotePlaylists', () => {
  it('renders names and track counts, with actions only on the selected row', () => {
    const html = renderToStaticMarkup(<RemotePlaylists connected />);
    expect(html).toContain('Road Trip');
    expect(html).toContain('2 tracks');
    expect(html).toContain('1 track<');
    expect(html).toContain('Refresh playlists');
    expect(html).not.toContain('Add to queue');
    const open = renderToStaticMarkup(<RemotePlaylists connected initialSelectedKey="user:p1" />);
    expect(open).toContain('Add to queue');
    expect(open).toContain('Play next');
  });

  it('shows empty, loading, error and disconnected states', () => {
    state.playlists = [];
    expect(renderToStaticMarkup(<RemotePlaylists connected />)).toContain('No playlists');
    state.playlists = null;
    state.playlistsLoading = true;
    expect(renderToStaticMarkup(<RemotePlaylists connected />)).toContain('Loading playlists');
    state.playlistsLoading = false;
    state.playlistsError = 'boom';
    expect(renderToStaticMarkup(<RemotePlaylists connected />)).toContain('boom');
    state.playlistsError = null;
    expect(renderToStaticMarkup(<RemotePlaylists connected={false} />)).toContain('Connect to your computer');
  });

  it('runs both actions and reports success and failure', async () => {
    const enqueue = vi.fn(async () => ({ ok: true as const }));
    const a = await runPlaylistAction(pl, 'queue', enqueue);
    expect(enqueue).toHaveBeenLastCalledWith('user', 'p1', 'queue');
    expect(a).toEqual({ ok: true, text: 'Added "Road Trip" to the queue.' });
    const b = await runPlaylistAction(pl, 'next', enqueue);
    expect(enqueue).toHaveBeenLastCalledWith('user', 'p1', 'next');
    expect(b.text).toContain('play next');
    const bad = await runPlaylistAction(pl, 'next', async () => ({ ok: false as const, error: 'Playlist not found.' }));
    expect(bad).toEqual({ ok: false, text: 'Playlist not found.' });
  });
});
