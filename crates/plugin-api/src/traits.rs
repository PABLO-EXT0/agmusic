use async_trait::async_trait;

use crate::error::{PluginError, PluginResult};
use crate::manifest::PluginManifest;
use crate::models::{
    AlbumDetail, ArtistDetail, AudioStream, FeedSection, ImportPage, ImportSource, Lyrics, Playlist, SearchResult,
    SearchType, StreamQuality, Track,
};

/// Base trait implemented by every AGMusic plugin.
#[async_trait]
pub trait Plugin: Send + Sync {
    fn manifest(&self) -> &PluginManifest;

    fn as_catalog(&self) -> Option<&dyn CatalogPlugin> {
        None
    }

    fn as_stream_resolver(&self) -> Option<&dyn StreamResolverPlugin> {
        None
    }

    fn as_lyrics(&self) -> Option<&dyn LyricsPlugin> {
        None
    }

    fn as_scrobbler(&self) -> Option<&dyn ScrobblerPlugin> {
        None
    }

    fn as_playlist_import(&self) -> Option<&dyn PlaylistImportPlugin> {
        None
    }
}

/// Provides metadata search, home feeds, and user playlists.
#[async_trait]
pub trait CatalogPlugin: Send + Sync {
    async fn search(&self, query: &str, search_type: SearchType) -> PluginResult<SearchResult>;

    async fn get_home_feed(&self) -> PluginResult<Vec<FeedSection>> {
        Ok(Vec::new())
    }

    async fn get_user_playlists(&self) -> PluginResult<Vec<Playlist>> {
        Ok(Vec::new())
    }

    async fn get_playlist_tracks(&self, playlist_id: &str) -> PluginResult<Vec<Track>>;

    async fn get_album(&self, _album_id: &str) -> PluginResult<AlbumDetail> {
        Err(PluginError::Unsupported(
            "get_album not supported".to_string(),
        ))
    }

    async fn get_artist(&self, _artist_id: &str) -> PluginResult<ArtistDetail> {
        Err(PluginError::Unsupported(
            "get_artist not supported".to_string(),
        ))
    }

    async fn get_search_suggestions(&self, _query: &str) -> PluginResult<Vec<String>> {
        Ok(Vec::new())
    }

    async fn get_related_tracks(&self, _track_id: &str) -> PluginResult<Vec<Track>> {
        Ok(Vec::new())
    }
}

/// Resolves a track from any catalog plugin into a playable audio stream.
#[async_trait]
pub trait StreamResolverPlugin: Send + Sync {
    async fn resolve_stream(
        &self,
        track: &Track,
        quality: StreamQuality,
    ) -> PluginResult<AudioStream>;

    /// Notifies the resolver that a resolved stream was rejected by the upstream CDN (e.g., 403/410)
    /// so it can rotate cached session tokens or `visitorData` before the next resolution attempt.
    async fn on_stream_rejected(&self, _track_id: &str) {}
}

/// Provides time-synced or plain-text lyrics for a track.
#[async_trait]
pub trait LyricsPlugin: Send + Sync {
    async fn get_lyrics(&self, track: &Track) -> PluginResult<Option<Lyrics>>;
}

/// Reports playback events to external tracking services (e.g., Last.fm, ListenBrainz).
#[async_trait]
pub trait ScrobblerPlugin: Send + Sync {
    async fn now_playing(&self, track: &Track) -> PluginResult<()>;
    async fn scrobble(&self, track: &Track, played_at_unix: i64) -> PluginResult<()>;
}

/// Reads playlists from an external service. Metadata only: the host matches the returned tracks
/// against its catalog and creates the local playlists; the plugin never writes to the library.
#[async_trait]
pub trait PlaylistImportPlugin: Send + Sync {
    async fn list_sources(&self) -> PluginResult<Vec<ImportSource>>;
    /// Returns one page of tracks; pass the previous page's `next` cursor to continue.
    async fn fetch_playlist(&self, source_id: &str, cursor: Option<&str>) -> PluginResult<ImportPage>;
}
