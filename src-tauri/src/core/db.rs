use std::collections::{BTreeSet, HashMap, HashSet};
use std::path::Path;
use std::sync::{Mutex, MutexGuard};

use agmusic_plugin_api::{Album, Artist, Playlist, RepeatMode, Track};
use chrono::{DateTime, Timelike, Utc};
use rusqlite::{params, types::Type, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::error::{AppError, AppResult};

/// Cached cross-plugin track resolution record stored in `stream_matches`.
#[derive(Debug, Clone, PartialEq)]
pub struct CachedStreamMatch {
    pub resolved_track_id: String,
    pub confidence: f32,
    pub updated_at: i64,
}

/// Persisted download record joined with cached track metadata.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadItem {
    pub track: Track,
    pub file_path: String,
    pub mime_type: String,
    pub bitrate: u32,
    pub bytes_total: u64,
    pub bytes_downloaded: u64,
    pub status: String,
    pub error: Option<String>,
    pub downloaded_at: i64,
}

/// Saved offline playlist and its ordered track list.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OfflinePlaylist {
    pub playlist: Playlist,
    pub tracks: Vec<Track>,
}

/// Custom user-created local playlist metadata.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UserPlaylist {
    pub id: String,
    pub title: String,
    pub description: Option<String>,
    pub artwork_url: Option<String>,
    pub track_count: u32,
    pub created_at: i64,
    pub updated_at: i64,
}

/// Persisted playback queue and position snapshot restored on app startup.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaybackSession {
    pub queue: Vec<Track>,
    pub queue_index: Option<usize>,
    pub position_ms: u64,
    pub shuffle: bool,
    pub repeat_mode: RepeatMode,
    pub updated_at: i64,
}

/// Aggregate disk and SQLite cache usage for offline downloads.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageStats {
    pub total_bytes: u64,
    pub downloaded_tracks: u32,
    pub cached_tracks: u32,
}

/// Exportable representation of a single local user playlist.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ExportedUserPlaylist {
    pub title: String,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub artwork_url: Option<String>,
    pub tracks: Vec<Track>,
}

/// JSON-serializable backup of local playlists and liked tracks.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LibraryBackup {
    pub version: u32,
    pub exported_at: i64,
    pub liked_tracks: Vec<Track>,
    pub playlists: Vec<ExportedUserPlaylist>,
}

/// Summary returned after importing a [`LibraryBackup`] into SQLite.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ImportBackupResult {
    pub liked_added: u32,
    pub playlists_imported: u32,
    pub tracks_imported: u32,
}

/// Deletion tombstone for a synced local user playlist.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DeletedEntry {
    pub id: String,
    pub deleted_at: i64,
}

/// Deletion tombstone for a synced download across devices.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DeletedDownloadEntry {
    pub plugin_id: String,
    pub track_id: String,
    pub deleted_at: i64,
}

/// Deletion tombstone for an unliked track across devices.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DeletedLikeEntry {
    pub plugin_id: String,
    pub track_id: String,
    pub deleted_at: i64,
}

/// Cloud-sync representation of a liked track preserving its `liked_at` timestamp for LWW comparison.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SyncedLikedTrack {
    pub track: Track,
    pub liked_at: i64,
}

/// Cloud-sync representation of a local user playlist preserving its stable ID and update timestamp.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SyncedPlaylist {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub artwork_url: Option<String>,
    pub updated_at: i64,
    pub tracks: Vec<Track>,
}

/// Cloud-sync representation of a downloaded track with its timestamp for tombstone LWW comparison.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SyncedDownload {
    pub track: Track,
    pub updated_at: i64,
}

/// Cloud-sync representation of a user setting with its last-updated timestamp for LWW comparison.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SyncedSetting {
    pub value: String,
    pub updated_at: i64,
}

/// User setting keys eligible for bidirectional Cloud Sync (excludes per-device `cloud_sync_*` keys).
pub const SYNCABLE_SETTING_KEYS: &[&str] = &[
    "wifi_quality",
    "cellular_quality",
    "download_quality",
    "autoplay",
    "normalization",
    "playback_speed",
    "offline_mode",
    "extension_servers",
    "extension_prefer_first",
    "extension_prefer_lossless",
    "crossfade_secs",
    "sponsorblock_enabled",
    "auto_skip_on_error",
    "data_saver",
    "pause_on_mute",
    "resume_on_bluetooth",
    "skip_silence",
    "close_to_tray",
    "discord_rpc_enabled",
    "discord_app_id",
    "song_cache_limit_mb",
    "image_cache_limit_mb",
    "blocked_artists",
    "disliked_tracks",
    "hide_explicit",
    "hide_video_songs",
    "hide_shorts",
    "library_sort",
    "ui_density",
    "ui_art_crop",
    "ui_reduce_motion",
    "playlist_custom_orders",
];

/// Ranked track entry in aggregated listening statistics.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TopTrackStat {
    pub track: Track,
    pub play_count: u64,
    pub total_ms: u64,
}

/// Ranked artist entry in aggregated listening statistics.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TopArtistStat {
    pub name: String,
    pub artwork_url: Option<String>,
    pub play_count: u64,
    pub total_ms: u64,
}

/// Ranked album entry in aggregated listening statistics.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TopAlbumStat {
    pub title: String,
    pub artists: Vec<String>,
    pub album_id: Option<String>,
    pub plugin_id: Option<String>,
    pub artwork_url: Option<String>,
    pub play_count: u64,
    pub total_ms: u64,
}

/// Aggregated listening statistics and 24-hour cadence breakdown for a time window.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ListeningStats {
    pub period: String,
    pub total_plays: u64,
    pub total_listening_ms: u64,
    pub unique_tracks: u64,
    pub active_streak_days: u32,
    pub hourly_plays: Vec<u64>,
    pub top_tracks: Vec<TopTrackStat>,
    pub top_artists: Vec<TopArtistStat>,
    pub top_albums: Vec<TopAlbumStat>,
}

const SETTING_SYNC_DELETED_PLAYLISTS: &str = "cloud_sync_deleted_playlists";
const SETTING_SYNC_DELETED_DOWNLOADS: &str = "cloud_sync_deleted_downloads";
const SETTING_SYNC_UNLIKED_TRACKS: &str = "cloud_sync_unliked_tracks";

/// Pre-copied local audio file entry ready to persist as a downloaded offline track and playlist item.
#[derive(Debug, Clone, PartialEq)]
pub struct LocalAudioImportEntry {
    pub track: Track,
    pub file_path: String,
    pub mime_type: String,
    pub bitrate: u32,
    pub file_size: u64,
}

const TRACK_SELECT_COLS: &str = "t.plugin_id, t.track_id, t.title, t.artists_json, t.album, t.album_id, t.duration_ms, t.isrc, t.artwork_url, t.explicit";

/// A phone (or other client) paired with the desktop remote control server.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteDevice {
    pub id: String,
    pub name: String,
    pub created_at: i64,
    pub last_seen: Option<i64>,
}

/// Thread-safe SQLite database wrapper for settings, plugin state, library, downloads, and metadata caches.
pub struct Database {
    conn: Mutex<Connection>,
}

impl Database {
    /// Opens (or creates) a file-backed SQLite database and applies schema migrations.
    pub fn open(path: &Path) -> AppResult<Self> {
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent).map_err(|err| {
                    AppError::Database(format!("failed to create db dir: {err}"))
                })?;
            }
        }
        let conn = Connection::open(path)?;
        Self::init(conn)
    }

    /// Opens an isolated in-memory SQLite database (primarily for tests).
    pub fn open_in_memory() -> AppResult<Self> {
        let conn = Connection::open_in_memory()?;
        Self::init(conn)
    }

    fn init(conn: Connection) -> AppResult<Self> {
        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             PRAGMA busy_timeout = 5000;
             PRAGMA temp_store = MEMORY;
             PRAGMA foreign_keys = ON;",
        )?;
        let db = Self {
            conn: Mutex::new(conn),
        };
        db.run_migrations()?;
        Ok(db)
    }

    fn lock_conn(&self) -> AppResult<MutexGuard<'_, Connection>> {
        self.conn
            .lock()
            .map_err(|_| AppError::Database("database mutex poisoned".to_string()))
    }

    fn run_migrations(&self) -> AppResult<()> {
        let mut conn = self.lock_conn()?;
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS schema_migrations (
                version INTEGER PRIMARY KEY,
                applied_at INTEGER NOT NULL
            );",
        )?;

        let applied_v1: Option<i64> = conn
            .query_row(
                "SELECT version FROM schema_migrations WHERE version = 1",
                [],
                |row| row.get(0),
            )
            .optional()?;

        if applied_v1.is_none() {
            let tx = conn.transaction()?;
            tx.execute_batch(
                "CREATE TABLE IF NOT EXISTS settings (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL,
                    updated_at INTEGER NOT NULL
                );

                CREATE TABLE IF NOT EXISTS plugin_states (
                    plugin_id TEXT PRIMARY KEY,
                    enabled INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL
                );

                CREATE TABLE IF NOT EXISTS track_cache (
                    plugin_id TEXT NOT NULL,
                    track_id TEXT NOT NULL,
                    title TEXT NOT NULL,
                    artists_json TEXT NOT NULL,
                    album TEXT,
                    album_id TEXT,
                    duration_ms INTEGER NOT NULL,
                    isrc TEXT,
                    artwork_url TEXT,
                    explicit INTEGER,
                    updated_at INTEGER NOT NULL,
                    PRIMARY KEY (plugin_id, track_id)
                );

                CREATE TABLE IF NOT EXISTS playlists (
                    plugin_id TEXT NOT NULL,
                    playlist_id TEXT NOT NULL,
                    title TEXT NOT NULL,
                    description TEXT,
                    owner TEXT,
                    artwork_url TEXT,
                    track_count INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL,
                    PRIMARY KEY (plugin_id, playlist_id)
                );

                CREATE TABLE IF NOT EXISTS stream_matches (
                    source_plugin_id TEXT NOT NULL,
                    source_track_id TEXT NOT NULL,
                    resolver_plugin_id TEXT NOT NULL,
                    resolved_track_id TEXT NOT NULL,
                    confidence REAL NOT NULL,
                    updated_at INTEGER NOT NULL,
                    PRIMARY KEY (source_plugin_id, source_track_id, resolver_plugin_id)
                );",
            )?;
            tx.execute(
                "INSERT INTO schema_migrations (version, applied_at) VALUES (?1, ?2)",
                params![1_i64, Utc::now().timestamp()],
            )?;
            tx.commit()?;
        }

        let applied_v2: Option<i64> = conn
            .query_row(
                "SELECT version FROM schema_migrations WHERE version = 2",
                [],
                |row| row.get(0),
            )
            .optional()?;

        if applied_v2.is_none() {
            let tx = conn.transaction()?;
            tx.execute_batch(
                "CREATE TABLE IF NOT EXISTS downloaded_tracks (
                    plugin_id TEXT NOT NULL,
                    track_id TEXT NOT NULL,
                    file_path TEXT NOT NULL,
                    mime_type TEXT NOT NULL,
                    bitrate INTEGER NOT NULL DEFAULT 0,
                    bytes_total INTEGER NOT NULL DEFAULT 0,
                    bytes_downloaded INTEGER NOT NULL DEFAULT 0,
                    status TEXT NOT NULL,
                    error TEXT,
                    downloaded_at INTEGER NOT NULL,
                    PRIMARY KEY (plugin_id, track_id)
                );

                CREATE TABLE IF NOT EXISTS playlist_tracks (
                    plugin_id TEXT NOT NULL,
                    playlist_id TEXT NOT NULL,
                    position INTEGER NOT NULL,
                    track_plugin_id TEXT NOT NULL,
                    track_id TEXT NOT NULL,
                    PRIMARY KEY (plugin_id, playlist_id, position)
                );

                CREATE TABLE IF NOT EXISTS liked_tracks (
                    plugin_id TEXT NOT NULL,
                    track_id TEXT NOT NULL,
                    liked_at INTEGER NOT NULL,
                    PRIMARY KEY (plugin_id, track_id)
                );

                CREATE TABLE IF NOT EXISTS listening_history (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    plugin_id TEXT NOT NULL,
                    track_id TEXT NOT NULL,
                    played_at INTEGER NOT NULL
                );

                CREATE TABLE IF NOT EXISTS saved_albums (
                    plugin_id TEXT NOT NULL,
                    album_id TEXT NOT NULL,
                    album_json TEXT NOT NULL,
                    saved_at INTEGER NOT NULL,
                    PRIMARY KEY (plugin_id, album_id)
                );

                CREATE TABLE IF NOT EXISTS saved_artists (
                    plugin_id TEXT NOT NULL,
                    artist_id TEXT NOT NULL,
                    artist_json TEXT NOT NULL,
                    saved_at INTEGER NOT NULL,
                    PRIMARY KEY (plugin_id, artist_id)
                );

                CREATE TABLE IF NOT EXISTS search_history (
                    query TEXT PRIMARY KEY,
                    searched_at INTEGER NOT NULL
                );

                CREATE TABLE IF NOT EXISTS user_playlists (
                    id TEXT PRIMARY KEY,
                    title TEXT NOT NULL,
                    description TEXT,
                    artwork_url TEXT,
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL
                );

                CREATE TABLE IF NOT EXISTS user_playlist_tracks (
                    playlist_id TEXT NOT NULL,
                    position INTEGER NOT NULL,
                    track_plugin_id TEXT NOT NULL,
                    track_id TEXT NOT NULL,
                    PRIMARY KEY (playlist_id, position)
                );

                CREATE TABLE IF NOT EXISTS playback_session (
                    id INTEGER PRIMARY KEY CHECK (id = 1),
                    queue_json TEXT NOT NULL,
                    queue_index INTEGER,
                    position_ms INTEGER NOT NULL,
                    shuffle INTEGER NOT NULL,
                    repeat_mode TEXT NOT NULL,
                    updated_at INTEGER NOT NULL
                );",
            )?;
            tx.execute(
                "INSERT INTO schema_migrations (version, applied_at) VALUES (?1, ?2)",
                params![2_i64, Utc::now().timestamp()],
            )?;
            tx.commit()?;
        }

        let applied_v3: Option<i64> = conn
            .query_row(
                "SELECT version FROM schema_migrations WHERE version = 3",
                [],
                |row| row.get(0),
            )
            .optional()?;

        if applied_v3.is_none() {
            let tx = conn.transaction()?;
            tx.execute_batch(
                "CREATE TABLE IF NOT EXISTS remote_devices (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    token_hash TEXT NOT NULL UNIQUE,
                    created_at INTEGER NOT NULL,
                    last_seen INTEGER
                );",
            )?;
            tx.execute(
                "INSERT INTO schema_migrations (version, applied_at) VALUES (?1, ?2)",
                params![3_i64, Utc::now().timestamp()],
            )?;
            tx.commit()?;
        }

        Ok(())
    }

    // -------------------------------------------------------------------------
    // Remote control devices (device-local; never synced)
    // -------------------------------------------------------------------------

    /// Registers a paired remote device. Only the SHA-256 hash of its token is stored.
    pub fn insert_remote_device(&self, device: &RemoteDevice, token_hash: &str) -> AppResult<()> {
        let conn = self.lock_conn()?;
        conn.execute(
            "INSERT INTO remote_devices (id, name, token_hash, created_at, last_seen)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![
                device.id,
                device.name,
                token_hash,
                device.created_at,
                device.last_seen
            ],
        )?;
        Ok(())
    }

    /// Lists paired remote devices, newest first.
    pub fn list_remote_devices(&self) -> AppResult<Vec<RemoteDevice>> {
        let conn = self.lock_conn()?;
        let mut stmt = conn.prepare(
            "SELECT id, name, created_at, last_seen FROM remote_devices ORDER BY created_at DESC",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok(RemoteDevice {
                id: row.get(0)?,
                name: row.get(1)?,
                created_at: row.get(2)?,
                last_seen: row.get(3)?,
            })
        })?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    /// Returns `(device_id, token_hash)` for every paired device (for constant-time matching).
    pub fn list_remote_token_hashes(&self) -> AppResult<Vec<(String, String)>> {
        let conn = self.lock_conn()?;
        let mut stmt = conn.prepare("SELECT id, token_hash FROM remote_devices")?;
        let rows = stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    /// Returns a paired device by id.
    pub fn get_remote_device(&self, id: &str) -> AppResult<Option<RemoteDevice>> {
        let conn = self.lock_conn()?;
        Ok(conn
            .query_row(
                "SELECT id, name, created_at, last_seen FROM remote_devices WHERE id = ?1",
                params![id],
                |row| {
                    Ok(RemoteDevice {
                        id: row.get(0)?,
                        name: row.get(1)?,
                        created_at: row.get(2)?,
                        last_seen: row.get(3)?,
                    })
                },
            )
            .optional()?)
    }

    /// Updates the `last_seen` timestamp of a paired device.
    pub fn touch_remote_device(&self, id: &str, at: i64) -> AppResult<()> {
        let conn = self.lock_conn()?;
        conn.execute(
            "UPDATE remote_devices SET last_seen = ?2 WHERE id = ?1",
            params![id, at],
        )?;
        Ok(())
    }

    /// Revokes a paired device. Returns whether a device was removed.
    pub fn delete_remote_device(&self, id: &str) -> AppResult<bool> {
        let conn = self.lock_conn()?;
        Ok(conn.execute("DELETE FROM remote_devices WHERE id = ?1", params![id])? > 0)
    }

    // -------------------------------------------------------------------------
    // Settings & Plugin State
    // -------------------------------------------------------------------------

    /// Reads an application setting value by key.
    pub fn get_setting(&self, key: &str) -> AppResult<Option<String>> {
        let conn = self.lock_conn()?;
        let value = conn
            .query_row(
                "SELECT value FROM settings WHERE key = ?1",
                params![key],
                |row| row.get(0),
            )
            .optional()?;
        Ok(value)
    }

    /// Inserts or updates an application setting value.
    pub fn set_setting(&self, key: &str, value: &str) -> AppResult<()> {
        if key.trim().is_empty() {
            return Err(AppError::InvalidInput(
                "setting key cannot be empty".to_string(),
            ));
        }
        let conn = self.lock_conn()?;
        conn.execute(
            "INSERT INTO settings (key, value, updated_at)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(key) DO UPDATE SET
                 value = excluded.value,
                 updated_at = excluded.updated_at",
            params![key, value, Utc::now().timestamp()],
        )?;
        Ok(())
    }

    /// Removes an application setting entry by key.
    pub fn delete_setting(&self, key: &str) -> AppResult<()> {
        let conn = self.lock_conn()?;
        conn.execute("DELETE FROM settings WHERE key = ?1", params![key])?;
        Ok(())
    }

    /// Returns all syncable user settings with timestamps (excluding local/per-device `cloud_sync_*` keys).
    pub fn list_syncable_settings(&self) -> AppResult<HashMap<String, SyncedSetting>> {
        let conn = self.lock_conn()?;
        let mut stmt = conn.prepare("SELECT key, value, updated_at FROM settings")?;
        let rows = stmt.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, i64>(2)?,
            ))
        })?;
        let mut map = HashMap::new();
        for row in rows {
            let (key, value, updated_at) = row?;
            if SYNCABLE_SETTING_KEYS.contains(&key.as_str()) {
                map.insert(key, SyncedSetting { value, updated_at });
            }
        }
        Ok(map)
    }

    /// Applies a cloud-synced setting when `key` is syncable and `updated_at` is newer than local state.
    pub fn upsert_sync_setting(
        &self,
        key: &str,
        value: &str,
        updated_at: i64,
    ) -> AppResult<bool> {
        if !SYNCABLE_SETTING_KEYS.contains(&key) {
            return Ok(false);
        }
        let conn = self.lock_conn()?;
        let existing: Option<(String, i64)> = conn
            .query_row(
                "SELECT value, updated_at FROM settings WHERE key = ?1",
                params![key],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        if let Some((cur_val, cur_ts)) = existing {
            if cur_ts > updated_at || (cur_ts == updated_at && cur_val == value) {
                return Ok(false);
            }
        }
        conn.execute(
            "INSERT INTO settings (key, value, updated_at)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(key) DO UPDATE SET
                 value = excluded.value,
                 updated_at = excluded.updated_at",
            params![key, value, updated_at],
        )?;
        Ok(true)
    }

    /// Returns whether a plugin is persisted as enabled, or `None` if never configured.
    pub fn get_plugin_enabled(&self, plugin_id: &str) -> AppResult<Option<bool>> {
        let conn = self.lock_conn()?;
        let enabled: Option<i64> = conn
            .query_row(
                "SELECT enabled FROM plugin_states WHERE plugin_id = ?1",
                params![plugin_id],
                |row| row.get(0),
            )
            .optional()?;
        Ok(enabled.map(|v| v != 0))
    }

    /// Persists the enabled state for a plugin.
    pub fn set_plugin_enabled(&self, plugin_id: &str, enabled: bool) -> AppResult<()> {
        let conn = self.lock_conn()?;
        conn.execute(
            "INSERT INTO plugin_states (plugin_id, enabled, updated_at)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(plugin_id) DO UPDATE SET
                 enabled = excluded.enabled,
                 updated_at = excluded.updated_at",
            params![plugin_id, i64::from(enabled), Utc::now().timestamp()],
        )?;
        Ok(())
    }

    // -------------------------------------------------------------------------
    // Track Cache & Cross-Plugin Matches
    // -------------------------------------------------------------------------

    /// Inserts or updates a cached [`Track`] record.
    pub fn upsert_track(&self, track: &Track) -> AppResult<()> {
        let conn = self.lock_conn()?;
        upsert_track_with_conn(&conn, track)
    }

    /// Retrieves a cached [`Track`] by `(plugin_id, track_id)`.
    pub fn get_track(&self, plugin_id: &str, track_id: &str) -> AppResult<Option<Track>> {
        let conn = self.lock_conn()?;
        let sql = format!(
            "SELECT {TRACK_SELECT_COLS} FROM track_cache t WHERE t.plugin_id = ?1 AND t.track_id = ?2"
        );
        let track = conn
            .query_row(&sql, params![plugin_id, track_id], |row| {
                parse_track_from_row(row, 0)
            })
            .optional()?;
        Ok(track)
    }

    /// Returns the total number of tracks stored in `track_cache`.
    pub fn count_cached_tracks(&self) -> AppResult<u32> {
        let conn = self.lock_conn()?;
        let count: i64 =
            conn.query_row("SELECT COUNT(*) FROM track_cache", [], |row| row.get(0))?;
        Ok(u32::try_from(count).unwrap_or(u32::MAX))
    }

    /// Looks up a cached cross-plugin match for `(source_plugin_id, source_track_id, resolver_plugin_id)`.
    pub fn get_stream_match(
        &self,
        source_plugin_id: &str,
        source_track_id: &str,
        resolver_plugin_id: &str,
    ) -> AppResult<Option<CachedStreamMatch>> {
        let conn = self.lock_conn()?;
        let matched = conn
            .query_row(
                "SELECT resolved_track_id, confidence, updated_at
                 FROM stream_matches
                 WHERE source_plugin_id = ?1
                   AND source_track_id = ?2
                   AND resolver_plugin_id = ?3",
                params![source_plugin_id, source_track_id, resolver_plugin_id],
                |row| {
                    let confidence: f64 = row.get(1)?;
                    Ok(CachedStreamMatch {
                        resolved_track_id: row.get(0)?,
                        confidence: confidence as f32,
                        updated_at: row.get(2)?,
                    })
                },
            )
            .optional()?;
        Ok(matched)
    }

    /// Persists or updates a verified cross-plugin track resolution match.
    pub fn save_stream_match(
        &self,
        source_plugin_id: &str,
        source_track_id: &str,
        resolver_plugin_id: &str,
        resolved_track_id: &str,
        confidence: f32,
    ) -> AppResult<()> {
        let conn = self.lock_conn()?;
        conn.execute(
            "INSERT INTO stream_matches (
                source_plugin_id, source_track_id, resolver_plugin_id,
                resolved_track_id, confidence, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(source_plugin_id, source_track_id, resolver_plugin_id) DO UPDATE SET
                resolved_track_id = excluded.resolved_track_id,
                confidence = excluded.confidence,
                updated_at = excluded.updated_at",
            params![
                source_plugin_id,
                source_track_id,
                resolver_plugin_id,
                resolved_track_id,
                f64::from(confidence),
                Utc::now().timestamp(),
            ],
        )?;
        Ok(())
    }

    // -------------------------------------------------------------------------
    // Downloads & Offline Playlists
    // -------------------------------------------------------------------------

    /// Inserts or updates a download record and caches the associated track metadata.
    #[allow(clippy::too_many_arguments)]
    pub fn upsert_download(
        &self,
        track: &Track,
        file_path: &str,
        mime_type: &str,
        bitrate: u32,
        bytes_total: u64,
        bytes_downloaded: u64,
        status: &str,
        error: Option<&str>,
    ) -> AppResult<DownloadItem> {
        let mut conn = self.lock_conn()?;
        let tx = conn.transaction()?;
        upsert_track_with_conn(&tx, track)?;

        let downloaded_at = Utc::now().timestamp();
        let bytes_total_i64 = i64::try_from(bytes_total).unwrap_or(i64::MAX);
        let bytes_downloaded_i64 = i64::try_from(bytes_downloaded).unwrap_or(i64::MAX);

        tx.execute(
            "INSERT INTO downloaded_tracks (
                plugin_id, track_id, file_path, mime_type, bitrate,
                bytes_total, bytes_downloaded, status, error, downloaded_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
             ON CONFLICT(plugin_id, track_id) DO UPDATE SET
                file_path = excluded.file_path,
                mime_type = excluded.mime_type,
                bitrate = excluded.bitrate,
                bytes_total = excluded.bytes_total,
                bytes_downloaded = excluded.bytes_downloaded,
                status = excluded.status,
                error = excluded.error,
                downloaded_at = excluded.downloaded_at",
            params![
                track.plugin_id,
                track.id,
                file_path,
                mime_type,
                i64::from(bitrate),
                bytes_total_i64,
                bytes_downloaded_i64,
                status,
                error,
                downloaded_at,
            ],
        )?;
        tx.commit()?;

        Ok(DownloadItem {
            track: track.clone(),
            file_path: file_path.to_string(),
            mime_type: mime_type.to_string(),
            bitrate,
            bytes_total,
            bytes_downloaded,
            status: status.to_string(),
            error: error.map(str::to_string),
            downloaded_at,
        })
    }

    /// Updates byte progress counters for an active download.
    pub fn update_download_progress(
        &self,
        plugin_id: &str,
        track_id: &str,
        bytes_downloaded: u64,
        bytes_total: u64,
    ) -> AppResult<()> {
        let conn = self.lock_conn()?;
        let dl = i64::try_from(bytes_downloaded).unwrap_or(i64::MAX);
        let total = i64::try_from(bytes_total).unwrap_or(i64::MAX);
        conn.execute(
            "UPDATE downloaded_tracks
             SET bytes_downloaded = ?3,
                 bytes_total = CASE WHEN ?4 > 0 THEN ?4 ELSE bytes_total END
             WHERE plugin_id = ?1 AND track_id = ?2",
            params![plugin_id, track_id, dl, total],
        )?;
        Ok(())
    }

    /// Marks a download as `"completed"` with its final file metadata and byte count.
    pub fn mark_download_completed(
        &self,
        plugin_id: &str,
        track_id: &str,
        file_path: &str,
        mime_type: &str,
        bitrate: u32,
        total_bytes: u64,
    ) -> AppResult<()> {
        let conn = self.lock_conn()?;
        let total = i64::try_from(total_bytes).unwrap_or(i64::MAX);
        conn.execute(
            "UPDATE downloaded_tracks
             SET file_path = ?3,
                 mime_type = ?4,
                 bitrate = ?5,
                 bytes_total = ?6,
                 bytes_downloaded = ?6,
                 status = 'completed',
                 error = NULL,
                 downloaded_at = ?7
             WHERE plugin_id = ?1 AND track_id = ?2",
            params![
                plugin_id,
                track_id,
                file_path,
                mime_type,
                i64::from(bitrate),
                total,
                Utc::now().timestamp(),
            ],
        )?;
        Ok(())
    }

    /// Marks a download as `"failed"` or `"cancelled"` with an optional error message.
    pub fn mark_download_failed(
        &self,
        plugin_id: &str,
        track_id: &str,
        status: &str,
        error: Option<&str>,
    ) -> AppResult<()> {
        let conn = self.lock_conn()?;
        conn.execute(
            "UPDATE downloaded_tracks
             SET status = ?3,
                 error = ?4
             WHERE plugin_id = ?1 AND track_id = ?2",
            params![plugin_id, track_id, status, error],
        )?;
        Ok(())
    }

    /// Marks all active or queued downloads as `"paused"`, preserving their byte offsets.
    pub fn mark_active_downloads_paused(&self) -> AppResult<usize> {
        let conn = self.lock_conn()?;
        let updated = conn.execute(
            "UPDATE downloaded_tracks
             SET status = 'paused',
                 error = NULL
             WHERE status IN ('queued', 'downloading')",
            [],
        )?;
        Ok(updated)
    }

    /// Marks a single download as `"paused"` while keeping partial data intact.
    pub fn mark_download_paused(&self, plugin_id: &str, track_id: &str) -> AppResult<()> {
        let conn = self.lock_conn()?;
        conn.execute(
            "UPDATE downloaded_tracks
             SET status = 'paused',
                 error = NULL
             WHERE plugin_id = ?1 AND track_id = ?2 AND status IN ('queued', 'downloading')",
            params![plugin_id, track_id],
        )?;
        Ok(())
    }

    /// Retrieves a download record regardless of status.
    pub fn get_download(
        &self,
        plugin_id: &str,
        track_id: &str,
    ) -> AppResult<Option<DownloadItem>> {
        let conn = self.lock_conn()?;
        let sql = format!(
            "SELECT {TRACK_SELECT_COLS},
                    d.file_path, d.mime_type, d.bitrate, d.bytes_total,
                    d.bytes_downloaded, d.status, d.error, d.downloaded_at
             FROM downloaded_tracks d
             JOIN track_cache t ON t.plugin_id = d.plugin_id AND t.track_id = d.track_id
             WHERE d.plugin_id = ?1 AND d.track_id = ?2"
        );
        let item = conn
            .query_row(&sql, params![plugin_id, track_id], parse_download_item_row)
            .optional()?;
        Ok(item)
    }

    /// Retrieves a completed download record for `(plugin_id, track_id)`.
    pub fn get_completed_download(
        &self,
        plugin_id: &str,
        track_id: &str,
    ) -> AppResult<Option<DownloadItem>> {
        let conn = self.lock_conn()?;
        let sql = format!(
            "SELECT {TRACK_SELECT_COLS},
                    d.file_path, d.mime_type, d.bitrate, d.bytes_total,
                    d.bytes_downloaded, d.status, d.error, d.downloaded_at
             FROM downloaded_tracks d
             JOIN track_cache t ON t.plugin_id = d.plugin_id AND t.track_id = d.track_id
             WHERE d.plugin_id = ?1 AND d.track_id = ?2 AND d.status = 'completed'"
        );
        let item = conn
            .query_row(&sql, params![plugin_id, track_id], parse_download_item_row)
            .optional()?;
        Ok(item)
    }

    /// Deletes a single download record from `downloaded_tracks`.
    pub fn delete_download(&self, plugin_id: &str, track_id: &str) -> AppResult<()> {
        let conn = self.lock_conn()?;
        conn.execute(
            "DELETE FROM downloaded_tracks WHERE plugin_id = ?1 AND track_id = ?2",
            params![plugin_id, track_id],
        )?;
        Ok(())
    }

    /// Lists all download records ordered by most recently updated.
    pub fn list_downloads(&self) -> AppResult<Vec<DownloadItem>> {
        let conn = self.lock_conn()?;
        let sql = format!(
            "SELECT {TRACK_SELECT_COLS},
                    d.file_path, d.mime_type, d.bitrate, d.bytes_total,
                    d.bytes_downloaded, d.status, d.error, d.downloaded_at
             FROM downloaded_tracks d
             JOIN track_cache t ON t.plugin_id = d.plugin_id AND t.track_id = d.track_id
             ORDER BY d.downloaded_at DESC"
        );
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map([], parse_download_item_row)?;
        let mut items = Vec::new();
        for row in rows {
            items.push(row?);
        }
        Ok(items)
    }

    /// Clears all download and offline playlist track records.
    pub fn clear_downloads(&self) -> AppResult<()> {
        let mut conn = self.lock_conn()?;
        let tx = conn.transaction()?;
        tx.execute("DELETE FROM downloaded_tracks", [])?;
        tx.execute("DELETE FROM playlist_tracks", [])?;
        tx.execute("DELETE FROM playlists", [])?;
        tx.commit()?;
        Ok(())
    }


    /// Persists an offline playlist and its ordered track list in `playlists`, `playlist_tracks`, and `track_cache`.
    pub fn save_offline_playlist(&self, playlist: &Playlist, tracks: &[Track]) -> AppResult<()> {
        let mut conn = self.lock_conn()?;
        let tx = conn.transaction()?;

        let track_count = i64::try_from(tracks.len()).unwrap_or(i64::MAX);
        tx.execute(
            "INSERT INTO playlists (
                plugin_id, playlist_id, title, description, owner, artwork_url, track_count, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
             ON CONFLICT(plugin_id, playlist_id) DO UPDATE SET
                title = excluded.title,
                description = excluded.description,
                owner = excluded.owner,
                artwork_url = excluded.artwork_url,
                track_count = excluded.track_count,
                updated_at = excluded.updated_at",
            params![
                playlist.plugin_id,
                playlist.id,
                playlist.title,
                playlist.description,
                playlist.owner,
                playlist.artwork_url,
                track_count,
                Utc::now().timestamp(),
            ],
        )?;

        tx.execute(
            "DELETE FROM playlist_tracks WHERE plugin_id = ?1 AND playlist_id = ?2",
            params![playlist.plugin_id, playlist.id],
        )?;

        for (pos, track) in tracks.iter().enumerate() {
            upsert_track_with_conn(&tx, track)?;
            tx.execute(
                "INSERT INTO playlist_tracks (
                    plugin_id, playlist_id, position, track_plugin_id, track_id
                 ) VALUES (?1, ?2, ?3, ?4, ?5)",
                params![
                    playlist.plugin_id,
                    playlist.id,
                    i64::try_from(pos).unwrap_or(i64::MAX),
                    track.plugin_id,
                    track.id,
                ],
            )?;
        }

        tx.commit()?;
        Ok(())
    }


    /// Lists all saved offline playlists along with their ordered tracks.
    pub fn list_offline_playlists(&self) -> AppResult<Vec<OfflinePlaylist>> {
        let conn = self.lock_conn()?;
        let mut stmt = conn.prepare(
            "SELECT plugin_id, playlist_id, title, description, owner, artwork_url, track_count
             FROM playlists
             ORDER BY updated_at DESC",
        )?;
        let playlist_rows = stmt.query_map([], |row| {
            let track_count: i64 = row.get(6)?;
            Ok(Playlist {
                id: row.get(1)?,
                plugin_id: row.get(0)?,
                title: row.get(2)?,
                description: row.get(3)?,
                owner: row.get(4)?,
                artwork_url: row.get(5)?,
                track_count: u32::try_from(track_count).unwrap_or(0),
            })
        })?;

        let mut playlists = Vec::new();
        for p in playlist_rows {
            playlists.push(p?);
        }
        drop(stmt);

        let track_sql = format!(
            "SELECT {TRACK_SELECT_COLS}
             FROM playlist_tracks pt
             JOIN track_cache t ON t.plugin_id = pt.track_plugin_id AND t.track_id = pt.track_id
             WHERE pt.plugin_id = ?1 AND pt.playlist_id = ?2
             ORDER BY pt.position ASC"
        );
        let mut track_stmt = conn.prepare(&track_sql)?;

        let mut result = Vec::with_capacity(playlists.len());
        for playlist in playlists {
            let track_rows = track_stmt
                .query_map(params![playlist.plugin_id, playlist.id], |row| {
                    parse_track_from_row(row, 0)
                })?;
            let mut tracks = Vec::new();
            for t in track_rows {
                tracks.push(t?);
            }
            result.push(OfflinePlaylist { playlist, tracks });
        }

        Ok(result)
    }

    // -------------------------------------------------------------------------
    // Library: Likes, History, Albums, Artists
    // -------------------------------------------------------------------------

    /// Toggles liked status for `track`, returning the new liked boolean.
    pub fn toggle_like_track(&self, track: &Track) -> AppResult<bool> {
        let mut conn = self.lock_conn()?;
        let tx = conn.transaction()?;
        upsert_track_with_conn(&tx, track)?;

        let existing: Option<i64> = tx
            .query_row(
                "SELECT liked_at FROM liked_tracks WHERE plugin_id = ?1 AND track_id = ?2",
                params![track.plugin_id, track.id],
                |row| row.get(0),
            )
            .optional()?;

        let liked = if existing.is_some() {
            tx.execute(
                "DELETE FROM liked_tracks WHERE plugin_id = ?1 AND track_id = ?2",
                params![track.plugin_id, track.id],
            )?;
            false
        } else {
            tx.execute(
                "INSERT INTO liked_tracks (plugin_id, track_id, liked_at) VALUES (?1, ?2, ?3)",
                params![track.plugin_id, track.id, Utc::now().timestamp()],
            )?;
            true
        };
        tx.commit()?;
        drop(conn);
        if liked {
            let _ = self.clear_unliked_track_tombstone(&track.plugin_id, &track.id);
        } else {
            let _ = self.record_unliked_track_tombstone(&track.plugin_id, &track.id);
        }
        Ok(liked)
    }

    /// Returns whether `(plugin_id, track_id)` is currently liked.
    pub fn is_track_liked(&self, plugin_id: &str, track_id: &str) -> AppResult<bool> {
        let conn = self.lock_conn()?;
        let found: Option<i64> = conn
            .query_row(
                "SELECT 1 FROM liked_tracks WHERE plugin_id = ?1 AND track_id = ?2",
                params![plugin_id, track_id],
                |row| row.get(0),
            )
            .optional()?;
        Ok(found.is_some())
    }

    /// Lists all liked tracks ordered by most recently liked.
    pub fn list_liked_tracks(&self) -> AppResult<Vec<Track>> {
        let conn = self.lock_conn()?;
        let sql = format!(
            "SELECT {TRACK_SELECT_COLS}
             FROM liked_tracks l
             JOIN track_cache t ON t.plugin_id = l.plugin_id AND t.track_id = l.track_id
             ORDER BY l.liked_at DESC"
        );
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map([], |row| parse_track_from_row(row, 0))?;
        let mut tracks = Vec::new();
        for row in rows {
            tracks.push(row?);
        }
        Ok(tracks)
    }

    /// Records a playback event in `listening_history` and caches `track`.
    pub fn add_history_entry(&self, track: &Track) -> AppResult<()> {
        let mut conn = self.lock_conn()?;
        let tx = conn.transaction()?;
        upsert_track_with_conn(&tx, track)?;
        tx.execute(
            "INSERT INTO listening_history (plugin_id, track_id, played_at) VALUES (?1, ?2, ?3)",
            params![track.plugin_id, track.id, Utc::now().timestamp()],
        )?;
        tx.commit()?;
        Ok(())
    }


    /// Lists recently played tracks up to `limit` ordered newest-first.
    pub fn list_history(&self, limit: usize) -> AppResult<Vec<Track>> {
        let conn = self.lock_conn()?;
        let sql = format!(
            "SELECT {TRACK_SELECT_COLS}
             FROM listening_history h
             JOIN track_cache t ON t.plugin_id = h.plugin_id AND t.track_id = h.track_id
             ORDER BY h.played_at DESC, h.id DESC
             LIMIT ?1"
        );
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(params![i64::try_from(limit).unwrap_or(100)], |row| {
            parse_track_from_row(row, 0)
        })?;
        let mut tracks = Vec::new();
        for row in rows {
            tracks.push(row?);
        }
        Ok(tracks)
    }

    /// Toggles saved status for `album`, returning the new saved boolean.
    pub fn toggle_save_album(&self, album: &Album) -> AppResult<bool> {
        let conn = self.lock_conn()?;
        let existing: Option<i64> = conn
            .query_row(
                "SELECT saved_at FROM saved_albums WHERE plugin_id = ?1 AND album_id = ?2",
                params![album.plugin_id, album.id],
                |row| row.get(0),
            )
            .optional()?;

        if existing.is_some() {
            conn.execute(
                "DELETE FROM saved_albums WHERE plugin_id = ?1 AND album_id = ?2",
                params![album.plugin_id, album.id],
            )?;
            Ok(false)
        } else {
            let album_json = serde_json::to_string(album)
                .map_err(|err| AppError::Database(format!("failed to serialize album: {err}")))?;
            conn.execute(
                "INSERT INTO saved_albums (plugin_id, album_id, album_json, saved_at)
                 VALUES (?1, ?2, ?3, ?4)",
                params![album.plugin_id, album.id, album_json, Utc::now().timestamp()],
            )?;
            Ok(true)
        }
    }

    /// Lists all saved albums ordered by most recently saved.
    pub fn list_saved_albums(&self) -> AppResult<Vec<Album>> {
        let conn = self.lock_conn()?;
        let mut stmt =
            conn.prepare("SELECT album_json FROM saved_albums ORDER BY saved_at DESC")?;
        let rows = stmt.query_map([], |row| {
            let json: String = row.get(0)?;
            serde_json::from_str::<Album>(&json).map_err(|err| {
                rusqlite::Error::FromSqlConversionFailure(0, Type::Text, Box::new(err))
            })
        })?;
        let mut albums = Vec::new();
        for row in rows {
            albums.push(row?);
        }
        Ok(albums)
    }

    /// Returns whether `(plugin_id, album_id)` is saved in `saved_albums`.
    pub fn is_album_saved(&self, plugin_id: &str, album_id: &str) -> AppResult<bool> {
        let conn = self.lock_conn()?;
        let found: Option<i64> = conn
            .query_row(
                "SELECT 1 FROM saved_albums WHERE plugin_id = ?1 AND album_id = ?2",
                params![plugin_id, album_id],
                |row| row.get(0),
            )
            .optional()?;
        Ok(found.is_some())
    }

    /// Toggles saved status for `artist`, returning the new saved boolean.
    pub fn toggle_save_artist(&self, artist: &Artist) -> AppResult<bool> {
        let conn = self.lock_conn()?;
        let existing: Option<i64> = conn
            .query_row(
                "SELECT saved_at FROM saved_artists WHERE plugin_id = ?1 AND artist_id = ?2",
                params![artist.plugin_id, artist.id],
                |row| row.get(0),
            )
            .optional()?;

        if existing.is_some() {
            conn.execute(
                "DELETE FROM saved_artists WHERE plugin_id = ?1 AND artist_id = ?2",
                params![artist.plugin_id, artist.id],
            )?;
            Ok(false)
        } else {
            let artist_json = serde_json::to_string(artist)
                .map_err(|err| AppError::Database(format!("failed to serialize artist: {err}")))?;
            conn.execute(
                "INSERT INTO saved_artists (plugin_id, artist_id, artist_json, saved_at)
                 VALUES (?1, ?2, ?3, ?4)",
                params![
                    artist.plugin_id,
                    artist.id,
                    artist_json,
                    Utc::now().timestamp()
                ],
            )?;
            Ok(true)
        }
    }

    /// Lists all saved artists ordered by most recently saved.
    pub fn list_saved_artists(&self) -> AppResult<Vec<Artist>> {
        let conn = self.lock_conn()?;
        let mut stmt =
            conn.prepare("SELECT artist_json FROM saved_artists ORDER BY saved_at DESC")?;
        let rows = stmt.query_map([], |row| {
            let json: String = row.get(0)?;
            serde_json::from_str::<Artist>(&json).map_err(|err| {
                rusqlite::Error::FromSqlConversionFailure(0, Type::Text, Box::new(err))
            })
        })?;
        let mut artists = Vec::new();
        for row in rows {
            artists.push(row?);
        }
        Ok(artists)
    }

    /// Returns whether `(plugin_id, artist_id)` is saved in `saved_artists`.
    pub fn is_artist_saved(&self, plugin_id: &str, artist_id: &str) -> AppResult<bool> {
        let conn = self.lock_conn()?;
        let found: Option<i64> = conn
            .query_row(
                "SELECT 1 FROM saved_artists WHERE plugin_id = ?1 AND artist_id = ?2",
                params![plugin_id, artist_id],
                |row| row.get(0),
            )
            .optional()?;
        Ok(found.is_some())
    }

    // -------------------------------------------------------------------------
    // Search History
    // -------------------------------------------------------------------------

    /// Inserts or refreshes a search query in `search_history`.
    pub fn add_search_history(&self, query: &str) -> AppResult<()> {
        let trimmed = query.trim();
        if trimmed.is_empty() {
            return Ok(());
        }
        let conn = self.lock_conn()?;
        conn.execute(
            "INSERT INTO search_history (query, searched_at)
             VALUES (?1, ?2)
             ON CONFLICT(query) DO UPDATE SET searched_at = excluded.searched_at",
            params![trimmed, Utc::now().timestamp()],
        )?;
        Ok(())
    }

    /// Lists recent search queries ordered newest-first.
    pub fn list_search_history(&self, limit: usize) -> AppResult<Vec<String>> {
        let conn = self.lock_conn()?;
        let mut stmt = conn.prepare(
            "SELECT query FROM search_history ORDER BY searched_at DESC LIMIT ?1",
        )?;
        let rows = stmt.query_map(params![i64::try_from(limit).unwrap_or(20)], |row| {
            row.get(0)
        })?;
        let mut queries = Vec::new();
        for row in rows {
            queries.push(row?);
        }
        Ok(queries)
    }

    /// Deletes all entries from `search_history`.
    pub fn clear_search_history(&self) -> AppResult<()> {
        let conn = self.lock_conn()?;
        conn.execute("DELETE FROM search_history", [])?;
        Ok(())
    }

    // -------------------------------------------------------------------------
    // Custom User Playlists
    // -------------------------------------------------------------------------

    /// Creates a new local user playlist and returns it.
    pub fn create_user_playlist(
        &self,
        title: &str,
        description: Option<&str>,
    ) -> AppResult<UserPlaylist> {
        let trimmed = title.trim();
        if trimmed.is_empty() {
            return Err(AppError::InvalidInput(
                "playlist title cannot be empty".to_string(),
            ));
        }

        let id = Uuid::new_v4().to_string();
        let now = Utc::now().timestamp();
        let desc = description
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);

        let conn = self.lock_conn()?;
        conn.execute(
            "INSERT INTO user_playlists (id, title, description, artwork_url, created_at, updated_at)
             VALUES (?1, ?2, ?3, NULL, ?4, ?4)",
            params![id, trimmed, desc, now],
        )?;

        Ok(UserPlaylist {
            id,
            title: trimmed.to_string(),
            description: desc,
            artwork_url: None,
            track_count: 0,
            created_at: now,
            updated_at: now,
        })
    }

    /// Renames an existing local user playlist.
    pub fn rename_user_playlist(&self, id: &str, title: &str) -> AppResult<()> {
        let trimmed = title.trim();
        if trimmed.is_empty() {
            return Err(AppError::InvalidInput(
                "playlist title cannot be empty".to_string(),
            ));
        }
        let conn = self.lock_conn()?;
        let updated = conn.execute(
            "UPDATE user_playlists SET title = ?2, updated_at = ?3 WHERE id = ?1",
            params![id, trimmed, Utc::now().timestamp()],
        )?;
        if updated == 0 {
            return Err(AppError::InvalidInput(format!(
                "user playlist not found: {id}"
            )));
        }
        Ok(())
    }

    /// Deletes a local user playlist and all of its track entries.
    pub fn delete_user_playlist(&self, id: &str) -> AppResult<()> {
        {
            let mut conn = self.lock_conn()?;
            let tx = conn.transaction()?;
            tx.execute(
                "DELETE FROM user_playlist_tracks WHERE playlist_id = ?1",
                params![id],
            )?;
            tx.execute("DELETE FROM user_playlists WHERE id = ?1", params![id])?;
            tx.commit()?;
        }
        let _ = self.record_deleted_playlist_tombstone(id);
        Ok(())
    }


    /// Lists all local user playlists with track counts ordered by most recently updated.
    pub fn list_user_playlists(&self) -> AppResult<Vec<UserPlaylist>> {
        let conn = self.lock_conn()?;
        let mut stmt = conn.prepare(
            "SELECT p.id, p.title, p.description, p.artwork_url,
                    COUNT(t.track_id) AS track_count, p.created_at, p.updated_at
             FROM user_playlists p
             LEFT JOIN user_playlist_tracks t ON p.id = t.playlist_id
             GROUP BY p.id
             ORDER BY p.updated_at DESC",
        )?;
        let rows = stmt.query_map([], |row| {
            let count: i64 = row.get(4)?;
            Ok(UserPlaylist {
                id: row.get(0)?,
                title: row.get(1)?,
                description: row.get(2)?,
                artwork_url: row.get(3)?,
                track_count: u32::try_from(count).unwrap_or(0),
                created_at: row.get(5)?,
                updated_at: row.get(6)?,
            })
        })?;
        let mut playlists = Vec::new();
        for row in rows {
            playlists.push(row?);
        }
        Ok(playlists)
    }

    /// Returns the ordered list of tracks in a local user playlist.
    pub fn get_user_playlist_tracks(&self, playlist_id: &str) -> AppResult<Vec<Track>> {
        let conn = self.lock_conn()?;
        let sql = format!(
            "SELECT {TRACK_SELECT_COLS}
             FROM user_playlist_tracks upt
             JOIN track_cache t ON t.plugin_id = upt.track_plugin_id AND t.track_id = upt.track_id
             WHERE upt.playlist_id = ?1
             ORDER BY upt.position ASC"
        );
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(params![playlist_id], |row| parse_track_from_row(row, 0))?;
        let mut tracks = Vec::new();
        for row in rows {
            tracks.push(row?);
        }
        Ok(tracks)
    }

    /// Appends `track` to a local user playlist and caches its metadata.
    pub fn add_track_to_user_playlist(&self, playlist_id: &str, track: &Track) -> AppResult<()> {
        let mut conn = self.lock_conn()?;
        let tx = conn.transaction()?;

        let exists: Option<i64> = tx
            .query_row(
                "SELECT 1 FROM user_playlists WHERE id = ?1",
                params![playlist_id],
                |row| row.get(0),
            )
            .optional()?;
        if exists.is_none() {
            return Err(AppError::InvalidInput(format!(
                "user playlist not found: {playlist_id}"
            )));
        }

        upsert_track_with_conn(&tx, track)?;

        let next_pos: i64 = tx.query_row(
            "SELECT COALESCE(MAX(position) + 1, 0) FROM user_playlist_tracks WHERE playlist_id = ?1",
            params![playlist_id],
            |row| row.get(0),
        )?;

        tx.execute(
            "INSERT INTO user_playlist_tracks (playlist_id, position, track_plugin_id, track_id)
             VALUES (?1, ?2, ?3, ?4)",
            params![playlist_id, next_pos, track.plugin_id, track.id],
        )?;

        tx.execute(
            "UPDATE user_playlists
             SET updated_at = ?2,
                 artwork_url = COALESCE(artwork_url, ?3)
             WHERE id = ?1",
            params![playlist_id, Utc::now().timestamp(), track.artwork_url],
        )?;

        tx.commit()?;
        Ok(())
    }


    /// Removes the track at `position` from a local user playlist and re-compacts positions.
    pub fn remove_track_from_user_playlist(
        &self,
        playlist_id: &str,
        position: usize,
    ) -> AppResult<()> {
        let mut conn = self.lock_conn()?;
        let tx = conn.transaction()?;
        let pos_i64 = i64::try_from(position)
            .map_err(|_| AppError::InvalidInput("position overflows i64".to_string()))?;

        let deleted = tx.execute(
            "DELETE FROM user_playlist_tracks WHERE playlist_id = ?1 AND position = ?2",
            params![playlist_id, pos_i64],
        )?;
        if deleted == 0 {
            return Err(AppError::InvalidInput(format!(
                "track position {position} not found in playlist {playlist_id}"
            )));
        }

        let remaining: Vec<(String, String)> = {
            let mut stmt = tx.prepare(
                "SELECT track_plugin_id, track_id
                 FROM user_playlist_tracks
                 WHERE playlist_id = ?1
                 ORDER BY position ASC",
            )?;
            let rows = stmt.query_map(params![playlist_id], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })?;
            let mut items = Vec::new();
            for row in rows {
                items.push(row?);
            }
            items
        };

        tx.execute(
            "DELETE FROM user_playlist_tracks WHERE playlist_id = ?1",
            params![playlist_id],
        )?;
        for (new_pos, (track_plugin_id, track_id)) in remaining.into_iter().enumerate() {
            tx.execute(
                "INSERT INTO user_playlist_tracks (playlist_id, position, track_plugin_id, track_id)
                 VALUES (?1, ?2, ?3, ?4)",
                params![
                    playlist_id,
                    i64::try_from(new_pos).unwrap_or(i64::MAX),
                    track_plugin_id,
                    track_id
                ],
            )?;
        }

        tx.execute(
            "UPDATE user_playlists SET updated_at = ?2 WHERE id = ?1",
            params![playlist_id, Utc::now().timestamp()],
        )?;

        tx.commit()?;
        Ok(())
    }

    /// Saves a remote playlist permanently as a local user playlist with deduplicated tracks.
    pub fn save_remote_playlist_as_local(
        &self,
        playlist: &Playlist,
        tracks: &[Track],
    ) -> AppResult<UserPlaylist> {
        let mut conn = self.lock_conn()?;
        let tx = conn.transaction()?;

        let id = Uuid::new_v4().to_string();
        let now = Utc::now().timestamp();
        let trimmed_title = playlist.title.trim();
        let title = if trimmed_title.is_empty() {
            "Imported Playlist".to_string()
        } else {
            trimmed_title.to_string()
        };
        let description = playlist
            .description
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .or_else(|| {
                playlist
                    .owner
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(|owner| format!("Saved from {owner}"))
            });
        let artwork_url = playlist
            .artwork_url
            .clone()
            .or_else(|| tracks.iter().find_map(|t| t.artwork_url.clone()));

        tx.execute(
            "INSERT INTO user_playlists (id, title, description, artwork_url, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
            params![id, title, description, artwork_url, now],
        )?;

        let mut seen = std::collections::HashSet::new();
        let mut pos: i64 = 0;
        for track in tracks {
            if !seen.insert((track.plugin_id.as_str(), track.id.as_str())) {
                continue;
            }
            upsert_track_with_conn(&tx, track)?;
            tx.execute(
                "INSERT INTO user_playlist_tracks (playlist_id, position, track_plugin_id, track_id)
                 VALUES (?1, ?2, ?3, ?4)",
                params![id, pos, track.plugin_id, track.id],
            )?;
            pos += 1;
        }

        tx.commit()?;
        Ok(UserPlaylist {
            id,
            title,
            description,
            artwork_url,
            track_count: u32::try_from(pos).unwrap_or(u32::MAX),
            created_at: now,
            updated_at: now,
        })
    }

    /// Merges `tracks` into an existing local playlist, skipping any already present.
    /// Returns `(updated_playlist, added_count, skipped_count)`.
    pub fn add_tracks_to_user_playlist_dedup(
        &self,
        playlist_id: &str,
        tracks: &[Track],
        artwork_hint: Option<&str>,
    ) -> AppResult<(UserPlaylist, u32, u32)> {
        let mut conn = self.lock_conn()?;
        let tx = conn.transaction()?;

        let exists: Option<i64> = tx
            .query_row(
                "SELECT 1 FROM user_playlists WHERE id = ?1",
                params![playlist_id],
                |row| row.get(0),
            )
            .optional()?;
        if exists.is_none() {
            return Err(AppError::InvalidInput(format!(
                "user playlist not found: {playlist_id}"
            )));
        }

        let mut seen: std::collections::HashSet<(String, String)> = {
            let mut stmt = tx.prepare(
                "SELECT track_plugin_id, track_id
                 FROM user_playlist_tracks
                 WHERE playlist_id = ?1",
            )?;
            let rows = stmt.query_map(params![playlist_id], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })?;
            let mut existing = std::collections::HashSet::new();
            for row in rows {
                existing.insert(row?);
            }
            existing
        };

        let mut next_pos: i64 = tx.query_row(
            "SELECT COALESCE(MAX(position) + 1, 0) FROM user_playlist_tracks WHERE playlist_id = ?1",
            params![playlist_id],
            |row| row.get(0),
        )?;

        let mut added_count: u32 = 0;
        let mut skipped_count: u32 = 0;
        let mut first_added_artwork: Option<String> = None;

        for track in tracks {
            let key = (track.plugin_id.clone(), track.id.clone());
            if !seen.insert(key) {
                skipped_count = skipped_count.saturating_add(1);
                continue;
            }
            if first_added_artwork.is_none() {
                first_added_artwork = track.artwork_url.clone();
            }
            upsert_track_with_conn(&tx, track)?;
            tx.execute(
                "INSERT INTO user_playlist_tracks (playlist_id, position, track_plugin_id, track_id)
                 VALUES (?1, ?2, ?3, ?4)",
                params![playlist_id, next_pos, track.plugin_id, track.id],
            )?;
            next_pos += 1;
            added_count = added_count.saturating_add(1);
        }

        let now = Utc::now().timestamp();
        let fallback_artwork = artwork_hint.map(str::to_string).or(first_added_artwork);
        tx.execute(
            "UPDATE user_playlists
             SET updated_at = ?2,
                 artwork_url = COALESCE(artwork_url, ?3)
             WHERE id = ?1",
            params![playlist_id, now, fallback_artwork],
        )?;

        let updated = tx.query_row(
            "SELECT p.id, p.title, p.description, p.artwork_url,
                    COUNT(t.track_id) AS track_count, p.created_at, p.updated_at
             FROM user_playlists p
             LEFT JOIN user_playlist_tracks t ON p.id = t.playlist_id
             WHERE p.id = ?1
             GROUP BY p.id",
            params![playlist_id],
            |row| {
                let count: i64 = row.get(4)?;
                Ok(UserPlaylist {
                    id: row.get(0)?,
                    title: row.get(1)?,
                    description: row.get(2)?,
                    artwork_url: row.get(3)?,
                    track_count: u32::try_from(count).unwrap_or(0),
                    created_at: row.get(5)?,
                    updated_at: row.get(6)?,
                })
            },
        )?;

        tx.commit()?;
        Ok((updated, added_count, skipped_count))
    }

    /// Removes duplicate `(track_plugin_id, track_id)` rows from a local playlist, keeping first occurrence.
    pub fn deduplicate_user_playlist(&self, playlist_id: &str) -> AppResult<u32> {
        let mut conn = self.lock_conn()?;
        let tx = conn.transaction()?;

        let exists: Option<i64> = tx
            .query_row(
                "SELECT 1 FROM user_playlists WHERE id = ?1",
                params![playlist_id],
                |row| row.get(0),
            )
            .optional()?;
        if exists.is_none() {
            return Err(AppError::InvalidInput(format!(
                "user playlist not found: {playlist_id}"
            )));
        }

        let ordered: Vec<(String, String)> = {
            let mut stmt = tx.prepare(
                "SELECT track_plugin_id, track_id
                 FROM user_playlist_tracks
                 WHERE playlist_id = ?1
                 ORDER BY position ASC",
            )?;
            let rows = stmt.query_map(params![playlist_id], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })?;
            let mut list = Vec::new();
            for row in rows {
                list.push(row?);
            }
            list
        };

        let mut seen = std::collections::HashSet::new();
        let mut unique = Vec::with_capacity(ordered.len());
        let mut removed: u32 = 0;
        for entry in ordered {
            if seen.insert(entry.clone()) {
                unique.push(entry);
            } else {
                removed = removed.saturating_add(1);
            }
        }

        if removed > 0 {
            tx.execute(
                "DELETE FROM user_playlist_tracks WHERE playlist_id = ?1",
                params![playlist_id],
            )?;
            for (new_pos, (track_plugin_id, track_id)) in unique.into_iter().enumerate() {
                tx.execute(
                    "INSERT INTO user_playlist_tracks (playlist_id, position, track_plugin_id, track_id)
                     VALUES (?1, ?2, ?3, ?4)",
                    params![
                        playlist_id,
                        i64::try_from(new_pos).unwrap_or(i64::MAX),
                        track_plugin_id,
                        track_id
                    ],
                )?;
            }
            tx.execute(
                "UPDATE user_playlists SET updated_at = ?2 WHERE id = ?1",
                params![playlist_id, Utc::now().timestamp()],
            )?;
        }

        tx.commit()?;
        Ok(removed)
    }

    /// Exports all liked tracks and local user playlists into a portable [`LibraryBackup`].
    pub fn export_library_backup(&self) -> AppResult<LibraryBackup> {
        let liked_tracks = self.list_liked_tracks()?;
        let playlists_meta = self.list_user_playlists()?;
        let mut playlists = Vec::with_capacity(playlists_meta.len());
        for pl in playlists_meta {
            let tracks = self.get_user_playlist_tracks(&pl.id)?;
            playlists.push(ExportedUserPlaylist {
                title: pl.title,
                description: pl.description,
                artwork_url: pl.artwork_url,
                tracks,
            });
        }

        Ok(LibraryBackup {
            version: 1,
            exported_at: Utc::now().timestamp(),
            liked_tracks,
            playlists,
        })
    }

    /// Imports liked tracks and playlists from a [`LibraryBackup`], deduplicating against existing data.
    pub fn import_library_backup(&self, backup: &LibraryBackup) -> AppResult<ImportBackupResult> {
        let mut conn = self.lock_conn()?;
        let tx = conn.transaction()?;
        let now = Utc::now().timestamp();

        let mut liked_added: u32 = 0;
        for track in &backup.liked_tracks {
            upsert_track_with_conn(&tx, track)?;
            let inserted = tx.execute(
                "INSERT OR IGNORE INTO liked_tracks (plugin_id, track_id, liked_at)
                 VALUES (?1, ?2, ?3)",
                params![track.plugin_id, track.id, now],
            )?;
            if inserted > 0 {
                liked_added = liked_added.saturating_add(1);
            }
        }

        let mut existing_by_title: std::collections::HashMap<String, String> = {
            let mut stmt = tx.prepare("SELECT id, title FROM user_playlists")?;
            let rows = stmt.query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })?;
            let mut map = std::collections::HashMap::new();
            for row in rows {
                let (id, title) = row?;
                map.entry(title.trim().to_ascii_lowercase()).or_insert(id);
            }
            map
        };

        let mut playlists_imported: u32 = 0;
        let mut tracks_imported: u32 = 0;

        for pl in &backup.playlists {
            let trimmed_title = pl.title.trim();
            let title = if trimmed_title.is_empty() {
                "Imported Playlist"
            } else {
                trimmed_title
            };
            let key = title.to_ascii_lowercase();

            let playlist_id = if let Some(existing_id) = existing_by_title.get(&key) {
                existing_id.clone()
            } else {
                let new_id = Uuid::new_v4().to_string();
                let artwork_url = pl
                    .artwork_url
                    .clone()
                    .or_else(|| pl.tracks.iter().find_map(|t| t.artwork_url.clone()));
                tx.execute(
                    "INSERT INTO user_playlists (id, title, description, artwork_url, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
                    params![new_id, title, pl.description, artwork_url, now],
                )?;
                existing_by_title.insert(key, new_id.clone());
                new_id
            };

            let mut seen: std::collections::HashSet<(String, String)> = {
                let mut stmt = tx.prepare(
                    "SELECT track_plugin_id, track_id
                     FROM user_playlist_tracks
                     WHERE playlist_id = ?1",
                )?;
                let rows = stmt.query_map(params![&playlist_id], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
                })?;
                let mut set = std::collections::HashSet::new();
                for row in rows {
                    set.insert(row?);
                }
                set
            };

            let mut next_pos: i64 = tx.query_row(
                "SELECT COALESCE(MAX(position) + 1, 0) FROM user_playlist_tracks WHERE playlist_id = ?1",
                params![&playlist_id],
                |row| row.get(0),
            )?;

            for track in &pl.tracks {
                let track_key = (track.plugin_id.clone(), track.id.clone());
                if !seen.insert(track_key) {
                    continue;
                }
                upsert_track_with_conn(&tx, track)?;
                tx.execute(
                    "INSERT INTO user_playlist_tracks (playlist_id, position, track_plugin_id, track_id)
                     VALUES (?1, ?2, ?3, ?4)",
                    params![playlist_id, next_pos, track.plugin_id, track.id],
                )?;
                next_pos += 1;
                tracks_imported = tracks_imported.saturating_add(1);
            }

            tx.execute(
                "UPDATE user_playlists SET updated_at = ?2 WHERE id = ?1",
                params![playlist_id, now],
            )?;
            playlists_imported = playlists_imported.saturating_add(1);
        }

        tx.commit()?;
        Ok(ImportBackupResult {
            liked_added,
            playlists_imported,
            tracks_imported,
        })
    }

    /// Exports local playlists with stable IDs and update timestamps for cloud sync.
    pub fn export_sync_playlists(&self) -> AppResult<Vec<SyncedPlaylist>> {
        let playlists_meta = self.list_user_playlists()?;
        let mut playlists = Vec::with_capacity(playlists_meta.len());
        for pl in playlists_meta {
            let tracks = self.get_user_playlist_tracks(&pl.id)?;
            playlists.push(SyncedPlaylist {
                id: pl.id,
                title: pl.title,
                description: pl.description,
                artwork_url: pl.artwork_url,
                updated_at: pl.updated_at,
                tracks,
            });
        }
        Ok(playlists)
    }

    /// Upserts a cloud-synced playlist by ID (or case-insensitive title match), returning `true` if modified.
    pub fn upsert_synced_playlist(&self, playlist: &SyncedPlaylist) -> AppResult<bool> {
        let trimmed_title = playlist.title.trim();
        let title = if trimmed_title.is_empty() {
            "Synced Playlist"
        } else {
            trimmed_title
        };
        let norm_title = title.to_ascii_lowercase();

        let mut conn = self.lock_conn()?;
        let existing_by_id: Option<(String, String, Option<String>, Option<String>, i64)> = conn
            .query_row(
                "SELECT id, title, description, artwork_url, updated_at
                 FROM user_playlists WHERE id = ?1",
                params![playlist.id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?)),
            )
            .optional()?;

        let existing = if existing_by_id.is_some() {
            existing_by_id
        } else {
            let mut stmt = conn.prepare(
                "SELECT id, title, description, artwork_url, updated_at FROM user_playlists",
            )?;
            let mut rows = stmt.query([])?;
            let mut found = None;
            while let Some(row) = rows.next()? {
                let row_title: String = row.get(1)?;
                if row_title.trim().to_ascii_lowercase() == norm_title {
                    found = Some((row.get(0)?, row_title, row.get(2)?, row.get(3)?, row.get(4)?));
                    break;
                }
            }
            found
        };

        let target_id = existing
            .as_ref()
            .map(|(id, ..)| id.clone())
            .unwrap_or_else(|| playlist.id.clone());

        if let Some((_, cur_title, cur_desc, cur_art, cur_updated)) = &existing {
            if *cur_updated > playlist.updated_at {
                return Ok(false);
            }
            let existing_keys: Vec<(String, String)> = {
                let mut stmt = conn.prepare(
                    "SELECT track_plugin_id, track_id
                     FROM user_playlist_tracks
                     WHERE playlist_id = ?1
                     ORDER BY position ASC",
                )?;
                let rows = stmt.query_map(params![&target_id], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
                })?;
                let mut keys = Vec::new();
                for r in rows {
                    keys.push(r?);
                }
                keys
            };
            let new_keys: Vec<(String, String)> = playlist
                .tracks
                .iter()
                .map(|t| (t.plugin_id.clone(), t.id.clone()))
                .collect();
            if *cur_updated == playlist.updated_at
                && cur_title == title
                && cur_desc == &playlist.description
                && cur_art == &playlist.artwork_url
                && existing_keys == new_keys
            {
                return Ok(false);
            }
        }

        let artwork = playlist
            .artwork_url
            .clone()
            .or_else(|| playlist.tracks.iter().find_map(|t| t.artwork_url.clone()));

        let tx = conn.transaction()?;
        if existing.is_some() {
            tx.execute(
                "UPDATE user_playlists
                 SET title = ?2, description = ?3, artwork_url = ?4, updated_at = ?5
                 WHERE id = ?1",
                params![target_id, title, playlist.description, artwork, playlist.updated_at],
            )?;
            tx.execute(
                "DELETE FROM user_playlist_tracks WHERE playlist_id = ?1",
                params![target_id],
            )?;
        } else {
            tx.execute(
                "INSERT INTO user_playlists (id, title, description, artwork_url, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
                params![target_id, title, playlist.description, artwork, playlist.updated_at],
            )?;
        }

        let mut seen = std::collections::HashSet::new();
        let mut pos: i64 = 0;
        for track in &playlist.tracks {
            let key = (track.plugin_id.clone(), track.id.clone());
            if !seen.insert(key) {
                continue;
            }
            upsert_track_with_conn(&tx, track)?;
            tx.execute(
                "INSERT INTO user_playlist_tracks (playlist_id, position, track_plugin_id, track_id)
                 VALUES (?1, ?2, ?3, ?4)",
                params![target_id, pos, track.plugin_id, track.id],
            )?;
            pos += 1;
        }
        tx.commit()?;
        Ok(true)
    }

    /// Removes local playlist `id` if it exists and its `updated_at` predates `deleted_at`.
    pub fn remove_synced_playlist_if_older(&self, id: &str, deleted_at: i64) -> AppResult<bool> {
        let mut conn = self.lock_conn()?;
        let updated: Option<i64> = conn
            .query_row(
                "SELECT updated_at FROM user_playlists WHERE id = ?1",
                params![id],
                |row| row.get(0),
            )
            .optional()?;
        let Some(local_updated) = updated else {
            return Ok(false);
        };
        if local_updated >= deleted_at {
            return Ok(false);
        }
        let tx = conn.transaction()?;
        tx.execute(
            "DELETE FROM user_playlist_tracks WHERE playlist_id = ?1",
            params![id],
        )?;
        tx.execute("DELETE FROM user_playlists WHERE id = ?1", params![id])?;
        tx.commit()?;
        Ok(true)
    }

    /// Inserts synced liked tracks (deduplicated), returning how many were newly liked.
    pub fn add_liked_tracks_bulk(&self, tracks: &[Track]) -> AppResult<u32> {
        let now = Utc::now().timestamp();
        let entries: Vec<SyncedLikedTrack> = tracks
            .iter()
            .cloned()
            .map(|track| SyncedLikedTrack {
                track,
                liked_at: now,
            })
            .collect();
        self.add_liked_tracks_with_timestamps(&entries)
    }

    /// Lists all liked tracks along with their `liked_at` unix timestamps for Cloud Sync LWW merging.
    pub fn list_liked_tracks_with_timestamps(&self) -> AppResult<Vec<SyncedLikedTrack>> {
        let conn = self.lock_conn()?;
        let sql = format!(
            "SELECT {TRACK_SELECT_COLS}, l.liked_at
             FROM liked_tracks l
             JOIN track_cache t ON t.plugin_id = l.plugin_id AND t.track_id = l.track_id
             ORDER BY l.liked_at DESC"
        );
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map([], |row| {
            let track = parse_track_from_row(row, 0)?;
            let liked_at: i64 = row.get(10)?;
            Ok(SyncedLikedTrack { track, liked_at })
        })?;
        let mut entries = Vec::new();
        for row in rows {
            entries.push(row?);
        }
        Ok(entries)
    }

    /// Inserts or updates synced liked tracks with explicit timestamps, clearing any stale unlike
    /// tombstones and returning how many newly liked rows were added.
    pub fn add_liked_tracks_with_timestamps(&self, entries: &[SyncedLikedTrack]) -> AppResult<u32> {
        if entries.is_empty() {
            return Ok(0);
        }
        let now = Utc::now().timestamp();
        let mut added = 0u32;
        {
            let mut conn = self.lock_conn()?;
            let tx = conn.transaction()?;
            for entry in entries {
                upsert_track_with_conn(&tx, &entry.track)?;
                let existing: Option<i64> = tx
                    .query_row(
                        "SELECT liked_at FROM liked_tracks WHERE plugin_id = ?1 AND track_id = ?2",
                        params![entry.track.plugin_id, entry.track.id],
                        |row| row.get(0),
                    )
                    .optional()?;
                let effective_ts = if entry.liked_at > 0 {
                    entry.liked_at
                } else {
                    now
                };
                if existing.is_none() {
                    tx.execute(
                        "INSERT INTO liked_tracks (plugin_id, track_id, liked_at)
                         VALUES (?1, ?2, ?3)",
                        params![entry.track.plugin_id, entry.track.id, effective_ts],
                    )?;
                    added = added.saturating_add(1);
                } else if existing.is_some_and(|prev| effective_ts > prev) {
                    tx.execute(
                        "UPDATE liked_tracks SET liked_at = ?3 WHERE plugin_id = ?1 AND track_id = ?2",
                        params![entry.track.plugin_id, entry.track.id, effective_ts],
                    )?;
                }
            }
            tx.commit()?;
        }
        for entry in entries {
            let _ = self.clear_unliked_track_tombstone(&entry.track.plugin_id, &entry.track.id);
        }
        Ok(added)
    }

    /// Removes locally liked tracks matched by newer or equal remote unlike tombstones, returning
    /// the count of removed rows.
    pub fn remove_liked_tracks_bulk(&self, entries: &[DeletedLikeEntry]) -> AppResult<u32> {
        if entries.is_empty() {
            return Ok(0);
        }
        let mut conn = self.lock_conn()?;
        let tx = conn.transaction()?;
        let mut removed = 0u32;
        for entry in entries {
            let changed = tx.execute(
                "DELETE FROM liked_tracks WHERE plugin_id = ?1 AND track_id = ?2 AND liked_at <= ?3",
                params![entry.plugin_id, entry.track_id, entry.deleted_at],
            )?;
            if changed > 0 {
                removed = removed.saturating_add(1);
            }
        }
        tx.commit()?;
        Ok(removed)
    }

    /// Returns stored unlike tombstones used to prevent unliked tracks from resurrecting across sync.
    pub fn list_unliked_track_tombstones(&self) -> AppResult<Vec<DeletedLikeEntry>> {
        let raw = self.get_setting(SETTING_SYNC_UNLIKED_TRACKS)?;
        Ok(raw
            .and_then(|s| serde_json::from_str::<Vec<DeletedLikeEntry>>(&s).ok())
            .unwrap_or_default())
    }

    /// Persists the merged unlike tombstone list in local settings.
    pub fn save_unliked_track_tombstones(&self, entries: &[DeletedLikeEntry]) -> AppResult<()> {
        let json = serde_json::to_string(entries).map_err(|err| {
            AppError::Database(format!("failed to serialize unliked track tombstones: {err}"))
        })?;
        self.set_setting(SETTING_SYNC_UNLIKED_TRACKS, &json)
    }

    /// Records or refreshes an unlike tombstone for `(plugin_id, track_id)`.
    pub fn record_unliked_track_tombstone(&self, plugin_id: &str, track_id: &str) -> AppResult<()> {
        let now = Utc::now().timestamp();
        let mut list = self.list_unliked_track_tombstones()?;
        if let Some(existing) = list
            .iter_mut()
            .find(|e| e.plugin_id == plugin_id && e.track_id == track_id)
        {
            existing.deleted_at = now;
        } else {
            list.push(DeletedLikeEntry {
                plugin_id: plugin_id.to_string(),
                track_id: track_id.to_string(),
                deleted_at: now,
            });
        }
        self.save_unliked_track_tombstones(&list)
    }

    /// Removes any stored unlike tombstone for `(plugin_id, track_id)` after a newer like.
    pub fn clear_unliked_track_tombstone(&self, plugin_id: &str, track_id: &str) -> AppResult<()> {
        let mut list = self.list_unliked_track_tombstones()?;
        let before = list.len();
        list.retain(|e| !(e.plugin_id == plugin_id && e.track_id == track_id));
        if list.len() != before {
            self.save_unliked_track_tombstones(&list)?;
        }
        Ok(())
    }

    /// Returns non-local tracks currently downloaded, downloading, or queued for download.
    pub fn list_syncable_downloads(&self) -> AppResult<Vec<SyncedDownload>> {
        let items = self.list_downloads()?;
        Ok(items
            .into_iter()
            .filter(|d| {
                d.track.plugin_id != "local"
                    && matches!(d.status.as_str(), "completed" | "downloading" | "queued")
            })
            .map(|d| SyncedDownload {
                track: d.track,
                updated_at: d.downloaded_at,
            })
            .collect())
    }

    pub fn list_deleted_playlist_tombstones(&self) -> AppResult<Vec<DeletedEntry>> {
        let raw = self.get_setting(SETTING_SYNC_DELETED_PLAYLISTS)?;
        Ok(raw
            .and_then(|s| serde_json::from_str::<Vec<DeletedEntry>>(&s).ok())
            .unwrap_or_default())
    }

    pub fn save_deleted_playlist_tombstones(&self, entries: &[DeletedEntry]) -> AppResult<()> {
        let json = serde_json::to_string(entries)
            .map_err(|err| AppError::Database(format!("failed to serialize deleted playlists: {err}")))?;
        self.set_setting(SETTING_SYNC_DELETED_PLAYLISTS, &json)
    }

    pub fn record_deleted_playlist_tombstone(&self, id: &str) -> AppResult<()> {
        let now = Utc::now().timestamp();
        let mut list = self.list_deleted_playlist_tombstones()?;
        if let Some(existing) = list.iter_mut().find(|e| e.id == id) {
            existing.deleted_at = now;
        } else {
            list.push(DeletedEntry {
                id: id.to_string(),
                deleted_at: now,
            });
        }
        self.save_deleted_playlist_tombstones(&list)
    }

    pub fn list_deleted_download_tombstones(&self) -> AppResult<Vec<DeletedDownloadEntry>> {
        let raw = self.get_setting(SETTING_SYNC_DELETED_DOWNLOADS)?;
        Ok(raw
            .and_then(|s| serde_json::from_str::<Vec<DeletedDownloadEntry>>(&s).ok())
            .unwrap_or_default())
    }

    pub fn save_deleted_download_tombstones(&self, entries: &[DeletedDownloadEntry]) -> AppResult<()> {
        let json = serde_json::to_string(entries)
            .map_err(|err| AppError::Database(format!("failed to serialize deleted downloads: {err}")))?;
        self.set_setting(SETTING_SYNC_DELETED_DOWNLOADS, &json)
    }

    pub fn record_deleted_download_tombstone(&self, plugin_id: &str, track_id: &str) -> AppResult<()> {
        if plugin_id == "local" {
            return Ok(());
        }
        let now = Utc::now().timestamp();
        let mut list = self.list_deleted_download_tombstones()?;
        if let Some(existing) = list
            .iter_mut()
            .find(|e| e.plugin_id == plugin_id && e.track_id == track_id)
        {
            existing.deleted_at = now;
        } else {
            list.push(DeletedDownloadEntry {
                plugin_id: plugin_id.to_string(),
                track_id: track_id.to_string(),
                deleted_at: now,
            });
        }
        self.save_deleted_download_tombstones(&list)
    }

    pub fn clear_deleted_download_tombstone(&self, plugin_id: &str, track_id: &str) -> AppResult<()> {
        let mut list = self.list_deleted_download_tombstones()?;
        let before = list.len();
        list.retain(|e| !(e.plugin_id == plugin_id && e.track_id == track_id));
        if list.len() != before {
            self.save_deleted_download_tombstones(&list)?;
        }
        Ok(())
    }

    /// Persists imported local audio files into `track_cache`, `downloaded_tracks`, and a
    /// matching `user_playlists` entry (creating or merging by case-insensitive title).
    /// Returns `(playlist, added_count, skipped_count)`.
    pub fn import_local_audio_playlist(
        &self,
        title: &str,
        entries: &[LocalAudioImportEntry],
    ) -> AppResult<(UserPlaylist, u32, u32)> {
        let trimmed = title.trim();
        let playlist_title = if trimmed.is_empty() {
            "Imported Folder".to_string()
        } else {
            trimmed.to_string()
        };

        let mut conn = self.lock_conn()?;
        let tx = conn.transaction()?;
        let now = Utc::now().timestamp();

        let existing_id: Option<String> = tx
            .query_row(
                "SELECT id FROM user_playlists WHERE LOWER(title) = LOWER(?1) LIMIT 1",
                params![playlist_title],
                |row| row.get(0),
            )
            .optional()?;

        let playlist_id = match existing_id {
            Some(id) => id,
            None => {
                let id = Uuid::new_v4().to_string();
                let artwork_url = entries.iter().find_map(|e| e.track.artwork_url.clone());
                tx.execute(
                    "INSERT INTO user_playlists (id, title, description, artwork_url, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
                    params![
                        id,
                        playlist_title,
                        Some("Imported from local folder"),
                        artwork_url,
                        now
                    ],
                )?;
                id
            }
        };

        let mut seen: std::collections::HashSet<(String, String)> = {
            let mut stmt = tx.prepare(
                "SELECT track_plugin_id, track_id
                 FROM user_playlist_tracks
                 WHERE playlist_id = ?1",
            )?;
            let rows = stmt.query_map(params![&playlist_id], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })?;
            let mut set = std::collections::HashSet::new();
            for row in rows {
                set.insert(row?);
            }
            set
        };

        let mut next_pos: i64 = tx.query_row(
            "SELECT COALESCE(MAX(position) + 1, 0) FROM user_playlist_tracks WHERE playlist_id = ?1",
            params![&playlist_id],
            |row| row.get(0),
        )?;

        let mut added_count: u32 = 0;
        let mut skipped_count: u32 = 0;
        let mut artwork_hint: Option<String> = None;

        for entry in entries {
            upsert_track_with_conn(&tx, &entry.track)?;

            let size_i64 = i64::try_from(entry.file_size).unwrap_or(i64::MAX);
            tx.execute(
                "INSERT INTO downloaded_tracks (
                    plugin_id, track_id, file_path, mime_type, bitrate,
                    bytes_total, bytes_downloaded, status, error, downloaded_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6, 'completed', NULL, ?7)
                 ON CONFLICT(plugin_id, track_id) DO UPDATE SET
                    file_path = excluded.file_path,
                    mime_type = excluded.mime_type,
                    bitrate = excluded.bitrate,
                    bytes_total = excluded.bytes_total,
                    bytes_downloaded = excluded.bytes_downloaded,
                    status = 'completed',
                    error = NULL,
                    downloaded_at = excluded.downloaded_at",
                params![
                    entry.track.plugin_id,
                    entry.track.id,
                    entry.file_path,
                    entry.mime_type,
                    i64::from(entry.bitrate),
                    size_i64,
                    now,
                ],
            )?;

            let key = (entry.track.plugin_id.clone(), entry.track.id.clone());
            if !seen.insert(key) {
                skipped_count = skipped_count.saturating_add(1);
                continue;
            }
            if artwork_hint.is_none() {
                artwork_hint = entry.track.artwork_url.clone();
            }

            tx.execute(
                "INSERT INTO user_playlist_tracks (playlist_id, position, track_plugin_id, track_id)
                 VALUES (?1, ?2, ?3, ?4)",
                params![playlist_id, next_pos, entry.track.plugin_id, entry.track.id],
            )?;
            next_pos += 1;
            added_count = added_count.saturating_add(1);
        }

        tx.execute(
            "UPDATE user_playlists
             SET updated_at = ?2,
                 artwork_url = COALESCE(artwork_url, ?3)
             WHERE id = ?1",
            params![playlist_id, now, artwork_hint],
        )?;

        let updated = tx.query_row(
            "SELECT p.id, p.title, p.description, p.artwork_url,
                    COUNT(t.track_id) AS track_count, p.created_at, p.updated_at
             FROM user_playlists p
             LEFT JOIN user_playlist_tracks t ON p.id = t.playlist_id
             WHERE p.id = ?1
             GROUP BY p.id",
            params![&playlist_id],
            |row| {
                let count: i64 = row.get(4)?;
                Ok(UserPlaylist {
                    id: row.get(0)?,
                    title: row.get(1)?,
                    description: row.get(2)?,
                    artwork_url: row.get(3)?,
                    track_count: u32::try_from(count).unwrap_or(0),
                    created_at: row.get(5)?,
                    updated_at: row.get(6)?,
                })
            },
        )?;

        tx.commit()?;
        Ok((updated, added_count, skipped_count))
    }

    // -------------------------------------------------------------------------
    // Playback Session Persistence
    // -------------------------------------------------------------------------

    /// Saves the active playback queue, index, position, and modes into `playback_session`.
    pub fn save_playback_session(&self, session: &PlaybackSession) -> AppResult<()> {
        let queue_json = serde_json::to_string(&session.queue)
            .map_err(|err| AppError::Database(format!("failed to serialize queue: {err}")))?;
        let queue_index = session
            .queue_index
            .map(|idx| i64::try_from(idx).unwrap_or(i64::MAX));
        let position_ms = i64::try_from(session.position_ms).unwrap_or(i64::MAX);
        let repeat_mode = repeat_mode_to_str(session.repeat_mode);

        let conn = self.lock_conn()?;
        conn.execute(
            "INSERT INTO playback_session (
                id, queue_json, queue_index, position_ms, shuffle, repeat_mode, updated_at
             ) VALUES (1, ?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(id) DO UPDATE SET
                queue_json = excluded.queue_json,
                queue_index = excluded.queue_index,
                position_ms = excluded.position_ms,
                shuffle = excluded.shuffle,
                repeat_mode = excluded.repeat_mode,
                updated_at = excluded.updated_at",
            params![
                queue_json,
                queue_index,
                position_ms,
                i64::from(session.shuffle),
                repeat_mode,
                session.updated_at,
            ],
        )?;
        Ok(())
    }

    /// Loads the persisted playback session, if one has been saved.
    pub fn load_playback_session(&self) -> AppResult<Option<PlaybackSession>> {
        let conn = self.lock_conn()?;
        let row = conn
            .query_row(
                "SELECT queue_json, queue_index, position_ms, shuffle, repeat_mode, updated_at
                 FROM playback_session
                 WHERE id = 1",
                [],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, Option<i64>>(1)?,
                        row.get::<_, i64>(2)?,
                        row.get::<_, i64>(3)?,
                        row.get::<_, String>(4)?,
                        row.get::<_, i64>(5)?,
                    ))
                },
            )
            .optional()?;

        match row {
            None => Ok(None),
            Some((queue_json, queue_index, position_ms, shuffle, repeat_mode, updated_at)) => {
                let queue: Vec<Track> = serde_json::from_str(&queue_json).map_err(|err| {
                    AppError::Database(format!("failed to deserialize session queue: {err}"))
                })?;
                Ok(Some(PlaybackSession {
                    queue,
                    queue_index: queue_index.and_then(|v| usize::try_from(v).ok()),
                    position_ms: u64::try_from(position_ms).unwrap_or(0),
                    shuffle: shuffle != 0,
                    repeat_mode: repeat_mode_from_str(&repeat_mode),
                    updated_at,
                }))
            }
        }
    }

    /// Moves the track at `from_index` to `to_index` inside a local user playlist.
    pub fn reorder_user_playlist_tracks(
        &self,
        playlist_id: &str,
        from_index: usize,
        to_index: usize,
    ) -> AppResult<()> {
        let mut conn = self.lock_conn()?;
        let tx = conn.transaction()?;

        let mut items: Vec<(String, String)> = {
            let mut stmt = tx.prepare(
                "SELECT track_plugin_id, track_id
                 FROM user_playlist_tracks
                 WHERE playlist_id = ?1
                 ORDER BY position ASC",
            )?;
            let rows = stmt.query_map(params![playlist_id], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })?;
            let mut list = Vec::new();
            for row in rows {
                list.push(row?);
            }
            list
        };

        if items.is_empty() {
            let exists: Option<i64> = tx
                .query_row(
                    "SELECT 1 FROM user_playlists WHERE id = ?1",
                    params![playlist_id],
                    |row| row.get(0),
                )
                .optional()?;
            if exists.is_none() {
                return Err(AppError::InvalidInput(format!(
                    "user playlist not found: {playlist_id}"
                )));
            }
            return Ok(());
        }

        if from_index >= items.len() || to_index >= items.len() {
            return Err(AppError::InvalidInput(format!(
                "reorder indices ({from_index}, {to_index}) out of bounds for playlist of len {}",
                items.len()
            )));
        }
        if from_index == to_index {
            return Ok(());
        }

        let moved = items.remove(from_index);
        items.insert(to_index, moved);

        tx.execute(
            "DELETE FROM user_playlist_tracks WHERE playlist_id = ?1",
            params![playlist_id],
        )?;
        for (pos, (plugin_id, track_id)) in items.into_iter().enumerate() {
            tx.execute(
                "INSERT INTO user_playlist_tracks (playlist_id, position, track_plugin_id, track_id)
                 VALUES (?1, ?2, ?3, ?4)",
                params![
                    playlist_id,
                    i64::try_from(pos).unwrap_or(i64::MAX),
                    plugin_id,
                    track_id
                ],
            )?;
        }

        tx.execute(
            "UPDATE user_playlists SET updated_at = ?2 WHERE id = ?1",
            params![playlist_id, Utc::now().timestamp()],
        )?;
        tx.commit()?;
        Ok(())
    }

    /// Aggregates listening statistics and 24-hour play distribution over `period` (`7d`, `30d`, `1y`/`year`, `all`).
    pub fn get_listening_stats(&self, period: &str) -> AppResult<ListeningStats> {
        let now = Utc::now().timestamp();
        let (canonical_period, cutoff_ts) = match period.trim().to_ascii_lowercase().as_str() {
            "7d" => ("7d".to_string(), now.saturating_sub(7 * 86_400)),
            "30d" => ("30d".to_string(), now.saturating_sub(30 * 86_400)),
            "1y" | "year" => ("1y".to_string(), now.saturating_sub(365 * 86_400)),
            _ => ("all".to_string(), i64::MIN),
        };

        let conn = self.lock_conn()?;
        let sql = format!(
            "SELECT h.played_at, {TRACK_SELECT_COLS}
             FROM listening_history h
             JOIN track_cache t ON t.plugin_id = h.plugin_id AND t.track_id = h.track_id
             WHERE h.played_at >= ?1
             ORDER BY h.played_at DESC"
        );
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(params![cutoff_ts], |row| {
            Ok((row.get::<_, i64>(0)?, parse_track_from_row(row, 1)?))
        })?;

        let mut total_plays: u64 = 0;
        let mut total_listening_ms: u64 = 0;
        let mut unique_track_keys: HashSet<(String, String)> = HashSet::new();
        let mut active_days: BTreeSet<i64> = BTreeSet::new();
        let mut hourly_plays = vec![0u64; 24];

        let mut track_agg: HashMap<(String, String), (Track, u64, u64)> = HashMap::new();
        let mut artist_agg: HashMap<String, (String, Option<String>, u64, u64)> = HashMap::new();
        let mut album_agg: HashMap<(String, String), (String, Vec<String>, Option<String>, Option<String>, Option<String>, u64, u64)> = HashMap::new();

        for row in rows {
            let (played_at, track) = row?;
            total_plays = total_plays.saturating_add(1);
            total_listening_ms = total_listening_ms.saturating_add(track.duration_ms);
            unique_track_keys.insert((track.plugin_id.clone(), track.id.clone()));

            let day_idx = played_at.div_euclid(86_400);
            active_days.insert(day_idx);
            if let Some(dt) = DateTime::from_timestamp(played_at, 0) {
                let hour = (dt.hour() as usize).min(23);
                hourly_plays[hour] = hourly_plays[hour].saturating_add(1);
            }

            let t_key = (track.plugin_id.clone(), track.id.clone());
            track_agg
                .entry(t_key)
                .and_modify(|e| {
                    e.1 = e.1.saturating_add(1);
                    e.2 = e.2.saturating_add(track.duration_ms);
                })
                .or_insert_with(|| (track.clone(), 1, track.duration_ms));

            for artist in &track.artists {
                let trimmed = artist.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let a_key = trimmed.to_ascii_lowercase();
                artist_agg
                    .entry(a_key)
                    .and_modify(|e| {
                        if e.1.is_none() {
                            e.1 = track.artwork_url.clone();
                        }
                        e.2 = e.2.saturating_add(1);
                        e.3 = e.3.saturating_add(track.duration_ms);
                    })
                    .or_insert_with(|| {
                        (
                            trimmed.to_string(),
                            track.artwork_url.clone(),
                            1,
                            track.duration_ms,
                        )
                    });
            }

            if let Some(album_title) = track.album.as_deref().map(str::trim).filter(|a| !a.is_empty()) {
                let alb_key = (
                    track.plugin_id.clone(),
                    track
                        .album_id
                        .as_deref()
                        .filter(|s| !s.trim().is_empty())
                        .map(|s| s.trim().to_string())
                        .unwrap_or_else(|| album_title.to_ascii_lowercase()),
                );
                album_agg
                    .entry(alb_key)
                    .and_modify(|e| {
                        if e.4.is_none() {
                            e.4 = track.artwork_url.clone();
                        }
                        e.5 = e.5.saturating_add(1);
                        e.6 = e.6.saturating_add(track.duration_ms);
                    })
                    .or_insert_with(|| {
                        (
                            album_title.to_string(),
                            track.artists.clone(),
                            track.album_id.clone(),
                            Some(track.plugin_id.clone()),
                            track.artwork_url.clone(),
                            1,
                            track.duration_ms,
                        )
                    });
            }
        }

        let mut active_streak_days: u32 = 0;
        let mut current_streak: u32 = 0;
        let mut prev_day: Option<i64> = None;
        for day in active_days {
            if prev_day.is_some_and(|p| day == p + 1) {
                current_streak = current_streak.saturating_add(1);
            } else {
                current_streak = 1;
            }
            if current_streak > active_streak_days {
                active_streak_days = current_streak;
            }
            prev_day = Some(day);
        }

        let mut top_tracks: Vec<TopTrackStat> = track_agg
            .into_values()
            .map(|(track, play_count, total_ms)| TopTrackStat {
                track,
                play_count,
                total_ms,
            })
            .collect();
        top_tracks.sort_by(|a, b| {
            b.play_count
                .cmp(&a.play_count)
                .then_with(|| b.total_ms.cmp(&a.total_ms))
        });
        top_tracks.truncate(10);

        let mut top_artists: Vec<TopArtistStat> = artist_agg
            .into_values()
            .map(|(name, artwork_url, play_count, total_ms)| TopArtistStat {
                name,
                artwork_url,
                play_count,
                total_ms,
            })
            .collect();
        top_artists.sort_by(|a, b| {
            b.play_count
                .cmp(&a.play_count)
                .then_with(|| b.total_ms.cmp(&a.total_ms))
        });
        top_artists.truncate(10);

        let mut top_albums: Vec<TopAlbumStat> = album_agg
            .into_values()
            .map(
                |(title, artists, album_id, plugin_id, artwork_url, play_count, total_ms)| {
                    TopAlbumStat {
                        title,
                        artists,
                        album_id,
                        plugin_id,
                        artwork_url,
                        play_count,
                        total_ms,
                    }
                },
            )
            .collect();
        top_albums.sort_by(|a, b| {
            b.play_count
                .cmp(&a.play_count)
                .then_with(|| b.total_ms.cmp(&a.total_ms))
        });
        top_albums.truncate(10);

        Ok(ListeningStats {
            period: canonical_period,
            total_plays,
            total_listening_ms,
            unique_tracks: u64::try_from(unique_track_keys.len()).unwrap_or(u64::MAX),
            active_streak_days,
            hourly_plays,
            top_tracks,
            top_artists,
            top_albums,
        })
    }
}

fn upsert_track_with_conn(conn: &Connection, track: &Track) -> AppResult<()> {
    let artists_json = serde_json::to_string(&track.artists)
        .map_err(|err| AppError::Database(format!("failed to serialize artists: {err}")))?;
    let explicit = track.explicit.map(i64::from);
    let duration_ms = i64::try_from(track.duration_ms)
        .map_err(|_| AppError::InvalidInput("track duration overflows i64".to_string()))?;

    conn.execute(
        "INSERT INTO track_cache (
            plugin_id, track_id, title, artists_json, album, album_id,
            duration_ms, isrc, artwork_url, explicit, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
         ON CONFLICT(plugin_id, track_id) DO UPDATE SET
            title = excluded.title,
            artists_json = excluded.artists_json,
            album = excluded.album,
            album_id = excluded.album_id,
            duration_ms = excluded.duration_ms,
            isrc = excluded.isrc,
            artwork_url = excluded.artwork_url,
            explicit = excluded.explicit,
            updated_at = excluded.updated_at",
        params![
            track.plugin_id,
            track.id,
            track.title,
            artists_json,
            track.album,
            track.album_id,
            duration_ms,
            track.isrc,
            track.artwork_url,
            explicit,
            Utc::now().timestamp(),
        ],
    )?;
    Ok(())
}

fn parse_track_from_row(row: &Row<'_>, offset: usize) -> rusqlite::Result<Track> {
    let plugin_id: String = row.get(offset)?;
    let id: String = row.get(offset + 1)?;
    let title: String = row.get(offset + 2)?;
    let artists_json: String = row.get(offset + 3)?;
    let album: Option<String> = row.get(offset + 4)?;
    let album_id: Option<String> = row.get(offset + 5)?;
    let duration_ms: i64 = row.get(offset + 6)?;
    let isrc: Option<String> = row.get(offset + 7)?;
    let artwork_url: Option<String> = row.get(offset + 8)?;
    let explicit: Option<i64> = row.get(offset + 9)?;

    let artists: Vec<String> = serde_json::from_str(&artists_json).map_err(|err| {
        rusqlite::Error::FromSqlConversionFailure(offset + 3, Type::Text, Box::new(err))
    })?;

    Ok(Track {
        id,
        plugin_id,
        title,
        artists,
        album,
        album_id,
        duration_ms: u64::try_from(duration_ms).unwrap_or(0),
        isrc,
        artwork_url,
        explicit: explicit.map(|v| v != 0),
    })
}

fn parse_download_item_row(row: &Row<'_>) -> rusqlite::Result<DownloadItem> {
    let track = parse_track_from_row(row, 0)?;
    let file_path: String = row.get(10)?;
    let mime_type: String = row.get(11)?;
    let bitrate: i64 = row.get(12)?;
    let bytes_total: i64 = row.get(13)?;
    let bytes_downloaded: i64 = row.get(14)?;
    let status: String = row.get(15)?;
    let error: Option<String> = row.get(16)?;
    let downloaded_at: i64 = row.get(17)?;

    Ok(DownloadItem {
        track,
        file_path,
        mime_type,
        bitrate: u32::try_from(bitrate).unwrap_or(0),
        bytes_total: u64::try_from(bytes_total).unwrap_or(0),
        bytes_downloaded: u64::try_from(bytes_downloaded).unwrap_or(0),
        status,
        error,
        downloaded_at,
    })
}

fn repeat_mode_to_str(mode: RepeatMode) -> &'static str {
    match mode {
        RepeatMode::Off => "off",
        RepeatMode::All => "all",
        RepeatMode::One => "one",
    }
}

fn repeat_mode_from_str(s: &str) -> RepeatMode {
    match s {
        "all" => RepeatMode::All,
        "one" => RepeatMode::One,
        _ => RepeatMode::Off,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_track(id: &str) -> Track {
        Track {
            id: id.into(),
            plugin_id: "ytmusic".into(),
            title: format!("Midnight Signal {id}"),
            artists: vec!["Signal Runner".into(), "Nova".into()],
            album: Some("Neon Horizon".into()),
            album_id: Some("alb-1".into()),
            duration_ms: 215_000,
            isrc: Some("USRC17607839".into()),
            artwork_url: Some("https://example.invalid/art.jpg".into()),
            explicit: Some(true),
        }
    }

    fn sample_album() -> Album {
        Album {
            id: "alb-1".into(),
            plugin_id: "ytmusic".into(),
            title: "Neon Horizon".into(),
            artists: vec!["Signal Runner".into()],
            artwork_url: Some("https://example.invalid/alb.jpg".into()),
            release_year: Some(2025),
            track_count: Some(10),
        }
    }

    fn sample_artist() -> Artist {
        Artist {
            id: "art-1".into(),
            plugin_id: "ytmusic".into(),
            name: "Signal Runner".into(),
            artwork_url: Some("https://example.invalid/artist.jpg".into()),
            followers: Some(42_000),
        }
    }

    #[test]
    fn remote_device_crud_roundtrip() {
        let db = Database::open_in_memory().unwrap();
        let dev = RemoteDevice {
            id: "d1".into(),
            name: "Pixel".into(),
            created_at: 10,
            last_seen: None,
        };
        db.insert_remote_device(&dev, "hash1").unwrap();
        assert_eq!(db.list_remote_devices().unwrap(), vec![dev.clone()]);
        assert_eq!(
            db.list_remote_token_hashes().unwrap(),
            vec![("d1".to_string(), "hash1".to_string())]
        );
        db.touch_remote_device("d1", 99).unwrap();
        assert_eq!(db.get_remote_device("d1").unwrap().unwrap().last_seen, Some(99));
        assert!(db.delete_remote_device("d1").unwrap());
        assert!(!db.delete_remote_device("d1").unwrap());
        assert!(db.list_remote_devices().unwrap().is_empty());
    }

    #[test]
    fn migrations_are_idempotent_and_apply_v2() {
        let db = Database::open_in_memory().expect("open in-memory db");
        db.run_migrations().expect("re-run migrations");

        let conn = db.lock_conn().unwrap();
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM schema_migrations", [], |r| r.get(0))
            .unwrap();
        assert_eq!(count, 3);

        for table in [
            "remote_devices",
            "downloaded_tracks",
            "playlist_tracks",
            "liked_tracks",
            "listening_history",
            "saved_albums",
            "saved_artists",
            "search_history",
            "user_playlists",
            "user_playlist_tracks",
            "playback_session",
        ] {
            let exists: Option<String> = conn
                .query_row(
                    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?1",
                    params![table],
                    |r| r.get(0),
                )
                .optional()
                .unwrap();
            assert_eq!(exists.as_deref(), Some(table));
        }
    }

    #[test]
    fn settings_crud_roundtrip() {
        let db = Database::open_in_memory().unwrap();
        assert_eq!(db.get_setting("theme").unwrap(), None);

        db.set_setting("theme", "dark").unwrap();
        assert_eq!(db.get_setting("theme").unwrap().as_deref(), Some("dark"));

        db.set_setting("theme", "light").unwrap();
        assert_eq!(db.get_setting("theme").unwrap().as_deref(), Some("light"));

        assert!(db.set_setting("   ", "val").is_err());

        db.set_setting("autoplay", "false").unwrap();
        db.set_setting("cloud_sync_gist_id", "gist-123").unwrap();
        let syncable = db.list_syncable_settings().unwrap();
        assert_eq!(syncable.len(), 1);
        assert_eq!(syncable["autoplay"].value, "false");
        assert!(!syncable.contains_key("cloud_sync_gist_id"));

        // Older timestamp does not overwrite, newer timestamp updates, non-syncable key ignored
        let cur_ts = syncable["autoplay"].updated_at;
        assert!(!db.upsert_sync_setting("autoplay", "true", cur_ts - 10).unwrap());
        assert!(db.upsert_sync_setting("autoplay", "true", cur_ts + 10).unwrap());
        assert_eq!(db.get_setting("autoplay").unwrap().as_deref(), Some("true"));
        assert!(!db.upsert_sync_setting("cloud_sync_gist_id", "hacked", cur_ts + 100).unwrap());
        assert_eq!(
            db.get_setting("cloud_sync_gist_id").unwrap().as_deref(),
            Some("gist-123")
        );
    }

    #[test]
    fn plugin_enabled_crud_roundtrip() {
        let db = Database::open_in_memory().unwrap();
        assert_eq!(db.get_plugin_enabled("mock").unwrap(), None);

        db.set_plugin_enabled("mock", true).unwrap();
        assert_eq!(db.get_plugin_enabled("mock").unwrap(), Some(true));

        db.set_plugin_enabled("mock", false).unwrap();
        assert_eq!(db.get_plugin_enabled("mock").unwrap(), Some(false));
    }

    #[test]
    fn track_cache_upsert_and_get() {
        let db = Database::open_in_memory().unwrap();
        let mut track = sample_track("track-1");
        assert_eq!(db.get_track(&track.plugin_id, &track.id).unwrap(), None);

        db.upsert_track(&track).unwrap();
        let loaded = db.get_track(&track.plugin_id, &track.id).unwrap().unwrap();
        assert_eq!(loaded, track);
        assert_eq!(db.count_cached_tracks().unwrap(), 1);

        track.title = "Midnight Signal (Extended)".into();
        track.explicit = Some(false);
        db.upsert_track(&track).unwrap();

        let updated = db.get_track(&track.plugin_id, &track.id).unwrap().unwrap();
        assert_eq!(updated.title, "Midnight Signal (Extended)");
        assert_eq!(updated.explicit, Some(false));
    }

    #[test]
    fn stream_match_save_and_get() {
        let db = Database::open_in_memory().unwrap();
        assert_eq!(
            db.get_stream_match("spotify", "sp1", "ytmusic").unwrap(),
            None
        );

        db.save_stream_match("spotify", "sp1", "ytmusic", "yt-99", 0.96)
            .unwrap();
        let cached = db
            .get_stream_match("spotify", "sp1", "ytmusic")
            .unwrap()
            .unwrap();
        assert_eq!(cached.resolved_track_id, "yt-99");
        assert!((cached.confidence - 0.96).abs() < 1e-5);

        db.save_stream_match("spotify", "sp1", "ytmusic", "yt-100", 1.0)
            .unwrap();
        let updated = db
            .get_stream_match("spotify", "sp1", "ytmusic")
            .unwrap()
            .unwrap();
        assert_eq!(updated.resolved_track_id, "yt-100");
        assert!((updated.confidence - 1.0).abs() < 1e-5);
    }

    #[test]
    fn downloads_and_offline_playlists_crud() {
        let db = Database::open_in_memory().unwrap();
        let t1 = sample_track("t1");
        let t2 = sample_track("t2");

        let queued = db
            .upsert_download(&t1, "", "", 0, 1_000, 0, "queued", None)
            .unwrap();
        assert_eq!(queued.status, "queued");
        assert_eq!(db.get_completed_download("ytmusic", "t1").unwrap(), None);

        db.update_download_progress("ytmusic", "t1", 512, 1_024)
            .unwrap();
        let in_prog = db.get_download("ytmusic", "t1").unwrap().unwrap();
        assert_eq!(in_prog.bytes_downloaded, 512);
        assert_eq!(in_prog.bytes_total, 1_024);

        db.mark_download_completed(
            "ytmusic",
            "t1",
            "/tmp/ytmusic_t1.webm",
            "audio/webm",
            160,
            2_048,
        )
        .unwrap();
        let completed = db
            .get_completed_download("ytmusic", "t1")
            .unwrap()
            .expect("completed item");
        assert_eq!(completed.file_path, "/tmp/ytmusic_t1.webm");
        assert_eq!(completed.bytes_downloaded, 2_048);
        assert_eq!(completed.bytes_total, 2_048);

        db.upsert_download(&t2, "", "", 0, 0, 0, "downloading", None)
            .unwrap();
        db.mark_download_failed("ytmusic", "t2", "failed", Some("network timeout"))
            .unwrap();
        let listed = db.list_downloads().unwrap();
        assert_eq!(listed.len(), 2);

        let playlist = Playlist {
            id: "pl-1".into(),
            plugin_id: "ytmusic".into(),
            title: "Offline Mix".into(),
            description: Some("Chill".into()),
            owner: Some("User".into()),
            artwork_url: None,
            track_count: 2,
        };
        db.save_offline_playlist(&playlist, &[t1.clone(), t2.clone()])
            .unwrap();
        let offline_pls = db.list_offline_playlists().unwrap();
        assert_eq!(offline_pls.len(), 1);
        assert_eq!(offline_pls[0].tracks, vec![t1, t2]);

        db.delete_download("ytmusic", "t2").unwrap();
        assert_eq!(db.list_downloads().unwrap().len(), 1);

        db.clear_downloads().unwrap();
        assert!(db.list_downloads().unwrap().is_empty());
        assert!(db.list_offline_playlists().unwrap().is_empty());
    }

    #[test]
    fn library_likes_history_albums_artists_and_search_history_crud() {
        let db = Database::open_in_memory().unwrap();
        let t1 = sample_track("t1");
        let t2 = sample_track("t2");

        assert!(!db.is_track_liked("ytmusic", "t1").unwrap());
        assert!(db.toggle_like_track(&t1).unwrap());
        assert!(db.is_track_liked("ytmusic", "t1").unwrap());
        assert_eq!(db.list_liked_tracks().unwrap(), vec![t1.clone()]);
        assert!(!db.toggle_like_track(&t1).unwrap());
        assert!(db.list_liked_tracks().unwrap().is_empty());

        db.add_history_entry(&t1).unwrap();
        db.add_history_entry(&t2).unwrap();
        let history = db.list_history(10).unwrap();
        assert_eq!(history.len(), 2);
        assert_eq!(history[0].id, "t2");
        assert_eq!(history[1].id, "t1");
        assert_eq!(db.list_history(1).unwrap().len(), 1);

        let album = sample_album();
        assert!(!db.is_album_saved(&album.plugin_id, &album.id).unwrap());
        assert!(db.toggle_save_album(&album).unwrap());
        assert!(db.is_album_saved(&album.plugin_id, &album.id).unwrap());
        assert_eq!(db.list_saved_albums().unwrap(), vec![album.clone()]);
        assert!(!db.toggle_save_album(&album).unwrap());
        assert!(db.list_saved_albums().unwrap().is_empty());

        let artist = sample_artist();
        assert!(!db.is_artist_saved(&artist.plugin_id, &artist.id).unwrap());
        assert!(db.toggle_save_artist(&artist).unwrap());
        assert!(db.is_artist_saved(&artist.plugin_id, &artist.id).unwrap());
        assert_eq!(db.list_saved_artists().unwrap(), vec![artist.clone()]);
        assert!(!db.toggle_save_artist(&artist).unwrap());
        assert!(db.list_saved_artists().unwrap().is_empty());

        db.add_search_history("  synthwave  ").unwrap();
        db.add_search_history("").unwrap();
        db.add_search_history("lofi beats").unwrap();
        let queries = db.list_search_history(10).unwrap();
        assert_eq!(queries.len(), 2);
        assert!(queries.contains(&"synthwave".to_string()));
        assert!(queries.contains(&"lofi beats".to_string()));
        db.clear_search_history().unwrap();
        assert!(db.list_search_history(10).unwrap().is_empty());
    }

    #[test]
    fn user_playlists_and_playback_session_crud() {
        let db = Database::open_in_memory().unwrap();
        let t1 = sample_track("t1");
        let t2 = sample_track("t2");
        let t3 = sample_track("t3");

        let pl = db
            .create_user_playlist("Road Trip", Some("Night drive"))
            .unwrap();
        assert_eq!(pl.title, "Road Trip");
        assert_eq!(pl.track_count, 0);

        db.add_track_to_user_playlist(&pl.id, &t1).unwrap();
        db.add_track_to_user_playlist(&pl.id, &t2).unwrap();
        db.add_track_to_user_playlist(&pl.id, &t3).unwrap();

        let listed = db.list_user_playlists().unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].track_count, 3);
        assert_eq!(listed[0].artwork_url, t1.artwork_url);

        db.remove_track_from_user_playlist(&pl.id, 1).unwrap();
        let tracks = db.get_user_playlist_tracks(&pl.id).unwrap();
        assert_eq!(tracks, vec![t1.clone(), t3.clone()]);

        db.rename_user_playlist(&pl.id, "Late Night Drive").unwrap();
        assert_eq!(
            db.list_user_playlists().unwrap()[0].title,
            "Late Night Drive"
        );

        db.delete_user_playlist(&pl.id).unwrap();
        assert!(db.list_user_playlists().unwrap().is_empty());
        assert!(db.get_user_playlist_tracks(&pl.id).unwrap().is_empty());

        assert_eq!(db.load_playback_session().unwrap(), None);
        let session = PlaybackSession {
            queue: vec![t1, t3],
            queue_index: Some(1),
            position_ms: 42_500,
            shuffle: true,
            repeat_mode: RepeatMode::All,
            updated_at: 1_750_000_000,
        };
        db.save_playback_session(&session).unwrap();
        let loaded = db.load_playback_session().unwrap().unwrap();
        assert_eq!(loaded, session);
    }

    #[test]
    fn save_and_merge_remote_playlists_deduplicates_tracks() {
        let db = Database::open_in_memory().unwrap();
        let t1 = sample_track("yt-1");
        let t2 = sample_track("yt-2");
        let t3 = sample_track("yt-3");

        let remote_a = Playlist {
            id: "PL_A".into(),
            plugin_id: "ytmusic".into(),
            title: "Gym Mix".into(),
            description: None,
            owner: Some("Pablo".into()),
            artwork_url: Some("https://img.example/gym.jpg".into()),
            track_count: 3,
        };

        let saved = db
            .save_remote_playlist_as_local(&remote_a, &[t1.clone(), t2.clone(), t1.clone()])
            .unwrap();
        assert_eq!(saved.title, "Gym Mix");
        assert_eq!(saved.description.as_deref(), Some("Saved from Pablo"));
        assert_eq!(saved.track_count, 2);

        let remote_b = Playlist {
            id: "PL_B".into(),
            plugin_id: "ytmusic".into(),
            title: "Car Mix".into(),
            description: None,
            owner: None,
            artwork_url: None,
            track_count: 2,
        };

        let (merged, added, skipped) = db
            .add_tracks_to_user_playlist_dedup(&saved.id, &[t2.clone(), t3.clone()], None)
            .unwrap();
        assert_eq!(added, 1);
        assert_eq!(skipped, 1);
        assert_eq!(merged.track_count, 3);

        let final_tracks = db.get_user_playlist_tracks(&saved.id).unwrap();
        assert_eq!(final_tracks, vec![t1, t2, t3]);
        assert!(db
            .list_user_playlists()
            .unwrap()
            .iter()
            .any(|p| p.id == saved.id && p.track_count == 3));
        let _ = remote_b;
    }

    #[test]
    fn deduplicate_and_backup_roundtrip_work_idempotently() {
        let db = Database::open_in_memory().unwrap();
        let t1 = sample_track("dup-1");
        let t2 = sample_track("dup-2");

        db.toggle_like_track(&t1).unwrap();
        let pl = db.create_user_playlist("Favorites", Some("Mix")).unwrap();
        db.add_track_to_user_playlist(&pl.id, &t1).unwrap();
        db.add_track_to_user_playlist(&pl.id, &t2).unwrap();
        db.add_track_to_user_playlist(&pl.id, &t1).unwrap();
        db.add_track_to_user_playlist(&pl.id, &t2).unwrap();

        let removed = db.deduplicate_user_playlist(&pl.id).unwrap();
        assert_eq!(removed, 2);
        assert_eq!(
            db.get_user_playlist_tracks(&pl.id).unwrap(),
            vec![t1.clone(), t2.clone()]
        );

        let backup = db.export_library_backup().unwrap();
        assert_eq!(backup.liked_tracks.len(), 1);
        assert_eq!(backup.playlists.len(), 1);
        assert_eq!(backup.playlists[0].tracks.len(), 2);

        let db2 = Database::open_in_memory().unwrap();
        let first_import = db2.import_library_backup(&backup).unwrap();
        assert_eq!(
            first_import,
            ImportBackupResult {
                liked_added: 1,
                playlists_imported: 1,
                tracks_imported: 2,
            }
        );

        let second_import = db2.import_library_backup(&backup).unwrap();
        assert_eq!(
            second_import,
            ImportBackupResult {
                liked_added: 0,
                playlists_imported: 1,
                tracks_imported: 0,
            }
        );
        assert_eq!(db2.list_user_playlists().unwrap().len(), 1);
    }

    #[test]
    fn import_local_audio_playlist_persists_downloads_and_deduplicates() {
        let db = Database::open_in_memory().unwrap();
        let mut t1 = sample_track("local_a1");
        t1.plugin_id = "local".into();
        let mut t2 = sample_track("local_a2");
        t2.plugin_id = "local".into();

        let entries = vec![
            LocalAudioImportEntry {
                track: t1.clone(),
                file_path: "/tmp/local_a1.m4a".into(),
                mime_type: "audio/mp4".into(),
                bitrate: 192,
                file_size: 3_000_000,
            },
            LocalAudioImportEntry {
                track: t2.clone(),
                file_path: "/tmp/local_a2.mp3".into(),
                mime_type: "audio/mpeg".into(),
                bitrate: 320,
                file_size: 4_500_000,
            },
            LocalAudioImportEntry {
                track: t1.clone(),
                file_path: "/tmp/local_a1.m4a".into(),
                mime_type: "audio/mp4".into(),
                bitrate: 192,
                file_size: 3_000_000,
            },
        ];

        let (pl, added, skipped) = db.import_local_audio_playlist("Car Folder", &entries).unwrap();
        assert_eq!(pl.title, "Car Folder");
        assert_eq!(pl.track_count, 2);
        assert_eq!(added, 2);
        assert_eq!(skipped, 1);

        let dl = db.get_completed_download("local", "local_a1").unwrap().unwrap();
        assert_eq!(dl.file_path, "/tmp/local_a1.m4a");
        assert_eq!(dl.bytes_total, 3_000_000);

        // Re-importing same folder title (case-insensitive) merges without duplicates.
        let (pl2, added2, skipped2) = db.import_local_audio_playlist("car folder", &entries[..2]).unwrap();
        assert_eq!(pl2.id, pl.id);
        assert_eq!(added2, 0);
        assert_eq!(skipped2, 2);
        assert_eq!(pl2.track_count, 2);
    }
}
