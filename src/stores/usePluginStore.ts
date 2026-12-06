import { create } from 'zustand';
import {
  listPlugins,
  setDefaultResolver,
  setPluginEnabled,
} from '../services/tauri';
import type { PluginInfo } from '../types';
import { toErrorMessage } from './utils';

function pickActiveCatalogPlugin(
  plugins: PluginInfo[],
  currentId: string | null,
): string | null {
  const enabledCatalogs = plugins.filter(
    (p) => p.enabled && p.manifest.capabilities.includes('catalog'),
  );
  if (enabledCatalogs.length === 0) {
    return null;
  }
  if (currentId && enabledCatalogs.some((p) => p.manifest.id === currentId)) {
    return currentId;
  }
  const preferred = enabledCatalogs.find((p) => p.manifest.id === 'ytmusic');
  return preferred ? preferred.manifest.id : enabledCatalogs[0].manifest.id;
}

export interface PluginStoreState {
  plugins: PluginInfo[];
  activeCatalogPluginId: string | null;
  loading: boolean;
  error: string | null;
  fetchPlugins: () => Promise<void>;
  setActiveCatalogPlugin: (pluginId: string | null) => void;
  togglePluginEnabled: (pluginId: string, enabled: boolean) => Promise<void>;
  makeDefaultResolver: (pluginId: string) => Promise<void>;
  clearError: () => void;
}

/** Zustand store managing registered plugins, enablement, and default resolver state. */
export const usePluginStore = create<PluginStoreState>((set, get) => ({
  plugins: [],
  activeCatalogPluginId: null,
  loading: false,
  error: null,

  fetchPlugins: async () => {
    set({ loading: true, error: null });
    try {
      const plugins = await listPlugins();
      set((state) => ({
        plugins,
        activeCatalogPluginId: pickActiveCatalogPlugin(plugins, state.activeCatalogPluginId),
        loading: false,
      }));
    } catch (err) {
      set({ loading: false, error: toErrorMessage(err) });
    }
  },

  setActiveCatalogPlugin: (pluginId) => {
    set({ activeCatalogPluginId: pluginId });
  },

  togglePluginEnabled: async (pluginId, enabled) => {
    set({ loading: true, error: null });
    try {
      await setPluginEnabled(pluginId, enabled);
      await get().fetchPlugins();
    } catch (err) {
      set({ loading: false, error: toErrorMessage(err) });
    }
  },

  makeDefaultResolver: async (pluginId) => {
    set({ loading: true, error: null });
    try {
      await setDefaultResolver(pluginId);
      await get().fetchPlugins();
    } catch (err) {
      set({ loading: false, error: toErrorMessage(err) });
    }
  },

  clearError: () => set({ error: null }),
}));
