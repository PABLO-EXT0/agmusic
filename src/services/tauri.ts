import { invoke } from '@tauri-apps/api/core';
import type {
  Album,
  AlbumDetail,
  Artist,
  ArtistDetail,
  AudioOutputDevice,
  AudioStream,
  CacheStats,
  CloudSyncResult,
  CloudSyncStatus,
  DownloadItem,
  ExtensionConfig,
  ExtensionTestResult,
  FeedSection,
  ImportBackupResult,
  ImportCsvResult,
  ImportLocalFolderResult,
  ListeningStats,
  Lyrics,
  MergePlaylistResult,
  OfflinePlaylist,
  PlaybackLogEntry,
  PlaybackState,
  Playlist,
  ImportSource,
  ImportSummary,
  OAuthBegin,
  OAuthStatus,
  PluginInfo,
  RemoteDevice,
  RemotePairingInfo,
  RemoteStatus,
  RepeatMode,
  ResolvedVideo,
  SearchResult,
  SearchType,
  SleepTimerMode,
  SleepTimerState,
  StorageStats,
  StreamQuality,
  Track,
  UpdateCheckResult,
  UserPlaylist,
} from '../types';

/** Returns `true` when running inside a Tauri v2 WebView host. */
export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

async function tauriInvoke<T>(
  command: string,
  args?: Record<string, unknown>,
): Promise<T> {
  if (!isTauriRuntime()) {
    throw new Error(
      `Tauri runtime unavailable; cannot invoke "${command}" in browser preview.`,
    );
  }
  return invoke<T>(command, args);
}

// --- Plugins & Catalog ---

/** Lists all registered plugins and their runtime status. */
export function listPlugins(): Promise<PluginInfo[]> {
  return tauriInvoke<PluginInfo[]>('list_plugins');
}

/** Enables or disables a registered plugin by ID. */
export function setPluginEnabled(pluginId: string, enabled: boolean): Promise<void> {
  return tauriInvoke<void>('set_plugin_enabled', { pluginId, enabled });
}

/** Reads a declared, non-secret plugin setting. */
export function getPluginSetting(pluginId: string, key: string): Promise<string | null> {
  return tauriInvoke<string | null>('plugin_get_setting', { pluginId, key });
}

export function setPluginSetting(pluginId: string, key: string, value: string): Promise<void> {
  return tauriInvoke<void>('plugin_set_setting', { pluginId, key, value });
}

/** Starts OAuth sign-in for a plugin; the host opens the system browser. */
export function pluginOauthStart(pluginId: string): Promise<OAuthBegin> {
  return tauriInvoke<OAuthBegin>('plugin_oauth_start', { pluginId });
}

export function pluginOauthStatus(pluginId: string): Promise<OAuthStatus> {
  return tauriInvoke<OAuthStatus>('plugin_oauth_status', { pluginId });
}

/** Manual fallback: completes sign-in from the pasted redirect URL. */
export function pluginOauthSubmit(pluginId: string, redirectUrl: string): Promise<void> {
  return tauriInvoke<void>('plugin_oauth_submit', { pluginId, redirectUrl });
}

export function pluginOauthSignOut(pluginId: string): Promise<void> {
  return tauriInvoke<void>('plugin_oauth_sign_out', { pluginId });
}

export function pluginImportSources(pluginId: string): Promise<ImportSource[]> {
  return tauriInvoke<ImportSource[]>('plugin_import_sources', { pluginId });
}

export function pluginImportRun(pluginId: string, sourceIds: string[]): Promise<ImportSummary> {
  return tauriInvoke<ImportSummary>('plugin_import_run', { pluginId, sourceIds });
}

/** Sets the default stream resolver plugin ID. */
export function setDefaultResolver(pluginId: string): Promise<void> {
  return tauriInvoke<void>('set_default_resolver', { pluginId });
}

/** Searches a catalog plugin (or the active default catalog) for media items. */
export function searchCatalog(
  pluginId: string | undefined,
  query: string,
  searchType: SearchType,
): Promise<SearchResult> {
  return tauriInvoke<SearchResult>('search_catalog', {
    pluginId: pluginId ?? null,
    query,
    searchType,
  });
}

/** Fetches curated home feed sections from the specified or default catalog plugin. */
export function getHomeFeed(pluginId?: string): Promise<FeedSection[]> {
  return tauriInvoke<FeedSection[]>('get_home_feed', {
    pluginId: pluginId ?? null,
  });
}

/** Fetches user playlists from the specified or default catalog plugin. */
export function getUserPlaylists(pluginId?: string): Promise<Playlist[]> {
  return tauriInvoke<Playlist[]>('get_user_playlists', {
    pluginId: pluginId ?? null,
  });
}

/** Fetches tracks belonging to a specific playlist on a catalog plugin. */
export function getPlaylistTracks(
  pluginId: string,
  playlistId: string,
): Promise<Track[]> {
  return tauriInvoke<Track[]>('get_playlist_tracks', { pluginId, playlistId });
}

/** Fetches album metadata and tracklist from a catalog plugin. */
export function getAlbum(pluginId: string, albumId: string): Promise<AlbumDetail> {
  return tauriInvoke<AlbumDetail>('get_album', { pluginId, albumId });
}

/** Fetches artist profile, top tracks, albums, and singles from a catalog plugin. */
export function getArtist(pluginId: string, artistId: string): Promise<ArtistDetail> {
  return tauriInvoke<ArtistDetail>('get_artist', { pluginId, artistId });
}

/** Fetches autocomplete search suggestions from a plugin or all enabled catalog plugins. */
export function getSearchSuggestions(
  pluginId: string | null,
  query: string,
): Promise<string[]> {
  return tauriInvoke<string[]>('get_search_suggestions', { pluginId, query });
}

/** Fetches related/up-next tracks for a track from a catalog plugin. */
export function getRelatedTracks(
  pluginId: string,
  trackId: string,
): Promise<Track[]> {
  return tauriInvoke<Track[]>('get_related_tracks', { pluginId, trackId });
}

/** Updates or clears the YouTube Music authentication cookie. */
export function setYtmusicCookie(cookie: string | null): Promise<void> {
  return tauriInvoke<void>('set_ytmusic_cookie', { cookie });
}

/** Returns whether a YouTube Music session cookie is currently stored. */
export function hasYtmusicCookie(): Promise<boolean> {
  return tauriInvoke<boolean>('has_ytmusic_cookie');
}

/** Launches in-app YouTube Music sign-in (Android) and stores captured cookies. */
export function signInYtmusic(): Promise<boolean> {
  return tauriInvoke<boolean>('sign_in_ytmusic');
}

/** Resolves a playable audio stream URL for a track using the active resolver. */
export function resolveTrackStream(
  track: Track,
  quality: StreamQuality = 'high',
): Promise<AudioStream> {
  return tauriInvoke<AudioStream>('resolve_track_stream', { track, quality });
}

/** Fetches synced or plain-text lyrics for a track, if available. */
export function getTrackLyrics(track: Track): Promise<Lyrics | null> {
  return tauriInvoke<Lyrics | null>('get_track_lyrics', { track });
}

// --- Playback & Audio Controls ---

/** Resolves and begins playback of the given track, optionally replacing the queue. */
export function playTrack(
  track: Track,
  queue?: Track[],
  quality?: StreamQuality,
): Promise<PlaybackState> {
  return tauriInvoke<PlaybackState>('play_track', {
    track,
    queue: queue ?? null,
    quality: quality ?? null,
  });
}

/** Toggles between playing and paused playback states. */
export function togglePlayPause(): Promise<PlaybackState> {
  return tauriInvoke<PlaybackState>('toggle_play_pause');
}

/** Seeks playback position to `positionMs` milliseconds. */
export function seekTo(positionMs: number): Promise<PlaybackState> {
  return tauriInvoke<PlaybackState>('seek_to', { positionMs });
}

/** Advances playback to the next track in the queue. */
export function nextTrack(): Promise<PlaybackState> {
  return tauriInvoke<PlaybackState>('next_track');
}

/** Returns playback to the previous track in the queue. */
export function prevTrack(): Promise<PlaybackState> {
  return tauriInvoke<PlaybackState>('prev_track');
}

/** Sets output playback volume in `[0.0, 1.0]`. */
export function setVolume(volume: number): Promise<PlaybackState> {
  return tauriInvoke<PlaybackState>('set_volume', { volume });
}

/** Sets queue repeat mode (`off`, `all`, or `one`). */
export function setRepeatMode(mode: RepeatMode): Promise<PlaybackState> {
  return tauriInvoke<PlaybackState>('set_repeat_mode', { repeatMode: mode });
}

/** Toggles queue shuffle mode. */
export function toggleShuffle(): Promise<PlaybackState> {
  return tauriInvoke<PlaybackState>('toggle_shuffle');
}

/** Appends a track to the playback queue. */
export function enqueueTrack(track: Track): Promise<PlaybackState> {
  return tauriInvoke<PlaybackState>('enqueue_track', { track });
}

/** Appends several tracks to the playback queue. */
export function enqueueTracks(tracks: Track[]): Promise<PlaybackState> {
  return tauriInvoke<PlaybackState>('enqueue_tracks', { tracks });
}

/** Inserts several tracks immediately after the current track, in order. */
export function playNextTracks(tracks: Track[]): Promise<PlaybackState> {
  return tauriInvoke<PlaybackState>('play_next_tracks', { tracks });
}

/** Inserts a track immediately after the current track in the queue. */
export function playNext(track: Track): Promise<PlaybackState> {
  return tauriInvoke<PlaybackState>('play_next', { track });
}

/** Removes the track at `index` from the playback queue. */
export function removeFromQueue(index: number): Promise<PlaybackState> {
  return tauriInvoke<PlaybackState>('remove_from_queue', { index });
}

/** Moves a queued track from `fromIndex` to `toIndex`. */
export function reorderQueue(
  fromIndex: number,
  toIndex: number,
): Promise<PlaybackState> {
  return tauriInvoke<PlaybackState>('reorder_queue', { fromIndex, toIndex });
}

/** Stops playback and clears the active queue. */
export function clearQueue(): Promise<PlaybackState> {
  return tauriInvoke<PlaybackState>('clear_queue');
}

/** Sets playback speed (`0.5`..=`2.0`) on the audio engine. */
export function setPlaybackSpeed(speed: number): Promise<void> {
  return tauriInvoke<void>('set_playback_speed', { speed });
}

/** Enables or disables audio loudness normalization. */
export function setNormalization(enabled: boolean): Promise<void> {
  return tauriInvoke<void>('set_normalization', { enabled });
}

/** Configures the sleep timer (`off`, `{ minutes }`, or `endOfTrack`). */
export function setSleepTimer(mode: SleepTimerMode): Promise<SleepTimerState> {
  return tauriInvoke<SleepTimerState>('set_sleep_timer', { mode });
}

/** Returns the current sleep timer mode and remaining seconds. */
export function getSleepTimer(): Promise<SleepTimerState> {
  return tauriInvoke<SleepTimerState>('get_sleep_timer');
}

/** Opens the system audio equalizer panel (Android). */
export function openEqualizer(): Promise<void> {
  return tauriInvoke<void>('open_equalizer');
}

/** Opens Android battery optimization settings for reliable background playback. */
export function openBatteryOptimizationSettings(): Promise<void> {
  return tauriInvoke<void>('open_battery_optimization_settings');
}

/** Triggers a yt-dlp binary update check/install on desktop platforms. */
export function updateYtDlp(): Promise<string> {
  return tauriInvoke<string>('update_ytdlp');
}

/** Retrieves the current playback engine snapshot. */
export function getPlaybackState(): Promise<PlaybackState> {
  return tauriInvoke<PlaybackState>('get_playback_state');
}

// --- Settings & Secrets ---

/** Reads an application setting value by key from SQLite storage. */
export function getSetting(key: string): Promise<string | null> {
  return tauriInvoke<string | null>('get_setting', { key });
}

/** Persists an application setting key/value pair to SQLite storage. */
export function setSetting(key: string, value: string): Promise<void> {
  return tauriInvoke<void>('set_setting', { key, value });
}

/** Stores a sensitive secret (token/cookie) in OS secure storage. */
export function storeSecret(key: string, value: string): Promise<void> {
  return tauriInvoke<void>('store_secret', { key, value });
}

/** Checks whether a secret exists in OS secure storage. */
export function hasSecret(key: string): Promise<boolean> {
  return tauriInvoke<boolean>('has_secret', { key });
}

/** Deletes a secret from OS secure storage. */
export function deleteSecret(key: string): Promise<void> {
  return tauriInvoke<void>('delete_secret', { key });
}

// --- Library, History & Custom User Playlists ---

/** Toggles liked status for a track, returning whether it is now liked. */
export function toggleLikeTrack(track: Track): Promise<boolean> {
  return tauriInvoke<boolean>('toggle_like_track', { track });
}

/** Lists all liked tracks ordered by most recently liked. */
export function listLikedTracks(): Promise<Track[]> {
  return tauriInvoke<Track[]>('list_liked_tracks');
}

/** Lists recently played tracks up to `limit`. */
export function listHistory(limit?: number): Promise<Track[]> {
  return tauriInvoke<Track[]>('list_history', { limit: limit ?? null });
}

/** Toggles saved status for an album, returning whether it is now saved. */
export function toggleSaveAlbum(album: Album): Promise<boolean> {
  return tauriInvoke<boolean>('toggle_save_album', { album });
}

/** Lists all saved albums ordered by most recently saved. */
export function listSavedAlbums(): Promise<Album[]> {
  return tauriInvoke<Album[]>('list_saved_albums');
}

/** Toggles saved status for an artist, returning whether it is now saved. */
export function toggleSaveArtist(artist: Artist): Promise<boolean> {
  return tauriInvoke<boolean>('toggle_save_artist', { artist });
}

/** Lists all saved artists ordered by most recently saved. */
export function listSavedArtists(): Promise<Artist[]> {
  return tauriInvoke<Artist[]>('list_saved_artists');
}

/** Records a search query in local search history. */
export function addSearchHistory(query: string): Promise<void> {
  return tauriInvoke<void>('add_search_history', { query });
}

/** Lists recent search queries up to `limit`. */
export function listSearchHistory(limit?: number): Promise<string[]> {
  return tauriInvoke<string[]>('list_search_history', { limit: limit ?? null });
}

/** Clears all entries from local search history. */
export function clearSearchHistory(): Promise<void> {
  return tauriInvoke<void>('clear_search_history');
}

/** Creates a new local user playlist. */
export function createUserPlaylist(
  title: string,
  description?: string,
): Promise<UserPlaylist> {
  return tauriInvoke<UserPlaylist>('create_user_playlist', {
    title,
    description: description ?? null,
  });
}

/** Renames an existing local user playlist. */
export function renameUserPlaylist(
  playlistId: string,
  title: string,
): Promise<void> {
  return tauriInvoke<void>('rename_user_playlist', { playlistId, title });
}

/** Deletes a local user playlist and its track entries. */
export function deleteUserPlaylist(playlistId: string): Promise<void> {
  return tauriInvoke<void>('delete_user_playlist', { playlistId });
}

/** Lists all local user playlists. */
export function listUserPlaylistsLocal(): Promise<UserPlaylist[]> {
  return tauriInvoke<UserPlaylist[]>('list_user_playlists_local');
}

/** Lists ordered tracks inside a local user playlist. */
export function getUserPlaylistTracks(playlistId: string): Promise<Track[]> {
  return tauriInvoke<Track[]>('get_user_playlist_tracks', { playlistId });
}

/** Appends a track to a local user playlist. */
export function addTrackToUserPlaylist(
  playlistId: string,
  track: Track,
): Promise<void> {
  return tauriInvoke<void>('add_track_to_user_playlist', { playlistId, track });
}

/** Removes the track at `position` from a local user playlist. */
export function removeTrackFromUserPlaylist(
  playlistId: string,
  position: number,
): Promise<void> {
  return tauriInvoke<void>('remove_track_from_user_playlist', {
    playlistId,
    position,
  });
}

/** Saves a remote playlist permanently as a local user playlist so it persists across sign-out. */
export function importPlaylistToLocal(
  playlist: Playlist,
  tracks?: Track[],
): Promise<UserPlaylist> {
  return tauriInvoke<UserPlaylist>('import_playlist_to_local', {
    playlist,
    tracks: tracks ?? null,
  });
}

/** Merges tracks from a remote playlist into an existing local playlist, skipping duplicates. */
export function mergePlaylistIntoLocal(
  targetPlaylistId: string,
  playlist: Playlist,
  tracks?: Track[],
): Promise<MergePlaylistResult> {
  return tauriInvoke<MergePlaylistResult>('merge_playlist_into_local', {
    targetPlaylistId,
    playlist,
    tracks: tracks ?? null,
  });
}

/** Removes duplicate tracks from a local user playlist, returning the removed count. */
export function deduplicateUserPlaylist(playlistId: string): Promise<number> {
  return tauriInvoke<number>('deduplicate_user_playlist', { playlistId });
}

/** Exports all liked tracks and local user playlists as pretty-printed JSON. */
export function exportLibraryJson(): Promise<string> {
  return tauriInvoke<string>('export_library_json');
}

/** Imports a JSON library backup, deduplicating tracks and playlists against existing rows. */
export function importLibraryJson(json: string): Promise<ImportBackupResult> {
  return tauriInvoke<ImportBackupResult>('import_library_json', { json });
}

/** Opens the native folder picker (Android), copies audio files offline, and creates/merges a playlist. */
export function importLocalFolder(): Promise<ImportLocalFolderResult> {
  return tauriInvoke<ImportLocalFolderResult>('import_local_folder');
}

// --- App Updates ---

/** Checks GitHub Releases latest.json for a newer build for the active OS/architecture. */
export function checkForUpdate(): Promise<UpdateCheckResult> {
  return tauriInvoke<UpdateCheckResult>('check_for_update');
}

/** Downloads and installs the latest update for Android, Linux, or Windows. */
export function installUpdate(): Promise<string> {
  return tauriInvoke<string>('install_update');
}

// --- Offline Downloads ---

/** Queues a single track for offline download. */
export function downloadTrack(
  track: Track,
  quality?: StreamQuality,
): Promise<DownloadItem> {
  return tauriInvoke<DownloadItem>('download_track', {
    track,
    quality: quality ?? null,
  });
}

/** Saves a playlist offline and queues its tracks for download. */
export function downloadPlaylist(
  playlist: Playlist,
  tracks?: Track[],
  quality?: StreamQuality,
): Promise<DownloadItem[]> {
  return tauriInvoke<DownloadItem[]>('download_playlist', {
    playlist,
    tracks: tracks ?? null,
    quality: quality ?? null,
  });
}

/** Cancels an active or queued download. */
export function cancelDownload(pluginId: string, trackId: string): Promise<void> {
  return tauriInvoke<void>('cancel_download', { pluginId, trackId });
}

/** Deletes a downloaded track file and removes its database record. */
export function deleteDownload(pluginId: string, trackId: string): Promise<void> {
  return tauriInvoke<void>('delete_download', { pluginId, trackId });
}

/** Lists all tracked download records. */
export function listDownloads(): Promise<DownloadItem[]> {
  return tauriInvoke<DownloadItem[]>('list_downloads');
}

/** Lists all saved offline playlists and their tracks. */
export function listOfflinePlaylists(): Promise<OfflinePlaylist[]> {
  return tauriInvoke<OfflinePlaylist[]>('list_offline_playlists');
}

/** Returns total disk usage and counts for offline downloads and track cache. */
export function getStorageStats(): Promise<StorageStats> {
  return tauriInvoke<StorageStats>('get_storage_stats');
}

/** Cancels all active downloads and deletes all downloaded files and records. */
export function clearAllDownloads(): Promise<void> {
  return tauriInvoke<void>('clear_all_downloads');
}

/** Pauses all queued or active downloads while keeping partial files intact. */
export function pauseAllDownloads(): Promise<DownloadItem[]> {
  return tauriInvoke<DownloadItem[]>('pause_all_downloads');
}

/** Resumes all paused, failed, cancelled, or queued downloads. */
export function resumeAllDownloads(
  quality?: StreamQuality,
): Promise<DownloadItem[]> {
  return tauriInvoke<DownloadItem[]>('resume_all_downloads', {
    quality: quality ?? null,
  });
}

/** Updates the native 5-band Rust desktop equalizer gains (in dB). */
export function setDesktopEq(bands: number[]): Promise<number[]> {
  return tauriInvoke<number[]>('set_desktop_eq', { bands });
}

// --- Cloud Sync (GitHub Gist) ---

/** Returns the current Cloud Sync status (configured account, Gist ID, counts). */
export function getCloudSyncStatus(): Promise<CloudSyncStatus> {
  return tauriInvoke<CloudSyncStatus>('get_cloud_sync_status');
}

/** Validates and stores a GitHub PAT (gist scope) and runs the initial sync. */
export function configureCloudSync(
  token: string,
  allowDownloads: boolean,
): Promise<CloudSyncResult> {
  return tauriInvoke<CloudSyncResult>('configure_cloud_sync', {
    token,
    allowDownloads,
  });
}

/** Disconnects Cloud Sync without removing local library data. */
export function disconnectCloudSync(): Promise<CloudSyncStatus> {
  return tauriInvoke<CloudSyncStatus>('disconnect_cloud_sync');
}

/** Updates cross-device download sync options (`syncDownloads`, `wifiOnlyDownloads`). */
export function setCloudSyncOptions(
  syncDownloads: boolean,
  wifiOnlyDownloads: boolean,
): Promise<CloudSyncStatus> {
  return tauriInvoke<CloudSyncStatus>('set_cloud_sync_options', {
    syncDownloads,
    wifiOnlyDownloads,
  });
}

/** Runs an immediate bidirectional pull/merge/push sync pass against GitHub Gist. */
export function syncCloudNow(allowDownloads: boolean): Promise<CloudSyncResult> {
  return tauriInvoke<CloudSyncResult>('sync_cloud_now', { allowDownloads });
}

/** Opens an external HTTPS URL in the OS default browser (supports Google Sign-In & Passkeys). */
export function openExternalUrl(url: string): Promise<void> {
  return tauriInvoke<void>('open_external_url', { url });
}

// --- Video Stage & High-Bitrate Extensions ---

/** Resolves a live music video feed (MP4 or MJPEG) for the current track starting at `startMs`. */
export function resolveTrackVideo(
  track: Track,
  startMs: number | null = null,
): Promise<ResolvedVideo> {
  return tauriInvoke<ResolvedVideo>('resolve_track_video', {
    track,
    startMs: startMs ?? null,
  });
}

/** Loads the configured high-bitrate extension servers and priority flag. */
export function getExtensionConfig(): Promise<ExtensionConfig> {
  return tauriInvoke<ExtensionConfig>('get_extension_config');
}

/** Adds a Cloudflare Worker extension server URL and returns the updated configuration. */
export function addExtensionServer(
  name: string,
  baseUrl: string,
): Promise<ExtensionConfig> {
  return tauriInvoke<ExtensionConfig>('add_extension_server', {
    name,
    baseUrl,
  });
}

/** Removes a configured extension server by ID and returns the updated configuration. */
export function removeExtensionServer(id: string): Promise<ExtensionConfig> {
  return tauriInvoke<ExtensionConfig>('remove_extension_server', { id });
}

/** Sets whether extension servers should be queried before YouTube during stream resolution. */
export function setExtensionPreferFirst(
  preferFirst: boolean,
): Promise<ExtensionConfig> {
  return tauriInvoke<ExtensionConfig>('set_extension_prefer_first', {
    preferFirst,
  });
}

/** Tests connectivity and sample bitrate against a deployed extension base URL. */
export function testExtensionServer(
  baseUrl: string,
): Promise<ExtensionTestResult> {
  return tauriInvoke<ExtensionTestResult>('test_extension_server', { baseUrl });
}

// --- Wave 2 Playback, Audio Devices, Logs, Cache, CSV, Stats & Discord RPC ---

/** Configures crossfade duration in seconds (`0`..=`12`). */
export function setCrossfade(seconds: number): Promise<void> {
  return tauriInvoke<void>('set_crossfade', { seconds });
}

/** Enables or disables silence skipping during playback. */
export function setSkipSilence(enabled: boolean): Promise<void> {
  return tauriInvoke<void>('set_skip_silence', { enabled });
}

/** Enables or disables SponsorBlock non-music segment auto-skip. */
export function setSponsorblockEnabled(enabled: boolean): Promise<void> {
  return tauriInvoke<void>('set_sponsorblock_enabled', { enabled });
}

/** Enables or disables automatic skip to the next track when playback errors occur. */
export function setAutoSkipOnError(enabled: boolean): Promise<void> {
  return tauriInvoke<void>('set_auto_skip_on_error', { enabled });
}

/** Enables or disables Data Saver low-bandwidth audio mode. */
export function setDataSaver(enabled: boolean): Promise<void> {
  return tauriInvoke<void>('set_data_saver', { enabled });
}

/** Enables or disables automatic pause when device media volume is muted. */
export function setPauseOnMute(enabled: boolean): Promise<void> {
  return tauriInvoke<void>('set_pause_on_mute', { enabled });
}

/** Enables or disables automatic playback resume when a Bluetooth audio device connects (Android). */
export function setResumeOnBluetooth(enabled: boolean): Promise<void> {
  return tauriInvoke<void>('set_resume_on_bluetooth', { enabled });
}

/** Lists available audio output devices from the host audio engine. */
export function listAudioOutputDevices(): Promise<AudioOutputDevice[]> {
  return tauriInvoke<AudioOutputDevice[]>('list_audio_output_devices');
}

/** Selects the active audio output device (`null` restores system default). */
export function setAudioOutputDevice(deviceId: string | null): Promise<void> {
  return tauriInvoke<void>('set_audio_output_device', { deviceId });
}

/** Fetches recent structured playback logs up to `limit`. */
export function getPlaybackLogs(limit?: number): Promise<PlaybackLogEntry[]> {
  return tauriInvoke<PlaybackLogEntry[]>('get_playback_logs', {
    limit: limit ?? null,
  });
}

/** Clears stored playback logs. */
export function clearPlaybackLogs(): Promise<void> {
  return tauriInvoke<void>('clear_playback_logs');
}

/** Sets whether high-bitrate extension servers prefer lossless FLAC/ALAC streams when available. */
export function setExtensionPreferLossless(
  preferLossless: boolean,
): Promise<ExtensionConfig> {
  return tauriInvoke<ExtensionConfig>('set_extension_prefer_lossless', {
    preferLossless,
  });
}

/** Returns current song and artwork cache byte usage and configured limits. */
export function getCacheStats(): Promise<CacheStats> {
  return tauriInvoke<CacheStats>('get_cache_stats');
}

/** Updates song and image cache limits (in MB) and returns refreshed cache telemetry. */
export function setCacheLimits(
  songCacheLimitMb: number,
  imageCacheLimitMb: number,
): Promise<CacheStats> {
  return tauriInvoke<CacheStats>('set_cache_limits', {
    songCacheLimitMb,
    imageCacheLimitMb,
  });
}

/** Evicts cached streamed song files from disk. */
export function clearSongCache(): Promise<void> {
  return tauriInvoke<void>('clear_song_cache');
}

/** Imports a remote YouTube / YouTube Music playlist URL directly into a local user playlist. */
export function importPlaylistFromUrl(url: string): Promise<UserPlaylist> {
  return tauriInvoke<UserPlaylist>('import_playlist_from_url', { url });
}

/** Exports a local user playlist's tracklist as RFC-4180 CSV text. */
export function exportPlaylistCsv(playlistId: string): Promise<string> {
  return tauriInvoke<string>('export_playlist_csv', { playlistId });
}

/** Imports CSV rows into a new or matching local user playlist. */
export function importPlaylistCsv(
  title: string,
  csv: string,
): Promise<ImportCsvResult> {
  return tauriInvoke<ImportCsvResult>('import_playlist_csv', { title, csv });
}

/** Moves a track inside a local user playlist from `fromIndex` to `toIndex`. */
export function reorderUserPlaylistTracks(
  playlistId: string,
  fromIndex: number,
  toIndex: number,
): Promise<void> {
  return tauriInvoke<void>('reorder_user_playlist_tracks', {
    playlistId,
    fromIndex,
    toIndex,
  });
}

/** Fetches aggregated listening statistics for the given period (`7d`, `30d`, `1y`, `all`). */
export function getListeningStats(period: string): Promise<ListeningStats> {
  return tauriInvoke<ListeningStats>('get_listening_stats', { period });
}

/** Configures desktop Discord Rich Presence with an optional custom Discord Application ID. */
export function setDiscordRpc(
  enabled: boolean,
  appId?: string | null,
): Promise<void> {
  return tauriInvoke<void>('set_discord_rpc', {
    enabled,
    appId: appId ?? null,
  });
}

// --- Remote control (desktop only; commands error on Android) ---

/** Starts or stops the LAN remote control server and persists the choice (device-local). */
export function remoteSetEnabled(enabled: boolean): Promise<RemoteStatus> {
  return tauriInvoke<RemoteStatus>('remote_set_enabled', { enabled });
}

/** Returns whether the remote control server is running, its port and LAN addresses. */
export function remoteStatus(): Promise<RemoteStatus> {
  return tauriInvoke<RemoteStatus>('remote_status');
}

/** Creates a single-use pairing code (server must be running). */
export function remoteCreatePairing(): Promise<RemotePairingInfo> {
  return tauriInvoke<RemotePairingInfo>('remote_create_pairing');
}

/** Lists paired remote devices. */
export function remoteListDevices(): Promise<RemoteDevice[]> {
  return tauriInvoke<RemoteDevice[]>('remote_list_devices');
}

/** Revokes a paired device and drops its live connection. Returns whether it existed. */
export function remoteRevokeDevice(id: string): Promise<boolean> {
  return tauriInvoke<boolean>('remote_revoke_device', { id });
}

// --- Remote control client (phone side): device tokens for paired desktops ---

/** Stores the device token issued by a paired desktop (secret store, namespaced). */
export function remoteClientStoreToken(hostId: string, token: string): Promise<void> {
  return tauriInvoke<void>('remote_client_store_token', { hostId, token });
}

/** Reads the device token for a paired desktop. */
export function remoteClientGetToken(hostId: string): Promise<string | null> {
  return tauriInvoke<string | null>('remote_client_get_token', { hostId });
}

/** Deletes the device token for a paired desktop. */
export function remoteClientDeleteToken(hostId: string): Promise<void> {
  return tauriInvoke<void>('remote_client_delete_token', { hostId });
}

/** Subscribes to a Tauri backend event; resolves to an unlisten function (no-op outside Tauri). */
export async function listenTauriEvent<T>(
  event: string,
  handler: (payload: T) => void,
): Promise<() => void> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  const { listen } = await import('@tauri-apps/api/event');
  return listen<T>(event, (e) => handler(e.payload));
}
