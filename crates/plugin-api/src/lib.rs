pub mod error;
pub mod manifest;
pub mod models;
pub mod traits;

pub use error::{PluginError, PluginResult};
pub use manifest::{
    OAuthConfig, PluginCapability, PluginInfo, PluginManifest, PluginPermissions, PluginSetting, SettingKind,
    PLUGIN_API_VERSION,
};
pub use models::{
    Album, AlbumDetail, Artist, ArtistDetail, AudioStream, FeedSection, ImportPage, ImportSource, LyricLine, Lyrics,
    PlaybackState, PlaybackStatus, Playlist, RepeatMode, SearchResult, SearchType,
    StreamQuality, Track,
};
pub use traits::{CatalogPlugin, LyricsPlugin, Plugin, PlaylistImportPlugin, ScrobblerPlugin, StreamResolverPlugin};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn manifest_parses_and_validates_camel_case() {
        let json = r#"{
            "id": "demo",
            "name": "Demo Provider",
            "version": "1.0.0",
            "description": "Test plugin",
            "author": "AGMusic",
            "capabilities": ["catalog", "stream_resolver"]
        }"#;
        let manifest = PluginManifest::from_json_str(json).expect("valid manifest");
        assert_eq!(manifest.id, "demo");
        assert!(manifest.has_capability(PluginCapability::Catalog));
        assert!(manifest.has_capability(PluginCapability::StreamResolver));
        assert!(!manifest.has_capability(PluginCapability::Lyrics));
    }

    #[test]
    fn manifest_rejects_empty_id_or_capabilities() {
        let empty_id = r#"{
            "id": "   ",
            "name": "Demo",
            "version": "1.0.0",
            "description": "Test",
            "author": "AGMusic",
            "capabilities": ["catalog"]
        }"#;
        assert!(matches!(
            PluginManifest::from_json_str(empty_id),
            Err(PluginError::InvalidManifest(_))
        ));

        let empty_caps = r#"{
            "id": "demo",
            "name": "Demo",
            "version": "1.0.0",
            "description": "Test",
            "author": "AGMusic",
            "capabilities": []
        }"#;
        assert!(matches!(
            PluginManifest::from_json_str(empty_caps),
            Err(PluginError::InvalidManifest(_))
        ));
    }

    #[test]
    fn v1_manifest_gets_defaults_and_v2_fields_parse() {
        let v1 = r#"{"id":"a","name":"A","version":"1.0.0","description":"d","author":"x","capabilities":["lyrics"]}"#;
        let m = PluginManifest::from_json_str(v1).unwrap();
        assert_eq!(m.api_version, 1);
        assert!(m.permissions.is_empty() && m.entry.is_none());
        let out = serde_json::to_value(&m).unwrap();
        assert!(out.get("permissions").is_none());

        let v2 = r#"{"id":"b","name":"B","version":"1.0.0","description":"d","author":"x",
            "capabilities":["scrobbler"],"apiVersion":2,"entry":"main.js","minAppVersion":"0.2.0",
            "permissions":{"network":["api.example.com","*.lb.org"],"secrets":true},
            "settings":[{"key":"token","label":"Token","kind":"secret"}]}"#;
        let m = PluginManifest::from_json_str(v2).unwrap();
        assert!(m.permissions.secrets && !m.permissions.library_write);
        assert!(m.permissions.allows_host("API.example.com"));
        assert!(m.permissions.allows_host("x.lb.org"));
        assert!(!m.permissions.allows_host("lb.org"));
        assert!(!m.permissions.allows_host("evil.com"));
        assert!(m.is_compatible_with("0.2.1") && !m.is_compatible_with("0.1.9"));
    }

    #[test]
    fn manifest_rejects_bad_entry_and_future_api() {
        let base = |extra: &str| format!(r#"{{"id":"b","name":"B","version":"1.0.0","description":"d","author":"x","capabilities":["scrobbler"],{extra}}}"#);
        for extra in [r#""entry":"../x.js""#, r#""entry":"/etc/x.js""#, r#""apiVersion":99"#, r#""minAppVersion":"abc""#] {
            assert!(PluginManifest::from_json_str(&base(extra)).is_err(), "{extra}");
        }
    }

    #[test]
    fn track_and_playback_state_serialize_to_camel_case() {
        let track = Track {
            id: "t1".into(),
            plugin_id: "mock".into(),
            title: "Midnight Signal".into(),
            artists: vec!["Signal Runner".into()],
            album: Some("Neon Horizon".into()),
            album_id: Some("a1".into()),
            duration_ms: 215_000,
            isrc: Some("USRC17607839".into()),
            artwork_url: None,
            explicit: Some(false),
        };
        let state = PlaybackState {
            status: PlaybackStatus::Playing,
            current_track: Some(track.clone()),
            current_stream: Some(AudioStream {
                url: "https://example.invalid/stream.opus".into(),
                mime_type: "audio/webm; codecs=opus".into(),
                bitrate: 320,
                expires_at: Some(1_800_000_000),
                headers: None,
                resolver_plugin_id: "mock".into(),
                resolved_track_id: Some("t1".into()),
            }),
            position_ms: 12_000,
            duration_ms: 215_000,
            volume: 0.8,
            shuffle: true,
            repeat_mode: RepeatMode::All,
            queue: vec![track],
            queue_index: Some(0),
            error: None,
        };

        let value = serde_json::to_value(&state).expect("serialize state");
        assert_eq!(value["status"], "playing");
        assert_eq!(value["positionMs"], 12_000);
        assert_eq!(value["repeatMode"], "all");
        assert_eq!(value["currentTrack"]["pluginId"], "mock");
        assert_eq!(value["currentStream"]["resolverPluginId"], "mock");

        let round_trip: PlaybackState =
            serde_json::from_value(value).expect("deserialize playback state");
        assert_eq!(round_trip.status, PlaybackStatus::Playing);
        assert_eq!(round_trip.queue.len(), 1);
    }

    #[test]
    fn search_type_and_detail_structs_serialize_as_expected() {
        let all_json = serde_json::to_string(&SearchType::All).unwrap();
        let video_json = serde_json::to_string(&SearchType::Video).unwrap();
        assert_eq!(all_json, "\"all\"");
        assert_eq!(video_json, "\"video\"");
        assert_eq!(
            serde_json::from_str::<SearchType>("\"all\"").unwrap(),
            SearchType::All
        );
        assert_eq!(
            serde_json::from_str::<SearchType>("\"video\"").unwrap(),
            SearchType::Video
        );

        let artist_detail = ArtistDetail {
            artist: Artist {
                id: "ar1".into(),
                plugin_id: "ytmusic".into(),
                name: "Artist".into(),
                artwork_url: None,
                followers: None,
            },
            top_tracks: Vec::new(),
            albums: Vec::new(),
            singles: Vec::new(),
        };
        let value = serde_json::to_value(&artist_detail).unwrap();
        assert!(value.get("topTracks").is_some());
    }
}

#[cfg(test)]
mod import_oauth_tests {
    use super::*;

    fn base(extra: &str, perms: &str) -> String {
        format!(r#"{{"id":"s","name":"S","version":"1.0.0","description":"d","author":"x","capabilities":["playlist_import"],
        "apiVersion":2,"entry":"main.js","permissions":{perms},
        "settings":[{{"key":"clientId","label":"Client ID","kind":"string"}}]{extra}}}"#)
    }
    const OK_PERMS: &str = r#"{"network":["accounts.example.com","api.example.com"],"secrets":true,"playlistWrite":true}"#;
    const OAUTH: &str = r#","oauth":{"authorizeUrl":"https://accounts.example.com/authorize","tokenUrl":"https://accounts.example.com/api/token","scopes":["a","b"]}"#;

    #[test]
    fn playlist_import_manifest_with_oauth_validates() {
        let m = PluginManifest::from_json_str(&base(OAUTH, OK_PERMS)).unwrap();
        assert!(m.has_capability(PluginCapability::PlaylistImport) && m.permissions.playlist_write);
        assert_eq!(m.oauth.unwrap().client_id_setting, "clientId");
    }

    #[test]
    fn playlist_import_needs_playlist_write_and_oauth_is_strict() {
        let no_write = r#"{"network":["accounts.example.com"],"secrets":true}"#;
        assert!(PluginManifest::from_json_str(&base("", no_write)).is_err());
        let bad = [
            (OAUTH.replace("https://accounts", "http://accounts"), OK_PERMS),
            (OAUTH.replace("accounts.example.com/authorize", "evil.example.org/authorize"), OK_PERMS),
            (OAUTH.replace("accounts.example.com/authorize", "127.0.0.1/authorize"), OK_PERMS),
            (OAUTH.replace(r#"["a","b"]"#, "[]"), OK_PERMS),
            (OAUTH.replace(r#"["a","b"]"#, r#"["a b"]"#), OK_PERMS),
            (OAUTH.to_string(), r#"{"network":["accounts.example.com"],"playlistWrite":true}"#),
            (OAUTH.replace(r#"]}"#, r#"],"clientIdSetting":"missing"}"#), OK_PERMS),
        ];
        for (extra, perms) in bad {
            assert!(PluginManifest::from_json_str(&base(&extra, perms)).is_err(), "{extra}");
        }
    }
}
