use serde::de::DeserializeOwned;
use tauri::{
    plugin::{PluginApi, PluginHandle},
    AppHandle, Runtime,
};

use crate::{
    DownloadNotificationRequest, ImportLocalFolderRequest, ImportLocalFolderResponse,
    InstallApkRequest, InstallApkResponse, ListAudioDevicesResponse, LoadTrackRequest,
    NormalizationRequest, OpenUrlRequest, PauseOnMuteRequest, PositionResponse, Result,
    ResumeOnBluetoothRequest, SeekRequest, SetAudioDeviceRequest, SkipSilenceRequest, SpeedRequest,
    VolumeRequest, YouTubeSignInResponse, YtDlpResolveRequest, YtDlpStreamResponse,
    YtDlpUpdateResponse,
};

/// Initializes the Android audio plugin bridge against `com.agmusic.audio.AudioPlugin`.
pub fn init<R: Runtime, C: DeserializeOwned>(
    _app: &AppHandle<R>,
    api: PluginApi<R, C>,
) -> Result<AndroidAudio<R>> {
    let handle = api.register_android_plugin("com.agmusic.audio", "AudioPlugin")?;
    Ok(AndroidAudio(handle))
}

/// Synchronous handle to the Android Media3 audio plugin.
pub struct AndroidAudio<R: Runtime>(PluginHandle<R>);

impl<R: Runtime> AndroidAudio<R> {
    /// Loads the provided audio stream and metadata and starts playback immediately.
    pub fn load_and_play(&self, payload: LoadTrackRequest) -> Result<()> {
        self.0
            .run_mobile_plugin("loadAndPlay", payload)
            .map_err(Into::into)
    }

    /// Pauses current playback.
    pub fn pause(&self) -> Result<()> {
        self.0.run_mobile_plugin("pause", ()).map_err(Into::into)
    }

    /// Resumes playback if paused.
    pub fn resume(&self) -> Result<()> {
        self.0.run_mobile_plugin("resume", ()).map_err(Into::into)
    }

    /// Seeks to `position_ms` in the active media item.
    pub fn seek(&self, position_ms: u64) -> Result<()> {
        self.0
            .run_mobile_plugin("seek", SeekRequest { position_ms })
            .map_err(Into::into)
    }

    /// Sets playback volume (`0.0` to `1.0`).
    pub fn set_volume(&self, volume: f32) -> Result<()> {
        self.0
            .run_mobile_plugin("setVolume", VolumeRequest { volume })
            .map_err(Into::into)
    }

    /// Sets playback speed (`0.5` to `2.0`).
    pub fn set_playback_speed(&self, speed: f32) -> Result<()> {
        self.0
            .run_mobile_plugin("setPlaybackSpeed", SpeedRequest { speed })
            .map_err(Into::into)
    }

    /// Enables or disables loudness normalization on the active audio session.
    pub fn set_normalization(&self, enabled: bool) -> Result<()> {
        self.0
            .run_mobile_plugin("setNormalization", NormalizationRequest { enabled })
            .map_err(Into::into)
    }

    /// Enables or disables skipping silence during playback.
    pub fn set_skip_silence(&self, enabled: bool) -> Result<()> {
        self.0
            .run_mobile_plugin("setSkipSilence", SkipSilenceRequest { enabled })
            .map_err(Into::into)
    }

    /// Enables or disables automatic pause when media volume is muted.
    pub fn set_pause_on_mute(&self, enabled: bool) -> Result<()> {
        self.0
            .run_mobile_plugin("setPauseOnMute", PauseOnMuteRequest { enabled })
            .map_err(Into::into)
    }

    /// Enables or disables automatic playback resume when a Bluetooth audio device connects.
    pub fn set_resume_on_bluetooth(&self, enabled: bool) -> Result<()> {
        self.0
            .run_mobile_plugin("setResumeOnBluetooth", ResumeOnBluetoothRequest { enabled })
            .map_err(Into::into)
    }

    /// Lists available Android audio output devices, including system default.
    pub fn list_audio_devices(&self) -> Result<ListAudioDevicesResponse> {
        self.0
            .run_mobile_plugin("listAudioDevices", ())
            .map_err(Into::into)
    }

    /// Selects a preferred Android audio output device (`None` resets to system default).
    pub fn set_audio_device(&self, device_id: Option<String>) -> Result<()> {
        self.0
            .run_mobile_plugin("setAudioDevice", SetAudioDeviceRequest { device_id })
            .map_err(Into::into)
    }

    /// Opens the Android system audio equalizer panel for the active session.
    pub fn open_equalizer(&self) -> Result<()> {
        self.0
            .run_mobile_plugin("openEqualizer", ())
            .map_err(Into::into)
    }

    /// Opens Android battery optimization settings for this app.
    pub fn open_battery_optimization_settings(&self) -> Result<()> {
        self.0
            .run_mobile_plugin("openBatteryOptimizationSettings", ())
            .map_err(Into::into)
    }

    /// Opens an external `https://` URL in Android's default browser via `ACTION_VIEW`.
    pub fn open_external_url(&self, url: String) -> Result<()> {
        self.0
            .run_mobile_plugin("openExternalUrl", OpenUrlRequest { url })
            .map_err(Into::into)
    }

    /// Stops playback and clears the active media item.
    pub fn stop(&self) -> Result<()> {
        self.0.run_mobile_plugin("stop", ()).map_err(Into::into)
    }

    /// Returns the current playback position, duration, playing state, and pending action.
    pub fn get_position(&self) -> Result<PositionResponse> {
        self.0
            .run_mobile_plugin("getPosition", ())
            .map_err(Into::into)
    }

    /// Resolves a media URL using the embedded `yt-dlp` runtime.
    pub fn resolve_via_ytdlp(
        &self,
        url: String,
        cookie: Option<String>,
        priority: Option<String>,
    ) -> Result<YtDlpStreamResponse> {
        self.0
            .run_mobile_plugin(
                "resolveViaYtDlp",
                YtDlpResolveRequest {
                    url,
                    cookie,
                    priority,
                },
            )
            .map_err(Into::into)
    }

    /// Launches in-app YouTube Music WebView sign-in and returns captured cookies.
    pub fn sign_in_ytmusic(&self) -> Result<YouTubeSignInResponse> {
        self.0
            .run_mobile_plugin("signInYouTubeMusic", ())
            .map_err(Into::into)
    }

    /// Clears WebView cookies stored by in-app YouTube Music sign-in.
    pub fn clear_ytmusic_cookies(&self) -> Result<()> {
        self.0
            .run_mobile_plugin("clearYouTubeCookies", ())
            .map_err(Into::into)
    }

    /// Updates the embedded `yt-dlp` binary on the stable channel.
    pub fn update_ytdlp(&self) -> Result<YtDlpUpdateResponse> {
        self.0
            .run_mobile_plugin("updateYtDlp", ())
            .map_err(Into::into)
    }

    /// Updates or dismisses the native Android download progress notification.
    pub fn update_download_notification(&self, payload: DownloadNotificationRequest) -> Result<()> {
        self.0
            .run_mobile_plugin("updateDownloadNotification", payload)
            .map_err(Into::into)
    }

    /// Opens the Android folder picker, copies supported audio files into `downloads_dir`,
    /// and returns extracted track metadata.
    pub fn import_local_folder(&self, downloads_dir: String) -> Result<ImportLocalFolderResponse> {
        self.0
            .run_mobile_plugin(
                "importLocalFolder",
                ImportLocalFolderRequest { downloads_dir },
            )
            .map_err(Into::into)
    }

    /// Prompts unknown-apps permission if needed or launches Android's APK installer for `apk_path`.
    pub fn install_apk(&self, apk_path: String) -> Result<InstallApkResponse> {
        self.0
            .run_mobile_plugin("installApk", InstallApkRequest { apk_path })
            .map_err(Into::into)
    }
}
