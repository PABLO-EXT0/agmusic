use tauri::{AppHandle, State};

use crate::core::{CloudSyncResult, CloudSyncStatus};
use crate::error::{AppError, AppResult};
use crate::AppState;

/// Validates that an externally launched URL uses `https://`.
pub fn validate_external_https_url(raw: &str) -> AppResult<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || !trimmed.starts_with("https://") {
        return Err(AppError::InvalidInput(
            "Only https:// URLs can be opened externally".to_string(),
        ));
    }
    Ok(trimmed.to_string())
}

/// Opens an external `https://` URL in the OS default browser (supports Google Sign-In / Passkeys).
#[tauri::command]
pub async fn open_external_url(app: AppHandle, url: String) -> AppResult<()> {
    let validated = validate_external_https_url(&url)?;

    #[cfg(target_os = "android")]
    {
        use tauri_plugin_android_audio::AndroidAudioExt;
        tokio::task::spawn_blocking(move || app.android_audio().open_external_url(validated))
            .await
            .map_err(|err| AppError::InvalidInput(format!("browser launch task failed: {err}")))?
            .map_err(|err| AppError::InvalidInput(format!("failed to open browser: {err}")))?;
        Ok(())
    }

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let _ = app;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        std::process::Command::new("rundll32")
            .args(["url.dll,FileProtocolHandler", &validated])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|err| AppError::InvalidInput(format!("failed to open browser: {err}")))?;
        Ok(())
    }

    #[cfg(target_os = "macos")]
    {
        let _ = app;
        std::process::Command::new("open")
            .arg(&validated)
            .spawn()
            .map_err(|err| AppError::InvalidInput(format!("failed to open browser: {err}")))?;
        Ok(())
    }

    #[cfg(all(unix, not(target_os = "macos"), not(target_os = "android")))]
    {
        let _ = app;
        std::process::Command::new("xdg-open")
            .arg(&validated)
            .spawn()
            .map_err(|err| AppError::InvalidInput(format!("failed to open browser: {err}")))?;
        Ok(())
    }
}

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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validate_external_https_url_accepts_https_and_rejects_others() {
        assert_eq!(
            validate_external_https_url(
                " https://github.com/settings/tokens/new?scopes=gist "
            )
            .unwrap(),
            "https://github.com/settings/tokens/new?scopes=gist"
        );
        assert!(validate_external_https_url("").is_err());
        assert!(validate_external_https_url("   ").is_err());
        assert!(validate_external_https_url("javascript:alert(1)").is_err());
        assert!(validate_external_https_url("file:///etc/passwd").is_err());
        assert!(validate_external_https_url("http://github.com").is_err());
    }
}
