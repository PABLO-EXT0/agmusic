use std::sync::Arc;

use agmusic_plugin_lrclib::LrclibPlugin;
use agmusic_plugin_ytmusic::YtMusicPlugin;
use tauri::AppHandle;

use crate::core::{Database, SecretStore};
use crate::error::AppResult;
use crate::plugins::PluginHost;

pub const SECRET_YTMUSIC_COOKIE: &str = "ytmusic_cookie";

/// Registers all built-in first-party plugins (`ytmusic`, `lrclib`, `mock`) with [`PluginHost`],
/// attaches Android `yt-dlp` stream fallback when available, restores any saved YouTube Music
/// session cookie, and returns the [`YtMusicPlugin`] handle for live runtime cookie updates.
pub fn register_builtin_plugins(
    host: &PluginHost,
    app: Option<&AppHandle>,
    secrets: Option<Arc<dyn SecretStore>>,
) -> AppResult<Arc<YtMusicPlugin>> {
    #[allow(unused_mut)]
    let mut ytmusic = YtMusicPlugin::new()?;
    if let Some(dir) = app.and_then(|a| tauri::Manager::path(a).app_data_dir().ok()) {
        ytmusic = ytmusic.with_clients_cache_dir(dir);
    }

    #[cfg(target_os = "android")]
    if let Some(app_handle) = app {
        use agmusic_plugin_api::{AudioStream, PluginError};
        use agmusic_plugin_ytmusic::StreamFallbackFn;
        use tauri_plugin_android_audio::AndroidAudioExt;

        let handle = app_handle.clone();
        let secret_store = secrets.clone();
        let fallback: StreamFallbackFn = Arc::new(move |url: String| {
            let app = handle.clone();
            let secrets_for_task = secret_store.clone();
            Box::pin(async move {
                let cookie = secrets_for_task
                    .as_ref()
                    .and_then(|s| s.get_secret(SECRET_YTMUSIC_COOKIE).ok().flatten())
                    .map(|c| c.trim().to_string())
                    .filter(|c| !c.is_empty());

                let priority = match crate::plugins::host::current_stream_priority() {
                    crate::plugins::host::StreamResolvePriority::Playback => "playback",
                    crate::plugins::host::StreamResolvePriority::Background => "background",
                }
                .to_string();

                let res = tokio::task::spawn_blocking(move || {
                    app.android_audio()
                        .resolve_via_ytdlp(url, cookie, Some(priority))
                })
                .await
                .map_err(|err| {
                    PluginError::Internal(format!("yt-dlp fallback task failed: {err}"))
                })?
                .map_err(|err| PluginError::Network(format!("yt-dlp fallback failed: {err}")))?;

                Ok(AudioStream {
                    url: res.url,
                    mime_type: res.mime_type,
                    bitrate: res.bitrate,
                    expires_at: None,
                    headers: res.headers,
                    resolver_plugin_id: "ytmusic".to_string(),
                    resolved_track_id: None,
                })
            })
        });
        ytmusic = ytmusic.with_stream_fallback(fallback);
    }

    #[cfg(not(target_os = "android"))]
    if let Some(app_handle) = app {
        use agmusic_plugin_ytmusic::StreamFallbackFn;

        let handle = app_handle.clone();
        let secret_store = secrets.clone();
        let fallback: StreamFallbackFn = Arc::new(move |url: String| {
            let app = handle.clone();
            let secrets_for_task = secret_store.clone();
            Box::pin(async move {
                let cookie = secrets_for_task
                    .as_ref()
                    .and_then(|s| s.get_secret(SECRET_YTMUSIC_COOKIE).ok().flatten())
                    .map(|c| c.trim().to_string())
                    .filter(|c| !c.is_empty());

                crate::plugins::desktop_ytdlp::resolve_via_desktop_ytdlp(&app, &url, cookie).await
            })
        });
        ytmusic = ytmusic.with_stream_fallback(fallback);
    }

    let ytmusic = Arc::new(ytmusic);

    if let Some(secret_store) = secrets.as_ref() {
        if let Ok(Some(cookie)) = secret_store.get_secret(SECRET_YTMUSIC_COOKIE) {
            let trimmed = cookie.trim().to_string();
            if !trimmed.is_empty() {
                if let Ok(handle) = tokio::runtime::Handle::try_current() {
                    let yt = Arc::clone(&ytmusic);
                    handle.spawn(async move {
                        yt.set_cookie(Some(trimmed)).await;
                    });
                } else {
                    tauri::async_runtime::block_on(ytmusic.set_cookie(Some(trimmed)));
                }
            }
        }
    }

    host.register(Arc::clone(&ytmusic) as Arc<dyn agmusic_plugin_api::Plugin>)?;

    let lrclib = LrclibPlugin::new()?;
    host.register(Arc::new(lrclib))?;

    let has_valid_default = host
        .list_plugins()?
        .iter()
        .any(|p| p.enabled && p.is_default_resolver);
    if !has_valid_default {
        let _ = host.set_default_resolver("ytmusic");
    }

    Ok(ytmusic)
}

/// Loads sandboxed JS plugins installed under `<app data>/plugins/<id>/` (API v2) and registers
/// them with `host`. Built-ins must be registered first so they cannot be shadowed.
pub fn register_installed_plugins(
    host: &PluginHost,
    plugins_dir: &std::path::Path,
    db: Arc<Database>,
    secrets: Option<Arc<dyn SecretStore>>,
    oauth: Option<Arc<crate::plugins::oauth::OAuthManager>>,
) -> Vec<crate::plugins::js::LoadReport> {
    let backend = match crate::plugins::js::AppHostBackend::new(
        db,
        secrets,
        tauri::async_runtime::handle().inner().clone(),
    ) {
        Ok(b) => Arc::new(match oauth {
            Some(o) => b.with_oauth(o),
            None => b,
        }) as Arc<dyn crate::plugins::js::HostBackend>,
        Err(err) => {
            tracing::warn!(%err, "installed plugins disabled: host backend failed");
            return Vec::new();
        }
    };
    crate::plugins::js::load_installed_plugins(host, plugins_dir, env!("CARGO_PKG_VERSION"), backend)
}
