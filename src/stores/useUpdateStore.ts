import { create } from 'zustand';
import {
  checkForUpdate as checkForUpdateIpc,
  installUpdate as installUpdateIpc,
  isTauriRuntime,
} from '../services/tauri';
import type { UpdateCheckResult } from '../types';
import { toErrorMessage } from './utils';

export interface UpdateStoreState {
  checking: boolean;
  installing: boolean;
  updateInfo: UpdateCheckResult | null;
  statusMessage: string | null;
  dismissed: boolean;
  error: string | null;
  checkForUpdates: (silent?: boolean) => Promise<UpdateCheckResult | null>;
  installUpdate: () => Promise<string | null>;
  dismissBanner: () => void;
  clearError: () => void;
}

/** Zustand store managing cross-platform update checks and in-app installation. */
export const useUpdateStore = create<UpdateStoreState>((set, get) => ({
  checking: false,
  installing: false,
  updateInfo: null,
  statusMessage: null,
  dismissed: false,
  error: null,

  checkForUpdates: async (silent = false) => {
    if (!isTauriRuntime() || get().checking) {
      return null;
    }
    set({
      checking: true,
      error: silent ? get().error : null,
      statusMessage: silent ? get().statusMessage : 'Checking for updates...',
    });

    try {
      const result = await checkForUpdateIpc();
      const statusMessage = result.available
        ? `Update v${result.latestVersion ?? 'latest'} is available for ${result.platform}`
        : `You're up to date (v${result.currentVersion})`;
      set({
        checking: false,
        updateInfo: result,
        statusMessage,
        dismissed: result.available ? false : get().dismissed,
      });
      return result;
    } catch (err) {
      const message = toErrorMessage(err);
      set({
        checking: false,
        statusMessage: silent ? get().statusMessage : null,
        error: silent ? get().error : message,
      });
      return null;
    }
  },

  installUpdate: async () => {
    if (!isTauriRuntime() || get().installing) {
      return null;
    }
    set({
      installing: true,
      error: null,
      statusMessage: 'Downloading and verifying update...',
    });

    try {
      const outcome = await installUpdateIpc();
      const statusMessage =
        outcome === 'PERMISSION_REQUIRED'
          ? 'Allow "Install unknown apps" for AGMusic in Android settings, then tap Install Update again.'
          : outcome === 'INSTALLER_LAUNCHED'
            ? 'Installer opened — confirm the Android system update prompt.'
            : outcome === 'UP_TO_DATE'
              ? 'AGMusic is already on the latest version.'
              : 'Update installed — restarting AGMusic...';
      set({
        installing: false,
        statusMessage,
      });
      return outcome;
    } catch (err) {
      const message = toErrorMessage(err);
      set({
        installing: false,
        statusMessage: null,
        error: message,
      });
      return null;
    }
  },

  dismissBanner: () => set({ dismissed: true }),

  clearError: () => set({ error: null }),
}));
