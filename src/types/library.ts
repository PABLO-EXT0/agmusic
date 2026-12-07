import type { Playlist, Track } from './media';

/** Lifecycle status for an offline track download. */
export type DownloadStatus =
  | 'queued'
  | 'downloading'
  | 'paused'
  | 'completed'
  | 'failed'
  | 'cancelled';

/** Persisted download record joined with track metadata. */
export interface DownloadItem {
  track: Track;
  filePath: string;
  mimeType: string;
  bitrate: number;
  bytesTotal: number;
  bytesDownloaded: number;
  status: DownloadStatus;
  error?: string;
  downloadedAt: number;
}

/** Saved offline playlist and its ordered track list. */
export interface OfflinePlaylist {
  playlist: Playlist;
  tracks: Track[];
}

/** Custom user-created local playlist metadata. */
export interface UserPlaylist {
  id: string;
  title: string;
  description?: string;
  artworkUrl?: string;
  trackCount: number;
  createdAt: number;
  updatedAt: number;
}

/** Result returned when merging a remote playlist into a local user playlist. */
export interface MergePlaylistResult {
  playlist: UserPlaylist;
  addedCount: number;
  skippedCount: number;
}

/** Aggregate disk and SQLite cache usage for offline downloads. */
export interface StorageStats {
  totalBytes: number;
  downloadedTracks: number;
  cachedTracks: number;
}

/** Summary returned after importing a JSON library backup. */
export interface ImportBackupResult {
  likedAdded: number;
  playlistsImported: number;
  tracksImported: number;
}

/** Summary returned after importing a local audio folder into an offline-ready playlist. */
export interface ImportLocalFolderResult {
  playlist: UserPlaylist;
  addedCount: number;
  skippedCount: number;
}

/** Update availability status returned by the cross-platform updater command. */
export interface UpdateCheckResult {
  available: boolean;
  currentVersion: string;
  latestVersion?: string;
  notes?: string;
  pubDate?: string;
  platform: string;
}

/** Current configuration and sync counters for private GitHub Gist Cloud Sync. */
export interface CloudSyncStatus {
  configured: boolean;
  githubUser?: string;
  gistId?: string;
  lastSyncedAt?: number;
  lastError?: string;
  syncDownloads: boolean;
  wifiOnlyDownloads: boolean;
  syncedPlaylistsCount: number;
  syncedDownloadsCount: number;
}

/** Result returned after completing a Cloud Sync pass. */
export interface CloudSyncResult {
  status: CloudSyncStatus;
  playlistsUpdated: number;
  likesAdded: number;
  likesRemoved?: number;
  downloadsQueued: number;
}

/** Resolved playable video stream or frame feed for Song/Video live switching. */
export interface ResolvedVideo {
  url: string;
  mode: 'mp4' | 'mjpeg';
  width?: number;
  height?: number;
  mimeType: string;
}

/** Configured high-bitrate extension server entry. */
export interface ExtensionServer {
  id: string;
  name: string;
  baseUrl: string;
  enabled: boolean;
}

/** Persisted extension resolver configuration. */
export interface ExtensionConfig {
  preferFirst: boolean;
  preferLossless: boolean;
  servers: ExtensionServer[];
}

/** Connectivity and sample bitrate test result for an extension server. */
export interface ExtensionTestResult {
  ok: boolean;
  latencyMs: number;
  sampleBitrateKbps?: number;
  message: string;
}

/** Available audio output endpoint reported by the host audio backend. */
export interface AudioOutputDevice {
  id: string;
  name: string;
  kind: string;
  isDefault: boolean;
  isActive: boolean;
}

/** Structured playback engine log entry returned by `get_playback_logs`. */
export interface PlaybackLogEntry {
  id?: string | number;
  timestamp: number;
  level: string;
  category: string;
  message: string;
}

/** Disk and memory cache telemetry & limits for streamed songs and artwork. */
export interface CacheStats {
  songCacheBytes: number;
  songCacheFiles?: number;
  cachedTracks?: number;
  songCacheLimitMb: number;
  imageCacheBytes?: number;
  imageCacheLimitMb: number;
}

/** Supported time windows for listening statistics and Wrapped summaries. */
export type ListeningStatsPeriod = '7d' | '30d' | '1y' | 'all';

/** Ranked track entry in listening statistics. */
export interface TopTrackStat {
  track: Track;
  playCount: number;
  totalMs: number;
}

/** Ranked artist entry in listening statistics. */
export interface TopArtistStat {
  name: string;
  artworkUrl?: string;
  playCount: number;
  totalMs: number;
}

/** Ranked album entry in listening statistics. */
export interface TopAlbumStat {
  title: string;
  artists: string[];
  albumId?: string;
  pluginId?: string;
  artworkUrl?: string;
  playCount: number;
  totalMs: number;
}

/** Aggregated listening statistics and 24-hour cadence breakdown. */
export interface ListeningStats {
  period: string;
  totalPlays: number;
  totalListeningMs: number;
  uniqueTracks: number;
  activeStreakDays: number;
  hourlyPlays: number[];
  topTracks: TopTrackStat[];
  topArtists: TopArtistStat[];
  topAlbums: TopAlbumStat[];
}

/** Summary returned after importing a playlist from CSV data. */
export interface ImportCsvResult {
  playlist: UserPlaylist;
  addedCount: number;
  skippedCount: number;
  failedCount?: number;
}

/** Sort modes available across personal library views. */
export type LibrarySortOption = 'recent' | 'title' | 'artist' | 'duration' | 'custom';
