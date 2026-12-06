use std::collections::HashMap;

use agmusic_plugin_api::{
    Album, Artist, AudioStream, CatalogPlugin, FeedSection, LyricLine, Lyrics, LyricsPlugin,
    Plugin, PluginError, PluginManifest, PluginResult, Playlist, SearchResult, SearchType,
    StreamQuality, StreamResolverPlugin, Track,
};
use async_trait::async_trait;
use chrono::Utc;

const PLUGIN_ID: &str = "mock";
const STREAM_TTL_SECONDS: i64 = 21_600;
const STREAM_MIME_TYPE: &str = "audio/webm; codecs=opus";

/// Built-in mock plugin providing a deterministic catalog, stream resolver, and synced lyrics.
pub struct MockPlugin {
    manifest: PluginManifest,
    tracks: Vec<Track>,
    albums: Vec<Album>,
    artists: Vec<Artist>,
    playlists: Vec<Playlist>,
    playlist_tracks: HashMap<String, Vec<String>>,
}

impl MockPlugin {
    /// Creates a new [`MockPlugin`] by parsing the embedded `plugin.json` manifest
    /// and seeding curated sample metadata.
    pub fn new() -> PluginResult<Self> {
        let manifest = PluginManifest::from_json_str(include_str!("../plugin.json"))?;
        let tracks = seed_tracks();
        let albums = seed_albums();
        let artists = seed_artists();
        let (playlists, playlist_tracks) = seed_playlists();

        Ok(Self {
            manifest,
            tracks,
            albums,
            artists,
            playlists,
            playlist_tracks,
        })
    }

    /// Finds a catalog track matching by ISRC, track ID, or normalized title and primary artist.
    fn find_matching_track(&self, track: &Track) -> Option<&Track> {
        if let Some(isrc) = track.isrc.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            if let Some(matched) = self
                .tracks
                .iter()
                .find(|candidate| candidate.isrc.as_deref().is_some_and(|c| c.eq_ignore_ascii_case(isrc)))
            {
                return Some(matched);
            }
        }

        if let Some(matched) = self.tracks.iter().find(|candidate| candidate.id == track.id) {
            return Some(matched);
        }

        let target_title = normalize_text(&track.title);
        let target_artists: Vec<String> = track.artists.iter().map(|a| normalize_text(a)).collect();

        self.tracks.iter().find(|candidate| {
            normalize_text(&candidate.title) == target_title
                && !target_artists.is_empty()
                && candidate
                    .artists
                    .iter()
                    .any(|a| target_artists.contains(&normalize_text(a)))
        })
    }

    fn filter_tracks(&self, needle: &str) -> Vec<Track> {
        self.tracks
            .iter()
            .filter(|track| {
                needle.is_empty()
                    || contains_ci(&track.title, needle)
                    || track.artists.iter().any(|artist| contains_ci(artist, needle))
                    || track.album.as_deref().is_some_and(|album| contains_ci(album, needle))
                    || track.isrc.as_deref().is_some_and(|isrc| contains_ci(isrc, needle))
            })
            .cloned()
            .collect()
    }

    fn filter_albums(&self, needle: &str) -> Vec<Album> {
        self.albums
            .iter()
            .filter(|album| {
                needle.is_empty()
                    || contains_ci(&album.title, needle)
                    || album.artists.iter().any(|artist| contains_ci(artist, needle))
            })
            .cloned()
            .collect()
    }

    fn filter_artists(&self, needle: &str) -> Vec<Artist> {
        self.artists
            .iter()
            .filter(|artist| needle.is_empty() || contains_ci(&artist.name, needle))
            .cloned()
            .collect()
    }

    fn filter_playlists(&self, needle: &str) -> Vec<Playlist> {
        self.playlists
            .iter()
            .filter(|playlist| {
                needle.is_empty()
                    || contains_ci(&playlist.title, needle)
                    || playlist
                        .description
                        .as_deref()
                        .is_some_and(|desc| contains_ci(desc, needle))
                    || playlist
                        .owner
                        .as_deref()
                        .is_some_and(|owner| contains_ci(owner, needle))
            })
            .cloned()
            .collect()
    }
}

#[async_trait]
impl Plugin for MockPlugin {
    fn manifest(&self) -> &PluginManifest {
        &self.manifest
    }

    fn as_catalog(&self) -> Option<&dyn CatalogPlugin> {
        Some(self)
    }

    fn as_stream_resolver(&self) -> Option<&dyn StreamResolverPlugin> {
        Some(self)
    }

    fn as_lyrics(&self) -> Option<&dyn LyricsPlugin> {
        Some(self)
    }
}

#[async_trait]
impl CatalogPlugin for MockPlugin {
    async fn search(&self, query: &str, search_type: SearchType) -> PluginResult<SearchResult> {
        let needle = query.trim().to_lowercase();
        let mut result = SearchResult::default();

        match search_type {
            SearchType::All => {
                result.tracks = self.filter_tracks(&needle);
                result.albums = self.filter_albums(&needle);
                result.artists = self.filter_artists(&needle);
                result.playlists = self.filter_playlists(&needle);
            }
            SearchType::Track => {
                result.tracks = self.filter_tracks(&needle);
            }
            SearchType::Video => {}
            SearchType::Album => {
                result.albums = self.filter_albums(&needle);
            }
            SearchType::Artist => {
                result.artists = self.filter_artists(&needle);
            }
            SearchType::Playlist => {
                result.playlists = self.filter_playlists(&needle);
            }
        }

        Ok(result)
    }

    async fn get_home_feed(&self) -> PluginResult<Vec<FeedSection>> {
        Ok(vec![
            FeedSection {
                id: "mock-feed-featured-tracks".to_string(),
                title: "Featured Tracks".to_string(),
                tracks: self.tracks.iter().take(5).cloned().collect(),
                albums: Vec::new(),
                playlists: Vec::new(),
            },
            FeedSection {
                id: "mock-feed-curated-playlists".to_string(),
                title: "Curated Playlists".to_string(),
                tracks: Vec::new(),
                albums: Vec::new(),
                playlists: self.playlists.clone(),
            },
        ])
    }

    async fn get_user_playlists(&self) -> PluginResult<Vec<Playlist>> {
        Ok(self.playlists.clone())
    }

    async fn get_playlist_tracks(&self, playlist_id: &str) -> PluginResult<Vec<Track>> {
        let track_ids = self
            .playlist_tracks
            .get(playlist_id)
            .ok_or_else(|| PluginError::NotFound(format!("playlist `{playlist_id}` not found")))?;

        let tracks = track_ids
            .iter()
            .filter_map(|id| self.tracks.iter().find(|track| &track.id == id).cloned())
            .collect();

        Ok(tracks)
    }
}

#[async_trait]
impl StreamResolverPlugin for MockPlugin {
    async fn resolve_stream(
        &self,
        track: &Track,
        quality: StreamQuality,
    ) -> PluginResult<AudioStream> {
        let bitrate = bitrate_for_quality(quality);
        let resolved_track_id = self
            .find_matching_track(track)
            .map(|matched| matched.id.clone())
            .unwrap_or_else(|| track.id.clone());

        let safe_id = normalize_slug(&resolved_track_id);
        let url = format!("https://mock.agmusic.invalid/streams/{safe_id}/{bitrate}kbps.opus");
        let expires_at = Some(Utc::now().timestamp() + STREAM_TTL_SECONDS);

        Ok(AudioStream {
            url,
            mime_type: STREAM_MIME_TYPE.to_string(),
            bitrate,
            expires_at,
            headers: None,
            resolver_plugin_id: PLUGIN_ID.to_string(),
            resolved_track_id: Some(resolved_track_id),
        })
    }
}

#[async_trait]
impl LyricsPlugin for MockPlugin {
    async fn get_lyrics(&self, track: &Track) -> PluginResult<Option<Lyrics>> {
        let primary_artist = track
            .artists
            .first()
            .map(String::as_str)
            .unwrap_or("Unknown Artist");

        let lines = vec![
            LyricLine {
                time_ms: 0,
                text: format!("Tuning into {}", track.title),
                translation: Some(format!("Sintonizando {}", track.title)),
            },
            LyricLine {
                time_ms: 14_500,
                text: "Neon lines flicker across the midnight glass".to_string(),
                translation: None,
            },
            LyricLine {
                time_ms: 29_000,
                text: format!("Echoes carried by {primary_artist} through static air"),
                translation: Some(format!("Ecos llevados por {primary_artist} en el aire estatico")),
            },
            LyricLine {
                time_ms: 45_500,
                text: "Every frequency holds a memory in orbit".to_string(),
                translation: None,
            },
            LyricLine {
                time_ms: 62_000,
                text: "Fade out slow before the morning signal breaks".to_string(),
                translation: None,
            },
        ];

        let plain_text = lines
            .iter()
            .map(|line| line.text.as_str())
            .collect::<Vec<_>>()
            .join("\n");

        Ok(Some(Lyrics {
            track_id: track.id.clone(),
            synced: true,
            lines,
            plain_text: Some(plain_text),
            source: PLUGIN_ID.to_string(),
        }))
    }
}

fn contains_ci(haystack: &str, lower_needle: &str) -> bool {
    haystack.to_lowercase().contains(lower_needle)
}

fn normalize_text(value: &str) -> String {
    value
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

fn normalize_slug(value: &str) -> String {
    let slug: String = value
        .chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' {
                ch.to_ascii_lowercase()
            } else {
                '-'
            }
        })
        .collect();
    let trimmed = slug.trim_matches('-');
    if trimmed.is_empty() {
        "track".to_string()
    } else {
        trimmed.to_string()
    }
}

fn bitrate_for_quality(quality: StreamQuality) -> u32 {
    match quality {
        StreamQuality::Low => 96,
        StreamQuality::Medium => 160,
        StreamQuality::High => 320,
    }
}

fn seed_artists() -> Vec<Artist> {
    vec![
        Artist {
            id: "mock-artist-1".to_string(),
            plugin_id: PLUGIN_ID.to_string(),
            name: "Signal Runner".to_string(),
            artwork_url: Some("https://mock.agmusic.invalid/art/artist-1.jpg".to_string()),
            followers: Some(128_400),
        },
        Artist {
            id: "mock-artist-2".to_string(),
            plugin_id: PLUGIN_ID.to_string(),
            name: "Kairo & The Echoes".to_string(),
            artwork_url: Some("https://mock.agmusic.invalid/art/artist-2.jpg".to_string()),
            followers: Some(84_200),
        },
        Artist {
            id: "mock-artist-3".to_string(),
            plugin_id: PLUGIN_ID.to_string(),
            name: "Mira Solis".to_string(),
            artwork_url: Some("https://mock.agmusic.invalid/art/artist-3.jpg".to_string()),
            followers: Some(215_900),
        },
        Artist {
            id: "mock-artist-4".to_string(),
            plugin_id: PLUGIN_ID.to_string(),
            name: "Velvet Static".to_string(),
            artwork_url: None,
            followers: Some(49_600),
        },
    ]
}

fn seed_albums() -> Vec<Album> {
    vec![
        Album {
            id: "mock-album-1".to_string(),
            plugin_id: PLUGIN_ID.to_string(),
            title: "Neon Horizon".to_string(),
            artists: vec!["Signal Runner".to_string()],
            artwork_url: Some("https://mock.agmusic.invalid/art/album-1.jpg".to_string()),
            release_year: Some(2024),
            track_count: Some(3),
        },
        Album {
            id: "mock-album-2".to_string(),
            plugin_id: PLUGIN_ID.to_string(),
            title: "Paper Satellites".to_string(),
            artists: vec!["Kairo & The Echoes".to_string()],
            artwork_url: Some("https://mock.agmusic.invalid/art/album-2.jpg".to_string()),
            release_year: Some(2023),
            track_count: Some(3),
        },
        Album {
            id: "mock-album-3".to_string(),
            plugin_id: PLUGIN_ID.to_string(),
            title: "Glass Frequency".to_string(),
            artists: vec!["Mira Solis".to_string(), "Velvet Static".to_string()],
            artwork_url: Some("https://mock.agmusic.invalid/art/album-3.jpg".to_string()),
            release_year: Some(2025),
            track_count: Some(3),
        },
    ]
}

fn seed_tracks() -> Vec<Track> {
    vec![
        Track {
            id: "mock-track-1".to_string(),
            plugin_id: PLUGIN_ID.to_string(),
            title: "Midnight Signal".to_string(),
            artists: vec!["Signal Runner".to_string()],
            album: Some("Neon Horizon".to_string()),
            album_id: Some("mock-album-1".to_string()),
            duration_ms: 215_000,
            isrc: Some("USRC17607839".to_string()),
            artwork_url: Some("https://mock.agmusic.invalid/art/album-1.jpg".to_string()),
            explicit: Some(false),
        },
        Track {
            id: "mock-track-2".to_string(),
            plugin_id: PLUGIN_ID.to_string(),
            title: "Cobalt Highway".to_string(),
            artists: vec!["Signal Runner".to_string()],
            album: Some("Neon Horizon".to_string()),
            album_id: Some("mock-album-1".to_string()),
            duration_ms: 198_400,
            isrc: Some("USRC17607840".to_string()),
            artwork_url: Some("https://mock.agmusic.invalid/art/album-1.jpg".to_string()),
            explicit: Some(false),
        },
        Track {
            id: "mock-track-3".to_string(),
            plugin_id: PLUGIN_ID.to_string(),
            title: "Afterglow Protocol".to_string(),
            artists: vec!["Signal Runner".to_string(), "Mira Solis".to_string()],
            album: Some("Neon Horizon".to_string()),
            album_id: Some("mock-album-1".to_string()),
            duration_ms: 242_100,
            isrc: Some("USRC17607841".to_string()),
            artwork_url: Some("https://mock.agmusic.invalid/art/album-1.jpg".to_string()),
            explicit: Some(true),
        },
        Track {
            id: "mock-track-4".to_string(),
            plugin_id: PLUGIN_ID.to_string(),
            title: "Paper Satellites".to_string(),
            artists: vec!["Kairo & The Echoes".to_string()],
            album: Some("Paper Satellites".to_string()),
            album_id: Some("mock-album-2".to_string()),
            duration_ms: 204_000,
            isrc: Some("GBAYE0601498".to_string()),
            artwork_url: Some("https://mock.agmusic.invalid/art/album-2.jpg".to_string()),
            explicit: Some(false),
        },
        Track {
            id: "mock-track-5".to_string(),
            plugin_id: PLUGIN_ID.to_string(),
            title: "Harbor Lights Drift".to_string(),
            artists: vec!["Kairo & The Echoes".to_string()],
            album: Some("Paper Satellites".to_string()),
            album_id: Some("mock-album-2".to_string()),
            duration_ms: 187_500,
            isrc: Some("GBAYE0601499".to_string()),
            artwork_url: Some("https://mock.agmusic.invalid/art/album-2.jpg".to_string()),
            explicit: Some(false),
        },
        Track {
            id: "mock-track-6".to_string(),
            plugin_id: PLUGIN_ID.to_string(),
            title: "Static Between Stations".to_string(),
            artists: vec!["Kairo & The Echoes".to_string(), "Velvet Static".to_string()],
            album: Some("Paper Satellites".to_string()),
            album_id: Some("mock-album-2".to_string()),
            duration_ms: 231_200,
            isrc: Some("GBAYE0601500".to_string()),
            artwork_url: Some("https://mock.agmusic.invalid/art/album-2.jpg".to_string()),
            explicit: Some(true),
        },
        Track {
            id: "mock-track-7".to_string(),
            plugin_id: PLUGIN_ID.to_string(),
            title: "Glass Frequency".to_string(),
            artists: vec!["Mira Solis".to_string()],
            album: Some("Glass Frequency".to_string()),
            album_id: Some("mock-album-3".to_string()),
            duration_ms: 211_800,
            isrc: Some("DEUM71704210".to_string()),
            artwork_url: Some("https://mock.agmusic.invalid/art/album-3.jpg".to_string()),
            explicit: Some(false),
        },
        Track {
            id: "mock-track-8".to_string(),
            plugin_id: PLUGIN_ID.to_string(),
            title: "Solaris Bloom".to_string(),
            artists: vec!["Mira Solis".to_string(), "Velvet Static".to_string()],
            album: Some("Glass Frequency".to_string()),
            album_id: Some("mock-album-3".to_string()),
            duration_ms: 254_300,
            isrc: Some("DEUM71704211".to_string()),
            artwork_url: Some("https://mock.agmusic.invalid/art/album-3.jpg".to_string()),
            explicit: Some(false),
        },
        Track {
            id: "mock-track-9".to_string(),
            plugin_id: PLUGIN_ID.to_string(),
            title: "Velvet Telemetry".to_string(),
            artists: vec!["Velvet Static".to_string()],
            album: Some("Glass Frequency".to_string()),
            album_id: Some("mock-album-3".to_string()),
            duration_ms: 192_600,
            isrc: Some("DEUM71704212".to_string()),
            artwork_url: None,
            explicit: Some(false),
        },
    ]
}

fn seed_playlists() -> (Vec<Playlist>, HashMap<String, Vec<String>>) {
    let p1_tracks = vec![
        "mock-track-1".to_string(),
        "mock-track-3".to_string(),
        "mock-track-4".to_string(),
        "mock-track-7".to_string(),
        "mock-track-9".to_string(),
    ];
    let p2_tracks = vec![
        "mock-track-2".to_string(),
        "mock-track-5".to_string(),
        "mock-track-6".to_string(),
        "mock-track-8".to_string(),
    ];

    let playlists = vec![
        Playlist {
            id: "mock-playlist-1".to_string(),
            plugin_id: PLUGIN_ID.to_string(),
            title: "Late Night Signals".to_string(),
            description: Some("Atmospheric synth and nocturnal electronic cuts.".to_string()),
            owner: Some("AGMusic Editorial".to_string()),
            artwork_url: Some("https://mock.agmusic.invalid/art/playlist-1.jpg".to_string()),
            track_count: p1_tracks.len() as u32,
        },
        Playlist {
            id: "mock-playlist-2".to_string(),
            plugin_id: PLUGIN_ID.to_string(),
            title: "Synth & Static Essentials".to_string(),
            description: Some("High-energy tracks from the mock catalog.".to_string()),
            owner: Some("Mock Listener".to_string()),
            artwork_url: Some("https://mock.agmusic.invalid/art/playlist-2.jpg".to_string()),
            track_count: p2_tracks.len() as u32,
        },
    ];

    let mut map = HashMap::new();
    map.insert("mock-playlist-1".to_string(), p1_tracks);
    map.insert("mock-playlist-2".to_string(), p2_tracks);

    (playlists, map)
}

#[cfg(test)]
mod tests {
    use agmusic_plugin_api::PluginCapability;

    use super::*;

    #[test]
    fn manifest_parses_with_expected_metadata_and_capabilities() {
        let plugin = MockPlugin::new().expect("mock plugin should initialize");
        let manifest = plugin.manifest();

        assert_eq!(manifest.id, "mock");
        assert_eq!(manifest.name, "Mock Music Provider");
        assert!(manifest.has_capability(PluginCapability::Catalog));
        assert!(manifest.has_capability(PluginCapability::StreamResolver));
        assert!(manifest.has_capability(PluginCapability::Lyrics));
        assert!(!manifest.has_capability(PluginCapability::Scrobbler));

        assert!(plugin.as_catalog().is_some());
        assert!(plugin.as_stream_resolver().is_some());
        assert!(plugin.as_lyrics().is_some());
        assert!(plugin.as_scrobbler().is_none());
    }

    #[tokio::test]
    async fn search_filters_by_search_type_and_handles_empty_query() {
        let plugin = MockPlugin::new().expect("mock plugin should initialize");

        let all_tracks = plugin.search("", SearchType::Track).await.unwrap();
        assert_eq!(all_tracks.tracks.len(), 9);
        assert!(all_tracks.albums.is_empty());

        let isrc_match = plugin.search("usrc17607839", SearchType::Track).await.unwrap();
        assert_eq!(isrc_match.tracks.len(), 1);
        assert_eq!(isrc_match.tracks[0].id, "mock-track-1");

        let album_match = plugin.search("horizon", SearchType::Album).await.unwrap();
        assert_eq!(album_match.albums.len(), 1);
        assert_eq!(album_match.albums[0].title, "Neon Horizon");

        let artist_match = plugin.search("mira", SearchType::Artist).await.unwrap();
        assert_eq!(artist_match.artists.len(), 1);
        assert_eq!(artist_match.artists[0].name, "Mira Solis");

        let playlist_match = plugin.search("late night", SearchType::Playlist).await.unwrap();
        assert_eq!(playlist_match.playlists.len(), 1);
        assert_eq!(playlist_match.playlists[0].id, "mock-playlist-1");

        let all_signal = plugin.search("signal", SearchType::All).await.unwrap();
        assert!(!all_signal.tracks.is_empty());
        assert!(!all_signal.artists.is_empty());
        assert!(!all_signal.albums.is_empty());
        assert!(!all_signal.playlists.is_empty());

        let video_res = plugin.search("signal", SearchType::Video).await.unwrap();
        assert!(video_res.tracks.is_empty());
    }

    #[tokio::test]
    async fn playlists_and_feed_return_expected_items_and_not_found_error() {
        let plugin = MockPlugin::new().expect("mock plugin should initialize");

        let feed = plugin.get_home_feed().await.unwrap();
        assert_eq!(feed.len(), 2);
        assert!(!feed[0].tracks.is_empty());
        assert_eq!(feed[1].playlists.len(), 2);

        let playlists = plugin.get_user_playlists().await.unwrap();
        assert_eq!(playlists.len(), 2);

        let tracks = plugin.get_playlist_tracks("mock-playlist-1").await.unwrap();
        assert_eq!(tracks.len(), 5);

        let err = plugin.get_playlist_tracks("does-not-exist").await.unwrap_err();
        assert!(matches!(err, PluginError::NotFound(_)));
    }

    #[tokio::test]
    async fn resolve_stream_respects_quality_tiers_expiration_and_cross_provider_tracks() {
        let plugin = MockPlugin::new().expect("mock plugin should initialize");
        let now = Utc::now().timestamp();

        let cross_provider_by_isrc = Track {
            id: "spotify-999".to_string(),
            plugin_id: "spotify".to_string(),
            title: "Different Title".to_string(),
            artists: vec!["Other".to_string()],
            album: None,
            album_id: None,
            duration_ms: 215_000,
            isrc: Some("USRC17607839".to_string()),
            artwork_url: None,
            explicit: None,
        };

        let low = plugin
            .resolve_stream(&cross_provider_by_isrc, StreamQuality::Low)
            .await
            .unwrap();
        assert_eq!(low.bitrate, 96);
        assert_eq!(low.mime_type, "audio/webm; codecs=opus");
        assert_eq!(low.resolver_plugin_id, "mock");
        assert_eq!(low.resolved_track_id.as_deref(), Some("mock-track-1"));
        assert!(low.expires_at.is_some_and(|ts| ts >= now + 21_500));

        let medium = plugin
            .resolve_stream(&cross_provider_by_isrc, StreamQuality::Medium)
            .await
            .unwrap();
        assert_eq!(medium.bitrate, 160);

        let unmatched_track = Track {
            id: "ext-track-42".to_string(),
            plugin_id: "external".to_string(),
            title: "Unlisted Odyssey".to_string(),
            artists: vec!["External Artist".to_string()],
            album: None,
            album_id: None,
            duration_ms: 180_000,
            isrc: None,
            artwork_url: None,
            explicit: None,
        };

        let high = plugin
            .resolve_stream(&unmatched_track, StreamQuality::High)
            .await
            .unwrap();
        assert_eq!(high.bitrate, 320);
        assert_eq!(high.resolver_plugin_id, "mock");
        assert_eq!(high.resolved_track_id.as_deref(), Some("ext-track-42"));
    }

    #[tokio::test]
    async fn get_lyrics_returns_synced_lines_with_translations_and_plain_text() {
        let plugin = MockPlugin::new().expect("mock plugin should initialize");
        let track = Track {
            id: "mock-track-1".to_string(),
            plugin_id: "mock".to_string(),
            title: "Midnight Signal".to_string(),
            artists: vec!["Signal Runner".to_string()],
            album: Some("Neon Horizon".to_string()),
            album_id: Some("mock-album-1".to_string()),
            duration_ms: 215_000,
            isrc: Some("USRC17607839".to_string()),
            artwork_url: None,
            explicit: Some(false),
        };

        let lyrics = plugin
            .get_lyrics(&track)
            .await
            .unwrap()
            .expect("mock lyrics should exist");
        assert_eq!(lyrics.track_id, "mock-track-1");
        assert!(lyrics.synced);
        assert_eq!(lyrics.source, "mock");
        assert!((4..=6).contains(&lyrics.lines.len()));
        assert!(lyrics.lines.iter().any(|line| line.translation.is_some()));
        assert!(lyrics.plain_text.as_deref().is_some_and(|text| !text.is_empty()));
    }
}
