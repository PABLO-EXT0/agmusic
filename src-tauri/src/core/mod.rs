pub mod db;
pub mod downloads;
pub mod extension_source;
pub mod secrets;
pub mod sync;
pub mod video_proxy;

pub use db::{
    CachedStreamMatch, Database, DeletedDownloadEntry, DeletedEntry, DownloadItem,
    ExportedUserPlaylist, ImportBackupResult, LibraryBackup, LocalAudioImportEntry,
    OfflinePlaylist, PlaybackSession, StorageStats, SyncedDownload, SyncedPlaylist, UserPlaylist,
};
pub use downloads::DownloadManager;
pub use secrets::{FileSecretStore, HybridSecretStore, MemorySecretStore, SecretStore};
pub use video_proxy::VideoProxy;
pub use sync::{CloudSyncManager, CloudSyncPayload, CloudSyncResult, CloudSyncStatus};

#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub use secrets::OsKeyringSecretStore;
