use agmusic_plugin_api::{Playlist, StreamQuality, Track};
use tauri::State;

use crate::core::{DownloadItem, OfflinePlaylist, StorageStats};
use crate::error::AppResult;
use crate::AppState;

/// Queues a single track for offline download.
#[tauri::command]
pub async fn download_track(
    state: State<'_, AppState>,
    track: Track,
    quality: Option<StreamQuality>,
) -> AppResult<DownloadItem> {
    state.downloads.download_track(track, quality).await
}

/// Saves a playlist offline and queues its tracks for download.
#[tauri::command]
pub async fn download_playlist(
    state: State<'_, AppState>,
    playlist: Playlist,
    tracks: Option<Vec<Track>>,
    quality: Option<StreamQuality>,
) -> AppResult<Vec<DownloadItem>> {
    state
        .downloads
        .download_playlist(playlist, tracks, quality)
        .await
}

/// Cancels an active or queued download.
#[tauri::command]
pub async fn cancel_download(
    state: State<'_, AppState>,
    plugin_id: String,
    track_id: String,
) -> AppResult<()> {
    state.downloads.cancel_download(&plugin_id, &track_id).await
}

/// Deletes a downloaded track file and removes its database record.
#[tauri::command]
pub async fn delete_download(
    state: State<'_, AppState>,
    plugin_id: String,
    track_id: String,
) -> AppResult<()> {
    state.downloads.delete_download(&plugin_id, &track_id).await
}

/// Lists all tracked download records.
#[tauri::command]
pub fn list_downloads(state: State<'_, AppState>) -> AppResult<Vec<DownloadItem>> {
    state.downloads.list_downloads()
}

/// Lists all saved offline playlists and their tracks.
#[tauri::command]
pub fn list_offline_playlists(state: State<'_, AppState>) -> AppResult<Vec<OfflinePlaylist>> {
    state.downloads.list_offline_playlists()
}

/// Returns total disk usage and counts for offline downloads and track cache.
#[tauri::command]
pub fn get_storage_stats(state: State<'_, AppState>) -> AppResult<StorageStats> {
    state.downloads.get_storage_stats()
}

/// Cancels all active downloads and deletes all downloaded files and records.
#[tauri::command]
pub async fn clear_all_downloads(state: State<'_, AppState>) -> AppResult<()> {
    state.downloads.clear_all_downloads().await
}

/// Pauses all queued or active downloads while keeping partial files intact.
#[tauri::command]
pub async fn pause_all_downloads(state: State<'_, AppState>) -> AppResult<Vec<DownloadItem>> {
    state.downloads.pause_all().await
}

/// Resumes all paused, failed, cancelled, or queued downloads.
#[tauri::command]
pub async fn resume_all_downloads(
    state: State<'_, AppState>,
    quality: Option<StreamQuality>,
) -> AppResult<Vec<DownloadItem>> {
    state.downloads.resume_all(quality).await
}
