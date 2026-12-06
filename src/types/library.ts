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
  downloadsQueued: number;
}
