use agmusic_plugin_api::{
    AlbumDetail, ArtistDetail, AudioStream, FeedSection, Lyrics, Playlist, PluginInfo,
    SearchResult, SearchType, StreamQuality, Track,
};
use tauri::{AppHandle, State};

use crate::error::{AppError, AppResult};
use crate::plugins::bootstrap::SECRET_YTMUSIC_COOKIE;
use crate::AppState;

/// Lists all registered plugins and their enabled/default-resolver status.
#[tauri::command]
pub fn list_plugins(state: State<'_, AppState>) -> AppResult<Vec<PluginInfo>> {
    state.plugin_host.list_plugins()
}

/// Enables or disables a plugin and persists the choice in SQLite.
#[tauri::command]
pub fn set_plugin_enabled(
    state: State<'_, AppState>,
    plugin_id: String,
    enabled: bool,
) -> AppResult<PluginInfo> {
    state.plugin_host.set_plugin_enabled(&plugin_id, enabled)
}

/// Sets the default stream resolver plugin used for cross-provider playback.
#[tauri::command]
pub fn set_default_resolver(state: State<'_, AppState>, plugin_id: String) -> AppResult<()> {
    state.plugin_host.set_default_resolver(&plugin_id)
}

/// Searches one catalog plugin or all enabled catalog plugins.
#[tauri::command]
pub async fn search_catalog(
    state: State<'_, AppState>,
    query: String,
    search_type: SearchType,
    plugin_id: Option<String>,
) -> AppResult<SearchResult> {
    state
        .plugin_host
        .search(&query, search_type, plugin_id.as_deref())
        .await
}

/// Fetches home feed sections from one or all enabled catalog plugins.
#[tauri::command]
pub async fn get_home_feed(
    state: State<'_, AppState>,
    plugin_id: Option<String>,
) -> AppResult<Vec<FeedSection>> {
    state.plugin_host.get_home_feed(plugin_id.as_deref()).await
}

/// Fetches user playlists from one or all enabled catalog plugins.
#[tauri::command]
pub async fn get_user_playlists(
    state: State<'_, AppState>,
    plugin_id: Option<String>,
) -> AppResult<Vec<Playlist>> {
    state
        .plugin_host
        .get_user_playlists(plugin_id.as_deref())
        .await
}

/// Fetches tracks belonging to `playlist_id` from `plugin_id`.
#[tauri::command]
pub async fn get_playlist_tracks(
    state: State<'_, AppState>,
    plugin_id: String,
    playlist_id: String,
) -> AppResult<Vec<Track>> {
    state
        .plugin_host
        .get_playlist_tracks(&plugin_id, &playlist_id)
        .await
}

/// Fetches album details and tracks for `album_id` from `plugin_id`.
#[tauri::command]
pub async fn get_album(
    state: State<'_, AppState>,
    plugin_id: String,
    album_id: String,
) -> AppResult<AlbumDetail> {
    state.plugin_host.get_album(&plugin_id, &album_id).await
}

/// Fetches artist details, top tracks, albums, and singles for `artist_id` from `plugin_id`.
#[tauri::command]
pub async fn get_artist(
    state: State<'_, AppState>,
    plugin_id: String,
    artist_id: String,
) -> AppResult<ArtistDetail> {
    state.plugin_host.get_artist(&plugin_id, &artist_id).await
}

/// Fetches autocomplete search suggestions from `plugin_id` or all enabled catalog plugins.
#[tauri::command]
pub async fn get_search_suggestions(
    state: State<'_, AppState>,
    plugin_id: Option<String>,
    query: String,
) -> AppResult<Vec<String>> {
    state
        .plugin_host
        .get_search_suggestions(plugin_id.as_deref(), &query)
        .await
}

/// Fetches related/up-next tracks for `track_id` from `plugin_id`.
#[tauri::command]
pub async fn get_related_tracks(
    state: State<'_, AppState>,
    plugin_id: String,
    track_id: String,
) -> AppResult<Vec<Track>> {
    state
        .plugin_host
        .get_related_tracks(&plugin_id, &track_id)
        .await
}

/// Updates or clears the YouTube Music authentication cookie in secret storage and the live plugin.
#[tauri::command]
pub async fn set_ytmusic_cookie(
    app: AppHandle,
    state: State<'_, AppState>,
    cookie: Option<String>,
) -> AppResult<()> {
    let clean = cookie
        .map(|c| c.trim().to_string())
        .filter(|c| !c.is_empty());

    let clearing = clean.is_none();
    match clean {
        Some(ref value) => state.secrets.set_secret(SECRET_YTMUSIC_COOKIE, value)?,
        None => state.secrets.delete_secret(SECRET_YTMUSIC_COOKIE)?,
    }

    state.ytmusic.set_cookie(clean).await;

    #[cfg(target_os = "android")]
    if clearing {
        use tauri_plugin_android_audio::AndroidAudioExt;
        let app_clone = app.clone();
        let _ = tokio::task::spawn_blocking(move || {
            let _ = app_clone.android_audio().clear_ytmusic_cookies();
        })
        .await;
    }

    #[cfg(not(target_os = "android"))]
    let _ = (app, clearing);

    Ok(())
}

/// Launches in-app YouTube Music sign-in (Android) and persists the captured session cookie.
#[tauri::command]
pub async fn sign_in_ytmusic(app: AppHandle, state: State<'_, AppState>) -> AppResult<bool> {
    #[cfg(target_os = "android")]
    {
        use tauri_plugin_android_audio::AndroidAudioExt;
        let res = tokio::task::spawn_blocking(move || app.android_audio().sign_in_ytmusic())
            .await
            .map_err(|err| AppError::Plugin(agmusic_plugin_api::PluginError::Internal(err.to_string())))?
            .map_err(|err| AppError::InvalidInput(err.to_string()))?;

        let trimmed = res.cookie.trim().to_string();
        if trimmed.is_empty() {
            return Err(AppError::InvalidInput(
                "Sign-in did not return a valid session cookie".to_string(),
            ));
        }

        state.secrets.set_secret(SECRET_YTMUSIC_COOKIE, &trimmed)?;
        state.ytmusic.set_cookie(Some(trimmed)).await;
        Ok(true)
    }

    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, state);
        Err(AppError::InvalidInput(
            "In-app sign-in is only available on Android; paste a cookie in Settings on desktop"
                .to_string(),
        ))
    }
}

/// Returns whether a YouTube Music session cookie is currently stored.
#[tauri::command]
pub fn has_ytmusic_cookie(state: State<'_, AppState>) -> AppResult<bool> {
    state.secrets.has_secret(SECRET_YTMUSIC_COOKIE)
}

/// Resolves a playable audio stream for `track` using the active stream resolver.
#[tauri::command]
pub async fn resolve_track_stream(
    state: State<'_, AppState>,
    track: Track,
    quality: Option<StreamQuality>,
) -> AppResult<AudioStream> {
    state
        .plugin_host
        .resolve_stream(&track, quality.unwrap_or_default())
        .await
}

/// Fetches synced or plain-text lyrics for `track`.
#[tauri::command]
pub async fn get_track_lyrics(
    state: State<'_, AppState>,
    track: Track,
    plugin_id: Option<String>,
) -> AppResult<Option<Lyrics>> {
    state
        .plugin_host
        .get_lyrics(&track, plugin_id.as_deref())
        .await
}
