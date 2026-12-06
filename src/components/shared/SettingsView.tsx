import { useQueryClient } from '@tanstack/react-query';
import {
  ArrowUpCircle,
  BatteryCharging,
  CheckCircle2,
  Cloud,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileJson,
  FolderPlus,
  HardDrive,
  KeyRound,
  ListMusic,
  Loader2,
  LogIn,
  LogOut,
  RefreshCw,
  Sliders,
  Trash2,
  Upload,
  Volume2,
  WifiOff,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { usePlatform } from '../../hooks/usePlatform';
import {
  getSetting,
  isTauriRuntime,
  openExternalUrl,
  setSetting,
} from '../../services/tauri';
import { useDownloadStore } from '../../stores/useDownloadStore';
import { useLibraryStore } from '../../stores/useLibraryStore';
import { useNavigationStore } from '../../stores/useNavigationStore';
import { useSettingsStore } from '../../stores/useSettingsStore';
import { useSyncStore } from '../../stores/useSyncStore';
import { useToastStore } from '../../stores/useToastStore';
import { useUpdateStore } from '../../stores/useUpdateStore';
import type { StreamQuality } from '../../types';
import { EqualizerModal } from './EqualizerModal';
import { formatBytes } from './LibraryView';
import { PluginsView } from './PluginsView';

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
      <div>
        <p className="text-sm font-medium text-fg">{label}</p>
        <p className="text-xs text-muted">{description}</p>
      </div>
      <div className="inline-flex rounded-lg border border-line bg-page p-0.5">
        {QUALITY_OPTIONS.map((option) => {
          const active = value === option.value;
          return (
            <button
              key={option.value}
              type="button"
              aria-pressed={active}
              onClick={() => onChange(option.value)}
              className={`min-h-[38px] rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                active
                  ? 'bg-raised text-fg'
                  : 'text-muted hover:bg-panel'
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

/** Opt-in external high-bitrate source (Echo-protocol server, e.g. 320kbs-extension). Off by default. */
function ExtensionSourceSection() {
  const [enabled, setEnabled] = useState(false);
  const [servers, setServers] = useState<string[]>([]);
  const [input, setInput] = useState('');

  useEffect(() => {
    void (async () => {
      setEnabled((await getSetting('prefer_extension_audio')) === 'true');
      try {
        setServers(JSON.parse((await getSetting('extension_servers')) ?? '[]'));
      } catch {
        setServers([]);
      }
    })();
  }, []);

  const saveServers = (next: string[]) => {
    setServers(next);
    void setSetting('extension_servers', JSON.stringify(next));
  };
  const add = () => {
    const url = input.trim();
    if (!/^https?:\/\/[^\s/]+/i.test(url) || servers.includes(url)) return;
    saveServers([...servers, url]);
    setInput('');
  };

  return (
    <section className="space-y-3 rounded-xl border border-line bg-panel p-4 md:p-5">
      <h2 className="t-title text-base text-fg">
        High-bitrate source (extension)
      </h2>
      <ToggleRow
        label="Try my extension server first"
        description="Look up each song on your own server (e.g. a 320 kbps JioSaavn Worker) and fall back to YouTube Music if it has no strict match. Unofficial third-party source; you are responsible for its use."
        checked={enabled}
        onChange={(next) => {
          setEnabled(next);
          void setSetting('prefer_extension_audio', String(next));
        }}
      />
      <details className="group rounded-lg border border-line bg-page">
        <summary className="cursor-pointer select-none px-3 py-2 text-sm font-medium text-fg">
          How to set this up
        </summary>
        <div className="space-y-3 border-t border-line px-3 py-3 text-xs text-fg-2">
          <ol className="list-decimal space-y-2 pl-4">
            <li>
              Click &quot;Deploy to Cloudflare Workers&quot; in the saavn-extension
              repository (needs a free Cloudflare and GitHub account). Build
              command <code className="num text-fg">npm run check &amp;&amp; npm run test:echo</code>,
              deploy command <code className="num text-fg">npx wrangler deploy</code>. No keys needed.
            </li>
            <li>
              Open your workers.dev URL (like
              https://saavn-extension.your-account.workers.dev) and copy the base
              URL only, without /docs or /search.
            </li>
            <li>
              Paste it into the server field below, press Add server, then turn
              on &quot;Try my extension server first&quot;.
            </li>
          </ol>
          <p className="text-muted">
            Tracks without 320 kbps use the best available quality. Unofficial
            third-party source; you are responsible for its use.
          </p>
          <button
            type="button"
            onClick={() =>
              void openExternalUrl('https://github.com/EchoMusicApp/saavn-extension')
            }
            className="rounded-lg border border-line-strong px-3 py-2 text-xs font-medium text-fg hover:bg-hover"
          >
            Open saavn-extension on GitHub
          </button>
        </div>
      </details>
      <ul className="space-y-1">
        {servers.map((url) => (
          <li
            key={url}
            className="flex items-center justify-between gap-2 rounded-lg bg-raised px-3 py-2 text-xs text-fg"
          >
            <span className="truncate">{url}</span>
            <button
              type="button"
              onClick={() => saveServers(servers.filter((u) => u !== url))}
              className="shrink-0 text-muted hover:text-red-400"
            >
              Remove
            </button>
          </li>
        ))}
      </ul>
      <div className="flex gap-2">
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && add()}
          aria-label="Extension server URL"
          placeholder="https://your-worker.workers.dev"
          className="min-w-0 flex-1 rounded-lg border border-line bg-page px-3 py-2 text-sm text-fg"
        />
        <button
          type="button"
          onClick={add}
          className="rounded-lg border border-line-strong px-3 py-2 text-sm font-medium text-fg hover:bg-hover"
        >
          Add server
        </button>
      </div>
    </section>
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
      <div>
        <p className="text-sm font-medium text-fg">{label}</p>
        <p className="text-xs text-muted">{description}</p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border p-0.5 transition ${
          checked ? 'border-accent bg-accent' : 'border-line-strong bg-raised'
        }`}
      >
        <span
          className={`h-4 w-4 rounded-full transition-transform ${
            checked ? 'translate-x-5 bg-page' : 'translate-x-0 bg-fg-2'
          }`}
        />
      </button>
    </div>
  );
}

/** Application settings view for audio quality, Android tools, YT Music cookie, storage, and plugins. */
export function SettingsView() {
  const queryClient = useQueryClient();
  const { isAndroid } = usePlatform();
  const inTauri = isTauriRuntime();
  const setActiveTab = useNavigationStore((s) => s.setActiveTab);

  const wifiQuality = useSettingsStore((s) => s.wifiQuality);
  const cellularQuality = useSettingsStore((s) => s.cellularQuality);
  const downloadQuality = useSettingsStore((s) => s.downloadQuality);
  const autoplay = useSettingsStore((s) => s.autoplay);
  const normalization = useSettingsStore((s) => s.normalization);
  const playbackSpeed = useSettingsStore((s) => s.playbackSpeed);
  const offlineMode = useSettingsStore((s) => s.offlineMode);
  const hasYtmusicCookie = useSettingsStore((s) => s.hasYtmusicCookie);
  const ytdlpStatus = useSettingsStore((s) => s.ytdlpStatus);
  const busy = useSettingsStore((s) => s.busy);

  const setWifiQuality = useSettingsStore((s) => s.setWifiQuality);
  const setCellularQuality = useSettingsStore((s) => s.setCellularQuality);
  const setDownloadQuality = useSettingsStore((s) => s.setDownloadQuality);
  const setAutoplay = useSettingsStore((s) => s.setAutoplay);
  const setNormalization = useSettingsStore((s) => s.setNormalization);
  const setPlaybackSpeed = useSettingsStore((s) => s.setPlaybackSpeed);
  const setOfflineMode = useSettingsStore((s) => s.setOfflineMode);
  const signInYtmusic = useSettingsStore((s) => s.signInYtmusic);
  const saveYtmusicCookie = useSettingsStore((s) => s.saveYtmusicCookie);
  const clearYtmusicCookie = useSettingsStore((s) => s.clearYtmusicCookie);
  const openEqualizer = useSettingsStore((s) => s.openEqualizer);
  const openBatteryOptimization = useSettingsStore(
    (s) => s.openBatteryOptimization,
  );
  const updateYtDlp = useSettingsStore((s) => s.updateYtDlp);

  const loadDownloads = useDownloadStore((s) => s.loadDownloads);
  const storageStats = useDownloadStore((s) => s.storageStats);
  const clearAllDownloads = useDownloadStore((s) => s.clearAll);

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
        anchor.download = `agmusic-backup-${new Date().toISOString().slice(0, 10)}.json`;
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
    <div className="mx-auto w-full max-w-3xl space-y-6 px-4 py-6 md:px-8 md:py-8">
      <div>
        <h1 className="t-display text-3xl text-fg">Settings</h1>
        <p className="mt-1 text-sm text-muted">
          Playback, downloads, accounts and plugins.
        </p>
      </div>

      {/* Audio Quality & Playback */}
      <section className="rounded-xl border border-line bg-panel p-4 md:p-5">
        <div className="mb-2 flex items-center gap-2">
          <Volume2 className="h-4 w-4 text-muted" />
          <h2 className="t-title text-base text-fg">
            Audio Quality &amp; Playback
          </h2>
        </div>

        <div className="divide-y divide-line">
          <QualitySelector
            label="Wi-Fi Streaming Quality"
            description="Preferred bitrate when connected to Wi-Fi or Ethernet."
            value={wifiQuality}
            onChange={(q) => void setWifiQuality(q)}
          />

          <QualitySelector
            label="Cellular Streaming Quality"
            description="Preferred bitrate on mobile data connections."
            value={cellularQuality}
            onChange={(q) => void setCellularQuality(q)}
          />

          <QualitySelector
            label="Offline Download Quality"
            description="Bitrate saved when downloading tracks and playlists."
            value={downloadQuality}
            onChange={(q) => void setDownloadQuality(q)}
          />

          <ToggleRow
            label="Auto-Play Similar Tracks"
            description="Automatically queue related songs when the queue finishes."
            checked={autoplay}
            onChange={(next) => void setAutoplay(next)}
          />

          <ToggleRow
            label="Volume Normalization"
            description="Balance loudness levels consistently across tracks."
            checked={normalization}
            onChange={(next) => void setNormalization(next)}
          />

          <ToggleRow
            label="Offline-Only Mode"
            description="Only play downloaded local files and prevent network streaming requests."
            checked={offlineMode}
            onChange={(next) => {
              void setOfflineMode(next);
              showToast(
                next
                  ? 'Offline-Only Mode enabled'
                  : 'Offline-Only Mode disabled',
              );
            }}
          />

          <div className="flex flex-col justify-between gap-3 py-3 sm:flex-row sm:items-center">
            <div>
              <p className="text-sm font-medium text-fg">Playback Speed</p>
              <p className="text-xs text-muted">
                Adjust audio tempo without changing pitch.
              </p>
            </div>
            <div className="inline-flex flex-wrap gap-1 rounded-lg border border-line bg-page p-0.5">
              {SPEED_OPTIONS.map((option) => {
                const active = Math.abs(playbackSpeed - option.value) < 0.01;
                return (
                  <button
                    key={option.value}
                    type="button"
                    aria-pressed={active}
                    onClick={() => void setPlaybackSpeed(option.value)}
                    className={`min-h-[38px] rounded-lg px-2.5 py-1.5 text-xs font-medium transition ${
                      active
                        ? 'bg-raised text-fg'
                        : 'text-muted hover:bg-panel'
                    }`}
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </section>

      {/* Android & Platform System Tools */}
      <section className="space-y-4 rounded-xl border border-line bg-panel p-4 md:p-5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Sliders className="h-4 w-4 text-muted" />
            <h2 className="t-title text-base text-fg">
              Android &amp; System Tools
            </h2>
          </div>
          {!isAndroid && (
            <span className="rounded-full bg-raised px-2.5 py-0.5 text-[11px] text-muted">
              Desktop Mode
            </span>
          )}
        </div>

        <div className={`grid gap-3 ${isAndroid ? 'sm:grid-cols-2' : ''}`}>
          <div className="flex flex-col justify-between gap-3 rounded-lg border border-line bg-page p-3.5">
            <div>
              <p className="text-sm font-medium text-fg">
                {isAndroid ? 'System Equalizer' : 'Desktop Equalizer'}
              </p>
              <p className="mt-0.5 text-xs text-muted">
                {isAndroid
                  ? 'Launch Android system audio effects and equalizer.'
                  : 'Open the 5-band live WebAudio equalizer and presets.'}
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
              className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-line bg-panel px-3.5 py-2 text-xs font-medium text-fg transition hover:bg-raised disabled:cursor-not-allowed disabled:opacity-45"
            >
              <Sliders className="h-4 w-4 text-muted" />
              <span>{isAndroid ? 'Open System Equalizer' : 'Open Equalizer'}</span>
            </button>
          </div>

          {isAndroid && (
            <div className="flex flex-col justify-between gap-3 rounded-lg border border-line bg-page p-3.5">
              <div>
                <p className="text-sm font-medium text-fg">
                  Battery Optimization
                </p>
                <p className="mt-0.5 text-xs text-muted">
                  Allow unrestricted background usage to prevent Vivo/FuntouchOS
                  or OEM battery savers from stopping playback when the screen
                  turns off.
                </p>
              </div>
              <button
                type="button"
                disabled={!inTauri || busy}
                onClick={() => void openBatteryOptimization()}
                className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-line bg-panel px-3.5 py-2 text-xs font-medium text-fg transition hover:bg-raised disabled:cursor-not-allowed disabled:opacity-45"
              >
                <BatteryCharging className="h-4 w-4 text-muted" />
                <span>Disable Battery Optimization</span>
              </button>
            </div>
          )}
        </div>

        <div className="flex flex-col justify-between gap-3 rounded-lg border border-line bg-page p-3.5 sm:flex-row sm:items-center">
          <div className="min-w-0">
            <p className="text-sm font-medium text-fg">
              yt-dlp Fallback Engine
            </p>
            <p className="text-xs text-muted">
              {isAndroid
                ? 'Update the embedded Android yt-dlp extractor for reliable stream resolution.'
                : 'Download or update the standalone yt-dlp fallback binary for reliable stream resolution.'}
            </p>
            {ytdlpStatus && (
              <p className="mt-1 num text-xs text-accent">
                {ytdlpStatus}
              </p>
            )}
          </div>
          <button
            type="button"
            disabled={!inTauri || busy}
            onClick={() => void updateYtDlp()}
            className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-2 rounded-xl border border-line bg-panel px-4 py-2 text-xs font-medium text-fg transition hover:bg-raised disabled:cursor-not-allowed disabled:opacity-45"
          >
            <RefreshCw className={`h-4 w-4 ${busy ? 'animate-spin' : ''}`} />
            <span>Update yt-dlp</span>
          </button>
        </div>
      </section>

      <ExtensionSourceSection />

      {/* YouTube Music Account */}
      <section className="space-y-4 rounded-xl border border-line bg-panel p-4 md:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-muted" />
            <h2 className="t-title text-base text-fg">
              YouTube Music Account
            </h2>
          </div>
          <span
            className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium ${
              hasYtmusicCookie
                ? 'bg-raised text-fg'
                : 'bg-raised text-muted'
            }`}
          >
            {hasYtmusicCookie && <CheckCircle2 className="h-3.5 w-3.5" />}
            <span>{hasYtmusicCookie ? 'Signed in' : 'Anonymous mode'}</span>
          </span>
        </div>

        <p className="text-xs text-muted">
          Sign in to fetch your personal YouTube Music playlists for offline
          download and reduce YouTube bot-check interruptions during playback.
        </p>

        <div className="flex flex-wrap gap-2.5">
          {!hasYtmusicCookie ? (
            <button
              type="button"
              disabled={!inTauri || busy}
              onClick={() => void handleSignIn()}
              className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg border border-line-strong px-4 py-2 text-xs font-medium text-fg hover:bg-hover transition disabled:opacity-45"
            >
              <LogIn className="h-4 w-4" />
              <span>Sign in to YouTube Music</span>
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={() => setActiveTab('library')}
                className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg border border-line-strong px-4 py-2 text-xs font-medium text-fg hover:bg-hover transition"
              >
                <ListMusic className="h-4 w-4" />
                <span>Browse YouTube Playlists</span>
              </button>
              <button
                type="button"
                disabled={!inTauri || busy}
                onClick={() => void handleClearCookie()}
                className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-2 text-xs font-medium text-red-300 transition hover:bg-red-500/20 disabled:opacity-40"
              >
                <LogOut className="h-4 w-4" />
                <span>Sign Out</span>
              </button>
            </>
          )}
        </div>

        <form
          onSubmit={(e) => void handleSaveCookie(e)}
          className="space-y-2"
        >
          <p className="text-[11px] font-medium text-muted">
            Or paste Cookie header manually
          </p>
          <div className="flex flex-col gap-2.5 sm:flex-row">
            <div className="relative flex-1">
              <input
                type={showCookie ? 'text' : 'password'}
                value={cookieInput}
                onChange={(e) => setCookieInput(e.target.value)}
                placeholder="Paste YouTube Music Cookie header..."
                className="min-h-[44px] w-full rounded-lg border border-line bg-page py-2 pl-3.5 pr-11 text-sm text-fg placeholder:text-muted outline-none focus:border-line-strong"
              />
              <button
                type="button"
                aria-label={showCookie ? 'Hide cookie' : 'Show cookie'}
                onClick={() => setShowCookie((prev) => !prev)}
                className="absolute right-1.5 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-lg text-muted hover:bg-raised hover:text-fg"
              >
                {showCookie ? (
                  <EyeOff className="h-4 w-4" />
                ) : (
                  <Eye className="h-4 w-4" />
                )}
              </button>
            </div>

            <button
              type="submit"
              disabled={!inTauri || !cookieInput.trim() || busy}
              className="min-h-[44px] rounded-lg border border-line-strong px-4 py-2 text-xs font-medium text-fg hover:bg-hover transition disabled:opacity-40"
            >
              Save Cookie
            </button>

            {hasYtmusicCookie && (
              <button
                type="button"
                disabled={!inTauri || busy}
                onClick={() => void handleClearCookie()}
                className="min-h-[44px] rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-2 text-xs font-medium text-red-300 transition hover:bg-red-500/20 disabled:opacity-40"
              >
                Clear Cookie
              </button>
            )}
          </div>
        </form>
      </section>

      {/* Storage */}
      <section className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-line bg-panel p-4 md:p-5">
        <div className="flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-lg bg-raised text-fg">
            <HardDrive className="h-5 w-5" />
          </div>
          <div>
            <h2 className="t-title text-base text-fg">Storage</h2>
            <p className="text-xs text-muted">
              {storageStats.downloadedTracks} downloaded ·{' '}
              {storageStats.cachedTracks} cached ·{' '}
              {formatBytes(storageStats.totalBytes)} used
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
                className="min-h-[44px] rounded-lg bg-red-500 px-4 py-2 text-xs font-semibold text-fg transition hover:bg-red-400"
              >
                Confirm Delete All
              </button>
              <button
                type="button"
                onClick={() => setConfirmClearStorage(false)}
                className="min-h-[44px] rounded-lg border border-line bg-raised px-3.5 py-2 text-xs text-fg"
              >
                Cancel
              </button>
            </>
          ) : (
            <button
              type="button"
              disabled={storageStats.totalBytes === 0 && storageStats.downloadedTracks === 0}
              onClick={() => setConfirmClearStorage(true)}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-2 text-xs font-medium text-red-300 transition hover:bg-red-500/20 disabled:opacity-40"
            >
              <Trash2 className="h-4 w-4" />
              <span>Clear All Downloads</span>
            </button>
          )}
        </div>
      </section>

      {/* Library Backup & Restore (JSON) */}
      <section className="space-y-4 rounded-xl border border-line bg-panel p-4 md:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-lg bg-raised text-fg">
              {offlineMode ? (
                <WifiOff className="h-5 w-5" />
              ) : (
                <FileJson className="h-5 w-5" />
              )}
            </div>
            <div>
              <h2 className="t-title text-base text-fg">
                Playlists &amp; Likes Backup
              </h2>
              <p className="text-xs text-muted">
                Export or restore local playlists and liked songs as JSON across devices or fresh installs.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!inTauri || backupBusy || importingFolder}
              onClick={() => void handleImportAudioFolder()}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-line-strong bg-raised px-4 py-2 text-xs font-semibold text-accent transition disabled:opacity-40"
            >
              <FolderPlus className="h-4 w-4" />
              <span>
                {importingFolder ? 'Importing Folder...' : 'Import Audio Folder'}
              </span>
            </button>
            <button
              type="button"
              disabled={!inTauri || backupBusy}
              onClick={() => void handleExportBackup()}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-line-strong px-4 py-2 text-xs font-medium text-fg hover:bg-hover transition disabled:opacity-40"
            >
              <Download className="h-4 w-4" />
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
              className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-line bg-page px-4 py-2 text-xs font-medium text-fg transition hover:bg-raised disabled:opacity-40"
            >
              <Upload className="h-4 w-4" />
              <span>Import File</span>
            </button>

            <button
              type="button"
              onClick={() => setShowImportPaste((prev) => !prev)}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-line bg-page px-3.5 py-2 text-xs font-medium text-muted transition hover:bg-raised"
            >
              <span>{showImportPaste ? 'Hide Paste' : 'Paste JSON'}</span>
            </button>
          </div>
        </div>

        {showImportPaste && (
          <div className="space-y-2 rounded-lg border border-line bg-page p-3">
            <textarea
              value={importJsonInput}
              onChange={(e) => setImportJsonInput(e.target.value)}
              rows={5}
              placeholder="Paste exported AGMusic backup JSON here..."
              className="w-full rounded-xl border border-line bg-panel p-2.5 num text-xs text-fg placeholder:text-muted outline-none focus:border-line-strong"
            />
            <div className="flex justify-end">
              <button
                type="button"
                disabled={!inTauri || backupBusy || !importJsonInput.trim()}
                onClick={() => void runImportBackup(importJsonInput)}
                className="min-h-[40px] rounded-lg border border-line-strong px-4 py-2 text-xs font-medium text-fg hover:bg-hover transition disabled:opacity-40"
              >
                Import Pasted Backup
              </button>
            </div>
          </div>
        )}

        {backupJsonPreview && (
          <div className="space-y-2 rounded-lg border border-line bg-page p-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-muted">
                Exported Backup JSON (copied to clipboard)
              </span>
              <button
                type="button"
                onClick={() => setBackupJsonPreview(null)}
                className="text-xs text-muted hover:text-fg"
              >
                Close
              </button>
            </div>
            <textarea
              readOnly
              value={backupJsonPreview}
              rows={4}
              onFocus={(e) => e.currentTarget.select()}
              className="w-full rounded-xl border border-line bg-panel p-2 num text-[11px] text-muted outline-none"
            />
          </div>
        )}
      </section>

      {/* Cloud Sync (Private GitHub Gist) */}
      <section className="space-y-4 rounded-xl border border-line bg-panel p-4 md:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-lg bg-raised text-fg">
              <Cloud className="h-5 w-5" />
            </div>
            <div>
              <h2 className="t-title text-base text-fg">
                Cloud Sync across Devices
              </h2>
              <p className="text-xs text-muted">
                Sync playlists, liked songs, and downloaded tracks across your phone and laptops using a private GitHub Gist on your own account.
              </p>
            </div>
          </div>

          <span
            className={`rounded-full px-3 py-1 text-[11px] font-semibold ${
              syncStatus.configured
                ? 'border border-line-strong bg-raised text-fg'
                : 'border border-line bg-page text-muted'
            }`}
          >
            {syncStatus.configured
              ? `Connected (@${syncStatus.githubUser ?? 'github'})`
              : 'Not connected'}
          </span>
        </div>

        {syncStatus.configured ? (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-page px-3.5 py-2.5 text-xs text-muted">
              <span>
                {syncStatus.syncedPlaylistsCount} playlists ·{' '}
                {syncStatus.syncedDownloadsCount} synced downloads
                {syncStatus.lastSyncedAt
                  ? ` · Last synced ${new Date(syncStatus.lastSyncedAt * 1000).toLocaleString()}`
                  : ''}
              </span>
              {syncStatus.lastError && (
                <span className="text-accent">{syncStatus.lastError}</span>
              )}
            </div>

            <div className="grid gap-2.5 sm:grid-cols-2">
              <label className="flex cursor-pointer items-center justify-between rounded-lg border border-line bg-page px-3.5 py-2.5 text-xs text-fg">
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
                  className="h-4 w-4 accent-accent"
                />
              </label>

              <label className="flex cursor-pointer items-center justify-between rounded-lg border border-line bg-page px-3.5 py-2.5 text-xs text-fg">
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
                  className="h-4 w-4 accent-accent disabled:opacity-40"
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
                className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-line-strong px-4 py-2 text-xs font-medium text-fg hover:bg-hover transition disabled:opacity-45"
              >
                {syncing ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <RefreshCw className="h-4 w-4" />
                )}
                <span>{syncing ? 'Syncing...' : 'Sync Now'}</span>
              </button>

              <button
                type="button"
                disabled={!inTauri || syncing}
                onClick={() => void disconnectSync()}
                className="min-h-[44px] rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-2 text-xs font-medium text-red-300 transition hover:bg-red-500/20 disabled:opacity-45"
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
                      'https://github.com/settings/tokens/new?scopes=gist&description=AGMusic+Cloud+Sync';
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
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-line-strong bg-raised px-3 py-1.5 text-xs font-medium text-accent transition"
                >
                  <span>Open GitHub Token Page (Browser)</span>
                  <ExternalLink className="h-3.5 w-3.5" />
                </button>

                <button
                  type="button"
                  onClick={() => {
                    const githubTokenUrl =
                      'https://github.com/settings/tokens/new?scopes=gist&description=AGMusic+Cloud+Sync';
                    void navigator.clipboard
                      ?.writeText(githubTokenUrl)
                      .then(() => showToast('GitHub token URL copied to clipboard'))
                      .catch(() => {});
                  }}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-line bg-page px-3 py-1.5 text-xs font-medium text-muted transition hover:bg-raised"
                >
                  <Copy className="h-3.5 w-3.5" />
                  <span>Copy Link</span>
                </button>
              </div>
              <span className="text-[11px] text-muted">
                Opens your default browser (Google Sign-In &amp; Passkeys supported) · paste same token on each device
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-[240px] flex-1">
                <input
                  type={showSyncToken ? 'text' : 'password'}
                  value={syncTokenInput}
                  onChange={(e) => setSyncTokenInput(e.target.value)}
                  placeholder="Paste GitHub Personal Access Token (ghp_...)"
                  className="min-h-[44px] w-full rounded-lg border border-line bg-page py-2 pl-3.5 pr-11 text-sm text-fg placeholder:text-muted outline-none focus:border-line-strong"
                />
                <button
                  type="button"
                  aria-label={showSyncToken ? 'Hide token' : 'Show token'}
                  onClick={() => setShowSyncToken((prev) => !prev)}
                  className="absolute right-1.5 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-lg text-muted hover:bg-raised hover:text-fg"
                >
                  {showSyncToken ? (
                    <EyeOff className="h-4 w-4" />
                  ) : (
                    <Eye className="h-4 w-4" />
                  )}
                </button>
              </div>

              <button
                type="submit"
                disabled={!inTauri || !syncTokenInput.trim() || syncing}
                className="min-h-[44px] rounded-lg border border-line-strong px-4 py-2 text-xs font-medium text-fg hover:bg-hover transition disabled:opacity-40"
              >
                {syncing ? 'Connecting...' : 'Connect & Sync'}
              </button>
            </div>
          </form>
        )}
      </section>

      {/* App Updates */}
      <section className="space-y-3 rounded-xl border border-line bg-panel p-4 md:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-lg bg-raised text-fg">
              <ArrowUpCircle className="h-5 w-5" />
            </div>
            <div>
              <h2 className="t-title text-base text-fg">
                App Updates
              </h2>
              <p className="text-xs text-muted">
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
              className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-line bg-page px-4 py-2 text-xs font-medium text-fg transition hover:bg-raised disabled:opacity-45"
            >
              {updateChecking ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <RefreshCw className="h-4 w-4" />
              )}
              <span>
                {updateChecking ? 'Checking...' : 'Check for Updates'}
              </span>
            </button>

            {updateInfo?.available && (
              <button
                type="button"
                disabled={!inTauri || updateInstalling}
                onClick={() => void installUpdate()}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-line-strong px-4 py-2 text-xs font-medium text-fg hover:bg-hover transition disabled:opacity-45"
              >
                {updateInstalling ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Download className="h-4 w-4" />
                )}
                <span>
                  {updateInstalling
                    ? 'Installing...'
                    : `Install v${updateInfo.latestVersion ?? 'latest'}`}
                </span>
              </button>
            )}
          </div>
        </div>

        {updateInfo?.available && updateInfo.notes && (
          <div className="rounded-lg border border-line-strong bg-page p-3 text-xs text-muted whitespace-pre-wrap">
            {updateInfo.notes}
          </div>
        )}
      </section>

      {/* Embedded Plugins Manager */}
      <section className="rounded-xl border border-line bg-panel">
        <PluginsView />
      </section>

      <EqualizerModal open={eqOpen} onClose={() => setEqOpen(false)} />
    </div>
  );
}
