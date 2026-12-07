use std::collections::{HashMap, HashSet};
use std::sync::{Arc, RwLock};
use std::time::Duration;

use agmusic_plugin_api::{PluginError, Track};
use chrono::Utc;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use tracing::warn;
use uuid::Uuid;

use crate::core::db::{
    DeletedDownloadEntry, DeletedEntry, DeletedLikeEntry, SyncedDownload, SyncedLikedTrack,
    SyncedPlaylist, SyncedSetting, SYNCABLE_SETTING_KEYS,
};
use crate::core::{Database, DownloadManager, SecretStore};
use crate::error::{AppError, AppResult};

pub const SECRET_GITHUB_SYNC_TOKEN: &str = "cloud_sync.github_token";
pub const SYNC_GIST_FILENAME: &str = "agmusic-sync.json";
pub const SYNC_GIST_DESCRIPTION: &str = "AGMusic Cloud Sync (playlists, likes, and downloads)";

const SETTING_DEVICE_ID: &str = "cloud_sync_device_id";
const SETTING_GIST_ID: &str = "cloud_sync_gist_id";
const SETTING_GITHUB_USER: &str = "cloud_sync_github_user";
const SETTING_LAST_SYNCED_AT: &str = "cloud_sync_last_synced_at";
const SETTING_SYNC_DOWNLOADS: &str = "cloud_sync_downloads_enabled";
const SETTING_WIFI_ONLY_DOWNLOADS: &str = "cloud_sync_wifi_only";

const TOMBSTONE_TTL_SECS: i64 = 90 * 24 * 60 * 60;

/// Full JSON document persisted inside the user's private `agmusic-sync.json` GitHub Gist.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CloudSyncPayload {
    pub version: u32,
    pub updated_at: i64,
    pub device_id: String,
    #[serde(default)]
    pub liked_tracks: Vec<Track>,
    #[serde(default)]
    pub liked_track_entries: Vec<SyncedLikedTrack>,
    #[serde(default)]
    pub unliked_tracks: Vec<DeletedLikeEntry>,
    #[serde(default)]
    pub playlists: Vec<SyncedPlaylist>,
    #[serde(default)]
    pub deleted_playlist_ids: Vec<DeletedEntry>,
    #[serde(default)]
    pub desired_downloads: Vec<SyncedDownload>,
    #[serde(default)]
    pub deleted_downloads: Vec<DeletedDownloadEntry>,
    #[serde(default)]
    pub settings: HashMap<String, SyncedSetting>,
}

/// Current Cloud Sync configuration and last sync summary exposed to Settings UI.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CloudSyncStatus {
    pub configured: bool,
    pub github_user: Option<String>,
    pub gist_id: Option<String>,
    pub last_synced_at: Option<i64>,
    pub last_error: Option<String>,
    pub sync_downloads: bool,
    pub wifi_only_downloads: bool,
    pub synced_playlists_count: usize,
    pub synced_downloads_count: usize,
}

/// Summary returned after completing a Cloud Sync pass.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CloudSyncResult {
    pub status: CloudSyncStatus,
    pub playlists_updated: u32,
    pub likes_added: u32,
    #[serde(default)]
    pub likes_removed: u32,
    pub downloads_queued: u32,
}

/// Deterministic output from merging local and remote [`CloudSyncPayload`] snapshots.
#[derive(Debug, Clone, PartialEq)]
pub struct MergeOutcome {
    pub merged: CloudSyncPayload,
    pub playlists_to_upsert_locally: Vec<SyncedPlaylist>,
    pub playlists_to_delete_locally: Vec<(String, i64)>,
    pub likes_to_add_locally: Vec<SyncedLikedTrack>,
    pub likes_to_remove_locally: Vec<DeletedLikeEntry>,
    pub missing_local_downloads: Vec<Track>,
    pub settings_to_apply_locally: HashMap<String, SyncedSetting>,
}

/// Synchronizes playlists, liked tracks, and cross-device downloads via the user's private GitHub Gist.
pub struct CloudSyncManager {
    db: Arc<Database>,
    secrets: Arc<dyn SecretStore>,
    downloads: Arc<DownloadManager>,
    http: Client,
    sync_lock: tokio::sync::Mutex<()>,
    last_error: RwLock<Option<String>>,
}

#[derive(Deserialize)]
struct GithubUserResponse {
    login: String,
}

#[derive(Deserialize)]
struct GithubGistResponse {
    id: String,
    #[serde(default)]
    files: HashMap<String, GithubGistFile>,
}

#[derive(Deserialize)]
struct GithubGistFile {
    #[serde(default)]
    content: Option<String>,
    #[serde(default)]
    truncated: Option<bool>,
    #[serde(default)]
    raw_url: Option<String>,
}

impl CloudSyncManager {
    pub fn new(
        db: Arc<Database>,
        secrets: Arc<dyn SecretStore>,
        downloads: Arc<DownloadManager>,
    ) -> AppResult<Self> {
        let http = Client::builder()
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(20))
            .build()
            .map_err(|err| {
                AppError::Plugin(PluginError::Network(format!(
                    "failed to create GitHub sync HTTP client: {err}"
                )))
            })?;
        Ok(Self {
            db,
            secrets,
            downloads,
            http,
            sync_lock: tokio::sync::Mutex::new(()),
            last_error: RwLock::new(None),
        })
    }

    /// Returns the current Cloud Sync status from local settings and secret storage.
    pub fn status(&self) -> CloudSyncStatus {
        let configured = self
            .secrets
            .has_secret(SECRET_GITHUB_SYNC_TOKEN)
            .unwrap_or(false);
        let github_user = self.db.get_setting(SETTING_GITHUB_USER).ok().flatten();
        let gist_id = self.db.get_setting(SETTING_GIST_ID).ok().flatten();
        let last_synced_at = self
            .db
            .get_setting(SETTING_LAST_SYNCED_AT)
            .ok()
            .flatten()
            .and_then(|s| s.parse::<i64>().ok());
        let sync_downloads = self
            .db
            .get_setting(SETTING_SYNC_DOWNLOADS)
            .ok()
            .flatten()
            .map(|s| s != "false")
            .unwrap_or(true);
        let wifi_only_downloads = self
            .db
            .get_setting(SETTING_WIFI_ONLY_DOWNLOADS)
            .ok()
            .flatten()
            .map(|s| s != "false")
            .unwrap_or(true);
        let synced_playlists_count = self
            .db
            .list_user_playlists()
            .map(|v| v.len())
            .unwrap_or(0);
        let synced_downloads_count = self
            .db
            .list_syncable_downloads()
            .map(|v| v.len())
            .unwrap_or(0);
        let last_error = self.last_error.read().ok().and_then(|g| g.clone());

        CloudSyncStatus {
            configured,
            github_user,
            gist_id,
            last_synced_at,
            last_error,
            sync_downloads,
            wifi_only_downloads,
            synced_playlists_count,
            synced_downloads_count,
        }
    }

    /// Validates a GitHub Personal Access Token (`gist` scope), stores it, locates or creates the
    /// private `agmusic-sync.json` Gist, and runs an initial bidirectional sync.
    pub async fn configure(&self, token: String, allow_downloads: bool) -> AppResult<CloudSyncResult> {
        let clean = token.trim().to_string();
        if clean.is_empty() {
            return Err(AppError::InvalidInput(
                "GitHub Personal Access Token cannot be empty".to_string(),
            ));
        }

        let login = self.verify_github_token(&clean).await?;
        self.secrets.set_secret(SECRET_GITHUB_SYNC_TOKEN, &clean)?;
        self.db.set_setting(SETTING_GITHUB_USER, &login)?;

        // Clear any stale gist ID if reconnecting with a different token/account, then discover.
        let _ = self.db.delete_setting(SETTING_GIST_ID);
        if let Some((gist_id, _)) = self.find_existing_sync_gist(&clean).await? {
            self.db.set_setting(SETTING_GIST_ID, &gist_id)?;
        }

        self.sync_now(allow_downloads).await
    }

    /// Removes stored GitHub credentials and disconnects Cloud Sync without touching local music data.
    pub fn disconnect(&self) -> AppResult<CloudSyncStatus> {
        self.secrets.delete_secret(SECRET_GITHUB_SYNC_TOKEN)?;
        let _ = self.db.delete_setting(SETTING_GIST_ID);
        let _ = self.db.delete_setting(SETTING_GITHUB_USER);
        let _ = self.db.delete_setting(SETTING_LAST_SYNCED_AT);
        self.set_last_error(None);
        Ok(self.status())
    }

    /// Updates cross-device download sync options (`sync_downloads`, `wifi_only_downloads`).
    pub fn set_options(
        &self,
        sync_downloads: bool,
        wifi_only_downloads: bool,
    ) -> AppResult<CloudSyncStatus> {
        self.db.set_setting(
            SETTING_SYNC_DOWNLOADS,
            if sync_downloads { "true" } else { "false" },
        )?;
        self.db.set_setting(
            SETTING_WIFI_ONLY_DOWNLOADS,
            if wifi_only_downloads { "true" } else { "false" },
        )?;
        Ok(self.status())
    }

    /// Runs a synchronized bidirectional pull/merge/push pass against the user's private GitHub Gist.
    pub async fn sync_now(&self, allow_downloads: bool) -> AppResult<CloudSyncResult> {
        let _guard = self.sync_lock.lock().await;
        match self.sync_now_inner(allow_downloads).await {
            Ok(result) => {
                self.set_last_error(None);
                Ok(CloudSyncResult {
                    status: self.status(),
                    ..result
                })
            }
            Err(err) => {
                self.set_last_error(Some(err.to_string()));
                Err(err)
            }
        }
    }

    async fn sync_now_inner(&self, allow_downloads: bool) -> AppResult<CloudSyncResult> {
        let token = self
            .secrets
            .get_secret(SECRET_GITHUB_SYNC_TOKEN)?
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                AppError::Plugin(PluginError::AuthRequired(
                    "Cloud Sync is not configured — add a GitHub token first".to_string(),
                ))
            })?;

        let local = self.build_local_payload()?;

        // Discover or fetch existing Gist.
        let mut gist_id = self.db.get_setting(SETTING_GIST_ID).ok().flatten();
        if gist_id.is_none() {
            if let Some((found_id, _)) = self.find_existing_sync_gist(&token).await? {
                self.db.set_setting(SETTING_GIST_ID, &found_id)?;
                gist_id = Some(found_id);
            }
        }

        let remote_opt = if let Some(ref gid) = gist_id {
            match self.fetch_gist_payload(&token, gid).await {
                Ok(payload) => payload,
                Err(AppError::Plugin(PluginError::NotFound(_))) => {
                    // Gist was deleted remotely; create a fresh one below.
                    let _ = self.db.delete_setting(SETTING_GIST_ID);
                    gist_id = None;
                    None
                }
                Err(err) => return Err(err),
            }
        } else {
            None
        };

        let outcome = match remote_opt {
            Some(ref remote) => merge_sync_payloads(&local, remote, Utc::now().timestamp()),
            None => MergeOutcome {
                merged: local.clone(),
                playlists_to_upsert_locally: Vec::new(),
                playlists_to_delete_locally: Vec::new(),
                likes_to_add_locally: Vec::new(),
                likes_to_remove_locally: Vec::new(),
                missing_local_downloads: Vec::new(),
                settings_to_apply_locally: HashMap::new(),
            },
        };

        // Apply remote changes into local SQLite.
        let mut playlists_updated = 0u32;
        for (deleted_id, deleted_at) in &outcome.playlists_to_delete_locally {
            if self.db.remove_synced_playlist_if_older(deleted_id, *deleted_at)? {
                playlists_updated = playlists_updated.saturating_add(1);
            }
        }
        for pl in &outcome.playlists_to_upsert_locally {
            if self.db.upsert_synced_playlist(pl)? {
                playlists_updated = playlists_updated.saturating_add(1);
            }
        }
        let likes_removed = self
            .db
            .remove_liked_tracks_bulk(&outcome.likes_to_remove_locally)?;
        let likes_added = self
            .db
            .add_liked_tracks_with_timestamps(&outcome.likes_to_add_locally)?;
        for (key, setting) in &outcome.settings_to_apply_locally {
            self.db
                .upsert_sync_setting(key, &setting.value, setting.updated_at)?;
        }
        self.db
            .save_deleted_playlist_tombstones(&outcome.merged.deleted_playlist_ids)?;
        self.db
            .save_deleted_download_tombstones(&outcome.merged.deleted_downloads)?;
        self.db
            .save_unliked_track_tombstones(&outcome.merged.unliked_tracks)?;

        // Push merged state back up to the Gist (or create it if first sync).
        match gist_id {
            Some(ref gid) => {
                let changed = remote_opt
                    .as_ref()
                    .map(|r| !payload_content_equals(r, &outcome.merged))
                    .unwrap_or(true);
                if changed {
                    self.update_sync_gist(&token, gid, &outcome.merged).await?;
                }
            }
            None => {
                let new_id = self.create_sync_gist(&token, &outcome.merged).await?;
                self.db.set_setting(SETTING_GIST_ID, &new_id)?;
            }
        }

        // Trigger cross-device downloads when enabled and allowed on current connection.
        let status_now = self.status();
        let mut downloads_queued = 0u32;
        if status_now.sync_downloads && allow_downloads {
            for track in outcome.missing_local_downloads {
                match self.downloads.download_track(track.clone(), None).await {
                    Ok(_) => {
                        downloads_queued = downloads_queued.saturating_add(1);
                    }
                    Err(err) => {
                        warn!(track_id = %track.id, error = %err, "failed to queue synced download");
                    }
                }
            }
        }

        self.db
            .set_setting(SETTING_LAST_SYNCED_AT, &Utc::now().timestamp().to_string())?;

        Ok(CloudSyncResult {
            status: self.status(),
            playlists_updated,
            likes_added,
            likes_removed,
            downloads_queued,
        })
    }

    fn set_last_error(&self, err: Option<String>) {
        if let Ok(mut guard) = self.last_error.write() {
            *guard = err;
        }
    }

    fn get_or_create_device_id(&self) -> AppResult<String> {
        if let Some(id) = self.db.get_setting(SETTING_DEVICE_ID)? {
            if !id.trim().is_empty() {
                return Ok(id);
            }
        }
        let new_id = Uuid::new_v4().to_string();
        self.db.set_setting(SETTING_DEVICE_ID, &new_id)?;
        Ok(new_id)
    }

    fn build_local_payload(&self) -> AppResult<CloudSyncPayload> {
        let liked_track_entries = self.db.list_liked_tracks_with_timestamps()?;
        let liked_tracks = liked_track_entries
            .iter()
            .map(|entry| entry.track.clone())
            .collect();
        Ok(CloudSyncPayload {
            version: 1,
            updated_at: Utc::now().timestamp(),
            device_id: self.get_or_create_device_id()?,
            liked_tracks,
            liked_track_entries,
            unliked_tracks: self.db.list_unliked_track_tombstones()?,
            playlists: self.db.export_sync_playlists()?,
            deleted_playlist_ids: self.db.list_deleted_playlist_tombstones()?,
            desired_downloads: self.db.list_syncable_downloads()?,
            deleted_downloads: self.db.list_deleted_download_tombstones()?,
            settings: self.db.list_syncable_settings()?,
        })
    }

    async fn verify_github_token(&self, token: &str) -> AppResult<String> {
        let resp = self
            .github_request(reqwest::Method::GET, "https://api.github.com/user", token)
            .send()
            .await
            .map_err(|err| {
                AppError::Plugin(PluginError::Network(format!(
                    "failed to reach GitHub: {err}"
                )))
            })?;

        if resp.status() == reqwest::StatusCode::UNAUTHORIZED {
            return Err(AppError::Plugin(PluginError::AuthRequired(
                "Invalid GitHub Personal Access Token (401 Unauthorized)".to_string(),
            )));
        }
        if !resp.status().is_success() {
            return Err(AppError::Plugin(PluginError::Network(format!(
                "GitHub auth check returned HTTP {}",
                resp.status()
            ))));
        }

        let user: GithubUserResponse = resp.json().await.map_err(|err| {
            AppError::Plugin(PluginError::Internal(format!(
                "failed to parse GitHub user response: {err}"
            )))
        })?;
        Ok(user.login)
    }

    async fn find_existing_sync_gist(&self, token: &str) -> AppResult<Option<(String, Option<String>)>> {
        let resp = self
            .github_request(
                reqwest::Method::GET,
                "https://api.github.com/gists?per_page=100",
                token,
            )
            .send()
            .await
            .map_err(|err| {
                AppError::Plugin(PluginError::Network(format!(
                    "failed to list GitHub Gists: {err}"
                )))
            })?;

        if !resp.status().is_success() {
            return Err(AppError::Plugin(PluginError::Network(format!(
                "GitHub Gist list returned HTTP {}",
                resp.status()
            ))));
        }

        let gists: Vec<GithubGistResponse> = resp.json().await.map_err(|err| {
            AppError::Plugin(PluginError::Internal(format!(
                "failed to parse GitHub Gist list: {err}"
            )))
        })?;

        for gist in gists {
            if let Some(file) = gist.files.get(SYNC_GIST_FILENAME) {
                return Ok(Some((gist.id, file.content.clone())));
            }
        }
        Ok(None)
    }

    async fn fetch_gist_payload(
        &self,
        token: &str,
        gist_id: &str,
    ) -> AppResult<Option<CloudSyncPayload>> {
        let url = format!("https://api.github.com/gists/{gist_id}");
        let resp = self
            .github_request(reqwest::Method::GET, &url, token)
            .send()
            .await
            .map_err(|err| {
                AppError::Plugin(PluginError::Network(format!(
                    "failed to fetch sync Gist: {err}"
                )))
            })?;

        if resp.status() == reqwest::StatusCode::NOT_FOUND {
            return Err(AppError::Plugin(PluginError::NotFound(gist_id.to_string())));
        }
        if resp.status() == reqwest::StatusCode::UNAUTHORIZED {
            return Err(AppError::Plugin(PluginError::AuthRequired(
                "GitHub token was rejected (401 Unauthorized)".to_string(),
            )));
        }
        if !resp.status().is_success() {
            return Err(AppError::Plugin(PluginError::Network(format!(
                "GitHub Gist fetch returned HTTP {}",
                resp.status()
            ))));
        }

        let gist: GithubGistResponse = resp.json().await.map_err(|err| {
            AppError::Plugin(PluginError::Internal(format!(
                "failed to parse GitHub Gist response: {err}"
            )))
        })?;

        let Some(file) = gist.files.get(SYNC_GIST_FILENAME) else {
            return Ok(None);
        };

        let raw_content = if file.truncated == Some(true) {
            if let Some(ref raw_url) = file.raw_url {
                let raw_resp = self
                    .github_request(reqwest::Method::GET, raw_url, token)
                    .send()
                    .await
                    .map_err(|err| {
                        AppError::Plugin(PluginError::Network(format!(
                            "failed to download full sync Gist: {err}"
                        )))
                    })?;
                raw_resp.text().await.map_err(|err| {
                    AppError::Plugin(PluginError::Network(format!(
                        "failed to read sync Gist body: {err}"
                    )))
                })?
            } else {
                file.content.clone().unwrap_or_default()
            }
        } else {
            file.content.clone().unwrap_or_default()
        };

        if raw_content.trim().is_empty() {
            return Ok(None);
        }

        let payload = serde_json::from_str::<CloudSyncPayload>(&raw_content).map_err(|err| {
            AppError::Plugin(PluginError::Internal(format!(
                "invalid sync payload in GitHub Gist: {err}"
            )))
        })?;
        Ok(Some(payload))
    }

    async fn create_sync_gist(&self, token: &str, payload: &CloudSyncPayload) -> AppResult<String> {
        let content = serde_json::to_string_pretty(payload).map_err(|err| {
            AppError::Plugin(PluginError::Internal(format!(
                "failed to serialize sync payload: {err}"
            )))
        })?;
        let body = serde_json::json!({
            "description": SYNC_GIST_DESCRIPTION,
            "public": false,
            "files": {
                (SYNC_GIST_FILENAME): {
                    "content": content,
                }
            }
        });
        let resp = self
            .github_request(reqwest::Method::POST, "https://api.github.com/gists", token)
            .json(&body)
            .send()
            .await
            .map_err(|err| {
                AppError::Plugin(PluginError::Network(format!(
                    "failed to create GitHub Gist: {err}"
                )))
            })?;

        if !resp.status().is_success() {
            let status = resp.status();
            let detail = resp.text().await.unwrap_or_default();
            return Err(AppError::Plugin(PluginError::Network(format!(
                "creating GitHub Gist failed ({status}): {detail}"
            ))));
        }

        let created: GithubGistResponse = resp.json().await.map_err(|err| {
            AppError::Plugin(PluginError::Internal(format!(
                "failed to parse created GitHub Gist: {err}"
            )))
        })?;
        Ok(created.id)
    }

    async fn update_sync_gist(
        &self,
        token: &str,
        gist_id: &str,
        payload: &CloudSyncPayload,
    ) -> AppResult<()> {
        let content = serde_json::to_string_pretty(payload).map_err(|err| {
            AppError::Plugin(PluginError::Internal(format!(
                "failed to serialize sync payload: {err}"
            )))
        })?;
        let url = format!("https://api.github.com/gists/{gist_id}");
        let body = serde_json::json!({
            "description": SYNC_GIST_DESCRIPTION,
            "files": {
                (SYNC_GIST_FILENAME): {
                    "content": content,
                }
            }
        });
        let resp = self
            .github_request(reqwest::Method::PATCH, &url, token)
            .json(&body)
            .send()
            .await
            .map_err(|err| {
                AppError::Plugin(PluginError::Network(format!(
                    "failed to update GitHub Gist: {err}"
                )))
            })?;

        if !resp.status().is_success() {
            let status = resp.status();
            let detail = resp.text().await.unwrap_or_default();
            return Err(AppError::Plugin(PluginError::Network(format!(
                "updating GitHub Gist failed ({status}): {detail}"
            ))));
        }
        Ok(())
    }

    fn github_request(
        &self,
        method: reqwest::Method,
        url: &str,
        token: &str,
    ) -> reqwest::RequestBuilder {
        self.http
            .request(method, url)
            .header("Authorization", format!("Bearer {token}"))
            .header("Accept", "application/vnd.github+json")
            .header("X-GitHub-Api-Version", "2022-11-28")
            .header("User-Agent", "AGMusic-CloudSync/1.0")
    }
}

/// Compares two sync payloads ignoring per-device clock (`updated_at`) and `device_id`.
fn payload_content_equals(a: &CloudSyncPayload, b: &CloudSyncPayload) -> bool {
    a.version == b.version
        && a.liked_tracks == b.liked_tracks
        && a.liked_track_entries == b.liked_track_entries
        && a.unliked_tracks == b.unliked_tracks
        && a.playlists == b.playlists
        && a.deleted_playlist_ids == b.deleted_playlist_ids
        && a.desired_downloads == b.desired_downloads
        && a.deleted_downloads == b.deleted_downloads
        && a.settings == b.settings
}

/// Normalizes liked tracks from both timestamped `liked_track_entries` and legacy `liked_tracks`.
fn payload_like_entries(payload: &CloudSyncPayload) -> Vec<SyncedLikedTrack> {
    let mut seen: HashSet<(String, String)> = HashSet::new();
    let mut entries = Vec::new();
    for entry in &payload.liked_track_entries {
        if seen.insert((entry.track.plugin_id.clone(), entry.track.id.clone())) {
            entries.push(entry.clone());
        }
    }
    for track in &payload.liked_tracks {
        if seen.insert((track.plugin_id.clone(), track.id.clone())) {
            entries.push(SyncedLikedTrack {
                track: track.clone(),
                liked_at: 0,
            });
        }
    }
    entries
}

/// Pure, deterministic merge between local and remote [`CloudSyncPayload`] snapshots.
pub fn merge_sync_payloads(
    local: &CloudSyncPayload,
    remote: &CloudSyncPayload,
    now_ts: i64,
) -> MergeOutcome {
    let min_tombstone_ts = now_ts - TOMBSTONE_TTL_SECS;

    // 1. Merge deleted playlist tombstones.
    let mut playlist_tombstones: HashMap<String, i64> = HashMap::new();
    for entry in local
        .deleted_playlist_ids
        .iter()
        .chain(remote.deleted_playlist_ids.iter())
    {
        if entry.deleted_at < min_tombstone_ts {
            continue;
        }
        playlist_tombstones
            .entry(entry.id.clone())
            .and_modify(|cur| *cur = (*cur).max(entry.deleted_at))
            .or_insert(entry.deleted_at);
    }

    // 2. Merge playlists by ID (falling back to case-insensitive title match).
    let mut merged_playlists: Vec<SyncedPlaylist> = local.playlists.clone();
    for r_pl in &remote.playlists {
        let r_norm = r_pl.title.trim().to_ascii_lowercase();
        let existing_idx = merged_playlists
            .iter()
            .position(|l| l.id == r_pl.id)
            .or_else(|| {
                merged_playlists
                    .iter()
                    .position(|l| l.title.trim().to_ascii_lowercase() == r_norm)
            });

        match existing_idx {
            Some(idx) => {
                let l_pl = &mut merged_playlists[idx];
                if r_pl.updated_at > l_pl.updated_at {
                    *l_pl = r_pl.clone();
                } else if r_pl.updated_at == l_pl.updated_at {
                    let mut seen: HashSet<(String, String)> = l_pl
                        .tracks
                        .iter()
                        .map(|t| (t.plugin_id.clone(), t.id.clone()))
                        .collect();
                    for t in &r_pl.tracks {
                        if seen.insert((t.plugin_id.clone(), t.id.clone())) {
                            l_pl.tracks.push(t.clone());
                        }
                    }
                }
            }
            None => merged_playlists.push(r_pl.clone()),
        }
    }

    let mut playlists_to_delete_locally = Vec::new();
    for (&ref del_id, &del_at) in &playlist_tombstones {
        playlists_to_delete_locally.push((del_id.clone(), del_at));
    }

    merged_playlists.retain(|pl| {
        !playlist_tombstones
            .get(&pl.id)
            .is_some_and(|&del_at| del_at > pl.updated_at)
    });
    merged_playlists.sort_by(|a, b| b.updated_at.cmp(&a.updated_at).then_with(|| a.id.cmp(&b.id)));

    let local_playlist_map: HashMap<&str, &SyncedPlaylist> = local
        .playlists
        .iter()
        .map(|p| (p.id.as_str(), p))
        .collect();
    let playlists_to_upsert_locally: Vec<SyncedPlaylist> = merged_playlists
        .iter()
        .filter(|pl| {
            local_playlist_map
                .get(pl.id.as_str())
                .map(|l| *l != *pl)
                .unwrap_or(true)
        })
        .cloned()
        .collect();

    // 3. Merge liked tracks using LWW timestamps and unlike tombstones.
    let mut like_tombstones: HashMap<(String, String), i64> = HashMap::new();
    for entry in local
        .unliked_tracks
        .iter()
        .chain(remote.unliked_tracks.iter())
    {
        if entry.deleted_at < min_tombstone_ts {
            continue;
        }
        like_tombstones
            .entry((entry.plugin_id.clone(), entry.track_id.clone()))
            .and_modify(|cur| *cur = (*cur).max(entry.deleted_at))
            .or_insert(entry.deleted_at);
    }

    let local_like_entries = payload_like_entries(local);
    let remote_like_entries = payload_like_entries(remote);
    let local_like_keys: HashSet<(String, String)> = local_like_entries
        .iter()
        .map(|entry| (entry.track.plugin_id.clone(), entry.track.id.clone()))
        .collect();

    let mut like_map: HashMap<(String, String), SyncedLikedTrack> = HashMap::new();
    for item in local_like_entries.iter().chain(remote_like_entries.iter()) {
        let key = (item.track.plugin_id.clone(), item.track.id.clone());
        if let Some(&del_at) = like_tombstones.get(&key) {
            if del_at >= item.liked_at {
                continue;
            }
            // Re-liked strictly after the unlike tombstone -> clear stale tombstone.
            like_tombstones.remove(&key);
        }
        like_map
            .entry(key)
            .and_modify(|cur| {
                if item.liked_at > cur.liked_at {
                    *cur = item.clone();
                }
            })
            .or_insert_with(|| item.clone());
    }

    let mut likes_to_add_locally: Vec<SyncedLikedTrack> = like_map
        .iter()
        .filter(|(key, _)| !local_like_keys.contains(*key))
        .map(|(_, entry)| entry.clone())
        .collect();
    likes_to_add_locally.sort_by(|a, b| {
        b.liked_at
            .cmp(&a.liked_at)
            .then_with(|| a.track.id.cmp(&b.track.id))
    });

    let mut likes_to_remove_locally: Vec<DeletedLikeEntry> = local_like_entries
        .iter()
        .filter_map(|entry| {
            let key = (entry.track.plugin_id.clone(), entry.track.id.clone());
            if like_map.contains_key(&key) {
                return None;
            }
            like_tombstones.get(&key).map(|&deleted_at| DeletedLikeEntry {
                plugin_id: key.0,
                track_id: key.1,
                deleted_at,
            })
        })
        .collect();
    likes_to_remove_locally.sort_by(|a, b| a.track_id.cmp(&b.track_id));

    let mut merged_like_entries: Vec<SyncedLikedTrack> = like_map.into_values().collect();
    merged_like_entries.sort_by(|a, b| {
        b.liked_at
            .cmp(&a.liked_at)
            .then_with(|| a.track.id.cmp(&b.track.id))
    });
    let merged_likes: Vec<Track> = merged_like_entries
        .iter()
        .map(|entry| entry.track.clone())
        .collect();

    let mut unliked_tracks: Vec<DeletedLikeEntry> = like_tombstones
        .into_iter()
        .map(|((plugin_id, track_id), deleted_at)| DeletedLikeEntry {
            plugin_id,
            track_id,
            deleted_at,
        })
        .collect();
    unliked_tracks.sort_by(|a, b| a.track_id.cmp(&b.track_id));

    // 4. Merge deleted download tombstones and cross-device downloads.
    let mut download_tombstones: HashMap<(String, String), i64> = HashMap::new();
    for entry in local
        .deleted_downloads
        .iter()
        .chain(remote.deleted_downloads.iter())
    {
        if entry.deleted_at < min_tombstone_ts {
            continue;
        }
        download_tombstones
            .entry((entry.plugin_id.clone(), entry.track_id.clone()))
            .and_modify(|cur| *cur = (*cur).max(entry.deleted_at))
            .or_insert(entry.deleted_at);
    }

    let mut download_map: HashMap<(String, String), SyncedDownload> = HashMap::new();
    for item in local
        .desired_downloads
        .iter()
        .chain(remote.desired_downloads.iter())
    {
        if item.track.plugin_id == "local" {
            continue;
        }
        let key = (item.track.plugin_id.clone(), item.track.id.clone());
        if let Some(&del_at) = download_tombstones.get(&key) {
            if del_at > item.updated_at {
                continue;
            }
            // Re-downloaded more recently than deletion tombstone -> clear stale tombstone.
            download_tombstones.remove(&key);
        }
        download_map
            .entry(key)
            .and_modify(|cur| {
                if item.updated_at > cur.updated_at {
                    *cur = item.clone();
                }
            })
            .or_insert_with(|| item.clone());
    }

    let local_download_keys: HashSet<(String, String)> = local
        .desired_downloads
        .iter()
        .map(|d| (d.track.plugin_id.clone(), d.track.id.clone()))
        .collect();
    let mut missing_local_downloads: Vec<Track> = download_map
        .iter()
        .filter(|(key, _)| !local_download_keys.contains(*key))
        .map(|(_, item)| item.track.clone())
        .collect();
    missing_local_downloads.sort_by(|a, b| a.id.cmp(&b.id));

    let mut desired_downloads: Vec<SyncedDownload> = download_map.into_values().collect();
    desired_downloads.sort_by(|a, b| {
        b.updated_at
            .cmp(&a.updated_at)
            .then_with(|| a.track.id.cmp(&b.track.id))
    });

    let mut deleted_playlist_ids: Vec<DeletedEntry> = playlist_tombstones
        .into_iter()
        .map(|(id, deleted_at)| DeletedEntry { id, deleted_at })
        .collect();
    deleted_playlist_ids.sort_by(|a, b| a.id.cmp(&b.id));

    let mut deleted_downloads: Vec<DeletedDownloadEntry> = download_tombstones
        .into_iter()
        .map(|((plugin_id, track_id), deleted_at)| DeletedDownloadEntry {
            plugin_id,
            track_id,
            deleted_at,
        })
        .collect();
    deleted_downloads.sort_by(|a, b| a.track_id.cmp(&b.track_id));

    // 5. Merge syncable user settings with last-write-wins (updated_at).
    let mut merged_settings: HashMap<String, SyncedSetting> = local
        .settings
        .iter()
        .filter(|(k, _)| SYNCABLE_SETTING_KEYS.contains(&k.as_str()))
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();
    let mut settings_to_apply_locally: HashMap<String, SyncedSetting> = HashMap::new();
    for (key, r_setting) in &remote.settings {
        if !SYNCABLE_SETTING_KEYS.contains(&key.as_str()) {
            continue;
        }
        let take_remote = match merged_settings.get(key) {
            Some(l_setting) => r_setting.updated_at > l_setting.updated_at,
            None => true,
        };
        if take_remote {
            merged_settings.insert(key.clone(), r_setting.clone());
            settings_to_apply_locally.insert(key.clone(), r_setting.clone());
        }
    }

    MergeOutcome {
        merged: CloudSyncPayload {
            version: 1,
            updated_at: local.updated_at.max(remote.updated_at).max(now_ts),
            device_id: local.device_id.clone(),
            liked_tracks: merged_likes,
            liked_track_entries: merged_like_entries,
            unliked_tracks,
            playlists: merged_playlists,
            deleted_playlist_ids,
            desired_downloads,
            deleted_downloads,
            settings: merged_settings,
        },
        playlists_to_upsert_locally,
        playlists_to_delete_locally,
        likes_to_add_locally,
        likes_to_remove_locally,
        missing_local_downloads,
        settings_to_apply_locally,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn track(id: &str) -> Track {
        Track {
            id: id.into(),
            plugin_id: "ytmusic".into(),
            title: format!("Track {id}"),
            artists: vec!["Artist".into()],
            album: None,
            album_id: None,
            duration_ms: 180_000,
            isrc: None,
            artwork_url: None,
            explicit: None,
        }
    }

    #[test]
    fn merge_sync_payloads_merges_playlists_likes_tombstones_and_missing_downloads() {
        let local = CloudSyncPayload {
            version: 1,
            updated_at: 1_000,
            device_id: "phone".into(),
            liked_tracks: vec![track("t1")],
            liked_track_entries: vec![SyncedLikedTrack {
                track: track("t1"),
                liked_at: 500,
            }],
            unliked_tracks: vec![],
            playlists: vec![
                SyncedPlaylist {
                    id: "pl-1".into(),
                    title: "Gym".into(),
                    description: None,
                    artwork_url: None,
                    updated_at: 500,
                    tracks: vec![track("t1")],
                },
                SyncedPlaylist {
                    id: "pl-deleted".into(),
                    title: "Old".into(),
                    description: None,
                    artwork_url: None,
                    updated_at: 400,
                    tracks: vec![],
                },
            ],
            deleted_playlist_ids: vec![],
            desired_downloads: vec![SyncedDownload {
                track: track("t1"),
                updated_at: 500,
            }],
            deleted_downloads: vec![DeletedDownloadEntry {
                plugin_id: "ytmusic".into(),
                track_id: "t-removed".into(),
                deleted_at: 900,
            }],
            settings: HashMap::from([
                (
                    "autoplay".into(),
                    SyncedSetting {
                        value: "false".into(),
                        updated_at: 500,
                    },
                ),
                (
                    "normalization".into(),
                    SyncedSetting {
                        value: "true".into(),
                        updated_at: 900,
                    },
                ),
            ]),
        };

        let remote = CloudSyncPayload {
            version: 1,
            updated_at: 1_100,
            device_id: "laptop".into(),
            liked_tracks: vec![track("t1"), track("t2")],
            liked_track_entries: vec![
                SyncedLikedTrack {
                    track: track("t1"),
                    liked_at: 500,
                },
                SyncedLikedTrack {
                    track: track("t2"),
                    liked_at: 950,
                },
            ],
            unliked_tracks: vec![],
            playlists: vec![
                SyncedPlaylist {
                    id: "pl-1".into(),
                    title: "Gym Updated".into(),
                    description: None,
                    artwork_url: None,
                    updated_at: 800,
                    tracks: vec![track("t1"), track("t2")],
                },
                SyncedPlaylist {
                    id: "pl-new".into(),
                    title: "Chill".into(),
                    description: None,
                    artwork_url: None,
                    updated_at: 950,
                    tracks: vec![track("t3")],
                },
            ],
            deleted_playlist_ids: vec![DeletedEntry {
                id: "pl-deleted".into(),
                deleted_at: 700,
            }],
            desired_downloads: vec![
                SyncedDownload {
                    track: track("t1"),
                    updated_at: 500,
                },
                SyncedDownload {
                    track: track("t-from-laptop"),
                    updated_at: 950,
                },
                SyncedDownload {
                    track: track("t-removed"),
                    updated_at: 600,
                },
            ],
            deleted_downloads: vec![],
            settings: HashMap::from([
                (
                    "autoplay".into(),
                    SyncedSetting {
                        value: "true".into(),
                        updated_at: 800,
                    },
                ),
                (
                    "normalization".into(),
                    SyncedSetting {
                        value: "false".into(),
                        updated_at: 400,
                    },
                ),
                (
                    "extension_prefer_first".into(),
                    SyncedSetting {
                        value: "true".into(),
                        updated_at: 850,
                    },
                ),
                (
                    "cloud_sync_gist_id".into(),
                    SyncedSetting {
                        value: "should-be-ignored".into(),
                        updated_at: 9999,
                    },
                ),
            ]),
        };

        let out = merge_sync_payloads(&local, &remote, 1_200);

        // Likes merged with timestamps cleanly
        assert_eq!(out.merged.liked_tracks.len(), 2);
        assert_eq!(out.likes_to_add_locally.len(), 1);
        assert_eq!(out.likes_to_add_locally[0].track, track("t2"));
        assert!(out.likes_to_remove_locally.is_empty());

        // Newer pl-1 wins, pl-deleted dropped by tombstone (700 > 400), pl-new added
        assert_eq!(out.merged.playlists.len(), 2);
        assert!(out
            .merged
            .playlists
            .iter()
            .any(|p| p.id == "pl-1" && p.title == "Gym Updated" && p.tracks.len() == 2));
        assert!(out.merged.playlists.iter().any(|p| p.id == "pl-new"));
        assert!(!out.merged.playlists.iter().any(|p| p.id == "pl-deleted"));
        assert_eq!(out.playlists_to_delete_locally, vec![("pl-deleted".into(), 700)]);
        assert_eq!(out.playlists_to_upsert_locally.len(), 2);

        // Missing laptop download is queued locally, while deleted tombstone blocks t-removed (900 > 600)
        assert_eq!(out.missing_local_downloads, vec![track("t-from-laptop")]);
        assert_eq!(out.merged.desired_downloads.len(), 2);

        // Settings merged with LWW; non-syncable cloud_sync_* keys excluded
        assert_eq!(out.merged.settings["autoplay"].value, "true");
        assert_eq!(out.merged.settings["normalization"].value, "true");
        assert_eq!(out.merged.settings["extension_prefer_first"].value, "true");
        assert!(!out.merged.settings.contains_key("cloud_sync_gist_id"));
        assert_eq!(out.settings_to_apply_locally.len(), 2);
        assert_eq!(out.settings_to_apply_locally["autoplay"].value, "true");
        assert_eq!(
            out.settings_to_apply_locally["extension_prefer_first"].value,
            "true"
        );
    }

    #[test]
    fn merge_sync_payloads_propagates_unlikes_and_allows_newer_relike() {
        // Laptop unlikes t-unliked at t=900 while phone still has it liked at t=500.
        // Phone also re-liked t-reliked at t=1100 after laptop unliked it at t=700.
        let phone = CloudSyncPayload {
            version: 1,
            updated_at: 1_150,
            device_id: "phone".into(),
            liked_tracks: vec![track("t-unliked"), track("t-reliked")],
            liked_track_entries: vec![
                SyncedLikedTrack {
                    track: track("t-unliked"),
                    liked_at: 500,
                },
                SyncedLikedTrack {
                    track: track("t-reliked"),
                    liked_at: 1_100,
                },
            ],
            unliked_tracks: vec![],
            playlists: vec![],
            deleted_playlist_ids: vec![],
            desired_downloads: vec![],
            deleted_downloads: vec![],
            settings: HashMap::new(),
        };

        let laptop = CloudSyncPayload {
            version: 1,
            updated_at: 1_000,
            device_id: "laptop".into(),
            liked_tracks: vec![],
            liked_track_entries: vec![],
            unliked_tracks: vec![
                DeletedLikeEntry {
                    plugin_id: "ytmusic".into(),
                    track_id: "t-unliked".into(),
                    deleted_at: 900,
                },
                DeletedLikeEntry {
                    plugin_id: "ytmusic".into(),
                    track_id: "t-reliked".into(),
                    deleted_at: 700,
                },
            ],
            playlists: vec![],
            deleted_playlist_ids: vec![],
            desired_downloads: vec![],
            deleted_downloads: vec![],
            settings: HashMap::new(),
        };

        let out = merge_sync_payloads(&phone, &laptop, 1_200);

        // t-unliked (deleted_at 900 >= 500) must be removed locally on phone and absent from merged likes.
        assert_eq!(out.merged.liked_tracks, vec![track("t-reliked")]);
        assert_eq!(
            out.likes_to_remove_locally,
            vec![DeletedLikeEntry {
                plugin_id: "ytmusic".into(),
                track_id: "t-unliked".into(),
                deleted_at: 900,
            }]
        );
        // t-reliked (liked_at 1100 > deleted_at 700) cleared its stale tombstone.
        assert_eq!(
            out.merged.unliked_tracks,
            vec![DeletedLikeEntry {
                plugin_id: "ytmusic".into(),
                track_id: "t-unliked".into(),
                deleted_at: 900,
            }]
        );
        assert!(payload_content_equals(&out.merged, &out.merged));
    }
}
