pub mod audio;
pub mod commands;
pub mod core;
pub mod error;
#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub mod media_controls;
pub mod plugins;
#[cfg(not(target_os = "android"))]
pub mod remote;

use std::sync::Arc;

use agmusic_plugin_ytmusic::YtMusicPlugin;
use tauri::Manager;
use tracing::warn;

use crate::audio::{
    start_background_monitor, AudioBackend, PlaybackController, PlaybackLogBuffer,
    SponsorBlockClient, VideoProxy,
};
#[cfg(target_os = "android")]
use crate::audio::AndroidAudioBackend;
#[cfg(not(target_os = "android"))]
use crate::audio::DesktopAudioBackend;
use crate::core::{
    CacheManager, CloudSyncManager, Database, DiscordRpcService, DownloadManager, FileSecretStore,
    SecretStore,
};
use crate::plugins::PluginHost;

#[cfg(not(any(target_os = "android", target_os = "ios")))]
use crate::core::{HybridSecretStore, OsKeyringSecretStore};

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn restore_main_window(app: &tauri::AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn setup_desktop_tray(app: &tauri::App) -> tauri::Result<()> {
    use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};

    let show_item = MenuItem::with_id(app, "tray_show", "Show Vesper", true, None::<&str>)?;
    let play_pause_item =
        MenuItem::with_id(app, "tray_play_pause", "Play / Pause", true, None::<&str>)?;
    let next_item = MenuItem::with_id(app, "tray_next", "Next Track", true, None::<&str>)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItem::with_id(app, "tray_quit", "Quit Vesper", true, None::<&str>)?;

    let menu = Menu::with_items(
        app,
        &[
            &show_item,
            &play_pause_item,
            &next_item,
            &separator,
            &quit_item,
        ],
    )?;

    let mut builder = TrayIconBuilder::with_id("vesper-tray")
        .tooltip("Vesper")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app_handle, event| match event.id().as_ref() {
            "tray_show" => restore_main_window(app_handle),
            "tray_play_pause" => {
                let handle = app_handle.clone();
                tauri::async_runtime::spawn(async move {
                    let _ = handle.state::<AppState>().playback.toggle_play_pause().await;
                });
            }
            "tray_next" => {
                let handle = app_handle.clone();
                tauri::async_runtime::spawn(async move {
                    let _ = handle.state::<AppState>().playback.next_track().await;
                });
            }
            "tray_quit" => {
                app_handle.state::<AppState>().discord.clear();
                app_handle.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| match event {
            TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            }
            | TrayIconEvent::DoubleClick {
                button: MouseButton::Left,
                ..
            } => {
                restore_main_window(tray.app_handle());
            }
            _ => {}
        });

    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon);
    }

    let _tray = builder.build(app)?;
    Ok(())
}

/// Shared application state managed by Tauri and injected into IPC command handlers.
pub struct AppState {
    pub db: Arc<Database>,
    pub secrets: Arc<dyn SecretStore>,
    pub oauth: Arc<plugins::oauth::OAuthManager>,
    pub plugin_host: Arc<PluginHost>,
    pub playback: Arc<PlaybackController>,
    pub downloads: Arc<DownloadManager>,
    pub sync: Arc<CloudSyncManager>,
    pub cache: Arc<CacheManager>,
    pub discord: Arc<DiscordRpcService>,
    pub ytmusic: Arc<YtMusicPlugin>,
    pub video_proxy: Arc<VideoProxy>,
    #[cfg(not(target_os = "android"))]
    pub remote: Arc<crate::remote::RemoteService>,
    #[cfg(not(target_os = "android"))]
    pub desktop_audio: Arc<DesktopAudioBackend>,
}

/// Initializes logging, SQLite storage, secret storage, built-in plugins, download manager,
/// playback session recovery, background monitor, and Tauri IPC.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let _ = tracing_subscriber::fmt().try_init();

    #[allow(unused_mut)]
    let mut builder = tauri::Builder::default()
        .plugin(tauri_plugin_android_audio::init());

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        builder = builder
            .plugin(tauri_plugin_updater::Builder::new().build())
            .plugin(tauri_plugin_process::init());
    }

    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        builder = builder.plugin(tauri_plugin_barcode_scanner::init());
    }

    builder
        .setup(|app| {
            let app_data_dir = app.path().app_data_dir()?;
            let db = Arc::new(Database::open(&app_data_dir.join("agmusic.db"))?);

            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            let secrets: Arc<dyn SecretStore> = Arc::new(HybridSecretStore::new(
                OsKeyringSecretStore,
                FileSecretStore::open(app_data_dir.join(".secrets.json"))?,
            ));
            #[cfg(any(target_os = "android", target_os = "ios"))]
            let secrets: Arc<dyn SecretStore> =
                Arc::new(FileSecretStore::open(app_data_dir.join(".secrets.json"))?);

            let plugin_host = Arc::new(PluginHost::new(Arc::clone(&db)));
            let ytmusic = plugins::bootstrap::register_builtin_plugins(
                &plugin_host,
                Some(app.handle()),
                Some(Arc::clone(&secrets)),
            )?;
            let oauth = Arc::new(
                plugins::oauth::OAuthManager::new(Arc::clone(&db), Arc::clone(&secrets))
                    .map_err(|e| format!("oauth init failed: {e}"))?,
            );
            plugins::bootstrap::register_installed_plugins(
                &plugin_host,
                &app_data_dir.join("plugins"),
                Arc::clone(&db),
                Some(Arc::clone(&secrets)),
                Some(Arc::clone(&oauth)),
            );

            let store_service = Arc::new(plugins::store::StoreService::new(
                Arc::clone(&db),
                app_data_dir.join("plugins"),
                env!("CARGO_PKG_VERSION"),
            )?);
            store_service.spawn_scheduler();
            app.manage(Arc::clone(&store_service));

            let downloads = Arc::new(
                DownloadManager::new(
                    Arc::clone(&db),
                    Arc::clone(&plugin_host),
                    app_data_dir.join("downloads"),
                )?
                .with_app_handle(app.handle().clone()),
            );

            let sync = Arc::new(CloudSyncManager::new(
                Arc::clone(&db),
                Arc::clone(&secrets),
                Arc::clone(&downloads),
            )?);

            let cache = Arc::new(CacheManager::new(
                Arc::clone(&db),
                app_data_dir.join("cache"),
            ));
            let _ = cache.enforce_song_cache_limit();

            let discord = Arc::new(DiscordRpcService::new());
            let discord_enabled = db
                .get_setting("discord_rpc_enabled")
                .ok()
                .flatten()
                .as_deref()
                == Some("true");
            let discord_app_id = db
                .get_setting("discord_app_id")
                .ok()
                .flatten()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            discord.set_config(discord_enabled, discord_app_id);
            if discord_enabled {
                discord.set_idle();
            }

            let logs = Arc::new(PlaybackLogBuffer::new());
            let sponsorblock = Arc::new(SponsorBlockClient::new());

            #[cfg(target_os = "android")]
            let backend: Arc<dyn AudioBackend> =
                Arc::new(AndroidAudioBackend::new(app.handle().clone()));
            #[cfg(not(target_os = "android"))]
            let desktop_audio = Arc::new(DesktopAudioBackend::new(app.handle().clone()));
            #[cfg(not(target_os = "android"))]
            let backend: Arc<dyn AudioBackend> = Arc::clone(&desktop_audio) as Arc<dyn AudioBackend>;

            let playback = Arc::new(
                PlaybackController::new(
                    Arc::clone(&plugin_host),
                    Arc::clone(&backend),
                    Arc::clone(&db),
                )
                .with_services(logs, sponsorblock, Arc::clone(&discord)),
            );
            if let Err(err) = playback.restore_session() {
                warn!(error = %err, "failed to restore saved playback session");
            }
            start_background_monitor(Arc::clone(&playback));

            // Tell the desktop UI whenever the volume changes from any path (phone remote,
            // media keys) so the slider follows without waiting for the next poll.
            {
                use tauri::Emitter;
                let handle = app.handle().clone();
                let mut rx = playback.subscribe();
                let mut last_volume: Option<f32> = None;
                tauri::async_runtime::spawn(async move {
                    loop {
                        match rx.recv().await {
                            Ok(state) => {
                                if last_volume != Some(state.volume) {
                                    last_volume = Some(state.volume);
                                    let _ = handle.emit("playback-volume-changed", state.volume);
                                }
                            }
                            Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {}
                            Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                        }
                    }
                });
            }

            let playback_hydrate = Arc::clone(&playback);
            let db_hydrate = Arc::clone(&db);
            tauri::async_runtime::spawn(async move {
                if let Some(secs) = db_hydrate
                    .get_setting("crossfade_secs")
                    .ok()
                    .flatten()
                    .and_then(|s| s.trim().parse::<u32>().ok())
                {
                    let _ = playback_hydrate.set_crossfade_secs(secs).await;
                }
                if db_hydrate.get_setting("skip_silence").ok().flatten().as_deref() == Some("true")
                {
                    let _ = playback_hydrate.set_skip_silence(true).await;
                }
                if db_hydrate.get_setting("pause_on_mute").ok().flatten().as_deref() == Some("true")
                {
                    let _ = playback_hydrate.set_pause_on_mute(true).await;
                }
                if db_hydrate
                    .get_setting("resume_on_bluetooth")
                    .ok()
                    .flatten()
                    .as_deref()
                    == Some("true")
                {
                    let _ = playback_hydrate.set_resume_on_bluetooth(true).await;
                }
            });

            let video_proxy = Arc::new(VideoProxy::new());

            #[cfg(not(target_os = "android"))]
            let remote = {
                use tauri::Emitter;
                let handle = app.handle().clone();
                let sink: crate::remote::EventSink = Arc::new(move |event| {
                    let name = match &event {
                        crate::remote::RemoteEvent::DevicePaired { .. } => "remote-device-paired",
                        crate::remote::RemoteEvent::DeviceConnected { .. } => {
                            "remote-device-connected"
                        }
                    };
                    let _ = handle.emit(name, &event);
                });
                let remote = Arc::new(crate::remote::RemoteService::new(
                    Arc::clone(&db),
                    Arc::clone(&playback),
                    Some(sink),
                ));
                if remote.is_enabled_setting() {
                    let remote_start = Arc::clone(&remote);
                    tauri::async_runtime::spawn(async move {
                        if let Err(err) = remote_start.start().await {
                            warn!(error = %err, "failed to restore remote control server");
                        }
                    });
                }
                remote
            };

            app.manage(AppState {
                db,
                secrets,
                oauth,
                plugin_host,
                playback,
                downloads,
                sync,
                cache,
                discord,
                ytmusic,
                video_proxy,
                #[cfg(not(target_os = "android"))]
                remote,
                #[cfg(not(target_os = "android"))]
                desktop_audio,
            });

            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            if let Err(err) = setup_desktop_tray(app) {
                warn!(error = %err, "failed to initialize system tray icon");
            }

            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            {
                // HWND is only needed by SMTC on Windows; other platforms ignore it.
                #[cfg(target_os = "windows")]
                let hwnd = app
                    .get_webview_window("main")
                    .and_then(|w| w.hwnd().ok())
                    .map(|h| h.0 as usize);
                #[cfg(not(target_os = "windows"))]
                let hwnd: Option<usize> = None;
                crate::media_controls::init(Arc::clone(&app.state::<AppState>().playback), hwnd);
            }

            Ok(())
        })
        .on_window_event(|window, event| {
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" {
                    let close_to_tray = window
                        .state::<AppState>()
                        .db
                        .get_setting("close_to_tray")
                        .ok()
                        .flatten()
                        .as_deref()
                        != Some("false");
                    if close_to_tray {
                        api.prevent_close();
                        let _ = window.hide();
                    }
                }
            }
            #[cfg(any(target_os = "android", target_os = "ios"))]
            let _ = (window, event);
        })
        .invoke_handler(tauri::generate_handler![
            plugins::store::commands::store_list,
            plugins::store::commands::store_install,
            plugins::store::commands::store_uninstall,
            plugins::store::commands::store_check_updates,
            plugins::store::commands::store_update,
            plugins::store::commands::store_set_auto_update,
            plugins::store::commands::store_add_repo,
            plugins::store::commands::store_remove_repo,
            plugins::store::commands::store_rollback,
            commands::plugins::list_plugins,
            commands::plugins::set_plugin_enabled,
            commands::plugins::set_default_resolver,
            commands::plugins::search_catalog,
            commands::plugins::get_home_feed,
            commands::plugins::get_user_playlists,
            commands::plugins::get_playlist_tracks,
            commands::plugins::get_album,
            commands::plugins::get_artist,
            commands::plugins::get_search_suggestions,
            commands::plugins::get_related_tracks,
            commands::plugins::set_ytmusic_cookie,
            commands::plugins::has_ytmusic_cookie,
            commands::plugins::sign_in_ytmusic,
            commands::plugins::resolve_track_stream,
            commands::plugins::get_track_lyrics,
            commands::plugin_import::plugin_get_setting,
            commands::plugin_import::plugin_set_setting,
            commands::plugin_import::plugin_oauth_start,
            commands::plugin_import::plugin_oauth_status,
            commands::plugin_import::plugin_oauth_submit,
            commands::plugin_import::plugin_oauth_sign_out,
            commands::plugin_import::plugin_import_sources,
            commands::plugin_import::plugin_import_run,
            commands::plugins::get_extension_config,
            commands::plugins::add_extension_server,
            commands::plugins::remove_extension_server,
            commands::plugins::set_extension_prefer_first,
            commands::plugins::set_extension_prefer_lossless,
            commands::plugins::test_extension_server,
            commands::playback::play_track,
            commands::playback::toggle_play_pause,
            commands::playback::seek_to,
            commands::playback::next_track,
            commands::playback::prev_track,
            commands::playback::set_volume,
            commands::playback::set_repeat_mode,
            commands::playback::toggle_shuffle,
            commands::playback::enqueue_track,
            commands::playback::play_next,
            commands::playback::enqueue_tracks,
            commands::playback::play_next_tracks,
            commands::playback::remove_from_queue,
            commands::playback::reorder_queue,
            commands::playback::clear_queue,
            commands::playback::set_playback_speed,
            commands::playback::set_normalization,
            commands::playback::set_sleep_timer,
            commands::playback::get_sleep_timer,
            commands::playback::open_equalizer,
            commands::playback::open_battery_optimization_settings,
            commands::playback::update_ytdlp,
            commands::playback::set_desktop_eq,
            commands::playback::report_desktop_audio_state,
            commands::playback::get_playback_state,
            commands::playback::resolve_track_video,
            commands::playback::set_crossfade,
            commands::playback::set_skip_silence,
            commands::playback::set_sponsorblock_enabled,
            commands::playback::set_auto_skip_on_error,
            commands::playback::set_data_saver,
            commands::playback::set_pause_on_mute,
            commands::playback::set_resume_on_bluetooth,
            commands::playback::list_audio_output_devices,
            commands::playback::set_audio_output_device,
            commands::playback::get_playback_logs,
            commands::playback::clear_playback_logs,
            commands::playback::set_discord_rpc,
            commands::library::toggle_like_track,
            commands::library::list_liked_tracks,
            commands::library::list_history,
            commands::library::toggle_save_album,
            commands::library::list_saved_albums,
            commands::library::toggle_save_artist,
            commands::library::list_saved_artists,
            commands::library::add_search_history,
            commands::library::list_search_history,
            commands::library::clear_search_history,
            commands::library::create_user_playlist,
            commands::library::rename_user_playlist,
            commands::library::delete_user_playlist,
            commands::library::list_user_playlists_local,
            commands::library::get_user_playlist_tracks,
            commands::library::add_track_to_user_playlist,
            commands::library::remove_track_from_user_playlist,
            commands::library::reorder_user_playlist_tracks,
            commands::library::import_playlist_to_local,
            commands::library::import_playlist_from_url,
            commands::library::merge_playlist_into_local,
            commands::library::deduplicate_user_playlist,
            commands::library::export_library_json,
            commands::library::import_library_json,
            commands::library::export_playlist_csv,
            commands::library::import_playlist_csv,
            commands::library::import_local_folder,
            commands::library::get_listening_stats,
            commands::downloads::download_track,
            commands::downloads::download_playlist,
            commands::downloads::cancel_download,
            commands::downloads::delete_download,
            commands::downloads::list_downloads,
            commands::downloads::list_offline_playlists,
            commands::downloads::get_storage_stats,
            commands::downloads::clear_all_downloads,
            commands::downloads::pause_all_downloads,
            commands::downloads::resume_all_downloads,
            commands::settings::get_setting,
            commands::settings::set_setting,
            commands::settings::store_secret,
            commands::settings::has_secret,
            commands::settings::delete_secret,
            commands::settings::get_cache_stats,
            commands::settings::set_cache_limits,
            commands::settings::clear_song_cache,
            commands::sync::get_cloud_sync_status,
            commands::sync::configure_cloud_sync,
            commands::sync::disconnect_cloud_sync,
            commands::sync::set_cloud_sync_options,
            commands::sync::sync_cloud_now,
            commands::sync::open_external_url,
            commands::remote::remote_set_enabled,
            commands::remote::remote_status,
            commands::remote::remote_create_pairing,
            commands::remote::remote_list_devices,
            commands::remote::remote_revoke_device,
            commands::remote_client::remote_client_store_token,
            commands::remote_client::remote_client_get_token,
            commands::remote_client::remote_client_delete_token,
            commands::updater::check_for_update,
            commands::updater::install_update,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
