use agmusic_plugin_api::{PlaybackState, RepeatMode, StreamQuality, Track};
use tauri::{AppHandle, State};

use crate::audio::{
    AudioOutputDevice, PlaybackLogEntry, ResolvedVideo, SleepTimerMode, SleepTimerState,
};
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

/// Appends multiple tracks to the playback queue in one call.
#[tauri::command]
pub async fn enqueue_tracks(
    state: State<'_, AppState>,
    tracks: Vec<Track>,
) -> AppResult<PlaybackState> {
    state.playback.enqueue_tracks(tracks).await
}

/// Inserts multiple tracks immediately after the active track, preserving order.
#[tauri::command]
pub async fn play_next_tracks(
    state: State<'_, AppState>,
    tracks: Vec<Track>,
) -> AppResult<PlaybackState> {
    state.playback.play_next_tracks(tracks).await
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

/// Resolves an H.264 MP4 (or Linux MJPEG bridge) video stream URL for `track`.
#[tauri::command]
pub async fn resolve_track_video(
    state: State<'_, AppState>,
    track: Track,
    start_ms: Option<u64>,
) -> AppResult<ResolvedVideo> {
    let stream = state.ytmusic.resolve_video_stream(&track).await?;
    state
        .video_proxy
        .register_and_build_url(stream, start_ms.unwrap_or(0))
        .await
}

/// Configures crossfade duration in seconds (`0`..=`12`).
#[tauri::command]
pub async fn set_crossfade(state: State<'_, AppState>, seconds: u32) -> AppResult<()> {
    state.playback.set_crossfade_secs(seconds).await
}

/// Enables or disables silence skipping during playback.
#[tauri::command]
pub async fn set_skip_silence(state: State<'_, AppState>, enabled: bool) -> AppResult<()> {
    state.playback.set_skip_silence(enabled).await
}

/// Enables or disables SponsorBlock non-music segment auto-skip.
#[tauri::command]
pub fn set_sponsorblock_enabled(state: State<'_, AppState>, enabled: bool) -> AppResult<()> {
    state.playback.set_sponsorblock_enabled(enabled)
}

/// Enables or disables automatic skip to the next track when playback errors occur.
#[tauri::command]
pub fn set_auto_skip_on_error(state: State<'_, AppState>, enabled: bool) -> AppResult<()> {
    state.playback.set_auto_skip_on_error(enabled)
}

/// Enables or disables Data Saver low-bandwidth audio mode.
#[tauri::command]
pub fn set_data_saver(state: State<'_, AppState>, enabled: bool) -> AppResult<()> {
    state.playback.set_data_saver(enabled)
}

/// Enables or disables automatic pause when device media volume is muted.
#[tauri::command]
pub async fn set_pause_on_mute(state: State<'_, AppState>, enabled: bool) -> AppResult<()> {
    state.playback.set_pause_on_mute(enabled).await
}

/// Enables or disables automatic playback resume when a Bluetooth audio device connects.
#[tauri::command]
pub async fn set_resume_on_bluetooth(state: State<'_, AppState>, enabled: bool) -> AppResult<()> {
    state.playback.set_resume_on_bluetooth(enabled).await
}

/// Lists available audio output devices reported by the host audio backend.
#[tauri::command]
pub async fn list_audio_output_devices(
    state: State<'_, AppState>,
) -> AppResult<Vec<AudioOutputDevice>> {
    state.playback.list_audio_output_devices().await
}

/// Selects the active audio output device (`None` restores system default).
#[tauri::command]
pub async fn set_audio_output_device(
    state: State<'_, AppState>,
    device_id: Option<String>,
) -> AppResult<()> {
    state.playback.set_audio_output_device(device_id).await
}

/// Returns recent structured playback log entries (most recent `limit` if provided).
#[tauri::command]
pub fn get_playback_logs(
    state: State<'_, AppState>,
    limit: Option<usize>,
) -> AppResult<Vec<PlaybackLogEntry>> {
    let mut entries = state.playback.logs();
    if let Some(max) = limit {
        if entries.len() > max {
            let start = entries.len().saturating_sub(max);
            entries = entries.split_off(start);
        }
    }
    Ok(entries)
}

/// Clears buffered playback diagnostic logs.
#[tauri::command]
pub fn clear_playback_logs(state: State<'_, AppState>) -> AppResult<()> {
    state.playback.clear_logs();
    Ok(())
}

/// Configures Discord Rich Presence enabled state and optional custom application ID.
#[tauri::command]
pub fn set_discord_rpc(
    state: State<'_, AppState>,
    enabled: bool,
    app_id: Option<String>,
) -> AppResult<()> {
    state
        .db
        .set_setting("discord_rpc_enabled", if enabled { "true" } else { "false" })?;
    let trimmed_id = app_id
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    state
        .db
        .set_setting("discord_app_id", trimmed_id.as_deref().unwrap_or(""))?;
    state.discord.set_config(enabled, trimmed_id);
    state.playback.update_discord_presence();
    Ok(())
}
