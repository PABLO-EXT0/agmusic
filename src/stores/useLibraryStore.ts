import { create } from 'zustand';
import {
  addSearchHistory,
  addTrackToUserPlaylist,
  clearSearchHistory as clearSearchHistoryIpc,
  createUserPlaylist,
  deduplicateUserPlaylist as deduplicateUserPlaylistIpc,
  deleteUserPlaylist,
  exportLibraryJson as exportLibraryJsonIpc,
  exportPlaylistCsv as exportPlaylistCsvIpc,
  importLibraryJson as importLibraryJsonIpc,
  importLocalFolder as importLocalFolderIpc,
  importPlaylistCsv as importPlaylistCsvIpc,
  importPlaylistFromUrl as importPlaylistFromUrlIpc,
  importPlaylistToLocal as importPlaylistToLocalIpc,
  isTauriRuntime,
  listHistory,
  listLikedTracks,
  listSavedAlbums,
  listSavedArtists,
  listSearchHistory,
  listUserPlaylistsLocal,
  mergePlaylistIntoLocal as mergePlaylistIntoLocalIpc,
  removeTrackFromUserPlaylist,
  renameUserPlaylist,
  reorderUserPlaylistTracks as reorderUserPlaylistTracksIpc,
  toggleLikeTrack,
  toggleSaveAlbum as toggleSaveAlbumIpc,
  toggleSaveArtist as toggleSaveArtistIpc,
} from '../services/tauri';
import type {
  Album,
  Artist,
  ImportBackupResult,
  ImportCsvResult,
  ImportLocalFolderResult,
  MergePlaylistResult,
  Playlist,
  Track,
  UserPlaylist,
} from '../types';
import { useSyncStore } from './useSyncStore';
import { mediaKey, toErrorMessage } from './utils';

function buildLikedIdMap(tracks: Track[]): Record<string, boolean> {
  const map: Record<string, boolean> = {};
  for (const track of tracks) {
    map[mediaKey(track.pluginId, track.id)] = true;
  }
  return map;
}

export interface LibraryStoreState {
  likedTracks: Track[];
  likedIds: Record<string, boolean>;
  history: Track[];
  savedAlbums: Album[];
  savedArtists: Artist[];
  userPlaylists: UserPlaylist[];
  searchHistory: string[];
  loading: boolean;
  error: string | null;
  loadLibrary: () => Promise<void>;
  isTrackLiked: (track: Track) => boolean;
  toggleLike: (track: Track) => Promise<boolean>;
  refreshHistory: () => Promise<void>;
  isAlbumSaved: (pluginId: string, albumId: string) => boolean;
  toggleSaveAlbum: (album: Album) => Promise<boolean>;
  isArtistSaved: (pluginId: string, artistId: string) => boolean;
  toggleSaveArtist: (artist: Artist) => Promise<boolean>;
  loadSearchHistory: () => Promise<void>;
  recordSearch: (query: string) => Promise<void>;
  clearSearchHistory: () => Promise<void>;
  createPlaylist: (title: string, description?: string) => Promise<UserPlaylist | null>;
  renamePlaylist: (id: string, title: string) => Promise<void>;
  deletePlaylist: (id: string) => Promise<void>;
  addTrackToPlaylist: (playlistId: string, track: Track) => Promise<void>;
  removeTrackFromPlaylist: (playlistId: string, position: number) => Promise<void>;
  importPlaylist: (
    playlist: Playlist,
    tracks?: Track[],
  ) => Promise<UserPlaylist | null>;
  mergePlaylistIntoLocal: (
    targetPlaylistId: string,
    playlist: Playlist,
    tracks?: Track[],
  ) => Promise<MergePlaylistResult | null>;
  deduplicatePlaylist: (playlistId: string) => Promise<number>;
  exportLibraryBackup: () => Promise<string | null>;
  importLibraryBackup: (json: string) => Promise<ImportBackupResult | null>;
  importLocalFolder: () => Promise<ImportLocalFolderResult | null>;
  importPlaylistFromUrl: (url: string) => Promise<UserPlaylist | null>;
  exportPlaylistCsv: (playlistId: string) => Promise<string | null>;
  importPlaylistCsv: (
    title: string,
    csv: string,
  ) => Promise<ImportCsvResult | null>;
  reorderPlaylistTracks: (
    playlistId: string,
    fromIndex: number,
    toIndex: number,
  ) => Promise<boolean>;
  clearError: () => void;
}

/** Zustand store managing liked tracks, history, saved albums/artists, search history, and local playlists. */
export const useLibraryStore = create<LibraryStoreState>((set, get) => ({
  likedTracks: [],
  likedIds: {},
  history: [],
  savedAlbums: [],
  savedArtists: [],
  userPlaylists: [],
  searchHistory: [],
  loading: false,
  error: null,

  loadLibrary: async () => {
    if (!isTauriRuntime()) {
      return;
    }
    set({ loading: true, error: null });
    try {
      const [
        likedTracks,
        history,
        savedAlbums,
        savedArtists,
        userPlaylists,
        searchHistory,
      ] = await Promise.all([
        listLikedTracks(),
        listHistory(),
        listSavedAlbums(),
        listSavedArtists(),
        listUserPlaylistsLocal(),
        listSearchHistory(),
      ]);

      set({
        likedTracks,
        likedIds: buildLikedIdMap(likedTracks),
        history,
        savedAlbums,
        savedArtists,
        userPlaylists,
        searchHistory,
        loading: false,
      });
    } catch (err) {
      set({ loading: false, error: toErrorMessage(err) });
    }
  },

  isTrackLiked: (track) => Boolean(get().likedIds[mediaKey(track.pluginId, track.id)]),

  toggleLike: async (track) => {
    set({ error: null });
    try {
      const liked = await toggleLikeTrack(track);
      const key = mediaKey(track.pluginId, track.id);
      set((state) => {
        const nextIds = { ...state.likedIds };
        let nextTracks: Track[];
        if (liked) {
          nextIds[key] = true;
          nextTracks = [
            track,
            ...state.likedTracks.filter(
              (t) => mediaKey(t.pluginId, t.id) !== key,
            ),
          ];
        } else {
          delete nextIds[key];
          nextTracks = state.likedTracks.filter(
            (t) => mediaKey(t.pluginId, t.id) !== key,
          );
        }
        return { likedIds: nextIds, likedTracks: nextTracks };
      });
      useSyncStore.getState().scheduleSync();
      return liked;
    } catch (err) {
      set({ error: toErrorMessage(err) });
      return get().isTrackLiked(track);
    }
  },

  refreshHistory: async () => {
    if (!isTauriRuntime()) {
      return;
    }
    try {
      const history = await listHistory();
      set({ history });
    } catch (err) {
      set({ error: toErrorMessage(err) });
    }
  },

  isAlbumSaved: (pluginId, albumId) =>
    get().savedAlbums.some(
      (album) => album.pluginId === pluginId && album.id === albumId,
    ),

  toggleSaveAlbum: async (album) => {
    set({ error: null });
    try {
      const saved = await toggleSaveAlbumIpc(album);
      set((state) => {
        const filtered = state.savedAlbums.filter(
          (a) => !(a.pluginId === album.pluginId && a.id === album.id),
        );
        return {
          savedAlbums: saved ? [album, ...filtered] : filtered,
        };
      });
      return saved;
    } catch (err) {
      set({ error: toErrorMessage(err) });
      return get().isAlbumSaved(album.pluginId, album.id);
    }
  },

  isArtistSaved: (pluginId, artistId) =>
    get().savedArtists.some(
      (artist) => artist.pluginId === pluginId && artist.id === artistId,
    ),

  toggleSaveArtist: async (artist) => {
    set({ error: null });
    try {
      const saved = await toggleSaveArtistIpc(artist);
      set((state) => {
        const filtered = state.savedArtists.filter(
          (a) => !(a.pluginId === artist.pluginId && a.id === artist.id),
        );
        return {
          savedArtists: saved ? [artist, ...filtered] : filtered,
        };
      });
      return saved;
    } catch (err) {
      set({ error: toErrorMessage(err) });
      return get().isArtistSaved(artist.pluginId, artist.id);
    }
  },

  loadSearchHistory: async () => {
    if (!isTauriRuntime()) {
      return;
    }
    try {
      const searchHistory = await listSearchHistory();
      set({ searchHistory });
    } catch (err) {
      set({ error: toErrorMessage(err) });
    }
  },

  recordSearch: async (query) => {
    const trimmed = query.trim();
    if (!trimmed) {
      return;
    }
    set((state) => ({
      searchHistory: [
        trimmed,
        ...state.searchHistory.filter((q) => q !== trimmed),
      ].slice(0, 20),
    }));
    if (!isTauriRuntime()) {
      return;
    }
    try {
      await addSearchHistory(trimmed);
    } catch (err) {
      set({ error: toErrorMessage(err) });
    }
  },

  clearSearchHistory: async () => {
    set({ error: null });
    try {
      if (isTauriRuntime()) {
        await clearSearchHistoryIpc();
      }
      set({ searchHistory: [] });
    } catch (err) {
      set({ error: toErrorMessage(err) });
    }
  },

  createPlaylist: async (title, description) => {
    set({ error: null });
    try {
      const created = await createUserPlaylist(title, description);
      set((state) => ({
        userPlaylists: [created, ...state.userPlaylists],
      }));
      useSyncStore.getState().scheduleSync();
      return created;
    } catch (err) {
      set({ error: toErrorMessage(err) });
      return null;
    }
  },

  renamePlaylist: async (id, title) => {
    set({ error: null });
    try {
      await renameUserPlaylist(id, title);
      set((state) => ({
        userPlaylists: state.userPlaylists.map((pl) =>
          pl.id === id ? { ...pl, title, updatedAt: Date.now() } : pl,
        ),
      }));
      useSyncStore.getState().scheduleSync();
    } catch (err) {
      set({ error: toErrorMessage(err) });
    }
  },

  deletePlaylist: async (id) => {
    set({ error: null });
    try {
      await deleteUserPlaylist(id);
      set((state) => ({
        userPlaylists: state.userPlaylists.filter((pl) => pl.id !== id),
      }));
      useSyncStore.getState().scheduleSync();
    } catch (err) {
      set({ error: toErrorMessage(err) });
    }
  },

  addTrackToPlaylist: async (playlistId, track) => {
    set({ error: null });
    try {
      await addTrackToUserPlaylist(playlistId, track);
      set((state) => ({
        userPlaylists: state.userPlaylists.map((pl) =>
          pl.id === playlistId
            ? {
                ...pl,
                trackCount: pl.trackCount + 1,
                artworkUrl: pl.artworkUrl ?? track.artworkUrl,
                updatedAt: Date.now(),
              }
            : pl,
        ),
      }));
      useSyncStore.getState().scheduleSync();
    } catch (err) {
      set({ error: toErrorMessage(err) });
    }
  },

  removeTrackFromPlaylist: async (playlistId, position) => {
    set({ error: null });
    try {
      await removeTrackFromUserPlaylist(playlistId, position);
      set((state) => ({
        userPlaylists: state.userPlaylists.map((pl) =>
          pl.id === playlistId
            ? {
                ...pl,
                trackCount: Math.max(0, pl.trackCount - 1),
                updatedAt: Date.now(),
              }
            : pl,
        ),
      }));
      useSyncStore.getState().scheduleSync();
    } catch (err) {
      set({ error: toErrorMessage(err) });
    }
  },

  importPlaylist: async (playlist, tracks) => {
    set({ error: null });
    try {
      const created = await importPlaylistToLocalIpc(playlist, tracks);
      set((state) => ({
        userPlaylists: [created, ...state.userPlaylists],
      }));
      useSyncStore.getState().scheduleSync();
      return created;
    } catch (err) {
      set({ error: toErrorMessage(err) });
      return null;
    }
  },

  mergePlaylistIntoLocal: async (targetPlaylistId, playlist, tracks) => {
    set({ error: null });
    try {
      const result = await mergePlaylistIntoLocalIpc(
        targetPlaylistId,
        playlist,
        tracks,
      );
      set((state) => ({
        userPlaylists: state.userPlaylists.map((pl) =>
          pl.id === targetPlaylistId ? result.playlist : pl,
        ),
      }));
      useSyncStore.getState().scheduleSync();
      return result;
    } catch (err) {
      set({ error: toErrorMessage(err) });
      return null;
    }
  },

  deduplicatePlaylist: async (playlistId) => {
    set({ error: null });
    try {
      const removed = await deduplicateUserPlaylistIpc(playlistId);
      if (removed > 0) {
        set((state) => ({
          userPlaylists: state.userPlaylists.map((pl) =>
            pl.id === playlistId
              ? {
                  ...pl,
                  trackCount: Math.max(0, pl.trackCount - removed),
                  updatedAt: Date.now(),
                }
              : pl,
          ),
        }));
        useSyncStore.getState().scheduleSync();
      }
      return removed;
    } catch (err) {
      set({ error: toErrorMessage(err) });
      return 0;
    }
  },

  exportLibraryBackup: async () => {
    set({ error: null });
    try {
      return await exportLibraryJsonIpc();
    } catch (err) {
      set({ error: toErrorMessage(err) });
      return null;
    }
  },

  importLibraryBackup: async (json) => {
    set({ error: null });
    try {
      const summary = await importLibraryJsonIpc(json);
      await get().loadLibrary();
      useSyncStore.getState().scheduleSync();
      return summary;
    } catch (err) {
      set({ error: toErrorMessage(err) });
      return null;
    }
  },

  importLocalFolder: async () => {
    set({ error: null });
    try {
      const result = await importLocalFolderIpc();
      set((state) => {
        const filtered = state.userPlaylists.filter(
          (pl) => pl.id !== result.playlist.id,
        );
        return { userPlaylists: [result.playlist, ...filtered] };
      });
      return result;
    } catch (err) {
      const message = toErrorMessage(err);
      if (!message.toLowerCase().includes('cancelled')) {
        set({ error: message });
      }
      return null;
    }
  },

  importPlaylistFromUrl: async (url) => {
    const trimmed = url.trim();
    if (!trimmed) {
      return null;
    }
    set({ error: null });
    try {
      const created = await importPlaylistFromUrlIpc(trimmed);
      set((state) => ({
        userPlaylists: [
          created,
          ...state.userPlaylists.filter((pl) => pl.id !== created.id),
        ],
      }));
      useSyncStore.getState().scheduleSync();
      return created;
    } catch (err) {
      set({ error: toErrorMessage(err) });
      return null;
    }
  },

  exportPlaylistCsv: async (playlistId) => {
    set({ error: null });
    try {
      return await exportPlaylistCsvIpc(playlistId);
    } catch (err) {
      set({ error: toErrorMessage(err) });
      return null;
    }
  },

  importPlaylistCsv: async (title, csv) => {
    const trimmedTitle = title.trim();
    const trimmedCsv = csv.trim();
    if (!trimmedTitle || !trimmedCsv) {
      return null;
    }
    set({ error: null });
    try {
      const result = await importPlaylistCsvIpc(trimmedTitle, trimmedCsv);
      set((state) => ({
        userPlaylists: [
          result.playlist,
          ...state.userPlaylists.filter((pl) => pl.id !== result.playlist.id),
        ],
      }));
      useSyncStore.getState().scheduleSync();
      return result;
    } catch (err) {
      set({ error: toErrorMessage(err) });
      return null;
    }
  },

  reorderPlaylistTracks: async (playlistId, fromIndex, toIndex) => {
    if (fromIndex === toIndex) {
      return true;
    }
    set({ error: null });
    try {
      await reorderUserPlaylistTracksIpc(playlistId, fromIndex, toIndex);
      set((state) => ({
        userPlaylists: state.userPlaylists.map((pl) =>
          pl.id === playlistId ? { ...pl, updatedAt: Date.now() } : pl,
        ),
      }));
      useSyncStore.getState().scheduleSync();
      return true;
    } catch (err) {
      set({ error: toErrorMessage(err) });
      return false;
    }
  },

  clearError: () => set({ error: null }),
}));
