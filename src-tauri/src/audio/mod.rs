#[cfg(target_os = "android")]
pub mod android;
pub mod controller;
#[cfg(not(target_os = "android"))]
pub mod desktop;
pub mod logs;
pub mod sponsorblock;
pub mod video_proxy;

#[cfg(target_os = "android")]
pub use android::AndroidAudioBackend;
pub use controller::{
    start_background_monitor, AudioBackend, BackendPlaybackSnapshot, PlaybackController,
    SimulatedAudioBackend, SleepTimerMode, SleepTimerState,
};
#[cfg(not(target_os = "android"))]
pub use desktop::DesktopAudioBackend;
pub use logs::{AudioOutputDevice, PlaybackLogBuffer, PlaybackLogEntry};
pub use sponsorblock::{SkipSegment, SponsorBlockClient};
pub use video_proxy::{ResolvedVideo, VideoProxy};
