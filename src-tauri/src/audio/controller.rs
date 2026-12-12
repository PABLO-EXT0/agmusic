use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, RwLock};
use std::time::{Duration, Instant};

use agmusic_plugin_api::{
    AudioStream, PlaybackState, PlaybackStatus, RepeatMode, StreamQuality, Track,
};
use async_trait::async_trait;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use tokio::sync::broadcast;
use tracing::warn;
use uuid::Uuid;

use crate::audio::logs::{AudioOutputDevice, PlaybackLogBuffer, PlaybackLogEntry};
use crate::audio::sponsorblock::{SkipSegment, SponsorBlockClient};
use crate::core::discord::DiscordRpcService;
use crate::core::{Database, PlaybackSession};
use crate::error::{AppError, AppResult};
use crate::plugins::host::StreamResolvePriority;
use crate::plugins::PluginHost;

/// Error message (inside `AppError::InvalidInput`) returned by the `*_checked` queue methods
/// when the caller's expected queue revision is stale.
pub const STALE_QUEUE_ERR: &str = "stale_queue";
const PREV_TRACK_RESTART_THRESHOLD_MS: u64 = 3_000;
const SESSION_SAVE_INTERVAL: Duration = Duration::from_secs(5);
const BACKEND_SYNC_CACHE_MS: Duration = Duration::from_millis(1_500);
const SETTING_AUTOPLAY: &str = "autoplay";
const SETTING_CROSSFADE_SECS: &str = "crossfade_secs";
const SETTING_SKIP_SILENCE: &str = "skip_silence";
const SETTING_SPONSORBLOCK_ENABLED: &str = "sponsorblock_enabled";
const SETTING_AUTO_SKIP_ON_ERROR: &str = "auto_skip_on_error";
const SETTING_DATA_SAVER: &str = "data_saver";
const SETTING_PAUSE_ON_MUTE: &str = "pause_on_mute";
const SETTING_RESUME_ON_BLUETOOTH: &str = "resume_on_bluetooth";
const SETTING_AUDIO_OUTPUT_DEVICE: &str = "audio_output_device";
const SETTING_BLOCKED_ARTISTS: &str = "blocked_artists";
const SETTING_DISLIKED_TRACKS: &str = "disliked_tracks";
const SETTING_HIDE_EXPLICIT: &str = "hide_explicit";
const SETTING_HIDE_VIDEO_SONGS: &str = "hide_video_songs";
const SETTING_HIDE_SHORTS: &str = "hide_shorts";
/// A 403 is retried at most once (fresh resolve); repeated 403s mean a PO-token wall, not expiry.
#[cfg(not(test))]
const BACKEND_LOAD_TIMEOUT: Duration = Duration::from_secs(15);
#[cfg(test)]
const BACKEND_LOAD_TIMEOUT: Duration = Duration::from_millis(200);
const PLAYBACK_403_MAX_RETRIES: usize = 1;
const PLAYBACK_403_RETRY_BACKOFFS_MS: [u64; 1] = [250];
/// Hard cap on stream resolution so a hung resolver can never leave status stuck on `Loading`.
const RESOLVE_STREAM_TIMEOUT: Duration = Duration::from_secs(12);
const MAX_AUTO_SKIP_CONSECUTIVE_FAILURES: usize = 3;

/// Live playback state snapshot returned by [`AudioBackend::get_snapshot`].
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct BackendPlaybackSnapshot {
    pub position_ms: u64,
    pub duration_ms: u64,
    pub is_playing: bool,
    pub ended: bool,
    pub pending_action: Option<String>,
}

/// Sleep timer scheduling mode.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SleepTimerMode {
    #[default]
    Off,
    Minutes(u32),
    EndOfTrack,
}

/// Current sleep timer configuration and remaining countdown seconds (when timed).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SleepTimerState {
    pub mode: SleepTimerMode,
    pub remaining_seconds: Option<u64>,
}

#[derive(Debug, Default, Clone)]
struct SleepTimerInner {
    mode: SleepTimerMode,
    deadline: Option<Instant>,
}

/// Platform audio engine abstraction.
#[async_trait]
pub trait AudioBackend: Send + Sync {
    async fn load_and_play(&self, track: &Track, stream: &AudioStream) -> AppResult<()>;
    async fn pause(&self) -> AppResult<()>;
    async fn resume(&self) -> AppResult<()>;
    async fn seek(&self, position_ms: u64) -> AppResult<()>;
    async fn set_volume(&self, volume: f32) -> AppResult<()>;
    async fn stop(&self) -> AppResult<()>;

    async fn get_snapshot(&self) -> Option<BackendPlaybackSnapshot> {
        None
    }

    async fn set_playback_speed(&self, _speed: f32) -> AppResult<()> {
        Ok(())
    }

    async fn set_normalization(&self, _enabled: bool) -> AppResult<()> {
        Ok(())
    }

    async fn prebuffer_stream(&self, _track: &Track, _stream: &AudioStream) {}

    async fn set_skip_silence(&self, _enabled: bool) -> AppResult<()> {
        Ok(())
    }

    async fn set_crossfade_secs(&self, _secs: u32) -> AppResult<()> {
        Ok(())
    }

    async fn list_output_devices(&self) -> AppResult<Vec<AudioOutputDevice>> {
        Ok(Vec::new())
    }

    async fn set_output_device(&self, _device_id: Option<String>) -> AppResult<()> {
        Ok(())
    }

    async fn set_pause_on_mute(&self, _enabled: bool) -> AppResult<()> {
        Ok(())
    }

    async fn set_resume_on_bluetooth(&self, _enabled: bool) -> AppResult<()> {
        Ok(())
    }
}

#[derive(Debug, Default, Clone)]
struct SimulatedBackendState {
    current_url: Option<String>,
    playing: bool,
    position_ms: u64,
    volume: f32,
    speed: f32,
    normalization: bool,
    skip_silence: bool,
    crossfade_secs: u32,
    output_device: Option<String>,
    pause_on_mute: bool,
    resume_on_bluetooth: bool,
}

/// In-memory [`AudioBackend`] for deterministic state machine testing and desktop bring-up.
#[derive(Debug)]
pub struct SimulatedAudioBackend {
    inner: RwLock<SimulatedBackendState>,
}

impl Default for SimulatedAudioBackend {
    fn default() -> Self {
        Self {
            inner: RwLock::new(SimulatedBackendState {
                current_url: None,
                playing: false,
                position_ms: 0,
                volume: 1.0,
                speed: 1.0,
                normalization: false,
                skip_silence: false,
                crossfade_secs: 0,
                output_device: None,
                pause_on_mute: false,
                resume_on_bluetooth: false,
            }),
        }
    }
}

#[async_trait]
impl AudioBackend for SimulatedAudioBackend {
    async fn load_and_play(&self, _track: &Track, stream: &AudioStream) -> AppResult<()> {
        let mut guard = self
            .inner
            .write()
            .map_err(|_| AppError::Audio("audio backend lock poisoned".into()))?;
        guard.current_url = Some(stream.url.clone());
        guard.playing = true;
        guard.position_ms = 0;
        Ok(())
    }

    async fn pause(&self) -> AppResult<()> {
        let mut guard = self
            .inner
            .write()
            .map_err(|_| AppError::Audio("audio backend lock poisoned".into()))?;
        guard.playing = false;
        Ok(())
    }

    async fn resume(&self) -> AppResult<()> {
        let mut guard = self
            .inner
            .write()
            .map_err(|_| AppError::Audio("audio backend lock poisoned".into()))?;
        if guard.current_url.is_none() {
            return Err(AppError::Audio("no stream loaded".into()));
        }
        guard.playing = true;
        Ok(())
    }

    async fn seek(&self, position_ms: u64) -> AppResult<()> {
        let mut guard = self
            .inner
            .write()
            .map_err(|_| AppError::Audio("audio backend lock poisoned".into()))?;
        guard.position_ms = position_ms;
        Ok(())
    }

    async fn set_volume(&self, volume: f32) -> AppResult<()> {
        let mut guard = self
            .inner
            .write()
            .map_err(|_| AppError::Audio("audio backend lock poisoned".into()))?;
        guard.volume = volume;
        Ok(())
    }

    async fn stop(&self) -> AppResult<()> {
        let mut guard = self
            .inner
            .write()
            .map_err(|_| AppError::Audio("audio backend lock poisoned".into()))?;
        guard.playing = false;
        guard.position_ms = 0;
        Ok(())
    }

    async fn set_playback_speed(&self, speed: f32) -> AppResult<()> {
        let mut guard = self
            .inner
            .write()
            .map_err(|_| AppError::Audio("audio backend lock poisoned".into()))?;
        guard.speed = speed;
        Ok(())
    }

    async fn set_normalization(&self, enabled: bool) -> AppResult<()> {
        let mut guard = self
            .inner
            .write()
            .map_err(|_| AppError::Audio("audio backend lock poisoned".into()))?;
        guard.normalization = enabled;
        Ok(())
    }

    async fn set_skip_silence(&self, enabled: bool) -> AppResult<()> {
        let mut guard = self
            .inner
            .write()
            .map_err(|_| AppError::Audio("audio backend lock poisoned".into()))?;
        guard.skip_silence = enabled;
        Ok(())
    }

    async fn set_crossfade_secs(&self, secs: u32) -> AppResult<()> {
        let mut guard = self
            .inner
            .write()
            .map_err(|_| AppError::Audio("audio backend lock poisoned".into()))?;
        guard.crossfade_secs = secs.min(12);
        Ok(())
    }

    async fn set_output_device(&self, device_id: Option<String>) -> AppResult<()> {
        let mut guard = self
            .inner
            .write()
            .map_err(|_| AppError::Audio("audio backend lock poisoned".into()))?;
        guard.output_device = device_id;
        Ok(())
    }

    async fn set_pause_on_mute(&self, enabled: bool) -> AppResult<()> {
        let mut guard = self
            .inner
            .write()
            .map_err(|_| AppError::Audio("audio backend lock poisoned".into()))?;
        guard.pause_on_mute = enabled;
        Ok(())
    }

    async fn set_resume_on_bluetooth(&self, enabled: bool) -> AppResult<()> {
        let mut guard = self
            .inner
            .write()
            .map_err(|_| AppError::Audio("audio backend lock poisoned".into()))?;
        guard.resume_on_bluetooth = enabled;
        Ok(())
    }
}

#[derive(Debug, Default)]
struct ContentFilterConfig {
    blocked_artists: Vec<String>,
    disliked_tracks: Vec<String>,
    hide_explicit: bool,
    hide_video_songs: bool,
    hide_shorts: bool,
}

impl ContentFilterConfig {
    fn load(db: &Database) -> Self {
        Self {
            blocked_artists: parse_string_list_setting(db, SETTING_BLOCKED_ARTISTS)
                .into_iter()
                .map(|s| s.to_ascii_lowercase())
                .collect(),
            disliked_tracks: parse_string_list_setting(db, SETTING_DISLIKED_TRACKS),
            hide_explicit: read_bool_setting(db, SETTING_HIDE_EXPLICIT, false),
            hide_video_songs: read_bool_setting(db, SETTING_HIDE_VIDEO_SONGS, false),
            hide_shorts: read_bool_setting(db, SETTING_HIDE_SHORTS, false),
        }
    }

    fn is_track_filtered(&self, track: &Track) -> bool {
        if self.hide_explicit && track.explicit == Some(true) {
            return true;
        }
        if self.hide_video_songs && is_video_song_title(&track.title) {
            return true;
        }
        if self.hide_shorts && is_short_track(track) {
            return true;
        }
        if !self.blocked_artists.is_empty()
            && track.artists.iter().any(|artist| {
                let lower = artist.trim().to_ascii_lowercase();
                self.blocked_artists.iter().any(|b| b == &lower)
            })
        {
            return true;
        }
        if !self.disliked_tracks.is_empty() {
            let scoped = format!("{}:{}", track.plugin_id, track.id);
            if self
                .disliked_tracks
                .iter()
                .any(|d| d == &track.id || d == &scoped)
            {
                return true;
            }
        }
        false
    }
}

fn read_bool_setting(db: &Database, key: &str, default: bool) -> bool {
    match db.get_setting(key).ok().flatten().as_deref() {
        Some("true") => true,
        Some("false") => false,
        _ => default,
    }
}

fn read_u32_setting(db: &Database, key: &str, default: u32) -> u32 {
    db.get_setting(key)
        .ok()
        .flatten()
        .and_then(|v| v.trim().parse::<u32>().ok())
        .unwrap_or(default)
}

fn parse_string_list_setting(db: &Database, key: &str) -> Vec<String> {
    let Some(raw) = db.get_setting(key).ok().flatten() else {
        return Vec::new();
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    if let Ok(parsed) = serde_json::from_str::<Vec<String>>(trimmed) {
        return parsed
            .into_iter()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect();
    }
    trimmed
        .split(',')
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect()
}

fn is_video_song_title(title: &str) -> bool {
    let lower = title.to_ascii_lowercase();
    lower.contains("official video")
        || lower.contains("official music video")
        || lower.contains("music video")
        || lower.contains("(video)")
        || lower.contains("[video]")
        || lower.contains("(mv)")
        || lower.contains("[mv]")
}

fn is_short_track(track: &Track) -> bool {
    let lower = track.title.to_ascii_lowercase();
    (track.duration_ms > 0 && track.duration_ms <= 60_000)
        || lower.contains("#shorts")
        || lower.contains("(short)")
        || lower.contains("[short]")
}

/// Coordinates playback state, queue mutations, offline playback, session restore, sleep timer, and the [`AudioBackend`].
pub struct PlaybackController {
    plugin_host: Arc<PluginHost>,
    backend: Arc<dyn AudioBackend>,
    db: Arc<Database>,
    state: RwLock<PlaybackState>,
    sleep_timer: RwLock<SleepTimerInner>,
    last_session_save: RwLock<Option<Instant>>,
    last_backend_sync: RwLock<Option<Instant>>,
    play_generation: AtomicU64,
    crossfaded_generation: AtomicU64,
    logs: Arc<PlaybackLogBuffer>,
    sponsorblock: Arc<SponsorBlockClient>,
    discord: Arc<DiscordRpcService>,
    crossfade_secs: AtomicU32,
    skip_silence: AtomicBool,
    sponsorblock_enabled: AtomicBool,
    auto_skip_on_error: AtomicBool,
    data_saver: AtomicBool,
    pause_on_mute: AtomicBool,
    resume_on_bluetooth: AtomicBool,
    current_skip_segments: Arc<RwLock<Option<(String, Vec<SkipSegment>)>>>,
    last_sponsorblock_skip: RwLock<Option<(String, u64, Instant)>>,
    /// Push channel notified after state mutations (consumed by the remote control server).
    state_tx: broadcast::Sender<PlaybackState>,
    /// `(queue fingerprint, revision)`; the revision increments whenever the queue changes.
    queue_revision: std::sync::Mutex<(u64, u64)>,
    scrobble_tracker: std::sync::Mutex<crate::plugins::scrobble::ScrobbleTracker>,
}

impl PlaybackController {
    pub fn new(
        plugin_host: Arc<PluginHost>,
        backend: Arc<dyn AudioBackend>,
        db: Arc<Database>,
    ) -> Self {
        let crossfade_secs = read_u32_setting(&db, SETTING_CROSSFADE_SECS, 0).min(12);
        let skip_silence = read_bool_setting(&db, SETTING_SKIP_SILENCE, false);
        let sponsorblock_enabled = read_bool_setting(&db, SETTING_SPONSORBLOCK_ENABLED, false);
        let auto_skip_on_error = read_bool_setting(&db, SETTING_AUTO_SKIP_ON_ERROR, false);
        let data_saver = read_bool_setting(&db, SETTING_DATA_SAVER, false);
        let pause_on_mute = read_bool_setting(&db, SETTING_PAUSE_ON_MUTE, false);
        let resume_on_bluetooth = read_bool_setting(&db, SETTING_RESUME_ON_BLUETOOTH, false);

        Self {
            plugin_host,
            backend,
            db,
            state: RwLock::new(PlaybackState::default()),
            sleep_timer: RwLock::new(SleepTimerInner::default()),
            last_session_save: RwLock::new(None),
            last_backend_sync: RwLock::new(None),
            play_generation: AtomicU64::new(0),
            crossfaded_generation: AtomicU64::new(0),
            logs: Arc::new(PlaybackLogBuffer::new()),
            sponsorblock: Arc::new(SponsorBlockClient::new()),
            discord: Arc::new(DiscordRpcService::new()),
            crossfade_secs: AtomicU32::new(crossfade_secs),
            skip_silence: AtomicBool::new(skip_silence),
            sponsorblock_enabled: AtomicBool::new(sponsorblock_enabled),
            auto_skip_on_error: AtomicBool::new(auto_skip_on_error),
            data_saver: AtomicBool::new(data_saver),
            pause_on_mute: AtomicBool::new(pause_on_mute),
            resume_on_bluetooth: AtomicBool::new(resume_on_bluetooth),
            current_skip_segments: Arc::new(RwLock::new(None)),
            last_sponsorblock_skip: RwLock::new(None),
            state_tx: broadcast::channel(64).0,
            queue_revision: std::sync::Mutex::new((0, 0)),
            scrobble_tracker: std::sync::Mutex::new(Default::default()),
        }
    }

    /// Plugin host used to resolve catalog data (remote control library browsing).
    pub fn plugin_host(&self) -> &Arc<PluginHost> {
        &self.plugin_host
    }

    /// Local database handle (likes, playlists, track cache).
    pub fn db(&self) -> &Arc<Database> {
        &self.db
    }

    /// Subscribes to playback state change notifications.
    pub fn subscribe(&self) -> broadcast::Receiver<PlaybackState> {
        self.state_tx.subscribe()
    }

    /// Returns the current queue revision, which increases whenever the queue contents or
    /// order change (detected lazily from a fingerprint, so every mutation path is covered).
    pub fn queue_revision(&self) -> u64 {
        match self.state.read() {
            Ok(guard) => self.revision_for(&guard.queue),
            Err(_) => 0,
        }
    }

    fn check_revision_locked(&self, state: &PlaybackState, expected: Option<u64>) -> AppResult<()> {
        match expected {
            Some(rev) if self.revision_for(&state.queue) != rev => {
                Err(AppError::InvalidInput(STALE_QUEUE_ERR.to_string()))
            }
            _ => Ok(()),
        }
    }

    fn revision_for(&self, queue: &[Track]) -> u64 {
        use std::hash::{Hash, Hasher};
        let mut hasher = std::collections::hash_map::DefaultHasher::new();
        for t in queue {
            t.plugin_id.hash(&mut hasher);
            t.id.hash(&mut hasher);
        }
        queue.len().hash(&mut hasher);
        let fingerprint = hasher.finish();
        let Ok(mut guard) = self.queue_revision.lock() else {
            return 0;
        };
        if guard.0 != fingerprint || guard.1 == 0 {
            guard.0 = fingerprint;
            guard.1 += 1;
        }
        guard.1
    }

    /// Replaces the shared [`PlaybackLogBuffer`], [`SponsorBlockClient`], and [`DiscordRpcService`].
    pub fn with_services(
        mut self,
        logs: Arc<PlaybackLogBuffer>,
        sponsorblock: Arc<SponsorBlockClient>,
        discord: Arc<DiscordRpcService>,
    ) -> Self {
        self.logs = logs;
        self.sponsorblock = sponsorblock;
        self.discord = discord;
        self
    }

    /// Attaches a custom [`PlaybackLogBuffer`].
    pub fn with_logs(mut self, logs: Arc<PlaybackLogBuffer>) -> Self {
        self.logs = logs;
        self
    }

    /// Attaches a custom [`SponsorBlockClient`].
    pub fn with_sponsorblock(mut self, sponsorblock: Arc<SponsorBlockClient>) -> Self {
        self.sponsorblock = sponsorblock;
        self
    }

    /// Attaches a custom [`DiscordRpcService`].
    pub fn with_discord(mut self, discord: Arc<DiscordRpcService>) -> Self {
        self.discord = discord;
        self
    }

    /// Returns a reference to the shared diagnostic [`PlaybackLogBuffer`].
    pub fn log_buffer(&self) -> &Arc<PlaybackLogBuffer> {
        &self.logs
    }

    /// Returns a reference to the shared [`DiscordRpcService`].
    pub fn discord(&self) -> &Arc<DiscordRpcService> {
        &self.discord
    }

    /// Resolves and starts playing `track`, optionally replacing the active queue.
    pub async fn play_track(
        &self,
        track: Track,
        queue: Option<Vec<Track>>,
        quality: Option<StreamQuality>,
    ) -> AppResult<PlaybackState> {
        let target_index = {
            let mut guard = self
                .state
                .write()
                .map_err(|_| AppError::Audio("playback state lock poisoned".into()))?;

            if let Some(mut new_queue) = queue {
                let idx = new_queue
                    .iter()
                    .position(|t| t.id == track.id && t.plugin_id == track.plugin_id)
                    .unwrap_or_else(|| {
                        new_queue.push(track.clone());
                        new_queue.len() - 1
                    });
                guard.queue = new_queue;
                idx
            } else if let Some(idx) = guard
                .queue
                .iter()
                .position(|t| t.id == track.id && t.plugin_id == track.plugin_id)
            {
                idx
            } else {
                guard.queue.push(track.clone());
                guard.queue.len() - 1
            }
        };

        self.play_at_index(target_index, quality).await
    }

    /// Toggles between `Playing` and `Paused` for the active track.
    ///
    /// If playback is `Idle` or `Paused` without a loaded stream (such as after restoring
    /// a session on startup or a transient resolution failure), resolves and loads the track
    /// first, seeking back to any restored position.
    pub async fn toggle_play_pause(&self) -> AppResult<PlaybackState> {
        let (current_status, has_stream, queue_index, saved_position_ms) = {
            let guard = self
                .state
                .read()
                .map_err(|_| AppError::Audio("playback state lock poisoned".into()))?;
            if guard.current_track.is_none() {
                return Err(AppError::Audio("no active track".into()));
            }
            (
                guard.status,
                guard.current_stream.is_some(),
                guard.queue_index,
                guard.position_ms,
            )
        };

        if current_status == PlaybackStatus::Loading {
            // A load is in flight (possibly stuck). Never surface "still loading": cancel it by
            // restarting playback of the current queue entry, or no-op when there is no queue slot.
            return match queue_index {
                Some(idx) => self.play_at_index(idx, None).await,
                None => self.get_state(),
            };
        }

        if matches!(
            current_status,
            PlaybackStatus::Idle | PlaybackStatus::Paused | PlaybackStatus::Error
        ) && !has_stream
        {
            let mut state = match queue_index {
                Some(idx) => self.play_at_index(idx, None).await?,
                None => return Err(AppError::Audio("no active track".into())),
            };
            if saved_position_ms > 0 {
                state = self.seek_to(saved_position_ms).await?;
            }
            return Ok(state);
        }

        let next_status = match current_status {
            PlaybackStatus::Playing => {
                self.backend.pause().await?;
                PlaybackStatus::Paused
            }
            PlaybackStatus::Paused | PlaybackStatus::Idle | PlaybackStatus::Error => {
                self.backend.resume().await?;
                PlaybackStatus::Playing
            }
            PlaybackStatus::Loading => return self.get_state(),
        };

        let snapshot = {
            let mut guard = self
                .state
                .write()
                .map_err(|_| AppError::Audio("playback state lock poisoned".into()))?;
            guard.status = next_status;
            guard.clone()
        };
        self.persist_session_from_state(&snapshot);
        self.update_discord_from_state(&snapshot);
        Ok(snapshot)
    }

    /// Seeks the active track to `position_ms` (clamped to track duration when known).
    pub async fn seek_to(&self, position_ms: u64) -> AppResult<PlaybackState> {
        let clamped = {
            let guard = self
                .state
                .read()
                .map_err(|_| AppError::Audio("playback state lock poisoned".into()))?;
            if guard.current_track.is_none() {
                return Err(AppError::Audio("no active track".into()));
            }
            if guard.duration_ms > 0 {
                position_ms.min(guard.duration_ms)
            } else {
                position_ms
            }
        };

        self.backend.seek(clamped).await?;

        let snapshot = {
            let mut guard = self
                .state
                .write()
                .map_err(|_| AppError::Audio("playback state lock poisoned".into()))?;
            guard.position_ms = clamped;
            guard.clone()
        };
        self.persist_session_from_state(&snapshot);
        self.update_discord_from_state(&snapshot);
        Ok(snapshot)
    }

    /// Advances to the next track according to `repeat_mode`, `shuffle`, and content filters.
    pub async fn next_track(&self) -> AppResult<PlaybackState> {
        let filters = ContentFilterConfig::load(&self.db);
        let next_index = {
            let guard = self
                .state
                .read()
                .map_err(|_| AppError::Audio("playback state lock poisoned".into()))?;

            if guard.queue.is_empty() {
                return Err(AppError::Audio("queue is empty".into()));
            }

            let current_idx = guard.queue_index.unwrap_or(0).min(guard.queue.len() - 1);
            pick_next_queue_index(
                &guard.queue,
                current_idx,
                guard.repeat_mode,
                guard.shuffle,
                &filters,
                true,
            )
        };

        match next_index {
            Some(idx) => self.play_at_index(idx, None).await,
            None => {
                self.backend.stop().await?;
                let snapshot = {
                    let mut guard = self
                        .state
                        .write()
                        .map_err(|_| AppError::Audio("playback state lock poisoned".into()))?;
                    guard.status = PlaybackStatus::Idle;
                    guard.position_ms = 0;
                    guard.clone()
                };
                self.persist_session_from_state(&snapshot);
                self.discord.set_idle();
                return Ok(snapshot);
            }
        }
    }

    /// Restarts the current track if past 3 seconds, or navigates to the previous queued track.
    pub async fn prev_track(&self) -> AppResult<PlaybackState> {
        let (should_restart, prev_index) = {
            let guard = self
                .state
                .read()
                .map_err(|_| AppError::Audio("playback state lock poisoned".into()))?;

            if guard.queue.is_empty() {
                return Err(AppError::Audio("queue is empty".into()));
            }

            if guard.position_ms > PREV_TRACK_RESTART_THRESHOLD_MS {
                (true, 0)
            } else {
                let current_idx = guard.queue_index.unwrap_or(0).min(guard.queue.len() - 1);
                let prev = if current_idx > 0 {
                    current_idx - 1
                } else if guard.repeat_mode == RepeatMode::All {
                    guard.queue.len() - 1
                } else {
                    0
                };
                (false, prev)
            }
        };

        if should_restart {
            return self.seek_to(0).await;
        }

        self.play_at_index(prev_index, None).await
    }

    /// Sets output volume in `[0.0, 1.0]`, pausing active playback when `pause_on_mute` is enabled.
    pub async fn set_volume(&self, volume: f32) -> AppResult<PlaybackState> {
        if !volume.is_finite() {
            return Err(AppError::InvalidInput("volume must be finite".into()));
        }
        let clamped = volume.clamp(0.0, 1.0);
        self.backend.set_volume(clamped).await?;

        let should_pause = self.is_pause_on_mute() && clamped <= 0.001 && {
            let guard = self
                .state
                .read()
                .map_err(|_| AppError::Audio("playback state lock poisoned".into()))?;
            guard.status == PlaybackStatus::Playing
        };

        if should_pause {
            self.backend.pause().await?;
            self.logs
                .push("info", "playback", "Paused playback on mute");
        }

        let snapshot = {
            let mut guard = self
                .state
                .write()
                .map_err(|_| AppError::Audio("playback state lock poisoned".into()))?;
            guard.volume = clamped;
            if should_pause {
                guard.status = PlaybackStatus::Paused;
            }
            guard.clone()
        };
        // Notify subscribers (remote phones, desktop UI bridge) of every volume change, whichever
        // path (slider, phone remote, hardware keys) made it.
        if self.state_tx.receiver_count() > 0 {
            let _ = self.state_tx.send(snapshot.clone());
        }
        if should_pause {
            self.persist_session_from_state(&snapshot);
            self.update_discord_from_state(&snapshot);
        }
        Ok(snapshot)
    }

    /// Updates queue repeat mode (`off`, `all`, or `one`).
    pub fn set_repeat_mode(&self, repeat_mode: RepeatMode) -> AppResult<PlaybackState> {
        let snapshot = {
            let mut guard = self
                .state
                .write()
                .map_err(|_| AppError::Audio("playback state lock poisoned".into()))?;
            guard.repeat_mode = repeat_mode;
            guard.clone()
        };
        self.persist_session_from_state(&snapshot);
        Ok(snapshot)
    }

    /// Toggles shuffle mode.
    pub fn toggle_shuffle(&self) -> AppResult<PlaybackState> {
        let snapshot = {
            let mut guard = self
                .state
                .write()
                .map_err(|_| AppError::Audio("playback state lock poisoned".into()))?;
            guard.shuffle = !guard.shuffle;
            guard.clone()
        };
        self.persist_session_from_state(&snapshot);
        Ok(snapshot)
    }

    /// Appends a track to the end of the playback queue.
    pub fn enqueue_track(&self, track: Track) -> AppResult<PlaybackState> {
        let snapshot = {
            let mut guard = self
                .state
                .write()
                .map_err(|_| AppError::Audio("playback state lock poisoned".into()))?;
            guard.queue.push(track);
            guard.clone()
        };
        self.persist_session_from_state(&snapshot);
        Ok(snapshot)
    }

    /// Inserts `track` immediately after the currently active track (or at index 0 if idle).
    pub fn play_next(&self, track: Track) -> AppResult<PlaybackState> {
        let snapshot = {
            let mut guard = self
                .state
                .write()
                .map_err(|_| AppError::Audio("playback state lock poisoned".into()))?;
            let insert_idx = match guard.queue_index {
                Some(idx) => (idx + 1).min(guard.queue.len()),
                None => 0,
            };
            guard.queue.insert(insert_idx, track);
            guard.clone()
        };
        self.persist_session_from_state(&snapshot);
        Ok(snapshot)
    }

    /// Appends all `tracks` to the end of the queue (duplicates allowed). If nothing is
    /// currently playing, starts playing the first added track.
    pub async fn enqueue_tracks(&self, tracks: Vec<Track>) -> AppResult<PlaybackState> {
        if tracks.is_empty() {
            return self.get_state();
        }
        let (snapshot, start_idx) = {
            let mut guard = self
                .state
                .write()
                .map_err(|_| AppError::Audio("playback state lock poisoned".into()))?;
            let idle = matches!(guard.status, PlaybackStatus::Idle | PlaybackStatus::Error);
            let first_idx = guard.queue.len();
            guard.queue.extend(tracks);
            (guard.clone(), idle.then_some(first_idx))
        };
        self.persist_session_from_state(&snapshot);
        match start_idx {
            Some(idx) => self.play_at_index(idx, None).await,
            None => Ok(snapshot),
        }
    }

    /// Inserts all `tracks` right after the active track, preserving order (duplicates
    /// allowed). If nothing is currently playing, starts playing the first inserted track.
    pub async fn play_next_tracks(&self, tracks: Vec<Track>) -> AppResult<PlaybackState> {
        if tracks.is_empty() {
            return self.get_state();
        }
        let (snapshot, start_idx) = {
            let mut guard = self
                .state
                .write()
                .map_err(|_| AppError::Audio("playback state lock poisoned".into()))?;
            let idle = matches!(guard.status, PlaybackStatus::Idle | PlaybackStatus::Error);
            let insert_idx = match guard.queue_index {
                Some(idx) => (idx + 1).min(guard.queue.len()),
                None => 0,
            };
            guard.queue.splice(insert_idx..insert_idx, tracks);
            (guard.clone(), idle.then_some(insert_idx))
        };
        self.persist_session_from_state(&snapshot);
        match start_idx {
            Some(idx) => self.play_at_index(idx, None).await,
            None => Ok(snapshot),
        }
    }

    /// Removes the track at `index` from the queue while keeping `queue_index` valid.
    pub fn remove_from_queue(&self, index: usize) -> AppResult<PlaybackState> {
        self.remove_from_queue_checked(index, None)
    }

    /// Like [`Self::remove_from_queue`], but fails with [`STALE_QUEUE_ERR`] if `expected_revision`
    /// no longer matches, checked under the same state write lock as the mutation.
    pub fn remove_from_queue_checked(
        &self,
        index: usize,
        expected_revision: Option<u64>,
    ) -> AppResult<PlaybackState> {
        let snapshot = {
            let mut guard = self
                .state
                .write()
                .map_err(|_| AppError::Audio("playback state lock poisoned".into()))?;
            self.check_revision_locked(&guard, expected_revision)?;
            if index >= guard.queue.len() {
                return Err(AppError::InvalidInput(
                    "queue index out of bounds".to_string(),
                ));
            }
            guard.queue.remove(index);
            guard.queue_index = match guard.queue_index {
                Some(cur) if index < cur => Some(cur - 1),
                Some(cur) if index == cur => {
                    if guard.queue.is_empty() {
                        None
                    } else {
                        Some(cur.min(guard.queue.len() - 1))
                    }
                }
                other => other,
            };
            guard.clone()
        };
        self.persist_session_from_state(&snapshot);
        Ok(snapshot)
    }

    /// Moves a queued item from `from_index` to `to_index` and keeps `queue_index` aligned.
    pub fn reorder_queue(&self, from_index: usize, to_index: usize) -> AppResult<PlaybackState> {
        self.reorder_queue_checked(from_index, to_index, None)
    }

    /// Like [`Self::reorder_queue`] with an atomic revision check (see [`Self::remove_from_queue_checked`]).
    pub fn reorder_queue_checked(
        &self,
        from_index: usize,
        to_index: usize,
        expected_revision: Option<u64>,
    ) -> AppResult<PlaybackState> {
        let snapshot = {
            let mut guard = self
                .state
                .write()
                .map_err(|_| AppError::Audio("playback state lock poisoned".into()))?;
            self.check_revision_locked(&guard, expected_revision)?;
            let len = guard.queue.len();
            if from_index >= len || to_index >= len {
                return Err(AppError::InvalidInput(
                    "queue reorder index out of bounds".to_string(),
                ));
            }
            if from_index != to_index {
                let item = guard.queue.remove(from_index);
                guard.queue.insert(to_index, item);
                guard.queue_index = match guard.queue_index {
                    Some(cur) if cur == from_index => Some(to_index),
                    Some(cur) if from_index < cur && cur <= to_index => Some(cur - 1),
                    Some(cur) if to_index <= cur && cur < from_index => Some(cur + 1),
                    other => other,
                };
            }
            guard.clone()
        };
        self.persist_session_from_state(&snapshot);
        Ok(snapshot)
    }

    /// Stops playback and clears the queue and current track.
    pub async fn clear_queue(&self) -> AppResult<PlaybackState> {
        self.backend.stop().await?;
        let snapshot = {
            let mut guard = self
                .state
                .write()
                .map_err(|_| AppError::Audio("playback state lock poisoned".into()))?;
            guard.status = PlaybackStatus::Idle;
            guard.current_track = None;
            guard.current_stream = None;
            guard.position_ms = 0;
            guard.duration_ms = 0;
            guard.queue.clear();
            guard.queue_index = None;
            guard.error = None;
            guard.clone()
        };
        self.persist_session_from_state(&snapshot);
        self.discord.set_idle();
        Ok(snapshot)
    }

    /// Re-resolves and reloads the current track at its last known playback position (Android recovery).
    pub async fn reload_current_track_at_position(&self) -> AppResult<PlaybackState> {
        let (queue_index, saved_pos_ms) = {
            let guard = self
                .state
                .read()
                .map_err(|_| AppError::Audio("playback state lock poisoned".into()))?;
            (guard.queue_index, guard.position_ms)
        };
        let idx = queue_index.unwrap_or(0);
        self.play_at_index(idx, None).await?;
        if saved_pos_ms > 2_000 {
            let _ = self.seek_to(saved_pos_ms).await;
        }
        self.get_state()
    }

    /// Sets playback speed (`0.5`..=`2.0`) on the active [`AudioBackend`].
    pub async fn set_playback_speed(&self, speed: f32) -> AppResult<()> {
        if !speed.is_finite() || speed <= 0.0 {
            return Err(AppError::InvalidInput(
                "playback speed must be positive and finite".to_string(),
            ));
        }
        let clamped = speed.clamp(0.5, 2.0);
        self.backend.set_playback_speed(clamped).await
    }

    /// Enables or disables loudness normalization on the active [`AudioBackend`].
    pub async fn set_normalization(&self, enabled: bool) -> AppResult<()> {
        self.backend.set_normalization(enabled).await
    }

    /// Sets crossfade duration in seconds (`0`..=`12`, `0` disables crossfade).
    pub async fn set_crossfade_secs(&self, secs: u32) -> AppResult<()> {
        let clamped = secs.min(12);
        self.crossfade_secs.store(clamped, Ordering::Relaxed);
        let _ = self
            .db
            .set_setting(SETTING_CROSSFADE_SECS, &clamped.to_string());
        self.backend.set_crossfade_secs(clamped).await
    }

    /// Enables or disables skipping sustained silence during playback.
    pub async fn set_skip_silence(&self, enabled: bool) -> AppResult<()> {
        self.skip_silence.store(enabled, Ordering::Relaxed);
        let _ = self.db.set_setting(
            SETTING_SKIP_SILENCE,
            if enabled { "true" } else { "false" },
        );
        self.backend.set_skip_silence(enabled).await
    }

    /// Enables or disables SponsorBlock segment skipping.
    pub fn set_sponsorblock_enabled(&self, enabled: bool) -> AppResult<()> {
        self.sponsorblock_enabled.store(enabled, Ordering::Relaxed);
        self.db.set_setting(
            SETTING_SPONSORBLOCK_ENABLED,
            if enabled { "true" } else { "false" },
        )
    }

    /// Enables or disables automatic queue advance when a track fails to play.
    pub fn set_auto_skip_on_error(&self, enabled: bool) -> AppResult<()> {
        self.auto_skip_on_error.store(enabled, Ordering::Relaxed);
        self.db.set_setting(
            SETTING_AUTO_SKIP_ON_ERROR,
            if enabled { "true" } else { "false" },
        )
    }

    /// Enables or disables Data Saver mode (forces low stream quality and skips prefetch).
    pub fn set_data_saver(&self, enabled: bool) -> AppResult<()> {
        self.data_saver.store(enabled, Ordering::Relaxed);
        self.db
            .set_setting(SETTING_DATA_SAVER, if enabled { "true" } else { "false" })
    }

    /// Enables or disables automatic pause when volume is muted.
    pub async fn set_pause_on_mute(&self, enabled: bool) -> AppResult<()> {
        self.pause_on_mute.store(enabled, Ordering::Relaxed);
        let _ = self.db.set_setting(
            SETTING_PAUSE_ON_MUTE,
            if enabled { "true" } else { "false" },
        );
        self.backend.set_pause_on_mute(enabled).await
    }

    /// Enables or disables automatic resume when a Bluetooth audio device connects.
    pub async fn set_resume_on_bluetooth(&self, enabled: bool) -> AppResult<()> {
        self.resume_on_bluetooth.store(enabled, Ordering::Relaxed);
        let _ = self.db.set_setting(
            SETTING_RESUME_ON_BLUETOOTH,
            if enabled { "true" } else { "false" },
        );
        self.backend.set_resume_on_bluetooth(enabled).await
    }

    /// Returns recent structured playback diagnostic log entries.
    pub fn logs(&self) -> Vec<PlaybackLogEntry> {
        self.logs.list()
    }

    /// Clears all buffered playback diagnostic log entries.
    pub fn clear_logs(&self) {
        self.logs.clear();
    }

    /// Lists available audio output devices on the active platform backend.
    pub async fn list_audio_output_devices(&self) -> AppResult<Vec<AudioOutputDevice>> {
        self.backend.list_output_devices().await
    }

    /// Switches the active audio output device (`None` selects the system default).
    pub async fn set_audio_output_device(&self, device_id: Option<String>) -> AppResult<()> {
        let normalized = device_id
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        self.backend.set_output_device(normalized.clone()).await?;
        let _ = self.db.set_setting(
            SETTING_AUDIO_OUTPUT_DEVICE,
            normalized.as_deref().unwrap_or(""),
        );
        self.logs.push(
            "info",
            "device",
            format!(
                "Switched audio output device to {}",
                normalized.as_deref().unwrap_or("system default")
            ),
        );

        #[cfg(not(target_os = "android"))]
        {
            let active = {
                let guard = self
                    .state
                    .read()
                    .map_err(|_| AppError::Audio("playback state lock poisoned".into()))?;
                if guard.status == PlaybackStatus::Playing {
                    guard
                        .current_track
                        .clone()
                        .zip(guard.current_stream.clone())
                        .map(|(t, s)| (t, s, guard.position_ms))
                } else {
                    None
                }
            };
            if let Some((track, stream, pos_ms)) = active {
                if self.backend.load_and_play(&track, &stream).await.is_ok() && pos_ms > 0 {
                    let _ = self.backend.seek(pos_ms).await;
                }
            }
        }

        Ok(())
    }

    /// Pushes the current playback state to Discord Rich Presence.
    pub fn update_discord_presence(&self) {
        if let Ok(state) = self.get_state() {
            self.update_discord_from_state(&state);
        }
    }

    fn update_discord_from_state(&self, state: &PlaybackState) {
        self.discord.update_track(
            state.current_track.as_ref(),
            state.status == PlaybackStatus::Playing,
            state.duration_ms,
            state.position_ms,
        );
    }

    fn current_crossfade_secs(&self) -> u32 {
        self.db
            .get_setting(SETTING_CROSSFADE_SECS)
            .ok()
            .flatten()
            .and_then(|v| v.trim().parse::<u32>().ok())
            .map(|v| v.min(12))
            .unwrap_or_else(|| self.crossfade_secs.load(Ordering::Relaxed))
    }

    fn is_sponsorblock_enabled(&self) -> bool {
        self.db
            .get_setting(SETTING_SPONSORBLOCK_ENABLED)
            .ok()
            .flatten()
            .map(|v| v == "true")
            .unwrap_or_else(|| self.sponsorblock_enabled.load(Ordering::Relaxed))
    }

    fn is_auto_skip_on_error(&self) -> bool {
        self.db
            .get_setting(SETTING_AUTO_SKIP_ON_ERROR)
            .ok()
            .flatten()
            .map(|v| v == "true")
            .unwrap_or_else(|| self.auto_skip_on_error.load(Ordering::Relaxed))
    }

    fn is_data_saver_enabled(&self) -> bool {
        self.db
            .get_setting(SETTING_DATA_SAVER)
            .ok()
            .flatten()
            .map(|v| v == "true")
            .unwrap_or_else(|| self.data_saver.load(Ordering::Relaxed))
    }

    fn is_pause_on_mute(&self) -> bool {
        self.db
            .get_setting(SETTING_PAUSE_ON_MUTE)
            .ok()
            .flatten()
            .map(|v| v == "true")
            .unwrap_or_else(|| self.pause_on_mute.load(Ordering::Relaxed))
    }

    /// Configures or cancels the sleep timer.
    pub fn set_sleep_timer(&self, mode: SleepTimerMode) -> AppResult<SleepTimerState> {
        let mut guard = self
            .sleep_timer
            .write()
            .map_err(|_| AppError::Audio("sleep timer lock poisoned".into()))?;
        match mode {
            SleepTimerMode::Off => {
                guard.mode = SleepTimerMode::Off;
                guard.deadline = None;
            }
            SleepTimerMode::Minutes(0) => {
                guard.mode = SleepTimerMode::Off;
                guard.deadline = None;
            }
            SleepTimerMode::Minutes(mins) => {
                guard.mode = SleepTimerMode::Minutes(mins);
                guard.deadline = Some(Instant::now() + Duration::from_secs(u64::from(mins) * 60));
            }
            SleepTimerMode::EndOfTrack => {
                guard.mode = SleepTimerMode::EndOfTrack;
                guard.deadline = None;
            }
        }
        Ok(sleep_timer_snapshot(&guard))
    }

    /// Returns the current sleep timer mode and remaining seconds.
    pub fn get_sleep_timer(&self) -> SleepTimerState {
        match self.sleep_timer.read() {
            Ok(guard) => sleep_timer_snapshot(&guard),
            Err(_) => SleepTimerState {
                mode: SleepTimerMode::Off,
                remaining_seconds: None,
            },
        }
    }

    /// Restores the persisted playback session from SQLite in a paused state.
    pub fn restore_session(&self) -> AppResult<PlaybackState> {
        let Some(session) = self.db.load_playback_session()? else {
            return self.get_state();
        };

        if session.queue.is_empty() {
            return self.get_state();
        }

        let mut guard = self
            .state
            .write()
            .map_err(|_| AppError::Audio("playback state lock poisoned".into()))?;
        let idx = session
            .queue_index
            .map(|i| i.min(session.queue.len() - 1))
            .or(Some(0));
        let current_track = idx.and_then(|i| session.queue.get(i).cloned());
        let duration_ms = current_track.as_ref().map(|t| t.duration_ms).unwrap_or(0);

        guard.queue = session.queue;
        guard.queue_index = idx;
        guard.current_track = current_track;
        guard.current_stream = None;
        guard.status = PlaybackStatus::Paused;
        guard.position_ms = if duration_ms > 0 {
            session.position_ms.min(duration_ms)
        } else {
            session.position_ms
        };
        guard.duration_ms = duration_ms;
        guard.shuffle = session.shuffle;
        guard.repeat_mode = session.repeat_mode;
        guard.error = None;

        Ok(guard.clone())
    }

    /// Returns a snapshot of the current [`PlaybackState`].
    pub fn get_state(&self) -> AppResult<PlaybackState> {
        let guard = self
            .state
            .read()
            .map_err(|_| AppError::Audio("playback state lock poisoned".into()))?;
        Ok(guard.clone())
    }

    /// Synchronizes playback position and duration from the [`AudioBackend`] while playing,
    /// returning a snapshot of the current [`PlaybackState`] and skipping redundant JNI calls
    /// when `tick_monitor` synced recently.
    pub async fn sync_state(&self) -> AppResult<PlaybackState> {
        let is_playing = {
            let guard = self
                .state
                .read()
                .map_err(|_| AppError::Audio("playback state lock poisoned".into()))?;
            guard.status == PlaybackStatus::Playing
        };

        if is_playing {
            let recently_synced = self
                .last_backend_sync
                .read()
                .ok()
                .and_then(|g| *g)
                .is_some_and(|ts| ts.elapsed() < BACKEND_SYNC_CACHE_MS);

            if !recently_synced {
                if let Some(snap) = self.backend.get_snapshot().await {
                    if let Ok(mut sync_guard) = self.last_backend_sync.write() {
                        *sync_guard = Some(Instant::now());
                    }
                    let mut guard = self
                        .state
                        .write()
                        .map_err(|_| AppError::Audio("playback state lock poisoned".into()))?;
                    if guard.status == PlaybackStatus::Playing {
                        if snap.duration_ms > 0 {
                            guard.duration_ms = snap.duration_ms;
                        }
                        guard.position_ms = if guard.duration_ms > 0 {
                            snap.position_ms.min(guard.duration_ms)
                        } else {
                            snap.position_ms
                        };
                    }
                    return Ok(guard.clone());
                }
            }
        }

        self.get_state()
    }

    /// Periodic 1-second monitor tick handling backend snapshots, media notification actions,
    /// sleep timer expiration, repeat/advance/autoplay, and throttled session persistence.
    pub async fn tick_monitor(&self) {
        let (status, has_track) = {
            let Ok(guard) = self.state.read() else {
                return;
            };
            (guard.status, guard.current_track.is_some())
        };

        if status == PlaybackStatus::Loading || !has_track {
            return;
        }

        if self.check_and_expire_minute_sleep_timer() {
            let _ = self.backend.pause().await;
            let snapshot = {
                let Ok(mut guard) = self.state.write() else {
                    return;
                };
                guard.status = PlaybackStatus::Paused;
                guard.clone()
            };
            self.persist_session_from_state(&snapshot);
            self.update_discord_from_state(&snapshot);
            return;
        }

        if let Some(snap) = self.backend.get_snapshot().await {
            if let Ok(mut sync_guard) = self.last_backend_sync.write() {
                *sync_guard = Some(Instant::now());
            }
            match snap.pending_action.as_deref() {
                Some("next") => {
                    let _ = self.next_track().await;
                    return;
                }
                Some("prev") => {
                    let _ = self.prev_track().await;
                    return;
                }
                Some("reload") => {
                    let _ = self.reload_current_track_at_position().await;
                    return;
                }
                _ => {}
            }

            let (active_track, active_pos_ms, active_dur_ms, is_playing_now) = {
                let Ok(mut guard) = self.state.write() else {
                    return;
                };
                if guard.status == PlaybackStatus::Loading {
                    return;
                }
                if snap.duration_ms > 0 {
                    guard.duration_ms = snap.duration_ms;
                }
                guard.position_ms = if guard.duration_ms > 0 {
                    snap.position_ms.min(guard.duration_ms)
                } else {
                    snap.position_ms
                };
                if !snap.ended {
                    if snap.is_playing {
                        guard.status = PlaybackStatus::Playing;
                    } else if guard.status == PlaybackStatus::Playing {
                        guard.status = PlaybackStatus::Paused;
                    }
                }
                (
                    guard.current_track.clone(),
                    guard.position_ms,
                    guard.duration_ms,
                    guard.status == PlaybackStatus::Playing,
                )
            };

            if !snap.ended && is_playing_now {
                if let Some(ref track) = active_track {
                    if self.is_sponsorblock_enabled() {
                        self.maybe_spawn_sponsorblock_fetch(&track.id);
                        let matched_seg = self
                            .current_skip_segments
                            .read()
                            .ok()
                            .and_then(|g| {
                                g.as_ref()
                                    .filter(|(id, _)| id == &track.id)
                                    .and_then(|(_, segs)| {
                                        SponsorBlockClient::find_segment_at(segs, active_pos_ms)
                                    })
                            });
                        if let Some(seg) = matched_seg {
                            let recently_skipped = self
                                .last_sponsorblock_skip
                                .read()
                                .ok()
                                .and_then(|g| g.clone())
                                .is_some_and(|(tid, end, ts)| {
                                    tid == track.id
                                        && end == seg.end_ms
                                        && ts.elapsed() < Duration::from_millis(1_500)
                                });
                            if !recently_skipped {
                                if let Ok(mut skip_g) = self.last_sponsorblock_skip.write() {
                                    *skip_g = Some((track.id.clone(), seg.end_ms, Instant::now()));
                                }
                                let _ = self.seek_to(seg.end_ms).await;
                                self.logs.push(
                                    "info",
                                    "sponsorblock",
                                    format!(
                                        "Skipped {} segment ({}ms -> {}ms) in '{}'",
                                        seg.category, active_pos_ms, seg.end_ms, track.title
                                    ),
                                );
                                return;
                            }
                        }
                    }

                    let cf_secs = self.current_crossfade_secs();
                    if cf_secs > 0 {
                        let cf_ms = u64::from(cf_secs) * 1_000;
                        let remaining_ms = active_dur_ms.saturating_sub(active_pos_ms);
                        if active_dur_ms > cf_ms + 2_000
                            && remaining_ms > 0
                            && remaining_ms <= cf_ms
                        {
                            let filters = ContentFilterConfig::load(&self.db);
                            let can_crossfade_next = self
                                .state
                                .read()
                                .ok()
                                .is_some_and(|g| {
                                    g.repeat_mode != RepeatMode::One
                                        && pick_next_queue_index(
                                            &g.queue,
                                            g.queue_index.unwrap_or(0).min(g.queue.len().saturating_sub(1)),
                                            g.repeat_mode,
                                            g.shuffle,
                                            &filters,
                                            false,
                                        )
                                        .is_some()
                                });
                            if can_crossfade_next {
                                let cur_gen = self.play_generation.load(Ordering::SeqCst);
                                if self.crossfaded_generation.swap(cur_gen, Ordering::SeqCst)
                                    != cur_gen
                                {
                                    self.logs.push(
                                        "info",
                                        "crossfade",
                                        format!("Crossfading ({cf_secs}s) into next track"),
                                    );
                                    let _ = self.next_track().await;
                                    return;
                                }
                            }
                        }
                    }
                }
            }

            if snap.ended {
                if self.check_and_expire_end_of_track_sleep_timer() {
                    let _ = self.backend.pause().await;
                    let snapshot = {
                        let Ok(mut guard) = self.state.write() else {
                            return;
                        };
                        guard.status = PlaybackStatus::Paused;
                        guard.clone()
                    };
                    self.persist_session_from_state(&snapshot);
                    self.update_discord_from_state(&snapshot);
                    return;
                }

                let filters = ContentFilterConfig::load(&self.db);
                let (repeat_mode, has_next, current_track, queue_snapshot) = {
                    let Ok(guard) = self.state.read() else {
                        return;
                    };
                    let len = guard.queue.len();
                    let cur = guard.queue_index.unwrap_or(0).min(len.saturating_sub(1));
                    let has_next = guard.repeat_mode == RepeatMode::One
                        || pick_next_queue_index(
                            &guard.queue,
                            cur,
                            guard.repeat_mode,
                            guard.shuffle,
                            &filters,
                            false,
                        )
                        .is_some();
                    (
                        guard.repeat_mode,
                        has_next,
                        guard.current_track.clone(),
                        guard.queue.clone(),
                    )
                };

                if repeat_mode == RepeatMode::One {
                    // At natural end the backend sink is empty, so seek+resume cannot restart
                    // playback; reload the current track instead.
                    let idx = self
                        .state
                        .read()
                        .ok()
                        .and_then(|g| g.queue_index)
                        .unwrap_or(0);
                    let _ = self.play_at_index(idx, None).await;
                    return;
                }

                if has_next {
                    let _ = self.next_track().await;
                    return;
                }

                let autoplay_enabled = self
                    .db
                    .get_setting(SETTING_AUTOPLAY)
                    .ok()
                    .flatten()
                    .map(|v| v != "false")
                    .unwrap_or(true);

                if autoplay_enabled {
                    if let Some(track) = current_track {
                        if let Ok(related) = self
                            .plugin_host
                            .get_related_tracks(&track.plugin_id, &track.id)
                            .await
                        {
                            if let Some(next_item) = related.into_iter().find(|cand| {
                                !filters.is_track_filtered(cand)
                                    && !queue_snapshot
                                        .iter()
                                        .any(|q| q.plugin_id == cand.plugin_id && q.id == cand.id)
                            }) {
                                let new_idx = {
                                    let Ok(mut guard) = self.state.write() else {
                                        return;
                                    };
                                    guard.queue.push(next_item);
                                    guard.queue.len() - 1
                                };
                                let _ = self.play_at_index(new_idx, None).await;
                                return;
                            }
                        }
                    }
                }

                let snapshot = {
                    let Ok(mut guard) = self.state.write() else {
                        return;
                    };
                    guard.status = PlaybackStatus::Idle;
                    guard.position_ms = 0;
                    guard.clone()
                };
                self.persist_session_from_state(&snapshot);
                self.discord.set_idle();
                return;
            }
        }

        self.maybe_persist_playing_session();
    }

    pub(crate) async fn play_at_index(
        &self,
        index: usize,
        quality: Option<StreamQuality>,
    ) -> AppResult<PlaybackState> {
        self.play_at_index_checked(index, quality, None).await
    }

    /// [`Self::play_at_index`] whose first attempt verifies `expected_revision` under the state
    /// write lock (fails with [`STALE_QUEUE_ERR`]).
    pub(crate) async fn play_at_index_checked(
        &self,
        index: usize,
        quality: Option<StreamQuality>,
        expected_revision: Option<u64>,
    ) -> AppResult<PlaybackState> {
        let mut expected_revision = expected_revision;
        let mut current_idx = index;
        let mut consecutive_failures = 0usize;

        loop {
            match self.play_at_index_once(current_idx, quality, expected_revision.take()).await {
                Ok(state) => return Ok(state),
                Err(AppError::InvalidInput(m)) if m == STALE_QUEUE_ERR => {
                    return Err(AppError::InvalidInput(m));
                }
                Err(err) => {
                    if !self.is_auto_skip_on_error()
                        || consecutive_failures >= MAX_AUTO_SKIP_CONSECUTIVE_FAILURES
                    {
                        if consecutive_failures >= MAX_AUTO_SKIP_CONSECUTIVE_FAILURES {
                            self.logs.push(
                                "warn",
                                "auto_skip",
                                "Stopped auto-skip after 3 consecutive playback failures",
                            );
                        }
                        return Err(err);
                    }

                    let filters = ContentFilterConfig::load(&self.db);
                    let next_idx = {
                        let guard = self
                            .state
                            .read()
                            .map_err(|_| AppError::Audio("playback state lock poisoned".into()))?;
                        pick_next_queue_index(
                            &guard.queue,
                            current_idx,
                            guard.repeat_mode,
                            guard.shuffle,
                            &filters,
                            false,
                        )
                    };

                    let Some(next) = next_idx else {
                        return Err(err);
                    };

                    consecutive_failures += 1;
                    self.logs.push(
                        "warn",
                        "auto_skip",
                        format!(
                            "Auto-skipping failed track at index {current_idx} -> {next} ({err})"
                        ),
                    );
                    current_idx = next;
                }
            }
        }
    }

    async fn play_at_index_once(
        &self,
        index: usize,
        quality: Option<StreamQuality>,
        expected_revision: Option<u64>,
    ) -> AppResult<PlaybackState> {
        let my_gen = self.play_generation.fetch_add(1, Ordering::SeqCst) + 1;
        let track = {
            let mut guard = self
                .state
                .write()
                .map_err(|_| AppError::Audio("playback state lock poisoned".into()))?;
            self.check_revision_locked(&guard, expected_revision)?;
            let track = guard
                .queue
                .get(index)
                .cloned()
                .ok_or_else(|| AppError::Audio("queue index out of bounds".into()))?;
            guard.status = PlaybackStatus::Loading;
            guard.queue_index = Some(index);
            guard.current_track = Some(track.clone());
            guard.current_stream = None;
            guard.position_ms = 0;
            guard.duration_ms = track.duration_ms;
            guard.error = None;
            track
        };

        let offline_stream = match self.db.get_completed_download(&track.plugin_id, &track.id) {
            Ok(Some(dl)) if !dl.file_path.is_empty() && Path::new(&dl.file_path).exists() => {
                Some(AudioStream {
                    url: format!("file://{}", dl.file_path),
                    mime_type: dl.mime_type,
                    bitrate: dl.bitrate,
                    expires_at: None,
                    headers: None,
                    resolver_plugin_id: "offline".to_string(),
                    resolved_track_id: Some(track.id.clone()),
                })
            }
            _ => None,
        };

        let offline_only = self
            .db
            .get_setting("offline_mode")
            .ok()
            .flatten()
            .as_deref()
            == Some("true");

        let data_saver = self.is_data_saver_enabled();
        let effective_quality = if data_saver {
            StreamQuality::Low
        } else {
            quality.unwrap_or_default()
        };
        let is_offline = offline_stream.is_some();
        let mut stream = if let Some(local) = offline_stream {
            local
        } else if offline_only {
            let msg = "Offline mode is enabled — this track is not downloaded".to_string();
            if self.play_generation.load(Ordering::SeqCst) == my_gen {
                self.record_error(msg.clone());
                self.logs.push("error", "playback", msg.clone());
            }
            return Err(AppError::Audio(msg));
        } else {
            match self.resolve_stream_bounded(&track, effective_quality).await {
                Ok(stream) => stream,
                Err(err) => {
                    if self.play_generation.load(Ordering::SeqCst) == my_gen {
                        self.record_error(err.to_string());
                        self.logs.push(
                            "error",
                            "playback",
                            format!("Stream resolve failed for '{}': {err}", track.title),
                        );
                    }
                    return Err(err);
                }
            }
        };

        if self.play_generation.load(Ordering::SeqCst) != my_gen {
            return self.get_state();
        }

        for attempt in 0..=PLAYBACK_403_MAX_RETRIES {
            let load = match tokio::time::timeout(
                BACKEND_LOAD_TIMEOUT,
                self.backend.load_and_play(&track, &stream),
            )
            .await
            {
                Ok(res) => res,
                Err(_) => Err(AppError::Audio(format!(
                    "audio backend did not start playback within {}s (stream may be unreachable)",
                    BACKEND_LOAD_TIMEOUT.as_secs().max(1)
                ))),
            };
            match load {
                Ok(()) => break,
                Err(err)
                    if !is_offline
                        && attempt < PLAYBACK_403_MAX_RETRIES
                        && is_retryable_stream_auth_error(&err.to_string()) =>
                {
                    if self.play_generation.load(Ordering::SeqCst) != my_gen {
                        return self.get_state();
                    }
                    warn!(
                        track_id = %track.id,
                        attempt = attempt + 1,
                        error = %err,
                        "audio stream rejected with HTTP auth/expiry error; clearing resolver session state and retrying"
                    );
                    self.logs.push(
                        "warn",
                        "retry",
                        format!(
                            "Stream rejected ({}) for '{}'; retrying attempt {}",
                            err,
                            track.title,
                            attempt + 1
                        ),
                    );
                    self.plugin_host
                        .notify_stream_rejected(&track.plugin_id, &track.id)
                        .await;
                    tokio::time::sleep(Duration::from_millis(
                        PLAYBACK_403_RETRY_BACKOFFS_MS[attempt],
                    ))
                    .await;
                    if self.play_generation.load(Ordering::SeqCst) != my_gen {
                        return self.get_state();
                    }
                    stream = match self.resolve_stream_bounded(&track, effective_quality).await {
                        Ok(fresh) => fresh,
                        Err(resolve_err) => {
                            if self.play_generation.load(Ordering::SeqCst) == my_gen {
                                self.record_error(resolve_err.to_string());
                                self.logs.push(
                                    "error",
                                    "playback",
                                    format!(
                                        "Retry stream resolve failed for '{}': {resolve_err}",
                                        track.title
                                    ),
                                );
                            }
                            return Err(resolve_err);
                        }
                    };
                    if self.play_generation.load(Ordering::SeqCst) != my_gen {
                        return self.get_state();
                    }
                }
                Err(err) => {
                    if self.play_generation.load(Ordering::SeqCst) == my_gen {
                        self.record_error(err.to_string());
                        self.logs.push(
                            "error",
                            "playback",
                            format!("Backend load failed for '{}': {err}", track.title),
                        );
                    }
                    return Err(err);
                }
            }
        }

        if let Err(err) = self.db.add_history_entry(&track) {
            warn!(track_id = %track.id, error = %err, "failed to record listening history");
        }

        let snapshot = {
            let mut guard = self
                .state
                .write()
                .map_err(|_| AppError::Audio("playback state lock poisoned".into()))?;
            if self.play_generation.load(Ordering::SeqCst) != my_gen {
                return Ok(guard.clone());
            }
            guard.status = PlaybackStatus::Playing;
            guard.current_stream = Some(stream.clone());
            guard.position_ms = 0;
            guard.duration_ms = track.duration_ms;
            guard.error = None;
            guard.clone()
        };

        if let Ok(mut seg_g) = self.current_skip_segments.write() {
            *seg_g = None;
        }
        if let Ok(mut skip_g) = self.last_sponsorblock_skip.write() {
            *skip_g = None;
        }
        if self.is_sponsorblock_enabled() {
            self.maybe_spawn_sponsorblock_fetch(&track.id);
        }

        self.logs.push(
            "info",
            "playback",
            format!(
                "Playing '{}' ({}, {} kbps)",
                track.title, stream.resolver_plugin_id, stream.bitrate
            ),
        );
        self.persist_session_from_state(&snapshot);
        self.update_discord_from_state(&snapshot);
        if !data_saver {
            self.prefetch_next_track(index, effective_quality);
        }
        Ok(snapshot)
    }

    fn maybe_spawn_sponsorblock_fetch(&self, track_id: &str) {
        let already_tracked = self
            .current_skip_segments
            .read()
            .ok()
            .is_some_and(|g| g.as_ref().is_some_and(|(id, _)| id == track_id));
        if already_tracked {
            return;
        }
        if let Ok(mut g) = self.current_skip_segments.write() {
            *g = Some((track_id.to_string(), Vec::new()));
        }

        let id = track_id.to_string();
        let client = Arc::clone(&self.sponsorblock);
        let slot = Arc::clone(&self.current_skip_segments);
        if let Ok(handle) = tokio::runtime::Handle::try_current() {
            handle.spawn(async move {
                let segs = client.fetch_segments(&id).await;
                if let Ok(mut g) = slot.write() {
                    if g.as_ref().is_some_and(|(cur_id, _)| cur_id == &id) {
                        *g = Some((id, segs));
                    }
                }
            });
        }
    }

    fn prefetch_next_track(&self, current_index: usize, quality: StreamQuality) {
        if self.is_data_saver_enabled()
            || self
                .db
                .get_setting("offline_mode")
                .ok()
                .flatten()
                .as_deref()
                == Some("true")
        {
            return;
        }

        let upcoming_tracks: Vec<Track> = {
            let Ok(guard) = self.state.read() else {
                return;
            };
            let len = guard.queue.len();
            if len == 0 {
                return;
            }
            let mut candidates = Vec::with_capacity(2);
            for offset in 1..=2 {
                let raw_idx = current_index + offset;
                let idx = if raw_idx < len {
                    Some(raw_idx)
                } else if guard.repeat_mode == RepeatMode::All {
                    let wrapped = raw_idx % len;
                    if wrapped != current_index {
                        Some(wrapped)
                    } else {
                        None
                    }
                } else {
                    None
                };
                if let Some(i) = idx {
                    if let Some(t) = guard.queue.get(i) {
                        if !candidates
                            .iter()
                            .any(|seen: &Track| seen.plugin_id == t.plugin_id && seen.id == t.id)
                        {
                            candidates.push(t.clone());
                        }
                    }
                }
            }
            candidates
        };

        let non_downloaded: Vec<Track> = upcoming_tracks
            .into_iter()
            .filter(|track| {
                if let Ok(Some(dl)) = self.db.get_completed_download(&track.plugin_id, &track.id) {
                    if !dl.file_path.is_empty() && Path::new(&dl.file_path).exists() {
                        return false;
                    }
                }
                true
            })
            .collect();

        let immediate_next = non_downloaded.first().cloned();
        let to_prefetch: Vec<Track> = non_downloaded
            .into_iter()
            .skip(1)
            .filter(|track| {
                !self
                    .plugin_host
                    .has_cached_stream(&track.plugin_id, &track.id, quality)
            })
            .collect();

        if immediate_next.is_none() && to_prefetch.is_empty() {
            return;
        }

        let host = Arc::clone(&self.plugin_host);
        let backend = Arc::clone(&self.backend);
        if let Ok(handle) = tokio::runtime::Handle::try_current() {
            handle.spawn(async move {
                if let Some(next_track) = immediate_next {
                    if let Ok(stream) = host
                        .resolve_stream_with_priority(
                            &next_track,
                            quality,
                            StreamResolvePriority::Background,
                        )
                        .await
                    {
                        backend.prebuffer_stream(&next_track, &stream).await;
                    }
                }
                for track in to_prefetch {
                    let _ = host
                        .resolve_stream_with_priority(
                            &track,
                            quality,
                            StreamResolvePriority::Background,
                        )
                        .await;
                }
            });
        }
    }

    /// `plugin_host.resolve_stream` bounded by [`RESOLVE_STREAM_TIMEOUT`].
    async fn resolve_stream_bounded(
        &self,
        track: &Track,
        quality: StreamQuality,
    ) -> AppResult<AudioStream> {
        match tokio::time::timeout(
            RESOLVE_STREAM_TIMEOUT,
            self.plugin_host.resolve_stream(track, quality),
        )
        .await
        {
            Ok(res) => res,
            Err(_) => Err(AppError::Audio(format!(
                "timed out resolving a stream for '{}'",
                track.title
            ))),
        }
    }

    fn record_error(&self, message: String) {
        if let Ok(mut guard) = self.state.write() {
            guard.status = PlaybackStatus::Error;
            guard.error = Some(message);
        }
    }

    fn check_and_expire_minute_sleep_timer(&self) -> bool {
        let Ok(mut guard) = self.sleep_timer.write() else {
            return false;
        };
        if let SleepTimerMode::Minutes(_) = guard.mode {
            if let Some(deadline) = guard.deadline {
                if Instant::now() >= deadline {
                    guard.mode = SleepTimerMode::Off;
                    guard.deadline = None;
                    return true;
                }
            }
        }
        false
    }

    fn check_and_expire_end_of_track_sleep_timer(&self) -> bool {
        let Ok(mut guard) = self.sleep_timer.write() else {
            return false;
        };
        if guard.mode == SleepTimerMode::EndOfTrack {
            guard.mode = SleepTimerMode::Off;
            guard.deadline = None;
            return true;
        }
        false
    }

    /// Feeds the scrobble tracker and dispatches resulting now-playing/scrobble calls on a
    /// background task; never blocks the caller and only logs failures.
    fn track_scrobbles(&self, state: &PlaybackState) {
        let actions = match self.scrobble_tracker.lock() {
            Ok(mut tracker) => tracker.update_from_state(state, Utc::now().timestamp()),
            Err(_) => return,
        };
        if actions.is_empty() {
            return;
        }
        let host = Arc::clone(&self.plugin_host);
        let fut = async move {
            for action in actions {
                match action {
                    crate::plugins::scrobble::ScrobbleAction::NowPlaying(track) => {
                        host.dispatch_now_playing(&track).await;
                    }
                    crate::plugins::scrobble::ScrobbleAction::Scrobble { track, played_at_unix } => {
                        host.dispatch_scrobble(&track, played_at_unix).await;
                    }
                }
            }
        };
        if let Ok(handle) = tokio::runtime::Handle::try_current() {
            handle.spawn(fut);
        } else {
            tauri::async_runtime::spawn(fut);
        }
    }

    fn persist_session_from_state(&self, state: &PlaybackState) {
        self.track_scrobbles(state);
        if self.state_tx.receiver_count() > 0 {
            let _ = self.state_tx.send(state.clone());
        }
        let session = PlaybackSession {
            queue: state.queue.clone(),
            queue_index: state.queue_index,
            position_ms: state.position_ms,
            shuffle: state.shuffle,
            repeat_mode: state.repeat_mode,
            updated_at: Utc::now().timestamp(),
        };
        if let Err(err) = self.db.save_playback_session(&session) {
            warn!(error = %err, "failed to persist playback session");
        } else if let Ok(mut saved_guard) = self.last_session_save.write() {
            *saved_guard = Some(Instant::now());
        }
    }

    fn maybe_persist_playing_session(&self) {
        let should_save = {
            let Ok(state_guard) = self.state.read() else {
                return;
            };
            if state_guard.status != PlaybackStatus::Playing {
                return;
            }
            let Ok(saved_guard) = self.last_session_save.read() else {
                return;
            };
            saved_guard
                .map(|last| last.elapsed() >= SESSION_SAVE_INTERVAL)
                .unwrap_or(true)
        };

        if should_save {
            if let Ok(state) = self.get_state() {
                self.persist_session_from_state(&state);
            }
        }
    }
}

fn is_retryable_stream_auth_error(err: &str) -> bool {
    let lower = err.to_ascii_lowercase();
    lower.contains("403")
        || lower.contains("401")
        || lower.contains("410")
        || lower.contains("forbidden")
}

/// Spawns the 1-second background monitor task driving snapshots, sleep timer, and autoplay.
pub fn start_background_monitor(controller: Arc<PlaybackController>) {
    let fut = async move {
        let mut interval = tokio::time::interval(Duration::from_secs(1));
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            interval.tick().await;
            controller.tick_monitor().await;
        }
    };
    if let Ok(handle) = tokio::runtime::Handle::try_current() {
        handle.spawn(fut);
    } else {
        tauri::async_runtime::spawn(fut);
    }
}

fn sleep_timer_snapshot(inner: &SleepTimerInner) -> SleepTimerState {
    let remaining_seconds = match (inner.mode, inner.deadline) {
        (SleepTimerMode::Minutes(_), Some(deadline)) => {
            Some(deadline.saturating_duration_since(Instant::now()).as_secs())
        }
        _ => None,
    };
    SleepTimerState {
        mode: inner.mode,
        remaining_seconds,
    }
}

fn pick_next_queue_index(
    queue: &[Track],
    current_idx: usize,
    repeat_mode: RepeatMode,
    shuffle: bool,
    filters: &ContentFilterConfig,
    allow_same_on_repeat_one: bool,
) -> Option<usize> {
    if queue.is_empty() {
        return None;
    }
    if repeat_mode == RepeatMode::One && allow_same_on_repeat_one {
        return Some(current_idx);
    }
    if shuffle && queue.len() > 1 {
        let candidates: Vec<usize> = (0..queue.len())
            .filter(|&i| i != current_idx && !filters.is_track_filtered(&queue[i]))
            .collect();
        if candidates.is_empty() {
            return None;
        }
        let bytes = Uuid::new_v4().into_bytes();
        let raw = u64::from_le_bytes(bytes[..8].try_into().unwrap_or([0; 8])) as usize;
        return Some(candidates[raw % candidates.len()]);
    }
    match repeat_mode {
        RepeatMode::Off | RepeatMode::One => ((current_idx + 1)..queue.len())
            .find(|&i| !filters.is_track_filtered(&queue[i])),
        RepeatMode::All => {
            for step in 1..=queue.len() {
                let idx = (current_idx + step) % queue.len();
                if !allow_same_on_repeat_one && idx == current_idx {
                    continue;
                }
                if !filters.is_track_filtered(&queue[idx]) {
                    return Some(idx);
                }
            }
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use agmusic_plugin_api::{
        CatalogPlugin, Plugin, PluginCapability, PluginManifest, PluginResult, SearchResult,
        SearchType, StreamResolverPlugin,
    };

    use super::*;

    struct DummyResolver {
        manifest: PluginManifest,
        related: Vec<Track>,
    }

    #[async_trait]
    impl Plugin for DummyResolver {
        fn manifest(&self) -> &PluginManifest {
            &self.manifest
        }

        fn as_catalog(&self) -> Option<&dyn CatalogPlugin> {
            Some(self)
        }

        fn as_stream_resolver(&self) -> Option<&dyn StreamResolverPlugin> {
            Some(self)
        }
    }

    #[async_trait]
    impl CatalogPlugin for DummyResolver {
        async fn search(&self, _query: &str, _search_type: SearchType) -> PluginResult<SearchResult> {
            Ok(SearchResult::default())
        }

        async fn get_playlist_tracks(&self, _playlist_id: &str) -> PluginResult<Vec<Track>> {
            Ok(Vec::new())
        }

        async fn get_related_tracks(&self, _track_id: &str) -> PluginResult<Vec<Track>> {
            Ok(self.related.clone())
        }
    }

    #[async_trait]
    impl StreamResolverPlugin for DummyResolver {
        async fn resolve_stream(
            &self,
            track: &Track,
            _quality: StreamQuality,
        ) -> PluginResult<AudioStream> {
            Ok(AudioStream {
                url: format!("https://stream.invalid/{}.opus", track.id),
                mime_type: "audio/webm; codecs=opus".into(),
                bitrate: 320,
                expires_at: None,
                headers: None,
                resolver_plugin_id: self.manifest.id.clone(),
                resolved_track_id: Some(track.id.clone()),
            })
        }
    }

    fn sample_track(id: &str, duration_ms: u64) -> Track {
        Track {
            id: id.into(),
            plugin_id: "dummy".into(),
            title: format!("Track {id}"),
            artists: vec!["Artist".into()],
            album: None,
            album_id: None,
            duration_ms,
            isrc: None,
            artwork_url: None,
            explicit: None,
        }
    }

    fn dummy_manifest() -> PluginManifest {
        PluginManifest {
            id: "dummy".into(),
            name: "Dummy".into(),
            version: "1.0.0".into(),
            description: "Dummy resolver".into(),
            author: "AGMusic".into(),
            capabilities: vec![PluginCapability::Catalog, PluginCapability::StreamResolver],
            icon: None,
            homepage: None,
            ..Default::default()
        }
    }

    fn setup_controller() -> (PlaybackController, Arc<Database>) {
        let db = Arc::new(Database::open_in_memory().unwrap());
        let host = Arc::new(PluginHost::new(Arc::clone(&db)));
        host.register(Arc::new(DummyResolver {
            manifest: dummy_manifest(),
            related: Vec::new(),
        }))
        .unwrap();
        let backend = Arc::new(SimulatedAudioBackend::default());
        (PlaybackController::new(host, backend, Arc::clone(&db)), db)
    }

    #[tokio::test]
    async fn set_volume_notifies_subscribers_and_survives_track_change() {
        let (ctrl, _db) = setup_controller();
        ctrl.enqueue_track(sample_track("1", 180_000)).unwrap();
        ctrl.enqueue_track(sample_track("2", 200_000)).unwrap();
        ctrl.play_at_index(0, None).await.unwrap();
        let mut rx = ctrl.subscribe();

        ctrl.set_volume(0.3).await.unwrap();
        let evt = rx.try_recv().expect("volume change must broadcast state");
        assert!((evt.volume - 0.3).abs() < 1e-6);

        let next = ctrl.next_track().await.unwrap();
        assert!((next.volume - 0.3).abs() < 1e-6);
        assert!((ctrl.get_state().unwrap().volume - 0.3).abs() < 1e-6);
    }

    #[tokio::test]
    async fn play_pause_seek_volume_and_queue_navigation() {
        let (ctrl, db) = setup_controller();
        let t1 = sample_track("1", 180_000);
        let t2 = sample_track("2", 200_000);
        let t3 = sample_track("3", 220_000);

        let state = ctrl
            .play_track(t1.clone(), Some(vec![t1.clone(), t2.clone()]), None)
            .await
            .unwrap();
        assert_eq!(state.status, PlaybackStatus::Playing);
        assert_eq!(state.queue.len(), 2);
        assert_eq!(state.queue_index, Some(0));
        assert_eq!(
            state.current_stream.as_ref().unwrap().url,
            "https://stream.invalid/1.opus"
        );
        assert_eq!(db.list_history(10).unwrap().len(), 1);

        let paused = ctrl.toggle_play_pause().await.unwrap();
        assert_eq!(paused.status, PlaybackStatus::Paused);

        let resumed = ctrl.toggle_play_pause().await.unwrap();
        assert_eq!(resumed.status, PlaybackStatus::Playing);

        let seeked = ctrl.seek_to(999_999).await.unwrap();
        assert_eq!(seeked.position_ms, 180_000);

        // With position > 3000ms, prev_track restarts current track
        let restarted = ctrl.prev_track().await.unwrap();
        assert_eq!(restarted.position_ms, 0);
        assert_eq!(restarted.current_track.as_ref().unwrap().id, "1");

        let vol = ctrl.set_volume(0.45).await.unwrap();
        assert!((vol.volume - 0.45).abs() < 1e-6);

        let enqueued = ctrl.enqueue_track(t3.clone()).unwrap();
        assert_eq!(enqueued.queue.len(), 3);

        let next = ctrl.next_track().await.unwrap();
        assert_eq!(next.queue_index, Some(1));
        assert_eq!(next.current_track.as_ref().unwrap().id, "2");

        let back = ctrl.prev_track().await.unwrap();
        assert_eq!(back.queue_index, Some(0));
        assert_eq!(back.current_track.as_ref().unwrap().id, "1");

        ctrl.set_repeat_mode(RepeatMode::All).unwrap();
        let wrapped = ctrl.prev_track().await.unwrap();
        assert_eq!(wrapped.queue_index, Some(2));
        assert_eq!(wrapped.current_track.as_ref().unwrap().id, "3");

        let shuffled = ctrl.toggle_shuffle().unwrap();
        assert!(shuffled.shuffle);
        let after_shuffle = ctrl.next_track().await.unwrap();
        assert_ne!(after_shuffle.queue_index, Some(2));
    }

    #[tokio::test]
    async fn repeat_off_stops_at_end_of_queue() {
        let (ctrl, _) = setup_controller();
        let t1 = sample_track("1", 100_000);
        ctrl.play_track(t1.clone(), Some(vec![t1]), None)
            .await
            .unwrap();

        let stopped = ctrl.next_track().await.unwrap();
        assert_eq!(stopped.status, PlaybackStatus::Idle);
        assert_eq!(stopped.position_ms, 0);
    }

    struct SnapshotReportingBackend {
        snapshot: RwLock<BackendPlaybackSnapshot>,
        loads: std::sync::atomic::AtomicUsize,
    }

    impl SnapshotReportingBackend {
        fn new(snapshot: BackendPlaybackSnapshot) -> Self {
            Self {
                snapshot: RwLock::new(snapshot),
                loads: std::sync::atomic::AtomicUsize::new(0),
            }
        }

        fn set_snapshot(&self, snapshot: BackendPlaybackSnapshot) {
            *self.snapshot.write().unwrap() = snapshot;
        }
    }

    #[async_trait]
    impl AudioBackend for SnapshotReportingBackend {
        async fn load_and_play(&self, _track: &Track, _stream: &AudioStream) -> AppResult<()> {
            self.loads.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            Ok(())
        }
        async fn pause(&self) -> AppResult<()> {
            self.snapshot.write().unwrap().is_playing = false;
            Ok(())
        }
        async fn resume(&self) -> AppResult<()> {
            self.snapshot.write().unwrap().is_playing = true;
            Ok(())
        }
        async fn seek(&self, position_ms: u64) -> AppResult<()> {
            self.snapshot.write().unwrap().position_ms = position_ms;
            Ok(())
        }
        async fn set_volume(&self, _volume: f32) -> AppResult<()> {
            Ok(())
        }
        async fn stop(&self) -> AppResult<()> {
            self.snapshot.write().unwrap().is_playing = false;
            Ok(())
        }
        async fn get_snapshot(&self) -> Option<BackendPlaybackSnapshot> {
            Some(self.snapshot.read().unwrap().clone())
        }
    }

    #[tokio::test]
    async fn simulated_backend_and_sync_state_update_position() {
        let backend = SimulatedAudioBackend::default();
        let track = sample_track("1", 10_000);
        let stream = AudioStream {
            url: "https://stream.invalid/1.opus".into(),
            mime_type: "audio/webm; codecs=opus".into(),
            bitrate: 160,
            expires_at: None,
            headers: None,
            resolver_plugin_id: "dummy".into(),
            resolved_track_id: Some("1".into()),
        };
        backend.load_and_play(&track, &stream).await.unwrap();

        let db = Arc::new(Database::open_in_memory().unwrap());
        let host = Arc::new(PluginHost::new(Arc::clone(&db)));
        host.register(Arc::new(DummyResolver {
            manifest: dummy_manifest(),
            related: Vec::new(),
        }))
        .unwrap();

        let ctrl = PlaybackController::new(
            host,
            Arc::new(SnapshotReportingBackend::new(BackendPlaybackSnapshot {
                position_ms: 25_000,
                duration_ms: 0,
                is_playing: true,
                ended: false,
                pending_action: None,
            })),
            db,
        );
        ctrl.play_track(track, None, None).await.unwrap();

        let synced = ctrl.sync_state().await.unwrap();
        assert_eq!(synced.position_ms, 10_000);
    }

    struct FlakyResolver {
        manifest: PluginManifest,
        attempts: std::sync::atomic::AtomicUsize,
    }

    #[async_trait]
    impl Plugin for FlakyResolver {
        fn manifest(&self) -> &PluginManifest {
            &self.manifest
        }

        fn as_stream_resolver(&self) -> Option<&dyn StreamResolverPlugin> {
            Some(self)
        }
    }

    #[async_trait]
    impl StreamResolverPlugin for FlakyResolver {
        async fn resolve_stream(
            &self,
            track: &Track,
            _quality: StreamQuality,
        ) -> PluginResult<AudioStream> {
            let attempt = self
                .attempts
                .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            if attempt == 0 {
                return Err(agmusic_plugin_api::PluginError::Network(
                    "transient failure".into(),
                ));
            }
            Ok(AudioStream {
                url: format!("https://stream.invalid/{}.opus", track.id),
                mime_type: "audio/webm; codecs=opus".into(),
                bitrate: 320,
                expires_at: None,
                headers: None,
                resolver_plugin_id: self.manifest.id.clone(),
                resolved_track_id: Some(track.id.clone()),
            })
        }
    }

    #[tokio::test]
    async fn toggle_play_pause_reresolves_when_idle_without_stream() {
        let db = Arc::new(Database::open_in_memory().unwrap());
        let host = Arc::new(PluginHost::new(Arc::clone(&db)));
        let manifest = PluginManifest {
            id: "dummy".into(),
            name: "Dummy".into(),
            version: "1.0.0".into(),
            description: "Flaky resolver".into(),
            author: "AGMusic".into(),
            capabilities: vec![PluginCapability::StreamResolver],
            icon: None,
            homepage: None,
            ..Default::default()
        };
        let resolver = Arc::new(FlakyResolver {
            manifest,
            attempts: std::sync::atomic::AtomicUsize::new(0),
        });
        host.register(resolver.clone()).unwrap();

        let backend = Arc::new(SimulatedAudioBackend::default());
        let ctrl = PlaybackController::new(host, backend, db);
        let t1 = sample_track("1", 180_000);

        let err = ctrl
            .play_track(t1.clone(), Some(vec![t1]), None)
            .await
            .unwrap_err();
        assert!(err.to_string().contains("transient failure"));

        let failed_state = ctrl.get_state().unwrap();
        assert_eq!(failed_state.status, PlaybackStatus::Error);
        assert!(failed_state.current_track.is_some());
        assert!(failed_state.current_stream.is_none());
        assert_eq!(failed_state.queue_index, Some(0));
        assert!(failed_state.error.is_some());

        let recovered = ctrl.toggle_play_pause().await.unwrap();
        assert_eq!(recovered.status, PlaybackStatus::Playing);
        assert!(recovered.current_stream.is_some());
        assert!(recovered.error.is_none());
        assert_eq!(
            resolver.attempts.load(std::sync::atomic::Ordering::SeqCst),
            2
        );
    }

    #[tokio::test]
    async fn offline_short_circuit_queue_mutations_and_session_restore() {
        let temp_file =
            std::env::temp_dir().join(format!("agmusic-offline-{}.webm", Uuid::new_v4()));
        std::fs::write(&temp_file, b"audio-bytes").unwrap();

        let db = Arc::new(Database::open_in_memory().unwrap());
        let host = Arc::new(PluginHost::new(Arc::clone(&db)));
        host.register(Arc::new(DummyResolver {
            manifest: dummy_manifest(),
            related: Vec::new(),
        }))
        .unwrap();

        let t1 = sample_track("1", 180_000);
        let t2 = sample_track("2", 200_000);
        let t3 = sample_track("3", 220_000);

        db.upsert_download(
            &t1,
            &temp_file.to_string_lossy(),
            "audio/webm",
            192,
            11,
            11,
            "completed",
            None,
        )
        .unwrap();

        let backend = Arc::new(SimulatedAudioBackend::default());
        let ctrl = PlaybackController::new(Arc::clone(&host), Arc::clone(&backend) as _, Arc::clone(&db));

        let playing = ctrl
            .play_track(t1.clone(), Some(vec![t1.clone(), t2.clone()]), None)
            .await
            .unwrap();
        assert_eq!(
            playing.current_stream.as_ref().unwrap().resolver_plugin_id,
            "offline"
        );
        assert!(playing
            .current_stream
            .as_ref()
            .unwrap()
            .url
            .starts_with("file://"));

        // play_next inserts t3 right after index 0
        let after_next = ctrl.play_next(t3.clone()).unwrap();
        assert_eq!(
            after_next.queue.iter().map(|t| t.id.as_str()).collect::<Vec<_>>(),
            vec!["1", "3", "2"]
        );

        // reorder moves index 2 ("2") to index 0, keeping active track ("1") at index 1
        let reordered = ctrl.reorder_queue(2, 0).unwrap();
        assert_eq!(
            reordered.queue.iter().map(|t| t.id.as_str()).collect::<Vec<_>>(),
            vec!["2", "1", "3"]
        );
        assert_eq!(reordered.queue_index, Some(1));

        // remove index 0 ("2"), active track ("1") shifts to index 0
        let removed = ctrl.remove_from_queue(0).unwrap();
        assert_eq!(removed.queue_index, Some(0));

        ctrl.seek_to(45_000).await.unwrap();

        // Restore into a fresh controller
        let ctrl2 = PlaybackController::new(host, Arc::new(SimulatedAudioBackend::default()), db);
        let restored = ctrl2.restore_session().unwrap();
        assert_eq!(restored.status, PlaybackStatus::Paused);
        assert_eq!(restored.position_ms, 45_000);
        assert_eq!(restored.queue.len(), 2);
        assert!(restored.current_stream.is_none());

        // First toggle_play_pause resolves stream and preserves restored position
        let resumed = ctrl2.toggle_play_pause().await.unwrap();
        assert_eq!(resumed.status, PlaybackStatus::Playing);
        assert_eq!(resumed.position_ms, 45_000);

        let cleared = ctrl2.clear_queue().await.unwrap();
        assert!(cleared.queue.is_empty());
        assert_eq!(cleared.status, PlaybackStatus::Idle);

        let _ = std::fs::remove_file(&temp_file);
    }

    #[tokio::test]
    async fn monitor_handles_sleep_timer_pending_action_and_autoplay() {
        let db = Arc::new(Database::open_in_memory().unwrap());
        let host = Arc::new(PluginHost::new(Arc::clone(&db)));
        let t1 = sample_track("1", 100_000);
        let related = sample_track("rel-1", 150_000);

        host.register(Arc::new(DummyResolver {
            manifest: dummy_manifest(),
            related: vec![related.clone()],
        }))
        .unwrap();

        let backend = Arc::new(SnapshotReportingBackend::new(BackendPlaybackSnapshot {
            position_ms: 10_000,
            duration_ms: 100_000,
            is_playing: true,
            ended: false,
            pending_action: None,
        }));
        let ctrl = PlaybackController::new(host, backend.clone(), db);
        ctrl.play_track(t1.clone(), Some(vec![t1]), None)
            .await
            .unwrap();

        // EndOfTrack sleep timer pauses on ended instead of advancing
        let timer = ctrl.set_sleep_timer(SleepTimerMode::EndOfTrack).unwrap();
        assert_eq!(timer.mode, SleepTimerMode::EndOfTrack);
        backend.set_snapshot(BackendPlaybackSnapshot {
            position_ms: 100_000,
            duration_ms: 100_000,
            is_playing: false,
            ended: true,
            pending_action: None,
        });
        ctrl.tick_monitor().await;
        assert_eq!(ctrl.get_state().unwrap().status, PlaybackStatus::Paused);
        assert_eq!(ctrl.get_sleep_timer().mode, SleepTimerMode::Off);

        // Now with timer off and ended=true at end of queue, autoplay enqueues related track
        ctrl.toggle_play_pause().await.unwrap();
        backend.set_snapshot(BackendPlaybackSnapshot {
            position_ms: 100_000,
            duration_ms: 100_000,
            is_playing: false,
            ended: true,
            pending_action: None,
        });
        ctrl.tick_monitor().await;
        let after_autoplay = ctrl.get_state().unwrap();
        assert_eq!(after_autoplay.status, PlaybackStatus::Playing);
        assert_eq!(after_autoplay.current_track.as_ref().unwrap().id, "rel-1");
        assert_eq!(after_autoplay.queue.len(), 2);
    }

    #[tokio::test]
    async fn repeat_one_reloads_track_when_it_ends() {
        let db = Arc::new(Database::open_in_memory().unwrap());
        let host = Arc::new(PluginHost::new(Arc::clone(&db)));
        host.register(Arc::new(DummyResolver {
            manifest: dummy_manifest(),
            related: vec![],
        }))
        .unwrap();
        let t1 = sample_track("1", 100_000);
        let backend = Arc::new(SnapshotReportingBackend::new(BackendPlaybackSnapshot {
            position_ms: 10_000,
            duration_ms: 100_000,
            is_playing: true,
            ended: false,
            pending_action: None,
        }));
        let ctrl = PlaybackController::new(host, backend.clone(), db);
        ctrl.play_track(t1.clone(), Some(vec![t1]), None).await.unwrap();
        ctrl.set_repeat_mode(RepeatMode::One).unwrap();
        let before = backend.loads.load(std::sync::atomic::Ordering::SeqCst);

        backend.set_snapshot(BackendPlaybackSnapshot {
            position_ms: 100_000,
            duration_ms: 100_000,
            is_playing: false,
            ended: true,
            pending_action: None,
        });
        ctrl.tick_monitor().await;

        assert_eq!(backend.loads.load(std::sync::atomic::Ordering::SeqCst), before + 1);
        let st = ctrl.get_state().unwrap();
        assert_eq!(st.status, PlaybackStatus::Playing);
        assert_eq!(st.current_track.as_ref().unwrap().id, "1");
    }

    #[tokio::test]
    async fn offline_mode_blocks_uncached_network_resolution() {
        let db = Arc::new(Database::open_in_memory().unwrap());
        db.set_setting("offline_mode", "true").unwrap();

        let host = Arc::new(PluginHost::new(Arc::clone(&db)));
        host.register(Arc::new(DummyResolver {
            manifest: dummy_manifest(),
            related: vec![],
        }))
        .unwrap();

        let ctrl = PlaybackController::new(host, Arc::new(SimulatedAudioBackend::default()), db);
        let t1 = sample_track("not-downloaded", 90_000);
        let err = ctrl
            .play_track(t1.clone(), Some(vec![t1]), None)
            .await
            .unwrap_err();
        assert!(err.to_string().contains("Offline mode is enabled"));
    }

    #[tokio::test]
    async fn play_retries_403_at_most_once_then_errors() {
        use std::sync::atomic::AtomicUsize;

        struct CountingResolver {
            manifest: PluginManifest,
            calls: AtomicUsize,
            rejections: AtomicUsize,
        }
        impl Plugin for CountingResolver {
            fn manifest(&self) -> &PluginManifest {
                &self.manifest
            }
            fn as_catalog(&self) -> Option<&dyn CatalogPlugin> {
                None
            }
            fn as_stream_resolver(&self) -> Option<&dyn StreamResolverPlugin> {
                Some(self)
            }
        }
        #[async_trait]
        impl StreamResolverPlugin for CountingResolver {
            async fn resolve_stream(
                &self,
                track: &Track,
                _quality: StreamQuality,
            ) -> PluginResult<AudioStream> {
                let n = self.calls.fetch_add(1, Ordering::SeqCst) + 1;
                Ok(AudioStream {
                    url: format!("https://stream.invalid/{}/attempt-{n}.m4a", track.id),
                    mime_type: "audio/mp4".into(),
                    bitrate: 128,
                    expires_at: None,
                    headers: None,
                    resolver_plugin_id: self.manifest.id.clone(),
                    resolved_track_id: Some(track.id.clone()),
                })
            }

            async fn on_stream_rejected(&self, _track_id: &str) {
                self.rejections.fetch_add(1, Ordering::SeqCst);
            }
        }

        struct Fail403TwiceBackend {
            loads: AtomicUsize,
        }
        #[async_trait]
        impl AudioBackend for Fail403TwiceBackend {
            async fn load_and_play(&self, _track: &Track, stream: &AudioStream) -> AppResult<()> {
                let n = self.loads.fetch_add(1, Ordering::SeqCst);
                if n < 2 {
                    return Err(AppError::Audio("HTTP stream returned status 403 Forbidden".into()));
                }
                assert!(stream.url.ends_with("attempt-3.m4a"));
                Ok(())
            }
            async fn pause(&self) -> AppResult<()> {
                Ok(())
            }
            async fn resume(&self) -> AppResult<()> {
                Ok(())
            }
            async fn seek(&self, _position_ms: u64) -> AppResult<()> {
                Ok(())
            }
            async fn set_volume(&self, _volume: f32) -> AppResult<()> {
                Ok(())
            }
            async fn stop(&self) -> AppResult<()> {
                Ok(())
            }
        }

        let db = Arc::new(Database::open_in_memory().unwrap());
        let host = Arc::new(PluginHost::new(Arc::clone(&db)));
        let resolver = Arc::new(CountingResolver {
            manifest: dummy_manifest(),
            calls: AtomicUsize::new(0),
            rejections: AtomicUsize::new(0),
        });
        host.register(resolver.clone()).unwrap();

        let backend = Arc::new(Fail403TwiceBackend {
            loads: AtomicUsize::new(0),
        });
        let ctrl = PlaybackController::new(host, backend.clone(), db);
        let t1 = sample_track("retry-403", 120_000);
        let err = ctrl
            .play_track(t1.clone(), Some(vec![t1]), None)
            .await
            .unwrap_err();
        assert!(err.to_string().contains("403"));
        assert_eq!(ctrl.get_state().unwrap().status, PlaybackStatus::Error);
        // One initial resolve + exactly one re-resolve after the first 403.
        assert_eq!(resolver.calls.load(Ordering::SeqCst), 2);
        assert_eq!(resolver.rejections.load(Ordering::SeqCst), 1);
        assert_eq!(backend.loads.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn hanging_backend_load_times_out_and_sets_error() {
        struct HangingBackend;
        #[async_trait]
        impl AudioBackend for HangingBackend {
            async fn load_and_play(&self, _track: &Track, _stream: &AudioStream) -> AppResult<()> {
                std::future::pending::<()>().await;
                Ok(())
            }
            async fn pause(&self) -> AppResult<()> { Ok(()) }
            async fn resume(&self) -> AppResult<()> { Ok(()) }
            async fn seek(&self, _position_ms: u64) -> AppResult<()> { Ok(()) }
            async fn set_volume(&self, _volume: f32) -> AppResult<()> { Ok(()) }
            async fn stop(&self) -> AppResult<()> { Ok(()) }
        }
        struct OkResolver {
            manifest: PluginManifest,
        }
        impl Plugin for OkResolver {
            fn manifest(&self) -> &PluginManifest {
                &self.manifest
            }
            fn as_stream_resolver(&self) -> Option<&dyn StreamResolverPlugin> {
                Some(self)
            }
        }
        #[async_trait]
        impl StreamResolverPlugin for OkResolver {
            async fn resolve_stream(
                &self,
                track: &Track,
                _quality: StreamQuality,
            ) -> PluginResult<AudioStream> {
                Ok(AudioStream {
                    url: format!("https://stream.invalid/{}.m4a", track.id),
                    mime_type: "audio/mp4".into(),
                    bitrate: 128,
                    expires_at: None,
                    headers: None,
                    resolver_plugin_id: self.manifest.id.clone(),
                    resolved_track_id: Some(track.id.clone()),
                })
            }
        }

        let db = Arc::new(Database::open_in_memory().unwrap());
        let host = Arc::new(PluginHost::new(Arc::clone(&db)));
        host.register(Arc::new(OkResolver { manifest: dummy_manifest() })).unwrap();
        let ctrl = PlaybackController::new(host, Arc::new(HangingBackend), db);
        let t = sample_track("hang", 120_000);
        let err = ctrl.play_track(t.clone(), Some(vec![t]), None).await.unwrap_err();
        assert!(err.to_string().contains("did not start playback"));
        let state = ctrl.get_state().unwrap();
        assert_eq!(state.status, PlaybackStatus::Error);
        assert!(state.error.as_deref().unwrap_or("").contains("did not start playback"));
    }

    #[tokio::test]
    async fn data_saver_forces_low_quality_and_skips_prefetch() {
        use std::sync::Mutex as StdMutex;

        struct RecordingResolver {
            manifest: PluginManifest,
            requested: StdMutex<Vec<(String, StreamQuality)>>,
        }
        impl Plugin for RecordingResolver {
            fn manifest(&self) -> &PluginManifest {
                &self.manifest
            }
            fn as_stream_resolver(&self) -> Option<&dyn StreamResolverPlugin> {
                Some(self)
            }
        }
        #[async_trait]
        impl StreamResolverPlugin for RecordingResolver {
            async fn resolve_stream(
                &self,
                track: &Track,
                quality: StreamQuality,
            ) -> PluginResult<AudioStream> {
                self.requested
                    .lock()
                    .unwrap()
                    .push((track.id.clone(), quality));
                Ok(AudioStream {
                    url: format!("https://stream.invalid/{}.m4a", track.id),
                    mime_type: "audio/mp4".into(),
                    bitrate: 64,
                    expires_at: None,
                    headers: None,
                    resolver_plugin_id: self.manifest.id.clone(),
                    resolved_track_id: Some(track.id.clone()),
                })
            }
        }

        let db = Arc::new(Database::open_in_memory().unwrap());
        let host = Arc::new(PluginHost::new(Arc::clone(&db)));
        let resolver = Arc::new(RecordingResolver {
            manifest: dummy_manifest(),
            requested: StdMutex::new(Vec::new()),
        });
        host.register(resolver.clone()).unwrap();

        let ctrl = PlaybackController::new(host, Arc::new(SimulatedAudioBackend::default()), db);
        ctrl.set_data_saver(true).unwrap();

        let t1 = sample_track("ds-1", 120_000);
        let t2 = sample_track("ds-2", 120_000);
        ctrl.play_track(t1.clone(), Some(vec![t1, t2]), Some(StreamQuality::High))
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(40)).await;

        let calls = resolver.requested.lock().unwrap().clone();
        assert_eq!(calls, vec![("ds-1".to_string(), StreamQuality::Low)]);
    }

    #[tokio::test]
    async fn auto_skip_on_error_respects_content_filters_and_3_failure_cap() {
        struct SelectiveFailResolver {
            manifest: PluginManifest,
            fail_ids: Vec<String>,
        }
        impl Plugin for SelectiveFailResolver {
            fn manifest(&self) -> &PluginManifest {
                &self.manifest
            }
            fn as_stream_resolver(&self) -> Option<&dyn StreamResolverPlugin> {
                Some(self)
            }
        }
        #[async_trait]
        impl StreamResolverPlugin for SelectiveFailResolver {
            async fn resolve_stream(
                &self,
                track: &Track,
                _quality: StreamQuality,
            ) -> PluginResult<AudioStream> {
                if self.fail_ids.iter().any(|id| id == &track.id) {
                    return Err(agmusic_plugin_api::PluginError::Network(
                        "unavailable".into(),
                    ));
                }
                Ok(AudioStream {
                    url: format!("https://stream.invalid/{}.m4a", track.id),
                    mime_type: "audio/mp4".into(),
                    bitrate: 256,
                    expires_at: None,
                    headers: None,
                    resolver_plugin_id: self.manifest.id.clone(),
                    resolved_track_id: Some(track.id.clone()),
                })
            }
        }

        let db = Arc::new(Database::open_in_memory().unwrap());
        db.set_setting("blocked_artists", r#"["Blocked Artist"]"#)
            .unwrap();
        db.set_setting("disliked_tracks", r#"["disliked-1"]"#)
            .unwrap();
        db.set_setting("hide_explicit", "true").unwrap();
        db.set_setting("hide_video_songs", "true").unwrap();
        db.set_setting("hide_shorts", "true").unwrap();

        let host = Arc::new(PluginHost::new(Arc::clone(&db)));
        host.register(Arc::new(SelectiveFailResolver {
            manifest: dummy_manifest(),
            fail_ids: vec![
                "bad-1".into(),
                "bad-2".into(),
                "bad-3".into(),
                "bad-4".into(),
            ],
        }))
        .unwrap();

        let ctrl = PlaybackController::new(host, Arc::new(SimulatedAudioBackend::default()), db);
        ctrl.set_auto_skip_on_error(true).unwrap();

        let bad1 = sample_track("bad-1", 180_000);
        let mut blocked = sample_track("blocked", 180_000);
        blocked.artists = vec!["Blocked Artist".into()];
        let disliked = sample_track("disliked-1", 180_000);
        let mut explicit = sample_track("explicit-1", 180_000);
        explicit.explicit = Some(true);
        let mut video = sample_track("video-1", 180_000);
        video.title = "Song (Official Music Video)".into();
        let short = sample_track("short-1", 30_000);
        let good = sample_track("good-1", 190_000);

        let queue = vec![
            bad1.clone(),
            blocked,
            disliked,
            explicit,
            video,
            short,
            good,
        ];
        let state = ctrl.play_track(bad1, Some(queue), None).await.unwrap();
        assert_eq!(state.current_track.as_ref().unwrap().id, "good-1");
        assert!(ctrl.logs().iter().any(|l| l.category == "auto_skip"));

        // Now test 3 consecutive failure cap: bad-1 -> bad-2 -> bad-3 -> bad-4 (stops before bad-5/good)
        let bad_queue = vec![
            sample_track("bad-1", 180_000),
            sample_track("bad-2", 180_000),
            sample_track("bad-3", 180_000),
            sample_track("bad-4", 180_000),
            sample_track("good-2", 180_000),
        ];
        let err = ctrl
            .play_track(bad_queue[0].clone(), Some(bad_queue), None)
            .await
            .unwrap_err();
        assert!(err.to_string().contains("unavailable"));
    }

    #[tokio::test]
    async fn pause_on_mute_and_sponsorblock_and_crossfade_ticks() {
        use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                tokio::spawn(async move {
                    let mut reader = BufReader::new(&mut socket);
                    let mut line = String::new();
                    let _ = reader.read_line(&mut line).await;
                    let body = r#"[{"segment":[10.0,25.0],"category":"sponsor"}]"#;
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
                        body.len()
                    );
                    let _ = socket.write_all(resp.as_bytes()).await;
                });
            }
        });

        let db = Arc::new(Database::open_in_memory().unwrap());
        let host = Arc::new(PluginHost::new(Arc::clone(&db)));
        host.register(Arc::new(DummyResolver {
            manifest: dummy_manifest(),
            related: Vec::new(),
        }))
        .unwrap();

        let backend = Arc::new(SnapshotReportingBackend::new(BackendPlaybackSnapshot {
            position_ms: 15_000,
            duration_ms: 100_000,
            is_playing: true,
            ended: false,
            pending_action: None,
        }));
        let sb = Arc::new(SponsorBlockClient::with_base_url(format!(
            "http://127.0.0.1:{port}"
        )));
        let ctrl = PlaybackController::new(host, backend.clone(), db)
            .with_sponsorblock(sb);

        ctrl.set_pause_on_mute(true).await.unwrap();
        ctrl.set_sponsorblock_enabled(true).unwrap();

        let t1 = sample_track("sb-1", 100_000);
        let t2 = sample_track("cf-2", 100_000);
        ctrl.play_track(t1.clone(), Some(vec![t1, t2]), None)
            .await
            .unwrap();

        // Allow async SponsorBlock fetch to populate
        tokio::time::sleep(Duration::from_millis(80)).await;
        ctrl.tick_monitor().await;
        assert_eq!(ctrl.get_state().unwrap().position_ms, 25_000);
        assert!(ctrl.logs().iter().any(|l| l.category == "sponsorblock"));

        // Pause on mute when volume <= 0.001
        let muted = ctrl.set_volume(0.0).await.unwrap();
        assert_eq!(muted.status, PlaybackStatus::Paused);

        // Resume, enable 5s crossfade, and simulate 3s remaining -> early advance to cf-2
        ctrl.toggle_play_pause().await.unwrap();
        ctrl.set_crossfade_secs(5).await.unwrap();
        backend.set_snapshot(BackendPlaybackSnapshot {
            position_ms: 97_000,
            duration_ms: 100_000,
            is_playing: true,
            ended: false,
            pending_action: None,
        });
        ctrl.tick_monitor().await;
        let advanced = ctrl.get_state().unwrap();
        assert_eq!(advanced.current_track.as_ref().unwrap().id, "cf-2");
        assert!(ctrl.logs().iter().any(|l| l.category == "crossfade"));
    }

    struct CountingResolver {
        manifest: PluginManifest,
        calls: std::sync::atomic::AtomicUsize,
        fail: bool,
    }

    #[async_trait]
    impl Plugin for CountingResolver {
        fn manifest(&self) -> &PluginManifest {
            &self.manifest
        }

        fn as_stream_resolver(&self) -> Option<&dyn StreamResolverPlugin> {
            Some(self)
        }
    }

    #[async_trait]
    impl StreamResolverPlugin for CountingResolver {
        async fn resolve_stream(
            &self,
            track: &Track,
            _quality: StreamQuality,
        ) -> PluginResult<AudioStream> {
            self.calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            if self.fail {
                return Err(agmusic_plugin_api::PluginError::Network(
                    "HTTP 400 Bad Request from InnerTube".into(),
                ));
            }
            Ok(AudioStream {
                url: format!("https://stream.invalid/{}.opus", track.id),
                mime_type: "audio/webm; codecs=opus".into(),
                bitrate: 128,
                expires_at: None,
                headers: None,
                resolver_plugin_id: self.manifest.id.clone(),
                resolved_track_id: Some(track.id.clone()),
            })
        }
    }

    fn counting_setup(
        plugin_id: &str,
        fail: bool,
    ) -> (PlaybackController, Arc<Database>, Arc<CountingResolver>) {
        let db = Arc::new(Database::open_in_memory().unwrap());
        let host = Arc::new(PluginHost::new(Arc::clone(&db)));
        let resolver = Arc::new(CountingResolver {
            manifest: PluginManifest {
                id: plugin_id.into(),
                name: "Counting".into(),
                version: "1.0.0".into(),
                description: "Counting resolver".into(),
                author: "AGMusic".into(),
                capabilities: vec![PluginCapability::StreamResolver],
                icon: None,
                homepage: None,
                ..Default::default()
            },
            calls: std::sync::atomic::AtomicUsize::new(0),
            fail,
        });
        host.register(resolver.clone()).unwrap();
        let ctrl = PlaybackController::new(host, Arc::new(SimulatedAudioBackend::default()), Arc::clone(&db));
        (ctrl, db, resolver)
    }

    #[tokio::test]
    async fn resolve_failure_sets_error_status_never_loading() {
        let (ctrl, _db, resolver) = counting_setup("dummy", true);
        let t1 = sample_track("1", 180_000);
        let err = ctrl.play_track(t1.clone(), Some(vec![t1]), None).await.unwrap_err();
        assert!(err.to_string().contains("400"));
        let st = ctrl.get_state().unwrap();
        assert_eq!(st.status, PlaybackStatus::Error);
        assert!(st.error.as_deref().unwrap().contains("400"));
        assert!(resolver.calls.load(std::sync::atomic::Ordering::SeqCst) >= 1);
    }

    #[tokio::test]
    async fn toggle_play_while_loading_restarts_instead_of_erroring() {
        let (ctrl, _db, _resolver) = counting_setup("dummy", false);
        let t1 = sample_track("1", 180_000);
        ctrl.play_track(t1.clone(), Some(vec![t1]), None).await.unwrap();
        {
            let mut g = ctrl.state.write().unwrap();
            g.status = PlaybackStatus::Loading;
            g.current_stream = None;
        }
        let st = ctrl.toggle_play_pause().await.expect("must not error with 'still loading'");
        assert_eq!(st.status, PlaybackStatus::Playing);

        // Loading with no queue slot is a no-op, not an error.
        {
            let mut g = ctrl.state.write().unwrap();
            g.status = PlaybackStatus::Loading;
            g.queue_index = None;
        }
        let st = ctrl.toggle_play_pause().await.unwrap();
        assert_eq!(st.status, PlaybackStatus::Loading);
    }

    #[tokio::test]
    async fn downloaded_track_never_calls_resolver_even_for_youtube_plugin() {
        let temp_file = std::env::temp_dir().join(format!("agmusic-dl-{}.webm", Uuid::new_v4()));
        std::fs::write(&temp_file, b"audio-bytes").unwrap();
        // Resolver fails and counts: any call would be observable.
        let (ctrl, db, resolver) = counting_setup("ytmusic", true);
        let mut t1 = sample_track("yt1", 180_000);
        t1.plugin_id = "ytmusic".into();
        db.upsert_download(&t1, &temp_file.to_string_lossy(), "audio/webm", 192, 11, 11, "completed", None)
            .unwrap();
        let st = ctrl.play_track(t1.clone(), Some(vec![t1]), None).await.unwrap();
        assert_eq!(st.status, PlaybackStatus::Playing);
        assert_eq!(st.current_stream.as_ref().unwrap().resolver_plugin_id, "offline");
        assert_eq!(resolver.calls.load(std::sync::atomic::Ordering::SeqCst), 0);
        let _ = std::fs::remove_file(temp_file);
    }
}
