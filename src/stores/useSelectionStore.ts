import { create } from 'zustand';
import type { Track } from '../types';
import { mediaKey } from './utils';

interface SelectionStoreState {
  selectionMode: boolean;
  selectedByKey: Record<string, Track>;
  enterSelectionMode: () => void;
  exitSelectionMode: () => void;
  toggleSelectionMode: () => void;
  toggleTrack: (track: Track) => void;
  selectAll: (tracks: Track[]) => void;
  clearSelection: () => void;
}

/** Shared multi-track selection store used for bulk "Add to playlist" actions across views. */
export const useSelectionStore = create<SelectionStoreState>((set) => ({
  selectionMode: false,
  selectedByKey: {},

  enterSelectionMode: () => set({ selectionMode: true }),

  exitSelectionMode: () => set({ selectionMode: false, selectedByKey: {} }),

  toggleSelectionMode: () =>
    set((state) =>
      state.selectionMode
        ? { selectionMode: false, selectedByKey: {} }
        : { selectionMode: true },
    ),

  toggleTrack: (track) =>
    set((state) => {
      const key = mediaKey(track.pluginId, track.id);
      const next = { ...state.selectedByKey };
      if (next[key]) {
        delete next[key];
      } else {
        next[key] = track;
      }
      return { selectedByKey: next };
    }),

  selectAll: (tracks) =>
    set((state) => {
      const next = { ...state.selectedByKey };
      for (const track of tracks) {
        next[mediaKey(track.pluginId, track.id)] = track;
      }
      return { selectionMode: true, selectedByKey: next };
    }),

  clearSelection: () => set({ selectedByKey: {} }),
}));
