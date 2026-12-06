/// Default Discord Application ID used when the user has not supplied a custom client ID.
pub const DEFAULT_DISCORD_APP_ID: &str = "1579132044141662360";

#[cfg(not(any(target_os = "android", target_os = "ios")))]
mod platform {
    use std::sync::mpsc::{self, Sender};
    use std::sync::Arc;
    use std::time::{Duration, Instant};

    use agmusic_plugin_api::Track;
    use chrono::Utc;
    use discord_rich_presence::{activity, DiscordIpc, DiscordIpcClient};
    use tracing::debug;

    use super::DEFAULT_DISCORD_APP_ID;
    use std::sync::atomic::{AtomicBool, Ordering};

    const VESPER_APP_NAME: &str = "Vesper";
    const VESPER_LOGO_URL: &str =
        "https://raw.githubusercontent.com/PABLO-EXT0/agmusic/main/src-tauri/icons/icon.png";
    const WEBSITE_BUTTON_LABEL: &str = "vortexmc.space";
    const WEBSITE_BUTTON_URL: &str = "https://vortexmc.space";

    const RECONNECT_BACKOFF: Duration = Duration::from_secs(15);

    enum DiscordCmd {
        SetConfig {
            enabled: bool,
            app_id: String,
        },
        UpdateTrack {
            title: String,
            artist: String,
            album: Option<String>,
            artwork_url: Option<String>,
            duration_ms: u64,
            position_ms: u64,
        },
        SetIdle,
        Clear,
    }

    /// Non-blocking Discord Rich Presence service backed by a dedicated IPC worker thread.
    pub struct DiscordRpcService {
        enabled: Arc<AtomicBool>,
        tx: Sender<DiscordCmd>,
    }

    impl Default for DiscordRpcService {
        fn default() -> Self {
            Self::new()
        }
    }

    impl DiscordRpcService {
        /// Spawns the background Discord IPC worker thread in a disabled-by-default state.
        pub fn new() -> Self {
            let (tx, rx) = mpsc::channel::<DiscordCmd>();
            let enabled = Arc::new(AtomicBool::new(false));
            let enabled_worker = Arc::clone(&enabled);

            let _ = std::thread::Builder::new()
                .name("agmusic-discord-rpc".into())
                .spawn(move || run_discord_worker(rx, enabled_worker));

            Self { enabled, tx }
        }

        /// Returns whether Discord Rich Presence reporting is currently enabled.
        pub fn is_enabled(&self) -> bool {
            self.enabled.load(Ordering::Relaxed)
        }

        /// Updates enabled state and optional custom Discord application client ID.
        pub fn set_config(&self, enabled: bool, app_id: Option<String>) {
            self.enabled.store(enabled, Ordering::Relaxed);
            let normalized_id = app_id
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| DEFAULT_DISCORD_APP_ID.to_string());
            let _ = self.tx.send(DiscordCmd::SetConfig {
                enabled,
                app_id: normalized_id,
            });
            if !enabled {
                let _ = self.tx.send(DiscordCmd::Clear);
            }
        }

        /// Publishes the currently playing track to Discord, or switches to idle `"In Vesper"` when paused/stopped.
        pub fn update_track(
            &self,
            track: Option<&Track>,
            is_playing: bool,
            duration_ms: u64,
            position_ms: u64,
        ) {
            if !self.enabled.load(Ordering::Relaxed) {
                return;
            }
            let Some(t) = track.filter(|_| is_playing) else {
                let _ = self.tx.send(DiscordCmd::SetIdle);
                return;
            };
            let artist = if t.artists.is_empty() {
                "Unknown Artist".to_string()
            } else {
                t.artists.join(", ")
            };
            let _ = self.tx.send(DiscordCmd::UpdateTrack {
                title: t.title.clone(),
                artist,
                album: t.album.clone(),
                artwork_url: t.artwork_url.clone(),
                duration_ms,
                position_ms,
            });
        }

        /// Publishes the idle `"In Vesper"` status with the Vesper logo when RPC is enabled.
        pub fn set_idle(&self) {
            if !self.enabled.load(Ordering::Relaxed) {
                return;
            }
            let _ = self.tx.send(DiscordCmd::SetIdle);
        }

        /// Clears any active Discord Rich Presence activity.
        pub fn clear(&self) {
            let _ = self.tx.send(DiscordCmd::Clear);
        }
    }

    fn ensure_connected(
        client: &mut Option<DiscordIpcClient>,
        connected: &mut bool,
        last_connect_attempt: &mut Option<Instant>,
        app_id: &str,
    ) -> bool {
        if *connected {
            return true;
        }
        let should_try = last_connect_attempt
            .map(|t| t.elapsed() >= RECONNECT_BACKOFF)
            .unwrap_or(true);
        if !should_try {
            return false;
        }
        *last_connect_attempt = Some(Instant::now());
        if client.is_none() {
            *client = Some(DiscordIpcClient::new(app_id));
        }
        if let Some(c) = client.as_mut() {
            match c.connect() {
                Ok(()) => {
                    *connected = true;
                    return true;
                }
                Err(err) => {
                    debug!(error = %err, "Discord IPC unavailable; skipping presence update");
                }
            }
        }
        false
    }

    fn publish_idle_activity(c: &mut DiscordIpcClient, connected: &mut bool) {
        let act = activity::Activity::new()
            .activity_type(activity::ActivityType::Playing)
            .name(VESPER_APP_NAME)
            .details("In Vesper")
            .assets(
                activity::Assets::new()
                    .large_image(VESPER_LOGO_URL)
                    .large_text(VESPER_APP_NAME),
            )
            .buttons(vec![activity::Button::new(
                WEBSITE_BUTTON_LABEL,
                WEBSITE_BUTTON_URL,
            )]);
        if let Err(err) = c.set_activity(act) {
            debug!(error = %err, "failed to update idle Discord Rich Presence");
            *connected = false;
        }
    }

    fn run_discord_worker(rx: mpsc::Receiver<DiscordCmd>, enabled_flag: Arc<AtomicBool>) {
        let mut enabled = false;
        let mut app_id = DEFAULT_DISCORD_APP_ID.to_string();
        let mut client: Option<DiscordIpcClient> = None;
        let mut connected = false;
        let mut last_connect_attempt: Option<Instant> = None;
        let mut has_active_track = false;

        while let Ok(cmd) = rx.recv() {
            match cmd {
                DiscordCmd::SetConfig {
                    enabled: next_enabled,
                    app_id: next_id,
                } => {
                    let was_enabled = enabled;
                    let id_changed = next_id != app_id;
                    enabled = next_enabled;
                    enabled_flag.store(next_enabled, Ordering::Relaxed);
                    if id_changed {
                        app_id = next_id;
                        if let Some(mut old) = client.take() {
                            if connected {
                                let _ = old.clear_activity();
                            }
                            let _ = old.close();
                        }
                        connected = false;
                        last_connect_attempt = None;
                    }
                    if !enabled {
                        has_active_track = false;
                        if let Some(c) = client.as_mut() {
                            if connected {
                                let _ = c.clear_activity();
                            }
                        }
                    } else if (!was_enabled || id_changed)
                        && !has_active_track
                        && ensure_connected(
                            &mut client,
                            &mut connected,
                            &mut last_connect_attempt,
                            &app_id,
                        )
                    {
                        if let Some(c) = client.as_mut() {
                            publish_idle_activity(c, &mut connected);
                        }
                    }
                }
                DiscordCmd::Clear => {
                    has_active_track = false;
                    if let Some(c) = client.as_mut() {
                        if connected && c.clear_activity().is_err() {
                            connected = false;
                        }
                    }
                }
                DiscordCmd::SetIdle => {
                    has_active_track = false;
                    if !enabled {
                        continue;
                    }
                    if !ensure_connected(
                        &mut client,
                        &mut connected,
                        &mut last_connect_attempt,
                        &app_id,
                    ) {
                        continue;
                    }
                    if let Some(c) = client.as_mut() {
                        publish_idle_activity(c, &mut connected);
                    }
                }
                DiscordCmd::UpdateTrack {
                    title,
                    artist,
                    album,
                    artwork_url,
                    duration_ms,
                    position_ms,
                } => {
                    if !enabled {
                        continue;
                    }
                    has_active_track = true;
                    if !ensure_connected(
                        &mut client,
                        &mut connected,
                        &mut last_connect_attempt,
                        &app_id,
                    ) {
                        continue;
                    }

                    if let Some(c) = client.as_mut() {
                        let now_ms = Utc::now().timestamp_millis();
                        let start_ms = now_ms.saturating_sub(i64::try_from(position_ms).unwrap_or(0));

                        let mut act = activity::Activity::new()
                            .activity_type(activity::ActivityType::Listening)
                            .name(VESPER_APP_NAME)
                            .details(title.as_str())
                            .state(artist.as_str());

                        if duration_ms > 0 {
                            let end_ms = start_ms
                                .saturating_add(i64::try_from(duration_ms).unwrap_or(0));
                            act = act.timestamps(
                                activity::Timestamps::new().start(start_ms).end(end_ms),
                            );
                        } else {
                            act = act.timestamps(activity::Timestamps::new().start(start_ms));
                        }

                        let large_art = artwork_url
                            .as_deref()
                            .map(str::trim)
                            .filter(|u| u.starts_with("http://") || u.starts_with("https://"))
                            .unwrap_or(VESPER_LOGO_URL);
                        let large_caption = album
                            .as_deref()
                            .map(str::trim)
                            .filter(|a| !a.is_empty())
                            .unwrap_or(VESPER_APP_NAME);

                        let assets = activity::Assets::new()
                            .large_image(large_art)
                            .large_text(large_caption)
                            .small_image(VESPER_LOGO_URL)
                            .small_text(VESPER_APP_NAME);
                        act = act
                            .assets(assets)
                            .buttons(vec![activity::Button::new(
                                WEBSITE_BUTTON_LABEL,
                                WEBSITE_BUTTON_URL,
                            )]);

                        if let Err(err) = c.set_activity(act) {
                            debug!(error = %err, "failed to update Discord Rich Presence");
                            connected = false;
                        }
                    }
                }
            }
        }

        if let Some(mut c) = client {
            if connected {
                let _ = c.clear_activity();
            }
            let _ = c.close();
        }
    }
}

#[cfg(any(target_os = "android", target_os = "ios"))]
mod platform {
    use std::sync::atomic::{AtomicBool, Ordering};

    use agmusic_plugin_api::Track;

    /// Zero-cost Discord Rich Presence stub for mobile platforms.
    pub struct DiscordRpcService {
        enabled: AtomicBool,
    }

    impl Default for DiscordRpcService {
        fn default() -> Self {
            Self::new()
        }
    }

    impl DiscordRpcService {
        /// Creates a no-op [`DiscordRpcService`] on mobile platforms.
        pub fn new() -> Self {
            Self {
                enabled: AtomicBool::new(false),
            }
        }

        /// Returns whether Discord Rich Presence is toggled on.
        pub fn is_enabled(&self) -> bool {
            self.enabled.load(Ordering::Relaxed)
        }

        /// Records enabled state without starting any background IPC thread on mobile.
        pub fn set_config(&self, enabled: bool, _app_id: Option<String>) {
            self.enabled.store(enabled, Ordering::Relaxed);
        }

        /// No-op track presence update on mobile platforms.
        pub fn update_track(
            &self,
            _track: Option<&Track>,
            _is_playing: bool,
            _duration_ms: u64,
            _position_ms: u64,
        ) {
        }

        /// No-op idle presence update on mobile platforms.
        pub fn set_idle(&self) {}

        /// No-op presence clear on mobile platforms.
        pub fn clear(&self) {}
    }
}

pub use platform::DiscordRpcService;

#[cfg(test)]
mod tests {
    use super::*;
    use agmusic_plugin_api::Track;

    fn sample_track() -> Track {
        Track {
            id: "t-1".into(),
            plugin_id: "ytmusic".into(),
            title: "Midnight City".into(),
            artists: vec!["M83".into()],
            album: Some("Hurry Up, We're Dreaming".into()),
            album_id: None,
            duration_ms: 243_000,
            isrc: None,
            artwork_url: Some("https://img.example/cover.jpg".into()),
            explicit: Some(false),
        }
    }

    #[test]
    fn discord_service_toggles_and_updates_non_blocking_without_discord() {
        assert_eq!(DEFAULT_DISCORD_APP_ID, "1579132044141662360");
        let svc = DiscordRpcService::new();
        assert!(!svc.is_enabled());

        let track = sample_track();
        svc.update_track(Some(&track), true, 243_000, 12_000);
        svc.set_idle();

        svc.set_config(true, Some("1579132044141662360".into()));
        assert!(svc.is_enabled());
        svc.set_idle();
        svc.update_track(Some(&track), true, 243_000, 15_000);
        svc.update_track(Some(&track), false, 243_000, 15_000);
        svc.clear();

        svc.set_config(false, None);
        assert!(!svc.is_enabled());
    }
}
