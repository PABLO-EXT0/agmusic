use tauri::State;

use crate::core::{CloudSyncResult, CloudSyncStatus};
use crate::error::AppResult;
use crate::AppState;

/// Returns the current Cloud Sync status (configured GitHub account, Gist ID, last sync time, counts).
#[tauri::command]
pub fn get_cloud_sync_status(state: State<'_, AppState>) -> CloudSyncStatus {
    state.sync.status()
}

/// Validates and stores a GitHub PAT (`gist` scope), locates or creates the sync Gist, and runs an initial sync.
#[tauri::command]
pub async fn configure_cloud_sync(
    state: State<'_, AppState>,
    token: String,
    allow_downloads: bool,
) -> AppResult<CloudSyncResult> {
    state.sync.configure(token, allow_downloads).await
}

/// Disconnects Cloud Sync and removes the stored GitHub token without touching local playlists or downloads.
#[tauri::command]
pub fn disconnect_cloud_sync(state: State<'_, AppState>) -> AppResult<CloudSyncStatus> {
    state.sync.disconnect()
}

/// Updates cross-device download sync options (`sync_downloads` and `wifi_only_downloads`).
#[tauri::command]
pub fn set_cloud_sync_options(
    state: State<'_, AppState>,
    sync_downloads: bool,
    wifi_only_downloads: bool,
) -> AppResult<CloudSyncStatus> {
    state.sync.set_options(sync_downloads, wifi_only_downloads)
}

/// Runs an immediate bidirectional pull/merge/push pass against the user's private GitHub Gist.
#[tauri::command]
pub async fn sync_cloud_now(
    state: State<'_, AppState>,
    allow_downloads: bool,
) -> AppResult<CloudSyncResult> {
    state.sync.sync_now(allow_downloads).await
}
