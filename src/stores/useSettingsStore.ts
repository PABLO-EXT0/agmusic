import { create } from 'zustand';
import {
  addExtensionServer as addExtensionServerIpc,
  getExtensionConfig as getExtensionConfigIpc,
  getSetting,
  hasYtmusicCookie as hasYtmusicCookieIpc,
  isTauriRuntime,
  openBatteryOptimizationSettings,
  openEqualizer as openEqualizerIpc,
  removeExtensionServer as removeExtensionServerIpc,
  setExtensionPreferFirst as setExtensionPreferFirstIpc,
  setNormalization as setNormalizationIpc,
  setPlaybackSpeed as setPlaybackSpeedIpc,
  setSetting,
  setYtmusicCookie,
  signInYtmusic as signInYtmusicIpc,
  testExtensionServer as testExtensionServerIpc,
  updateYtDlp as updateYtDlpIpc,
} from '../services/tauri';
import type {
  ExtensionConfig,
  ExtensionTestResult,
  StreamQuality,
} from '../types';
import { useSyncStore } from './useSyncStore';
import { toErrorMessage } from './utils';

const SETTING_WIFI_QUALITY = 'wifi_quality';
const SETTING_CELLULAR_QUALITY = 'cellular_quality';
const SETTING_DOWNLOAD_QUALITY = 'download_quality';
const SETTING_AUTOPLAY = 'autoplay';
const SETTING_NORMALIZATION = 'normalization';
const SETTING_PLAYBACK_SPEED = 'playback_speed';
const SETTING_OFFLINE_MODE = 'offline_mode';

const DEFAULT_EXTENSION_CONFIG: ExtensionConfig = {
  preferFirst: false,
  servers: [],
};

interface NavigatorWithConnection extends Navigator {
  connection?: {
    type?: string;
    effectiveType?: string;
  };
}

function parseQuality(
  value: string | null,
  fallback: StreamQuality,
): StreamQuality {
  if (value === 'low' || value === 'medium' || value === 'high') {
    return value;
  }
  return fallback;
}

function parseBool(value: string | null, fallback: boolean): boolean {
  if (value === 'true') {
    return true;
  }
  if (value === 'false') {
    return false;
  }
  return fallback;
}

function parseSpeed(value: string | null, fallback: number): number {
  if (value === null) {
    return fallback;
  }
  const parsed = Number(value);
  if (Number.isFinite(parsed) && parsed >= 0.5 && parsed <= 2.0) {
    return parsed;
  }
  return fallback;
}

export interface SettingsStoreState {
  wifiQuality: StreamQuality;
  cellularQuality: StreamQuality;
  downloadQuality: StreamQuality;
  autoplay: boolean;
  normalization: boolean;
  playbackSpeed: number;
  offlineMode: boolean;
  hasYtmusicCookie: boolean;
  ytdlpStatus: string | null;
  extensionConfig: ExtensionConfig;
  busy: boolean;
  error: string | null;
  loadSettings: () => Promise<void>;
  loadExtensionConfig: () => Promise<void>;
  addExtensionServer: (
    name: string,
    baseUrl: string,
  ) => Promise<ExtensionConfig | null>;
  removeExtensionServer: (id: string) => Promise<void>;
  setExtensionPreferFirst: (preferFirst: boolean) => Promise<void>;
  testExtensionServer: (baseUrl: string) => Promise<ExtensionTestResult | null>;
  setWifiQuality: (quality: StreamQuality) => Promise<void>;
  setCellularQuality: (quality: StreamQuality) => Promise<void>;
  setDownloadQuality: (quality: StreamQuality) => Promise<void>;
  setAutoplay: (enabled: boolean) => Promise<void>;
  setNormalization: (enabled: boolean) => Promise<void>;
  setPlaybackSpeed: (speed: number) => Promise<void>;
  setOfflineMode: (enabled: boolean) => Promise<void>;
  getEffectiveStreamQuality: () => StreamQuality;
  signInYtmusic: () => Promise<boolean>;
  saveYtmusicCookie: (cookie: string) => Promise<void>;
  clearYtmusicCookie: () => Promise<void>;
  openEqualizer: () => Promise<void>;
  openBatteryOptimization: () => Promise<void>;
  updateYtDlp: () => Promise<void>;
  clearError: () => void;
}

/** Zustand store persisting audio quality, playback preferences, extension servers, and platform integrations. */
export const useSettingsStore = create<SettingsStoreState>((set, get) => {
  async function runBusyAction(action: () => Promise<void>): Promise<void> {
    set({ busy: true, error: null });
    try {
      await action();
      set({ busy: false });
    } catch (err) {
      set({ busy: false, error: toErrorMessage(err) });
    }
  }

  async function persistSetting(key: string, value: string): Promise<void> {
    if (!isTauriRuntime()) {
      return;
    }
    try {
      await setSetting(key, value);
      useSyncStore.getState().scheduleSync();
    } catch (err) {
      set({ error: toErrorMessage(err) });
    }
  }

  return {
    wifiQuality: 'high',
    cellularQuality: 'medium',
    downloadQuality: 'high',
    autoplay: true,
    normalization: false,
    playbackSpeed: 1.0,
    offlineMode: false,
    hasYtmusicCookie: false,
    ytdlpStatus: null,
    extensionConfig: DEFAULT_EXTENSION_CONFIG,
    busy: false,
    error: null,

    loadSettings: async () => {
      if (!isTauriRuntime()) {
        return;
      }
      set({ error: null });
      try {
        const [
          wifiRaw,
          cellularRaw,
          downloadRaw,
          autoplayRaw,
          normalizationRaw,
          speedRaw,
          offlineRaw,
          cookiePresent,
        ] = await Promise.all([
          getSetting(SETTING_WIFI_QUALITY),
          getSetting(SETTING_CELLULAR_QUALITY),
          getSetting(SETTING_DOWNLOAD_QUALITY),
          getSetting(SETTING_AUTOPLAY),
          getSetting(SETTING_NORMALIZATION),
          getSetting(SETTING_PLAYBACK_SPEED),
          getSetting(SETTING_OFFLINE_MODE),
          hasYtmusicCookieIpc(),
        ]);

        const normalization = parseBool(normalizationRaw, false);
        const playbackSpeed = parseSpeed(speedRaw, 1.0);
        const offlineMode = parseBool(offlineRaw, false);

        set({
          wifiQuality: parseQuality(wifiRaw, 'high'),
          cellularQuality: parseQuality(cellularRaw, 'medium'),
          downloadQuality: parseQuality(downloadRaw, 'high'),
          autoplay: parseBool(autoplayRaw, true),
          normalization,
          playbackSpeed,
          offlineMode,
          hasYtmusicCookie: Boolean(cookiePresent),
        });
      } catch (err) {
        set({ error: toErrorMessage(err) });
      }
    },

    loadExtensionConfig: async () => {
      if (!isTauriRuntime()) {
        return;
      }
      try {
        const config = await getExtensionConfigIpc();
        if (config) {
          set({ extensionConfig: config });
        }
      } catch (err) {
        set({ error: toErrorMessage(err) });
      }
    },

    addExtensionServer: async (name, baseUrl) => {
      set({ busy: true, error: null });
      try {
        const extensionConfig = await addExtensionServerIpc(name, baseUrl);
        set({ extensionConfig, busy: false });
        useSyncStore.getState().scheduleSync();
        return extensionConfig;
      } catch (err) {
        set({ busy: false, error: toErrorMessage(err) });
        return null;
      }
    },

    removeExtensionServer: async (id) => {
      await runBusyAction(async () => {
        const extensionConfig = await removeExtensionServerIpc(id);
        set({ extensionConfig });
        useSyncStore.getState().scheduleSync();
      });
    },

    setExtensionPreferFirst: async (preferFirst) => {
      set({ error: null });
      try {
        const extensionConfig = await setExtensionPreferFirstIpc(preferFirst);
        set({ extensionConfig });
        useSyncStore.getState().scheduleSync();
      } catch (err) {
        set({ error: toErrorMessage(err) });
      }
    },

    testExtensionServer: async (baseUrl) => {
      set({ error: null });
      try {
        return await testExtensionServerIpc(baseUrl);
      } catch (err) {
        const message = toErrorMessage(err);
        set({ error: message });
        return {
          ok: false,
          latencyMs: 0,
          message,
        };
      }
    },

    setWifiQuality: async (quality) => {
      set({ wifiQuality: quality, error: null });
      await persistSetting(SETTING_WIFI_QUALITY, quality);
    },

    setCellularQuality: async (quality) => {
      set({ cellularQuality: quality, error: null });
      await persistSetting(SETTING_CELLULAR_QUALITY, quality);
    },

    setDownloadQuality: async (quality) => {
      set({ downloadQuality: quality, error: null });
      await persistSetting(SETTING_DOWNLOAD_QUALITY, quality);
    },

    setAutoplay: async (enabled) => {
      set({ autoplay: enabled, error: null });
      await persistSetting(SETTING_AUTOPLAY, String(enabled));
    },

    setNormalization: async (enabled) => {
      set({ normalization: enabled, error: null });
      if (!isTauriRuntime()) {
        return;
      }
      try {
        await setNormalizationIpc(enabled);
        await setSetting(SETTING_NORMALIZATION, String(enabled));
        useSyncStore.getState().scheduleSync();
      } catch (err) {
        set({ error: toErrorMessage(err) });
      }
    },

    setPlaybackSpeed: async (speed) => {
      const clamped = Math.round(Math.max(0.5, Math.min(2.0, speed)) * 100) / 100;
      set({ playbackSpeed: clamped, error: null });
      if (!isTauriRuntime()) {
        return;
      }
      try {
        await setPlaybackSpeedIpc(clamped);
        await setSetting(SETTING_PLAYBACK_SPEED, String(clamped));
        useSyncStore.getState().scheduleSync();
      } catch (err) {
        set({ error: toErrorMessage(err) });
      }
    },

    setOfflineMode: async (enabled) => {
      set({ offlineMode: enabled, error: null });
      await persistSetting(SETTING_OFFLINE_MODE, String(enabled));
    },

    getEffectiveStreamQuality: () => {
      const nav =
        typeof navigator !== 'undefined'
          ? (navigator as NavigatorWithConnection)
          : undefined;
      if (nav?.connection?.type === 'cellular') {
        return get().cellularQuality;
      }
      return get().wifiQuality;
    },

    signInYtmusic: async () => {
      set({ busy: true, error: null });
      try {
        const signedIn = await signInYtmusicIpc();
        set({ hasYtmusicCookie: signedIn, busy: false });
        return signedIn;
      } catch (err) {
        const msg = toErrorMessage(err);
        if (msg.toLowerCase().includes('cancelled')) {
          set({ busy: false });
        } else {
          set({ busy: false, error: msg });
        }
        return false;
      }
    },

    saveYtmusicCookie: (cookie) =>
      runBusyAction(async () => {
        const trimmed = cookie.trim();
        await setYtmusicCookie(trimmed || null);
        const cookiePresent = await hasYtmusicCookieIpc();
        set({ hasYtmusicCookie: cookiePresent });
      }),

    clearYtmusicCookie: () =>
      runBusyAction(async () => {
        await setYtmusicCookie(null);
        set({ hasYtmusicCookie: false });
      }),

    openEqualizer: () =>
      runBusyAction(async () => {
        await openEqualizerIpc();
      }),

    openBatteryOptimization: () =>
      runBusyAction(async () => {
        await openBatteryOptimizationSettings();
      }),

    updateYtDlp: () =>
      runBusyAction(async () => {
        const status = await updateYtDlpIpc();
        set({ ytdlpStatus: status });
      }),

    clearError: () => set({ error: null }),
  };
});
