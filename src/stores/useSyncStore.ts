import { create } from 'zustand';
import {
  configureCloudSync,
  disconnectCloudSync,
  getCloudSyncStatus,
  isTauriRuntime,
  setCloudSyncOptions,
  syncCloudNow,
} from '../services/tauri';
import type { CloudSyncResult, CloudSyncStatus } from '../types';
import { useDownloadStore } from './useDownloadStore';
import { useLibraryStore } from './useLibraryStore';
import { useSettingsStore } from './useSettingsStore';
import { toErrorMessage } from './utils';

interface NavigatorWithConnection extends Navigator {
  connection?: {
    type?: string;
    effectiveType?: string;
  };
}

const DEFAULT_STATUS: CloudSyncStatus = {
  configured: false,
  syncDownloads: true,
  wifiOnlyDownloads: true,
  syncedPlaylistsCount: 0,
  syncedDownloadsCount: 0,
};

const AUTO_SYNC_DEBOUNCE_MS = 1500;
let autoSyncTimer: ReturnType<typeof setTimeout> | null = null;
let pendingResync = false;

/** Determines whether auto-downloading synced tracks is allowed on the current connection. */
export function canAutoDownloadSyncedTracks(wifiOnlyDownloads: boolean): boolean {
  if (!wifiOnlyDownloads) {
    return true;
  }
  const nav =
    typeof navigator !== 'undefined' ? (navigator as NavigatorWithConnection) : null;
  const connType = nav?.connection?.type;
  return connType !== 'cellular';
}

export interface SyncStoreState {
  status: CloudSyncStatus;
  syncing: boolean;
  lastResult: CloudSyncResult | null;
  error: string | null;
  loadStatus: () => Promise<CloudSyncStatus>;
  connect: (token: string) => Promise<CloudSyncResult | null>;
  disconnect: () => Promise<void>;
  setOptions: (
    syncDownloads: boolean,
    wifiOnlyDownloads: boolean,
  ) => Promise<void>;
  syncNow: (silent?: boolean) => Promise<CloudSyncResult | null>;
  scheduleSync: () => void;
  clearError: () => void;
}

/** Zustand store managing GitHub Gist Cloud Sync status, automatic background sync, and download gating. */
export const useSyncStore = create<SyncStoreState>((set, get) => ({
  status: DEFAULT_STATUS,
  syncing: false,
  lastResult: null,
  error: null,

  loadStatus: async () => {
    if (!isTauriRuntime()) {
      return get().status;
    }
    try {
      const status = await getCloudSyncStatus();
      set({ status });
      return status;
    } catch (err) {
      set({ error: toErrorMessage(err) });
      return get().status;
    }
  },

  connect: async (token) => {
    if (!isTauriRuntime()) {
      return null;
    }
    set({ syncing: true, error: null });
    try {
      const allowDownloads = canAutoDownloadSyncedTracks(
        get().status.wifiOnlyDownloads,
      );
      const result = await configureCloudSync(token, allowDownloads);
      set({ status: result.status, lastResult: result, syncing: false });
      await Promise.all([
        useLibraryStore.getState().loadLibrary(),
        useDownloadStore.getState().loadDownloads(),
        useSettingsStore.getState().loadSettings(),
        useSettingsStore.getState().loadExtensionConfig(),
      ]);
      return result;
    } catch (err) {
      set({ syncing: false, error: toErrorMessage(err) });
      return null;
    }
  },

  disconnect: async () => {
    if (!isTauriRuntime()) {
      return;
    }
    if (autoSyncTimer !== null) {
      clearTimeout(autoSyncTimer);
      autoSyncTimer = null;
    }
    pendingResync = false;
    set({ syncing: true, error: null });
    try {
      const status = await disconnectCloudSync();
      set({ status, lastResult: null, syncing: false });
    } catch (err) {
      set({ syncing: false, error: toErrorMessage(err) });
    }
  },

  setOptions: async (syncDownloads, wifiOnlyDownloads) => {
    if (!isTauriRuntime()) {
      return;
    }
    set({ error: null });
    try {
      const status = await setCloudSyncOptions(syncDownloads, wifiOnlyDownloads);
      set({ status });
      if (status.configured && syncDownloads) {
        get().scheduleSync();
      }
    } catch (err) {
      set({ error: toErrorMessage(err) });
    }
  },

  syncNow: async (silent = false) => {
    if (!isTauriRuntime() || !get().status.configured) {
      return null;
    }
    if (get().syncing) {
      pendingResync = true;
      return null;
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return null;
    }
    set(silent ? { syncing: true } : { syncing: true, error: null });
    try {
      const allowDownloads = canAutoDownloadSyncedTracks(
        get().status.wifiOnlyDownloads,
      );
      const result = await syncCloudNow(allowDownloads);
      set({ status: result.status, lastResult: result, syncing: false });
      const refreshes: Promise<unknown>[] = [
        useSettingsStore.getState().loadSettings(),
        useSettingsStore.getState().loadExtensionConfig(),
      ];
      if (
        result.playlistsUpdated > 0 ||
        result.likesAdded > 0 ||
        (result.likesRemoved ?? 0) > 0 ||
        result.downloadsQueued > 0
      ) {
        refreshes.push(
          useLibraryStore.getState().loadLibrary(),
          useDownloadStore.getState().loadDownloads(),
        );
      }
      await Promise.all(refreshes);
      return result;
    } catch (err) {
      const msg = toErrorMessage(err);
      if (silent) {
        set((state) => ({
          syncing: false,
          status: { ...state.status, lastError: msg },
        }));
      } else {
        set({ syncing: false, error: msg });
      }
      return null;
    } finally {
      if (pendingResync) {
        pendingResync = false;
        if (get().status.configured) {
          void get().syncNow(true);
        }
      }
    }
  },

  scheduleSync: () => {
    if (!isTauriRuntime() || !get().status.configured) {
      return;
    }
    if (autoSyncTimer !== null) {
      clearTimeout(autoSyncTimer);
    }
    autoSyncTimer = setTimeout(() => {
      autoSyncTimer = null;
      void get().syncNow(true);
    }, AUTO_SYNC_DEBOUNCE_MS);
  },

  clearError: () => set({ error: null }),
}));
