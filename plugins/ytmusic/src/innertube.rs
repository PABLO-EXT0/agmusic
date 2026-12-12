use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;

use agmusic_plugin_api::{
    Album, AlbumDetail, Artist, ArtistDetail, AudioStream, FeedSection, PluginError, PluginResult,
    Playlist, SearchResult, SearchType, StreamQuality, Track,
};
use chrono::Utc;
use reqwest::{Client, RequestBuilder};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::RwLock;
use tracing::{debug, warn};
use url::Url;

use crate::clients::{self, PlayerClientProfile};

/// Optional async fallback resolver invoked with a watch URL when InnerTube clients fail.
pub type StreamFallbackFn = Arc<
    dyn Fn(String) -> Pin<Box<dyn Future<Output = PluginResult<AudioStream>> + Send>> + Send + Sync,
>;

pub(crate) const PLUGIN_ID: &str = "ytmusic";
const YTMUSIC_API_BASE: &str = "https://music.youtube.com/youtubei/v1";
const YOUTUBE_PLAYER_URL: &str = "https://www.youtube.com/youtubei/v1/player?prettyPrint=false";
const YOUTUBE_VISITOR_ID_URL: &str =
    "https://www.youtube.com/youtubei/v1/visitor_id?prettyPrint=false";
const WEB_REMIX_CLIENT_VERSION: &str = "1.20260707.12.00";
const WEB_REMIX_CLIENT_ID: &str = "67";
const WEB_REMIX_USER_AGENT: &str =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";

const DEFAULT_STREAM_TTL_SECONDS: i64 = 21_600;
const LOW_QUALITY_CAP_BPS: u32 = 96_000;
const MEDIUM_QUALITY_CAP_BPS: u32 = 160_000;
/// Overall budget for resolving a stream (InnerTube clients plus yt-dlp fallback).
const YTDLP_MISSING_MSG: &str = "yt-dlp is not installed or not on PATH";
pub(crate) const RESOLVE_DEADLINE: std::time::Duration = std::time::Duration::from_secs(10);
/// Budget for the InnerTube client race alone, leaving time for the yt-dlp fallback.
const INNERTUBE_RACE_DEADLINE: std::time::Duration = std::time::Duration::from_secs(4);
const BOT_WALL_COOLDOWN: std::time::Duration = std::time::Duration::from_secs(600);

/// Resolved direct H.264/MP4 video stream URL and playback metadata.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoStream {
    pub url: String,
    pub mime_type: String,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub headers: HashMap<String, String>,
}

/// Parsed audio-only candidate from InnerTube `streamingData.adaptiveFormats`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct AdaptiveAudioFormat {
    pub url: String,
    pub mime_type: String,
    pub bitrate_bps: u32,
}

/// Parsed video candidate from InnerTube `streamingData.adaptiveFormats` or `streamingData.formats`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct VideoFormatCandidate {
    pub url: String,
    pub mime_type: String,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub bitrate_bps: u32,
    pub itag: Option<u64>,
}

/// Cached client table plus refresh bookkeeping. Remote refreshes happen in the background.
#[derive(Default)]
struct ClientsState {
    all: Vec<PlayerClientProfile>,
    loaded: bool,
    last_ok: Option<std::time::Instant>,
    last_attempt: Option<std::time::Instant>,
    refreshing: bool,
}

impl ClientsState {
    fn needs_refresh(&self) -> bool {
        if self.refreshing {
            return false;
        }
        if self.last_ok.is_some_and(|t| t.elapsed() < clients::CLIENTS_CACHE_TTL) {
            return false;
        }
        self.last_attempt
            .map_or(true, |t| t.elapsed() >= clients::CLIENTS_RETRY_INTERVAL)
    }
}

/// Pure Rust InnerTube HTTP client for YouTube Music catalog and audio stream resolution.
pub(crate) struct InnerTubeClient {
    http: Client,
    visitor_data: RwLock<Option<String>>,
    cookie: RwLock<Option<String>>,
    stream_fallback: RwLock<Option<StreamFallbackFn>>,
    bot_wall_until: RwLock<Option<std::time::Instant>>,
    clients: std::sync::Arc<RwLock<ClientsState>>,
    clients_cache_dir: RwLock<Option<std::path::PathBuf>>,
    clients_url: String,
}

impl InnerTubeClient {
    /// Creates a new InnerTube HTTP client using `rustls-tls` and bounded timeouts.
    pub(crate) fn new() -> PluginResult<Self> {
        let http = Client::builder()
            .connect_timeout(std::time::Duration::from_secs(6))
            .timeout(std::time::Duration::from_secs(12))
            .build()
            .map_err(|err| PluginError::Internal(format!("failed to build HTTP client: {err}")))?;
        Ok(Self {
            http,
            visitor_data: RwLock::new(None),
            cookie: RwLock::new(None),
            stream_fallback: RwLock::new(None),
            bot_wall_until: RwLock::new(None),
            clients: std::sync::Arc::new(RwLock::new(ClientsState::default())),
            clients_cache_dir: RwLock::new(None),
            clients_url: clients::REMOTE_CLIENTS_URL.to_string(),
        })
    }

    /// Sets or clears the optional Google/YouTube Music session cookie.
    pub(crate) async fn set_cookie(&self, cookie: Option<String>) {
        let normalized = cookie
            .map(|c| c.trim().to_string())
            .filter(|c| !c.is_empty());
        *self.cookie.write().await = normalized;
        *self.bot_wall_until.write().await = None;
    }

    /// Attaches an optional async fallback stream resolver synchronously during construction.
    pub(crate) fn with_stream_fallback(mut self, fallback: StreamFallbackFn) -> Self {
        self.stream_fallback = RwLock::new(Some(fallback));
        self
    }

    /// Sets or clears the optional async fallback stream resolver at runtime.
    pub(crate) async fn set_stream_fallback(&self, fallback: Option<StreamFallbackFn>) {
        *self.stream_fallback.write().await = fallback;
    }

    pub(crate) async fn is_bot_walled(&self) -> bool {
        self.bot_wall_until
            .read()
            .await
            .is_some_and(|until| std::time::Instant::now() < until)
    }

    pub(crate) async fn mark_bot_walled(&self) {
        *self.bot_wall_until.write().await = Some(std::time::Instant::now() + BOT_WALL_COOLDOWN);
    }

    pub(crate) async fn clear_visitor_data(&self) {
        *self.visitor_data.write().await = None;
    }

    pub(crate) fn with_clients_cache_dir(mut self, dir: std::path::PathBuf) -> Self {
        self.clients_cache_dir = RwLock::new(Some(dir));
        self
    }

    /// Sets the directory used to cache the remote `yt-clients.json` and kicks off a
    /// background refresh.
    pub(crate) async fn set_clients_cache_dir(&self, dir: Option<std::path::PathBuf>) {
        *self.clients_cache_dir.write().await = dir;
        *self.clients.write().await = ClientsState::default();
        let _ = self.active_clients().await;
    }

    /// Returns the clients usable without a PO token. Never touches the network on the caller's
    /// path: uses the disk cache or built-in table, and refreshes the remote config in a
    /// background task when stale (retrying after [`clients::CLIENTS_RETRY_INTERVAL`] on failure).
    pub(crate) async fn active_clients(&self) -> Vec<PlayerClientProfile> {
        let dir = self.clients_cache_dir.read().await.clone();
        let (usable, spawn) = {
            let mut st = self.clients.write().await;
            if !st.loaded {
                let (all, fresh) = clients::load_local(dir.as_deref(), clients::CLIENTS_CACHE_TTL);
                st.all = all;
                st.loaded = true;
                if fresh {
                    st.last_ok = Some(std::time::Instant::now());
                }
            }
            let spawn = st.needs_refresh();
            if spawn {
                st.refreshing = true;
                st.last_attempt = Some(std::time::Instant::now());
            }
            (clients::usable_clients(&st.all), spawn)
        };
        if spawn {
            let state = self.clients.clone();
            let http = self.http.clone();
            let url = self.clients_url.clone();
            tokio::spawn(async move {
                let res =
                    clients::refresh_remote(&http, &url, dir.as_deref(), clients::CLIENTS_FETCH_TIMEOUT)
                        .await;
                let mut st = state.write().await;
                st.refreshing = false;
                match res {
                    Ok(all) => {
                        st.all = all;
                        st.last_ok = Some(std::time::Instant::now());
                    }
                    Err(err) => warn!(error = %err, "remote yt-clients.json unavailable; keeping current clients"),
                }
            });
        }
        usable
    }

    /// Searches YouTube Music using the `WEB_REMIX` InnerTube client.
    pub(crate) async fn search(
        &self,
        query: &str,
        search_type: SearchType,
    ) -> PluginResult<SearchResult> {
        match search_type {
            SearchType::All => {
                let (songs_res, videos_res, unfiltered_res) = tokio::join!(
                    self.search_single(query, SearchType::Track),
                    self.search_single(query, SearchType::Video),
                    self.search_single(query, SearchType::All),
                );
                if songs_res.is_err() && videos_res.is_err() && unfiltered_res.is_err() {
                    return unfiltered_res;
                }
                let songs = songs_res.unwrap_or_default();
                let videos = videos_res.unwrap_or_default();
                let unfiltered = unfiltered_res.unwrap_or_default();
                Ok(merge_all_search_results(songs, videos, unfiltered))
            }
            SearchType::Track => {
                let mut result = self.search_single(query, SearchType::Track).await?;
                if result.tracks.len() < 5 {
                    match self.search_single(query, SearchType::Video).await {
                        Ok(video_res) => append_unique_tracks(&mut result.tracks, video_res.tracks),
                        Err(err) => warn!(error = %err, "supplemental video search failed"),
                    }
                }
                Ok(result)
            }
            _ => self.search_single(query, search_type).await,
        }
    }

    async fn search_single(
        &self,
        query: &str,
        search_type: SearchType,
    ) -> PluginResult<SearchResult> {
        let params = search_params(search_type);
        let body = if params.is_empty() {
            json!({
                "context": web_remix_context(),
                "query": query,
            })
        } else {
            json!({
                "context": web_remix_context(),
                "query": query,
                "params": params,
            })
        };

        let payload = self
            .post_web_remix(&format!("{YTMUSIC_API_BASE}/search?prettyPrint=false"), &body)
            .await?;

        Ok(parse_search_response(&payload, search_type))
    }

    /// Fetches the YouTube Music home feed (`FEmusic_home`).
    pub(crate) async fn get_home_feed(&self) -> PluginResult<Vec<FeedSection>> {
        let body = json!({
            "context": web_remix_context(),
            "browseId": "FEmusic_home",
        });

        let payload = self
            .post_web_remix(&format!("{YTMUSIC_API_BASE}/browse?prettyPrint=false"), &body)
            .await?;

        Ok(parse_home_feed_response(&payload))
    }

    /// Fetches the authenticated user's playlists from `FEmusic_liked_playlists` with continuation support.
    pub(crate) async fn get_user_playlists(&self) -> PluginResult<Vec<Playlist>> {
        if self.cookie.read().await.is_none() {
            return Ok(Vec::new());
        }

        let body = json!({
            "context": web_remix_context(),
            "browseId": "FEmusic_liked_playlists",
        });

        let payload = self
            .post_web_remix(&format!("{YTMUSIC_API_BASE}/browse?prettyPrint=false"), &body)
            .await?;

        let mut playlists = parse_user_playlists_response(&payload);
        let mut seen: HashSet<String> = playlists.iter().map(|p| p.id.clone()).collect();
        let mut next_token = extract_continuation_token(&payload);

        for _ in 0..5 {
            let Some(token) = next_token else {
                break;
            };
            let next_url = format!(
                "{YTMUSIC_API_BASE}/browse?ctoken={token}&continuation={token}&type=next&prettyPrint=false"
            );
            let next_body = json!({ "context": web_remix_context() });
            match self.post_web_remix(&next_url, &next_body).await {
                Ok(next_payload) => {
                    for pl in parse_user_playlists_response(&next_payload) {
                        if seen.insert(pl.id.clone()) {
                            playlists.push(pl);
                        }
                    }
                    next_token = extract_continuation_token(&next_payload);
                }
                Err(err) => {
                    warn!(error = %err, "user playlists continuation failed");
                    break;
                }
            }
        }

        Ok(playlists)
    }

    /// Fetches tracks for a YouTube Music playlist, normalizing `browseId` with a `VL` prefix
    /// and following continuation pages for large playlists.
    pub(crate) async fn get_playlist_tracks(&self, playlist_id: &str) -> PluginResult<Vec<Track>> {
        let browse_id = normalize_playlist_browse_id(playlist_id);
        let body = json!({
            "context": web_remix_context(),
            "browseId": browse_id,
        });

        let payload = self
            .post_web_remix(&format!("{YTMUSIC_API_BASE}/browse?prettyPrint=false"), &body)
            .await?;

        let mut tracks = parse_playlist_tracks_response(&payload);
        let mut next_token = extract_continuation_token(&payload);

        for _ in 0..10 {
            let Some(token) = next_token else {
                break;
            };
            let next_url = format!(
                "{YTMUSIC_API_BASE}/browse?ctoken={token}&continuation={token}&type=next&prettyPrint=false"
            );
            let next_body = json!({ "context": web_remix_context() });
            match self.post_web_remix(&next_url, &next_body).await {
                Ok(next_payload) => {
                    let page_tracks = parse_playlist_tracks_response(&next_payload);
                    if page_tracks.is_empty() {
                        break;
                    }
                    tracks.extend(page_tracks);
                    next_token = extract_continuation_token(&next_payload);
                }
                Err(err) => {
                    warn!(playlist_id, error = %err, "playlist tracks continuation failed");
                    break;
                }
            }
        }

        Ok(tracks)
    }

    /// Fetches album metadata and tracklist for `album_id`.
    pub(crate) async fn get_album(&self, album_id: &str) -> PluginResult<AlbumDetail> {
        let body = json!({
            "context": web_remix_context(),
            "browseId": album_id,
        });

        let payload = self
            .post_web_remix(&format!("{YTMUSIC_API_BASE}/browse?prettyPrint=false"), &body)
            .await?;

        parse_album_detail_response(album_id, &payload)
    }

    /// Fetches artist metadata, top tracks, albums, and singles for `artist_id`.
    pub(crate) async fn get_artist(&self, artist_id: &str) -> PluginResult<ArtistDetail> {
        let body = json!({
            "context": web_remix_context(),
            "browseId": artist_id,
        });

        let payload = self
            .post_web_remix(&format!("{YTMUSIC_API_BASE}/browse?prettyPrint=false"), &body)
            .await?;

        parse_artist_detail_response(artist_id, &payload)
    }

    /// Fetches autocomplete search suggestions for `query`.
    pub(crate) async fn get_search_suggestions(&self, query: &str) -> PluginResult<Vec<String>> {
        let body = json!({
            "context": web_remix_context(),
            "input": query,
        });

        let payload = self
            .post_web_remix(
                &format!("{YTMUSIC_API_BASE}/music/get_search_suggestions?prettyPrint=false"),
                &body,
            )
            .await?;

        Ok(parse_search_suggestions_response(&payload))
    }

    /// Fetches related/up-next tracks for `video_id`.
    pub(crate) async fn get_related_tracks(&self, video_id: &str) -> PluginResult<Vec<Track>> {
        let body = json!({
            "context": web_remix_context(),
            "videoId": video_id,
            "playlistId": format!("RDAMVM{video_id}"),
            "isAudioOnly": true,
        });

        let payload = self
            .post_web_remix(&format!("{YTMUSIC_API_BASE}/next?prettyPrint=false"), &body)
            .await?;

        Ok(parse_related_tracks_response(&payload, video_id))
    }

    /// Resolves a direct ad-free audio stream URL for `video_id`: races the InnerTube clients
    /// that do not need a PO token (short budget), then falls back to `yt-dlp`. The whole
    /// operation is bounded by [`RESOLVE_DEADLINE`].
    pub(crate) async fn resolve_audio_stream(
        &self,
        video_id: &str,
        quality: StreamQuality,
    ) -> PluginResult<AudioStream> {
        match tokio::time::timeout(RESOLVE_DEADLINE, self.resolve_audio_inner(video_id, quality))
            .await
        {
            Ok(res) => res,
            Err(_) => Err(PluginError::Network(format!(
                "timed out resolving stream for `{video_id}` after {}s",
                RESOLVE_DEADLINE.as_secs()
            ))),
        }
    }

    async fn resolve_audio_inner(
        &self,
        video_id: &str,
        quality: StreamQuality,
    ) -> PluginResult<AudioStream> {
        let fallback = self.stream_fallback.read().await.clone();
        if let Some(fallback_fn) = fallback.as_ref() {
            if self.is_bot_walled().await {
                debug!(video_id, "InnerTube bot-wall cooldown active; skipping directly to fallback");
                return invoke_stream_fallback(fallback_fn, video_id).await;
            }
        }

        let started = std::time::Instant::now();
        let cookie = self.cookie.read().await.clone();
        let profiles = self.active_clients().await;
        let err = if profiles.is_empty() {
            debug!(video_id, "no PO-token-free InnerTube clients; going straight to fallback");
            PluginError::NotFound("no InnerTube client available without a PO token".into())
        } else {
            let race = race_player_clients(&self.http, &profiles, video_id, quality, cookie.as_deref());
            let mut err = match tokio::time::timeout(INNERTUBE_RACE_DEADLINE, race).await {
                Ok(Ok(stream)) => return Ok(stream),
                Ok(Err(err)) => err,
                Err(_) => PluginError::Network("InnerTube player clients timed out".into()),
            };
            if cookie.is_some() {
                // Authenticated requests can be rejected where anonymous ones succeed: retry once
                // anonymously, bounded by what is left of the overall deadline (minus yt-dlp reserve).
                let budget = RESOLVE_DEADLINE
                    .saturating_sub(started.elapsed())
                    .saturating_sub(std::time::Duration::from_secs(2))
                    .min(INNERTUBE_RACE_DEADLINE);
                if budget >= std::time::Duration::from_secs(1) {
                    warn!(video_id, error = %err, "authenticated InnerTube player clients failed; retrying anonymously");
                    let race = race_player_clients(&self.http, &profiles, video_id, quality, None);
                    match tokio::time::timeout(budget, race).await {
                        Ok(Ok(stream)) => return Ok(stream),
                        Ok(Err(anon_err)) => err = anon_err,
                        Err(_) => err = PluginError::Network("anonymous InnerTube player clients timed out".into()),
                    }
                }
            }
            err
        };
        warn!(video_id, error = %err, "InnerTube player clients failed");
        *self.visitor_data.write().await = None;

        let mut ytdlp_err: Option<PluginError> = None;
        #[cfg(not(any(target_os = "android", target_os = "ios")))]
        {
            debug!(video_id, "attempting yt-dlp fallback");
            match resolve_via_ytdlp(video_id, cookie.as_deref()).await {
                Ok(stream) => return Ok(stream),
                Err(yt_err) => {
                    warn!(video_id, error = %yt_err, "yt-dlp fallback failed");
                    ytdlp_err = Some(yt_err);
                }
            }
        }
        let ytdlp_note = ytdlp_err
            .as_ref()
            .filter(|e| e.to_string().contains(YTDLP_MISSING_MSG))
            .map(|e| e.to_string());
        let with_note = |e: PluginError| match &ytdlp_note {
            Some(note) => PluginError::Network(format!("{e}; {note}")),
            None => e,
        };

        if let Some(fallback_fn) = fallback.as_ref() {
            if looks_like_bot_wall(&err) {
                warn!(video_id, "InnerTube returned bot-wall check; enabling fallback cooldown");
                self.mark_bot_walled().await;
            }
            return invoke_stream_fallback(fallback_fn, video_id).await.map_err(with_note);
        }
        Err(with_note(err))
    }

    /// Resolves a direct H.264 MP4 video stream URL for `video_id` via PO-token-free InnerTube
    /// clients, falling back to `yt-dlp` on desktop. Bounded by [`RESOLVE_DEADLINE`].
    pub(crate) async fn resolve_video_stream(&self, video_id: &str) -> PluginResult<VideoStream> {
        match tokio::time::timeout(RESOLVE_DEADLINE, self.resolve_video_inner(video_id)).await {
            Ok(res) => res,
            Err(_) => Err(PluginError::Network(format!(
                "timed out resolving video stream for `{video_id}`"
            ))),
        }
    }

    async fn resolve_video_inner(&self, video_id: &str) -> PluginResult<VideoStream> {
        let cookie = self.cookie.read().await.clone();
        let profiles = self.active_clients().await;
        let err = if profiles.is_empty() {
            PluginError::NotFound("no InnerTube client available without a PO token".into())
        } else {
            let race = race_player_clients_with(
                &self.http,
                &profiles,
                video_id,
                cookie.as_deref(),
                |http_c, vid, profile, ck| async move {
                    let vd = fetch_visitor_data(&http_c, &profile).await;
                    fetch_profile_video_stream(&http_c, &vid, &profile, vd.as_deref(), ck.as_deref())
                        .await
                },
            );
            match tokio::time::timeout(INNERTUBE_RACE_DEADLINE, race).await {
                Ok(Ok(stream)) => return Ok(stream),
                Ok(Err(err)) => err,
                Err(_) => PluginError::Network("InnerTube video clients timed out".into()),
            }
        };
        warn!(video_id, error = %err, "InnerTube video player clients failed");

        #[cfg(not(any(target_os = "android", target_os = "ios")))]
        {
            debug!(video_id, "attempting yt-dlp video fallback");
            match resolve_video_via_ytdlp(video_id, cookie.as_deref()).await {
                Ok(stream) => return Ok(stream),
                Err(yt_err) => warn!(video_id, error = %yt_err, "yt-dlp video fallback failed"),
            }
        }
        Err(err)
    }

    async fn post_web_remix(&self, url: &str, body: &Value) -> PluginResult<Value> {
        let cookie = self.cookie.read().await.clone();
        let request = self
            .http
            .post(url)
            .header("Content-Type", "application/json")
            .header("Origin", "https://music.youtube.com")
            .header("Referer", "https://music.youtube.com/")
            .header("X-Origin", "https://music.youtube.com")
            .header("X-YouTube-Client-Name", WEB_REMIX_CLIENT_ID)
            .header("X-YouTube-Client-Version", WEB_REMIX_CLIENT_VERSION)
            .header("User-Agent", WEB_REMIX_USER_AGENT);
        let request = apply_cookie_auth(request, cookie.as_deref(), "https://music.youtube.com");

        let response = request
            .json(body)
            .send()
            .await
            .map_err(|err| PluginError::Network(format!("InnerTube request failed: {err}")))?;

        parse_http_json(response).await
    }
}

async fn invoke_stream_fallback(
    fallback_fn: &StreamFallbackFn,
    video_id: &str,
) -> PluginResult<AudioStream> {
    let watch_url = format!("https://www.youtube.com/watch?v={video_id}");
    debug!(video_id, "attempting custom stream fallback hook");
    match fallback_fn(watch_url).await {
        Ok(mut stream) => {
            if stream.resolved_track_id.is_none() {
                stream.resolved_track_id = Some(video_id.to_string());
            }
            Ok(stream)
        }
        Err(fb_err) => {
            warn!(video_id, error = %fb_err, "custom stream fallback failed");
            Err(fb_err)
        }
    }
}

fn looks_like_bot_wall(err: &PluginError) -> bool {
    err.to_string().to_ascii_lowercase().contains("not a bot")
}

fn apply_cookie_auth(
    mut request: RequestBuilder,
    cookie: Option<&str>,
    origin: &str,
) -> RequestBuilder {
    let Some(raw_cookie) = cookie.map(str::trim).filter(|c| !c.is_empty()) else {
        return request;
    };
    request = request
        .header("Cookie", raw_cookie)
        .header("X-Goog-AuthUser", "0");
    if let Some(auth) = build_sapisidhash_header(raw_cookie, origin, Utc::now().timestamp()) {
        request = request.header("Authorization", auth);
    }
    request
}

async fn race_player_clients(
    http: &Client,
    profiles: &[PlayerClientProfile],
    video_id: &str,
    quality: StreamQuality,
    cookie: Option<&str>,
) -> PluginResult<AudioStream> {
    race_player_clients_with(
        http,
        profiles,
        video_id,
        cookie,
        move |http_c, vid, profile, ck| async move {
            let vd = fetch_visitor_data(&http_c, &profile).await;
            fetch_profile_stream(&http_c, &vid, &profile, quality, vd.as_deref(), ck.as_deref())
                .await
        },
    )
    .await
}

/// Races `profiles` concurrently, returning the first success. Callers fetch a fresh
/// (uncached) visitorData inside `fetch_fn`; stale cached values caused HTTP 400s.
async fn race_player_clients_with<T, F, Fut>(
    http: &Client,
    profiles: &[PlayerClientProfile],
    video_id: &str,
    cookie: Option<&str>,
    fetch_fn: F,
) -> PluginResult<T>
where
    T: Send + 'static,
    F: Fn(Client, String, PlayerClientProfile, Option<String>) -> Fut
        + Clone
        + Send
        + Sync
        + 'static,
    Fut: Future<Output = PluginResult<T>> + Send,
{
    let mut set = tokio::task::JoinSet::new();
    for profile in profiles {
        let http_c = http.clone();
        let vid = video_id.to_string();
        let ck = cookie.map(str::to_string);
        let f = fetch_fn.clone();
        let profile = profile.clone();
        set.spawn(async move {
            let name = profile.name.clone();
            (name, f(http_c, vid, profile, ck).await)
        });
    }

    let mut last_err: Option<PluginError> = None;
    while let Some(joined) = set.join_next().await {
        match joined {
            Ok((_name, Ok(stream))) => {
                set.abort_all();
                return Ok(stream);
            }
            Ok((name, Err(err))) => {
                warn!(video_id, client = name, error = %err, "InnerTube player client failed");
                last_err = Some(err);
            }
            Err(join_err) => {
                last_err = Some(PluginError::Internal(format!(
                    "InnerTube task join failed: {join_err}"
                )));
            }
        }
    }

    Err(last_err.unwrap_or_else(|| {
        PluginError::NotFound(format!("no playable stream found for `{video_id}`"))
    }))
}

async fn send_player_request(
    http: &Client,
    video_id: &str,
    profile: &PlayerClientProfile,
    visitor_data: Option<&str>,
    cookie: Option<&str>,
) -> PluginResult<Value> {
    let body = build_player_request_body(video_id, profile, visitor_data);
    let mut request = http
        .post(YOUTUBE_PLAYER_URL)
        .header("Content-Type", "application/json")
        .header("User-Agent", profile.user_agent.as_str())
        .header("Origin", "https://www.youtube.com")
        .header("X-YouTube-Client-Name", profile.client_id.as_str())
        .header("X-YouTube-Client-Version", profile.version.as_str());
    if let Some(vd) = visitor_data {
        request = request.header("X-Goog-Visitor-Id", vd);
    }
    request = apply_cookie_auth(request, cookie, "https://www.youtube.com");

    let response = request
        .json(&body)
        .send()
        .await
        .map_err(|err| PluginError::Network(format!("InnerTube player request failed: {err}")))?;

    parse_http_json(response).await
}

async fn fetch_visitor_data(http: &Client, profile: &PlayerClientProfile) -> Option<String> {
    let body = json!({
        "context": {
            "client": {
                "clientName": profile.name,
                "clientVersion": profile.version
            }
        }
    });

    let response = match http
        .post(YOUTUBE_VISITOR_ID_URL)
        .header("Content-Type", "application/json")
        .header("User-Agent", profile.user_agent.as_str())
        .header("X-YouTube-Client-Name", profile.client_id.as_str())
        .header("X-YouTube-Client-Version", profile.version.as_str())
        .header("Origin", "https://www.youtube.com")
        .json(&body)
        .send()
        .await
    {
        Ok(resp) => resp,
        Err(err) => {
            warn!(error = %err, "InnerTube visitor_id request failed");
            return None;
        }
    };

    let payload = match parse_http_json(response).await {
        Ok(val) => val,
        Err(err) => {
            warn!(error = %err, "InnerTube visitor_id response parse failed");
            return None;
        }
    };

    extract_visitor_data(&payload)
}

async fn fetch_profile_stream(
    http: &Client,
    video_id: &str,
    profile: &PlayerClientProfile,
    quality: StreamQuality,
    visitor_data: Option<&str>,
    cookie: Option<&str>,
) -> PluginResult<AudioStream> {
    let payload = send_player_request(http, video_id, profile, visitor_data, cookie).await?;
    let formats = extract_adaptive_audio_formats(&payload);
    let selected = select_best_audio_format(&formats, quality).ok_or_else(|| {
        let reason = payload
            .pointer("/playabilityStatus/reason")
            .and_then(Value::as_str)
            .unwrap_or("no direct audio adaptiveFormats");
        PluginError::NotFound(format!(
            "client `{}` returned no direct audio stream for `{video_id}`: {reason}",
            profile.name
        ))
    })?;

    let expires_at = extract_expire_timestamp(&selected.url)
        .or_else(|| Some(Utc::now().timestamp() + DEFAULT_STREAM_TTL_SECONDS));
    let mut headers = HashMap::new();
    headers.insert("User-Agent".to_string(), profile.user_agent.clone());

    Ok(AudioStream {
        url: selected.url.clone(),
        mime_type: selected.mime_type.clone(),
        bitrate: bps_to_kbps(selected.bitrate_bps),
        expires_at,
        headers: Some(headers),
        resolver_plugin_id: PLUGIN_ID.to_string(),
        resolved_track_id: Some(video_id.to_string()),
    })
}

async fn fetch_profile_video_stream(
    http: &Client,
    video_id: &str,
    profile: &PlayerClientProfile,
    visitor_data: Option<&str>,
    cookie: Option<&str>,
) -> PluginResult<VideoStream> {
    let payload = send_player_request(http, video_id, profile, visitor_data, cookie).await?;
    let (adaptive, progressive) = extract_video_formats(&payload);
    let selected = select_best_video_format(&adaptive, &progressive).ok_or_else(|| {
        let reason = payload
            .pointer("/playabilityStatus/reason")
            .and_then(Value::as_str)
            .unwrap_or("no direct H.264 MP4 video stream");
        PluginError::NotFound(format!(
            "client `{}` returned no direct video stream for `{video_id}`: {reason}",
            profile.name
        ))
    })?;

    let mut headers = HashMap::new();
    headers.insert("User-Agent".to_string(), profile.user_agent.clone());

    let probe = http
        .get(&selected.url)
        .header(reqwest::header::USER_AGENT, profile.user_agent.as_str())
        .header(reqwest::header::RANGE, "bytes=0-1023")
        .timeout(std::time::Duration::from_secs(6))
        .send()
        .await
        .map_err(|err| {
            PluginError::Network(format!(
                "video stream probe failed for `{}` on `{video_id}`: {err}",
                profile.name
            ))
        })?;
    if !probe.status().is_success() {
        return Err(PluginError::Network(format!(
            "video stream probe returned HTTP {} for `{}` on `{video_id}`",
            probe.status(),
            profile.name
        )));
    }

    Ok(VideoStream {
        url: selected.url.clone(),
        mime_type: selected.mime_type.clone(),
        width: selected.width,
        height: selected.height,
        headers,
    })
}

/// Extracts `SAPISID` (or `__Secure-3PAPISID`) from a standard HTTP `Cookie` header string.
pub(crate) fn extract_sapisid(cookie: &str) -> Option<&str> {
    let mut secure_fallback: Option<&str> = None;
    for part in cookie.split(';') {
        let Some((name, value)) = part.trim().split_once('=') else {
            continue;
        };
        let key = name.trim();
        let val = value.trim();
        if val.is_empty() {
            continue;
        }
        if key == "SAPISID" {
            return Some(val);
        }
        if key == "__Secure-3PAPISID" && secure_fallback.is_none() {
            secure_fallback = Some(val);
        }
    }
    secure_fallback
}

/// Computes `SAPISIDHASH <unix_ts>_<sha1_hex>` when `SAPISID` or `__Secure-3PAPISID` is present.
pub(crate) fn build_sapisidhash_header(
    cookie: &str,
    origin: &str,
    unix_ts: i64,
) -> Option<String> {
    let sapisid = extract_sapisid(cookie)?;
    let input = format!("{unix_ts} {sapisid} {origin}");
    let digest = sha1_hex(input.as_bytes());
    Some(format!("SAPISIDHASH {unix_ts}_{digest}"))
}

/// Pure-Rust RFC 3174 SHA-1 digest encoded as lowercase hex.
pub(crate) fn sha1_hex(input: &[u8]) -> String {
    let mut h0: u32 = 0x6745_2301;
    let mut h1: u32 = 0xEFCD_AB89;
    let mut h2: u32 = 0x98BA_DCFE;
    let mut h3: u32 = 0x1032_5476;
    let mut h4: u32 = 0xC3D2_E1F0;

    let bit_len = (input.len() as u64).wrapping_mul(8);
    let mut padded = Vec::with_capacity((input.len() + 9).div_ceil(64) * 64);
    padded.extend_from_slice(input);
    padded.push(0x80);
    while (padded.len() % 64) != 56 {
        padded.push(0);
    }
    padded.extend_from_slice(&bit_len.to_be_bytes());

    for chunk in padded.chunks_exact(64) {
        let mut w = [0u32; 80];
        for (i, word) in chunk.chunks_exact(4).enumerate() {
            w[i] = u32::from_be_bytes([word[0], word[1], word[2], word[3]]);
        }
        for i in 16..80 {
            w[i] = (w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]).rotate_left(1);
        }

        let (mut a, mut b, mut c, mut d, mut e) = (h0, h1, h2, h3, h4);
        for (i, &word) in w.iter().enumerate() {
            let (f, k) = match i {
                0..=19 => ((b & c) | ((!b) & d), 0x5A82_7999u32),
                20..=39 => (b ^ c ^ d, 0x6ED9_EBA1u32),
                40..=59 => ((b & c) | (b & d) | (c & d), 0x8F1B_BCDCu32),
                _ => (b ^ c ^ d, 0xCA62_C1D6u32),
            };
            let temp = a
                .rotate_left(5)
                .wrapping_add(f)
                .wrapping_add(e)
                .wrapping_add(k)
                .wrapping_add(word);
            e = d;
            d = c;
            c = b.rotate_left(30);
            b = a;
            a = temp;
        }

        h0 = h0.wrapping_add(a);
        h1 = h1.wrapping_add(b);
        h2 = h2.wrapping_add(c);
        h3 = h3.wrapping_add(d);
        h4 = h4.wrapping_add(e);
    }

    format!("{h0:08x}{h1:08x}{h2:08x}{h3:08x}{h4:08x}")
}

fn extract_visitor_data(payload: &Value) -> Option<String> {
    payload
        .pointer("/responseContext/visitorData")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

async fn parse_http_json(response: reqwest::Response) -> PluginResult<Value> {
    let status = response.status();
    if status == reqwest::StatusCode::TOO_MANY_REQUESTS {
        return Err(PluginError::RateLimited);
    }
    if status == reqwest::StatusCode::NOT_FOUND {
        return Err(PluginError::NotFound("upstream resource not found".to_string()));
    }
    if !status.is_success() {
        let text = response.text().await.unwrap_or_default();
        return Err(PluginError::Network(format!(
            "HTTP {status} from InnerTube: {}",
            truncate_error(&text)
        )));
    }

    response
        .json::<Value>()
        .await
        .map_err(|err| PluginError::Network(format!("invalid JSON from InnerTube: {err}")))
}

fn truncate_error(text: &str) -> &str {
    const MAX_LEN: usize = 200;
    if text.len() <= MAX_LEN {
        text
    } else {
        let mut end = MAX_LEN;
        while !text.is_char_boundary(end) {
            end -= 1;
        }
        &text[..end]
    }
}

fn web_remix_context() -> Value {
    json!({
        "client": {
            "clientName": "WEB_REMIX",
            "clientVersion": WEB_REMIX_CLIENT_VERSION,
            "hl": "en",
            "gl": "US"
        }
    })
}

fn build_player_request_body(
    video_id: &str,
    profile: &PlayerClientProfile,
    visitor_data: Option<&str>,
) -> Value {
    // Mirrors yt-dlp `_base.py` INNERTUBE_CONTEXT plus `_generate_player_context`.
    let mut client = serde_json::Map::new();
    client.insert("clientName".into(), json!(profile.name));
    client.insert("clientVersion".into(), json!(profile.version));
    if let Some(make) = &profile.device_make {
        client.insert("deviceMake".into(), json!(make));
    }
    if let Some(model) = &profile.device_model {
        client.insert("deviceModel".into(), json!(model));
    }
    if let Some(sdk) = profile.android_sdk_version {
        client.insert("androidSdkVersion".into(), json!(sdk));
    }
    client.insert("userAgent".into(), json!(profile.user_agent));
    if !profile.os_name.is_empty() {
        client.insert("osName".into(), json!(profile.os_name));
    }
    if !profile.os_version.is_empty() {
        client.insert("osVersion".into(), json!(profile.os_version));
    }
    client.insert("timeZone".into(), json!("UTC"));
    client.insert("utcOffsetMinutes".into(), json!(0));
    if let Some(vd) = visitor_data.map(str::trim).filter(|s| !s.is_empty()) {
        client.insert("visitorData".into(), json!(vd));
    }

    let mut body = json!({
        "context": { "client": Value::Object(client) },
        "videoId": video_id,
        "playbackContext": {
            "contentPlaybackContext": { "html5Preference": "HTML5_PREF_WANTS" }
        },
        "contentCheckOk": true,
        "racyCheckOk": true
    });
    if let Some(params) = profile.params.as_deref().map(str::trim).filter(|p| !p.is_empty()) {
        body["params"] = json!(params);
    }
    body
}

pub(crate) fn search_params(search_type: SearchType) -> &'static str {
    match search_type {
        SearchType::All => "",
        SearchType::Track => "EgWKAQIIAWoMEAMQBBAJEAoQBRAV",
        SearchType::Video => "EgWKAQIQAWoMEAMQBBAJEAoQBRAV",
        SearchType::Album => "EgWKAQIYAWoMEAMQBBAJEAoQBRAV",
        SearchType::Artist => "EgWKAQIgAWoMEAMQBBAJEAoQBRAV",
        SearchType::Playlist => "EgWKAQIoAWoMEAMQBBAJEAoQBRAV",
    }
}

pub(crate) fn normalize_playlist_browse_id(playlist_id: &str) -> String {
    let trimmed = playlist_id.trim();
    if trimmed.starts_with("VL") {
        trimmed.to_string()
    } else {
        format!("VL{trimmed}")
    }
}

/// Parses `"MM:SS"` or `"HH:MM:SS"` duration strings into milliseconds.
pub(crate) fn parse_duration_ms(raw: &str) -> Option<u64> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }

    let parts: Vec<&str> = trimmed.split(':').collect();
    if parts.len() != 2 && parts.len() != 3 {
        return None;
    }

    let mut nums = Vec::with_capacity(parts.len());
    for part in parts {
        if part.is_empty() || !part.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        nums.push(part.parse::<u64>().ok()?);
    }

    match nums.as_slice() {
        [minutes, seconds] if *seconds < 60 => {
            minutes.checked_mul(60)?.checked_add(*seconds)?.checked_mul(1000)
        }
        [hours, minutes, seconds] if *minutes < 60 && *seconds < 60 => hours
            .checked_mul(3600)?
            .checked_add(minutes.checked_mul(60)?)?
            .checked_add(*seconds)?
            .checked_mul(1000),
        _ => None,
    }
}

/// Extracts the `expire` Unix timestamp query parameter from a Google/YouTube media URL.
pub(crate) fn extract_expire_timestamp(stream_url: &str) -> Option<i64> {
    let parsed = Url::parse(stream_url).ok()?;
    parsed
        .query_pairs()
        .find(|(key, _)| key == "expire")
        .and_then(|(_, val)| val.parse::<i64>().ok())
}

fn bps_to_kbps(bitrate_bps: u32) -> u32 {
    if bitrate_bps == 0 {
        0
    } else {
        ((bitrate_bps as u64 + 500) / 1000).max(1) as u32
    }
}

/// Extracts direct-URL audio-only formats from `streamingData.adaptiveFormats`,
/// skipping formats that only carry `signatureCipher` / `cipher`.
pub(crate) fn extract_adaptive_audio_formats(payload: &Value) -> Vec<AdaptiveAudioFormat> {
    let Some(formats) = payload
        .pointer("/streamingData/adaptiveFormats")
        .and_then(Value::as_array)
    else {
        return Vec::new();
    };

    formats
        .iter()
        .filter_map(|entry| {
            let mime_type = entry.get("mimeType").and_then(Value::as_str)?.trim();
            if !mime_type.to_ascii_lowercase().starts_with("audio/") {
                return None;
            }
            let url = entry
                .get("url")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|u| !u.is_empty())?;

            let bitrate_bps = entry
                .get("bitrate")
                .and_then(Value::as_u64)
                .or_else(|| entry.get("averageBitrate").and_then(Value::as_u64))
                .unwrap_or(0)
                .min(u32::MAX as u64) as u32;

            Some(AdaptiveAudioFormat {
                url: url.to_string(),
                mime_type: mime_type.to_string(),
                bitrate_bps,
            })
        })
        .collect()
}

fn codec_preference_rank(mime_type: &str) -> u8 {
    let lower = mime_type.to_ascii_lowercase();
    if lower.starts_with("audio/mp4") || lower.starts_with("audio/webm") {
        1
    } else {
        0
    }
}

/// Selects the best audio format for the requested [`StreamQuality`] tier.
pub(crate) fn select_best_audio_format(
    formats: &[AdaptiveAudioFormat],
    quality: StreamQuality,
) -> Option<&AdaptiveAudioFormat> {
    if formats.is_empty() {
        return None;
    }

    match quality {
        StreamQuality::Low => {
            let within_cap = formats
                .iter()
                .filter(|f| f.bitrate_bps > 0 && f.bitrate_bps <= LOW_QUALITY_CAP_BPS)
                .max_by_key(|f| (f.bitrate_bps, codec_preference_rank(&f.mime_type)));
            within_cap.or_else(|| {
                formats.iter().min_by_key(|f| {
                    let missing_penalty = u8::from(f.bitrate_bps == 0);
                    (
                        missing_penalty,
                        f.bitrate_bps,
                        std::cmp::Reverse(codec_preference_rank(&f.mime_type)),
                    )
                })
            })
        }
        StreamQuality::Medium => {
            let within_cap = formats
                .iter()
                .filter(|f| f.bitrate_bps > 0 && f.bitrate_bps <= MEDIUM_QUALITY_CAP_BPS)
                .max_by_key(|f| (f.bitrate_bps, codec_preference_rank(&f.mime_type)));
            within_cap.or_else(|| {
                formats.iter().min_by_key(|f| {
                    let missing_penalty = u8::from(f.bitrate_bps == 0);
                    (
                        missing_penalty,
                        f.bitrate_bps.abs_diff(MEDIUM_QUALITY_CAP_BPS),
                        std::cmp::Reverse(codec_preference_rank(&f.mime_type)),
                    )
                })
            })
        }
        StreamQuality::High => formats
            .iter()
            .max_by_key(|f| (f.bitrate_bps, codec_preference_rank(&f.mime_type))),
    }
}

/// Extracts direct-URL `video/mp4` candidates from `streamingData.adaptiveFormats` and `streamingData.formats`.
pub(crate) fn extract_video_formats(
    payload: &Value,
) -> (Vec<VideoFormatCandidate>, Vec<VideoFormatCandidate>) {
    let parse_list = |pointer: &str| -> Vec<VideoFormatCandidate> {
        let Some(entries) = payload.pointer(pointer).and_then(Value::as_array) else {
            return Vec::new();
        };
        entries
            .iter()
            .filter_map(|entry| {
                let mime_type = entry.get("mimeType").and_then(Value::as_str)?.trim();
                if !mime_type.to_ascii_lowercase().starts_with("video/mp4") {
                    return None;
                }
                let url = entry
                    .get("url")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|u| !u.is_empty())?;
                let width = entry
                    .get("width")
                    .and_then(Value::as_u64)
                    .and_then(|v| u32::try_from(v).ok());
                let height = entry
                    .get("height")
                    .and_then(Value::as_u64)
                    .and_then(|v| u32::try_from(v).ok());
                let bitrate_bps = entry
                    .get("bitrate")
                    .and_then(Value::as_u64)
                    .or_else(|| entry.get("averageBitrate").and_then(Value::as_u64))
                    .unwrap_or(0)
                    .min(u32::MAX as u64) as u32;
                let itag = entry.get("itag").and_then(Value::as_u64);
                Some(VideoFormatCandidate {
                    url: url.to_string(),
                    mime_type: mime_type.to_string(),
                    width,
                    height,
                    bitrate_bps,
                    itag,
                })
            })
            .collect()
    };

    (
        parse_list("/streamingData/adaptiveFormats"),
        parse_list("/streamingData/formats"),
    )
}

fn is_avc1_mime(mime_type: &str) -> bool {
    mime_type.to_ascii_lowercase().contains("avc1")
}

/// Picks the best H.264 MP4 stream (`avc1`, `<= 720p` highest resolution), falling back to
/// progressive `formats` (`itag 22` / `18`) or remaining `video/mp4` entries.
pub(crate) fn select_best_video_format<'a>(
    adaptive: &'a [VideoFormatCandidate],
    progressive: &'a [VideoFormatCandidate],
) -> Option<&'a VideoFormatCandidate> {
    let mp4_adaptive = adaptive
        .iter()
        .filter(|f| f.mime_type.to_ascii_lowercase().starts_with("video/mp4"));

    // 1. Prefer H.264 (avc1) adaptive MP4 <= 720p, highest resolution
    if let Some(best) = mp4_adaptive
        .clone()
        .filter(|f| is_avc1_mime(&f.mime_type) && f.height.is_some_and(|h| h <= 720))
        .max_by_key(|f| (f.height.unwrap_or(0), f.width.unwrap_or(0), f.bitrate_bps))
    {
        return Some(best);
    }

    // 2. Fallback to progressive formats (itag 22 = 720p, itag 18 = 360p)
    let mp4_progressive = progressive
        .iter()
        .filter(|f| f.mime_type.to_ascii_lowercase().starts_with("video/mp4"));
    if let Some(best_prog) = mp4_progressive
        .clone()
        .filter(|f| matches!(f.itag, Some(18) | Some(22)) || is_avc1_mime(&f.mime_type))
        .max_by_key(|f| {
            let preferred_itag = u8::from(matches!(f.itag, Some(18) | Some(22)));
            let under_720 = u8::from(f.height.is_some_and(|h| h <= 720));
            (
                preferred_itag,
                under_720,
                f.height.unwrap_or(0),
                f.bitrate_bps,
            )
        })
    {
        return Some(best_prog);
    }

    // 3. Any adaptive avc1 (>720p if no <=720p or progressive available), preferring smallest >720p
    if let Some(best_hi_avc) = mp4_adaptive
        .clone()
        .filter(|f| is_avc1_mime(&f.mime_type))
        .min_by_key(|f| (f.height.unwrap_or(u32::MAX), std::cmp::Reverse(f.bitrate_bps)))
    {
        return Some(best_hi_avc);
    }

    // 4. Any remaining video/mp4 (e.g. progressive without avc1 tag, or non-avc1 adaptive <=720p)
    mp4_progressive
        .max_by_key(|f| (f.height.unwrap_or(0), f.bitrate_bps))
        .or_else(|| {
            mp4_adaptive
                .filter(|f| f.height.is_some_and(|h| h <= 720))
                .max_by_key(|f| (f.height.unwrap_or(0), f.bitrate_bps))
        })
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
async fn run_ytdlp_json(
    watch_url: String,
    format_selector: &str,
    cookie: Option<&str>,
) -> PluginResult<String> {
    let mut args = vec![
        "-f".to_string(),
        format_selector.to_string(),
        "-j".to_string(),
        "--no-playlist".to_string(),
        "--no-update".to_string(),
        "--no-warnings".to_string(),
    ];

    let cookie_path = cookie
        .map(str::trim)
        .filter(|c| !c.is_empty())
        .and_then(|raw| write_desktop_netscape_cookies(raw).ok());

    if let Some(ref path) = cookie_path {
        args.push("--cookies".to_string());
        args.push(path.to_string_lossy().into_owned());
    }
    args.push(watch_url);

    let mut ytdlp_cmd = tokio::process::Command::new("yt-dlp");
    ytdlp_cmd.kill_on_drop(true);
    for var in [
        "LD_LIBRARY_PATH",
        "LD_PRELOAD",
        "APPIMAGE",
        "APPDIR",
        "GST_PLUGIN_PATH",
        "GST_PLUGIN_SYSTEM_PATH",
        "GST_PLUGIN_SCANNER",
        "PYTHONHOME",
        "PYTHONPATH",
    ] {
        ytdlp_cmd.env_remove(var);
    }
    if let Ok(orig_ld) = std::env::var("APPIMAGE_ORIG_LD_LIBRARY_PATH") {
        let trimmed = orig_ld.trim();
        if !trimmed.is_empty() {
            ytdlp_cmd.env("LD_LIBRARY_PATH", trimmed);
        }
    }
    let output = ytdlp_cmd.args(&args).output().await;

    if let Some(ref path) = cookie_path {
        let _ = std::fs::remove_file(path);
    }

    let output = output
        .map_err(|err| {
            if err.kind() == std::io::ErrorKind::NotFound {
                PluginError::NotFound(YTDLP_MISSING_MSG.to_string())
            } else {
                PluginError::Internal(format!("failed to invoke yt-dlp: {err}"))
            }
        })?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(PluginError::Network(format!(
            "yt-dlp exited with {}: {}",
            output.status,
            truncate_error(stderr.trim())
        )));
    }

    String::from_utf8(output.stdout)
        .map_err(|err| PluginError::Internal(format!("invalid UTF-8 from yt-dlp: {err}")))
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
async fn resolve_via_ytdlp(video_id: &str, cookie: Option<&str>) -> PluginResult<AudioStream> {
    let watch_url = format!("https://music.youtube.com/watch?v={video_id}");
    let stdout = run_ytdlp_json(
        watch_url,
        "bestaudio[ext=m4a]/bestaudio[acodec^=mp4a]/bestaudio/best",
        cookie,
    )
    .await?;
    parse_ytdlp_json(video_id, &stdout)
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
async fn resolve_video_via_ytdlp(video_id: &str, cookie: Option<&str>) -> PluginResult<VideoStream> {
    let watch_url = format!("https://www.youtube.com/watch?v={video_id}");
    let stdout = run_ytdlp_json(
        watch_url,
        "bestvideo[ext=mp4][vcodec^=avc1][height<=720]/best[ext=mp4][vcodec^=avc1][height<=720]/bestvideo[ext=mp4][height<=720]/best[ext=mp4][height<=720]/best[ext=mp4]",
        cookie,
    )
    .await?;
    parse_ytdlp_video_json(video_id, &stdout)
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn write_desktop_netscape_cookies(raw_cookie: &str) -> std::io::Result<std::path::PathBuf> {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let path = std::env::temp_dir().join(format!("agmusic_ytdlp_{}_{nanos}.txt", std::process::id()));
    let mut body = String::from("# Netscape HTTP Cookie File\n");
    for part in raw_cookie.split(';') {
        let Some((name, value)) = part.trim().split_once('=') else {
            continue;
        };
        let key = name.trim();
        let val = value.trim();
        if key.is_empty() || val.is_empty() {
            continue;
        }
        body.push_str(&format!(".youtube.com\tTRUE\t/\tTRUE\t0\t{key}\t{val}\n"));
        body.push_str(&format!(".music.youtube.com\tTRUE\t/\tTRUE\t0\t{key}\t{val}\n"));
    }
    std::fs::write(&path, body)?;
    Ok(path)
}

#[cfg(any(test, not(any(target_os = "android", target_os = "ios"))))]
pub(crate) fn parse_ytdlp_json(video_id: &str, raw_json: &str) -> PluginResult<AudioStream> {
    let first_line = raw_json
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .ok_or_else(|| PluginError::NotFound("yt-dlp returned empty output".to_string()))?;

    let info: Value = serde_json::from_str(first_line)
        .map_err(|err| PluginError::Internal(format!("invalid yt-dlp JSON: {err}")))?;

    let url = info
        .get("url")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|u| !u.is_empty())
        .ok_or_else(|| PluginError::NotFound(format!("yt-dlp output missing stream url for `{video_id}`")))?
        .to_string();

    let ext = info.get("ext").and_then(Value::as_str).unwrap_or("");
    let acodec = info.get("acodec").and_then(Value::as_str).unwrap_or("");
    let mime_type = mime_type_from_ytdlp(ext, acodec);

    let bitrate = info
        .get("abr")
        .and_then(Value::as_f64)
        .or_else(|| info.get("tbr").and_then(Value::as_f64))
        .map(|kbps| kbps.round().max(0.0) as u32)
        .unwrap_or(128);

    let headers = info
        .get("http_headers")
        .and_then(Value::as_object)
        .map(|obj| {
            obj.iter()
                .filter_map(|(k, v)| v.as_str().map(|s| (k.clone(), s.to_string())))
                .collect::<HashMap<String, String>>()
        })
        .filter(|map| !map.is_empty());

    let expires_at = extract_expire_timestamp(&url)
        .or_else(|| Some(Utc::now().timestamp() + DEFAULT_STREAM_TTL_SECONDS));

    Ok(AudioStream {
        url,
        mime_type,
        bitrate,
        expires_at,
        headers,
        resolver_plugin_id: PLUGIN_ID.to_string(),
        resolved_track_id: Some(video_id.to_string()),
    })
}

#[cfg(any(test, not(any(target_os = "android", target_os = "ios"))))]
pub(crate) fn parse_ytdlp_video_json(video_id: &str, raw_json: &str) -> PluginResult<VideoStream> {
    let first_line = raw_json
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .ok_or_else(|| PluginError::NotFound("yt-dlp returned empty output".to_string()))?;

    let info: Value = serde_json::from_str(first_line)
        .map_err(|err| PluginError::Internal(format!("invalid yt-dlp JSON: {err}")))?;

    let url = info
        .get("url")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|u| !u.is_empty())
        .ok_or_else(|| {
            PluginError::NotFound(format!("yt-dlp output missing video url for `{video_id}`"))
        })?
        .to_string();

    let vcodec = info.get("vcodec").and_then(Value::as_str).unwrap_or("");
    let mime_type = if vcodec.to_ascii_lowercase().starts_with("avc1") {
        format!("video/mp4; codecs=\"{vcodec}\"")
    } else {
        "video/mp4".to_string()
    };

    let width = info
        .get("width")
        .and_then(Value::as_u64)
        .and_then(|v| u32::try_from(v).ok());
    let height = info
        .get("height")
        .and_then(Value::as_u64)
        .and_then(|v| u32::try_from(v).ok());

    let headers = info
        .get("http_headers")
        .and_then(Value::as_object)
        .map(|obj| {
            obj.iter()
                .filter_map(|(k, v)| v.as_str().map(|s| (k.clone(), s.to_string())))
                .collect::<HashMap<String, String>>()
        })
        .unwrap_or_default();

    Ok(VideoStream {
        url,
        mime_type,
        width,
        height,
        headers,
    })
}

#[cfg(any(test, not(any(target_os = "android", target_os = "ios"))))]
fn mime_type_from_ytdlp(ext: &str, acodec: &str) -> String {
    let ext_lower = ext.to_ascii_lowercase();
    let acodec_lower = acodec.to_ascii_lowercase();
    if ext_lower == "webm" || acodec_lower.contains("opus") {
        "audio/webm; codecs=\"opus\"".to_string()
    } else if ext_lower == "m4a" || ext_lower == "mp4" || acodec_lower.contains("mp4a") {
        "audio/mp4; codecs=\"mp4a.40.2\"".to_string()
    } else if !ext_lower.is_empty() {
        format!("audio/{ext_lower}")
    } else {
        "audio/webm".to_string()
    }
}

// ---------------------------------------------------------------------------
// InnerTube JSON catalog parsers (search, home feed, playlist tracks)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ParsedKind {
    Track,
    Album,
    Artist,
    Playlist,
}

enum ParsedItem {
    Track(Track),
    Album(Album),
    Artist(Artist),
    Playlist(Playlist),
}

struct ShelfNode<'a> {
    title: String,
    items: &'a [Value],
}

/// Parses an InnerTube `search` response into a [`SearchResult`].
pub(crate) fn parse_search_response(payload: &Value, search_type: SearchType) -> SearchResult {
    let expected = match search_type {
        SearchType::All => None,
        SearchType::Track | SearchType::Video => Some(ParsedKind::Track),
        SearchType::Album => Some(ParsedKind::Album),
        SearchType::Artist => Some(ParsedKind::Artist),
        SearchType::Playlist => Some(ParsedKind::Playlist),
    };

    let mut result = SearchResult::default();
    if search_type == SearchType::All {
        let mut cards = Vec::new();
        collect_card_shelves(payload, &mut cards);
        for card in cards {
            if let Some(parsed) = parse_card_shelf(card) {
                push_search_item(&mut result, search_type, parsed);
            }
        }
    }

    let mut shelves = Vec::new();
    collect_shelves(payload, &mut shelves);

    for shelf in shelves {
        for item in shelf.items {
            if let Some(parsed) = parse_shelf_item(item, expected) {
                push_search_item(&mut result, search_type, parsed);
            }
        }
    }

    result
}

fn push_search_item(result: &mut SearchResult, search_type: SearchType, parsed: ParsedItem) {
    match (search_type, parsed) {
        (SearchType::Track | SearchType::Video | SearchType::All, ParsedItem::Track(t)) => {
            result.tracks.push(t);
        }
        (SearchType::Album | SearchType::All, ParsedItem::Album(a)) => {
            result.albums.push(a);
        }
        (SearchType::Artist | SearchType::All, ParsedItem::Artist(a)) => {
            result.artists.push(a);
        }
        (SearchType::Playlist | SearchType::All, ParsedItem::Playlist(p)) => {
            result.playlists.push(p);
        }
        _ => {}
    }
}

/// Merges and deduplicates concurrent `Songs`, `Videos`, and unfiltered `WEB_REMIX` search results.
pub(crate) fn merge_all_search_results(
    songs: SearchResult,
    videos: SearchResult,
    unfiltered: SearchResult,
) -> SearchResult {
    let mut merged = SearchResult::default();
    let mut seen_tracks = HashMap::<String, usize>::new();

    let max_len = songs.tracks.len().max(videos.tracks.len());
    let mut interleaved = Vec::with_capacity(
        songs.tracks.len() + videos.tracks.len() + unfiltered.tracks.len(),
    );
    for i in 0..max_len {
        if let Some(song) = songs.tracks.get(i) {
            interleaved.push(song.clone());
        }
        if let Some(video) = videos.tracks.get(i) {
            interleaved.push(video.clone());
        }
    }
    interleaved.extend(unfiltered.tracks);

    for track in interleaved {
        if let Some(&idx) = seen_tracks.get(&track.id) {
            enrich_track(&mut merged.tracks[idx], track);
        } else {
            seen_tracks.insert(track.id.clone(), merged.tracks.len());
            merged.tracks.push(track);
        }
    }

    dedup_by_id(
        &mut merged.albums,
        unfiltered
            .albums
            .into_iter()
            .chain(songs.albums)
            .chain(videos.albums),
        |a| &a.id,
    );
    dedup_by_id(
        &mut merged.artists,
        unfiltered
            .artists
            .into_iter()
            .chain(songs.artists)
            .chain(videos.artists),
        |a| &a.id,
    );
    dedup_by_id(
        &mut merged.playlists,
        unfiltered
            .playlists
            .into_iter()
            .chain(songs.playlists)
            .chain(videos.playlists),
        |p| &p.id,
    );

    merged
}

fn append_unique_tracks(target: &mut Vec<Track>, extra: Vec<Track>) {
    let mut seen: HashSet<String> = target.iter().map(|t| t.id.clone()).collect();
    for track in extra {
        if seen.insert(track.id.clone()) {
            target.push(track);
        }
    }
}

fn enrich_track(existing: &mut Track, incoming: Track) {
    if existing.artists.is_empty() && !incoming.artists.is_empty() {
        existing.artists = incoming.artists;
    }
    if existing.album.is_none() {
        existing.album = incoming.album;
    }
    if existing.album_id.is_none() {
        existing.album_id = incoming.album_id;
    }
    if existing.duration_ms == 0 && incoming.duration_ms > 0 {
        existing.duration_ms = incoming.duration_ms;
    }
    if existing.artwork_url.is_none() {
        existing.artwork_url = incoming.artwork_url;
    }
    if existing.explicit.is_none() {
        existing.explicit = incoming.explicit;
    }
}

fn dedup_by_id<T, I, F>(out: &mut Vec<T>, iter: I, id_fn: F)
where
    I: IntoIterator<Item = T>,
    F: Fn(&T) -> &str,
{
    let mut seen = HashSet::new();
    for item in iter {
        if seen.insert(id_fn(&item).to_string()) {
            out.push(item);
        }
    }
}

/// Parses an InnerTube `browse` (`FEmusic_home`) response into [`FeedSection`] items.
pub(crate) fn parse_home_feed_response(payload: &Value) -> Vec<FeedSection> {
    let mut shelves = Vec::new();
    collect_shelves(payload, &mut shelves);

    let mut sections = Vec::new();
    for (idx, shelf) in shelves.into_iter().enumerate() {
        let title = if shelf.title.is_empty() {
            format!("Recommended {}", idx + 1)
        } else {
            shelf.title
        };
        let mut section = FeedSection {
            id: format!("ytmusic-feed-{idx}-{}", slugify(&title)),
            title,
            tracks: Vec::new(),
            albums: Vec::new(),
            playlists: Vec::new(),
        };

        for item in shelf.items {
            match parse_shelf_item(item, None) {
                Some(ParsedItem::Track(t)) => section.tracks.push(t),
                Some(ParsedItem::Album(a)) => section.albums.push(a),
                Some(ParsedItem::Playlist(p)) => section.playlists.push(p),
                Some(ParsedItem::Artist(_)) | None => {}
            }
        }

        if !section.tracks.is_empty()
            || !section.albums.is_empty()
            || !section.playlists.is_empty()
        {
            sections.push(section);
        }
    }

    sections
}

/// Parses an InnerTube `browse` (`VL...` or continuation) playlist response into [`Track`] items.
pub(crate) fn parse_playlist_tracks_response(payload: &Value) -> Vec<Track> {
    let mut shelves = Vec::new();
    collect_shelves(payload, &mut shelves);

    let mut tracks = Vec::new();
    for shelf in shelves {
        for item in shelf.items {
            if let Some(ParsedItem::Track(track)) = parse_shelf_item(item, Some(ParsedKind::Track))
            {
                tracks.push(track);
            }
        }
    }
    tracks
}

/// Parses an InnerTube `browse` (`FEmusic_liked_playlists` or continuation) response into [`Playlist`] items.
pub(crate) fn parse_user_playlists_response(payload: &Value) -> Vec<Playlist> {
    let mut shelves = Vec::new();
    collect_shelves(payload, &mut shelves);

    let mut playlists = Vec::new();
    let mut seen = HashSet::new();

    for shelf in shelves {
        for item in shelf.items {
            if let Some(ParsedItem::Playlist(mut pl)) =
                parse_shelf_item(item, Some(ParsedKind::Playlist))
            {
                let normalized_id = strip_playlist_browse_prefix(&pl.id);
                if normalized_id.is_empty()
                    || normalized_id.starts_with("FE")
                    || normalized_id.starts_with("MP")
                    || normalized_id == "SE"
                    || pl.title.eq_ignore_ascii_case("New playlist")
                {
                    continue;
                }
                pl.id = normalized_id;
                if seen.insert(pl.id.clone()) {
                    playlists.push(pl);
                }
            }
        }
    }

    playlists
}

fn strip_playlist_browse_prefix(id: &str) -> String {
    let trimmed = id.trim();
    if let Some(rest) = trimmed.strip_prefix("VL") {
        if !rest.is_empty() {
            return rest.to_string();
        }
    }
    trimmed.to_string()
}

/// Extracts the first InnerTube continuation token (`nextContinuationData` or `continuationCommand`) from `payload`.
pub(crate) fn extract_continuation_token(node: &Value) -> Option<String> {
    match node {
        Value::Object(obj) => {
            if let Some(tok) = node
                .pointer("/nextContinuationData/continuation")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                return Some(tok.to_string());
            }
            if let Some(tok) = node
                .pointer("/continuationEndpoint/continuationCommand/token")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                return Some(tok.to_string());
            }
            for val in obj.values() {
                if let Some(tok) = extract_continuation_token(val) {
                    return Some(tok);
                }
            }
            None
        }
        Value::Array(arr) => {
            for elem in arr {
                if let Some(tok) = extract_continuation_token(elem) {
                    return Some(tok);
                }
            }
            None
        }
        _ => None,
    }
}

/// Parses an InnerTube `browse` album response into an [`AlbumDetail`].
pub(crate) fn parse_album_detail_response(
    album_id: &str,
    payload: &Value,
) -> PluginResult<AlbumDetail> {
    let header = payload
        .pointer("/header/musicDetailHeaderRenderer")
        .or_else(|| find_object_by_key(payload, "musicResponsiveHeaderRenderer"))
        .or_else(|| payload.pointer("/header/musicVisualHeaderRenderer"));

    let mut title = String::new();
    let mut artwork_url = None;
    let mut artists = Vec::new();
    let mut release_year = None;
    let mut track_count = None;

    if let Some(hdr) = header {
        title = hdr.get("title").map(extract_runs_text).unwrap_or_default();
        artwork_url = extract_best_thumbnail(hdr);

        let mut runs = hdr.get("subtitle").map(extract_runs).unwrap_or_default();
        if let Some(second) = hdr.get("secondSubtitle") {
            let mut second_runs = extract_runs(second);
            if !second_runs.is_empty() {
                runs.push(TextRun {
                    text: " • ".to_string(),
                    browse_id: None,
                    page_type: None,
                    video_id: None,
                });
                runs.append(&mut second_runs);
            }
        }
        let sub_info = parse_subtitle_runs(&runs);
        artists = sub_info.artists;
        release_year = sub_info.release_year;
        track_count = sub_info.track_count;

        if artists.is_empty() {
            if let Some(strapline) = hdr.get("straplineTextOne") {
                let strap_runs = extract_runs(strapline);
                let strap_info = parse_subtitle_runs(&strap_runs);
                if !strap_info.artists.is_empty() {
                    artists = strap_info.artists;
                } else if let Some(first) = strap_info.plain_segments.first() {
                    artists = split_artist_names(first);
                }
            }
        }
        if artists.is_empty() {
            if let Some(first) = sub_info.plain_segments.first() {
                artists = split_artist_names(first);
            }
        }
    }

    let mut shelves = Vec::new();
    collect_shelves(payload, &mut shelves);

    let mut tracks = Vec::new();
    for shelf in shelves {
        for item in shelf.items {
            if let Some(ParsedItem::Track(mut track)) =
                parse_shelf_item(item, Some(ParsedKind::Track))
            {
                if track.album.is_none() && !title.is_empty() {
                    track.album = Some(title.clone());
                }
                if track.album_id.is_none() {
                    track.album_id = Some(album_id.to_string());
                }
                if track.artwork_url.is_none() {
                    track.artwork_url = artwork_url.clone();
                }
                if track.artists.is_empty() && !artists.is_empty() {
                    track.artists = artists.clone();
                }
                tracks.push(track);
            }
        }
    }

    if title.is_empty() && tracks.is_empty() {
        return Err(PluginError::NotFound(format!(
            "album `{album_id}` not found"
        )));
    }

    let album = Album {
        id: album_id.to_string(),
        plugin_id: PLUGIN_ID.to_string(),
        title,
        artists,
        artwork_url,
        release_year,
        track_count: track_count.or_else(|| (!tracks.is_empty()).then_some(tracks.len() as u32)),
    };

    Ok(AlbumDetail { album, tracks })
}

/// Parses an InnerTube `browse` artist response into an [`ArtistDetail`].
pub(crate) fn parse_artist_detail_response(
    artist_id: &str,
    payload: &Value,
) -> PluginResult<ArtistDetail> {
    let header = payload
        .pointer("/header/musicImmersiveHeaderRenderer")
        .or_else(|| payload.pointer("/header/musicVisualHeaderRenderer"))
        .or_else(|| payload.pointer("/header/musicDetailHeaderRenderer"))
        .or_else(|| find_object_by_key(payload, "musicResponsiveHeaderRenderer"));

    let name = header
        .and_then(|hdr| hdr.get("title"))
        .map(extract_runs_text)
        .unwrap_or_default();
    let artwork_url = header.and_then(extract_best_thumbnail);

    let mut shelves = Vec::new();
    collect_shelves(payload, &mut shelves);

    let mut top_tracks = Vec::new();
    let mut albums = Vec::new();
    let mut singles = Vec::new();

    for shelf in shelves {
        let lower_title = shelf.title.trim().to_ascii_lowercase();
        if lower_title.contains("song") {
            for item in shelf.items {
                if let Some(ParsedItem::Track(mut track)) =
                    parse_shelf_item(item, Some(ParsedKind::Track))
                {
                    if track.artists.is_empty() && !name.is_empty() {
                        track.artists.push(name.clone());
                    }
                    top_tracks.push(track);
                }
            }
        } else if lower_title == "albums" {
            for item in shelf.items {
                if let Some(ParsedItem::Album(mut album)) =
                    parse_shelf_item(item, Some(ParsedKind::Album))
                {
                    if album.artists.is_empty() && !name.is_empty() {
                        album.artists.push(name.clone());
                    }
                    albums.push(album);
                }
            }
        } else if lower_title.contains("single") || lower_title == "eps" || lower_title.contains(" ep") {
            for item in shelf.items {
                if let Some(ParsedItem::Album(mut single)) =
                    parse_shelf_item(item, Some(ParsedKind::Album))
                {
                    if single.artists.is_empty() && !name.is_empty() {
                        single.artists.push(name.clone());
                    }
                    singles.push(single);
                }
            }
        }
    }

    if name.is_empty() && top_tracks.is_empty() && albums.is_empty() && singles.is_empty() {
        return Err(PluginError::NotFound(format!(
            "artist `{artist_id}` not found"
        )));
    }

    Ok(ArtistDetail {
        artist: Artist {
            id: artist_id.to_string(),
            plugin_id: PLUGIN_ID.to_string(),
            name,
            artwork_url,
            followers: None,
        },
        top_tracks,
        albums,
        singles,
    })
}

/// Parses an InnerTube `music/get_search_suggestions` response into suggestion strings.
pub(crate) fn parse_search_suggestions_response(payload: &Value) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    collect_suggestions(payload, &mut out, &mut seen);
    out
}

fn collect_suggestions(node: &Value, out: &mut Vec<String>, seen: &mut HashSet<String>) {
    match node {
        Value::Object(obj) => {
            for key in ["searchSuggestionRenderer", "historySuggestionRenderer"] {
                if let Some(renderer) = obj.get(key) {
                    if let Some(suggestion_node) = renderer.get("suggestion") {
                        let text = extract_runs_text(suggestion_node);
                        if !text.is_empty() && seen.insert(text.clone()) {
                            out.push(text);
                        }
                    }
                }
            }
            for val in obj.values() {
                collect_suggestions(val, out, seen);
            }
        }
        Value::Array(arr) => {
            for elem in arr {
                collect_suggestions(elem, out, seen);
            }
        }
        _ => {}
    }
}

/// Parses an InnerTube `next` response into related [`Track`] items, excluding `exclude_video_id`.
pub(crate) fn parse_related_tracks_response(
    payload: &Value,
    exclude_video_id: &str,
) -> Vec<Track> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    collect_playlist_panel_tracks(payload, exclude_video_id, &mut out, &mut seen);
    out
}

fn collect_playlist_panel_tracks(
    node: &Value,
    exclude_video_id: &str,
    out: &mut Vec<Track>,
    seen: &mut HashSet<String>,
) {
    match node {
        Value::Object(obj) => {
            if let Some(renderer) = obj.get("playlistPanelVideoRenderer") {
                if let Some(track) = parse_playlist_panel_video(renderer) {
                    if track.id != exclude_video_id && seen.insert(track.id.clone()) {
                        out.push(track);
                    }
                }
                return;
            }
            for val in obj.values() {
                collect_playlist_panel_tracks(val, exclude_video_id, out, seen);
            }
        }
        Value::Array(arr) => {
            for elem in arr {
                collect_playlist_panel_tracks(elem, exclude_video_id, out, seen);
            }
        }
        _ => {}
    }
}

fn parse_playlist_panel_video(renderer: &Value) -> Option<Track> {
    let id = renderer
        .get("videoId")
        .and_then(Value::as_str)
        .or_else(|| renderer.pointer("/navigationEndpoint/watchEndpoint/videoId").and_then(Value::as_str))
        .map(str::trim)
        .filter(|s| !s.is_empty())?
        .to_string();

    let title = renderer.get("title").map(extract_runs_text)?;
    if title.is_empty() {
        return None;
    }

    let byline_runs = renderer
        .get("longBylineText")
        .or_else(|| renderer.get("shortBylineText"))
        .map(extract_runs)
        .unwrap_or_default();
    let mut subtitle = parse_subtitle_runs(&byline_runs);
    if subtitle.artists.is_empty() {
        if let Some(first) = subtitle.plain_segments.first() {
            subtitle.artists = split_artist_names(first);
        } else if let Some(owner) = subtitle.owner.take() {
            subtitle.artists.push(owner);
        }
    }

    let duration_ms = renderer
        .get("lengthText")
        .map(extract_runs_text)
        .and_then(|s| parse_duration_ms(&s))
        .or(subtitle.duration_ms)
        .unwrap_or(0);

    let artwork_url = extract_best_thumbnail(renderer);
    let explicit = has_explicit_badge(renderer);

    Some(Track {
        id,
        plugin_id: PLUGIN_ID.to_string(),
        title,
        artists: subtitle.artists,
        album: subtitle.album,
        album_id: subtitle.album_id,
        duration_ms,
        isrc: None,
        artwork_url,
        explicit,
    })
}

fn find_object_by_key<'a>(node: &'a Value, target_key: &str) -> Option<&'a Value> {
    match node {
        Value::Object(obj) => {
            if let Some(found) = obj.get(target_key) {
                return Some(found);
            }
            for val in obj.values() {
                if let Some(found) = find_object_by_key(val, target_key) {
                    return Some(found);
                }
            }
            None
        }
        Value::Array(arr) => {
            for elem in arr {
                if let Some(found) = find_object_by_key(elem, target_key) {
                    return Some(found);
                }
            }
            None
        }
        _ => None,
    }
}

fn collect_card_shelves<'a>(node: &'a Value, out: &mut Vec<&'a Value>) {
    match node {
        Value::Object(obj) => {
            if let Some(card) = obj.get("musicCardShelfRenderer") {
                out.push(card);
            }
            for val in obj.values() {
                collect_card_shelves(val, out);
            }
        }
        Value::Array(arr) => {
            for elem in arr {
                collect_card_shelves(elem, out);
            }
        }
        _ => {}
    }
}

fn parse_card_shelf(renderer: &Value) -> Option<ParsedItem> {
    let title_runs = renderer.get("title").map(extract_runs).unwrap_or_default();
    let title = if !title_runs.is_empty() {
        title_runs
            .iter()
            .map(|r| r.text.as_str())
            .collect::<String>()
            .trim()
            .to_string()
    } else {
        renderer.get("title").map(extract_runs_text).unwrap_or_default()
    };
    if title.is_empty() {
        return None;
    }

    let video_id = renderer
        .pointer("/onTap/watchEndpoint/videoId")
        .and_then(Value::as_str)
        .map(str::to_string)
        .or_else(|| title_runs.iter().find_map(|r| r.video_id.clone()));

    let browse_id = renderer
        .pointer("/onTap/browseEndpoint/browseId")
        .and_then(Value::as_str)
        .map(str::to_string)
        .or_else(|| title_runs.iter().find_map(|r| r.browse_id.clone()));

    let page_type = renderer
        .pointer(
            "/onTap/browseEndpoint/browseEndpointContextSupportedConfigs/browseEndpointContextMusicConfig/pageType",
        )
        .and_then(Value::as_str)
        .map(str::to_string)
        .or_else(|| title_runs.iter().find_map(|r| r.page_type.clone()));

    let kind = infer_kind(
        video_id.as_deref(),
        browse_id.as_deref(),
        page_type.as_deref(),
        None,
    )?;

    let subtitle_runs = renderer.get("subtitle").map(extract_runs).unwrap_or_default();
    let subtitle = parse_subtitle_runs(&subtitle_runs);
    let artwork_url = extract_best_thumbnail(renderer);
    let explicit = has_explicit_badge(renderer);

    build_parsed_item(kind, title, video_id, browse_id, subtitle, artwork_url, explicit)
}

fn collect_shelves<'a>(node: &'a Value, out: &mut Vec<ShelfNode<'a>>) {
    let Some(obj) = node.as_object() else {
        if let Some(arr) = node.as_array() {
            for elem in arr {
                collect_shelves(elem, out);
            }
        }
        return;
    };

    if let Some(carousel) = obj.get("musicCarouselShelfRenderer") {
        let title = carousel
            .pointer("/header/musicCarouselShelfBasicHeaderRenderer/title")
            .map(extract_runs_text)
            .unwrap_or_default();
        if let Some(items) = carousel.get("contents").and_then(Value::as_array) {
            out.push(ShelfNode { title, items });
        }
        return;
    }

    if let Some(shelf) = obj.get("musicShelfRenderer") {
        let title = shelf.get("title").map(extract_runs_text).unwrap_or_default();
        if let Some(items) = shelf.get("contents").and_then(Value::as_array) {
            out.push(ShelfNode { title, items });
        }
        return;
    }

    if let Some(playlist_shelf) = obj.get("musicPlaylistShelfRenderer") {
        let title = playlist_shelf
            .get("title")
            .map(extract_runs_text)
            .unwrap_or_default();
        if let Some(items) = playlist_shelf.get("contents").and_then(Value::as_array) {
            out.push(ShelfNode { title, items });
        }
        return;
    }

    if let Some(grid) = obj.get("gridRenderer") {
        let title = grid
            .pointer("/header/gridHeaderRenderer/title")
            .map(extract_runs_text)
            .unwrap_or_default();
        if let Some(items) = grid.get("items").and_then(Value::as_array) {
            out.push(ShelfNode { title, items });
        }
        return;
    }

    if let Some(grid_cont) = obj.get("gridContinuation") {
        if let Some(items) = grid_cont.get("items").and_then(Value::as_array) {
            out.push(ShelfNode {
                title: String::new(),
                items,
            });
        }
        return;
    }

    if let Some(pl_cont) = obj.get("musicPlaylistShelfContinuation") {
        if let Some(items) = pl_cont.get("contents").and_then(Value::as_array) {
            out.push(ShelfNode {
                title: String::new(),
                items,
            });
        }
        return;
    }

    if let Some(shelf_cont) = obj.get("musicShelfContinuation") {
        if let Some(items) = shelf_cont.get("contents").and_then(Value::as_array) {
            out.push(ShelfNode {
                title: String::new(),
                items,
            });
        }
        return;
    }

    if let Some(append) = obj.get("appendContinuationItemsAction") {
        if let Some(items) = append.get("continuationItems").and_then(Value::as_array) {
            out.push(ShelfNode {
                title: String::new(),
                items,
            });
        }
        return;
    }

    for (key, value) in obj {
        if matches!(
            key.as_str(),
            "contents"
                | "tabbedSearchResultsRenderer"
                | "singleColumnBrowseResultsRenderer"
                | "twoColumnBrowseResultsRenderer"
                | "secondaryContents"
                | "tabs"
                | "tabRenderer"
                | "content"
                | "sectionListRenderer"
                | "itemSectionRenderer"
                | "continuationContents"
                | "sectionListContinuation"
                | "itemSectionContinuation"
                | "onResponseReceivedActions"
                | "items"
        ) {
            collect_shelves(value, out);
        }
    }
}

fn parse_shelf_item(item: &Value, expected: Option<ParsedKind>) -> Option<ParsedItem> {
    if let Some(renderer) = item.get("musicResponsiveListItemRenderer") {
        return parse_responsive_list_item(renderer, expected);
    }
    if let Some(renderer) = item.get("musicTwoRowItemRenderer") {
        return parse_two_row_item(renderer, expected);
    }
    None
}

#[derive(Debug, Clone)]
struct TextRun {
    text: String,
    browse_id: Option<String>,
    page_type: Option<String>,
    video_id: Option<String>,
}

fn extract_runs(node: &Value) -> Vec<TextRun> {
    let Some(runs) = node.get("runs").and_then(Value::as_array) else {
        return Vec::new();
    };
    runs.iter()
        .filter_map(|run| {
            let text = run.get("text").and_then(Value::as_str)?.to_string();
            let nav = run.get("navigationEndpoint");
            let browse_id = nav
                .and_then(|n| n.pointer("/browseEndpoint/browseId"))
                .and_then(Value::as_str)
                .map(str::to_string);
            let page_type = nav
                .and_then(|n| {
                    n.pointer(
                        "/browseEndpoint/browseEndpointContextSupportedConfigs/browseEndpointContextMusicConfig/pageType",
                    )
                })
                .and_then(Value::as_str)
                .map(str::to_string);
            let video_id = nav
                .and_then(|n| n.pointer("/watchEndpoint/videoId"))
                .and_then(Value::as_str)
                .map(str::to_string);
            Some(TextRun {
                text,
                browse_id,
                page_type,
                video_id,
            })
        })
        .collect()
}

fn extract_runs_text(node: &Value) -> String {
    let runs = extract_runs(node);
    if !runs.is_empty() {
        return runs.into_iter().map(|r| r.text).collect::<String>().trim().to_string();
    }
    node.get("simpleText")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or_default()
        .to_string()
}

fn extract_best_thumbnail(renderer: &Value) -> Option<String> {
    let thumbnails = renderer
        .pointer("/thumbnail/musicThumbnailRenderer/thumbnail/thumbnails")
        .or_else(|| renderer.pointer("/thumbnail/croppedSquareThumbnailRenderer/thumbnail/thumbnails"))
        .or_else(|| renderer.pointer("/foregroundThumbnail/musicThumbnailRenderer/thumbnail/thumbnails"))
        .or_else(|| renderer.pointer("/thumbnailRenderer/musicThumbnailRenderer/thumbnail/thumbnails"))
        .or_else(|| renderer.pointer("/thumbnail/thumbnails"))
        .or_else(|| renderer.pointer("/thumbnails"))
        .and_then(Value::as_array)?;

    thumbnails
        .iter()
        .enumerate()
        .filter_map(|(idx, thumb)| {
            let url = thumb
                .get("url")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|u| !u.is_empty())?;
            let width = thumb.get("width").and_then(Value::as_u64).unwrap_or(0);
            let height = thumb.get("height").and_then(Value::as_u64).unwrap_or(0);
            Some(((width.saturating_mul(height), idx), url.to_string()))
        })
        .max_by_key(|(score, _)| *score)
        .map(|(_, url)| url)
}

fn has_explicit_badge(renderer: &Value) -> Option<bool> {
    let badge_arrays = [
        renderer.get("badges").and_then(Value::as_array),
        renderer.get("subtitleBadges").and_then(Value::as_array),
    ];

    for badges in badge_arrays.into_iter().flatten() {
        for badge in badges {
            let icon_type = badge
                .pointer("/musicInlineBadgeRenderer/icon/iconType")
                .and_then(Value::as_str);
            if icon_type == Some("MUSIC_EXPLICIT_BADGE") {
                return Some(true);
            }
            let label = badge
                .pointer("/musicInlineBadgeRenderer/accessibilityData/accessibilityData/label")
                .and_then(Value::as_str);
            if label.is_some_and(|l| l.eq_ignore_ascii_case("explicit")) {
                return Some(true);
            }
        }
    }

    None
}

#[derive(Default)]
struct SubtitleInfo {
    artists: Vec<String>,
    album: Option<String>,
    album_id: Option<String>,
    owner: Option<String>,
    duration_ms: Option<u64>,
    release_year: Option<u16>,
    track_count: Option<u32>,
    plain_segments: Vec<String>,
}

fn parse_subtitle_runs(runs: &[TextRun]) -> SubtitleInfo {
    let mut info = SubtitleInfo::default();
    let mut current_segment = String::new();

    for run in runs {
        if let Some(page_type) = run.page_type.as_deref() {
            match page_type {
                "MUSIC_PAGE_TYPE_ARTIST" => {
                    let name = run.text.trim();
                    if !name.is_empty() && !info.artists.iter().any(|a| a == name) {
                        info.artists.push(name.to_string());
                    }
                }
                "MUSIC_PAGE_TYPE_ALBUM" => {
                    let name = run.text.trim();
                    if !name.is_empty() && info.album.is_none() {
                        info.album = Some(name.to_string());
                        info.album_id = run.browse_id.clone();
                    }
                }
                "MUSIC_PAGE_TYPE_USER_CHANNEL" => {
                    let name = run.text.trim();
                    if !name.is_empty() && info.owner.is_none() {
                        info.owner = Some(name.to_string());
                    }
                }
                _ => {}
            }
        }

        for piece in run.text.split(['•', '·']) {
            let trimmed = piece.trim();
            if run.text.contains('•') || run.text.contains('·') {
                if !current_segment.trim().is_empty() {
                    info.plain_segments.push(current_segment.trim().to_string());
                }
                current_segment.clear();
                if !trimmed.is_empty() {
                    current_segment.push_str(trimmed);
                }
            } else {
                current_segment.push_str(&run.text);
                break;
            }
        }
    }

    if !current_segment.trim().is_empty() {
        info.plain_segments.push(current_segment.trim().to_string());
    }

    let mut filtered_segments = Vec::new();
    for seg in &info.plain_segments {
        if is_type_label(seg) || is_audience_label(seg) {
            continue;
        }
        if info.duration_ms.is_none() {
            if let Some(ms) = parse_duration_ms(seg) {
                info.duration_ms = Some(ms);
                continue;
            }
        }
        if info.release_year.is_none() {
            if let Some(year) = parse_release_year(seg) {
                info.release_year = Some(year);
                continue;
            }
        }
        if info.track_count.is_none() {
            if let Some(count) = parse_track_count(seg) {
                info.track_count = Some(count);
                continue;
            }
        }
        filtered_segments.push(seg.clone());
    }
    info.plain_segments = filtered_segments;

    info
}

fn is_type_label(segment: &str) -> bool {
    matches!(
        segment.trim().to_ascii_lowercase().as_str(),
        "song" | "video" | "single" | "ep" | "album" | "playlist" | "artist" | "podcast" | "episode"
    )
}

fn is_audience_label(segment: &str) -> bool {
    let lower = segment.trim().to_ascii_lowercase();
    is_count_prefixed_metric(
        &lower,
        &[
            " plays",
            " play",
            " views",
            " view",
            " watching",
            " watching now",
            " subscribers",
            " subscriber",
        ],
    ) || lower == "views"
        || lower == "view"
        || lower == "watching"
        || lower.ends_with("monthly audience")
        || lower.ends_with("monthly listeners")
}

fn is_count_prefixed_metric(lower: &str, suffixes: &[&str]) -> bool {
    for suffix in suffixes {
        if let Some(prefix) = lower.strip_suffix(suffix) {
            let prefix = prefix.trim();
            if prefix == "no" || prefix.chars().next().is_some_and(|c| c.is_ascii_digit()) {
                return true;
            }
        }
    }
    false
}

fn parse_release_year(segment: &str) -> Option<u16> {
    let trimmed = segment.trim();
    if trimmed.len() == 4 && trimmed.bytes().all(|b| b.is_ascii_digit()) {
        let year = trimmed.parse::<u16>().ok()?;
        if (1900..=2100).contains(&year) {
            return Some(year);
        }
    }
    None
}

fn parse_track_count(segment: &str) -> Option<u32> {
    let lower = segment.trim().to_ascii_lowercase();
    let num_part = lower
        .strip_suffix("songs")
        .or_else(|| lower.strip_suffix("tracks"))
        .or_else(|| lower.strip_suffix("song"))
        .or_else(|| lower.strip_suffix("track"))?
        .trim();
    num_part.replace(',', "").parse::<u32>().ok()
}

fn split_artist_names(raw: &str) -> Vec<String> {
    raw.split([',', '&'])
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .collect()
}

fn infer_kind(
    video_id: Option<&str>,
    browse_id: Option<&str>,
    page_type: Option<&str>,
    expected: Option<ParsedKind>,
) -> Option<ParsedKind> {
    if video_id.is_some() {
        return Some(ParsedKind::Track);
    }
    if let Some(pt) = page_type {
        match pt {
            "MUSIC_PAGE_TYPE_ALBUM" => return Some(ParsedKind::Album),
            "MUSIC_PAGE_TYPE_ARTIST" | "MUSIC_PAGE_TYPE_USER_CHANNEL" => {
                return Some(ParsedKind::Artist);
            }
            "MUSIC_PAGE_TYPE_PLAYLIST" => return Some(ParsedKind::Playlist),
            _ => {}
        }
    }
    if let Some(bid) = browse_id {
        if bid.starts_with("MPREb_") {
            return Some(ParsedKind::Album);
        }
        if bid.starts_with("UC") {
            return Some(ParsedKind::Artist);
        }
        if bid.starts_with("VL") || bid.starts_with("PL") || bid.starts_with("RDCLAK") {
            return Some(ParsedKind::Playlist);
        }
    }
    expected
}

fn parse_responsive_list_item(
    renderer: &Value,
    expected: Option<ParsedKind>,
) -> Option<ParsedItem> {
    let flex_columns = renderer.get("flexColumns").and_then(Value::as_array)?;
    let first_col_runs = flex_columns
        .first()
        .and_then(|c| c.pointer("/musicResponsiveListItemFlexColumnRenderer/text"))
        .map(extract_runs)
        .unwrap_or_default();

    let title = if !first_col_runs.is_empty() {
        first_col_runs
            .iter()
            .map(|r| r.text.as_str())
            .collect::<String>()
            .trim()
            .to_string()
    } else {
        flex_columns
            .first()
            .and_then(|c| c.pointer("/musicResponsiveListItemFlexColumnRenderer/text"))
            .map(extract_runs_text)
            .unwrap_or_default()
    };

    if title.is_empty() {
        return None;
    }

    let video_id = renderer
        .pointer("/playlistItemData/videoId")
        .and_then(Value::as_str)
        .or_else(|| {
            renderer
                .pointer("/overlay/musicItemThumbnailOverlayRenderer/content/musicPlayButtonRenderer/playNavigationEndpoint/watchEndpoint/videoId")
                .and_then(Value::as_str)
        })
        .or_else(|| {
            renderer
                .pointer("/navigationEndpoint/watchEndpoint/videoId")
                .and_then(Value::as_str)
        })
        .map(str::to_string)
        .or_else(|| first_col_runs.iter().find_map(|r| r.video_id.clone()));

    let browse_id = renderer
        .pointer("/navigationEndpoint/browseEndpoint/browseId")
        .and_then(Value::as_str)
        .map(str::to_string)
        .or_else(|| first_col_runs.iter().find_map(|r| r.browse_id.clone()));

    let page_type = renderer
        .pointer(
            "/navigationEndpoint/browseEndpoint/browseEndpointContextSupportedConfigs/browseEndpointContextMusicConfig/pageType",
        )
        .and_then(Value::as_str)
        .map(str::to_string)
        .or_else(|| first_col_runs.iter().find_map(|r| r.page_type.clone()));

    let kind = infer_kind(
        video_id.as_deref(),
        browse_id.as_deref(),
        page_type.as_deref(),
        expected,
    )?;

    let mut subtitle_runs = Vec::new();
    for col in flex_columns.iter().skip(1) {
        if let Some(text_val) = col.pointer("/musicResponsiveListItemFlexColumnRenderer/text") {
            let mut runs = extract_runs(text_val);
            if !runs.is_empty() {
                if !subtitle_runs.is_empty() {
                    subtitle_runs.push(TextRun {
                        text: " • ".to_string(),
                        browse_id: None,
                        page_type: None,
                        video_id: None,
                    });
                }
                subtitle_runs.append(&mut runs);
            }
        }
    }

    let mut subtitle = parse_subtitle_runs(&subtitle_runs);

    if subtitle.duration_ms.is_none() {
        if let Some(fixed_cols) = renderer.get("fixedColumns").and_then(Value::as_array) {
            for col in fixed_cols {
                if let Some(text_val) = col.pointer("/musicResponsiveListItemFixedColumnRenderer/text")
                {
                    let text = extract_runs_text(text_val);
                    if let Some(ms) = parse_duration_ms(&text) {
                        subtitle.duration_ms = Some(ms);
                        break;
                    }
                }
            }
        }
    }

    let artwork_url = extract_best_thumbnail(renderer);
    let explicit = has_explicit_badge(renderer);

    build_parsed_item(kind, title, video_id, browse_id, subtitle, artwork_url, explicit)
}

fn parse_two_row_item(renderer: &Value, expected: Option<ParsedKind>) -> Option<ParsedItem> {
    let title_runs = renderer
        .get("title")
        .map(extract_runs)
        .unwrap_or_default();
    let title = if !title_runs.is_empty() {
        title_runs
            .iter()
            .map(|r| r.text.as_str())
            .collect::<String>()
            .trim()
            .to_string()
    } else {
        renderer
            .get("title")
            .map(extract_runs_text)
            .unwrap_or_default()
    };

    if title.is_empty() {
        return None;
    }

    let video_id = renderer
        .pointer("/navigationEndpoint/watchEndpoint/videoId")
        .and_then(Value::as_str)
        .or_else(|| {
            renderer
                .pointer("/thumbnailOverlay/musicItemThumbnailOverlayRenderer/content/musicPlayButtonRenderer/playNavigationEndpoint/watchEndpoint/videoId")
                .and_then(Value::as_str)
        })
        .map(str::to_string)
        .or_else(|| title_runs.iter().find_map(|r| r.video_id.clone()));

    let browse_id = renderer
        .pointer("/navigationEndpoint/browseEndpoint/browseId")
        .and_then(Value::as_str)
        .map(str::to_string)
        .or_else(|| title_runs.iter().find_map(|r| r.browse_id.clone()));

    let page_type = renderer
        .pointer(
            "/navigationEndpoint/browseEndpoint/browseEndpointContextSupportedConfigs/browseEndpointContextMusicConfig/pageType",
        )
        .and_then(Value::as_str)
        .map(str::to_string)
        .or_else(|| title_runs.iter().find_map(|r| r.page_type.clone()));

    let kind = infer_kind(
        video_id.as_deref(),
        browse_id.as_deref(),
        page_type.as_deref(),
        expected,
    )?;

    let subtitle_runs = renderer
        .get("subtitle")
        .map(extract_runs)
        .unwrap_or_default();
    let subtitle = parse_subtitle_runs(&subtitle_runs);
    let artwork_url = extract_best_thumbnail(renderer);
    let explicit = has_explicit_badge(renderer);

    build_parsed_item(kind, title, video_id, browse_id, subtitle, artwork_url, explicit)
}

fn build_parsed_item(
    kind: ParsedKind,
    title: String,
    video_id: Option<String>,
    browse_id: Option<String>,
    mut subtitle: SubtitleInfo,
    artwork_url: Option<String>,
    explicit: Option<bool>,
) -> Option<ParsedItem> {
    match kind {
        ParsedKind::Track => {
            let id = video_id?;
            if subtitle.artists.is_empty() {
                if let Some(first_seg) = subtitle.plain_segments.first() {
                    subtitle.artists = split_artist_names(first_seg);
                } else if let Some(owner) = subtitle.owner.take() {
                    subtitle.artists.push(owner);
                }
            }
            if subtitle.album.is_none() && subtitle.plain_segments.len() >= 2 {
                subtitle.album = Some(subtitle.plain_segments[1].clone());
            }
            Some(ParsedItem::Track(Track {
                id,
                plugin_id: PLUGIN_ID.to_string(),
                title,
                artists: subtitle.artists,
                album: subtitle.album,
                album_id: subtitle.album_id,
                duration_ms: subtitle.duration_ms.unwrap_or(0),
                isrc: None,
                artwork_url,
                explicit,
            }))
        }
        ParsedKind::Album => {
            let id = browse_id?;
            if subtitle.artists.is_empty() {
                if let Some(first_seg) = subtitle.plain_segments.first() {
                    subtitle.artists = split_artist_names(first_seg);
                }
            }
            Some(ParsedItem::Album(Album {
                id,
                plugin_id: PLUGIN_ID.to_string(),
                title,
                artists: subtitle.artists,
                artwork_url,
                release_year: subtitle.release_year,
                track_count: subtitle.track_count,
            }))
        }
        ParsedKind::Artist => {
            let id = browse_id?;
            Some(ParsedItem::Artist(Artist {
                id,
                plugin_id: PLUGIN_ID.to_string(),
                name: title,
                artwork_url,
                followers: None,
            }))
        }
        ParsedKind::Playlist => {
            let id = browse_id?;
            let owner = subtitle
                .owner
                .or_else(|| subtitle.artists.first().cloned())
                .or_else(|| subtitle.plain_segments.first().cloned());
            Some(ParsedItem::Playlist(Playlist {
                id,
                plugin_id: PLUGIN_ID.to_string(),
                title,
                description: None,
                owner,
                artwork_url,
                track_count: subtitle.track_count.unwrap_or(0),
            }))
        }
    }
}

fn slugify(input: &str) -> String {
    let mut slug = String::new();
    let mut prev_dash = false;
    for ch in input.chars() {
        if ch.is_ascii_alphanumeric() {
            slug.push(ch.to_ascii_lowercase());
            prev_dash = false;
        } else if !prev_dash && !slug.is_empty() {
            slug.push('-');
            prev_dash = true;
        }
    }
    slug.trim_matches('-').to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    use crate::clients::{self, builtin_clients, parse_clients_json, usable_clients};

    fn client_named(name: &str) -> PlayerClientProfile {
        builtin_clients().into_iter().find(|c| c.name == name).unwrap()
    }

    #[test]
    fn builtin_clients_match_ytdlp_profiles() {
        let all = builtin_clients();
        assert_eq!(all.len(), 4);
        let ios = client_named("IOS");
        assert_eq!(ios.client_id, "5");
        assert_eq!(ios.version, "21.26.4");
        assert!(ios.user_agent.starts_with("com.google.ios.youtube/21.26.4 "));
        assert!(ios.requires_po_token);
        let vr = client_named("ANDROID_VR");
        assert_eq!(vr.client_id, "28");
        assert_eq!(vr.android_sdk_version, Some(32));
        assert_eq!(client_named("TVHTML5_SIMPLY").client_id, "75");
        let vision = client_named("VISIONOS");
        assert_eq!(vision.client_id, "101");
        assert!(!vision.requires_po_token);
    }

    #[test]
    fn po_token_clients_are_skipped() {
        let usable = usable_clients(&builtin_clients());
        assert_eq!(usable.iter().map(|c| c.name.as_str()).collect::<Vec<_>>(), ["VISIONOS"]);
    }

    #[test]
    fn golden_player_request_body_per_client() {
        for (name, expected) in [
            ("VISIONOS", json!({
                "context": {"client": {
                    "clientName": "VISIONOS", "clientVersion": "1.02",
                    "deviceMake": "Apple", "deviceModel": "RealityDevice17,1",
                    "userAgent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15",
                    "osName": "visionOS", "osVersion": "26.5.23O471",
                    "timeZone": "UTC", "utcOffsetMinutes": 0
                }},
            })),
            ("IOS", json!({
                "context": {"client": {
                    "clientName": "IOS", "clientVersion": "21.26.4",
                    "deviceMake": "Apple", "deviceModel": "iPhone16,2",
                    "userAgent": "com.google.ios.youtube/21.26.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)",
                    "osName": "iPhone", "osVersion": "18.3.2.22D82",
                    "timeZone": "UTC", "utcOffsetMinutes": 0
                }},
            })),
            ("ANDROID_VR", json!({
                "context": {"client": {
                    "clientName": "ANDROID_VR", "clientVersion": "1.65.10",
                    "deviceMake": "Oculus", "deviceModel": "Quest 3", "androidSdkVersion": 32,
                    "userAgent": "com.google.android.apps.youtube.vr.oculus/1.65.10 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip",
                    "osName": "Android", "osVersion": "12L",
                    "timeZone": "UTC", "utcOffsetMinutes": 0
                }},
            })),
            ("TVHTML5_SIMPLY", json!({
                "context": {"client": {
                    "clientName": "TVHTML5_SIMPLY", "clientVersion": "1.0",
                    "userAgent": "Mozilla/5.0 (ChromiumStylePlatform) Cobalt/Version",
                    "osName": "Cobalt", "osVersion": "22",
                    "timeZone": "UTC", "utcOffsetMinutes": 0
                }},
            })),
        ] {
            let mut expected = expected;
            expected["videoId"] = json!("vid123");
            expected["playbackContext"] =
                json!({"contentPlaybackContext": {"html5Preference": "HTML5_PREF_WANTS"}});
            expected["contentCheckOk"] = json!(true);
            expected["racyCheckOk"] = json!(true);
            let body = build_player_request_body("vid123", &client_named(name), None);
            assert_eq!(body, expected, "client {name}");
            assert!(body.pointer("/context/client/hl").is_none());
            assert!(body.pointer("/context/client/gl").is_none());
        }
    }

    #[test]
    fn player_request_body_visitor_data_and_params() {
        let mut profile = client_named("VISIONOS");
        let with_vd = build_player_request_body("v", &profile, Some("Cgt12345"));
        assert_eq!(
            with_vd.pointer("/context/client/visitorData").and_then(Value::as_str),
            Some("Cgt12345")
        );
        assert!(build_player_request_body("v", &profile, Some("  ")).pointer("/context/client/visitorData").is_none());
        assert!(with_vd.get("params").is_none());
        profile.params = Some("2AMB".into());
        assert_eq!(
            build_player_request_body("v", &profile, None).get("params").and_then(Value::as_str),
            Some("2AMB")
        );
    }

    #[test]
    fn clients_json_parses_sorts_and_rejects_invalid() {
        let raw = r#"{"clients":[
            {"name":"B","clientId":"2","version":"1","userAgent":"ua","requires_po_token":false,"order":5},
            {"name":"IOS","version":"9.9","userAgent":"ua2","requires_po_token":true,"order":1},
            {"name":"","version":"1","userAgent":"x"},
            {"name":"UNKNOWN","version":"1","userAgent":"x"}
        ]}"#;
        let parsed = parse_clients_json(raw).unwrap();
        assert_eq!(parsed.len(), 2);
        assert_eq!(parsed[0].name, "IOS");
        assert_eq!(parsed[0].client_id, "5"); // filled from the built-in table
        assert_eq!(parsed[1].name, "B");
        assert!(parse_clients_json("not json").is_err());
        assert!(parse_clients_json(r#"{"clients":[]}"#).is_err());
    }

    /// Serves `response` (a full HTTP response) to every connection on a local port.
    async fn mock_server(response: &'static str) -> String {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            loop {
                let Ok((mut sock, _)) = listener.accept().await else { return };
                tokio::spawn(async move {
                    let mut buf = [0u8; 4096];
                    let _ = sock.read(&mut buf).await;
                    let _ = sock.write_all(response.as_bytes()).await;
                    let _ = sock.shutdown().await;
                });
            }
        });
        format!("http://{addr}/player")
    }

    const HTTP_400: &str = "HTTP/1.1 400 Bad Request\r\nContent-Type: application/json\r\nContent-Length: 62\r\nConnection: close\r\n\r\n{\"error\":{\"code\":400,\"message\":\"Request contains invalid argument\"}}";

    #[tokio::test]
    async fn player_400_fails_all_clients_within_deadline() {
        let url = mock_server(HTTP_400).await;
        let http = Client::new();
        let profiles = builtin_clients();
        let started = std::time::Instant::now();
        let res: PluginResult<()> = tokio::time::timeout(
            RESOLVE_DEADLINE,
            race_player_clients_with(&http, &profiles, "vid", None, move |http_c, vid, profile, _ck| {
                let url = url.clone();
                async move {
                    let body = build_player_request_body(&vid, &profile, None);
                    let resp = http_c
                        .post(&url)
                        .json(&body)
                        .send()
                        .await
                        .map_err(|e| PluginError::Network(e.to_string()))?;
                    parse_http_json(resp).await.map(|_| ())
                }
            }),
        )
        .await
        .expect("race must finish within the resolve deadline");
        assert!(res.is_err());
        assert!(started.elapsed() < RESOLVE_DEADLINE);
        assert!(res.unwrap_err().to_string().contains("400"));
    }

    #[tokio::test]
    async fn clients_refresh_fails_on_error_invalid_json_and_oversize() {
        let http = Client::new();
        let dir = std::env::temp_dir().join(format!("vesper-yt-clients-fail-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let ms = std::time::Duration::from_millis(500);
        assert!(clients::refresh_remote(&http, "http://127.0.0.1:1/x", Some(&dir), ms).await.is_err());
        let url = mock_server("HTTP/1.1 200 OK\r\nContent-Length: 8\r\nConnection: close\r\n\r\nnot json").await;
        assert!(clients::refresh_remote(&http, &url, Some(&dir), std::time::Duration::from_secs(2)).await.is_err());
        let big = format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", 70_000, "x".repeat(70_000));
        let url = mock_server(Box::leak(big.into_boxed_str())).await;
        let err = clients::refresh_remote(&http, &url, Some(&dir), std::time::Duration::from_secs(2)).await.unwrap_err();
        assert!(err.contains("too large"));
        assert!(!dir.join(clients::CLIENTS_CACHE_FILE).exists(), "cache must not be written on failure");
        let (local, fresh) = clients::load_local(Some(&dir), std::time::Duration::from_secs(60));
        assert_eq!(local, builtin_clients());
        assert!(!fresh);
    }

    #[tokio::test]
    async fn clients_refresh_writes_cache_and_load_local_reads_it() {
        let dir = std::env::temp_dir().join(format!("vesper-yt-clients-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let http = Client::new();
        let body = r#"{"clients":[{"name":"VISIONOS","clientId":"101","version":"7.7","userAgent":"ua"}]}"#;
        let resp: &'static str = Box::leak(format!(
            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()
        ).into_boxed_str());
        let url = mock_server(resp).await;
        let got = clients::refresh_remote(&http, &url, Some(&dir), std::time::Duration::from_secs(2)).await.unwrap();
        assert_eq!(got[0].version, "7.7");
        let (local, fresh) = clients::load_local(Some(&dir), std::time::Duration::from_secs(60));
        assert_eq!(local[0].version, "7.7");
        assert!(fresh);
        let (local, fresh) = clients::load_local(Some(&dir), std::time::Duration::ZERO);
        assert_eq!(local[0].version, "7.7");
        assert!(!fresh);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn active_clients_does_not_block_on_hanging_remote_and_retries_sooner_than_ttl() {
        // Server accepts but never responds.
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let mut held = Vec::new();
            loop {
                if let Ok((sock, _)) = listener.accept().await {
                    held.push(sock);
                }
            }
        });
        let mut client = InnerTubeClient::new().unwrap();
        client.clients_url = format!("http://{addr}/yt-clients.json");
        let started = std::time::Instant::now();
        let got = client.active_clients().await;
        assert!(started.elapsed() < std::time::Duration::from_millis(500));
        assert_eq!(got, usable_clients(&builtin_clients()));
        {
            let st = client.clients.read().await;
            assert!(st.refreshing);
            assert!(st.last_ok.is_none());
        }
        // Failure state: not refreshing, last attempt recent -> no immediate retry, but due after the retry interval.
        let mut st = ClientsState::default();
        st.last_attempt = Some(std::time::Instant::now());
        assert!(!st.needs_refresh());
        st.last_attempt = Some(std::time::Instant::now() - clients::CLIENTS_RETRY_INTERVAL - std::time::Duration::from_secs(1));
        assert!(st.needs_refresh());
        assert!(clients::CLIENTS_RETRY_INTERVAL < clients::CLIENTS_CACHE_TTL);
    }

    #[test]
    fn parses_user_playlists_from_grid_and_strips_vl_prefix() {
        let payload = json!({
            "contents": {
                "singleColumnBrowseResultsRenderer": {
                    "tabs": [{
                        "tabRenderer": {
                            "content": {
                                "sectionListRenderer": {
                                    "contents": [{
                                        "gridRenderer": {
                                            "items": [
                                                {
                                                    "musicTwoRowItemRenderer": {
                                                        "title": {
                                                            "runs": [{
                                                                "text": "New playlist",
                                                                "navigationEndpoint": {
                                                                    "browseEndpoint": { "browseId": "FEmusic_create_playlist" }
                                                                }
                                                            }]
                                                        }
                                                    }
                                                },
                                                {
                                                    "musicTwoRowItemRenderer": {
                                                        "title": {
                                                            "runs": [{
                                                                "text": "Liked Music",
                                                                "navigationEndpoint": {
                                                                    "browseEndpoint": {
                                                                        "browseId": "VLLM",
                                                                        "browseEndpointContextSupportedConfigs": {
                                                                            "browseEndpointContextMusicConfig": {
                                                                                "pageType": "MUSIC_PAGE_TYPE_PLAYLIST"
                                                                            }
                                                                        }
                                                                    }
                                                                }
                                                            }]
                                                        },
                                                        "subtitle": {
                                                            "runs": [{ "text": "Auto playlist • 42 songs" }]
                                                        }
                                                    }
                                                },
                                                {
                                                    "musicTwoRowItemRenderer": {
                                                        "title": { "runs": [{ "text": "Late Night Drives" }] },
                                                        "navigationEndpoint": {
                                                            "browseEndpoint": {
                                                                "browseId": "VLPLabc123",
                                                                "browseEndpointContextSupportedConfigs": {
                                                                    "browseEndpointContextMusicConfig": {
                                                                        "pageType": "MUSIC_PAGE_TYPE_PLAYLIST"
                                                                    }
                                                                }
                                                            }
                                                        },
                                                        "subtitle": {
                                                            "runs": [{ "text": "Playlist • Pablo • 18 songs" }]
                                                        }
                                                    }
                                                },
                                                {
                                                    "musicTwoRowItemRenderer": {
                                                        "title": { "runs": [{ "text": "Late Night Drives" }] },
                                                        "navigationEndpoint": {
                                                            "browseEndpoint": { "browseId": "VLPLabc123" }
                                                        }
                                                    }
                                                }
                                            ]
                                        }
                                    }]
                                }
                            }
                        }
                    }]
                }
            }
        });

        let playlists = parse_user_playlists_response(&payload);
        assert_eq!(playlists.len(), 2);
        assert_eq!(playlists[0].id, "LM");
        assert_eq!(playlists[0].title, "Liked Music");
        assert_eq!(playlists[0].track_count, 42);
        assert_eq!(playlists[1].id, "PLabc123");
        assert_eq!(playlists[1].title, "Late Night Drives");
        assert_eq!(playlists[1].track_count, 18);
    }

    #[test]
    fn extracts_continuation_token_and_parses_continuation_tracks() {
        let next_data = json!({
            "continuations": [{
                "nextContinuationData": {
                    "continuation": "4qmFsgI_NEXT"
                }
            }]
        });
        assert_eq!(
            extract_continuation_token(&next_data).as_deref(),
            Some("4qmFsgI_NEXT")
        );

        let cont_cmd = json!({
            "continuationContents": {
                "musicPlaylistShelfContinuation": {
                    "contents": [
                        {
                            "musicResponsiveListItemRenderer": {
                                "playlistItemData": { "videoId": "FYsWM8BR9YM" },
                                "flexColumns": [
                                    {
                                        "musicResponsiveListItemFlexColumnRenderer": {
                                            "text": { "runs": [{ "text": "All Money" }] }
                                        }
                                    },
                                    {
                                        "musicResponsiveListItemFlexColumnRenderer": {
                                            "text": { "runs": [{ "text": "Yeat" }, { "text": " • " }, { "text": "2:45" }] }
                                        }
                                    }
                                ]
                            }
                        },
                        {
                            "continuationItemRenderer": {
                                "continuationEndpoint": {
                                    "continuationCommand": { "token": "TOKEN_PAGE_3" }
                                }
                            }
                        }
                    ]
                }
            }
        });

        assert_eq!(
            extract_continuation_token(&cont_cmd).as_deref(),
            Some("TOKEN_PAGE_3")
        );
        let tracks = parse_playlist_tracks_response(&cont_cmd);
        assert_eq!(tracks.len(), 1);
        assert_eq!(tracks[0].id, "FYsWM8BR9YM");
        assert_eq!(tracks[0].title, "All Money");
        assert_eq!(tracks[0].artists, vec!["Yeat".to_string()]);
        assert_eq!(tracks[0].duration_ms, 165_000);
    }

    #[tokio::test]
    async fn bot_wall_cooldown_short_circuits_to_fallback_and_resets_on_cookie_change() {
        let client = InnerTubeClient::new()
            .unwrap()
            .with_stream_fallback(Arc::new(|watch_url: String| {
                Box::pin(async move {
                    Ok(AudioStream {
                        url: format!("https://fallback.invalid/?src={watch_url}"),
                        mime_type: "audio/webm".into(),
                        bitrate: 160,
                        expires_at: None,
                        headers: None,
                        resolver_plugin_id: PLUGIN_ID.to_string(),
                        resolved_track_id: None,
                    })
                })
            }));

        assert!(!client.is_bot_walled().await);
        assert!(looks_like_bot_wall(&PluginError::NotFound(
            "Sign in to confirm you’re not a bot".into()
        )));

        client.mark_bot_walled().await;
        assert!(client.is_bot_walled().await);

        let stream = client
            .resolve_audio_stream("lW3Hvne43tg", StreamQuality::High)
            .await
            .unwrap();
        assert_eq!(
            stream.url,
            "https://fallback.invalid/?src=https://www.youtube.com/watch?v=lW3Hvne43tg"
        );
        assert_eq!(stream.resolved_track_id.as_deref(), Some("lW3Hvne43tg"));

        client.set_cookie(Some("SID=abc".into())).await;
        assert!(!client.is_bot_walled().await);
    }
}
