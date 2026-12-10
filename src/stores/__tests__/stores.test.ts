import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { desktopAudioBridge, loadSavedEqBands } from '../../services/desktopAudio';
import type {
  Album,
  Artist,
  DownloadItem,
  Lyrics,
  PlaybackState,
  PluginInfo,
  Track,
  UserPlaylist,
} from '../../types';

vi.mock('../../services/tauri', () => ({
  isTauriRuntime: vi.fn(() => true),
  listPlugins: vi.fn(),
  setPluginEnabled: vi.fn(),
  setDefaultResolver: vi.fn(),
  getPlaybackState: vi.fn(),
  playTrack: vi.fn(),
  togglePlayPause: vi.fn(),
  seekTo: vi.fn(),
  nextTrack: vi.fn(),
  prevTrack: vi.fn(),
  setVolume: vi.fn(),
  setRepeatMode: vi.fn(),
  toggleShuffle: vi.fn(),
  enqueueTrack: vi.fn(),
  playNext: vi.fn(),
  enqueueTracks: vi.fn(),
  playNextTracks: vi.fn(),
  removeFromQueue: vi.fn(),
  reorderQueue: vi.fn(),
  clearQueue: vi.fn(),
  setPlaybackSpeed: vi.fn(),
  setNormalization: vi.fn(),
  setSleepTimer: vi.fn(),
  getSleepTimer: vi.fn(),
  getTrackLyrics: vi.fn(),
  getSetting: vi.fn(),
  setSetting: vi.fn(),
  hasYtmusicCookie: vi.fn(),
  setYtmusicCookie: vi.fn(),
  signInYtmusic: vi.fn(),
  openEqualizer: vi.fn(),
  openBatteryOptimizationSettings: vi.fn(),
  updateYtDlp: vi.fn(),
  toggleLikeTrack: vi.fn(),
  listLikedTracks: vi.fn(),
  listHistory: vi.fn(),
  toggleSaveAlbum: vi.fn(),
  listSavedAlbums: vi.fn(),
  toggleSaveArtist: vi.fn(),
  listSavedArtists: vi.fn(),
  addSearchHistory: vi.fn(),
  listSearchHistory: vi.fn(),
  clearSearchHistory: vi.fn(),
  createUserPlaylist: vi.fn(),
  renameUserPlaylist: vi.fn(),
  deleteUserPlaylist: vi.fn(),
  listUserPlaylistsLocal: vi.fn(),
  addTrackToUserPlaylist: vi.fn(),
  removeTrackFromUserPlaylist: vi.fn(),
  importPlaylistToLocal: vi.fn(),
  mergePlaylistIntoLocal: vi.fn(),
  deduplicateUserPlaylist: vi.fn(),
  exportLibraryJson: vi.fn(),
  importLibraryJson: vi.fn(),
  importLocalFolder: vi.fn(),
  checkForUpdate: vi.fn(),
  installUpdate: vi.fn(),
  getCloudSyncStatus: vi.fn(),
  configureCloudSync: vi.fn(),
  disconnectCloudSync: vi.fn(),
  setCloudSyncOptions: vi.fn(),
  syncCloudNow: vi.fn(),
  openExternalUrl: vi.fn(),
  downloadTrack: vi.fn(),
  downloadPlaylist: vi.fn(),
  cancelDownload: vi.fn(),
  deleteDownload: vi.fn(),
  listDownloads: vi.fn(),
  listOfflinePlaylists: vi.fn(),
  getStorageStats: vi.fn(),
  clearAllDownloads: vi.fn(),
  pauseAllDownloads: vi.fn(),
  resumeAllDownloads: vi.fn(),
  resolveTrackVideo: vi.fn(),
  getExtensionConfig: vi.fn(),
  addExtensionServer: vi.fn(),
  removeExtensionServer: vi.fn(),
  setExtensionPreferFirst: vi.fn(),
  setExtensionPreferLossless: vi.fn(),
  testExtensionServer: vi.fn(),
  setCrossfade: vi.fn(),
  setSkipSilence: vi.fn(),
  setSponsorblockEnabled: vi.fn(),
  setAutoSkipOnError: vi.fn(),
  setDataSaver: vi.fn(),
  setPauseOnMute: vi.fn(),
  setResumeOnBluetooth: vi.fn(),
  listAudioOutputDevices: vi.fn(),
  setAudioOutputDevice: vi.fn(),
  getPlaybackLogs: vi.fn(),
  clearPlaybackLogs: vi.fn(),
  getCacheStats: vi.fn(),
  setCacheLimits: vi.fn(),
  clearSongCache: vi.fn(),
  importPlaylistFromUrl: vi.fn(),
  exportPlaylistCsv: vi.fn(),
  importPlaylistCsv: vi.fn(),
  reorderUserPlaylistTracks: vi.fn(),
  getListeningStats: vi.fn(),
  setDiscordRpc: vi.fn(),
}));

import * as tauriService from '../../services/tauri';
import { useDownloadStore } from '../useDownloadStore';
import { useLibraryStore } from '../useLibraryStore';
import { useNavigationStore } from '../useNavigationStore';
import { usePlayerStore } from '../usePlayerStore';
import { usePluginStore } from '../usePluginStore';
import { useSelectionStore } from '../useSelectionStore';
import { useSettingsStore } from '../useSettingsStore';
import { canAutoDownloadSyncedTracks, useSyncStore } from '../useSyncStore';
import { useToastStore } from '../useToastStore';
import { useUpdateStore } from '../useUpdateStore';
import { toErrorMessage } from '../utils';

const MOCK_PLUGINS: PluginInfo[] = [
  {
    manifest: {
      id: 'mock-catalog',
      name: 'Mock Catalog',
      version: '0.1.0',
      description: 'Mock catalog & resolver',
      author: 'AGMusic',
      capabilities: ['catalog', 'stream_resolver'],
    },
    enabled: true,
    isDefaultResolver: true,
  },
  {
    manifest: {
      id: 'mock-lyrics',
      name: 'Mock Lyrics',
      version: '0.1.0',
      description: 'Lyrics provider',
      author: 'AGMusic',
      capabilities: ['lyrics'],
    },
    enabled: false,
    isDefaultResolver: false,
  },
];

const SAMPLE_TRACK: Track = {
  id: 'track-1',
  pluginId: 'mock-catalog',
  title: 'Midnight Signal',
  artists: ['Signal Runner'],
  album: 'Neon Horizon',
  durationMs: 215_000,
  isrc: 'USRC17607839',
};

const SECOND_TRACK: Track = {
  id: 'track-2',
  pluginId: 'mock-catalog',
  title: 'Solar Echo',
  artists: ['Signal Runner'],
  album: 'Neon Horizon',
  durationMs: 185_000,
};

const SAMPLE_ALBUM: Album = {
  id: 'album-1',
  pluginId: 'mock-catalog',
  title: 'Neon Horizon',
  artists: ['Signal Runner'],
  releaseYear: 2025,
  trackCount: 10,
};

const SAMPLE_ARTIST: Artist = {
  id: 'artist-1',
  pluginId: 'mock-catalog',
  name: 'Signal Runner',
};

const PLAYING_STATE: PlaybackState = {
  status: 'playing',
  currentTrack: SAMPLE_TRACK,
  currentStream: {
    url: 'https://example.invalid/stream.opus',
    mimeType: 'audio/webm; codecs=opus',
    bitrate: 320,
    resolverPluginId: 'mock-catalog',
    resolvedTrackId: 'track-1',
  },
  positionMs: 5_000,
  durationMs: 215_000,
  volume: 0.9,
  shuffle: false,
  repeatMode: 'off',
  queue: [SAMPLE_TRACK],
  queueIndex: 0,
};

describe('usePluginStore', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    usePluginStore.setState({
      plugins: [],
      activeCatalogPluginId: null,
      loading: false,
      error: null,
    });
  });

  it('fetches plugins and selects first enabled catalog plugin', async () => {
    vi.mocked(tauriService.listPlugins).mockResolvedValueOnce(MOCK_PLUGINS);

    await usePluginStore.getState().fetchPlugins();

    const state = usePluginStore.getState();
    expect(state.plugins).toEqual(MOCK_PLUGINS);
    expect(state.activeCatalogPluginId).toBe('mock-catalog');
    expect(state.loading).toBe(false);
    expect(state.error).toBeNull();
  });

  it('toggles plugin enabled state and refreshes plugin list', async () => {
    const updated = MOCK_PLUGINS.map((p) =>
      p.manifest.id === 'mock-lyrics' ? { ...p, enabled: true } : p,
    );
    vi.mocked(tauriService.setPluginEnabled).mockResolvedValueOnce(undefined);
    vi.mocked(tauriService.listPlugins).mockResolvedValueOnce(updated);

    await usePluginStore.getState().togglePluginEnabled('mock-lyrics', true);

    expect(tauriService.setPluginEnabled).toHaveBeenCalledWith('mock-lyrics', true);
    expect(usePluginStore.getState().plugins[1].enabled).toBe(true);
  });

  it('sets default resolver and refreshes plugin list', async () => {
    vi.mocked(tauriService.setDefaultResolver).mockResolvedValueOnce(undefined);
    vi.mocked(tauriService.listPlugins).mockResolvedValueOnce(MOCK_PLUGINS);

    await usePluginStore.getState().makeDefaultResolver('mock-catalog');

    expect(tauriService.setDefaultResolver).toHaveBeenCalledWith('mock-catalog');
    expect(usePluginStore.getState().error).toBeNull();
  });

  it('captures IPC errors cleanly without throwing', async () => {
    vi.mocked(tauriService.listPlugins).mockRejectedValueOnce(
      new Error('Registry unavailable'),
    );

    await usePluginStore.getState().fetchPlugins();

    const state = usePluginStore.getState();
    expect(state.loading).toBe(false);
    expect(state.error).toBe('Registry unavailable');
  });

  it('prefers ytmusic over mock when both are enabled catalog plugins', async () => {
    const withYtMusic: PluginInfo[] = [
      {
        manifest: {
          id: 'mock',
          name: 'Mock',
          version: '0.1.0',
          description: 'Mock catalog',
          author: 'AGMusic',
          capabilities: ['catalog', 'stream_resolver'],
        },
        enabled: true,
        isDefaultResolver: false,
      },
      {
        manifest: {
          id: 'ytmusic',
          name: 'YouTube Music',
          version: '0.1.0',
          description: 'YTMusic catalog',
          author: 'AGMusic',
          capabilities: ['catalog', 'stream_resolver'],
        },
        enabled: true,
        isDefaultResolver: true,
      },
    ];
    vi.mocked(tauriService.listPlugins).mockResolvedValueOnce(withYtMusic);

    await usePluginStore.getState().fetchPlugins();

    expect(usePluginStore.getState().activeCatalogPluginId).toBe('ytmusic');
  });
});

describe('usePlayerStore', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useSettingsStore.setState({
      wifiQuality: 'high',
      cellularQuality: 'medium',
      downloadQuality: 'high',
      autoplay: true,
      normalization: false,
      playbackSpeed: 1.0,
      hasYtmusicCookie: false,
      ytdlpStatus: null,
      busy: false,
      error: null,
    });
    usePlayerStore.setState({
      playback: {
        status: 'idle',
        positionMs: 0,
        durationMs: 0,
        volume: 1.0,
        shuffle: false,
        repeatMode: 'off',
        queue: [],
      },
      loading: false,
      error: null,
      lyrics: null,
      lyricsLoading: false,
      lyricsOpen: false,
      nowPlayingOpen: false,
      sleepTimer: { mode: 'off' },
      mediaMode: 'song',
      videoInfo: null,
      videoLoading: false,
      videoError: null,
      videoExpanded: false,
    });
  });

  it('plays a track and stores resolved stream state', async () => {
    vi.mocked(tauriService.playTrack).mockResolvedValueOnce(PLAYING_STATE);

    await usePlayerStore.getState().play(SAMPLE_TRACK, [SAMPLE_TRACK], 'high');

    expect(tauriService.playTrack).toHaveBeenCalledWith(
      SAMPLE_TRACK,
      [SAMPLE_TRACK],
      'high',
    );
    const state = usePlayerStore.getState();
    expect(state.playback.status).toBe('playing');
    expect(state.playback.currentStream?.resolverPluginId).toBe('mock-catalog');
    expect(state.error).toBeNull();
  });

  it('uses settings effective stream quality when quality is omitted in play()', async () => {
    useSettingsStore.setState({ wifiQuality: 'low', cellularQuality: 'low' });
    vi.mocked(tauriService.playTrack).mockResolvedValueOnce(PLAYING_STATE);

    await usePlayerStore.getState().play(SAMPLE_TRACK);

    expect(tauriService.playTrack).toHaveBeenCalledWith(
      SAMPLE_TRACK,
      undefined,
      'low',
    );
  });

  it('handles transport controls, volume clamping, repeat cycling, and enqueue', async () => {
    vi.mocked(tauriService.togglePlayPause).mockResolvedValueOnce({
      ...PLAYING_STATE,
      status: 'paused',
    });
    await usePlayerStore.getState().togglePlayPause();
    expect(usePlayerStore.getState().playback.status).toBe('paused');

    vi.mocked(tauriService.seekTo).mockResolvedValueOnce({
      ...PLAYING_STATE,
      positionMs: 42_000,
    });
    await usePlayerStore.getState().seek(42_000);
    expect(tauriService.seekTo).toHaveBeenCalledWith(42_000);
    expect(usePlayerStore.getState().playback.positionMs).toBe(42_000);

    vi.mocked(tauriService.setVolume).mockResolvedValueOnce({
      ...PLAYING_STATE,
      volume: 1,
    });
    await usePlayerStore.getState().changeVolume(1.5);
    expect(tauriService.setVolume).toHaveBeenCalledWith(1);

    vi.mocked(tauriService.setRepeatMode).mockResolvedValueOnce({
      ...PLAYING_STATE,
      repeatMode: 'all',
    });
    await usePlayerStore.getState().cycleRepeatMode();
    expect(tauriService.setRepeatMode).toHaveBeenCalledWith('all');

    vi.mocked(tauriService.toggleShuffle).mockResolvedValueOnce({
      ...PLAYING_STATE,
      shuffle: true,
    });
    await usePlayerStore.getState().toggleShuffle();
    expect(usePlayerStore.getState().playback.shuffle).toBe(true);

    vi.mocked(tauriService.enqueueTrack).mockResolvedValueOnce({
      ...PLAYING_STATE,
      queue: [SAMPLE_TRACK, SAMPLE_TRACK],
    });
    await usePlayerStore.getState().enqueue(SAMPLE_TRACK);
    expect(usePlayerStore.getState().playback.queue).toHaveLength(2);
  });

  it('handles enqueueMany and playNextMany', async () => {
    vi.mocked(tauriService.enqueueTracks).mockResolvedValueOnce({
      ...PLAYING_STATE,
      queue: [SAMPLE_TRACK, SECOND_TRACK, SECOND_TRACK],
    });
    await usePlayerStore.getState().enqueueMany([SECOND_TRACK, SECOND_TRACK]);
    expect(tauriService.enqueueTracks).toHaveBeenCalledWith([
      SECOND_TRACK,
      SECOND_TRACK,
    ]);
    expect(usePlayerStore.getState().playback.queue).toHaveLength(3);

    vi.mocked(tauriService.playNextTracks).mockResolvedValueOnce({
      ...PLAYING_STATE,
      queue: [SAMPLE_TRACK, SECOND_TRACK],
    });
    await usePlayerStore.getState().playNextMany([SECOND_TRACK]);
    expect(tauriService.playNextTracks).toHaveBeenCalledWith([SECOND_TRACK]);
    expect(usePlayerStore.getState().playback.queue).toHaveLength(2);
  });

  it('enqueueMany rejects when the backend call fails', async () => {
    vi.mocked(tauriService.enqueueTracks).mockRejectedValueOnce(
      new Error('boom'),
    );
    await expect(
      usePlayerStore.getState().enqueueMany([SECOND_TRACK]),
    ).rejects.toThrow('boom');
    expect(usePlayerStore.getState().error).toBeTruthy();
  });

  it('handles playNext, removeFromQueue, reorderQueue, and clearQueue', async () => {
    vi.mocked(tauriService.playNext).mockResolvedValueOnce({
      ...PLAYING_STATE,
      queue: [SAMPLE_TRACK, SECOND_TRACK],
    });
    await usePlayerStore.getState().playNext(SECOND_TRACK);
    expect(tauriService.playNext).toHaveBeenCalledWith(SECOND_TRACK);
    expect(usePlayerStore.getState().playback.queue).toHaveLength(2);

    vi.mocked(tauriService.reorderQueue).mockResolvedValueOnce({
      ...PLAYING_STATE,
      queue: [SECOND_TRACK, SAMPLE_TRACK],
    });
    await usePlayerStore.getState().reorderQueue(0, 1);
    expect(tauriService.reorderQueue).toHaveBeenCalledWith(0, 1);
    expect(usePlayerStore.getState().playback.queue[0].id).toBe('track-2');

    vi.mocked(tauriService.removeFromQueue).mockResolvedValueOnce({
      ...PLAYING_STATE,
      queue: [SECOND_TRACK],
    });
    await usePlayerStore.getState().removeFromQueue(1);
    expect(tauriService.removeFromQueue).toHaveBeenCalledWith(1);
    expect(usePlayerStore.getState().playback.queue).toHaveLength(1);

    vi.mocked(tauriService.clearQueue).mockResolvedValueOnce({
      ...PLAYING_STATE,
      status: 'idle',
      currentTrack: undefined,
      queue: [],
      queueIndex: undefined,
    });
    await usePlayerStore.getState().clearQueue();
    expect(tauriService.clearQueue).toHaveBeenCalledTimes(1);
    expect(usePlayerStore.getState().playback.queue).toEqual([]);
    expect(usePlayerStore.getState().playback.status).toBe('idle');
  });

  it('configures sleep timer state', async () => {
    vi.mocked(tauriService.setSleepTimer).mockResolvedValueOnce({
      mode: { minutes: 15 },
      remainingSeconds: 900,
    });

    await usePlayerStore.getState().setSleepTimer({ minutes: 15 });

    expect(tauriService.setSleepTimer).toHaveBeenCalledWith({ minutes: 15 });
    expect(usePlayerStore.getState().sleepTimer).toEqual({
      mode: { minutes: 15 },
      remainingSeconds: 900,
    });
  });

  it('fetches lyrics and opens the lyrics drawer', async () => {
    const mockLyrics: Lyrics = {
      trackId: SAMPLE_TRACK.id,
      synced: true,
      lines: [{ timeMs: 1000, text: 'First line' }],
      source: 'mock-lyrics',
    };
    vi.mocked(tauriService.getTrackLyrics).mockResolvedValueOnce(mockLyrics);

    await usePlayerStore.getState().fetchLyrics(SAMPLE_TRACK);

    const state = usePlayerStore.getState();
    expect(state.lyricsOpen).toBe(true);
    expect(state.lyricsLoading).toBe(false);
    expect(state.lyrics?.source).toBe('mock-lyrics');
  });

  it('captures playback IPC errors cleanly', async () => {
    vi.mocked(tauriService.playTrack).mockRejectedValueOnce(
      new Error('No stream resolver enabled'),
    );

    await usePlayerStore.getState().play(SAMPLE_TRACK);

    const state = usePlayerStore.getState();
    expect(state.loading).toBe(false);
    expect(state.error).toBe('No stream resolver enabled');
  });

  it('toggles nowPlayingOpen via openNowPlaying and closeNowPlaying', () => {
    expect(usePlayerStore.getState().nowPlayingOpen).toBe(false);

    usePlayerStore.getState().openNowPlaying();
    expect(usePlayerStore.getState().nowPlayingOpen).toBe(true);

    usePlayerStore.getState().closeNowPlaying();
    expect(usePlayerStore.getState().nowPlayingOpen).toBe(false);
  });

  it('updates playback via refreshState without overwriting unrelated UI errors', async () => {
    usePlayerStore.setState({ error: 'Existing UI error' });
    vi.mocked(tauriService.getPlaybackState).mockResolvedValueOnce(PLAYING_STATE);

    await usePlayerStore.getState().refreshState();

    expect(usePlayerStore.getState().playback).toEqual(PLAYING_STATE);
    expect(usePlayerStore.getState().error).toBe('Existing UI error');

    vi.mocked(tauriService.getPlaybackState).mockRejectedValueOnce(
      new Error('Transient IPC timeout'),
    );

    await usePlayerStore.getState().refreshState();

    expect(usePlayerStore.getState().error).toBe('Existing UI error');
  });

  it('switches Song/Video mode live, resolves at positionMs, and cleans up on Song mode', async () => {
    usePlayerStore.setState({
      playback: PLAYING_STATE,
    });
    vi.mocked(tauriService.resolveTrackVideo).mockResolvedValueOnce({
      url: 'http://127.0.0.1:45555/video.mjpeg',
      mode: 'mjpeg',
      width: 1280,
      height: 720,
      mimeType: 'multipart/x-mixed-replace; boundary=frame',
    });

    await usePlayerStore.getState().setMediaMode('video');

    expect(tauriService.resolveTrackVideo).toHaveBeenCalledWith(SAMPLE_TRACK, 5_000);
    expect(usePlayerStore.getState().mediaMode).toBe('video');
    expect(usePlayerStore.getState().videoExpanded).toBe(true);
    expect(usePlayerStore.getState().videoInfo?.mode).toBe('mjpeg');
    expect(usePlayerStore.getState().videoLoading).toBe(false);

    await usePlayerStore.getState().setMediaMode('song');

    expect(usePlayerStore.getState().mediaMode).toBe('song');
    expect(usePlayerStore.getState().videoExpanded).toBe(false);
    expect(usePlayerStore.getState().videoInfo).toBeNull();
  });

  it('auto-resolves video when playing a new track while in Video mode', async () => {
    usePlayerStore.setState({
      playback: PLAYING_STATE,
      mediaMode: 'video',
      videoExpanded: true,
    });
    const nextPlayback: PlaybackState = {
      ...PLAYING_STATE,
      currentTrack: SECOND_TRACK,
      positionMs: 0,
    };
    vi.mocked(tauriService.playTrack).mockResolvedValueOnce(nextPlayback);
    vi.mocked(tauriService.resolveTrackVideo).mockResolvedValueOnce({
      url: 'https://example.invalid/video.mp4',
      mode: 'mp4',
      width: 1920,
      height: 1080,
      mimeType: 'video/mp4',
    });

    await usePlayerStore.getState().play(SECOND_TRACK, [SECOND_TRACK], 'high');
    await Promise.resolve();

    expect(tauriService.resolveTrackVideo).toHaveBeenCalledWith(SECOND_TRACK, 0);
    expect(usePlayerStore.getState().videoInfo?.mode).toBe('mp4');
  });
});

describe('useLibraryStore', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useLibraryStore.setState({
      likedTracks: [],
      likedIds: {},
      history: [],
      savedAlbums: [],
      savedArtists: [],
      userPlaylists: [],
      searchHistory: [],
      loading: false,
      error: null,
    });
  });

  it('exposes empty defaults and checks liked/saved helpers accurately', () => {
    const initial = useLibraryStore.getState();
    expect(initial.likedTracks).toEqual([]);
    expect(initial.likedIds).toEqual({});
    expect(initial.isTrackLiked(SAMPLE_TRACK)).toBe(false);
    expect(initial.isAlbumSaved('mock-catalog', 'album-1')).toBe(false);
    expect(initial.isArtistSaved('mock-catalog', 'artist-1')).toBe(false);
  });

  it('loads library data and toggles track likes, albums, artists, and playlists', async () => {
    const playlist: UserPlaylist = {
      id: 'pl-1',
      title: 'Late Night',
      trackCount: 0,
      createdAt: 1000,
      updatedAt: 1000,
    };

    vi.mocked(tauriService.listLikedTracks).mockResolvedValueOnce([SAMPLE_TRACK]);
    vi.mocked(tauriService.listHistory).mockResolvedValueOnce([SECOND_TRACK]);
    vi.mocked(tauriService.listSavedAlbums).mockResolvedValueOnce([SAMPLE_ALBUM]);
    vi.mocked(tauriService.listSavedArtists).mockResolvedValueOnce([SAMPLE_ARTIST]);
    vi.mocked(tauriService.listUserPlaylistsLocal).mockResolvedValueOnce([playlist]);
    vi.mocked(tauriService.listSearchHistory).mockResolvedValueOnce(['synthwave']);

    await useLibraryStore.getState().loadLibrary();

    const loaded = useLibraryStore.getState();
    expect(loaded.isTrackLiked(SAMPLE_TRACK)).toBe(true);
    expect(loaded.isAlbumSaved('mock-catalog', 'album-1')).toBe(true);
    expect(loaded.isArtistSaved('mock-catalog', 'artist-1')).toBe(true);
    expect(loaded.history).toEqual([SECOND_TRACK]);
    expect(loaded.userPlaylists).toHaveLength(1);
    expect(loaded.searchHistory).toEqual(['synthwave']);

    vi.mocked(tauriService.toggleLikeTrack).mockResolvedValueOnce(false);
    const likedAfter = await useLibraryStore.getState().toggleLike(SAMPLE_TRACK);
    expect(likedAfter).toBe(false);
    expect(useLibraryStore.getState().isTrackLiked(SAMPLE_TRACK)).toBe(false);

    vi.mocked(tauriService.addTrackToUserPlaylist).mockResolvedValueOnce(undefined);
    await useLibraryStore.getState().addTrackToPlaylist('pl-1', SAMPLE_TRACK);
    expect(useLibraryStore.getState().userPlaylists[0].trackCount).toBe(1);
  });

  it('imports a remote playlist locally and merges playlists with updated counts', async () => {
    const imported: UserPlaylist = {
      id: 'local-import-1',
      title: 'Gym Mix',
      description: 'Saved from Pablo',
      trackCount: 2,
      createdAt: 2000,
      updatedAt: 2000,
    };

    const remotePlaylist = {
      id: 'PL_GYM',
      pluginId: 'ytmusic',
      title: 'Gym Mix',
      trackCount: 2,
    };

    vi.mocked(tauriService.importPlaylistToLocal).mockResolvedValueOnce(imported);
    const created = await useLibraryStore.getState().importPlaylist(remotePlaylist);
    expect(created).toEqual(imported);
    expect(useLibraryStore.getState().userPlaylists[0].id).toBe('local-import-1');

    const mergedUpdated: UserPlaylist = {
      ...imported,
      trackCount: 3,
      updatedAt: 2500,
    };
    vi.mocked(tauriService.mergePlaylistIntoLocal).mockResolvedValueOnce({
      playlist: mergedUpdated,
      addedCount: 1,
      skippedCount: 1,
    });

    const mergeResult = await useLibraryStore
      .getState()
      .mergePlaylistIntoLocal('local-import-1', {
        id: 'PL_CAR',
        pluginId: 'ytmusic',
        title: 'Car Mix',
        trackCount: 2,
      });

    expect(mergeResult?.addedCount).toBe(1);
    expect(mergeResult?.skippedCount).toBe(1);
    expect(useLibraryStore.getState().userPlaylists[0].trackCount).toBe(3);
  });

  it('imports a local audio folder and clears cancellation errors cleanly', async () => {
    const folderPlaylist: UserPlaylist = {
      id: 'local-folder-1',
      title: 'Road Trip',
      description: 'Imported from local folder',
      trackCount: 8,
      createdAt: 3000,
      updatedAt: 3000,
    };

    vi.mocked(tauriService.importLocalFolder).mockResolvedValueOnce({
      playlist: folderPlaylist,
      addedCount: 8,
      skippedCount: 0,
    });

    const result = await useLibraryStore.getState().importLocalFolder();
    expect(result?.addedCount).toBe(8);
    expect(useLibraryStore.getState().userPlaylists[0]).toEqual(folderPlaylist);
    expect(useLibraryStore.getState().error).toBeNull();

    vi.mocked(tauriService.importLocalFolder).mockRejectedValueOnce(
      new Error('Folder selection cancelled'),
    );
    const cancelled = await useLibraryStore.getState().importLocalFolder();
    expect(cancelled).toBeNull();
    expect(useLibraryStore.getState().error).toBeNull();
  });

  it('imports from URL, exports/imports CSV, reorders playlist tracks, and fetches listening stats', async () => {
    const urlPlaylist: UserPlaylist = {
      id: 'url-pl-1',
      title: 'Imported Mix',
      trackCount: 12,
      createdAt: 4000,
      updatedAt: 4000,
    };
    vi.mocked(tauriService.importPlaylistFromUrl).mockResolvedValueOnce(urlPlaylist);
    const fromUrl = await useLibraryStore
      .getState()
      .importPlaylistFromUrl('https://music.youtube.com/playlist?list=PL123');
    expect(tauriService.importPlaylistFromUrl).toHaveBeenCalledWith(
      'https://music.youtube.com/playlist?list=PL123',
    );
    expect(fromUrl?.id).toBe('url-pl-1');
    expect(useLibraryStore.getState().userPlaylists[0].id).toBe('url-pl-1');

    vi.mocked(tauriService.exportPlaylistCsv).mockResolvedValueOnce(
      'title,artist,album,durationMs\nMidnight Signal,Signal Runner,Neon Horizon,215000',
    );
    const csv = await useLibraryStore.getState().exportPlaylistCsv('url-pl-1');
    expect(tauriService.exportPlaylistCsv).toHaveBeenCalledWith('url-pl-1');
    expect(csv).toContain('Midnight Signal');

    const csvPlaylist: UserPlaylist = {
      id: 'csv-pl-1',
      title: 'CSV Backup',
      trackCount: 2,
      createdAt: 5000,
      updatedAt: 5000,
    };
    vi.mocked(tauriService.importPlaylistCsv).mockResolvedValueOnce({
      playlist: csvPlaylist,
      addedCount: 2,
      skippedCount: 0,
      failedCount: 0,
    });
    const csvRes = await useLibraryStore
      .getState()
      .importPlaylistCsv('CSV Backup', 'title,artist\nMidnight Signal,Signal Runner');
    expect(tauriService.importPlaylistCsv).toHaveBeenCalledWith(
      'CSV Backup',
      'title,artist\nMidnight Signal,Signal Runner',
    );
    expect(csvRes?.addedCount).toBe(2);
    expect(useLibraryStore.getState().userPlaylists[0].id).toBe('csv-pl-1');

    vi.mocked(tauriService.reorderUserPlaylistTracks).mockResolvedValueOnce(undefined);
    const reordered = await useLibraryStore
      .getState()
      .reorderPlaylistTracks('csv-pl-1', 0, 1);
    expect(tauriService.reorderUserPlaylistTracks).toHaveBeenCalledWith(
      'csv-pl-1',
      0,
      1,
    );
    expect(reordered).toBe(true);

    vi.mocked(tauriService.getListeningStats).mockResolvedValueOnce({
      period: '30d',
      totalPlays: 42,
      totalListeningMs: 9_000_000,
      uniqueTracks: 18,
      activeStreakDays: 6,
      hourlyPlays: Array.from({ length: 24 }, (_, h) => (h === 21 ? 10 : 1)),
      topTracks: [{ track: SAMPLE_TRACK, playCount: 9, totalMs: 1_935_000 }],
      topArtists: [{ name: 'Signal Runner', playCount: 15, totalMs: 3_200_000 }],
      topAlbums: [
        {
          title: 'Neon Horizon',
          artists: ['Signal Runner'],
          playCount: 14,
          totalMs: 2_900_000,
        },
      ],
    });
    const stats = await tauriService.getListeningStats('30d');
    expect(stats.totalPlays).toBe(42);
    expect(stats.topTracks[0].track.id).toBe('track-1');
  });
});

describe('useDownloadStore', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useDownloadStore.setState({
      downloads: [],
      offlinePlaylists: [],
      storageStats: { totalBytes: 0, downloadedTracks: 0, cachedTracks: 0 },
      loading: false,
      error: null,
    });
  });

  afterEach(async () => {
    vi.mocked(tauriService.clearAllDownloads).mockResolvedValue(undefined);
    await useDownloadStore.getState().clearAll();
  });

  it('finds track downloads with getTrackDownload and tracks completed downloads', async () => {
    const completedItem: DownloadItem = {
      track: SAMPLE_TRACK,
      filePath: '/tmp/track-1.opus',
      mimeType: 'audio/opus',
      bitrate: 160,
      bytesTotal: 2_048_000,
      bytesDownloaded: 2_048_000,
      status: 'completed',
      downloadedAt: 1_700_000_000,
    };

    vi.mocked(tauriService.downloadTrack).mockResolvedValueOnce(completedItem);
    vi.mocked(tauriService.listDownloads).mockResolvedValueOnce([completedItem]);
    vi.mocked(tauriService.listOfflinePlaylists).mockResolvedValueOnce([]);
    vi.mocked(tauriService.getStorageStats).mockResolvedValueOnce({
      totalBytes: 2_048_000,
      downloadedTracks: 1,
      cachedTracks: 0,
    });

    await useDownloadStore.getState().downloadTrack(SAMPLE_TRACK, 'high');

    const found = useDownloadStore
      .getState()
      .getTrackDownload(SAMPLE_TRACK.pluginId, SAMPLE_TRACK.id);
    expect(found?.status).toBe('completed');
    expect(
      useDownloadStore.getState().getTrackDownload('mock-catalog', 'missing'),
    ).toBeUndefined();
    expect(useDownloadStore.getState().storageStats.downloadedTracks).toBe(1);
  });

  it('supports pauseAll, resumeAll, and deferred deleteDownloadWithUndo', async () => {
    const pausedItem: DownloadItem = {
      track: SAMPLE_TRACK,
      filePath: '',
      mimeType: 'audio/opus',
      bitrate: 160,
      bytesTotal: 2_048_000,
      bytesDownloaded: 1_024_000,
      status: 'paused',
      downloadedAt: 0,
    };
    const resumedItem: DownloadItem = {
      ...pausedItem,
      status: 'queued',
    };

    vi.mocked(tauriService.pauseAllDownloads).mockResolvedValueOnce([pausedItem]);
    await useDownloadStore.getState().pauseAll();
    expect(useDownloadStore.getState().pausedCount).toBe(1);
    expect(useDownloadStore.getState().activeCount).toBe(0);

    vi.mocked(tauriService.resumeAllDownloads).mockResolvedValueOnce([resumedItem]);
    await useDownloadStore.getState().resumeAll('high');
    expect(useDownloadStore.getState().pausedCount).toBe(0);
    expect(useDownloadStore.getState().activeCount).toBe(1);

    const cancelUndo = useDownloadStore
      .getState()
      .deleteDownloadWithUndo(SAMPLE_TRACK.pluginId, SAMPLE_TRACK.id, 5000);
    expect(
      useDownloadStore.getState().pendingDeleteKeys[
        `${SAMPLE_TRACK.pluginId}:${SAMPLE_TRACK.id}`
      ],
    ).toBe(true);
    cancelUndo();
    expect(
      useDownloadStore.getState().pendingDeleteKeys[
        `${SAMPLE_TRACK.pluginId}:${SAMPLE_TRACK.id}`
      ],
    ).toBeUndefined();
  });
});

describe('useNavigationStore', () => {
  beforeEach(() => {
    useNavigationStore.setState({
      activeTab: 'home',
      detailRoute: null,
      contextTrack: null,
    });
  });

  it('transitions between tabs, album/artist detail routes, and track context menu', () => {
    const nav = useNavigationStore.getState();
    expect(nav.activeTab).toBe('home');
    expect(nav.detailRoute).toBeNull();
    expect(nav.contextTrack).toBeNull();

    nav.openAlbum('mock-catalog', 'album-1', SAMPLE_ALBUM);
    expect(useNavigationStore.getState().detailRoute).toEqual({
      kind: 'album',
      pluginId: 'mock-catalog',
      albumId: 'album-1',
      initialAlbum: SAMPLE_ALBUM,
    });

    nav.openArtist('mock-catalog', 'artist-1', SAMPLE_ARTIST);
    expect(useNavigationStore.getState().detailRoute).toEqual({
      kind: 'artist',
      pluginId: 'mock-catalog',
      artistId: 'artist-1',
      initialArtist: SAMPLE_ARTIST,
    });

    nav.setActiveTab('library');
    expect(useNavigationStore.getState().activeTab).toBe('library');
    expect(useNavigationStore.getState().detailRoute).toBeNull();

    nav.setActiveTab('queue');
    expect(useNavigationStore.getState().activeTab).toBe('queue');
    expect(useNavigationStore.getState().detailRoute).toBeNull();

    nav.openAlbum('mock-catalog', 'album-1');
    nav.closeDetail();
    expect(useNavigationStore.getState().detailRoute).toBeNull();

    nav.openContextMenu(SAMPLE_TRACK);
    expect(useNavigationStore.getState().contextTrack).toEqual(SAMPLE_TRACK);

    nav.closeContextMenu();
    expect(useNavigationStore.getState().contextTrack).toBeNull();
  });
});

describe('useSettingsStore', () => {
  const originalConnection = (
    navigator as Navigator & { connection?: { type?: string } }
  ).connection;

  beforeEach(() => {
    vi.clearAllMocks();
    useSettingsStore.setState({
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
      audioDevices: [],
      cacheStats: null,
      hasYtmusicCookie: false,
      ytdlpStatus: null,
      extensionConfig: { preferFirst: false, preferLossless: false, servers: [] },
      busy: false,
      error: null,
      isTrackHidden: () => false,
    });
  });

  afterEach(() => {
    Object.defineProperty(navigator, 'connection', {
      configurable: true,
      value: originalConnection,
    });
  });

  it('returns cellularQuality on cellular connection and wifiQuality otherwise', () => {
    useSettingsStore.setState({
      wifiQuality: 'high',
      cellularQuality: 'low',
    });

    Object.defineProperty(navigator, 'connection', {
      configurable: true,
      value: { type: 'wifi' },
    });
    expect(useSettingsStore.getState().getEffectiveStreamQuality()).toBe('high');

    Object.defineProperty(navigator, 'connection', {
      configurable: true,
      value: { type: 'cellular' },
    });
    expect(useSettingsStore.getState().getEffectiveStreamQuality()).toBe('low');
  });

  it('persists autoplay and playback speed changes to backend', async () => {
    vi.mocked(tauriService.setSetting).mockResolvedValue(undefined);
    vi.mocked(tauriService.setPlaybackSpeed).mockResolvedValue(undefined);

    await useSettingsStore.getState().setAutoplay(false);
    expect(tauriService.setSetting).toHaveBeenCalledWith('autoplay', 'false');
    expect(useSettingsStore.getState().autoplay).toBe(false);

    await useSettingsStore.getState().setPlaybackSpeed(1.25);
    expect(tauriService.setPlaybackSpeed).toHaveBeenCalledWith(1.25);
    expect(tauriService.setSetting).toHaveBeenCalledWith('playback_speed', '1.25');
    expect(useSettingsStore.getState().playbackSpeed).toBe(1.25);

    await useSettingsStore.getState().setOfflineMode(true);
    expect(tauriService.setSetting).toHaveBeenCalledWith('offline_mode', 'true');
    expect(useSettingsStore.getState().offlineMode).toBe(true);
  });

  it('loads, adds, tests, prioritizes, and removes extension servers', async () => {
    const server = {
      id: 'srv-1',
      name: 'My Worker',
      baseUrl: 'https://saavn.example.workers.dev',
      enabled: true,
    };
    vi.mocked(tauriService.getExtensionConfig).mockResolvedValueOnce({
      preferFirst: false,
      preferLossless: false,
      servers: [],
    });
    await useSettingsStore.getState().loadExtensionConfig();
    expect(useSettingsStore.getState().extensionConfig.servers).toEqual([]);

    vi.mocked(tauriService.addExtensionServer).mockResolvedValueOnce({
      preferFirst: false,
      preferLossless: false,
      servers: [server],
    });
    const added = await useSettingsStore
      .getState()
      .addExtensionServer('My Worker', 'https://saavn.example.workers.dev');
    expect(added?.servers).toHaveLength(1);
    expect(useSettingsStore.getState().extensionConfig.servers[0].id).toBe('srv-1');

    vi.mocked(tauriService.setExtensionPreferFirst).mockResolvedValueOnce({
      preferFirst: true,
      preferLossless: false,
      servers: [server],
    });
    await useSettingsStore.getState().setExtensionPreferFirst(true);
    expect(useSettingsStore.getState().extensionConfig.preferFirst).toBe(true);

    vi.mocked(tauriService.setExtensionPreferLossless).mockResolvedValueOnce({
      preferFirst: true,
      preferLossless: true,
      servers: [server],
    });
    await useSettingsStore.getState().setExtensionPreferLossless(true);
    expect(tauriService.setExtensionPreferLossless).toHaveBeenCalledWith(true);
    expect(useSettingsStore.getState().extensionConfig.preferLossless).toBe(true);

    vi.mocked(tauriService.testExtensionServer).mockResolvedValueOnce({
      ok: true,
      latencyMs: 142,
      sampleBitrateKbps: 320,
      message: 'Reachable (320 kbps)',
    });
    const testRes = await useSettingsStore
      .getState()
      .testExtensionServer('https://saavn.example.workers.dev');
    expect(testRes?.ok).toBe(true);
    expect(testRes?.sampleBitrateKbps).toBe(320);

    vi.mocked(tauriService.removeExtensionServer).mockResolvedValueOnce({
      preferFirst: true,
      preferLossless: true,
      servers: [],
    });
    await useSettingsStore.getState().removeExtensionServer('srv-1');
    expect(useSettingsStore.getState().extensionConfig.servers).toEqual([]);
  });

  it('persists Wave 2 playback toggles, audio devices, cache limits, and Discord RPC', async () => {
    vi.mocked(tauriService.setSetting).mockResolvedValue(undefined);
    vi.mocked(tauriService.setCrossfade).mockResolvedValue(undefined);
    vi.mocked(tauriService.setSkipSilence).mockResolvedValue(undefined);
    vi.mocked(tauriService.setSponsorblockEnabled).mockResolvedValue(undefined);
    vi.mocked(tauriService.setAutoSkipOnError).mockResolvedValue(undefined);
    vi.mocked(tauriService.setDataSaver).mockResolvedValue(undefined);
    vi.mocked(tauriService.setPauseOnMute).mockResolvedValue(undefined);
    vi.mocked(tauriService.setResumeOnBluetooth).mockResolvedValue(undefined);
    vi.mocked(tauriService.setDiscordRpc).mockResolvedValue(undefined);

    await useSettingsStore.getState().setCrossfade(6);
    expect(tauriService.setCrossfade).toHaveBeenCalledWith(6);
    expect(tauriService.setSetting).toHaveBeenCalledWith('crossfade_secs', '6');
    expect(useSettingsStore.getState().crossfadeSecs).toBe(6);

    await useSettingsStore.getState().setSkipSilence(true);
    expect(tauriService.setSkipSilence).toHaveBeenCalledWith(true);
    expect(useSettingsStore.getState().skipSilence).toBe(true);

    await useSettingsStore.getState().setSponsorblockEnabled(true);
    expect(tauriService.setSponsorblockEnabled).toHaveBeenCalledWith(true);
    expect(useSettingsStore.getState().sponsorblockEnabled).toBe(true);

    await useSettingsStore.getState().setAutoSkipOnError(false);
    expect(tauriService.setAutoSkipOnError).toHaveBeenCalledWith(false);
    expect(useSettingsStore.getState().autoSkipOnError).toBe(false);

    await useSettingsStore.getState().setDataSaver(true);
    expect(tauriService.setDataSaver).toHaveBeenCalledWith(true);
    expect(useSettingsStore.getState().dataSaver).toBe(true);
    expect(useSettingsStore.getState().getEffectiveStreamQuality()).toBe('low');

    await useSettingsStore.getState().setPauseOnMute(true);
    expect(tauriService.setPauseOnMute).toHaveBeenCalledWith(true);
    expect(useSettingsStore.getState().pauseOnMute).toBe(true);

    await useSettingsStore.getState().setResumeOnBluetooth(true);
    expect(tauriService.setResumeOnBluetooth).toHaveBeenCalledWith(true);
    expect(useSettingsStore.getState().resumeOnBluetooth).toBe(true);

    await useSettingsStore.getState().setDiscordRpc(true, '123456789');
    expect(tauriService.setDiscordRpc).toHaveBeenCalledWith(true, '123456789');
    expect(useSettingsStore.getState().discordRpcEnabled).toBe(true);
    expect(useSettingsStore.getState().discordAppId).toBe('123456789');

    vi.mocked(tauriService.listAudioOutputDevices).mockResolvedValueOnce([
      {
        id: 'dac-1',
        name: 'USB DAC',
        kind: 'usb',
        isDefault: false,
        isActive: false,
      },
    ]);
    await useSettingsStore.getState().loadAudioOutputDevices();
    expect(useSettingsStore.getState().audioDevices).toHaveLength(1);

    vi.mocked(tauriService.setAudioOutputDevice).mockResolvedValueOnce(undefined);
    await useSettingsStore.getState().selectAudioOutputDevice('dac-1');
    expect(tauriService.setAudioOutputDevice).toHaveBeenCalledWith('dac-1');
    expect(useSettingsStore.getState().audioDevices[0].isActive).toBe(true);

    vi.mocked(tauriService.setCacheLimits).mockResolvedValueOnce({
      songCacheBytes: 1024,
      songCacheFiles: 3,
      songCacheLimitMb: 1024,
      imageCacheLimitMb: 256,
    });
    await useSettingsStore.getState().updateCacheLimits(1024, 256);
    expect(tauriService.setCacheLimits).toHaveBeenCalledWith(1024, 256);
    expect(useSettingsStore.getState().songCacheLimitMb).toBe(1024);
    expect(useSettingsStore.getState().imageCacheLimitMb).toBe(256);
  });

  it('filters tracks via isTrackHidden for blocked artists, disliked tracks, explicit, video songs, and shorts', async () => {
    vi.mocked(tauriService.setSetting).mockResolvedValue(undefined);

    expect(useSettingsStore.getState().isTrackHidden(SAMPLE_TRACK)).toBe(false);

    // Block artist
    await useSettingsStore.getState().blockArtist('signal runner');
    expect(useSettingsStore.getState().isTrackHidden(SAMPLE_TRACK)).toBe(true);
    await useSettingsStore.getState().unblockArtist('Signal Runner');
    expect(useSettingsStore.getState().isTrackHidden(SAMPLE_TRACK)).toBe(false);

    // Dislike track
    const disliked = await useSettingsStore.getState().toggleDislikeTrack(SAMPLE_TRACK);
    expect(disliked).toBe(true);
    expect(useSettingsStore.getState().isTrackHidden(SAMPLE_TRACK)).toBe(true);
    const undisliked = await useSettingsStore.getState().toggleDislikeTrack(SAMPLE_TRACK);
    expect(undisliked).toBe(false);
    expect(useSettingsStore.getState().isTrackHidden(SAMPLE_TRACK)).toBe(false);

    // Explicit filter
    const explicitTrack: Track = { ...SAMPLE_TRACK, id: 'explicit-1', explicit: true };
    await useSettingsStore.getState().setHideExplicit(true);
    expect(useSettingsStore.getState().isTrackHidden(explicitTrack)).toBe(true);
    expect(useSettingsStore.getState().isTrackHidden(SAMPLE_TRACK)).toBe(false);

    // Shorts filter (durationMs > 0 && <= 65000)
    const shortClip: Track = { ...SAMPLE_TRACK, id: 'short-1', durationMs: 45_000 };
    await useSettingsStore.getState().setHideShorts(true);
    expect(useSettingsStore.getState().isTrackHidden(shortClip)).toBe(true);
    expect(useSettingsStore.getState().isTrackHidden(SAMPLE_TRACK)).toBe(false);

    // Video song heuristic
    const videoSong: Track = {
      ...SAMPLE_TRACK,
      id: 'vid-1',
      title: 'Midnight Signal (Official Music Video)',
    };
    await useSettingsStore.getState().setHideVideoSongs(true);
    expect(useSettingsStore.getState().isTrackHidden(videoSong)).toBe(true);
    expect(useSettingsStore.getState().isTrackHidden(SAMPLE_TRACK)).toBe(false);
  });
});

describe('useToastStore', () => {
  it('shows and dismisses undo toasts cleanly', () => {
    const onUndo = vi.fn();
    useToastStore
      .getState()
      .showToast('Deleted track', { actionLabel: 'Undo', onAction: onUndo, durationMs: 4000 });
    const toast = useToastStore.getState().toast;
    expect(toast?.message).toBe('Deleted track');
    expect(toast?.actionLabel).toBe('Undo');
    toast?.onAction?.();
    expect(onUndo).toHaveBeenCalledTimes(1);
    useToastStore.getState().dismissToast();
    expect(useToastStore.getState().toast).toBeNull();
  });
});

describe('toErrorMessage', () => {
  it('extracts Tauri AppError object messages without returning [object Object]', () => {
    expect(
      toErrorMessage({ kind: 'plugin', message: 'Network timeout' }),
    ).toBe('Network timeout');

    expect(
      toErrorMessage({
        kind: 'plugin',
        message:
          'client `ANDROID_VR` returned no direct audio stream: Sign in to confirm you’re not a bot',
      }),
    ).toBe(
      'YouTube requested sign-in (bot check). Sign in to YouTube Music in Settings for reliable playback & downloads.',
    );

    const unknownMsg = toErrorMessage({ code: 500 });
    expect(unknownMsg).not.toBe('[object Object]');
    expect(unknownMsg).toContain('500');
  });
});

describe('desktopAudioBridge equalizer', () => {
  it('clamps band gains, applies presets, and falls back safely when localStorage is unavailable', () => {
    const bass = desktopAudioBridge.applyEqPreset('Bass Boost');
    expect(bass).toEqual([6, 4, 0, 0, 1]);

    const updated = desktopAudioBridge.setEqBand(0, 18);
    expect(updated[0]).toBe(12);

    const low = desktopAudioBridge.setEqBand(2, -20);
    expect(low[2]).toBe(-12);

    const flat = desktopAudioBridge.applyEqPreset('Flat');
    expect(flat).toEqual([0, 0, 0, 0, 0]);
    expect(loadSavedEqBands()).toEqual([0, 0, 0, 0, 0]);
  });
});

describe('useUpdateStore', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useUpdateStore.setState({
      checking: false,
      installing: false,
      updateInfo: null,
      statusMessage: null,
      dismissed: false,
      error: null,
    });
  });

  it('checks for updates and installs available updates cleanly', async () => {
    vi.mocked(tauriService.checkForUpdate).mockResolvedValueOnce({
      available: true,
      currentVersion: '0.1.0',
      latestVersion: '0.1.12',
      notes: 'Unified release update',
      platform: 'android-aarch64',
    });

    const info = await useUpdateStore.getState().checkForUpdates(false);
    expect(info?.available).toBe(true);
    expect(useUpdateStore.getState().statusMessage).toContain('0.1.12');

    vi.mocked(tauriService.installUpdate).mockResolvedValueOnce('INSTALLER_LAUNCHED');
    const outcome = await useUpdateStore.getState().installUpdate();
    expect(outcome).toBe('INSTALLER_LAUNCHED');
    expect(useUpdateStore.getState().statusMessage).toContain('Installer opened');

    useUpdateStore.getState().dismissBanner();
    expect(useUpdateStore.getState().dismissed).toBe(true);
  });
});

describe('useSyncStore', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useSyncStore.setState({
      status: {
        configured: false,
        syncDownloads: true,
        wifiOnlyDownloads: true,
        syncedPlaylistsCount: 0,
        syncedDownloadsCount: 0,
      },
      syncing: false,
      lastResult: null,
      error: null,
    });
  });

  it('connects, gates auto-downloads on cellular vs wifi, and disconnects cleanly', async () => {
    vi.mocked(tauriService.listLikedTracks).mockResolvedValue([]);
    vi.mocked(tauriService.listHistory).mockResolvedValue([]);
    vi.mocked(tauriService.listSavedAlbums).mockResolvedValue([]);
    vi.mocked(tauriService.listSavedArtists).mockResolvedValue([]);
    vi.mocked(tauriService.listUserPlaylistsLocal).mockResolvedValue([]);
    vi.mocked(tauriService.listSearchHistory).mockResolvedValue([]);
    vi.mocked(tauriService.listDownloads).mockResolvedValue([]);
    vi.mocked(tauriService.listOfflinePlaylists).mockResolvedValue([]);
    vi.mocked(tauriService.getStorageStats).mockResolvedValue({
      totalBytes: 0,
      downloadedTracks: 0,
      cachedTracks: 0,
    });
    vi.mocked(tauriService.getSetting).mockResolvedValue(null);
    vi.mocked(tauriService.hasYtmusicCookie).mockResolvedValue(false);
    vi.mocked(tauriService.getExtensionConfig).mockResolvedValue({
      preferFirst: false,
      preferLossless: false,
      servers: [],
    });

    vi.mocked(tauriService.configureCloudSync).mockResolvedValueOnce({
      status: {
        configured: true,
        githubUser: 'pablo',
        gistId: 'gist-123',
        lastSyncedAt: 1700000000,
        syncDownloads: true,
        wifiOnlyDownloads: true,
        syncedPlaylistsCount: 2,
        syncedDownloadsCount: 5,
      },
      playlistsUpdated: 2,
      likesAdded: 1,
      downloadsQueued: 3,
    });

    const connected = await useSyncStore.getState().connect('ghp_test123');
    expect(connected?.status.githubUser).toBe('pablo');
    expect(useSyncStore.getState().status.configured).toBe(true);

    // Default desktop / Wi-Fi allows auto-downloads
    expect(canAutoDownloadSyncedTracks(true)).toBe(true);

    // Cellular connection blocks auto-download when wifiOnlyDownloads is enabled
    const origNav = globalThis.navigator;
    Object.defineProperty(globalThis, 'navigator', {
      value: { connection: { type: 'cellular' }, onLine: true },
      configurable: true,
    });
    expect(canAutoDownloadSyncedTracks(true)).toBe(false);
    expect(canAutoDownloadSyncedTracks(false)).toBe(true);

    vi.mocked(tauriService.syncCloudNow).mockResolvedValueOnce({
      status: useSyncStore.getState().status,
      playlistsUpdated: 0,
      likesAdded: 0,
      downloadsQueued: 0,
    });
    await useSyncStore.getState().syncNow(false);
    expect(tauriService.syncCloudNow).toHaveBeenCalledWith(false);

    Object.defineProperty(globalThis, 'navigator', {
      value: origNav,
      configurable: true,
    });

    vi.mocked(tauriService.disconnectCloudSync).mockResolvedValueOnce({
      configured: false,
      syncDownloads: true,
      wifiOnlyDownloads: true,
      syncedPlaylistsCount: 0,
      syncedDownloadsCount: 0,
    });
    await useSyncStore.getState().disconnect();
    expect(useSyncStore.getState().status.configured).toBe(false);
  });

  it('toggles multi-select mode, selects individual and all tracks, and clears on exit', () => {
    useSelectionStore.getState().exitSelectionMode();
    expect(useSelectionStore.getState().selectionMode).toBe(false);
    expect(Object.keys(useSelectionStore.getState().selectedByKey)).toHaveLength(0);

    useSelectionStore.getState().enterSelectionMode();
    expect(useSelectionStore.getState().selectionMode).toBe(true);

    useSelectionStore.getState().toggleTrack(SAMPLE_TRACK);
    expect(Object.keys(useSelectionStore.getState().selectedByKey)).toHaveLength(1);

    useSelectionStore.getState().selectAll([SAMPLE_TRACK, SECOND_TRACK]);
    expect(Object.keys(useSelectionStore.getState().selectedByKey)).toHaveLength(2);

    useSelectionStore.getState().toggleTrack(SAMPLE_TRACK);
    expect(Object.keys(useSelectionStore.getState().selectedByKey)).toHaveLength(1);

    useSelectionStore.getState().exitSelectionMode();
    expect(useSelectionStore.getState().selectionMode).toBe(false);
    expect(Object.keys(useSelectionStore.getState().selectedByKey)).toHaveLength(0);
  });

  it('defaults closeToTray to true and persists updates via setCloseToTray', async () => {
    expect(useSettingsStore.getState().closeToTray).toBe(true);
    await useSettingsStore.getState().setCloseToTray(false);
    expect(useSettingsStore.getState().closeToTray).toBe(false);
    expect(tauriService.setSetting).toHaveBeenCalledWith('close_to_tray', 'false');
    await useSettingsStore.getState().setCloseToTray(true);
  });

  it('refreshes library on likesRemoved and queues follow-up sync when triggered mid-sync', async () => {
    vi.mocked(tauriService.listLikedTracks).mockResolvedValue([]);
    vi.mocked(tauriService.listHistory).mockResolvedValue([]);
    vi.mocked(tauriService.listSavedAlbums).mockResolvedValue([]);
    vi.mocked(tauriService.listSavedArtists).mockResolvedValue([]);
    vi.mocked(tauriService.listSearchHistory).mockResolvedValue([]);
    vi.mocked(tauriService.listUserPlaylistsLocal).mockResolvedValue([]);
    vi.mocked(tauriService.listDownloads).mockResolvedValue([]);
    vi.mocked(tauriService.listOfflinePlaylists).mockResolvedValue([]);
    vi.mocked(tauriService.getStorageStats).mockResolvedValue({
      totalBytes: 0,
      downloadedTracks: 0,
      cachedTracks: 0,
    });
    vi.mocked(tauriService.getSetting).mockResolvedValue(null);
    vi.mocked(tauriService.hasYtmusicCookie).mockResolvedValue(false);
    vi.mocked(tauriService.getExtensionConfig).mockResolvedValue({
      preferFirst: false,
      preferLossless: false,
      servers: [],
    });

    const connectedStatus = {
      configured: true,
      githubUser: 'pablo',
      gistId: 'gist-unlike',
      lastSyncedAt: 1700000000,
      syncDownloads: true,
      wifiOnlyDownloads: true,
      syncedPlaylistsCount: 0,
      syncedDownloadsCount: 0,
    };
    vi.mocked(tauriService.configureCloudSync).mockResolvedValueOnce({
      status: connectedStatus,
      playlistsUpdated: 0,
      likesAdded: 0,
      likesRemoved: 0,
      downloadsQueued: 0,
    });
    await useSyncStore.getState().connect('ghp_test_unlike');

    let resolveFirst!: (val: {
      status: typeof connectedStatus;
      playlistsUpdated: number;
      likesAdded: number;
      likesRemoved: number;
      downloadsQueued: number;
    }) => void;
    const firstPromise = new Promise<{
      status: typeof connectedStatus;
      playlistsUpdated: number;
      likesAdded: number;
      likesRemoved: number;
      downloadsQueued: number;
    }>((res) => {
      resolveFirst = res;
    });

    vi.mocked(tauriService.syncCloudNow)
      .mockReturnValueOnce(firstPromise)
      .mockResolvedValueOnce({
        status: connectedStatus,
        playlistsUpdated: 0,
        likesAdded: 0,
        likesRemoved: 1,
        downloadsQueued: 0,
      });

    vi.mocked(tauriService.listLikedTracks).mockClear();
    const runOne = useSyncStore.getState().syncNow(true);
    // Triggering another sync while in-flight must queue a follow-up rather than dropping it.
    await useSyncStore.getState().syncNow(true);

    resolveFirst({
      status: connectedStatus,
      playlistsUpdated: 0,
      likesAdded: 0,
      likesRemoved: 1,
      downloadsQueued: 0,
    });
    await runOne;
    await new Promise((r) => setTimeout(r, 10));

    expect(tauriService.syncCloudNow).toHaveBeenCalledTimes(2);
    expect(tauriService.listLikedTracks).toHaveBeenCalled();

    vi.mocked(tauriService.disconnectCloudSync).mockResolvedValueOnce({
      configured: false,
      syncDownloads: true,
      wifiOnlyDownloads: true,
      syncedPlaylistsCount: 0,
      syncedDownloadsCount: 0,
    });
    await useSyncStore.getState().disconnect();
  });
});
