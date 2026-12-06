use tauri::{
    plugin::{Builder, TauriPlugin},
    Manager, Runtime,
};

pub use models::*;

#[cfg(not(target_os = "android"))]
mod desktop;
#[cfg(target_os = "android")]
mod mobile;
mod models;

#[cfg(not(target_os = "android"))]
pub use desktop::AndroidAudio;
#[cfg(target_os = "android")]
pub use mobile::AndroidAudio;

/// Result alias for `tauri-plugin-android-audio` operations.
pub type Result<T> = std::result::Result<T, Error>;

/// Errors returned by the Android audio plugin bridge.
#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error(transparent)]
    Tauri(#[from] tauri::Error),
    #[cfg(mobile)]
    #[error(transparent)]
    PluginInvoke(#[from] tauri::plugin::mobile::PluginInvokeError),
    #[error(transparent)]
    Json(#[from] serde_json::Error),
    #[error("operation is only supported on Android")]
    Unsupported,
}

impl serde::Serialize for Error {
    fn serialize<S>(&self, serializer: S) -> std::result::Result<S::Ok, S::Error>
    where
        S: serde::ser::Serializer,
    {
        serializer.serialize_str(self.to_string().as_ref())
    }
}

/// Extension trait for accessing [`AndroidAudio`] from any Tauri [`Manager`].
pub trait AndroidAudioExt<R: Runtime> {
    fn android_audio(&self) -> &AndroidAudio<R>;
}

impl<R: Runtime, T: Manager<R>> AndroidAudioExt<R> for T {
    fn android_audio(&self) -> &AndroidAudio<R> {
        self.state::<AndroidAudio<R>>().inner()
    }
}

/// Builds and registers the `android-audio` Tauri plugin.
pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("android-audio")
        .setup(|app, api| {
            #[cfg(target_os = "android")]
            let android_audio = mobile::init(app, api)?;
            #[cfg(not(target_os = "android"))]
            let android_audio = desktop::init(app, api)?;
            app.manage(android_audio);
            Ok(())
        })
        .build()
}
