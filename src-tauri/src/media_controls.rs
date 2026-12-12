//! OS media controls integration (MPRIS on Linux, SMTC on Windows, Now Playing on macOS) via
//! `souvlaki`. Exposes Vesper to media keys / desktop widgets and mirrors playback state to them.
//!
//! Failures are never fatal: if the platform backend (e.g. the D-Bus session bus) is unavailable,
//! a warning is logged and the app continues without OS media controls.

use std::sync::Arc;
use std::time::Duration;

use agmusic_plugin_api::{PlaybackState, PlaybackStatus, Track};
use souvlaki::{
    MediaControlEvent, MediaControls, MediaMetadata, MediaPlayback, MediaPosition, PlatformConfig,
    SeekDirection,
};
use tracing::{debug, warn};

use crate::audio::PlaybackController;

/// How far a relative seek (`Seek`/`SeekBy` without an amount) moves, in milliseconds.
const DEFAULT_SEEK_STEP_MS: u64 = 5_000;
const POLL_INTERVAL: Duration = Duration::from_millis(500);
/// Position drift (ms) beyond which we push a fresh progress value to the OS.
const POSITION_RESYNC_MS: u64 = 2_000;

/// Controller-level action derived from an OS media event.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MediaAction {
    Play,
    Pause,
    Toggle,
    Next,
    Previous,
    SeekRelativeMs(i64),
    SeekAbsoluteMs(u64),
}

/// Maps a souvlaki event to a [`MediaAction`]; `None` for events Vesper does not handle.
pub fn action_for_event(event: &MediaControlEvent) -> Option<MediaAction> {
    let signed = |dir: &SeekDirection, ms: u64| match dir {
        SeekDirection::Forward => ms as i64,
        SeekDirection::Backward => -(ms as i64),
    };
    Some(match event {
        MediaControlEvent::Play => MediaAction::Play,
        MediaControlEvent::Pause | MediaControlEvent::Stop => MediaAction::Pause,
        MediaControlEvent::Toggle => MediaAction::Toggle,
        MediaControlEvent::Next => MediaAction::Next,
        MediaControlEvent::Previous => MediaAction::Previous,
        MediaControlEvent::Seek(dir) => MediaAction::SeekRelativeMs(signed(dir, DEFAULT_SEEK_STEP_MS)),
        MediaControlEvent::SeekBy(dir, d) => {
            MediaAction::SeekRelativeMs(signed(dir, d.as_millis() as u64))
        }
        MediaControlEvent::SetPosition(MediaPosition(d)) => {
            MediaAction::SeekAbsoluteMs(d.as_millis() as u64)
        }
        _ => return None,
    })
}

/// Applies `action` to the playback controller.
async fn dispatch(controller: &PlaybackController, action: MediaAction) {
    let status = controller.get_state().map(|s| s.status).unwrap_or_default();
    let playing = status == PlaybackStatus::Playing;
    let result = match action {
        MediaAction::Play if !playing => controller.toggle_play_pause().await.map(|_| ()),
        MediaAction::Pause if playing => controller.toggle_play_pause().await.map(|_| ()),
        MediaAction::Play | MediaAction::Pause => Ok(()),
        MediaAction::Toggle => controller.toggle_play_pause().await.map(|_| ()),
        MediaAction::Next => controller.next_track().await.map(|_| ()),
        MediaAction::Previous => controller.prev_track().await.map(|_| ()),
        MediaAction::SeekAbsoluteMs(ms) => controller.seek_to(ms).await.map(|_| ()),
        MediaAction::SeekRelativeMs(delta) => match controller.get_state() {
            Ok(s) => {
                let mut target = (s.position_ms as i64).saturating_add(delta).max(0) as u64;
                if s.duration_ms > 0 {
                    target = target.min(s.duration_ms);
                }
                controller.seek_to(target).await.map(|_| ())
            }
            Err(e) => Err(e),
        },
    };
    if let Err(err) = result {
        debug!(error = %err, ?action, "media control action failed");
    }
}

/// Converts playback state to the souvlaki playback value.
fn playback_for(state: &PlaybackState) -> MediaPlayback {
    let progress = Some(MediaPosition(Duration::from_millis(state.position_ms)));
    match state.status {
        PlaybackStatus::Playing | PlaybackStatus::Loading => MediaPlayback::Playing { progress },
        PlaybackStatus::Paused => MediaPlayback::Paused { progress },
        PlaybackStatus::Idle | PlaybackStatus::Error => MediaPlayback::Stopped,
    }
}

fn track_key(track: &Option<Track>) -> Option<(String, String)> {
    track.as_ref().map(|t| (t.plugin_id.clone(), t.id.clone()))
}

/// Starts OS media controls on a dedicated thread. `hwnd` is the native window handle
/// (Windows only; pass `None` elsewhere). Never panics or returns an error.
pub fn init(controller: Arc<PlaybackController>, hwnd: Option<usize>) {
    let spawned = std::thread::Builder::new()
        .name("vesper-media-controls".into())
        .spawn(move || run(controller, hwnd));
    if let Err(err) = spawned {
        warn!(error = %err, "failed to spawn media controls thread");
    }
}

fn run(controller: Arc<PlaybackController>, hwnd: Option<usize>) {
    let config = PlatformConfig {
        dbus_name: "vesper",
        display_name: "Vesper",
        hwnd: hwnd.map(|h| h as *mut std::ffi::c_void),
    };
    let mut controls = match MediaControls::new(config) {
        Ok(c) => c,
        Err(err) => {
            warn!(error = ?err, "OS media controls unavailable; continuing without them");
            return;
        }
    };

    let cb_controller = Arc::clone(&controller);
    if let Err(err) = controls.attach(move |event: MediaControlEvent| {
        if let Some(action) = action_for_event(&event) {
            let c = Arc::clone(&cb_controller);
            tauri::async_runtime::spawn(async move { dispatch(&c, action).await });
        }
    }) {
        warn!(error = ?err, "failed to attach OS media control events");
        return;
    }

    let mut last_track: Option<(String, String)> = None;
    let mut last_status: Option<PlaybackStatus> = None;
    let mut last_pushed_pos: u64 = 0;
    loop {
        std::thread::sleep(POLL_INTERVAL);
        let Ok(state) = controller.get_state() else {
            continue;
        };

        let key = track_key(&state.current_track);
        if key != last_track {
            if let Some(t) = &state.current_track {
                let artist = t.artists.join(", ");
                let duration = if t.duration_ms > 0 { t.duration_ms } else { state.duration_ms };
                let _ = controls.set_metadata(MediaMetadata {
                    title: Some(&t.title),
                    artist: if artist.is_empty() { None } else { Some(&artist) },
                    album: t.album.as_deref(),
                    cover_url: t.artwork_url.as_deref(),
                    duration: (duration > 0).then(|| Duration::from_millis(duration)),
                });
            } else {
                let _ = controls.set_metadata(MediaMetadata::default());
            }
            last_track = key;
            last_status = None; // force a playback refresh
        }

        let drift = state.position_ms.abs_diff(last_pushed_pos);
        let playing = state.status == PlaybackStatus::Playing;
        let status_changed = last_status != Some(state.status);
        // While playing, the OS extrapolates position; only resync on seeks/drift.
        let expected = playing && !status_changed && drift < POSITION_RESYNC_MS;
        if status_changed || (!expected && drift >= POSITION_RESYNC_MS) || (!playing && drift > 0) {
            let _ = controls.set_playback(playback_for(&state));
            last_status = Some(state.status);
            last_pushed_pos = state.position_ms;
        } else if playing {
            // Advance our notion of "expected" position by wall time.
            last_pushed_pos = last_pushed_pos.saturating_add(POLL_INTERVAL.as_millis() as u64);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_basic_events() {
        assert_eq!(action_for_event(&MediaControlEvent::Play), Some(MediaAction::Play));
        assert_eq!(action_for_event(&MediaControlEvent::Pause), Some(MediaAction::Pause));
        assert_eq!(action_for_event(&MediaControlEvent::Toggle), Some(MediaAction::Toggle));
        assert_eq!(action_for_event(&MediaControlEvent::Next), Some(MediaAction::Next));
        assert_eq!(action_for_event(&MediaControlEvent::Previous), Some(MediaAction::Previous));
        assert_eq!(action_for_event(&MediaControlEvent::Raise), None);
    }

    #[test]
    fn maps_seek_events() {
        assert_eq!(
            action_for_event(&MediaControlEvent::SeekBy(
                SeekDirection::Backward,
                Duration::from_secs(10)
            )),
            Some(MediaAction::SeekRelativeMs(-10_000))
        );
        assert_eq!(
            action_for_event(&MediaControlEvent::Seek(SeekDirection::Forward)),
            Some(MediaAction::SeekRelativeMs(5_000))
        );
        assert_eq!(
            action_for_event(&MediaControlEvent::SetPosition(MediaPosition(
                Duration::from_millis(42_500)
            ))),
            Some(MediaAction::SeekAbsoluteMs(42_500))
        );
    }

    #[test]
    fn playback_status_mapping() {
        let mut s = PlaybackState::default();
        assert!(matches!(playback_for(&s), MediaPlayback::Stopped));
        s.status = PlaybackStatus::Paused;
        assert!(matches!(playback_for(&s), MediaPlayback::Paused { .. }));
        s.status = PlaybackStatus::Playing;
        assert!(matches!(playback_for(&s), MediaPlayback::Playing { .. }));
    }
}
