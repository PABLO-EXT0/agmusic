import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

import { invoke } from '@tauri-apps/api/core';
import type { StoreEntry } from '../../types';
import {
  describePermissions,
  filterEntries,
  usePluginMarketStore,
} from '../usePluginMarketStore';

const perms = { network: [], secrets: false, libraryRead: false, libraryWrite: false, playbackControl: false, playlistWrite: false };
const entry = (o: Partial<StoreEntry> = {}): StoreEntry => ({
  id: 'a', name: 'Alpha', version: '1.0.0', description: 'Lyrics fetcher', author: 'me',
  capabilities: ['lyrics'], permissions: perms, repoUrl: 'r', verified: true, installed: false,
  installedVersion: null, autoUpdate: true, updateAvailable: null, needsApproval: false,
  canRollback: false, ...o,
});
const listing = { entries: [entry()], repos: [] };

describe('usePluginMarketStore', () => {
  beforeEach(() => {
    vi.mocked(invoke).mockReset();
    usePluginMarketStore.setState({
      entries: [], repos: [], updates: [], query: '', loading: false,
      busyId: null, restartRequired: false, error: null,
    });
  });

  it('describes permissions and filters entries', () => {
    expect(describePermissions({ ...perms, network: ['x.com'], libraryRead: true })).toEqual([
      'Network access: x.com', 'Read your library',
    ]);
    expect(describePermissions({ ...perms, playlistWrite: true })).toEqual([
      'Create playlists in your library from imported tracks',
    ]);
    expect(filterEntries([entry(), entry({ id: 'b', name: 'Beta', description: 'zzz' })], 'lyric')).toHaveLength(1);
    expect(filterEntries([entry()], '  ')).toHaveLength(1);
  });

  it('fetches the listing', async () => {
    vi.mocked(invoke).mockResolvedValue(listing);
    await usePluginMarketStore.getState().fetchStore();
    expect(invoke).toHaveBeenCalledWith('store_list');
    expect(usePluginMarketStore.getState().entries).toHaveLength(1);
  });

  it('install flags restart and refreshes', async () => {
    vi.mocked(invoke).mockImplementation(async (cmd: string) =>
      cmd === 'store_install' ? { id: 'a', version: '1.0.0', verified: true, restartRequired: true } : listing,
    );
    const ok = await usePluginMarketStore.getState().install('a', 'r', entry().permissions);
    expect(ok).toBe(true);
    expect(invoke).toHaveBeenCalledWith('store_install', { id: 'a', repoUrl: 'r', approvedPermissions: entry().permissions });
    expect(usePluginMarketStore.getState().restartRequired).toBe(true);
    expect(invoke).toHaveBeenCalledWith('store_list');
  });

  it('records errors from failed commands', async () => {
    vi.mocked(invoke).mockRejectedValue(new Error('boom'));
    expect(await usePluginMarketStore.getState().uninstall('a')).toBe(false);
    expect(usePluginMarketStore.getState().error).toContain('boom');
  });

  it('checkUpdates keeps non-applied updates and flags restart on applied', async () => {
    vi.mocked(invoke).mockImplementation(async (cmd: string) =>
      cmd === 'store_check_updates'
        ? [
            { id: 'a', fromVersion: '1', toVersion: '2', status: 'applied', addedPermissions: [] },
            { id: 'b', fromVersion: '1', toVersion: '2', status: 'needs_approval', addedPermissions: ['Network access: x'] },
          ]
        : listing,
    );
    await usePluginMarketStore.getState().checkUpdates();
    const st = usePluginMarketStore.getState();
    expect(st.updates.map((u) => u.id)).toEqual(['b']);
    expect(st.restartRequired).toBe(true);
  });

  it('update passes approval and auto-update reverts on failure', async () => {
    vi.mocked(invoke).mockResolvedValue(listing);
    await usePluginMarketStore.getState().update('a', true);
    expect(invoke).toHaveBeenCalledWith('store_update', { id: 'a', approvePermissions: true });

    usePluginMarketStore.setState({ entries: [entry({ autoUpdate: true })] });
    vi.mocked(invoke).mockRejectedValue(new Error('nope'));
    await usePluginMarketStore.getState().setAutoUpdate('a', false);
    expect(usePluginMarketStore.getState().entries[0].autoUpdate).toBe(true);
  });
});
