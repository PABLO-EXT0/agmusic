import { useQueryClient } from '@tanstack/react-query';
import {
  ArrowUpCircle,
  Palette,
  BatteryCharging,
  CheckCircle2,
  Cloud,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileJson,
  Filter,
  FolderPlus,
  HardDrive,
  KeyRound,
  ListMusic,
  Loader2,
  LogIn,
  LogOut,
  MessageSquare,
  Plus,
  Radio,
  RefreshCw,
  ScrollText,
  Sliders,
  Trash2,
  Upload,
  Volume2,
  WifiOff,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { usePlatform } from '../../hooks/usePlatform';
import { isTauriRuntime, openExternalUrl } from '../../services/tauri';
import { useDownloadStore } from '../../stores/useDownloadStore';
import { useLibraryStore } from '../../stores/useLibraryStore';
import { useNavigationStore } from '../../stores/useNavigationStore';
import { useSettingsStore } from '../../stores/useSettingsStore';
import { useSyncStore } from '../../stores/useSyncStore';
import { useToastStore } from '../../stores/useToastStore';
import { useUpdateStore } from '../../stores/useUpdateStore';
import { mediaKey } from '../../stores/utils';
import type { ExtensionTestResult, StreamQuality } from '../../types';
import { EqualizerModal } from './EqualizerModal';
import { formatBytes } from './LibraryView';
import { PlaybackLogsModal } from './PlaybackLogsModal';
import { PluginsView } from './PluginsView';
import { RemoteControlSection } from './RemoteControlSection';
import { RemotePhoneSection } from '../mobile/RemotePhoneSection';

const QUALITY_OPTIONS: { value: StreamQuality; label: string }[] = [
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
];

const SPEED_OPTIONS: { value: number; label: string }[] = [
  { value: 0.75, label: '0.75x' },
  { value: 1.0, label: '1x' },
  { value: 1.25, label: '1.25x' },
  { value: 1.5, label: '1.5x' },
  { value: 2.0, label: '2x' },
];

function QualitySelector({
  label,
  description,
  value,
  onChange,
}: {
  label: string;
  description: string;
  value: StreamQuality;
  onChange: (quality: StreamQuality) => void;
}) {
  return (
    <div className="flex flex-col justify-between gap-3 py-3 sm:flex-row sm:items-center">
      <div className="min-w-0">
        <p className="text-sm font-medium text-[#F4F1EA]">{label}</p>
        <p className="text-xs text-[#A09A8E]">{description}</p>
      </div>
      <div className="inline-flex shrink-0 rounded-[var(--r-row)] border border-[rgba(244,241,234,0.08)] bg-[#0E0D0B] p-1">
        {QUALITY_OPTIONS.map((option) => {
          const active = value === option.value;
          return (
            <button
              key={option.value}
              type="button"
              aria-pressed={active}
              onClick={() => onChange(option.value)}
              className={`min-h-[34px] rounded-[6px] px-3 py-1 text-xs font-medium transition-colors ${
                active
                  ? 'bg-[#1C1B18] text-[#D4AF6A] border border-[rgba(212,175,106,0.36)]'
                  : 'border border-transparent text-[#A09A8E] hover:text-[#F4F1EA]'
              }`}
            >
              {option.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function ToggleRow({
  label,
  description,
  checked,
  onChange,
}: {
  label: string;
  description: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-4 py-3">
      <div className="min-w-0">
        <p className="text-sm font-medium text-[#F4F1EA]">{label}</p>
        <p className="text-xs text-[#A09A8E]">{description}</p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border p-0.5 transition-colors ${
          checked
            ? 'border-[rgba(212,175,106,0.5)] bg-[#D4AF6A]'
            : 'border-[rgba(244,241,234,0.12)] bg-[#1C1B18]'
        }`}
      >
        <span
          className={`h-4 w-4 rounded-full transition-transform ${
            checked
              ? 'translate-x-5 bg-[#0A0A09]'
              : 'translate-x-0 bg-[#A09A8E]'
          }`}
        />
      </button>
    </div>
  );
}

interface AppearanceControlProps<T extends string> {
  label: string;
  hint: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
}

/** Labeled segmented control used by the Appearance section. */
function AppearanceControl<T extends string>({
  label,
  hint,
  value,
  options,
  onChange,
}: AppearanceControlProps<T>) {
  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
      <div className="min-w-0">
        <p className="text-sm font-medium text-[#F4F1EA]">{label}</p>
        <p className="text-xs text-[#A09A8E]">{hint}</p>
      </div>
      <div
        role="radiogroup"
        aria-label={label}
        className="flex shrink-0 gap-1 rounded-[var(--r-row)] border border-[rgba(244,241,234,0.08)] bg-[#0E0D0B] p-1"
      >
        {options.map((opt, i) => {
          const selected = opt.value === value;
          return (
            <button
              key={opt.value}
              type="button"
              role="radio"
              aria-checked={selected}
              tabIndex={selected ? 0 : -1}
              onClick={() => onChange(opt.value)}
              onKeyDown={(e) => {
                const keys: Record<string, number> = {
                  ArrowRight: 1,
                  ArrowDown: 1,
                  ArrowLeft: -1,
                  ArrowUp: -1,
                };
                let next = -1;
                if (e.key in keys) {
                  next = (i + keys[e.key] + options.length) % options.length;
                } else if (e.key === 'Home') {
                  next = 0;
                } else if (e.key === 'End') {
                  next = options.length - 1;
                }
                if (next < 0) return;
                e.preventDefault();
                onChange(options[next].value);
                const radios = e.currentTarget.parentElement?.querySelectorAll<HTMLElement>('[role="radio"]');
                radios?.[next]?.focus();
              }}
              className={`press min-h-[44px] flex-1 rounded-full border px-3 text-xs font-medium focus-visible:outline-2 focus-visible:outline-[#D4AF6A] sm:min-h-[36px] ${
                selected
                  ? 'border-[rgba(212,175,106,0.36)] bg-[rgba(212,175,106,0.14)] text-[#D4AF6A]'
                  : 'border-transparent text-[#A09A8E] hover:text-[#F4F1EA]'
              }`}
            >
              {opt.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** Application settings view organized into logical groups including High-bitrate source (extension). */
export function SettingsView() {
  const queryClient = useQueryClient();
  const { isAndroid } = usePlatform();
  const inTauri = isTauriRuntime();
  const setActiveTab = useNavigationStore((s) => s.setActiveTab);

  const density = useSettingsStore((s) => s.density);
  const artCrop = useSettingsStore((s) => s.artCrop);
  const reduceMotion = useSettingsStore((s) => s.reduceMotion);
  const setDensity = useSettingsStore((s) => s.setDensity);
  const setArtCrop = useSettingsStore((s) => s.setArtCrop);
  const setReduceMotion = useSettingsStore((s) => s.setReduceMotion);
  const wifiQuality = useSettingsStore((s) => s.wifiQuality);
  const cellularQuality = useSettingsStore((s) => s.cellularQuality);
  const downloadQuality = useSettingsStore((s) => s.downloadQuality);
  const autoplay = useSettingsStore((s) => s.autoplay);
  const normalization = useSettingsStore((s) => s.normalization);
  const playbackSpeed = useSettingsStore((s) => s.playbackSpeed);
  const offlineMode = useSettingsStore((s) => s.offlineMode);
  const crossfadeSecs = useSettingsStore((s) => s.crossfadeSecs);
  const skipSilence = useSettingsStore((s) => s.skipSilence);
  const sponsorblockEnabled = useSettingsStore((s) => s.sponsorblockEnabled);
  const autoSkipOnError = useSettingsStore((s) => s.autoSkipOnError);
  const dataSaver = useSettingsStore((s) => s.dataSaver);
  const pauseOnMute = useSettingsStore((s) => s.pauseOnMute);
  const resumeOnBluetooth = useSettingsStore((s) => s.resumeOnBluetooth);
  const closeToTray = useSettingsStore((s) => s.closeToTray);
  const discordRpcEnabled = useSettingsStore((s) => s.discordRpcEnabled);
  const discordAppId = useSettingsStore((s) => s.discordAppId);
  const songCacheLimitMb = useSettingsStore((s) => s.songCacheLimitMb);
  const imageCacheLimitMb = useSettingsStore((s) => s.imageCacheLimitMb);
  const blockedArtists = useSettingsStore((s) => s.blockedArtists);
  const dislikedTracks = useSettingsStore((s) => s.dislikedTracks);
  const hideExplicit = useSettingsStore((s) => s.hideExplicit);
  const hideVideoSongs = useSettingsStore((s) => s.hideVideoSongs);
  const hideShorts = useSettingsStore((s) => s.hideShorts);
  const audioDevices = useSettingsStore((s) => s.audioDevices);
  const cacheStats = useSettingsStore((s) => s.cacheStats);
  const hasYtmusicCookie = useSettingsStore((s) => s.hasYtmusicCookie);
  const ytdlpStatus = useSettingsStore((s) => s.ytdlpStatus);
  const extensionConfig = useSettingsStore((s) => s.extensionConfig);
  const busy = useSettingsStore((s) => s.busy);

  const setWifiQuality = useSettingsStore((s) => s.setWifiQuality);
  const setCellularQuality = useSettingsStore((s) => s.setCellularQuality);
  const setDownloadQuality = useSettingsStore((s) => s.setDownloadQuality);
  const setAutoplay = useSettingsStore((s) => s.setAutoplay);
  const setNormalization = useSettingsStore((s) => s.setNormalization);
  const setPlaybackSpeed = useSettingsStore((s) => s.setPlaybackSpeed);
  const setOfflineMode = useSettingsStore((s) => s.setOfflineMode);
  const setCrossfade = useSettingsStore((s) => s.setCrossfade);
  const setSkipSilence = useSettingsStore((s) => s.setSkipSilence);
  const setSponsorblockEnabled = useSettingsStore(
    (s) => s.setSponsorblockEnabled,
  );
  const setAutoSkipOnError = useSettingsStore((s) => s.setAutoSkipOnError);
  const setDataSaver = useSettingsStore((s) => s.setDataSaver);
  const setPauseOnMute = useSettingsStore((s) => s.setPauseOnMute);
  const setResumeOnBluetooth = useSettingsStore((s) => s.setResumeOnBluetooth);
  const setCloseToTray = useSettingsStore((s) => s.setCloseToTray);
  const setDiscordRpc = useSettingsStore((s) => s.setDiscordRpc);
  const loadAudioOutputDevices = useSettingsStore(
    (s) => s.loadAudioOutputDevices,
  );
  const selectAudioOutputDevice = useSettingsStore(
    (s) => s.selectAudioOutputDevice,
  );
  const loadCacheStats = useSettingsStore((s) => s.loadCacheStats);
  const updateCacheLimits = useSettingsStore((s) => s.updateCacheLimits);
  const clearSongCache = useSettingsStore((s) => s.clearSongCache);
  const clearImageCache = useSettingsStore((s) => s.clearImageCache);
  const unblockArtist = useSettingsStore((s) => s.unblockArtist);
  const toggleDislikeTrack = useSettingsStore((s) => s.toggleDislikeTrack);
  const setHideExplicit = useSettingsStore((s) => s.setHideExplicit);
  const setHideVideoSongs = useSettingsStore((s) => s.setHideVideoSongs);
  const setHideShorts = useSettingsStore((s) => s.setHideShorts);
  const signInYtmusic = useSettingsStore((s) => s.signInYtmusic);
  const saveYtmusicCookie = useSettingsStore((s) => s.saveYtmusicCookie);
  const clearYtmusicCookie = useSettingsStore((s) => s.clearYtmusicCookie);
  const openEqualizer = useSettingsStore((s) => s.openEqualizer);
  const openBatteryOptimization = useSettingsStore(
    (s) => s.openBatteryOptimization,
  );
  const updateYtDlp = useSettingsStore((s) => s.updateYtDlp);

  const addExtensionServer = useSettingsStore((s) => s.addExtensionServer);
  const removeExtensionServer = useSettingsStore((s) => s.removeExtensionServer);
  const setExtensionPreferFirst = useSettingsStore(
    (s) => s.setExtensionPreferFirst,
  );
  const setExtensionPreferLossless = useSettingsStore(
    (s) => s.setExtensionPreferLossless,
  );
  const testExtensionServer = useSettingsStore((s) => s.testExtensionServer);

  const loadDownloads = useDownloadStore((s) => s.loadDownloads);
  const storageStats = useDownloadStore((s) => s.storageStats);
  const clearAllDownloads = useDownloadStore((s) => s.clearAll);

  const likedTracks = useLibraryStore((s) => s.likedTracks);
  const history = useLibraryStore((s) => s.history);
  const exportLibraryBackup = useLibraryStore((s) => s.exportLibraryBackup);
  const importLibraryBackup = useLibraryStore((s) => s.importLibraryBackup);
  const importLocalFolder = useLibraryStore((s) => s.importLocalFolder);
  const showToast = useToastStore((s) => s.showToast);

  const updateChecking = useUpdateStore((s) => s.checking);
  const updateInstalling = useUpdateStore((s) => s.installing);
  const updateInfo = useUpdateStore((s) => s.updateInfo);
  const updateStatusMessage = useUpdateStore((s) => s.statusMessage);
  const checkForUpdates = useUpdateStore((s) => s.checkForUpdates);
  const installUpdate = useUpdateStore((s) => s.installUpdate);

  const syncStatus = useSyncStore((s) => s.status);
  const syncing = useSyncStore((s) => s.syncing);
  const connectSync = useSyncStore((s) => s.connect);
  const disconnectSync = useSyncStore((s) => s.disconnect);
  const setSyncOptions = useSyncStore((s) => s.setOptions);
  const syncNow = useSyncStore((s) => s.syncNow);

  const [cookieInput, setCookieInput] = useState('');
  const [showCookie, setShowCookie] = useState(false);
  const [syncTokenInput, setSyncTokenInput] = useState('');
  const [showSyncToken, setShowSyncToken] = useState(false);
  const [confirmClearStorage, setConfirmClearStorage] = useState(false);
  const [backupJsonPreview, setBackupJsonPreview] = useState<string | null>(null);
  const [showImportPaste, setShowImportPaste] = useState(false);
  const [importJsonInput, setImportJsonInput] = useState('');
  const [backupBusy, setBackupBusy] = useState(false);
  const [importingFolder, setImportingFolder] = useState(false);
  const [eqOpen, setEqOpen] = useState(false);
  const [logsOpen, setLogsOpen] = useState(false);
  const [devicesLoading, setDevicesLoading] = useState(false);
  const [songLimitInput, setSongLimitInput] = useState(String(songCacheLimitMb));
  const [imageLimitInput, setImageLimitInput] = useState(String(imageCacheLimitMb));
  const [discordAppIdInput, setDiscordAppIdInput] = useState(discordAppId);

  useEffect(() => {
    setSongLimitInput(String(songCacheLimitMb));
  }, [songCacheLimitMb]);

  useEffect(() => {
    setImageLimitInput(String(imageCacheLimitMb));
  }, [imageCacheLimitMb]);

  useEffect(() => {
    setDiscordAppIdInput(discordAppId);
  }, [discordAppId]);

  useEffect(() => {
    if (!inTauri) {
      return;
    }
    void loadAudioOutputDevices();
    void loadCacheStats();
  }, [inTauri, loadAudioOutputDevices, loadCacheStats]);

  const [extNameInput, setExtNameInput] = useState('');
  const [extUrlInput, setExtUrlInput] = useState('');
  const [extTesting, setExtTesting] = useState(false);
  const [extTestResult, setExtTestResult] = useState<ExtensionTestResult | null>(
    null,
  );
  const [testingServerId, setTestingServerId] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const invalidateYtQueries = () => {
    void queryClient.invalidateQueries({ queryKey: ['ytmusicUserPlaylists'] });
    void queryClient.invalidateQueries({ queryKey: ['homeFeed'] });
  };

  const handleSignIn = async () => {
    const ok = await signInYtmusic();
    if (ok) {
      invalidateYtQueries();
    }
  };

  const handleClearCookie = async () => {
    await clearYtmusicCookie();
    invalidateYtQueries();
  };

  const handleSaveCookie = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!cookieInput.trim()) {
      return;
    }
    await saveYtmusicCookie(cookieInput);
    setCookieInput('');
    invalidateYtQueries();
  };

  const handleAddExtensionServer = async (event: React.FormEvent) => {
    event.preventDefault();
    const baseUrl = extUrlInput.trim();
    if (!baseUrl) {
      return;
    }
    const name = extNameInput.trim() || 'Saavn Worker';
    const updated = await addExtensionServer(name, baseUrl);
    if (updated) {
      setExtNameInput('');
      setExtUrlInput('');
      setExtTestResult(null);
      showToast(`Added extension server "${name}"`);
    }
  };

  const handleTestInputServer = async () => {
    const baseUrl = extUrlInput.trim();
    if (!baseUrl || extTesting) {
      return;
    }
    setExtTesting(true);
    try {
      const result = await testExtensionServer(baseUrl);
      setExtTestResult(result);
    } finally {
      setExtTesting(false);
    }
  };

  const handleTestSavedServer = async (serverId: string, baseUrl: string) => {
    setTestingServerId(serverId);
    try {
      const result = await testExtensionServer(baseUrl);
      setExtTestResult(result);
    } finally {
      setTestingServerId(null);
    }
  };

  const handleExportBackup = async () => {
    setBackupBusy(true);
    try {
      const json = await exportLibraryBackup();
      if (!json) {
        return;
      }
      setBackupJsonPreview(json);
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(json).catch(() => {});
      }
      try {
        const blob = new Blob([json], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = `vesper-backup-${new Date().toISOString().slice(0, 10)}.json`;
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        URL.revokeObjectURL(url);
      } catch {
        // Fallback preview box below remains accessible on WebViews without blob download support.
      }
      showToast('Backup exported (copied & saved)');
    } finally {
      setBackupBusy(false);
    }
  };

  const runImportBackup = async (rawJson: string) => {
    const trimmed = rawJson.trim();
    if (!trimmed) {
      return;
    }
    setBackupBusy(true);
    try {
      const summary = await importLibraryBackup(trimmed);
      if (summary) {
        setImportJsonInput('');
        setShowImportPaste(false);
        showToast(
          `Imported ${summary.playlistsImported} playlist(s), ${summary.likedAdded} liked & ${summary.tracksImported} playlist track(s)`,
        );
      }
    } finally {
      setBackupBusy(false);
    }
  };

  const handleImportFile = async (
    event: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) {
      return;
    }
    const text = await file.text();
    await runImportBackup(text);
  };

  const handleImportAudioFolder = async () => {
    if (importingFolder) {
      return;
    }
    setImportingFolder(true);
    try {
      const result = await importLocalFolder();
      if (result) {
        await Promise.all([
          loadDownloads(),
          queryClient.invalidateQueries({
            queryKey: ['userPlaylistTracks', result.playlist.id],
          }),
        ]);
        showToast(
          result.addedCount > 0
            ? `Imported ${result.addedCount} track${result.addedCount === 1 ? '' : 's'} into "${result.playlist.title}"`
            : `Updated "${result.playlist.title}" (${result.skippedCount} already present)`,
        );
      } else {
        const err = useLibraryStore.getState().error;
        if (err) {
          showToast(err);
        }
      }
    } finally {
      setImportingFolder(false);
    }
  };

  return (
    <div className="mx-auto max-w-4xl space-y-6 p-4 md:p-6">
      <div className="border-b border-[rgba(244,241,234,0.08)] pb-4">
        <h1 className="text-2xl font-semibold tracking-tight text-[#F4F1EA]">
          Settings
        </h1>
        <p className="mt-1 text-xs text-[#A09A8E]">
          Audio quality, high-bitrate extension sources, system tools, account sync, and plugins
        </p>
      </div>

      {/* Appearance */}
      <section className="space-y-4 rounded-[var(--r-card)] border border-[rgba(244,241,234,0.08)] bg-[#131210] p-4 md:p-5">
        <div className="flex items-center gap-2">
          <Palette className="h-4 w-4 text-[#D4AF6A]" strokeWidth={1.5} />
          <h2 className="text-base font-semibold text-[#F4F1EA]">Appearance</h2>
        </div>

        <AppearanceControl
          label="List density"
          hint="Row height and spacing. Text size and touch targets stay the same."
          value={density}
          onChange={(v) => void setDensity(v)}
          options={[
            { value: 'compact', label: 'Compact' },
            { value: 'comfortable', label: 'Comfortable' },
            { value: 'spacious', label: 'Spacious' },
          ]}
        />
        <AppearanceControl
          label="Artwork crop"
          hint="Fill trims the black bars from YouTube thumbnails. Square album art is never cropped."
          value={artCrop}
          onChange={(v) => void setArtCrop(v)}
          options={[
            { value: 'fill', label: 'Fill' },
            { value: 'off', label: 'Off' },
          ]}
        />
        <AppearanceControl
          label="Reduce motion"
          hint="System follows your device setting. On removes slides, staggers and scaling."
          value={reduceMotion}
          onChange={(v) => void setReduceMotion(v)}
          options={[
            { value: 'system', label: 'System' },
            { value: 'on', label: 'On' },
            { value: 'off', label: 'Off' },
          ]}
        />
      </section>

      {/* 1. Audio Quality & Playback */}
      <section className="rounded-[var(--r-card)] border border-[rgba(244,241,234,0.08)] bg-[#131210] p-4 md:p-5">
        <div className="mb-2 flex items-center gap-2">
          <Volume2 className="h-4 w-4 text-[#D4AF6A]" strokeWidth={1.5} />
          <h2 className="text-base font-semibold text-[#F4F1EA]">
            Audio quality &amp; playback
          </h2>
        </div>

        <div className="divide-y divide-[rgba(244,241,234,0.08)]">
          <QualitySelector
            label="Wi-Fi streaming quality"
            description="Preferred bitrate when connected to Wi-Fi or Ethernet"
            value={wifiQuality}
            onChange={(q) => void setWifiQuality(q)}
          />

          <QualitySelector
            label="Cellular streaming quality"
            description="Preferred bitrate on mobile data connections"
            value={cellularQuality}
            onChange={(q) => void setCellularQuality(q)}
          />

          <QualitySelector
            label="Offline download quality"
            description="Bitrate saved when downloading tracks and playlists"
            value={downloadQuality}
            onChange={(q) => void setDownloadQuality(q)}
          />

          <ToggleRow
            label="Auto-play similar tracks"
            description="Automatically queue related songs when the queue finishes"
            checked={autoplay}
            onChange={(next) => void setAutoplay(next)}
          />

          <ToggleRow
            label="Volume normalization"
            description="Balance loudness levels consistently across tracks"
            checked={normalization}
            onChange={(next) => void setNormalization(next)}
          />

          <ToggleRow
            label="Offline-only mode"
            description="Only play downloaded local files and prevent network streaming requests"
            checked={offlineMode}
            onChange={(next) => {
              void setOfflineMode(next);
              showToast(
                next ? 'Offline-only mode enabled' : 'Offline-only mode disabled',
              );
            }}
          />

          <div className="flex flex-col justify-between gap-3 py-3 sm:flex-row sm:items-center">
            <div>
              <p className="text-sm font-medium text-[#F4F1EA]">Playback speed</p>
              <p className="text-xs text-[#A09A8E]">
                Adjust audio tempo without changing pitch
              </p>
            </div>
            <div className="inline-flex flex-wrap gap-1 rounded-[var(--r-row)] border border-[rgba(244,241,234,0.08)] bg-[#0E0D0B] p-1">
              {SPEED_OPTIONS.map((option) => {
                const active = Math.abs(playbackSpeed - option.value) < 0.01;
                return (
                  <button
                    key={option.value}
                    type="button"
                    aria-pressed={active}
                    onClick={() => void setPlaybackSpeed(option.value)}
                    className={`min-h-[34px] rounded-[6px] px-2.5 py-1 text-xs font-medium tabular-nums transition-colors ${
                      active
                        ? 'border border-[rgba(212,175,106,0.36)] bg-[#1C1B18] text-[#D4AF6A]'
                        : 'border border-transparent text-[#A09A8E] hover:text-[#F4F1EA]'
                    }`}
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Crossfade (0-12s) */}
          <div className="flex flex-col justify-between gap-3 py-3 sm:flex-row sm:items-center">
            <div className="min-w-0">
              <p className="text-sm font-medium text-[#F4F1EA]">Crossfade</p>
              <p className="text-xs text-[#A09A8E]">
                Smoothly blend the end of one track into the next (0–12s)
              </p>
            </div>
            <div className="flex items-center gap-3 sm:w-64">
              <input
                type="range"
                aria-label="Crossfade duration in seconds"
                min={0}
                max={12}
                step={1}
                value={crossfadeSecs}
                onChange={(e) => void setCrossfade(Number(e.target.value))}
                style={{
                  background: `linear-gradient(to right, #D4AF6A ${(crossfadeSecs / 12) * 100}%, rgba(244, 241, 234, 0.14) ${(crossfadeSecs / 12) * 100}%)`,
                }}
                className="vesper-range h-[3px] flex-1 rounded-full"
              />
              <span className="w-10 text-right text-xs font-medium tabular-nums text-[#D4AF6A]">
                {crossfadeSecs === 0 ? 'Off' : `${crossfadeSecs}s`}
              </span>
            </div>
          </div>

          <ToggleRow
            label="Skip silence"
            description="Trim silent intros, outros, and quiet gaps during playback"
            checked={skipSilence}
            onChange={(next) => void setSkipSilence(next)}
          />

          <ToggleRow
            label="SponsorBlock auto-skip"
            description="Automatically skip non-music intros, sponsors, and intermissions on YouTube streams"
            checked={sponsorblockEnabled}
            onChange={(next) => void setSponsorblockEnabled(next)}
          />

          <ToggleRow
            label="Auto-skip on error"
            description="Advance to the next queued track if a stream fails to resolve or decode"
            checked={autoSkipOnError}
            onChange={(next) => void setAutoSkipOnError(next)}
          />

          <ToggleRow
            label="Data Saver"
            description="Constrain streaming bitrate and prefetching to reduce mobile and metered data usage"
            checked={dataSaver}
            onChange={(next) => void setDataSaver(next)}
          />

          <ToggleRow
            label="Pause when muted"
            description="Automatically pause playback when system or player volume is muted"
            checked={pauseOnMute}
            onChange={(next) => void setPauseOnMute(next)}
          />

          <ToggleRow
            label="Resume on Bluetooth (Android)"
            description="Resume playback when a trusted Bluetooth audio output reconnects"
            checked={resumeOnBluetooth}
            onChange={(next) => void setResumeOnBluetooth(next)}
          />

          {/* Audio Output Device selector */}
          <div className="flex flex-col justify-between gap-3 py-3 sm:flex-row sm:items-center">
            <div className="min-w-0">
              <p className="text-sm font-medium text-[#F4F1EA]">
                Audio output device
              </p>
              <p className="text-xs text-[#A09A8E]">
                Route audio to a specific speaker, DAC, or Bluetooth output
              </p>
            </div>
            <div className="flex items-center gap-2">
              <select
                aria-label="Audio output device"
                disabled={!inTauri}
                value={
                  audioDevices.find((d) => d.isActive && !d.isDefault)?.id ?? ''
                }
                onChange={(e) =>
                  void selectAudioOutputDevice(e.target.value || null)
                }
                className="min-h-[38px] max-w-[220px] rounded-full border border-[rgba(244,241,234,0.08)] bg-[#0E0D0B] px-3 py-1.5 text-xs font-medium text-[#F4F1EA] outline-none focus:border-[rgba(212,175,106,0.5)] disabled:opacity-45"
              >
                <option value="">System default</option>
                {audioDevices.map((device) => (
                  <option key={device.id} value={device.id}>
                    {device.name} ({device.kind})
                  </option>
                ))}
              </select>
              <button
                type="button"
                aria-label="Refresh audio output devices"
                disabled={!inTauri || devicesLoading}
                onClick={() => {
                  setDevicesLoading(true);
                  void loadAudioOutputDevices().finally(() =>
                    setDevicesLoading(false),
                  );
                }}
                className="flex h-[38px] w-[38px] shrink-0 items-center justify-center rounded-[var(--r-row)] border border-[rgba(244,241,234,0.08)] bg-[#0E0D0B] text-[#A09A8E] transition-colors hover:bg-[#1C1B18] hover:text-[#F4F1EA] disabled:opacity-45"
              >
                <RefreshCw
                  className={`h-4 w-4 ${devicesLoading ? 'animate-spin' : ''}`}
                  strokeWidth={1.5}
                />
              </button>
            </div>
          </div>

          {/* Playback Logs button */}
          <div className="flex flex-col justify-between gap-3 pt-3 sm:flex-row sm:items-center">
            <div className="min-w-0">
              <p className="text-sm font-medium text-[#F4F1EA]">
                Playback diagnostics
              </p>
              <p className="text-xs text-[#A09A8E]">
                Inspect recent resolver, stream, and audio engine log entries
              </p>
            </div>
            <button
              type="button"
              onClick={() => setLogsOpen(true)}
              className="inline-flex min-h-[38px] shrink-0 items-center gap-2 rounded-full border border-[rgba(244,241,234,0.08)] bg-[#0E0D0B] px-3.5 py-1.5 text-xs font-medium text-[#F4F1EA] transition-colors hover:bg-[#1C1B18]"
            >
              <ScrollText className="h-4 w-4 text-[#D4AF6A]" strokeWidth={1.5} />
              <span>Open playback logs</span>
            </button>
          </div>
        </div>
      </section>

      {/* 2. High-bitrate source (extension) */}
      <section className="space-y-4 rounded-[var(--r-card)] border border-[rgba(244,241,234,0.08)] bg-[#131210] p-4 md:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Radio className="h-4 w-4 text-[#D4AF6A]" strokeWidth={1.5} />
            <h2 className="text-base font-semibold text-[#F4F1EA]">
              High-bitrate source (extension)
            </h2>
          </div>
          <span className="rounded-[4px] border border-[rgba(212,175,106,0.36)] bg-[#1C1B18] px-2 py-0.5 text-[11px] font-medium tabular-nums text-[#D4AF6A]">
            {extensionConfig.preferLossless ? 'FLAC / 320 kbps' : '320 kbps'}
          </span>
        </div>

        {/* Step-by-step Cloudflare Workers guide */}
        <div className="rounded-[var(--r-row)] border border-[rgba(244,241,234,0.08)] bg-[#0E0D0B] p-4 space-y-2.5">
          <p className="text-xs font-medium text-[#F4F1EA]">
            Cloudflare Workers setup guide
          </p>
          <ol className="list-decimal space-y-2 pl-4 text-xs leading-relaxed text-[#A09A8E]">
            <li>
              Clone or open{' '}
              <code className="rounded-[4px] bg-[#1C1B18] px-1.5 py-0.5 font-mono text-[11px] text-[#F4F1EA]">
                github.com/EchoMusicApp/saavn-extension
              </code>
              {' '}(build:{' '}
              <code className="rounded-[4px] bg-[#1C1B18] px-1.5 py-0.5 font-mono text-[11px] text-[#D4AF6A]">
                npm run check &amp;&amp; npm run test:echo
              </code>
              , deploy:{' '}
              <code className="rounded-[4px] bg-[#1C1B18] px-1.5 py-0.5 font-mono text-[11px] text-[#D4AF6A]">
                npx wrangler deploy
              </code>
              ).
            </li>
            <li>
              Copy only the deployed{' '}
              <code className="rounded-[4px] bg-[#1C1B18] px-1.5 py-0.5 font-mono text-[11px] text-[#F4F1EA]">
                *.workers.dev
              </code>{' '}
              base URL (do not add{' '}
              <code className="rounded-[4px] bg-[#1C1B18] px-1.5 py-0.5 font-mono text-[11px] text-[#F4F1EA]">
                /search
              </code>{' '}
              or{' '}
              <code className="rounded-[4px] bg-[#1C1B18] px-1.5 py-0.5 font-mono text-[11px] text-[#F4F1EA]">
                /stream
              </code>
              ).
            </li>
            <li>
              Paste below, optionally name it, press <strong className="font-medium text-[#F4F1EA]">Add</strong>, optionally <strong className="font-medium text-[#F4F1EA]">Test</strong>, and enable <strong className="font-medium text-[#F4F1EA]">&ldquo;Try my extension server first&rdquo;</strong> (automatically falls back to YouTube if there is no match).
            </li>
          </ol>
          <p className="pt-1 text-[11px] text-[#6D685E]">
            Note: This is an unofficial third-party community source; deploy and operate your own worker responsibly.
          </p>
        </div>

        <div className="divide-y divide-[rgba(244,241,234,0.08)] border-y border-[rgba(244,241,234,0.08)]">
          <ToggleRow
            label="Try my extension server first"
            description="Query enabled extension servers for 320 kbps audio before falling back to YouTube"
            checked={extensionConfig.preferFirst}
            onChange={(next) => void setExtensionPreferFirst(next)}
          />
          <ToggleRow
            label="Prefer Lossless / Hi-Res (FLAC / ALAC)"
            description="Request lossless FLAC or ALAC streams from compatible extension servers when available"
            checked={extensionConfig.preferLossless}
            onChange={(next) => void setExtensionPreferLossless(next)}
          />
        </div>

        <form
          onSubmit={(e) => void handleAddExtensionServer(e)}
          className="space-y-3"
        >
          <div className="grid gap-2.5 sm:grid-cols-[0.9fr_1.6fr]">
            <input
              type="text"
              value={extNameInput}
              onChange={(e) => setExtNameInput(e.target.value)}
              placeholder="Name (optional, e.g. Personal Worker)"
              className="min-h-[42px] w-full rounded-full border border-[rgba(244,241,234,0.08)] bg-[#0E0D0B] px-3 py-2 text-sm text-[#F4F1EA] placeholder:text-[#6D685E] outline-none focus:border-[rgba(212,175,106,0.5)]"
            />
            <input
              type="url"
              value={extUrlInput}
              onChange={(e) => setExtUrlInput(e.target.value)}
              placeholder="https://your-worker.username.workers.dev"
              className="min-h-[42px] w-full rounded-full border border-[rgba(244,241,234,0.08)] bg-[#0E0D0B] px-3 py-2 text-sm text-[#F4F1EA] placeholder:text-[#6D685E] outline-none focus:border-[rgba(212,175,106,0.5)]"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="submit"
              disabled={!inTauri || !extUrlInput.trim() || busy}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-full bg-[#D4AF6A] px-4 py-2 text-xs font-semibold text-[#14110A] transition-colors hover:bg-[#E0BD7C] disabled:opacity-40"
            >
              <Plus className="h-3.5 w-3.5" strokeWidth={1.5} />
              <span>Add</span>
            </button>

            <button
              type="button"
              disabled={!inTauri || !extUrlInput.trim() || extTesting}
              onClick={() => void handleTestInputServer()}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-full border border-[rgba(244,241,234,0.1)] bg-[#1C1B18] px-4 py-2 text-xs font-medium text-[#F4F1EA] transition-colors hover:bg-[#24221E] disabled:opacity-40"
            >
              {extTesting && (
                <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.5} />
              )}
              <span>Test</span>
            </button>
          </div>
        </form>

        {extTestResult && (
          <div
            className={`rounded-full border px-3.5 py-2.5 text-xs ${
              extTestResult.ok
                ? 'border-[rgba(127,182,133,0.35)] bg-[rgba(127,182,133,0.08)] text-[#F4F1EA]'
                : 'border-[rgba(217,107,107,0.35)] bg-[rgba(217,107,107,0.08)] text-[#D96B6B]'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium">{extTestResult.message}</span>
              <span className="tabular-nums text-[#A09A8E]">
                {extTestResult.latencyMs} ms
                {extTestResult.sampleBitrateKbps
                  ? ` · ${extTestResult.sampleBitrateKbps} kbps`
                  : ''}
              </span>
            </div>
          </div>
        )}

        {extensionConfig.servers.length > 0 && (
          <ul className="space-y-2">
            {extensionConfig.servers.map((server) => (
              <li
                key={server.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--r-row)] border border-[rgba(244,241,234,0.08)] bg-[#0E0D0B] px-3.5 py-2.5"
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-[#F4F1EA]">
                    {server.name}
                  </p>
                  <p className="truncate font-mono text-xs text-[#A09A8E]">
                    {server.baseUrl}
                  </p>
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  <button
                    type="button"
                    disabled={!inTauri || testingServerId === server.id}
                    onClick={() =>
                      void handleTestSavedServer(server.id, server.baseUrl)
                    }
                    className="inline-flex h-8 items-center gap-1.5 rounded-[6px] border border-[rgba(244,241,234,0.08)] bg-[#1C1B18] px-2.5 text-xs font-medium text-[#F4F1EA] transition-colors hover:bg-[#24221E] disabled:opacity-40"
                  >
                    {testingServerId === server.id && (
                      <Loader2 className="h-3 w-3 animate-spin" strokeWidth={1.5} />
                    )}
                    <span>Test</span>
                  </button>
                  <button
                    type="button"
                    aria-label={`Remove ${server.name}`}
                    disabled={!inTauri || busy}
                    onClick={() => void removeExtensionServer(server.id)}
                    className="flex h-8 w-8 items-center justify-center rounded-[6px] border border-[rgba(244,241,234,0.08)] bg-[#131210] text-[#A09A8E] transition-colors hover:text-[#D96B6B] disabled:opacity-40"
                  >
                    <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* 3. Android & System Tools */}
      <section className="space-y-4 rounded-[var(--r-card)] border border-[rgba(244,241,234,0.08)] bg-[#131210] p-4 md:p-5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Sliders className="h-4 w-4 text-[#D4AF6A]" strokeWidth={1.5} />
            <h2 className="text-base font-semibold text-[#F4F1EA]">
              System tools
            </h2>
          </div>
          {!isAndroid && (
            <span className="rounded-[4px] border border-[rgba(244,241,234,0.08)] bg-[#1C1B18] px-2 py-0.5 text-[11px] text-[#A09A8E]">
              Desktop mode
            </span>
          )}
        </div>

        <div className={`grid gap-3 ${isAndroid ? 'sm:grid-cols-2' : ''}`}>
          <div className="flex flex-col justify-between gap-3 rounded-[var(--r-row)] border border-[rgba(244,241,234,0.08)] bg-[#0E0D0B] p-3.5">
            <div>
              <p className="text-sm font-medium text-[#F4F1EA]">
                {isAndroid ? 'System equalizer' : 'Desktop equalizer'}
              </p>
              <p className="mt-0.5 text-xs text-[#A09A8E]">
                {isAndroid
                  ? 'Launch Android system audio effects and equalizer'
                  : 'Open the 5-band live equalizer and presets'}
              </p>
            </div>
            <button
              type="button"
              disabled={!inTauri || busy}
              onClick={() => {
                if (isAndroid) {
                  void openEqualizer();
                } else {
                  setEqOpen(true);
                }
              }}
              className="inline-flex min-h-[40px] items-center justify-center gap-2 rounded-full border border-[rgba(244,241,234,0.08)] bg-[#1C1B18] px-3.5 py-2 text-xs font-medium text-[#F4F1EA] transition-colors hover:bg-[#24221E] disabled:cursor-not-allowed disabled:opacity-45"
            >
              <Sliders className="h-4 w-4 text-[#D4AF6A]" strokeWidth={1.5} />
              <span>{isAndroid ? 'Open system equalizer' : 'Open equalizer'}</span>
            </button>
          </div>

          {!isAndroid && (
            <div className="rounded-[var(--r-row)] border border-[rgba(244,241,234,0.08)] bg-[#0E0D0B] px-3.5">
              <ToggleRow
                label="Close to system tray"
                description="Keep Vesper playing in the background tray when closing the window. Use the tray menu to quit."
                checked={closeToTray}
                onChange={(next) => void setCloseToTray(next)}
              />
            </div>
          )}

          {isAndroid && (
            <div className="flex flex-col justify-between gap-3 rounded-[var(--r-row)] border border-[rgba(244,241,234,0.08)] bg-[#0E0D0B] p-3.5">
              <div>
                <p className="text-sm font-medium text-[#F4F1EA]">
                  Battery optimization
                </p>
                <p className="mt-0.5 text-xs text-[#A09A8E]">
                  Allow unrestricted background usage so Android OEM savers do not stop playback when the screen turns off.
                </p>
              </div>
              <button
                type="button"
                disabled={!inTauri || busy}
                onClick={() => void openBatteryOptimization()}
                className="inline-flex min-h-[40px] items-center justify-center gap-2 rounded-full border border-[rgba(244,241,234,0.08)] bg-[#1C1B18] px-3.5 py-2 text-xs font-medium text-[#F4F1EA] transition-colors hover:bg-[#24221E] disabled:cursor-not-allowed disabled:opacity-45"
              >
                <BatteryCharging className="h-4 w-4 text-[#D4AF6A]" strokeWidth={1.5} />
                <span>Disable battery optimization</span>
              </button>
            </div>
          )}
        </div>

        <div className="flex flex-col justify-between gap-3 rounded-[var(--r-row)] border border-[rgba(244,241,234,0.08)] bg-[#0E0D0B] p-3.5 sm:flex-row sm:items-center">
          <div className="min-w-0">
            <p className="text-sm font-medium text-[#F4F1EA]">
              yt-dlp fallback engine
            </p>
            <p className="text-xs text-[#A09A8E]">
              {isAndroid
                ? 'Update the embedded Android yt-dlp extractor for reliable stream resolution'
                : 'Download or update the standalone yt-dlp fallback binary'}
            </p>
            {ytdlpStatus && (
              <p className="mt-1 font-mono text-xs text-[#D4AF6A]">
                {ytdlpStatus}
              </p>
            )}
          </div>
          <button
            type="button"
            disabled={!inTauri || busy}
            onClick={() => void updateYtDlp()}
            className="inline-flex min-h-[40px] shrink-0 items-center justify-center gap-2 rounded-full border border-[rgba(244,241,234,0.08)] bg-[#1C1B18] px-4 py-2 text-xs font-medium text-[#F4F1EA] transition-colors hover:bg-[#24221E] disabled:cursor-not-allowed disabled:opacity-45"
          >
            <RefreshCw
              className={`h-4 w-4 ${busy ? 'animate-spin' : ''}`}
              strokeWidth={1.5}
            />
            <span>Update yt-dlp</span>
          </button>
        </div>
      </section>

      {/* 4. YouTube Music Account */}
      <section className="space-y-4 rounded-[var(--r-card)] border border-[rgba(244,241,234,0.08)] bg-[#131210] p-4 md:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-[#D4AF6A]" strokeWidth={1.5} />
            <h2 className="text-base font-semibold text-[#F4F1EA]">
              YouTube Music account
            </h2>
          </div>
          <span
            className={`inline-flex items-center gap-1.5 rounded-[4px] border px-2 py-0.5 text-xs font-medium ${
              hasYtmusicCookie
                ? 'border-[rgba(127,182,133,0.35)] bg-[rgba(127,182,133,0.1)] text-[#7FB685]'
                : 'border-[rgba(244,241,234,0.08)] bg-[#1C1B18] text-[#A09A8E]'
            }`}
          >
            {hasYtmusicCookie && <CheckCircle2 className="h-3.5 w-3.5" strokeWidth={1.5} />}
            <span>{hasYtmusicCookie ? 'Signed in' : 'Anonymous mode'}</span>
          </span>
        </div>

        <p className="text-xs text-[#A09A8E]">
          Sign in to fetch personal YouTube Music playlists for offline download and reduce bot-check interruptions.
        </p>

        <div className="flex flex-wrap gap-2">
          {!hasYtmusicCookie ? (
            <button
              type="button"
              disabled={!inTauri || busy}
              onClick={() => void handleSignIn()}
              className="inline-flex min-h-[40px] items-center justify-center gap-2 rounded-full bg-[#D4AF6A] px-4 py-2 text-xs font-semibold text-[#14110A] transition-colors hover:bg-[#E0BD7C] disabled:opacity-45"
            >
              <LogIn className="h-4 w-4" strokeWidth={1.5} />
              <span>Sign in to YouTube Music</span>
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={() => setActiveTab('library')}
                className="inline-flex min-h-[40px] items-center justify-center gap-2 rounded-full bg-[#D4AF6A] px-4 py-2 text-xs font-semibold text-[#14110A] transition-colors hover:bg-[#E0BD7C]"
              >
                <ListMusic className="h-4 w-4" strokeWidth={1.5} />
                <span>Browse YouTube playlists</span>
              </button>
              <button
                type="button"
                disabled={!inTauri || busy}
                onClick={() => void handleClearCookie()}
                className="inline-flex min-h-[40px] items-center justify-center gap-2 rounded-full border border-[rgba(217,107,107,0.35)] bg-[rgba(217,107,107,0.1)] px-4 py-2 text-xs font-medium text-[#D96B6B] transition-colors hover:bg-[rgba(217,107,107,0.18)] disabled:opacity-40"
              >
                <LogOut className="h-4 w-4" strokeWidth={1.5} />
                <span>Sign out</span>
              </button>
            </>
          )}
        </div>

        <form
          onSubmit={(e) => void handleSaveCookie(e)}
          className="space-y-2"
        >
          <p className="text-[11px] font-medium text-[#6D685E]">
            Or paste Cookie header manually
          </p>
          <div className="flex flex-col gap-2 sm:flex-row">
            <div className="relative flex-1">
              <input
                type={showCookie ? 'text' : 'password'}
                value={cookieInput}
                onChange={(e) => setCookieInput(e.target.value)}
                placeholder="Paste YouTube Music Cookie header"
                className="min-h-[42px] w-full rounded-full border border-[rgba(244,241,234,0.08)] bg-[#0E0D0B] py-2 pl-3.5 pr-11 text-sm text-[#F4F1EA] placeholder:text-[#6D685E] outline-none focus:border-[rgba(212,175,106,0.5)]"
              />
              <button
                type="button"
                aria-label={showCookie ? 'Hide cookie' : 'Show cookie'}
                onClick={() => setShowCookie((prev) => !prev)}
                className="absolute right-1.5 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-[6px] text-[#A09A8E] hover:bg-[#1C1B18] hover:text-[#F4F1EA]"
              >
                {showCookie ? (
                  <EyeOff className="h-4 w-4" strokeWidth={1.5} />
                ) : (
                  <Eye className="h-4 w-4" strokeWidth={1.5} />
                )}
              </button>
            </div>

            <button
              type="submit"
              disabled={!inTauri || !cookieInput.trim() || busy}
              className="min-h-[42px] rounded-full border border-[rgba(244,241,234,0.1)] bg-[#1C1B18] px-4 py-2 text-xs font-semibold text-[#F4F1EA] transition-colors hover:bg-[#24221E] disabled:opacity-40"
            >
              Save cookie
            </button>

            {hasYtmusicCookie && (
              <button
                type="button"
                disabled={!inTauri || busy}
                onClick={() => void handleClearCookie()}
                className="min-h-[42px] rounded-full border border-[rgba(217,107,107,0.35)] bg-[rgba(217,107,107,0.1)] px-4 py-2 text-xs font-medium text-[#D96B6B] transition-colors hover:bg-[rgba(217,107,107,0.18)] disabled:opacity-40"
              >
                Clear cookie
              </button>
            )}
          </div>
        </form>
      </section>

      {/* 5. Cloud Sync (Private GitHub Gist) */}
      <section className="space-y-4 rounded-[var(--r-card)] border border-[rgba(244,241,234,0.08)] bg-[#131210] p-4 md:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[rgba(244,241,234,0.08)] bg-[#1C1B18] text-[#D4AF6A]">
              <Cloud className="h-5 w-5" strokeWidth={1.5} />
            </div>
            <div>
              <h2 className="text-base font-semibold text-[#F4F1EA]">
                Cloud sync across devices
              </h2>
              <p className="text-xs text-[#A09A8E]">
                Sync playlists, liked songs, settings, extension servers, and downloads via private GitHub Gist
              </p>
            </div>
          </div>

          <span
            className={`rounded-[4px] border px-2.5 py-1 text-[11px] font-medium ${
              syncStatus.configured
                ? 'border-[rgba(127,182,133,0.35)] bg-[rgba(127,182,133,0.1)] text-[#7FB685]'
                : 'border-[rgba(244,241,234,0.08)] bg-[#0E0D0B] text-[#A09A8E]'
            }`}
          >
            {syncStatus.configured
              ? `Connected (@${syncStatus.githubUser ?? 'github'})`
              : 'Not connected'}
          </span>
        </div>

        {syncStatus.configured ? (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-full border border-[rgba(244,241,234,0.08)] bg-[#0E0D0B] px-3.5 py-2.5 text-xs tabular-nums text-[#A09A8E]">
              <span>
                {syncStatus.syncedPlaylistsCount} playlists ·{' '}
                {syncStatus.syncedDownloadsCount} synced downloads
                {syncStatus.lastSyncedAt
                  ? ` · Last synced ${new Date(syncStatus.lastSyncedAt * 1000).toLocaleString()}`
                  : ''}
              </span>
              {syncStatus.lastError && (
                <span className="text-[#D4A359]">{syncStatus.lastError}</span>
              )}
            </div>

            <div className="grid gap-2.5 sm:grid-cols-2">
              <label className="flex cursor-pointer items-center justify-between rounded-full border border-[rgba(244,241,234,0.08)] bg-[#0E0D0B] px-3.5 py-2.5 text-xs text-[#F4F1EA]">
                <span>Auto-download synced tracks</span>
                <input
                  type="checkbox"
                  checked={syncStatus.syncDownloads}
                  onChange={(e) =>
                    void setSyncOptions(
                      e.target.checked,
                      syncStatus.wifiOnlyDownloads,
                    )
                  }
                  className="h-4 w-4 accent-[#D4AF6A]"
                />
              </label>

              <label className="flex cursor-pointer items-center justify-between rounded-full border border-[rgba(244,241,234,0.08)] bg-[#0E0D0B] px-3.5 py-2.5 text-xs text-[#F4F1EA]">
                <span>Download over Wi-Fi only</span>
                <input
                  type="checkbox"
                  disabled={!syncStatus.syncDownloads}
                  checked={syncStatus.wifiOnlyDownloads}
                  onChange={(e) =>
                    void setSyncOptions(
                      syncStatus.syncDownloads,
                      e.target.checked,
                    )
                  }
                  className="h-4 w-4 accent-[#D4AF6A] disabled:opacity-40"
                />
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={!inTauri || syncing}
                onClick={async () => {
                  const res = await syncNow(false);
                  if (res) {
                    showToast(
                      `Synced (${res.playlistsUpdated} playlist updates, ${res.downloadsQueued} downloads queued)`,
                    );
                  }
                }}
                className="inline-flex min-h-[40px] items-center gap-2 rounded-full bg-[#D4AF6A] px-4 py-2 text-xs font-semibold text-[#14110A] transition-colors hover:bg-[#E0BD7C] disabled:opacity-45"
              >
                {syncing ? (
                  <Loader2 className="h-4 w-4 animate-spin" strokeWidth={1.5} />
                ) : (
                  <RefreshCw className="h-4 w-4" strokeWidth={1.5} />
                )}
                <span>{syncing ? 'Syncing' : 'Sync now'}</span>
              </button>

              <button
                type="button"
                disabled={!inTauri || syncing}
                onClick={() => void disconnectSync()}
                className="min-h-[40px] rounded-full border border-[rgba(217,107,107,0.35)] bg-[rgba(217,107,107,0.1)] px-4 py-2 text-xs font-medium text-[#D96B6B] transition-colors hover:bg-[rgba(217,107,107,0.18)] disabled:opacity-45"
              >
                Disconnect
              </button>
            </div>
          </div>
        ) : (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!syncTokenInput.trim()) {
                return;
              }
              const res = await connectSync(syncTokenInput);
              if (res) {
                setSyncTokenInput('');
                showToast(
                  `Connected to @${res.status.githubUser ?? 'GitHub'} and synced`,
                );
              }
            }}
            className="space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={async () => {
                    const githubTokenUrl =
                      'https://github.com/settings/tokens/new?scopes=gist&description=Vesper+Cloud+Sync';
                    if (inTauri) {
                      try {
                        await openExternalUrl(githubTokenUrl);
                        return;
                      } catch {
                        // Fall back to window.open if OS launcher fails.
                      }
                    }
                    window.open(githubTokenUrl, '_blank', 'noopener,noreferrer');
                  }}
                  className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-[rgba(212,175,106,0.36)] bg-[#1C1B18] px-3 py-1.5 text-xs font-medium text-[#D4AF6A] transition-colors hover:bg-[#24221E]"
                >
                  <span>Open GitHub token page</span>
                  <ExternalLink className="h-3.5 w-3.5" strokeWidth={1.5} />
                </button>

                <button
                  type="button"
                  onClick={() => {
                    const githubTokenUrl =
                      'https://github.com/settings/tokens/new?scopes=gist&description=Vesper+Cloud+Sync';
                    void navigator.clipboard
                      ?.writeText(githubTokenUrl)
                      .then(() => showToast('GitHub token URL copied'))
                      .catch(() => {});
                  }}
                  className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-[rgba(244,241,234,0.08)] bg-[#0E0D0B] px-3 py-1.5 text-xs font-medium text-[#A09A8E] transition-colors hover:bg-[#1C1B18] hover:text-[#F4F1EA]"
                >
                  <Copy className="h-3.5 w-3.5" strokeWidth={1.5} />
                  <span>Copy link</span>
                </button>
              </div>
              <span className="text-[11px] text-[#6D685E]">
                Paste the same token on each device
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-[220px] flex-1">
                <input
                  type={showSyncToken ? 'text' : 'password'}
                  value={syncTokenInput}
                  onChange={(e) => setSyncTokenInput(e.target.value)}
                  placeholder="Paste GitHub Personal Access Token (ghp_...)"
                  className="min-h-[42px] w-full rounded-full border border-[rgba(244,241,234,0.08)] bg-[#0E0D0B] py-2 pl-3.5 pr-11 text-sm text-[#F4F1EA] placeholder:text-[#6D685E] outline-none focus:border-[rgba(212,175,106,0.5)]"
                />
                <button
                  type="button"
                  aria-label={showSyncToken ? 'Hide token' : 'Show token'}
                  onClick={() => setShowSyncToken((prev) => !prev)}
                  className="absolute right-1.5 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-[6px] text-[#A09A8E] hover:bg-[#1C1B18] hover:text-[#F4F1EA]"
                >
                  {showSyncToken ? (
                    <EyeOff className="h-4 w-4" strokeWidth={1.5} />
                  ) : (
                    <Eye className="h-4 w-4" strokeWidth={1.5} />
                  )}
                </button>
              </div>

              <button
                type="submit"
                disabled={!inTauri || !syncTokenInput.trim() || syncing}
                className="min-h-[42px] rounded-full bg-[#D4AF6A] px-4 py-2 text-xs font-semibold text-[#14110A] transition-colors hover:bg-[#E0BD7C] disabled:opacity-40"
              >
                {syncing ? 'Connecting' : 'Connect & sync'}
              </button>
            </div>
          </form>
        )}
      </section>

      {/* 6. Storage & Cache */}
      <section className="space-y-4 rounded-[var(--r-card)] border border-[rgba(244,241,234,0.08)] bg-[#131210] p-4 md:p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[rgba(244,241,234,0.08)] bg-[#1C1B18] text-[#D4AF6A]">
              <HardDrive className="h-5 w-5" strokeWidth={1.5} />
            </div>
            <div>
              <h2 className="text-base font-semibold text-[#F4F1EA]">
                Storage &amp; cache
              </h2>
              <p className="text-xs tabular-nums text-[#A09A8E]">
                {storageStats.downloadedTracks} downloaded ·{' '}
                {cacheStats?.songCacheFiles ??
                  cacheStats?.cachedTracks ??
                  storageStats.cachedTracks}{' '}
                cached ·{' '}
                {formatBytes(storageStats.totalBytes)} downloads
                {cacheStats
                  ? ` · ${formatBytes(cacheStats.songCacheBytes)} song cache`
                  : ''}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {confirmClearStorage ? (
              <>
                <button
                  type="button"
                  onClick={() => {
                    void clearAllDownloads();
                    setConfirmClearStorage(false);
                  }}
                  className="min-h-[40px] rounded-full bg-[#D96B6B] px-4 py-2 text-xs font-semibold text-[#0A0A09] transition-colors hover:opacity-90"
                >
                  Confirm delete all
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmClearStorage(false)}
                  className="min-h-[40px] rounded-full border border-[rgba(244,241,234,0.08)] bg-[#1C1B18] px-3.5 py-2 text-xs text-[#F4F1EA]"
                >
                  Cancel
                </button>
              </>
            ) : (
              <button
                type="button"
                disabled={
                  storageStats.totalBytes === 0 &&
                  storageStats.downloadedTracks === 0
                }
                onClick={() => setConfirmClearStorage(true)}
                className="inline-flex min-h-[40px] items-center gap-2 rounded-full border border-[rgba(217,107,107,0.35)] bg-[rgba(217,107,107,0.1)] px-4 py-2 text-xs font-medium text-[#D96B6B] transition-colors hover:bg-[rgba(217,107,107,0.18)] disabled:opacity-40"
              >
                <Trash2 className="h-4 w-4" strokeWidth={1.5} />
                <span>Clear all downloads</span>
              </button>
            )}
          </div>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            const songMb = Number(songLimitInput) || songCacheLimitMb;
            const imageMb = Number(imageLimitInput) || imageCacheLimitMb;
            void updateCacheLimits(songMb, imageMb).then(() => {
              showToast('Cache limits updated');
            });
          }}
          className="grid gap-3 border-t border-[rgba(244,241,234,0.08)] pt-4 sm:grid-cols-2"
        >
          <div className="space-y-2 rounded-[var(--r-row)] border border-[rgba(244,241,234,0.08)] bg-[#0E0D0B] p-3.5">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="song-cache-limit"
                className="text-xs font-medium text-[#F4F1EA]"
              >
                Song cache limit (MB)
              </label>
              <span className="text-[11px] tabular-nums text-[#6D685E]">
                {cacheStats ? formatBytes(cacheStats.songCacheBytes) : '—'}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <input
                id="song-cache-limit"
                type="number"
                min={32}
                max={10240}
                value={songLimitInput}
                onChange={(e) => setSongLimitInput(e.target.value)}
                className="min-h-[38px] w-full rounded-full border border-[rgba(244,241,234,0.08)] bg-[#131210] px-3 py-1.5 text-xs tabular-nums text-[#F4F1EA] outline-none focus:border-[rgba(212,175,106,0.5)]"
              />
              <button
                type="button"
                disabled={!inTauri || busy}
                onClick={() =>
                  void clearSongCache().then(() =>
                    showToast('Song cache cleared'),
                  )
                }
                className="min-h-[38px] shrink-0 rounded-full border border-[rgba(244,241,234,0.08)] bg-[#1C1B18] px-3 py-1.5 text-xs font-medium text-[#F4F1EA] transition-colors hover:bg-[#24221E] disabled:opacity-40"
              >
                Clear song cache
              </button>
            </div>
          </div>

          <div className="space-y-2 rounded-[var(--r-row)] border border-[rgba(244,241,234,0.08)] bg-[#0E0D0B] p-3.5">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="image-cache-limit"
                className="text-xs font-medium text-[#F4F1EA]"
              >
                Image cache limit (MB)
              </label>
              <span className="text-[11px] tabular-nums text-[#6D685E]">
                {typeof cacheStats?.imageCacheBytes === 'number'
                  ? formatBytes(cacheStats.imageCacheBytes)
                  : `Max ${imageCacheLimitMb} MB`}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <input
                id="image-cache-limit"
                type="number"
                min={16}
                max={2048}
                value={imageLimitInput}
                onChange={(e) => setImageLimitInput(e.target.value)}
                className="min-h-[38px] w-full rounded-full border border-[rgba(244,241,234,0.08)] bg-[#131210] px-3 py-1.5 text-xs tabular-nums text-[#F4F1EA] outline-none focus:border-[rgba(212,175,106,0.5)]"
              />
              <button
                type="button"
                onClick={() =>
                  void clearImageCache()
                    .then(() => queryClient.invalidateQueries())
                    .then(() => showToast('Image cache cleared'))
                }
                className="min-h-[38px] shrink-0 rounded-full border border-[rgba(244,241,234,0.08)] bg-[#1C1B18] px-3 py-1.5 text-xs font-medium text-[#F4F1EA] transition-colors hover:bg-[#24221E]"
              >
                Clear image cache
              </button>
            </div>
          </div>

          <div className="flex justify-end sm:col-span-2">
            <button
              type="submit"
              className="min-h-[38px] rounded-full bg-[#D4AF6A] px-4 py-1.5 text-xs font-semibold text-[#14110A] transition-colors hover:bg-[#E0BD7C]"
            >
              Save cache limits
            </button>
          </div>
        </form>
      </section>

      {/* Content & Discovery Filters */}
      <section className="space-y-4 rounded-[var(--r-card)] border border-[rgba(244,241,234,0.08)] bg-[#131210] p-4 md:p-5">
        <div className="flex items-center gap-2">
          <Filter className="h-4 w-4 text-[#D4AF6A]" strokeWidth={1.5} />
          <h2 className="text-base font-semibold text-[#F4F1EA]">
            Content &amp; discovery filters
          </h2>
        </div>

        <div className="divide-y divide-[rgba(244,241,234,0.08)]">
          <ToggleRow
            label="Hide explicit tracks"
            description="Filter out songs marked as explicit across Home, Search, and Library"
            checked={hideExplicit}
            onChange={(next) => void setHideExplicit(next)}
          />
          <ToggleRow
            label="Hide video songs"
            description="Hide music video, lyric video, and long video uploads from track lists"
            checked={hideVideoSongs}
            onChange={(next) => void setHideVideoSongs(next)}
          />
          <ToggleRow
            label="Hide YouTube Shorts"
            description="Hide short-form clips up to 65 seconds from feeds and search results"
            checked={hideShorts}
            onChange={(next) => void setHideShorts(next)}
          />
        </div>

        <div className="grid gap-4 border-t border-[rgba(244,241,234,0.08)] pt-4 sm:grid-cols-2">
          <div className="space-y-2">
            <p className="text-xs font-medium text-[#F4F1EA]">
              Blocked artists ({blockedArtists.length})
            </p>
            {blockedArtists.length === 0 ? (
              <p className="rounded-[var(--r-row)] border border-dashed border-[rgba(244,241,234,0.1)] bg-[#0E0D0B] px-3 py-3 text-xs text-[#6D685E]">
                No blocked artists. Use the track menu to block an artist.
              </p>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {blockedArtists.map((artist) => (
                  <span
                    key={artist}
                    className="inline-flex items-center gap-1.5 rounded-[6px] border border-[rgba(244,241,234,0.1)] bg-[#0E0D0B] px-2.5 py-1 text-xs text-[#F4F1EA]"
                  >
                    <span>{artist}</span>
                    <button
                      type="button"
                      aria-label={`Unblock ${artist}`}
                      onClick={() => void unblockArtist(artist)}
                      className="rounded-[4px] p-0.5 text-[#A09A8E] hover:bg-[#1C1B18] hover:text-[#F4F1EA]"
                    >
                      <X className="h-3 w-3" strokeWidth={1.5} />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>

          <div className="space-y-2">
            <p className="text-xs font-medium text-[#F4F1EA]">
              Disliked songs ({dislikedTracks.length})
            </p>
            {dislikedTracks.length === 0 ? (
              <p className="rounded-[var(--r-row)] border border-dashed border-[rgba(244,241,234,0.1)] bg-[#0E0D0B] px-3 py-3 text-xs text-[#6D685E]">
                No disliked tracks. Use the track menu to dislike a song.
              </p>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {dislikedTracks.map((key) => {
                  const sep = key.indexOf(':');
                  const pluginId = sep >= 0 ? key.slice(0, sep) : 'ytmusic';
                  const id = sep >= 0 ? key.slice(sep + 1) : key;
                  const known = [...likedTracks, ...history].find(
                    (t) => mediaKey(t.pluginId, t.id) === key,
                  );
                  const label = known
                    ? `${known.title} — ${known.artists[0] ?? ''}`
                    : key;
                  return (
                    <span
                      key={key}
                      className="inline-flex max-w-full items-center gap-1.5 rounded-[6px] border border-[rgba(244,241,234,0.1)] bg-[#0E0D0B] px-2.5 py-1 text-xs text-[#F4F1EA]"
                    >
                      <span className="truncate">{label}</span>
                      <button
                        type="button"
                        aria-label={`Remove dislike for ${label}`}
                        onClick={() =>
                          void toggleDislikeTrack(
                            known ?? {
                              id,
                              pluginId,
                              title: label,
                              artists: [],
                              durationMs: 0,
                            },
                          )
                        }
                        className="shrink-0 rounded-[4px] p-0.5 text-[#A09A8E] hover:bg-[#1C1B18] hover:text-[#F4F1EA]"
                      >
                        <X className="h-3 w-3" strokeWidth={1.5} />
                      </button>
                    </span>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Discord Rich Presence (Desktop) */}
      {!isAndroid && (
        <section className="space-y-4 rounded-[var(--r-card)] border border-[rgba(244,241,234,0.08)] bg-[#131210] p-4 md:p-5">
          <div className="flex items-center gap-2">
            <MessageSquare className="h-4 w-4 text-[#D4AF6A]" strokeWidth={1.5} />
            <h2 className="text-base font-semibold text-[#F4F1EA]">
              Discord Rich Presence
            </h2>
          </div>

          <div className="divide-y divide-[rgba(244,241,234,0.08)]">
            <ToggleRow
              label="Share now playing status on Discord"
              description="Display your active track, elapsed timestamp, or 'In Vesper' idle status on Discord"
              checked={discordRpcEnabled}
              onChange={(next) =>
                void setDiscordRpc(next, discordAppIdInput.trim())
              }
            />

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void setDiscordRpc(discordRpcEnabled, discordAppIdInput.trim()).then(
                  () => showToast('Discord Rich Presence settings saved'),
                );
              }}
              className="space-y-2 pt-3"
            >
              <label
                htmlFor="discord-app-id"
                className="block text-xs font-medium text-[#F4F1EA]"
              >
                Custom Discord Application ID (optional)
              </label>
              <div className="flex flex-col gap-2 sm:flex-row">
                <input
                  id="discord-app-id"
                  type="text"
                  value={discordAppIdInput}
                  onChange={(e) => setDiscordAppIdInput(e.target.value)}
                  placeholder="Default: 1579132044141662360 (leave blank for built-in Vesper)"
                  className="min-h-[40px] flex-1 rounded-full border border-[rgba(244,241,234,0.08)] bg-[#0E0D0B] px-3.5 py-2 font-mono text-xs text-[#F4F1EA] placeholder:text-[#6D685E] outline-none focus:border-[rgba(212,175,106,0.5)]"
                />
                <button
                  type="submit"
                  className="min-h-[40px] shrink-0 rounded-full border border-[rgba(244,241,234,0.08)] bg-[#1C1B18] px-4 py-2 text-xs font-medium text-[#F4F1EA] transition-colors hover:bg-[#24221E]"
                >
                  Save ID
                </button>
              </div>
            </form>
          </div>
        </section>
      )}

      {/* Remote Control (Desktop, device-local) */}
      {!isAndroid && <RemoteControlSection />}
      {isAndroid && <RemotePhoneSection />}

      {/* 7. Library Backup & Restore (JSON) */}
      <section className="space-y-4 rounded-[var(--r-card)] border border-[rgba(244,241,234,0.08)] bg-[#131210] p-4 md:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[rgba(244,241,234,0.08)] bg-[#1C1B18] text-[#D4AF6A]">
              {offlineMode ? (
                <WifiOff className="h-5 w-5" strokeWidth={1.5} />
              ) : (
                <FileJson className="h-5 w-5" strokeWidth={1.5} />
              )}
            </div>
            <div>
              <h2 className="text-base font-semibold text-[#F4F1EA]">
                Playlists &amp; likes backup
              </h2>
              <p className="text-xs text-[#A09A8E]">
                Export or restore local playlists and liked songs as JSON across devices
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!inTauri || backupBusy || importingFolder}
              onClick={() => void handleImportAudioFolder()}
              className="inline-flex min-h-[40px] items-center gap-2 rounded-full border border-[rgba(212,175,106,0.36)] bg-[#1C1B18] px-3.5 py-2 text-xs font-medium text-[#D4AF6A] transition-colors hover:bg-[#24221E] disabled:opacity-40"
            >
              <FolderPlus className="h-4 w-4" strokeWidth={1.5} />
              <span>
                {importingFolder ? 'Importing folder' : 'Import audio folder'}
              </span>
            </button>
            <button
              type="button"
              disabled={!inTauri || backupBusy}
              onClick={() => void handleExportBackup()}
              className="inline-flex min-h-[40px] items-center gap-2 rounded-full bg-[#D4AF6A] px-4 py-2 text-xs font-semibold text-[#14110A] transition-colors hover:bg-[#E0BD7C] disabled:opacity-40"
            >
              <Download className="h-4 w-4" strokeWidth={1.5} />
              <span>Export JSON</span>
            </button>

            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              onChange={(e) => void handleImportFile(e)}
              className="hidden"
            />
            <button
              type="button"
              disabled={!inTauri || backupBusy}
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex min-h-[40px] items-center gap-2 rounded-full border border-[rgba(244,241,234,0.08)] bg-[#0E0D0B] px-3.5 py-2 text-xs font-medium text-[#F4F1EA] transition-colors hover:bg-[#1C1B18] disabled:opacity-40"
            >
              <Upload className="h-4 w-4" strokeWidth={1.5} />
              <span>Import file</span>
            </button>

            <button
              type="button"
              onClick={() => setShowImportPaste((prev) => !prev)}
              className="inline-flex min-h-[40px] items-center gap-2 rounded-full border border-[rgba(244,241,234,0.08)] bg-[#0E0D0B] px-3.5 py-2 text-xs font-medium text-[#A09A8E] transition-colors hover:bg-[#1C1B18] hover:text-[#F4F1EA]"
            >
              <span>{showImportPaste ? 'Hide paste' : 'Paste JSON'}</span>
            </button>
          </div>
        </div>

        {showImportPaste && (
          <div className="space-y-2 rounded-[var(--r-row)] border border-[rgba(244,241,234,0.08)] bg-[#0E0D0B] p-3">
            <textarea
              value={importJsonInput}
              onChange={(e) => setImportJsonInput(e.target.value)}
              rows={5}
              placeholder="Paste exported Vesper backup JSON"
              className="w-full rounded-[6px] border border-[rgba(244,241,234,0.08)] bg-[#131210] p-2.5 font-mono text-xs text-[#F4F1EA] placeholder:text-[#6D685E] outline-none focus:border-[rgba(212,175,106,0.5)]"
            />
            <div className="flex justify-end">
              <button
                type="button"
                disabled={!inTauri || backupBusy || !importJsonInput.trim()}
                onClick={() => void runImportBackup(importJsonInput)}
                className="min-h-[38px] rounded-full bg-[#D4AF6A] px-4 py-2 text-xs font-semibold text-[#14110A] transition-colors hover:bg-[#E0BD7C] disabled:opacity-40"
              >
                Import pasted backup
              </button>
            </div>
          </div>
        )}

        {backupJsonPreview && (
          <div className="space-y-2 rounded-[var(--r-row)] border border-[rgba(244,241,234,0.08)] bg-[#0E0D0B] p-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-[#A09A8E]">
                Exported backup JSON (copied to clipboard)
              </span>
              <button
                type="button"
                onClick={() => setBackupJsonPreview(null)}
                className="text-xs text-[#A09A8E] hover:text-[#F4F1EA]"
              >
                Close
              </button>
            </div>
            <textarea
              readOnly
              value={backupJsonPreview}
              rows={4}
              onFocus={(e) => e.currentTarget.select()}
              className="w-full rounded-[6px] border border-[rgba(244,241,234,0.08)] bg-[#131210] p-2 font-mono text-[11px] text-[#A09A8E] outline-none"
            />
          </div>
        )}
      </section>

      {/* 8. App Updates */}
      <section className="space-y-3 rounded-[var(--r-card)] border border-[rgba(244,241,234,0.08)] bg-[#131210] p-4 md:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[rgba(244,241,234,0.08)] bg-[#1C1B18] text-[#D4AF6A]">
              <ArrowUpCircle className="h-5 w-5" strokeWidth={1.5} />
            </div>
            <div>
              <h2 className="text-base font-semibold text-[#F4F1EA]">
                App updates
              </h2>
              <p className="text-xs tabular-nums text-[#A09A8E]">
                Current: v{updateInfo?.currentVersion ?? '0.1.0'} ·{' '}
                {updateStatusMessage ??
                  'Automatic updates across Android, Linux, and Windows'}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!inTauri || updateChecking || updateInstalling}
              onClick={() => void checkForUpdates(false)}
              className="inline-flex min-h-[40px] items-center gap-2 rounded-full border border-[rgba(244,241,234,0.08)] bg-[#0E0D0B] px-3.5 py-2 text-xs font-medium text-[#F4F1EA] transition-colors hover:bg-[#1C1B18] disabled:opacity-45"
            >
              {updateChecking ? (
                <Loader2 className="h-4 w-4 animate-spin" strokeWidth={1.5} />
              ) : (
                <RefreshCw className="h-4 w-4" strokeWidth={1.5} />
              )}
              <span>
                {updateChecking ? 'Checking' : 'Check for updates'}
              </span>
            </button>

            {updateInfo?.available && (
              <button
                type="button"
                disabled={!inTauri || updateInstalling}
                onClick={() => void installUpdate()}
                className="inline-flex min-h-[40px] items-center gap-2 rounded-full bg-[#D4AF6A] px-4 py-2 text-xs font-semibold text-[#14110A] transition-colors hover:bg-[#E0BD7C] disabled:opacity-45"
              >
                {updateInstalling ? (
                  <Loader2 className="h-4 w-4 animate-spin" strokeWidth={1.5} />
                ) : (
                  <Download className="h-4 w-4" strokeWidth={1.5} />
                )}
                <span>
                  {updateInstalling
                    ? 'Installing'
                    : `Install v${updateInfo.latestVersion ?? 'latest'}`}
                </span>
              </button>
            )}
          </div>
        </div>

        {updateInfo?.available && updateInfo.notes && (
          <div className="whitespace-pre-wrap rounded-[var(--r-row)] border border-[rgba(212,175,106,0.28)] bg-[#0E0D0B] p-3 text-xs text-[#A09A8E]">
            {updateInfo.notes}
          </div>
        )}
      </section>

      {/* 9. Embedded Plugins Manager */}
      <section className="rounded-[var(--r-card)] border border-[rgba(244,241,234,0.08)] bg-[#131210]">
        <PluginsView />
      </section>

      <EqualizerModal open={eqOpen} onClose={() => setEqOpen(false)} />
      <PlaybackLogsModal open={logsOpen} onClose={() => setLogsOpen(false)} />
    </div>
  );
}
