use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, RwLock};

use agmusic_plugin_api::{
    AlbumDetail, ArtistDetail, AudioStream, FeedSection, Lyrics, Playlist, Plugin,
    PluginCapability, PluginError, PluginInfo, SearchResult, SearchType, StreamQuality, Track,
};
use chrono::Utc;
use tokio::sync::watch;
use tracing::warn;

use crate::core::Database;
use crate::error::{AppError, AppResult};
use crate::plugins::extension320;
use crate::plugins::matcher::TrackMatcher;

const SETTING_DEFAULT_RESOLVER: &str = "default_resolver_id";
const SCROBBLER_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(25);
const CROSS_PLUGIN_MIN_SCORE: f32 = 0.65;
const STREAM_CACHE_MARGIN_SECS: i64 = 120;
const STREAM_CACHE_MAX_TTL_SECS: i64 = 1_800;

type StreamCacheKey = (String, String, StreamQuality);
type InFlightStreamResult = Result<AudioStream, String>;
type InFlightStreamReceiver = watch::Receiver<Option<InFlightStreamResult>>;

static NEXT_IN_FLIGHT_ID: AtomicU64 = AtomicU64::new(1);

/// Execution priority for [`PluginHost::resolve_stream_with_priority`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StreamResolvePriority {
    Playback,
    Background,
}

tokio::task_local! {
    /// Task-local stream resolution priority read by platform fallback hooks.
    pub static CURRENT_STREAM_PRIORITY: StreamResolvePriority;
}

/// Returns the active task-local stream resolution priority, defaulting to [`StreamResolvePriority::Playback`].
pub fn current_stream_priority() -> StreamResolvePriority {
    CURRENT_STREAM_PRIORITY
        .try_with(|p| *p)
        .unwrap_or(StreamResolvePriority::Playback)
}

#[derive(Clone)]
struct InFlightEntry {
    id: u64,
    rx: InFlightStreamReceiver,
    priority: StreamResolvePriority,
}

struct RegisteredPlugin {
    plugin: Arc<dyn Plugin>,
    enabled: bool,
}

/// Central registry and async coordinator for all AGMusic plugins.
pub struct PluginHost {
    db: Arc<Database>,
    plugins: RwLock<HashMap<String, RegisteredPlugin>>,
    default_resolver_id: RwLock<Option<String>>,
    stream_cache: Arc<RwLock<HashMap<StreamCacheKey, (AudioStream, i64)>>>,
    in_flight_streams: Arc<RwLock<HashMap<StreamCacheKey, InFlightEntry>>>,
    extension_http: reqwest::Client,
}

impl PluginHost {
    /// Creates an empty [`PluginHost`] backed by `db` for persisted state and match caching.
    pub fn new(db: Arc<Database>) -> Self {
        let saved_default = db.get_setting(SETTING_DEFAULT_RESOLVER).ok().flatten();
        Self {
            db,
            plugins: RwLock::new(HashMap::new()),
            default_resolver_id: RwLock::new(saved_default),
            stream_cache: Arc::new(RwLock::new(HashMap::new())),
            in_flight_streams: Arc::new(RwLock::new(HashMap::new())),
            extension_http: extension320::build_extension_http_client(),
        }
    }

    /// Registers a plugin, restoring its persisted enabled state from SQLite (defaulting to `true`).
    pub fn register(&self, plugin: Arc<dyn Plugin>) -> AppResult<()> {
        let manifest = plugin.manifest().clone();
        manifest.validate()?;

        let enabled = match self.db.get_plugin_enabled(&manifest.id)? {
            Some(saved) => saved,
            None => {
                self.db.set_plugin_enabled(&manifest.id, true)?;
                true
            }
        };

        let is_resolver = manifest.has_capability(PluginCapability::StreamResolver);
        let id = manifest.id.clone();

        {
            let mut guard = self
                .plugins
                .write()
                .map_err(|_| AppError::Plugin(PluginError::Internal("plugin map poisoned".into())))?;
            guard.insert(id.clone(), RegisteredPlugin { plugin, enabled });
        }

        if is_resolver && enabled {
            let mut default_guard = self.default_resolver_id.write().map_err(|_| {
                AppError::Plugin(PluginError::Internal("resolver lock poisoned".into()))
            })?;
            if default_guard.is_none() {
                *default_guard = Some(id.clone());
                drop(default_guard);
                let _ = self.db.set_setting(SETTING_DEFAULT_RESOLVER, &id);
            }
        }

        Ok(())
    }

    pub fn has_plugin(&self, plugin_id: &str) -> bool {
        self.plugins.read().map(|g| g.contains_key(plugin_id)).unwrap_or(false)
    }

    #[cfg(test)]
    pub(crate) fn enabled_scrobblers_for_test(&self) -> Vec<Arc<dyn Plugin>> {
        self.enabled_scrobblers()
    }

    #[cfg(test)]
    pub(crate) fn enabled_lyrics_for_test(&self) -> Vec<Arc<dyn Plugin>> {
        self.collect_enabled_plugins(None, PluginCapability::Lyrics).unwrap()
    }

    fn enabled_scrobblers(&self) -> Vec<Arc<dyn Plugin>> {
        let Ok(guard) = self.plugins.read() else {
            return Vec::new();
        };
        let mut list: Vec<_> = guard
            .values()
            .filter(|e| {
                e.enabled
                    && e.plugin.manifest().has_capability(PluginCapability::Scrobbler)
                    && e.plugin.as_scrobbler().is_some()
            })
            .map(|e| Arc::clone(&e.plugin))
            .collect();
        list.sort_by(|a, b| a.manifest().id.cmp(&b.manifest().id));
        list
    }

    /// Notifies every enabled scrobbler plugin that `track` started. Failures and timeouts are
    /// logged per plugin and never propagate; returns the number of plugins that succeeded.
    pub async fn dispatch_now_playing(&self, track: &Track) -> usize {
        let mut ok = 0;
        for plugin in self.enabled_scrobblers() {
            let id = plugin.manifest().id.clone();
            let Some(s) = plugin.as_scrobbler() else { continue };
            match tokio::time::timeout(SCROBBLER_TIMEOUT, s.now_playing(track)).await {
                Ok(Ok(())) => ok += 1,
                Ok(Err(err)) => warn!(plugin = %id, %err, "now_playing failed"),
                Err(_) => warn!(plugin = %id, "now_playing timed out"),
            }
        }
        ok
    }

    /// Reports a finished play to every enabled scrobbler plugin (see
    /// [`crate::plugins::scrobble::should_scrobble`] for the caller-side threshold).
    pub async fn dispatch_scrobble(&self, track: &Track, played_at_unix: i64) -> usize {
        let mut ok = 0;
        for plugin in self.enabled_scrobblers() {
            let id = plugin.manifest().id.clone();
            let Some(s) = plugin.as_scrobbler() else { continue };
            match tokio::time::timeout(SCROBBLER_TIMEOUT, s.scrobble(track, played_at_unix)).await {
                Ok(Ok(())) => ok += 1,
                Ok(Err(err)) => warn!(plugin = %id, %err, "scrobble failed"),
                Err(_) => warn!(plugin = %id, "scrobble timed out"),
            }
        }
        ok
    }

    /// Returns runtime metadata for all registered plugins sorted by plugin ID.
    pub fn list_plugins(&self) -> AppResult<Vec<PluginInfo>> {
        let default_id = self
            .default_resolver_id
            .read()
            .map_err(|_| AppError::Plugin(PluginError::Internal("resolver lock poisoned".into())))?
            .clone();

        let guard = self
            .plugins
            .read()
            .map_err(|_| AppError::Plugin(PluginError::Internal("plugin map poisoned".into())))?;

        let mut list: Vec<PluginInfo> = guard
            .values()
            .map(|entry| {
                let manifest = entry.plugin.manifest().clone();
                let is_default = default_id.as_deref() == Some(manifest.id.as_str());
                PluginInfo {
                    manifest,
                    enabled: entry.enabled,
                    is_default_resolver: is_default,
                }
            })
            .collect();

        list.sort_by(|a, b| a.manifest.id.cmp(&b.manifest.id));
        Ok(list)
    }

    /// Enables or disables a registered plugin and persists the state in SQLite.
    pub fn set_plugin_enabled(&self, plugin_id: &str, enabled: bool) -> AppResult<PluginInfo> {
        let manifest = {
            let mut guard = self.plugins.write().map_err(|_| {
                AppError::Plugin(PluginError::Internal("plugin map poisoned".into()))
            })?;
            let entry = guard
                .get_mut(plugin_id)
                .ok_or_else(|| PluginError::NotFound(plugin_id.to_string()))?;
            entry.enabled = enabled;
            entry.plugin.manifest().clone()
        };

        self.db.set_plugin_enabled(plugin_id, enabled)?;

        let default_id = self
            .default_resolver_id
            .read()
            .map_err(|_| AppError::Plugin(PluginError::Internal("resolver lock poisoned".into())))?
            .clone();

        Ok(PluginInfo {
            is_default_resolver: default_id.as_deref() == Some(manifest.id.as_str()),
            manifest,
            enabled,
        })
    }

    /// Sets the preferred default stream resolver plugin and persists it in SQLite.
    pub fn set_default_resolver(&self, plugin_id: &str) -> AppResult<()> {
        {
            let guard = self.plugins.read().map_err(|_| {
                AppError::Plugin(PluginError::Internal("plugin map poisoned".into()))
            })?;
            let entry = guard
                .get(plugin_id)
                .ok_or_else(|| PluginError::NotFound(plugin_id.to_string()))?;
            if !entry.enabled {
                return Err(PluginError::Disabled(plugin_id.to_string()).into());
            }
            if !entry
                .plugin
                .manifest()
                .has_capability(PluginCapability::StreamResolver)
                || entry.plugin.as_stream_resolver().is_none()
            {
                return Err(PluginError::UnsupportedCapability(format!(
                    "{plugin_id}: stream_resolver"
                ))
                .into());
            }
        }

        {
            let mut default_guard = self.default_resolver_id.write().map_err(|_| {
                AppError::Plugin(PluginError::Internal("resolver lock poisoned".into()))
            })?;
            *default_guard = Some(plugin_id.to_string());
        }

        self.db.set_setting(SETTING_DEFAULT_RESOLVER, plugin_id)?;
        Ok(())
    }

    /// Searches either a single catalog plugin or all enabled catalog plugins.
    pub async fn search(
        &self,
        query: &str,
        search_type: SearchType,
        plugin_id: Option<&str>,
    ) -> AppResult<SearchResult> {
        if query.trim().is_empty() {
            return Err(AppError::InvalidInput(
                "search query cannot be empty".to_string(),
            ));
        }

        let targets = self.collect_enabled_plugins(plugin_id, PluginCapability::Catalog)?;
        if targets.is_empty() {
            return Ok(SearchResult::default());
        }

        let mut merged = SearchResult::default();
        let mut last_err: Option<PluginError> = None;
        let mut succeeded = 0usize;

        for plugin in targets {
            let Some(catalog) = plugin.as_catalog() else {
                continue;
            };
            match catalog.search(query, search_type).await {
                Ok(result) => {
                    succeeded += 1;
                    self.cache_tracks(&result.tracks);
                    merged.tracks.extend(result.tracks);
                    merged.albums.extend(result.albums);
                    merged.artists.extend(result.artists);
                    merged.playlists.extend(result.playlists);
                }
                Err(err) => {
                    warn!(plugin = %plugin.manifest().id, error = %err, "catalog search failed");
                    last_err = Some(err);
                }
            }
        }

        if succeeded == 0 {
            if let Some(err) = last_err {
                return Err(err.into());
            }
        }

        Ok(merged)
    }

    /// Fetches home feed sections from a specific catalog plugin or all enabled catalog plugins.
    pub async fn get_home_feed(&self, plugin_id: Option<&str>) -> AppResult<Vec<FeedSection>> {
        let targets = self.collect_enabled_plugins(plugin_id, PluginCapability::Catalog)?;
        if targets.is_empty() {
            return Ok(Vec::new());
        }

        let mut sections = Vec::new();
        let mut last_err: Option<PluginError> = None;
        let mut succeeded = 0usize;

        for plugin in targets {
            let Some(catalog) = plugin.as_catalog() else {
                continue;
            };
            match catalog.get_home_feed().await {
                Ok(feed) => {
                    succeeded += 1;
                    for section in &feed {
                        self.cache_tracks(&section.tracks);
                    }
                    sections.extend(feed);
                }
                Err(err) => {
                    warn!(plugin = %plugin.manifest().id, error = %err, "home feed failed");
                    last_err = Some(err);
                }
            }
        }

        if succeeded == 0 {
            if let Some(err) = last_err {
                return Err(err.into());
            }
        }

        Ok(sections)
    }

    /// Fetches user playlists from a specific catalog plugin or all enabled catalog plugins.
    pub async fn get_user_playlists(&self, plugin_id: Option<&str>) -> AppResult<Vec<Playlist>> {
        let targets = self.collect_enabled_plugins(plugin_id, PluginCapability::Catalog)?;
        if targets.is_empty() {
            return Ok(Vec::new());
        }

        let mut playlists = Vec::new();
        let mut last_err: Option<PluginError> = None;
        let mut succeeded = 0usize;

        for plugin in targets {
            let Some(catalog) = plugin.as_catalog() else {
                continue;
            };
            match catalog.get_user_playlists().await {
                Ok(items) => {
                    succeeded += 1;
                    playlists.extend(items);
                }
                Err(err) => {
                    warn!(plugin = %plugin.manifest().id, error = %err, "get_user_playlists failed");
                    last_err = Some(err);
                }
            }
        }

        if succeeded == 0 {
            if let Some(err) = last_err {
                return Err(err.into());
            }
        }

        Ok(playlists)
    }

    /// Fetches all tracks belonging to `playlist_id` on `plugin_id`.
    pub async fn get_playlist_tracks(
        &self,
        plugin_id: &str,
        playlist_id: &str,
    ) -> AppResult<Vec<Track>> {
        let plugin = self.get_enabled_plugin(plugin_id, PluginCapability::Catalog)?;
        let catalog = plugin.as_catalog().ok_or_else(|| {
            PluginError::UnsupportedCapability(format!("{plugin_id}: catalog"))
        })?;
        let tracks = catalog.get_playlist_tracks(playlist_id).await?;
        self.cache_tracks(&tracks);
        Ok(tracks)
    }

    /// Fetches album metadata and tracklist for `album_id` on `plugin_id`.
    pub async fn get_album(&self, plugin_id: &str, album_id: &str) -> AppResult<AlbumDetail> {
        let plugin = self.get_enabled_plugin(plugin_id, PluginCapability::Catalog)?;
        let catalog = plugin.as_catalog().ok_or_else(|| {
            PluginError::UnsupportedCapability(format!("{plugin_id}: catalog"))
        })?;
        let detail = catalog.get_album(album_id).await?;
        self.cache_tracks(&detail.tracks);
        Ok(detail)
    }

    /// Fetches artist metadata, top tracks, albums, and singles for `artist_id` on `plugin_id`.
    pub async fn get_artist(&self, plugin_id: &str, artist_id: &str) -> AppResult<ArtistDetail> {
        let plugin = self.get_enabled_plugin(plugin_id, PluginCapability::Catalog)?;
        let catalog = plugin.as_catalog().ok_or_else(|| {
            PluginError::UnsupportedCapability(format!("{plugin_id}: catalog"))
        })?;
        let detail = catalog.get_artist(artist_id).await?;
        self.cache_tracks(&detail.top_tracks);
        Ok(detail)
    }

    /// Fetches autocomplete search suggestions from `plugin_id` or all enabled catalog plugins.
    pub async fn get_search_suggestions(
        &self,
        plugin_id: Option<&str>,
        query: &str,
    ) -> AppResult<Vec<String>> {
        let trimmed = query.trim();
        if trimmed.is_empty() {
            return Ok(Vec::new());
        }

        let targets = self.collect_enabled_plugins(plugin_id, PluginCapability::Catalog)?;
        if targets.is_empty() {
            return Ok(Vec::new());
        }

        let mut suggestions = Vec::new();
        let mut seen = std::collections::HashSet::new();
        let mut last_err: Option<PluginError> = None;
        let mut succeeded = 0usize;

        for plugin in targets {
            let Some(catalog) = plugin.as_catalog() else {
                continue;
            };
            match catalog.get_search_suggestions(trimmed).await {
                Ok(items) => {
                    succeeded += 1;
                    for item in items {
                        let key = item.to_lowercase();
                        if seen.insert(key) {
                            suggestions.push(item);
                        }
                    }
                }
                Err(err) => {
                    warn!(plugin = %plugin.manifest().id, error = %err, "search suggestions failed");
                    last_err = Some(err);
                }
            }
        }

        if succeeded == 0 {
            if let Some(err) = last_err {
                return Err(err.into());
            }
        }

        Ok(suggestions)
    }

    /// Fetches related/up-next tracks for `track_id` on `plugin_id`.
    pub async fn get_related_tracks(
        &self,
        plugin_id: &str,
        track_id: &str,
    ) -> AppResult<Vec<Track>> {
        let plugin = self.get_enabled_plugin(plugin_id, PluginCapability::Catalog)?;
        let catalog = plugin.as_catalog().ok_or_else(|| {
            PluginError::UnsupportedCapability(format!("{plugin_id}: catalog"))
        })?;
        let tracks = catalog.get_related_tracks(track_id).await?;
        self.cache_tracks(&tracks);
        Ok(tracks)
    }

    /// Evicts any cached stream URLs for `(plugin_id, track_id)` across all quality tiers.
    pub fn invalidate_stream(&self, plugin_id: &str, track_id: &str) {
        if let Ok(mut guard) = self.stream_cache.write() {
            guard.retain(|(p, t, _), _| !(p == plugin_id && t == track_id));
        }
    }

    /// Clears the entire in-memory resolved stream cache (e.g., when extension priority changes).
    pub fn clear_stream_cache(&self) {
        if let Ok(mut guard) = self.stream_cache.write() {
            guard.clear();
        }
    }

    /// Evicts cached stream URLs for `(plugin_id, track_id)` and notifies enabled stream
    /// resolvers so they can refresh session tokens / `visitorData` before the next attempt.
    pub async fn notify_stream_rejected(&self, plugin_id: &str, track_id: &str) {
        self.invalidate_stream(plugin_id, track_id);

        let default_id = self
            .default_resolver_id
            .read()
            .ok()
            .and_then(|g| g.clone());

        let resolvers: Vec<Arc<dyn Plugin>> = {
            let Ok(guard) = self.plugins.read() else {
                return;
            };
            let mut list = Vec::new();
            if let Some(entry) = guard.get(plugin_id).filter(|e| e.enabled) {
                if entry.plugin.as_stream_resolver().is_some() {
                    list.push(Arc::clone(&entry.plugin));
                }
            }
            if let Some(def_id) = default_id.as_deref().filter(|id| *id != plugin_id) {
                if let Some(entry) = guard.get(def_id).filter(|e| e.enabled) {
                    if entry.plugin.as_stream_resolver().is_some() {
                        list.push(Arc::clone(&entry.plugin));
                    }
                }
            }
            list
        };

        for plugin in resolvers {
            if let Some(resolver) = plugin.as_stream_resolver() {
                resolver.on_stream_rejected(track_id).await;
            }
        }
    }

    /// Returns `true` if a non-expired cached stream URL exists for `(plugin_id, track_id, quality)`.
    pub fn has_cached_stream(&self, plugin_id: &str, track_id: &str, quality: StreamQuality) -> bool {
        let now = Utc::now().timestamp();
        let cache_key = (plugin_id.to_string(), track_id.to_string(), quality);
        self.stream_cache.read().ok().is_some_and(|guard| {
            guard
                .get(&cache_key)
                .is_some_and(|(_, expires_at)| *expires_at > now + STREAM_CACHE_MARGIN_SECS)
        })
    }

    /// Resolves a playable [`AudioStream`] for `track` with [`StreamResolvePriority::Playback`] priority.
    pub async fn resolve_stream(
        &self,
        track: &Track,
        quality: StreamQuality,
    ) -> AppResult<AudioStream> {
        self.resolve_stream_with_priority(track, quality, StreamResolvePriority::Playback)
            .await
    }

    /// Resolves a playable [`AudioStream`] for `track` using its in-memory cache first,
    /// coalescing concurrent in-flight lookups when compatible with `priority`, then invoking
    /// its native resolver or the configured default stream resolver.
    pub async fn resolve_stream_with_priority(
        &self,
        track: &Track,
        quality: StreamQuality,
        priority: StreamResolvePriority,
    ) -> AppResult<AudioStream> {
        let now = Utc::now().timestamp();
        let cache_key = (track.plugin_id.clone(), track.id.clone(), quality);
        if let Ok(guard) = self.stream_cache.read() {
            if let Some((cached_stream, expires_at)) = guard.get(&cache_key) {
                if *expires_at > now + STREAM_CACHE_MARGIN_SECS {
                    return Ok(cached_stream.clone());
                }
            }
        }

        let join_existing = self
            .in_flight_streams
            .read()
            .ok()
            .and_then(|guard| {
                guard.get(&cache_key).and_then(|entry| {
                    if entry.priority == StreamResolvePriority::Playback
                        || priority == StreamResolvePriority::Background
                    {
                        Some(entry.rx.clone())
                    } else {
                        None
                    }
                })
            });

        if let Some(rx) = join_existing {
            return await_in_flight(rx).await;
        }

        let resolver_plugin = self.pick_stream_resolver(&track.plugin_id)?;
        let resolver_id = resolver_plugin.manifest().id.clone();
        if resolver_plugin.as_stream_resolver().is_none() {
            return Err(PluginError::UnsupportedCapability(format!(
                "{resolver_id}: stream_resolver"
            ))
            .into());
        }

        let my_id = NEXT_IN_FLIGHT_ID.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = watch::channel::<Option<InFlightStreamResult>>(None);
        let race_winner_rx: Option<InFlightStreamReceiver> = {
            let mut guard = self.in_flight_streams.write().map_err(|_| {
                AppError::Plugin(PluginError::Internal("in-flight stream map poisoned".into()))
            })?;
            if let Some(entry) = guard.get(&cache_key).filter(|entry| {
                entry.priority == StreamResolvePriority::Playback
                    || priority == StreamResolvePriority::Background
            }) {
                Some(entry.rx.clone())
            } else {
                guard.insert(
                    cache_key.clone(),
                    InFlightEntry {
                        id: my_id,
                        rx: rx.clone(),
                        priority,
                    },
                );
                None
            }
        };
        if let Some(existing_rx) = race_winner_rx {
            return await_in_flight(existing_rx).await;
        }

        let db = Arc::clone(&self.db);
        let stream_cache = Arc::clone(&self.stream_cache);
        let in_flight_streams = Arc::clone(&self.in_flight_streams);
        let extension_http = self.extension_http.clone();
        let track_owned = track.clone();
        let key_for_task = cache_key.clone();

        tokio::spawn(CURRENT_STREAM_PRIORITY.scope(priority, async move {
            struct CleanupGuard {
                in_flight_streams: Arc<RwLock<HashMap<StreamCacheKey, InFlightEntry>>>,
                key: StreamCacheKey,
                id: u64,
                tx: watch::Sender<Option<InFlightStreamResult>>,
            }
            impl Drop for CleanupGuard {
                fn drop(&mut self) {
                    if self.tx.borrow().is_none() {
                        let _ = self.tx.send(Some(Err("stream resolution aborted".to_string())));
                    }
                    if let Ok(mut guard) = self.in_flight_streams.write() {
                        if guard.get(&self.key).is_some_and(|e| e.id == self.id) {
                            guard.remove(&self.key);
                        }
                    }
                }
            }

            let guard = CleanupGuard {
                in_flight_streams,
                key: key_for_task.clone(),
                id: my_id,
                tx,
            };

            let outcome: Result<AudioStream, String> = async {
                if track_owned.plugin_id != "local" && extension320::is_prefer_first(&db) {
                    if let Some(ext_stream) = extension320::resolve_from_enabled_servers(
                        &extension_http,
                        &db,
                        &track_owned,
                    )
                    .await
                    {
                        cache_stream_entry(&stream_cache, &key_for_task, &ext_stream);
                        return Ok(ext_stream);
                    }
                }

                let Some(resolver) = resolver_plugin.as_stream_resolver() else {
                    return Err(PluginError::UnsupportedCapability(format!(
                        "{resolver_id}: stream_resolver"
                    ))
                    .to_string());
                };

                let lookup_track = if resolver_id == track_owned.plugin_id {
                    track_owned.clone()
                } else {
                    match_cross_plugin_track_with_db(
                        &db,
                        &track_owned,
                        &resolver_plugin,
                        &resolver_id,
                    )
                    .await
                    .map_err(|e| e.to_string())?
                };

                let stream = resolver
                    .resolve_stream(&lookup_track, quality)
                    .await
                    .map_err(|e| e.to_string())?;

                if resolver_id != track_owned.plugin_id {
                    if let Some(resolved_id) = stream.resolved_track_id.as_deref() {
                        let confidence = if lookup_track.id == resolved_id {
                            TrackMatcher::score_candidate(&track_owned, &lookup_track).max(0.8)
                        } else {
                            0.8
                        };
                        if let Err(err) = TrackMatcher::cache_match(
                            &db,
                            &track_owned,
                            &resolver_id,
                            resolved_id,
                            confidence,
                        ) {
                            warn!(error = %err, "failed to cache resolved stream match");
                        }
                    }
                }

                cache_stream_entry(&stream_cache, &key_for_task, &stream);

                Ok(stream)
            }
            .await;

            let _ = guard.tx.send(Some(outcome));
        }));

        await_in_flight(rx).await
    }

    /// Fetches lyrics for `track` from `plugin_id` (if specified) or the first enabled lyrics plugin.
    pub async fn get_lyrics(
        &self,
        track: &Track,
        plugin_id: Option<&str>,
    ) -> AppResult<Option<Lyrics>> {
        let targets = self.collect_enabled_plugins(plugin_id, PluginCapability::Lyrics)?;
        if targets.is_empty() {
            return Ok(None);
        }

        let mut last_err: Option<PluginError> = None;
        for plugin in targets {
            let Some(lyrics_provider) = plugin.as_lyrics() else {
                continue;
            };
            match lyrics_provider.get_lyrics(track).await {
                Ok(Some(lyrics)) => return Ok(Some(lyrics)),
                Ok(None) => continue,
                Err(err) => {
                    warn!(plugin = %plugin.manifest().id, error = %err, "get_lyrics failed");
                    last_err = Some(err);
                }
            }
        }

        if let Some(err) = last_err {
            if plugin_id.is_some() {
                return Err(err.into());
            }
        }

        Ok(None)
    }

    /// Returns an enabled `playlist_import` plugin that holds the `playlistWrite` permission.
    pub fn get_import_plugin(&self, plugin_id: &str) -> AppResult<Arc<dyn Plugin>> {
        let plugin = self.get_enabled_plugin(plugin_id, PluginCapability::PlaylistImport)?;
        if !plugin.manifest().permissions.playlist_write || plugin.as_playlist_import().is_none() {
            return Err(PluginError::PermissionDenied(format!(
                "{plugin_id} has not declared playlistWrite"
            ))
            .into());
        }
        Ok(plugin)
    }

    fn cache_tracks(&self, tracks: &[Track]) {
        cache_tracks_with_db(&self.db, tracks);
    }

    fn get_enabled_plugin(
        &self,
        plugin_id: &str,
        capability: PluginCapability,
    ) -> AppResult<Arc<dyn Plugin>> {
        let guard = self
            .plugins
            .read()
            .map_err(|_| AppError::Plugin(PluginError::Internal("plugin map poisoned".into())))?;
        let entry = guard
            .get(plugin_id)
            .ok_or_else(|| PluginError::NotFound(plugin_id.to_string()))?;
        if !entry.enabled {
            return Err(PluginError::Disabled(plugin_id.to_string()).into());
        }
        if !entry.plugin.manifest().has_capability(capability) {
            return Err(PluginError::UnsupportedCapability(format!(
                "{plugin_id}: {capability:?}"
            ))
            .into());
        }
        Ok(Arc::clone(&entry.plugin))
    }

    fn collect_enabled_plugins(
        &self,
        plugin_id: Option<&str>,
        capability: PluginCapability,
    ) -> AppResult<Vec<Arc<dyn Plugin>>> {
        if let Some(id) = plugin_id {
            return Ok(vec![self.get_enabled_plugin(id, capability)?]);
        }

        let guard = self
            .plugins
            .read()
            .map_err(|_| AppError::Plugin(PluginError::Internal("plugin map poisoned".into())))?;

        let mut matching: Vec<(&str, Arc<dyn Plugin>)> = guard
            .iter()
            .filter(|(_, entry)| entry.enabled && entry.plugin.manifest().has_capability(capability))
            .map(|(id, entry)| (id.as_str(), Arc::clone(&entry.plugin)))
            .collect();
        // Installed (JS) plugins take precedence over compiled built-ins, which act as fallback.
        matching.sort_by(|(a_id, a), (b_id, b)| {
            let (a_js, b_js) = (a.manifest().entry.is_some(), b.manifest().entry.is_some());
            b_js.cmp(&a_js).then_with(|| a_id.cmp(b_id))
        });

        Ok(matching.into_iter().map(|(_, p)| p).collect())
    }

    fn pick_stream_resolver(&self, preferred_plugin_id: &str) -> AppResult<Arc<dyn Plugin>> {
        let default_id = self
            .default_resolver_id
            .read()
            .map_err(|_| AppError::Plugin(PluginError::Internal("resolver lock poisoned".into())))?
            .clone();

        let guard = self
            .plugins
            .read()
            .map_err(|_| AppError::Plugin(PluginError::Internal("plugin map poisoned".into())))?;

        let is_usable = |entry: &RegisteredPlugin| -> bool {
            entry.enabled
                && entry
                    .plugin
                    .manifest()
                    .has_capability(PluginCapability::StreamResolver)
                && entry.plugin.as_stream_resolver().is_some()
        };

        if let Some(entry) = guard.get(preferred_plugin_id).filter(|e| is_usable(e)) {
            return Ok(Arc::clone(&entry.plugin));
        }

        if let Some(ref def_id) = default_id {
            if let Some(entry) = guard.get(def_id).filter(|e| is_usable(e)) {
                return Ok(Arc::clone(&entry.plugin));
            }
        }

        let mut candidates: Vec<(&str, Arc<dyn Plugin>)> = guard
            .iter()
            .filter(|(_, entry)| is_usable(entry))
            .map(|(id, entry)| (id.as_str(), Arc::clone(&entry.plugin)))
            .collect();
        candidates.sort_by(|(a, _), (b, _)| a.cmp(b));

        candidates
            .into_iter()
            .next()
            .map(|(_, plugin)| plugin)
            .ok_or_else(|| {
                PluginError::UnsupportedCapability("no enabled stream_resolver plugin".to_string())
                    .into()
            })
    }
}

#[cfg(test)]
mod tests {
    use agmusic_plugin_api::{
        CatalogPlugin, PluginManifest, PluginResult, StreamResolverPlugin,
    };
    use async_trait::async_trait;

    use super::*;

    struct FakeCatalogPlugin {
        manifest: PluginManifest,
        tracks: Vec<Track>,
    }

    #[async_trait]
    impl Plugin for FakeCatalogPlugin {
        fn manifest(&self) -> &PluginManifest {
            &self.manifest
        }

        fn as_catalog(&self) -> Option<&dyn CatalogPlugin> {
            Some(self)
        }
    }

    #[async_trait]
    impl CatalogPlugin for FakeCatalogPlugin {
        async fn search(&self, query: &str, _search_type: SearchType) -> PluginResult<SearchResult> {
            let q = query.to_lowercase();
            let tracks = self
                .tracks
                .iter()
                .filter(|t| t.title.to_lowercase().contains(&q))
                .cloned()
                .collect();
            Ok(SearchResult {
                tracks,
                ..Default::default()
            })
        }

        async fn get_playlist_tracks(&self, _playlist_id: &str) -> PluginResult<Vec<Track>> {
            Ok(self.tracks.clone())
        }
    }

    struct FakeResolverPlugin {
        manifest: PluginManifest,
        tracks: Vec<Track>,
    }

    #[async_trait]
    impl Plugin for FakeResolverPlugin {
        fn manifest(&self) -> &PluginManifest {
            &self.manifest
        }

        fn as_catalog(&self) -> Option<&dyn CatalogPlugin> {
            Some(self)
        }

        fn as_stream_resolver(&self) -> Option<&dyn StreamResolverPlugin> {
            Some(self)
        }
    }

    #[async_trait]
    impl CatalogPlugin for FakeResolverPlugin {
        async fn search(&self, _query: &str, _search_type: SearchType) -> PluginResult<SearchResult> {
            Ok(SearchResult {
                tracks: self.tracks.clone(),
                ..Default::default()
            })
        }

        async fn get_playlist_tracks(&self, _playlist_id: &str) -> PluginResult<Vec<Track>> {
            Ok(self.tracks.clone())
        }
    }

    #[async_trait]
    impl StreamResolverPlugin for FakeResolverPlugin {
        async fn resolve_stream(
            &self,
            track: &Track,
            _quality: StreamQuality,
        ) -> PluginResult<AudioStream> {
            Ok(AudioStream {
                url: format!("https://resolver.invalid/{}.opus", track.id),
                mime_type: "audio/webm; codecs=opus".into(),
                bitrate: 256,
                expires_at: None,
                headers: None,
                resolver_plugin_id: self.manifest.id.clone(),
                resolved_track_id: Some(track.id.clone()),
            })
        }
    }

    fn make_manifest(id: &str, caps: Vec<PluginCapability>) -> PluginManifest {
        PluginManifest {
            id: id.into(),
            name: id.to_uppercase(),
            version: "1.0.0".into(),
            description: "Test".into(),
            author: "AGMusic".into(),
            capabilities: caps,
            icon: None,
            homepage: None,
            ..Default::default()
        }
    }

    #[tokio::test]
    async fn register_enable_disable_and_default_resolver() {
        let db = Arc::new(Database::open_in_memory().unwrap());
        let host = PluginHost::new(Arc::clone(&db));

        let cat = Arc::new(FakeCatalogPlugin {
            manifest: make_manifest("cat", vec![PluginCapability::Catalog]),
            tracks: vec![],
        });
        let res = Arc::new(FakeResolverPlugin {
            manifest: make_manifest(
                "res",
                vec![PluginCapability::Catalog, PluginCapability::StreamResolver],
            ),
            tracks: vec![],
        });

        host.register(cat).unwrap();
        host.register(res).unwrap();

        let plugins = host.list_plugins().unwrap();
        assert_eq!(plugins.len(), 2);
        assert!(plugins.iter().find(|p| p.manifest.id == "res").unwrap().is_default_resolver);

        // Catalog-only plugin cannot become default resolver
        assert!(host.set_default_resolver("cat").is_err());

        // Disable catalog and confirm direct search returns Disabled
        host.set_plugin_enabled("cat", false).unwrap();
        let err = host
            .search("signal", SearchType::Track, Some("cat"))
            .await
            .unwrap_err();
        assert!(matches!(err, AppError::Plugin(PluginError::Disabled(_))));
    }

    #[tokio::test]
    async fn cross_plugin_resolution_uses_matcher_and_cache() {
        let db = Arc::new(Database::open_in_memory().unwrap());
        let host = PluginHost::new(Arc::clone(&db));

        let source_track = Track {
            id: "sp-1".into(),
            plugin_id: "spotify".into(),
            title: "Midnight Signal".into(),
            artists: vec!["Signal Runner".into()],
            album: Some("Neon Horizon".into()),
            album_id: None,
            duration_ms: 215_000,
            isrc: Some("USRC17607839".into()),
            artwork_url: None,
            explicit: None,
        };
        let resolver_track = Track {
            id: "yt-99".into(),
            plugin_id: "ytmusic".into(),
            title: "Midnight Signal (Official)".into(),
            artists: vec!["Signal Runner".into()],
            album: None,
            album_id: None,
            duration_ms: 215_500,
            isrc: Some("USRC17607839".into()),
            artwork_url: None,
            explicit: None,
        };

        host.register(Arc::new(FakeCatalogPlugin {
            manifest: make_manifest("spotify", vec![PluginCapability::Catalog]),
            tracks: vec![source_track.clone()],
        }))
        .unwrap();
        host.register(Arc::new(FakeResolverPlugin {
            manifest: make_manifest(
                "ytmusic",
                vec![PluginCapability::Catalog, PluginCapability::StreamResolver],
            ),
            tracks: vec![resolver_track],
        }))
        .unwrap();

        let search = host.search("Midnight", SearchType::Track, None).await.unwrap();
        assert!(!search.tracks.is_empty());

        let stream = host
            .resolve_stream(&source_track, StreamQuality::High)
            .await
            .unwrap();
        assert_eq!(stream.resolver_plugin_id, "ytmusic");
        assert_eq!(stream.resolved_track_id.as_deref(), Some("yt-99"));

        let cached = db
            .get_stream_match("spotify", "sp-1", "ytmusic")
            .unwrap()
            .unwrap();
        assert_eq!(cached.resolved_track_id, "yt-99");
        assert!((cached.confidence - 1.0).abs() < 1e-5);
    }

    #[tokio::test]
    async fn resolve_stream_caches_urls_and_invalidates_cleanly() {
        use std::sync::atomic::{AtomicUsize, Ordering};

        struct CountingResolverPlugin {
            manifest: PluginManifest,
            calls: AtomicUsize,
        }

        #[async_trait]
        impl Plugin for CountingResolverPlugin {
            fn manifest(&self) -> &PluginManifest {
                &self.manifest
            }

            fn as_stream_resolver(&self) -> Option<&dyn StreamResolverPlugin> {
                Some(self)
            }
        }

        #[async_trait]
        impl StreamResolverPlugin for CountingResolverPlugin {
            async fn resolve_stream(
                &self,
                track: &Track,
                _quality: StreamQuality,
            ) -> PluginResult<AudioStream> {
                let n = self.calls.fetch_add(1, Ordering::SeqCst) + 1;
                Ok(AudioStream {
                    url: format!("https://cdn.example/{n}/{}", track.id),
                    mime_type: "audio/mp4".into(),
                    bitrate: 128,
                    expires_at: Some(Utc::now().timestamp() + 3600),
                    headers: None,
                    resolver_plugin_id: self.manifest.id.clone(),
                    resolved_track_id: Some(track.id.clone()),
                })
            }
        }

        let db = Arc::new(Database::open_in_memory().unwrap());
        let host = PluginHost::new(db);
        let plugin = Arc::new(CountingResolverPlugin {
            manifest: make_manifest("ytmusic", vec![PluginCapability::StreamResolver]),
            calls: AtomicUsize::new(0),
        });
        host.register(plugin.clone()).unwrap();

        let track = Track {
            id: "vid-1".into(),
            plugin_id: "ytmusic".into(),
            title: "Song".into(),
            artists: vec!["Artist".into()],
            album: None,
            album_id: None,
            duration_ms: 120_000,
            isrc: None,
            artwork_url: None,
            explicit: None,
        };

        let first = host.resolve_stream(&track, StreamQuality::High).await.unwrap();
        let second = host.resolve_stream(&track, StreamQuality::High).await.unwrap();
        assert_eq!(first.url, second.url);
        assert_eq!(plugin.calls.load(Ordering::SeqCst), 1);

        host.invalidate_stream("ytmusic", "vid-1");
        let third = host.resolve_stream(&track, StreamQuality::High).await.unwrap();
        assert_ne!(first.url, third.url);
        assert_eq!(plugin.calls.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn resolve_stream_coalesces_concurrent_in_flight_requests() {
        use std::sync::atomic::AtomicUsize;

        struct SlowResolverPlugin {
            manifest: PluginManifest,
            calls: AtomicUsize,
        }

        #[async_trait]
        impl Plugin for SlowResolverPlugin {
            fn manifest(&self) -> &PluginManifest {
                &self.manifest
            }

            fn as_stream_resolver(&self) -> Option<&dyn StreamResolverPlugin> {
                Some(self)
            }
        }

        #[async_trait]
        impl StreamResolverPlugin for SlowResolverPlugin {
            async fn resolve_stream(
                &self,
                track: &Track,
                _quality: StreamQuality,
            ) -> PluginResult<AudioStream> {
                let n = self.calls.fetch_add(1, Ordering::SeqCst) + 1;
                tokio::time::sleep(std::time::Duration::from_millis(60)).await;
                Ok(AudioStream {
                    url: format!("https://cdn.example/{n}/{}", track.id),
                    mime_type: "audio/webm".into(),
                    bitrate: 160,
                    expires_at: Some(Utc::now().timestamp() + 3600),
                    headers: None,
                    resolver_plugin_id: self.manifest.id.clone(),
                    resolved_track_id: Some(track.id.clone()),
                })
            }
        }

        let db = Arc::new(Database::open_in_memory().unwrap());
        let host = Arc::new(PluginHost::new(db));
        let plugin = Arc::new(SlowResolverPlugin {
            manifest: make_manifest("ytmusic", vec![PluginCapability::StreamResolver]),
            calls: AtomicUsize::new(0),
        });
        host.register(plugin.clone()).unwrap();

        let track = Track {
            id: "vid-coalesce".into(),
            plugin_id: "ytmusic".into(),
            title: "Song".into(),
            artists: vec!["Artist".into()],
            album: None,
            album_id: None,
            duration_ms: 120_000,
            isrc: None,
            artwork_url: None,
            explicit: None,
        };

        let (a, b) = tokio::join!(
            host.resolve_stream(&track, StreamQuality::High),
            host.resolve_stream(&track, StreamQuality::High),
        );
        let a = a.unwrap();
        let b = b.unwrap();
        assert_eq!(a.url, b.url);
        assert_eq!(plugin.calls.load(Ordering::SeqCst), 1);
    }
}

fn cache_stream_entry(
    stream_cache: &RwLock<HashMap<StreamCacheKey, (AudioStream, i64)>>,
    key: &StreamCacheKey,
    stream: &AudioStream,
) {
    let resolved_at = Utc::now().timestamp();
    let cached_until = stream
        .expires_at
        .unwrap_or(resolved_at + STREAM_CACHE_MAX_TTL_SECS)
        .min(resolved_at + STREAM_CACHE_MAX_TTL_SECS);
    if let Ok(mut cache_guard) = stream_cache.write() {
        if cache_guard.len() >= 128 {
            cache_guard.retain(|_, (_, exp)| *exp > resolved_at + STREAM_CACHE_MARGIN_SECS);
            if cache_guard.len() >= 128 {
                cache_guard.clear();
            }
        }
        cache_guard.insert(key.clone(), (stream.clone(), cached_until));
    }
}

async fn await_in_flight(mut rx: InFlightStreamReceiver) -> AppResult<AudioStream> {
    loop {
        if let Some(res) = rx.borrow().clone() {
            return res.map_err(|msg| AppError::Plugin(PluginError::Network(msg)));
        }
        rx.changed().await.map_err(|_| {
            AppError::Plugin(PluginError::Network(
                "in-flight stream resolution channel closed".to_string(),
            ))
        })?;
    }
}

async fn match_cross_plugin_track_with_db(
    db: &Database,
    source: &Track,
    resolver_plugin: &Arc<dyn Plugin>,
    resolver_id: &str,
) -> AppResult<Track> {
    if let Some(cached) = TrackMatcher::get_cached_match(db, source, resolver_id)? {
        if let Some(cached_track) = db.get_track(resolver_id, &cached.resolved_track_id)? {
            return Ok(cached_track);
        }
        let mut hinted = source.clone();
        hinted.plugin_id = resolver_id.to_string();
        hinted.id = cached.resolved_track_id;
        return Ok(hinted);
    }

    if let Some(catalog) = resolver_plugin.as_catalog() {
        let query = match source.artists.first() {
            Some(artist) if !artist.trim().is_empty() => format!("{} {}", source.title, artist),
            _ => source.title.clone(),
        };
        if let Ok(search_res) = catalog.search(&query, SearchType::Track).await {
            cache_tracks_with_db(db, &search_res.tracks);
            if let Some((best, score)) =
                TrackMatcher::select_best_match(source, &search_res.tracks, CROSS_PLUGIN_MIN_SCORE)
            {
                let _ = TrackMatcher::cache_match(db, source, resolver_id, &best.id, score);
                return Ok(best.clone());
            }
        }
    }

    Ok(source.clone())
}

fn cache_tracks_with_db(db: &Database, tracks: &[Track]) {
    for track in tracks {
        if let Err(err) = db.upsert_track(track) {
            warn!(track_id = %track.id, error = %err, "failed to cache track");
        }
    }
}
