pub mod db;
pub mod downloads;
pub mod secrets;

pub use db::{
    CachedStreamMatch, Database, DownloadItem, ExportedUserPlaylist, ImportBackupResult,
    LibraryBackup, LocalAudioImportEntry, OfflinePlaylist, PlaybackSession, StorageStats,
    UserPlaylist,
};
pub use downloads::DownloadManager;
pub use secrets::{FileSecretStore, HybridSecretStore, MemorySecretStore, SecretStore};

#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub use secrets::OsKeyringSecretStore;
