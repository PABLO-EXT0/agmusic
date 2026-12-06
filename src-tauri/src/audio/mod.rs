#[cfg(target_os = "android")]
pub mod android;
pub mod controller;
#[cfg(not(target_os = "android"))]
pub mod desktop;
pub mod video_proxy;

#[cfg(target_os = "android")]
pub use android::AndroidAudioBackend;
pub use controller::{
    start_background_monitor, AudioBackend, BackendPlaybackSnapshot, PlaybackController,
    SimulatedAudioBackend, SleepTimerMode, SleepTimerState,
};
#[cfg(not(target_os = "android"))]
pub use desktop::DesktopAudioBackend;
pub use video_proxy::{ResolvedVideo, VideoProxy};
