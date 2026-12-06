use agmusic_plugin_api::{PlaybackState, RepeatMode, StreamQuality, Track};
use tauri::{AppHandle, State};

use crate::audio::{SleepTimerMode, SleepTimerState};
use crate::error::{AppError, AppResult};
use crate::AppState;

/// Resolves and starts playing `track`, optionally replacing the active queue.
#[tauri::command]
pub async fn play_track(
    state: State<'_, AppState>,
    track: Track,
    queue: Option<Vec<Track>>,
    quality: Option<StreamQuality>,
) -> AppResult<PlaybackState> {
    state.playback.play_track(track, queue, quality).await
}

/// Toggles between playing and paused playback states.
#[tauri::command]
pub async fn toggle_play_pause(state: State<'_, AppState>) -> AppResult<PlaybackState> {
    state.playback.toggle_play_pause().await
}

/// Seeks the active track to `position_ms`.
#[tauri::command]
pub async fn seek_to(state: State<'_, AppState>, position_ms: u64) -> AppResult<PlaybackState> {
    state.playback.seek_to(position_ms).await
}

/// Advances playback to the next track in the queue.
#[tauri::command]
pub async fn next_track(state: State<'_, AppState>) -> AppResult<PlaybackState> {
    state.playback.next_track().await
}

/// Restarts the current track or navigates to the previous track in the queue.
#[tauri::command]
pub async fn prev_track(state: State<'_, AppState>) -> AppResult<PlaybackState> {
    state.playback.prev_track().await
}

/// Sets output playback volume (`0.0`..=`1.0`).
#[tauri::command]
pub async fn set_volume(state: State<'_, AppState>, volume: f32) -> AppResult<PlaybackState> {
    state.playback.set_volume(volume).await
}

/// Sets the queue repeat mode (`off`, `all`, or `one`).
#[tauri::command]
pub fn set_repeat_mode(
    state: State<'_, AppState>,
    repeat_mode: RepeatMode,
) -> AppResult<PlaybackState> {
    state.playback.set_repeat_mode(repeat_mode)
}

/// Toggles shuffle playback mode.
#[tauri::command]
pub fn toggle_shuffle(state: State<'_, AppState>) -> AppResult<PlaybackState> {
    state.playback.toggle_shuffle()
}

/// Appends a track to the playback queue.
#[tauri::command]
pub fn enqueue_track(state: State<'_, AppState>, track: Track) -> AppResult<PlaybackState> {
    state.playback.enqueue_track(track)
}

/// Inserts a track immediately after the active track in the queue.
#[tauri::command]
pub fn play_next(state: State<'_, AppState>, track: Track) -> AppResult<PlaybackState> {
    state.playback.play_next(track)
}

/// Removes the track at `index` from the playback queue.
#[tauri::command]
pub fn remove_from_queue(state: State<'_, AppState>, index: usize) -> AppResult<PlaybackState> {
    state.playback.remove_from_queue(index)
}

/// Moves a queued track from `from_index` to `to_index`.
#[tauri::command]
pub fn reorder_queue(
    state: State<'_, AppState>,
    from_index: usize,
    to_index: usize,
) -> AppResult<PlaybackState> {
    state.playback.reorder_queue(from_index, to_index)
}

/// Stops playback and clears the active queue.
#[tauri::command]
pub async fn clear_queue(state: State<'_, AppState>) -> AppResult<PlaybackState> {
    state.playback.clear_queue().await
}

/// Sets playback speed (`0.5`..=`2.0`) on the active audio backend.
#[tauri::command]
pub async fn set_playback_speed(state: State<'_, AppState>, speed: f32) -> AppResult<()> {
    state.playback.set_playback_speed(speed).await
}

/// Enables or disables audio loudness normalization on the active audio backend.
#[tauri::command]
pub async fn set_normalization(state: State<'_, AppState>, enabled: bool) -> AppResult<()> {
    state.playback.set_normalization(enabled).await
}

/// Configures the sleep timer (`off`, `{ minutes }`, or `endOfTrack`).
#[tauri::command]
pub fn set_sleep_timer(
    state: State<'_, AppState>,
    mode: SleepTimerMode,
) -> AppResult<SleepTimerState> {
    state.playback.set_sleep_timer(mode)
}

/// Returns the current sleep timer mode and remaining seconds.
#[tauri::command]
pub fn get_sleep_timer(state: State<'_, AppState>) -> AppResult<SleepTimerState> {
    Ok(state.playback.get_sleep_timer())
}

/// Opens the system equalizer panel (supported on Android).
#[tauri::command]
pub async fn open_equalizer(app: AppHandle) -> AppResult<()> {
    #[cfg(target_os = "android")]
    {
        use tauri_plugin_android_audio::AndroidAudioExt;
        tokio::task::spawn_blocking(move || app.android_audio().open_equalizer())
            .await
            .map_err(|err| AppError::Audio(format!("open equalizer task failed: {err}")))?
            .map_err(|err| AppError::Audio(err.to_string()))
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        Err(AppError::InvalidInput(
            "System equalizer panel is handled in-app on desktop".to_string(),
        ))
    }
}

/// Opens system battery optimization settings (supported on Android).
#[tauri::command]
pub async fn open_battery_optimization_settings(app: AppHandle) -> AppResult<()> {
    #[cfg(target_os = "android")]
    {
        use tauri_plugin_android_audio::AndroidAudioExt;
        tokio::task::spawn_blocking(move || app.android_audio().open_battery_optimization_settings())
            .await
            .map_err(|err| AppError::Audio(format!("open battery settings task failed: {err}")))?
            .map_err(|err| AppError::Audio(err.to_string()))
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        Err(AppError::InvalidInput(
            "Battery optimization settings are only applicable on Android".to_string(),
        ))
    }
}

/// Updates the embedded `yt-dlp` runtime (Android and desktop) and returns status.
#[tauri::command]
pub async fn update_ytdlp(app: AppHandle) -> AppResult<String> {
    #[cfg(target_os = "android")]
    {
        use tauri_plugin_android_audio::AndroidAudioExt;
        let res = tokio::task::spawn_blocking(move || app.android_audio().update_ytdlp())
            .await
            .map_err(|err| AppError::Audio(format!("update yt-dlp task failed: {err}")))?
            .map_err(|err| AppError::Audio(err.to_string()))?;
        Ok(res.status)
    }
    #[cfg(not(target_os = "android"))]
    {
        crate::plugins::desktop_ytdlp::update_desktop_ytdlp(&app).await
    }
}

/// Updates the 5-band desktop WebAudio-free native EQ gains (dB) on desktop backends.
#[tauri::command]
pub fn set_desktop_eq(state: State<'_, AppState>, bands: Vec<f32>) -> AppResult<Vec<f32>> {
    #[cfg(not(target_os = "android"))]
    {
        Ok(state.desktop_audio.set_eq_bands(&bands).to_vec())
    }
    #[cfg(target_os = "android")]
    {
        let _ = state;
        Ok(bands)
    }
}

/// Reports live HTML5/WebAudio playback state back to the desktop backend.
#[tauri::command]
pub fn report_desktop_audio_state(
    state: State<'_, AppState>,
    position_ms: u64,
    duration_ms: u64,
    is_playing: bool,
    ended: bool,
) -> AppResult<()> {
    #[cfg(not(target_os = "android"))]
    {
        state
            .desktop_audio
            .report_state(position_ms, duration_ms, is_playing, ended);
    }
    #[cfg(target_os = "android")]
    {
        let _ = (state, position_ms, duration_ms, is_playing, ended);
    }
    Ok(())
}

/// Returns the current [`PlaybackState`] snapshot, syncing position with the backend when playing.
#[tauri::command]
pub async fn get_playback_state(state: State<'_, AppState>) -> AppResult<PlaybackState> {
    state.playback.sync_state().await
}

/// Resolves a muxed music-video stream for a YouTube Music `video_id` and returns a loopback URL
/// the WebView `<video>` element can play (see `core::video_proxy`).
#[tauri::command]
pub async fn resolve_video_stream(
    state: State<'_, AppState>,
    video_id: String,
) -> AppResult<String> {
    let stream = state.ytmusic.resolve_video_stream(video_id.trim()).await?;
    let user_agent = stream
        .headers
        .as_ref()
        .and_then(|h| h.get("User-Agent").cloned())
        .unwrap_or_default();
    Ok(state.video_proxy.register(stream.url, user_agent))
}
