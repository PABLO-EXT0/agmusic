pub mod cache;
pub mod db;
pub mod discord;
pub mod downloads;
pub mod secrets;
pub mod sync;

pub use cache::{CacheManager, CacheStats};
pub use db::{
    CachedStreamMatch, Database, DeletedDownloadEntry, DeletedEntry, DeletedLikeEntry,
    DownloadItem, ExportedUserPlaylist, ImportBackupResult, LibraryBackup, ListeningStats,
    LocalAudioImportEntry, OfflinePlaylist, PlaybackSession, RemoteDevice, StorageStats, SyncedDownload,
    SyncedLikedTrack, SyncedPlaylist, TopAlbumStat, TopArtistStat, TopTrackStat, UserPlaylist,
};
pub use discord::DiscordRpcService;
pub use downloads::DownloadManager;
pub use secrets::{FileSecretStore, HybridSecretStore, MemorySecretStore, SecretStore};
pub use sync::{CloudSyncManager, CloudSyncPayload, CloudSyncResult, CloudSyncStatus};

#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub use secrets::OsKeyringSecretStore;
