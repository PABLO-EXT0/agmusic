#[cfg(target_os = "android")]
pub mod android;
pub mod controller;
#[cfg(not(target_os = "android"))]
pub mod desktop;
#[cfg(not(target_os = "android"))]
mod opus_codec;

#[cfg(target_os = "android")]
pub use android::AndroidAudioBackend;
pub use controller::{
    start_background_monitor, AudioBackend, BackendPlaybackSnapshot, PlaybackController,
    SimulatedAudioBackend, SleepTimerMode, SleepTimerState,
};
#[cfg(not(target_os = "android"))]
pub use desktop::DesktopAudioBackend;
