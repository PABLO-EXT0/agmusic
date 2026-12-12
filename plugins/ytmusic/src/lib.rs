#![recursion_limit = "256"]

mod clients;
mod innertube;

use agmusic_plugin_api::{
    AlbumDetail, ArtistDetail, AudioStream, CatalogPlugin, FeedSection, Plugin, PluginError,
    PluginManifest, PluginResult, Playlist, SearchResult, SearchType, StreamQuality,
    StreamResolverPlugin, Track,
};
use async_trait::async_trait;

pub use crate::innertube::{StreamFallbackFn, VideoStream};
use crate::innertube::{InnerTubeClient, PLUGIN_ID};

/// YouTube Music catalog and ad-free direct audio stream resolver plugin powered by InnerTube.
pub struct YtMusicPlugin {
    manifest: PluginManifest,
    client: InnerTubeClient,
}

impl YtMusicPlugin {
    /// Creates a new [`YtMusicPlugin`] by parsing the embedded `plugin.json` manifest
    /// and initializing the pure-Rust InnerTube HTTP client.
    pub fn new() -> PluginResult<Self> {
        let manifest = PluginManifest::from_json_str(include_str!("../plugin.json"))?;
        let client = InnerTubeClient::new()?;
        Ok(Self { manifest, client })
    }

    /// Sets (at construction) the directory where the remote `yt-clients.json` is cached.
    pub fn with_clients_cache_dir(mut self, dir: std::path::PathBuf) -> Self {
        self.client = self.client.with_clients_cache_dir(dir);
        self
    }

    /// Sets the directory where the remote `yt-clients.json` is cached (typically the app data dir).
    pub async fn set_clients_cache_dir(&self, dir: Option<std::path::PathBuf>) {
        self.client.set_clients_cache_dir(dir).await;
    }

    /// Attaches an optional async fallback resolver invoked when InnerTube player clients fail.
    pub fn with_stream_fallback(mut self, fallback: StreamFallbackFn) -> Self {
        self.client = self.client.with_stream_fallback(fallback);
        self
    }

    /// Sets or clears the optional async fallback stream resolver at runtime.
    pub async fn set_stream_fallback(&self, fallback: Option<StreamFallbackFn>) {
        self.client.set_stream_fallback(fallback).await;
    }

    /// Sets or clears the optional Google/YouTube Music session cookie for authenticated InnerTube requests.
    pub async fn set_cookie(&self, cookie: Option<String>) {
        self.client.set_cookie(cookie).await;
    }

    /// Resolves a direct H.264 MP4 video stream URL for `track`.
    pub async fn resolve_video_stream(&self, track: &Track) -> PluginResult<VideoStream> {
        let video_id = if track.plugin_id == PLUGIN_ID {
            track.id.trim().to_string()
        } else {
            self.find_matching_video_id(track).await?
        };

        if video_id.is_empty() {
            return Err(PluginError::NotFound(
                "track videoId cannot be empty".to_string(),
            ));
        }

        self.client.resolve_video_stream(&video_id).await
    }

    async fn find_matching_video_id(&self, track: &Track) -> PluginResult<String> {
        if let Some(isrc) = track.isrc.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            let isrc_results = self.client.search(isrc, SearchType::Track).await?;
            if let Some(best) = pick_best_track_match(track, &isrc_results.tracks) {
                return Ok(best.id.clone());
            }
        }

        let query = build_cross_provider_query(track);
        if query.is_empty() {
            return Err(PluginError::NotFound(format!(
                "cannot resolve track `{}` with empty title and artist",
                track.id
            )));
        }

        let results = self.client.search(&query, SearchType::Track).await?;
        let best = pick_best_track_match(track, &results.tracks).ok_or_else(|| {
            PluginError::NotFound(format!(
                "no YouTube Music match found for `{}`",
                track.title
            ))
        })?;

        Ok(best.id.clone())
    }
}

#[async_trait]
impl Plugin for YtMusicPlugin {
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
impl CatalogPlugin for YtMusicPlugin {
    async fn search(&self, query: &str, search_type: SearchType) -> PluginResult<SearchResult> {
        let trimmed = query.trim();
        if trimmed.is_empty() {
            return Ok(SearchResult::default());
        }
        self.client.search(trimmed, search_type).await
    }

    async fn get_home_feed(&self) -> PluginResult<Vec<FeedSection>> {
        self.client.get_home_feed().await
    }

    async fn get_user_playlists(&self) -> PluginResult<Vec<Playlist>> {
        self.client.get_user_playlists().await
    }

    async fn get_playlist_tracks(&self, playlist_id: &str) -> PluginResult<Vec<Track>> {
        let trimmed = playlist_id.trim();
        if trimmed.is_empty() {
            return Err(PluginError::NotFound(
                "playlist id cannot be empty".to_string(),
            ));
        }
        self.client.get_playlist_tracks(trimmed).await
    }

    async fn get_album(&self, album_id: &str) -> PluginResult<AlbumDetail> {
        let trimmed = album_id.trim();
        if trimmed.is_empty() {
            return Err(PluginError::NotFound(
                "album id cannot be empty".to_string(),
            ));
        }
        self.client.get_album(trimmed).await
    }

    async fn get_artist(&self, artist_id: &str) -> PluginResult<ArtistDetail> {
        let trimmed = artist_id.trim();
        if trimmed.is_empty() {
            return Err(PluginError::NotFound(
                "artist id cannot be empty".to_string(),
            ));
        }
        self.client.get_artist(trimmed).await
    }

    async fn get_search_suggestions(&self, query: &str) -> PluginResult<Vec<String>> {
        let trimmed = query.trim();
        if trimmed.is_empty() {
            return Ok(Vec::new());
        }
        self.client.get_search_suggestions(trimmed).await
    }

    async fn get_related_tracks(&self, track_id: &str) -> PluginResult<Vec<Track>> {
        let trimmed = track_id.trim();
        if trimmed.is_empty() {
            return Ok(Vec::new());
        }
        self.client.get_related_tracks(trimmed).await
    }
}

#[async_trait]
impl StreamResolverPlugin for YtMusicPlugin {
    async fn resolve_stream(
        &self,
        track: &Track,
        quality: StreamQuality,
    ) -> PluginResult<AudioStream> {
        let video_id = if track.plugin_id == PLUGIN_ID {
            track.id.trim().to_string()
        } else {
            self.find_matching_video_id(track).await?
        };

        if video_id.is_empty() {
            return Err(PluginError::NotFound(
                "track videoId cannot be empty".to_string(),
            ));
        }

        let mut stream = self.client.resolve_audio_stream(&video_id, quality).await?;
        stream.resolved_track_id = Some(video_id);
        Ok(stream)
    }

    async fn on_stream_rejected(&self, _track_id: &str) {
        self.client.clear_visitor_data().await;
    }
}

fn build_cross_provider_query(track: &Track) -> String {
    let title = track.title.trim();
    match track
        .artists
        .first()
        .map(String::as_str)
        .map(str::trim)
        .filter(|a| !a.is_empty())
    {
        Some(artist) if !title.is_empty() => format!("{title} {artist}"),
        Some(artist) => artist.to_string(),
        None => title.to_string(),
    }
}

fn normalize_for_match(input: &str) -> String {
    input
        .chars()
        .filter(|ch| ch.is_alphanumeric() || ch.is_whitespace())
        .flat_map(char::to_lowercase)
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn pick_best_track_match<'a>(target: &Track, candidates: &'a [Track]) -> Option<&'a Track> {
    if candidates.is_empty() {
        return None;
    }

    let target_title = normalize_for_match(&target.title);
    let target_artists: Vec<String> = target
        .artists
        .iter()
        .map(|a| normalize_for_match(a))
        .filter(|a| !a.is_empty())
        .collect();

    candidates.iter().enumerate().max_by_key(|(idx, candidate)| {
        let cand_title = normalize_for_match(&candidate.title);
        let title_score: u32 = if !target_title.is_empty() && cand_title == target_title {
            100
        } else if !target_title.is_empty()
            && (cand_title.contains(&target_title) || target_title.contains(&cand_title))
        {
            50
        } else {
            0
        };

        let artist_score: u32 = if target_artists.iter().any(|ta| {
            candidate
                .artists
                .iter()
                .map(|ca| normalize_for_match(ca))
                .any(|ca| !ca.is_empty() && (ca == *ta || ca.contains(ta) || ta.contains(&ca)))
        }) {
            40
        } else {
            0
        };

        let duration_score: u32 = if target.duration_ms > 0 && candidate.duration_ms > 0 {
            let diff = target.duration_ms.abs_diff(candidate.duration_ms);
            if diff <= 3_000 {
                20
            } else if diff <= 10_000 {
                10
            } else {
                0
            }
        } else {
            0
        };

        (
            title_score + artist_score + duration_score,
            std::cmp::Reverse(*idx),
        )
    }).map(|(_, candidate)| candidate)
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use agmusic_plugin_api::{Album, Artist, PluginCapability, SearchType, StreamQuality};
    use serde_json::json;

    use super::*;
    use crate::innertube::{
        build_sapisidhash_header, extract_adaptive_audio_formats, extract_expire_timestamp,
        extract_video_formats, merge_all_search_results, normalize_playlist_browse_id,
        parse_album_detail_response, parse_artist_detail_response, parse_duration_ms,
        parse_home_feed_response, parse_playlist_tracks_response, parse_related_tracks_response,
        parse_search_response, parse_search_suggestions_response, parse_ytdlp_json,
        parse_ytdlp_video_json, search_params, select_best_audio_format, select_best_video_format,
        sha1_hex, AdaptiveAudioFormat,
    };

    #[test]
    fn manifest_is_valid_and_declares_expected_capabilities() {
        let plugin = YtMusicPlugin::new().expect("manifest and client should initialize");
        let manifest = plugin.manifest();
        assert_eq!(manifest.id, "ytmusic");
        assert_eq!(manifest.name, "YouTube Music");
        assert!(manifest.has_capability(PluginCapability::Catalog));
        assert!(manifest.has_capability(PluginCapability::StreamResolver));
        assert!(!manifest.has_capability(PluginCapability::Lyrics));
        assert!(!manifest.has_capability(PluginCapability::Scrobbler));
        assert!(plugin.as_catalog().is_some());
        assert!(plugin.as_stream_resolver().is_some());
        assert!(plugin.as_lyrics().is_none());
        assert!(plugin.as_scrobbler().is_none());
    }

    #[test]
    fn parses_duration_strings_and_rejects_invalid_formats() {
        assert_eq!(parse_duration_ms("3:45"), Some(225_000));
        assert_eq!(parse_duration_ms("1:02:03"), Some(3_723_000));
        assert_eq!(parse_duration_ms(" 0:30 "), Some(30_000));
        assert_eq!(parse_duration_ms("0:00"), Some(0));

        assert_eq!(parse_duration_ms(""), None);
        assert_eq!(parse_duration_ms("45"), None);
        assert_eq!(parse_duration_ms("abc"), None);
        assert_eq!(parse_duration_ms("3:60"), None);
        assert_eq!(parse_duration_ms("1:65:00"), None);
        assert_eq!(parse_duration_ms("1:02:03:04"), None);
        assert_eq!(parse_duration_ms("-1:20"), None);
    }

    #[test]
    fn normalizes_playlist_browse_id_and_search_params() {
        assert_eq!(normalize_playlist_browse_id("PL12345"), "VLPL12345");
        assert_eq!(normalize_playlist_browse_id("VLPL12345"), "VLPL12345");
        assert_eq!(normalize_playlist_browse_id(" RDCLAK5uy "), "VLRDCLAK5uy");

        assert_eq!(
            search_params(SearchType::Track),
            "EgWKAQIIAWoMEAMQBBAJEAoQBRAV"
        );
        assert_eq!(
            search_params(SearchType::Video),
            "EgWKAQIQAWoMEAMQBBAJEAoQBRAV"
        );
        assert_eq!(search_params(SearchType::All), "");
        assert_eq!(
            search_params(SearchType::Album),
            "EgWKAQIYAWoMEAMQBBAJEAoQBRAV"
        );
        assert_eq!(
            search_params(SearchType::Artist),
            "EgWKAQIgAWoMEAMQBBAJEAoQBRAV"
        );
        assert_eq!(
            search_params(SearchType::Playlist),
            "EgWKAQIoAWoMEAMQBBAJEAoQBRAV"
        );
    }

    #[test]
    fn parses_innertube_search_track_fixture() {
        let fixture = json!({
            "contents": {
                "tabbedSearchResultsRenderer": {
                    "tabs": [{
                        "tabRenderer": {
                            "content": {
                                "sectionListRenderer": {
                                    "contents": [{
                                        "musicShelfRenderer": {
                                            "title": { "runs": [{ "text": "Songs" }] },
                                            "contents": [{
                                                "musicResponsiveListItemRenderer": {
                                                    "playlistItemData": { "videoId": "dQw4w9WgXcQ" },
                                                    "thumbnail": {
                                                        "musicThumbnailRenderer": {
                                                            "thumbnail": {
                                                                "thumbnails": [
                                                                    { "url": "https://lh3.googleusercontent.com/small", "width": 60, "height": 60 },
                                                                    { "url": "https://lh3.googleusercontent.com/large", "width": 544, "height": 544 }
                                                                ]
                                                            }
                                                        }
                                                    },
                                                    "badges": [{
                                                        "musicInlineBadgeRenderer": {
                                                            "icon": { "iconType": "MUSIC_EXPLICIT_BADGE" }
                                                        }
                                                    }],
                                                    "flexColumns": [
                                                        {
                                                            "musicResponsiveListItemFlexColumnRenderer": {
                                                                "text": {
                                                                    "runs": [{
                                                                        "text": "Never Gonna Give You Up",
                                                                        "navigationEndpoint": {
                                                                            "watchEndpoint": { "videoId": "dQw4w9WgXcQ" }
                                                                        }
                                                                    }]
                                                                }
                                                            }
                                                        },
                                                        {
                                                            "musicResponsiveListItemFlexColumnRenderer": {
                                                                "text": {
                                                                    "runs": [
                                                                        { "text": "Song" },
                                                                        { "text": " • " },
                                                                        {
                                                                            "text": "Rick Astley",
                                                                            "navigationEndpoint": {
                                                                                "browseEndpoint": {
                                                                                    "browseId": "UCuAXFkgsw1L7xaCfnd5JJOw",
                                                                                    "browseEndpointContextSupportedConfigs": {
                                                                                        "browseEndpointContextMusicConfig": {
                                                                                            "pageType": "MUSIC_PAGE_TYPE_ARTIST"
                                                                                        }
                                                                                    }
                                                                                }
                                                                            }
                                                                        },
                                                                        { "text": " • " },
                                                                        {
                                                                            "text": "Whenever You Need Somebody",
                                                                            "navigationEndpoint": {
                                                                                "browseEndpoint": {
                                                                                    "browseId": "MPREb_12345",
                                                                                    "browseEndpointContextSupportedConfigs": {
                                                                                        "browseEndpointContextMusicConfig": {
                                                                                            "pageType": "MUSIC_PAGE_TYPE_ALBUM"
                                                                                        }
                                                                                    }
                                                                                }
                                                                            }
                                                                        },
                                                                        { "text": " • " },
                                                                        { "text": "3:33" }
                                                                    ]
                                                                }
                                                            }
                                                        }
                                                    ]
                                                }
                                            }]
                                        }
                                    }]
                                }
                            }
                        }
                    }]
                }
            }
        });

        let result = parse_search_response(&fixture, SearchType::Track);
        assert_eq!(result.tracks.len(), 1);
        let track = &result.tracks[0];
        assert_eq!(track.id, "dQw4w9WgXcQ");
        assert_eq!(track.plugin_id, "ytmusic");
        assert_eq!(track.title, "Never Gonna Give You Up");
        assert_eq!(track.artists, vec!["Rick Astley"]);
        assert_eq!(track.album.as_deref(), Some("Whenever You Need Somebody"));
        assert_eq!(track.album_id.as_deref(), Some("MPREb_12345"));
        assert_eq!(track.duration_ms, 213_000);
        assert_eq!(
            track.artwork_url.as_deref(),
            Some("https://lh3.googleusercontent.com/large")
        );
        assert_eq!(track.explicit, Some(true));
    }

    #[test]
    fn parses_home_feed_and_playlist_fixtures() {
        let home_fixture = json!({
            "contents": {
                "singleColumnBrowseResultsRenderer": {
                    "tabs": [{
                        "tabRenderer": {
                            "content": {
                                "sectionListRenderer": {
                                    "contents": [{
                                        "musicCarouselShelfRenderer": {
                                            "header": {
                                                "musicCarouselShelfBasicHeaderRenderer": {
                                                    "title": { "runs": [{ "text": "Quick picks" }] }
                                                }
                                            },
                                            "contents": [
                                                {
                                                    "musicTwoRowItemRenderer": {
                                                        "title": { "runs": [{ "text": "Midnight City" }] },
                                                        "subtitle": { "runs": [{ "text": "M83" }, { "text": " • " }, { "text": "4:03" }] },
                                                        "navigationEndpoint": {
                                                            "watchEndpoint": { "videoId": "dX3k_QDnzHE" }
                                                        },
                                                        "thumbnailRenderer": {
                                                            "musicThumbnailRenderer": {
                                                                "thumbnail": {
                                                                    "thumbnails": [{ "url": "https://img.example/m83.jpg", "width": 400, "height": 400 }]
                                                                }
                                                            }
                                                        }
                                                    }
                                                },
                                                {
                                                    "musicTwoRowItemRenderer": {
                                                        "title": { "runs": [{ "text": "Hurry Up, We're Dreaming" }] },
                                                        "subtitle": { "runs": [{ "text": "Album" }, { "text": " • " }, { "text": "M83" }, { "text": " • " }, { "text": "2011" }] },
                                                        "navigationEndpoint": {
                                                            "browseEndpoint": {
                                                                "browseId": "MPREb_hurryup",
                                                                "browseEndpointContextSupportedConfigs": {
                                                                    "browseEndpointContextMusicConfig": {
                                                                        "pageType": "MUSIC_PAGE_TYPE_ALBUM"
                                                                    }
                                                                }
                                                            }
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

        let feed = parse_home_feed_response(&home_fixture);
        assert_eq!(feed.len(), 1);
        assert_eq!(feed[0].title, "Quick picks");
        assert_eq!(feed[0].tracks.len(), 1);
        assert_eq!(feed[0].tracks[0].id, "dX3k_QDnzHE");
        assert_eq!(feed[0].tracks[0].duration_ms, 243_000);
        assert_eq!(feed[0].albums.len(), 1);
        assert_eq!(feed[0].albums[0].id, "MPREb_hurryup");
        assert_eq!(feed[0].albums[0].release_year, Some(2011));

        let playlist_fixture = json!({
            "contents": {
                "twoColumnBrowseResultsRenderer": {
                    "secondaryContents": {
                        "sectionListRenderer": {
                            "contents": [{
                                "musicPlaylistShelfRenderer": {
                                    "contents": [{
                                        "musicResponsiveListItemRenderer": {
                                            "playlistItemData": { "videoId": "vid_pl_1" },
                                            "flexColumns": [
                                                {
                                                    "musicResponsiveListItemFlexColumnRenderer": {
                                                        "text": { "runs": [{ "text": "Track One" }] }
                                                    }
                                                },
                                                {
                                                    "musicResponsiveListItemFlexColumnRenderer": {
                                                        "text": { "runs": [{ "text": "Artist Alpha" }] }
                                                    }
                                                },
                                                {
                                                    "musicResponsiveListItemFlexColumnRenderer": {
                                                        "text": { "runs": [{ "text": "Album Beta" }] }
                                                    }
                                                }
                                            ],
                                            "fixedColumns": [{
                                                "musicResponsiveListItemFixedColumnRenderer": {
                                                    "text": { "runs": [{ "text": "1:02:03" }] }
                                                }
                                            }]
                                        }
                                    }]
                                }
                            }]
                        }
                    }
                }
            }
        });

        let tracks = parse_playlist_tracks_response(&playlist_fixture);
        assert_eq!(tracks.len(), 1);
        assert_eq!(tracks[0].id, "vid_pl_1");
        assert_eq!(tracks[0].artists, vec!["Artist Alpha"]);
        assert_eq!(tracks[0].album.as_deref(), Some("Album Beta"));
        assert_eq!(tracks[0].duration_ms, 3_723_000);
    }

    #[test]
    fn selects_adaptive_audio_formats_across_quality_tiers() {
        let player_fixture = json!({
            "streamingData": {
                "adaptiveFormats": [
                    {
                        "itag": 137,
                        "mimeType": "video/mp4; codecs=\"avc1.640028\"",
                        "bitrate": 2_500_000,
                        "url": "https://rr1.googlevideo.com/videoplayback?expire=1800000000"
                    },
                    {
                        "itag": 249,
                        "mimeType": "audio/webm; codecs=\"opus\"",
                        "bitrate": 52_000,
                        "url": "https://rr1.googlevideo.com/audio52?expire=1800000000"
                    },
                    {
                        "itag": 140,
                        "mimeType": "audio/mp4; codecs=\"mp4a.40.2\"",
                        "bitrate": 130_000,
                        "url": "https://rr1.googlevideo.com/audio130?expire=1800000000"
                    },
                    {
                        "itag": 251,
                        "mimeType": "audio/webm; codecs=\"opus\"",
                        "bitrate": 165_000,
                        "url": "https://rr1.googlevideo.com/audio165?expire=1800000000"
                    },
                    {
                        "itag": 774,
                        "mimeType": "audio/webm; codecs=\"opus\"",
                        "bitrate": 256_000,
                        "signatureCipher": "s=encrypted&sp=sig&url=https://example.invalid"
                    }
                ]
            }
        });

        let formats = extract_adaptive_audio_formats(&player_fixture);
        assert_eq!(formats.len(), 3);

        let low = select_best_audio_format(&formats, StreamQuality::Low).expect("low");
        assert_eq!(low.bitrate_bps, 52_000);

        let medium = select_best_audio_format(&formats, StreamQuality::Medium).expect("medium");
        assert_eq!(medium.bitrate_bps, 130_000);

        let high = select_best_audio_format(&formats, StreamQuality::High).expect("high");
        assert_eq!(high.bitrate_bps, 165_000);

        // When YouTube Music Premium 256 kbps streams (itag 141 AAC / 774 Opus) are present, High picks 256 kbps
        let premium_formats = vec![
            AdaptiveAudioFormat {
                url: "https://example.invalid/140".into(),
                mime_type: "audio/mp4; codecs=\"mp4a.40.2\"".into(),
                bitrate_bps: 130_000,
            },
            AdaptiveAudioFormat {
                url: "https://example.invalid/251".into(),
                mime_type: "audio/webm; codecs=\"opus\"".into(),
                bitrate_bps: 160_000,
            },
            AdaptiveAudioFormat {
                url: "https://example.invalid/141".into(),
                mime_type: "audio/mp4; codecs=\"mp4a.40.2\"".into(),
                bitrate_bps: 256_000,
            },
        ];
        let best_premium = select_best_audio_format(&premium_formats, StreamQuality::High).expect("256k");
        assert_eq!(best_premium.bitrate_bps, 256_000);

        // Codec preference tie-breaker at identical bitrate
        let tied = vec![
            AdaptiveAudioFormat {
                url: "https://example.invalid/ogg".into(),
                mime_type: "audio/ogg".into(),
                bitrate_bps: 128_000,
            },
            AdaptiveAudioFormat {
                url: "https://example.invalid/mp4".into(),
                mime_type: "audio/mp4; codecs=\"mp4a.40.2\"".into(),
                bitrate_bps: 128_000,
            },
        ];
        let preferred = select_best_audio_format(&tied, StreamQuality::High).expect("preferred");
        assert_eq!(preferred.url, "https://example.invalid/mp4");
    }

    #[test]
    fn extracts_expire_timestamp_from_stream_url() {
        let url_with_expire = "https://rr2---sn-4g5ednsz.googlevideo.com/videoplayback?id=123&expire=1735689600&itag=251";
        assert_eq!(extract_expire_timestamp(url_with_expire), Some(1_735_689_600));

        let url_without_expire = "https://rr2---sn-4g5ednsz.googlevideo.com/videoplayback?itag=251";
        assert_eq!(extract_expire_timestamp(url_without_expire), None);

        let url_invalid_expire = "https://rr2---sn-4g5ednsz.googlevideo.com/videoplayback?expire=notanumber";
        assert_eq!(extract_expire_timestamp(url_invalid_expire), None);

        assert_eq!(extract_expire_timestamp("not a valid url"), None);
    }

    #[test]
    fn cross_provider_track_matching_and_ytdlp_parsing() {
        let target = Track {
            id: "mock-1".into(),
            plugin_id: "mock".into(),
            title: "Midnight Signal".into(),
            artists: vec!["Signal Runner".into()],
            album: Some("Neon Horizon".into()),
            album_id: None,
            duration_ms: 215_000,
            isrc: None,
            artwork_url: None,
            explicit: None,
        };

        let candidates = vec![
            Track {
                id: "wrong-live".into(),
                plugin_id: "ytmusic".into(),
                title: "Midnight Signal (Live Acoustic Cover)".into(),
                artists: vec!["Someone Else".into()],
                album: None,
                album_id: None,
                duration_ms: 250_000,
                isrc: None,
                artwork_url: None,
                explicit: None,
            },
            Track {
                id: "exact-match".into(),
                plugin_id: "ytmusic".into(),
                title: "Midnight Signal".into(),
                artists: vec!["Signal Runner".into()],
                album: Some("Neon Horizon".into()),
                album_id: None,
                duration_ms: 215_500,
                isrc: None,
                artwork_url: None,
                explicit: None,
            },
        ];

        let matched = pick_best_track_match(&target, &candidates).expect("match");
        assert_eq!(matched.id, "exact-match");

        let ytdlp_line = json!({
            "url": "https://rr1.googlevideo.com/videoplayback?expire=1799999999",
            "ext": "webm",
            "acodec": "opus",
            "abr": 129.4,
            "http_headers": {
                "User-Agent": "Mozilla/5.0"
            }
        })
        .to_string();

        let stream = parse_ytdlp_json("exact-match", &ytdlp_line).expect("yt-dlp stream");
        assert_eq!(stream.bitrate, 129);
        assert_eq!(stream.mime_type, "audio/webm; codecs=\"opus\"");
        assert_eq!(stream.expires_at, Some(1_799_999_999));
        assert_eq!(stream.resolver_plugin_id, "ytmusic");
        assert_eq!(stream.resolved_track_id.as_deref(), Some("exact-match"));
        assert_eq!(
            stream
                .headers
                .as_ref()
                .and_then(|h| h.get("User-Agent"))
                .map(String::as_str),
            Some("Mozilla/5.0")
        );
    }

    #[test]
    fn parses_video_search_and_filters_view_counts() {
        let fixture = json!({
            "contents": {
                "tabbedSearchResultsRenderer": {
                    "tabs": [{
                        "tabRenderer": {
                            "content": {
                                "sectionListRenderer": {
                                    "contents": [{
                                        "musicShelfRenderer": {
                                            "title": { "runs": [{ "text": "Videos" }] },
                                            "contents": [
                                                {
                                                    "musicResponsiveListItemRenderer": {
                                                        "playlistItemData": { "videoId": "FYsWM8BR9YM" },
                                                        "thumbnail": {
                                                            "musicThumbnailRenderer": {
                                                                "thumbnail": {
                                                                    "thumbnails": [
                                                                        { "url": "https://i.ytimg.com/vi/FYsWM8BR9YM/hqdefault.jpg", "width": 480, "height": 360 }
                                                                    ]
                                                                }
                                                            }
                                                        },
                                                        "flexColumns": [
                                                            {
                                                                "musicResponsiveListItemFlexColumnRenderer": {
                                                                    "text": { "runs": [{ "text": "YEAT - All Money" }] }
                                                                }
                                                            },
                                                            {
                                                                "musicResponsiveListItemFlexColumnRenderer": {
                                                                    "text": {
                                                                        "runs": [
                                                                            { "text": "Video" },
                                                                            { "text": " • " },
                                                                            { "text": "YEAT Archive" },
                                                                            { "text": " • " },
                                                                            { "text": "1.4M views" },
                                                                            { "text": " • " },
                                                                            { "text": "2:44" }
                                                                        ]
                                                                    }
                                                                }
                                                            }
                                                        ]
                                                    }
                                                },
                                                {
                                                    "musicResponsiveListItemRenderer": {
                                                        "playlistItemData": { "videoId": "live_vid_1" },
                                                        "flexColumns": [
                                                            {
                                                                "musicResponsiveListItemFlexColumnRenderer": {
                                                                    "text": { "runs": [{ "text": "Ocean Waves Live" }] }
                                                                }
                                                            },
                                                            {
                                                                "musicResponsiveListItemFlexColumnRenderer": {
                                                                    "text": {
                                                                        "runs": [
                                                                            { "text": "Sea View" },
                                                                            { "text": " • " },
                                                                            { "text": "500 watching" },
                                                                            { "text": " • " },
                                                                            { "text": "1 view" }
                                                                        ]
                                                                    }
                                                                }
                                                            }
                                                        ]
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

        let result = parse_search_response(&fixture, SearchType::Video);
        assert_eq!(result.tracks.len(), 2);

        let yeat = &result.tracks[0];
        assert_eq!(yeat.id, "FYsWM8BR9YM");
        assert_eq!(yeat.title, "YEAT - All Money");
        assert_eq!(yeat.artists, vec!["YEAT Archive"]);
        assert_eq!(yeat.album, None);
        assert_eq!(yeat.duration_ms, 164_000);
        assert_eq!(
            yeat.artwork_url.as_deref(),
            Some("https://i.ytimg.com/vi/FYsWM8BR9YM/hqdefault.jpg")
        );

        let live = &result.tracks[1];
        assert_eq!(live.artists, vec!["Sea View"]);
        assert_eq!(live.album, None);
    }

    #[test]
    fn merges_and_deduplicates_all_search_results() {
        let songs = SearchResult {
            tracks: vec![
                Track {
                    id: "song_1".into(),
                    plugin_id: "ytmusic".into(),
                    title: "Song One".into(),
                    artists: vec!["Artist A".into()],
                    album: Some("Album A".into()),
                    album_id: Some("MPREb_a".into()),
                    duration_ms: 200_000,
                    isrc: None,
                    artwork_url: None,
                    explicit: None,
                },
                Track {
                    id: "FYsWM8BR9YM".into(),
                    plugin_id: "ytmusic".into(),
                    title: "YEAT - All Money".into(),
                    artists: vec![],
                    album: None,
                    album_id: None,
                    duration_ms: 0,
                    isrc: None,
                    artwork_url: None,
                    explicit: None,
                },
            ],
            ..Default::default()
        };

        let videos = SearchResult {
            tracks: vec![Track {
                id: "FYsWM8BR9YM".into(),
                plugin_id: "ytmusic".into(),
                title: "YEAT - All Money".into(),
                artists: vec!["YEAT".into()],
                album: None,
                album_id: None,
                duration_ms: 164_000,
                isrc: None,
                artwork_url: Some("https://img.example/yeat.jpg".into()),
                explicit: None,
            }],
            ..Default::default()
        };

        let unfiltered = SearchResult {
            tracks: vec![Track {
                id: "song_1".into(),
                plugin_id: "ytmusic".into(),
                title: "Song One".into(),
                artists: vec!["Artist A".into()],
                album: None,
                album_id: None,
                duration_ms: 200_000,
                isrc: None,
                artwork_url: None,
                explicit: None,
            }],
            albums: vec![Album {
                id: "MPREb_a".into(),
                plugin_id: "ytmusic".into(),
                title: "Album A".into(),
                artists: vec!["Artist A".into()],
                artwork_url: None,
                release_year: Some(2024),
                track_count: Some(10),
            }],
            artists: vec![Artist {
                id: "UC_a".into(),
                plugin_id: "ytmusic".into(),
                name: "Artist A".into(),
                artwork_url: None,
                followers: None,
            }],
            playlists: vec![],
        };

        let merged = merge_all_search_results(songs, videos, unfiltered);
        assert_eq!(merged.tracks.len(), 2);
        assert_eq!(merged.tracks[0].id, "song_1");
        assert_eq!(merged.tracks[1].id, "FYsWM8BR9YM");
        // Enriched from video duplicate
        assert_eq!(merged.tracks[1].artists, vec!["YEAT"]);
        assert_eq!(merged.tracks[1].duration_ms, 164_000);
        assert_eq!(
            merged.tracks[1].artwork_url.as_deref(),
            Some("https://img.example/yeat.jpg")
        );
        assert_eq!(merged.albums.len(), 1);
        assert_eq!(merged.artists.len(), 1);
    }

    #[test]
    fn parses_album_artist_suggestions_and_related_fixtures() {
        let album_fixture = json!({
            "header": {
                "musicDetailHeaderRenderer": {
                    "title": { "runs": [{ "text": "Neon Horizon" }] },
                    "subtitle": {
                        "runs": [
                            { "text": "Album" },
                            { "text": " • " },
                            {
                                "text": "Signal Runner",
                                "navigationEndpoint": {
                                    "browseEndpoint": {
                                        "browseId": "UC_signal",
                                        "browseEndpointContextSupportedConfigs": {
                                            "browseEndpointContextMusicConfig": {
                                                "pageType": "MUSIC_PAGE_TYPE_ARTIST"
                                            }
                                        }
                                    }
                                }
                            },
                            { "text": " • " },
                            { "text": "2024" }
                        ]
                    },
                    "secondSubtitle": { "runs": [{ "text": "1 song" }] },
                    "thumbnail": {
                        "croppedSquareThumbnailRenderer": {
                            "thumbnail": {
                                "thumbnails": [{ "url": "https://img.example/album.jpg", "width": 544, "height": 544 }]
                            }
                        }
                    }
                }
            },
            "contents": {
                "singleColumnBrowseResultsRenderer": {
                    "tabs": [{
                        "tabRenderer": {
                            "content": {
                                "sectionListRenderer": {
                                    "contents": [{
                                        "musicShelfRenderer": {
                                            "contents": [{
                                                "musicResponsiveListItemRenderer": {
                                                    "playlistItemData": { "videoId": "alb_trk_1" },
                                                    "flexColumns": [{
                                                        "musicResponsiveListItemFlexColumnRenderer": {
                                                            "text": { "runs": [{ "text": "Midnight Signal" }] }
                                                        }
                                                    }],
                                                    "fixedColumns": [{
                                                        "musicResponsiveListItemFixedColumnRenderer": {
                                                            "text": { "runs": [{ "text": "3:35" }] }
                                                        }
                                                    }]
                                                }
                                            }]
                                        }
                                    }]
                                }
                            }
                        }
                    }]
                }
            }
        });

        let album_detail = parse_album_detail_response("MPREb_neon", &album_fixture).unwrap();
        assert_eq!(album_detail.album.title, "Neon Horizon");
        assert_eq!(album_detail.album.artists, vec!["Signal Runner"]);
        assert_eq!(album_detail.album.release_year, Some(2024));
        assert_eq!(album_detail.album.track_count, Some(1));
        assert_eq!(album_detail.tracks.len(), 1);
        assert_eq!(album_detail.tracks[0].album.as_deref(), Some("Neon Horizon"));
        assert_eq!(album_detail.tracks[0].album_id.as_deref(), Some("MPREb_neon"));
        assert_eq!(
            album_detail.tracks[0].artwork_url.as_deref(),
            Some("https://img.example/album.jpg")
        );
        assert_eq!(album_detail.tracks[0].artists, vec!["Signal Runner"]);

        let artist_fixture = json!({
            "header": {
                "musicImmersiveHeaderRenderer": {
                    "title": { "runs": [{ "text": "Signal Runner" }] },
                    "thumbnail": {
                        "musicThumbnailRenderer": {
                            "thumbnail": {
                                "thumbnails": [{ "url": "https://img.example/artist.jpg", "width": 800, "height": 800 }]
                            }
                        }
                    }
                }
            },
            "contents": {
                "singleColumnBrowseResultsRenderer": {
                    "tabs": [{
                        "tabRenderer": {
                            "content": {
                                "sectionListRenderer": {
                                    "contents": [
                                        {
                                            "musicShelfRenderer": {
                                                "title": { "runs": [{ "text": "Songs" }] },
                                                "contents": [{
                                                    "musicResponsiveListItemRenderer": {
                                                        "playlistItemData": { "videoId": "top_1" },
                                                        "flexColumns": [{
                                                            "musicResponsiveListItemFlexColumnRenderer": {
                                                                "text": { "runs": [{ "text": "Top Hit" }] }
                                                            }
                                                        }]
                                                    }
                                                }]
                                            }
                                        },
                                        {
                                            "musicCarouselShelfRenderer": {
                                                "header": {
                                                    "musicCarouselShelfBasicHeaderRenderer": {
                                                        "title": { "runs": [{ "text": "Albums" }] }
                                                    }
                                                },
                                                "contents": [{
                                                    "musicTwoRowItemRenderer": {
                                                        "title": { "runs": [{ "text": "Debut LP" }] },
                                                        "subtitle": { "runs": [{ "text": "2022" }] },
                                                        "navigationEndpoint": {
                                                            "browseEndpoint": { "browseId": "MPREb_lp1" }
                                                        }
                                                    }
                                                }]
                                            }
                                        },
                                        {
                                            "musicCarouselShelfRenderer": {
                                                "header": {
                                                    "musicCarouselShelfBasicHeaderRenderer": {
                                                        "title": { "runs": [{ "text": "Singles & EPs" }] }
                                                    }
                                                },
                                                "contents": [{
                                                    "musicTwoRowItemRenderer": {
                                                        "title": { "runs": [{ "text": "Night EP" }] },
                                                        "subtitle": { "runs": [{ "text": "Single" }, { "text": " • " }, { "text": "2025" }] },
                                                        "navigationEndpoint": {
                                                            "browseEndpoint": { "browseId": "MPREb_ep1" }
                                                        }
                                                    }
                                                }]
                                            }
                                        }
                                    ]
                                }
                            }
                        }
                    }]
                }
            }
        });

        let artist_detail = parse_artist_detail_response("UC_signal", &artist_fixture).unwrap();
        assert_eq!(artist_detail.artist.name, "Signal Runner");
        assert_eq!(artist_detail.top_tracks.len(), 1);
        assert_eq!(artist_detail.top_tracks[0].artists, vec!["Signal Runner"]);
        assert_eq!(artist_detail.albums.len(), 1);
        assert_eq!(artist_detail.albums[0].release_year, Some(2022));
        assert_eq!(artist_detail.singles.len(), 1);
        assert_eq!(artist_detail.singles[0].title, "Night EP");

        let suggestions_fixture = json!({
            "contents": [{
                "searchSuggestionsSectionRenderer": {
                    "contents": [
                        {
                            "historySuggestionRenderer": {
                                "suggestion": { "runs": [{ "text": "yeat" }] }
                            }
                        },
                        {
                            "searchSuggestionRenderer": {
                                "suggestion": { "runs": [{ "text": "yeat " }, { "text": "all money" }] }
                            }
                        },
                        {
                            "searchSuggestionRenderer": {
                                "suggestion": { "runs": [{ "text": "yeat" }] }
                            }
                        }
                    ]
                }
            }]
        });
        let suggestions = parse_search_suggestions_response(&suggestions_fixture);
        assert_eq!(suggestions, vec!["yeat", "yeat all money"]);

        let related_fixture = json!({
            "contents": {
                "singleColumnMusicWatchNextResultsRenderer": {
                    "tabbedRenderer": {
                        "watchNextTabbedResultsRenderer": {
                            "tabs": [{
                                "tabRenderer": {
                                    "content": {
                                        "musicQueueRenderer": {
                                            "content": {
                                                "playlistPanelRenderer": {
                                                    "contents": [
                                                        {
                                                            "playlistPanelVideoRenderer": {
                                                                "videoId": "seed_vid",
                                                                "title": { "runs": [{ "text": "Seed Track" }] }
                                                            }
                                                        },
                                                        {
                                                            "playlistPanelVideoRenderer": {
                                                                "videoId": "rel_vid_1",
                                                                "title": { "runs": [{ "text": "Next Track" }] },
                                                                "longBylineText": {
                                                                    "runs": [
                                                                        {
                                                                            "text": "Related Artist",
                                                                            "navigationEndpoint": {
                                                                                "browseEndpoint": {
                                                                                    "browseId": "UC_rel",
                                                                                    "browseEndpointContextSupportedConfigs": {
                                                                                        "browseEndpointContextMusicConfig": {
                                                                                            "pageType": "MUSIC_PAGE_TYPE_ARTIST"
                                                                                        }
                                                                                    }
                                                                                }
                                                                            }
                                                                        },
                                                                        { "text": " • " },
                                                                        { "text": "2024" }
                                                                    ]
                                                                },
                                                                "lengthText": { "runs": [{ "text": "3:12" }] },
                                                                "thumbnail": {
                                                                    "thumbnails": [{ "url": "https://img.example/rel.jpg", "width": 200, "height": 200 }]
                                                                }
                                                            }
                                                        }
                                                    ]
                                                }
                                            }
                                        }
                                    }
                                }
                            }]
                        }
                    }
                }
            }
        });
        let related = parse_related_tracks_response(&related_fixture, "seed_vid");
        assert_eq!(related.len(), 1);
        assert_eq!(related[0].id, "rel_vid_1");
        assert_eq!(related[0].artists, vec!["Related Artist"]);
        assert_eq!(related[0].duration_ms, 192_000);
    }

    #[test]
    fn computes_sha1_and_sapisidhash_headers() {
        assert_eq!(
            sha1_hex(b"abc"),
            "a9993e364706816aba3e25717850c26c9cd0d89d"
        );

        let ts = 1_700_000_000i64;
        let expected_hash = sha1_hex(b"1700000000 secret_sapi https://music.youtube.com");
        let auth = build_sapisidhash_header(
            "SID=foo; SAPISID=secret_sapi; HSID=bar",
            "https://music.youtube.com",
            ts,
        )
        .expect("SAPISIDHASH");
        assert_eq!(auth, format!("SAPISIDHASH {ts}_{expected_hash}"));

        let secure_hash = sha1_hex(b"1700000000 secure_val https://www.youtube.com");
        let secure_auth = build_sapisidhash_header(
            "__Secure-3PAPISID=secure_val",
            "https://www.youtube.com",
            ts,
        )
        .expect("3PAPISID hash");
        assert_eq!(secure_auth, format!("SAPISIDHASH {ts}_{secure_hash}"));

        assert!(build_sapisidhash_header("SID=only", "https://music.youtube.com", ts).is_none());
    }

    #[tokio::test]
    async fn resolve_stream_rejects_empty_id_and_supports_fallback_hook() {
        let fallback: StreamFallbackFn = Arc::new(|watch_url| {
            Box::pin(async move {
                Ok(AudioStream {
                    url: format!("https://fallback.invalid/audio?src={watch_url}"),
                    mime_type: "audio/webm".into(),
                    bitrate: 192,
                    expires_at: None,
                    headers: None,
                    resolver_plugin_id: "ytmusic".into(),
                    resolved_track_id: None,
                })
            })
        });

        let plugin = YtMusicPlugin::new()
            .expect("plugin init")
            .with_stream_fallback(fallback);
        plugin.set_cookie(Some("SAPISID=test_value".into())).await;

        let empty_track = Track {
            id: "   ".into(),
            plugin_id: "ytmusic".into(),
            title: "Empty".into(),
            artists: vec![],
            album: None,
            album_id: None,
            duration_ms: 0,
            isrc: None,
            artwork_url: None,
            explicit: None,
        };
        let err = plugin
            .resolve_stream(&empty_track, StreamQuality::High)
            .await
            .unwrap_err();
        assert!(matches!(err, PluginError::NotFound(_)));

        let yt_track = Track {
            id: "00000000000".into(),
            plugin_id: "ytmusic".into(),
            title: "Unavailable Test Track".into(),
            artists: vec!["Test Artist".into()],
            album: None,
            album_id: None,
            duration_ms: 164_000,
            isrc: None,
            artwork_url: None,
            explicit: None,
        };
        let stream = plugin
            .resolve_stream(&yt_track, StreamQuality::High)
            .await
            .expect("fallback should resolve stream when network is unavailable");
        assert_eq!(
            stream.url,
            "https://fallback.invalid/audio?src=https://www.youtube.com/watch?v=00000000000"
        );
        assert_eq!(stream.resolved_track_id.as_deref(), Some("00000000000"));
    }

    #[test]
    fn selects_best_h264_mp4_video_format_with_progressive_fallback() {
        let player_fixture = json!({
            "streamingData": {
                "formats": [
                    {
                        "itag": 18,
                        "mimeType": "video/mp4; codecs=\"avc1.42001E, mp4a.40.2\"",
                        "width": 640,
                        "height": 360,
                        "bitrate": 500_000,
                        "url": "https://rr1.googlevideo.com/prog360"
                    }
                ],
                "adaptiveFormats": [
                    {
                        "itag": 247,
                        "mimeType": "video/webm; codecs=\"vp9\"",
                        "width": 1280,
                        "height": 720,
                        "bitrate": 1_200_000,
                        "url": "https://rr1.googlevideo.com/vp9_720"
                    },
                    {
                        "itag": 398,
                        "mimeType": "video/mp4; codecs=\"av01.0.05M.08\"",
                        "width": 1280,
                        "height": 720,
                        "bitrate": 900_000,
                        "url": "https://rr1.googlevideo.com/av01_720"
                    },
                    {
                        "itag": 135,
                        "mimeType": "video/mp4; codecs=\"avc1.4d401f\"",
                        "width": 854,
                        "height": 480,
                        "bitrate": 800_000,
                        "url": "https://rr1.googlevideo.com/avc1_480"
                    },
                    {
                        "itag": 136,
                        "mimeType": "video/mp4; codecs=\"avc1.4d401f\"",
                        "width": 1280,
                        "height": 720,
                        "bitrate": 1_800_000,
                        "url": "https://rr1.googlevideo.com/avc1_720"
                    },
                    {
                        "itag": 137,
                        "mimeType": "video/mp4; codecs=\"avc1.640028\"",
                        "width": 1920,
                        "height": 1080,
                        "bitrate": 3_200_000,
                        "url": "https://rr1.googlevideo.com/avc1_1080"
                    }
                ]
            }
        });

        let (adaptive, progressive) = extract_video_formats(&player_fixture);
        let best = select_best_video_format(&adaptive, &progressive).expect("best video");
        assert_eq!(best.url, "https://rr1.googlevideo.com/avc1_720");
        assert_eq!(best.height, Some(720));

        // When adaptive has no avc1 <=720p, falls back to progressive itag 18/22
        let prog_only_fixture = json!({
            "streamingData": {
                "formats": [
                    {
                        "itag": 18,
                        "mimeType": "video/mp4; codecs=\"avc1.42001E, mp4a.40.2\"",
                        "width": 640,
                        "height": 360,
                        "bitrate": 500_000,
                        "url": "https://rr1.googlevideo.com/prog360"
                    },
                    {
                        "itag": 22,
                        "mimeType": "video/mp4; codecs=\"avc1.64001F, mp4a.40.2\"",
                        "width": 1280,
                        "height": 720,
                        "bitrate": 1_500_000,
                        "url": "https://rr1.googlevideo.com/prog720"
                    }
                ],
                "adaptiveFormats": [
                    {
                        "itag": 247,
                        "mimeType": "video/webm; codecs=\"vp9\"",
                        "width": 1280,
                        "height": 720,
                        "bitrate": 1_200_000,
                        "url": "https://rr1.googlevideo.com/vp9_720"
                    }
                ]
            }
        });
        let (ad2, pr2) = extract_video_formats(&prog_only_fixture);
        let best2 = select_best_video_format(&ad2, &pr2).expect("progressive fallback");
        assert_eq!(best2.url, "https://rr1.googlevideo.com/prog720");
        assert_eq!(best2.height, Some(720));

        let ytdlp_video = json!({
            "url": "https://rr1.googlevideo.com/video720",
            "ext": "mp4",
            "vcodec": "avc1.4d401f",
            "width": 1280,
            "height": 720,
            "http_headers": { "User-Agent": "Mozilla/5.0" }
        })
        .to_string();
        let parsed = parse_ytdlp_video_json("vid-1", &ytdlp_video).expect("yt-dlp video");
        assert_eq!(parsed.url, "https://rr1.googlevideo.com/video720");
        assert_eq!(parsed.width, Some(1280));
        assert_eq!(parsed.height, Some(720));
        assert!(parsed.mime_type.contains("avc1"));
    }
}
