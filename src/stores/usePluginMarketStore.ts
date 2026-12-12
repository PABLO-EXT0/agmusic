import { invoke } from '@tauri-apps/api/core';
import { create } from 'zustand';
import type {
  PluginPermissions,
  StoreEntry,
  StoreInstallResult,
  StoreListing,
  StoreRepoInfo,
  StoreUpdateInfo,
} from '../types';
import { toErrorMessage } from './utils';

/** Human-readable permission lines shown before install / re-approval. */
export function describePermissions(p: PluginPermissions): string[] {
  const out: string[] = [];
  for (const host of p.network) out.push(`Network access: ${host}`);
  if (p.secrets) out.push('Store its own secrets');
  if (p.libraryRead) out.push('Read your library');
  if (p.libraryWrite) out.push('Modify your library');
  if (p.playbackControl) out.push('Control playback');
  if (p.playlistWrite) out.push('Create playlists in your library from imported tracks');
  return out;
}

/** Case-insensitive filter over name, id, description and author. */
export function filterEntries(entries: StoreEntry[], query: string): StoreEntry[] {
  const q = query.trim().toLowerCase();
  if (!q) return entries;
  return entries.filter((e) =>
    [e.name, e.id, e.description, e.author].some((f) => f.toLowerCase().includes(q)),
  );
}

export interface PluginMarketState {
  entries: StoreEntry[];
  repos: StoreRepoInfo[];
  updates: StoreUpdateInfo[];
  query: string;
  loading: boolean;
  busyId: string | null;
  restartRequired: boolean;
  error: string | null;
  fetchStore: () => Promise<void>;
  setQuery: (q: string) => void;
  install: (id: string, repoUrl: string | undefined, approvedPermissions: PluginPermissions) => Promise<boolean>;
  uninstall: (id: string) => Promise<boolean>;
  checkUpdates: () => Promise<void>;
  update: (id: string, approvePermissions?: boolean) => Promise<boolean>;
  setAutoUpdate: (id: string, enabled: boolean) => Promise<void>;
  addRepo: (url: string) => Promise<boolean>;
  removeRepo: (url: string) => Promise<boolean>;
  rollback: (id: string) => Promise<boolean>;
  dismissRestart: () => void;
  clearError: () => void;
}

/** Zustand store for the plugin Store tab (browse, install, update, repos). */
export const usePluginMarketStore = create<PluginMarketState>((set, get) => {
  /** Runs a mutating command, refreshes the listing, reports success. */
  async function mutate<T>(
    id: string | null,
    run: () => Promise<T>,
    onOk?: (r: T) => void,
  ): Promise<boolean> {
    set({ busyId: id, error: null });
    try {
      const r = await run();
      onOk?.(r);
      set({ busyId: null });
      await get().fetchStore();
      return true;
    } catch (err) {
      set({ busyId: null, error: toErrorMessage(err) });
      return false;
    }
  }
  const flagRestart = (r: StoreInstallResult | void) => {
    if (r && (r as StoreInstallResult).restartRequired) set({ restartRequired: true });
  };

  return {
    entries: [],
    repos: [],
    updates: [],
    query: '',
    loading: false,
    busyId: null,
    restartRequired: false,
    error: null,

    fetchStore: async () => {
      set({ loading: true });
      try {
        const listing = await invoke<StoreListing>('store_list');
        set({ entries: listing.entries, repos: listing.repos, loading: false });
      } catch (err) {
        set({ loading: false, error: toErrorMessage(err) });
      }
    },

    setQuery: (query) => set({ query }),

    install: (id, repoUrl, approvedPermissions) =>
      mutate(
        id,
        () => invoke<StoreInstallResult>('store_install', { id, repoUrl, approvedPermissions }),
        flagRestart,
      ),

    uninstall: (id) => mutate(id, () => invoke<void>('store_uninstall', { id })),

    checkUpdates: async () => {
      set({ loading: true, error: null });
      try {
        const updates = await invoke<StoreUpdateInfo[]>('store_check_updates', { apply: true });
        if (updates.some((u) => u.status === 'applied')) set({ restartRequired: true });
        set({ updates: updates.filter((u) => u.status !== 'applied'), loading: false });
        await get().fetchStore();
      } catch (err) {
        set({ loading: false, error: toErrorMessage(err) });
      }
    },

    update: (id, approvePermissions) =>
      mutate(
        id,
        () => invoke<void>('store_update', { id, approvePermissions }),
        () =>
          set((s) => ({
            restartRequired: true,
            updates: s.updates.filter((u) => u.id !== id),
          })),
      ),

    setAutoUpdate: async (id, enabled) => {
      // Optimistic toggle, reverted on failure.
      const prev = get().entries;
      set({
        entries: prev.map((e) => (e.id === id ? { ...e, autoUpdate: enabled } : e)),
        error: null,
      });
      try {
        await invoke<void>('store_set_auto_update', { id, enabled });
      } catch (err) {
        set({ entries: prev, error: toErrorMessage(err) });
      }
    },

    addRepo: (url) => mutate(null, () => invoke<void>('store_add_repo', { url: url.trim() })),
    removeRepo: (url) => mutate(null, () => invoke<void>('store_remove_repo', { url })),
    rollback: (id) =>
      mutate(id, () => invoke<StoreInstallResult>('store_rollback', { id }), flagRestart),

    dismissRestart: () => set({ restartRequired: false }),
    clearError: () => set({ error: null }),
  };
});
