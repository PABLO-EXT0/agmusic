import { create } from 'zustand';
import {
  cancelDownload as cancelDownloadIpc,
  clearAllDownloads,
  deleteDownload as deleteDownloadIpc,
  downloadPlaylist as downloadPlaylistIpc,
  downloadTrack as downloadTrackIpc,
  getStorageStats,
  isTauriRuntime,
  listDownloads,
  listOfflinePlaylists,
  pauseAllDownloads as pauseAllDownloadsIpc,
  resumeAllDownloads as resumeAllDownloadsIpc,
} from '../services/tauri';
import type {
  DownloadItem,
  OfflinePlaylist,
  Playlist,
  StorageStats,
  StreamQuality,
  Track,
} from '../types';
import { useSettingsStore } from './useSettingsStore';
import { useSyncStore } from './useSyncStore';
import { mediaKey, toErrorMessage } from './utils';

const EMPTY_STORAGE_STATS: StorageStats = {
  totalBytes: 0,
  downloadedTracks: 0,
  cachedTracks: 0,
};

const DOWNLOAD_POLL_INTERVAL_MS = 1500;

function indexDownloads(downloads: DownloadItem[]): {
  downloadsByKey: Record<string, DownloadItem>;
  completedCount: number;
  pausedCount: number;
  activeCount: number;
} {
  const downloadsByKey: Record<string, DownloadItem> = {};
  let completedCount = 0;
  let pausedCount = 0;
  let activeCount = 0;
  for (const item of downloads) {
    downloadsByKey[mediaKey(item.track.pluginId, item.track.id)] = item;
    if (item.status === 'completed') {
      completedCount += 1;
    } else if (item.status === 'paused') {
      pausedCount += 1;
    } else if (item.status === 'queued' || item.status === 'downloading') {
      activeCount += 1;
    }
  }
  return { downloadsByKey, completedCount, pausedCount, activeCount };
}

function hasActiveDownloads(downloads: DownloadItem[]): boolean {
  return downloads.some(
    (item) => item.status === 'queued' || item.status === 'downloading',
  );
}

let pollTimer: ReturnType<typeof setInterval> | null = null;
let pollInFlight = false;
const pendingDeleteTimers = new Map<string, ReturnType<typeof setTimeout>>();

function stopDownloadPolling(): void {
  if (pollTimer !== null) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

export interface DownloadStoreState {
  downloads: DownloadItem[];
  downloadsByKey: Record<string, DownloadItem>;
  completedCount: number;
  pausedCount: number;
  activeCount: number;
  pendingDeleteKeys: Record<string, true>;
  offlinePlaylists: OfflinePlaylist[];
  storageStats: StorageStats;
  loading: boolean;
  error: string | null;
  loadDownloads: () => Promise<void>;
  getTrackDownload: (pluginId: string, trackId: string) => DownloadItem | undefined;
  downloadTrack: (
    track: Track,
    quality?: StreamQuality,
  ) => Promise<DownloadItem | null>;
  downloadPlaylist: (
    playlist: Playlist,
    tracks?: Track[],
    quality?: StreamQuality,
  ) => Promise<DownloadItem[]>;
  cancelDownload: (pluginId: string, trackId: string) => Promise<void>;
  deleteDownload: (pluginId: string, trackId: string) => Promise<void>;
  deleteDownloadWithUndo: (
    pluginId: string,
    trackId: string,
    delayMs?: number,
  ) => () => void;
  pauseAll: () => Promise<void>;
  resumeAll: (quality?: StreamQuality) => Promise<void>;
  clearAll: () => Promise<void>;
  clearError: () => void;
}

/** Zustand store tracking offline downloads, offline playlists, and storage statistics. */
export const useDownloadStore = create<DownloadStoreState>((set, get) => {
  function syncPolling(downloads: DownloadItem[]): void {
    if (hasActiveDownloads(downloads) && isTauriRuntime()) {
      if (pollTimer === null) {
        pollTimer = setInterval(() => {
          if (
            pollInFlight ||
            (typeof document !== 'undefined' && document.hidden)
          ) {
            return;
          }
          pollInFlight = true;
          void get()
            .loadDownloads()
            .finally(() => {
              pollInFlight = false;
            });
        }, DOWNLOAD_POLL_INTERVAL_MS);
      }
    } else {
      stopDownloadPolling();
    }
  }

  return {
    downloads: [],
    downloadsByKey: {},
    completedCount: 0,
    pausedCount: 0,
    activeCount: 0,
    pendingDeleteKeys: {},
    offlinePlaylists: [],
    storageStats: EMPTY_STORAGE_STATS,
    loading: false,
    error: null,

    loadDownloads: async () => {
      if (!isTauriRuntime()) {
        return;
      }
      try {
        const [downloads, offlinePlaylists, storageStats] = await Promise.all([
          listDownloads(),
          listOfflinePlaylists(),
          getStorageStats(),
        ]);
        const { downloadsByKey, completedCount, pausedCount, activeCount } =
          indexDownloads(downloads);
        set({
          downloads,
          downloadsByKey,
          completedCount,
          pausedCount,
          activeCount,
          offlinePlaylists,
          storageStats,
          loading: false,
        });
        syncPolling(downloads);
      } catch (err) {
        stopDownloadPolling();
        set({ loading: false, error: toErrorMessage(err) });
      }
    },

    getTrackDownload: (pluginId, trackId) => {
      const key = mediaKey(pluginId, trackId);
      return (
        get().downloadsByKey[key] ??
        get().downloads.find(
          (d) => d.track.pluginId === pluginId && d.track.id === trackId,
        )
      );
    },

    downloadTrack: async (track, quality) => {
      const effectiveQuality =
        quality ?? useSettingsStore.getState().downloadQuality;
      set({ error: null });
      try {
        const item = await downloadTrackIpc(track, effectiveQuality);
        set((state) => {
          const key = mediaKey(item.track.pluginId, item.track.id);
          const others = state.downloads.filter(
            (d) => mediaKey(d.track.pluginId, d.track.id) !== key,
          );
          const nextDownloads = [item, ...others];
          const {
            downloadsByKey,
            completedCount,
            pausedCount,
            activeCount,
          } = indexDownloads(nextDownloads);
          syncPolling(nextDownloads);
          return {
            downloads: nextDownloads,
            downloadsByKey,
            completedCount,
            pausedCount,
            activeCount,
          };
        });
        if (!hasActiveDownloads([item])) {
          await get().loadDownloads();
        }
        useSyncStore.getState().scheduleSync();
        return item;
      } catch (err) {
        set({ error: toErrorMessage(err) });
        return null;
      }
    },

    downloadPlaylist: async (playlist, tracks, quality) => {
      const effectiveQuality =
        quality ?? useSettingsStore.getState().downloadQuality;
      set({ loading: true, error: null });
      try {
        const items = await downloadPlaylistIpc(
          playlist,
          tracks,
          effectiveQuality,
        );
        await get().loadDownloads();
        useSyncStore.getState().scheduleSync();
        return items;
      } catch (err) {
        set({ loading: false, error: toErrorMessage(err) });
        return [];
      }
    },

    cancelDownload: async (pluginId, trackId) => {
      set({ error: null });
      try {
        await cancelDownloadIpc(pluginId, trackId);
        await get().loadDownloads();
      } catch (err) {
        set({ error: toErrorMessage(err) });
      }
    },

    deleteDownload: async (pluginId, trackId) => {
      set({ error: null });
      try {
        await deleteDownloadIpc(pluginId, trackId);
        await get().loadDownloads();
        useSyncStore.getState().scheduleSync();
      } catch (err) {
        set({ error: toErrorMessage(err) });
      }
    },

    deleteDownloadWithUndo: (pluginId, trackId, delayMs = 4000) => {
      const key = mediaKey(pluginId, trackId);
      const existingTimer = pendingDeleteTimers.get(key);
      if (existingTimer !== undefined) {
        clearTimeout(existingTimer);
      }

      set((state) => ({
        pendingDeleteKeys: { ...state.pendingDeleteKeys, [key]: true },
      }));

      const timer = setTimeout(() => {
        pendingDeleteTimers.delete(key);
        set((state) => {
          const nextPending = { ...state.pendingDeleteKeys };
          delete nextPending[key];
          return { pendingDeleteKeys: nextPending };
        });
        void get().deleteDownload(pluginId, trackId);
      }, delayMs);

      pendingDeleteTimers.set(key, timer);

      return () => {
        const activeTimer = pendingDeleteTimers.get(key);
        if (activeTimer !== undefined) {
          clearTimeout(activeTimer);
          pendingDeleteTimers.delete(key);
        }
        set((state) => {
          const nextPending = { ...state.pendingDeleteKeys };
          delete nextPending[key];
          return { pendingDeleteKeys: nextPending };
        });
      };
    },

    pauseAll: async () => {
      set({ error: null });
      try {
        const downloads = await pauseAllDownloadsIpc();
        const { downloadsByKey, completedCount, pausedCount, activeCount } =
          indexDownloads(downloads);
        stopDownloadPolling();
        set({
          downloads,
          downloadsByKey,
          completedCount,
          pausedCount,
          activeCount,
        });
      } catch (err) {
        set({ error: toErrorMessage(err) });
      }
    },

    resumeAll: async (quality) => {
      const effectiveQuality =
        quality ?? useSettingsStore.getState().downloadQuality;
      set({ error: null });
      try {
        const downloads = await resumeAllDownloadsIpc(effectiveQuality);
        const { downloadsByKey, completedCount, pausedCount, activeCount } =
          indexDownloads(downloads);
        set({
          downloads,
          downloadsByKey,
          completedCount,
          pausedCount,
          activeCount,
        });
        syncPolling(downloads);
      } catch (err) {
        set({ error: toErrorMessage(err) });
      }
    },

    clearAll: async () => {
      for (const timer of pendingDeleteTimers.values()) {
        clearTimeout(timer);
      }
      pendingDeleteTimers.clear();
      set({ loading: true, error: null });
      try {
        await clearAllDownloads();
        stopDownloadPolling();
        set({
          downloads: [],
          downloadsByKey: {},
          completedCount: 0,
          pausedCount: 0,
          activeCount: 0,
          pendingDeleteKeys: {},
          offlinePlaylists: [],
          storageStats: EMPTY_STORAGE_STATS,
          loading: false,
        });
      } catch (err) {
        set({ loading: false, error: toErrorMessage(err) });
      }
    },

    clearError: () => set({ error: null }),
  };
});
