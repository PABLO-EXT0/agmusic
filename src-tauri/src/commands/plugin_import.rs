use agmusic_plugin_api::{ImportSource, PluginError, SettingKind};
use tauri::{AppHandle, Emitter, State};

use crate::error::{AppError, AppResult};
use crate::plugins::import::{self, ImportSummary};
use crate::plugins::oauth::{OAuthBegin, OAuthStatus};
use crate::AppState;

fn invalid(msg: impl Into<String>) -> AppError {
    AppError::InvalidInput(msg.into())
}

fn declared_plain_setting(state: &AppState, plugin_id: &str, key: &str) -> AppResult<()> {
    let info = state
        .plugin_host
        .list_plugins()?
        .into_iter()
        .find(|p| p.manifest.id == plugin_id)
        .ok_or_else(|| AppError::Plugin(PluginError::NotFound(plugin_id.to_string())))?;
    match info.manifest.settings.iter().find(|s| s.key == key) {
        Some(s) if s.kind != SettingKind::Secret => Ok(()),
        _ => Err(invalid("unknown or non-editable plugin setting")),
    }
}

/// Reads a declared, non-secret plugin setting.
#[tauri::command]
pub fn plugin_get_setting(state: State<'_, AppState>, plugin_id: String, key: String) -> AppResult<Option<String>> {
    declared_plain_setting(&state, &plugin_id, &key)?;
    state.db.get_setting(&format!("plugin:{plugin_id}:{key}"))
}

/// Writes a declared, non-secret plugin setting (for example the OAuth client ID).
#[tauri::command]
pub fn plugin_set_setting(
    state: State<'_, AppState>,
    plugin_id: String,
    key: String,
    value: String,
) -> AppResult<()> {
    declared_plain_setting(&state, &plugin_id, &key)?;
    if value.len() > 512 {
        return Err(invalid("value too long"));
    }
    state.db.set_setting(&format!("plugin:{plugin_id}:{key}"), value.trim())
}

/// Starts OAuth sign-in and opens the system browser (desktop). Returns the authorize URL so the
/// UI can offer it when the browser could not be opened.
#[tauri::command]
pub async fn plugin_oauth_start(state: State<'_, AppState>, plugin_id: String) -> AppResult<OAuthBegin> {
    state.plugin_host.get_import_plugin(&plugin_id)?;
    let begin = state.oauth.begin(&plugin_id).await.map_err(invalid)?;
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        // Best effort: the UI always shows the URL as a fallback.
        let url = begin.auth_url.clone();
        let _ = tokio::task::spawn_blocking(move || open::that(url)).await;
    }
    Ok(begin)
}

#[tauri::command]
pub fn plugin_oauth_status(state: State<'_, AppState>, plugin_id: String) -> OAuthStatus {
    state.oauth.status(&plugin_id)
}

/// Manual fallback: completes sign-in from the redirect URL pasted by the user.
#[tauri::command]
pub async fn plugin_oauth_submit(state: State<'_, AppState>, plugin_id: String, redirect_url: String) -> AppResult<()> {
    state.oauth.submit(&plugin_id, &redirect_url).await.map_err(invalid)
}

#[tauri::command]
pub fn plugin_oauth_sign_out(state: State<'_, AppState>, plugin_id: String) {
    state.oauth.sign_out(&plugin_id);
}

/// Lists the playlists / collections the importer plugin offers (requires sign-in).
#[tauri::command]
pub async fn plugin_import_sources(state: State<'_, AppState>, plugin_id: String) -> AppResult<Vec<ImportSource>> {
    let plugin = state.plugin_host.get_import_plugin(&plugin_id)?;
    let importer = plugin.as_playlist_import().ok_or_else(|| invalid("plugin cannot import"))?;
    Ok(importer.list_sources().await?)
}

/// Imports the chosen sources into new local playlists, emitting `plugin-import-progress`.
#[tauri::command]
pub async fn plugin_import_run(
    app: AppHandle,
    state: State<'_, AppState>,
    plugin_id: String,
    source_ids: Vec<String>,
) -> AppResult<ImportSummary> {
    let progress = move |p: import::ImportProgress| {
        let _ = app.emit("plugin-import-progress", p);
    };
    import::run_import(&state.plugin_host, &state.db, &plugin_id, &source_ids, &progress).await
}
