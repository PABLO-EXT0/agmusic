use agmusic_plugin_api::{AudioStream, Track};
use async_trait::async_trait;
use tauri::AppHandle;
use tauri_plugin_android_audio::{AndroidAudioExt, LoadTrackRequest};

use crate::audio::controller::BackendPlaybackSnapshot;
use crate::audio::AudioBackend;
use crate::error::{AppError, AppResult};

/// Android [`AudioBackend`] backed by `tauri-plugin-android-audio` (Media3/ExoPlayer).
pub struct AndroidAudioBackend {
    app_handle: AppHandle,
}

impl AndroidAudioBackend {
    /// Creates a new [`AndroidAudioBackend`] bound to `app_handle`.
    pub fn new(app_handle: AppHandle) -> Self {
        Self { app_handle }
    }

    async fn run_blocking<T, F>(&self, op: F) -> AppResult<T>
    where
        T: Send + 'static,
        F: FnOnce(&AppHandle) -> tauri_plugin_android_audio::Result<T> + Send + 'static,
    {
        let app = self.app_handle.clone();
        tokio::task::spawn_blocking(move || op(&app))
            .await
            .map_err(|err| AppError::Audio(format!("android audio task failed: {err}")))?
            .map_err(|err| AppError::Audio(err.to_string()))
    }
}

#[async_trait]
impl AudioBackend for AndroidAudioBackend {
    async fn load_and_play(&self, track: &Track, stream: &AudioStream) -> AppResult<()> {
        let req = LoadTrackRequest {
            url: stream.url.clone(),
            title: track.title.clone(),
            artist: track.artists.join(", "),
            album: track.album.clone(),
            artwork_url: track.artwork_url.clone(),
            mime_type: Some(stream.mime_type.clone()),
            headers: stream.headers.clone(),
        };
        self.run_blocking(move |app| app.android_audio().load_and_play(req))
            .await
    }

    async fn pause(&self) -> AppResult<()> {
        self.run_blocking(|app| app.android_audio().pause()).await
    }

    async fn resume(&self) -> AppResult<()> {
        self.run_blocking(|app| app.android_audio().resume()).await
    }

    async fn seek(&self, position_ms: u64) -> AppResult<()> {
        self.run_blocking(move |app| app.android_audio().seek(position_ms))
            .await
    }

    async fn set_volume(&self, volume: f32) -> AppResult<()> {
        self.run_blocking(move |app| app.android_audio().set_volume(volume))
            .await
    }

    async fn stop(&self) -> AppResult<()> {
        self.run_blocking(|app| app.android_audio().stop()).await
    }

    async fn get_snapshot(&self) -> Option<BackendPlaybackSnapshot> {
        self.run_blocking(|app| app.android_audio().get_position())
            .await
            .ok()
            .map(|p| BackendPlaybackSnapshot {
                position_ms: p.position_ms,
                duration_ms: p.duration_ms,
                is_playing: p.is_playing,
                ended: p.ended,
                pending_action: p.pending_action,
                error: p.error,
            })
    }

    async fn set_playback_speed(&self, speed: f32) -> AppResult<()> {
        self.run_blocking(move |app| app.android_audio().set_playback_speed(speed))
            .await
    }

    async fn set_normalization(&self, enabled: bool) -> AppResult<()> {
        self.run_blocking(move |app| app.android_audio().set_normalization(enabled))
            .await
    }
}
