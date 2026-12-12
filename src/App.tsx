import { AlertCircle, ArrowUpCircle, Info, Loader2, WifiOff, X } from 'lucide-react';
import { useEffect } from 'react';
import { Sidebar } from './components/desktop/Sidebar';
import { BottomNav } from './components/mobile/BottomNav';
import { NowPlayingSheet } from './components/mobile/NowPlayingSheet';
import { RemoteBanner } from './components/mobile/RemoteBanner';
import { RemoteControlPanel } from './components/mobile/RemoteControlPanel';
import { AlbumDetailView } from './components/shared/AlbumDetailView';
import { ArtistDetailView } from './components/shared/ArtistDetailView';
import { HomeView } from './components/shared/HomeView';
import { LibraryView } from './components/shared/LibraryView';
import { PlayerBar } from './components/shared/PlayerBar';
import { QueueView } from './components/shared/QueueView';
import { LyricsDrawer, SearchView } from './components/shared/SearchView';
import { SettingsView } from './components/shared/SettingsView';
import { ToastHost } from './components/shared/ToastHost';
import { TrackContextMenu } from './components/shared/TrackContextMenu';
import { BulkSelectionBar } from './components/shared/BulkSelectionBar';
import { VesperMark } from './components/shared/VesperMark';
import { usePlatform } from './hooks/usePlatform';
import { useRemoteEvents } from './hooks/useRemoteEvents';
import { usePlaybackVolumeEvents } from './hooks/usePlaybackVolumeEvents';
import { useRemoteNativeBridge } from './hooks/useRemoteNativeBridge';
import { desktopAudioBridge, initDesktopAudioBridge } from './services/desktopAudio';
import { applyArtworkAmbientCssVar, extractArtworkColor } from './utils/extractArtworkColor';
import { isTauriRuntime } from './services/tauri';
import { useDownloadStore } from './stores/useDownloadStore';
import { useLibraryStore } from './stores/useLibraryStore';
import { useNavigationStore } from './stores/useNavigationStore';
import { useRemoteControlStore } from './stores/useRemoteControlStore';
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

/** Root adaptive application shell in Obsidian Warm Charcoal & Gold switching between Desktop and Mobile layouts. */
export function App() {
  const { isMobileLayout, isAndroid, isLinuxDesktop } = usePlatform();

  const activeTab = useNavigationStore((s) => s.activeTab);
  const detailRoute = useNavigationStore((s) => s.detailRoute);
  const setActiveTab = useNavigationStore((s) => s.setActiveTab);
  const closeDetail = useNavigationStore((s) => s.closeDetail);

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
  const loadExtensionConfig = useSettingsStore((s) => s.loadExtensionConfig);
  const clearSettingsError = useSettingsStore((s) => s.clearError);
  const density = useSettingsStore((s) => s.density);
  const artCrop = useSettingsStore((s) => s.artCrop);
  const reduceMotion = useSettingsStore((s) => s.reduceMotion);

  // Appearance settings are exposed as data-* attributes on <html> and consumed by index.css.
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.density = density;
    root.dataset.artCrop = artCrop;
    root.dataset.reduceMotion = reduceMotion;
  }, [density, artCrop, reduceMotion]);

  // Single app-level source of `--art-ambient-rgb`, derived from the current track's artwork.
  const ambientArtUrl = usePlayerStore((s) => s.playback.currentTrack?.artworkUrl);
  const ambientSeed = usePlayerStore((s) => s.playback.currentTrack?.title);
  const nowPlayingOpenForGlow = usePlayerStore((s) => s.nowPlayingOpen);
  useEffect(() => {
    let cancelled = false;
    void extractArtworkColor(ambientArtUrl, ambientSeed).then((rgb) => {
      if (!cancelled) applyArtworkAmbientCssVar(rgb);
    });
    return () => {
      cancelled = true;
    };
  }, [ambientArtUrl, ambientSeed]);
  // While the Now Playing sheet is open only its own glow layer renders.
  useEffect(() => {
    document.documentElement.dataset.npOpen = nowPlayingOpenForGlow ? '1' : '0';
  }, [nowPlayingOpenForGlow]);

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

  // Phone remote mode (Android): mirror and control a paired desktop instead of local playback.
  const remoteMode = useRemoteControlStore((s) => s.mode === 'remote' && s.activeHostId !== null);
  const remoteStatus = useRemoteControlStore((s) => s.status);
  const restoreRemote = useRemoteControlStore((s) => s.restore);
  const showRemotePanel = isAndroid && remoteMode && activeTab !== 'settings';
  useEffect(() => {
    if (isAndroid) {
      void restoreRemote();
    }
  }, [isAndroid, restoreRemote]);
  useRemoteNativeBridge(isAndroid && remoteMode);
  // Switching to remote control silences local playback so the phone and desktop never both play.
  useEffect(() => {
    if (isAndroid && remoteMode) {
      const { playback, togglePlayPause } = usePlayerStore.getState();
      if (playback.status === 'playing') {
        void togglePlayPause();
      }
    }
  }, [isAndroid, remoteMode]);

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
    void loadExtensionConfig();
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
    loadExtensionConfig,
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
    }, 30_000);
    const onOnline = () => void syncNow(true);
    const onVisible = () => {
      if (typeof document === 'undefined' || !document.hidden) {
        void syncNow(true);
      }
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('focus', onVisible);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(timer);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('focus', onVisible);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [inTauri, syncConfigured, syncNow]);

  useRemoteEvents(inTauri && !isAndroid);
  usePlaybackVolumeEvents(inTauri && !isAndroid);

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

  function dismissErrors(): void {
    clearPlayerError();
    clearPluginError();
    clearLibraryError();
    clearDownloadError();
    clearSettingsError();
    clearSyncError();
    clearUpdateError();
  }

  const screenKey = detailRoute
    ? detailRoute.kind === 'album'
      ? `album:${detailRoute.albumId}`
      : `artist:${detailRoute.artistId}`
    : activeTab;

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
      case 'queue':
        return <QueueView />;
      case 'settings':
        return <SettingsView />;
    }
  }

  return (
    <div className="pt-safe px-safe flex h-dvh w-full max-w-full flex-col overflow-hidden bg-[#0A0A09] text-[#F4F1EA]">
      {!inTauri && (
        <div className="flex items-center gap-2 border-b border-[rgba(212,163,89,0.3)] bg-[#131210] px-4 py-2 text-xs text-[#A09A8E]">
          <Info className="h-4 w-4 shrink-0 text-[#D4A359]" strokeWidth={1.5} />
          <span className="min-w-0 truncate">
            Browser preview mode: Tauri native IPC unavailable. Launch via{' '}
            <code className="rounded-[4px] bg-[#1C1B18] px-1 py-0.5 font-mono text-[#F4F1EA]">
              npm run tauri:dev:linux
            </code>{' '}
            for plugins and playback.
          </span>
        </div>
      )}

      {activeError && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 border-b border-[rgba(217,107,107,0.35)] bg-[rgba(217,107,107,0.1)] px-4 py-2 text-xs text-[#F4F1EA]"
        >
          <span className="flex min-w-0 items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0 text-[#D96B6B]" strokeWidth={1.5} />
            <span className="truncate">{activeError}</span>
          </span>
          <button
            type="button"
            aria-label="Dismiss error"
            onClick={dismissErrors}
            className="shrink-0 rounded-[6px] p-1 text-[#A09A8E] hover:bg-[#1C1B18] hover:text-[#F4F1EA]"
          >
            <X className="h-3.5 w-3.5" strokeWidth={1.5} />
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

        <main
          className={`min-w-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain bg-[#0A0A09] ${
            showRemotePanel ? 'flex flex-col' : ''
          }`}
        >
          {isMobileLayout && !showRemotePanel && (
            <header className="flex shrink-0 items-center justify-between border-b border-[rgba(244,241,234,0.08)] bg-[#0E0D0B] px-4 py-1.5">
              <VesperMark size={20} />
              <span className="rounded-full border border-[rgba(244,241,234,0.08)] bg-[#131210] px-2.5 py-0.5 text-[11px] text-[#A09A8E]">
                {isAndroid ? 'Android' : isLinuxDesktop ? 'Linux' : 'Desktop'}
              </span>
            </header>
          )}

          {offlineMode && (
            <div className="flex items-center justify-between gap-2 border-b border-[rgba(212,163,89,0.3)] bg-[#131210] px-4 py-2 text-xs text-[#F4F1EA]">
              <span className="flex min-w-0 items-center gap-2 truncate">
                <WifiOff className="h-3.5 w-3.5 shrink-0 text-[#D4A359]" strokeWidth={1.5} />
                <span className="truncate">
                  Offline-only mode — playing downloaded tracks only
                </span>
              </span>
              <button
                type="button"
                onClick={() => void setOfflineMode(false)}
                className="shrink-0 rounded-full bg-[#D4AF6A] px-2.5 py-1 text-[11px] font-semibold text-[#14110A] transition-colors hover:bg-[#E0BD7C]"
              >
                Go online
              </button>
            </div>
          )}

          {updateInfo?.available && !updateDismissed && (
            <div className="flex items-center justify-between gap-3 border-b border-[rgba(212,175,106,0.3)] bg-[#131210] px-4 py-2 text-xs text-[#F4F1EA]">
              <span className="flex min-w-0 items-center gap-2">
                <ArrowUpCircle className="h-4 w-4 shrink-0 text-[#D4AF6A]" strokeWidth={1.5} />
                <span className="truncate tabular-nums">
                  Vesper v{updateInfo.latestVersion ?? 'latest'} available
                  (current v{updateInfo.currentVersion})
                </span>
              </span>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  disabled={updateInstalling}
                  onClick={() => void installUpdate()}
                  className="inline-flex items-center gap-1 rounded-full bg-[#D4AF6A] px-2.5 py-1 text-[11px] font-semibold text-[#14110A] transition-colors hover:bg-[#E0BD7C] disabled:opacity-50"
                >
                  {updateInstalling && (
                    <Loader2 className="h-3 w-3 animate-spin" strokeWidth={1.5} />
                  )}
                  <span>{updateInstalling ? 'Updating' : 'Update now'}</span>
                </button>
                <button
                  type="button"
                  aria-label="Dismiss update banner"
                  onClick={dismissUpdateBanner}
                  className="rounded-[6px] p-1 text-[#A09A8E] hover:bg-[#1C1B18] hover:text-[#F4F1EA]"
                >
                  <X className="h-3.5 w-3.5" strokeWidth={1.5} />
                </button>
              </div>
            </div>
          )}

          {isAndroid && (!showRemotePanel || remoteStatus === 'unauthorized') && <RemoteBanner />}

          {showRemotePanel ? (
            <RemoteControlPanel />
          ) : (
            <div key={screenKey} className="screen-in min-h-full">
              {renderMainContent()}
            </div>
          )}
        </main>
      </div>

      {!showRemotePanel && <PlayerBar />}

      {isMobileLayout && !showRemotePanel && (
        <BottomNav
          activeTab={activeTab}
          onSelectTab={setActiveTab}
          queueCount={queueCount}
          downloadCount={completedDownloadCount}
        />
      )}

      <LyricsDrawer />
      {!showRemotePanel && <NowPlayingSheet />}
      <BulkSelectionBar />
      <TrackContextMenu />
      <ToastHost />
    </div>
  );
}

export default App;
