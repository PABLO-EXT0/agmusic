import { create } from 'zustand';
import {
  addExtensionServer as addExtensionServerIpc,
  clearSongCache as clearSongCacheIpc,
  getCacheStats as getCacheStatsIpc,
  getExtensionConfig as getExtensionConfigIpc,
  getSetting,
  hasYtmusicCookie as hasYtmusicCookieIpc,
  isTauriRuntime,
  listAudioOutputDevices as listAudioOutputDevicesIpc,
  openBatteryOptimizationSettings,
  openEqualizer as openEqualizerIpc,
  removeExtensionServer as removeExtensionServerIpc,
  setAudioOutputDevice as setAudioOutputDeviceIpc,
  setAutoSkipOnError as setAutoSkipOnErrorIpc,
  setCacheLimits as setCacheLimitsIpc,
  setCrossfade as setCrossfadeIpc,
  setDataSaver as setDataSaverIpc,
  setDiscordRpc as setDiscordRpcIpc,
  setExtensionPreferFirst as setExtensionPreferFirstIpc,
  setExtensionPreferLossless as setExtensionPreferLosslessIpc,
  setNormalization as setNormalizationIpc,
  setPauseOnMute as setPauseOnMuteIpc,
  setPlaybackSpeed as setPlaybackSpeedIpc,
  setResumeOnBluetooth as setResumeOnBluetoothIpc,
  setSetting,
  setSkipSilence as setSkipSilenceIpc,
  setSponsorblockEnabled as setSponsorblockEnabledIpc,
  setYtmusicCookie,
  signInYtmusic as signInYtmusicIpc,
  testExtensionServer as testExtensionServerIpc,
  updateYtDlp as updateYtDlpIpc,
} from '../services/tauri';
import type {
  AudioOutputDevice,
  CacheStats,
  ExtensionConfig,
  ExtensionTestResult,
  LibrarySortOption,
  StreamQuality,
  Track,
} from '../types';
import { clearArtworkAmbientCache } from '../utils/extractArtworkColor';
import { useSyncStore } from './useSyncStore';
import { mediaKey, toErrorMessage } from './utils';

const SETTING_WIFI_QUALITY = 'wifi_quality';
const SETTING_CELLULAR_QUALITY = 'cellular_quality';
const SETTING_DOWNLOAD_QUALITY = 'download_quality';
const SETTING_AUTOPLAY = 'autoplay';
const SETTING_NORMALIZATION = 'normalization';
const SETTING_PLAYBACK_SPEED = 'playback_speed';
const SETTING_OFFLINE_MODE = 'offline_mode';
const SETTING_CROSSFADE_SECS = 'crossfade_secs';
const SETTING_SKIP_SILENCE = 'skip_silence';
const SETTING_SPONSORBLOCK_ENABLED = 'sponsorblock_enabled';
const SETTING_AUTO_SKIP_ON_ERROR = 'auto_skip_on_error';
const SETTING_DATA_SAVER = 'data_saver';
const SETTING_PAUSE_ON_MUTE = 'pause_on_mute';
const SETTING_RESUME_ON_BLUETOOTH = 'resume_on_bluetooth';
const SETTING_CLOSE_TO_TRAY = 'close_to_tray';
const SETTING_DISCORD_RPC_ENABLED = 'discord_rpc_enabled';
const SETTING_DISCORD_APP_ID = 'discord_app_id';
const SETTING_SONG_CACHE_LIMIT_MB = 'song_cache_limit_mb';
const SETTING_IMAGE_CACHE_LIMIT_MB = 'image_cache_limit_mb';
const SETTING_BLOCKED_ARTISTS = 'blocked_artists';
const SETTING_DISLIKED_TRACKS = 'disliked_tracks';
const SETTING_HIDE_EXPLICIT = 'hide_explicit';
const SETTING_HIDE_VIDEO_SONGS = 'hide_video_songs';
const SETTING_HIDE_SHORTS = 'hide_shorts';
const SETTING_LIBRARY_SORT = 'library_sort';
const SETTING_UI_DENSITY = 'ui_density';
const SETTING_UI_ART_CROP = 'ui_art_crop';
const SETTING_UI_REDUCE_MOTION = 'ui_reduce_motion';

export type UiDensity = 'compact' | 'comfortable' | 'spacious';
export type ArtCropMode = 'off' | 'fill';
export type ReduceMotionMode = 'system' | 'on' | 'off';

function parseDensity(value: string | null): UiDensity {
  return value === 'compact' || value === 'spacious' ? value : 'comfortable';
}

function parseArtCrop(value: string | null): ArtCropMode {
  return value === 'off' ? 'off' : 'fill';
}

function parseReduceMotion(value: string | null): ReduceMotionMode {
  return value === 'on' || value === 'off' ? value : 'system';
}

const DEFAULT_EXTENSION_CONFIG: ExtensionConfig = {
  preferFirst: false,
  preferLossless: false,
  servers: [],
};

interface NavigatorWithConnection extends Navigator {
  connection?: {
    type?: string;
    effectiveType?: string;
  };
}

interface ContentFilterConfig {
  blockedArtists: string[];
  dislikedTracks: string[];
  hideExplicit: boolean;
  hideVideoSongs: boolean;
  hideShorts: boolean;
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

function parseIntClamped(
  value: string | null,
  fallback: number,
  min: number,
  max: number,
): number {
  if (value === null) {
    return fallback;
  }
  const parsed = Math.round(Number(value));
  if (Number.isFinite(parsed)) {
    return Math.max(min, Math.min(max, parsed));
  }
  return fallback;
}

function parseStringArray(value: string | null): string[] {
  if (!value) {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(value);
    if (Array.isArray(parsed)) {
      return parsed
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim())
        .filter(Boolean);
    }
  } catch {
    // Ignore malformed persisted arrays.
  }
  return [];
}

function parseLibrarySort(value: string | null): LibrarySortOption {
  if (
    value === 'recent' ||
    value === 'title' ||
    value === 'artist' ||
    value === 'duration' ||
    value === 'custom'
  ) {
    return value;
  }
  return 'recent';
}

function isLikelyVideoSong(track: Track): boolean {
  const title = track.title || '';
  if (
    /(\(|\[|\b)(official\s+(music\s+)?video|music\s+video|official\s+mv|lyric\s+video|video\s+clip|official\s+visualizer|visualizer)(\)|\]|\b)/i.test(
      title,
    ) ||
    /\((video|mv)\)|\[(video|mv)\]/i.test(title)
  ) {
    return true;
  }
  if (
    track.artists.some((artist) => {
      const trimmed = artist.trim();
      return /vevo$/i.test(trimmed) || /\bofficial\s+channel\b/i.test(trimmed);
    })
  ) {
    return true;
  }
  if (!track.album && track.durationMs > 12 * 60_000) {
    return true;
  }
  return false;
}

function buildTrackHiddenFn(
  config: ContentFilterConfig,
): (track: Track) => boolean {
  const blockedSet = new Set(
    config.blockedArtists.map((a) => a.trim().toLowerCase()).filter(Boolean),
  );
  const dislikedSet = new Set(config.dislikedTracks);

  return (track: Track): boolean => {
    if (
      blockedSet.size > 0 &&
      track.artists.some((artist) => blockedSet.has(artist.trim().toLowerCase()))
    ) {
      return true;
    }
    if (dislikedSet.has(mediaKey(track.pluginId, track.id))) {
      return true;
    }
    if (config.hideExplicit && track.explicit === true) {
      return true;
    }
    if (config.hideShorts && track.durationMs > 0 && track.durationMs <= 65_000) {
      return true;
    }
    if (config.hideVideoSongs && isLikelyVideoSong(track)) {
      return true;
    }
    return false;
  };
}

export interface SettingsStoreState {
  wifiQuality: StreamQuality;
  cellularQuality: StreamQuality;
  downloadQuality: StreamQuality;
  autoplay: boolean;
  normalization: boolean;
  playbackSpeed: number;
  offlineMode: boolean;
  crossfadeSecs: number;
  skipSilence: boolean;
  sponsorblockEnabled: boolean;
  autoSkipOnError: boolean;
  dataSaver: boolean;
  pauseOnMute: boolean;
  resumeOnBluetooth: boolean;
  closeToTray: boolean;
  discordRpcEnabled: boolean;
  discordAppId: string;
  songCacheLimitMb: number;
  imageCacheLimitMb: number;
  blockedArtists: string[];
  dislikedTracks: string[];
  hideExplicit: boolean;
  hideVideoSongs: boolean;
  hideShorts: boolean;
  librarySort: LibrarySortOption;
  density: UiDensity;
  artCrop: ArtCropMode;
  reduceMotion: ReduceMotionMode;
  audioDevices: AudioOutputDevice[];
  cacheStats: CacheStats | null;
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
  setExtensionPreferLossless: (enabled: boolean) => Promise<void>;
  testExtensionServer: (baseUrl: string) => Promise<ExtensionTestResult | null>;
  setWifiQuality: (quality: StreamQuality) => Promise<void>;
  setCellularQuality: (quality: StreamQuality) => Promise<void>;
  setDownloadQuality: (quality: StreamQuality) => Promise<void>;
  setAutoplay: (enabled: boolean) => Promise<void>;
  setNormalization: (enabled: boolean) => Promise<void>;
  setPlaybackSpeed: (speed: number) => Promise<void>;
  setOfflineMode: (enabled: boolean) => Promise<void>;
  setCrossfade: (secs: number) => Promise<void>;
  setSkipSilence: (enabled: boolean) => Promise<void>;
  setSponsorblockEnabled: (enabled: boolean) => Promise<void>;
  setAutoSkipOnError: (enabled: boolean) => Promise<void>;
  setDataSaver: (enabled: boolean) => Promise<void>;
  setPauseOnMute: (enabled: boolean) => Promise<void>;
  setResumeOnBluetooth: (enabled: boolean) => Promise<void>;
  setCloseToTray: (enabled: boolean) => Promise<void>;
  setDiscordRpc: (enabled: boolean, appId?: string) => Promise<void>;
  loadAudioOutputDevices: () => Promise<AudioOutputDevice[]>;
  selectAudioOutputDevice: (id: string | null) => Promise<void>;
  loadCacheStats: () => Promise<CacheStats | null>;
  updateCacheLimits: (songMb: number, imageMb: number) => Promise<void>;
  clearSongCache: () => Promise<void>;
  clearImageCache: () => Promise<void>;
  blockArtist: (name: string) => Promise<void>;
  unblockArtist: (name: string) => Promise<void>;
  toggleDislikeTrack: (track: Track) => Promise<boolean>;
  setHideExplicit: (enabled: boolean) => Promise<void>;
  setHideVideoSongs: (enabled: boolean) => Promise<void>;
  setHideShorts: (enabled: boolean) => Promise<void>;
  setLibrarySort: (sort: LibrarySortOption) => Promise<void>;
  setDensity: (density: UiDensity) => Promise<void>;
  setArtCrop: (mode: ArtCropMode) => Promise<void>;
  setReduceMotion: (mode: ReduceMotionMode) => Promise<void>;
  isTrackHidden: (track: Track) => boolean;
  getEffectiveStreamQuality: () => StreamQuality;
  signInYtmusic: () => Promise<boolean>;
  saveYtmusicCookie: (cookie: string) => Promise<void>;
  clearYtmusicCookie: () => Promise<void>;
  openEqualizer: () => Promise<void>;
  openBatteryOptimization: () => Promise<void>;
  updateYtDlp: () => Promise<void>;
  clearError: () => void;
}

const INITIAL_FILTERS: ContentFilterConfig = {
  blockedArtists: [],
  dislikedTracks: [],
  hideExplicit: false,
  hideVideoSongs: false,
  hideShorts: false,
};

/** Zustand store persisting audio quality, playback preferences, cache limits, content filters, extension servers, and platform integrations. */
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

  function refreshFilterPredicate(): void {
    const state = get();
    set({
      isTrackHidden: buildTrackHiddenFn({
        blockedArtists: state.blockedArtists,
        dislikedTracks: state.dislikedTracks,
        hideExplicit: state.hideExplicit,
        hideVideoSongs: state.hideVideoSongs,
        hideShorts: state.hideShorts,
      }),
    });
  }

  return {
    wifiQuality: 'high',
    cellularQuality: 'medium',
    downloadQuality: 'high',
    autoplay: true,
    normalization: false,
    playbackSpeed: 1.0,
    offlineMode: false,
    crossfadeSecs: 0,
    skipSilence: false,
    sponsorblockEnabled: false,
    autoSkipOnError: true,
    dataSaver: false,
    pauseOnMute: false,
    resumeOnBluetooth: false,
    closeToTray: true,
    discordRpcEnabled: false,
    discordAppId: '',
    songCacheLimitMb: 512,
    imageCacheLimitMb: 128,
    blockedArtists: [],
    dislikedTracks: [],
    hideExplicit: false,
    hideVideoSongs: false,
    hideShorts: false,
    librarySort: 'recent',
    density: 'comfortable',
    artCrop: 'fill',
    reduceMotion: 'system',
    audioDevices: [],
    cacheStats: null,
    hasYtmusicCookie: false,
    ytdlpStatus: null,
    extensionConfig: DEFAULT_EXTENSION_CONFIG,
    busy: false,
    error: null,
    isTrackHidden: buildTrackHiddenFn(INITIAL_FILTERS),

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
          crossfadeRaw,
          skipSilenceRaw,
          sponsorblockRaw,
          autoSkipRaw,
          dataSaverRaw,
          pauseOnMuteRaw,
          resumeOnBtRaw,
          closeToTrayRaw,
          discordRpcRaw,
          discordAppIdRaw,
          songLimitRaw,
          imageLimitRaw,
          blockedArtistsRaw,
          dislikedTracksRaw,
          hideExplicitRaw,
          hideVideoRaw,
          hideShortsRaw,
          librarySortRaw,
          densityRaw,
          artCropRaw,
          reduceMotionRaw,
          cookiePresent,
        ] = await Promise.all([
          getSetting(SETTING_WIFI_QUALITY),
          getSetting(SETTING_CELLULAR_QUALITY),
          getSetting(SETTING_DOWNLOAD_QUALITY),
          getSetting(SETTING_AUTOPLAY),
          getSetting(SETTING_NORMALIZATION),
          getSetting(SETTING_PLAYBACK_SPEED),
          getSetting(SETTING_OFFLINE_MODE),
          getSetting(SETTING_CROSSFADE_SECS),
          getSetting(SETTING_SKIP_SILENCE),
          getSetting(SETTING_SPONSORBLOCK_ENABLED),
          getSetting(SETTING_AUTO_SKIP_ON_ERROR),
          getSetting(SETTING_DATA_SAVER),
          getSetting(SETTING_PAUSE_ON_MUTE),
          getSetting(SETTING_RESUME_ON_BLUETOOTH),
          getSetting(SETTING_CLOSE_TO_TRAY),
          getSetting(SETTING_DISCORD_RPC_ENABLED),
          getSetting(SETTING_DISCORD_APP_ID),
          getSetting(SETTING_SONG_CACHE_LIMIT_MB),
          getSetting(SETTING_IMAGE_CACHE_LIMIT_MB),
          getSetting(SETTING_BLOCKED_ARTISTS),
          getSetting(SETTING_DISLIKED_TRACKS),
          getSetting(SETTING_HIDE_EXPLICIT),
          getSetting(SETTING_HIDE_VIDEO_SONGS),
          getSetting(SETTING_HIDE_SHORTS),
          getSetting(SETTING_LIBRARY_SORT),
          getSetting(SETTING_UI_DENSITY),
          getSetting(SETTING_UI_ART_CROP),
          getSetting(SETTING_UI_REDUCE_MOTION),
          hasYtmusicCookieIpc(),
        ]);

        const blockedArtists = parseStringArray(blockedArtistsRaw);
        const dislikedTracks = parseStringArray(dislikedTracksRaw);
        const hideExplicit = parseBool(hideExplicitRaw, false);
        const hideVideoSongs = parseBool(hideVideoRaw, false);
        const hideShorts = parseBool(hideShortsRaw, false);

        set({
          wifiQuality: parseQuality(wifiRaw, 'high'),
          cellularQuality: parseQuality(cellularRaw, 'medium'),
          downloadQuality: parseQuality(downloadRaw, 'high'),
          autoplay: parseBool(autoplayRaw, true),
          normalization: parseBool(normalizationRaw, false),
          playbackSpeed: parseSpeed(speedRaw, 1.0),
          offlineMode: parseBool(offlineRaw, false),
          crossfadeSecs: parseIntClamped(crossfadeRaw, 0, 0, 12),
          skipSilence: parseBool(skipSilenceRaw, false),
          sponsorblockEnabled: parseBool(sponsorblockRaw, false),
          autoSkipOnError: parseBool(autoSkipRaw, true),
          dataSaver: parseBool(dataSaverRaw, false),
          pauseOnMute: parseBool(pauseOnMuteRaw, false),
          resumeOnBluetooth: parseBool(resumeOnBtRaw, false),
          closeToTray: parseBool(closeToTrayRaw, true),
          discordRpcEnabled: parseBool(discordRpcRaw, false),
          discordAppId: discordAppIdRaw ?? '',
          songCacheLimitMb: parseIntClamped(songLimitRaw, 512, 32, 10240),
          imageCacheLimitMb: parseIntClamped(imageLimitRaw, 128, 16, 2048),
          blockedArtists,
          dislikedTracks,
          hideExplicit,
          hideVideoSongs,
          hideShorts,
          librarySort: parseLibrarySort(librarySortRaw),
          density: parseDensity(densityRaw),
          artCrop: parseArtCrop(artCropRaw),
          reduceMotion: parseReduceMotion(reduceMotionRaw),
          hasYtmusicCookie: Boolean(cookiePresent),
          isTrackHidden: buildTrackHiddenFn({
            blockedArtists,
            dislikedTracks,
            hideExplicit,
            hideVideoSongs,
            hideShorts,
          }),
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
          set({
            extensionConfig: {
              ...config,
              preferLossless: Boolean(config.preferLossless),
            },
          });
        }
      } catch (err) {
        set({ error: toErrorMessage(err) });
      }
    },

    addExtensionServer: async (name, baseUrl) => {
      set({ busy: true, error: null });
      try {
        const extensionConfig = await addExtensionServerIpc(name, baseUrl);
        set({
          extensionConfig: {
            ...extensionConfig,
            preferLossless: Boolean(extensionConfig.preferLossless),
          },
          busy: false,
        });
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
        set({
          extensionConfig: {
            ...extensionConfig,
            preferLossless: Boolean(extensionConfig.preferLossless),
          },
        });
        useSyncStore.getState().scheduleSync();
      });
    },

    setExtensionPreferFirst: async (preferFirst) => {
      set({ error: null });
      try {
        const extensionConfig = await setExtensionPreferFirstIpc(preferFirst);
        set({
          extensionConfig: {
            ...extensionConfig,
            preferLossless: Boolean(extensionConfig.preferLossless),
          },
        });
        useSyncStore.getState().scheduleSync();
      } catch (err) {
        set({ error: toErrorMessage(err) });
      }
    },

    setExtensionPreferLossless: async (enabled) => {
      set((state) => ({
        extensionConfig: { ...state.extensionConfig, preferLossless: enabled },
        error: null,
      }));
      if (!isTauriRuntime()) {
        return;
      }
      try {
        const extensionConfig = await setExtensionPreferLosslessIpc(enabled);
        set({
          extensionConfig: {
            ...extensionConfig,
            preferLossless: Boolean(extensionConfig.preferLossless),
          },
        });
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

    setCrossfade: async (secs) => {
      const clamped = Math.max(0, Math.min(12, Math.round(secs)));
      set({ crossfadeSecs: clamped, error: null });
      if (!isTauriRuntime()) {
        return;
      }
      try {
        await setCrossfadeIpc(clamped);
        await setSetting(SETTING_CROSSFADE_SECS, String(clamped));
        useSyncStore.getState().scheduleSync();
      } catch (err) {
        set({ error: toErrorMessage(err) });
      }
    },

    setSkipSilence: async (enabled) => {
      set({ skipSilence: enabled, error: null });
      if (!isTauriRuntime()) {
        return;
      }
      try {
        await setSkipSilenceIpc(enabled);
        await setSetting(SETTING_SKIP_SILENCE, String(enabled));
        useSyncStore.getState().scheduleSync();
      } catch (err) {
        set({ error: toErrorMessage(err) });
      }
    },

    setSponsorblockEnabled: async (enabled) => {
      set({ sponsorblockEnabled: enabled, error: null });
      if (!isTauriRuntime()) {
        return;
      }
      try {
        await setSponsorblockEnabledIpc(enabled);
        await setSetting(SETTING_SPONSORBLOCK_ENABLED, String(enabled));
        useSyncStore.getState().scheduleSync();
      } catch (err) {
        set({ error: toErrorMessage(err) });
      }
    },

    setAutoSkipOnError: async (enabled) => {
      set({ autoSkipOnError: enabled, error: null });
      if (!isTauriRuntime()) {
        return;
      }
      try {
        await setAutoSkipOnErrorIpc(enabled);
        await setSetting(SETTING_AUTO_SKIP_ON_ERROR, String(enabled));
        useSyncStore.getState().scheduleSync();
      } catch (err) {
        set({ error: toErrorMessage(err) });
      }
    },

    setDataSaver: async (enabled) => {
      set({ dataSaver: enabled, error: null });
      if (!isTauriRuntime()) {
        return;
      }
      try {
        await setDataSaverIpc(enabled);
        await setSetting(SETTING_DATA_SAVER, String(enabled));
        useSyncStore.getState().scheduleSync();
      } catch (err) {
        set({ error: toErrorMessage(err) });
      }
    },

    setPauseOnMute: async (enabled) => {
      set({ pauseOnMute: enabled, error: null });
      if (!isTauriRuntime()) {
        return;
      }
      try {
        await setPauseOnMuteIpc(enabled);
        await setSetting(SETTING_PAUSE_ON_MUTE, String(enabled));
        useSyncStore.getState().scheduleSync();
      } catch (err) {
        set({ error: toErrorMessage(err) });
      }
    },

    setResumeOnBluetooth: async (enabled) => {
      set({ resumeOnBluetooth: enabled, error: null });
      if (!isTauriRuntime()) {
        return;
      }
      try {
        await setResumeOnBluetoothIpc(enabled);
        await setSetting(SETTING_RESUME_ON_BLUETOOTH, String(enabled));
        useSyncStore.getState().scheduleSync();
      } catch (err) {
        set({ error: toErrorMessage(err) });
      }
    },

    setCloseToTray: async (enabled) => {
      set({ closeToTray: enabled, error: null });
      await persistSetting(SETTING_CLOSE_TO_TRAY, String(enabled));
    },

    setDiscordRpc: async (enabled, appId) => {
      const nextAppId = appId !== undefined ? appId.trim() : get().discordAppId;
      set({
        discordRpcEnabled: enabled,
        discordAppId: nextAppId,
        error: null,
      });
      if (!isTauriRuntime()) {
        return;
      }
      try {
        await setDiscordRpcIpc(enabled, nextAppId || null);
        await Promise.all([
          setSetting(SETTING_DISCORD_RPC_ENABLED, String(enabled)),
          setSetting(SETTING_DISCORD_APP_ID, nextAppId),
        ]);
        useSyncStore.getState().scheduleSync();
      } catch (err) {
        set({ error: toErrorMessage(err) });
      }
    },

    loadAudioOutputDevices: async () => {
      if (!isTauriRuntime()) {
        return [];
      }
      set({ error: null });
      try {
        const audioDevices = await listAudioOutputDevicesIpc();
        set({ audioDevices });
        return audioDevices;
      } catch (err) {
        set({ error: toErrorMessage(err) });
        return [];
      }
    },

    selectAudioOutputDevice: async (id) => {
      set({ error: null });
      try {
        await setAudioOutputDeviceIpc(id);
        set((state) => ({
          audioDevices: state.audioDevices.map((dev) => ({
            ...dev,
            isActive: id === null ? dev.isDefault : dev.id === id,
          })),
        }));
      } catch (err) {
        set({ error: toErrorMessage(err) });
      }
    },

    loadCacheStats: async () => {
      if (!isTauriRuntime()) {
        return null;
      }
      try {
        const cacheStats = await getCacheStatsIpc();
        set({
          cacheStats,
          songCacheLimitMb: cacheStats.songCacheLimitMb,
          imageCacheLimitMb: cacheStats.imageCacheLimitMb,
        });
        return cacheStats;
      } catch (err) {
        set({ error: toErrorMessage(err) });
        return null;
      }
    },

    updateCacheLimits: async (songMb, imageMb) => {
      const clampedSong = Math.max(32, Math.min(10240, Math.round(songMb)));
      const clampedImage = Math.max(16, Math.min(2048, Math.round(imageMb)));
      set({
        songCacheLimitMb: clampedSong,
        imageCacheLimitMb: clampedImage,
        error: null,
      });
      if (!isTauriRuntime()) {
        return;
      }
      try {
        const cacheStats = await setCacheLimitsIpc(clampedSong, clampedImage);
        set({ cacheStats });
        await Promise.all([
          setSetting(SETTING_SONG_CACHE_LIMIT_MB, String(clampedSong)),
          setSetting(SETTING_IMAGE_CACHE_LIMIT_MB, String(clampedImage)),
        ]);
        useSyncStore.getState().scheduleSync();
      } catch (err) {
        set({ error: toErrorMessage(err) });
      }
    },

    clearSongCache: async () => {
      await runBusyAction(async () => {
        await clearSongCacheIpc();
        const cacheStats = await getCacheStatsIpc().catch(() => null);
        set((state) => ({
          cacheStats:
            cacheStats ??
            (state.cacheStats
              ? {
                  ...state.cacheStats,
                  songCacheBytes: 0,
                  songCacheFiles: 0,
                  cachedTracks: 0,
                }
              : null),
        }));
      });
    },

    clearImageCache: async () => {
      set({ error: null });
      try {
        clearArtworkAmbientCache();
        if (typeof globalThis !== 'undefined' && 'caches' in globalThis) {
          const cacheStorage = globalThis.caches;
          const keys = await cacheStorage.keys();
          await Promise.all(
            keys
              .filter((k) => /image|artwork|thumb|img|cover|vesper/i.test(k))
              .map((k) => cacheStorage.delete(k)),
          );
        }
        set((state) => ({
          cacheStats: state.cacheStats
            ? { ...state.cacheStats, imageCacheBytes: 0 }
            : null,
        }));
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('agmusic:image-cache-cleared'));
        }
      } catch (err) {
        set({ error: toErrorMessage(err) });
      }
    },

    blockArtist: async (name) => {
      const trimmed = name.trim();
      if (!trimmed) {
        return;
      }
      const exists = get().blockedArtists.some(
        (item) => item.toLowerCase() === trimmed.toLowerCase(),
      );
      if (exists) {
        return;
      }
      const next = [...get().blockedArtists, trimmed];
      set({ blockedArtists: next, error: null });
      refreshFilterPredicate();
      await persistSetting(SETTING_BLOCKED_ARTISTS, JSON.stringify(next));
    },

    unblockArtist: async (name) => {
      const target = name.trim().toLowerCase();
      const next = get().blockedArtists.filter(
        (item) => item.trim().toLowerCase() !== target,
      );
      set({ blockedArtists: next, error: null });
      refreshFilterPredicate();
      await persistSetting(SETTING_BLOCKED_ARTISTS, JSON.stringify(next));
    },

    toggleDislikeTrack: async (track) => {
      const key = mediaKey(track.pluginId, track.id);
      const current = get().dislikedTracks;
      const alreadyDisliked = current.includes(key);
      const next = alreadyDisliked
        ? current.filter((item) => item !== key)
        : [...current, key];
      set({ dislikedTracks: next, error: null });
      refreshFilterPredicate();
      await persistSetting(SETTING_DISLIKED_TRACKS, JSON.stringify(next));
      return !alreadyDisliked;
    },

    setHideExplicit: async (enabled) => {
      set({ hideExplicit: enabled, error: null });
      refreshFilterPredicate();
      await persistSetting(SETTING_HIDE_EXPLICIT, String(enabled));
    },

    setHideVideoSongs: async (enabled) => {
      set({ hideVideoSongs: enabled, error: null });
      refreshFilterPredicate();
      await persistSetting(SETTING_HIDE_VIDEO_SONGS, String(enabled));
    },

    setHideShorts: async (enabled) => {
      set({ hideShorts: enabled, error: null });
      refreshFilterPredicate();
      await persistSetting(SETTING_HIDE_SHORTS, String(enabled));
    },

    setLibrarySort: async (sort) => {
      set({ librarySort: sort, error: null });
      await persistSetting(SETTING_LIBRARY_SORT, sort);
    },

    setDensity: async (density) => {
      set({ density, error: null });
      await persistSetting(SETTING_UI_DENSITY, density);
    },

    setArtCrop: async (mode) => {
      set({ artCrop: mode, error: null });
      await persistSetting(SETTING_UI_ART_CROP, mode);
    },

    setReduceMotion: async (mode) => {
      set({ reduceMotion: mode, error: null });
      await persistSetting(SETTING_UI_REDUCE_MOTION, mode);
    },

    getEffectiveStreamQuality: () => {
      if (get().dataSaver) {
        return 'low';
      }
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
