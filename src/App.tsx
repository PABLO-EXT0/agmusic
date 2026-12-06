import { AlertCircle, ArrowUpCircle, Info, Loader2, WifiOff, X } from 'lucide-react';
import { useEffect } from 'react';
import { Sidebar } from './components/desktop/Sidebar';
import { BottomNav } from './components/mobile/BottomNav';
import { NowPlayingSheet } from './components/mobile/NowPlayingSheet';
import { AlbumDetailView } from './components/shared/AlbumDetailView';
import { ArtistDetailView } from './components/shared/ArtistDetailView';
import { HomeView } from './components/shared/HomeView';
import { LibraryView } from './components/shared/LibraryView';
import { PlayerBar } from './components/shared/PlayerBar';
import { LyricsDrawer, SearchView } from './components/shared/SearchView';
import { SettingsView } from './components/shared/SettingsView';
import { ToastHost } from './components/shared/ToastHost';
import { TrackContextMenu } from './components/shared/TrackContextMenu';
import { usePlatform } from './hooks/usePlatform';
import { desktopAudioBridge, initDesktopAudioBridge } from './services/desktopAudio';
import { isTauriRuntime } from './services/tauri';
import { useDownloadStore } from './stores/useDownloadStore';
import { useLibraryStore } from './stores/useLibraryStore';
import { useNavigationStore } from './stores/useNavigationStore';
import { usePlayerStore } from './stores/usePlayerStore';
import { usePluginStore } from './stores/usePluginStore';
import { useSettingsStore } from './stores/useSettingsStore';
import { useSyncStore } from './stores/useSyncStore';
import { useUpdateStore } from './stores/useUpdateStore';

declare global {
  interface Window {
    __agmusicHandleBack?: () => boolean;
  }
}

/** Root adaptive application shell switching cleanly between Desktop and Mobile layouts. */
export function App() {
  const { isMobileLayout, isAndroid, isLinuxDesktop } = usePlatform();

  const activeTab = useNavigationStore((s) => s.activeTab);
  const detailRoute = useNavigationStore((s) => s.detailRoute);
  const setActiveTab = useNavigationStore((s) => s.setActiveTab);
  const closeDetail = useNavigationStore((s) => s.closeDetail);

  const plugins = usePluginStore((s) => s.plugins);
  const pluginError = usePluginStore((s) => s.error);
  const fetchPlugins = usePluginStore((s) => s.fetchPlugins);
  const clearPluginError = usePluginStore((s) => s.clearError);

  const queueCount = usePlayerStore((s) => s.playback.queue.length);
  const playerError = usePlayerStore((s) => s.error);
  const refreshState = usePlayerStore((s) => s.refreshState);
  const refreshSleepTimer = usePlayerStore((s) => s.refreshSleepTimer);
  const clearPlayerError = usePlayerStore((s) => s.clearError);

  const libraryError = useLibraryStore((s) => s.error);
  const loadLibrary = useLibraryStore((s) => s.loadLibrary);
  const clearLibraryError = useLibraryStore((s) => s.clearError);

  const completedDownloadCount = useDownloadStore((s) => s.completedCount);
  const downloadError = useDownloadStore((s) => s.error);
  const loadDownloads = useDownloadStore((s) => s.loadDownloads);
  const clearDownloadError = useDownloadStore((s) => s.clearError);

  const offlineMode = useSettingsStore((s) => s.offlineMode);
  const setOfflineMode = useSettingsStore((s) => s.setOfflineMode);
  const settingsError = useSettingsStore((s) => s.error);
  const loadSettings = useSettingsStore((s) => s.loadSettings);
  const clearSettingsError = useSettingsStore((s) => s.clearError);

  const syncConfigured = useSyncStore((s) => s.status.configured);
  const syncError = useSyncStore((s) => s.error);
  const loadSyncStatus = useSyncStore((s) => s.loadStatus);
  const syncNow = useSyncStore((s) => s.syncNow);
  const clearSyncError = useSyncStore((s) => s.clearError);

  const updateInfo = useUpdateStore((s) => s.updateInfo);
  const updateInstalling = useUpdateStore((s) => s.installing);
  const updateDismissed = useUpdateStore((s) => s.dismissed);
  const updateError = useUpdateStore((s) => s.error);
  const checkForUpdates = useUpdateStore((s) => s.checkForUpdates);
  const installUpdate = useUpdateStore((s) => s.installUpdate);
  const dismissUpdateBanner = useUpdateStore((s) => s.dismissBanner);
  const clearUpdateError = useUpdateStore((s) => s.clearError);

  const inTauri = isTauriRuntime();

  useEffect(() => {
    if (!inTauri) {
      return;
    }
    void fetchPlugins();
    void refreshState();
    void refreshSleepTimer();
    void loadLibrary();
    void loadDownloads();
    void loadSettings();
    void loadSyncStatus().then((st) => {
      if (st.configured) {
        void syncNow(true);
      }
    });
  }, [
    inTauri,
    fetchPlugins,
    refreshState,
    refreshSleepTimer,
    loadLibrary,
    loadDownloads,
    loadSettings,
    loadSyncStatus,
    syncNow,
  ]);

  useEffect(() => {
    if (!inTauri || !syncConfigured) {
      return;
    }
    const timer = setInterval(() => {
      if (typeof document === 'undefined' || !document.hidden) {
        void syncNow(true);
      }
    }, 180_000);
    const onOnline = () => void syncNow(true);
    const onVisible = () => {
      if (!document.hidden) {
        void syncNow(true);
      }
    };
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(timer);
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [inTauri, syncConfigured, syncNow]);

  useEffect(() => {
    if (!inTauri || isAndroid) {
      return;
    }
    void initDesktopAudioBridge();
    return () => {
      desktopAudioBridge.destroy();
    };
  }, [inTauri, isAndroid]);

  useEffect(() => {
    if (!inTauri || offlineMode) {
      return;
    }
    void checkForUpdates(true);
  }, [inTauri, offlineMode, checkForUpdates]);

  useEffect(() => {
    window.__agmusicHandleBack = () => {
      const evt = new CustomEvent('agmusic:back', { cancelable: true });
      window.dispatchEvent(evt);
      if (evt.defaultPrevented) {
        return true;
      }

      const player = usePlayerStore.getState();
      if (player.nowPlayingOpen) {
        player.closeNowPlaying();
        return true;
      }
      if (player.lyricsOpen) {
        player.closeLyrics();
        return true;
      }

      const navigation = useNavigationStore.getState();
      if (navigation.contextTrack) {
        navigation.closeContextMenu();
        return true;
      }
      if (navigation.detailRoute) {
        navigation.closeDetail();
        return true;
      }
      if (navigation.activeTab !== 'home') {
        navigation.setActiveTab('home');
        return true;
      }

      return false;
    };

    return () => {
      delete window.__agmusicHandleBack;
    };
  }, []);

  const activeError =
    playerError ??
    pluginError ??
    libraryError ??
    downloadError ??
    settingsError ??
    syncError ??
    updateError;
  const enabledPluginCount = plugins.filter((p) => p.enabled).length;

  function dismissErrors(): void {
    clearPlayerError();
    clearPluginError();
    clearLibraryError();
    clearDownloadError();
    clearSettingsError();
    clearSyncError();
    clearUpdateError();
  }

  function renderMainContent() {
    if (detailRoute?.kind === 'album') {
      return (
        <AlbumDetailView
          pluginId={detailRoute.pluginId}
          albumId={detailRoute.albumId}
          initialAlbum={detailRoute.initialAlbum}
          onBack={closeDetail}
        />
      );
    }

    if (detailRoute?.kind === 'artist') {
      return (
        <ArtistDetailView
          pluginId={detailRoute.pluginId}
          artistId={detailRoute.artistId}
          initialArtist={detailRoute.initialArtist}
          onBack={closeDetail}
        />
      );
    }

    switch (activeTab) {
      case 'home':
        return <HomeView />;
      case 'search':
        return <SearchView />;
      case 'library':
        return <LibraryView />;
      case 'settings':
        return <SettingsView />;
    }
  }

  return (
    <div className="pt-safe flex h-dvh flex-col overflow-hidden bg-zinc-950 text-zinc-100">
      {!inTauri && (
        <div className="flex items-center gap-2 border-b border-amber-500/30 bg-amber-500/10 px-4 py-2 text-xs text-amber-200">
          <Info className="h-4 w-4 shrink-0 text-amber-400" />
          <span>
            Browser preview mode: Tauri native IPC is unavailable. Launch via{' '}
            <code className="rounded bg-black/30 px-1 py-0.5 font-mono">
              npm run tauri:dev:linux
            </code>{' '}
            to load plugins and audio playback.
          </span>
        </div>
      )}

      {activeError && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 border-b border-red-500/30 bg-red-500/15 px-4 py-2 text-xs text-red-200"
        >
          <span className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0 text-red-400" />
            <span>{activeError}</span>
          </span>
          <button
            type="button"
            aria-label="Dismiss error"
            onClick={dismissErrors}
            className="rounded p-1 hover:bg-red-500/20"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      <div className="flex min-h-0 flex-1 overflow-hidden">
        {!isMobileLayout && (
          <Sidebar
            activeTab={activeTab}
            onSelectTab={setActiveTab}
            queueCount={queueCount}
          />
        )}

        <main className="min-w-0 flex-1 overflow-y-auto bg-gradient-to-b from-zinc-900/40 to-zinc-950">
          {isMobileLayout && (
            <header className="flex items-center justify-between border-b border-white/10 px-4 py-3">
              <span className="text-base font-semibold tracking-tight text-zinc-100">
                AGMusic
              </span>
              <span className="rounded-full bg-zinc-900 px-2.5 py-0.5 text-[11px] text-zinc-400">
                {isAndroid ? 'Android' : isLinuxDesktop ? 'Linux' : 'Desktop'}
              </span>
            </header>
          )}

          {offlineMode && (
            <div className="flex items-center justify-between gap-2 border-b border-amber-500/30 bg-amber-500/10 px-4 py-2 text-xs text-amber-200">
              <span className="flex items-center gap-2 truncate">
                <WifiOff className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                <span className="truncate">
                  Offline-Only Mode — playing downloaded tracks only
                </span>
              </span>
              <button
                type="button"
                onClick={() => void setOfflineMode(false)}
                className="shrink-0 rounded-lg bg-amber-500/20 px-2.5 py-1 text-[11px] font-semibold text-amber-200 transition hover:bg-amber-500/30"
              >
                Go Online
              </button>
            </div>
          )}

          {updateInfo?.available && !updateDismissed && (
            <div className="flex items-center justify-between gap-3 border-b border-emerald-500/30 bg-emerald-500/10 px-4 py-2 text-xs text-emerald-100">
              <span className="flex min-w-0 items-center gap-2">
                <ArrowUpCircle className="h-4 w-4 shrink-0 text-emerald-400" />
                <span className="truncate">
                  AGMusic v{updateInfo.latestVersion ?? 'latest'} is available
                  (current v{updateInfo.currentVersion})
                </span>
              </span>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  disabled={updateInstalling}
                  onClick={() => void installUpdate()}
                  className="inline-flex items-center gap-1 rounded-lg bg-emerald-500 px-2.5 py-1 text-[11px] font-semibold text-zinc-950 transition hover:bg-emerald-400 disabled:opacity-50"
                >
                  {updateInstalling && (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  )}
                  <span>{updateInstalling ? 'Updating...' : 'Update Now'}</span>
                </button>
                <button
                  type="button"
                  aria-label="Dismiss update banner"
                  onClick={dismissUpdateBanner}
                  className="rounded p-1 text-emerald-200 hover:bg-emerald-500/20"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}

          {renderMainContent()}
        </main>
      </div>

      <PlayerBar />

      {isMobileLayout && (
        <BottomNav
          activeTab={activeTab}
          onSelectTab={setActiveTab}
          enabledPluginCount={enabledPluginCount}
          downloadCount={completedDownloadCount}
        />
      )}

      <LyricsDrawer />
      <NowPlayingSheet />
      <TrackContextMenu />
      <ToastHost />
    </div>
  );
}

export default App;
