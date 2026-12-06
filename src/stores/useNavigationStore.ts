import { create } from 'zustand';
import type { Album, Artist, Track } from '../types';

/** Top-level application navigation tab. */
export type AppTab = 'home' | 'search' | 'library' | 'settings';

/** Active drill-down detail route rendered inside `<main>`, or `null` for root tab views. */
export type DetailRoute =
  | { kind: 'album'; pluginId: string; albumId: string; initialAlbum?: Album }
  | { kind: 'artist'; pluginId: string; artistId: string; initialArtist?: Artist }
  | null;

export interface NavigationStoreState {
  activeTab: AppTab;
  detailRoute: DetailRoute;
  contextTrack: Track | null;
  setActiveTab: (tab: AppTab) => void;
  openAlbum: (pluginId: string, albumId: string, initialAlbum?: Album) => void;
  openArtist: (pluginId: string, artistId: string, initialArtist?: Artist) => void;
  closeDetail: () => void;
  openContextMenu: (track: Track) => void;
  closeContextMenu: () => void;
}

/** Zustand store managing root tabs, album/artist drill-down routes, and track context menus. */
export const useNavigationStore = create<NavigationStoreState>((set) => ({
  activeTab: 'home',
  detailRoute: null,
  contextTrack: null,

  setActiveTab: (tab) => set({ activeTab: tab, detailRoute: null }),

  openAlbum: (pluginId, albumId, initialAlbum) =>
    set({
      detailRoute: { kind: 'album', pluginId, albumId, initialAlbum },
    }),

  openArtist: (pluginId, artistId, initialArtist) =>
    set({
      detailRoute: { kind: 'artist', pluginId, artistId, initialArtist },
    }),

  closeDetail: () => set({ detailRoute: null }),

  openContextMenu: (track) => set({ contextTrack: track }),

  closeContextMenu: () => set({ contextTrack: null }),
}));
