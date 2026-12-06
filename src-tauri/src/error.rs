use agmusic_plugin_api::PluginError;
use serde::Serialize;

/// Unified error type returned by core services and Tauri IPC commands.
#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error(transparent)]
    Plugin(#[from] PluginError),

    #[error("database error: {0}")]
    Database(String),

    #[error("secret store error: {0}")]
    SecretStore(String),

    #[error("audio playback error: {0}")]
    Audio(String),

    #[error("download error: {0}")]
    Download(String),

    #[error("invalid input: {0}")]
    InvalidInput(String),
}

pub type AppResult<T> = Result<T, AppError>;

impl From<rusqlite::Error> for AppError {
    fn from(err: rusqlite::Error) -> Self {
        Self::Database(err.to_string())
    }
}

#[derive(Serialize)]
struct SerializedAppError<'a> {
    kind: &'a str,
    message: String,
}

impl Serialize for AppError {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        let kind = match self {
            Self::Plugin(_) => "plugin",
            Self::Database(_) => "database",
            Self::SecretStore(_) => "secret_store",
            Self::Audio(_) => "audio",
            Self::Download(_) => "download",
            Self::InvalidInput(_) => "invalid_input",
        };
        SerializedAppError {
            kind,
            message: self.to_string(),
        }
        .serialize(serializer)
    }
}
