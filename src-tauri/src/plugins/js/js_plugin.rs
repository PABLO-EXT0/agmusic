use std::sync::Arc;

use agmusic_plugin_api::{
    ImportPage, ImportSource, LyricLine, Lyrics, LyricsPlugin, Plugin, PluginCapability, PluginError,
    PluginManifest, PluginResult, PlaylistImportPlugin, ScrobblerPlugin, Track,
};
use async_trait::async_trait;
use serde::Deserialize;

use super::sandbox::{run_plugin_call, HostBackend};

const MAX_LYRIC_LINES: usize = 5_000;
/// Max characters kept per synced lyric line.
const MAX_LYRIC_LINE_CHARS: usize = 500;
const MAX_PLAIN_CHARS: usize = 200_000;
const MAX_IMPORT_SOURCES: usize = 500;
const MAX_IMPORT_PAGE_TRACKS: usize = 500;
const MAX_FIELD_CHARS: usize = 500;

/// A plugin implemented by a JavaScript entry file running in the QuickJS sandbox.
///
/// Supported capabilities in API v2:
/// - `scrobbler`: global functions `nowPlaying(track)` and `scrobble(track, playedAtUnix)`.
/// - `lyrics`: global function `getLyrics(track)` returning `{ synced?: [{timeMs, text}], plain?: string }`
///   (or `null`/`undefined` when nothing was found).
///
/// - `playlist_import`: global functions `listSources()` returning `[{id, name, trackCount?}]` and
///   `fetchPlaylist(sourceId, cursor)` returning `{tracks: [track], next?: string}`. The host does
///   the catalog matching and creates the local playlists.
///
/// Any of the functions may be async.
pub struct JsPlugin {
    manifest: PluginManifest,
    source: Arc<str>,
    backend: Arc<dyn HostBackend>,
}

impl JsPlugin {
    pub fn new(
        manifest: PluginManifest,
        source: String,
        backend: Arc<dyn HostBackend>,
    ) -> PluginResult<Self> {
        manifest.validate()?;
        for cap in &manifest.capabilities {
            if !matches!(
                cap,
                PluginCapability::Scrobbler | PluginCapability::Lyrics | PluginCapability::PlaylistImport
            ) {
                return Err(PluginError::InvalidManifest(format!(
                    "capability {cap:?} is not supported for JS plugins in API v2"
                )));
            }
        }
        if let Some(oauth) = &manifest.oauth {
            backend.register_oauth(&manifest.id, oauth);
        }
        Ok(Self { manifest, source: source.into(), backend })
    }

    async fn call(&self, export: &'static str, args: Vec<String>) -> PluginResult<Option<String>> {
        let (id, perms) = (self.manifest.id.clone(), self.manifest.permissions.clone());
        let (backend, source) = (self.backend.clone(), self.source.clone());
        tokio::task::spawn_blocking(move || {
            run_plugin_call(&id, &perms, &backend, &source, export, &args)
        })
        .await
        .map_err(|e| PluginError::Internal(format!("plugin task failed: {e}")))?
    }
}

#[async_trait]
impl Plugin for JsPlugin {
    fn manifest(&self) -> &PluginManifest {
        &self.manifest
    }

    fn as_scrobbler(&self) -> Option<&dyn ScrobblerPlugin> {
        self.manifest.has_capability(PluginCapability::Scrobbler).then_some(self)
    }

    fn as_lyrics(&self) -> Option<&dyn LyricsPlugin> {
        self.manifest.has_capability(PluginCapability::Lyrics).then_some(self)
    }

    fn as_playlist_import(&self) -> Option<&dyn PlaylistImportPlugin> {
        self.manifest.has_capability(PluginCapability::PlaylistImport).then_some(self)
    }
}

fn track_json(track: &Track) -> PluginResult<String> {
    serde_json::to_string(track).map_err(|e| PluginError::Internal(e.to_string()))
}

#[async_trait]
impl ScrobblerPlugin for JsPlugin {
    async fn now_playing(&self, track: &Track) -> PluginResult<()> {
        self.call("nowPlaying", vec![track_json(track)?]).await.map(|_| ())
    }

    async fn scrobble(&self, track: &Track, played_at_unix: i64) -> PluginResult<()> {
        self.call("scrobble", vec![track_json(track)?, played_at_unix.to_string()])
            .await
            .map(|_| ())
    }
}

/// Shape returned by a plugin's `getLyrics`.
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct JsLyrics {
    #[serde(default)]
    synced: Option<Vec<JsLyricLine>>,
    #[serde(default)]
    plain: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct JsLyricLine {
    time_ms: f64,
    text: String,
}

/// Converts the JSON returned by a plugin into [`Lyrics`]; `None` when it holds no lyrics.
pub(super) fn parse_js_lyrics(track_id: &str, source: &str, json: &str) -> PluginResult<Option<Lyrics>> {
    let raw: Option<JsLyrics> = serde_json::from_str(json)
        .map_err(|e| PluginError::Internal(format!("invalid getLyrics result: {e}")))?;
    let Some(raw) = raw else { return Ok(None) };

    let mut lines: Vec<LyricLine> = raw
        .synced
        .unwrap_or_default()
        .into_iter()
        .filter(|l| l.time_ms.is_finite() && l.time_ms >= 0.0 && !l.text.trim().is_empty())
        .take(MAX_LYRIC_LINES)
        .map(|l| LyricLine { time_ms: l.time_ms as u64, text: l.text.trim().chars().take(MAX_LYRIC_LINE_CHARS).collect(), translation: None })
        .collect();
    lines.sort_by_key(|l| l.time_ms);

    let plain_text = raw
        .plain
        .map(|p| p.trim().chars().take(MAX_PLAIN_CHARS).collect::<String>())
        .filter(|p| !p.is_empty());

    if lines.is_empty() && plain_text.is_none() {
        return Ok(None);
    }
    let plain_text = plain_text.or_else(|| {
        let joined = lines.iter().map(|l| l.text.as_str()).collect::<Vec<_>>().join("\n");
        (!joined.is_empty()).then_some(joined)
    });
    Ok(Some(Lyrics {
        track_id: track_id.to_string(),
        synced: !lines.is_empty(),
        lines,
        plain_text,
        source: source.to_string(),
    }))
}

#[async_trait]
impl LyricsPlugin for JsPlugin {
    async fn get_lyrics(&self, track: &Track) -> PluginResult<Option<Lyrics>> {
        match self.call("getLyrics", vec![track_json(track)?]).await? {
            Some(json) => parse_js_lyrics(&track.id, &self.manifest.id, &json),
            None => Ok(None),
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct JsImportTrack {
    #[serde(default)]
    id: Option<String>,
    #[serde(default)]
    title: String,
    #[serde(default)]
    artists: Vec<String>,
    #[serde(default)]
    album: Option<String>,
    #[serde(default)]
    duration_ms: Option<f64>,
    #[serde(default)]
    isrc: Option<String>,
    #[serde(default)]
    explicit: Option<bool>,
}

#[derive(Debug, Default, Deserialize)]
struct JsImportPage {
    #[serde(default)]
    tracks: Vec<JsImportTrack>,
    #[serde(default)]
    next: Option<String>,
}

fn clip(s: &str) -> String {
    s.trim().chars().take(MAX_FIELD_CHARS).collect()
}

/// Parses the result of `listSources()`; entries without id or name are dropped.
pub(super) fn parse_import_sources(json: &str) -> PluginResult<Vec<ImportSource>> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Raw {
        id: String,
        name: String,
        #[serde(default)]
        track_count: Option<f64>,
    }
    let raw: Option<Vec<Raw>> = serde_json::from_str(json)
        .map_err(|e| PluginError::Internal(format!("invalid listSources result: {e}")))?;
    Ok(raw
        .unwrap_or_default()
        .into_iter()
        .filter(|r| !r.id.trim().is_empty() && !r.name.trim().is_empty())
        .take(MAX_IMPORT_SOURCES)
        .map(|r| ImportSource {
            id: r.id,
            name: clip(&r.name),
            track_count: r.track_count.filter(|c| c.is_finite() && *c >= 0.0).map(|c| c as u32),
        })
        .collect())
}

/// Parses the result of `fetchPlaylist()` into model tracks owned by `plugin_id`. Tracks without
/// a title are dropped; they only serve as match queries and are never played directly.
pub(super) fn parse_import_page(plugin_id: &str, json: &str) -> PluginResult<ImportPage> {
    let raw: Option<JsImportPage> = serde_json::from_str(json)
        .map_err(|e| PluginError::Internal(format!("invalid fetchPlaylist result: {e}")))?;
    let raw = raw.unwrap_or_default();
    let tracks = raw
        .tracks
        .into_iter()
        .take(MAX_IMPORT_PAGE_TRACKS)
        .enumerate()
        .filter(|(_, t)| !t.title.trim().is_empty())
        .map(|(i, t)| Track {
            id: t.id.map(|s| clip(&s)).filter(|s| !s.is_empty()).unwrap_or_else(|| format!("import-{i}")),
            plugin_id: plugin_id.to_string(),
            title: clip(&t.title),
            artists: t.artists.iter().map(|a| clip(a)).filter(|a| !a.is_empty()).collect(),
            album: t.album.map(|a| clip(&a)).filter(|a| !a.is_empty()),
            album_id: None,
            duration_ms: t.duration_ms.filter(|d| d.is_finite() && *d >= 0.0).map_or(0, |d| d as u64),
            isrc: t.isrc.map(|s| clip(&s)).filter(|s| !s.is_empty()),
            artwork_url: None,
            explicit: t.explicit,
        })
        .collect();
    Ok(ImportPage { tracks, next: raw.next.map(|n| clip(&n)).filter(|n| !n.is_empty()) })
}

#[async_trait]
impl PlaylistImportPlugin for JsPlugin {
    async fn list_sources(&self) -> PluginResult<Vec<ImportSource>> {
        match self.call("listSources", vec![]).await? {
            Some(json) => parse_import_sources(&json),
            None => Ok(Vec::new()),
        }
    }

    async fn fetch_playlist(&self, source_id: &str, cursor: Option<&str>) -> PluginResult<ImportPage> {
        let enc = |v: &str| serde_json::to_string(v).map_err(|e| PluginError::Internal(e.to_string()));
        let args = vec![enc(source_id)?, cursor.map_or_else(|| Ok("null".to_string()), enc)?];
        match self.call("fetchPlaylist", args).await? {
            Some(json) => parse_import_page(&self.manifest.id, &json),
            None => Ok(ImportPage::default()),
        }
    }
}
